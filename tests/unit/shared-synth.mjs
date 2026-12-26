// 共用模組測試用的合成資料（不是測試檔：npm test 只收 *.test.mjs）。每一種都有解析的真值。
// 固定種子的亂數（LCG＋Box–Muller），同一個種子每次結果相同。
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const u = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  return { u, normal: (m = 0, sd = 1) => { let a = 0; while (!a) a = u(); return m + sd * Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * u()); } };
}
// 標準常態的累積分布（Abramowitz–Stegun 7.1.26，誤差 < 1.5e-7）
export function Phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/**
 * 合成揮擊（kinseq 用）：每一段的速度曲線是高斯形，峰值時刻與大小是給定的真值。
 * 骨盆、軀幹：左右髖、左右肩連線繞垂直軸（y）轉 θ(t) = A·Φ((t − tp)/s)，角速度峰值 ω = A／(s√(2π))。
 * 上臂：肩→肘的方向在一個固定平面上轉 φ(t)（角速度 dφ/dt）。手：手腕沿半徑 r 的圓弧走，線速度峰值 v。
 * spec：{ fps, dur, t0, hand, noise, seed, heading（整個人繞垂直軸先轉幾度）, pelvis:{t, w, s}, trunk, arm, hand:{t, v, s} }（w：°/s，v：m/s，s：秒）
 * 回傳 { frames: [{ t, world }], truth: { pelvis:{t,value}, … } }（world 的 y 朝上，公尺）。
 */
export function synthSwing(spec = {}) {
  const fps = spec.fps || 120, dur = spec.dur || 1.0, t0 = spec.t0 || 0;
  const R = rng(spec.seed || 3), noise = spec.noise || 0;
  const D = Math.PI / 180, S2P = Math.sqrt(2 * Math.PI);
  const seg = (k, def) => ({ ...def, ...(spec[k] || {}) });
  const pv = seg('pelvis', { t: 0.50, w: 600, s: 0.045 }), tr = seg('trunk', { t: 0.54, w: 900, s: 0.038 }), ar = seg('arm', { t: 0.58, w: 1400, s: 0.03 }), hd = seg('hand', { t: 0.62, v: 16, s: 0.028 });
  const A = (x) => x.w * D * x.s * S2P;          // 轉角總量（rad）
  const r = 0.8, Psi = hd.v * hd.s * S2P / r;    // 手的圓弧
  const right = spec.hand !== 'L';
  const rotY = (v, th) => [v[0] * Math.cos(th) + v[2] * Math.sin(th), v[1], -v[0] * Math.sin(th) + v[2] * Math.cos(th)];
  const frames = [];
  const n = Math.round(dur * fps);
  for (let i = 0; i < n; i++) {
    const t = t0 + i / fps;
    const h0 = (spec.heading || 0) * D;
    const thP = h0 + A(pv) * Phi((t - pv.t) / pv.s), thT = h0 + A(tr) * Phi((t - tr.t) / tr.s), phi = A(ar) * Phi((t - ar.t) / ar.s), psi = Psi * Phi((t - hd.t) / hd.s);
    const w = Array.from({ length: 33 }, () => [0, 1.0, 0]);
    const hipC = [0, 0.95, 0], shC = [0, 1.45, 0];
    const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    w[23] = add(hipC, rotY([-0.15, 0, 0], thP)); w[24] = add(hipC, rotY([0.15, 0, 0], thP));
    w[11] = add(shC, rotY([-0.19, 0, 0], thT)); w[12] = add(shC, rotY([0.19, 0, 0], thT));
    const sh = right ? 12 : 11, el = right ? 14 : 13, wr = right ? 16 : 15, osh = right ? 11 : 12;
    // 上臂方向在 (−y, −z) 平面上轉
    w[el] = add(w[sh], [0, -0.3 * Math.cos(phi), -0.3 * Math.sin(phi)]);
    w[wr] = [0.6 + r * Math.cos(psi), 1.1, r * Math.sin(psi)];
    w[right ? 13 : 14] = add(w[osh], [0, -0.3, 0]); w[right ? 15 : 16] = add(w[osh], [0, -0.55, 0]);
    w[0] = add(shC, [0, 0.25, 0]);
    for (const j of [25, 26]) w[j] = [j === 25 ? -0.15 : 0.15, 0.5, 0];
    for (const j of [27, 28]) w[j] = [j === 27 ? -0.15 : 0.15, 0.08, 0];
    if (noise) for (const p of w) for (let c = 0; c < 3; c++) p[c] += R.normal(0, noise);
    frames.push({ t, world: w });
  }
  const truth = { pelvis: { t: pv.t, value: pv.w }, trunk: { t: tr.t, value: tr.w }, arm: { t: ar.t, value: ar.w }, hand: { t: hd.t, value: hd.v } };
  return { frames, truth, fps };
}
