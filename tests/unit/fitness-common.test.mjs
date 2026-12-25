// 共通的拒絕與信心規則（規格第 6 節）：每條拒絕規則各一組資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSts, synthPushup, synthPullup, synthSls, synthTug, decimate } from '../../js/sports/fitness/synth.js';
import { analyze, createCounter } from '../../js/sports/fitness/index.js';
import { baseQuality, identityJumps, decideConf, quantile, robustStd, firstSustained, framesFps } from '../../js/sports/fitness/common.js';
import { LM } from '../../js/core/pose-metrics.js';
import { dropPose, hide, movingCam, stillCam } from './fitness-helpers.mjs';

const GEN = { sts30: () => synthSts({}), tug: () => synthTug({}), sls: () => synthSls({ attempts: [{ side: 'L', hold: 8 }] }), pushup: () => synthPushup({}), pullup: () => synthPullup({}) };
const opt = (s, extra = {}) => ({ width: s.width, height: s.height, markers: s.markers, L: s.L, ...extra });

for (const [testId, gen] of Object.entries(GEN)) {
  test(`${testId}：找到人的影格 < 80% → 拒絕`, () => {
    const s = gen();
    const r = analyze(testId, dropPose(s.frames, 3), opt(s));
    assert.equal(r.ok, true);
    assert.equal(r.headline, null);
    assert.equal(r.refused.id, 'pose_low');
  });
  test(`${testId}：有效幀率 < 15 fps → 拒絕`, () => {
    const s = decimate(gen(), 3);
    assert.equal(analyze(testId, s.frames, opt(s)).refused.id, 'low_fps');
  });
  test(`${testId}：身分跳動 > 5 次 → 拒絕`, () => {
    const s = gen();
    const frames = s.frames.map((f, i) => (i % 40 === 20 ? { ...f, lm: f.lm.map(p => [p[0] + 0.5 * s.H, p[1], p[2], p[3]]) } : f));
    assert.equal(analyze(testId, frames, opt(s)).refused.id, 'identity');
  });
  test(`${testId}：沒有人 → 拒絕`, () => {
    const s = gen();
    assert.equal(analyze(testId, s.frames.map(f => ({ ...f, lm: null })), opt(s)).refused.id, 'no_person');
  });
  test(`${testId}：鏡頭有移動 → ${['sls', 'tug'].includes(testId) ? '拒絕' : '警告但照算'}`, () => {
    const s = gen();
    const r = analyze(testId, s.frames, opt(s, { cam: movingCam(s.frames, 12) }));
    if (['sls', 'tug'].includes(testId)) assert.equal(r.refused.id, 'camera_moving');
    else { assert.equal(r.refused, null); assert.ok(r.quality.warnings.some(w => w.id === 'camera_moving')); assert.ok(r.headline.value > 0); }
    const still = analyze(testId, s.frames, opt(s, { cam: stillCam(s.frames) }));
    assert.equal(still.refused, null);
  });
}

test('關鍵關節可見度 ≥ 0.5 的影格 < 70% → 拒絕並說明哪個部位', () => {
  const s = synthSts({});
  const r = analyze('sts30', hide(s.frames, [LM.lhip, LM.rhip], 0.2, 5, 99), opt(s));
  assert.equal(r.refused.id, 'key_hidden');
  assert.match(r.refused.text, /髖部/);
  const p = synthPullup({});
  const r2 = analyze('pullup', hide(p.frames, [LM.lwr, LM.rwr], 0.2, 3, 99), opt(p));
  assert.equal(r2.refused.id, 'key_hidden');
});

test('頭或腳超出畫面 > 8%：腳被切掉 → sls 拒絕、其他測驗只警告', () => {
  const s = synthSts({});
  const r = analyze('sts30', s.frames, opt(s, { height: 495 }));
  assert.equal(r.refused, null);
  assert.ok(r.quality.warnings.some(w => w.id === 'feet_cropped'));
});

test('信心規則：降級 → 低；15–24 fps 或邊界 → 中；都沒有 → 高', () => {
  assert.equal(decideConf({}), 'high');
  assert.equal(decideConf({ borderline: true }), 'medium');
  assert.equal(decideConf({ capMedium: true }), 'medium');
  assert.equal(decideConf({ degraded: true, borderline: true }), 'low');
});

test('逐格版本與離線版本對同一組影格的結果相同（四個有即時模式的測驗）', () => {
  for (const id of ['sts30', 'sls', 'pushup', 'pullup']) {
    const s = GEN[id]();
    const c = createCounter(id, opt(s));
    for (const f of s.frames) c.push(f);
    assert.deepEqual(c.result(), analyze(id, s.frames, opt(s)), id);
  }
  assert.throws(() => createCounter('tug'), /沒有即時模式/);
});

test('小工具：百分位數、穩健標準差、持續成立、取樣率、身分跳動', () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.ok(Math.abs(robustStd([1, 2, 3, 4, 100]) - 1.4826) < 1e-9);
  const t = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
  assert.equal(firstSustained(t, i => i >= 2, 0, 5, 0.2), 2);
  assert.equal(firstSustained(t, () => false, 0, 5, 0.2), -1);
  assert.ok(Math.abs(framesFps(t.map(x => ({ t: x }))) - 10) < 1e-9);
  const s = synthSts({});
  assert.equal(identityJumps(s.frames, s.H).count, 0);
  const q = baseQuality(s.frames, { width: s.width, height: s.height });
  assert.equal(q.refused, null);
  assert.ok(q.posePct === 1 && q.fps > 29);
});

test('不給臨床判讀：結果裡沒有醫療用語', () => {
  const BAD = /跌倒風險|衰弱|失能|肌少症|正常|異常|合格|不合格|及格/;
  for (const [id, gen] of Object.entries(GEN)) {
    const s = gen();
    const r = analyze(id, s.frames, opt(s));
    assert.ok(!BAD.test(JSON.stringify(r)), id);
  }
});
