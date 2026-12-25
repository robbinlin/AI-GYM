// 匹克球規則引擎的「故意改壞」測試（規格 6.2）：把 rules.js 的某一處改壞，寫成暫存檔載入，
// 手算序列或隨機比賽的性質檢查一定要抓到（至少一項不符合）。改壞的地方找不到時測試失敗（表示 rules.js 改過、這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { handChecks, propertyChecks } from './pickleball-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '../../js/sports/pickleball/rules.js');
const VOCAB = pathToFileURL(path.join(here, '../../js/sports/pickleball/vocab.js')).href;

const MUTANTS = [
  ['局開始 serverNo = 1', 'serverNo = sc.firstTurnSingleServer ? 2 : 1;', 'serverNo = sc.firstTurnSingleServer ? 1 : 1;'],
  ['第 2 發球員輸了不換發球權', 'if (dbl && serverNo === 1) { server = partnerOf', 'if (dbl && serverNo >= 1) { server = partnerOf'],
  ['換發球權後由左區的人發', "sideOutAfter = true; turnFresh = true; firstTurn = false; if (dbl) { server = rightOf(serveTeam); serverNo = 1; }", "sideOutAfter = true; turnFresh = true; firstTurn = false; if (dbl) { server = playerAt(serveTeam, 'left'); serverNo = 1; }"],
  ['接發方也互換（位置看總分）', "const even = sc.mode === 'sideout' ? score[team] % 2 === 0", "const even = sc.mode === 'sideout' ? (score.Us + score.Opp) % 2 === 0"],
  ['接發方得分', 'pointScored = 0;\n          if (dbl && serverNo === 1)', 'pointScored = 0; score[w]++;\n          if (dbl && serverNo === 1)'],
  ['位置奇偶反了', "const even = sc.mode === 'sideout' ? score[team] % 2 === 0", "const even = sc.mode === 'sideout' ? score[team] % 2 === 1"],
  ['凍結條件寫反', 'const frozen = sc.rallyFreezeAt != null && score[w] >= sc.rallyFreezeAt && w !== serveTeam;', 'const frozen = sc.rallyFreezeAt != null && score[w] >= sc.rallyFreezeAt && w === serveTeam;'],
  ['決勝局換邊分數差一分', 'if (mb < sc.endChangeAt && ma >= sc.endChangeAt)', 'if (mb < sc.endChangeAt + 1 && ma >= sc.endChangeAt + 1)'],
  ['局點領先 1 分就結束', "if (score[t] >= points && score[t] - score[other(t)] >= 2) return t;", "if (score[t] >= points && score[t] - score[other(t)] >= 1) return t;"],
  ['單打發球區看接發方分數', "(score[team] % 2 === 0 ? 'right' : 'left'));\n  const playerAt", "(score[other(team)] % 2 === 0 ? 'right' : 'left'));\n  const playerAt"],
  ['手動指定第幾發球員被忽略', 'if (sc.mode === \'sideout\' && dbl && (o.serverNo === 1 || o.serverNo === 2)) serverNo = o.serverNo;', 'if (false) serverNo = o.serverNo;'],
  ['每球得分制手動指定不回推站位', 'if (!edited && sc.mode === \'rally\' && dbl && parityServer(serveTeam) !== o.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);', ''],
  ['發球輪第一分手動指定不回推站位', 'if (!edited && sc.mode === \'sideout\' && dbl && turnFresh && rightOf(serveTeam) !== o.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);', ''],
  ['新的一局不重設發球輪第一分', 'turnFresh = true; firstTurn = true;\n      pendingNewGame = false;', 'firstTurn = true;\n      pendingNewGame = false;'],
  ['中途開始 0-0 指定發球者不回推站位', 'if (sc.mode === \'sideout\' && dbl && turnFresh && rightOf(serveTeam) !== ss.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);', ''],
  ['賽末點＝局點', 'const matchPointFor = gamePointFor && games[gamePointFor] + 1 >= need ? gamePointFor : null;', 'const matchPointFor = gamePointFor;'],
];

test('匹克球：故意改壞 rules.js 的每一處，檢查都會抓到', async () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-mut-'));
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
