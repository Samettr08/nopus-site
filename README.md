# Nopus Development — Web & Dağıtım Portalı

[nopusdevelopment.com.tr](https://nopusdevelopment.com.tr) adresinin resmi statik arayüzü, indirme dağıtım deposu ve açık kaynak proje vitrini.

## İçerik
- **`index.html`, `styles.css`, `app.js`**: Siyah-beyaz teknik tasarım, canlı etkileşimli `Nopusbyedpi` simülasyonu, SHA-256 doğrulama ve [Samettr08](https://github.com/Samettr08) proje kataloğu.
- **`downloads/nopusbyedpi.exe`**: Windows 10/11 x64 statik CRT'li (`+crt-static`) tek paket `v1.1.0` (`1.620.992` bayt).
- **`downloads/nopusbyedpi-v1.1.0.apk`**: Android 8.0–15 (`arm64-v8a` + `armeabi-v7a`) root'suz `VpnService` sürümü `v1.1.0` (`914.354` bayt).
- **`vercel.json`, `api/release.js`, `index.php`**: Vercel Edge CDN yapılandırması + JSON sürüm uç noktası + PHP uyumluluk girişi.

## Dağıtım
GitHub deposu doğrudan **Vercel**'e bağlanır ve DNS/SSL katmanı **Cloudflare (`Full Strict`)** arkasında sunulur.
