// 短跑 v2 的 e2e 替身：P1–P3 的模組還是【樁檔】時，讓介面有「合理的合成數字」可以畫。只給 tools/e2e_sprint*.cjs 用，不隨網站發布、不是正式的算法、不能當任何準確度的證據。
//   做法：e2e 用 page.route 把還是樁檔的模組換成從這裡重新匯出；analyzeSprintV2 與閘門照跑，所以流程、遮蔽、手動修正都是真的。
//   模組換成真的（檔頭沒有【樁檔】）之後就不再替換，e2e 自動改測真的模組。
//   介面照 docs/sprint/SPEC_V2.md 第 10 節；± 用 propagate 算，但輸入的不確定度是隨手給的。
import { est, propagate } from '../js/sports/shared/estimate.js';
import { savgol, sgWindowFor, median } from '../js/core/signal.js';
import { buildGround } from '../js/sports/sprint/ground.js';

const fin = Number.isFinite;
const none = (why = '這支影片量不到這一項') => est(null, null, { missing: [], noValueReason: why });
const E = (fn, inputs, formula) => { const p = propagate(fn, inputs); return fin(p.value) ? est(p.value, p.err, { inputs, formula }) : none(); };
const S = (value, sd, label, unit) => ({ value, sd, label, unit, digits: 3 });
/** 替換哪些檔：檔名 → 這裡有的匯出。 */
export const STAND_INS = {
  'uncert.js': ['eventInputs', 'footSigma', 'keypointSigma', 'UNCERT_DEFAULTS'], 'stride.js': ['strideMetrics', 'strideSummary', 'startMetrics', 'STRIDE_KEYS', 'SUMMARY_KEYS', 'START_KEYS'],
  'angles.js': ['anglesAt', 'ANGLE_KEYS'], 'asym.js': ['asymmetry', 'ASYM_KEYS'], 'sanity.js': ['sanityCheck', 'SANITY_RANGES'], 'calib.js': ['buildCalib', 'fitGroundLine'], 'presets.js': ['TRACK_PRESETS'],
  'modes.js': ['MODES', 'modeRefusal'], 'com.js': ['comSeries', 'comSpeed', 'SEGMENTS'], 'zones.js': ['crossings', 'splits', 'flyZone'], 'fv.js': ['fvFromSplits', 'fitMonoExp', 'fvProfile', 'FV_KEYS'],
};

// ---------- uncert ----------
export const UNCERT_DEFAULTS = { eventFrames: 0.5, bTD: 0.005, bTO: 0.004, footMinM: 0.01, clickPx: 2, tapeM: 0.01, presetM: 0.02, comSysM: 0.03, v0: 0.25, segDeg: 3, jointDeg: 5 };
export function eventInputs(contacts, fps) { const sd = 0.5 / fps; return { td: contacts.map(c => ({ value: c.tTouch, sd })), to: contacts.map(c => ({ value: c.tOff, sd })), bTD: { value: 0, sd: 0.005 }, bTO: { value: 0, sd: 0.004 } }; }
export function footSigma(contact, det) { return 1; }
export function keypointSigma(contacts, det) { return 1.5; }

// ---------- calib、presets、modes ----------
export const TRACK_PRESETS = [
  { id: 'h110-100', name: '110 m 欄起跑線 ↔ 100 m 起跑線', marks: [0, 10], place: 'b', sdM: 0.02, note: '兩條起跑線相距 10 公尺。' },
  { id: 'w100h', name: '女子 100 m 欄：起跑線、第一欄、第二欄', marks: [0, 13, 21.5], place: 'c', sdM: 0.02, note: '欄架記號在分道線上。' },
];
export const MODES = { start: { id: 'start', name: '起跑與加速' }, flyzone: { id: 'flyzone', name: '飛行區計時' }, pass: { id: 'pass', name: '途中跑' } };
export function modeRefusal(mode, calib, frames) { return mode === 'flyzone' && !(calib.kind !== 'height' && calib.ok) ? { id: 'zone_markers', text: '飛行區計時要有兩個實體的標記（區的兩端）。請改用「途中跑」，或重新標記。', suggest: 'pass' } : null; }
export function fitGroundLine(points) { return null; }
export function buildCalib({ markers, preset, heightM, frames, det, width = 1280, D, wide } = {}) {
  const no = (id, text) => ({ id, text }), base = { parts: { marker: null, plane: null, persp: null, height: null }, D: D ?? null, yawDeg: null, warnings: [], v1Ground: null, span: null };
  if (markers?.length >= 2) {
    const cross = markers.some(m => m.place === 'b');
    const G = buildGround(markers.map(m => (m.xFar != null ? { ...m, x: (m.x + m.xFar) / 2, y: (m.y + m.yFar) / 2 } : m)), width);
    const parts = { marker: 0.009, plane: 0.15 / (D?.value ?? 9), persp: markers.length > 2 ? 0 : 0.02, height: null }, rel = Math.hypot(parts.marker, parts.plane, parts.persp);
    const noLength = !G.ok ? no(G.error, G.warnings[G.warnings.length - 1].text) : wide ? no('wide', '用了超廣角鏡頭，畫面邊緣會變形，不給長度與速度。') : null;
    return { ...base, kind: preset ? 'preset' : 'markers', ok: G.ok, toM: G.ok ? (x, y) => G.toMeters(x) : null, toMeters: G.ok ? G.toMeters : null, groundY: G.ok ? G.groundY : null, span: G.span ?? null, scaleRel: () => rel, parts, yawDeg: G.impliedYawDeg ?? null, warnings: G.warnings, noLength, v1Ground: cross && G.ok ? G : null };
  }
  const F = (frames || []).filter(f => f.lm), d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  if (!heightM || !F.length) return { ...base, kind: 'none', ok: false, toM: null, toMeters: null, groundY: null, scaleRel: () => NaN, noLength: no('no_scale', '沒有比例尺：只有時間類的數字。') };
  const s = median(F.map(({ lm: l }) => (d(l[23], l[25]) + d(l[25], l[27]) + d(l[24], l[26]) + d(l[26], l[28])) / 2 + Math.hypot((l[11][0] + l[12][0] - l[23][0] - l[24][0]) / 2, (l[11][1] + l[12][1] - l[23][1] - l[24][1]) / 2)));
  const k = 0.77 * heightM / s, y0 = Math.max(...F.map(({ lm: l }) => Math.max(l[31][1], l[32][1]))) - 3, x0 = det?.contacts?.[0]?.xPx ?? 0, toMeters = (x) => (x - x0) * k, groundY = () => y0;
  return { ...base, kind: 'height', ok: true, toM: (x) => toMeters(x), toMeters, groundY, span: [toMeters(0), toMeters(width)], scaleRel: () => 0.078, parts: { ...base.parts, height: 0.078 }, noLength: null, v1Ground: { ok: true, kind: 'height', toMeters, groundY, span: [toMeters(0), toMeters(width)], mPerPxMid: k, warnings: [], lengthConf: 'low' } };
}

// ---------- com、zones ----------
export const SEGMENTS = [];
export function comSeries(frames, { fps } = {}) {
  const c = (f, k) => (f.lm ? 0.6 * (f.lm[23][k] + f.lm[24][k]) / 2 + 0.4 * (f.lm[11][k] + f.lm[12][k]) / 2 : NaN);
  const sm = (a) => (a.length > 40 && a.every(fin) ? Array.from(savgol(a, sgWindowFor(fps, 0.12), 2, 0, 1 / fps)) : a);
  return { t: frames.map(f => f.t), x: sm(frames.map(f => c(f, 0))), y: sm(frames.map(f => c(f, 1))), source: 'com', filledPct: 0 };
}
export function comSpeed(com, calib, { stepSec, fps, dirSign } = {}) {
  const xM = com.x.map((x, i) => calib.toM(x, com.y[i])); if (xM.length < 20 || !xM.every(fin)) return null;
  const v = Array.from(savgol(xM, sgWindowFor(fps, Math.min(0.3, Math.max(0.18, stepSec || 0.2))), 2, 1, 1 / fps), y => y * dirSign);
  return { xM, v, vErr: v.map(y => Math.hypot(0.25, y * calib.scaleRel(0))), sdM: 0.035 };
}
export function crossings(com, calib, markers) {
  return [...new Set((markers || []).map(p => p.m))].sort((a, b) => a - b).map((m) => { const X = com.xM; if (X) for (let i = 1; i < X.length; i++) if ((X[i - 1] < m) !== (X[i] < m)) { const u = (m - X[i - 1]) / (X[i] - X[i - 1]); return { m, t: com.t[i - 1] + u * (com.t[i] - com.t[i - 1]), sdX: 0.04, v: com.v[i] }; } return { m, t: null, sdX: null, v: null }; });
}
const cross1 = (c, fps) => S(c.t, Math.hypot(c.sdX / Math.max(1, c.v), 0.3 / fps), `通過 ${c.m} m`, '秒');
export function splits(cross, { tStart, fps, calib } = {}) {
  return cross.map((c, i) => { const p = cross[i - 1]; return { m: c.m, fromStart: c.t != null && tStart != null ? E(({ a, b }) => b - a, { a: S(tStart, 0.03, '第一個動作', '秒'), b: cross1(c, fps) }, '通過的時刻 − 第一個動作') : none(), segment: p?.t != null && c.t != null ? E(({ a, b }) => b - a, { a: cross1(p, fps), b: cross1(c, fps) }, '後一個標記 − 前一個標記') : none() }; });
}
export function flyZone(cross, com, { fps, calib } = {}) {
  const a = cross[0], b = cross[cross.length - 1]; if (cross.length < 2 || a.t == null || b.t == null) return null;
  const L = b.m - a.m, I = { a: cross1(a, fps), b: cross1(b, fps), L: S(L, 0.02, '區長', 'm') }, v = (x) => est(x.v, Math.hypot(0.25, x.v * 0.02), {});
  return { lengthM: L, time: E((x) => x.b - x.a, { a: I.a, b: I.b }, 't₂ − t₁'), speed: E((x) => x.L / (x.b - x.a), I, '區長 ÷ 飛行區時間'), vEntry: v(a), vExit: v(b), accelerating: b.v - a.v > 0.3 && b.v - a.v > Math.hypot(0.25, 0.25) };
}

// ---------- stride ----------
export const STRIDE_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'tdDist', 'duty', 'fcRatio'];
export const SUMMARY_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'meanSpeed', 'lastSpeed'];
export const START_KEYS = ['tFirstMove', 'tRearOff', 'tFrontOff', 'clearanceSec', 'vAtClear', 'trunkAtClear', 'firstStepM', 'lineToFirstM'];
const LAST = '這是最後一次著地，沒有下一步';
export function strideMetrics(contacts, { fps, calib, bodyX, bodySd, dirSign, levelFor } = {}) {
  const q = 0.5 / fps, T = (c, k) => S(c[k], q, k === 'tTouch' ? '著地' : '離地', '秒'), B = { d: S(0, 0.0064, '判定的形狀偏差', '秒') };
  return contacts.map((c, i) => {
    const n = contacts[i + 1], n2 = contacts[i + 2], X = (k) => S(calib.toMeters(k.xPx), 0.015, '著地點', 'm'), rel = calib ? { k: S(1, calib.scaleRel(c.xPx), '比例尺', '') } : null;
    const len = n && calib ? { a: X(c), b: X(n), ...rel } : null;
    return {
      contact: E(({ td, to, d }) => to - td + d, { td: T(c, 'tTouch'), to: T(c, 'tOff'), ...B }, '離地 − 著地'),
      flight: n ? E(({ to, td2, d }) => td2 - to + d, { to: T(c, 'tOff'), td2: T(n, 'tTouch'), ...B }, '下一次著地 − 離地') : none(LAST),
      stepTime: n ? E(({ td, td2 }) => td2 - td, { td: T(c, 'tTouch'), td2: T(n, 'tTouch') }, '下一次著地 − 著地') : none(LAST),
      freq: n ? E(({ td, td2 }) => 1 / (td2 - td), { td: T(c, 'tTouch'), td2: T(n, 'tTouch') }, '1 ÷ 步的時間') : none(LAST),
      length: len ? E((x) => Math.abs(x.b - x.a) * x.k, len, '相鄰兩次著地的腳尖距離') : none(n ? '沒有可用的比例尺' : LAST),
      stepSpeed: len ? E((x) => Math.abs(x.b - x.a) * x.k / (x.td2 - x.td), { ...len, td: T(c, 'tTouch'), td2: T(n, 'tTouch') }, '步長 ÷ 步的時間') : none(n ? '沒有可用的比例尺' : LAST),
      tdDist: bodyX && calib ? E(({ a, b }) => (a - b) * dirSign, { a: X(c), b: S(bodyX(c.tTouch), 0.045, '質心', 'm') }, '(腳尖 − 質心) × 跑的方向') : none(),
      duty: n2 ? E(({ td, to, td3, d }) => (to - td + d) / (td3 - td), { td: T(c, 'tTouch'), to: T(c, 'tOff'), td3: T(n2, 'tTouch'), ...B }, '觸地時間 ÷ 一個步幅的時間') : none('要有再下一次著地才算得出來'),
      fcRatio: n ? E(({ td, to, td2, d }) => (td2 - to - d) / (to - td + d), { td: T(c, 'tTouch'), to: T(c, 'tOff'), td2: T(n, 'tTouch'), ...B }, '騰空 ÷ 觸地') : none(LAST),
    };
  });
}
export function strideSummary(contacts, o = {}) {
  const M = strideMetrics(contacts, o), mean = (k) => { const e = M.map(m => m[k]).filter(x => x.value != null); return e.length ? est(e.reduce((s, x) => s + x.value, 0) / e.length, k === 'contact' || k === 'flight' ? Math.hypot(0.0064, e[0].err / Math.sqrt(e.length)) : e[0].err / Math.sqrt(e.length) + (k === 'length' || k === 'stepSpeed' ? e[0].value * o.calib.scaleRel(0) * 0.8 : 0), { formula: '各步的平均' }) : none('沒有可用的比例尺'); };
  const a = contacts[0], b = contacts[contacts.length - 1], len = M.map(m => m.length.value).filter(fin);
  const S2 = Object.fromEntries(['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed'].map(k => [k, mean(k)]));
  return { ...S2, meanSpeed: o.calib && len.length ? E(({ L, t, k }) => L * k / t, { L: S(len.reduce((x, y) => x + y, 0), 0.02, '頭尾著地的距離', 'm'), t: S(b.tTouch - a.tTouch, 0.003, '頭尾著地的時間', '秒'), k: S(1, o.calib.scaleRel(0), '比例尺', '') }, '頭尾著地的距離 ÷ 時間') : none('沒有可用的比例尺'), lastSpeed: M[M.length - 2]?.stepSpeed ?? none() };
}
export function startMetrics(start, { fps, calib, bodyV } = {}) {
  const t = (x, sd) => (fin(x) ? est(x, sd, {}) : none()), v = bodyV?.(start.tFrontOff);
  return { tFirstMove: t(start.tFirstMove, 0.03), tRearOff: t(start.tRearOff, 0.01), tFrontOff: t(start.tFrontOff, 0.01), clearanceSec: E(({ a, b }) => b - a, { a: S(start.tFirstMove, 0.03, '第一個動作', '秒'), b: S(start.tFrontOff, 0.01, '前腳離地', '秒') }, '前腳離地 − 第一個動作'), vAtClear: v ? est(v.value, v.sd, {}) : none(), trunkAtClear: fin(start.trunkAtClear) ? est(90 - start.trunkAtClear, 4, {}) : none(), firstStepM: fin(start.firstStepM) ? est(start.firstStepM, 0.04, {}) : none(), lineToFirstM: fin(start.lineToFirstM) ? est(start.lineToFirstM, 0.03, {}) : none() };
}

// ---------- angles、asym、sanity ----------
export const ANGLE_KEYS = ['trunk', 'thigh', 'shank', 'knee', 'hip'];
export function anglesAt(frames, tracks, t, { calib, sigmaKpPx, width, track, dirSign, fps, point } = {}) {
  let i = 0; for (let j = 1; j < frames.length; j++) if (Math.abs(frames[j].t - t) < Math.abs(frames[i].t - t)) i = j;
  const l = frames[i].lm, src = track != null ? tracks[track]?.src?.[i] : null; if (!l) return Object.fromEntries(ANGLE_KEYS.map(k => [k, none()]));
  const mid = (a, b) => [(l[a][0] + l[b][0]) / 2, (l[a][1] + l[b][1]) / 2], sh = mid(11, 12), hp = mid(23, 24), deg = 180 / Math.PI, up = (a, b) => Math.atan2((b[0] - a[0]) * dirSign, a[1] - b[1]) * deg;
  const between = (a, b, c) => { const u = [a[0] - b[0], a[1] - b[1]], w = [c[0] - b[0], c[1] - b[1]]; return Math.acos((u[0] * w[0] + u[1] * w[1]) / Math.hypot(...u) / Math.hypot(...w)) * deg; };
  const s = src === 0 || src === 1 ? src : null, kn = s != null && l[25 + s], an = s != null && l[27 + s], e = (v, sd) => est(v, sd, { formula: '側面畫面上的 2D 角度' });
  return { trunk: e(up(hp, sh), 4.1), thigh: s == null ? none() : e(-up(kn, hp), 5.4), shank: s == null ? none() : e(up(an, kn), 5.6), knee: s == null ? none() : e(between(hp, kn, an), 7.6), hip: s == null ? none() : e(between(sh, hp, kn), 9.2) };
}
export const ASYM_KEYS = ['contact', 'flight', 'stepTime', 'length'];
export function asymmetry(steps, { mode, minPerFoot, D } = {}) {
  if (mode === 'start') return null;
  return Object.fromEntries(ASYM_KEYS.map((k) => { const v = (f) => steps.filter(s => s.foot === f && s.m[k].value != null).map(s => s.m[k].value), a = v('A'), b = v('B'); if (Math.min(a.length, b.length) < minPerFoot) return [k, { est: none(), verdict: 'few' }]; const m = (x) => x.reduce((p, q) => p + q, 0) / x.length, d = (m(a) - m(b)) / ((m(a) + m(b)) / 2) * 100, sd = k === 'contact' ? 2.1 : 3.2; return [k, { est: est(d, sd, { maxRel: 1e9 }), verdict: Math.abs(d) > 2 * sd ? (d > 0 ? 'A' : 'B') : 'none' }]; }));
}
export const SANITY_RANGES = { contact: [0.07, 0.35], length: [0.4, 2.9], stepSpeed: [0, 12.5] };
export function sanityCheck(result) {
  const N = { contact: ['觸地時間', '秒', 3, '影片速度選錯、兩步被併成一步'], length: ['步長', '公尺', 2, '標記距離或位置填錯、漏步'], stepSpeed: ['速度', 'm/s', 1, '比例尺或影片速度'] };
  return result.steps.flatMap(s => Object.entries(SANITY_RANGES).filter(([k, [a, b]]) => s.m[k].show && (s.m[k].value < a || s.m[k].value > b)).map(([k]) => ({ id: k + '_range', metric: k, step: s.index, text: `第 ${s.index} 步的${N[k][0]}是 ${s.m[k].value.toFixed(N[k][2])} ${N[k][1]}，超出一般短跑會出現的範圍。多半是${N[k][3]}，請檢查。` })));
}

// ---------- fv ----------
export const FV_KEYS = ['F0', 'V0', 'Pmax', 'Sfv', 'RFmax', 'DRF'];
export function fitMonoExp(ts, xs, { delay } = {}) {
  let best = null;
  for (let tau = 0.5; tau < 2.5; tau += 0.002) { const g = ts.map(t => t + tau * Math.exp(-t / tau) - tau), v = g.reduce((s, x, i) => s + x * xs[i], 0) / g.reduce((s, x) => s + x * x, 0), rms = Math.sqrt(g.reduce((s, x, i) => s + (v * x - xs[i]) ** 2, 0) / g.length); if (!best || rms < best.rms) best = { vmax: v, tau, d: 0, rms }; }
  return best;
}
export function fvProfile(fit, { massKg, heightM, tempC, pressTorr } = {}) { return null; }
export function fvFromSplits(splits, { massKg, heightM, tempC, pressTorr, startSd } = {}) {
  const na = (reason) => ({ ok: false, reason, ...Object.fromEntries(FV_KEYS.map(k => [k, none(reason)])) });
  if (splits[splits.length - 1].m < 25) return na('最後一個分段要在 25 公尺以後');
  const f = fitMonoExp(splits.map(s => s.t), splits.map(s => s.m)), F0 = f.vmax / f.tau, V0 = f.vmax * 1.04, P = F0 * V0 / 4;
  return { ok: true, reason: '', F0: est(F0, F0 * 0.05, { formula: 'v_max ÷ τ' }), V0: est(V0, V0 * 0.025, {}), Pmax: est(P, P * 0.04, { formula: 'F0 × V0 ÷ 4' }), Sfv: est(-F0 / V0, F0 / V0 * 0.07, {}), RFmax: est(0.44, 0.02, {}), DRF: est(-0.071, 0.006, {}) };
}

// ---------- 給 Node 端（Playwright）用 ----------
/** 把還是【樁檔】的模組換成替身。回傳換了哪些檔的名單（請求到了才會加進去）。 */
export async function routeStubs(ctx) {
  const used = new Set();
  await ctx.route('**/js/sports/sprint/*.js', async (route) => {
    const f = new URL(route.request().url()).pathname.split('/').pop();
    if (!STAND_INS[f]) return route.fallback();
    const res = await route.fetch(), text = await res.text();
    if (!text.includes('【樁檔】')) return route.fulfill({ response: res, body: text });
    used.add(f);
    return route.fulfill({ response: res, body: `export { ${STAND_INS[f].join(', ')} } from '../../../tools/e2e_sprint_v2_data.mjs';\n` });
  });
  return used;
}
