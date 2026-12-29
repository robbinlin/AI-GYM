// 短跑 v2 第二輪審查的修正（docs/sprint/SPEC_V2.md 實作紀錄「第二輪審查的修正」）：兩隻腳著地方式不同時的 ±、上線分級的拒絕說明、審查時存活的突變。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { analyzeSprint } from '../../js/sports/sprint/session.js';
import { eventInputs, feetGap } from '../../js/sports/sprint/uncert.js';
import { strideMetrics } from '../../js/sports/sprint/stride.js';
import { summaryTextV2, sprintCsvV2, actionsWhy, NOTES } from '../../js/sports/sprint/export.js';
import { problemText, refusalText } from '../../js/sports/sprint/texts.js';
import { cardSpec } from '../../js/app/sprint-card.js';
import { limits } from '../../js/app/sprint-result.js';
import { fvCompute } from '../../js/app/sprint-fv-ui.js';

const PASS = { mode: 'fly', fps: 240, steps: 6, seed: 21 };
const run = (o = {}, a = {}) => { const d = synthSprint({ ...PASS, ...o }); return { d, r: analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, heightM: STATURE_M, ...a }) }; };
/** 只有一次著地的影片：第一次著地之後就切掉。 */
const one = (a) => { const d = synthSprint(PASS), t = (d.truth.contacts[0].tOff + d.truth.contacts[1].tTouch) / 2; return analyzeSprintV2(d.frames.filter(f => f.t < t), { mode: 'pass', markers: d.markers, width: d.width, ...a }); };

test('sprint 第二輪 1：一隻腳的著地偏 −22 毫秒、另一隻 0 → 每一步的時間、步頻都在 2σ 內；兩腳一樣時 ± 小得多', () => {
  // 真的步 0.21 秒；程式看到的著地：偶數次提早 22 毫秒（著地減速 0 和 1 的差，TEST_REPORT 10.8）
  const mk = (bias) => Array.from({ length: 6 }, (_, i) => ({ index: i + 1, track: i % 2, tTouch: 0.21 * i - (i % 2 ? bias : 0), tOff: 0.21 * i + 0.1, xPx: 200 * i, notes: [], edge: { td: { tau: 0.011, se: 0.002, ground: 0.001 }, to: { tau: 0.011, se: 0.002, ground: 0.001 } } }));
  const go = (c) => strideMetrics(c, { fps: 240, calib: null }).slice(0, 5);
  for (const m of go(mk(0.022))) { assert.ok(Math.abs(m.stepTime.value - 0.21) > 0.02 && Math.abs(m.stepTime.value - 0.21) <= 2 * m.stepTime.err, `${m.stepTime.value} ± ${m.stepTime.err}`); assert.ok(Math.abs(m.freq.value - 1 / 0.21) <= 2 * m.freq.err); }
  assert.ok(go(mk(0))[1].stepTime.err < 0.006, String(go(mk(0))[1].stepTime.err));
  const c = mk(0.022), E = eventInputs(c, 240); assert.ok(Math.abs(feetGap(c, [0, 1, 2, 3, 4], E) - 0.022) < 0.001);
});

test('sprint 第二輪 5：上線分級的拒絕說明不提步長與步頻；測試入口與 v1 的原文不變', () => {
  const r = one(), f = one({ tier: 'full' }); assert.equal(r.refused.id, 'few_contacts'); assert.equal(f.refused.id, 'few_contacts');
  assert.match(r.refused.text, /^只找到 \d 次著地，次數太少。$/); assert.ok(!/步長|步頻|速度/.test(summaryTextV2(r)), summaryTextV2(r));
  assert.match(f.refused.text, /不夠算步長與步頻/); assert.match(r.base.refused.text, /不夠算步長與步頻/, 'v1 的結果不改');
  const d = synthSprint(PASS), v1 = analyzeSprint(d.frames.slice(0, 40), { mode: 'fly', markers: d.markers, width: d.width }); if (v1.refused?.id === 'few_contacts') assert.match(v1.refused.text, /不夠算步長與步頻/);
  const other = { id: 'too_small', text: '太小' }; assert.equal(refusalText(other, false), other); assert.equal(refusalText(null, false), null);
});
test('sprint 第二輪 5：按鈕下面的說明和按鈕的狀態一致', () => {
  const ok = { ok: true }, no = { ok: false };
  for (const bare of [true, false]) { const t = actionsWhy(no, { bare, card: false }); assert.match(t, /都不能用/); assert.ok(!/CSV/.test(t), t); }
  assert.match(actionsWhy(ok, { bare: true, card: false }), /CSV 只有/); assert.match(actionsWhy(ok, { bare: false, card: false }), /總結卡/); assert.equal(actionsWhy(ok, { bare: false, card: true }), '');
});

test('sprint 第二輪 7：上線分級的資料品質不說「觸地時間暫時不顯示」（整頁只說一次）', () => {
  for (const id of ['contact_hidden', 'fps_contact']) { assert.equal(problemText({ id, text: '觸地與騰空時間暫時不顯示' }, false), null, id); assert.ok(problemText({ id, text: 'x' }, true)); }
  for (const id of ['small', 'camera', 'feet', 'no_markers', 'ground_no_markers', 'fps_step']) { const t = problemText({ id, text: 'v1 的原文：步長信心為低' }, false).text; assert.ok(t && !/v1 的原文|步長|步頻|信心/.test(t), `${id}：${t}`); }
  const { r } = run(); assert.ok(r.base.quality.problems.some(p => p.id === 'contact_hidden'), 'v1 有這一則'); assert.ok(!r.quality.problems.some(p => /不顯示/.test(p.text)));
});
test('sprint 第二輪 7：離地時的軀幹角，軀幹轉得快時 ± 比較大（角速度 × 時刻誤差）', () => {
  const d = synthSprint({ mode: 'start', fps: 240, seed: 9 }), t0 = d.truth.start.tFrontOff, W = 300;           // 度／秒
  const go = (w) => {
    const frames = d.frames.map(f => { const a = w * Math.max(-0.05, Math.min(0.05, f.t - t0)) * Math.PI / 180, lm = f.lm.map(p => p.slice()), hx = (lm[23][0] + lm[24][0]) / 2, hy = (lm[23][1] + lm[24][1]) / 2; for (const k of [11, 12]) { const x = lm[k][0] - hx, y = lm[k][1] - hy; lm[k][0] = hx + x * Math.cos(a) - y * Math.sin(a); lm[k][1] = hy + x * Math.sin(a) + y * Math.cos(a); } return { ...f, lm }; });
    const r = analyzeSprintV2(frames, { mode: 'start', markers: d.markers, width: d.width, tier: 'full' }); assert.ok(r.ok && r.start.trunkAtClear.show, r.start?.trunkAtClear?.reason); return r.start;
  };
  const slow = go(0), fast = go(W); assert.ok(Math.abs(slow.tFrontOff.value - fast.tFrontOff.value) < 1e-9);
  // 時刻誤差至少有量化（半格）與 τ 的下限（約 8 毫秒）：多出來的那一份至少是 300°／秒 × 8 毫秒 ＝ 2.4°
  assert.ok(Math.sqrt(fast.trunkAtClear.err ** 2 - slow.trunkAtClear.err ** 2) > W * 0.008, `${slow.trunkAtClear.err} → ${fast.trunkAtClear.err}`);
});
test('sprint 第二輪 7：沒有數字時，複製摘要與 CSV 的檔頭都沒有 C1（「這些數字」）與 C12；有數字時都有', () => {
  const rel = run().r, full = run({}, { tier: 'full' }).r;
  for (const t of [summaryTextV2(rel), sprintCsvV2(rel)]) { assert.ok(!t.includes(NOTES.C1) && !t.includes(NOTES.C12), t.slice(0, 200)); assert.match(t, /沒有可以顯示的數字/); }
  for (const t of [summaryTextV2(full), sprintCsvV2(full)]) assert.ok(t.includes(NOTES.C1) && t.includes(NOTES.C12));
});
test('sprint 第二輪 7：總結卡的標題寫著「估計值 ± 誤差」', () => { assert.match(cardSpec(run({}, { tier: 'full' }).r).title, /（估計值 ± 誤差）$/); });

test('sprint 第二輪 小事 9、12：光柵距離超出範圍時說範圍；沒有數字的分級不要求放標記', () => {
  const inp = { clock: 'gate', setbackM: '3', massKg: '75', heightCm: '180', splits: [[10, 1.7], [20, 2.85], [30, 3.9]].map(([m, t]) => ({ m, t })) }, c = { tier: 'full', source: 'mediapipe' };
  for (const v of ['3', '-1']) assert.match(fvCompute({ ...inp, setbackM: v }, c).reason, /0–2 公尺之間/); assert.match(fvCompute({ ...inp, setbackM: '' }, c).reason, /^填.*第一道光柵的距離後顯示/); assert.ok(fvCompute({ ...inp, setbackM: '0.5' }, c).ests);
  assert.match(limits({ numbers: false })[2], /可以不放/); assert.match(limits({ numbers: true })[2], /最好放在/);
});
