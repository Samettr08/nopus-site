import { sendJson } from "../lib/security.js";

const LTE_EXE_URL = "https://api.nopusdevelopment.com.tr/downloads/nopuslte.exe";
const LTE_FALLBACK_URL = "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/nopuslte.exe";
const LTE_SHA256 = "f49319048819aba0caa9b32144bded9b15feca8f29aa1d72f7d64e37d9280400";
const LTE_SIZE_BYTES = 3573760;

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");

  const edition = String(req.query?.edition || "").toLowerCase();
  if (edition === "lte") {
    return sendJson(res, 200, {
      product: "NopusLte",
      version: "1.2.0",
      min_version: "1.2.0",
      force_update: false,
      exe_url: LTE_EXE_URL,
      fallback_exe_url: LTE_FALLBACK_URL,
      sha256: LTE_SHA256,
      size_bytes: LTE_SIZE_BYTES,
      notes: "NopusLte v1.2: Kare başlangıç ve canlı üyelik doğrulama ekranı, sıfır teknik uyarı ile tam otomatik Steam hazırlama, Steam Mağaza'da Sepete Ekle yanında Nopus Library ile Ekle butonu, Steam Profil entegrasyonu ve resimli detaylı Koleksiyon Paketleri arayüzü.",
      discord_url: "https://discord.gg/etX6YTJ8DY",
      website_url: "https://nopusdevelopment.com.tr",
      released_at: "2027-01-02T07:53:00Z"
    });
  }

  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.3.9",
    min_version: "1.3.9",
    force_update: true,
    msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    fallback_msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    sha256: "c1cdebede0ad3936d0c69fa0d860d7bf712b58226ae15aa1e5876dfc50272d3b",
    lte_version: "1.2.0",
    lte_url: LTE_EXE_URL,
    lte_fallback_url: LTE_FALLBACK_URL,
    lte_sha256: LTE_SHA256,
    lte_size_bytes: LTE_SIZE_BYTES,
    notes: "Nopus Steam Library v1.3.9: Üyelik süre göstergesi geri getirildi, Online Yama uyumluluk ve kurulu .exe denetimi düzeltildi (kurulu değilse gizlenir, tıklandığında direkt onay penceresi açılır), Kütüphane iki satırlı yeni hızlı işlem çubuğu ile yenilendi, hatalı Yükle Tetikle ve Geçersiz İçerik Yapılandırması sorunları çözüldü (manifest önbellekleme eklendi), veritabanında olmayan oyunlarda çökme yerine İstek Listesi onay penceresi sağlandı, Oynayan Arkadaşlar filtresi düzeltildi, Steam Başarımları ve Saat Hilesi SteamWorks süreci onarıldı.",
    discord_url: "https://discord.gg/etX6YTJ8DY",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2027-01-01T17:13:00Z"
  });
}

