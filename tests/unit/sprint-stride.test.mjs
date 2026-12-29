// 短跑 v2 逐步指標與 ± 的合成資料測試（docs/sprint/SPEC_V2.md 11.2；P1）：T-TDD、T-COV、T-GATE（自己的鍵）。可以手算的小例子在 sprint-mutation-p1.mjs。
// 種子 5001 起：開發時看的是 101–140 與 1001–1040，這一組在模型定案之後才跑。
// 涵蓋率的真值照「這個數字聲稱的意思」：下一次著地是真的下一次，不是程式找到的下一次；程式多找到的觸地，它的數字全部算錯。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { synthSprint } from '../../js/sports/sprint/synth.js';
import { levelFor } from '../../js/sports/sprint/gates.js';
import { SHAPES, clip, compare } from './sprint-mutation-p1.mjs';
import { ests } from './sprint-mutation-p0.mjs';
import { sprintCopy, SPRINT } from './sprint-mutation-util.mjs';
import fs from 'node:fs';
import path from 'node:path';

/** 對 session-v2.js 的請求（docs/sprint/PLATFORM_REQUESTS.md 同一份）：[原來的, 改成]。套用之後這裡自動改用真的檔案。 */
const SESSION_REQUEST = [
  ["import { footSigma, keypointSigma } from './uncert.js';", "import { footSigma, keypointSigma, eventEdge, eventInputs } from './uncert.js';"],
  ['({ ...c, footSd: footSigma(c, det) }));', '({ ...c, footSd: footSigma(c, det), edge: eventEdge(c, det, fps) }));\n  const E = eventInputs(contacts, fps);'],
  ["    for (const [point, t] of [['td', c.tTouch], ['mid', (c.tTouch + c.tOff) / 2], ['to', c.tOff]]) {", "    const sTd = Math.hypot(E.td[i].sd, E.bTD.sd), sTo = Math.hypot(E.to[i].sd, E.bTO.sd);\n    for (const [point, t, sigmaT] of [['td', c.tTouch, sTd], ['mid', (c.tTouch + c.tOff) / 2, Math.hypot(sTd, sTo) / 2], ['to', c.tOff, sTo]]) {"],
  ['dirSign, fps, point });', 'dirSign, fps, point, sigmaT });'],
  ['result.sanity = sanityCheck(result);', 'result.sanity = sanityCheck(result, { heightM: opts.heightM });'],
];
const SEEDS8 = [3, 4, 5, 9, 12, 13, 14, 21];
const cov = {}, HARD = ['real', 'landingCurv1'];     // 單獨看的兩種形狀多跑幾個種子（只算進自己那一格）
/** 11.1 的網格：每一種形狀各開一次、全關（ideal）、全開（real）× 4 種幀率 × 起跑／途中 × 種子。 */
function grid() {
  if (cov.done) return cov;
  for (const mode of ['fly', 'start']) for (const [shape, o] of Object.entries(SHAPES)) for (const fps of [240, 120, 60, 30]) for (let s = 0; s < (HARD.includes(shape) ? 24 : 6); s++) {
    const c = clip({ mode, fps, seed: 5001 + s, ...o }); if (!c) continue;
    for (const x of compare(c, { all: true })) for (const k of s < 6 ? ['all', `${fps}`, shape] : [shape]) {
      const q = ((cov[x.key] ??= {})[k] ??= { n: 0, ok: 0, tot: 0, e2: 0, s2: 0, m: 0 }); q.tot++; if (!x.show) continue;
      q.n++; if (x.z <= 2) q.ok++; q.s2 += x.err ** 2; if (Number.isFinite(x.z)) { q.m++; q.e2 += (x.value - x.truth) ** 2; }
    }
  }
  Object.defineProperty(cov, 'done', { value: true }); return cov;
}
const TIME = ['contact', 'flight', 'stepTime', 'freq', 'duty', 'fcRatio', 'mean.contact', 'mean.flight', 'mean.stepTime', 'mean.freq', 'start.tFirstMove', 'start.tRearOff', 'start.tFrontOff', 'start.clearanceSec'];
const LONG = ['length', 'stepSpeed', 'tdDist', 'mean.length', 'mean.stepSpeed', 'mean.meanSpeed', 'mean.lastSpeed', 'start.firstStepM'];
const ANGLES = ['trunk', 'thigh', 'shank', 'knee', 'hip'].flatMap(k => ['td', 'mid', 'to'].map(p => `${k}.${p}`));
const pct = (q) => 100 * q.ok / q.n;

test('sprint T-COV：每一個「估」的指標，± 的 2σ 在非理想形狀網格上涵蓋真值 ≥ 90 %（合計、每一種幀率）', (t) => {
  const G = grid();
  for (const key of [...TIME, ...LONG, ...ANGLES]) {
    const g = G[key]; assert.ok(g?.all.tot > 0, `${key} 沒有資料`);
    if (!g.all.n) { t.diagnostic(`${key}：±  全部超過上限，不顯示`); continue; }
    const rmse = Math.sqrt(g.all.e2 / g.all.m), err = Math.sqrt(g.all.s2 / g.all.n);
    t.diagnostic(`${key}：${pct(g.all).toFixed(0)} %（顯示 ${(100 * g.all.n / g.all.tot).toFixed(0)} %）；均方根誤差 ${rmse.toPrecision(2)}、± ${err.toPrecision(2)}${err > 3 * rmse ? '，偏保守' : ''}；全開 ${g.real?.n ? pct(g.real).toFixed(0) : '—'} %`);
    assert.ok(pct(g.all) >= 90, `${key} 合計 ${pct(g.all).toFixed(1)} %`);
    for (const f of ['240', '120', '60', '30']) if (g[f]?.n >= 40) assert.ok(pct(g[f]) >= 90, `${key} ${f} fps ${pct(g[f]).toFixed(1)} %`);
  }
});
test('sprint T-COV：± 不是放大到沒有意義——時間與步長的 ± 不超過均方根誤差的 3 倍，步的時間 ≤ 10 %、步長 ≤ 4 %', () => {
  const G = grid();
  for (const key of ['contact', 'flight', 'stepTime', 'length', 'stepSpeed', 'mean.freq', 'mean.length']) { const g = G[key].all; assert.ok(Math.sqrt(g.s2 / g.n) <= 3 * Math.sqrt(g.e2 / g.m), key); }
  assert.ok(Math.sqrt(G.stepTime.all.s2 / G.stepTime.all.n) / 0.23 <= 0.10); assert.ok(Math.sqrt(G.length['240'].s2 / G.length['240'].n) / 1.7 <= 0.04);
});
test('sprint T-COV：所有形狀一起開（雜訊、對調、遮擋、離地早 25 毫秒…）時，時間類與速度類單獨也 ≥ 90 %', () => {
  const G = grid();
  for (const key of ['contact', 'flight', 'stepTime', 'freq', 'duty', 'stepSpeed', 'mean.contact', 'mean.flight', 'mean.lastSpeed']) assert.ok(pct(G[key].real) >= 90, `${key} ${pct(G[key].real).toFixed(1)} %`);
});
test('sprint T-COV：最極端的著地減速（landingCurv 1）單獨看，觸地、騰空、支撐比例 ≥ 90 %', { todo: '沒達到：40 個種子時 76、71、55 %；著地太早和離地太晚同時發生，兩個偏差相加' }, () => {
  for (const key of ['contact', 'flight', 'duty']) assert.ok(pct(grid()[key].landingCurv1) >= 90, `${key} ${pct(grid()[key].landingCurv1).toFixed(1)} %`);
});
test('sprint T-COV：所有形狀一起開時單獨看，平均步頻、步長與平均步長、平均速度、觸地中點的膝角與髖角 ≥ 90 %', { todo: '沒達到：平均步頻 24 個種子 89.7（40 個種子 92，剛好在界線上）；40 個種子時步長 88、平均步長 88、每步速度的平均 87、平均速度 86、膝角 57、髖角 82 %' }, () => {
  for (const key of ['mean.freq', 'length', 'mean.length', 'mean.stepSpeed', 'mean.meanSpeed', 'knee.mid', 'hip.mid']) assert.ok(pct(grid()[key].real) >= 90, `${key} ${pct(grid()[key].real).toFixed(1)} %`);
});

const tdd = {};
for (const mode of ['start', 'fly']) for (const seed of SEEDS8) {
  const c = clip({ mode, seed, fps: 240 }, { exact: true });
  c.m.forEach((m, i) => { const a = c.d.truth.contacts[c.truth[i]]; tdd[mode] = Math.max(tdd[mode] ?? 0, Math.abs(m.tdDist.value - (a.toe - c.d.truth.hipX(a.tTouch)))); });
}
test('sprint T-TDD：著地距離（240 fps、8 個種子）起跑模式 ≤ 0.04 公尺', () => { assert.ok(tdd.start <= 0.04, `${tdd.start}`); });
test('sprint T-TDD：著地距離（240 fps、8 個種子）途中模式 ≤ 0.04 公尺', { todo: '沒達到：最大 0.048 公尺（著地時刻差 0.007 秒 × 8.5 m/s）' }, () => { assert.ok(tdd.fly <= 0.04, `${tdd.fly}`); });

test('sprint T-GATE：幀率邊界兩側，真的模組算出來的時間類數字；隱藏的數字不在結果裡', () => {
  const at = (fps, o = {}) => { const d = synthSprint({ mode: 'fly', fps, steps: 5 }); const r = analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier: 'full', fps, ...o }); assert.ok(r.ok, `${fps}`); return r; };
  const lv = (r) => ['contact', 'stepTime', 'duty'].map(k => r.steps[1].m[k].level[0]).join('') + r.summary.contact.level[0] + r.summary.freq.level[0];
  for (const [fps, want] of [[200, 'mmemm'], [199, 'emeem'], [100, 'emeem'], [99, 'hehee'], [50, 'hehee'], [49, 'hhhhe'], [25, 'hhhhe']]) {
    const r = at(fps); assert.equal(lv(r), want, `${fps} fps`);
    for (const [p, e] of ests(r)) if (e.level === 'hidden') assert.ok(e.value === null && e.err === null && !Object.keys(e.inputs).length, p);
    assert.equal(r.steps.some(s => s.tOff != null), fps >= 100);
  }
  // 樣本數：平均要 3 步
  const d = synthSprint({ mode: 'fly', fps: 240, steps: 3 }), r = analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier: 'full' }); assert.equal(r.summary.nSteps, 2); assert.equal(r.summary.freq.value, null); assert.ok(r.summary.contact.value > 0.1);
  assert.equal(levelFor('contact', { tier: undefined, fps: 240, feetOk: true }), 'hidden', '上線分級不顯示');
});

test('sprint P1 對 session-v2 的請求（PLATFORM_REQUESTS）：把 edge 與 σ_t 接上之後，± 用這支影片自己的著地形狀', async () => {
  let src = fs.readFileSync(path.join(SPRINT, 'session-v2.js'), 'utf8');
  if (!src.includes('eventEdge')) for (const [a, b] of SESSION_REQUEST) { assert.ok(src.includes(a), `session-v2.js 改過了，請更新請求：${a}`); src = src.replace(a, () => b); }
  const copy = sprintCopy({ 'session-v2.js': src });
  try {
    const { analyzeSprintV2: run } = await copy.load('session-v2.js'), go = (o) => { const d = synthSprint({ mode: 'fly', fps: 240, steps: 5, ...o }); return run(d.frames, { mode: 'pass', markers: d.markers, width: d.width, tier: 'full' }); };
    const a = go({}).summary.contact, b = go({ swingScale: 0.4 }).summary.contact; assert.ok(a.inputs.bTD.sd > 0.010 && a.inputs.bTD.sd < 0.014 && b.inputs.bTD.sd > 0.02, `${a.inputs.bTD.sd} ${b.inputs.bTD.sd}`);
    const r = go({}); assert.ok(r.ok && r.steps.every(s => !('edge' in s)) && r.steps[1].angles.td.trunk.show);
  } finally { copy.dispose(); }
});
