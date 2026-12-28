export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    product: 'NopusLauncher',
    version: '1.2.0',
    domain: 'https://nopusdevelopment.com.tr',
    msi: '/downloads/setupnopus.msi',
    version_json: '/version.json',
    vram: '/vram'
  });
}
