(function () {
  'use strict';

  // Mobil menü
  const menuToggle = document.getElementById('menuToggle');
  const mobileSheet = document.getElementById('mobileSheet');
  if (menuToggle && mobileSheet) {
    const closeSheet = function () {
      mobileSheet.hidden = true;
      menuToggle.setAttribute('aria-expanded', 'false');
    };
    menuToggle.addEventListener('click', function () {
      const open = mobileSheet.hidden;
      mobileSheet.hidden = !open;
      menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    mobileSheet.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', closeSheet);
    });
  }

  // Canlı Etkileşimli Ürün Önizlemesi (Hero App Frame)
  const simState = {
    active: true,
    platform: 'windows',
    mode: 'Otomatik',
  };

  const traces = {
    Otomatik: '[client] TLS ClientHello -> split(2B) + SNI-mid -> 200 OK',
    GameMod: '[game] TLS -> split(1B) | UDP(RakNet/Voice) -> direct 0ms pass',
    GuardPass: '[guard] TLS -> split(1B, 2B) + MSG_OOB + triple-SNI -> 200 OK',
  };

  const simOrb = document.getElementById('simOrb');
  const simOrbLabel = document.getElementById('simOrbLabel');
  const simStatusLine = document.getElementById('simStatusLine');
  const simStatusText = document.getElementById('simStatusText');
  const simTrace = document.getElementById('simTrace');

  function renderSim() {
    if (!simOrb) return;
    simOrb.classList.toggle('is-on', simState.active);
    simOrb.setAttribute('aria-pressed', simState.active ? 'true' : 'false');
    simOrbLabel.textContent = simState.active ? 'BAĞLI' : 'BAĞLAN';
    if (simStatusLine) simStatusLine.classList.toggle('is-on', simState.active);
    const codeEl = simTrace && simTrace.querySelector('code');

    if (!simState.active) {
      simStatusText.textContent = 'Hazır · Beklemede';
      if (codeEl) codeEl.textContent = '[idle] Bağlan düğmesine basıldığında koruma başlar';
    } else if (simState.platform === 'windows') {
      simStatusText.textContent = 'Aktif · Windows 127.0.0.1:8880 (SOCKS5h + DoH)';
      if (codeEl) codeEl.textContent = traces[simState.mode];
    } else {
      simStatusText.textContent = 'Aktif · Android VpnService TUN (smoltcp + protect)';
      if (codeEl) codeEl.textContent = '[tun0] ' + traces[simState.mode];
    }
  }

  if (simOrb) {
    simOrb.addEventListener('click', function () {
      simState.active = !simState.active;
      renderSim();
    });
  }

  document.querySelectorAll('.plat-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      simState.platform = btn.dataset.plat;
      document.querySelectorAll('.plat-btn').forEach(function (b) {
        b.classList.toggle('active', b === btn);
      });
      renderSim();
    });
  });

  document.querySelectorAll('.sim-mode').forEach(function (btn) {
    btn.addEventListener('click', function () {
      simState.mode = btn.dataset.simMode;
      document.querySelectorAll('.sim-mode').forEach(function (b) {
        b.classList.toggle('active', b === btn);
      });
      renderSim();
    });
  });

  // Diyagram Animasyonu Duraklatma (a11y)
  const pauseBtn = document.getElementById('diagramPauseBtn');
  const diagramEl = document.getElementById('pipelineDiagram');
  if (pauseBtn && diagramEl) {
    pauseBtn.addEventListener('click', function () {
      const svg = diagramEl.querySelector('svg');
      const paused = pauseBtn.getAttribute('aria-pressed') === 'true';
      if (svg && typeof svg.pauseAnimations === 'function') {
        if (paused) svg.unpauseAnimations();
        else svg.pauseAnimations();
      }
      diagramEl.classList.toggle('is-paused', !paused);
      pauseBtn.setAttribute('aria-pressed', paused ? 'false' : 'true');
      pauseBtn.textContent = paused ? 'Duraklat' : 'Devam Et';
    });
  }

  // SHA-256 Kopyalama Butonları
  document.querySelectorAll('.copy-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const text = btn.dataset.copy;
      if (!text || !navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(function () {
        const orig = btn.textContent;
        btn.textContent = 'Kopyalandı ✓';
        setTimeout(function () {
          btn.textContent = orig;
        }, 1800);
      });
    });
  });

  // Mimari Sekmeleri
  const archIndicator = document.getElementById('archIndicator');
  const archTabs = Array.from(document.querySelectorAll('.tab-btn'));
  archTabs.forEach(function (btn, idx) {
    btn.addEventListener('click', function () {
      const target = btn.dataset.archTab;
      archTabs.forEach(function (b) {
        const isSel = b === btn;
        b.classList.toggle('active', isSel);
        b.setAttribute('aria-selected', isSel ? 'true' : 'false');
      });
      if (archIndicator) {
        archIndicator.style.transform = 'translateX(' + idx * 100 + '%)';
      }
      document.querySelectorAll('.tab-panel').forEach(function (panel) {
        panel.classList.toggle('active', panel.dataset.archPanel === target);
      });
    });
  });
})();
