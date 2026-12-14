export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  res.status(200).json({
    product: 'Nopusbyedpi',
    version: '1.1.1',
    domain: 'https://nopusdevelopment.com.tr',
    authors: ['Samettr08', 'guestiyy'],
    artifacts: {
      windows: {
        version: '1.1.0',
        file: '/downloads/nopusbyedpi.exe',
        bytes: 1620992,
        sha256: 'abfc483890345d57b5498d893af4d57ffedd8e36e6347d0c335ecd3dc4eb5575',
        mirror: 'https://github.com/Samettr08/Nopusbyedpi/releases/download/v1.1.1/nopusbyedpi.exe'
      },
      android: {
        version: '1.1.1',
        file: '/downloads/nopusbyedpi-v1.1.1.apk',
        bytes: 922778,
        sha256: '0621a69552534280b2ffb2a55f05585c0287708454b67f96e76ba600d146efac',
        mirror: 'https://github.com/Samettr08/Nopusbyedpi/releases/download/v1.1.1/nopusbyedpi-v1.1.1.apk'
      }
    }
  });
}
