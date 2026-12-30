import { checkRateLimit, dbFirst, ensureExtendedSchema, getActiveVramNotification, getSiteConfig } from "../lib/db.js";
import { getClientIp, nowSec, sendJson } from "../lib/security.js";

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
  const rl = await checkRateLimit(`vram_get:${ip}`, 90, 60, 120).catch(() => ({ allowed: true, retryAfter: 0 }));
  if (!rl.allowed) {
    return sendJson(res, 429, { error: `Çok fazla istek. ${rl.retryAfter} sn bekleyin.` });
  }

  const mediaId = Number(req.query?.media || 0);
  if (Number.isInteger(mediaId) && mediaId > 0) {
    try {
      await ensureExtendedSchema();
      const row = await dbFirst(`SELECT image_data FROM vram_notifications WHERE id = ?`, [mediaId]);
      const raw = String(row?.image_data || "");
      const m = raw.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/i);
      if (!m) {
        res.statusCode = 404;
        res.end("Not Found");
        return;
      }
      const buf = Buffer.from(m[2], "base64");
      res.statusCode = 200;
      res.setHeader("Content-Type", m[1].toLowerCase());
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.end(buf);
      return;
    } catch {
      res.statusCode = 500;
      res.end("Media Error");
      return;
    }
  }

  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");

  try {
    const now = nowSec();
    const [cfg, notif] = await Promise.all([
      getSiteConfig(),
      getActiveVramNotification(now).catch(() => null)
    ]);
    return sendJson(res, 200, {
      ok: true,
      ...cfg.values,
      snow: cfg.values.snow === "true" ? "true" : "false",
      maintenance: cfg.values.maintenance === "true" ? "true" : "false",
      maintenance_message:
        cfg.values.maintenance_message ||
        "NopusLauncher şu anda bakım çalışması nedeniyle geçici olarak kapalıdır. Kısa süre içinde tekrar açılacaktır.",
      support_enabled: cfg.values.support_enabled === "true" ? "true" : "false",
      support_disabled_message:
        cfg.values.support_disabled_message ||
        "Destek talebi sistemi saldırı/spam nedeniyle geçici olarak kapalıdır. Acil durumlar için Discord sunucumuza ulaşabilirsiniz.",
      notification: notif,
      server_time: now,
      updated_at: Math.max(Number(cfg.updated_at || 0), Number(notif?.created_at || 0))
    });
  } catch (err) {
    return sendJson(res, 500, {
      ok: false,
      snow: "false",
      maintenance: "false",
      maintenance_message: "",
      support_enabled: "false",
      support_disabled_message: "",
      notification: null,
      error: "Yapılandırma okunamadı: " + String(err?.message || err)
    });
  }
}

