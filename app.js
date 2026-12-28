(() => {
  const header = document.querySelector('.rm-header');
  const syncHeader = () => {
    if (!header) return;
    header.classList.toggle('is-scrolled', window.scrollY > 18);
  };
  syncHeader();
  window.addEventListener('scroll', syncHeader, { passive: true });

  // Build tick ruler bars cleanly like RadeMark
  const ruler = document.getElementById('tourRuler');
  const cursor = document.createElement('div');
  cursor.className = 'rm-ruler-cursor';
  if (ruler) {
    const tickCount = 49;
    for (let i = 0; i < tickCount; i++) {
      const tick = document.createElement('span');
      tick.className = i % 12 === 0 ? 'rm-ruler-tick major' : 'rm-ruler-tick';
      ruler.appendChild(tick);
    }
    ruler.appendChild(cursor);
  }

  const tabs = Array.from(document.querySelectorAll('.rm-tour-tab'));
  const screenImg = document.getElementById('tourScreenImg');
  const caption = document.getElementById('tourCaption');

  const selectTab = (tab) => {
    if (!tab) return;
    const idx = Number(tab.dataset.idx || 0);
    tabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (screenImg) {
      screenImg.style.opacity = '0.35';
      const nextSrc = tab.dataset.src || '';
      const nextAlt = tab.dataset.alt || 'NopusLauncher';
      window.setTimeout(() => {
        screenImg.src = nextSrc;
        screenImg.alt = nextAlt;
        screenImg.style.opacity = '1';
      }, 95);
    }
    if (caption) {
      caption.textContent = tab.dataset.desc || '';
    }
    // 5 tabs align at 10%, 30%, 50%, 70%, 90%
    cursor.style.left = `${10 + idx * 20}%`;
  };

  if (tabs.length) {
    selectTab(tabs[0]);
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => selectTab(tab));
    });
  }

  // Watch tour button cycles highlight gently
  const watchBtn = document.getElementById('watchTourBtn');
  if (watchBtn && tabs.length) {
    let autoIdx = 0;
    let autoTimer = null;
    watchBtn.addEventListener('click', () => {
      if (autoTimer) window.clearInterval(autoTimer);
      autoIdx = 0;
      selectTab(tabs[0]);
      autoTimer = window.setInterval(() => {
        autoIdx += 1;
        if (autoIdx >= tabs.length) {
          window.clearInterval(autoTimer);
          autoTimer = null;
          return;
        }
        selectTab(tabs[autoIdx]);
      }, 2400);
    });
  }

  // FAQ Accordion
  const faqItems = Array.from(document.querySelectorAll('.rm-faq-item'));
  faqItems.forEach((item) => {
    const btn = item.querySelector('.rm-faq-q');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const willOpen = !item.classList.contains('is-open');
      faqItems.forEach((other) => {
        other.classList.remove('is-open');
        other.querySelector('.rm-faq-q')?.setAttribute('aria-expanded', 'false');
      });
      if (willOpen) {
        item.classList.add('is-open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });

  // SHA-256 Verification Modal + live /version.json sync
  const shaModal = document.getElementById('shaModal');
  const openBtn = document.getElementById('openShaModalBtn');
  const closeBtn = document.getElementById('closeShaModalBtn');
  const heroVerLabel = document.getElementById('heroVerLabel');
  const shaVerText = document.getElementById('shaVerText');
  const shaHashText = document.getElementById('shaHashText');

  const toggleModal = (open) => {
    if (!shaModal) return;
    shaModal.classList.toggle('is-open', open);
    shaModal.setAttribute('aria-hidden', open ? 'false' : 'true');
  };

  openBtn?.addEventListener('click', () => toggleModal(true));
  closeBtn?.addEventListener('click', () => toggleModal(false));
  shaModal?.addEventListener('click', (e) => {
    if (e.target === shaModal) toggleModal(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toggleModal(false);
  });

  fetch('/version.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => {
      if (!v) return;
      if (v.version) {
        if (heroVerLabel) heroVerLabel.textContent = `v${v.version}`;
        if (shaVerText) shaVerText.textContent = `v${v.version}`;
      }
      if (v.sha256 && shaHashText) {
        shaHashText.textContent = v.sha256;
      }
    })
    .catch(() => {});
})();
