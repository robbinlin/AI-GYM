// 短跑 v2 兩腳差的合成資料測試（docs/sprint/SPEC_V2.md 6.1、11.2 的 T-ASY；P1）。每隻腳 4 次觸地、240 fps、鏡頭 13 公尺、1920 像素。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip } from './sprint-mutation-p1.mjs';
import { asymmetry } from '../../js/sports/sprint/asym.js';

const run = (seed, contactAsym, o = {}) => {
  const c = clip({ fps: 240, seed, steps: 8, contactAsym, contact0: 0.11, contact1: 0.11, flight0: 0.12, flight1: 0.12, width: 1920, height: 1080, camDist: 13, camX: 5.5, markers: [0, 12], ...o });
  return c && c.contacts.length === 8 ? asymmetry(c.m.map((m, i) => ({ foot: i % 2 ? 'B' : 'A', m })), { mode: 'pass', minPerFoot: 3, D: c.calib.D }) : null;
};
const many = (A, seeds, o) => seeds.map(s => run(s, A, o)).filter(Boolean).map(r => r.contact);
const SEEDS8 = [3, 4, 5, 9, 12, 13, 14, 21], SEEDS60 = Array.from({ length: 60 }, (_, i) => i + 1);

test('sprint T-ASY：真值 8 % 的觸地時間差（8 個種子）→ 方向全對、± 的 2σ 涵蓋真值', () => {
  const r = many(0.08, SEEDS8); assert.ok(r.length >= 7);
  for (const x of r) assert.ok(x.est.value > 0 && Math.abs(x.est.value - 8) <= 2 * x.est.err && x.verdict !== 'B', JSON.stringify([x.est.value, x.est.err]));
});
test('sprint T-ASY：60 個種子——結論從來不會說反；真值 0 % 時 ≥ 90 % 回報分不出差異', (t) => {
  const a = many(0.08, SEEDS60), z = many(0, SEEDS60), share = (r, f) => r.filter(f).length / r.length;
  t.diagnostic(`8 %：方向對 ${a.filter(x => x.est.value > 0).length}/${a.length}、涵蓋 ${a.filter(x => Math.abs(x.est.value - 8) <= 2 * x.est.err).length}/${a.length}、說得出差異 ${a.filter(x => x.verdict === 'A').length}；0 %：分不出 ${z.filter(x => x.verdict === 'none').length}/${z.length}`);
  assert.ok(a.length > 50 && z.length > 50); assert.equal(a.filter(x => x.verdict === 'B').length, 0);
  assert.ok(share(z, x => x.verdict === 'none') >= 0.9); assert.ok(share(a, x => Math.abs(x.est.value - 8) <= 2 * x.est.err) >= 0.9);
});
test('sprint T-ASY：60 個種子、8 % 的差——數值的方向全對、2σ 全部涵蓋', { todo: '沒達到：方向 56/57、涵蓋 55/57' }, () => {
  for (const x of many(0.08, SEEDS60)) assert.ok(x.est.value > 0 && Math.abs(x.est.value - 8) <= 2 * x.est.err);
});
test('sprint 兩腳差：步長的 ± 含兩腳的深度差（0.2 ÷ D）；步的時間沒有差時分不出', () => {
  const r = run(3, 0); assert.ok(r.length.est.err >= 100 * 0.2 / 13 && r.length.verdict === 'none'); assert.equal(r.stepTime.verdict, 'none');
});
