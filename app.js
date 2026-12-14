// Canlı etkileşimli Nopusbyedpi penceresi ve kopyalama butonları

(() => {
  const powerBtn = document.getElementById('simPower');
  const powerLabel = document.getElementById('simPowerLabel');
  const stateLine = document.getElementById('simStateLine');
  const noteCard = document.getElementById('simNoteText');
  const noteBadge = document.getElementById('simNoteBadge');
  const modeBtns = [...document.querySelectorAll('.n-mode-btn')];
  const platBtns = [...document.querySelectorAll('.n-win__switch button')];
  const rows = [
    document.getElementById('simRow1'),
    document.getElementById('simRow2'),
    document.getElementById('simRow3'),
  ];

  const MODE_TEXT = {
    Otomatik: {
      note: 'Hem siteler hem oyunlar için dengeli ayar seçili. Ek ayar yapmana gerek kalmaz.',
      ping: 'Değişmez',
    },
    GameMod: {
      note: 'Ses ve oyun trafiğine hiç dokunmaz. Discord konuşmaları ve oyun pingin sabit kalır.',
      ping: 'Sıfır gecikme',
    },
    GuardPass: {
      note: 'Zorlu yurt veya katı ev internetlerinde bile engeli aşmak için ek bölme uygular.',
      ping: 'Çok düşük',
    },
  };

  let connected = true;
  let platform = 'windows';
  let mode = 'Otomatik';

  function render() {
    if (!powerBtn || !stateLine || !noteCard) return;

    powerBtn.classList.toggle('is-on', connected);
    powerBtn.setAttribute('aria-pressed', String(connected));
    powerLabel.textContent = connected ? 'Bağlı' : 'Kapalı';

    const platText = platform === 'windows' ? 'Bilgisayar (Windows)' : 'Telefon (Android)';
    stateLine.textContent = connected ? `${platText} · ${mode} açık` : `${platText} · Beklemede`;

    const info = MODE_TEXT[mode] || MODE_TEXT.Otomatik;
    noteCard.textContent = connected
      ? info.note
      : 'Şu an kapalı. Düğmeye bastığında engeller tek dokunuşla açılır.';

    if (noteBadge) {
      noteBadge.textContent = connected ? 'Açık' : 'Kapalı';
      noteBadge.className = connected ? 'n-chip' : 'n-chip n-chip--off';
    }

    const vals = connected
      ? ['Açık', 'Açık', info.ping]
      : ['Engelli olabilir', 'Engelli olabilir', 'Normal'];

    rows.forEach((chip, i) => {
      if (!chip) return;
      chip.textContent = vals[i];
      chip.className = connected ? 'n-chip' : 'n-chip n-chip--off';
    });
  }

  powerBtn?.addEventListener('click', () => {
    connected = !connected;
    render();
  });

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode || 'Otomatik';
      connected = true;
      modeBtns.forEach((b) => b.classList.toggle('is-on', b === btn));
      render();
    });
  });

  platBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      platform = btn.dataset.plat || 'windows';
      platBtns.forEach((b) => b.classList.toggle('is-on', b === btn));
      render();
    });
  });

  document.querySelectorAll('.dl-copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.copy;
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        const orig = btn.textContent;
        btn.textContent = 'Kopyalandı';
        setTimeout(() => {
          btn.textContent = orig;
        }, 1600);
      } catch {
        btn.textContent = 'Seçip kopyala';
      }
    });
  });

  render();
})();
