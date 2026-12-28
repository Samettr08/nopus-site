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
    sha256: "8c38505ea838564826f6ade45dfb383b55140c5980d6eb45281513fcc7cf2c47",
    notes: "NopusLauncher v5.0.0: Kullanıcı & HWID abonelik sistemi, bulut oyun veritabanı, istek listesi, Discord RPC ve otomatik güncelleyici.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-28T10:00:00Z"
  });
}
