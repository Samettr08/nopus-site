import { sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  sendJson(res, 200, {
    product: "NopusLauncher",
    version: "1.2.0",
    min_version: "1.0.0",
    force_update: false,
    msi_url: "https://raw.githubusercontent.com/Samettr08/nopus-site/main/downloads/setupnopus.msi",
    fallback_msi_url: "https://api.nopusdevelopment.com.tr/downloads/setupnopus.msi",
    sha256: "1bd402b7b2b2503b5a6f6f68f0c8a9ebb0dc1a4880ee4beb1d9196a779596f8e",
    notes: "NopusLauncher v1.2.0: Yeni logo, sepetle toplu oyun ekleme, kütüphane içi modern DLC seçimi, /vram yılbaşı kar efekti ve bakım modu.",
    discord_url: "https://discord.gg/s6BvNHan7R",
    website_url: "https://nopusdevelopment.com.tr",
    released_at: "2026-12-28T14:26:00Z"
  });
}
