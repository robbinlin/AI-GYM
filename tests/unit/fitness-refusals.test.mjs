// 每一條拒絕規則各一組資料（規格 8.1「共通」、M7：每個拒絕規則都有測試）。共通的規則在 fitness-common.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSts, synthTug, synthSls, synthPushup, synthPullup } from '../../js/sports/fitness/synth.js';
import { analyzeSts } from '../../js/sports/fitness/sts.js';
import { analyzeTug } from '../../js/sports/fitness/tug.js';
import { analyzeSls } from '../../js/sports/fitness/sls.js';
import { analyzePushup } from '../../js/sports/fitness/pushup.js';
import { analyzePullup } from '../../js/sports/fitness/pullup.js';
import { robustCamera } from '../../js/sports/fitness/common.js';

const still = (s, t1) => s.frames.filter(f => f.t <= t1);

test('sts30：整段都坐著（沒有起身）→ no_stand', () => {
  const s = synthSts({});
  const r = analyzeSts(still(s, 0.95), { width: s.width, height: s.height });
  assert.equal(r.refused.id, 'no_stand');
});
test('tug：整段都坐著 → no_stand', () => {
  const s = synthTug({});
  const r = analyzeTug(still(s, 0.95), { width: s.width, height: s.height, markers: s.markers });
  assert.equal(r.refused.id, 'no_stand');
});
test('sls：雙腳一直站著（沒有抬腳超過 1 秒）→ no_lift', () => {
  const s = synthSls({ attempts: [{ side: 'L', hold: 0.6 }] });
  const r = analyzeSls(s.frames, { width: s.width, height: s.height });
  assert.equal(r.refused.id, 'no_lift');
  assert.equal(r.headline, null);
});
test('pushup：只撐著不動 → no_reps；手肘看不清楚又不動 → no_motion', () => {
  const s = synthPushup({ reps: [] , tail: 4 });
  assert.equal(analyzePushup(s.frames, {}).refused.id, 'no_reps');
  const s2 = synthPushup({ reps: [], tail: 4, elbowVis: 0.2 });
  assert.equal(analyzePushup(s2.frames, {}).refused.id, 'no_motion');
});
test('pullup：沒有手臂伸直的懸垂 → no_hang；只懸垂不拉 → no_reps', () => {
  const s = synthPullup({ reps: [] , tail: 3 });
  assert.equal(analyzePullup(s.frames, { width: s.width, height: s.height }).refused.id, 'no_reps');
  // 整段手肘都彎著：把每一格的肩往上拉（rise 0.2）
  const bent = synthPullup({ lead: 0.2, reps: [{ chin: -0.06, bottomRise: 0.2 }, { chin: -0.06, bottomRise: 0.2 }] });
  const frames = bent.frames.filter(f => f.t > 1.2 && f.t < 5.25);
  assert.equal(analyzePullup(frames, { width: bent.width, height: bent.height }).refused.id, 'no_hang');
});
test('pullup：背面拍時臉的點仍「看得到」（MediaPipe 會猜）→ 用鼻子比兩肩遠判斷背面', () => {
  const s = synthPullup({});
  const frames = s.frames.map(f => ({ ...f, lm: f.lm.map((p, i) => (i === 0 ? [p[0], p[1], 0.25, 0.99] : i === 11 || i === 12 ? [p[0], p[1], 0, p[3]] : p)) }));
  const r = analyzePullup(frames, { width: s.width, height: s.height });
  assert.equal(r.summary.back, true);
  assert.ok(r.reps.every(x => x.flags.includes('chin_unverified')));
  const front = analyzePullup(s.frames, { width: s.width, height: s.height });
  assert.equal(front.summary.back, false);
});
test('sts30：找不到起身的起點時要求手動指定（no_start 或 not_seated），給了起點就照算', () => {
  const s = synthSts({});
  const frames = s.frames.filter(f => f.t >= 1.75).map(f => ({ ...f, t: f.t - 1.75 }));
  const r = analyzeSts(frames, { width: s.width, height: s.height });
  assert.ok(['not_seated', 'no_start'].includes(r.refused.id));
});
test('鏡頭位移：少數離群值不算「在動」；整段漂移才算', () => {
  const base = Array.from({ length: 200 }, (_, i) => ({ t: i / 30, dx: 0.2 * Math.sin(i), dy: 0, n: 6, spread: 0.2 }));
  const spikes = base.map((c, i) => (i % 40 === 5 ? { ...c, dx: 12 } : c));
  assert.equal(robustCamera(spikes).moving, false);
  assert.ok(robustCamera(spikes).rawRangePx > 10);
  const drift = base.map((c, i) => ({ ...c, dx: i * 0.05 }));
  assert.equal(robustCamera(drift).moving, true);
  assert.equal(robustCamera(null).moving, false);
});
test('pullup：使用者選「背面」→ 不判定下巴，只算次數', () => {
  const s = synthPullup({ reps: [{ chin: 0.045 }, {}, {}] });
  const auto = analyzePullup(s.frames, { width: s.width, height: s.height });
  assert.equal(auto.headline.value, 2);
  const back = analyzePullup(s.frames, { width: s.width, height: s.height, view: 'back' });
  assert.equal(back.summary.back, true);
  assert.equal(back.headline.value, 3);
  assert.ok(back.reps.every(x => x.flags.includes('chin_unverified')));
});
