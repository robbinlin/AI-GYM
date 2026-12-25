// 桌球規則引擎的「故意改壞」測試（規格 10.1）：把 rules.js／derive.js／vocab.js 的某一處改錯，
// 對改錯的版本跑同一組檢查（手算序列、三段法、60 場隨機比賽的性質），每一處都要有檢查失敗。
// 改錯的副本寫在系統暫存資料夾（不在版本庫裡），測完刪掉。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rng } from '../../js/sports/shared/rng.js';
import { handSequences, deriveChecks, propertySuite, reviewSequences, CheckError } from './table-tennis-checks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '../../js/sports/table-tennis');
const SHARED = pathToFileURL(join(here, '../../js/sports/shared')).href + '/';
const root = mkdtempSync(join(tmpdir(), 'tt-mut-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** 每一處：{ name, file, from, to }。from 必須在檔案裡恰好出現一次。 */
const MUTATIONS = [
  { name: '平分門檻寫成 points（應為 points−1）', file: 'rules.js', from: 'export const deuceTotal = (sc) => 2 * (sc.points - 1);', to: 'export const deuceTotal = (sc) => 2 * sc.points;' },
  { name: '決勝局先換接發再換發', file: 'rules.js',
    from: `        if (expediteOn || turnIndex(n + 1, sc) !== turnIndex(n, sc)) {
          const nx = rotate(gs, disc);
          gs.server = nx.server; gs.receiver = nx.receiver;
        }
        // 決勝局：第一次有一方到 decidingSwitchAt 分時，先照換發算出下一球，再把接發者換成他的搭檔（只做一次）
        if (gs.deciding && !gs.switched && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt) {
          gs.receiver = partner(gs.receiver, disc);
          gs.switched = true;
          e.endsSwitchedAfter = true;
        }`,
    to: `        if (gs.deciding && !gs.switched && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt) {
          gs.receiver = partner(gs.receiver, disc);
          gs.switched = true;
          e.endsSwitchedAfter = true;
        }
        if (expediteOn || turnIndex(n + 1, sc) !== turnIndex(n, sc)) {
          const nx = rotate(gs, disc);
          gs.server = nx.server; gs.receiver = nx.receiver;
        }` },
  { name: '下一局的接發者取錯人（取順序環的下一位）', file: 'rules.js', from: 'return person(ring[(k + 3) % 4]);', to: 'return person(ring[(k + 1) % 4]);' },
  { name: 'let 算進總分', file: 'rules.js', from: "const counts = kind !== 'let' && !!winner;", to: "const counts = kind === 'let' ? true : !!winner;" },
  { name: 'serveNo 從 0 起算', file: 'rules.js', from: 'return n < deuceTotal(sc) ? (n % sc.serveEvery) + 1 : 1;', to: 'return n < deuceTotal(sc) ? (n % sc.serveEvery) : 1;' },
  { name: '三段法把第 n+1 拍算成第 n 拍', file: 'derive.js', from: "if (isZone(last.endZone)) return { [winner]: phaseOf(n), [loser]: phaseOf(n + 1), how: 'in' };", to: "if (isZone(last.endZone)) return { [winner]: phaseOf(n), [loser]: phaseOf(n), how: 'in' };" },
  { name: '一局領先 1 分就結束', file: 'rules.js', from: 'export const gameWon = (a, b, sc) => a >= sc.points && a - b >= 2;', to: 'export const gameWon = (a, b, sc) => a >= sc.points && a - b >= 1;' },
  { name: '下一局的先發隊伍沒有交替', file: 'rules.js', from: 'const firstTeam = other(prev.firstTeam);', to: 'const firstTeam = prev.firstTeam;' },
  { name: '換發時新接發者取成舊接發者的搭檔', file: 'rules.js', from: 'const rotate = (st, disc) => ({ server: st.receiver, receiver: partner(st.server, disc) });', to: 'const rotate = (st, disc) => ({ server: st.receiver, receiver: partner(st.receiver, disc) });' },
  { name: '幾局幾勝用 floor', file: 'vocab.js', from: 'export const gamesToWin = (bestOf) => Math.ceil(bestOf / 2);', to: 'export const gamesToWin = (bestOf) => Math.floor(bestOf / 2) + (bestOf === 1 ? 1 : 0);' },
  { name: '決勝局每次到分數都換接發（沒有只做一次）', file: 'rules.js', from: 'if (gs.deciding && !gs.switched && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt) {', to: 'if (gs.deciding && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt) {' },
  { name: '雙打回合內的擊球順序把兩位搭檔對調', file: 'derive.js', from: '? [tl.server, tl.receiver, partner(tl.server, discipline), partner(tl.receiver, discipline)]', to: '? [tl.server, tl.receiver, partner(tl.receiver, discipline), partner(tl.server, discipline)]' },
  // 第 1 輪審查（findings 4、8）補的：
  { name: '第 1 球 override 不改這一局的先發隊伍（修正前的行為）', file: 'rules.js', from: 'if (!expediteOn) gs.firstTeam = turnIndex(n0, sc) % 2 === 0 ? server.team : other(server.team);', to: '' },
  { name: '中途開始時不管第幾輪都當成先發隊伍', file: 'rules.js', from: 'const firstTeam = turnIndex(n, sc) % 2 === 0 ? server.team : other(server.team);', to: 'const firstTeam = server.team;' },
  { name: '賽末點多算一局', file: 'rules.js', from: 'if (games[k] + 1 >= toWin) e.matchPointFor', to: 'if (games[k] + 2 >= toWin) e.matchPointFor' },
  { name: '關鍵分用 > 而不是 ≥', file: 'rules.js', from: 'isKeyPoint: Math.max(pts.us, pts.opp) >= sc.keyPointFrom,', to: 'isKeyPoint: Math.max(pts.us, pts.opp) > sc.keyPointFrom,' },
  { name: '新的一局關掉輪換發球法', file: 'rules.js', from: '          gs = initGame(prev);', to: '          gs = initGame(prev); expediteOn = false;' },
  { name: '平分後仍每 serveEvery 球換發', file: 'rules.js', from: 'return n < D ? Math.floor(n / sc.serveEvery) : D / sc.serveEvery + (n - D);', to: 'return Math.floor(n / sc.serveEvery);' },
];

let seq = 0;
/** 把桌球的頂層模組複製到暫存資料夾（../shared/ 改成指向真正的共用模組），套用一處改錯，回傳模組包。 */
async function loadMutant(mut) {
  const d = mkdtempSync(join(root, `m${seq++}-`));
  for (const f of readdirSync(SRC).filter(f => f.endsWith('.js'))) {
    let s = readFileSync(join(SRC, f), 'utf8').replaceAll("from '../shared/", `from '${SHARED}`);
    if (mut && f === mut.file) {
      const count = s.split(mut.from).length - 1;
      assert.equal(count, 1, `「${mut.name}」的原文在 ${f} 裡出現 ${count} 次（要恰好 1 次）`);
      s = s.replace(mut.from, mut.to);
    }
    writeFileSync(join(d, f), s);
  }
  const imp = (f) => import(pathToFileURL(join(d, f)).href);
  return { rules: await imp('rules.js'), derive: await imp('derive.js'), model: await imp('model.js'), vocab: await imp('vocab.js'), rng };
}
/** 跑整組檢查；回傳第一個失敗的訊息（全過回傳 null）。 */
function runChecks(M) {
  try {
    handSequences(M);
    reviewSequences(M);
    deriveChecks(M);
    propertySuite(M, 60, 5000);
    return null;
  } catch (e) {
    if (e instanceof CheckError || e instanceof Error) return e.message;
    throw e;
  }
}

test('table-tennis 故意改壞：沒改的副本全部通過（確定是改錯才失敗）', async () => {
  assert.equal(runChecks(await loadMutant(null)), null);
});
for (const mut of MUTATIONS) {
  test(`table-tennis 故意改壞：${mut.name} → 檢查要失敗`, async () => {
    const msg = runChecks(await loadMutant(mut));
    assert.ok(msg, `改成「${mut.name}」之後所有檢查仍然通過`);
  });
}
test('table-tennis 故意改壞：至少 8 處', () => { assert.ok(MUTATIONS.length >= 8); });
