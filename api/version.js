import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.9",
    min_version: "1.3.9",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "c1cdebede0ad3936d0c69fa0d860d7bf712b58226ae15aa1e5876dfc50272d3b",
    notes: "Nopus Steam Library v1.3.9: Üyelik süre göstergesi geri getirildi, Online Yama uyumluluk ve kurulu .exe denetimi düzeltildi (kurulu değilse gizlenir, tıklandığında direkt onay penceresi açılır), Kütüphane iki satırlı yeni hızlı işlem çubuğu ile yenilendi, hatalı Yükle Tetikle ve Geçersiz İçerik Yapılandırması sorunları çözüldü (manifest önbellekleme eklendi), veritabanında olmayan oyunlarda çökme yerine İstek Listesi onay penceresi sağlandı, Oynayan Arkadaşlar filtresi düzeltildi, Steam Başarımları ve Saat Hilesi SteamWorks süreci onarıldı.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2027-01-01T17:13:00Z"
  });
}
