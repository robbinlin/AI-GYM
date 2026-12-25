// 跆拳道規則引擎的「故意改壞」測試（規格 10.1）：把 rules.js 的某一處改壞（可以同時改幾處），寫成暫存檔載入，
// 手寫比賽或隨機比賽的性質檢查一定要抓到。改壞的地方找不到時測試失敗（表示 rules.js 改過、這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { handChecks, propertyChecks } from './taekwondo-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '../../js/sports/taekwondo/rules.js');
const VOCAB = pathToFileURL(path.join(here, '../../js/sports/taekwondo/vocab.js')).href;

const MUTANTS = [
  ['減分加給自己', [["if (e.kind === 'gamjeom') return { to: other(e.by),", "if (e.kind === 'gamjeom') return { to: e.by,"]]],
  ['分差用 > 而不是 ≥', [["else if (rules.gap != null && Math.abs(diff) >= rules.gap) over =", "else if (rules.gap != null && Math.abs(diff) > rules.gap) over ="]]],
  ['bo3 的減分次數跨回合累計', [['let gj = cum && !golden ? cumGj : Z();', 'let gj = !golden ? cumGj : Z();']]],
  ['轉身分值對調', [["pts: e.turning ? P.trunkTurn : P.trunk", "pts: e.turning ? P.headTurn : P.trunk"], ["pts: e.turning ? P.headTurn : P.head", "pts: e.turning ? P.trunkTurn : P.head"]]],
  ['回合結束後的事件仍計分', [['const ign = !!result || !!over ||', 'const ign = !!result ||']]],
  ['累計制在第 1 回合就套用分差', [['else if (rules.gap != null && no === R && Math.abs(diff) >= rules.gap)', 'else if (rules.gap != null && Math.abs(diff) >= rules.gap)']]],
  ['黃金回合沿用正規回合的分數', [['let score = cum && !golden ? cumScore : Z();', 'let score = cum ? cumScore : Z();'], ["const ptOver = ['chung', 'hong'].find(s => own[s] >= rules.golden.winPoints);", "const ptOver = ['chung', 'hong'].find(s => score[s] >= rules.golden.winPoints);"]]],
  ['平分比較順序顛倒', [['for (const c of list || []) {', 'for (const c of [...(list || [])].reverse()) {']]],
  ['adjust 不檢查負數', [['if (score[p.to] < 0) {', 'if (false) {']]],
  ['分差與減分上限同時成立時以 PTG 為準', [["if (gjOver) over = { winner: other(gjOver), method: 'PUN', criteria: null };\n          else if (rules.gap != null && Math.abs(diff) >= rules.gap)", "if (rules.gap != null && Math.abs(diff) >= rules.gap) over = { winner: diff > 0 ? 'chung' : 'hong', method: 'PTG', criteria: null };\n          else if (gjOver)"]]],
  ['黃金回合減分用 > 而不是 ≥', [["const gjOver = ['chung', 'hong'].find(s => gj[s] >= rules.golden.loseGamjeom);", "const gjOver = ['chung', 'hong'].find(s => gj[s] > rules.golden.loseGamjeom);"]]],
  ['踢中頭部次數也算正拳', [["headCount: () => tally(x => (x.e.kind === 'score' && x.e.technique !== PUNCH && x.e.target === 'head'", "headCount: () => tally(x => (x.e.kind === 'score' && x.e.target === 'head'"]]],
  ['回合結束後的修正不計分', [["(e.kind !== 'adjust' && isNum(rm.tEnd)", "(isNum(rm.tEnd)"]]],
];

test('跆拳道：故意改壞 rules.js 的每一處，檢查都會抓到', async () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkd-mut-'));
  try {
    for (const [k, [name, pairs]] of MUTANTS.entries()) {
      let mutated = src;
      for (const [from, to] of pairs) { assert.ok(mutated.includes(from), `找不到要改壞的地方（${name}）：rules.js 改過了，請更新這個測試`); mutated = mutated.replace(from, to); }
      mutated = mutated.replace("from './vocab.js'", `from '${VOCAB}'`);
      const file = path.join(dir, `rules-${k}.mjs`);
      fs.writeFileSync(file, mutated);
      const mod = await import(pathToFileURL(file).href);
      let errs;
      try { errs = [...handChecks(mod.scoreTimeline), ...propertyChecks(mod.scoreTimeline, 80, 11)]; } catch (e) { errs = [String(e)]; }
      assert.ok(errs.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
