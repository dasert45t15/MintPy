// ============================================================================
// MintPy 10-Band Parametric/Graphic Equalizer & Presets (Shared UMD Module)
// Frequencies: 32, 64, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz
// ============================================================================
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MintPyEQ = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const BANDS = [
    { freq: 32, label: '32', type: 'lowshelf' },
    { freq: 64, label: '64', type: 'peaking' },
    { freq: 125, label: '125', type: 'peaking' },
    { freq: 250, label: '250', type: 'peaking' },
    { freq: 500, label: '500', type: 'peaking' },
    { freq: 1000, label: '1k', type: 'peaking' },
    { freq: 2000, label: '2k', type: 'peaking' },
    { freq: 4000, label: '4k', type: 'peaking' },
    { freq: 8000, label: '8k', type: 'peaking' },
    { freq: 16000, label: '16k', type: 'highshelf' }
  ];

  const PRESETS = {
    flat: { ru: 'Ровный (Flat)', en: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass: { ru: 'Глубокий бас', en: 'Bass Boost', gains: [6, 5, 4, 2, 0, 0, 0, 1, 1, 1] },
    lofi: { ru: 'Lo-Fi / Винил', en: 'Lo-Fi Warmth', gains: [3, 4, 3, 2, 1, 0, -1, -2, -3, -4] },
    vocal: { ru: 'Чистый вокал', en: 'Clear Vocal', gains: [-2, -1, 0, 2, 4, 4, 3, 2, 1, 0] },
    electronic: { ru: 'Электроника', en: 'Electronic', gains: [5, 4, 1, 0, -1, 1, 2, 4, 5, 5] },
    rock: { ru: 'Рок / Драйв', en: 'Rock', gains: [4, 3, 2, -1, -1, 1, 3, 4, 4, 4] },
    acoustic: { ru: 'Акустика Hi-Fi', en: 'Acoustic Hi-Fi', gains: [3, 2, 1, 1, 2, 2, 3, 3, 4, 3] }
  };

  function clampGain(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(-12, Math.min(12, Math.round(n * 2) / 2));
  }

  function normalizeBands10(settings) {
    if (settings && Array.isArray(settings.eqBands10) && settings.eqBands10.length === 10) {
      return settings.eqBands10.map(clampGain);
    }
    const legacy = settings?.eqBands;
    if (legacy && typeof legacy === 'object') {
      const l = clampGain(legacy.low || 0);
      const m = clampGain(legacy.mid || 0);
      const h = clampGain(legacy.high || 0);
      if (l !== 0 || m !== 0 || h !== 0) {
        return [l, l, l * 0.85, l * 0.5 + m * 0.5, m, m, m * 0.5 + h * 0.5, h * 0.85, h, h].map(clampGain);
      }
    }
    return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  function createFilterChain(audioCtx) {
    const filters = BANDS.map((b) => {
      const f = audioCtx.createBiquadFilter();
      f.type = b.type;
      f.frequency.value = b.freq;
      if (b.type === 'peaking') f.Q.value = 1.4;
      f.gain.value = 0;
      return f;
    });
    for (let i = 0; i < filters.length - 1; i++) {
      filters[i].connect(filters[i + 1]);
    }
    return filters;
  }

  return {
    BANDS,
    PRESETS,
    clampGain,
    normalizeBands10,
    createFilterChain
  };
});
