import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.3",
    min_version: "1.3.3",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "5a68ed53831b363794a1540b7a0afcf03c91a9e77f8c1d816df6659d0eba42b0",
    notes: "Nopus Steam Library v1.3.3: Yenilenen giriş ve kayıt arayüzü, ikonlu sınırsız Discord bağlantısı, Steam Arctic Blue temasına uyumlu Nopus Cinema ve Nopus Müzik oynatıcısı (akıllı akış yedekleme) ile kararlılık iyileştirmeleri.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-30T20:30:00Z"
  });
}
