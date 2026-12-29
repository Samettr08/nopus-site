(() => {
  // 160 Verified Paid Steam AppIDs for Arctic Blue Hero Cover Wall (8 strips x 20)
  const HERO_PAID_GAMES = [
    "1174180", "1091500", "1245620", "271590", "1086940", "292030", "1593500", "2322010", "2215430", "1817070",
    "1817190", "2651280", "1151640", "2420110", "1888930", "2531310", "1659420", "1259420", "1850570", "1895880",
    "2358720", "990080", "1551360", "1293830", "2440510", "2050650", "1196590", "883710", "952060", "418370",
    "814380", "374320", "570940", "335300", "1888160", "1627720", "2622380", "1716740", "489830", "377160",
    "22380", "782330", "379720", "480490", "403640", "1252330", "2195250", "2669320", "2488620", "1811260",
    "1172380", "1774580", "1328670", "1237970", "1238810", "1238840", "1517290", "1426210", "2001120", "2124490",
    "287700", "1778820", "1364780", "1971870", "976310", "601150", "2246340", "582010", "1446780", "2054970",
    "2679460", "2161700", "1687950", "1235140", "2072450", "1462040", "2909400", "2515020", "637650", "812140",
    "2208920", "3035570", "582160", "242050", "552520", "2369390", "220240", "460930", "1222140", "870780",
    "108710", "1659040", "208650", "200260", "356190", "241930", "1496790", "2537590", "1250410", "1466860",
    "813780", "949230", "289070", "1295660", "1158310", "916440", "261550", "1771300", "379430", "534380",
    "239140", "1172620", "976730", "1097840", "553850", "2183900", "1142710", "779340", "594570", "368500",
    "1623730", "1601580", "1363080", "1326470", "264710", "252490", "227300", "270880", "413150", "367520",
    "1145360", "1145350", "2379780", "1332010", "1282100", "1903340", "268910", "427520", "294100", "548430",
    "892970", "648800", "242760", "381210", "632360", "1966720", "1248130", "1384160", "632470", "686810",
    "1063730", "1868140", "1604030", "1693980", "1304930", "1182900", "1313860", "1451940", "1599660", "1222680"
  ];

  const heroWall = document.getElementById('heroWall');
  if (heroWall) {
    const rowsCount = 8;
    const rows = Array.from({ length: rowsCount }, () => []);
    HERO_PAID_GAMES.forEach((id, idx) => {
      rows[idx % rowsCount].push(id);
    });

    const frag = document.createDocumentFragment();
    rows.forEach((rowIds, rowIdx) => {
      const rowEl = document.createElement('div');
      rowEl.className = rowIdx % 2 === 1 ? 'rm-hero-row is-reverse' : 'rm-hero-row';
      rowEl.style.animationDuration = `${102 + (rowIdx % 4) * 14}s`;
      const loopIds = rowIds.concat(rowIds);
      loopIds.forEach((appId) => {
        const tile = document.createElement('div');
        tile.className = 'rm-hero-tile';
        const img = document.createElement('img');
        img.src = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
        img.alt = '';
        img.loading = 'eager';
        img.decoding = 'async';
        img.onerror = () => {
          img.style.opacity = '0.25';
        };
        tile.appendChild(img);
        rowEl.appendChild(tile);
      });
      frag.appendChild(rowEl);
    });
    heroWall.appendChild(frag);
  }

  const navAccountBtn = document.getElementById('navAccountBtn');
  if (navAccountBtn) {
    fetch('/api/auth/web-me', { credentials: 'include', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (res?.ok && res.user?.username) {
          const span = navAccountBtn.querySelector('span');
          if (span) span.textContent = res.user.username;
        }
      })
      .catch(() => {});
  }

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
