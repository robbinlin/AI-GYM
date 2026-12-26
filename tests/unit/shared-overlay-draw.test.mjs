// 共用即時標註的圓角矩形：畫面很窄或還沒顯示時不能因為負的半徑而丟錯
import test from 'node:test';
import assert from 'node:assert/strict';
import { roundRect } from '../../js/app/shared/match-overlay.js';

test('roundRect：寬或高是 0、負數時不丟錯，半徑不為負', () => {
  const radii = [];
  const g = { beginPath() {}, moveTo() {}, closePath() {}, arcTo(...a) { if (!(a[4] >= 0)) throw new Error(`半徑 ${a[4]}`); radii.push(a[4]); } };
  for (const [w, h] of [[-20, 10], [5, -3], [0, 0], [3, 3]]) assert.doesNotThrow(() => roundRect(g, 0, 0, w, h, 8));
  roundRect(g, 0, 0, 100, 40, 8);
  assert.equal(radii.at(-1), 8);
  assert.ok(radii.every(r => r >= 0));
});
