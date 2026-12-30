import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.1",
    min_version: "1.3.1",
    force_update: true,
    msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    fallback_msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    sha256: "686c7e30ced4994ca0a7b26605ba3e7df51430dd2af1df2970017ad70a54e814",
    notes: "NopusLauncher v1.3.1: Sınırsız Rainbow üyelik & zengin profil, Netflix açılışlı TMDB Sinema merkezi, Spotify koyu tema & tam parça Nopus Music, sonsuz mağaza kataloğu, Denuvo rozeti, HLS fragman oynatıcı ve kütüphane Online Fix / Başarım / Saat Hilesi.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-30T12:18:00Z"
  });
}
