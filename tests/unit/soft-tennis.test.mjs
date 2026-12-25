// 軟式網球（js/sports/soft-tennis/）的單元測試：manifest、規則引擎（手算序列＋300 場隨機比賽）、推導、統計、匯出、匯入、示範資料。
// 預期值是照規格手算後直接寫死的。故意改壞的測試在 soft-tennis-mutation.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/soft-tennis/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';
import { scoreTimeline, matchState, gameScores, timelineIssues, callOf } from '../../js/sports/soft-tennis/rules.js';
import { createMatch, validateMatch, parseMatchJson, VERSION } from '../../js/sports/soft-tennis/model.js';
import { deriveMatch, suggestFormation, roleOf } from '../../js/sports/soft-tennis/derive.js';
import { computeStats } from '../../js/sports/soft-tennis/stats.js';
import { RALLY_FIELDS, RALLY_EXTRA_FIELDS, SHOT_FIELDS, ralliesCsv, shotsCsv, matchJson, summaryText } from '../../js/sports/soft-tennis/export.js';
import { makeDemoMatch, DEMO_SEED } from '../../js/sports/soft-tennis/demo.js';
import { handChecks, propertyChecks } from './soft-tennis-checks.mjs';

const W = (s) => [...s].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));

test('soft-tennis：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'soft-tennis');
  assert.equal(getSport('soft-tennis'), manifest);
});

test('規則：手算序列（第 1 局 4-2、平分後 6-4、決勝局 16 分的發球者與換邊、一局一人發完、單打、決勝局照一般局）', () => {
  assert.deepEqual(handChecks(scoreTimeline), []);
});

test('規則：300 場隨機比賽的性質', () => {
  assert.deepEqual(propertyChecks(scoreTimeline, 300, 1), []);
});

test('規則：報分字串', () => {
  assert.equal(callOf(0, 0, false), '0-0');
  assert.equal(callOf(3, 2, false), '3-2');
  assert.equal(callOf(3, 3, false), '平分');
  assert.equal(callOf(5, 4, false), '發球方領先');
  assert.equal(callOf(4, 5, false), '接發方領先');
  assert.equal(callOf(6, 6, true), '6-6');
});

test('規則：手動指定發球者與接發者，之後從那裡接續', () => {
  const m = createMatch({ discipline: 'MD', rallies: [{ winner: 'Us' }, { winner: 'Us', override: { server: 'B', receiver: '1' } }, { winner: 'Us' }, { winner: 'Us' }] });
  const tl = scoreTimeline(m);
  assert.equal(tl[1].server, 'B'); assert.equal(tl[1].receiver, '1'); assert.equal(tl[1].serveCourt, 'left');
  // 指定之後順序變成 [B, A]：第 3 分（n=2）輪到 A；接發站位對調：右區 2、左區 1
  assert.equal(tl[2].server, 'A'); assert.equal(tl[2].receiver, '2');
  assert.equal(tl[3].receiver, '1');
});

test('規則：重打、沒填得分方不改變狀態；比賽結束後的分被標出來；精華剪輯比分未知', () => {
  const m = createMatch({ discipline: 'MS', scoring: { games: 3 }, rallies: [...W('UUUU' + 'UUUU'), { winner: 'Us' }, { kind: 'let' }] });
  const tl = scoreTimeline(m);
  assert.ok(tl[7].matchOver && tl[8].afterMatch);
  assert.ok(timelineIssues(m).some(x => x.index === 8));
  const m2 = createMatch({ discipline: 'MD', rallies: [{ winner: 'Us' }, { kind: 'let' }, { winner: null }, { winner: 'Us' }] });
  assert.deepEqual(scoreTimeline(m2).map(e => e.callBefore), ['0-0', '1-0', '1-0', '1-0']);
  const m3 = createMatch({ discipline: 'MD', edited: true, rallies: [{ winner: 'Us', override: { server: '2' } }, { winner: 'Opp' }] });
  const t3 = scoreTimeline(m3);
  assert.ok(t3.every(e => !e.scoreKnown && e.callBefore == null));
  assert.equal(t3[0].serveTeam, 'Opp'); assert.equal(t3[1].serveTeam, 'Opp');
  assert.equal(matchState(createMatch({ rallies: W('UUUU') })).game, 2);
});

test('推導：雙發失誤、接發球失誤、截擊失誤；位置角色與隊形建議', () => {
  const m = createMatch({ discipline: 'MD', rallies: [
    { serveNo: 2, shots: [{ type: '上手平擊', endZone: 'NET' }] },
    { shots: [{}, { type: '接發球', endZone: 'OUT' }] },
    { shots: [{}, {}, { type: '正拍截擊', endZone: 'NET' }] },
    { winner: 'Us', shots: [{ player: 'A', startZone: 8 }, { startZone: 8 }, { player: 'B', startZone: 2 }, { startZone: 7 }, { player: 'A', startZone: 9, endZone: 5 }] },
  ] });
  const d = deriveMatch(m);
  assert.equal(d[0].errorReason.v, '雙發失誤'); assert.equal(d[0].winner.v, 'Opp');
  assert.equal(d[1].errorReason.v, '接發球失誤'); assert.equal(d[1].winner.v, 'Us');
  assert.equal(d[2].errorReason.v, '截擊失誤');
  assert.deepEqual(d[3].shots.map(s => s.role), ['後衛', '後衛', '前衛', '後衛', '後衛']);
  assert.equal(d[3].formation.Us.v, '雁行陣（一前一後）');
  assert.equal(d[3].formation.Opp.v, null);
  assert.equal(roleOf(null), null);
  assert.equal(suggestFormation([], 'Us', false), null);
});

test('統計：手寫小比賽逐項核對分子分母', () => {
  const m = createMatch({ discipline: 'MD', rallies: [
    { winner: 'Us', serveNo: 1, shots: [{ startZone: 8 }, { startZone: 8 }, { player: 'B', startZone: 2, type: '攔截（前衛搶截）', endZone: 5 }] },   // R001 我方發（右）一發得分，B 攔截得分
    { winner: 'Opp', serveNo: 2, errorReason: '雙發失誤' },                                                                                   // R002 我方雙發失誤
    { winner: 'Us', serveNo: 1 },                                                                                                           // R003 一發得分
    { winner: 'Us', serveNo: 2 },                                                                                                           // R004 二發得分 → 3-1
    { winner: 'Us' },                                                                                                                       // R005 3-1 局點 → 4-1 保發
    { winner: 'Opp' }, { winner: 'Us' },                                                                                                    // 第 2 局對方發
  ] });
  const st = computeStats(m);
  assert.deepEqual([st.serve.firstIn.n, st.serve.firstIn.d], [2, 4]);
  assert.deepEqual([st.serve.firstWin.n, st.serve.firstWin.d], [2, 2]);
  assert.deepEqual([st.serve.secondWin.n, st.serve.secondWin.d], [1, 2]);
  assert.deepEqual(st.serve.doubleFaults.Us, ['R002']);
  assert.deepEqual([st.serve.right.n, st.serve.right.d], [3, 3]);
  assert.deepEqual(st.overview.held, { Us: 1, Opp: 0 });
  assert.deepEqual([st.key.gamePoint.n, st.key.gamePoint.d], [1, 1]);
  assert.deepEqual(st.net.B.volleyWinners, ['R001']);
  assert.equal(st.net.B.netShots, 1);
  assert.deepEqual([st.netInvolvement.n, st.netInvolvement.d], [1, 1]);
  assert.deepEqual([st.receive.A.win.n, st.receive.A.win.d], [0, 1]);
  assert.deepEqual([st.receive.B.win.n, st.receive.B.win.d], [1, 1]);
  assert.deepEqual(st.lengths.map(b => b.n), [0, 1, 0, 0]);
  assert.equal(computeStats(m, { serve: 'Opp' }).overview.points, 2);
  // 保住／被破跟著篩選：只看第 2 局（還沒打完）、只看對方發球 → 我方沒有保住的發球局
  assert.deepEqual(computeStats(m, { game: 2 }).overview.held, { Us: 0, Opp: 0 });
  assert.deepEqual(computeStats(m, { serve: 'Opp' }).overview.held, { Us: 0, Opp: 0 });
});

test('匯出：CSV 表頭逐字相符、跳脫與公式開頭', () => {
  assert.deepEqual(RALLY_FIELDS, ['Game_No', 'Game_Score', 'Games_Score', 'Rally_ID', 'Serve_Team', 'Server', 'Serve_Court', 'Serve_No', 'Receiver', 'Total_Shots', 'Duration_Sec', 'Winner', 'End_Type', 'Error_Reason', 'Key_Player']);
  assert.deepEqual(RALLY_EXTRA_FIELDS, ['Final_Game', 'Game_Point', 'Match_Point', 'Formation_Us', 'Formation_Opp', 'Start_Time', 'End_Time', 'Note', 'Points_Us_Before', 'Points_Opp_Before', 'Games_Us_Before', 'Games_Opp_Before']);
  assert.deepEqual(SHOT_FIELDS, ['Rally_ID', 'Shot_No', 'Hitter', 'Role', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Hand', 'Direction', 'Initiative', 'Time_Sec']);
  const m = createMatch({ discipline: 'MD', rallies: [{ winner: 'Us', serveNo: 1, note: '+1,"好"', shots: [{ t: 2, type: '上手平擊', startZone: 8 }] }] });
  const lines = ralliesCsv(m).split('\r\n');
  assert.ok(lines[0].startsWith('\uFEFFGame_No,Game_Score,'));
  assert.equal(lines[1], `1,0-0,0-0,R001,Us,Us_A,右,1,Opp_1,1,,Us,,,,0,,,,,,,"'+1,""好""",0,0,0,0`);
  const un = ralliesCsv(createMatch({ discipline: 'MD', rallies: [{ shots: [{}, { endZone: 'NET' }] }] })).split('\r\n')[1].split(',');
  assert.deepEqual([un[11], un[12], un[13]], ['', '', '']);
  assert.equal(shotsCsv(m).split('\r\n')[1], 'R001,1,Us_A,後衛,8,,上手平擊,,,相持,2');
});

test('匯入：JSON 來回相同；竄改過的檔案被拒絕並有中文原因', () => {
  const m = makeDemoMatch();
  const back = parseMatchJson(matchJson(m));
  assert.ok(back.ok, back.errors.join('；'));
  assert.deepEqual(back.match, m);
  const base = JSON.parse(matchJson(createMatch({ rallies: W('UO') })));
  const bad = [
    ['不是 JSON', 'x'], ['物件以外', '"str"'], ['別的運動', JSON.stringify({ ...base, sport: 'pickleball' })], ['較新的版本', JSON.stringify({ ...base, version: VERSION + 1 })],
    ['局數制', JSON.stringify({ ...base, meta: { ...base.meta, scoring: { games: 4 } } })], ['發球次數', JSON.stringify({ ...base, rallies: [{ serveNo: 3 }] })],
    ['隊形', JSON.stringify({ ...base, rallies: [{ formation: { Us: '菱形' } }] })], ['發球順序', JSON.stringify({ ...base, games: [{ no: 1, serveOrder: { Us: ['A', 'A'] } }] })],
    ['手動發球者', JSON.stringify({ ...base, rallies: [{ override: { server: 'Z' } }] })], ['開始比分已分勝負', JSON.stringify({ ...base, meta: { ...base.meta, startState: { game: 1, games: { us: 0, opp: 0 }, points: { us: 4, opp: 0 } } } })],
  ];
  for (const [name, text] of bad) {
    const r = parseMatchJson(text);
    assert.equal(r.ok, false, `${name} 應該被拒絕`);
    assert.ok(/[\u4e00-\u9fff]/.test(r.errors[0] || ''), `${name} 要有中文原因`);
  }
  assert.equal(validateMatch(undefined).ok, false);
});

test('示範資料：同一個種子相同、通過 timelineIssues、打完整場、一發進球率在合理範圍', () => {
  const a = makeDemoMatch(DEMO_SEED);
  assert.deepEqual(a, makeDemoMatch(DEMO_SEED));
  assert.deepEqual(timelineIssues(a), []);
  assert.ok(scoreTimeline(a).at(-1).matchOver);
  assert.ok(gameScores(a).length >= 4);
  const st = computeStats(a);
  assert.ok(st.serve.firstIn.p > 0.5 && st.serve.firstIn.p < 0.95, String(st.serve.firstIn.p));
  assert.match(summaryText(a), /模擬資料/);
});
