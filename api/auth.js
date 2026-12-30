import crypto from "crypto";
import { dbBatch, dbFirst, dbQuery, dbRun, checkRateLimit, ensureExtendedSchema, getSiteConfig, writeAuditLog } from "../lib/db.js";
import {
  clearWebUserCookieHeader,
  formatRemainingSeconds,
  getClientIp,
  hashPassword,
  issueWebUserCookieHeader,
  nowSec,
  readJsonBody,
  requireWebUserSession,
  sanitizeHwid,
  sanitizeImageDataUrl,
  sanitizeUsername,
  sendJson,
  signJwt,
  UNLIMITED_EXPIRES_AT,
  UNLIMITED_THRESHOLD_SEC,
  USER_SESSION_SEC,
  verifyJwt,
  verifyLauncherSignature,
  verifyPassword
} from "../lib/security.js";

function buildUserPayload(user, now) {
  const expiresAt = Number(user.subscription_expires_at || 0);
  const isBanned = Number(user.is_banned || 0) === 1;
  const remaining = isBanned ? 0 : Math.max(0, expiresAt - now);
  const isUnlimited = !isBanned && (expiresAt >= UNLIMITED_EXPIRES_AT || remaining >= UNLIMITED_THRESHOLD_SEC);
  return {
    id: Number(user.id),
    username: String(user.username),
    hwid: String(user.hwid),
    subscription_expires_at: expiresAt,
    remaining_seconds: remaining,
    remaining_text: isBanned ? "Hesap Yasaklandı" : (isUnlimited ? "∞ Sınırsız" : formatRemainingSeconds(remaining)),
    is_unlimited: isUnlimited,
    is_active: !isBanned && remaining > 0,
    is_banned: isBanned,
    ban_reason: String(user.ban_reason || ""),
    trial_granted: Number(user.trial_granted || 0) === 1,
    created_at: Number(user.created_at || 0),
    discord_url: "https://discord.gg/etX6YTJ8DY"
  };
}

function buildWebUserPayload(user, now) {
  const p = buildUserPayload(user, now);
  const rawHwid = String(user.hwid || "");
  const isPendingBind = rawHwid.startsWith("WEB_");
  return {
    ...p,
    hwid: undefined,
    hwid_bound: !isPendingBind,
    hwid_hint: isPendingBind ? "İlk Windows Launcher girişinde cihaza bağlanacak" : `Cihaz Kilitli (••••${rawHwid.slice(-6)})`
  };
}

async function redeemLicenseKeyForUser(user, rawCode, hwidForLog, ip, now) {
  const keyRow = await dbFirst(`SELECT * FROM license_keys WHERE code = ?`, [rawCode]);
  if (!keyRow) {
    await writeAuditLog({
      level: "warn",
      eventType: "key_redeem_invalid",
      actor: user.username,
      target: rawCode,
      ip,
      hwid: hwidForLog,
      detail: "Geçersiz anahtar denemesi"
    });
    return { status: 404, body: { error: "Lisans anahtarı bulunamadı veya geçersiz" } };
  }

  if (Number(keyRow.is_revoked || 0) === 1) {
    return { status: 403, body: { error: "Bu lisans anahtarı yönetici tarafından iptal edilmiş" } };
  }

  if (keyRow.key_type === "individual") {
    if (Number(keyRow.use_count || 0) >= 1) {
      await writeAuditLog({
        level: "warn",
        eventType: "key_reuse_blocked",
        actor: user.username,
        target: keyRow.code,
        ip,
        hwid: hwidForLog,
        detail: `Kullanılmış bireysel anahtarı ${user.username} tekrar denedi (kilitli HWID: ${keyRow.bound_hwid || ""})`
      });
      return {
        status: 409,
        body: { error: "Bu key kullanılmış! Bireysel anahtarlar tek cihaza (HWID) özeldir ve tekrar kullanılamaz." }
      };
    }
  } else if (keyRow.key_type === "top") {
    const maxUses = Number(keyRow.max_uses || 0);
    if (maxUses > 0 && Number(keyRow.use_count || 0) >= maxUses) {
      return { status: 409, body: { error: "Bu Top Key'in kullanım limiti dolmuş" } };
    }
    const alreadyUsedByUser = await dbFirst(
      `SELECT id FROM key_redemptions WHERE key_id = ? AND user_id = ?`,
      [keyRow.id, user.id]
    );
    if (alreadyUsedByUser) {
      return { status: 409, body: { error: "Bu Top Key'i hesabınızda zaten kullandınız" } };
    }
  }

  const keyDuration = Number(keyRow.duration_seconds || 0);
  const currentExp = Number(user.subscription_expires_at || 0);
  const baseTime = Math.max(now, currentExp);
  const newExpires =
    keyDuration >= UNLIMITED_THRESHOLD_SEC || currentExp >= UNLIMITED_EXPIRES_AT
      ? UNLIMITED_EXPIRES_AT
      : baseTime + keyDuration;

  const batchRes = await dbBatch([
    {
      sql: `UPDATE license_keys
            SET use_count = use_count + 1,
                bound_hwid = CASE WHEN key_type = 'individual' THEN ? ELSE bound_hwid END
            WHERE id = ? AND use_count = ? AND is_revoked = 0`,
      params: [hwidForLog, keyRow.id, keyRow.use_count]
    },
    {
      sql: `INSERT INTO key_redemptions (key_id, user_id, hwid, redeemed_at, granted_until)
            VALUES (?, ?, ?, ?, ?)`,
      params: [keyRow.id, user.id, hwidForLog, now, newExpires]
    },
    {
      sql: `UPDATE users SET subscription_expires_at = ?, last_ip = ?, last_seen_at = ? WHERE id = ?`,
      params: [newExpires, ip, now, user.id]
    }
  ]);

  const updatedKeyChanges = Number(batchRes?.[0]?.meta?.changes || 0);
  if (updatedKeyChanges === 0) {
    return { status: 409, body: { error: "Bu key az önce kullanıldı. Lütfen tekrar kontrol edin." } };
  }

  const refreshedUser = await dbFirst(`SELECT * FROM users WHERE id = ?`, [user.id]);
  await writeAuditLog({
    level: "info",
    eventType: "key_redeem",
    actor: user.username,
    target: `${keyRow.code} (${keyRow.key_type})`,
    ip,
    hwid: hwidForLog,
    detail: `Süre tanımlandı: +${formatRemainingSeconds(keyRow.duration_seconds)} (Sunucuda başlatıldı)`
  });

  return {
    status: 200,
    body: {
      ok: true,
      message: `Anahtar başarıyla aktive edildi! (+${formatRemainingSeconds(keyRow.duration_seconds)})`,
      granted_seconds: Number(keyRow.duration_seconds),
      server_time: now,
      refreshedUser
    }
  };
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);
  const now = nowSec();

  // ---------------- Web Portal Routes ----------------
  if (["web-register", "web-login", "web-logout", "web-me", "web-redeem", "tickets", "ticket-create"].includes(action)) {
    await ensureExtendedSchema();

    if (action === "web-logout") {
      res.setHeader("Set-Cookie", clearWebUserCookieHeader(req));
      return sendJson(res, 200, { ok: true });
    }

    let body = {};
    if (req.method === "POST") {
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: String(e?.message || "Geçersiz JSON gövdesi") });
      }
    }

    if (action === "web-register") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
      const rl = await checkRateLimit(`web_reg:${ip}`, 3, 1800, 3600);
      if (!rl.allowed) return sendJson(res, 429, { error: `Çok fazla kayıt denemesi. ${rl.retryAfter} sn bekleyin.` });

      const bannedIp = await dbFirst(`SELECT id FROM users WHERE last_ip = ? AND is_banned = 1 LIMIT 1`, [ip]);
      if (bannedIp) {
        return sendJson(res, 403, { error: "Bu ağ üzerinden yeni hesap kaydı güvenlik nedeniyle engellendi." });
      }

      const username = sanitizeUsername(body.username);
      const password = String(body.password || "");
      if (!username) return sendJson(res, 400, { error: "Kullanıcı adı 3-28 karakter olmalı (harf, rakam, _, ., -)" });
      if (password.length < 6 || password.length > 128) return sendJson(res, 400, { error: "Şifre 6-128 karakter arasında olmalıdır" });

      const usernameLower = username.toLowerCase();
      const existingUser = await dbFirst(`SELECT id FROM users WHERE username_lower = ?`, [usernameLower]);
      if (existingUser) return sendJson(res, 409, { error: "Bu kullanıcı adı zaten alınmış" });

      const pendingHwid = `WEB_${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
      const passwordHash = hashPassword(password);
      const trialExpires = now + 86400;

      await dbRun(
        `INSERT INTO users (username, username_lower, password_hash, hwid, subscription_expires_at, is_banned, ban_reason, trial_granted, last_ip, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, 0, '', 1, ?, ?, ?)`,
        [username, usernameLower, passwordHash, pendingHwid, trialExpires, ip, now, now]
      );
      const created = await dbFirst(`SELECT * FROM users WHERE username_lower = ?`, [usernameLower]);
      res.setHeader("Set-Cookie", issueWebUserCookieHeader(created, req));

      await writeAuditLog({
        level: "info",
        eventType: "web_user_register",
        actor: created.username,
        target: "Web Portalı (1 Gün Deneme)",
        ip,
        hwid: pendingHwid,
        detail: "Site üzerinden yeni hesap açıldı (ilk masaüstü girişinde HWID bağlanacak)"
      });

      return sendJson(res, 201, {
        ok: true,
        message: "Hesabınız oluşturuldu ve 1 günlük ücretsiz deneme tanımlandı!",
        user: buildWebUserPayload(created, now)
      });
    }

    if (action === "web-login") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
      const rl = await checkRateLimit(`web_login:${ip}`, 12, 300, 900);
      if (!rl.allowed) return sendJson(res, 429, { error: `Çok fazla giriş denemesi. ${rl.retryAfter} sn bekleyin.` });

      const username = sanitizeUsername(body.username);
      const password = String(body.password || "");
      if (!username || !password) return sendJson(res, 400, { error: "Kullanıcı adı ve şifre gereklidir" });

      const user = await dbFirst(`SELECT * FROM users WHERE username_lower = ?`, [username.toLowerCase()]);
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: "Kullanıcı adı veya şifre hatalı" });
      }
      if (Number(user.is_banned || 0) === 1) {
        res.setHeader("Set-Cookie", clearWebUserCookieHeader(req));
        return sendJson(res, 403, {
          error: `Hesabınız yasaklandı${user.ban_reason ? `: ${user.ban_reason}` : "."}`
        });
      }
      await dbRun(`UPDATE users SET last_ip = ?, last_seen_at = ? WHERE id = ?`, [ip, now, user.id]);
      res.setHeader("Set-Cookie", issueWebUserCookieHeader(user, req));
      return sendJson(res, 200, {
        ok: true,
        user: buildWebUserPayload(user, now)
      });
    }

    const webSess = requireWebUserSession(req);
    if (!webSess) {
      return sendJson(res, 401, { error: "Web oturumunuz bulunamadı. Lütfen giriş yapın.", authenticated: false });
    }
    const webUser = await dbFirst(`SELECT * FROM users WHERE id = ?`, [webSess.uid]);
    if (!webUser) {
      res.setHeader("Set-Cookie", clearWebUserCookieHeader(req));
      return sendJson(res, 401, { error: "Kullanıcı hesabı bulunamadı", authenticated: false });
    }
    if (Number(webUser.is_banned || 0) === 1) {
      res.setHeader("Set-Cookie", clearWebUserCookieHeader(req));
      return sendJson(res, 403, {
        error: `Hesabınız yasaklandı${webUser.ban_reason ? `: ${webUser.ban_reason}` : "."}`,
        banned: true,
        authenticated: false
      });
    }

    const siteCfg = await getSiteConfig().catch(() => ({
      values: {
        support_enabled: "false",
        support_disabled_message:
          "Destek talebi sistemi saldırı/spam nedeniyle geçici olarak kapalıdır. Acil durumlar için Discord sunucumuza ulaşabilirsiniz."
      }
    }));
    const supportEnabled = String(siteCfg?.values?.support_enabled || "false") === "true";
    const supportDisabledMessage =
      String(siteCfg?.values?.support_disabled_message || "").trim() ||
      "Destek talebi sistemi saldırı/spam nedeniyle geçici olarak kapalıdır. Acil durumlar için Discord sunucumuza ulaşabilirsiniz.";

    if (action === "web-me") {
      return sendJson(res, 200, {
        ok: true,
        authenticated: true,
        server_time: now,
        support_enabled: supportEnabled,
        support_disabled_message: supportDisabledMessage,
        user: buildWebUserPayload(webUser, now)
      });
    }

    if (action === "web-redeem") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
      const rlRedeem = await checkRateLimit(`web_redeem:${webUser.id}`, 10, 300, 600);
      if (!rlRedeem.allowed) return sendJson(res, 429, { error: `Çok fazla deneme. ${rlRedeem.retryAfter} sn bekleyin.` });

      const rawCode = String(body.code || "").trim();
      if (!rawCode || rawCode.length < 3 || rawCode.length > 64) {
        return sendJson(res, 400, { error: "Geçerli bir lisans anahtarı girin" });
      }
      const result = await redeemLicenseKeyForUser(webUser, rawCode, webUser.hwid, ip, now);
      if (result.status !== 200) return sendJson(res, result.status, result.body);
      return sendJson(res, 200, {
        ok: true,
        message: result.body.message,
        granted_seconds: result.body.granted_seconds,
        server_time: now,
        user: buildWebUserPayload(result.body.refreshedUser, now)
      });
    }

    if (action === "tickets") {
      const rows = await dbQuery(
        `SELECT id, subject, message, image_data, status, admin_reply, admin_actor, created_at, updated_at
         FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
        [webUser.id]
      );
      return sendJson(res, 200, {
        ok: true,
        support_enabled: supportEnabled,
        support_disabled_message: supportDisabledMessage,
        tickets: rows.results
      });
    }

    // ticket-create
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    if (!supportEnabled) {
      return sendJson(res, 403, {
        error: supportDisabledMessage,
        support_enabled: false
      });
    }
    const rlTkt = await checkRateLimit(`ticket:${webUser.id}`, 4, 900, 1800);
    if (!rlTkt.allowed) return sendJson(res, 429, { error: `Çok fazla destek talebi. ${rlTkt.retryAfter} sn bekleyin.` });

    const subject = String(body.subject || "").trim().slice(0, 120);
    const message = String(body.message || "").trim().slice(0, 2000);
    if (subject.length < 3) return sendJson(res, 400, { error: "Konu başlığı en az 3 karakter olmalıdır" });
    if (message.length < 5) return sendJson(res, 400, { error: "Açıklama metni en az 5 karakter olmalıdır" });

    const imgCheck = sanitizeImageDataUrl(body.image_data || "");
    if (!imgCheck.ok) return sendJson(res, 400, { error: imgCheck.error });

    await dbRun(
      `INSERT INTO support_tickets (user_id, username, subject, message, image_data, status, admin_reply, admin_actor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', '', '', ?, ?)`,
      [webUser.id, webUser.username, subject, message, imgCheck.value, now, now]
    );
    await writeAuditLog({
      level: "info",
      eventType: "support_ticket_create",
      actor: webUser.username,
      target: subject,
      ip,
      hwid: webUser.hwid,
      detail: imgCheck.value ? "Görselli yeni destek talebi oluşturuldu" : "Yeni destek talebi oluşturuldu"
    });
    return sendJson(res, 201, { ok: true, message: "Destek talebiniz yönetime iletildi!" });
  }

  // ---------------- Desktop Launcher Signed Routes ----------------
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

  const sigCheck = await verifyLauncherSignature(req, body, `auth:${action}`);
  if (!sigCheck.ok) {
    const rlSigFail = await checkRateLimit(`sigfail_auth:${ip}`, 25, 120, 300);
    if (!rlSigFail.allowed) {
      return sendJson(res, 429, { error: "Çok fazla geçersiz imza isteği. Lütfen daha sonra tekrar deneyin." });
    }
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

    let user = await dbFirst(`SELECT * FROM users WHERE username_lower = ?`, [username.toLowerCase()]);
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

    if (String(user.hwid).startsWith("WEB_")) {
      const hwidTaken = await dbFirst(`SELECT id, username FROM users WHERE hwid = ?`, [hwid]);
      if (hwidTaken && Number(hwidTaken.id) !== Number(user.id)) {
        return sendJson(res, 403, {
          error: `Bu bilgisayar zaten başka bir hesaba (${hwidTaken.username}) kilitlidir. Her cihaz tek hesap destekler.`
        });
      }
      await dbRun(`UPDATE users SET hwid = ? WHERE id = ?`, [hwid, user.id]);
      user = await dbFirst(`SELECT * FROM users WHERE id = ?`, [user.id]);
      await writeAuditLog({
        level: "info",
        eventType: "web_hwid_bound",
        actor: user.username,
        target: hwid,
        ip,
        hwid,
        detail: "Web hesabı ilk masaüstü girişinde cihaz HWID'sine bağlandı"
      });
    } else if (String(user.hwid) !== hwid) {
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

  const result = await redeemLicenseKeyForUser(user, rawCode, hwid, ip, now);
  if (result.status !== 200) {
    return sendJson(res, result.status, result.body);
  }
  return sendJson(res, 200, {
    ok: true,
    message: result.body.message,
    granted_seconds: result.body.granted_seconds,
    server_time: now,
    user: buildUserPayload(result.body.refreshedUser, now)
  });
}
