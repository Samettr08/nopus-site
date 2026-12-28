import { dbBatch, dbFirst, dbRun, checkRateLimit, writeAuditLog } from "../lib/db.js";
import {
  formatRemainingSeconds,
  getClientIp,
  hashPassword,
  nowSec,
  readJsonBody,
  sanitizeHwid,
  sanitizeUsername,
  sendJson,
  signJwt,
  USER_SESSION_SEC,
  verifyJwt,
  verifyLauncherSignature,
  verifyPassword
} from "../lib/security.js";

function buildUserPayload(user, now) {
  const expiresAt = Number(user.subscription_expires_at || 0);
  const isBanned = Number(user.is_banned || 0) === 1;
  const remaining = isBanned ? 0 : Math.max(0, expiresAt - now);
  return {
    id: Number(user.id),
    username: String(user.username),
    hwid: String(user.hwid),
    subscription_expires_at: expiresAt,
    remaining_seconds: remaining,
    remaining_text: isBanned ? "Hesap Yasaklandı" : formatRemainingSeconds(remaining),
    is_active: !isBanned && remaining > 0,
    is_banned: isBanned,
    ban_reason: String(user.ban_reason || ""),
    trial_granted: Number(user.trial_granted || 0) === 1,
    created_at: Number(user.created_at || 0),
    discord_url: "https://discord.gg/s6BvNHan7R"
  };
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);

  if (!["register", "login", "me", "redeem"].includes(action)) {
    return sendJson(res, 404, { error: "Bilinmeyen kimlik doğrulama işlemi" });
  }

  let body = {};
  if (req.method === "POST") {
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Geçersiz JSON gövdesi" });
    }
  } else if (req.method !== "GET" || action !== "me") {
    return sendJson(res, 405, { error: "Yalnızca POST desteklenir" });
  }

  const sigCheck = verifyLauncherSignature(req, body, `auth:${action}`);
  if (!sigCheck.ok) {
    await writeAuditLog({
      level: "security",
      eventType: "invalid_launcher_sig",
      target: `auth:${action}`,
      ip,
      hwid: String(req.headers["x-nopus-hwid"] || ""),
      detail: sigCheck.reason
    });
    return sendJson(res, 401, { error: sigCheck.reason });
  }

  const hwid = sigCheck.hwid;
  const now = nowSec();

  if (action === "register") {
    const rl = await checkRateLimit(`auth_reg:${ip}`, 10, 600, 900);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: `Çok fazla kayıt denemesi. ${rl.retryAfter} sn bekleyin.` });
    }

    const username = sanitizeUsername(body.username);
    const password = String(body.password || "");
    const reqHwid = sanitizeHwid(body.hwid || hwid);

    if (!username) {
      return sendJson(res, 400, { error: "Kullanıcı adı 3-28 karakter olmalı (harf, rakam, _, ., -)" });
    }
    if (password.length < 6 || password.length > 128) {
      return sendJson(res, 400, { error: "Şifre en az 6, en fazla 128 karakter olmalıdır" });
    }
    if (!reqHwid || reqHwid !== hwid) {
      return sendJson(res, 400, { error: "Cihaz donanım kimliği (HWID) uyuşmuyor" });
    }

    const existingHwid = await dbFirst(`SELECT id, username FROM users WHERE hwid = ?`, [hwid]);
    if (existingHwid) {
      await writeAuditLog({
        level: "warn",
        eventType: "duplicate_hwid_register",
        actor: username,
        target: existingHwid.username,
        ip,
        hwid,
        detail: "Aynı HWID ile ikinci hesap açma girişimi engellendi"
      });
      return sendJson(res, 409, {
        error: `Bu bilgisayarda zaten kayıtlı bir hesap var (${existingHwid.username}). Her cihaz yalnızca bir kez kayıt olabilir.`
      });
    }

    const usernameLower = username.toLowerCase();
    const existingUser = await dbFirst(`SELECT id FROM users WHERE username_lower = ?`, [usernameLower]);
    if (existingUser) {
      return sendJson(res, 409, { error: "Bu kullanıcı adı zaten alınmış" });
    }

    const passwordHash = hashPassword(password);
    const trialExpires = now + 86400; // İlk kayıtta 1 gün ücretsiz üyelik

    await dbRun(
      `INSERT INTO users (username, username_lower, password_hash, hwid, subscription_expires_at, is_banned, ban_reason, trial_granted, last_ip, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, '', 1, ?, ?, ?)`,
      [username, usernameLower, passwordHash, hwid, trialExpires, ip, now, now]
    );

    const created = await dbFirst(`SELECT * FROM users WHERE username_lower = ?`, [usernameLower]);
    const token = signJwt({ typ: "user", uid: created.id, usr: created.username, hwid }, USER_SESSION_SEC);

    await writeAuditLog({
      level: "info",
      eventType: "user_register",
      actor: created.username,
      target: "1 Gün Ücretsiz Deneme",
      ip,
      hwid,
      detail: `Yeni hesap HWID ile eşleşti, 24 saatlik deneme verildi`
    });

    return sendJson(res, 201, {
      ok: true,
      message: "Kayıt başarılı! 1 günlük ücretsiz deneme üyeliğiniz tanımlandı.",
      token,
      server_time: now,
      user: buildUserPayload(created, now)
    });
  }

  if (action === "login") {
    const rl = await checkRateLimit(`auth_login:${ip}`, 15, 300, 600);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: `Çok fazla giriş denemesi. ${rl.retryAfter} sn sonra tekrar deneyin.` });
    }

    const username = sanitizeUsername(body.username);
    const password = String(body.password || "");
    if (!username || !password) {
      return sendJson(res, 400, { error: "Kullanıcı adı ve şifre gereklidir" });
    }

    const user = await dbFirst(`SELECT * FROM users WHERE username_lower = ?`, [username.toLowerCase()]);
    if (!user || !verifyPassword(password, user.password_hash)) {
      await writeAuditLog({
        level: "warn",
        eventType: "user_login_fail",
        actor: username,
        ip,
        hwid,
        detail: "Hatalı kullanıcı adı veya şifre"
      });
      return sendJson(res, 401, { error: "Kullanıcı adı veya şifre hatalı" });
    }

    if (String(user.hwid) !== hwid) {
      await writeAuditLog({
        level: "security",
        eventType: "hwid_mismatch",
        actor: user.username,
        target: user.hwid,
        ip,
        hwid,
        detail: "Başka bir cihaz (HWID) üzerinden hesaba giriş denemesi"
      });
      return sendJson(res, 403, {
        error: "Bu hesap başka bir cihaza (HWID) kilitlidir. Destek için Discord sunucusuna ulaşın."
      });
    }

    if (Number(user.is_banned || 0) === 1) {
      return sendJson(res, 403, {
        error: `Hesabınız yasaklandı${user.ban_reason ? `: ${user.ban_reason}` : "."}`
      });
    }

    await dbRun(`UPDATE users SET last_ip = ?, last_seen_at = ? WHERE id = ?`, [ip, now, user.id]);
    const token = signJwt({ typ: "user", uid: user.id, usr: user.username, hwid }, USER_SESSION_SEC);

    return sendJson(res, 200, {
      ok: true,
      token,
      server_time: now,
      user: buildUserPayload(user, now)
    });
  }

  // Protected user routes (me, redeem) require Bearer JWT
  const authHdr = String(req.headers.authorization || "");
  const bearer = authHdr.startsWith("Bearer ") ? authHdr.slice(7).trim() : "";
  const claims = verifyJwt(bearer);
  if (!claims || claims.typ !== "user") {
    return sendJson(res, 401, { error: "Oturum geçersiz veya süresi doldu. Yeniden giriş yapın." });
  }
  if (String(claims.hwid) !== hwid) {
    return sendJson(res, 403, { error: "Oturum donanım kimliği eşleşmiyor" });
  }

  const user = await dbFirst(`SELECT * FROM users WHERE id = ?`, [claims.uid]);
  if (!user) {
    return sendJson(res, 401, { error: "Kullanıcı hesabı bulunamadı" });
  }
  if (String(user.hwid) !== hwid) {
    return sendJson(res, 403, { error: "Hesap HWID kilidi uyumsuz" });
  }
  if (Number(user.is_banned || 0) === 1) {
    return sendJson(res, 403, {
      error: `Hesabınız yasaklandı${user.ban_reason ? `: ${user.ban_reason}` : "."}`,
      user: buildUserPayload(user, now)
    });
  }

  if (action === "me") {
    await dbRun(`UPDATE users SET last_ip = ?, last_seen_at = ? WHERE id = ?`, [ip, now, user.id]);
    return sendJson(res, 200, {
      ok: true,
      server_time: now,
      user: buildUserPayload(user, now)
    });
  }

  // action === "redeem"
  const rlRedeem = await checkRateLimit(`redeem:${user.id}:${hwid}`, 10, 300, 600);
  if (!rlRedeem.allowed) {
    return sendJson(res, 429, { error: `Çok fazla anahtar denemesi. ${rlRedeem.retryAfter} sn bekleyin.` });
  }

  const rawCode = String(body.code || "").trim();
  if (!rawCode || rawCode.length < 3 || rawCode.length > 64) {
    return sendJson(res, 400, { error: "Geçerli bir lisans anahtarı girin" });
  }

  const keyRow = await dbFirst(`SELECT * FROM license_keys WHERE code = ?`, [rawCode]);
  if (!keyRow) {
    await writeAuditLog({
      level: "warn",
      eventType: "key_redeem_invalid",
      actor: user.username,
      target: rawCode,
      ip,
      hwid,
      detail: "Geçersiz anahtar denemesi"
    });
    return sendJson(res, 404, { error: "Lisans anahtarı bulunamadı veya geçersiz" });
  }

  if (Number(keyRow.is_revoked || 0) === 1) {
    return sendJson(res, 403, { error: "Bu lisans anahtarı yönetici tarafından iptal edilmiş" });
  }

  if (keyRow.key_type === "individual") {
    if (Number(keyRow.use_count || 0) >= 1) {
      await writeAuditLog({
        level: "warn",
        eventType: "key_reuse_blocked",
        actor: user.username,
        target: keyRow.code,
        ip,
        hwid,
        detail: `Kullanılmış bireysel anahtarı ${user.username} tekrar denedi (kilitli HWID: ${keyRow.bound_hwid || ""})`
      });
      return sendJson(res, 409, {
        error: "Bu key kullanılmış! Bireysel anahtarlar tek cihaza (HWID) özeldir ve tekrar kullanılamaz."
      });
    }
  } else if (keyRow.key_type === "top") {
    const maxUses = Number(keyRow.max_uses || 0);
    if (maxUses > 0 && Number(keyRow.use_count || 0) >= maxUses) {
      return sendJson(res, 409, { error: "Bu Top Key'in kullanım limiti dolmuş" });
    }
    const alreadyUsedByUser = await dbFirst(
      `SELECT id FROM key_redemptions WHERE key_id = ? AND user_id = ?`,
      [keyRow.id, user.id]
    );
    if (alreadyUsedByUser) {
      return sendJson(res, 409, { error: "Bu Top Key'i hesabınızda zaten kullandınız" });
    }
  }

  const baseTime = Math.max(now, Number(user.subscription_expires_at || 0));
  const newExpires = baseTime + Number(keyRow.duration_seconds || 0);

  // Optimistic lock update to prevent race-condition double spend
  const batchRes = await dbBatch([
    {
      sql: `UPDATE license_keys
            SET use_count = use_count + 1,
                bound_hwid = CASE WHEN key_type = 'individual' THEN ? ELSE bound_hwid END
            WHERE id = ? AND use_count = ? AND is_revoked = 0`,
      params: [hwid, keyRow.id, keyRow.use_count]
    },
    {
      sql: `INSERT INTO key_redemptions (key_id, user_id, hwid, redeemed_at, granted_until)
            VALUES (?, ?, ?, ?, ?)`,
      params: [keyRow.id, user.id, hwid, now, newExpires]
    },
    {
      sql: `UPDATE users SET subscription_expires_at = ?, last_ip = ?, last_seen_at = ? WHERE id = ?`,
      params: [newExpires, ip, now, user.id]
    }
  ]);

  const updatedKeyChanges = Number(batchRes?.[0]?.meta?.changes || 0);
  if (updatedKeyChanges === 0) {
    return sendJson(res, 409, { error: "Bu key az önce kullanıldı. Lütfen tekrar kontrol edin." });
  }

  const refreshedUser = await dbFirst(`SELECT * FROM users WHERE id = ?`, [user.id]);

  await writeAuditLog({
    level: "info",
    eventType: "key_redeem",
    actor: user.username,
    target: `${keyRow.code} (${keyRow.key_type})`,
    ip,
    hwid,
    detail: `Süre tanımlandı: +${formatRemainingSeconds(keyRow.duration_seconds)} (Sunucuda başlatıldı)`
  });

  return sendJson(res, 200, {
    ok: true,
    message: `Anahtar başarıyla aktive edildi! (+${formatRemainingSeconds(keyRow.duration_seconds)})`,
    granted_seconds: Number(keyRow.duration_seconds),
    server_time: now,
    user: buildUserPayload(refreshedUser, now)
  });
}
