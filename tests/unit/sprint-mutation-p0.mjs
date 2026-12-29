// 短跑 v2 的「故意改壞」清單：P0（gates.js、session-v2.js、session.js 的兩個新選項）。由 sprint-mutation.test.mjs 執行。
import assert from 'node:assert/strict';
import { synthSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { est } from '../../js/sports/shared/estimate.js';

// 規格第 6 節的等級欄（≥ 200｜100–199｜50–99｜24–49）：量、估、均、隱
const L = { 量: 'measure', 估: 'estimate', 均: 'mean', 隱: 'hidden' };
export const SPEC6 = {
  contact: '量估均隱', flight: '量估均隱', stepTime: '量量估均', freq: '量量估均', duty: '估估隱隱', fcRatio: '估估隱隱', asymTime: '估估隱隱', asymLength: '估估估估',
  startClear: '估估隱隱', length: '估估估估', stepSpeed: '估估估均', tdDist: '估估隱隱', comSpeed: '估估估隱', splitSeg: '估估估估', splitStart: '估估估隱',
  flyTime: '估估估估', flySpeed: '估估估估', tdTime: '估估估估', toTime: '估估估估', angTrunk: '估估估隱', angShank: '估估隱隱', angThigh: '估估隱隱', angKnee: '估估隱隱', angHip: '估估隱隱', angAnkle: '隱隱隱隱',
  heightScale: '估估估估', fvSplits: '估估估估', fvVideo: '隱隱隱隱',
};
/** 上線分級看得到的（gates.js 的 GATES）：還沒有任何真實影片的證據，所以一項都沒有（SPEC_V2 5.3）。 */
export const RELEASED = [];
/** 全段平均在上線分級看自己的鍵。 */
export const MEAN = { contact: 'contactMean', flight: 'flightMean', stepTime: 'stepTimeMean', freq: 'freqMean', length: 'lengthMean', stepSpeed: 'stepSpeedMean' };
export const GATE_KEYS = [...Object.keys(SPEC6), ...Object.values(MEAN)];
/** 把上線分級的一項暫時打開（檢查打開之後的行為）。 */
const openGate = (copy, ...keys) => ({ 'gates.js': keys.reduce((s, k) => s.replace(`\n    ${k}: 'hidden'`, `\n    ${k}: 'estimate'`), copy.read('gates.js')) });
/** 什麼都夠的 ctx。 */
export const okCtx = (key, o = {}) => ({ tier: 'full', fps: 240, mode: ['startClear', 'splitStart'].includes(key) ? 'start' : 'flyzone', n: 6, nPerFoot: 4, durSec: 1, scaleKind: 'markers', scaleRel: 0.02, point: 'mid', feetOk: true, ...o });

// 假的模組：每一項都有好看的數字，用來檢查 session-v2 的遮蔽（樁檔全部是 hidden，看不出遮蔽有沒有作用）
const E = "import { est } from '../shared/estimate.js';\nconst e = (v, s) => est(v, s, { inputs: { v } });\n";
const obj = (keys, v, s) => `Object.fromEntries(${JSON.stringify(keys)}.map(k => [k, e(${v}, ${s})]))`;
export const FAKES = {
  'uncert.js': 'export const UNCERT_DEFAULTS = {}; const i = (c) => c.map(() => ({ value: 0, sd: 0.01 })); export const eventInputs = (c) => ({ td: i(c), to: i(c), bTD: { value: 0, sd: 0.01 }, bTO: { value: 0, sd: 0.01 } }), eventEdge = () => null, startEdges = () => ({ rear: null, front: null }), footSigma = () => 1.5, keypointSigma = () => 2;',
  'stride.js': `${E}export const NO_OFF_TEXT = 'x'; const K = ['contact','flight','stepTime','freq','length','stepSpeed','tdDist','duty','fcRatio'];
export const strideMetrics = (c, o) => c.map((x, i) => ({ ...Object.fromEntries(K.map(k => [k, e(0.777, 0.01)])), tdDist: o.bodyX ? e(0, 0.05) : e(null, null) }));
export const strideSummary = () => ${obj(['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'meanSpeed', 'lastSpeed'], 0.777, 0.01)};
export const startMetrics = () => ${obj(['tFirstMove', 'tRearOff', 'tFrontOff', 'clearanceSec', 'vAtClear', 'trunkAtClear', 'firstStepM', 'lineToFirstM'], 0.777, 0.01)};`,
  'angles.js': `${E}export const ANGLE_KEYS = ['trunk','thigh','shank','knee','hip'];\nexport const anglesAt = (f, tr, t, o) => ({ ...${obj(['trunk', 'thigh', 'shank', 'hip'], 0, 4)}, knee: e(150, 9) });`,
  'asym.js': `${E}export const asymmetry = (s, o) => Object.fromEntries(['contact','flight','stepTime','length'].map(k => [k, { est: e(0.777, 3), verdict: 'A' }]));`,
  'sanity.js': "export const SANITY_RANGES = {}; export const sanityCheck = (r) => [{ id: 'fake', metric: 'contact', step: 2, text: JSON.stringify(r.steps[1].m.contact.value) }];",
  'com.js': `export const SEGMENTS = [];
export const comSeries = (f) => ({ t: f.map(x => x.t), x: f.map(x => x.lm[23][0]), y: f.map(x => x.lm[23][1]), source: 'com', filledPct: 0 });
export const comSpeed = (c, cal) => ({ xM: c.x.map(x => cal.toM(x, 0)), v: c.t.map(() => 0.777), vErr: c.t.map(() => 0.01), sdM: 0.03 });`,
  'modes.js': 'export const MODES = { start: {}, flyzone: {}, pass: {} }; export const modeRefusal = () => null;',
  'zones.js': `${E}export const crossings = (c, cal, m) => m.map(p => ({ m: p.m, t: 0.777, sdX: 0.01, v: 9 }));
export const splits = (c) => c.map(x => ({ m: x.m, fromStart: e(0.777, 0.01), segment: e(0.777, 0.01) }));
export const flyZone = (c) => ({ lengthM: 10, time: e(0.777, 0.01), speed: e(0.777, 0.01), vEntry: e(0.777, 0.01), vExit: e(0.777, 0.01), accelerating: true });`,
};
/** 假的 calib：v1 的地面加上指定的誤差、種類。 */
export const fakeCalib = (kind, rel, extra = '') => `import { buildGround } from './ground.js';
export const fitGroundLine = () => null;
export function buildCalib(o) { const G = buildGround(o.markers, o.width);
  return { kind: '${kind}', ok: true, toM: (x) => G.toMeters(x), toMeters: G.toMeters, groundY: G.groundY, span: G.span, scaleRel: () => ${rel}, parts: { marker: ${rel}, plane: null, persp: null, height: null }, yawDeg: 0, D: null, warnings: [], noLength: null, v1Ground: G${extra} }; }`;

const cache = {};
const data = (o) => (cache[JSON.stringify(o)] ??= synthSprint(o));
/** 走訪結果裡所有的 est：[路徑, est]。 */
export function ests(v, p = '', out = []) {
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    if ('level' in v && 'show' in v && 'missing' in v) out.push([p, v]);
    else for (const k of Object.keys(v)) if (k !== 'base') ests(v[k], `${p}.${k}`, out);
  }
  return out;
}
/** 走訪結果裡所有的鍵與值（含 base）。 */
export function walk(v, fn, p = '', seen = new Set()) {
  if (!v || typeof v !== 'object' || seen.has(v)) return;
  seen.add(v);
  for (const k of Object.keys(v)) { fn(k, v[k], `${p}.${k}`); walk(v[k], fn, `${p}.${k}`, seen); }
}
const LEAK = ['internal', 'det', 'tracks', 'per', 'hraw', 'v1Ground', 'footSd', 'edge', 'sdM', 'groundShift'];
async function runFake(copy, o, a = {}, files = {}) {
  const c = copy.variant({ ...FAKES, 'calib.js': fakeCalib('markers', 0.02), ...files });
  const { analyzeSprintV2 } = await c.load('session-v2.js');
  const d = data(o);
  return analyzeSprintV2(d.frames, { mode: o.mode, markers: d.markers, width: d.width, heightM: STATURE_M, ...a });
}
const show = (r, on, off) => {
  const m = Object.fromEntries(ests(r));
  for (const p of on) assert.ok(m[p]?.show && m[p].value != null, `${p} 應該顯示：${JSON.stringify(m[p])}`);
  for (const p of off) assert.ok(m[p] && !m[p].show && m[p].value === null, `${p} 不應該有數字：${JSON.stringify(m[p])}`);
};
const noNumbers = (r) => { for (const [p, e] of ests(r)) if (!e.show) assert.ok(e.value === null && e.err === null && e.rel === null && !Object.keys(e.inputs).length, `${p} 不顯示但還留著數字`); };

export const CHECKS = [
  ['第 6 節的等級表：每一項、四級幀率、單步與平均', async (copy) => {
    const G = await copy.load('gates.js');
    assert.deepEqual(Object.keys(G.GATES_VALIDATED), Object.keys(SPEC6));
    for (const [key, row] of Object.entries(SPEC6)) [240, 120, 60, 30].forEach((fps, i) => {
      const cell = L[row[i]];
      assert.equal(G.levelFor(key, okCtx(key, { fps })), cell === 'mean' ? 'hidden' : cell, `${key} ${fps}`);
      assert.equal(G.levelFor(key, okCtx(key, { fps, scope: 'mean' })), cell === 'mean' ? 'estimate' : cell, `${key} ${fps} 平均`);
    });
  }],
  ['上線分級：沒有真實影片的證據，每一項都是隱藏；打開的那一項帶 C12；單步與平均各看各的鍵', async (copy) => {
    const G = await copy.load('gates.js');
    assert.deepEqual(G.GATES.mediapipe, Object.fromEntries(GATE_KEYS.map(k => [k, 'hidden']))); assert.deepEqual(G.MEAN_KEY, MEAN); assert.equal(G.anyOpen(), false);
    for (const key of Object.keys(SPEC6)) {
      assert.equal(G.levelFor(key, okCtx(key, { tier: undefined })), 'hidden', key); assert.equal(G.levelFor(key, okCtx(key, { tier: undefined, scope: 'mean' })), 'hidden', key);
      assert.equal(G.levelFor(key, okCtx(key, { tier: undefined, source: 'halpe26' })), 'hidden', key);
    }
    for (const k of ['沒有這一項', 'toString']) assert.equal(G.levelFor(k, okCtx(k)), 'hidden');
    const O = await copy.variant(openGate(copy, 'splitSeg', 'stepTime', 'freqMean')).load('gates.js'), lv = (k, scope) => O.levelFor(k, okCtx(k, { tier: undefined, scope }));
    assert.deepEqual([lv('stepTime'), lv('stepTime', 'mean'), lv('freq'), lv('freq', 'mean')], ['estimate', 'hidden', 'hidden', 'estimate']); assert.equal(O.anyOpen(), true); assert.equal(O.anyOpen('halpe26'), false);
    const e = O.gateEst('splitSeg', okCtx('splitSeg', { tier: undefined }), est(0.3, 0.01));
    assert.ok(e.show && e.note.includes('只用合成資料驗證過'));
  }],
  ['幀率邊界兩側（容許 0.5）', async (copy) => {
    const G = await copy.load('gates.js');
    for (const [fps, b] of [[240, 0], [200, 0], [199.5, 0], [199.4, 1], [119.88, 1], [100, 1], [99.5, 1], [99.4, 2], [59.94, 2], [49.5, 2], [49.4, 3], [23.976, 3], [23.5, 3], [23.4, null], [NaN, null], [undefined, null]]) assert.equal(G.fpsBand(fps), b, `${fps}`);
    assert.equal(G.levelFor('length', okCtx('length', { fps: 20 })), 'hidden');
    assert.equal(G.levelFor('fvSplits', { tier: 'full' }), 'estimate');
  }],
  ['比例尺：10 % 邊界、來源、缺誤差', async (copy) => {
    const G = await copy.load('gates.js');
    const lv = (key, o) => G.levelFor(key, okCtx(key, o));
    for (const key of ['length', 'stepSpeed', 'tdDist', 'comSpeed', 'asymLength', 'splitSeg', 'flyTime', 'flySpeed', 'splitStart']) {
      assert.equal(lv(key, { scaleRel: 0.10 }), 'estimate', key);
      for (const o of [{ scaleRel: 0.101 }, { scaleRel: NaN }, { scaleRel: undefined }, { scaleKind: 'none' }, { scaleKind: undefined }]) assert.equal(lv(key, o), 'hidden', `${key} ${JSON.stringify(o)}`);
      assert.equal(lv(key, { scaleKind: 'height', scaleRel: 0.08 }), ['splitSeg', 'splitStart', 'flyTime', 'flySpeed'].includes(key) ? 'hidden' : 'estimate', `${key} 身高`);
    }
    // 步長將來在上線分級打開之後，身高換算仍然要另外的證據
    const text = copy.read('gates.js'), O = await copy.variant({ 'gates.js': text.replace("\n    length: 'hidden'", "\n    length: 'estimate'") }).load('gates.js');
    assert.deepEqual(['markers', 'height'].map(scaleKind => O.levelFor('length', okCtx('length', { tier: undefined, scaleKind }))), ['estimate', 'hidden'], '身高換算在上線分級不給');
    assert.equal(lv('contact', { scaleKind: 'none', scaleRel: NaN }), 'measure');
  }],
  ['樣本數、模式、腳的可見度、觸地中點', async (copy) => {
    const G = await copy.load('gates.js');
    const lv = (key, o) => G.levelFor(key, okCtx(key, o));
    assert.deepEqual([3, 2, undefined].map(n => lv('freq', { scope: 'mean', n })), ['measure', 'hidden', 'hidden']);
    assert.deepEqual([3, 2, undefined].map(nPerFoot => lv('asymTime', { nPerFoot })), ['estimate', 'hidden', 'hidden']);
    assert.deepEqual([0.5, 0.49, undefined].map(durSec => lv('comSpeed', { durSec })), ['estimate', 'hidden', 'hidden']);
    for (const k of ['asymTime', 'asymLength']) assert.equal(lv(k, { mode: 'start' }), 'hidden');
    for (const k of ['splitStart', 'startClear']) assert.equal(lv(k, { mode: 'pass' }), 'hidden');
    for (const k of ['flyTime', 'flySpeed']) assert.equal(lv(k, { mode: 'pass' }), 'hidden');
    for (const k of ['contact', 'flight', 'duty', 'fcRatio', 'asymTime']) assert.equal(lv(k, { feetOk: false }), 'hidden', k);
    assert.deepEqual(['td', 'mid', 'to'].map(point => lv('angTrunk', { fps: 60, point })), ['hidden', 'estimate', 'hidden']);
    assert.equal(lv('angTrunk', { fps: 120, point: 'td' }), 'estimate');
  }],
  ['gateEst：絕對上限、30 % 上限、不顯示就沒有數字', async (copy) => {
    const G = await copy.load('gates.js');
    const g = (key, v, s, o) => G.gateEst(key, okCtx(key, o), est(v, s, { inputs: { v } }));
    for (const [key, cap] of [['tdTime', 0.06], ['toTime', 0.06], ['tdDist', 0.08], ['angShank', 8], ['angKnee', 8], ['asymTime', 5]]) {
      for (const v of [0, cap / 4]) { const e = g(key, v, cap); assert.ok(e.show && e.value === v && e.err === cap && !e.reason, `${key} ${v} ± ${cap}`); }
      const e = g(key, 1, cap * 1.01); assert.ok(!e.show && e.reason && e.value === null && e.err === null && !Object.keys(e.inputs).length);
    }
    assert.ok(g('length', 2, 0.6).show); assert.ok(!g('length', 2, 0.61).show && g('length', 2, 0.61).value === null);
    const h = g('contact', 0.1, 0.01, { fps: 30 }); assert.ok(h.level === 'hidden' && h.value === null && h.reason);
    const m = g('contact', 0.1, 0.01); assert.ok(m.level === 'measure' && m.err === 0.01, '量測仍附 ±');
    const miss = G.gateEst('tdDist', okCtx('tdDist'), est(null, null, { missing: ['身高'] })); assert.ok(!miss.show && /身高/.test(miss.reason));
    assert.equal(G.gateEst('length', okCtx('length'), null).level, 'hidden');
  }],
  ['session-v2 的遮蔽：測試入口、途中跑', async (copy) => {
    const r = await runFake(copy, { mode: 'fly', fps: 240, steps: 7 }, { tier: 'full', mode: 'pass' });
    assert.ok(r.ok && r.steps.length === 7 && r.summary.nSteps === 6);
    show(r, ['.steps.0.m.contact', '.steps.0.m.tdDist', '.steps.0.angles.td.trunk', '.steps.0.angles.to.hip', '.asym.contact.est', '.asym.length.est', '.splits.0.segment', '.summary.freq', '.summary.meanSpeed'], ['.steps.0.angles.mid.knee', '.splits.0.fromStart']);
    assert.equal(r.steps[0].m.contact.level, 'measure'); assert.equal(r.asym.contact.verdict, 'A'); assert.ok(r.com.v.length && r.com.level === 'estimate');
    assert.deepEqual(r.steps.map(s => s.foot).join(''), 'ABABABA'); assert.equal(r.fly, null); assert.equal(r.start, null);
    assert.ok(r.steps[1].flags.includes('fake') && !r.steps[0].flags.includes('fake')); assert.equal(r.sanity[0].text, '0.777');
    noNumbers(r);
  }],
  ['session-v2 的遮蔽：上線分級', async (copy) => {
    const o = { mode: 'fly', fps: 240, steps: 7 }, r = await runFake(copy, o, { mode: 'flyzone' });
    for (const [p, e] of ests(r)) assert.equal(e.show, false, p);
    noNumbers(r);
    // 打開一項：只有那一項有數字
    const one = await runFake(copy, o, { mode: 'flyzone' }, openGate(copy, 'splitSeg')); for (const [p, e] of ests(one)) assert.equal(e.show, /^\.splits\.\d+\.segment$/.test(p), p); noNumbers(one);
    // 著地與離地的時刻各有自己的鍵：只打開著地（和觸地時間）時，離地還是沒有數字（第二輪審查第 3 項）
    const td = await runFake(copy, o, { mode: 'flyzone' }, openGate(copy, 'tdTime', 'contact')); assert.ok(td.steps.every(s => s.td.show && s.m.contact.show && !s.to.show && s.to.value === null));
    const to = await runFake(copy, o, { mode: 'flyzone' }, openGate(copy, 'toTime', 'contact')); assert.ok(to.steps.every(s => !s.td.show && s.to.show));
    assert.ok(r.steps.every(s => s.tOff === null) && r.com.v === null && r.com.xM === null && r.com.vErr === null);
    assert.ok(r.asym.contact.verdict === null && r.fly.accelerating === null && r.sanity[0].text === 'null');
  }],
  ['session-v2 的遮蔽：幀率、起跑模式、飛行區', async (copy) => {
    const a = await runFake(copy, { mode: 'fly', fps: 60, steps: 7 }, { tier: 'full', mode: 'flyzone' });
    show(a, ['.summary.contact', '.steps.0.angles.mid.trunk', '.fly.time', '.fly.vExit'], ['.steps.0.m.contact', '.steps.0.angles.td.trunk', '.asym.contact.est']);
    assert.ok(a.steps.every(s => s.tOff === null) && a.fly.accelerating === true && a.asym.contact.verdict === null);
    const s = await runFake(copy, { mode: 'start', fps: 240 }, { tier: 'full' });
    show(s, ['.start.clearanceSec', '.start.trunkAtClear', '.start.vAtClear', '.splits.1.fromStart'], []);
    assert.equal(s.asym, null); assert.equal(s.fly, null); noNumbers(s);
  }],
  ['session-v2 的比例尺：> 10 %、身高換算、不給長度、鏡頭移動', async (copy) => {
    const o = { mode: 'fly', fps: 240, steps: 7 };
    const long = (r) => { const m = Object.fromEntries(ests(r)); return [m['.steps.0.m.length'].show, r.base.steps[0].lengthM != null, r.quality.lengthOk]; };
    assert.deepEqual(long(await runFake(copy, o, { tier: 'full' }, { 'calib.js': fakeCalib('markers', 0.2) })), [false, true, true]);
    assert.deepEqual(long(await runFake(copy, o, { tier: 'full' }, { 'calib.js': fakeCalib('height', 0.08) })), [true, true, true]);
    const h = await runFake(copy, o, {}, { 'calib.js': fakeCalib('height', 0.08) });
    assert.deepEqual(long(h), [false, false, false]); assert.equal(h.calib.noLength.id, 'height_hidden');
    const n = await runFake(copy, o, { tier: 'full' }, { 'calib.js': fakeCalib('markers', 0.02, ", noLength: { id: 'wide', text: 'x' }") });
    assert.deepEqual(long(n), [false, false, false]); assert.deepEqual([n.com.v, n.splits], [null, []]);
    const cam = await runFake(copy, o, { tier: 'full', cam: { known: true, moving: true } });
    assert.deepEqual(long(cam), [false, false, false]);
    // 逐步的比例尺誤差取這一步兩端比較大的
    const x = await runFake(copy, o, { tier: 'full' }, { 'calib.js': fakeCalib('markers', 0.02, ', scaleRel: (x) => (x > 640 ? 0.2 : 0.02)') });
    const on = x.steps.map(s => s.m.length.show), xs = x.base.contacts.map(c => c.xPx > 640);
    assert.deepEqual(on, xs.map((far, i) => !far && !xs[i + 1])); assert.ok(on.includes(true) && on.includes(false));
  }],
  ['內部資料不外流；找到觸地後帶 det 重新校正；模式代碼', async (copy) => {
    for (const a of [{ tier: 'full' }, {}, { tier: 'full', mode: 'start' }]) walk(await runFake(copy, { mode: 'fly', fps: 240, steps: 7 }, a), (k, v, p) => assert.ok(!LEAK.includes(k), `內部資料 ${p}`));
    const r = await runFake(copy, { mode: 'fly', fps: 240, steps: 7 }, { tier: 'full' }, { 'calib.js': fakeCalib('markers', 0.02, ', yawDeg: o.det ? o.det.contacts.length + (o.det.tracks.length === 2 ? 100 : 0) : -1') });
    assert.equal(r.calib.yawDeg, 107); assert.equal(r.mode, 'pass');
    const { modeOf } = await copy.load('session-v2.js');
    assert.deepEqual([undefined, 'start', 'fly', 'pass', 'flyzone'].map(modeOf), ['start', 'start', 'pass', 'pass', 'flyzone']);
    assert.throws(() => modeOf('jump')); assert.throws(() => modeOf('toString'));
  }],
  ['手動新增與挪動的著地：沒有標離地就沒有觸地時間；手動的時刻 ± 比較大', async (copy) => {
    const { analyzeSprintV2 } = await copy.load('session-v2.js'), d = data({ mode: 'fly', fps: 240, steps: 6 }), go = (edits, tier = 'full') => analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier, edits });
    const a = go({}), c = a.base.contacts[2], add = { tTouch: c.tTouch, tOff: c.tTouch + 0.12, xPx: c.xPx }, b = go({ remove: [3], add: [add] }), s = b.steps[2];
    assert.ok(s.added && s.tOff === null && !s.to.show); for (const k of ['contact', 'flight', 'duty', 'fcRatio']) assert.ok(s.m[k].value === null && /還沒有標離地/.test(s.m[k].reason), k); for (const p of ['mid', 'to']) assert.equal(s.angles[p].trunk.value, null);
    assert.ok(s.m.stepTime.show && s.m.stepTime.err > a.steps[2].m.stepTime.err && s.td.err > a.steps[2].td.err, '手動的 ± 不可以比程式找到的小');
    assert.ok(Math.abs(go({ remove: [3], add: [{ ...add, offSet: true }] }).steps[2].m.contact.value - 0.12) < 1e-9);
    const m = go({ shift: { 3: { dTouch: 1, dOff: 0 } } }); assert.ok(m.steps[2].td.err > a.steps[2].td.err && m.steps[2].to.err === a.steps[2].to.err && m.steps[1].td.err === a.steps[1].td.err);
  }],
  ['說明文字：影片速度選錯時，v1 算的步頻不出現在任何一段文字；上線分級的說明不提不給的數字', async (copy) => {
    const { analyzeSprintV2 } = await copy.load('session-v2.js'), d = data({ mode: 'fly', fps: 240, steps: 6 }), go = (k, a) => analyzeSprintV2(d.frames.map(f => ({ ...f, t: f.t * k })), { mode: 'pass', markers: d.markers, width: d.width, ...a });
    for (const tier of ['full', undefined]) {
      const r = go(4, { tier }), raw = r.base.summary.freqMean.toFixed(1); let n = 0;
      walk(r, (k, v, p) => { if (typeof v === 'string') { n++; assert.ok(!v.includes(raw), `${tier} ${p}：${v}`); } }); assert.ok(n > 50 && r.base.quality.problems.some(p => p.id === 'freq'), '有檢查到 v1 的那一則');
      assert.equal(r.quality.problems.filter(p => p.id === 'freq').length + r.sanity.filter(x => x.metric === 'freq').length, 1, '同一件事只說一次');
    }
    for (const a of [{}, { markers: null }, { markers: [d.markers[0], d.markers[2]] }, { cam: { known: true, moving: true } }]) for (const f of [d, data({ mode: 'fly', fps: 30, steps: 6 })]) {
      const r = analyzeSprintV2(f.frames, { mode: 'pass', markers: f.markers, width: f.width, ...a }); assert.ok(r.ok);
      for (const p of [...r.quality.problems, ...r.calib.warnings, ...(r.calib.noLength ? [r.calib.noLength] : [])]) assert.ok(!/步長|步頻|信心|只有時間|只給|分段/.test(p.text), p.text);
    }
  }],
  ['v1 的兩個新選項', async (copy) => {
    const { analyzeSprint } = await copy.load('session.js'), { buildGround } = await copy.load('ground.js');
    const d = data({ mode: 'fly', fps: 120 }), a = { markers: d.markers, width: d.width, mode: 'fly' };
    const plain = analyzeSprint(d.frames, a), G = buildGround(d.markers, d.width);
    assert.ok(!('internal' in plain) && plain.det === null);
    const k = analyzeSprint(d.frames, { ...a, keepDet: true });
    assert.ok(k.internal.det.tracks.length === 2 && k.internal.contacts.every(c => Number.isFinite(c.tOff)) && k.contacts.every(c => c.tOff === null));
    delete k.internal; assert.equal(JSON.stringify(k), JSON.stringify(plain), 'keepDet 只多一個欄位');
    const g = analyzeSprint(d.frames, { ...a, markers: d.markers.map(m => ({ ...m, m: m.m * 3 })), ground: G });
    assert.deepEqual(g.steps, plain.steps, '給了 ground 就不用標記重算');
    let asked = 0;
    const no = analyzeSprint(d.frames, { ...a, markers: null, ground: { ok: false, groundY: (x) => { asked++; return G.groundY(x); } } });
    assert.ok(asked > 0 && no.contacts.length === plain.contacts.length && no.steps.every(s => s.lengthM === null));
  }],
];

const S = 'session-v2.js', GT = 'gates.js';
const one = (file, name, ...pairs) => ({ file, name, pairs });
export const MUTANTS = [
  // 每一個閘門鍵：第 6 節的那一列往右挪一級；上線分級沒有證據就打開
  ...Object.keys(SPEC6).map(k => one(GT, `${k} 的幀率分級挪一級`, [`\n  ${k}: { fps: [`, `\n  ${k}: { fps: ['${SPEC6[k][0] === '量' ? 'estimate' : 'measure'}', `])),
  ...GATE_KEYS.map(k => one(GT, `${k} 沒有證據就打開`, [`\n    ${k}: 'hidden'`, `\n    ${k}: 'estimate'`])),
  one(GT, '平均沿用單步的閘門', ['mean ? own(MEAN_KEY, key) ?? key : key', 'key']),
  one(GT, '幀率門檻的 ≥ 改成 >', ['fps >= b - FPS_TOL - 1e-9', 'fps > b - FPS_TOL']),
  one(GT, '119.88 不算 120 那一類的容許拿掉', ['FPS_TOL = 0.5', 'FPS_TOL = 0']),
  one(GT, 'levelFor 取最寬鬆', ['if (RANK[l[0]] > RANK[out[0]]) out = l;', 'if (RANK[l[0]] < RANK[out[0]]) out = l;']),
  one(GT, '比例尺 10 % 的界線改成 ≥', ['ctx.scaleRel > SCALE_MAX)', 'ctx.scaleRel >= SCALE_MAX)']),
  one(GT, '沒有比例尺誤差也放行', ['else if (!(ctx.scaleRel >= 0)) lim', 'else if (false) lim']),
  one(GT, '身高換算不另外看證據', ["if (kind === 'height') { const h", "if (false) { const h"]),
  one(GT, '平均只要 2 步', ['MIN_MEAN = 3', 'MIN_MEAN = 2']),
  one(GT, '兩腳差每隻腳只要 2 次', ['MIN_PER_FOOT = 3', 'MIN_PER_FOOT = 2']),
  one(GT, '速度曲線不看長度', ['MIN_COM_SEC = 0.5', 'MIN_COM_SEC = 0.4']),
  one(GT, 'start 模式照樣給兩腳差', ["asymLength: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'scale', perFoot: true, modes: ['flyzone', 'pass']", "asymLength: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'scale', perFoot: true, modes: ['start', 'flyzone', 'pass']"]),
  one(GT, '著地距離的上限放寬', ['tdDist: 0.08', 'tdDist: 0.12']),
  one(GT, '絕對上限改回 30 %', ['...(cap ? { maxRel: Number.MAX_VALUE } : {})', ''], ['if (cap && !out', 'if (false && !out']),
  one(GT, '估不準的數字留在結果裡', ['if (!out.show) { out.value = null; out.err = null; out.rel = null; out.inputs = {}; }', '']),
  one(GT, '隱藏的數字留在結果裡', ["if (g.level === 'hidden') return hiddenEst(g.reason);", "if (g.level === 'hidden') return est(e.value, e.err, { level: 'hidden', hiddenReason: g.reason });"]),
  one(S, '逐步的數字沒有遮蔽', ['[k, gate(k, e, here)]', '[k, e]']),
  one(S, '角度沒有遮蔽', ['gate(ANGLE_GATE[k], a[k], { point })', 'a[k]']),
  one(S, '離地時刻用著地時刻的閘門', ["when('toTime', c.tOff", "when('tdTime', c.tOff"]),
  one(S, '離地時刻照樣留著', ['tOff: noOff ? null : c.tOff', 'tOff: c.tOff']),
  one(S, '手動新增的著地用佔位的離地時刻算觸地時間', ['noOff: !a?.offSet', 'noOff: false']),
  one(S, '手動定的時刻當成程式找到的', ['manual: { td: true, to: true }, noOff', 'noOff'], ['return s ? { manual: { td: !!s.dTouch, to: !!s.dOff } } : {};', 'return {};']),
  one(S, '說明文字裡的步頻留著', ["problems: base.quality.problems.map(p => (p.id === 'freq' ? problemText(p, full) : p))", 'problems: base.quality.problems']),
  one(S, 'v1 的說明原樣放進結果', ['{ ...q, problems: problemTexts(q.problems, full) }', 'q']),
  one('texts.js', '步頻的說明照抄 v1', ["if (p.id === 'freq') return { ...p, text: FREQ };", '']),
  one(S, '質心速度沒有遮蔽', ['v: comShown ? sp.v : null', 'v: sp ? sp.v : null']),
  one(S, '兩腳差的結論沒有遮蔽', ["e.show || a.verdict === 'few' ? a.verdict : null", 'a.verdict']),
  one(S, '起跑的數字沒有遮蔽', ["[k, gate(START_GATE[k], e, { ...comCtx, point: 'to' })]", "[k, gate(START_GATE[k], e, { point: 'mid' })]"]),
  one(S, 'start 模式照樣算兩腳差', ["const rawAsym = mode === 'start' ? null : ", 'const rawAsym = ']),
  one(S, '區內還在加速的判斷沒有遮蔽', ['vEntry.show && vExit.show ? fz.accelerating : null', 'fz.accelerating']),
  one(S, '內部資料留在 base', ['const { internal = null, det: _det, ...base0 } = v1 || {};', 'const { internal = null, ...base0 } = v1 || {};']),
  one(S, 'keepDet 的 internal 留在 base', ['const base = v1 ? base0 : null;', 'const base = v1 ? { ...base0, internal } : null;']),
  one(S, 'v1Ground 沒有拿掉', ['const publicCalib = ({ v1Ground, ...c }) =>', 'const publicCalib = (c) =>']),
  one(S, '找到觸地之後沒有重新校正', ['calib = calibrate({ ...v1.internal.det, contacts: v1.internal.contacts });', '']),
  one(S, '不給長度時 v1 那一份照給', ['ground = { warnings: c.warnings, ...ground, ok: false,', 'ground = { warnings: c.warnings, ...ground,']),
  one(S, '身高換算沒有證據時 v1 那一份照給', ["return h?.level === 'hidden' && !c.noLength ?", 'return false ?']),
  one(S, '合理性檢查拿到還沒遮蔽的數字', ['result.sanity = sanityCheck(result, {', 'result.sanity = sanityCheck({ ...result, steps: rawSteps }, {']),
  one(S, '比例尺誤差只看這一步的起點', ['relAt(c.xPx, next?.xPx)', 'relAt(c.xPx)']),
  one('session.js', '給了 ground 照樣用標記重算', ['ground = opts.ground || buildGround(opts.markers, opts.width ?? 1280);', 'ground = opts.markers ? buildGround(opts.markers, opts.width ?? 1280) : opts.ground;']),
  one('session.js', 'internal 一律回傳', ['const internal = opts.keepDet ? {', 'const internal = true ? {']),
];
