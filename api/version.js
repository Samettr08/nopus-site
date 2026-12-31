import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.6",
    min_version: "1.3.6",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "2e582c165cb390af22f4845a9f684ee9ce583be0d0847fdbdaaef4e59fffc228",
    notes: "Nopus Steam Library v1.3.6: Gerçek Steam GB boyutu görüntüleme, tek satır tam dolu Kütüphane araç çubuğu, oyuna göre dinamik şeffaf arka plan, 136 akıllı dönen oyun paketi, İstek Listesi ile otomatik teslimat ve Sınırsız gökkuşağı çubuk düzeni.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-31T10:37:00Z"
  });
}
