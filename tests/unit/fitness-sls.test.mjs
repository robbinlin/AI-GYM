// 單腳站立（規格 5.3、8.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSls } from '../../js/sports/fitness/synth.js';
import { analyzeSls, createSlsCounter } from '../../js/sports/fitness/sls.js';
import { LM } from '../../js/core/pose-metrics.js';
import { frameErr, movingCam, hide } from './fitness-helpers.mjs';

const run = (s, o = {}) => analyzeSls(s.frames, { width: s.width, height: s.height, ...o });
function same(r, s, fps = 30) {
  assert.equal(r.attempts.length, s.truth.attempts.filter(a => a.hold >= 1).length);
  const tr = s.truth.attempts.filter(a => a.hold >= 1);
  r.attempts.forEach((a, i) => {
    assert.equal(a.side, tr[i].side);
    assert.equal(a.stopReason, tr[i].reason);
    assert.ok(frameErr(a.tStart, tr[i].tStart, fps) <= 2, `tStart ${a.tStart} vs ${tr[i].tStart}`);
    assert.ok(frameErr(a.tStop, tr[i].tStop, fps) <= 2, `tStop ${a.tStop} vs ${tr[i].tStop}`);
  });
}

for (const fps of [30, 60]) {
  test(`sls：站 23.4 s 後放下（${fps} fps）：時間誤差 ≤ 2 格、結束原因「放下」`, () => {
    const s = synthSls({ fps, attempts: [{ side: 'L', hold: 23.4 }] });
    const r = run(s);
    same(r, s, fps);
    assert.equal(r.headline.value, 23.4);
    assert.equal(r.summary.stopReason, 'foot_down');
    assert.equal(r.conf, 'high');
  });
}

test('sls：站 12 s 後支撐腳跳一下 → 結束原因「支撐腳移動」', () => {
  const s = synthSls({ attempts: [{ side: 'R', hold: 20, end: 'support_moved', moveAt: 12 }] });
  const r = run(s);
  same(r, s);
  assert.equal(r.attempts[0].stopReason, 'support_moved');
});

test('sls：站到影片結束 → 「≥ x 秒（影片結束時還沒放下）」', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 15, end: 'video_end' }] });
  const r = run(s);
  same(r, s);
  assert.equal(r.headline.atLeast, true);
  assert.match(r.headline.note, /^≥ 1[45]\.\d 秒（影片結束時還沒放下）$/);
});

test('sls：雙手叉腰規則開、第 8 秒手離開 → 結束原因「手離開腰」；規則關 → 照算到放下', () => {
  const s = synthSls({ hands: 'hips', attempts: [{ side: 'L', hold: 20, end: 'hands_off', handsOffAt: 8 }] });
  const r = run(s, { handsRule: true });
  same(r, s);
  const off = run(s, { handsRule: false });
  assert.equal(off.attempts[0].stopReason, 'foot_down');
  assert.ok(off.attempts[0].hold > 19);
});

test('sls：抬腳不到 1 秒不算一次；多次嘗試全部列出、標出最長的一次', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 0.7 }, { side: 'R', hold: 5 }, { side: 'L', hold: 9 }] });
  const r = run(s);
  assert.equal(r.attempts.length, 2);
  same(r, s);
  assert.equal(r.attempts.find(a => a.best).side, 'L');
  assert.equal(r.headline.value, 9);
});

test('sls：時間上限（30 秒）→ 結束原因「到達時間上限」、站立時間＝上限', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 40 }] });
  const r = run(s, { limit: 30 });
  assert.equal(r.attempts[0].stopReason, 'time_limit');
  assert.equal(r.attempts[0].hold, 30);
});

test('sls：開頭不是雙腳站立 → 拒絕', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  const frames = s.frames.filter(f => f.t > 2).map(f => ({ ...f, t: f.t - 2 }));
  const r = analyzeSls(frames, { width: s.width, height: s.height });
  assert.equal(r.refused.id, 'not_double');
});

test('sls：腳被畫面切掉 → 拒絕', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  const r = analyzeSls(s.frames, { width: s.width, height: 880 });
  assert.equal(r.refused.id, 'feet_cropped');
});

test('sls：鏡頭有移動 → 拒絕（地面高度失效）', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  assert.equal(run(s, { cam: movingCam(s.frames, 10) }).refused.id, 'camera_moving');
});

test('sls：腳踝看不清楚（< 70%）→ 拒絕並說明部位', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  const r = analyzeSls(hide(s.frames, [LM.lank, LM.rank], 0.2, 2, 99), { width: s.width, height: s.height });
  assert.equal(r.refused.id, 'key_hidden');
  assert.match(r.refused.text, /腳踝/);
});

test('sls：鏡像影片可以把左右對調', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  assert.equal(run(s, { swapSides: true }).attempts[0].side, 'R');
});

test('sls：晃動（參考）只用來比較：晃得多的數字比較大', () => {
  const a = run(synthSls({ sway: 0.005, attempts: [{ side: 'L', hold: 10 }] }));
  const b = run(synthSls({ sway: 0.03, attempts: [{ side: 'L', hold: 10 }] }));
  assert.ok(b.attempts[0].sway > a.attempts[0].sway * 2);
});

test('sls：逐格版本 result() 與離線相同；即時事件有抬腳、每秒報時、放下', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 6 }] });
  const c = createSlsCounter({ width: s.width, height: s.height });
  const ev = []; for (const f of s.frames) ev.push(...c.push(f));
  assert.deepEqual(c.result(), run(s));
  assert.ok(ev.some(e => e.type === 'lift' && e.side === 'L'));
  assert.equal(ev.filter(e => e.type === 'tick').length, 6);
  const stop = ev.find(e => e.type === 'stop');
  assert.ok(Math.abs(stop.seconds - 6) < 0.3);
});
