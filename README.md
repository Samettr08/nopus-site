# NopusLauncher — Web & Dağıtım Portalı

[nopusdevelopment.com.tr](https://nopusdevelopment.com.tr) — NopusLauncher v1.2 resmi web sitesi, `/vram` uzaktan yönetim uç noktası, otomatik güncelleyici (`/version.json`) ve MSI dağıtım portalı.

## İçerik
- **`index.html`, `styles.css`, `app.js`**: Yalnızca **NopusLauncher** için karanlık atmosferik vitrin, interaktif ekran turu ve SSS.
- **`admin.html`, `getkey.html`, `log.html`**: Yönetici konsolu, `.lua` oyun/DLC yönetimi, uzaktan `/vram` kontrolleri (`snow`, `maintenance`) ve denetim kayıtları.
- **`downloads/setupnopus.msi`**: NopusLauncher v1.2 Windows x64 kurulum paketi.
- **`api/*`, `vercel.json`**: Cloudflare D1 destekli kimlik/lisans/katalog/vram API katmanı.
