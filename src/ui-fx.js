// ============================================================================
// MintPy Desktop UI Motion Engine (60fps GPU Accelerated)
// - Interactive 3D Card Tilt & Specular Light Sheen
// - Tactile Pointer Ripples & Heart-Spark Particle Bursts
// - Cinematic Theme Veil Crossfade & Directional View Transitions
// ============================================================================
(function () {
  'use strict';

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.mintpyFX = { flashThemeVeil: () => {}, setViewDirection: () => {} };
    return;
  }

  const VIEW_ORDER = ['home', 'search', 'favorites', 'playlists', 'library', 'history', 'settings'];
  let lastViewIdx = 0;

  // --- 1. Directional View Choreography ---
  function setViewDirection(nextView) {
    const baseName = String(nextView || '').startsWith('playlist-') ? 'playlists' : String(nextView || 'home');
    const idx = VIEW_ORDER.indexOf(baseName);
    const dir = (idx === -1 || idx >= lastViewIdx) ? 1 : -1;
    if (idx !== -1) lastViewIdx = idx;
    document.documentElement.style.setProperty('--mp-view-shift', `${dir * 16}px`);
  }

  // --- 2. Cinematic Theme Crossfade Veil ---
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

  // --- 3. Pointer Ripple on Buttons & Nav ---
  const RIPPLE_SELECTOR = '.play-btn, .ctrl-btn, .nav-btn, .search-btn, .bar-tool-btn, .mini-ctrl';
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const btn = e.target.closest(RIPPLE_SELECTOR);
    if (!btn || btn.disabled) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ripple = document.createElement('span');
    ripple.className = 'mp-ripple';
    const size = Math.max(rect.width, rect.height) * 1.65;
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    setTimeout(() => ripple.remove(), 620);
  }, { passive: true });

  // --- 4. Heart Spark Particle Burst on Favorite Click ---
  function spawnSparkBurst(x, y) {
    const container = document.createElement('div');
    container.className = 'mp-spark-burst';
    container.style.left = `${x}px`;
    container.style.top = `${y}px`;
    const count = 8;
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
      const dist = 20 + Math.random() * 18;
      p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
      p.style.setProperty('--rot', `${Math.round(Math.random() * 180)}deg`);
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

  // --- 5. Interactive 3D Perspective Card Tilt & Glare ---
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
    const rotY = (nx * 9).toFixed(2);
    const rotX = (-ny * 9).toFixed(2);
    card.classList.add('is-tilting');
    card.style.setProperty('--glare-x', `${Math.round((nx + 0.5) * 100)}%`);
    card.style.setProperty('--glare-y', `${Math.round((ny + 0.5) * 100)}%`);
    card.style.transform = `perspective(750px) rotateX(${rotX}deg) rotateY(${rotY}deg) translateY(-3px) scale(1.015)`;
  }, { passive: true });

  window.addEventListener('pointerleave', () => {
    if (activeTiltEl) {
      activeTiltEl.style.transform = '';
      activeTiltEl.classList.remove('is-tilting');
      activeTiltEl = null;
    }
  });

  window.mintpyFX = {
    flashThemeVeil,
    setViewDirection,
    spawnSparkBurst
  };
})();
