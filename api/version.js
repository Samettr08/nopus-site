import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.4",
    min_version: "1.3.4",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "881e05adb725f40403ed640e039a77112cfbb980a7e873ca41274de6204785b2",
    notes: "Nopus Steam Library v1.3.4: Yeni Gamevia tarzı sade Kütüphane + Online Yama sekmesi, Türkçe altyazılı ve kaynak geçişsiz akıllı Film/Dizi oynatıcısı, dahili reklam engelleme, Online-Fix 403 düzeltmesi, zengin Discord RPC, tek oturum kilidi, sessiz tepsi küçültme ve EXE/görev çubuğu logo onarımı.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-31T04:56:00Z"
  });
}
