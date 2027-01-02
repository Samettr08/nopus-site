import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");

  return sendJson(res, 200, {
    product: "NopusLte",
    version: "1.2.0",
    min_version: "1.2.0",
    force_update: false,
    exe_url: "https://api.nopusdevelopment.com.tr/downloads/nopuslte.exe",
    fallback_exe_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/nopuslte.exe",
    sha256: "4f6c5bf76af2757f2e06cd4405dd602a96571f800ace8386f3d467323fc366b6",
    size_bytes: 3579904,
    notes: "NopusLte v1.2: Kare başlangıç ve canlı üyelik doğrulama ekranı, sıfır teknik uyarı ile tam otomatik Steam hazırlama, Steam Mağaza'da Sepete Ekle yanında Nopus Library ile Ekle butonu, Steam Profil entegrasyonu ve resimli detaylı Koleksiyon Paketleri arayüzü.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2027-01-02T15:46:00Z"
  });
}
