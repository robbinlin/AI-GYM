// 短跑 v2：逐步的時間、距離、速度與平均。歸屬：P1（docs/sprint/SPEC_V2.md 5.2、6.1、6.2 的 length／stepSpeed／tdDist）。純函式。
//   strideMetrics(contacts, o) → 和 contacts 一樣長的陣列，每項有 STRIDE_KEYS 的每一個鍵，都是 est()。
//     第 i 項＝第 i 次觸地；最後一次觸地沒有下一次著地，所以 flight、stepTime、freq、length、stepSpeed 是沒有值的 est。
//     contacts[i] 另有 footSd（uncert.footSigma，像素，可以是 null）、edge（uncert.eventEdge，可以沒有）。
//     o：{ fps, calib（沒有可用的比例尺時是 null）, bodyX(t)（質心的沿線公尺；估不準時是 null → tdDist 沒有值）, bodySd（σ_com，公尺）, dirSign,
//          levelFor(key, extra) → 等級（gates.levelFor 綁好 ctx；session-v2 傳「一律 estimate」，算完才用 gateEst 遮蔽） }
//   strideSummary(contacts, o) → SUMMARY_KEYS 的每一個鍵都是 est()：平均值，meanSpeed＝頭尾著地的距離 ÷ 時間，lastSpeed＝最後一步的速度。o 同上。
//   startMetrics(start, o) → START_KEYS 的每一個鍵都是 est()。start：v1 detectStart 的結果加上 session.js 補的欄位；
//     o：{ fps, calib, bodyV(t) → { value, sd } | null（質心速度） }
//     trunkAtClear 和 6.3 的 trunk 同一個定義（偏離鉛直，往前為正）；v1 的 start.trunkAtClear 是離水平的仰角，這裡換算過。
//
// 誤差（5.2）：每一個 ± 都是對「事件時刻、著地點、比例尺」做一次 propagate；共用的量（形狀偏差 bTD、bTO、比例尺）在同一次呼叫裡只出現一次，
// 所以步的時間裡 bTD 自己抵消，平均也不會把它們變小。兩隻腳著地方式不同時抵消不了，單步的時間、步頻、速度另外加一項 feet（uncert.feetGap，從這支影片步的時間的奇偶差量）。
// 可能漏了一次著地、左右對調、把一次觸地拆成兩段的地方：誤差不是高斯的，± 涵蓋不了，所以那一步不給數字（gapsOf）。
import { est, propagate } from '../shared/estimate.js';
import { median } from '../../core/signal.js';
import { hiddenEst, MIN_MEAN } from './gates.js';
import { UNCERT_DEFAULTS, eventInputs, eventSeen, stepScatter, feetGap } from './uncert.js';

export const STRIDE_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'tdDist', 'duty', 'fcRatio'];
export const SUMMARY_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'meanSpeed', 'lastSpeed'];
export const START_KEYS = ['tFirstMove', 'tRearOff', 'tFrontOff', 'clearanceSec', 'vAtClear', 'trunkAtClear', 'firstStepM', 'lineToFirstM'];
export const MIN_FLIGHT = 0.02;             // 騰空 < 0.02 秒不給騰空÷觸地（6.1）
/** 步的時間和中位數差這麼多倍 → 可能漏了一次著地、或把一次觸地拆成兩段。 */
export const GAP_RANGE = [0.72, 1.5];
export const GAP_TEXT = '這一步可能漏了一次著地或左右腳對調，不給數字';
export const NO_OFF_TEXT = '手動新增的著地還沒有標離地時刻';
const START_MEAN_TEXT = '起跑時每一步都在變，有步數字可疑就不給平均';
const FIRST_TEXT = '第一次著地可能漏掉了，不給數字';
const fin = Number.isFinite;
const sum = (a) => a.reduce((s, x) => s + x, 0);
const nil = (level, noValueReason) => est(null, null, { level, noValueReason });

/** 逐步（第 i 次到第 i＋1 次著地）是不是可疑；split＝看起來是同一次觸地被拆成兩段（間隔短、又在同一個地方）。 */
export function gapsOf(contacts, dirSign = 1) {
  const dt = contacts.slice(1).map((c, i) => c.tTouch - contacts[i].tTouch), med = median(dt), medX = median(contacts.slice(1).map((c, i) => Math.abs(c.xPx - contacts[i].xPx)));
  return dt.map((d, i) => {
    const a = contacts[i], b = contacts[i + 1];
    const same = a.track >= 0 && a.track === b.track, back = fin(a.xPx) && fin(b.xPx) && (b.xPx - a.xPx) * dirSign <= 0;
    const bad = !(d > 0) || same || back || d < GAP_RANGE[0] * med || d > GAP_RANGE[1] * med;
    return { bad, split: d < GAP_RANGE[0] * med && Math.abs(b.xPx - a.xPx) < 0.5 * medX };
  });
}

/** 事件、著地點、比例尺，一次算好給逐步與平均共用。 */
function prepare(contacts, { fps, calib, dirSign = 1 }) {
  const E = eventInputs(contacts, fps), gaps = gapsOf(contacts, dirSign), n = contacts.length;
  const seenTd = eventSeen(contacts, 'td'), seenTo = eventSeen(contacts, 'to');
  // 第 i 步（第 i 次到第 i＋1 次著地）不能用：可疑的間隔、任一端看不到腳下來、起點是被拆開的觸地的後半段
  const bad = (i) => !gaps[i] || gaps[i].bad || !!gaps[i - 1]?.split || !seenTd[i] || !seenTd[i + 1];
  const badContact = (i) => !!contacts[i].noOff || !(contacts[i].tOff > contacts[i].tTouch) || !!(gaps[i]?.split || gaps[i - 1]?.split) || !seenTd[i] || !seenTo[i];
  const xs = calib ? contacts.map(c => {
    const mPerPx = Math.abs(calib.toMeters(c.xPx + 0.5) - calib.toMeters(c.xPx - 0.5));
    return { value: calib.toMeters(c.xPx), sd: Math.max((c.footSd ?? 0) * mPerPx, UNCERT_DEFAULTS.footMinM) };   // σ_foot（5.1）
  }) : null;
  const scale = (...ix) => ({ value: 1, sd: Math.max(...ix.map(i => calib.scaleRel(contacts[i].xPx))) });          // 比例尺的相對誤差；有一個 NaN 就是 NaN
  const landing = (i) => seenTd[i] && !gaps[i - 1]?.split;                               // 這次著地的時刻與位置能不能用
  const steps = contacts.map((_, i) => i).filter(i => i + 1 < n && !bad(i));            // 可用的步
  return { E, gaps, n, bad, badContact, landing, xs, scale, steps, feet: { value: 0, sd: feetGap(contacts, steps, E) } };
}
/** propagate → est；輸入的 sd 有 NaN 時誤差也是 NaN（est 會說「算不出誤差範圍」）。 */
function make(level, fn, inputs, o = {}) {
  const p = propagate(fn, inputs, { extra: o.extra });
  const known = Object.values(inputs).every(x => typeof x === 'number' || !('sd' in x) || fin(x.sd));
  return est(p.value, known ? p.err : NaN, { level, inputs, formula: o.formula, note: o.note });
}

const F = {   // 每個指標的式子（5.2 第 1 條：獨立輸入是事件時刻）
  contact: (v) => (v.to + v.bTO) - (v.td + v.bTD),
  flight: (v) => (v.td1 + v.bTD) - (v.to + v.bTO),
  stepTime: (v) => (v.td1 + v.bTD) - (v.td + v.bTD) + (v.feet ?? 0),
  length: (v) => Math.abs(v.x1 - v.x) * v.scale,
};
const FORMULA = {
  contact: '離地時刻 − 著地時刻', flight: '下一次著地 − 這次離地', stepTime: '下一次著地 − 這次著地', freq: '1 ÷ 步的時間',
  length: '相鄰兩次著地的腳尖沿線距離', stepSpeed: '步長 ÷ 步的時間', tdDist: '著地瞬間（腳尖 − 質心）× 跑的方向',
  duty: '觸地時間 ÷ 同一隻腳兩次著地之間的時間', fcRatio: '騰空時間 ÷ 觸地時間',
};

export function strideMetrics(contacts, { fps, calib, bodyX, bodySd, dirSign = 1, levelFor = () => 'estimate' } = {}) {
  const P = prepare(contacts, { fps, calib, dirSign }), { E, xs } = P;
  return contacts.map((c, i) => {
    const m = {}, lv = (k) => levelFor(k, { scope: 'step' });
    const ev = { td: E.td[i], to: E.to[i], bTD: E.bTD, bTO: E.bTO }, last = i + 1 >= P.n;
    const whyStep = last ? '最後一次觸地沒有下一次著地' : P.bad(i) ? GAP_TEXT : null, whyContact = c.noOff ? NO_OFF_TEXT : P.badContact(i) ? GAP_TEXT : null;
    const put = (k, why, fn, inputs, o) => { m[k] = why ? nil(lv(k), why) : make(lv(k), fn, inputs(), { formula: FORMULA[k], ...o }); };
    const next = () => ({ td1: E.td[i + 1] });
    put('contact', whyContact, F.contact, () => ev);
    put('flight', whyStep || whyContact, F.flight, () => ({ to: ev.to, ...next(), bTD: ev.bTD, bTO: ev.bTO }));
    const st = () => ({ td: ev.td, ...next(), bTD: ev.bTD, feet: P.feet });
    put('stepTime', whyStep, F.stepTime, st);
    put('freq', whyStep, (v) => 1 / F.stepTime(v), st);
    const noLen = xs ? null : '沒有可用的比例尺', ln = () => ({ x: xs[i], x1: xs[i + 1], scale: P.scale(i, i + 1) });
    put('length', noLen || whyStep, F.length, ln);
    put('stepSpeed', noLen || whyStep, (v) => F.length(v) / F.stepTime(v), () => ({ ...ln(), ...st() }));
    // 著地距離：質心位置在著地時刻取值，所以著地時刻的誤差乘上質心速度進來
    const fwd = xs ? dirSign * Math.sign(calib.toMeters(c.xPx + 0.5) - calib.toMeters(c.xPx - 0.5)) : 1;
    const body = bodyX ? bodyX(c.tTouch) : NaN, dtB = 1 / fps;
    const vb = bodyX ? [(bodyX(c.tTouch + dtB) - body) / dtB, (body - bodyX(c.tTouch - dtB)) / dtB].filter(fin) : [];
    const vBody = vb.length ? sum(vb) / vb.length : NaN;
    put('tdDist', noLen || (!bodyX || !fin(body) || !fin(vBody) ? '質心估不準，不給著地距離' : null),
      (v) => (v.x - (v.body + vBody * (v.td + v.bTD - c.tTouch))) * fwd * v.scale,
      () => ({ x: xs[i], body: { value: body, sd: bodySd }, td: ev.td, bTD: ev.bTD, scale: P.scale(i) }));
    const stride = i + 2 >= P.n ? '這隻腳沒有下一次著地' : P.bad(i) || P.bad(i + 1) ? GAP_TEXT : null;
    put('duty', whyContact || stride, (v) => F.contact(v) / ((v.td2 + v.bTD) - (v.td + v.bTD)), () => ({ ...ev, td2: E.td[i + 2] }));
    const fl = last ? NaN : contacts[i + 1].tTouch - c.tOff;
    put('fcRatio', whyStep || whyContact || (!(fl >= MIN_FLIGHT) ? '騰空時間太短，比值沒有意義' : null), (v) => F.flight(v) / F.contact(v), () => ({ ...ev, ...next() }));
    return m;
  });
}

export function strideSummary(contacts, { fps, calib, dirSign = 1, mode, levelFor = () => 'estimate' } = {}) {
  const P = prepare(contacts, { fps, calib, dirSign }), { E, xs, n } = P, out = {};
  const lv = (k) => levelFor(k === 'meanSpeed' || k === 'lastSpeed' ? 'stepSpeed' : k, { scope: k === 'lastSpeed' ? 'step' : 'mean' });
  const steps = P.steps, feet = contacts.map((_, i) => i).filter(i => !P.badContact(i));
  const both = steps.filter(i => feet.includes(i));
  // 整串事件做一次 propagate：輸入的名稱帶序號，共用的 bTD、bTO、scale 只有一個
  const pick = (ix, ...kinds) => {
    const o = {};
    for (const i of ix) for (const [k, j] of kinds) o[`${k}${i + j}`] = { td: E.td, to: E.to, x: xs }[k][i + j];
    return o;
  };
  const at = (v, i) => ({ td: v[`td${i}`], td1: v[`td${i + 1}`], to: v[`to${i}`], x: v[`x${i}`], x1: v[`x${i + 1}`], scale: v.scale, bTD: v.bTD ?? 0, bTO: v.bTO ?? 0 });
  // of：本來應該有幾次；拿掉可疑的之後不到 MIN_MEAN 次就不給平均（session-v2 只知道總次數）
  // 起跑時步長、步的時間、觸地時間逐步在變：少了幾步的平均不是這一段的平均，± 也涵蓋不了，所以有缺就不給
  const avg = (key, ix, of, fn, inputs, formula) => {
    const why = !xs && ['length', 'stepSpeed', 'meanSpeed', 'lastSpeed'].includes(key) ? '沒有可用的比例尺' : !ix.length ? GAP_TEXT : mode === 'start' && ix.length < of ? START_MEAN_TEXT : ix.length < Math.min(MIN_MEAN, of) ? `資料不足：可用的不到 ${MIN_MEAN} 步` : null;
    out[key] = why ? nil(lv(key), why) : make(lv(key), fn, inputs(), { formula, note: ix.length < of ? `${of} 步裡有 ${of - ix.length} 步可疑，平均只用其餘 ${ix.length} 步` : '' });
  };
  const mean = (ix, f) => (v) => sum(ix.map(i => f(at(v, i)))) / ix.length;
  avg('contact', feet, n, mean(feet, F.contact), () => ({ ...pick(feet, ['td', 0], ['to', 0]), bTD: E.bTD, bTO: E.bTO }), '觸地時間的平均');
  avg('flight', both, n - 1, mean(both, F.flight), () => ({ ...pick(both, ['to', 0], ['td', 1]), bTD: E.bTD, bTO: E.bTO }), '騰空時間的平均');
  // 平均（步的時間、步頻、畫面內平均速度）只剩頭尾兩個事件各自的誤差。b_TD 只有「每次著地都一樣」的部分會抵消；每次著地的形狀不同時還有各自的一份，
  // 大小取 b_TD 的 meanShape 倍，而且整個不小於這支影片步與步之間看得到的離散
  const scatter = stepScatter(contacts, steps), shape = UNCERT_DEFAULTS.meanShape * E.bTD.sd;
  const wide = (e) => ({ ...e, sd: Math.max(Math.hypot(e.sd, shape), scatter) });
  const stepIn = () => ({ ...Object.fromEntries(Object.entries(pick(steps, ['td', 0], ['td', 1])).map(([k, e]) => [k, wide(e)])), bTD: E.bTD }), lenIn = () => ({ ...pick(steps, ['x', 0], ['x', 1]), scale: P.scale(...contacts.map((_, i) => i)) });
  avg('stepTime', steps, n - 1, mean(steps, F.stepTime), stepIn, '步的時間的平均');
  avg('freq', steps, n - 1, (v) => 1 / mean(steps, F.stepTime)(v), stepIn, '步數 ÷ 第一次到最後一次著地的時間');
  avg('length', steps, n - 1, mean(steps, F.length), lenIn, '步長的平均');
  avg('stepSpeed', steps, n - 1, mean(steps, (v) => F.length(v) / F.stepTime(v)), () => ({ ...stepIn(), ...lenIn() }), '每一步速度的平均');
  const ok = contacts.map((_, i) => i).filter(P.landing), e0 = ok[0], e1 = ok[ok.length - 1];
  const whole = mode !== 'start' || (e0 === 0 && e1 === n - 1);                          // 起跑時少了頭或尾，就不是整段的平均速度
  const ends = ok.length > 1 && (contacts[e1].xPx - contacts[e0].xPx) * dirSign > 0 ? (whole ? [e0, e1] : [e0]) : [];
  avg('meanSpeed', ends, 2, (v) => Math.abs(v.xb - v.xa) * v.scale / ((v.tb + v.bTD) - (v.ta + v.bTD)),
    () => ({ xa: xs[e0], xb: xs[e1], ta: wide(E.td[e0]), tb: wide(E.td[e1]), bTD: E.bTD, scale: P.scale(...contacts.map((_, i) => i)) }), '第一次到最後一次著地的距離 ÷ 時間');
  const l = n - 2, lastOk = l >= 0 && !P.bad(l) ? [l] : [];
  avg('lastSpeed', lastOk, 1, (v) => { const a = { ...at(v, l), feet: v.feet }; return F.length(a) / F.stepTime(a); }, () => ({ ...pick(lastOk, ['td', 0], ['td', 1], ['x', 0], ['x', 1]), bTD: E.bTD, feet: P.feet, scale: P.scale(l, l + 1) }), '最後一步的步長 ÷ 時間');
  return out;
}

export function startMetrics(start, { fps, calib, bodyV, edges, trunk, landing } = {}) {
  if (!start) return Object.fromEntries(START_KEYS.map(k => [k, hiddenEst('影片沒有拍到預備不動的姿勢')]));
  const U = UNCERT_DEFAULTS, q = U.eventFrames / fps, L = 'estimate';
  const onset = { value: start.tFirstMove, sd: Math.hypot(q, U.onsetSec) };
  // 離開起跑架：τ 與外推的標準誤從這支影片量（uncert.startEdges）；量不到就用上限
  const off = (v, e) => ({ value: v, sd: Math.hypot(q, U.bTO, e ? Math.min(e.tau, 2 * U.edgeMaxSec) : U.edgeMaxSec, Math.min(e?.se ?? 0, U.edgeMaxSec)) }), front = edges?.front, rear = edges?.rear;
  const time = (v, inp, formula) => (fin(v) ? make(L, (x) => x.t, { t: inp }, { formula }) : nil(L, '找不到這個事件'));
  const out = {
    tFirstMove: time(start.tFirstMove, onset, '髖開始離開靜止位置的時刻'),
    tRearOff: time(start.tRearOff, off(start.tRearOff, rear), '後腳離開起跑架的時刻'),
    tFrontOff: time(start.tFrontOff, off(start.tFrontOff, front), '前腳離開起跑架的時刻'),
  };
  const both = fin(start.tFirstMove) && fin(start.tFrontOff);
  out.clearanceSec = both ? make(L, (v) => v.off - v.first, { off: off(start.tFrontOff, front), first: onset }, { formula: '前腳離地 − 第一個動作' }) : nil(L, '找不到這個事件');
  // 離地那一刻的速度：速度自己的誤差，加上時刻誤差 × 加速度
  const t = start.tFrontOff, v = bodyV && fin(t) ? bodyV(t) : null, d = 2 / fps, v0 = v && bodyV(t - d), v1 = v && bodyV(t + d);
  const acc = v0 && v1 ? (v1.value - v0.value) / (2 * d) : v ? NaN : 0;
  out.vAtClear = v ? make(L, (x) => x.v + acc * (x.t - t), { v, t: off(t, front) }, { formula: '前腳離地那一刻的質心水平速度' }) : nil(L, '沒有可用的質心速度');
  if (out.vAtClear.value == null && v) out.vAtClear = est(v.value, NaN, { level: L });
  out.trunkAtClear = fin(start.trunkAtClear) ? make(L, (x) => 90 - x.elev, { elev: { value: start.trunkAtClear, sd: trunk?.err ?? NaN } }, { formula: '前腳離地那一格的軀幹偏離鉛直的角度' }) : nil(L, '這一格看不到軀幹');
  const len = (value, xPx, formula) => {
    if (!calib || !fin(value)) return nil(L, calib ? '量不到這一段' : '沒有可用的比例尺');
    if (landing?.track !== start.rear) return nil(L, FIRST_TEXT);
    return make(L, (x) => (x.b - x.a) * x.scale, { a: { value: 0, sd: U.footMinM }, b: { value, sd: U.footMinM }, scale: { value: 1, sd: calib.scaleRel(xPx) } }, { formula });
  };
  out.firstStepM = len(start.firstStepM, start.frontToeX, '起跑架前腳的腳尖到第一次著地');
  out.lineToFirstM = len(start.lineToFirstM, start.frontToeX, '起跑線到第一次著地');
  return out;
}
