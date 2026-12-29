// 短跑 v2：力—速度曲線（Samozino et al. 2016）。純函式。歸屬：P3（docs/sprint/SPEC_V2.md 第 7 節）。
// analyzeSprintV2 不呼叫這個檔：由影片推的 fvVideo 一律隱藏（fvFromVideo 永遠不回傳數字）。介面（sprint-fv-ui.js）只呼叫 fvFromSplits，等級用 gates 的 fvSplits（呼叫端套 gateEst）。
//   fitMonoExp(ts, xs, { delay: true | false, range（d 的範圍，預設 ±0.3 秒） }) → { vmax, tau, d, rms（公尺） } | null
//   fvProfile(fit, { massKg, heightM, tempC = 20, pressTorr = 760 }) → { F0（N）, V0（m/s）, Pmax（W）, Sfv（N·s/m，負的）, RFmax（%）, DRF（%·s/m） } | null：沒有遮蔽的計算值，不可以直接給介面
//   fvFromSplits(splits, anthro) → { ok, reason, F0, V0, Pmax, Sfv, RFmax, DRF }，六項都是 est()，F0、Pmax、Sfv 除以體重（N/kg、W/kg、N·s/m/kg）
//     splits：[{ m, t, sd（預設 0.01 秒） }]；anthro：{ massKg, heightM, tempC, pressTorr, startSd（預設 0.02 秒）, clock, setbackM, reactionSec }；沒填體重、身高 → est 的 missing 是「體重」「身高」
//     clock：這些時間是怎麼開始算的（算錯的話 F0 會高估 70–100 %，± 看不出來）
//       'move'（預設）＝第一個動作的那一刻。'gate'＝身體通過第一道光柵才開始計時：setbackM 是起跑位置到第一道光柵的距離，分段的距離從第一道光柵算；
//       少掉的那一段時間（時間位移 d，負的）和 v_max、τ 一起擬合。'reaction'＝從鳴槍算、含反應時間：先扣掉 reactionSec。
//
// 公式與常數的出處：Samozino et al. 2016（Scand J Med Sci Sports 26(6):648–658），已對 HAL 上的公開全文核對（hal-01389134）：
//   位置 x(t) 是式 [3]、加速度 [5]、水平力 [6]、空氣阻力 [7]、k ＝ 0.5·ρ·A_f·C_d 是 [8]、ρ 是 [9]（ρ0 ＝ 1.293 kg/m³）、A_f 是 [10]、RF 是 [12]；
//   C_d ＝ 0.9 寫在式 [8] 之前的正文（k 的算法引自 Arsac & Locatelli 2002）；t > 0.3 s 才算 RF、每 0.1 s 取一點也在正文。
//   時間位移 d：Samozino 2016 的式子沒有。Fornasier-Santos et al. 2022（Sensors 22:8610，2.3 節）寫的 v(t) ＝ v_max·(1 − e^{−(t − d)/τ}) 註明出自 Morin et al. 2019；
//   Morin 2019 的全文沒有讀到（「待核對」）。|d| ≤ 0.3 s 與「t < d 時位置是 0」是我們自己的延伸。
import { est, propagate } from '../shared/estimate.js';
import { linearFit } from '../../core/signal.js';
import { hiddenEst } from './gates.js';

export const FV_KEYS = ['F0', 'V0', 'Pmax', 'Sfv', 'RFmax', 'DRF'];
export const FV_DEFAULTS = {
  g: 9.81, rho0: 1.293, Cd: 0.9, tempC: 20, pressTorr: 760,
  rfFromSec: 0.3,
  untilFrac: 0.98,                 // 取到 v ＝ 98 % v_max（約 3.9 τ、5 秒）：代表「整段加速」，和輸入涵蓋多長無關（我們訂的）
  maxDelay: 0.3, tau: [0.2, 6],    // 擬合的範圍；碰到邊界 → 不給
  gateDelay: [-1.5, 0],            // 光柵起跑：從開始動到通過第一道光柵的時間（秒，負的）
  setbackM: [0, 2], setbackSd: 0.05,      // 起跑位置到第一道光柵（公尺）與它的誤差（遮斷光束的是身體的哪一部分，我們不知道；暫定）
  reactionSec: [0.08, 0.6],
  splitSd: 0.01, startSd: 0.02, minSplits: 3, minLastM: 25,
  massKg: [20, 250], heightM: [1, 2.5],   // 超出＝單位填錯（例如身高填公分），當成沒填
};
/**
 * 模型誤差（相對值，暫定）：真實的加速不是單一指數時，擬合出來的值會整組偏一邊，分段再多也不會變小。
 * 大小＝T-FV3「不是單一指數」那種跑者（sprint-fv-mc.mjs 的 BI）在五種分段、v_max 8–10、τ 1–1.5 之下最大的偏差，往上取到 1 %。
 * 「起動慢」和「兩個時間常數」對 V0、D_RF 的偏差方向相反、會互相抵消，所以兩個成分也各自單獨算一次，三者取最大。只有合成資料，沒有真實的測力板資料。
 * 直接加在傳遞出來的 ± 上（線性相加），不用平方和。
 */
export const FV_MODEL_REL = { F0: 0.11, V0: 0.05, Pmax: 0.09, Sfv: 0.13, RFmax: 0.10, DRF: 0.11 };
const fin = Number.isFinite;

/** 式 [3] 除以 v_max；t < d 時還沒開始動，是 0。 */
const shape = (t, tau, d) => { const s = t - d; return s > 0 ? s + tau * Math.exp(-s / tau) - tau : 0; };

/** 最小平方擬合位置—時間。v_max 對 (τ, d) 是線性的，所以只搜尋 (τ, d)：先粗格點，再用高斯—牛頓收斂。 */
export function fitMonoExp(ts, xs, { delay, range } = {}) {
  const P = FV_DEFAULTS, pts = [], [d0, d1] = range ?? [-P.maxDelay, P.maxDelay];
  for (let i = 0; i < Math.min(ts?.length ?? 0, xs?.length ?? 0); i++) if (fin(ts[i]) && fin(xs[i])) pts.push([ts[i], xs[i]]);
  if (pts.length < (delay ? 4 : 3)) return null;
  const sse = (vm, tau, d) => pts.reduce((s, [t, x]) => s + (vm * shape(t, tau, d) - x) ** 2, 0);
  const lin = (tau, d) => { let a = 0, b = 0; for (const [t, x] of pts) { const g = shape(t, tau, d); a += g * x; b += g * g; } return b > 0 ? a / b : 0; };
  let best = null;
  const ds = delay ? Array.from({ length: 13 }, (_, i) => d0 + (d1 - d0) * i / 12) : [0];
  for (let k = 0; k <= 40; k++) { const tau = P.tau[0] * (P.tau[1] / P.tau[0]) ** (k / 40); for (const d of ds) { const vm = lin(tau, d), e = sse(vm, tau, d); if (!best || e < best.e) best = { vm, tau, d, e }; } }
  let { vm, tau, d, e } = best, lam = 1e-3;
  const np = delay ? 3 : 2;
  for (let it = 0; it < 200; it++) {
    const A = Array.from({ length: np }, () => new Array(np).fill(0)), B = new Array(np).fill(0);
    for (const [t, x] of pts) {
      const s = t - d, ex = s > 0 ? Math.exp(-s / tau) : 1, r = x - vm * shape(t, tau, d);
      const J = s > 0 ? [shape(t, tau, d), vm * (ex * (1 + s / tau) - 1), -vm * (1 - ex)] : [0, 0, 0];
      for (let i = 0; i < np; i++) { B[i] += J[i] * r; for (let j = 0; j < np; j++) A[i][j] += J[i] * J[j]; }
    }
    const q = solveSym(A.map((row, i) => row.map((a, j) => (i === j ? a * (1 + lam) : a))), B);
    if (!q) break;
    const nv = vm + q[0], nt = tau + q[1], nd = delay ? d + q[2] : 0;
    const ne = nt > 0 ? sse(nv, nt, nd) : Infinity;
    if (ne <= e) {
      const small = Math.max(Math.abs(q[0] / nv), Math.abs(q[1] / nt), delay ? Math.abs(q[2]) : 0) < 1e-13;
      vm = nv; tau = nt; d = nd; e = ne; lam = Math.max(lam / 10, 1e-15);
      if (small) break;
    } else { lam *= 10; if (lam > 1e8) break; }
  }
  if (!(vm > 0) || !(tau > P.tau[0] && tau < P.tau[1]) || (delay && (d < d0 || d > d1))) return null;
  return { vmax: vm, tau, d, rms: Math.sqrt(e / pts.length) };
}
/** 小型線性方程組（高斯消去，部分選主元）。 */
function solveSym(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (!(Math.abs(M[p][c]) > 1e-14)) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** 空氣阻力係數 k（kg/m），式 [8]–[10]；無風時阻力 ＝ k·v²。 */
export function aeroK({ massKg, heightM, tempC = FV_DEFAULTS.tempC, pressTorr = FV_DEFAULTS.pressTorr }) {
  const rho = FV_DEFAULTS.rho0 * (pressTorr / 760) * (273 / (273 + tempC));
  const Af = 0.2025 * heightM ** 0.725 * massKg ** 0.425 * 0.266;
  return 0.5 * rho * Af * FV_DEFAULTS.Cd;
}
const inRange = (v, [a, b]) => fin(v) && v >= a && v <= b;

export function fvProfile(fit, { massKg, heightM, tempC, pressTorr } = {}) {
  const P = FV_DEFAULTS;
  if (!fit || !(fit.vmax > 0) || !(fit.tau > 0) || !inRange(massKg, P.massKg) || !inRange(heightM, P.heightM)) return null;
  const k = aeroK({ massKg, heightM, tempC: tempC ?? P.tempC, pressTorr: pressTorr ?? P.pressTorr });
  const vs = [], fs = [], rv = [], rf = [], at = (s) => {
    const ex = Math.exp(-s / fit.tau), v = fit.vmax * (1 - ex);
    return { v, F: massKg * fit.vmax / fit.tau * ex + k * v * v };
  };
  // s 從「開始動」（t ＝ d）算起。取樣點數固定（間隔約 0.1 秒），結果才會隨 τ 連續變化
  const end = -Math.log(1 - P.untilFrac) * fit.tau;
  const ratio = (F) => 100 * F / Math.hypot(F, massKg * P.g);
  for (let i = 0; i <= 50; i++) {
    const p = at(end * i / 50); vs.push(p.v); fs.push(p.F);
    const q = at(P.rfFromSec + (end - P.rfFromSec) * i / 50); rv.push(q.v); rf.push(ratio(q.F));
  }
  const L = linearFit(vs, fs), F0 = L.a, V0 = -L.a / L.b;
  if (!(F0 > 0) || !(V0 > 0)) return null;
  return { F0, V0, Pmax: F0 * V0 / 4, Sfv: -F0 / V0, RFmax: Math.max(...rf), DRF: linearFit(rv, rf).b };
}

const all = (f) => Object.fromEntries(FV_KEYS.map(k => [k, f(k)]));
export function fvFromSplits(splits, { massKg, heightM, tempC, pressTorr, startSd, clock = 'move', setbackM, reactionSec } = {}) {
  const P = FV_DEFAULTS;
  const missing = [!inRange(massKg, P.massKg) && '體重', !inRange(heightM, P.heightM) && '身高', clock === 'gate' && !inRange(setbackM, P.setbackM) && '起跑位置到第一道光柵的距離', clock === 'reaction' && !inRange(reactionSec, P.reactionSec) && '反應時間'].filter(Boolean);
  const gate = clock === 'gate' && setbackM > 0, rt = clock === 'reaction' ? reactionSec : 0;       // 站在光柵上起跑（距離 0）＝第一個動作就開始計時
  if (missing.length) return { ok: false, reason: `填${missing.join('、')}後顯示`, ...all(() => est(null, null, { missing })) };
  const fail = (reason) => ({ ok: false, reason, ...all(() => est(null, null, { noValueReason: reason })) });
  const s = (splits || []).filter(p => p?.m > 0 && p.t > 0 && fin(p.m) && fin(p.t)).sort((a, b) => a.m - b.m);
  if (new Set(s.map(p => p.m)).size !== s.length) return fail('有兩個分段的距離相同，請檢查');
  if (s.length < P.minSplits) return fail(`至少要 ${P.minSplits} 個分段時間`);
  if (s[s.length - 1].m < P.minLastM) return fail(`最後一個分段要在 ${P.minLastM} m 以後：只有前段的時間推不出後段的速度`);
  if (s.some((p, i) => i > 0 && p.t <= s[i - 1].t)) return fail('分段時間沒有隨距離增加，請檢查');
  const anthro = { massKg, heightM, tempC, pressTorr }, ms = s.map(p => p.m);
  // 輸入：每個分段的時間（各自獨立）與起點（整組共用，平移每一個時間）
  const inputs = {};
  s.forEach((p, i) => { inputs[`t${i}`] = { value: p.t, sd: p.sd >= 0 && fin(p.sd) ? p.sd : P.splitSd, label: `${p.m} m`, unit: '秒' }; });
  if (gate) inputs.back = { value: setbackM, sd: P.setbackSd, label: '起跑位置到第一道光柵', unit: 'm' };
  else inputs.start = { value: -rt, sd: startSd >= 0 && fin(startSd) ? startSd : P.startSd, label: rt ? '起點（扣掉反應時間）' : '起點', unit: '秒' };
  const memo = new Map();
  const calc = (o) => {
    // 光柵起跑：時間 0 時人在 setback 的地方，之後每個分段的位置都加上 setback
    const ts = gate ? [0, ...s.map((_, i) => o[`t${i}`])] : s.map((_, i) => o[`t${i}`] + o.start), id = gate ? [...ts, o.back].join() : ts.join();
    if (!memo.has(id)) memo.set(id, fvProfile(gate ? fitMonoExp(ts, [o.back, ...ms.map(m => m + o.back)], { delay: true, range: P.gateDelay }) : fitMonoExp(ts, ms, { delay: false }), anthro));
    return memo.get(id);
  };
  if (!calc(Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value])))) return fail('這組分段時間不像一次加速（時間和距離對不起來），請檢查');
  const perKg = { F0: 1, Pmax: 1, Sfv: 1 };
  const out = all(k => {
    const r = propagate((o) => { const p = calc(o); return p ? p[k] / (perKg[k] ? massKg : 1) : NaN; }, inputs);
    const model = FV_MODEL_REL[k] * Math.abs(r.value);
    return est(r.value, r.err + model, { inputs: { ...inputs, model: { value: 0, sd: model, label: '模型誤差（直接相加）' } }, formula: FORMULA[k], note: NOTE, refs: ['Samozino et al. 2016'] });
  });
  return { ok: true, reason: '', ...out };
}
const NOTE = '± 包含分段時間與起點的誤差，再加上「真實的加速不完全符合這個模型」的誤差；後者的大小是用模擬資料估的，還沒有用測力板核對';
const FORMULA = {
  F0: '水平力對速度的直線在速度 0 的截距 ÷ 體重', V0: '水平力是 0 時的速度（外推）', Pmax: 'F0 × V0 ÷ 4 ÷ 體重', Sfv: '−F0 ÷ V0 ÷ 體重',
  RFmax: '水平力 ÷ 合力的最大值（第一個動作 0.3 秒之後）', DRF: '水平力比例對速度的斜率',
};

/** fvVideo：由影片的質心曲線推力—速度。v2 不打算打開（第 7 節：單一手機看不到 25 m 以上）；不論輸入是什麼都沒有數字。 */
export function fvFromVideo() {
  const reason = '單一手機看不到夠長的加速段，不由影片推力—速度';
  return { ok: false, reason, ...all(() => hiddenEst(reason)) };
}
