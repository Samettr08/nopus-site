import { dbFirst, dbRun, checkRateLimit, ensureExtendedSchema } from "../lib/db.js";
import { getClientIp, nowSec, sendJson } from "../lib/security.js";

const AUDIUS_DISCOVERY = "https://discoveryprovider.audius.co";

const TURKISH_SEEDS = [
  "Semicenk",
  "Blok3",
  "Mabel Matiz",
  "Lvbel C5",
  "Motive",
  "Ati242",
  "Duman",
  "Sezen Aksu"
];

function parseIsoDuration(iso) {
  const m = String(iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 210;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function normKey(artist, title) {
  return `${String(artist || "").toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, "")}_${String(title || "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/[^a-z0-9çğıöşü]+/g, "")}`;
}

async function readMusicCache(key, now) {
  try {
    await ensureExtendedSchema();
    const row = await dbFirst(
      `SELECT payload, expires_at FROM music_cache WHERE cache_key = ?`,
      [String(key).slice(0, 160)]
    );
    if (row && Number(row.expires_at || 0) > now) {
      return JSON.parse(String(row.payload || "{}"));
    }
  } catch {
    // ignore cache miss
  }
  return null;
}

async function writeMusicCache(key, payloadObj, ttlSec, now) {
  try {
    await ensureExtendedSchema();
    const cleanKey = String(key).slice(0, 160);
    await dbRun(
      `INSERT INTO music_cache (cache_key, payload, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at`,
      [cleanKey, JSON.stringify(payloadObj), now + ttlSec]
    );
  } catch {
    // non-fatal cache write
  }
}

async function fetchJsonSafe(url, timeoutMs = 4500) {
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) return null;
    return await r.json().catch(() => null);
  } catch {
    return null;
  }
}

function mapDeezerTrack(row) {
  const title = String(row?.title || "").trim();
  const artist = String(row?.artist?.name || "Sanatçı").trim();
  const dur = Number(row?.duration || 180);
  if (!title || dur < 35 || dur > 540) return null;
  return {
    id: `dz_${row.id}`,
    title,
    artist,
    album: String(row?.album?.title || "Single"),
    duration_sec: dur,
    cover_url: String(
      row?.album?.cover_xl || row?.album?.cover_big || row?.album?.cover_medium || ""
    ),
    preview_url: String(row?.preview || ""),
    audio_url: "",
    external_url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`,
    source: "deezer"
  };
}

function mapItunesTrack(row) {
  const title = String(row?.trackName || "").trim();
  const artist = String(row?.artistName || "").trim();
  const dur = Math.round(Number(row?.trackTimeMillis || 180000) / 1000);
  if (!title || !artist || dur < 35 || dur > 540) return null;
  const art = String(row?.artworkUrl100 || "").replace(/100x100bb/i, "600x600bb");
  return {
    id: `it_${row.trackId}`,
    title,
    artist,
    album: String(row?.collectionName || "Single"),
    duration_sec: dur,
    cover_url: art,
    preview_url: String(row?.previewUrl || ""),
    audio_url: "",
    external_url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`,
    source: "itunes"
  };
}

function mapAudiusTrack(row) {
  const id = String(row?.id || "").trim();
  const title = String(row?.title || "").trim();
  const artist = String(row?.user?.name || row?.user?.handle || "").trim();
  const dur = Number(row?.duration || 0);
  if (!id || !title || !artist || dur < 35 || dur > 600) return null;
  const art =
    row?.artwork?.["1000x1000"] ||
    row?.artwork?.["480x480"] ||
    row?.artwork?.["150x150"] ||
    "";
  return {
    id: `au_${id}`,
    title,
    artist,
    album: String(row?.genre || "Audius Studio"),
    duration_sec: dur,
    cover_url: String(art || ""),
    preview_url: `${AUDIUS_DISCOVERY}/v1/tracks/${encodeURIComponent(id)}/stream`,
    audio_url: `${AUDIUS_DISCOVERY}/v1/tracks/${encodeURIComponent(id)}/stream`,
    external_url: `https://audius.co${row?.permalink || ""}`,
    source: "audius"
  };
}

function dedupeTracks(list, limit = 36) {
  const out = [];
  const seen = new Set();
  for (const t of list) {
    if (!t || !t.title || !t.cover_url) continue;
    const k = normKey(t.artist, t.title);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchPlaylistCatalog(playlist) {
  if (playlist === "trending") {
    const [dzChart, itTop] = await Promise.all([
      fetchJsonSafe("https://api.deezer.com/chart/0/tracks?limit=35"),
      fetchJsonSafe("https://itunes.apple.com/search?term=top+hits+2026&media=music&entity=song&limit=18")
    ]);
    const list = [
      ...(dzChart?.data || []).map(mapDeezerTrack),
      ...(itTop?.results || []).map(mapItunesTrack)
    ].filter(Boolean);
    return dedupeTracks(list, 36);
  }

  if (playlist === "turkce") {
    const [dzPop, dzRap, itTr] = await Promise.all([
      fetchJsonSafe("https://api.deezer.com/search?q=turkce%20pop%20hit&limit=24"),
      fetchJsonSafe("https://api.deezer.com/search?q=turkce%20rap&limit=24"),
      fetchJsonSafe(
        `https://itunes.apple.com/search?term=${encodeURIComponent(TURKISH_SEEDS.slice(0, 4).join(" "))}&country=tr&media=music&entity=song&limit=20`
      )
    ]);
    const trArtists = await Promise.all(
      ["Semicenk", "Blok3", "Mabel Matiz", "Duman"].map((a) =>
        fetchJsonSafe(`https://api.deezer.com/search?q=${encodeURIComponent(a)}&limit=5`)
      )
    );
    const list = [
      ...trArtists.flatMap((x) => (x?.data || []).map(mapDeezerTrack)),
      ...(dzPop?.data || []).map(mapDeezerTrack),
      ...(dzRap?.data || []).map(mapDeezerTrack),
      ...(itTr?.results || []).map(mapItunesTrack)
    ].filter(Boolean);
    return dedupeTracks(list, 36);
  }

  if (playlist === "gaming") {
    const [auElec, auPhonk, dzPhonk, dzSynth] = await Promise.all([
      fetchJsonSafe(`${AUDIUS_DISCOVERY}/v1/tracks/trending?genre=Electronic&limit=18`),
      fetchJsonSafe(`${AUDIUS_DISCOVERY}/v1/tracks/search?query=phonk&limit=15`),
      fetchJsonSafe("https://api.deezer.com/search?q=phonk%20drift&limit=20"),
      fetchJsonSafe("https://api.deezer.com/search?q=cyberpunk%20synthwave&limit=16")
    ]);
    const list = [
      ...(auPhonk?.data || []).map(mapAudiusTrack),
      ...(auElec?.data || []).map(mapAudiusTrack),
      ...(dzPhonk?.data || []).map(mapDeezerTrack),
      ...(dzSynth?.data || []).map(mapDeezerTrack)
    ].filter(Boolean);
    return dedupeTracks(list, 36);
  }

  if (playlist === "lofi") {
    const [auLofi, dzLofi, itLofi] = await Promise.all([
      fetchJsonSafe(`${AUDIUS_DISCOVERY}/v1/tracks/search?query=lofi%20chill%20beats&limit=20`),
      fetchJsonSafe("https://api.deezer.com/search?q=lofi%20beats&limit=20"),
      fetchJsonSafe("https://itunes.apple.com/search?term=lofi+chill&media=music&entity=song&limit=12")
    ]);
    const list = [
      ...(auLofi?.data || []).map(mapAudiusTrack),
      ...(dzLofi?.data || []).map(mapDeezerTrack),
      ...(itLofi?.results || []).map(mapItunesTrack)
    ].filter(Boolean);
    return dedupeTracks(list, 34);
  }

  if (playlist === "hiphop") {
    const [auHip, dzHip] = await Promise.all([
      fetchJsonSafe(`${AUDIUS_DISCOVERY}/v1/tracks/trending?genre=Hip-Hop/Rap&limit=15`),
      fetchJsonSafe("https://api.deezer.com/search?q=travis%20scott%20kendrick%20drake&limit=28")
    ]);
    const list = [
      ...(dzHip?.data || []).map(mapDeezerTrack),
      ...(auHip?.data || []).map(mapAudiusTrack)
    ].filter(Boolean);
    return dedupeTracks(list, 34);
  }

  // rock
  const [dzRock, itRock] = await Promise.all([
    fetchJsonSafe("https://api.deezer.com/search?q=linkin%20park%20nirvana%20arctic%20monkeys&limit=26"),
    fetchJsonSafe("https://itunes.apple.com/search?term=rock+antivirus+metal&media=music&entity=song&limit=14")
  ]);
  const list = [
    ...(dzRock?.data || []).map(mapDeezerTrack),
    ...(itRock?.results || []).map(mapItunesTrack)
  ].filter(Boolean);
  return dedupeTracks(list, 32);
}

async function searchSingleTracks(query) {
  const [dz, it, au] = await Promise.all([
    fetchJsonSafe(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=24`),
    fetchJsonSafe(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=16`
    ),
    fetchJsonSafe(
      `${AUDIUS_DISCOVERY}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=12`
    )
  ]);

  const combined = [
    ...(dz?.data || []).map(mapDeezerTrack),
    ...(it?.results || []).map(mapItunesTrack),
    ...(au?.data || []).map(mapAudiusTrack)
  ].filter(Boolean);
  return dedupeTracks(combined, 36);
}

function isBadLongMixTitle(rawTitle) {
  return /\b(full\s*album|playlist|megamix|dj\s*set|compilation|nonstop|1\s*hour|2\s*hour|hour\s*mix|live\s*concert|mix\s*\d{4})\b/i.test(
    String(rawTitle || "")
  );
}

async function resolveYoutubeAudioCandidates(ytKey, artist, title, rawQuery) {
  if (!ytKey) return { youtube_id: "", alt_youtube_ids: [], duration_sec: 0 };

  const cleanQ = artist && title
    ? `${artist} - ${title} Topic audio`
    : `${rawQuery} official audio`;

  const searchUrl =
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10` +
    `&videoEmbeddable=true&safeSearch=none&maxResults=8` +
    `&q=${encodeURIComponent(cleanQ)}&key=${encodeURIComponent(ytKey)}`;

  const searchJson = await fetchJsonSafe(searchUrl, 4500);
  const rawItems = Array.isArray(searchJson?.items) ? searchJson.items : [];
  const videoIds = rawItems.map((x) => x?.id?.videoId).filter(Boolean);
  if (videoIds.length === 0) return { youtube_id: "", alt_youtube_ids: [], duration_sec: 0 };

  const detUrl =
    `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status,snippet&id=${encodeURIComponent(videoIds.join(","))}` +
    `&key=${encodeURIComponent(ytKey)}`;
  const detJson = await fetchJsonSafe(detUrl, 4500);
  const detMap = new Map();
  for (const v of detJson?.items || []) {
    if (v?.id) detMap.set(v.id, v);
  }

  const scored = [];
  for (const vid of videoIds) {
    const det = detMap.get(vid);
    const embeddable = det ? det?.status?.embeddable !== false : true;
    const blockedRegions = det?.contentDetails?.regionRestriction?.blocked || [];
    if (!embeddable || (Array.isArray(blockedRegions) && blockedRegions.includes("TR"))) {
      continue;
    }
    const vTitle = decodeHtmlEntities(det?.snippet?.title || "");
    const ch = decodeHtmlEntities(det?.snippet?.channelTitle || "");
    if (isBadLongMixTitle(vTitle)) continue;

    const dur = det?.contentDetails?.duration
      ? parseIsoDuration(det.contentDetails.duration)
      : 210;
    if (dur < 45 || dur > 540) continue; // Only real individual songs (< 9 min)

    let score = 0;
    if (/\s*-\s*Topic$/i.test(ch)) score += 35; // Auto Art Tracks are highest embed reliability
    if (/official\s*audio|provided\s*to\s*youtube/i.test(`${vTitle} ${det?.snippet?.description || ""}`)) score += 20;
    if (/lyric/i.test(vTitle)) score += 12;
    if (/official\s*video|music\s*video/i.test(vTitle)) score += 3;
    if (title && vTitle.toLowerCase().includes(title.toLowerCase().slice(0, 12))) score += 15;
    if (artist && `${vTitle} ${ch}`.toLowerCase().includes(artist.toLowerCase().slice(0, 10))) score += 15;

    scored.push({ vid, dur, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const orderedIds = scored.map((s) => s.vid);
  return {
    youtube_id: orderedIds[0] || "",
    alt_youtube_ids: orderedIds.slice(1, 4),
    duration_sec: scored[0]?.dur || 0
  };
}

function renderYoutubeBridgeHtml(rawVideoId) {
  const vid = String(rawVideoId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20);
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Nopus Music Engine</title>
  <style>
    html, body, #ytplayer { margin:0; padding:0; width:100%; height:100%; background:#090d14; overflow:hidden; }
  </style>
</head>
<body>
  <div id="ytplayer"></div>
  <script src="https://www.youtube.com/iframe_api"></script>
  <script>
    var player = null;
    var vid = ${JSON.stringify(vid)};
    var tick = null;
    var readySent = false;
    function postUp(type, data) {
      try {
        window.parent.postMessage(Object.assign({ nopusYt: true, type: type, videoId: vid }, data || {}), "*");
      } catch (e) {}
    }
    window.onYouTubeIframeAPIReady = function() {
      if (!vid) { postUp("error", { code: 400 }); return; }
      player = new YT.Player("ytplayer", {
        width: "100%",
        height: "100%",
        videoId: vid,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          playsinline: 1,
          rel: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          origin: "https://api.nopusdevelopment.com.tr"
        },
        events: {
          onReady: function(e) {
            readySent = true;
            try { e.target.playVideo(); } catch (err) {}
            postUp("ready", { duration: e.target.getDuration() || 0 });
            if (tick) clearInterval(tick);
            tick = setInterval(function() {
              if (!player || typeof player.getCurrentTime !== "function") return;
              postUp("progress", {
                currentTime: player.getCurrentTime() || 0,
                duration: player.getDuration() || 0,
                state: player.getPlayerState()
              });
            }, 350);
          },
          onStateChange: function(e) {
            postUp("state", { state: e.data, duration: (player && player.getDuration) ? player.getDuration() : 0 });
          },
          onError: function(e) {
            postUp("error", { code: e.data });
          }
        }
      });
    };
    window.addEventListener("message", function(ev) {
      var d = ev && ev.data;
      if (!d || !d.nopusYtCmd || !player) return;
      try {
        if (d.cmd === "play") player.playVideo();
        else if (d.cmd === "pause") player.pauseVideo();
        else if (d.cmd === "seek") player.seekTo(Number(d.val || 0), true);
        else if (d.cmd === "volume") player.setVolume(Math.max(0, Math.min(100, Number(d.val || 80))));
        else if (d.cmd === "mute") { if (d.val) player.mute(); else player.unMute(); }
        else if (d.cmd === "load" && d.val) { vid = String(d.val); player.loadVideoById(vid); }
      } catch (e) {}
    });
    setTimeout(function() {
      if (!readySent) postUp("error", { code: 408 });
    }, 9000);
  </script>
</body>
</html>`;
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "catalog").trim().toLowerCase();

  if (action === "player") {
    const vid = String(req.query?.v || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(renderYoutubeBridgeHtml(vid));
    return;
  }

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Yalnızca GET desteklenir" });
  }

  const ip = getClientIp(req);
  const rl = await checkRateLimit(`music_api:${ip}`, 100, 60, 120).catch(() => ({ allowed: true }));
  if (!rl.allowed) {
    return sendJson(res, 429, { error: "Çok fazla müzik isteği, lütfen biraz bekleyin." });
  }

  const ytKey = String(process.env.YOUTUBE_API_KEY || "").trim();
  const now = nowSec();

  if (action === "resolve") {
    const artist = String(req.query?.artist || "").trim().slice(0, 80);
    const title = String(req.query?.title || "").trim().slice(0, 80);
    const q = String(req.query?.q || `${artist} ${title}`).trim().slice(0, 140);
    if (q.length < 2) return sendJson(res, 400, { error: "Geçersiz sorgu" });

    const cacheKey = `sp_v3_res:${normKey(artist, title) || q.toLowerCase()}`;
    const cached = await readMusicCache(cacheKey, now);
    if (cached) {
      return sendJson(res, 200, cached, {
        "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=3600"
      });
    }

    const [ytRes, auRes] = await Promise.all([
      resolveYoutubeAudioCandidates(ytKey, artist, title, q),
      fetchJsonSafe(`${AUDIUS_DISCOVERY}/v1/tracks/search?query=${encodeURIComponent(q)}&limit=3`, 3200)
    ]);

    let audioUrl = "";
    const firstAu = mapAudiusTrack((auRes?.data || [])[0]);
    if (
      firstAu &&
      (!title ||
        firstAu.title.toLowerCase().includes(title.toLowerCase().slice(0, Math.min(8, title.length))))
    ) {
      audioUrl = firstAu.audio_url;
    }

    const result = {
      ok: Boolean(ytRes.youtube_id || audioUrl),
      youtube_id: ytRes.youtube_id || "",
      alt_youtube_ids: ytRes.alt_youtube_ids || [],
      audio_url: audioUrl,
      duration_sec: ytRes.duration_sec || firstAu?.duration_sec || 0
    };
    if (result.ok) {
      await writeMusicCache(cacheKey, result, 86400 * 30, now);
    }
    return sendJson(res, 200, result, {
      "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=3600"
    });
  }

  if (action === "search") {
    const q = String(req.query?.q || "").trim().slice(0, 120);
    if (q.length < 2) {
      return sendJson(res, 200, { ok: true, items: [] });
    }
    const cacheKey = `sp_v3_search:${q.toLowerCase()}`;
    const cached = await readMusicCache(cacheKey, now);
    if (cached?.items?.length) {
      return sendJson(res, 200, cached, {
        "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=3600"
      });
    }
    const items = await searchSingleTracks(q);
    const payload = { ok: true, youtube_configured: Boolean(ytKey), items };
    if (items.length > 0) {
      await writeMusicCache(cacheKey, payload, 86400 * 5, now);
    }
    return sendJson(res, 200, payload, {
      "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=3600"
    });
  }

  // action === "catalog"
  const playlist = String(req.query?.playlist || "trending").trim().toLowerCase();
  const safePlaylist = ["trending", "gaming", "turkce", "lofi", "hiphop", "rock"].includes(playlist)
    ? playlist
    : "trending";
  const cacheKey = `sp_v3_pl:${safePlaylist}`;
  const cached = await readMusicCache(cacheKey, now);
  if (cached?.items?.length) {
    return sendJson(res, 200, cached, {
      "Cache-Control": "public, s-maxage=14400, stale-while-revalidate=3600"
    });
  }

  const items = await fetchPlaylistCatalog(safePlaylist);
  const payload = { ok: true, youtube_configured: Boolean(ytKey), items };
  if (items.length > 0) {
    await writeMusicCache(cacheKey, payload, 21600, now);
  }
  return sendJson(res, 200, payload, {
    "Cache-Control": "public, s-maxage=14400, stale-while-revalidate=3600"
  });
}
