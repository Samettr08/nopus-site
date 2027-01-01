import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.8",
    min_version: "1.3.8",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "7daa9f796f75c96c8b92795a43e1ce7029ead9be3a60988f445b90f645e043a6",
    notes: "Nopus Steam Library v1.3.8: The Last of Us temalı hareketli yeni giriş ekranı, Kategoriler ve 136 koleksiyonluk Paketler destekli yeni Mağaza vitrini, sadeleştirilmiş Kütüphane ve Sorumluluk Reddi onaylı otomatik Online Yama, üç panelli Nopus Müzik, reklam engellemeli Nopus Sinema ve bellek optimizasyonları.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2027-01-01T16:26:00Z"
  });
}
