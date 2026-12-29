// 短跑 v2 T-FV3：第 7 節的模擬表（由影片或由分段時間推力—速度會錯多少）。給 sprint-fv.test.mjs 用；直接執行會印出整張表：node tests/unit/sprint-fv-mc.mjs
// 真值有兩種：'mono'＝單一指數（和擬合的模型相同，偏樂觀）；'bi'＝不是單一指數：兩個時間常數相加，而且起動時加速度在 0.1 秒內才升到最大。
//   形狀用 { ramp（起動時加速度升到最大的秒數）, w（快的那個指數的比例）, k（快的時間常數 ÷ tau） } 調；'bi' 的預設是 BI。
//   'bi' 的 F0、V0 沒有公式，用真的速度與加速度照同一個定義算（水平力對速度的直線，取到 98 % v_max），等於測力板會得到的答案。
import { pathToFileURL } from 'node:url';
import { fitMonoExp, fvProfile, aeroK, FV_DEFAULTS } from '../../js/sports/sprint/fv.js';
import { linearFit } from '../../js/core/signal.js';
import { rng } from '../../js/sports/shared/rng.js';

export const ANTHRO = { massKg: 75, heightM: 1.8 };
const KEYS = ['F0', 'V0', 'Pmax', 'Sfv'];
export const BI = { ramp: 0.1, w: 0.35, k: 0.5 };
/** 真的跑者：x(t)、t(x)、六個真值。 */
export function runner(kind, vm, tau, shape = BI) {
  if (kind === 'mono') {
    const x = (t) => (t > 0 ? vm * (t + tau * Math.exp(-t / tau) - tau) : 0);
    return { x, tAt: (m) => bisect(x, m), truth: fvProfile({ vmax: vm, tau }, ANTHRO) };
  }
  // 時間先經過 s(t)：ramp 秒內慢慢起動；s 之後是兩個指數（比例 w 與 1 − w，加權平均的時間常數＝tau）
  const r = shape.ramp, w = shape.w, t1 = shape.k * tau, t2 = (tau - w * t1) / (1 - w);
  const s = (t) => (t <= 0 ? 0 : t < r && r > 0 ? t * t / (2 * r) : t - r / 2);
  const v = (t) => { const q = s(t); return vm * (1 - w * Math.exp(-q / t1) - (1 - w) * Math.exp(-q / t2)); };
  const dt = 0.002, xs = [0]; for (let t = 0; t < 14; t += dt) xs.push(xs[xs.length - 1] + dt * (v(t) + 4 * v(t + dt / 2) + v(t + dt)) / 6);
  const x = (t) => { if (t <= 0) return 0; const u = t / dt, i = Math.min(xs.length - 2, Math.floor(u)); return xs[i] + (xs[i + 1] - xs[i]) * (u - i); };
  const k = aeroK(ANTHRO), vs = [], fs = [], rv = [], rf = [], W = ANTHRO.massKg * FV_DEFAULTS.g;
  for (let t = r + 1e-3; v(t) < FV_DEFAULTS.untilFrac * vm; t += 0.05) { vs.push(v(t)); fs.push(ANTHRO.massKg * (v(t + 1e-4) - v(t - 1e-4)) / 2e-4 + k * v(t) ** 2); if (t >= FV_DEFAULTS.rfFromSec) { const F = fs[fs.length - 1]; rv.push(v(t)); rf.push(100 * F / Math.hypot(F, W)); } }
  const L = linearFit(vs, fs), F0 = L.a, V0 = -L.a / L.b;
  return { x, tAt: (m) => bisect(x, m), truth: { F0, V0, Pmax: F0 * V0 / 4, Sfv: -F0 / V0, RFmax: Math.max(...rf), DRF: linearFit(rv, rf).b } };
}
function bisect(x, m) { let a = 0, b = 14; for (let i = 0; i < 60; i++) { const c = (a + b) / 2; if (x(c) < m) a = c; else b = c; } return a; }
const q = (a, p) => { const b = a.slice().sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };

/** 一種情況跑 N 次。回傳 { F0: { med, lo, hi, half }, … }（相對誤差；lo、hi 是 5、95 百分位；half 是半寬）與失敗次數。 */
export function simulate(c, N = 300, seed = 12345) {
  const R = rng(seed), g = () => { let u = 0; for (let i = 0; i < 12; i++) u += R(); return u - 6; };
  const e = Object.fromEntries(KEYS.map(k => [k, []])); let failed = 0;
  for (let n = 0; n < N; n++) {
    const run = runner(c.truth ?? 'mono', 8 + 2 * R(), 1 + 0.5 * R());
    const scale = 1 + (c.scale ?? 0) * g(), t0 = (c.t0Bias ?? 0) + (c.t0Sd ?? 0) * g(), b0 = (c.com ?? 0) * g(), ts = [], xs = [];
    if (c.splits) for (const m of c.splits) { ts.push(run.tAt(m) - t0 + 0.01 * g()); xs.push(m); }
    else { const end = run.tAt(c.xmax); for (let t = 0; t <= end; t += 1 / 120) { ts.push(t - t0); xs.push(scale * (run.x(t) + b0 * Math.exp(-t / 0.6)) + 0.03 * g()); } }
    const p = fvProfile(fitMonoExp(ts, xs, { delay: !!c.delay }), ANTHRO);
    if (!p) { failed++; continue; }
    for (const k of KEYS) e[k].push(p[k] / run.truth[k] - 1);
  }
  return { failed, ...Object.fromEntries(KEYS.map(k => { const lo = q(e[k], 0.05), hi = q(e[k], 0.95); return [k, { med: q(e[k], 0.5), lo, hi, half: (hi - lo) / 2 }]; })) };
}
const VID = { t0Bias: 0.03, t0Sd: 0.02, com: 0.05 };
export const CASES = [
  ['影片 10 m、標記、不擬合 d', { ...VID, xmax: 10, scale: 0.03 }],
  ['影片 10 m、標記、擬合 d', { ...VID, xmax: 10, scale: 0.03, delay: true }],
  ['影片 10 m、身高換算（8 %）、擬合 d', { ...VID, xmax: 10, scale: 0.08, delay: true }],
  ['影片 30 m（單一手機做不到）、擬合 d', { ...VID, xmax: 30, scale: 0.03, delay: true }],
  ['分段 10／20／30 m、每點 ±0.01 s', { splits: [10, 20, 30], t0Sd: 0.01 }],
  ['分段 2.5／5／7.5／10 m、每點 ±0.01 s', { splits: [2.5, 5, 7.5, 10], t0Sd: 0.01 }],
];

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const pc = (v) => `${v < 0 ? '−' : '+'}${Math.abs(v * 100).toFixed(0)}`;
  for (const truth of ['mono', 'bi']) for (const [name, c] of CASES) {
    const r = simulate({ ...c, truth });
    console.log(`| ${truth === 'mono' ? '單一指數' : '不是單一指數'} | ${name} | ${KEYS.map(k => `${pc(r[k].med)} %［${pc(r[k].lo)}, ${pc(r[k].hi)}］`).join(' | ')} |${r.failed ? ` 擬合失敗 ${r.failed}` : ''}`);
  }
}
