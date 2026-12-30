import { dbFirst, dbRun, checkRateLimit, ensureExtendedSchema } from "../lib/db.js";
import { getClientIp, nowSec, sendJson } from "../lib/security.js";

const PLAYLIST_QUERIES = {
  trending: "top global music hits official audio",
  gaming: "cyberpunk phonk gaming music mix",
  turkce: "türkçe pop rap hit şarkılar 2025 2026",
  lofi: "lofi chill beats study relax"
};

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

function splitArtistTitle(rawTitle, channelTitle) {
  const clean = decodeHtmlEntities(rawTitle)
    .replace(/\s*\((Official\s*(Music\s*)?Video|Official\s*Audio|Lyrics?|Lyric\s*Video|Visualizer|HD|4K)\)/gi, "")
    .replace(/\s*\[(Official\s*(Music\s*)?Video|Official\s*Audio|Lyrics?)\]/gi, "")
    .trim();
  const sepIdx = clean.indexOf(" - ");
  if (sepIdx > 0 && sepIdx < clean.length - 3) {
    return {
      artist: clean.slice(0, sepIdx).trim(),
      title: clean.slice(sepIdx + 3).trim()
    };
  }
  const ch = decodeHtmlEntities(channelTitle).replace(/\s*-\s*Topic$/i, "").trim();
  return {
    artist: ch || "Sanatçı",
    title: clean || "Parça"
  };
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

async function searchYoutubeTracks(ytKey, query, maxResults = 24) {
  if (!ytKey || !query) return [];
  const searchUrl =
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10` +
    `&videoEmbeddable=true&safeSearch=none&maxResults=${Math.min(30, maxResults)}` +
    `&q=${encodeURIComponent(query)}&key=${encodeURIComponent(ytKey)}`;
  const r = await fetch(searchUrl);
  if (!r.ok) return [];
  const json = await r.json().catch(() => ({}));
  const rawItems = Array.isArray(json?.items) ? json.items : [];
  const videoIds = rawItems.map((x) => x?.id?.videoId).filter(Boolean);
  if (videoIds.length === 0) return [];

  const durationMap = {};
  try {
    const detUrl =
      `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${encodeURIComponent(videoIds.join(","))}` +
      `&key=${encodeURIComponent(ytKey)}`;
    const dr = await fetch(detUrl);
    if (dr.ok) {
      const dj = await dr.json().catch(() => ({}));
      for (const v of dj?.items || []) {
        if (v?.id && v?.contentDetails?.duration) {
          durationMap[v.id] = parseIsoDuration(v.contentDetails.duration);
        }
      }
    }
  } catch {
    // optional duration lookup
  }

  return rawItems
    .filter((item) => item?.id?.videoId && item?.snippet?.title)
    .map((item) => {
      const vid = String(item.id.videoId);
      const sn = item.snippet;
      const { artist, title } = splitArtistTitle(sn.title, sn.channelTitle);
      const thumb =
        sn.thumbnails?.high?.url ||
        sn.thumbnails?.medium?.url ||
        `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      return {
        id: `yt_${vid}`,
        youtube_id: vid,
        title,
        artist,
        album: "YouTube Music",
        duration_sec: durationMap[vid] || 210,
        cover_url: thumb,
        preview_url: "",
        external_url: `https://www.youtube.com/watch?v=${vid}`,
        source: "youtube"
      };
    });
}

async function fetchDeezerFallback(playlistOrQuery, isSearch = false) {
  try {
    const url = isSearch
      ? `https://api.deezer.com/search?q=${encodeURIComponent(playlistOrQuery)}&limit=30`
      : playlistOrQuery === "gaming"
        ? "https://api.deezer.com/search?q=phonk%20cyberpunk&limit=30"
        : playlistOrQuery === "turkce"
          ? "https://api.deezer.com/search?q=turkce%20pop%20rap&limit=30"
          : playlistOrQuery === "lofi"
            ? "https://api.deezer.com/search?q=lofi%20chill%20beats&limit=30"
            : "https://api.deezer.com/chart/0/tracks?limit=30";
    const r = await fetch(url);
    if (!r.ok) return [];
    const data = await r.json().catch(() => ({}));
    return (data?.data || [])
      .filter((row) => row?.title)
      .map((row) => ({
        id: `dz_${row.id}`,
        title: String(row.title || ""),
        artist: String(row.artist?.name || "Sanatçı"),
        album: String(row.album?.title || "Single"),
        duration_sec: Number(row.duration || 180),
        cover_url: String(row.album?.cover_big || row.album?.cover_medium || ""),
        preview_url: String(row.preview || ""),
        external_url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${row.artist?.name || ""} ${row.title || ""}`)}`,
        source: "deezer"
      }));
  } catch {
    return [];
  }
}

function renderYoutubeBridgeHtml(rawVideoId) {
  const vid = String(rawVideoId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20);
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Nopus Music Stream</title>
  <style>
    html, body, #ytplayer { margin:0; padding:0; width:100%; height:100%; background:#000; overflow:hidden; }
  </style>
</head>
<body>
  <div id="ytplayer"></div>
  <script src="https://www.youtube.com/iframe_api"></script>
  <script>
    var player = null;
    var vid = ${JSON.stringify(vid)};
    var tick = null;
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
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: function(e) {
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
            }, 400);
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
  const rl = await checkRateLimit(`music_api:${ip}`, 50, 60, 180).catch(() => ({ allowed: true }));
  if (!rl.allowed) {
    return sendJson(res, 429, { error: "Çok fazla müzik isteği, lütfen biraz bekleyin." });
  }

  const ytKey = String(process.env.YOUTUBE_API_KEY || "").trim();
  const now = nowSec();

  if (action === "resolve") {
    const q = String(req.query?.q || "").trim().slice(0, 120);
    if (q.length < 2) return sendJson(res, 400, { error: "Geçersiz sorgu" });
    const cacheKey = `yt_resolve:${q.toLowerCase()}`;
    const cached = await readMusicCache(cacheKey, now);
    if (cached) {
      res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=3600");
      return sendJson(res, 200, cached);
    }
    const found = await searchYoutubeTracks(ytKey, q, 3);
    const pick = found[0] || null;
    const result = {
      ok: Boolean(pick?.youtube_id),
      youtube_id: pick?.youtube_id || "",
      duration_sec: pick?.duration_sec || 0
    };
    if (result.ok) {
      await writeMusicCache(cacheKey, result, 86400 * 30, now);
    }
    res.setHeader("Cache-Control", "public, s-maxage=43200, stale-while-revalidate=3600");
    return sendJson(res, 200, result);
  }

  if (action === "search") {
    const q = String(req.query?.q || "").trim().slice(0, 120);
    if (q.length < 2) {
      return sendJson(res, 200, { ok: true, items: [] });
    }
    const cacheKey = `yt_search:${q.toLowerCase()}`;
    const cached = await readMusicCache(cacheKey, now);
    if (cached?.items?.length) {
      res.setHeader("Cache-Control", "public, s-maxage=21600, stale-while-revalidate=3600");
      return sendJson(res, 200, cached);
    }
    let items = await searchYoutubeTracks(ytKey, q, 22);
    if (items.length === 0) {
      items = await fetchDeezerFallback(q, true);
    }
    const payload = { ok: true, youtube_configured: Boolean(ytKey), items };
    if (items.length > 0) {
      await writeMusicCache(cacheKey, payload, 86400 * 7, now);
    }
    res.setHeader("Cache-Control", "public, s-maxage=21600, stale-while-revalidate=3600");
    return sendJson(res, 200, payload);
  }

  // action === "catalog"
  const playlist = String(req.query?.playlist || "trending").trim().toLowerCase();
  const safePlaylist = Object.prototype.hasOwnProperty.call(PLAYLIST_QUERIES, playlist) ? playlist : "trending";
  const cacheKey = `yt_pl:${safePlaylist}`;
  const cached = await readMusicCache(cacheKey, now);
  if (cached?.items?.length) {
    res.setHeader("Cache-Control", "public, s-maxage=21600, stale-while-revalidate=3600");
    return sendJson(res, 200, cached);
  }

  let items = await searchYoutubeTracks(ytKey, PLAYLIST_QUERIES[safePlaylist], 24);
  if (items.length === 0) {
    items = await fetchDeezerFallback(safePlaylist, false);
  }
  const payload = { ok: true, youtube_configured: Boolean(ytKey), items };
  if (items.length > 0) {
    await writeMusicCache(cacheKey, payload, 43200, now);
  }
  res.setHeader("Cache-Control", "public, s-maxage=21600, stale-while-revalidate=3600");
  return sendJson(res, 200, payload);
}
