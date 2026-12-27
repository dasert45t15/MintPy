// ============================================================================
// MintPy Mobile Adaptive Classic Touch Choreography & Gesture Engine
// - Finger-Tracked Swipe-to-Skip on Home Turntable Stage & Sticky Mini-Player
// - Directional Tab Slide Transitions (Left / Right) + Playlist Drill-In / Back
// - Adaptive Top-to-Bottom / Bottom-to-Top Stagger Wave for Lists & Settings
// - Directional Track Switching (Prev / Next / Direct Pick)
// - Smooth Row-Delete Collapse, Soft Ripples & Classic Heart Sparks
// ============================================================================
(function () {
  'use strict';

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.mintpyMobileFX = {
      flashThemeVeil: () => {},
      setTabDirection: () => {},
      applyAdaptiveStagger: () => {},
      setTrackDirection: () => {},
      spawnHeartBurst: () => {},
      celebratePlaylistCreate: () => {},
      animateTrackTransfer: () => {},
      animateRowDelete: (rowEl, onDone) => {
        if (rowEl) rowEl.classList.add('row-removing');
        setTimeout(() => onDone && onDone(), 120);
      }
    };
    return;
  }

  const TAB_ORDER = { home: 0, search: 1, favorites: 2, history: 2, playlists: 3, settings: 4 };
  let lastView = 'home';
  let lastTabIdx = 0;
  let navDir = 'forward'; // 'forward' | 'back'

  const STAGGER_SELECTOR = '.track-row, .settings-group, .queue-item.q-enter';

  // --- 1. Directional Bottom-Nav Tab Slide & Drill-In / Back ---
  function setTabDirection(nextView) {
    const next = String(nextView || 'home');
    const prev = lastView;
    const rootStyle = document.documentElement.style;

    if (next === 'playlist-detail') {
      navDir = 'forward';
      rootStyle.setProperty('--m-slide-x', '24px');
      rootStyle.setProperty('--m-row-y', '12px');
    } else if (prev === 'playlist-detail' && next === 'playlists') {
      navDir = 'back';
      rootStyle.setProperty('--m-slide-x', '-24px');
      rootStyle.setProperty('--m-row-y', '-12px');
    } else {
      const idx = TAB_ORDER[next] !== undefined ? TAB_ORDER[next] : 3;
      if (idx < lastTabIdx) {
        navDir = 'back';
        rootStyle.setProperty('--m-slide-x', '-22px');
        rootStyle.setProperty('--m-row-y', '-12px');
      } else {
        navDir = 'forward';
        rootStyle.setProperty('--m-slide-x', '22px');
        rootStyle.setProperty('--m-row-y', '12px');
      }
      lastTabIdx = idx;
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
    const reverse = dir === 'back';
    const maxWave = 12;
    const foldY = (window.innerHeight || 780) + 60;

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

    if (!measured) visibleCount = Math.min(items.length, maxWave);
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
      rootStyle.setProperty('--m-track-x', '20px');
      rootStyle.setProperty('--m-track-y', '0px');
    } else if (delta < 0) {
      rootStyle.setProperty('--m-track-x', '-20px');
      rootStyle.setProperty('--m-track-y', '0px');
    } else {
      rootStyle.setProperty('--m-track-x', '0px');
      rootStyle.setProperty('--m-track-y', '8px');
    }
  }

  // --- 4. Theme Crossfade Veil ---
  let veilEl = null;
  let veilTimer = null;
  function flashThemeVeil() {
    if (!veilEl) {
      veilEl = document.createElement('div');
      veilEl.className = 'm-theme-veil';
      document.body.appendChild(veilEl);
    }
    veilEl.classList.remove('active');
    void veilEl.offsetWidth;
    veilEl.classList.add('active');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => veilEl.classList.remove('active'), 360);
  }

  // --- 5. Native-Feel Touch Ripple ---
  const RIPPLE_TARGETS = '.nav-tab, .home-play-btn, .home-ctrl-btn, .home-sub-btn, .style-card, .action-btn, .search-go-btn, .chip-btn';
  document.addEventListener('pointerdown', (e) => {
    const target = e.target.closest(RIPPLE_TARGETS);
    if (!target || target.disabled) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ripple = document.createElement('span');
    ripple.className = 'm-touch-ripple';
    const size = Math.max(rect.width, rect.height) * 1.6;
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    target.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    setTimeout(() => ripple.remove(), 580);
  }, { passive: true });

  // --- 6. Classic Heart Spark Particle Burst ---
  function spawnHeartBurst(x, y) {
    const wrap = document.createElement('div');
    wrap.className = 'm-spark-burst';
    wrap.style.left = `${x}px`;
    wrap.style.top = `${y}px`;
    const count = 7;
    for (let i = 0; i < count; i++) {
      const s = document.createElement('i');
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.3;
      const dist = 16 + Math.random() * 16;
      s.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
      s.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
      wrap.appendChild(s);
    }
    document.body.appendChild(wrap);
    setTimeout(() => wrap.remove(), 540);
  }

  document.addEventListener('click', (e) => {
    const fav = e.target.closest('.fav-btn, #homeFavBtn');
    if (!fav) return;
    const rect = fav.getBoundingClientRect();
    spawnHeartBurst(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }, true);

  // --- 7. Finger-Tracked Horizontal Swipe-to-Skip on Turntable Stage & Mini-Player ---
  let dragTarget = null;
  let startX = 0;
  let startY = 0;
  let deltaX = 0;
  let axisLocked = null;

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const stage = e.target.closest('.home-art-stage, #miniPlayerOpen');
    if (!stage) return;
    dragTarget = stage;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    deltaX = 0;
    axisLocked = null;
    dragTarget.style.transition = 'none';
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!dragTarget || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (!axisLocked) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axisLocked = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axisLocked === 'y') {
        dragTarget.style.transition = '';
        dragTarget.style.transform = '';
        dragTarget = null;
        return;
      }
    }

    deltaX = dx;
    const damped = Math.sign(dx) * Math.min(110, Math.abs(dx) * 0.72);
    const rot = (damped * 0.045).toFixed(2);
    const fade = Math.max(0.55, 1 - Math.abs(damped) / 220);
    dragTarget.style.transform = `translate3d(${damped.toFixed(1)}px, 0, 0) rotate(${rot}deg)`;
    dragTarget.style.opacity = fade.toFixed(2);
  }, { passive: true });

  function finishSwipe() {
    if (!dragTarget) return;
    const el = dragTarget;
    const dx = deltaX;
    dragTarget = null;
    axisLocked = null;
    deltaX = 0;

    const player = window.mintpyPlayer;
    if (Math.abs(dx) >= 62 && player) {
      const outX = dx < 0 ? -140 : 140;
      el.style.transition = 'transform 0.2s var(--ease-out), opacity 0.18s ease';
      el.style.transform = `translate3d(${outX}px, 0, 0) scale(0.95)`;
      el.style.opacity = '0.25';
      setTimeout(() => {
        el.style.transition = 'transform 0.3s var(--ease-out), opacity 0.22s ease';
        el.style.transform = '';
        el.style.opacity = '';
        if (dx < 0 && player.next) {
          setTrackDirection(1);
          player.next();
        } else if (dx > 0 && player.prev) {
          setTrackDirection(-1);
          player.prev();
        }
      }, 160);
    } else {
      el.style.transition = 'transform 0.3s var(--ease-out), opacity 0.2s ease';
      el.style.transform = '';
      el.style.opacity = '';
    }
  }

  document.addEventListener('touchend', finishSwipe, { passive: true });
  document.addEventListener('touchcancel', finishSwipe, { passive: true });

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

  // --- 9. Soft Classic Playlist Create Pulse ---
  function celebratePlaylistCreate(anchorEl) {
    let cx = window.innerWidth / 2;
    let cy = window.innerHeight * 0.45;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        cx = r.left + r.width / 2;
        cy = r.top + r.height / 2;
      }
    }
    const layer = document.createElement('div');
    layer.className = 'm-fx-layer';
    document.body.appendChild(layer);

    const ring = document.createElement('span');
    ring.className = 'm-create-pulse';
    ring.style.left = `${cx}px`;
    ring.style.top = `${cy}px`;
    layer.appendChild(ring);
    setTimeout(() => layer.remove(), 460);
  }

  // --- 10. Classic Receive Pulse on Playlist Target Row ---
  function animateTrackTransfer(_sourceEl, targetEl) {
    if (!targetEl) return;
    targetEl.classList.remove('pl-receive-pulse');
    void targetEl.offsetWidth;
    targetEl.classList.add('pl-receive-pulse');
    setTimeout(() => targetEl.classList.remove('pl-receive-pulse'), 380);
  }

  window.mintpyMobileFX = {
    flashThemeVeil,
    setTabDirection,
    applyAdaptiveStagger,
    setTrackDirection,
    spawnHeartBurst,
    celebratePlaylistCreate,
    animateTrackTransfer,
    animateRowDelete
  };
})();
