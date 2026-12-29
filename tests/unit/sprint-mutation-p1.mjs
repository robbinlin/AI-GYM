// 短跑 v2 的「故意改壞」清單：P1（uncert.js、stride.js、angles.js、asym.js、sanity.js）。由 sprint-mutation.test.mjs 執行。
//   MUTANTS：[{ file: 'xxx.js'（js/sports/sprint/ 底下）, name: '改壞了什麼', pairs: [[原來的字串, 改成], …] }]
//   CHECKS：[[名稱, async (copy) => { const M = await copy.load('xxx.js'); assert.…; }]]
//     一律用 copy.load 載入要檢查的模組（直接 import 會拿到沒有改壞的原檔）。沒有改壞時每一項都要通過；每一處改壞至少讓一項失敗。
// 這個檔也放 P1 各測試檔共用的工具（非理想形狀的清單、帶著校正誤差的分析、和真值比對）。
import assert from 'node:assert/strict';
import { synthSprint } from '../../js/sports/sprint/synth.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';
import { gateEst, gateInfo } from '../../js/sports/sprint/gates.js';
import { eventEdge, eventInputs, footSigma, keypointSigma, startEdges } from '../../js/sports/sprint/uncert.js';
import { strideMetrics, strideSummary, startMetrics } from '../../js/sports/sprint/stride.js';
import { anglesAt, ANGLE_KEYS } from '../../js/sports/sprint/angles.js';
import { est } from '../../js/sports/shared/estimate.js';
import { rng } from '../../js/sports/shared/rng.js';

/** 11.1 的非理想形狀，一次開一個；real＝全部一起開（大小照 POSE_FEASIBILITY 的真實影片：雜訊 0.4 % 身高、7 % 的影格左右對調、離地早約 25 毫秒）。 */
export const SHAPES = {
  ideal: {}, landingCurv: { landingCurv: 0.5 }, landingCurv1: { landingCurv: 1 }, accelRamp: { accelRamp: 0.1 }, swingScale: { swingScale: 0.4 }, heelRise: { heelRise: 0.1 },
  footSlip: { footSlip: 0.01 }, kpCorr: { kpCorr: 0.05 }, occlude: { occlude: 0.3 }, blurLag: { blurLag: 1 }, jitterT: { jitterT: 0.15 }, strideOsc: { strideOsc: 0.3 },
  zDrift: { zDrift: 0.02 }, flyDecel: { flyDecel: 0.02 }, toePeel: { toePeel: 0.04 }, kpBias: { kpBias: 0.02 }, rollDeg: { rollDeg: 2 }, swap: { swapFrac: 0.07 },
};
SHAPES.real = { landingCurv: 0.5, accelRamp: 0.1, heelRise: 0.1, footSlip: 0.01, kpCorr: 0.05, occlude: 0.3, blurLag: 1, jitterT: 0.15, strideOsc: 0.3, zDrift: 0.02, flyDecel: 0.02, toePeel: 0.04, kpBias: 0.02, rollDeg: 2, swapFrac: 0.07 };

/**
 * 一支合成影片走完 P1 的模組。校正誤差照 5.1 的模型隨機抽：標記點選 2 像素、皮尺 1 公分、跑者偏離標記線 0.15 公尺；質心的系統誤差 3 公分。
 * 抽籤的種子由整組參數決定：同一個種子的不同形狀各抽各的，不然網格裡只有「種子數」個獨立的比例尺誤差。
 * exact：不加這些誤差。回傳 { d, contacts, m（逐步）, S（平均）, st（起跑）, angles, truth（對到的真值序號，沒對到是 −1）, ctx, calib }；v1 拒絕時是 null。
 */
export function clip(o = {}, { exact = false } = {}) {
  const mode = o.mode ?? 'fly', fps = o.fps ?? 240, camD = o.camDist ?? 8, R = rng([...JSON.stringify([o, mode, fps])].reduce((q, ch) => (q * 31 + ch.charCodeAt(0)) % 2147483647, 7));
  const g = () => { let u = 0; for (let i = 0; i < 6; i++) u += R(); return exact ? 0 : (u - 3) * Math.SQRT2; };
  const runnerZ = o.runnerZ ?? 0.15 * g(), d = synthSprint({ steps: mode === 'start' ? 6 : 5, markers: [0, 6], ...o, mode, fps, runnerZ });
  const markers = d.markers.map(p => ({ x: p.x + 2 * g(), y: p.y + 2 * g(), m: p.m + 0.01 * g() * Math.SQRT1_2 }));
  const r = analyzeSprint(d.frames, { mode, markers, width: d.width, fps, tier: 'full', keepDet: true });
  if (!r.ok) return null;
  const span = Math.abs(markers[1].x - markers[0].x), rel = Math.hypot(2 * Math.SQRT2 / span, 0.01 / 6, 0.15 / camD);
  const calib = { ok: true, kind: 'markers', toMeters: r.ground.toMeters, toM: (x) => r.ground.toMeters(x), scaleRel: () => rel, D: { value: camD, sd: 0.1 * camD } };
  const { det, start } = r.internal, contacts = r.internal.contacts.map(c => ({ ...c, footSd: footSigma(c, det), edge: eventEdge(c, det, fps) }));
  const off = 0.03 * g(), T = d.truth, dir = d.dir;
  const bodyX = (t) => calib.toMeters(d.project(T.hipX(t), 0, runnerZ + (o.zDrift ?? 0) * T.hipX(t) * dir)[0]) + off;
  const a = { fps, calib, bodyX, bodySd: 0.03, dirSign: r.dirSign, mode: mode === 'start' ? 'start' : 'pass' };
  const sigmaKpPx = keypointSigma(contacts, det), m = strideMetrics(contacts, a), S = strideSummary(contacts, a);
  const E = eventInputs(contacts, fps), sT = contacts.map((_, i) => { const a = Math.hypot(E.td[i].sd, E.bTD.sd), b = Math.hypot(E.to[i].sd, E.bTO.sd); return { td: a, to: b, mid: Math.hypot(a, b) / 2 }; });
  const angles = contacts.map((c, i) => Object.fromEntries([['td', c.tTouch], ['mid', (c.tTouch + c.tOff) / 2], ['to', c.tOff]].map(([point, t]) =>
    [point, anglesAt(d.frames, det.tracks, t, { calib, sigmaKpPx, width: d.width, track: c.track >= 0 ? c.track : null, dirSign: r.dirSign, fps, point, sigmaT: sT[i][point] })])));
  const st = start ? startMetrics(start, { fps, calib, bodyV: (t) => ({ value: T.hipV(t) * (1 + rel * g()), sd: Math.hypot(0.05, rel * T.hipV(t)) }), edges: startEdges(start, det, { fps, H: r.quality.H }), landing: contacts[0], trunk: null }) : null;
  // 每一次找到的觸地對到最近的真值（0.06 秒內），一個真值只能對一次
  const used = new Set(), truth = contacts.map(c => {
    let b = -1; T.contacts.forEach((x, i) => { if (!used.has(i) && Math.abs(x.tTouch - c.tTouch) < 0.06 && (b < 0 || Math.abs(x.tTouch - c.tTouch) < Math.abs(T.contacts[b].tTouch - c.tTouch))) b = i; });
    if (b >= 0) used.add(b); return b;
  });
  return { d, r, contacts, m, S, st, angles, truth, calib, sigmaKpPx, ctx: { tier: 'full', mode: mode === 'start' ? 'start' : 'pass', fps, scaleKind: 'markers', scaleRel: rel, n: contacts.length - 1, feetOk: r.quality.footsOk !== false } };
}

const GATE = { trunk: 'angTrunk', thigh: 'angThigh', shank: 'angShank', knee: 'angKnee', hip: 'angHip' };
/**
 * 每一個會顯示的數字和真值的比較：[{ key, value, err, truth, z }]。真值照「這個數字聲稱的意思」：下一次著地是真的下一次，不是程式找到的下一次；
 * 對不到真值的觸地，它的數字全部算錯（z＝Infinity）。all：連被 ± 上限擋下的也列（show: false）。
 */
export function compare(c, { all = false } = {}) {
  const out = [], C = c.d.truth.contacts, dir = c.d.dir, T = c.d.truth;
  const add = (key, gate, extra, e, truth) => {
    if (gateInfo(gate, { ...c.ctx, ...extra }).level === 'hidden' || e.value == null) return;
    const show = gateEst(gate, { ...c.ctx, ...extra }, e).show; if (!show && !all) return;
    out.push({ key, value: e.value, err: e.err, truth, show, z: truth == null || !Number.isFinite(truth) ? Infinity : Math.abs(e.value - truth) / e.err });
  };
  c.contacts.forEach((x, i) => {
    const k = c.truth[i] < 0 ? NaN : c.truth[i], a = C[k], b = C[k + 1], b2 = C[k + 2], m = c.m[i], ct = a && a.tOff - a.tTouch;
    const L = b && Math.abs(b.toe - a.toe), dt = b && b.tTouch - a.tTouch, fl = b && b.tTouch - a.tOff;
    const V = { contact: ct, flight: fl, stepTime: dt, freq: 1 / dt, length: L, stepSpeed: L / dt, tdDist: a && (a.toe - T.hipX(a.tTouch)) * dir, duty: b2 && ct / (b2.tTouch - a.tTouch), fcRatio: fl / ct };
    for (const key of Object.keys(V)) add(key, key, {}, m[key], a ? V[key] : null);
    for (const [point, t] of a ? [['td', a.tTouch], ['mid', (a.tTouch + a.tOff) / 2], ['to', a.tOff]] : []) {
      const A = T.anglesAt(t, a.foot);
      for (const q of ANGLE_KEYS) add(`${q}.${point}`, GATE[q], { point }, c.angles[i][point][q], A[q]);
    }
  });
  // 平均聲稱的是「用到的那幾步的平均」（有步被拿掉時 note 會寫）；用到的觸地對不到真值 → 算錯。
  // meanSpeed 聲稱的是第一次到最後一次可用的著地之間的平均速度，由輸入的時刻找回是哪兩次
  const avg = (key, f) => { const ix = c.m.map((m, i) => (m[key].value != null ? c.truth[i] : null)).filter(k => k != null), v = ix.map(k => (C[k] && (key === 'contact' || C[k + 1]) ? f(C[k], C[k + 1]) : NaN)); return v.reduce((s, x) => s + x, 0) / v.length; };
  const sp = (a, b) => Math.abs(b.toe - a.toe) / (b.tTouch - a.tTouch), who = (t) => C[c.truth[c.contacts.findIndex(x => x.tTouch === t)]], ms = c.S.meanSpeed.inputs, A = who(ms.ta?.value), B = who(ms.tb?.value), N = c.contacts.length;
  const V = { contact: avg('contact', a => a.tOff - a.tTouch), flight: avg('flight', (a, b) => b.tTouch - a.tOff), stepTime: avg('stepTime', (a, b) => b.tTouch - a.tTouch), length: avg('length', (a, b) => Math.abs(b.toe - a.toe)), stepSpeed: avg('stepSpeed', sp) };
  V.freq = 1 / V.stepTime; V.meanSpeed = A && B ? sp(A, B) : null; { const a = C[c.truth[N - 2]], b = C[c.truth[N - 2] + 1]; V.lastSpeed = a && b ? sp(a, b) : null; }
  for (const key of Object.keys(V)) add(`mean.${key}`, { meanSpeed: 'stepSpeed', lastSpeed: 'stepSpeed' }[key] ?? key, key === 'lastSpeed' ? {} : { scope: 'mean' }, c.S[key], V[key]);
  if (c.st && T.start) {
    const s = T.start, W = { tFirstMove: s.tFirstMove, tRearOff: s.tRearOff, tFrontOff: s.tFrontOff, clearanceSec: s.clearanceSec, firstStepM: s.firstStepM };
    for (const key of Object.keys(W)) add(`start.${key}`, key === 'firstStepM' ? 'length' : 'startClear', {}, c.st[key], W[key]);
  }
  return out;
}

// ---------------------------------------------------------------- 檢查：全部是可以手算的小例子
const near = (a, b, tol = 1e-6, what = '') => assert.ok(typeof a === 'number' && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what} ${a} 應該是 ${b}`);
const h = Math.hypot;
/** 4 次觸地：每 0.2 秒一次、觸地 0.1 秒、每步 2 公尺（1 公尺＝100 像素）、100 fps、比例尺 ±2 %、沒有邊緣資料。 */
const hand = (n = 4) => Array.from({ length: n }, (_, i) => ({ index: i + 1, track: i % 2, tTouch: 0.2 * i, tOff: 0.2 * i + 0.1, xPx: 200 * i, iStart: 20 * i, iEnd: 20 * i + 10, notes: [], footSd: 1 }));
const CAL = { toMeters: (x) => x / 100, scaleRel: () => 0.02, D: { value: 10, sd: 1 } };
const OPT = { fps: 100, calib: CAL, bodyX: (t) => 10 * t - 0.3, bodySd: 0.03, dirSign: 1 };
const S1 = h(0.005, 0.006), BTD = 0.013, BTO = h(0.004, 0.012), FT = 0.03, SM = h(S1, 0.7 * BTD), FEET = S1 * Math.sqrt(20 / 16);   // σ_q ⊕ 地面線、√(5² ＋ 12²) 毫秒、√(4² ＋ 12²) 毫秒、著地點 3 公分、平均步的時間裡每次著地（再加 0.7 倍 b_TD）、兩腳的差（3 步一樣長：奇偶差 0，係數 ¼、−½、¼ → 每次著地 −¼、¾、−¾、¼）
const none = (e, re) => assert.ok(e.value === null && re.test(e.reason), `應該沒有數字：${JSON.stringify([e.value, e.reason])}`);

/** 人造的影格：軀幹、大腿、小腿的角度是時間的函式（度），髖在畫面 (cx, 300)，節段 100 像素；src：這隻腳是模型標的左 0／右 1，另一邊放亂的角度。 */
function poseFrames({ trunk = () => 10, thigh = () => 30, shank = () => 20, cx = 640, dir = 1, src = 0, fps = 100, n = 21, vis = 0.9, toe = () => [600, 500] } = {}) {
  const r = Math.PI / 180, up = (p, a) => [p[0] + dir * 100 * Math.sin(a * r), p[1] - 100 * Math.cos(a * r)], down = (p, a) => [p[0] + dir * 100 * Math.sin(a * r), p[1] + 100 * Math.cos(a * r)];
  const frames = Array.from({ length: n }, (_, i) => {
    const t = i / fps, lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]), hp = [cx, 300], put = (k, p, v = 0.9) => { lm[k] = [p[0], p[1], 0, v]; };
    const kn = down(hp, thigh(t)), an = [kn[0] - dir * 100 * Math.sin(shank(t) * r), kn[1] + 100 * Math.cos(shank(t) * r)];
    for (const s of [11, 12]) put(s, up(hp, trunk(t))); for (const s of [23, 24]) put(s, hp);
    put(25 + src, kn, vis); put(27 + src, an); put(26 - src, down(hp, -50)); put(28 - src, down(hp, 70));
    return { t, tv: t, lm, world: null };
  });
  const p = frames.map((f, i) => toe(i / fps));
  return { frames, tracks: [{ src: frames.map(() => src), toeX: p.map(q => q[0]), toeY: p.map(q => q[1]) }] };
}
const ANG = { sigmaKpPx: 0, width: 1280, track: 0, dirSign: 1, fps: 100, sigmaT: 0, point: 'mid' };
/** 兩腳差的輸入：y[i]，事件誤差 sd。 */
const asymSteps = (ys, key = 'contact', sd = 0) => ys.map((y, i) => ({ foot: i % 2 ? 'B' : 'A', m: { [key]: est(y, 0.001, { inputs: { td: { value: i, sd }, bTD: { value: 0, sd: 0.02 }, feet: { value: 0, sd: 0.02 } } }) } }));
/** 合理性檢查的輸入：一切正常的 5 步，再改幾個數字。 */
export function saneResult(over = {}, o = {}) {
  const e = (v) => est(v, Math.abs(v) * 0.02 + 1e-3, {}), base = { contact: 0.11, flight: 0.11, freq: 4.5, length: 2, stepSpeed: 9, tdDist: 0.3, stepTime: 0.22, duty: 0.25, fcRatio: 1 };
  const steps = Array.from({ length: 5 }, (_, i) => ({ index: i + 1, tTouch: 0.22 * i, m: Object.fromEntries(Object.entries({ ...base, ...(over[i + 1] || {}) }).map(([k, v]) => [k, v == null ? est(null, null, { level: 'hidden' }) : e(v)])), flags: [] }));
  const t = Array.from({ length: 201 }, (_, i) => -0.2 + i * 0.01), v = t.map(() => o.vCom ?? 9);
  return {
    mode: o.mode ?? 'pass', steps, com: o.noCom ? { t, v: null, xM: null } : { t, v, xM: t.map(x => (o.slope ?? 9) * x) }, splits: [{ m: 0 }, { m: 9 }], fly: o.mode === 'flyzone' ? { lengthM: o.lengthM ?? 9 } : null,
    summary: Object.fromEntries(Object.entries({ contact: 0.11, flight: 0.11, freq: 4.5, length: 2, stepSpeed: 9, ...(o.summary || {}) }).map(([k, x]) => [k, e(x)])),
  };
}
export const BANNED = ['太慢', '太快', '太長', '太短', '偏高', '偏低', '不夠', '應該', '矯正', '理想', '最佳', '進步', '退步', '常模', '標準值'];

export const CHECKS = [
  ['uncert：量化、形狀偏差（5² ＋ 12² ＝ 13²）、沒有邊緣資料、手動加的', async (copy) => {
    const U = await copy.load('uncert.js'), c = hand(3); c[2].added = true;
    const E = U.eventInputs(c, 100);
    near(E.td[0].sd, S1); near(E.td[0].own, 0.005); near(E.td[2].sd, h(0.01, BTD)); near(E.td[2].own, h(0.01, BTD)); near(E.to[2].sd, h(0.01, BTO)); near(E.to[1].sd, S1);
    { const m = hand(3); m[1].manual = { td: true, to: false }; const e = U.eventInputs(m, 100); near(e.td[1].sd, h(0.01, BTD)); near(e.to[1].sd, S1); near(e.td[0].sd, S1); }     // 挪過的那一個時刻才算手動 near(E.bTD.sd, BTD); near(E.bTO.sd, BTO);
    assert.ok(E.bTD.value === 0 && E.td[1].value === 0.2 && E.to[1].value === c[1].tOff);
    near(U.eventInputs(hand(), 240).td[0].own, 0.5 / 240);
  }],
  ['uncert：這支影片自己的 τ（中位數）、外推的標準誤、地面線；看不到腳下來', async (copy) => {
    const U = await copy.load('uncert.js');
    // 腳每格（1/240 秒）升 10 像素、門檻 10 像素 → τ ＝ 1 格；地面線 2 像素 ＝ 0.2 格
    const hraw = [62, 52, 42, 32, 22, 12, 0, 0, 0, 0, 12, 22, 32, 42, 52, 62], det = { thr: 10, noise: 0, per: [{ hraw }] }, c = { track: 0, iStart: 6, iEnd: 9 };
    const e = U.eventEdge(c, det, 240);
    for (const k of ['td', 'to']) { near(e[k].tau, 1 / 240); near(e[k].ground, 0.2 / 240); near(e[k].se, 0, 1e-9); }
    // 雜訊 3 像素、5 點（12…52）、k ＝ 0…4：h̄/v ＝ 3.2 格、Sxx ＝ 10 格²
    near(U.eventEdge(c, { ...det, noise: 3 }, 240).td.se, 0.3 / 240 * Math.sqrt(1 / 5 + 3.2 ** 2 / 10));
    assert.equal(U.eventEdge(c, { ...det, per: [{ hraw: hraw.map((v, i) => (i < 6 ? 12 : v)) }] }, 240).td, null, '高度沒有變化');
    const jump = { ...det, per: [{ hraw: hraw.map((v, i) => (i < 6 ? 200 : v)) }] };
    assert.equal(U.eventEdge(c, jump, 240).td, null, '一格跳到 0.2 公尺高不是腳在動');
    assert.ok(Number.isNaN(U.eventEdge(c, jump, 30).td.tau), '30 fps 一格走這麼遠是可能的');
    for (const bad of [{ track: -1, iStart: -1, iEnd: -1 }, { track: 0, iStart: -1 }]) assert.equal(U.eventEdge(bad, det, 240), null);
    const mk = (tau, se = 0) => ({ tTouch: 0, tOff: 0.1, edge: { td: { tau, se, ground: 0.003 }, to: { tau: 0.012, se: 0, ground: 0 } } });
    const E = U.eventInputs([mk(0.012), mk(0.012), mk(0.016), mk(NaN)], 125);
    near(E.bTD.sd, 0.013); near(E.td[0].sd, 0.005); near(E.td[0].own, 0.004); near(E.td[2].own, h(0.004, 0.004)); near(E.td[3].sd, 0.005);
    near(U.eventInputs([mk(0.012, 0.003)], 125).td[0].own, 0.005);
    const none1 = { tTouch: 0, tOff: 0.1, edge: { td: null, to: { tau: 0.012, se: 0, ground: 0 } } };
    near(U.eventInputs([none1], 125).td[0].sd, h(0.004, 0.03));
    assert.deepEqual(U.eventSeen([mk(0.012), mk(0.012), mk(0.05), mk(0.012, 0.05), mk(NaN), none1, {}, { edge: null }, { edge: null, added: true }], 'td'), [true, true, false, false, true, false, true, false, true]);
  }],
  ['uncert：腳尖的離散 ÷ √格數；關節點雜訊兩個方向都算', async (copy) => {
    const U = await copy.load('uncert.js'), det = { tracks: [{ toeX: [90, 0, 1, 2, 3, 4, 90], toeY: [90, 0, 3, 6, 9, 12, 90] }] }, c = { track: 0, iStart: 1, iEnd: 5 };
    near(U.footSigma(c, det), 1.4826 / Math.sqrt(5)); near(U.keypointSigma([c], det), 1.4826 * Math.sqrt((1 + 9) / 2));
    assert.equal(U.footSigma({ track: -1, iStart: -1, iEnd: -1 }, det), null); assert.equal(U.keypointSigma([], det), null); assert.equal(U.footSigma(c, null), null);
  }],
  ['stride：時間類的值與 ±（事件時刻是獨立輸入，bTD 在步的時間裡抵消）', async (copy) => {
    const M = await copy.load('stride.js'), m = M.strideMetrics(hand(), OPT)[1];
    near(m.contact.value, 0.1); near(m.contact.err, h(S1, S1, BTD, BTO));
    near(m.flight.value, 0.1); near(m.flight.err, h(S1, S1, BTD, BTO));
    near(m.stepTime.value, 0.2); near(m.stepTime.err, h(S1, S1, FEET)); near(m.freq.value, 5); near(m.freq.err, 25 * h(S1, S1, FEET), 1e-5);
    near(m.duty.value, 0.25); near(m.duty.err, h(S1 * (0.25 - 1) / 0.4, S1 / 0.4, S1 * 0.25 / 0.4, BTD / 0.4, BTO / 0.4), 1e-5);
    // 騰空÷觸地：離地時刻兩邊都有（1/0.1 ＋ 0.1/0.1² ＝ 20）
    near(m.fcRatio.value, 1); near(m.fcRatio.err, h(10 * S1, 20 * S1, 10 * S1, 20 * BTD, 20 * BTO), 1e-5);
    const c = hand(); c[1].tOff = 0.32; const u = M.strideMetrics(c, OPT)[1]; near(u.fcRatio.value, 0.08 / 0.12); near(u.duty.value, 0.3);
  }],
  ['stride：長度、速度、著地距離的值與 ±', async (copy) => {
    const M = await copy.load('stride.js'), m = M.strideMetrics(hand(), OPT)[1], eL = h(FT, FT, 2 * 0.02);
    near(m.length.value, 2); near(m.length.err, eL, 1e-5); near(m.stepSpeed.value, 10); near(m.stepSpeed.err, h(eL / 0.2, 10 * h(S1, S1, FEET) / 0.2), 1e-5);
    near(M.strideSummary(hand(), OPT).lastSpeed.err, h(eL / 0.2, 10 * h(S1, S1, FEET) / 0.2), 1e-5);
    near(m.tdDist.value, 0.3); near(m.tdDist.err, h(FT, 0.03, 0.3 * 0.02, 10 * S1, 10 * BTD), 1e-5);
    const wide = M.strideMetrics(hand().map(c => ({ ...c, footSd: 5 })), OPT)[1]; near(wide.length.err, h(0.05, 0.05, 0.04), 1e-5);
    // 往左跑、公尺往右增加：腳在前一樣是正的
    const L = M.strideMetrics(hand().map(c => ({ ...c, xPx: -c.xPx })), { ...OPT, dirSign: -1, bodyX: (t) => -(10 * t - 0.3) })[1]; near(L.tdDist.value, 0.3); near(L.length.value, 2);
    // 比例尺取兩端比較差的；算不出來時沒有 ±
    const far = M.strideMetrics(hand(), { ...OPT, calib: { ...CAL, scaleRel: (x) => (x > 300 ? 0.05 : 0.02) } })[1]; near(far.length.err, h(FT, FT, 0.1), 1e-5);
    const nan = M.strideMetrics(hand(), { ...OPT, calib: { ...CAL, scaleRel: () => NaN } })[1].length; assert.ok(!nan.show && nan.err === null);
    const no = M.strideMetrics(hand(), { ...OPT, calib: null })[1]; none(no.length, /比例尺/); none(no.tdDist, /比例尺/); near(no.contact.value, 0.1);
    none(M.strideMetrics(hand(), { ...OPT, bodyX: null })[1].tdDist, /質心/);
  }],
  ['stride：可疑的步不給；最後一次觸地；太短的騰空', async (copy) => {
    const M = await copy.load('stride.js'), run = (c) => M.strideMetrics(c, OPT), m = run(hand());
    assert.deepEqual(Object.keys(m[3]), M.STRIDE_KEYS); near(m[3].contact.value, 0.1);
    for (const k of ['flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'fcRatio', 'duty']) none(m[3][k], /下一次著地/); none(m[2].duty, /下一次著地/); near(m[2].flight.value, 0.1);
    // 漏一次著地：同一隻腳連續兩次、間隔兩倍 → 只有那一步不給，觸地時間照給
    const miss = run(hand(7).filter((_, i) => i !== 3)); none(miss[2].stepTime, /漏了/); none(miss[2].length, /漏了/); none(miss[1].duty, /漏了/); near(miss[2].contact.value, 0.1); near(miss[3].stepTime.value, 0.2);
    // 對調了一次標籤但間隔正常：同一隻腳連續兩次一樣不給
    const swap = hand(6); swap[3].track = 0; none(run(swap)[2].stepTime, /漏了/); near(run(swap)[0].stepTime.value, 0.2);
    // 一次觸地拆成兩段：兩段的觸地時間、拆開的那一步、後半段開始的那一步都不給
    const c = hand(6); c[2].tOff = 0.44; c.splice(3, 0, { ...c[2], tTouch: 0.45, tOff: 0.5 }); const sp = run(c);
    for (const i of [2, 3]) { none(sp[i].contact, /漏了/); none(sp[i].stepTime, /漏了/); } near(sp[1].stepTime.value, 0.2); near(sp[4].stepTime.value, 0.2);
    // 間隔的界線：0.72–1.5 倍中位數；往回的位置
    const gap = (d) => { const a = hand(6); for (let i = 3; i < 6; i++) { a[i].tTouch += d; a[i].tOff += d; } return run(a)[2].stepTime.value; };
    assert.ok(gap(0.098) != null && gap(0.102) === null && gap(-0.055) != null && gap(-0.058) === null);
    const back = hand(6); back[3].xPx = 390; none(run(back)[2].length, /漏了/);
    // 看不到腳下來的觸地：前後兩步都不給
    const e = { tau: 0.012, se: 0, ground: 0 }, seen = hand(6).map((x, i) => ({ ...x, edge: { td: i === 3 ? null : e, to: i === 1 ? null : e } })), q = run(seen);
    for (const i of [2, 3]) none(q[i].stepTime, /漏了/); none(q[1].contact, /漏了/); none(q[3].contact, /漏了/); near(q[4].stepTime.value, 0.2);
    const short = hand(); short[1].tOff = 0.385; none(run(short)[1].fcRatio, /太短/); near(run(short)[1].flight.value, 0.015); short[1].tOff = 0.375; assert.ok(run(short)[1].fcRatio.value > 0);
    const ds = hand(); ds[1].tOff = 0.42; near(run(ds)[1].flight.value, -0.02);
  }],
  ['stride：平均——獨立的部分 ÷ √n，共用的形狀偏差與比例尺不變小', async (copy) => {
    const M = await copy.load('stride.js'), S = M.strideSummary(hand(), OPT);
    assert.deepEqual(Object.keys(S).sort(), [...M.SUMMARY_KEYS].sort());
    near(S.contact.value, 0.1); near(S.contact.err, h(S1 / Math.sqrt(2), BTD, BTO), 1e-5);
    near(S.flight.value, 0.1); near(S.flight.err, h(S1 * Math.sqrt(2 / 3), BTD, BTO), 1e-5);
    near(S.stepTime.value, 0.2); near(S.stepTime.err, h(SM, SM) / 3, 1e-5); near(S.freq.value, 5); near(S.freq.err, 25 * h(SM, SM) / 3, 1e-5);
    near(S.length.value, 2); near(S.length.err, h(h(FT, FT) / 3, 0.04), 1e-5);
    const eV = h(h(FT, FT) / 0.6, 10 * 0.02, 10 * h(SM, SM) / 0.6); near(S.meanSpeed.value, 10); near(S.meanSpeed.err, eV, 1e-5); near(S.stepSpeed.err, eV, 1e-5);
    const c = hand(); c[3].xPx = 660; c[3].tTouch = 0.62; c[3].tOff = 0.72; near(M.strideSummary(c, OPT).lastSpeed.value, 2.6 / 0.22);
    near(M.strideSummary(c, OPT).meanSpeed.value, 6.6 / 0.62); near(M.strideSummary(c, OPT).stepSpeed.value, (20 + 2.6 / 0.22) / 3);
    // 漏一次：平均只用好的步，說明有幾步沒用；可用的不到 3 步就不給；頭尾的平均速度不受影響
    const g = M.strideSummary(hand(7).filter((_, i) => i !== 3), OPT); near(g.freq.value, 5); near(g.length.value, 2); assert.match(g.freq.note, /其餘 4 步/); near(g.meanSpeed.value, 10);
    const few = M.strideSummary(hand(5).filter((_, i) => i !== 2), OPT); none(few.freq, /不到 3 步/);
    const no = M.strideSummary(hand(), { ...OPT, calib: null }); none(no.length, /比例尺/); none(no.meanSpeed, /比例尺/); near(no.freq.value, 5);
  }],
  ['stride：平均步頻＝步數 ÷ 頭尾著地的時間；平均的比例尺誤差取最差的著地點；步的時間的 ± 不小於看得到的離散', async (copy) => {
    const M = await copy.load('stride.js'), U = await copy.load('uncert.js'), T = (ts) => hand(ts.length).map((c, i) => ({ ...c, tTouch: ts[i], tOff: ts[i] + 0.1 }));
    near(M.strideSummary(T([0, 0.2, 0.4, 0.68]), OPT).freq.value, 3 / 0.68);                        // 各步步頻的平均會是 4.52
    const far = M.strideSummary(hand(), { ...OPT, calib: { ...CAL, scaleRel: (x) => (x > 500 ? 0.05 : 0.02) } }); near(far.length.err, h(h(FT, FT) / 3, 2 * 0.05), 1e-5); near(far.stepSpeed.err, h(h(FT, FT) / 0.6, 10 * 0.05, 10 * h(SM, SM) / 0.6), 1e-5);
    // 步的時間 0.20、0.23、0.20、0.23：斜率 0.006，殘差平方和 0.00072 → √(0.00072 ÷ 2 ÷ 2)
    const z = T([0, 0.2, 0.43, 0.63, 0.86]), sc = Math.sqrt(0.00072 / 4); near(U.stepScatter(z, [0, 1, 2, 3]), sc); near(M.strideSummary(z, OPT).stepTime.err, h(sc, sc) / 4, 1e-5); assert.equal(U.stepScatter(z, [0, 1]), 0);
    near(U.stepScatter(T([0, 0.2, 0.41, 0.63, 0.86]), [0, 1, 2, 3]), 0, 1e-9);                       // 等速變化的趨勢不算離散
  }],
  ['uncert／stride：兩腳著地方式不同——步的時間的奇偶差算進單步的 ±（第二輪審查第 1 項）', async (copy) => {
    const M = await copy.load('stride.js'), U = await copy.load('uncert.js'), T = (ts) => hand(ts.length).map((c, i) => ({ ...c, tTouch: ts[i], tOff: ts[i] + 0.1 })), gap = (ts, steps = ts.slice(1).map((_, i) => i)) => { const c = T(ts); return U.feetGap(c, steps, U.eventInputs(c, 100)); };
    // 0.20、0.23、0.20、0.23：斜率與奇偶一起解 → g ＝ −0.015、沒有殘差；每次著地的係數 −⅛、½、−¾、½、−⅛（平方和 1.09375）
    const own = S1 * Math.sqrt(1.09375), alt = [0, 0.2, 0.43, 0.63, 0.86]; near(gap(alt), h(0.015, own));
    const m = M.strideMetrics(T(alt), OPT); for (const i of [0, 1, 2, 3]) near(m[i].stepTime.err, h(S1, S1, 0.015, own), 1e-5);
    near(gap([0, 0.2, 0.41, 0.63, 0.86]), own);                                                    // 等速變化的趨勢不算兩腳差
    near(gap([0, 0.2, 0.4, 0.6, 0.86]), h(0.0075, Math.sqrt(0.0009 / 3.2)));                       // 只有最後一步不同：g ＝ −0.0075，殘差 ±0.015 四個、自由度 1
    // 分不出來（不到 3 步、全是同一隻腳起算的）：兩次著地各自獨立
    near(gap([0, 0.2, 0.4]), Math.SQRT2 * BTD); near(gap([0, 0.2, 0.4, 0.6, 0.8, 1], [0, 2, 4]), Math.SQRT2 * BTD);
  }],
  ['stride：起跑模式有步被拿掉就不給平均；其他模式照給', async (copy) => {
    const M = await copy.load('stride.js'), c = hand(7).filter((_, i) => i !== 3), s = M.strideSummary(c, { ...OPT, mode: 'start' }), p = M.strideSummary(c, { ...OPT, mode: 'pass' });
    for (const k of ['stepTime', 'freq', 'length', 'stepSpeed']) { none(s[k], /不給平均/); assert.ok(p[k].value > 0); }
    near(M.strideSummary(hand(), { ...OPT, mode: 'start' }).length.value, 2); near(s.meanSpeed.value, 10);
    const e = { tau: 0.012, se: 0, ground: 0 }, head = hand(6).map((x, i) => ({ ...x, edge: { td: i ? e : null, to: e } })); none(M.strideSummary(head, { ...OPT, mode: 'start' }).meanSpeed, /不給平均/); near(M.strideSummary(head, OPT).meanSpeed.value, 10);
  }],
  ['stride：手動新增、還沒有標離地的著地：觸地、騰空、支撐比例、騰空÷觸地都不給，步的時間照給、± 是手動的', async (copy) => {
    const M = await copy.load('stride.js'), c = hand(6); Object.assign(c[2], { added: true, noOff: true, track: -1 }); const m = M.strideMetrics(c, OPT);
    for (const k of ['contact', 'flight', 'duty', 'fcRatio']) none(m[2][k], /還沒有標離地/); near(m[2].stepTime.value, 0.2); { const mE = h(0.01, BTD); near(m[2].stepTime.err, h(mE, S1, Math.sqrt((2 / 36 + 3 * 25 / 144) * S1 ** 2 + 25 / 144 * mE ** 2)), 1e-5); } near(m[1].contact.value, 0.1);
    assert.match(M.strideSummary(c, OPT).contact.note, /其餘 5 步/); delete c[2].noOff; near(M.strideMetrics(c, OPT)[2].contact.value, 0.1);
  }],
  ['uncert：離開起跑架的外推：τ＝平均位移 ÷ 速度、標準誤；看不到就是 null', async (copy) => {
    const U = await copy.load('uncert.js'), still = new Array(30).fill(100), move = still.map((x, i) => x + 4 * Math.max(0, i - 15)), tr = (toeX) => ({ toeX, toeY: new Array(30).fill(500) });
    // 每格（0.01 秒）4 像素、身高 400 像素 → 取位移 4、8、12 三格：τ ＝ 8 ÷ 400 秒；靜止段沒有雜訊時當成 0.5 像素
    const e = U.startEdges({ rear: 0, front: 1, tRearOff: 0.15, tFrontOff: 0.15, iStaticEnd: 10, iMove: 11 }, { tracks: [tr(move), tr(still)] }, { fps: 100, H: 400 });
    near(e.rear.tau, 0.02); near(e.rear.se, 0.5 / 400 * Math.sqrt(1 / 3 + 0.02 ** 2 / 2e-4)); assert.equal(e.front, null); assert.deepEqual(U.startEdges(null, null, {}), { rear: null, front: null });
  }],
  ['stride：起跑欄位', async (copy) => {
    const M = await copy.load('stride.js'), st = { rear: 0, tFirstMove: 1, tRearOff: 1.2, tFrontOff: 1.4, firstStepM: 1, lineToFirstM: 0.6, trunkAtClear: 40, frontToeX: 0 };
    const A = { fps: 100, calib: CAL, bodyV: (t) => ({ value: 3 + 5 * (t - 1.4), sd: 0.1 }), edges: { rear: { tau: 0.024, se: 0 }, front: { tau: 0.012, se: 0.003 } }, trunk: { err: 4 }, landing: { track: 0 } };
    const r = M.startMetrics(st, A), on = h(0.005, 0.043), off = h(0.005, 0.004, 0.012, 0.003);
    assert.deepEqual(Object.keys(r).sort(), [...M.START_KEYS].sort());
    near(r.clearanceSec.value, 0.4); near(r.clearanceSec.err, h(on, off)); near(r.tFirstMove.err, on); near(r.tRearOff.value, 1.2); near(r.tRearOff.err, h(0.005, 0.004, 0.024)); near(r.tFrontOff.err, off); near(M.startMetrics(st, { ...A, edges: null }).tRearOff.err, h(0.005, 0.004, 0.03));
    near(r.vAtClear.value, 3); near(r.vAtClear.err, h(0.1, 5 * off), 1e-5); near(r.trunkAtClear.value, 50); near(r.trunkAtClear.err, 4); assert.equal(M.startMetrics(st, { ...A, trunk: null }).trunkAtClear.show, false);
    for (const track of [1, -1]) { const w = M.startMetrics(st, { ...A, landing: { track } }); none(w.firstStepM, /漏掉/); none(w.lineToFirstM, /漏掉/); }                  // 第一次著地應該是後腳
    near(r.firstStepM.value, 1); near(r.firstStepM.err, h(FT, FT, 0.02), 1e-5); near(r.lineToFirstM.value, 0.6);
    const no = M.startMetrics({ ...st, tFrontOff: null }, { fps: 100, calib: null, bodyV: null }); none(no.clearanceSec, /找不到/); none(no.vAtClear, /速度/); none(no.firstStepM, /比例尺/);
    for (const e of Object.values(M.startMetrics(null, { fps: 100 }))) assert.ok(e.value === null && e.level === 'hidden');
  }],
  ['angles：定義與正負號、左右標籤、往左跑', async (copy) => {
    const { anglesAt } = await copy.load('angles.js');
    for (const [dir, src] of [[1, 0], [1, 1], [-1, 0]]) {
      const d = poseFrames({ dir, src }), a = anglesAt(d.frames, d.tracks, 0.1, { ...ANG, dirSign: dir });
      for (const [k, v] of [['trunk', 10], ['thigh', 30], ['shank', 20], ['knee', 130], ['hip', 140]]) near(a[k].value, v, 1e-6, `${k} ${dir} ${src}`);
    }
    const d = poseFrames(), t = anglesAt(d.frames, d.tracks, 0.1, { ...ANG, track: null }); near(t.trunk.value, 10); assert.equal(t.shank.value, null);
    const lo = poseFrames({ vis: 0.4 }), b = anglesAt(lo.frames, lo.tracks, 0.1, ANG); none(b.knee, /看不清楚/); near(b.trunk.value, 10);
    assert.equal(anglesAt(d.frames, d.tracks, 5, ANG).trunk.value, null, '影片以外的時刻');
  }],
  ['angles：± 的四項——關節點雜訊、角速度 × σ_t、透視、模型下限', async (copy) => {
    const { anglesAt } = await copy.load('angles.js'), D = 180 / Math.PI, d = poseFrames(), at = (o, x = d) => anglesAt(x.frames, x.tracks, 0.1, { ...ANG, ...o });
    near(at({}).trunk.err, 3); near(at({}).knee.err, 5);
    near(at({ sigmaKpPx: 2 }).trunk.err, h(3, Math.SQRT2 * 2 / 100 * D), 1e-4);
    const w = poseFrames({ trunk: (t) => 10 + 200 * (t - 0.1) }); near(at({ sigmaT: 0.02 }, w).trunk.value, 10, 1e-5); near(at({ sigmaT: 0.02 }, w).trunk.err, h(3, 4), 1e-5);
    near(at({ fps: 100, sigmaT: undefined, point: 'td' }, w).trunk.err, h(3, 200 * h(0.005, 0.005, 0.012)), 1e-4);
    near(at({ fps: 100, sigmaT: undefined }, w).trunk.err, h(3, 100 * h(h(0.005, 0.005, 0.012), h(0.005, 0.004, 0.012))), 1e-4);
    const e = poseFrames({ cx: 1280, trunk: () => 45 }), c = Math.cos(32.5 / D); near(at({}, e).trunk.err, h(3, 45 - D * Math.atan(c)), 1e-5);
    assert.ok(at({ sigmaKpPx: null }).trunk.err === null && !at({ sigmaKpPx: null }).trunk.show, '沒有雜訊的估計就沒有 ±');
  }],
  ['angles：著地時角速度突然改變也對；觸地中點用二次曲線；兩腿交叉畫錯腿的影格不用', async (copy) => {
    const { anglesAt } = await copy.load('angles.js'), at = (x, point) => anglesAt(x.frames, x.tracks, 0.1, { ...ANG, fps: 240, point });
    const kink = poseFrames({ fps: 240, n: 60, thigh: (t) => 30 + (t < 0.1 ? -300 : 200) * Math.abs(t - 0.1) * (t < 0.1 ? 1 : 1) }); near(at(kink, 'td').thigh.value, 30, 1e-5); near(at(kink, 'to').thigh.value, 30, 1e-5);
    const bend = poseFrames({ fps: 240, n: 60, thigh: (t) => 30 + 2e4 * (t - 0.1) ** 2 }); near(at(bend, 'mid').thigh.value, 30, 1e-5); near(at(bend, 'mid').thigh.err, 3, 1e-4);
    // 中間 3 格腿畫到另一條腿上（腳尖跳開）
    const off = (t) => Math.abs(t - 0.1) < 0.005, cross = poseFrames({ fps: 240, n: 60, thigh: (t) => (off(t) ? -10 : 30), toe: (t) => [600, off(t) ? 420 : 500] });
    near(at(cross, 'mid').thigh.value, 30, 1e-5);
    const jump = poseFrames({ fps: 240, n: 60, thigh: (t) => (off(t) ? 10 : 30) }); assert.ok(at(jump, 'mid').thigh.err > 5, '跳動算進 ±');
  }],
  ['asym：真的差、趨勢、start 模式、次數、共用的誤差不算', async (copy) => {
    const { asymmetry } = await copy.load('asym.js'), run = (ys, k = 'contact', o = {}, sd) => asymmetry(asymSteps(ys, k, sd), { mode: 'pass', minPerFoot: 3, D: { value: 10, sd: 1 }, ...o })[k];
    const eight = (d, slope = 0) => Array.from({ length: 8 }, (_, i) => 0.1 + slope * (i - 3.5) + (i % 2 ? -d : d) / 2);
    const r = run(eight(0.01)); near(r.est.value, 10, 1e-5); assert.equal(r.verdict, 'A'); assert.equal(run(eight(-0.01)).verdict, 'B');
    near(run(eight(0.01, 0.004)).est.value, 10, 1e-5, '去趨勢'); near(run(eight(0, 0.004)).est.value, 0, 1e-6);
    assert.equal(asymmetry(asymSteps(eight(0.01)), { mode: 'start', minPerFoot: 3 }), null);
    const few = run(eight(0.01).slice(0, 5)); assert.equal(few.verdict, 'few'); none(few.est, /每隻腳至少 3 次/);
    // 每一步獨立的誤差 2 毫秒：β2 的變異數 ≈ 1/8（趨勢與交替幾乎正交：N⁻¹ ＝ 1/(8 − 16/42)）→ ± ＝ 2 × 0.002 × √N⁻¹ ÷ 0.1
    near(run(eight(0.01), 'contact', {}, 0.002).est.err, 100 * 2 * 0.002 * Math.sqrt(1 / (8 - 16 / 42)) / 0.1, 2e-2);
    assert.equal(run(eight(0.002), 'contact', {}, 0.002).verdict, 'none'); assert.equal(run(eight(0.005), 'contact', {}, 0.002).verdict, 'A');
    const L = run(eight(0.01), 'length'); near(L.est.err, 2, 1e-3, '兩腳深度差 0.2 ÷ 10'); assert.equal(run(eight(0.01), 'length', { D: null }).est.err, null);
    const noisy = run([0.105, 0.095, 0.115, 0.085, 0.095, 0.105, 0.105, 0.095]); assert.equal(noisy.verdict, 'none', '同一隻腳自己的變異');
  }],
  ['sanity：每一條各有觸發與不觸發、單位、文字', async (copy) => {
    const { sanityCheck, SANITY_RANGES: R } = await copy.load('sanity.js'), ids = (r, o) => sanityCheck(r, o).map(x => `${x.id.slice(7)}@${x.step}`);
    assert.deepEqual(ids(saneResult(), { heightM: 1.8 }), []); assert.deepEqual(ids(saneResult({}, { mode: 'flyzone' })), []); assert.deepEqual(sanityCheck({ steps: [] }), []);
    for (const [k, lo, hi] of [['contact', 0.07, 0.35], ['freq', 2, 6.5], ['length', 0.4, 2.9], ['tdDist', -0.5, 0.8]]) {
      for (const v of [lo, hi]) assert.deepEqual(ids(saneResult({ 2: { [k]: v } })), [], `${k} ${v}`);
      for (const v of [lo - 0.01, hi + 0.01]) assert.deepEqual(ids(saneResult({ 2: { [k]: v } })), [`${k}@2`], `${k} ${v}`);
    }
    assert.deepEqual(ids(saneResult({ 5: { stepSpeed: 12.5 }, 4: { stepSpeed: null } })), []); assert.deepEqual(ids(saneResult({ 5: { stepSpeed: 12.6 }, 4: { stepSpeed: null } })), ['stepSpeed@5']);
    assert.deepEqual(R.flight, [-0.05, 0.2]);
    for (const [mode, step, v, on] of [['start', 2, -0.04, 0], ['start', 2, -0.06, 1], ['start', 3, -0.01, 1], ['pass', 1, -0.01, 1], ['pass', 1, 0, 0], ['pass', 1, 0.2, 0], ['pass', 1, 0.21, 1]]) assert.equal(ids(saneResult({ [step]: { flight: v } }, { mode })).length, on, `騰空 ${mode} ${step} ${v}`);
    // 相鄰兩步中點差 0.22 秒：12 m/s² ＝ 2.64 m/s
    assert.deepEqual(ids(saneResult({ 1: { stepSpeed: 6.4 } })), []); assert.deepEqual(ids(saneResult({ 1: { stepSpeed: 6.3 } })), ['accel@2']);
    assert.deepEqual(ids(saneResult({ 2: { length: 2.8 } }), { heightM: 1.7 }), ['lengthPerHeight@2']); assert.deepEqual(ids(saneResult({ 2: { length: 2.8 } }), { heightM: 1.76 }), []); assert.deepEqual(ids(saneResult({ 2: { length: 0.5 } }), { heightM: 1.8 }), ['lengthPerHeight@2']);
    // 內部一致：步長 × 步頻 ＝ 9；質心 8.2（差 9.8 %）、8.1（差 11 %）
    assert.deepEqual(ids(saneResult({}, { vCom: 8.2 })), []); assert.deepEqual(ids(saneResult({}, { vCom: 8.1 })), ['meanSpeedGap@null']); assert.deepEqual(ids(saneResult({}, { vCom: 5, noCom: true })), []);
    // 飛行區：位置曲線 1 秒走 9 公尺；速度累加 9.4（4.4 %）、9.5（5.6 %）
    assert.deepEqual(ids(saneResult({}, { mode: 'flyzone', vCom: 9.4 })), []); assert.deepEqual(ids(saneResult({}, { mode: 'flyzone', vCom: 9.5 })), ['flyGap@null']);
    // 只有平均的幀率：平均也檢查；有單步時不重複
    const only = saneResult(Object.fromEntries([1, 2, 3, 4, 5].map(i => [i, { contact: null }])), { summary: { contact: 0.4 } }); assert.deepEqual(ids(only), ['contact@null']); assert.deepEqual(ids(saneResult({}, { summary: { contact: 0.4 } })), []);
    // 步頻全部隱藏：看著地的間隔（0.22 秒正常；4 倍 → 0.88 秒 ＝ 1.1 步／秒），文字裡沒有數字
    const none = Object.fromEntries([1, 2, 3, 4, 5].map(k => [k, { freq: null }])), slow4 = (k) => { const r = saneResult(none, { noCom: true }); r.summary.freq = est(null, null, { level: 'hidden' }); r.steps.forEach(s => { s.tTouch *= k; for (const m of ['stepSpeed']) s.m[m] = est(null, null, { level: 'hidden' }); }); return r; };
    assert.deepEqual(ids(slow4(1)), []); assert.deepEqual(ids(slow4(4)), ['freq@null']); assert.ok(!/\d/.test(sanityCheck(slow4(4))[0].text));
    { const r = saneResult({}, { noCom: true }); r.steps.forEach(s => { s.tTouch *= 4; s.m.stepSpeed = est(null, null, { level: 'hidden' }); }); assert.deepEqual(ids(r), [], '步頻有數字時不重複檢查'); }
    const t = sanityCheck(saneResult({ 2: { contact: 0.45 }, 3: { flight: -0.03 } })).map(x => x.text);
    assert.equal(t[0], '第 2 步的觸地時間是 0.450 秒，超出一般短跑會出現的範圍。多半是影片速度選錯，或兩步被併成一步，請檢查。'); assert.match(t[1], /第 3 步的騰空時間是 −0.030 秒/);
  }],
];

const m1 = (file, name, ...pairs) => ({ file, name, pairs });
export const MUTANTS = [
  m1('uncert.js', 'σ_q 用整格', ['const U = UNCERT_DEFAULTS, q = U.eventFrames / fps;', 'const U = UNCERT_DEFAULTS, q = 1 / fps;']),
  m1('uncert.js', '平方和改成相加', ['Math.sqrt(a.reduce((s, x) => s + x * x, 0))', 'a.reduce((s, x) => s + x, 0)']),
  m1('uncert.js', '形狀偏差不看這支影片', ['shared = hyp(floor, tau)', 'shared = floor']),
  m1('uncert.js', '門檻 ÷ 速度寫反', ['tau: thr / v', 'tau: v / thr']),
  m1('uncert.js', '地面線的誤差不算', ['sd: hyp(own, Math.min(e.ground, U.edgeMaxSec))', 'sd: own']),
  m1('uncert.js', '外推的標準誤少了距離那一項', ['1 / m + (hm / v) ** 2 / sxx', '1 / m']),
  m1('uncert.js', '關節點跳一大步也當成腳在動', ['high = (k + 1) / fps >= QUICK_SEC', 'high = true']),
  m1('uncert.js', '看不到腳下來也算數', ['return !!e && !(e.tau - tau > U.edgeMaxSec)', 'return true || !(e.tau - tau > U.edgeMaxSec)']),
  m1('uncert.js', '外推失敗當成很準', ["if (!e) return { sd: hyp(q, U.edgeMaxSec), own: hyp(q, U.edgeMaxSec) };", 'if (!e) return { sd: q, own: q };']),
  m1('uncert.js', '手動定的時刻只算量化', ['byHand = hyp(U.manualFrames / fps, shared)', 'byHand = q']),
  m1('uncert.js', '挪過的時刻不算手動', ['c.added || c.manual?.[k] ?', 'c.added ?']),
  m1('uncert.js', '步的離散沒有去趨勢', ['(y[q] - ym - b * (x - xm)) ** 2', '(y[q] - ym) ** 2']),
  m1('uncert.js', '步的離散沒有除以 √2', ['Math.sqrt(sse / (n - 2) / 2)', 'Math.sqrt(sse / (n - 2))']),
  m1('uncert.js', '兩腳的差只看標準誤', ['return hyp(g, Math.max(own, seen));', 'return Math.max(own, seen);']),
  m1('uncert.js', '兩腳的差沒有標準誤', ['return hyp(g, Math.max(own, seen));', 'return Math.abs(g);']),
  m1('uncert.js', '兩腳的差不看殘差', ['hyp(g, Math.max(own, seen))', 'hyp(g, own)']),
  m1('uncert.js', '兩腳的差沒有去趨勢', ['sgn[q] - sm - k * (i - im)', 'sgn[q] - sm']),
  m1('uncert.js', '分不出兩腳時當成一樣', ['const none = Math.SQRT2 * E.bTD.sd,', 'const none = 0,']),
  m1('stride.js', '單步的時間不看兩腳的差', ['bTD: ev.bTD, feet: P.feet });', 'bTD: ev.bTD });']),
  m1('stride.js', '最後一步的速度不看兩腳的差', ['bTD: E.bTD, feet: P.feet, scale', 'bTD: E.bTD, scale'], ['{ ...at(v, l), feet: v.feet }', 'at(v, l)']),
  m1('asym.js', '兩腳的差又算成每步獨立的誤差', ["'scale', 'feet'];", "'scale'];"]),
  m1('uncert.js', '離開起跑架的 τ 寫反', ['tau: dm / v, se', 'tau: v / dm, se']),
  m1('uncert.js', '離開起跑架的標準誤少了距離那一項', ['1 / m + (dm / v) ** 2 / sxx', '1 / m']),
  m1('uncert.js', '腳尖的離散沒有除以 √格數', ['s.sd / Math.sqrt(s.n)', 's.sd']),
  m1('uncert.js', 'σ_kp 只算水平', ["['toeX', 'toeY'].map(k => spread", "['toeX'].map(k => spread"]),
  m1('stride.js', '觸地時間的誤差當成觸地、騰空各自獨立', ["put('fcRatio', whyStep", "put('fcRatio_', whyStep"], ["    return m;\n  });", "    { const { fcRatio_, ...r } = m; const p = propagate((f, c) => f / c, [{ value: m.flight.value ?? NaN, sd: m.flight.err ?? 0 }, { value: m.contact.value ?? NaN, sd: m.contact.err ?? 0 }]); return { ...r, fcRatio: fcRatio_.value == null ? fcRatio_ : est(p.value, p.err, {}) }; }\n  });"]),
  m1('stride.js', '步長少了 L × σ_scale', ['length: (v) => Math.abs(v.x1 - v.x) * v.scale', 'length: (v) => Math.abs(v.x1 - v.x)']),
  m1('stride.js', 'b_TD 在步的時間裡沒有抵消', ['stepTime: (v) => (v.td1 + v.bTD) - (v.td + v.bTD)', 'stepTime: (v) => (v.td1 + v.bTD) - v.td']),
  m1('stride.js', '觸地時間少了離地的形狀偏差', ['contact: (v) => (v.to + v.bTO) - (v.td + v.bTD)', 'contact: (v) => v.to - (v.td + v.bTD)']),
  m1('stride.js', 'duty 的分母用步的時間', ['F.contact(v) / ((v.td2 + v.bTD) - (v.td + v.bTD))', 'F.contact(v) / ((v.td2 + v.bTD) - (v.td + v.bTD)) * 2']),
  m1('stride.js', 'fcRatio 分子分母對調', ['F.flight(v) / F.contact(v)', 'F.contact(v) / F.flight(v)']),
  m1('stride.js', '步頻沒有取倒數', ["put('freq', whyStep, (v) => 1 / F.stepTime(v)", "put('freq', whyStep, (v) => F.stepTime(v)"]),
  m1('stride.js', '著地距離的方向反了', ['fwd = xs ? dirSign *', 'fwd = xs ? -dirSign *']),
  m1('stride.js', '著地距離沒有時刻誤差', ['v.body + vBody * (v.td + v.bTD - c.tTouch)', 'v.body']),
  m1('stride.js', 'σ_foot 沒有下限', ['Math.max((c.footSd ?? 0) * mPerPx, UNCERT_DEFAULTS.footMinM)', '(c.footSd ?? 0) * mPerPx']),
  m1('stride.js', '比例尺誤差只看起點', ['scale: P.scale(i, i + 1) });\n    put', 'scale: P.scale(i) });\n    put']),
  m1('stride.js', '算不出比例尺誤差時當成 0', ['known ? p.err : NaN', 'p.err']),
  m1('stride.js', '漏一步照樣給', ['d > GAP_RANGE[1] * med;', 'false;'], ['const bad = !(d > 0) || same ||', 'const bad = !(d > 0) ||']),
  m1('stride.js', '同一隻腳連續兩次照樣給', ['const bad = !(d > 0) || same ||', 'const bad = !(d > 0) ||']),
  m1('stride.js', '拆開的後半段當成真的著地', ['|| !!gaps[i - 1]?.split || !seenTd[i]', '|| !seenTd[i]']),
  m1('stride.js', '拆開的觸地照樣給觸地時間', ['|| !!(gaps[i]?.split || gaps[i - 1]?.split)', '']),
  m1('stride.js', '看不到離地照樣給觸地時間', ['|| !seenTd[i] || !seenTo[i];', '|| !seenTd[i];']),
  m1('stride.js', '太短的騰空照樣給比值', ['MIN_FLIGHT = 0.02', 'MIN_FLIGHT = 0']),
  m1('stride.js', '平均的形狀偏差跟著 √n 變小', ["({ ...pick(feet, ['td', 0], ['to', 0]), bTD: E.bTD, bTO: E.bTO })", "({ ...pick(feet, ['td', 0], ['to', 0]), bTD: { value: 0, sd: E.bTD.sd / Math.sqrt(feet.length) }, bTO: { value: 0, sd: E.bTO.sd / Math.sqrt(feet.length) } })"]),
  m1('stride.js', '可用的不到 3 步照樣給平均', ['ix.length < Math.min(MIN_MEAN, of) ?', 'false ?']),
  m1('stride.js', '最後一步的速度拿錯步', ['const l = n - 2,', 'const l = 0,']),
  m1('stride.js', '起跑離地時間少了起點的誤差', ['off: off(start.tFrontOff, front), first: onset }', 'off: off(start.tFrontOff, front), first: start.tFirstMove }']),
  m1('stride.js', '離地軀幹角沒有換算成偏離鉛直', ['(x) => 90 - x.elev', '(x) => x.elev']),
  m1('stride.js', '離開起跑架不看這支影片的外推', ['e ? Math.min(e.tau, 2 * U.edgeMaxSec) : U.edgeMaxSec', 'U.edgeSec']),
  m1('stride.js', '離地軀幹角的 ± 寫死', ['sd: trunk?.err ?? NaN', 'sd: U.segDeg']),
  m1('stride.js', '第一次著地是前腳也照樣給第一步', ['if (landing?.track !== start.rear) return nil(L, FIRST_TEXT);', '']),
  m1('stride.js', '起跑模式少了幾步照樣給平均', ["mode === 'start' && ix.length < of ? START_MEAN_TEXT : ", '']),
  m1('stride.js', '沒有標離地的手動著地照樣給觸地時間', ['c.noOff ? NO_OFF_TEXT : ', '']),
  m1('stride.js', '平均步的時間不看看得到的離散', ['Math.max(Math.hypot(e.sd, shape), scatter)', 'Math.hypot(e.sd, shape)']),
  m1('stride.js', '平均步的時間沒有每次著地各自的形狀偏差', ['Math.hypot(e.sd, shape)', 'e.sd']),
  m1('stride.js', '平均的比例尺誤差只看第一次著地', ["pick(steps, ['x', 0], ['x', 1]), scale: P.scale(...contacts.map((_, i) => i))", "pick(steps, ['x', 0], ['x', 1]), scale: P.scale(0)"]),
  m1('stride.js', '平均步頻用各步步頻的平均', ['(v) => 1 / mean(steps, F.stepTime)(v)', 'mean(steps, (v) => 1 / F.stepTime(v))']),
  m1('angles.js', '小腿角方向反了', ["shank: { pts: ['ank', 'knee'], f: (p, d) => lean(p.ank, p.knee, true, d)", "shank: { pts: ['ank', 'knee'], f: (p, d) => lean(p.knee, p.ank, false, d)"]),
  m1('angles.js', '大腿角正負號', ["thigh: { pts: ['hip', 'knee'], f: (p, d) => lean(p.hip, p.knee, false, d)", "thigh: { pts: ['hip', 'knee'], f: (p, d) => -lean(p.hip, p.knee, false, d)"]),
  m1('angles.js', '膝角用到肩', ['between(p.hip, p.knee, p.ank)', 'between(p.sh, p.knee, p.ank)']),
  m1('angles.js', '髖角用到踝', ['between(p.sh, p.hip, p.knee)', 'between(p.sh, p.hip, p.knee) / 2']),
  m1('angles.js', '不看左右標籤', ['p.hip = l[23 + src]; p.knee = l[25 + src]; p.ank = l[27 + src];', 'p.hip = l[23]; p.knee = l[25]; p.ank = l[27];']),
  m1('angles.js', '角速度 × σ_t 沒有算', ['value + w * v.t +', 'value +']),
  m1('angles.js', '透視項的 tan 換成 sin', ['Math.atan((c.hipM[0] - width / 2) / (width / 2) * VIEW)', 'Math.asin((c.hipM[0] - width / 2) / (width / 2) * VIEW)']),
  m1('angles.js', '模型下限拿掉', [', U[def.floor]];', '];']),
  m1('angles.js', '著地時用一條直線', ['before >= 2 && after >= 2', "point === 'mid' && before >= 2 && after >= 2"]),
  m1('angles.js', '畫到另一條腿的影格照用', ['STILL = 0.1;', 'STILL = 1e9;']),
  m1('angles.js', '殘差沒有算進 ±', ['const extra = [res, ...', 'const extra = [...']),
  m1('asym.js', '兩腳差沒有去趨勢', ['X = v.map(x => [1, x.i - im, x.a]);', 'X = v.map((x, j) => [1, j % 2 ? 1e-3 : j === 0 ? -1e-3 : 0, x.a]);']),
  m1('asym.js', 'start 模式照樣給兩腳差', ["if (mode === 'start') return null;", '']),
  m1('asym.js', '分母只用一隻腳', ['100 * 2 * x.half / x.mean', '100 * 2 * x.half / (x.mean + x.half)']),
  m1('asym.js', '共用的形狀偏差算成每步獨立', ["const SHARED = ['bTD', 'bTO', 'scale', 'feet'];", 'const SHARED = [];']),
  m1('asym.js', '兩腳的深度差沒有算', ["k !== 'length' ? []", 'true ? []']),
  m1('asym.js', '結論只看 1 倍標準誤', ['SE_FACTOR = 2;', 'SE_FACTOR = 1;']),
  m1('asym.js', '步間離散沒有算', ['vv * (s2 + own)', 'vv * own']),
  m1('asym.js', '量測誤差沒有算', ['vv * (s2 + own)', 'vv * s2']),
  m1('sanity.js', '觸地時間的範圍寫成毫秒', ['contact: [0.07, 0.35]', 'contact: [70, 350]']),
  m1('sanity.js', '負的騰空每一步都放行', ["k === 'flight' && !(result.mode === 'start' && s.index <= 2) ?", 'false ?']),
  m1('sanity.js', '加速度沒有除以時間', ['dv / ((n2.tTouch - s.tTouch) / 2)', 'dv']),
  m1('sanity.js', '著地間隔的倒數沒有取', ['out(1 / d, R.freq)', 'out(d, R.freq)']),
  m1('sanity.js', '步頻隱藏時不看著地的間隔', ['if (d > 0 && out(1 / d, R.freq)) list', 'if (false) list']),
  m1('sanity.js', '身高比例寫反', ['out(v / heightM, R.lengthPerHeight)', 'out(heightM / v, R.lengthPerHeight)']),
  m1('sanity.js', '內部一致的界線放寬', ['meanSpeedGap: [0, 0.10]', 'meanSpeedGap: [0, 0.12]']),
  m1('sanity.js', '飛行區的界線放寬', ['flyGap: [0, 0.05]', 'flyGap: [0, 0.10]']),
];
