import crypto from "crypto";
import { checkRateLimit, clearRateLimit, dbFirst, dbQuery, dbRun, getSiteConfig, setSiteConfigEntries, writeAuditLog } from "../lib/db.js";
import {
  clearAdminCookieHeader,
  formatRemainingSeconds,
  getClientIp,
  issueAdminCookieHeader,
  nowSec,
  readJsonBody,
  requireAdminSession,
  sanitizeHwid,
  sendJson,
  verifyAdminCredentials
} from "../lib/security.js";

function generateRandomKeyCode(prefix = "NOPUS") {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const seg = (len) => {
    const bytes = crypto.randomBytes(len);
    let s = "";
    for (let i = 0; i < len; i++) {
      s += alphabet[bytes[i] % alphabet.length];
    }
    return s;
  };
  return `${prefix}-${seg(4)}-${seg(4)}-${seg(4)}`;
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);
  const now = nowSec();

  if (action === "logout") {
    res.setHeader("Set-Cookie", clearAdminCookieHeader());
    return sendJson(res, 200, { ok: true });
  }

  if (action === "login") {
    if (req.method !== "POST") {
      return sendJson(res, 405, { error: "POST gerekli" });
    }
    const rl = await checkRateLimit(`admin_login:${ip}`, 5, 600, 900);
    if (!rl.allowed) {
      await writeAuditLog({
        level: "security",
        eventType: "admin_bruteforce_block",
        ip,
        detail: `Admin giriş deneme sınırı aşıldı, ${rl.retryAfter}s engellendi`
      });
      return sendJson(res, 429, {
        error: `Çok fazla başarısız yönetici girişi! Güvenlik nedeniyle ${Math.ceil(rl.retryAfter / 60)} dakika kilitlendi.`
      });
    }

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Geçersiz JSON" });
    }

    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!verifyAdminCredentials(username, password)) {
      await writeAuditLog({
        level: "security",
        eventType: "admin_login_fail",
        actor: username.slice(0, 40),
        ip,
        detail: "Hatalı yönetici kullanıcı adı veya şifre"
      });
      return sendJson(res, 401, { error: "Yönetici kullanıcı adı veya şifre hatalı" });
    }

    await clearRateLimit(`admin_login:${ip}`);
    res.setHeader("Set-Cookie", issueAdminCookieHeader(username));
    await writeAuditLog({
      level: "admin",
      eventType: "admin_login",
      actor: username,
      ip,
      detail: "Yönetici paneline güvenli giriş yapıldı"
    });

    return sendJson(res, 200, {
      ok: true,
      username,
      idle_timeout_sec: 900
    });
  }

  // Every other admin endpoint strictly requires authenticated session
  const session = requireAdminSession(req, res);
  if (!session) {
    return sendJson(res, 401, {
      error: "Yönetici oturumu yok veya hareketsizlik zaman aşımına uğradı",
      authenticated: false
    });
  }

  if (action === "session") {
    return sendJson(res, 200, {
      ok: true,
      authenticated: true,
      username: session.username,
      idle_until: session.idleUntil,
      hard_exp: session.hardExp
    });
  }

  if (action === "overview") {
    const [uStats, kStats, gStats, rStats] = await Promise.all([
      dbFirst(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN is_banned = 0 AND subscription_expires_at > ? THEN 1 ELSE 0 END) as active,
                SUM(CASE WHEN is_banned = 1 THEN 1 ELSE 0 END) as banned
         FROM users`,
        [now]
      ),
      dbFirst(
        `SELECT COUNT(*) as total,
                SUM(use_count) as total_uses,
                SUM(CASE WHEN key_type = 'individual' AND use_count = 0 AND is_revoked = 0 THEN 1 ELSE 0 END) as unused_individual
         FROM license_keys`
      ),
      dbFirst(`SELECT COUNT(*) as total FROM community_games`),
      dbFirst(`SELECT COUNT(*) as pending FROM game_requests WHERE status = 'pending'`)
    ]);
    return sendJson(res, 200, {
      ok: true,
      stats: {
        users_total: Number(uStats?.total || 0),
        users_active: Number(uStats?.active || 0),
        users_banned: Number(uStats?.banned || 0),
        keys_total: Number(kStats?.total || 0),
        keys_unused: Number(kStats?.unused_individual || 0),
        community_games: Number(gStats?.total || 0),
        pending_requests: Number(rStats?.pending || 0)
      }
    });
  }

  if (action === "users") {
    const q = String(req.query?.q || "").trim().toLowerCase();
    let rows;
    if (q) {
      const like = `%${q}%`;
      rows = await dbQuery(
        `SELECT id, username, hwid, subscription_expires_at, is_banned, ban_reason, last_ip, last_seen_at, created_at
         FROM users
         WHERE username_lower LIKE ? OR LOWER(hwid) LIKE ?
         ORDER BY created_at DESC LIMIT 200`,
        [like, like]
      );
    } else {
      rows = await dbQuery(
        `SELECT id, username, hwid, subscription_expires_at, is_banned, ban_reason, last_ip, last_seen_at, created_at
         FROM users ORDER BY created_at DESC LIMIT 200`
      );
    }
    const users = rows.results.map((u) => {
      const rem = Math.max(0, Number(u.subscription_expires_at || 0) - now);
      return {
        ...u,
        remaining_seconds: rem,
        remaining_text: Number(u.is_banned) === 1 ? "YASAKLI" : formatRemainingSeconds(rem)
      };
    });
    return sendJson(res, 200, { ok: true, users, server_time: now });
  }

  if (action === "user-update") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const userId = Number(body.user_id || 0);
    const op = String(body.op || "").trim();
    if (!Number.isInteger(userId) || userId <= 0) {
      return sendJson(res, 400, { error: "Geçersiz kullanıcı ID" });
    }
    const user = await dbFirst(`SELECT * FROM users WHERE id = ?`, [userId]);
    if (!user) return sendJson(res, 404, { error: "Kullanıcı bulunamadı" });

    if (op === "ban") {
      const reason = String(body.reason || "Kural ihlali").trim().slice(0, 200);
      await dbRun(`UPDATE users SET is_banned = 1, ban_reason = ? WHERE id = ?`, [reason, userId]);
      await writeAuditLog({
        level: "admin",
        eventType: "user_ban",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: `Kullanıcı yasaklandı: ${reason}`
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} yasaklandı` });
    }

    if (op === "unban") {
      await dbRun(`UPDATE users SET is_banned = 0, ban_reason = '' WHERE id = ?`, [userId]);
      await writeAuditLog({
        level: "admin",
        eventType: "user_unban",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: "Kullanıcı yasağı kaldırıldı"
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} yasağı kaldırıldı` });
    }

    if (op === "add_time" || op === "set_time") {
      const days = Math.max(0, Number(body.days || 0));
      const hours = Math.max(0, Number(body.hours || 0));
      const minutes = Math.max(0, Number(body.minutes || 0));
      const totalSec = Math.floor(days * 86400 + hours * 3600 + minutes * 60);
      let nextExp = now;
      if (op === "add_time") {
        nextExp = Math.max(now, Number(user.subscription_expires_at || 0)) + totalSec;
      } else {
        nextExp = totalSec === 0 ? 0 : now + totalSec;
      }
      await dbRun(`UPDATE users SET subscription_expires_at = ? WHERE id = ?`, [nextExp, userId]);
      await writeAuditLog({
        level: "admin",
        eventType: op === "add_time" ? "subscription_add" : "subscription_set",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: `${op === "add_time" ? "Süre eklendi" : "Süre ayarlandı"}: ${days}g ${hours}s ${minutes}dk`
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} abonelik süresi güncellendi` });
    }

    if (op === "set_hwid") {
      const newHwid = sanitizeHwid(body.hwid);
      if (!newHwid) return sendJson(res, 400, { error: "Geçersiz HWID formatı (12-72 alfanümerik karakter)" });
      const conflict = await dbFirst(`SELECT id, username FROM users WHERE hwid = ? AND id != ?`, [newHwid, userId]);
      if (conflict) {
        return sendJson(res, 409, { error: `Bu HWID başka bir kullanıcıya (${conflict.username}) kayıtlı` });
      }
      await dbRun(`UPDATE users SET hwid = ? WHERE id = ?`, [newHwid, userId]);
      await writeAuditLog({
        level: "admin",
        eventType: "hwid_update",
        actor: session.username,
        target: user.username,
        ip,
        hwid: newHwid,
        detail: "Kullanıcı HWID kimliği yönetici tarafından güncellendi"
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} HWID güncellendi` });
    }

    return sendJson(res, 400, { error: "Bilinmeyen kullanıcı işlemi" });
  }

  if (action === "keys") {
    const rows = await dbQuery(
      `SELECT k.*, u.username as used_by_username
       FROM license_keys k
       LEFT JOIN key_redemptions r ON r.key_id = k.id
       LEFT JOIN users u ON u.id = r.user_id
       GROUP BY k.id
       ORDER BY k.created_at DESC LIMIT 250`
    );
    const keys = rows.results.map((k) => ({
      ...k,
      duration_text: formatRemainingSeconds(k.duration_seconds)
    }));
    return sendJson(res, 200, { ok: true, keys });
  }

  if (action === "key-create") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);

    const keyType = body.key_type === "top" ? "top" : "individual";
    const mode = body.mode === "custom" ? "custom" : "random";
    const count = mode === "custom" ? 1 : Math.min(50, Math.max(1, Number(body.count || 1)));
    const days = Math.max(0, Number(body.days || 0));
    const hours = Math.max(0, Number(body.hours || 0));
    const minutes = Math.max(0, Number(body.minutes || 0));
    const durationSec = Math.floor(days * 86400 + hours * 3600 + minutes * 60);
    if (durationSec < 60) {
      return sendJson(res, 400, { error: "Anahtar süresi en az 1 dakika olmalıdır" });
    }

    const maxUses = keyType === "individual"
      ? 1
      : (Number(body.max_uses) === -1 ? -1 : Math.max(2, Math.min(10000, Number(body.max_uses || 10))));
    const note = String(body.note || "").trim().slice(0, 120);

    const createdCodes = [];
    if (mode === "custom") {
      const code = String(body.custom_code || "").trim();
      if (!/^[a-zA-Z0-9_.-]{3,48}$/.test(code)) {
        return sendJson(res, 400, { error: "Özel anahtar 3-48 karakter olmalı (harf, rakam, -, _)" });
      }
      const dup = await dbFirst(`SELECT id FROM license_keys WHERE code = ?`, [code]);
      if (dup) {
        return sendJson(res, 409, { error: `"${code}" anahtarı zaten mevcut` });
      }
      createdCodes.push(code);
    } else {
      for (let i = 0; i < count; i++) {
        createdCodes.push(generateRandomKeyCode(keyType === "top" ? "NOPUS-TOP" : "NOPUS"));
      }
    }

    for (const code of createdCodes) {
      await dbRun(
        `INSERT INTO license_keys (code, key_type, duration_seconds, max_uses, use_count, bound_hwid, created_by, note, is_revoked, created_at)
         VALUES (?, ?, ?, ?, 0, NULL, ?, ?, 0, ?)`,
        [code, keyType, durationSec, maxUses, session.username, note, now]
      );
    }

    await writeAuditLog({
      level: "admin",
      eventType: "key_create",
      actor: session.username,
      target: createdCodes.join(", ").slice(0, 120),
      ip,
      detail: `${createdCodes.length} adet ${keyType === "top" ? "Top Key" : "Bireysel Key"} (${days}g ${hours}s ${minutes}dk) üretildi`
    });

    return sendJson(res, 201, {
      ok: true,
      codes: createdCodes,
      duration_text: formatRemainingSeconds(durationSec),
      message: `${createdCodes.length} adet lisans anahtarı oluşturuldu`
    });
  }

  if (action === "key-revoke") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const keyId = Number(body.key_id || 0);
    const revoke = body.revoke !== false;
    await dbRun(`UPDATE license_keys SET is_revoked = ? WHERE id = ?`, [revoke ? 1 : 0, keyId]);
    await writeAuditLog({
      level: "admin",
      eventType: "key_revoke",
      actor: session.username,
      target: String(keyId),
      ip,
      detail: revoke ? "Anahtar iptal edildi" : "Anahtar tekrar aktifleştirildi"
    });
    return sendJson(res, 200, { ok: true });
  }

  if (action === "vram-get") {
    const cfg = await getSiteConfig();
    return sendJson(res, 200, {
      ok: true,
      config: cfg.values,
      rows: cfg.rows,
      updated_at: cfg.updated_at
    });
  }

  if (action === "vram-set") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const patch = {};

    if (body.snow !== undefined) {
      patch.snow = body.snow === true || String(body.snow).toLowerCase() === "true" ? "true" : "false";
    }
    if (body.maintenance !== undefined) {
      patch.maintenance =
        body.maintenance === true || String(body.maintenance).toLowerCase() === "true" ? "true" : "false";
    }
    if (body.maintenance_message !== undefined) {
      const msg = String(body.maintenance_message || "").trim();
      patch.maintenance_message =
        msg ||
        "NopusLauncher şu anda bakım çalışması nedeniyle geçici olarak kapalıdır. Kısa süre içinde tekrar açılacaktır.";
    }
    if (body.custom_key) {
      const cKey = String(body.custom_key).trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
      if (cKey && cKey !== "ok" && cKey !== "updated_at") {
        patch[cKey] = body.custom_value === null ? null : String(body.custom_value ?? "").trim();
      }
    }
    if (body.delete_key) {
      const dKey = String(body.delete_key).trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
      if (dKey) patch[dKey] = null;
    }

    const updated = await setSiteConfigEntries(patch);
    await writeAuditLog({
      level: "admin",
      eventType: "vram_update",
      actor: session.username,
      target: "/vram",
      ip,
      detail: `snow=${updated.values.snow}, maintenance=${updated.values.maintenance}`
    });

    return sendJson(res, 200, {
      ok: true,
      config: updated.values,
      rows: updated.rows,
      updated_at: updated.updated_at,
      message: "/vram ayarları kaydedildi ve anında aktif edildi"
    });
  }

  return sendJson(res, 404, { error: "Bilinmeyen yönetici işlemi" });
}
