import { dbFirst, dbQuery, dbRun, checkRateLimit, ensureExtendedSchema, writeAuditLog } from "../lib/db.js";
import { fetchSteamAppDetails } from "../lib/luaParser.js";
import {
  getClientIp,
  nowSec,
  readJsonBody,
  sendJson,
  verifyJwt,
  verifyLauncherSignature
} from "../lib/security.js";

async function authenticateActiveUser(req, sigHwid) {
  const authHdr = String(req.headers.authorization || "");
  const bearer = authHdr.startsWith("Bearer ") ? authHdr.slice(7).trim() : "";
  const claims = verifyJwt(bearer);
  if (!claims || claims.typ !== "user") {
    return { error: { status: 401, message: "Oturum gerekli. Lütfen NopusLauncher hesabınıza giriş yapın." } };
  }
  if (String(claims.hwid) !== sigHwid) {
    return { error: { status: 403, message: "HWID oturum doğrulaması başarısız" } };
  }
  const user = await dbFirst(`SELECT * FROM users WHERE id = ?`, [claims.uid]);
  if (!user || String(user.hwid) !== sigHwid) {
    return { error: { status: 403, message: "Hesap donanım eşleşmesi geçersiz" } };
  }
  if (Number(user.is_banned || 0) === 1) {
    return { error: { status: 403, message: `Hesabınız yasaklı${user.ban_reason ? `: ${user.ban_reason}` : ""}` } };
  }
  return { user };
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);
  const now = nowSec();

  if (!["list", "lookup", "request", "telemetry", "grant", "sync-grants"].includes(action)) {
    return sendJson(res, 404, { error: "Bilinmeyen katalog işlemi" });
  }

  let body = {};
  if (req.method === "POST") {
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Geçersiz JSON gövdesi" });
    }
  }

  // "list" returns public summary metadata of community games (NEVER keys/lua)
  if (action === "list" && req.method === "GET") {
    const rlList = await checkRateLimit(`catalog_list:${ip}`, 90, 60, 120);
    if (!rlList.allowed) {
      return sendJson(res, 429, { error: `Çok fazla katalog isteği. ${rlList.retryAfter} sn bekleyin.` });
    }
    const rows = await dbQuery(
      `SELECT appid, name, header_image, short_description, genres, depot_count, dlc_count, updated_at
       FROM community_games ORDER BY updated_at DESC LIMIT 250`
    );
    return sendJson(res, 200, { ok: true, games: rows.results }, {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=180"
    });
  }

  const sigCheck = await verifyLauncherSignature(req, body, `catalog:${action}`);
  if (!sigCheck.ok) {
    const rlSigFail = await checkRateLimit(`sigfail_cat:${ip}`, 25, 120, 300);
    if (!rlSigFail.allowed) {
      return sendJson(res, 429, { error: "Çok fazla geçersiz imza isteği. Lütfen daha sonra tekrar deneyin." });
    }
    await writeAuditLog({
      level: "security",
      eventType: "invalid_launcher_sig",
      target: `catalog:${action}`,
      ip,
      hwid: String(req.headers["x-nopus-hwid"] || ""),
      detail: sigCheck.reason
    });
    return sendJson(res, 401, { error: sigCheck.reason });
  }
  const hwid = sigCheck.hwid;

  if (action === "telemetry") {
    const rlTel = await checkRateLimit(`tel:${ip}:${hwid}`, 20, 300, 600);
    if (!rlTel.allowed) {
      return sendJson(res, 429, { error: `Telemetri hız sınırı aşıldı. ${rlTel.retryAfter} sn bekleyin.` });
    }
    const eventType = String(body.event_type || "client_telemetry").slice(0, 64);
    const detail = String(body.detail || "").slice(0, 400);
    const actor = String(body.username || "").slice(0, 64);
    await writeAuditLog({
      level: "security",
      eventType,
      actor,
      target: "anti_tamper",
      ip,
      hwid,
      detail
    });
    return sendJson(res, 200, { ok: true });
  }

  const auth = await authenticateActiveUser(req, hwid);
  if (auth.error) {
    return sendJson(res, auth.error.status, { error: auth.error.message });
  }
  const user = auth.user;
  await ensureExtendedSchema();

  if (action === "grant") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const appid = Number(body.appid || 0);
    const op = String(body.op || "add").toLowerCase().trim();
    const gameName = String(body.game_name || "").trim().slice(0, 140);

    if (!Number.isInteger(appid) || appid <= 0) {
      return sendJson(res, 400, { error: "Geçersiz AppID" });
    }

    if (op === "remove") {
      await dbRun(`DELETE FROM user_game_grants WHERE user_id = ? AND appid = ?`, [user.id, appid]);
      return sendJson(res, 200, { ok: true, granted: false, appid });
    }

    if (Number(user.subscription_expires_at || 0) <= now) {
      return sendJson(res, 402, {
        error: "Abonelik süreniz doldu (0 gün kaldı). Uygulama içinden oyun ekleme yetkisi verilmedi.",
        subscription_expired: true
      });
    }

    await dbRun(
      `INSERT INTO user_game_grants (user_id, hwid, appid, game_name, granted_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, appid) DO UPDATE SET hwid = excluded.hwid, game_name = excluded.game_name, granted_at = excluded.granted_at`,
      [user.id, hwid, appid, gameName, now]
    );
    return sendJson(res, 200, { ok: true, granted: true, appid, hwid });
  }

  if (action === "sync-grants") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const isActive = Number(user.is_banned || 0) === 0 && Number(user.subscription_expires_at || 0) > now;
    const rows = await dbQuery(
      `SELECT appid FROM user_game_grants WHERE user_id = ? AND hwid = ? ORDER BY granted_at DESC LIMIT 500`,
      [user.id, hwid]
    );
    const authorizedAppids = rows.results.map((r) => String(r.appid));
    const removedUnauthorized = Array.isArray(body.unauthorized_removed)
      ? body.unauthorized_removed.slice(0, 30).map((x) => String(x))
      : [];
    if (removedUnauthorized.length > 0) {
      await writeAuditLog({
        level: "security",
        eventType: isActive ? "unauthorized_manual_lua_removed" : "expired_lua_revoked",
        actor: user.username,
        target: removedUnauthorized.join(", ").slice(0, 128),
        ip,
        hwid,
        detail: isActive
          ? `Sunucu izni olmayan manuel .lua dosyaları temizlendi: ${removedUnauthorized.join(", ")}`
          : `Abonelik süresi dolduğu için stplug-in dosyaları iptal edildi: ${removedUnauthorized.join(", ")}`
      });
    }
    return sendJson(res, 200, {
      ok: true,
      active: isActive,
      hwid,
      server_time: now,
      remaining_seconds: isActive ? Math.max(0, Number(user.subscription_expires_at || 0) - now) : 0,
      authorized_appids: isActive ? authorizedAppids : []
    });
  }

  if (action === "lookup") {
    // Require non-expired subscription to receive any community .lua / depot keys
    if (Number(user.subscription_expires_at || 0) <= now) {
      return sendJson(res, 402, {
        error: "Abonelik süreniz doldu (0 gün kaldı). Oyun ekleyebilmek ve indirebilmek için lütfen bir lisans anahtarı aktive edin.",
        subscription_expired: true
      });
    }

    const appid = Number(req.query?.appid || body.appid || 0);
    if (!Number.isInteger(appid) || appid <= 0) {
      return sendJson(res, 400, { error: "Geçersiz AppID" });
    }

    const game = await dbFirst(`SELECT * FROM community_games WHERE appid = ?`, [appid]);
    if (!game) {
      return sendJson(res, 200, { ok: true, found: false, appid });
    }

    let depots = [];
    let dlcs = [];
    try { depots = JSON.parse(game.depots_json || "[]"); } catch {}
    try { dlcs = JSON.parse(game.dlcs_json || "[]"); } catch {}

    // Record server-side authorization grant so nopus.dll knows this game came via the app
    await dbRun(
      `INSERT INTO user_game_grants (user_id, hwid, appid, game_name, granted_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, appid) DO UPDATE SET hwid = excluded.hwid, game_name = excluded.game_name, granted_at = excluded.granted_at`,
      [user.id, hwid, appid, String(game.name || ""), now]
    );

    return sendJson(res, 200, {
      ok: true,
      found: true,
      appid: Number(game.appid),
      name: game.name,
      header_image: game.header_image,
      short_description: game.short_description,
      genres: game.genres,
      lua_content: game.lua_content,
      depots,
      dlcs,
      updated_at: Number(game.updated_at || 0)
    });
  }

  // action === "request" (user requests missing game -> appears on /log)
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "POST gerekli" });
  }
  const rlReq = await checkRateLimit(`req_game:${user.id}`, 12, 300, 600);
  if (!rlReq.allowed) {
    return sendJson(res, 429, { error: `Çok fazla istek gönderildi. ${rlReq.retryAfter} sn bekleyin.` });
  }

  const appid = Number(body.appid || 0);
  let gameName = String(body.game_name || "").trim().slice(0, 120);
  const note = String(body.note || "").trim().slice(0, 200);

  if (!Number.isInteger(appid) || appid <= 0) {
    return sendJson(res, 400, { error: "Geçerli bir Steam AppID belirtin" });
  }

  const alreadyInDb = await dbFirst(`SELECT appid, name FROM community_games WHERE appid = ?`, [appid]);
  if (alreadyInDb) {
    return sendJson(res, 200, {
      ok: true,
      already_available: true,
      message: `${alreadyInDb.name} zaten bulut veritabanında mevcut! Kütüphaneye doğrudan ekleyebilirsiniz.`
    });
  }

  if (!gameName || gameName === `App ${appid}`) {
    const info = await fetchSteamAppDetails(appid);
    if (info?.name) gameName = info.name;
  }
  if (!gameName) gameName = `Steam App ${appid}`;

  const dupPending = await dbFirst(
    `SELECT id FROM game_requests WHERE appid = ? AND hwid = ? AND status = 'pending'`,
    [appid, hwid]
  );
  if (dupPending) {
    return sendJson(res, 200, {
      ok: true,
      already_requested: true,
      message: `${gameName} (${appid}) için zaten bekleyen bir isteğiniz bulunuyor.`
    });
  }

  await dbRun(
    `INSERT INTO game_requests (appid, game_name, requested_by, hwid, source_ip, status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [appid, gameName, user.username, hwid, ip, note, now, now]
  );

  await writeAuditLog({
    level: "info",
    eventType: "game_request",
    actor: user.username,
    target: `${gameName} (${appid})`,
    ip,
    hwid,
    detail: note || "Kullanıcı eksik oyun isteği gönderdi"
  });

  return sendJson(res, 201, {
    ok: true,
    message: `${gameName} (${appid}) topluluk istek listesine gönderildi! Yönetici eklediğinde kullanılabilir olacak.`
  });
}
