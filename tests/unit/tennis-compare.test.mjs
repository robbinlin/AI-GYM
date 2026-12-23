// 前後對照（規格第 8 節、11.1 的 C 系列）。M0 只有 C8：每個指標的量測格。其餘在 M3 加入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTennisRaw, BAD } from '../../js/sports/tennis/demo.js';
import { analyzeTennis } from '../../js/sports/tennis/session.js';

const fh = (o = {}) => ({ kind: 'forehand', ...o });

// 合成器的設計時間（相對於設計擊球格）：轉肩在 −13…−9 格維持最大（取中間 −11）；膝蓋最彎在 −9 格；
// 收拍最高點直接從合成器輸出的無雜訊姿勢找（持拍手腕比肩中點高最多的那一格）。
function designFinish(raw, k, hand) {
  const c = raw.centers[k], wr = hand === 'L' ? 15 : 16;
  let best = c + 2, top = -Infinity;
  for (let i = c + 2; i <= c + 20; i++) {
    const w = raw.frames[i].world, y = (j) => -w[j][1];   // raw 的世界座標 y 朝下
    const v = y(wr) - (y(11) + y(12)) / 2;
    if (v > top) { top = v; best = i; }
  }
  return best - c;
}

test('C8 量測格：轉肩、膝蓋、收拍與合成器的設計時間差 ≤ 4 格', () => {
  for (const spec of [{ strokes: [fh(), fh(BAD), fh({ turn: 40, knee: 140 })] }, { headingDeg: 130, strokes: [fh(), fh(BAD)] }, { hand: 'L', strokes: [fh(), fh(BAD)] }]) {
    const raw = makeTennisRaw(spec), r = analyzeTennis(raw);
    assert.equal(r.strokes.length, spec.strokes.length);
    r.strokes.forEach((s, k) => {
      const rel = (key) => s.c + s.mf[key] - raw.centers[k];   // 量測格相對於設計擊球格
      assert.ok(Math.abs(rel('turn') - (-11)) <= 4, `轉肩 ${rel('turn')}`);
      assert.ok(Math.abs(rel('knee') - (-9)) <= 4, `膝蓋 ${rel('knee')}`);
      assert.ok(Math.abs(rel('finish') - designFinish(raw, k, spec.hand)) <= 4, `收拍 ${rel('finish')} vs ${designFinish(raw, k, spec.hand)}`);
      for (const key of ['lean', 'offImpact', 'elbow', 'space']) assert.equal(s.mf[key], 0, key);
    });
  }
});
