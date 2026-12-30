import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.2",
    min_version: "1.3.2",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "3ce4c93968ceaec62d8d662fc773ca77caa6236f3b0157b263b7e4ad56724d36",
    notes: "Nopus Steam Library v1.3.2: Yenilenen Cinema+ (reklamsız akış & Türkçe TMDB), Spotify Studios (arka plan çalma + masaüstü Spotify Discord RPC), 1-tık otomatik Online-Fix + 7-Zip kurulumu, Denuvo filtreleme & rozetler, adaptif Kütüphaneye Eklendi penceresi, sistem tepsisi desteği ve yılansı N giriş tasarımı.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-30T16:55:00Z"
  });
}
