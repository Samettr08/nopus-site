import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "5.0.0",
    min_version: "4.0.0",
    force_update: false,
    msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    fallback_msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    sha256: "a3d005b6a43565cdce65aad31f27888386e1a35ce2b37fccc65342dfa996f232",
    notes: "NopusLauncher v5.0.0: Kullanıcı & HWID abonelik sistemi, bulut oyun veritabanı, istek listesi, Discord RPC ve otomatik güncelleyici.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-28T10:00:00Z"
  });
}
