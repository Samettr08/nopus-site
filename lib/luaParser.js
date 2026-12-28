// Intelligent SteamTools / Manifest .lua Parser & Steam Store Metadata Enrichment

export function parseLuaContent(rawLua, fallbackAppId = null, filenameHint = "") {
  const text = String(rawLua || "");
  const lines = text.split(/\r?\n/);

  const depots = [];
  const depotKeysSeen = new Set();
  const manifests = new Map();
  const keylessAppIds = [];
  const commentHints = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("--")) {
      const cleanComment = trimmed.replace(/^--+\s*/, "").trim();
      if (cleanComment) commentHints.push(cleanComment);
      continue;
    }

    // Strip inline comments
    const codePart = trimmed.split("--")[0].trim();
    if (!codePart) continue;

    // setManifestid(depotid, "manifest_id")
    const manifestMatch = codePart.match(/setManifestid\s*\(\s*(\d+)\s*,\s*["'](\d+)["']/i);
    if (manifestMatch) {
      manifests.set(Number(manifestMatch[1]), manifestMatch[2]);
      continue;
    }

    // addappid(depotid, flags, "hexkey") OR addappid(depotid, "hexkey")
    const keyMatch3 = codePart.match(/addappid\s*\(\s*(\d+)\s*,\s*\d+\s*,\s*["']([a-fA-F0-9]{32,128})["']\s*\)/i);
    const keyMatch2 = codePart.match(/addappid\s*\(\s*(\d+)\s*,\s*["']([a-fA-F0-9]{32,128})["']\s*\)/i);
    if (keyMatch3 || keyMatch2) {
      const m = keyMatch3 || keyMatch2;
      const depotId = Number(m[1]);
      const key = m[2].toLowerCase();
      if (depotId > 0 && !depotKeysSeen.has(depotId)) {
        depotKeysSeen.add(depotId);
        depots.push({
          depot_id: depotId,
          key,
          manifest_id: manifests.get(depotId) || ""
        });
      }
      continue;
    }

    // addappid(appid) without key (root appid or DLC appid)
    const plainMatch = codePart.match(/addappid\s*\(\s*(\d+)\s*(?:,\s*\d+\s*)?\)/i);
    if (plainMatch) {
      const id = Number(plainMatch[1]);
      if (id > 0 && !keylessAppIds.includes(id)) {
        keylessAppIds.push(id);
      }
    }
  }

  // Attach any manifests parsed before addappid
  for (const d of depots) {
    if (!d.manifest_id && manifests.has(d.depot_id)) {
      d.manifest_id = manifests.get(d.depot_id);
    }
  }

  // Determine main AppID priority:
  // 1) Explicit fallbackAppId
  // 2) Numeric AppID inside filenameHint (e.g. 1245620.lua)
  // 3) First keyless addappid(...) entry
  // 4) Derive base appid from first depot if formatted like XXXXX1
  let mainAppId = Number(fallbackAppId) || 0;
  if (!mainAppId && filenameHint) {
    const fnMatch = String(filenameHint).match(/(\d{4,9})/);
    if (fnMatch) mainAppId = Number(fnMatch[1]);
  }
  if (!mainAppId && keylessAppIds.length > 0) {
    mainAppId = keylessAppIds[0];
  }
  if (!mainAppId && depots.length > 0) {
    const firstDepot = depots[0].depot_id;
    mainAppId = firstDepot > 10 ? Math.floor(firstDepot / 10) * 10 : firstDepot;
  }

  const dlcs = keylessAppIds
    .filter((id) => id !== mainAppId && !depotKeysSeen.has(id))
    .map((id) => ({ appid: id, name: `DLC #${id}` }));

  // Guess title from comments if Steam API unavailable
  let guessedTitle = "";
  for (const hint of commentHints) {
    if (!/appid|manifest|steamtools|generated|nopus|lua/i.test(hint) && hint.length >= 2 && hint.length <= 80) {
      guessedTitle = hint;
      break;
    }
  }

  // Build normalized clean Lua script that NopusLauncher can import cleanly
  const cleanLines = [];
  if (mainAppId > 0) {
    cleanLines.push(`addappid(${mainAppId})`);
  }
  for (const d of depots) {
    cleanLines.push(`addappid(${d.depot_id}, 1, "${d.key}")`);
    if (d.manifest_id) {
      cleanLines.push(`setManifestid(${d.depot_id}, "${d.manifest_id}", 0)`);
    }
  }
  for (const dlc of dlcs) {
    cleanLines.push(`addappid(${dlc.appid})`);
  }

  return {
    appid: mainAppId,
    guessedTitle,
    depots,
    dlcs,
    cleanLua: cleanLines.join("\n")
  };
}

export async function fetchSteamAppDetails(appid) {
  const id = Number(appid);
  if (!Number.isInteger(id) || id <= 0) return null;

  for (const lang of ["turkish", "english"]) {
    try {
      const res = await fetch(
        `https://store.steampowered.com/api/appdetails?appids=${id}&l=${lang}`,
        { headers: { "User-Agent": "NopusDevelopment/2.0" } }
      );
      if (!res.ok) continue;
      const json = await res.json();
      const entry = json?.[String(id)];
      if (entry?.success && entry.data) {
        const d = entry.data;
        const genres = Array.isArray(d.genres)
          ? d.genres.map((g) => g.description).filter(Boolean).slice(0, 4).join(" · ")
          : "";
        return {
          appid: id,
          name: String(d.name || `App ${id}`),
          type: String(d.type || "game"),
          header_image:
            String(d.header_image || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`),
          short_description: String(d.short_description || "").slice(0, 400),
          genres,
          dlc_ids: Array.isArray(d.dlc) ? d.dlc.map(Number).filter((x) => x > 0) : []
        };
      }
    } catch {
      // Ignore Steam transient error
    }
  }
  return {
    appid: id,
    name: `Steam App ${id}`,
    type: "game",
    header_image: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`,
    short_description: "",
    genres: "",
    dlc_ids: []
  };
}
