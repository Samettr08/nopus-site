import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.5",
    min_version: "1.3.5",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "b668958823074d4a4130eb02ed7674a4b28ec204ed12ac8432cec90e89c9d390",
    notes: "Nopus Steam Library v1.3.5: Ortalanmış çoklu AAA vitrinli yeni Giriş/Kayıt Ol ekranı, oyuna göre dinamik arka planlı sade ve modern Kütüphane tasarımı, Online Yama, akıllı Film/Dizi oynatıcısı, reklam engelleme ve Türkçe seslendirmeli tanıtım.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-31T05:52:00Z"
  });
}
