// 軟式網球規則引擎的「故意改壞」測試（規格 6.2）：把 rules.js 的某一處改壞，寫成暫存檔載入，
// 手算序列或隨機比賽的性質檢查一定要抓到（至少一項不符合）。改壞的地方找不到時測試失敗（表示 rules.js 改過、這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { handChecks, propertyChecks } from './soft-tennis-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '../../js/sports/soft-tennis/rules.js');
const VOCAB = pathToFileURL(path.join(here, '../../js/sports/soft-tennis/vocab.js')).href;

const MUTANTS = [
  ['平分門檻（2-2 就算平分）', 'if (sv >= 3 && rv >= 3) {', 'if (sv >= 2 && rv >= 2) {'],
  ['決勝局目標 6 分', 'const target = final ? 7 : 4;', 'const target = final ? 6 : 4;'],
  ['決勝局換邊週期（每 3 分）', "(points.Us + points.Opp) % 4 === 2) endChangeAfter = true;", "(points.Us + points.Opp) % 3 === 2) endChangeAfter = true;"],
  ['發球區從左區開始', "const serveCourt = n % 2 === 0 ? 'right' : 'left';", "const serveCourt = n % 2 === 0 ? 'left' : 'right';"],
  ['決勝局順序環 X0 X1 Y0 Y1', 'const ring = [[X, order[X][0]], [Y, order[Y][0]], [X, order[X][1]], [Y, order[Y][1]]];', 'const ring = [[X, order[X][0]], [X, order[X][1]], [Y, order[Y][0]], [Y, order[Y][1]]];'],
  ['同隊每 1 分就換人', ': Math.floor(n / 2) % 2;\n    return { team: X, server: order[X][idx] };', ': n % 2;\n    return { team: X, server: order[X][idx] };'],
  ['接發者取另一區', "receiver = dbl ? recv[rt][serveCourt] : playersOf(rt, disc)[0];", "receiver = dbl ? recv[rt][serveCourt === 'right' ? 'left' : 'right'] : playersOf(rt, disc)[0];"],
  ['最後一局判定差一局', 'games.Us === need - 1 && games.Opp === need - 1;', 'games.Us === need - 2 && games.Opp === need - 2;'],
  ['一般局換邊在偶數局', "if (sc.endChange === 'odd' && game % 2 === 1) endChangeAfter = true;", "if (sc.endChange === 'odd' && game % 2 === 0) endChangeAfter = true;"],
  ['局與局之間不交替發球', "X = g.serveTeam === 'Us' || g.serveTeam === 'Opp' ? g.serveTeam : prevX ? other(prevX) : 'Us';", "X = g.serveTeam === 'Us' || g.serveTeam === 'Opp' ? g.serveTeam : prevX ? prevX : 'Us';"],
  ['賽末點＝局點', 'const matchPointFor = gamePointFor && games[gamePointFor] + 1 >= need ? gamePointFor : null;', 'const matchPointFor = gamePointFor;'],
];

test('軟式網球：故意改壞 rules.js 的每一處，檢查都會抓到', async () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mut-'));
  try {
    for (const [name, from, to] of MUTANTS) {
      assert.ok(src.includes(from), `找不到要改壞的地方（${name}）：rules.js 改過了，請更新這個測試`);
      const mutated = src.replace(from, to).replace("from './vocab.js'", `from '${VOCAB}'`);
      const file = path.join(dir, `rules-${MUTANTS.findIndex(m => m[0] === name)}.mjs`);
      fs.writeFileSync(file, mutated);
      const mod = await import(pathToFileURL(file).href);
      const errs = [...handChecks(mod.scoreTimeline), ...propertyChecks(mod.scoreTimeline, 60, 101)];
      assert.ok(errs.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
