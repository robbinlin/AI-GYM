// 短跑 v2 的「故意改壞」測試（docs/sprint/SPEC_V2.md 11.3）：每一處改壞都要讓同一個包的至少一項檢查失敗。
// 清單由各包維護：sprint-mutation-p0.mjs（gates.js、session-v2.js）、p1、p2、p3。清單的格式見 sprint-mutation-p1.mjs 開頭。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as p0 from './sprint-mutation-p0.mjs';
import * as p1 from './sprint-mutation-p1.mjs';
import * as p2 from './sprint-mutation-p2.mjs';
import * as p3 from './sprint-mutation-p3.mjs';
import { sprintCopy, mutate, runChecks } from './sprint-mutation-util.mjs';

const LISTS = { P0: p0, P1: p1, P2: p2, P3: p3 };
const MIN_TOTAL = 45;

for (const [who, { MUTANTS, CHECKS }] of Object.entries(LISTS)) {
  if (!MUTANTS.length && !CHECKS.length) continue;         // 還沒交的包：空清單
  test(`sprint 改壞 ${who}：沒有改壞時 ${CHECKS.length} 項檢查全部通過`, async () => {
    const c = sprintCopy();
    try { assert.deepEqual(await runChecks(CHECKS, c), []); } finally { c.dispose(); }
  });
  test(`sprint 改壞 ${who}：${MUTANTS.length} 處都會被抓到`, async () => {
    const alive = [];
    for (const m of MUTANTS) {
      const c = sprintCopy({ [m.file]: mutate(m) });
      try { if (!(await runChecks(CHECKS, c)).length) alive.push(`${m.file}：${m.name}`); } finally { c.dispose(); }
    }
    assert.deepEqual(alive, [], '改壞之後沒有任何檢查失敗');
  });
}
const waiting = Object.entries(LISTS).filter(([, l]) => !l.MUTANTS.length).map(([k]) => k);
test(`sprint 改壞：四個包都有清單，合計至少 ${MIN_TOTAL} 處`, { todo: waiting.length ? `等 ${waiting.join('、')} 的清單` : false }, () => {
  assert.deepEqual(waiting, []);
  assert.ok(Object.values(LISTS).reduce((s, l) => s + l.MUTANTS.length, 0) >= MIN_TOTAL);
});
