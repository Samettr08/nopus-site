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

async function probeUrlReachable(url, timeoutMs = 2400) {
  try {
    const r = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://api.nopusdevelopment.com.tr/"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    return r.ok;
  } catch {
    return false;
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
    if (!tmdbConfigured || !/^tt\d+$/i.test(imdbId)) return "";
    const found = await fetchTmdbJson(`/find/${imdbId}?external_source=imdb_id`);
    if (preferredKind === "movie") {
      return String(found?.movie_results?.[0]?.id || found?.tv_results?.[0]?.id || "");
    }
    return String(found?.tv_results?.[0]?.id || found?.movie_results?.[0]?.id || "");
  };

  if (action === "play") {
    let tmdbId = String(req.query?.tmdb_id || "").replace(/\D+/g, "");
    const imdbId = String(req.query?.imdb_id || "").trim();
    const kind = String(req.query?.kind || "movie").toLowerCase();
    const isSeries = kind === "tv" || kind === "anime";
    const season = Math.max(1, Math.min(60, Number(req.query?.season || 1)));
    const episode = Math.max(1, Math.min(500, Number(req.query?.episode || 1)));

    if (!tmdbId && /^tt\d+$/i.test(imdbId)) {
      tmdbId = await resolveTmdbFromImdb(imdbId, kind);
    }

    const candidates = [];
    if (tmdbId) {
      if (isSeries) {
        candidates.push(
          `https://vidlink.pro/tv/${tmdbId}/${season}/${episode}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true`,
          `https://vidfast.pro/tv/${tmdbId}/${season}/${episode}?autoPlay=true&theme=e50914`,
          `https://vidsrc.su/embed/tv/${tmdbId}/${season}/${episode}`,
          `https://vidsrc.pm/embed/tv/${tmdbId}/${season}/${episode}`
        );
      } else {
        candidates.push(
          `https://vidlink.pro/movie/${tmdbId}?primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&autoplay=true&title=true`,
          `https://vidfast.pro/movie/${tmdbId}?autoPlay=true&theme=e50914`,
          `https://vidsrc.su/embed/movie/${tmdbId}`,
          `https://vidsrc.pm/embed/movie/${tmdbId}`
        );
      }
    } else if (/^tt\d+$/i.test(imdbId)) {
      if (isSeries) {
        candidates.push(`https://vidsrc.su/embed/tv/${imdbId}/${season}/${episode}`);
      } else {
        candidates.push(`https://vidsrc.su/embed/movie/${imdbId}`);
      }
    }

    const checks = await Promise.all(candidates.map((u) => probeUrlReachable(u, 2300)));
    const liveStreams = candidates.filter((_, idx) => checks[idx]);
    const streams = liveStreams.length > 0 ? liveStreams : candidates;

    let trailerKey = "";
    if (tmdbConfigured && tmdbId) {
      const pathType = isSeries ? "tv" : "movie";
      const vidJson = await fetchTmdbJson(`/${pathType}/${tmdbId}/videos?language=en-US`);
      const ytTrailer = (vidJson?.results || []).find(
        (v) => v?.site === "YouTube" && (v?.type === "Trailer" || v?.type === "Teaser") && v?.key
      );
      if (ytTrailer?.key) trailerKey = String(ytTrailer.key);
    }

    return sendJson(
      res,
      200,
      {
        ok: streams.length > 0,
        tmdb_id: tmdbId,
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
    const imdbId = String(req.query?.imdb_id || "").trim();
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
      fetchTmdbJson(`/${pathType}/${tmdbId}?language=tr-TR&append_to_response=credits,videos,similar`),
      fetchTmdbJson(`/${pathType}/${tmdbId}/videos?language=en-US`)
    ]);
    if (!trData) {
      return sendJson(res, 200, { ok: true, tmdb_id: tmdbId, detail: null });
    }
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
    const season = Math.max(1, Math.min(50, Number(req.query?.season || 1)));
    if (!tmdbConfigured || !tmdbId) {
      return sendJson(res, 200, { ok: true, episodes: [] });
    }
    try {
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
      return sendJson(
        res,
        200,
        { ok: true, episodes },
        { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600" }
      );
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

      for (const [idx, m] of (cmSeries?.metas || []).slice(0, 24).entries()) pushMeta(m, "tv", idx + 1);
      for (const [idx, m] of (cmMovies?.metas || []).slice(0, 24).entries()) pushMeta(m, "movie", idx + 1);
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
