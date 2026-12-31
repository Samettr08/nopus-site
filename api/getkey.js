import { dbFirst, dbQuery, dbRun, ensureExtendedSchema, writeAuditLog } from "../lib/db.js";
import { fetchSteamAppDetails, parseLuaContent } from "../lib/luaParser.js";
import { getClientIp, nowSec, readJsonBody, requireAdminSession, sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  const session = requireAdminSession(req, res);
  if (!session) {
    return sendJson(res, 401, {
      error: "Bu sayfa yalnızca yetkili yöneticilere açıktır. Önce /admin üzerinden giriş yapın.",
      authenticated: false
    });
  }

  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);
  const now = nowSec();

  if (action === "games") {
    const rows = await dbQuery(
      `SELECT appid, name, header_image, genres, depot_count, dlc_count, depots_json, dlcs_json, added_by, created_at, updated_at
       FROM community_games ORDER BY updated_at DESC LIMIT 300`
    );
    return sendJson(res, 200, { ok: true, games: rows.results });
  }

  if (action === "steam-lookup") {
    const appid = Number(req.query?.appid || 0);
    if (!Number.isInteger(appid) || appid <= 0) {
      return sendJson(res, 400, { error: "Geçersiz AppID" });
    }
    const details = await fetchSteamAppDetails(appid);
    const existing = await dbFirst(`SELECT appid, updated_at FROM community_games WHERE appid = ?`, [appid]);
    const pendingReq = await dbFirst(
      `SELECT id, requested_by, created_at FROM game_requests WHERE appid = ? AND status = 'pending'`,
      [appid]
    );
    return sendJson(res, 200, {
      ok: true,
      steam: details,
      already_in_db: Boolean(existing),
      has_pending_request: Boolean(pendingReq)
    });
  }

  if (action === "save") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);

    const parsed = parseLuaContent(body.raw_lua || "", body.appid || null, body.filename || "");
    const appid = Number(body.appid || parsed.appid || 0);
    if (!Number.isInteger(appid) || appid <= 0) {
      return sendJson(res, 400, { error: "Geçerli bir ana Steam AppID belirlenemedi. Lütfen AppID alanını doldurun." });
    }
    if (parsed.depots.length === 0) {
      return sendJson(res, 400, { error: "Yüklenen .lua içinde geçerli bir depot anahtarı (addappid(depot, ..., 'hexkey')) bulunamadı" });
    }

    const steamInfo = await fetchSteamAppDetails(appid);
    const name = String(body.name || "").trim()
      || (steamInfo?.name && !steamInfo.name.startsWith("Steam App ") ? steamInfo.name : "")
      || parsed.guessedTitle
      || `Steam App ${appid}`;
    const headerImage = String(body.header_image || steamInfo?.header_image || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`).trim();
    const shortDesc = String(body.short_description || steamInfo?.short_description || "").slice(0, 400);
    const genres = String(body.genres || steamInfo?.genres || "").slice(0, 120);

    const finalLua = parsed.cleanLua || String(body.raw_lua || "");
    const depotsJson = JSON.stringify(parsed.depots);
    const dlcsJson = JSON.stringify(parsed.dlcs);
    const existedBefore = await dbFirst(`SELECT appid FROM community_games WHERE appid = ?`, [appid]);

    await dbRun(
      `INSERT INTO community_games
        (appid, name, header_image, short_description, genres, lua_content, depot_count, dlc_count, depots_json, dlcs_json, added_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(appid) DO UPDATE SET
         name = excluded.name,
         header_image = excluded.header_image,
         short_description = excluded.short_description,
         genres = excluded.genres,
         lua_content = excluded.lua_content,
         depot_count = excluded.depot_count,
         dlc_count = excluded.dlc_count,
         depots_json = excluded.depots_json,
         dlcs_json = excluded.dlcs_json,
         added_by = excluded.added_by,
         updated_at = excluded.updated_at`,
      [
        appid,
        name,
        headerImage,
        shortDesc,
        genres,
        finalLua,
        parsed.depots.length,
        parsed.dlcs.length,
        depotsJson,
        dlcsJson,
        session.username,
        now,
        now
      ]
    );

    // Auto-grant & queue library auto-delivery for every user who wishlisted this AppID
    await ensureExtendedSchema();
    const pendingReqs = await dbQuery(
      `SELECT requested_by, hwid FROM game_requests WHERE appid = ? AND status = 'pending'`,
      [appid]
    );
    const waitingWishes = await dbQuery(
      `SELECT d.user_id, u.hwid
       FROM wishlist_auto_deliveries d
       JOIN users u ON u.id = d.user_id
       WHERE d.appid = ? AND d.status IN ('waiting', 'ready')`,
      [appid]
    );

    const targetUsers = new Map();
    for (const w of waitingWishes.results || []) {
      const uid = Number(w.user_id || 0);
      if (uid > 0) targetUsers.set(uid, String(w.hwid || ""));
    }
    for (const r of pendingReqs.results || []) {
      const reqUser = await dbFirst(
        `SELECT id, hwid FROM users WHERE username = ? OR (length(?) > 4 AND hwid = ?) LIMIT 1`,
        [String(r.requested_by || ""), String(r.hwid || ""), String(r.hwid || "")]
      );
      if (reqUser && Number(reqUser.id || 0) > 0) {
        targetUsers.set(Number(reqUser.id), String(reqUser.hwid || r.hwid || ""));
      }
    }

    for (const [uid, uhwid] of targetUsers.entries()) {
      await dbRun(
        `INSERT INTO user_game_grants (user_id, hwid, appid, game_name, granted_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, appid) DO UPDATE SET hwid = excluded.hwid, game_name = excluded.game_name, granted_at = excluded.granted_at`,
        [uid, uhwid, appid, name, now]
      ).catch(() => {});
      await dbRun(
        `INSERT INTO wishlist_auto_deliveries (user_id, appid, game_name, status, created_at, delivered_at)
         VALUES (?, ?, ?, 'ready', ?, 0)
         ON CONFLICT(user_id, appid) DO UPDATE SET
           game_name = excluded.game_name,
           status = 'ready',
           delivered_at = 0`,
        [uid, appid, name, now]
      ).catch(() => {});
    }

    // Fulfill any pending /log wishlist items for this AppID
    await dbRun(
      `UPDATE game_requests SET status = 'fulfilled', note = 'GetKey üzerinden eklendi (otomatik teslimat kuyruğunda)', updated_at = ?
       WHERE appid = ? AND status = 'pending'`,
      [now, appid]
    );

    let discordNotified = false;
    const webhookUrl = String(process.env.DISCORD_GAMES_WEBHOOK_URL || "").trim();
    if (webhookUrl && (!existedBefore || body.announce_discord === true)) {
      try {
        const payload = {
          username: "Nopus Steam Library",
          avatar_url: "https://api.nopusdevelopment.com.tr/assets/nopus-logo-v12.png",
          content: `## **${name} -- ${appid}**`,
          embeds: headerImage ? [{ image: { url: headerImage } }] : []
        };
        const whRes = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        discordNotified = whRes.ok;
      } catch {
        discordNotified = false;
      }
    }

    await writeAuditLog({
      level: "admin",
      eventType: "getkey_upload",
      actor: session.username,
      target: `${name} (${appid})`,
      ip,
      detail: `${parsed.depots.length} depot key, ${parsed.dlcs.length} DLC kaydedildi (${targetUsers.size} istek listesine otomatik teslimat)`
    });

    return sendJson(res, 200, {
      ok: true,
      message: `${name} (${appid}) veritabanına kaydedildi! (${parsed.depots.length} depot, ${parsed.dlcs.length} DLC${targetUsers.size > 0 ? ` · ${targetUsers.size} kullanıcıya otomatik teslim edilecek` : ""}${discordNotified ? " · Discord duyurusu paylaşıldı" : ""})`,
      appid,
      name,
      depot_count: parsed.depots.length,
      dlc_count: parsed.dlcs.length,
      auto_queued_users: targetUsers.size,
      discord_notified: discordNotified
    });
  }

  if (action === "delete") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const appid = Number(body.appid || 0);
    await dbRun(`DELETE FROM community_games WHERE appid = ?`, [appid]);
    await writeAuditLog({
      level: "admin",
      eventType: "getkey_delete",
      actor: session.username,
      target: String(appid),
      ip,
      detail: "Oyun key kaydı veritabanından silindi"
    });
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: "Bilinmeyen getkey işlemi" });
}
