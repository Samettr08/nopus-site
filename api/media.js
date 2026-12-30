import { dbQuery, ensureExtendedSchema, checkRateLimit } from "../lib/db.js";
import { getClientIp, sendJson } from "../lib/security.js";

function mapTmdbItem(raw, kindOverride = "") {
  const mediaType = kindOverride || raw.media_type || (raw.first_air_date ? "tv" : "movie");
  const isAnime =
    mediaType === "tv" &&
    Array.isArray(raw.genre_ids) &&
    raw.genre_ids.includes(16) &&
    (raw.original_language === "ja" || raw.original_language === "ko");
  const kind = mediaType === "movie" ? "movie" : isAnime ? "anime" : "tv";
  const title = raw.title || raw.name || raw.original_title || raw.original_name || "";
  const poster = raw.poster_path ? `https://image.tmdb.org/t/p/w500${raw.poster_path}` : "";
  const backdrop = raw.backdrop_path ? `https://image.tmdb.org/t/p/original${raw.backdrop_path}` : poster;
  const dateStr = raw.release_date || raw.first_air_date || "";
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
    rating: typeof raw.vote_average === "number" ? Number(raw.vote_average.toFixed(1)) : undefined,
    genres: isAnime ? ["Anime", "Animasyon"] : kind === "movie" ? ["Film"] : ["Dizi"],
    maturity: raw.adult ? "18+" : "16+"
  };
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
  const rl = await checkRateLimit(`media_api:${ip}`, 90, 60, 120).catch(() => ({ allowed: true }));
  if (!rl.allowed) {
    return sendJson(res, 429, { error: "Çok fazla istek, lütfen biraz bekleyin." });
  }

  const action = String(req.query?.action || "browse").trim().toLowerCase();
  const tmdbKey = String(process.env.TMDB_API_KEY || "").trim();

  if (action === "season") {
    const tmdbId = String(req.query?.tmdb_id || "").replace(/\D+/g, "");
    const season = Math.max(1, Math.min(50, Number(req.query?.season || 1)));
    if (!tmdbKey || !tmdbId) {
      return sendJson(res, 200, { ok: true, episodes: [] });
    }
    try {
      const r = await fetch(
        `https://api.themoviedb.org/3/tv/${tmdbId}/season/${season}?api_key=${encodeURIComponent(tmdbKey)}&language=tr-TR`
      );
      const data = await r.json();
      const episodes = Array.isArray(data?.episodes)
        ? data.episodes.map((ep) => ({
            episode_number: Number(ep.episode_number || 1),
            name: String(ep.name || `${ep.episode_number}. Bölüm`),
            overview: String(ep.overview || ""),
            still_url: ep.still_path ? `https://image.tmdb.org/t/p/w500${ep.still_path}` : "",
            air_date: String(ep.air_date || ""),
            runtime: Number(ep.runtime || 0) || undefined
          }))
        : [];
      res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=600");
      return sendJson(res, 200, { ok: true, episodes });
    } catch {
      return sendJson(res, 200, { ok: true, episodes: [] });
    }
  }

  const items = [];
  try {
    await ensureExtendedSchema();
    const customRows = await dbQuery(
      `SELECT id, title, kind, overview, poster_url, backdrop_url, tmdb_id, imdb_id, stream_url, year, genres
       FROM community_media ORDER BY id DESC LIMIT 40`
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
    // community_media table is optional until initialized
  }

  if (tmdbKey) {
    try {
      if (action === "search") {
        const q = String(req.query?.q || "").trim();
        if (q.length >= 2) {
          const r = await fetch(
            `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(tmdbKey)}&language=tr-TR&query=${encodeURIComponent(q)}&include_adult=false`
          );
          const json = await r.json();
          for (const raw of (json?.results || []).slice(0, 18)) {
            if (raw.media_type === "movie" || raw.media_type === "tv") {
              const mapped = mapTmdbItem(raw);
              if (mapped.poster_url) items.push(mapped);
            }
          }
        }
      } else {
        const [trendTv, trendMovies] = await Promise.all([
          fetch(`https://api.themoviedb.org/3/trending/tv/week?api_key=${encodeURIComponent(tmdbKey)}&language=tr-TR`).then((x) => x.json()),
          fetch(`https://api.themoviedb.org/3/trending/movie/week?api_key=${encodeURIComponent(tmdbKey)}&language=tr-TR`).then((x) => x.json())
        ]);
        for (const [idx, raw] of (trendTv?.results || []).slice(0, 12).entries()) {
          const mapped = mapTmdbItem(raw, "tv");
          if (idx < 10) mapped.top10_rank = idx + 1;
          if (mapped.poster_url) items.push(mapped);
        }
        for (const [idx, raw] of (trendMovies?.results || []).slice(0, 12).entries()) {
          const mapped = mapTmdbItem(raw, "movie");
          if (idx < 10) mapped.top10_rank = idx + 1;
          if (mapped.poster_url) items.push(mapped);
        }
      }
    } catch {
      // Continue to keyless Cinemeta / AniList fallback below
    }
  }

  // Keyless Cinemeta (Movies + Series) & AniList feeds when TMDB is not configured or to enrich browse catalog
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
    const pushMeta = (m, kind, rank) => {
      if (!m?.name || !m?.poster) return;
      const key = `${kind}_${String(m.name).toLowerCase()}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      items.push({
        id: `cinemeta_${kind}_${m.imdb_id || m.id || items.length}`,
        imdb_id: String(m.imdb_id || m.id || ""),
        kind,
        title: String(m.name || ""),
        overview: String(m.description || "").trim(),
        poster_url: String(m.poster || ""),
        backdrop_url: String(m.background || m.poster || ""),
        year: String(m.releaseInfo || "").slice(0, 4),
        rating: m.imdbRating ? Number(m.imdbRating) : undefined,
        genres: Array.isArray(m.genres) && m.genres.length > 0 ? m.genres.slice(0, 3) : [kind === "movie" ? "Film" : "Dizi"],
        top10_rank: rank && rank <= 10 ? rank : undefined,
        maturity: "16+"
      });
    };

    for (const [idx, m] of (cmSeries?.metas || []).slice(0, 28).entries()) {
      pushMeta(m, "tv", idx + 1);
    }
    for (const [idx, m] of (cmMovies?.metas || []).slice(0, 28).entries()) {
      pushMeta(m, "movie", idx + 1);
    }
  } catch {
    // ignore public catalog errors
  }

  res.setHeader("Cache-Control", "public, s-maxage=900, stale-while-revalidate=300");
  return sendJson(res, 200, {
    ok: true,
    tmdb_configured: Boolean(tmdbKey),
    items
  });
}
