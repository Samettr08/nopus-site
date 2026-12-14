export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  res.status(200).json({
    product: 'Nopusbyedpi',
    version: '1.1.0',
    domain: 'https://nopusdevelopment.com.tr',
    authors: ['Samettr08', 'guestiyy'],
    artifacts: {
      windows: {
        file: '/downloads/nopusbyedpi.exe',
        bytes: 1620992,
        sha256: 'abfc483890345d57b5498d893af4d57ffedd8e36e6347d0c335ecd3dc4eb5575',
        mirror: 'https://github.com/Samettr08/Nopusbyedpi/releases/download/v1.1.0/nopusbyedpi.exe'
      },
      android: {
        file: '/downloads/nopusbyedpi-v1.1.0.apk',
        bytes: 914354,
        sha256: '5085bc8a38631939a15815452e6bdf711beca25f3b66097f2487c31b334837ca',
        mirror: 'https://github.com/Samettr08/Nopusbyedpi/releases/download/v1.1.0/nopusbyedpi-v1.1.0.apk'
      }
    }
  });
}
