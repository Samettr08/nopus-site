import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.0",
    min_version: "1.3.0",
    force_update: true,
    msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    fallback_msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    sha256: "9cdc23e56bf73785a47d92670e7c9428f23eb89fb2cec5ff69876cf42b3d39e3",
    notes: "NopusLauncher v1.3.0: Sunucu doğrulamalı kütüphane & HWID Vault koruma, yerel .exe dosya bütünlüğü, katmanlı anti-debug/anti-VM, zorunlu sürüm kilidi, güncellenmiş Discord RPC oyun görselleri, çoklu CDN kapak onarımı ve Windows 10 gömülü WebView2 desteği.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-29T08:06:00Z"
  });
}
