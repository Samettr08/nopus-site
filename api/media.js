import { dbQuery, ensureExtendedSchema, checkRateLimit } from "../lib/db.js";
import { getClientIp, sendJson } from "../lib/security.js";

const TMDB_GENRE_TR = {
  28: "Aksiyon",
  12: "Macera",
  16: "Animasyon",
  35: "Komedi",
  80: "Suç",
  99: "Belgesel",
  18: "Dram",
  10751: "Aile",
  14: "Fantastik",
  36: "Tarih",
  27: "Korku",
  10402: "Müzik",
  9648: "Gizem",
  10749: "Romantik",
  878: "Bilim Kurgu",
  53: "Gerilim",
  10752: "Savaş",
  37: "Vahşi Batı",
  10759: "Aksiyon & Macera",
  10765: "Bilim Kurgu & Fantazi"
};

function mapTmdbItem(raw, kindOverride = "", extraBadge = "") {
  const mediaType = kindOverride || raw.media_type || (raw.first_air_date ? "tv" : "movie");
  const isAnime =
    mediaType === "tv" &&
    Array.isArray(raw.genre_ids) &&
    raw.genre_ids.includes(16) &&
    (raw.original_language === "ja" || raw.original_language === "ko");
  const kind = mediaType === "movie" ? "movie" : isAnime ? "anime" : "tv";
  const title = raw.title || raw.name || raw.original_title || raw.original_name || "";
  const poster = raw.poster_path ? `https://image.tmdb.org/t/p/w500${raw.poster_path}` : "";
  const backdrop = raw.backdrop_path
    ? `https://image.tmdb.org/t/p/original${raw.backdrop_path}`
    : poster;
  const dateStr = raw.release_date || raw.first_air_date || "";

  let genres = [];
  if (Array.isArray(raw.genres) && raw.genres.length > 0) {
    genres = raw.genres.map((g) => TMDB_GENRE_TR[g.id] || g.name).filter(Boolean).slice(0, 3);
  } else if (Array.isArray(raw.genre_ids) && raw.genre_ids.length > 0) {
    genres = raw.genre_ids.map((id) => TMDB_GENRE_TR[id]).filter(Boolean).slice(0, 3);
  }
  if (isAnime && !genres.includes("Anime")) {
    genres = ["Anime", ...genres.filter((g) => g !== "Animasyon")].slice(0, 3);
  }
  if (genres.length === 0) {
    genres = [kind === "movie" ? "Film" : kind === "anime" ? "Anime" : "Dizi"];
  }

  return {
    id: `tmdb_${kind}_${raw.id}`,
    tmdb_id: String(raw.id),
    kind,
    title,
    original_title: raw.original_title || raw.original_name || "",
    overview: String(raw.overview || "").trim(),
    poster_url: poster,
    backdrop_url: backdrop,
    year: dateStr ? dateStr.slice(0, 4) : "",
    rating: typeof raw.vote_average === "number" && raw.vote_average > 0
      ? Number(raw.vote_average.toFixed(1))
      : undefined,
    genres,
    maturity: raw.adult ? "18+" : "16+",
    source_badge: extraBadge || undefined
  };
}

async function probeUrlReachable(url, timeoutMs = 2800) {
  try {
    const r = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": "https://api.nopusdevelopment.com.tr/"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) return false;
    const xfo = String(r.headers.get("x-frame-options") || "").toLowerCase();
    if (xfo.includes("deny") || xfo.includes("sameorigin")) return false;
    const csp = String(r.headers.get("content-security-policy") || "").toLowerCase();
    if (csp.includes("frame-ancestors 'none'") || csp.includes("frame-ancestors 'self'")) return false;
    const cfMit = String(r.headers.get("cf-mitigated") || "").toLowerCase();
    if (cfMit.includes("challenge")) return false;
    const ct = String(r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) {
      const snippet = (await r.text().catch(() => "")).slice(0, 10000).toLowerCase();
      if (
        !snippet.trim() ||
        snippet.includes("this domain is for sale") ||
        snippet.includes("domain is for sale") ||
        snippet.includes("buy this domain") ||
        snippet.includes("no available servers") ||
        snippet.includes("we couldn't find this content") ||
        snippet.includes("attention required! | cloudflare") ||
        snippet.includes("sorry, you have been blocked") ||
        snippet.includes("error code 520") ||
        snippet.includes("cf-error-details") ||
        snippet.includes("<title>404") ||
        snippet.includes("page could not be found") ||
        snippet.includes("403 forbidden")
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

const ALLOWED_SUB_HOST_RE = /^([a-z0-9-]+\.)*(strem\.io|opensubtitles\.org|subdl\.com|yifysubtitles\.ch)$/i;

function isAllowedSubUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" && ALLOWED_SUB_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

function srtToWebVtt(rawText) {
  const clean = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  if (/^WEBVTT/m.test(clean.slice(0, 32))) return clean;
  const body = clean
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
    .replace(/\{\\an\d+\}/g, "");
  return `WEBVTT\n\n${body}`;
}

async function fetchTurkishSubProxyUrl(imdbId, kind, season, episode) {
  if (!imdbId || !/^tt\d+$/i.test(imdbId)) return "";
  try {
    const stremType = kind === "movie" ? "movie" : "series";
    const idSlug = kind === "movie" ? imdbId : `${imdbId}:${Number(season || 1)}:${Number(episode || 1)}`;
    const r = await fetch(`https://opensubtitles-v3.strem.io/subtitles/${stremType}/${idSlug}.json`, {
      headers: { "User-Agent": "NopusLauncher/1.3.9" },
      signal: AbortSignal.timeout(2600)
    });
    if (!r.ok) return "";
    const json = await r.json().catch(() => null);
    const subs = Array.isArray(json?.subtitles) ? json.subtitles : [];
    const tr = subs.find((s) => /^(tr|tur)$/i.test(String(s?.lang || "")));
    if (!tr || !tr.url || !isAllowedSubUrl(tr.url)) return "";
    return `https://api.nopusdevelopment.com.tr/api/media?action=sub&src=${encodeURIComponent(tr.url)}`;
  } catch {
    return "";
  }
}

async function resolveAnimeMalId(tmdbId) {
  if (!tmdbId) return "";
  try {
    const r = await fetch(`https://api.ani.zip/mappings?themoviedb_id=${encodeURIComponent(String(tmdbId))}`, {
      headers: { "User-Agent": "NopusLauncher/1.3.9" },
      signal: AbortSignal.timeout(2200)
    });
    if (!r.ok) return "";
    const json = await r.json().catch(() => null);
    return json?.mal_id ? String(json.mal_id) : "";
  } catch {
    return "";
  }
}

export default async function handler(req, res) {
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
  const rl = await checkRateLimit(`media_api:${ip}`, 140, 60, 120).catch(() => ({ allowed: true }));
  if (!rl.allowed) {
    return sendJson(res, 429, { error: "Çok fazla istek, lütfen biraz bekleyin." });
  }

  const action = String(req.query?.action || "browse").trim().toLowerCase();
  const category = String(req.query?.category || "home").trim().toLowerCase();
  const page = Math.max(1, Math.min(20, Number(req.query?.page || 1)));

  if (action === "sub") {
    const src = String(req.query?.src || "").trim();
    if (!isAllowedSubUrl(src)) {
      return sendJson(res, 400, { ok: false, error: "Geçersiz altyazı kaynağı." });
    }
    try {
      const upstream = await fetch(src, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
        },
        signal: AbortSignal.timeout(5000)
      });
      if (!upstream.ok) {
        return sendJson(res, 502, { ok: false, error: "Altyazı alınamadı." });
      }
      const rawText = await upstream.text();
      const vtt = srtToWebVtt(rawText);
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=3600");
      return res.status(200).send(vtt);
    } catch {
      return sendJson(res, 504, { ok: false, error: "Altyazı zaman aşımı." });
    }
  }

  const tmdbKey = String(process.env.TMDB_API_KEY || "").trim();
  const tmdbToken = String(process.env.TMDB_READ_TOKEN || "").trim();
  const tmdbConfigured = Boolean(tmdbKey || tmdbToken);

  const fetchTmdbJson = async (pathAndQuery) => {
    if (!tmdbConfigured) return null;
    const sep = pathAndQuery.includes("?") ? "&" : "?";
    const url = tmdbKey
      ? `https://api.themoviedb.org/3${pathAndQuery}${sep}api_key=${encodeURIComponent(tmdbKey)}`
      : `https://api.themoviedb.org/3${pathAndQuery}`;
    const headers = tmdbToken && !tmdbKey ? { Authorization: `Bearer ${tmdbToken}` } : {};
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return r.json().catch(() => null);
  };

  const resolveTmdbFromImdb = async (imdbId, preferredKind) => {
    if (!/^tt\d+$/i.test(imdbId)) return "";
    if (tmdbConfigured) {
      const found = await fetchTmdbJson(`/find/${imdbId}?external_source=imdb_id`);
      const tmdbHit =
        preferredKind === "movie"
          ? String(found?.movie_results?.[0]?.id || found?.tv_results?.[0]?.id || "")
          : String(found?.tv_results?.[0]?.id || found?.movie_results?.[0]?.id || "");
      if (tmdbHit) return tmdbHit;
    }
    const order = preferredKind === "movie" ? ["movie", "series"] : ["series", "movie"];
    for (const ctype of order) {
      try {
        const cr = await fetch(`https://v3-cinemeta.strem.io/meta/${ctype}/${imdbId}.json`, {
          headers: { "User-Agent": "NopusLauncher/1.3.9" },
          signal: AbortSignal.timeout(2500)
        });
        if (!cr.ok) continue;
        const cjson = await cr.json().catch(() => null);
        const mid = String(cjson?.meta?.moviedb_id || "").replace(/\D+/g, "");
        if (mid) return mid;
      } catch {}
    }
    return "";
  };

  if (action === "play") {
    let tmdbId = String(req.query?.tmdb_id || "").replace(/\D+/g, "");
    let imdbId = String(req.query?.imdb_id || "").trim();
    const kind = String(req.query?.kind || "movie").toLowerCase();
    const isSeries = kind === "tv" || kind === "anime";
    const isAnime = kind === "anime";
    const season = Math.max(1, Math.min(60, Number(req.query?.season || 1)));
    const episode = Math.max(1, Math.min(500, Number(req.query?.episode || 1)));

    if (!tmdbId && /^tt\d+$/i.test(imdbId)) {
      tmdbId = await resolveTmdbFromImdb(imdbId, kind);
    }

    const pathType = isSeries ? "tv" : "movie";
    if (!/^tt\d+$/i.test(imdbId) && tmdbConfigured && tmdbId) {
      const ext = await fetchTmdbJson(`/${pathType}/${tmdbId}/external_ids`);
      if (ext?.imdb_id && /^tt\d+$/i.test(String(ext.imdb_id))) {
        imdbId = String(ext.imdb_id);
      }
    }

    const [trSubProxyUrl, animeMalId, vidJson] = await Promise.all([
      fetchTurkishSubProxyUrl(imdbId, kind, season, episode),
      isAnime && tmdbId ? resolveAnimeMalId(tmdbId) : Promise.resolve(""),
      tmdbConfigured && tmdbId
        ? fetchTmdbJson(`/${pathType}/${tmdbId}/videos?language=en-US`)
        : Promise.resolve(null)
    ]);

    const vidlinkSub = trSubProxyUrl
      ? `&sub_file=${encodeURIComponent(trSubProxyUrl)}&sub_label=${encodeURIComponent("Türkçe")}`
      : "";

    const rawCandidates = [];
    if (isAnime && animeMalId) {
      rawCandidates.push(
        {
          name: "Nopus HD+",
          quality: "1080p",
          language: trSubProxyUrl ? "Türkçe Altyazı" : "Anime Altyazılı",
          url: `https://vidlink.pro/anime/${animeMalId}/${episode}/sub?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true${vidlinkSub}`
        },
        {
          name: "Nopus Anime Dub",
          quality: "1080p",
          language: "Dublaj",
          url: `https://vidlink.pro/anime/${animeMalId}/${episode}/dub?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true`
        }
      );
    }

    if (tmdbId) {
      if (isSeries) {
        rawCandidates.push(
          {
            name: "Nopus Sinema 1",
            quality: "1080p",
            language: trSubProxyUrl ? "Türkçe Altyazı" : "HD Otomatik",
            url: `https://vidlink.pro/tv/${tmdbId}/${season}/${episode}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true${vidlinkSub}`
          },
          {
            name: "Nopus Sinema 2",
            quality: "1080p HLS",
            language: "Çoklu Sunucu",
            url: `https://vidnest.org/tv/${tmdbId}/${season}/${episode}`
          },
          {
            name: "Nopus Sinema 3",
            quality: "1080p",
            language: "Hızlı Oynatıcı",
            url: `https://vidfast.vc/tv/${tmdbId}/${season}/${episode}?autoPlay=true&theme=e50914`
          },
          {
            name: "Nopus Sinema 4",
            quality: "1080p",
            language: "Çoklu Dil",
            url: `https://vidrock.net/tv/${tmdbId}/${season}/${episode}?autoplay=true`
          },
          {
            name: "Nopus Sinema 5",
            quality: "1080p",
            language: "Alternatif",
            url: `https://mapple.uk/watch/tv/${tmdbId}-${season}-${episode}?autoPlay=true`
          },
          {
            name: "Nopus Sinema 6",
            quality: "HD",
            language: "Yedek",
            url: `https://player.vidzee.wtf/embed/tv/${tmdbId}/${season}/${episode}`
          }
        );
      } else {
        rawCandidates.push(
          {
            name: "Nopus Sinema 1",
            quality: "1080p",
            language: trSubProxyUrl ? "Türkçe Altyazı" : "HD Otomatik",
            url: `https://vidlink.pro/movie/${tmdbId}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true${vidlinkSub}`
          },
          {
            name: "Nopus Sinema 2",
            quality: "1080p HLS",
            language: "Çoklu Sunucu",
            url: `https://vidnest.org/movie/${tmdbId}`
          },
          {
            name: "Nopus Sinema 3",
            quality: "1080p",
            language: "Hızlı Oynatıcı",
            url: `https://vidfast.vc/movie/${tmdbId}?autoPlay=true&theme=e50914`
          },
          {
            name: "Nopus Sinema 4",
            quality: "1080p",
            language: "Çoklu Dil",
            url: `https://vidrock.net/movie/${tmdbId}?autoplay=true`
          },
          {
            name: "Nopus Sinema 5",
            quality: "1080p",
            language: "Alternatif",
            url: `https://mapple.uk/watch/movie/${tmdbId}?autoPlay=true`
          },
          {
            name: "Nopus Sinema 6",
            quality: "HD",
            language: "Yedek",
            url: `https://player.vidzee.wtf/embed/movie/${tmdbId}`
          }
        );
      }
    } else if (/^tt\d+$/i.test(imdbId)) {
      if (isSeries) {
        rawCandidates.push(
          {
            name: "Nopus Sinema 1",
            quality: "1080p",
            language: trSubProxyUrl ? "Türkçe Altyazı" : "HD Otomatik",
            url: `https://vidlink.pro/tv/${imdbId}/${season}/${episode}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true${vidlinkSub}`
          },
          {
            name: "Nopus Sinema 2",
            quality: "1080p HLS",
            language: "Çoklu Sunucu",
            url: `https://vidnest.org/tv/${imdbId}/${season}/${episode}`
          },
          {
            name: "Nopus Sinema 3",
            quality: "1080p",
            language: "Hızlı Oynatıcı",
            url: `https://vidfast.vc/tv/${imdbId}/${season}/${episode}?autoPlay=true&theme=e50914`
          },
          {
            name: "Nopus Sinema 4",
            quality: "1080p",
            language: "Alternatif",
            url: `https://vidrock.net/tv/${imdbId}/${season}/${episode}?autoplay=true`
          },
          {
            name: "Nopus Sinema 5",
            quality: "HD",
            language: "Yedek",
            url: `https://player.vidzee.wtf/embed/tv/${imdbId}/${season}/${episode}`
          }
        );
      } else {
        rawCandidates.push(
          {
            name: "Nopus Sinema 1",
            quality: "1080p",
            language: trSubProxyUrl ? "Türkçe Altyazı" : "HD Otomatik",
            url: `https://vidlink.pro/movie/${imdbId}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true${vidlinkSub}`
          },
          {
            name: "Nopus Sinema 2",
            quality: "1080p HLS",
            language: "Çoklu Sunucu",
            url: `https://vidnest.org/movie/${imdbId}`
          },
          {
            name: "Nopus Sinema 3",
            quality: "1080p",
            language: "Hızlı Oynatıcı",
            url: `https://vidfast.vc/movie/${imdbId}?autoPlay=true&theme=e50914`
          },
          {
            name: "Nopus Sinema 4",
            quality: "1080p",
            language: "Alternatif",
            url: `https://vidrock.net/movie/${imdbId}?autoplay=true`
          },
          {
            name: "Nopus Sinema 5",
            quality: "HD",
            language: "Yedek",
            url: `https://player.vidzee.wtf/embed/movie/${imdbId}`
          }
        );
      }
    }

    const checks = await Promise.all(rawCandidates.map((c) => probeUrlReachable(c.url, 2600)));
    const liveStreams = rawCandidates.filter((_, idx) => checks[idx]);
    const streams = liveStreams.length > 0 ? liveStreams : rawCandidates;

    const ytTrailer = (vidJson?.results || []).find(
      (v) => v?.site === "YouTube" && (v?.type === "Trailer" || v?.type === "Teaser") && v?.key
    );
    const trailerKey = ytTrailer?.key ? String(ytTrailer.key) : "";

    return sendJson(
      res,
      200,
      {
        ok: streams.length > 0,
        tmdb_id: tmdbId,
        imdb_id: imdbId,
        tr_sub_available: Boolean(trSubProxyUrl),
        subtitle_url: trSubProxyUrl,
        streams,
        trailer_url: trailerKey
          ? `https://www.youtube-nocookie.com/embed/${trailerKey}?autoplay=1&rel=0`
          : ""
      },
      { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=600" }
    );
  }

  if (action === "detail") {
    let tmdbId = String(req.query?.tmdb_id || "").replace(/\D+/g, "");
    let imdbId = String(req.query?.imdb_id || "").trim();
    const kind = String(req.query?.kind || "movie").toLowerCase();
    const isSeries = kind === "tv" || kind === "anime";
    if (!tmdbId && /^tt\d+$/i.test(imdbId)) {
      tmdbId = await resolveTmdbFromImdb(imdbId, kind);
    }
    if (!tmdbConfigured || !tmdbId) {
      return sendJson(res, 200, { ok: true, tmdb_id: tmdbId || "", detail: null });
    }
    const pathType = isSeries ? "tv" : "movie";
    const [trData, enVideos] = await Promise.all([
      fetchTmdbJson(
        `/${pathType}/${tmdbId}?language=tr-TR&append_to_response=credits,videos,similar,external_ids,watch/providers`
      ),
      fetchTmdbJson(`/${pathType}/${tmdbId}/videos?language=en-US`)
    ]);
    if (!trData) {
      return sendJson(res, 200, { ok: true, tmdb_id: tmdbId, detail: null });
    }
    if (!imdbId && trData?.external_ids?.imdb_id) {
      imdbId = String(trData.external_ids.imdb_id);
    }
    const trSubUrl = await fetchTurkishSubProxyUrl(imdbId, kind, 1, 1);
    const trProviders = Array.isArray(trData?.["watch/providers"]?.results?.TR?.flatrate)
      ? trData["watch/providers"].results.TR.flatrate.map((p) => p?.provider_name).filter(Boolean).slice(0, 4)
      : [];
    const ytAll = [...(trData?.videos?.results || []), ...(enVideos?.results || [])];
    const trailer = ytAll.find(
      (v) => v?.site === "YouTube" && (v?.type === "Trailer" || v?.type === "Teaser") && v?.key
    );
    const cast = (trData?.credits?.cast || [])
      .slice(0, 8)
      .map((c) => c?.name)
      .filter(Boolean);
    const similar = (trData?.similar?.results || [])
      .slice(0, 10)
      .map((m) => mapTmdbItem(m, kind))
      .filter((m) => m.poster_url);

    return sendJson(
      res,
      200,
      {
        ok: true,
        tmdb_id: tmdbId,
        detail: {
          tmdb_id: tmdbId,
          imdb_id: imdbId || undefined,
          tr_sub_available: Boolean(trSubUrl),
          watch_providers: trProviders,
          seasons_count: Number(trData.number_of_seasons || 0) || undefined,
          runtime_min:
            Number(trData.runtime || (Array.isArray(trData.episode_run_time) ? trData.episode_run_time[0] : 0)) ||
            undefined,
          tagline: String(trData.tagline || ""),
          overview: String(trData.overview || "").trim(),
          cast,
          trailer_key: trailer?.key ? String(trailer.key) : "",
          genres: (trData.genres || []).map((g) => TMDB_GENRE_TR[g.id] || g.name).filter(Boolean),
          similar
        }
      },
      { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600" }
    );
  }

  if (action === "season") {
    const tmdbId = String(req.query?.tmdb_id || "").replace(/\D+/g, "");
    const imdbId = String(req.query?.imdb_id || "").trim();
    const season = Math.max(1, Math.min(50, Number(req.query?.season || 1)));
    try {
      if (tmdbConfigured && tmdbId) {
        const [trData, enData] = await Promise.all([
          fetchTmdbJson(`/tv/${tmdbId}/season/${season}?language=tr-TR`),
          fetchTmdbJson(`/tv/${tmdbId}/season/${season}?language=en-US`)
        ]);
        const srcEps =
          Array.isArray(trData?.episodes) && trData.episodes.length > 0
            ? trData.episodes
            : Array.isArray(enData?.episodes)
              ? enData.episodes
              : [];
        const enMap = new Map((enData?.episodes || []).map((ep) => [ep.episode_number, ep]));
        const episodes = srcEps.map((ep) => {
          const fb = enMap.get(ep.episode_number);
          const rawName = String(ep.name || fb?.name || `${ep.episode_number}. Bölüm`);
          const rawOverview = String(ep.overview || fb?.overview || "");
          return {
            episode_number: Number(ep.episode_number || 1),
            name: rawName,
            overview: rawOverview,
            still_url: ep.still_path ? `https://image.tmdb.org/t/p/w500${ep.still_path}` : "",
            air_date: String(ep.air_date || ""),
            runtime: Number(ep.runtime || fb?.runtime || 0) || undefined
          };
        });
        if (episodes.length > 0) {
          return sendJson(
            res,
            200,
            { ok: true, episodes },
            { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600" }
          );
        }
      }
      if (/^tt\d+$/i.test(imdbId)) {
        const cr = await fetch(`https://v3-cinemeta.strem.io/meta/series/${imdbId}.json`, {
          headers: { "User-Agent": "NopusLauncher/1.3.9" },
          signal: AbortSignal.timeout(2500)
        });
        if (cr.ok) {
          const cjson = await cr.json().catch(() => null);
          const vids = Array.isArray(cjson?.meta?.videos) ? cjson.meta.videos : [];
          const episodes = vids
            .filter((v) => Number(v.season || 0) === season)
            .sort((a, b) => Number(a.episode || a.number || 0) - Number(b.episode || b.number || 0))
            .map((v) => ({
              episode_number: Number(v.episode || v.number || 1),
              name: String(v.name || v.title || `${v.episode || v.number || 1}. Bölüm`),
              overview: String(v.overview || ""),
              still_url: String(v.thumbnail || ""),
              air_date: String(v.released || "").slice(0, 10)
            }));
          return sendJson(
            res,
            200,
            { ok: true, episodes },
            { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600" }
          );
        }
      }
      return sendJson(res, 200, { ok: true, episodes: [] });
    } catch {
      return sendJson(res, 200, { ok: true, episodes: [] });
    }
  }

  const items = [];
  if (page === 1 && action !== "search") {
    try {
      await ensureExtendedSchema();
      const customRows = await dbQuery(
        `SELECT id, title, kind, overview, poster_url, backdrop_url, tmdb_id, imdb_id, stream_url, year, genres
         FROM community_media ORDER BY id DESC LIMIT 30`
      ).catch(() => ({ results: [] }));
      for (const row of customRows.results || []) {
        items.push({
          id: `custom_${row.id}`,
          tmdb_id: String(row.tmdb_id || ""),
          imdb_id: String(row.imdb_id || ""),
          kind: row.kind === "movie" || row.kind === "anime" ? row.kind : "tv",
          title: String(row.title || ""),
          overview: String(row.overview || ""),
          poster_url: String(row.poster_url || ""),
          backdrop_url: String(row.backdrop_url || row.poster_url || ""),
          year: String(row.year || ""),
          genres: String(row.genres || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          custom_stream_url: String(row.stream_url || "")
        });
      }
    } catch {
      // optional table
    }
  }

  if (tmdbConfigured) {
    try {
      if (action === "search") {
        const q = String(req.query?.q || "").trim();
        if (q.length >= 2) {
          const json = await fetchTmdbJson(
            `/search/multi?language=tr-TR&query=${encodeURIComponent(q)}&include_adult=false`
          );
          for (const raw of (json?.results || []).slice(0, 24)) {
            if (raw.media_type === "movie" || raw.media_type === "tv") {
              const mapped = mapTmdbItem(raw);
              if (mapped.poster_url) items.push(mapped);
            }
          }
        }
      } else {
        const seenTmdb = new Set();
        const pushTmdb = (list, kind, withRank, badge = "") => {
          for (const [idx, raw] of (list || []).entries()) {
            const mapped = mapTmdbItem(raw, kind, badge);
            if (!mapped.poster_url || seenTmdb.has(mapped.id)) continue;
            seenTmdb.add(mapped.id);
            if (withRank && idx < 10 && page === 1) mapped.top10_rank = idx + 1;
            items.push(mapped);
          }
        };

        if (category === "tv") {
          const [p1, p2] = await Promise.all([
            fetchTmdbJson(`/trending/tv/week?language=tr-TR&page=${page}`),
            fetchTmdbJson(`/discover/tv?language=tr-TR&sort_by=popularity.desc&with_networks=213&page=${page}`)
          ]);
          pushTmdb(p1?.results, "tv", true);
          pushTmdb(p2?.results, "tv", false, "Netflix");
        } else if (category === "movie") {
          const [p1, p2] = await Promise.all([
            fetchTmdbJson(`/trending/movie/week?language=tr-TR&page=${page}`),
            fetchTmdbJson(`/movie/top_rated?language=tr-TR&page=${page}`)
          ]);
          pushTmdb(p1?.results, "movie", true);
          pushTmdb(p2?.results, "movie", false);
        } else if (category === "anime") {
          const p1 = await fetchTmdbJson(
            `/discover/tv?language=tr-TR&sort_by=popularity.desc&with_genres=16&with_original_language=ja&page=${page}`
          );
          pushTmdb(p1?.results, "anime", true);
        } else if (category === "action") {
          const [m, t] = await Promise.all([
            fetchTmdbJson(`/discover/movie?language=tr-TR&sort_by=popularity.desc&with_genres=28&page=${page}`),
            fetchTmdbJson(`/discover/tv?language=tr-TR&sort_by=popularity.desc&with_genres=10759&page=${page}`)
          ]);
          pushTmdb(m?.results, "movie", false);
          pushTmdb(t?.results, "tv", false);
        } else if (category === "scifi") {
          const [m, t] = await Promise.all([
            fetchTmdbJson(`/discover/movie?language=tr-TR&sort_by=popularity.desc&with_genres=878&page=${page}`),
            fetchTmdbJson(`/discover/tv?language=tr-TR&sort_by=popularity.desc&with_genres=10765&page=${page}`)
          ]);
          pushTmdb(m?.results, "movie", false);
          pushTmdb(t?.results, "tv", false);
        } else if (category === "horror") {
          const m = await fetchTmdbJson(
            `/discover/movie?language=tr-TR&sort_by=popularity.desc&with_genres=27&page=${page}`
          );
          pushTmdb(m?.results, "movie", false);
        } else {
          // home
          const [trendTv, trendMovies, netflixTv, animeTv, actionMovies, sciFiMovies] = await Promise.all([
            fetchTmdbJson(`/trending/tv/week?language=tr-TR&page=${page}`),
            fetchTmdbJson(`/trending/movie/week?language=tr-TR&page=${page}`),
            fetchTmdbJson(`/discover/tv?language=tr-TR&sort_by=popularity.desc&with_networks=213&page=${page}`),
            fetchTmdbJson(`/discover/tv?language=tr-TR&sort_by=popularity.desc&with_genres=16&with_original_language=ja&page=${page}`),
            fetchTmdbJson(`/discover/movie?language=tr-TR&sort_by=popularity.desc&with_genres=28&page=${page}`),
            fetchTmdbJson(`/discover/movie?language=tr-TR&sort_by=popularity.desc&with_genres=878&page=${page}`)
          ]);
          pushTmdb((trendTv?.results || []).slice(0, 14), "tv", true);
          pushTmdb((trendMovies?.results || []).slice(0, 14), "movie", true);
          pushTmdb((netflixTv?.results || []).slice(0, 12), "tv", false, "Netflix");
          pushTmdb((animeTv?.results || []).slice(0, 12), "anime", false);
          pushTmdb((actionMovies?.results || []).slice(0, 10), "movie", false);
          pushTmdb((sciFiMovies?.results || []).slice(0, 10), "movie", false);
        }
      }
    } catch {
      // Fallback to Cinemeta only if TMDB unavailable
    }
  }

  // Fallback public feed if TMDB yielded few results (resolve TMDB ID on demand when playing)
  if (items.length < 8) {
    try {
      const q = action === "search" ? String(req.query?.q || "").trim() : "";
      const movieUrl = q
        ? `https://v3-cinemeta.strem.io/catalog/movie/top/search=${encodeURIComponent(q)}.json`
        : `https://v3-cinemeta.strem.io/catalog/movie/top.json`;
      const seriesUrl = q
        ? `https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(q)}.json`
        : `https://v3-cinemeta.strem.io/catalog/series/top.json`;

      const [cmMovies, cmSeries] = await Promise.all([
        fetch(movieUrl).then((r) => (r.ok ? r.json() : { metas: [] })).catch(() => ({ metas: [] })),
        fetch(seriesUrl).then((r) => (r.ok ? r.json() : { metas: [] })).catch(() => ({ metas: [] }))
      ]);

      const seenKeys = new Set(items.map((x) => `${x.kind}_${String(x.title || "").toLowerCase()}`));
      const matchesCat = (m, kind) => {
        const genres = Array.isArray(m.genres) ? m.genres.map((g) => String(g).toLowerCase()) : [];
        if (category === "movie") return kind === "movie";
        if (category === "tv") return kind === "tv";
        if (category === "anime") return genres.some((g) => g.includes("anim"));
        if (category === "action") return genres.some((g) => g.includes("action") || g.includes("adventure"));
        if (category === "scifi") return genres.some((g) => g.includes("sci-fi") || g.includes("fantasy"));
        if (category === "horror") return genres.some((g) => g.includes("horror") || g.includes("thriller"));
        return true;
      };
      const pushMeta = (m, kind, rank) => {
        if (!m?.name || !m?.poster) return;
        const resolvedKind = category === "anime" ? "anime" : kind;
        const key = `${resolvedKind}_${String(m.name).toLowerCase()}`;
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        items.push({
          id: `cinemeta_${resolvedKind}_${m.imdb_id || m.id || items.length}`,
          imdb_id: String(m.imdb_id || m.id || ""),
          kind: resolvedKind,
          title: String(m.name || ""),
          overview: String(m.description || "").trim(),
          poster_url: String(m.poster || ""),
          backdrop_url: String(m.background || m.poster || ""),
          year: String(m.releaseInfo || "").slice(0, 4),
          rating: m.imdbRating ? Number(m.imdbRating) : undefined,
          genres: Array.isArray(m.genres) && m.genres.length > 0 ? m.genres.slice(0, 3) : [resolvedKind === "movie" ? "Film" : "Dizi"],
          top10_rank: rank && rank <= 10 ? rank : undefined,
          maturity: "16+"
        });
      };

      const seriesMetas = (cmSeries?.metas || []).filter((m) => matchesCat(m, "tv"));
      const movieMetas = (cmMovies?.metas || []).filter((m) => matchesCat(m, "movie"));
      if (category === "movie") {
        for (const [idx, m] of movieMetas.slice(0, 36).entries()) pushMeta(m, "movie", idx + 1);
      } else if (category === "tv" || category === "anime") {
        for (const [idx, m] of seriesMetas.slice(0, 30).entries()) pushMeta(m, "tv", idx + 1);
        if (category === "anime") {
          for (const [idx, m] of movieMetas.slice(0, 12).entries()) pushMeta(m, "movie", idx + 1);
        }
      } else {
        for (const [idx, m] of seriesMetas.slice(0, 24).entries()) pushMeta(m, "tv", idx + 1);
        for (const [idx, m] of movieMetas.slice(0, 24).entries()) pushMeta(m, "movie", idx + 1);
      }
    } catch {
      // ignore
    }
  }

  return sendJson(
    res,
    200,
    {
      ok: true,
      tmdb_configured: tmdbConfigured,
      page,
      category,
      items
    },
    { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=300" }
  );
}
