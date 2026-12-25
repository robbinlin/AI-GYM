// 起身行走（規格 5.2、8.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthTug } from '../../js/sports/fitness/synth.js';
import { analyzeTug } from '../../js/sports/fitness/tug.js';
import { frameErr, movingCam } from './fitness-helpers.mjs';

const run = (s, o = {}) => analyzeTug(s.frames, { width: s.width, height: s.height, markers: s.markers, L: s.L, ...o });

for (const fps of [30, 60]) {
  test(`tug：起身 1.2 s、去 3 m、轉身、回、坐下，總時間 9.4 s（${fps} fps）：誤差 ≤ 2 格、各段邊界 ≤ 0.2 s`, () => {
    const s = synthTug({ fps });
    assert.ok(Math.abs(s.truth.total - 9.4) < 1e-9);
    const r = run(s);
    assert.equal(r.refused, null);
    assert.ok(frameErr(r.timing.tStop - r.timing.tStart, s.truth.total, fps) <= 2, `total ${r.timing.tStop - r.timing.tStart}`);
    assert.equal(r.headline.value, 9.4);
    const got = Object.fromEntries(r.phases.map(p => [p.id, p.t1]));
    const tr = s.truth.phases;
    for (const [id, want] of [['rise', tr.rise], ['out', tr.out], ['turn', tr.turn], ['back', tr.back], ['sit', tr.turnSit]]) assert.ok(Math.abs(got[id] - want) <= 0.2, `${id}: ${got[id]} vs ${want}`);
    assert.equal(r.walk.reached, true);
    assert.ok(Math.abs(r.walk.speedOut - s.truth.speedOut) < 0.1, `speedOut ${r.walk.speedOut} vs ${s.truth.speedOut}`);
    assert.ok(Math.abs(r.walk.speedBack - s.truth.speedBack) < 0.1);
    assert.equal(r.conf, 'high');
  });
}

test('tug：只走到 2.6 m → 「沒有到 3 公尺的標記」、總時間照給', () => {
  const s = synthTug({ turnAt: 2.15 });
  const r = run(s);
  assert.equal(r.walk.reached, false);
  assert.ok(Math.abs(r.walk.toeMaxM - s.truth.toeMax) < 0.1 && r.walk.toeMaxM < 2.9, `toe ${r.walk.toeMaxM}`);
  const w = r.quality.warnings.find(x => x.id === 'not_reached');
  assert.match(w.text, /最遠只走到約 2\.\d 公尺，沒有到 3 公尺的標記/);
  assert.ok(r.headline.value > 0);
});

test('tug：沒有標記 → 只給總時間與「起身／其餘」兩段，不給速度，標「距離未驗證」', () => {
  const s = synthTug({});
  const r = run(s, { markers: null });
  assert.equal(r.phases.length, 2);
  assert.equal(r.walk.speedOut, undefined);
  assert.equal(r.walk.noMarkers, true);
  assert.ok(r.quality.warnings.some(w => w.id === 'no_markers' && /距離未驗證/.test(w.text)));
  assert.ok(frameErr(r.timing.tStop - r.timing.tStart, s.truth.total, 30) <= 2);
});

test('tug：標記連線斜了 > 12° → 不給步行速度與「有沒有走到」', () => {
  const s = synthTug({});
  const m = [s.markers[0], { x: s.markers[1].x, y: s.markers[1].y - 130 }];
  const r = run(s, { markers: m });
  assert.equal(r.walk.verified, false);
  assert.equal(r.walk.speedOut, undefined);
  assert.equal(r.walk.reached, undefined);
  assert.ok(r.quality.warnings.some(w => w.id === 'not_side'));
});

test('tug：中途身分跳動超過 5 次 → 拒絕', () => {
  const r = run(synthTug({ jumps: [3, 4, 5, 6, 7, 8] }));
  assert.equal(r.refused.id, 'identity');
  assert.match(r.refused.text, /第二個人/);
  const ok = run(synthTug({ jumps: [3, 5] }));
  assert.equal(ok.refused, null);
});

test('tug：鏡頭有移動 → 拒絕（比例尺失效）', () => {
  const s = synthTug({});
  const r = run(s, { cam: movingCam(s.frames, 15) });
  assert.equal(r.refused.id, 'camera_moving');
});

test('tug：人走出畫面（找到人的影格 < 80%） → 拒絕', () => {
  const s = synthTug({});
  const frames = s.frames.map(f => (f.t > 3 && f.t < 6 ? { ...f, lm: null } : f));
  const r = analyzeTug(frames, { width: s.width, height: s.height, markers: s.markers });
  assert.equal(r.refused.id, 'pose_low');
});

test('tug：影片沒拍到坐回去 → 拒絕', () => {
  const s = synthTug({});
  const frames = s.frames.filter(f => f.t < 9);
  const r = analyzeTug(frames, { width: s.width, height: s.height, markers: s.markers });
  assert.equal(r.refused.id, 'no_sit');
});

test('tug：手動拖曳起訖點 → 總時間跟著改、標「已調整」', () => {
  const s = synthTug({});
  const r = run(s, { tStart: 1.1, tStop: 10.3 });
  assert.equal(r.headline.value, 9.2);
  assert.ok(r.timing.startAdjusted && r.timing.stopAdjusted);
});

test('tug：路徑長度可以改（例如 5 m）：比例尺依長度換算', () => {
  const s = synthTug({ L: 5, turnAt: 4.75, out: 4.5, back: 4.2 });
  const r = run(s, { L: 5 });
  assert.equal(r.walk.reached, true);
  assert.ok(Math.abs(r.walk.speedOut - s.truth.speedOut) < 0.1);
});
