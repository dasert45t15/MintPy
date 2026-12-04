// ============================================================================
// Pure-JS Minimal ISO 18004 QR Code Generator (Byte Mode, Versions 2..6, ECC L)
// ============================================================================
(function () {
  'use strict';

  const VERSIONS = [
    { ver: 2, size: 25, dataCap: 34, ecLen: 10, align: [6, 18] },
    { ver: 3, size: 29, dataCap: 55, ecLen: 15, align: [6, 22] },
    { ver: 4, size: 33, dataCap: 80, ecLen: 20, align: [6, 26] },
    { ver: 5, size: 37, dataCap: 108, ecLen: 26, align: [6, 30] },
    { ver: 6, size: 41, dataCap: 136, ecLen: 36, align: [6, 34] }
  ];

  // ISO 18004 Table C.1 Format Info (ECC L = 01, masks 0..7)
  const FORMAT_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(ecLen) {
    let g = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(g.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < g.length; j++) {
        next[j] ^= g[j];
        next[j + 1] ^= gfMul(g[j], factor);
      }
      g = next;
    }
    return g;
  }

  function rsCompute(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(data.length + ecLen);
    rem.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = rem[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          rem[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return rem.slice(data.length);
  }

  function encodeDataBits(bytes, dataCap) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    const maxBits = dataCap * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const out = new Uint8Array(dataCap);
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      out[i >> 3] = b;
    }
    let idx = bits.length >> 3;
    let padToggle = 0;
    while (idx < dataCap) {
      out[idx++] = padToggle ? 0x11 : 0xec;
      padToggle ^= 1;
    }
    return out;
  }

  function buildMatrix(spec) {
    const N = spec.size;
    const m = Array.from({ length: N }, () => new Int8Array(N)); // 0=free, 1=white, 2=black
    const setMod = (r, c, dark) => {
      if (r >= 0 && r < N && c >= 0 && c < N) m[r][c] = dark ? 2 : 1;
    };

    const placeFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= N || c < 0 || c >= N) continue;
          const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (
            dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
          );
          setMod(r, c, dark);
        }
      }
    };

    placeFinder(0, 0);
    placeFinder(0, N - 7);
    placeFinder(N - 7, 0);

    // Alignment patterns
    for (const r0 of spec.align) {
      for (const c0 of spec.align) {
        if (m[r0][c0] !== 0) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setMod(r0 + dr, c0 + dc, dark);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < N - 8; i++) {
      if (m[6][i] === 0) setMod(6, i, i % 2 === 0);
      if (m[i][6] === 0) setMod(i, 6, i % 2 === 0);
    }

    // Dark module + reserve format info
    setMod(N - 8, 8, true);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (m[8][i] === 0) m[8][i] = 1;
        if (m[i][8] === 0) m[i][8] = 1;
      }
    }
    for (let i = N - 8; i < N; i++) {
      if (m[8][i] === 0) m[8][i] = 1;
      if (i > N - 8 && m[i][8] === 0) m[i][8] = 1;
    }
    return m;
  }

  function applyMaskAndFormat(base, codewords, maskId) {
    const N = base.length;
    const g = base.map((row) => new Uint8Array(row.length));
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2 + (r * c) % 3) === 0,
      (r, c) => (((r * c) % 2 + (r * c) % 3) % 2) === 0,
      (r, c) => (((r + c) % 2 + (r * c) % 3) % 2) === 0
    ][maskId];

    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let col = N - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < N; i++) {
        const up = (((N - 1 - col) >> 1) & 1) === 0;
        const r = up ? N - 1 - i : i;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (base[r][c] !== 0) {
            g[r][c] = base[r][c] === 2 ? 1 : 0;
          } else {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            if (maskFn(r, c)) bit ^= 1;
            g[r][c] = bit;
          }
        }
      }
    }

    const fmt = FORMAT_L[maskId];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> i) & 1;
      // Vertical top-left + bottom-left
      if (i < 6) g[i][8] = bit;
      else if (i < 8) g[i + 1][8] = bit;
      else g[N - 15 + i][8] = bit;
      // Horizontal top-right + top-left
      if (i < 8) g[8][N - 1 - i] = bit;
      else if (i < 9) g[8][7] = bit;
      else g[8][14 - i] = bit;
    }
    return g;
  }

  function penaltyScore(g) {
    const N = g.length;
    let score = 0;
    for (let r = 0; r < N; r++) {
      let runC = 1, runR = 1;
      for (let c = 1; c < N; c++) {
        if (g[r][c] === g[r][c - 1]) runR++; else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; }
        if (g[c][r] === g[c - 1][r]) runC++; else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; }
      }
      if (runR >= 5) score += 3 + (runR - 5);
      if (runC >= 5) score += 3 + (runC - 5);
    }
    for (let r = 0; r < N - 1; r++) {
      for (let c = 0; c < N - 1; c++) {
        const v = g[r][c];
        if (v === g[r + 1][c] && v === g[r][c + 1] && v === g[r + 1][c + 1]) score += 3;
      }
    }
    return score;
  }

  function encode(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const spec = VERSIONS.find((v) => bytes.length + 2 <= v.dataCap) || VERSIONS[VERSIONS.length - 1];
    const truncated = bytes.slice(0, spec.dataCap - 2);
    const data = encodeDataBits(truncated, spec.dataCap);
    const ecc = rsCompute(data, spec.ecLen);
    const codewords = new Uint8Array(data.length + ecc.length);
    codewords.set(data);
    codewords.set(ecc, data.length);

    const base = buildMatrix(spec);
    let bestGrid = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const grid = applyMaskAndFormat(base, codewords, mask);
      const s = penaltyScore(grid);
      if (s < bestScore) {
        bestScore = s;
        bestGrid = grid;
      }
    }
    return bestGrid;
  }

  function drawToCanvas(canvas, text, pxSize = 148) {
    if (!canvas) return false;
    const grid = encode(text);
    const N = grid.length;
    const quiet = 3;
    const modules = N + quiet * 2;
    const scale = Math.max(2, Math.floor(pxSize / modules));
    const dim = modules * scale;
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#0d1117';
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (grid[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return true;
  }

  window.MintPyQR = { encode, drawToCanvas };
})();
