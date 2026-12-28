import { getSiteConfig } from "../lib/db.js";
import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Yalnızca GET desteklenir" });
  }

  try {
    const cfg = await getSiteConfig();
    return sendJson(res, 200, {
      ok: true,
      ...cfg.values,
      snow: cfg.values.snow === "true" ? "true" : "false",
      maintenance: cfg.values.maintenance === "true" ? "true" : "false",
      maintenance_message:
        cfg.values.maintenance_message ||
        "NopusLauncher şu anda bakım çalışması nedeniyle geçici olarak kapalıdır. Kısa süre içinde tekrar açılacaktır.",
      updated_at: cfg.updated_at
    });
  } catch (err) {
    return sendJson(res, 500, {
      ok: false,
      snow: "false",
      maintenance: "false",
      maintenance_message: "",
      error: "Yapılandırma okunamadı: " + String(err?.message || err)
    });
  }
}
