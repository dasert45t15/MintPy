// ============================================================================
// MintPy Desktop Adaptive Classic Motion Engine (60fps GPU Accelerated)
// - Exact DOM-ordered directional view & drill-in/back transitions
// - Adaptive top-to-bottom / bottom-to-top stagger wave for lists & cards
// - Directional track switching (prev / next / direct pick)
// - Smooth row-delete collapse, orb transfer arc, soft ripples & 3D card tilt
// ============================================================================
(function () {
  'use strict';

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.mintpyFX = {
      flashThemeVeil: () => {},
      setViewDirection: () => {},
      applyAdaptiveStagger: () => {},
      setTrackDirection: () => {},
      spawnSparkBurst: () => {},
      celebratePlaylistCreate: () => {},
      animateTrackTransfer: () => {},
      animateRowDelete: (rowEl, onDone) => {
        if (rowEl) rowEl.classList.add('row-removing');
        setTimeout(() => onDone && onDone(), 120);
      }
    };
    return;
  }

  // Matches exact sidebar DOM order in src/index.html
  const VIEW_ORDER = ['home', 'search', 'history', 'favorites', 'playlists', 'library', 'settings'];
  let lastView = 'home';
  let lastViewIdx = 0;
  let navDir = 'down'; // 'down' | 'up' | 'forward' | 'back'

  const STAGGER_SELECTOR = '.track-row, .pl-row, .rec-card, .settings-group, .wp-card, .queue-item';

  // --- 1. Directional View & Drill-In Choreography ---
  function setViewDirection(nextView) {
    const next = String(nextView || 'home');
    const prev = lastView;
    const rootStyle = document.documentElement.style;

    if (next.startsWith('playlist-') && !prev.startsWith('playlist-')) {
      navDir = 'forward';
      rootStyle.setProperty('--mp-view-x', '18px');
      rootStyle.setProperty('--mp-view-y', '0px');
      rootStyle.setProperty('--mp-row-x', '8px');
      rootStyle.setProperty('--mp-row-y', '10px');
    } else if (prev.startsWith('playlist-') && next === 'playlists') {
      navDir = 'back';
      rootStyle.setProperty('--mp-view-x', '-18px');
      rootStyle.setProperty('--mp-view-y', '0px');
      rootStyle.setProperty('--mp-row-x', '-8px');
      rootStyle.setProperty('--mp-row-y', '-10px');
    } else {
      const baseName = next.startsWith('playlist-') ? 'playlists' : next;
      const idx = VIEW_ORDER.indexOf(baseName);
      if (idx !== -1 && idx < lastViewIdx) {
        navDir = 'up';
        rootStyle.setProperty('--mp-view-x', '0px');
        rootStyle.setProperty('--mp-view-y', '-14px');
        rootStyle.setProperty('--mp-row-x', '0px');
        rootStyle.setProperty('--mp-row-y', '-12px');
      } else if (idx !== -1 && idx > lastViewIdx) {
        navDir = 'down';
        rootStyle.setProperty('--mp-view-x', '0px');
        rootStyle.setProperty('--mp-view-y', '14px');
        rootStyle.setProperty('--mp-row-x', '0px');
        rootStyle.setProperty('--mp-row-y', '12px');
      } else {
        navDir = 'down';
        rootStyle.setProperty('--mp-view-x', '0px');
        rootStyle.setProperty('--mp-view-y', '8px');
        rootStyle.setProperty('--mp-row-x', '0px');
        rootStyle.setProperty('--mp-row-y', '8px');
      }
      if (idx !== -1) lastViewIdx = idx;
    }

    lastView = next;
  }

  // --- 2. Adaptive Top-to-Bottom / Bottom-to-Top Stagger Wave ---
  function applyAdaptiveStagger(container, opts = {}) {
    if (!container || !container.querySelectorAll) return;
    const selector = opts.selector || STAGGER_SELECTOR;
    const items = container.querySelectorAll(selector);
    if (!items.length) return;

    const dir = opts.direction || navDir;
    const reverse = dir === 'up' || dir === 'back';
    const maxWave = 14;
    const foldY = (window.innerHeight || 800) + 80;

    let visibleCount = 0;
    let measured = false;
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (r.height > 0) {
        measured = true;
        if (r.top < foldY) visibleCount++;
        else break;
      }
    }

    if (!measured) visibleCount = Math.min(items.length, 12);
    else visibleCount = Math.max(1, Math.min(visibleCount, maxWave));

    for (let i = 0; i < items.length; i++) {
      const delayIdx = i < visibleCount ? (reverse ? (visibleCount - 1 - i) : i) : 0;
      items[i].style.setProperty('--row-i', String(delayIdx));
    }
  }

  // --- 3. Directional Track Switch Offset ---
  function setTrackDirection(delta) {
    const rootStyle = document.documentElement.style;
    if (delta > 0) {
      rootStyle.setProperty('--mp-track-x', '18px');
      rootStyle.setProperty('--mp-track-y', '0px');
    } else if (delta < 0) {
      rootStyle.setProperty('--mp-track-x', '-18px');
      rootStyle.setProperty('--mp-track-y', '0px');
    } else {
      rootStyle.setProperty('--mp-track-x', '0px');
      rootStyle.setProperty('--mp-track-y', '8px');
    }
  }

  // --- 4. Cinematic Theme Crossfade Veil ---
  let veilEl = null;
  let veilTimer = null;
  function flashThemeVeil() {
    if (document.body.classList.contains('mini-mode')) return;
    if (!veilEl) {
      veilEl = document.createElement('div');
      veilEl.className = 'mp-theme-veil';
      document.body.appendChild(veilEl);
    }
    veilEl.classList.remove('active');
    void veilEl.offsetWidth;
    veilEl.classList.add('active');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => veilEl.classList.remove('active'), 420);
  }

  // --- 5. Subtle Classic Pointer Ripple ---
  const RIPPLE_SELECTOR = '.play-btn, .ctrl-btn, .nav-btn, .search-btn, .bar-tool-btn, .mini-ctrl';
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const btn = e.target.closest(RIPPLE_SELECTOR);
    if (!btn || btn.disabled) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ripple = document.createElement('span');
    ripple.className = 'mp-ripple';
    const size = Math.max(rect.width, rect.height) * 1.6;
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    setTimeout(() => ripple.remove(), 600);
  }, { passive: true });

  // --- 6. Classic Heart Spark Burst ---
  function spawnSparkBurst(x, y) {
    const container = document.createElement('div');
    container.className = 'mp-spark-burst';
    container.style.left = `${x}px`;
    container.style.top = `${y}px`;
    const count = 8;
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.3;
      const dist = 18 + Math.random() * 18;
      p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
      container.appendChild(p);
    }
    document.body.appendChild(container);
    setTimeout(() => container.remove(), 580);
  }

  document.addEventListener('click', (e) => {
    const fav = e.target.closest('.fav-btn');
    if (!fav) return;
    const rect = fav.getBoundingClientRect();
    spawnSparkBurst(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }, true);

  // --- 7. Smooth 3D Card Tilt & Glare ---
  const TILT_SELECTOR = '.rec-card, .pl-row';
  let activeTiltEl = null;

  document.addEventListener('pointermove', (e) => {
    if (document.body.classList.contains('mini-mode')) return;
    const card = e.target.closest(TILT_SELECTOR);
    if (activeTiltEl && activeTiltEl !== card) {
      activeTiltEl.style.transform = '';
      activeTiltEl.classList.remove('is-tilting');
      activeTiltEl = null;
    }
    if (!card) return;
    activeTiltEl = card;
    const r = card.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const nx = (e.clientX - r.left) / r.width - 0.5;
    const ny = (e.clientY - r.top) / r.height - 0.5;
    const rotY = (nx * 7).toFixed(2);
    const rotX = (-ny * 7).toFixed(2);
    card.classList.add('is-tilting');
    card.style.setProperty('--glare-x', `${Math.round((nx + 0.5) * 100)}%`);
    card.style.setProperty('--glare-y', `${Math.round((ny + 0.5) * 100)}%`);
    card.style.transform = `perspective(750px) rotateX(${rotX}deg) rotateY(${rotY}deg) translateY(-2px) scale(1.012)`;
  }, { passive: true });

  window.addEventListener('pointerleave', () => {
    if (activeTiltEl) {
      activeTiltEl.style.transform = '';
      activeTiltEl.classList.remove('is-tilting');
      activeTiltEl = null;
    }
  });

  // --- 8. Smooth Height-Collapse Row Deletion ---
  function animateRowDelete(rowEl, onDone) {
    if (!rowEl) {
      if (onDone) onDone();
      return;
    }
    const h = rowEl.offsetHeight;
    if (h > 0) {
      rowEl.style.maxHeight = `${h}px`;
      rowEl.style.overflow = 'hidden';
      void rowEl.offsetHeight;
    }
    rowEl.classList.add('row-removing');
    setTimeout(() => {
      if (onDone) onDone();
    }, 220);
  }

  // --- 9. Soft Playlist Creation Pulse ---
  function celebratePlaylistCreate(anchorEl) {
    let cx = window.innerWidth / 2;
    let cy = window.innerHeight / 2;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        cx = r.left + r.width / 2;
        cy = r.top + r.height / 2;
      }
    }
    const layer = document.createElement('div');
    layer.className = 'mp-fx-layer';
    document.body.appendChild(layer);

    const ring = document.createElement('span');
    ring.className = 'mp-create-pulse';
    ring.style.left = `${cx}px`;
    ring.style.top = `${cy}px`;
    layer.appendChild(ring);
    setTimeout(() => layer.remove(), 460);
  }

  // --- 10. Classic Orb Arc Transfer to Playlists Nav ---
  function animateTrackTransfer(sourceEl, targetEl) {
    if (!sourceEl) return;
    const sr = sourceEl.getBoundingClientRect();
    if (sr.width <= 0 || sr.height <= 0) return;

    const dest = targetEl || document.querySelector('.nav-btn[data-view="playlists"]');
    const tr = dest ? dest.getBoundingClientRect() : null;
    const sx = sr.left + sr.width / 2;
    const sy = sr.top + sr.height / 2;
    const tx = tr && tr.width > 0 ? (tr.left + tr.width / 2) : sx;
    const ty = tr && tr.height > 0 ? (tr.top + tr.height / 2) : (sy - 80);

    const layer = document.createElement('div');
    layer.className = 'mp-fx-layer';
    document.body.appendChild(layer);

    const orb = document.createElement('span');
    orb.className = 'mp-trail-orb';
    orb.style.left = `${sx}px`;
    orb.style.top = `${sy}px`;
    orb.style.setProperty('--tx', `${Math.round(tx - sx)}px`);
    orb.style.setProperty('--ty', `${Math.round(ty - sy)}px`);
    layer.appendChild(orb);

    if (dest) {
      setTimeout(() => {
        dest.classList.remove('pl-receive-pulse');
        void dest.offsetWidth;
        dest.classList.add('pl-receive-pulse');
        setTimeout(() => dest.classList.remove('pl-receive-pulse'), 380);
      }, 280);
    }

    setTimeout(() => layer.remove(), 480);
  }

  window.mintpyFX = {
    flashThemeVeil,
    setViewDirection,
    applyAdaptiveStagger,
    setTrackDirection,
    spawnSparkBurst,
    celebratePlaylistCreate,
    animateTrackTransfer,
    animateRowDelete
  };
})();
