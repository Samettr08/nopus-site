import crypto from "crypto";
import {
  checkRateLimit,
  clearRateLimit,
  dbFirst,
  dbQuery,
  dbRun,
  ensureExtendedSchema,
  getActiveVramNotification,
  getSiteConfig,
  setSiteConfigEntries,
  writeAuditLog
} from "../lib/db.js";
import {
  clearAdminCookieHeader,
  formatRemainingSeconds,
  getClientIp,
  issueAdminCookieHeader,
  nowSec,
  readJsonBody,
  requireAdminSession,
  sanitizeHttpImageUrl,
  sanitizeHwid,
  sanitizeImageDataUrl,
  sendJson,
  UNLIMITED_EXPIRES_AT,
  UNLIMITED_THRESHOLD_SEC,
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
  await ensureExtendedSchema();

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
    const [uStats, kStats, gStats, rStats, tStats] = await Promise.all([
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
      dbFirst(`SELECT COUNT(*) as pending FROM game_requests WHERE status = 'pending'`),
      dbFirst(`SELECT COUNT(*) as open_tickets FROM support_tickets WHERE status = 'open'`)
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
        pending_requests: Number(rStats?.pending || 0),
        open_tickets: Number(tStats?.open_tickets || 0)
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
      const exp = Number(u.subscription_expires_at || 0);
      const rem = Math.max(0, exp - now);
      const isUnlimited = Number(u.is_banned) !== 1 && (exp >= UNLIMITED_EXPIRES_AT || rem >= UNLIMITED_THRESHOLD_SEC);
      return {
        ...u,
        remaining_seconds: rem,
        is_unlimited: isUnlimited,
        remaining_text: Number(u.is_banned) === 1 ? "YASAKLI" : (isUnlimited ? "∞ Sınırsız" : formatRemainingSeconds(rem))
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
      await dbRun(`DELETE FROM support_tickets WHERE user_id = ?`, [userId]).catch(() => {});
      await writeAuditLog({
        level: "admin",
        eventType: "user_ban",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: `Kullanıcı yasaklandı ve destek mesajları silindi: ${reason}`
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} yasaklandı ve destek talepleri temizlendi` });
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

    if (op === "reset_time") {
      await dbRun(`UPDATE users SET subscription_expires_at = 0 WHERE id = ?`, [userId]);
      await writeAuditLog({
        level: "admin",
        eventType: "subscription_reset",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: "Kullanıcı abonelik süresi yönetici tarafından sıfırlandı (0 Gün)"
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} süresi 0 güne sıfırlandı` });
    }

    if (op === "set_unlimited") {
      await dbRun(`UPDATE users SET subscription_expires_at = ? WHERE id = ?`, [UNLIMITED_EXPIRES_AT, userId]);
      await writeAuditLog({
        level: "admin",
        eventType: "subscription_unlimited",
        actor: session.username,
        target: user.username,
        ip,
        hwid: user.hwid,
        detail: "Kullanıcıya Sınırsız (Rainbow) üyelik tanımlandı"
      });
      return sendJson(res, 200, { ok: true, message: `${user.username} artık Sınırsız (Rainbow) üye!` });
    }

    if (op === "add_time" || op === "set_time") {
      const days = Math.max(0, Number(body.days || 0));
      const hours = Math.max(0, Number(body.hours || 0));
      const minutes = Math.max(0, Number(body.minutes || 0));
      const totalSec = Math.floor(days * 86400 + hours * 3600 + minutes * 60);
      let nextExp = now;
      if (op === "add_time") {
        const curExp = Number(user.subscription_expires_at || 0);
        nextExp = curExp >= UNLIMITED_EXPIRES_AT ? UNLIMITED_EXPIRES_AT : Math.max(now, curExp) + totalSec;
      } else {
        nextExp = totalSec === 0 ? 0 : (totalSec >= UNLIMITED_THRESHOLD_SEC ? UNLIMITED_EXPIRES_AT : now + totalSec);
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
      is_unlimited: Number(k.duration_seconds || 0) >= UNLIMITED_THRESHOLD_SEC,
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
    const isUnlimitedKey = body.unlimited === true || String(body.days || "").toLowerCase() === "unlimited";
    const days = isUnlimitedKey ? 0 : Math.max(0, Number(body.days || 0));
    const hours = isUnlimitedKey ? 0 : Math.max(0, Number(body.hours || 0));
    const minutes = isUnlimitedKey ? 0 : Math.max(0, Number(body.minutes || 0));
    const durationSec = isUnlimitedKey
      ? 3153600000
      : Math.floor(days * 86400 + hours * 3600 + minutes * 60);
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
    const [cfg, notif] = await Promise.all([
      getSiteConfig(),
      getActiveVramNotification(now).catch(() => null)
    ]);
    return sendJson(res, 200, {
      ok: true,
      config: cfg.values,
      rows: cfg.rows,
      notification: notif,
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
    if (body.support_enabled !== undefined) {
      patch.support_enabled =
        body.support_enabled === true || String(body.support_enabled).toLowerCase() === "true" ? "true" : "false";
    }
    if (body.support_disabled_message !== undefined) {
      const smsg = String(body.support_disabled_message || "").trim();
      patch.support_disabled_message =
        smsg ||
        "Destek talebi sistemi saldırı/spam nedeniyle geçici olarak kapalıdır. Acil durumlar için Discord sunucumuza ulaşabilirsiniz.";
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
      detail: `snow=${updated.values.snow}, maintenance=${updated.values.maintenance}, support=${updated.values.support_enabled}`
    });

    return sendJson(res, 200, {
      ok: true,
      config: updated.values,
      rows: updated.rows,
      updated_at: updated.updated_at,
      message: "Ayarlar kaydedildi ve anında aktif edildi"
    });
  }

  if (action === "vram-notify-send") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const title = String(body.title || "").trim().slice(0, 120);
    const subject = String(body.subject || "").trim().slice(0, 160);
    const message = String(body.message || "").trim().slice(0, 1200);
    if (title.length < 2 || message.length < 2) {
      return sendJson(res, 400, { error: "Bildirim başlığı ve mesajı gereklidir" });
    }
    const imgUrl = sanitizeHttpImageUrl(body.image_url || "");
    const imgDataCheck = sanitizeImageDataUrl(body.image_data || "");
    if (!imgDataCheck.ok) return sendJson(res, 400, { error: imgDataCheck.error });

    const mins = Math.max(0, Math.min(43200, Math.floor(Number(body.duration_minutes || 0))));
    const persistent = mins === 0 ? 1 : 0;
    const expiresAt = mins > 0 ? now + mins * 60 : 0;

    await dbRun(`UPDATE vram_notifications SET is_active = 0 WHERE is_active = 1`);
    await dbRun(
      `INSERT INTO vram_notifications (title, subject, message, image_url, image_data, persistent, expires_at, is_active, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [title, subject, message, imgUrl, imgDataCheck.value, persistent, expiresAt, session.username, now]
    );
    const activeNotif = await getActiveVramNotification(now);
    await writeAuditLog({
      level: "admin",
      eventType: "vram_notify_send",
      actor: session.username,
      target: title,
      ip,
      detail: `${persistent ? "Süresiz" : `${mins} dk`} /vram bildirimi yayınlandı`
    });
    return sendJson(res, 200, {
      ok: true,
      notification: activeNotif,
      message: "Bildirim /vram üzerinden tüm kullanıcılara yayınlandı"
    });
  }

  if (action === "vram-notify-clear") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    await dbRun(`UPDATE vram_notifications SET is_active = 0 WHERE is_active = 1`);
    await writeAuditLog({
      level: "admin",
      eventType: "vram_notify_clear",
      actor: session.username,
      target: "/vram",
      ip,
      detail: "Aktif /vram bildirimi kaldırıldı"
    });
    return sendJson(res, 200, { ok: true, notification: null, message: "Aktif bildirim kaldırıldı" });
  }

  if (action === "tickets") {
    const statusFilter = String(req.query?.status || "all").toLowerCase().trim();
    const rows = ["open", "answered", "closed"].includes(statusFilter)
      ? await dbQuery(
          `SELECT t.*, COALESCE(u.is_banned, 0) as user_is_banned
           FROM support_tickets t
           LEFT JOIN users u ON u.id = t.user_id
           WHERE t.status = ?
           ORDER BY t.created_at DESC LIMIT 100`,
          [statusFilter]
        )
      : await dbQuery(
          `SELECT t.*, COALESCE(u.is_banned, 0) as user_is_banned
           FROM support_tickets t
           LEFT JOIN users u ON u.id = t.user_id
           ORDER BY CASE WHEN t.status = 'open' THEN 0 WHEN t.status = 'answered' THEN 1 ELSE 2 END, t.created_at DESC LIMIT 100`
        );
    return sendJson(res, 200, { ok: true, tickets: rows.results });
  }

  if (action === "ticket-reply") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const ticketId = Number(body.ticket_id || 0);
    const reply = String(body.reply || "").trim().slice(0, 2000);
    const nextStatus = ["open", "answered", "closed"].includes(String(body.status || ""))
      ? String(body.status)
      : (reply ? "answered" : "closed");
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      return sendJson(res, 400, { error: "Geçersiz talep ID" });
    }
    const existing = await dbFirst(`SELECT id, username, subject FROM support_tickets WHERE id = ?`, [ticketId]);
    if (!existing) return sendJson(res, 404, { error: "Destek talebi bulunamadı" });

    await dbRun(
      `UPDATE support_tickets SET admin_reply = ?, admin_actor = ?, status = ?, updated_at = ? WHERE id = ?`,
      [reply, session.username, nextStatus, now, ticketId]
    );
    await writeAuditLog({
      level: "admin",
      eventType: "support_ticket_reply",
      actor: session.username,
      target: `#${ticketId} (${existing.username})`,
      ip,
      detail: `Durum: ${nextStatus}${reply ? ` — Yanıt: ${reply.slice(0, 80)}` : ""}`
    });
    return sendJson(res, 200, { ok: true, message: `Talep #${ticketId} güncellendi` });
  }

  if (action === "ticket-delete") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const mode = String(body.mode || "single").trim().toLowerCase();

    if (mode === "all") {
      const delRes = await dbRun(`DELETE FROM support_tickets`);
      const count = Number(delRes?.meta?.changes || 0);
      await writeAuditLog({
        level: "admin",
        eventType: "support_tickets_purge_all",
        actor: session.username,
        target: `${count} talep`,
        ip,
        detail: "Tüm destek talepleri yönetici tarafından silindi"
      });
      return sendJson(res, 200, { ok: true, deleted: count, message: `${count} destek talebi silindi` });
    }

    if (mode === "banned") {
      const delRes = await dbRun(
        `DELETE FROM support_tickets WHERE user_id IN (SELECT id FROM users WHERE is_banned = 1)`
      );
      const count = Number(delRes?.meta?.changes || 0);
      await writeAuditLog({
        level: "admin",
        eventType: "support_tickets_purge_banned",
        actor: session.username,
        target: `${count} talep`,
        ip,
        detail: "Yasaklı kullanıcıların destek talepleri silindi"
      });
      return sendJson(res, 200, { ok: true, deleted: count, message: `Yasaklı hesaplardan ${count} spam talep silindi` });
    }

    const ticketId = Number(body.ticket_id || 0);
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      return sendJson(res, 400, { error: "Geçersiz talep ID" });
    }
    const existing = await dbFirst(`SELECT id, username FROM support_tickets WHERE id = ?`, [ticketId]);
    if (!existing) return sendJson(res, 404, { error: "Destek talebi bulunamadı" });
    await dbRun(`DELETE FROM support_tickets WHERE id = ?`, [ticketId]);
    await writeAuditLog({
      level: "admin",
      eventType: "support_ticket_delete",
      actor: session.username,
      target: `#${ticketId} (${existing.username})`,
      ip,
      detail: "Destek talebi yönetici tarafından silindi"
    });
    return sendJson(res, 200, { ok: true, message: `Talep #${ticketId} silindi` });
  }

  return sendJson(res, 404, { error: "Bilinmeyen yönetici işlemi" });
}
