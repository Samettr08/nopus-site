import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");

  return sendJson(res, 200, {
    product: "NopusLte",
    version: "1.2.1",
    min_version: "1.2.1",
    force_update: true,
    exe_url: "https://api.nopusdevelopment.com.tr/downloads/nopuslte.exe",
    fallback_exe_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/nopuslte.exe",
    sha256: "a7ece7ed43ff5310a60fb298b8ab005f18583b6bdf3f3623e88917e64a53f6c4",
    size_bytes: 3580416,
    notes: "NopusLte v1.2.1: Oyun eklemede hatalı 'sistemde mevcut değil' uyarısı düzeltildi, Steam Mağaza içinde açılan arayüzün üst kısmının kesilmesi/buga girmesi giderildi ve sürüm güncelleme algılaması v1.2.1'e senkronize edildi.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2027-01-02T16:00:00Z"
  });
}
