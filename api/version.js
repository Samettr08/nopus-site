import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.7",
    min_version: "1.3.7",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "36aa2fc8063a6472f4adfb5dc5973e7cf073c9b383894205d351f3bd172f24d1",
    notes: "Nopus Steam Library v1.3.7: Tüm disklerdeki Steam common klasörlerini otomatik bulan akıllı Online Yama kurulumu, mevcut dosyaların üzerine güvenli yazma, kapak görseline göre dinamik renk paletli Kütüphaneye eklendi ve Online Yama kuruldu (Tamam) bildirim ekranları.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-31T13:36:00Z"
  });
}
