// 槓鈴功率的合成真值（docs/SPORTS_SCIENCE_SPEC.md B.1「合成等加速—等速—減速曲線，答案可手算」）。不是測試檔，由 lifts-science.test.mjs 匯入。
// 每一下：下降（餘弦，1.2 秒）→ 底部停 0.3 秒 → 向心：等加速 a1 → 等速 vMax → 等減速 a3 到 0 → 頂端停。
// 向心期的真值：平均功率 = m·g·行程 ÷ 時間（起訖速度都是 0，m·a·v 的積分是 0）；峰值 = m·(g + a1)·vMax（等加速段的最後一刻）。
export const G = 9.81;
export function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
export function gauss(r) { let u = 0; while (u === 0) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }

/** reps：[{ a1, vMax, a3, rom }]（向心期）；回傳 { raw, truth: [{ tStart, tEnd, rom, T, pMean, pPeak }] }。 */
export function powerRaw({ fps = 60, reps, noisePx = 1, seed = 7, loadKg = 100, exercise = 'squat', plateM = 0.45, rPx = 75 } = {}) {
  const segs = []; let t = 1.0;
  const truth = [];
  for (const r of reps) {
    const t1 = r.vMax / r.a1, t3 = r.vMax / r.a3;
    const d1 = 0.5 * r.a1 * t1 * t1, d3 = 0.5 * r.a3 * t3 * t3;
    const t2 = (r.rom - d1 - d3) / r.vMax;
    if (!(t2 > 0)) throw new Error('rom 太小');
    const down = 1.2, pause = 0.3, top = 0.8;
    segs.push({ kind: 'down', t0: t, t1: t + down, rom: r.rom });
    t += down;
    segs.push({ kind: 'hold', t0: t, t1: t + pause, y: -r.rom });
    t += pause;
    const tc = t, T = t1 + t2 + t3;
    segs.push({ kind: 'up', t0: tc, t1: tc + T, r, t1s: t1, t2s: t2, t3s: t3, d1, rom: r.rom });
    truth.push({ tStart: tc, tEnd: tc + T, rom: r.rom, T, pMean: loadKg * G * r.rom / T, pPeak: loadKg * (G + r.a1) * r.vMax, vMax: r.vMax });
    t += T;
    segs.push({ kind: 'hold', t0: t, t1: t + top, y: 0 });
    t += top;
  }
  const total = t + 0.6;
  const yAt = (tt) => {
    for (const s of segs) {
      if (tt < s.t0 || tt > s.t1) continue;
      if (s.kind === 'hold') return s.y;
      if (s.kind === 'down') { const u = (tt - s.t0) / (s.t1 - s.t0); return -s.rom * (1 - Math.cos(Math.PI * u)) / 2; }
      const x = tt - s.t0, r = s.r;
      let d;
      if (x <= s.t1s) d = 0.5 * r.a1 * x * x;
      else if (x <= s.t1s + s.t2s) d = s.d1 + r.vMax * (x - s.t1s);
      else { const z = x - s.t1s - s.t2s; d = s.d1 + r.vMax * s.t2s + r.vMax * z - 0.5 * r.a3 * z * z; }
      return -s.rom + d;
    }
    return 0;
  };
  // 真實的功率（逐點，給「同一個時間窗的真值」用）：向心期 m·(g + a)·v，其他時間 0
  const pAt = (tt) => {
    for (const s of segs) {
      if (s.kind !== 'up' || tt < s.t0 || tt > s.t1) continue;
      const x = tt - s.t0, r = s.r;
      if (x <= s.t1s) return loadKg * (G + r.a1) * r.a1 * x;
      if (x <= s.t1s + s.t2s) return loadKg * G * r.vMax;
      const z = x - s.t1s - s.t2s; return loadKg * (G - r.a3) * (r.vMax - r.a3 * z);
    }
    return 0;
  };
  const pxPerM = 2 * rPx / plateM, cx0 = 500, cy0 = 300;
  const rnd = rng(seed);
  const samples = [], frames = [];
  for (let i = 0; i < Math.floor(total * fps); i++) {
    const tt = i / fps;
    samples.push({ t: tt, x: cx0 + gauss(rnd) * noisePx, y: cy0 - yAt(tt) * pxPerM + gauss(rnd) * noisePx, conf: 0.95, found: true, mode: 'rim' });
    frames.push({ t: tt, lm: null, world: null });
  }
  return { pAt, raw: { source: 'video', width: 960, height: 540, fps, frames, bar: { r: rPx, scaleR: rPx, samples }, settings: { exercise, plateM, loadKg, heightM: 1.75 } }, truth };
}

/** 規格 B.1 測試用的 5 下（事先選好、不依結果調整）：等加速 2 m/s²、最高速度遞減、減速 2.5 m/s²、行程 0.55 m。 */
export const POWER_REPS = [
  { a1: 2.0, vMax: 0.80, a3: 2.5, rom: 0.55 },
  { a1: 2.0, vMax: 0.75, a3: 2.5, rom: 0.55 },
  { a1: 2.0, vMax: 0.68, a3: 2.5, rom: 0.55 },
  { a1: 2.0, vMax: 0.60, a3: 2.5, rom: 0.55 },
  { a1: 2.0, vMax: 0.52, a3: 2.5, rom: 0.55 },
];
