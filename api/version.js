import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.2",
    min_version: "1.3.2",
    force_update: true,
    msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    fallback_msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    sha256: "82fb8a5a551920120eaffb88fafe7809a1d0e6157401c1a6587a8ca85b85c8be",
    notes: "Nopus Steam Library v1.3.2: Yenilenen Cinema+ (reklamsız akış & Türkçe TMDB), Spotify Studios (arka plan çalma + masaüstü Spotify Discord RPC), 1-tık otomatik Online-Fix + 7-Zip kurulumu, Denuvo filtreleme & rozetler, adaptif Kütüphaneye Eklendi penceresi, sistem tepsisi desteği ve yılansı N giriş tasarımı.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-30T16:52:00Z"
  });
}
