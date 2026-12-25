// 伏地挺身（規格 5.4、8.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthPushup } from '../../js/sports/fitness/synth.js';
import { analyzePushup, createPushupCounter, sagOf } from '../../js/sports/fitness/pushup.js';
import { reasonsOf, hide } from './fitness-helpers.mjs';

const run = (s, o = {}) => analyzePushup(s.frames, { width: s.width, height: s.height, ...o });
const reps = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => f(i));

for (const fps of [30, 60]) {
  test(`pushup：10 下全部有效（${fps} fps）`, () => {
    const r = run(synthPushup({ fps }));
    assert.equal(r.headline.value, 10);
    assert.equal(r.headline.attempts, 10);
    assert.deepEqual(reasonsOf(r), Array(10).fill('V'));
    assert.equal(r.conf, 'high');
    assert.ok(Math.abs(r.summary.bottomMedian - 85) <= 4);
  });
}
test('pushup：3 下只到 110° → 不夠低', () => {
  const r = run(synthPushup({ reps: reps(10, i => (i < 3 ? { bottom: 110 } : {})) }));
  assert.deepEqual(reasonsOf(r), ['shallow', 'shallow', 'shallow', ...Array(7).fill('V')]);
  assert.equal(r.headline.value, 7);
  assert.equal(r.headline.attempts, 10);
});
test('pushup：2 下沒撐直就開始下一次 → 沒撐直', () => {
  const r = run(synthPushup({ reps: reps(10, i => (i === 2 || i === 6 ? { top: 150 } : {})) }));
  const want = Array(10).fill('V'); want[2] = want[6] = 'no_lockout';
  assert.deepEqual(reasonsOf(r), want);
});
test('pushup：2 下塌腰、1 下翹臀', () => {
  const r = run(synthPushup({ reps: reps(10, i => (i === 1 || i === 8 ? { sag: 0.13 } : i === 4 ? { sag: -0.13 } : {})) }));
  const want = Array(10).fill('V'); want[1] = want[8] = 'sag'; want[4] = 'pike';
  assert.deepEqual(reasonsOf(r), want);
});
test('pushup：60 秒計時：窗外的 3 下不算', () => {
  const r = run(synthPushup({ reps: reps(13, () => ({ hold: 4.5 })) }), { timed: true });
  assert.equal(r.reps.length, 13);
  assert.equal(r.reps.filter(x => x.inWindow).length, 10);
  assert.equal(r.headline.value, 10);
  assert.equal(r.timing.tStop - r.timing.tStart, 60);
  const untimed = run(synthPushup({ reps: reps(13, () => ({ hold: 4.5 })) }));
  assert.equal(untimed.headline.value, 13);
});
test('pushup：膝蓋著地式（身體線用肩–膝）', () => {
  const s = synthPushup({ knees: true, reps: reps(8, i => (i === 3 ? { sag: 0.14 } : {})) });
  const r = run(s, { knees: true });
  const want = Array(8).fill('V'); want[3] = 'sag';
  assert.deepEqual(reasonsOf(r), want);
});
test('pushup：手肘看不清楚 → 改用肩的高度計次、信心低', () => {
  const r = run(synthPushup({ elbowVis: 0.3, reps: reps(10, i => (i < 2 ? { bottom: 115 } : {})) }));
  assert.equal(r.mode, 'shoulder');
  assert.equal(r.conf, 'low');
  assert.equal(r.headline.attempts, 10);
  assert.deepEqual(reasonsOf(r), ['shallow', 'shallow', ...Array(8).fill('V')]);
});
test('pushup：拍攝角度偏離側面（> 40°）→ 不判定有效與否，只給嘗試次數', () => {
  // 把靠鏡頭側的關節往畫面外側拉開，模擬斜前方拍
  const s = synthPushup({});
  const frames = s.frames.map(f => ({ ...f, lm: f.lm.map((p, i) => ([12, 14, 16, 24, 26, 28].includes(i) ? [p[0] + 110, p[1], p[2], p[3]] : p)) }));
  const r = analyzePushup(frames, { width: s.width, height: s.height });
  assert.ok(r.headline.attemptsOnly);
  assert.equal(r.headline.value, 10);
  assert.ok(r.reps.every(x => x.valid === null));
});
test('pushup：其他數字：下降與推起時間、節奏、休息', () => {
  const r = run(synthPushup({ reps: reps(6, i => (i === 2 ? { hold: 3 } : {})) }));
  assert.equal(r.summary.rests, 1);
  assert.ok(r.reps[0].values.downSec > 0.4 && r.reps[0].values.downSec < 1.2);
  assert.ok(r.summary.tempo > 20 && r.summary.tempo < 60);
});
test('pushup：sagOf 的正負號：髖在線下方為正', () => {
  assert.ok(sagOf([0, 0], [50, 10], [100, 0]) > 0);
  assert.ok(sagOf([0, 0], [50, -10], [100, 0]) < 0);
  assert.ok(Math.abs(sagOf([0, 0], [50, 10], [100, 0]) - 0.1) < 1e-9);
});
test('pushup：逐格版本 result() 與離線相同；即時事件的有效次數與離線一致', () => {
  const s = synthPushup({ reps: reps(10, i => (i === 2 ? { top: 150 } : i === 5 ? { bottom: 112 } : i === 7 ? { sag: 0.13 } : {})) });
  const c = createPushupCounter({});
  const ev = []; for (const f of s.frames) ev.push(...c.push(f));
  const off = run(s);
  assert.deepEqual(c.result({ width: s.width, height: s.height }), off);
  assert.equal(ev.length, 10);
  assert.equal(c.count, off.headline.value);
  assert.deepEqual(ev.map(e => (e.valid ? 'V' : e.reasons.join('+'))), reasonsOf(off));
});
test('pushup：門檻只影響對應的判定（最低點門檻改成 80° → 只多出「不夠低」）', () => {
  const s = synthPushup({});
  const a = run(s), b = run(s, { d: { bottomMax: 80 } });
  assert.equal(b.headline.attempts, a.headline.attempts);
  assert.ok(b.reps.filter(r => !r.valid).every(r => r.reasons.join() === 'shallow'));
  assert.ok(b.headline.value < a.headline.value);
});
test('pushup：靠鏡頭側肩肘腕被擋住一段時間但 ≥ 70% 可見 → 照常', () => {
  const s = synthPushup({});
  const r = analyzePushup(hide(s.frames, [11, 13, 15], 0.3, 2, 4), { width: s.width, height: s.height });
  assert.equal(r.mode, 'elbow');
});
