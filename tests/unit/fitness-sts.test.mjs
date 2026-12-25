// 30 秒椅子坐站（規格 5.1、8.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSts, uOfP, pForU } from '../../js/sports/fitness/synth.js';
import { analyzeSts, createStsCounter } from '../../js/sports/fitness/sts.js';
import { frameErr, reasonsOf } from './fitness-helpers.mjs';

const run = (s, o = {}) => analyzeSts(s.frames, { width: s.width, height: s.height, ...o });
const cyc = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => f(i));

for (const fps of [30, 60]) {
  test(`sts30：12 次全部有效（${fps} fps），起點誤差 ≤ 2 格、信心高`, () => {
    const s = synthSts({ fps });
    const r = run(s);
    assert.equal(r.refused, null);
    assert.equal(r.headline.value, 12);
    assert.equal(r.headline.attempts, 12);
    assert.ok(frameErr(r.timing.tStart, s.truth.tStart, fps) <= 2, `tStart ${r.timing.tStart}`);
    assert.equal(r.timing.tStop - r.timing.tStart, 30);
    assert.equal(r.conf, 'high');
    assert.deepEqual(reasonsOf(r), Array(12).fill('V'));
  });
}

test('sts30：其中 2 次只站到 u = 0.8 → 沒站直', () => {
  const r = run(synthSts({ cycles: cyc(12, i => (i === 3 || i === 7 ? { peakU: 0.8 } : {})) }));
  assert.equal(r.headline.value, 10);
  assert.equal(r.headline.attempts, 12);
  const want = Array(12).fill('V'); want[3] = 'not_upright'; want[7] = 'not_upright';
  assert.deepEqual(reasonsOf(r), want);
});

test('sts30：其中 1 次沒坐回去 → 那一下無效（沒坐回去）', () => {
  const r = run(synthSts({ cycles: cyc(12, i => (i === 5 ? { dipU: 0.35 } : {})) }));
  const want = Array(12).fill('V'); want[5] = 'no_sit';
  assert.deepEqual(reasonsOf(r), want);
  assert.equal(r.headline.value, 11);
});

test('sts30：只是晃一下（最高 u < 0.6）不算嘗試', () => {
  const r = run(synthSts({ cycles: cyc(12, i => (i === 4 ? { peakU: 0.45 } : {})) }));
  assert.equal(r.headline.attempts, 11);
  assert.equal(r.headline.value, 11);
});

// 第 30 秒時正在站起：u(30 s) 在 0.5 以上 → 算一次；以下 → 不算
function boundary(uAt) {
  const lead = 1, base = cyc(12);                       // 12 次 × 2.5 秒：最後一次坐回去在 31.0 − 0.3
  // 第 13 次的起身起點，讓 30 秒到的那一刻（t = 31.0）的 u 等於 uAt
  const rise = 0.9, pAt = pForU(uAt), x = Math.acos(1 - 2 * pAt) / Math.PI;   // ease(x) = p
  const start13 = lead + 30 - x * rise;
  const cycles = base.slice();
  cycles[11] = { rest: start13 - (lead + 11 * 2.5 + 0.9 + 0.2 + 1.1) };
  cycles.push({});
  return synthSts({ cycles, lead });
}
test('sts30：30 秒到時已經站起一半以上 → 最後一下照算（依一般的測驗手冊）', () => {
  const s = boundary(0.75);
  const r = run(s);
  assert.equal(r.headline.value, 13);
  const last = r.reps.filter(x => x.inWindow).at(-1);
  assert.equal(last.rule, 'last_half');
  assert.ok(r.summary.lastHalf);
});
test('sts30：30 秒到時站起不到一半 → 最後一下不算', () => {
  const r = run(boundary(0.25));
  assert.equal(r.headline.value, 12);
  assert.ok(!r.reps.some(x => x.rule === 'last_half'));
});

test('sts30：影片只有 25 秒 → 拒絕當成績，但列出已完成的次數', () => {
  const r = run(synthSts({ duration: 25 }));
  assert.equal(r.refused.id, 'video_short');
  assert.equal(r.headline, null);
  assert.match(r.refused.text, /不到 30 秒/);
  assert.match(r.refused.text, /已完成的 10 次/);
  assert.equal(r.reps.filter(x => x.valid).length, 10);
});

test('sts30：10 fps → 拒絕（幀率太低）', () => {
  const r = run(synthSts({ fps: 10 }));
  assert.equal(r.refused.id, 'low_fps');
  assert.equal(r.headline, null);
});

test('sts30：20 fps → 照算但信心最高為中', () => {
  const s = synthSts({ fps: 20 });
  const r = run(s);
  assert.equal(r.headline.value, 12);
  assert.equal(r.conf, 'medium');
  assert.ok(r.quality.warnings.some(w => w.id === 'fps_medium'));
});

test('sts30：開頭不是坐著 → 請使用者手動指定起點；指定之後照算', () => {
  // 影片從站著開始：去掉開頭的坐姿與第一次起身
  const s = synthSts({});
  const frames = s.frames.filter(f => f.t >= 1.75).map(f => ({ ...f, t: f.t - 1.75 }));
  const r = analyzeSts(frames, { width: s.width, height: s.height });
  assert.equal(r.refused?.id, 'not_seated');
  const r2 = analyzeSts(frames, { width: s.width, height: s.height, tStart: 0.8 });
  assert.equal(r2.refused?.id ?? null, 'video_short');   // 剩下不到 30 秒：仍然不是 30 秒成績
  assert.equal(r2.timing.startAdjusted, true);
});

test('sts30：拍攝角度接近正面 → 只用髖高判斷、信心低', () => {
  const r = run(synthSts({ view: 'front' }));
  assert.equal(r.headline.value, 12);
  assert.equal(r.conf, 'low');
  assert.ok(r.quality.warnings.some(w => w.id === 'view_front'));
  assert.equal(r.reps[0].values.knee, null);
});

test('sts30：計時期間手不在胸前超過 30% → 只提醒，不影響次數', () => {
  const r = run(synthSts({ armsOut: [[5, 20]] }));
  assert.equal(r.headline.value, 12);
  assert.ok(r.quality.warnings.some(w => w.id === 'arms'));
  const r2 = run(synthSts({ armsOut: [[5, 8]] }));
  assert.ok(!r2.quality.warnings.some(w => w.id === 'arms'));
});

test('sts30：手動拖曳起點 → 30 秒窗跟著移動、次數重算', () => {
  const s = synthSts({ cycles: cyc(13), duration: 40 });
  const r = run(s);
  assert.equal(r.headline.value, 12);
  const r2 = run(s, { tStart: 3.4 });          // 晚 2.4 秒開始：第一下不算，第 13 下算
  assert.equal(r2.timing.tStart, 3.4);
  assert.equal(r2.timing.startAdjusted, true);
  assert.equal(r2.headline.value, 12);
  assert.ok(!r2.reps[0].inWindow);
  assert.ok(r2.reps[12].inWindow);
});

test('sts30：其他數字（週期、疲勞、前傾）', () => {
  const r = run(synthSts({}));
  assert.ok(Math.abs(r.summary.cycleFirst3 - 2.5) < 0.1);
  assert.ok(Math.abs(r.summary.cycleLast3 - 2.5) < 0.1);
  assert.ok(r.summary.trunkMax > 15);
  assert.ok(r.reps[0].values.standSec > 0.5 && r.reps[0].values.standSec < 1.3);
});

test('sts30：synth 的 u 換算自洽（pForU 是 uOfP 的反函數）', () => {
  for (const u of [0.2, 0.5, 0.8]) assert.ok(Math.abs(uOfP(pForU(u)) - u) < 1e-6);
});

test('sts30：逐格版本的 result() 與離線分析相同；即時事件的次數與離線一致', () => {
  const s = synthSts({ cycles: cyc(12, i => (i === 3 ? { peakU: 0.8 } : i === 8 ? { dipU: 0.35 } : {})) });
  const c = createStsCounter({ width: s.width, height: s.height });
  const ev = [];
  for (const f of s.frames) ev.push(...c.push(f));
  const off = run(s);
  assert.deepEqual(c.result(), off);
  const end = ev.find(e => e.type === 'end');
  assert.equal(end.count, off.headline.value);
  assert.ok(ev.some(e => e.type === 'start'));
  assert.ok(ev.some(e => e.type === 'revoke' && e.reason === 'no_sit'));
});

test('sts30：門檻只影響對應的判定（膝角門檻改成 179° → 只多出「沒站直」，不影響起點與嘗試次數）', () => {
  const s = synthSts({});
  const a = run(s), b = run(s, { d: { kneeStand: 179 } });
  assert.equal(b.headline.attempts, a.headline.attempts);
  assert.equal(b.timing.tStart, a.timing.tStart);
  assert.ok(b.headline.value < a.headline.value);
  assert.ok(b.reps.filter(r => !r.valid).every(r => r.reasons.join() === 'not_upright'));
});
