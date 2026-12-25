// 引體向上（規格 5.5、8.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthPullup } from '../../js/sports/fitness/synth.js';
import { analyzePullup, createPullupCounter, estimateBar } from '../../js/sports/fitness/pullup.js';
import { reasonsOf } from './fitness-helpers.mjs';

const run = (s, o = {}) => analyzePullup(s.frames, { width: s.width, height: s.height, ...o });
const reps = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => f(i));

for (const fps of [30, 60]) {
  test(`pullup：8 下全部有效（${fps} fps）、槓高估計正確`, () => {
    const s = synthPullup({ fps });
    const r = run(s);
    assert.equal(r.headline.value, 8);
    assert.equal(r.headline.attempts, 8);
    assert.deepEqual(reasonsOf(r), Array(8).fill('V'));
    assert.ok(Math.abs(r.bar.barY - s.barY) < 0.01 * s.H);
    assert.equal(r.conf, 'high');
  });
}
test('pullup：2 下下巴差 0.05 H → 下巴沒過槓', () => {
  const r = run(synthPullup({ reps: reps(8, i => (i === 2 || i === 5 ? { chin: 0.05 } : {})) }));
  const want = Array(8).fill('V'); want[2] = want[5] = 'chin_low';
  assert.deepEqual(reasonsOf(r), want);
  assert.equal(r.headline.value, 6);
});
test('pullup：1 下在邊界帶 → 算有效但標 borderline、信心中', () => {
  const r = run(synthPullup({ reps: reps(8, i => (i === 3 ? { chin: 0.005 } : {})) }));
  assert.equal(r.headline.value, 8);
  assert.ok(r.reps[3].flags.includes('borderline'));
  assert.equal(r.reps.filter(x => x.flags.includes('borderline')).length, 1);
  assert.equal(r.conf, 'medium');
});
test('pullup：2 下沒放到底 → 沒放到底', () => {
  const r = run(synthPullup({ reps: reps(8, i => (i === 1 || i === 4 ? { bottomRise: 0.06 } : {})) }));
  const want = Array(8).fill('V'); want[1] = want[4] = 'no_hang';
  assert.deepEqual(reasonsOf(r), want);
});
test('pullup：背面（臉看不到）→ 不判定下巴、只算嘗試，標「下巴過槓未驗證」、信心最高為中', () => {
  const r = run(synthPullup({ back: true, reps: reps(8, i => (i === 2 ? { chin: 0.05 } : {})) }));
  assert.equal(r.summary.back, true);
  assert.equal(r.headline.value, 8);
  assert.ok(r.reps.every(x => x.flags.includes('chin_unverified')));
  assert.ok(r.reps.every(x => x.values.chinRel === null));
  assert.notEqual(r.conf, 'high');
});
test('pullup：背面時最高點肘角 > 70° 不算一次', () => {
  const r = run(synthPullup({ back: true, reps: reps(6, i => (i === 2 ? { chin: 0.2 } : {})) }));
  assert.equal(r.headline.value, 5);
  assert.deepEqual(r.reps[2].reasons, ['not_high']);
});
test('pullup：擺盪 → 只提醒', () => {
  const r = run(synthPullup({ reps: reps(6, i => (i === 2 ? { swing: 0.2 } : {})) }));
  assert.equal(r.headline.value, 6);
  assert.ok(r.reps[2].flags.includes('kip'));
  assert.ok(r.quality.warnings.some(w => w.id === 'kip'));
});
test('pullup：手動拖曳槓高 → 判定跟著改', () => {
  const s = synthPullup({});
  const r = run(s, { barY: s.barY - 0.12 * s.H });
  assert.equal(r.headline.value, 0);
  assert.ok(r.reps.every(x => x.reasons.includes('chin_low')));
  assert.equal(r.bar.manual, true);
});
test('pullup：懸垂時手腕一直在動 → 請使用者手動指定槓高', () => {
  const s = synthPullup({});
  const frames = s.frames.map((f, i) => ({ ...f, lm: f.lm.map((p, j) => (j === 15 || j === 16 ? [p[0], p[1] + 0.06 * s.H * Math.sin(i / 7), p[2], p[3]] : p)) }));
  const b = estimateBar(frames, {});
  assert.equal(b.ok, false);
  const r = analyzePullup(frames, { width: s.width, height: s.height });
  assert.equal(r.bar.needManual, true);
  assert.ok(r.quality.warnings.some(w => w.id === 'bar_manual'));
});
test('pullup：頭超出畫面 → 下巴判定不做', () => {
  const s = synthPullup({});
  const frames = s.frames.map(f => ({ ...f, lm: f.lm.map((p, j) => (j === 0 ? [p[0], -5, p[2], p[3]] : p)) }));
  const r = analyzePullup(frames, { width: s.width, height: s.height });
  assert.ok(r.reps.every(x => x.flags.includes('chin_unverified')));
});
test('pullup：逐格版本 result() 與離線相同；即時事件與離線一致', () => {
  const s = synthPullup({ reps: reps(8, i => (i === 1 ? { bottomRise: 0.06 } : i === 5 ? { chin: 0.06 } : {})) });
  const c = createPullupCounter({});
  const ev = []; for (const f of s.frames) ev.push(...c.push(f));
  const off = run(s);
  assert.deepEqual(c.result({ width: s.width, height: s.height }), off);
  assert.deepEqual(ev.map(e => (e.valid ? 'V' : e.reasons.join('+'))), reasonsOf(off));
});
