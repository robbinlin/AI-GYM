// 羽球模組（js/sports/badminton/）的單元測試。
// 預期值都是照規格手算後直接寫死在測試裡，不是呼叫程式算出來再比對自己。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../../js/sports/badminton/vocab.js';
import { directionOf, zoneToScreen, screenToZone, endZoneLabel, zoneLateral, isMiddle, zoneCol } from '../../js/sports/badminton/zones.js';
import { createMatch, makeMatchId, validateMatch, addRally, removeRally, updateRally, addShot, removeShot, updateShot, setGameStart, syncMatch, VERSION } from '../../js/sports/badminton/model.js';
import { scoreTimeline, timelineIssues, matchState, gameScores, setScoreStr, serverInfoStr, receiverInfoStr, isGameWon, scoringOf } from '../../js/sports/badminton/rules.js';
import { deriveShots, deriveRally, deriveMatch, suggestInitiative, suggestOutcome, suggestPattern, transitionCount, longestRun, rallyDuration, winningShotIndex } from '../../js/sports/badminton/derive.js';
import { computeStats } from '../../js/sports/badminton/stats.js';
import { RALLY_FIELDS, SHOT_FIELDS, rallyRow, rallyRowWithSource, rallyRows, shotRows, ralliesCsv, shotsCsv, matchJson, parseMatchJson, summaryText, csvCell } from '../../js/sports/badminton/export.js';
import { buildReplay, sampleReplay, zonePoint, COURT, FLIGHT_SEC } from '../../js/sports/badminton/replay.js';
import { makeDemoMatch, demoSummary, DEMO_SEED } from '../../js/sports/badminton/demo.js';

// ---------- 小工具 ----------
/** 從原始物件建立比賽（走 validateMatch，和匯入同一條路）。 */
function build(raw) {
  const r = validateMatch({ version: 1, ...raw, meta: { discipline: 'WD', ...(raw.meta || {}) } });
  assert.ok(r.ok, `建立失敗：${r.errors.join('；')}`);
  return r.match;
}
/** 只有得分方的回合序列（只記回合模式）。w：字串，U＝我方得分、O＝對方得分。 */
const winners = (w) => [...w].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));
const rep = (s, n) => s.repeat(n);
/** 一拍。 */
const S = (player, type, startZone, extra = {}) => ({ player, type, startZone, ...extra });

// =====================================================================
// 選項表
// =====================================================================
test('選項：雙打與單打的球種、失分原因、責任人、主導態勢各自正確', () => {
  assert.deepEqual(V.shotTypes('WD'), ['發短', '發偷後場', '接發撲', '接發推', '接發放', '接發挑', '重殺', '點殺', '劈吊', '滑板', '封網撲球', '平抽', '平擋', '彈後場', '高遠球', '防守挑球', '接殺擋網', '網前放網', '勾對角', '其他']);
  assert.deepEqual(V.shotTypes('MS'), ['發高遠', '發短', '發平快', '接發推', '接發放', '接發挑', '接發殺', '重殺', '點殺', '劈吊', '滑板', '撲球', '高遠球', '平高球', '吊球', '推球', '放網', '搓球', '勾對角', '挑球', '接殺擋網', '接殺挑', '平抽', '其他']);
  assert.deepEqual(V.errorReasons('XD'), ['下網', '出界', '發接發失誤', '搶球/讓球', '輪轉空檔', '體力下降', '其他']);
  assert.ok(!V.errorReasons('WS').includes('搶球/讓球') && !V.errorReasons('WS').includes('輪轉空檔'));
  assert.ok(V.errorReasons('WS').includes('步法不到位') && V.errorReasons('WS').includes('判斷失誤'));
  assert.deepEqual(V.keyPlayers('MD'), ['A', 'B', 'AB配合']);
  assert.deepEqual(V.keyPlayers('WS'), ['A']);
  assert.deepEqual(V.rallyPatterns('WD'), ['連貫下壓', '多拍拉吊', '防反逆轉', '前場快節奏']);
  assert.deepEqual(V.rallyPatterns('MS'), ['下壓進攻', '多拍拉吊', '防守反擊', '網前控制']);
  // 重殺和點殺／劈吊／滑板分開
  assert.ok(V.attackTypes('WD').includes('重殺') && V.attackTypes('WD').includes('點殺'));
});

test('選項：第 1 拍只有發球類；第 2 拍接發類在最前面、沒有發球類；第 3 拍以後沒有發球類', () => {
  assert.deepEqual(V.shotTypeOptions('WD', 1), [{ group: '發接發', types: ['發短', '發偷後場'] }]);
  const o2 = V.shotTypeOptions('WD', 2);
  assert.deepEqual(o2[0], { group: '發接發', types: ['接發撲', '接發推', '接發放', '接發挑'] });
  assert.ok(!o2.flatMap(g => g.types).includes('發短'));
  const o3 = V.shotTypeOptions('WD', 3).flatMap(g => g.types);
  assert.ok(!o3.includes('發短') && !o3.includes('發偷後場') && o3.includes('接發撲') && o3.includes('重殺'));
  assert.deepEqual(V.shotTypeOptions('WS', 1), [{ group: '發接發', types: ['發高遠', '發短', '發平快'] }]);
});

test('選項：拍數區間', () => {
  assert.deepEqual([1, 4, 5, 10, 11, 20, 21, 40].map(V.shotBin), ['1-4', '1-4', '5-10', '5-10', '11-20', '11-20', '21+', '21+']);
  assert.equal(V.shotBin(0), null); assert.equal(V.shotBin(null), null);
});

// =====================================================================
// 區域
// =====================================================================
test('區域：方向推導完整對照表（9×9，加上 OUT、NET、缺資料）', () => {
  // 列＝起點 1–9，欄＝落點 1–9。直＝直線、斜＝斜線、中＝中路。
  const T = {
    1: '斜中直斜中直斜中直', 2: '斜中斜斜中斜斜中斜', 3: '直中斜直中斜直中斜',
    4: '斜中直斜中直斜中直', 5: '斜中斜斜中斜斜中斜', 6: '直中斜直中斜直中斜',
    7: '斜中直斜中直斜中直', 8: '斜中斜斜中斜斜中斜', 9: '直中斜直中斜直中斜',
  };
  const word = { 直: '直線', 斜: '斜線', 中: '中路' };
  for (let s = 1; s <= 9; s++) for (let e = 1; e <= 9; e++) assert.equal(directionOf(s, e), word[T[s][e - 1]], `起點 ${s} 落點 ${e}`);
  for (let s = 1; s <= 9; s++) { assert.equal(directionOf(s, 'OUT'), null); assert.equal(directionOf(s, 'NET'), null); assert.equal(directionOf(s, null), null); }
  // 起點缺：落點在中路仍是中路，其餘空白
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(e => directionOf(null, e)), [null, '中路', null, null, '中路', null, null, '中路', null]);
  assert.ok(isMiddle(2) && isMiddle(5) && isMiddle(8) && !isMiddle(4));
});

test('區域：球場圖固定我方在下、對方在上；對方的左在畫面右邊', () => {
  assert.deepEqual(zoneToScreen('Us', 1), { r: 3, c: 0 });
  assert.deepEqual(zoneToScreen('Us', 9), { r: 5, c: 2 });
  assert.deepEqual(zoneToScreen('Opp', 1), { r: 2, c: 2 });   // 對方前左：靠網、畫面右邊
  assert.deepEqual(zoneToScreen('Opp', 7), { r: 0, c: 2 });   // 對方後左：對方底線、畫面右邊
  assert.deepEqual(zoneToScreen('Opp', 3), { r: 2, c: 0 });
  assert.deepEqual(zoneToScreen('Opp', 5), { r: 1, c: 1 });
  for (const team of ['Us', 'Opp']) for (let z = 1; z <= 9; z++) {
    const p = zoneToScreen(team, z);
    assert.deepEqual(screenToZone(p.r, p.c), { team, zone: z });
  }
  assert.equal(screenToZone(6, 0), null);
  // 世界座標的左右（3D 用）和畫面欄一致
  assert.equal(zoneLateral('Us', 7), -1); assert.equal(zoneLateral('Opp', 7), 1); assert.equal(zoneLateral('Opp', 9), -1);
  assert.deepEqual([1, 5, 9, 'OUT', 'NET', null].map(endZoneLabel), ['1', '5', '9', '出界', '掛網', '']);
});

// =====================================================================
// 比分與發球
// =====================================================================
test('雙打發球輪轉：手算 14 回合，逐回合核對比分、發球方、發球球員、站位、接發球員', () => {
  // 開局：我方 A 發球（右），對方 1 接發（右）。我方右 A／左 B，對方右 1／左 2。
  const m = build({ rallies: winners('UUOOUUOOOUOUUU') });
  const tl = scoreTimeline(m);
  const expected = [
    // Set_Score, 發球方, Server_Info, 接發球員與站位
    ['1_0-0', 'Us', 'A_右', '1_右'],   // R1 我方得分 → 我方 A、B 換位（右 B 左 A）
    ['1_1-0', 'Us', 'A_左', '2_左'],   // R2 我方得分 → 換位（右 A 左 B）
    ['1_2-0', 'Us', 'A_右', '1_右'],   // R3 對方得分 → 對方取得發球權，不換位
    ['1_2-1', 'Opp', '2_左', 'B_左'],  // R4 對方 1 分（奇數）左區是 2；對方得分 → 對方換位（右 2 左 1）
    ['1_2-2', 'Opp', '2_右', 'A_右'],  // R5 我方得分
    ['1_3-2', 'Us', 'B_左', '1_左'],   // R6 我方 3 分左區是 B；我方得分 → 換位（右 B 左 A）
    ['1_4-2', 'Us', 'B_右', '2_右'],   // R7 對方得分
    ['1_4-3', 'Opp', '1_左', 'A_左'],  // R8 對方得分 → 換位（右 1 左 2）
    ['1_4-4', 'Opp', '1_右', 'B_右'],  // R9 對方得分 → 換位（右 2 左 1）
    ['1_4-5', 'Opp', '1_左', 'A_左'],  // R10 我方得分
    ['1_5-5', 'Us', 'A_左', '1_左'],   // R11 對方得分
    ['1_5-6', 'Opp', '2_右', 'B_右'],  // R12 我方得分
    ['1_6-6', 'Us', 'B_右', '2_右'],   // R13 我方得分 → 換位（右 A 左 B）
    ['1_7-6', 'Us', 'B_左', '1_左'],   // R14
  ];
  assert.equal(tl.length, 14);
  expected.forEach(([ss, team, si, ri], i) => {
    assert.equal(setScoreStr(tl[i]), ss, `R${i + 1} 比分`);
    assert.equal(tl[i].serveTeam, team, `R${i + 1} 發球方`);
    assert.equal(serverInfoStr(tl[i]), si, `R${i + 1} 發球`);
    assert.equal(receiverInfoStr(tl[i]), ri, `R${i + 1} 接發`);
  });
  assert.deepEqual(tl[13].scoreAfter, { us: 8, opp: 6 });
  assert.deepEqual(timelineIssues(m), []);
  // 下一回合（還沒記）：我方 8 分右區，右邊是 A（R14 我方得分後 B 換到右邊？不：R14 前右 A 左 B，B 發球得分後換位 → 右 B 左 A）
  assert.deepEqual([matchState(m).next.server, matchState(m).next.serveSide, matchState(m).next.receiver], ['B', '右', '2']);
});

test('override：手動指定發球者與站位後，從那裡接著往下推', () => {
  const rallies = winners('UUOOUUO');
  rallies[3].override = { serveTeam: 'Opp', server: '1', serveSide: '左' };
  const tl = scoreTimeline(build({ rallies }));
  // R4 改成 1 在左區發球（右區是 2），接發是我方左區的 B；對方得分 → 換位（右 1 左 2）
  assert.deepEqual([tl[3].server, tl[3].serveSide, tl[3].receiver, tl[3].overridden], ['1', '左', 'B', true]);
  assert.deepEqual([tl[4].serveTeam, tl[4].server, tl[4].serveSide, tl[4].receiver], ['Opp', '1', '右', 'A']);
  // R6 我方 3 分左區是 B，接發是對方左區的 2
  assert.deepEqual([tl[5].serveTeam, tl[5].server, tl[5].serveSide, tl[5].receiver], ['Us', 'B', '左', '2']);

  // 只改發球方：R2 改成對方發球（對方 0 分 → 右區的 1；我方右區此時是 B）
  const r2 = winners('UOO');
  r2[1].override = { serveTeam: 'Opp' };
  const t2 = scoreTimeline(build({ rallies: r2 }));
  assert.deepEqual([t2[1].serveTeam, t2[1].server, t2[1].serveSide, t2[1].receiver], ['Opp', '1', '右', 'B']);
  // 對方得分 1-1 → 換位（右 2 左 1）；R3 對方 1 分左區是 1，接發我方左區的 A
  assert.deepEqual([t2[2].serveTeam, t2[2].server, t2[2].serveSide, t2[2].receiver], ['Opp', '1', '左', 'A']);
});

test('計分（21 分制）：21-19 結束；20 平後要領先 2 分；29 平後 30 分封頂', () => {
  const sc = scoringOf(build({}));
  assert.deepEqual(sc, { points: 21, cap: 30, keyPointFrom: 15 });
  assert.ok(isGameWon(21, 19, sc) && !isGameWon(21, 20, sc) && isGameWon(22, 20, sc) && isGameWon(30, 29, sc) && !isGameWon(29, 28, sc) && isGameWon(30, 28, sc));
  let tl = scoreTimeline(build({ rallies: winners(rep('O', 19) + rep('U', 21)) }));
  assert.equal(tl.at(-1).gameOver, true); assert.deepEqual(tl.at(-1).scoreAfter, { us: 21, opp: 19 });
  // 20 平 → 21-20 沒結束 → 22-20 結束
  tl = scoreTimeline(build({ rallies: winners(rep('U', 20) + rep('O', 20) + 'UU') }));
  assert.deepEqual(tl[40].scoreAfter, { us: 21, opp: 20 }); assert.equal(tl[40].gameOver, false);
  assert.deepEqual(tl[41].scoreAfter, { us: 22, opp: 20 }); assert.equal(tl[41].gameOver, true);
  // 20 平後一路平到 29 平，下一分 30-29 結束
  tl = scoreTimeline(build({ rallies: winners(rep('U', 20) + rep('O', 20) + rep('UO', 9) + 'U') }));
  assert.deepEqual(tl.at(-2).scoreAfter, { us: 29, opp: 29 }); assert.equal(tl.at(-2).gameOver, false);
  assert.deepEqual(tl.at(-1).scoreAfter, { us: 30, opp: 29 }); assert.equal(tl.at(-1).gameOver, true);
});

test('計分（15 分制）：14 平後要領先 2 分；20 平後 21 分封頂；關鍵分門檻預設 11', () => {
  const meta = { scoring: { points: 15 } };
  const m0 = build({ meta });
  assert.deepEqual(scoringOf(m0), { points: 15, cap: 21, keyPointFrom: 11 });
  let tl = scoreTimeline(build({ meta, rallies: winners(rep('U', 15)) }));
  assert.equal(tl[14].gameOver, true); assert.deepEqual(tl[14].scoreAfter, { us: 15, opp: 0 });
  tl = scoreTimeline(build({ meta, rallies: winners(rep('U', 14) + rep('O', 14) + 'UU') }));
  assert.equal(tl[28].gameOver, false); assert.deepEqual(tl[28].scoreAfter, { us: 15, opp: 14 });
  assert.equal(tl[29].gameOver, true);
  tl = scoreTimeline(build({ meta, rallies: winners(rep('U', 14) + rep('O', 14) + rep('OU', 6) + 'O') }));
  assert.deepEqual(tl.at(-2).scoreAfter, { us: 20, opp: 20 }); assert.equal(tl.at(-2).gameOver, false);
  assert.deepEqual(tl.at(-1).scoreAfter, { us: 20, opp: 21 }); assert.equal(tl.at(-1).gameOver, true);
  // 關鍵分：任一方 ≥ 11（這一回合開始前）
  tl = scoreTimeline(build({ meta, rallies: winners(rep('U', 12)) }));
  assert.deepEqual(tl.map(e => e.isKeyPoint), [...Array(11).fill(false), true]);
});

test('局與局之間：比分歸零、上一局贏方先發（球員沿用）、可以手動指定；兩勝後 matchOver，之後的回合標示出來', () => {
  const g1 = rep('O', 21), g2 = rep('U', 21), g3 = rep('U', 21);
  const m = build({ rallies: winners(g1 + g2 + g3 + 'U') });
  const tl = scoreTimeline(m);
  assert.equal(tl[20].gameOver, true); assert.equal(tl[20].matchOver, false);
  // 第 2 局：對方先發，球員沿用上一局開局時站右區的人（對方 1、我方 A）
  assert.deepEqual([tl[21].game, tl[21].scoreBefore, tl[21].serveTeam, tl[21].server, tl[21].serveSide, tl[21].receiver], [2, { us: 0, opp: 0 }, 'Opp', '1', '右', 'A']);
  assert.deepEqual(tl[21].gamesBefore, { us: 0, opp: 1 });
  // 第 3 局：我方先發，A（第 2 局開局時我方右區是 A）
  assert.deepEqual([tl[42].game, tl[42].serveTeam, tl[42].server, tl[42].receiver], [3, 'Us', 'A', '1']);
  assert.equal(tl[62].gameOver, true); assert.equal(tl[62].matchOver, true); assert.equal(tl[61].matchOver, false);
  assert.equal(tl[63].afterMatch, true); assert.equal(tl[63].game, 4);
  assert.deepEqual(gameScores(m).map(g => [g.us, g.opp, g.winner]), [[0, 21, 'Opp'], [21, 0, 'Us'], [21, 0, 'Us'], [1, 0, null]]);
  assert.ok(timelineIssues(m).some(s => s.includes('比賽已經結束後還有回合')));
  // 手動指定第 2 局由對方 2 發、我方 B 接
  const m2 = setGameStart(build({ rallies: winners(g1 + 'O') }), 2, { team: 'Opp', player: '2' }, { team: 'Us', player: 'B' });
  const t2 = scoreTimeline(m2);
  assert.deepEqual([t2[21].server, t2[21].receiver], ['2', 'B']);
  assert.equal(m2.rallies[21].game, 2);
});

test('沒記完的回合不改變比分與發球；自我檢查會抓到中間沒記完的回合', () => {
  const m = build({ rallies: [{ winner: 'Us' }, { winner: null }, { winner: 'Us' }] });
  const tl = scoreTimeline(m);
  assert.deepEqual(tl[1].scoreBefore, tl[1].scoreAfter);
  assert.deepEqual([tl[2].scoreBefore, tl[2].server, tl[2].serveSide], [{ us: 1, opp: 0 }, 'A', '左']);
  assert.ok(timelineIssues(m).some(s => s.includes('沒記完')));
});

test('單打：只有站位（奇偶），發球與接發一律是 A 與 1', () => {
  const m = build({ meta: { discipline: 'WS' }, rallies: winners('UUOOU') });
  const tl = scoreTimeline(m);
  assert.deepEqual(tl.map(e => [setScoreStr(e), serverInfoStr(e), receiverInfoStr(e)]), [
    ['1_0-0', 'A_右', '1_右'], ['1_1-0', 'A_左', '1_左'], ['1_2-0', 'A_右', '1_右'], ['1_2-1', '1_左', 'A_左'], ['1_2-2', '1_右', 'A_右'],
  ]);
  assert.deepEqual(m.meta.us.players, [{ id: 'A', name: '' }]);
  assert.deepEqual(timelineIssues(m), []);
});

// =====================================================================
// 逐拍推導
// =====================================================================
test('隊伍交替、單打球員自動帶入、落點自動帶入（最後一拍不帶入）', () => {
  let m = build({ rallies: [{ winner: 'Opp' }, { shots: [S('2', '發短', 1), S('A', '接發推', 3), S(null, '平抽', 5), S('B', '平擋', null, { endZone: 4 }), S('2', '平抽', 6)] }] });
  // 第 2 回合對方發球（第 1 回合對方得分）
  assert.deepEqual(m.rallies[1].shots.map(s => s.team), ['Opp', 'Us', 'Opp', 'Us', 'Opp']);
  assert.deepEqual(m.rallies[1].shots.map(s => s.no), [1, 2, 3, 4, 5]);
  const d = deriveShots(m, m.rallies[1], 'Opp');
  assert.deepEqual(d.map(s => s.endZone), [3, 5, null, 4, null]);   // 第 3 拍：下一拍沒起點 → 不帶；第 4 拍手填優先
  assert.deepEqual(d.map(s => s.endZoneSrc), ['auto', 'auto', null, 'manual', null]);
  assert.deepEqual(d.map(s => s.hitter), ['Opp_2', 'Us_A', 'Opp', 'Us_B', 'Opp_2']);
  assert.deepEqual(d.map(s => s.direction), ['直線', '中路', null, null, null]);   // 第 4 拍沒有起點、落點不在中路 → 空白
  // 單打：player 一律是 A／1
  m = build({ meta: { discipline: 'MS' }, rallies: [{ shots: [{ type: '發高遠' }, { type: '高遠球' }] }] });
  assert.deepEqual(m.rallies[0].shots.map(s => [s.team, s.player]), [['Us', 'A'], ['Opp', '1']]);
});

test('主動性與隊形建議：手動優先；相持沿用同隊上一拍的隊形，沒有就留空', () => {
  for (const t of ['重殺', '點殺', '劈吊', '滑板', '封網撲球', '撲球', '接發撲', '接發殺']) assert.equal(suggestInitiative(t), '主動', t);
  for (const t of ['防守挑球', '接殺擋網', '接殺挑', '接發挑', '挑球']) assert.equal(suggestInitiative(t), '被動', t);
  for (const t of ['發短', '平抽', '高遠球', '網前放網', '其他']) assert.equal(suggestInitiative(t), '相持', t);
  assert.equal(suggestInitiative(null), null);
  const m = build({ rallies: [{ shots: [
    S('A', '發短', 3), S('1', '接發挑', 3), S('B', '重殺', 8), S('2', '平擋', 5), S('A', '平抽', 5, { initiative: '被動' }),
    S('1', '平抽', 5), S('B', '平抽', 5, { formation: '輪轉過渡中' }), S('2', '平抽', 5),
  ] }] });
  const d = deriveShots(m, m.rallies[0], 'Us');
  assert.deepEqual(d.map(s => s.initiative), ['相持', '被動', '主動', '相持', '被動', '相持', '相持', '相持']);
  assert.deepEqual(d.map(s => s.initiativeSrc), ['auto', 'auto', 'auto', 'auto', 'manual', 'auto', 'auto', 'auto']);
  assert.deepEqual(d.map(s => s.formation), [null, '左右平行防守', '前後進攻', '左右平行防守', '左右平行防守', '左右平行防守', '輪轉過渡中', '左右平行防守']);
  // 單打沒有隊形
  const ms = build({ meta: { discipline: 'WS' }, rallies: [{ shots: [S('A', '發短', 3), S('1', '挑球', 3)] }] });
  assert.deepEqual(deriveShots(ms, ms.rallies[0], 'Us').map(s => s.formation), [null, null]);
});

test('Transition_Cnt：平行防守 → 前後進攻算一次，中間夾「輪轉過渡中」也算一次；單打改數被動 → 主動', () => {
  const f = (team, formation, initiative = null) => ({ team, formation, initiative });
  assert.equal(transitionCount([f('Us', '左右平行防守'), f('Opp', '前後進攻'), f('Us', '前後進攻')], true).count, 1);
  assert.equal(transitionCount([f('Us', '左右平行防守'), f('Us', '輪轉過渡中'), f('Us', '前後進攻')], true).count, 1);
  assert.equal(transitionCount([f('Us', '前後進攻'), f('Us', '左右平行防守'), f('Us', '前後進攻'), f('Opp', '左右平行防守'), f('Opp', '輪轉過渡中'), f('Opp', '前後進攻')], true).count, 2);
  // 對方的平行防守之後是我方的前後進攻：不同隊，不算
  assert.equal(transitionCount([f('Opp', '左右平行防守'), f('Us', '前後進攻')], true).count, 0);
  assert.equal(transitionCount([f('Us', '輪轉過渡中'), f('Us', '前後進攻')], true).count, 0);
  // 沒有隊形資料 → 用主動性
  const ini = [f('Us', null, '被動'), f('Opp', null, '主動'), f('Us', null, '相持'), f('Opp', null, '被動'), f('Us', null, '主動')];
  assert.deepEqual(transitionCount(ini, true), { count: 1, basis: 'initiative' });
  assert.deepEqual(transitionCount(ini, false), { count: 1, basis: 'initiative' });
  assert.equal(transitionCount([f('Us', '左右平行防守', '被動'), f('Us', '前後進攻', '主動')], false).basis, 'initiative');
});

test('得分方與結局建議：出界／下網／發接發失誤／主動得分；手動改了得分方就不帶不相符的建議', () => {
  const sh = (team, endZone) => ({ team, endZone });
  assert.deepEqual(suggestOutcome([sh('Us', 5), sh('Opp', 2), sh('Us', 'OUT')]), { winner: 'Opp', endType: '非受迫失誤', errorReason: '出界', error: true });
  assert.deepEqual(suggestOutcome([sh('Us', 5), sh('Opp', 2), sh('Us', 'NET')]), { winner: 'Opp', endType: '非受迫失誤', errorReason: '下網', error: true });
  assert.deepEqual(suggestOutcome([sh('Us', 5), sh('Opp', 'NET')]), { winner: 'Us', endType: '非受迫失誤', errorReason: '發接發失誤', error: true });
  assert.deepEqual(suggestOutcome([sh('Us', 'OUT')]), { winner: 'Opp', endType: '非受迫失誤', errorReason: '發接發失誤', error: true });
  assert.deepEqual(suggestOutcome([sh('Us', 5), sh('Opp', 7)]), { winner: 'Opp', endType: '主動得分', errorReason: null, error: false });
  assert.equal(suggestOutcome([sh('Us', null)]).winner, null);
  assert.equal(suggestOutcome([]).winner, null);
  // 手動：受迫失誤；責任人建議最後擊球的我方球員
  let m = build({ rallies: [{ shots: [S('A', '發短', 3), S('1', '接發推', 2), S('B', '平抽', 5, { endZone: 'OUT' })], endType: '受迫失誤' }] });
  let d = deriveRally(m, 0, scoreTimeline(m)[0]);
  assert.deepEqual([d.winner.v, d.winner.src, d.endType.v, d.endType.src, d.errorReason.v, d.keyPlayer.v, d.keyPlayer.src], ['Opp', 'auto', '受迫失誤', 'manual', '出界', 'B', 'auto']);
  // 手動指定得分方和建議不同 → 結局、失分原因、責任人都不自動帶
  m = build({ rallies: [{ shots: [S('A', '發短', 3), S('1', '接發推', 2), S('B', '平抽', 5, { endZone: 'OUT' })], winner: 'Us' }] });
  d = deriveRally(m, 0, scoreTimeline(m)[0]);
  assert.deepEqual([d.winner.v, d.winner.src, d.endType.v, d.errorReason.v, d.keyPlayer.v], ['Us', 'manual', null, null, null]);
  // 對方主動得分：責任人留空
  m = build({ rallies: [{ shots: [S('A', '發短', 3), S('1', '接發撲', 2, { endZone: 5 })], winner: 'Opp' }] });
  d = deriveRally(m, 0, scoreTimeline(m)[0]);
  assert.deepEqual([d.endType.v, d.keyPlayer.v], ['主動得分', null]);
});

test('主導態勢：每一條規則與先後順序', () => {
  const s = (team, type, initiative = V.ACTIVE_TYPES.includes(type) ? '主動' : V.PASSIVE_TYPES.includes(type) ? '被動' : '相持') => ({ team, type, initiative });
  // 1 防反逆轉：得分方連續 2 拍被動（接殺擋網、防守挑球），之後有主動（點殺），而且得分（同時也符合第 2 條，第 1 條優先）
  const r1 = [s('Us', '發短'), s('Opp', '接發推'), s('Us', '高遠球'), s('Opp', '重殺'), s('Us', '接殺擋網'), s('Opp', '重殺'), s('Us', '防守挑球'), s('Opp', '重殺'), s('Us', '點殺'), s('Opp', '平擋'), s('Us', '重殺')];
  assert.deepEqual(suggestPattern('WD', r1, 11, 'Us'), { pattern: '防反逆轉', rule: 'counter' });
  assert.deepEqual(suggestPattern('WS', r1, 11, 'Us'), { pattern: '防守反擊', rule: 'counter' });
  // 連續 2 拍被動但沒得分 → 不算第 1 條
  assert.notEqual(suggestPattern('WD', r1, 11, 'Opp').rule, 'counter');
  // 連續 2 拍被動、之後沒有主動，最後是對方自己失誤送分 → 不是逆轉（12 拍 → 第 4 條）
  const r1b = [s('Us', '發短'), s('Opp', '接發挑'), s('Us', '重殺'), s('Opp', '接殺擋網'), s('Us', '網前放網'), s('Opp', '防守挑球'), s('Us', '高遠球'), s('Opp', '高遠球'), s('Us', '高遠球'), s('Opp', '高遠球'), s('Us', '高遠球'), s('Opp', '高遠球')];
  assert.deepEqual(suggestPattern('WD', r1b, 12, 'Opp'), { pattern: '多拍拉吊', rule: 'long' });
  // 被動不連續 → 不是第 1 條；最後 3 拍我方有 重殺、點殺 → 第 2 條
  const r2 = [s('Us', '發短'), s('Opp', '接發推'), s('Us', '防守挑球'), s('Opp', '重殺'), s('Us', '平抽'), s('Opp', '平擋'), s('Us', '點殺'), s('Opp', '接殺擋網'), s('Us', '重殺')];
  assert.deepEqual(suggestPattern('WD', r2, 9, 'Us'), { pattern: '連貫下壓', rule: 'press' });
  assert.deepEqual(suggestPattern('MS', r2, 9, 'Us'), { pattern: '下壓進攻', rule: 'press' });
  // 3 前場快節奏：第 2 拍以後 7 拍有 4 拍是平抽擋與網前（平抽、平擋、網前放網、勾對角）
  const r3 = [s('Us', '發短'), s('Opp', '接發推'), s('Us', '平抽'), s('Opp', '平擋'), s('Us', '網前放網'), s('Opp', '勾對角'), s('Us', '高遠球'), s('Opp', '高遠球')];
  assert.deepEqual(suggestPattern('WD', r3, 8, 'Opp'), { pattern: '前場快節奏', rule: 'fast' });
  // 只有 3/7 → 不算
  const r3n = r3.map((x, k) => (k === 5 ? s('Opp', '高遠球') : x));
  assert.equal(suggestPattern('WD', r3n, 8, 'Opp').rule, null);
  // 第 1 拍（發球）不算進分母：發短 + 3 拍平抽擋 → 3/3
  assert.equal(suggestPattern('WD', [s('Us', '發短'), s('Opp', '平抽'), s('Us', '平擋'), s('Opp', '平抽')], 4, 'Opp').rule, 'fast');
  // 回合短不再自動算快節奏：3 拍全是平抽擋 → 總拍數 < 4 → 不算；4 拍高遠球 → 不算
  assert.equal(suggestPattern('WD', [s('Us', '發短'), s('Opp', '平抽'), s('Us', '平擋')], 3, 'Us').rule, null);
  assert.deepEqual(suggestPattern('WD', [s('Us', '發短'), s('Opp', '接發推'), s('Us', '高遠球'), s('Opp', '重殺')], 4, 'Opp'), { pattern: null, rule: null });
  assert.equal(suggestPattern('WS', [s('Us', '發短'), s('Opp', '放網'), s('Us', '搓球'), s('Opp', '勾對角'), s('Us', '挑球'), s('Opp', '高遠球'), s('Us', '吊球')], 7, 'Us').pattern, '網前控制');
  // 4 多拍拉吊：≥ 11 拍、都不符合前面
  const r4 = Array.from({ length: 12 }, (_, k) => s(k % 2 ? 'Opp' : 'Us', k === 0 ? '發短' : '高遠球'));
  assert.deepEqual(suggestPattern('WD', r4, 12, 'Opp'), { pattern: '多拍拉吊', rule: 'long' });
  // 5 都不符合：7–10 拍的高遠球
  assert.deepEqual(suggestPattern('WD', r4.slice(0, 8), 8, 'Us'), { pattern: null, rule: null });
  // 只記回合（沒有逐拍）：只有第 4 條
  assert.equal(suggestPattern('WD', [], 3, 'Us').pattern, null);
  assert.equal(suggestPattern('WD', [], 5, 'Us').pattern, null);
  assert.equal(suggestPattern('WD', [], 15, 'Us').pattern, '多拍拉吊');
  assert.equal(suggestPattern('WS', [], 11, 'Opp').pattern, '多拍拉吊');
  assert.equal(suggestPattern('WD', [], 8, 'Us').pattern, null);
});

test('「得分的那一拍」：界內得分是最後一拍；受迫失誤算前一拍；非受迫失誤沒有', () => {
  const sh = (team, endZone = null) => ({ team, endZone });
  // 我方最後一拍落在界內
  assert.equal(winningShotIndex([sh('Us'), sh('Opp'), sh('Us', 5)], 'Us', '主動得分'), 2);
  // 沒接好的那一拍沒記：最後一拍是我方、界內，標成受迫失誤 → 還是最後一拍
  assert.equal(winningShotIndex([sh('Us'), sh('Opp'), sh('Us', 8)], 'Us', '受迫失誤'), 2);
  // 沒接好的那一拍有記：對方出界、受迫失誤 → 我方的前一拍
  assert.equal(winningShotIndex([sh('Us'), sh('Opp'), sh('Us'), sh('Opp', 'OUT')], 'Us', '受迫失誤'), 2);
  assert.equal(winningShotIndex([sh('Us'), sh('Opp'), sh('Us'), sh('Opp', 'NET')], 'Us', '受迫失誤'), 2);
  // 對方非受迫失誤 → 沒有
  assert.equal(winningShotIndex([sh('Us'), sh('Opp'), sh('Us'), sh('Opp', 'NET')], 'Us', '非受迫失誤'), null);
  // 發球直接失誤（只有一拍）、沒有得分方、沒有拍 → 沒有
  assert.equal(winningShotIndex([sh('Us', 'NET')], 'Opp', '受迫失誤'), null);
  assert.equal(winningShotIndex([sh('Us', 5)], null, null), null);
  assert.equal(winningShotIndex([], 'Us', '主動得分'), null);
});

test('被針對指標：只看同一隊自己的擊球序列，取最長連續；門檻 4', () => {
  const s = (team, player) => ({ team, player });
  const seq = [s('Us', 'A'), s('Opp', '1'), s('Us', 'A'), s('Opp', '2'), s('Us', 'A'), s('Opp', '1'), s('Us', 'B'), s('Opp', '1'), s('Us', 'A')];
  assert.deepEqual(longestRun(seq, 'Us'), { player: 'A', run: 3 });
  assert.deepEqual(longestRun(seq, 'Opp'), { player: '1', run: 2 });
  const m = build({ rallies: [{ shots: [S('A', '發短', 3), S('1', '接發挑', 1), S('B', '重殺', 8), S('1', '接殺擋網', 5), S('A', '平抽', 5), S('1', '防守挑球', 5), S('B', '重殺', 8), S('1', '防守挑球', 5, { endZone: 'OUT' })] }] });
  const d = deriveRally(m, 0, scoreTimeline(m)[0]);
  assert.deepEqual(d.targeted.Opp, { player: '1', run: 4, targeted: true });
  assert.deepEqual(d.targeted.Us, { player: 'A', run: 1, targeted: false });
  assert.equal(deriveRally(m, 0, scoreTimeline(m)[0], { targetedRun: 5 }).targeted.Opp.targeted, false);
  assert.equal(rallyRow(m, 0).Targeted_Opp, '1×4');
  assert.equal(rallyRow(m, 0).Targeted_Us, '');
});

test('回合時長與總拍數', () => {
  assert.equal(rallyDuration({ tStart: 10, tEnd: 16, shots: [{ t: 11 }] }), 5);
  assert.equal(rallyDuration({ tStart: 10, tEnd: 16, shots: [{ t: null }] }), 6);
  assert.equal(rallyDuration({ tStart: null, tEnd: 16, shots: [] }), null);
  const m = build({ meta: { mode: 'rally' }, rallies: [{ totalShots: 7, winner: 'Us', tStart: 3, tEnd: 10.25 }] });
  const row = rallyRow(m, 0);
  assert.deepEqual([row.Total_Shots, row.Duration_Sec, row.Shot_Bin, row.Transition_Cnt], ['7', '7.25', '5-10', '']);
});

// =====================================================================
// 統計：手寫的小比賽（雙打，關鍵分門檻 2）
// 逐回合（手算）：
//  R1 0-0 我方 A_右 發 → 5 拍，A 重殺落 5 得分（主動得分）
//  R2 1-0 我方 A_左 發 → 對方 2 接發撲掛網（2 拍，對方非受迫、發接發失誤）
//  R3 2-0 我方 A_右 發 → 5 拍，A 封網撲球出界（我方非受迫、手填 輪轉空檔／AB配合）
//  R4 2-1 對方 2_左 發，我方接發 B_左 → 9 拍，我方四拍都是 B（被針對），對方 2 重殺落 5 得分
//  R5 2-2 對方 2_右 發，我方接發 A_右 → 只記回合 12 拍，我方得分（對方受迫失誤）
//  R6 3-2 我方 B_左 發 → 11 拍，劈吊後下一拍封網撲球得分（助攻）；兩隊各一次平行 → 前後
//  R7 4-2 我方 B_右 發 → 發短掛網（1 拍，我方非受迫，發接發失誤，責任人 B）
//  R8 4-3 對方 1_左 發，我方接發 A_左 → 只記回合 14 拍，我方主動得分
//  R9 5-3 我方 A_左 發 → 5 拍，對方 2 重殺、我方 B 接殺擋網掛網（我方受迫失誤；得分的那一拍是對方的重殺）
// 關鍵分與「多拍後的下一分」裡同時有受迫與非受迫的失分，用來分辨「非受迫失誤率」只算非受迫。
// =====================================================================
function statsMatch() {
  return build({
    meta: { scoring: { points: 21, keyPointFrom: 2 } },
    rallies: [
      { tStart: 10, tEnd: 16, winner: 'Us', endType: '主動得分', shots: [
        S('A', '發短', 3, { t: 11 }), S('1', '接發推', 3, { t: 12 }), S('B', '平抽', 5, { t: 13 }), S('2', '防守挑球', 5, { t: 14 }), S('A', '重殺', 8, { t: 15, endZone: 5 })] },
      { winner: 'Us', shots: [S('A', '發短', 1), S('2', '接發撲', 2, { endZone: 'NET' })] },
      { tStart: 30, tEnd: 37, winner: 'Opp', endType: '非受迫失誤', errorReason: '輪轉空檔', keyPlayer: 'AB配合', shots: [
        S('A', '發短', 3), S('1', '接發挑', 3), S('B', '點殺', 7), S('2', '接殺擋網', 4), S('A', '封網撲球', 2, { endZone: 'OUT' })] },
      { winner: 'Opp', endType: '主動得分', shots: [
        S('2', '發短', 1), S('B', '接發放', 1), S('1', '網前放網', 2), S('B', '防守挑球', 2), S('2', '重殺', 8), S('B', '接殺擋網', 5), S('1', '網前放網', 2), S('B', '防守挑球', 1), S('2', '重殺', 8, { endZone: 5 })] },
      { tStart: 50, tEnd: 70, totalShots: 12, winner: 'Us', endType: '受迫失誤', shots: [] },
      { tEnd: 91, winner: 'Us', endType: '主動得分', shots: [
        S('B', '發短', 1, { t: 80 }), S('1', '接發挑', 1, { t: 81 }), S('A', '點殺', 9, { t: 82 }), S('2', '平擋', 6, { t: 83, formation: '輪轉過渡中' }),
        S('B', '平抽', 5, { t: 84 }), S('1', '點殺', 8, { t: 85 }), S('A', '防守挑球', 7, { t: 86 }), S('2', '劈吊', 9, { t: 87 }),
        S('B', '劈吊', 7, { t: 88 }), S('1', '接殺擋網', 5, { t: 89 }), S('A', '封網撲球', 2, { t: 90, endZone: 2 })] },
      { winner: 'Opp', shots: [S('B', '發短', 3, { endZone: 'NET' })] },
      { totalShots: 14, winner: 'Us', endType: '主動得分', shots: [] },
      { winner: 'Opp', endType: '受迫失誤', shots: [S('A', '發短', 1), S('1', '接發推', 1), S('B', '平抽', 5), S('2', '重殺', 8), S('B', '接殺擋網', 5, { endZone: 'NET' })] },
    ],
  });
}
const nd = (r) => [r.n, r.d];

test('統計：手寫小比賽的時間線先核對（後面的統計都建立在它上面）', () => {
  const tl = scoreTimeline(statsMatch());
  assert.deepEqual(tl.map(e => [setScoreStr(e), e.serveTeam, serverInfoStr(e), receiverInfoStr(e), e.isKeyPoint]), [
    ['1_0-0', 'Us', 'A_右', '1_右', false], ['1_1-0', 'Us', 'A_左', '2_左', false], ['1_2-0', 'Us', 'A_右', '1_右', true],
    ['1_2-1', 'Opp', '2_左', 'B_左', true], ['1_2-2', 'Opp', '2_右', 'A_右', true], ['1_3-2', 'Us', 'B_左', '1_左', true], ['1_4-2', 'Us', 'B_右', '2_右', true],
    ['1_4-3', 'Opp', '1_左', 'A_左', true], ['1_5-3', 'Us', 'A_左', '1_左', true],
  ]);
});

test('統計 6.1 總覽與 6.2 回合長度', () => {
  const st = computeStats(statsMatch());
  const o = st.overview;
  assert.deepEqual(o.games, [{ game: 1, us: 5, opp: 4, winner: null, complete: false }]);
  assert.equal(o.rallies, 9);
  assert.deepEqual(o.shots, { avg: 64 / 9, max: 14, n: 9 });          // 5+2+5+9+12+11+1+14+5
  assert.deepEqual(o.duration, { avg: 43 / 4, max: 20, n: 4 });       // R1 5、R3 7、R5 20、R6 11
  assert.deepEqual(o.won, { total: 5, 主動得分: 3, 對方受迫失誤: 1, 對方非受迫失誤: 1, 未填: 0 });
  assert.deepEqual(o.lost, { total: 4, 對方主動得分: 1, 我方受迫失誤: 1, 我方非受迫失誤: 2, 未填: 0 });
  assert.deepEqual(st.bins.map(b => [b.id, b.rallies, ...nd(b.win)]), [['1-4', 2, 1, 2], ['5-10', 4, 1, 4], ['11-20', 3, 3, 3], ['21+', 0, 0, 0]]);
  assert.deepEqual(st.bins[0].win.ids, ['R002']); assert.deepEqual(st.bins[0].win.all, ['R002', 'R007']);
  assert.equal(st.bins[3].win.p, null);
});

test('統計 6.3：發接發勝率、球員×站位、關鍵分、多拍後的下一分、失分原因、責任人', () => {
  const st = computeStats(statsMatch());
  assert.deepEqual(nd(st.serveWin.Us), [3, 6]); assert.deepEqual(nd(st.serveWin.Opp), [2, 3]);
  assert.equal(st.serveWin.Us.small, false); assert.equal(st.serveWin.Opp.small, true);
  assert.deepEqual(Object.fromEntries(Object.entries(st.byServer.serve).map(([k, r]) => [k, nd(r)])), { A_右: [1, 2], A_左: [1, 2], B_右: [0, 1], B_左: [1, 1] });
  assert.deepEqual(Object.fromEntries(Object.entries(st.byServer.receive).map(([k, r]) => [k, nd(r)])), { A_右: [1, 1], A_左: [1, 1], B_左: [0, 1] });
  // 關鍵分 R3–R9（7 回合）：我方失分 R3 非受迫、R4 對方主動、R7 非受迫、R9 受迫 → 非受迫失誤只有 2 個
  assert.deepEqual([nd(st.keyPoint.key.win), nd(st.keyPoint.key.ue), nd(st.keyPoint.other.win), nd(st.keyPoint.other.ue)], [[3, 7], [2, 7], [2, 2], [0, 2]]);
  assert.deepEqual(st.keyPoint.key.ue.ids, ['R003', 'R007']);
  // 前一回合 ≥ 11 拍：R6（R5 12 拍）、R7（R6 11 拍）、R9（R8 14 拍）；R7 非受迫、R9 受迫 → 只算 R7
  assert.deepEqual(st.afterLong.after.ue.all, ['R006', 'R007', 'R009']);
  assert.deepEqual(nd(st.afterLong.after.ue), [1, 3]); assert.deepEqual(st.afterLong.after.ue.ids, ['R007']);
  assert.deepEqual(nd(st.afterLong.other.ue), [1, 6]);
  // 失分原因：R4 對方主動得分、沒填 → 歸在「對方主動得分」，不是「未填」；R9 自動帶「下網」
  assert.deepEqual(Object.fromEntries(Object.entries(st.errorReasons).map(([k, r]) => [k, nd(r)])), { 輪轉空檔: [1, 4], 對方主動得分: [1, 4], 發接發失誤: [1, 4], 下網: [1, 4] });
  assert.deepEqual(Object.fromEntries(Object.entries(st.keyPlayers).map(([k, r]) => [k, nd(r)])), { AB配合: [1, 4], 對方主動得分: [1, 4], B: [2, 4] });
});

test('統計 6.3：重殺直接得分率、助攻率、各球種結果', () => {
  const st = computeStats(statsMatch());
  assert.deepEqual(nd(st.smash), [1, 1]);
  // 我方點殺（R3、R6）與劈吊（R6）共 3 拍；只有 R6 的劈吊之後我方下一拍就得分
  assert.deepEqual(nd(st.assist), [1, 3]); assert.deepEqual(st.assist.ids, ['R006']);
  assert.deepEqual(nd(st.setupDirect), [0, 3]);
  const U = st.byType.Us, O = st.byType.Opp;
  assert.deepEqual(U['發短'], { count: 6, win: 0, err: 1 });
  assert.deepEqual(U['封網撲球'], { count: 2, win: 1, err: 1 });
  assert.deepEqual(U['重殺'], { count: 1, win: 1, err: 0 });
  assert.deepEqual(U['防守挑球'], { count: 3, win: 0, err: 0 });
  assert.deepEqual(U['接殺擋網'], { count: 2, win: 0, err: 1 });
  assert.deepEqual(U['平抽'], { count: 3, win: 0, err: 0 });
  assert.equal(Object.values(U).reduce((a, v) => a + v.count, 0), 21);
  // 對方重殺 3 拍：R4 最後一拍界內得分、R9 逼出我方受迫失誤（得分的那一拍） → 2
  assert.deepEqual(O['重殺'], { count: 3, win: 2, err: 0 });
  assert.deepEqual(O['接發撲'], { count: 1, win: 0, err: 1 });
  assert.equal(Object.values(O).reduce((a, v) => a + v.count, 0), 17);
  // 得分的那一拍：R2 對方非受迫失誤 → 沒有；R9 → 對方第 4 拍
  assert.deepEqual(deriveMatch(statsMatch()).map(d => d.winShot), [4, null, null, 8, null, 10, null, null, 3]);
});

test('統計 6.3：球路方向、落點分布、前後場比例', () => {
  const st = computeStats(statsMatch());
  assert.deepEqual(st.direction.Us, { counts: { 直線: 1, 斜線: 6, 中路: 11 }, winning: { 直線: 0, 斜線: 0, 中路: 2 } });
  assert.deepEqual(st.direction.Opp.winning, { 直線: 0, 斜線: 0, 中路: 2 });
  const L = st.landing.Us;
  assert.deepEqual(Object.fromEntries(Object.entries(L.zones).map(([z, v]) => [z, [v.count, v.win]])),
    { 1: [2, 0], 2: [4, 1], 3: [2, 0], 4: [1, 0], 5: [3, 1], 6: [1, 0], 7: [0, 0], 8: [4, 0], 9: [1, 0] });
  assert.deepEqual([L.OUT, L.NET], [1, 2]);
  assert.deepEqual([st.landing.Opp.zones[5].count, st.landing.Opp.zones[5].win, st.landing.Opp.zones[7].count, st.landing.Opp.NET, st.landing.Opp.OUT], [6, 2, 3, 1, 0]);
  const fb = st.frontBack;
  assert.deepEqual([nd(fb.Us_A.front), nd(fb.Us_A.mid), nd(fb.Us_A.back)], [[6, 9], [0, 9], [3, 9]]);
  assert.deepEqual([nd(fb.Us_B.front), nd(fb.Us_B.mid), nd(fb.Us_B.back)], [[5, 12], [5, 12], [2, 12]]);
});

test('統計 6.3：被針對、失去主動權的那一拍、攻守轉換', () => {
  const st = computeStats(statsMatch());
  assert.deepEqual([st.targeted.Us_B.rallies, st.targeted.Us_B.ids, st.targeted.Us_B.maxRun, ...nd(st.targeted.Us_B.share)], [1, ['R004'], 4, 12, 21]);
  assert.deepEqual([st.targeted.Us_A.rallies, st.targeted.Us_A.maxRun, ...nd(st.targeted.Us_A.share)], [0, 1, 9, 21]);
  assert.deepEqual([st.targeted.Opp_1.maxRun, ...nd(st.targeted.Opp_1.share), ...nd(st.targeted.Opp_2.share)], [1, 8, 17, 9, 17]);
  // 失分且有逐拍的回合：R3、R4、R7、R9；R4 我方第一次被動在第 4 拍，R9 在第 5 拍
  assert.deepEqual(st.lostInitiative, { rallies: 4, dist: { 4: 1, 5: 1 }, none: 2, ids: { 4: ['R004'], 5: ['R009'] } });
  assert.deepEqual(st.transitions, { all: { sum: 2, n: 7, avg: 2 / 7 }, won: { sum: 2, n: 3, avg: 2 / 3 }, lost: { sum: 0, n: 4, avg: 0 } });
});

test('統計：篩選（局、關鍵分、發球局／接發局）', () => {
  const m = statsMatch();
  assert.deepEqual(computeStats(m, { serve: 'Opp' }).rallyIds, ['R004', 'R005', 'R008']);
  assert.deepEqual(computeStats(m, { keyOnly: true }).rallyIds, ['R003', 'R004', 'R005', 'R006', 'R007', 'R008', 'R009']);
  assert.equal(computeStats(m, { game: 1 }).overview.rallies, 9);
  assert.equal(computeStats(m, { game: 2 }).overview.rallies, 0);
  const st = computeStats(m, { serve: 'Us', keyOnly: true });
  assert.deepEqual(st.rallyIds, ['R003', 'R006', 'R007', 'R009']);
  assert.deepEqual(nd(st.serveWin.Us), [1, 4]);
});

test('統計：單打略去隊形、被針對、責任人分布', () => {
  const m = build({ meta: { discipline: 'WS' }, rallies: [{ winner: 'Opp', shots: [S('A', '發短', 3), S('1', '挑球', 1), S('A', '重殺', 8, { endZone: 'NET' })] }] });
  const st = computeStats(m);
  assert.equal(st.targeted, null); assert.equal(st.keyPlayers, null); assert.equal(st.doubles, false);
  assert.deepEqual(Object.keys(st.frontBack), ['Us_A', 'Opp_1']);
  assert.deepEqual(nd(st.errorReasons['下網']), [1, 1]);
  assert.equal(deriveMatch(m)[0].targeted, null);
  assert.equal(rallyRow(m, 0).Key_Player, 'A');
});

// =====================================================================
// 匯出與匯入
// =====================================================================
test('回合總表一列：欄位代碼與值、手動／自動的來源', () => {
  const m = statsMatch();
  const row = rallyRow(m, 3);
  assert.deepEqual(Object.keys(row).slice(0, 12), RALLY_FIELDS);
  assert.deepEqual(row, {
    Set_Score: '1_2-1', Rally_ID: 'R004', Serve_Team: 'Opp', Server_Info: '2_左', Total_Shots: '9', Duration_Sec: '', Rally_Pattern: '連貫下壓',
    Transition_Cnt: '0', Winner: 'Opp', End_Type: '主動得分', Error_Reason: '', Key_Player: '',
    Game: '1', Score_After: '1_2-2', Receiver: 'B_左', Key_Point: '是', Shot_Bin: '5-10', Targeted_Us: 'B×4', Targeted_Opp: '', Start_Time: '', End_Time: '', Note: '',
  });
  const r3 = rallyRowWithSource(m, 2);
  assert.deepEqual([r3.row.Error_Reason, r3.src.Error_Reason, r3.row.Key_Player, r3.src.Key_Player], ['輪轉空檔', 'manual', 'AB配合', 'manual']);
  const r7 = rallyRowWithSource(m, 6);
  assert.deepEqual([r7.row.End_Type, r7.src.End_Type, r7.row.Error_Reason, r7.src.Error_Reason, r7.row.Key_Player], ['非受迫失誤', 'auto', '發接發失誤', 'auto', 'B']);
  // R1：第 2 拍以後只有平抽 1/4 是快節奏 → 空白；R3：對方兩拍被動、之後沒有主動（我方自己出界）→ 不是逆轉；
  // R2、R7 不到 4 拍；R5、R8 只記回合 ≥ 11 拍 → 多拍拉吊；R9：第 2 拍以後平抽 1/4 → 空白
  assert.deepEqual(rallyRows(m).map(r => r.Rally_Pattern), ['', '', '', '連貫下壓', '多拍拉吊', '連貫下壓', '', '多拍拉吊', '']);
});

test('CSV：表頭和欄位代碼完全一致、BOM、列數、引號跳脫', () => {
  const m = updateRally(statsMatch(), 0, { note: '他說："好球"，\n再來' });
  const rc = ralliesCsv(m), sc = shotsCsv(m);
  assert.ok(rc.startsWith('\uFEFF') && sc.startsWith('\uFEFF'));
  const rl = rc.slice(1).split('\r\n'), sl = sc.slice(1).split('\r\n');
  assert.equal(rl[0], 'Set_Score,Rally_ID,Serve_Team,Server_Info,Total_Shots,Duration_Sec,Rally_Pattern,Transition_Cnt,Winner,End_Type,Error_Reason,Key_Player,Game,Score_After,Receiver,Key_Point,Shot_Bin,Targeted_Us,Targeted_Opp,Start_Time,End_Time,Note');
  assert.equal(sl[0], 'Rally_ID,Shot_No,Hitter,Start_Zone,End_Zone,Shot_Type,Direction,Initiative,Formation,Time_Sec');
  assert.deepEqual(SHOT_FIELDS, ['Rally_ID', 'Shot_No', 'Hitter', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Direction', 'Initiative', 'Formation']);
  assert.ok(rc.includes('"他說：""好球""，\n再來"'));
  // 回合：表頭 + 9 列（第一列的備註含換行，所以多一段）+ 結尾空字串
  assert.equal(rl.length, 1 + 9 + 1);
  assert.equal(rl.at(-1), '');
  assert.equal(sl.length, 1 + 38 + 1);   // 有逐拍的拍數 5+2+5+9+11+1+5
  assert.equal(shotRows(m).length, 38);
  assert.equal(sl[1], 'R001,1,Us_A,3,3,發短,斜線,相持,,11');
  assert.ok(sl.includes('R002,2,Opp_2,2,掛網,接發撲,,主動,前後進攻,'));
  assert.ok(sl.includes('R003,5,Us_A,2,出界,封網撲球,,主動,前後進攻,'));
  assert.equal(csvCell('a,b'), '"a,b"'); assert.equal(csvCell('a"b'), '"a""b"'); assert.equal(csvCell('ab'), 'ab'); assert.equal(csvCell(null), '');
  // 單打的 Formation 一律空白
  const ms = build({ meta: { discipline: 'MS' }, rallies: [{ winner: 'Us', shots: [S('A', '發高遠', 2), S('1', '高遠球', 8, { formation: null }), S('A', '重殺', 8, { endZone: 4 })] }] });
  assert.ok(shotRows(ms).every(r => r.Formation === ''));
});

test('JSON：匯出再匯入完全相同', () => {
  for (const m of [statsMatch(), makeDemoMatch(), build({ meta: { discipline: 'WS', mode: 'rally', video: { name: 'x.mp4', duration: 60 } }, rallies: [{ winner: 'Us', totalShots: 4, note: '換行\n與 "引號"', override: { serveTeam: 'Opp', server: '1', serveSide: '左' } }] })]) {
    const r = parseMatchJson(matchJson(m));
    assert.ok(r.ok, r.errors.join('；'));
    assert.deepEqual(r.match, m);
    assert.equal(matchJson(r.match), matchJson(m));
  }
  assert.ok(parseMatchJson('\uFEFF' + matchJson(statsMatch())).ok);
});

test('匯入：壞資料與較新版本被拒絕並說明原因；缺的欄位補預設值', () => {
  const bad = (obj, word) => { const r = validateMatch(obj); assert.equal(r.ok, false); assert.ok(r.errors.some(e => e.includes(word)), `${JSON.stringify(r.errors)} 應包含 ${word}`); };
  bad(null, '不是比賽紀錄');
  bad([], '不是比賽紀錄');
  bad({ version: VERSION + 1, meta: {} }, '較新的版本');
  bad({ version: 'x', meta: {} }, '版本號');
  bad({ version: 1 }, '缺少比賽資訊');
  bad({ meta: { discipline: 'XX' } }, '不認得的賽別');
  bad({ meta: { scoring: { points: 11 } } }, '計分制');
  bad({ meta: {}, rallies: [{ winner: 'Me' }] }, '得分方');
  bad({ meta: {}, rallies: [{ shots: [{ startZone: 10 }] }] }, '起點區域');
  bad({ meta: {}, rallies: [{ shots: [{ endZone: 'IN' }] }] }, '落點區域');
  bad({ meta: {}, rallies: [{ shots: [{ type: '大絕招' }] }] }, '球種');
  bad({ meta: { discipline: 'WS' }, rallies: [{ shots: [{ player: 'B' }] }] }, '球員代碼');
  bad({ meta: { discipline: 'WS' }, rallies: [{ keyPlayer: 'AB配合' }] }, '責任人');
  bad({ meta: {}, rallies: [{ override: { serveTeam: 'Us', server: '1' } }] }, '手動發球者');
  bad({ meta: {}, games: [{ no: 1, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Us', player: 'B' } }] }, '同一隊');
  bad({ meta: {}, rallies: 'x' }, 'rallies');
  assert.equal(parseMatchJson('{oops').ok, false);
  assert.ok(parseMatchJson('{oops').errors[0].includes('不是有效的 JSON'));
  // 最少的資料也能匯入，缺的補預設
  const r = validateMatch({ meta: { discipline: 'MD' }, rallies: [{ winner: 'Us' }] });
  assert.ok(r.ok);
  assert.deepEqual(r.match.meta.scoring, { points: 21, keyPointFrom: 15 });
  assert.deepEqual(r.match.meta.opp.players, [{ id: '1', name: '' }, { id: '2', name: '' }]);
  assert.deepEqual(r.match.games, [{ no: 1, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }]);
  assert.deepEqual(r.match.rallies[0], { id: 'R001', game: 1, tStart: null, tEnd: null, shots: [], totalShots: null, winner: 'Us', endType: null, errorReason: null, keyPlayer: null, pattern: null, override: null, note: '' });
  assert.equal(r.match.meta.mode, 'shot');
});

test('修改函式：回傳新物件、回合重新編號、擊球隊伍跟著發球方', () => {
  const m0 = createMatch({ discipline: 'WD', now: '2026-01-01T00:00:00.000Z' });
  let m = addRally(m0, { winner: 'Us' });
  assert.equal(m0.rallies.length, 0);
  m = addRally(m, { winner: 'Opp' });
  m = addRally(m, { shots: [S('1', '發短', 1), S('A', '接發推', 2)] });
  assert.deepEqual(m.rallies.map(r => r.id), ['R001', 'R002', 'R003']);
  assert.deepEqual(m.rallies[2].shots.map(s => s.team), ['Opp', 'Us']);
  m = addRally(m, { winner: 'Opp' }, 0);   // 插在最前面 → 第 3 回合變成我方發球
  assert.deepEqual(m.rallies.map(r => r.id), ['R001', 'R002', 'R003', 'R004']);
  assert.deepEqual(m.rallies[3].shots.map(s => s.team), ['Opp', 'Us']);
  m = removeRally(m, 0);
  m = removeRally(m, 1);   // 刪掉對方得分的那一回合 → 最後一回合改由我方發球
  assert.deepEqual(m.rallies[1].shots.map(s => s.team), ['Us', 'Opp']);
  // 存的球員代碼不清掉（之後翻回來還在），但推導時不屬於該隊 → 當成沒填
  assert.deepEqual(m.rallies[1].shots.map(s => s.player), ['1', 'A']);
  assert.deepEqual(deriveShots(m, m.rallies[1], 'Us').map(s => s.player), [null, null]);
  m = addShot(m, 1, S('B', '平抽', 5), 0);
  assert.deepEqual(m.rallies[1].shots.map(s => [s.no, s.team]), [[1, 'Us'], [2, 'Opp'], [3, 'Us']]);
  m = updateShot(m, 1, 0, { endZone: 'OUT' });
  assert.equal(m.rallies[1].shots[0].endZone, 'OUT');
  m = removeShot(m, 1, 2);
  assert.equal(m.rallies[1].shots.length, 2);
  assert.ok(validateMatch(JSON.parse(matchJson(m))).ok);
});

test('比賽 id：同一毫秒建立的兩場不會撞號；亂數來源可注入；opts.id 優先', () => {
  const now = '2026-01-01T00:00:00.000Z';
  const seq = (vals) => { let i = 0; return () => vals[i++ % vals.length]; };
  const a = createMatch({ now, random: seq([0, 0.5, 0.25, 0.99]) });
  const b = createMatch({ now, random: seq([0.1, 0.2, 0.3, 0.4]) });
  assert.notEqual(a.id, b.id);
  assert.equal(a.id, `bm-${Date.parse(now).toString(36)}-0i9z`);   // 0→0、0.5→18→i、0.25→9、0.99→35→z
  assert.equal(createMatch({ now, random: seq([0, 0.5, 0.25, 0.99]) }).id, a.id);   // 注入相同的亂數 → 相同 id
  assert.match(createMatch({ now }).id, /^bm-[0-9a-z]+-[0-9a-z]{4}$/);
  assert.equal(createMatch({ now, id: 'my-id' }).id, 'my-id');
  assert.match(makeMatchId(now, () => 0.5), /-iiii$/);
  // 沒有 id 的紀錄匯入時也補一個不撞號的 id
  const ids = new Set(Array.from({ length: 50 }, () => validateMatch({ meta: {} }).match.id));
  assert.equal(ids.size, 50);
});

test('文字摘要：比分、勝率、主要失分原因，註明是人工標記', () => {
  const t = summaryText(statsMatch());
  assert.ok(t.includes('5-4'));
  assert.ok(t.includes('我方發球局勝率 50%（3/6）'));
  assert.ok(t.includes('接發局勝率 67%（2/3），樣本少'));
  const line = t.split('\n').find(l => l.startsWith('主要失分原因：'));
  assert.ok(line.includes('輪轉空檔 1 次') && line.includes('發接發失誤 1 次') && line.includes('下網 1 次'), line);
  assert.ok(!line.includes('對方主動得分') && !line.includes('未填'), line);
  assert.ok(t.includes('人工標記'));
});

// =====================================================================
// 示範資料
// =====================================================================
test('示範資料：同一個種子兩次結果相同；比分與發球順序通過自我檢查；約兩局、60–80 回合、每回合有逐拍', () => {
  const a = makeDemoMatch(), b = makeDemoMatch();
  assert.deepEqual(a, b);
  assert.equal(matchJson(a), matchJson(makeDemoMatch({ seed: DEMO_SEED })));
  assert.notDeepEqual(makeDemoMatch({ seed: DEMO_SEED + 1 }).rallies, a.rallies);
  assert.deepEqual(timelineIssues(a), []);
  const s = demoSummary(a);
  assert.equal(s.games.length, 2);
  assert.ok(s.rallies >= 60 && s.rallies <= 80, `${s.rallies} 回合`);
  assert.ok(a.rallies.every(r => r.shots.length > 0 && r.winner));
  assert.equal(a.meta.discipline, 'WD'); assert.equal(a.meta.demo, true);
  assert.ok(validateMatch(JSON.parse(matchJson(a))).ok);
  assert.equal(scoreTimeline(a).at(-1).matchOver, true);
  // 其他種子也都合法
  for (let seed = 1; seed <= 10; seed++) assert.deepEqual(timelineIssues(makeDemoMatch({ seed })), [], `種子 ${seed}`);
  // 每一回合最後一拍的推導結果和存的得分方一致
  for (const d of deriveMatch(a)) assert.equal(suggestOutcome(d.shots).winner, a.rallies[d.index].winner);
  const st = computeStats(a);
  assert.equal(st.overview.rallies, a.rallies.length);
  assert.ok(summaryText(a).includes('模擬資料'));
});

test('示範資料：發球合法（對角、第 1 拍一定是斜線、和 Server_Info 一致；發短落前排、偷後場落後排、接發者在落點擊球）', () => {
  const m = makeDemoMatch();
  const tl = scoreTimeline(m);
  for (const d of deriveMatch(m)) {
    const [s1, s2] = d.shots;
    const want = tl[d.index].serveSide === '右' ? 2 : 0;   // 右區 → 右欄；左區 → 左欄（各自視角）
    assert.equal(s1.direction, '斜線', `${d.id} 第 1 拍方向`);
    assert.equal(zoneCol(s1.startZone), want, `${d.id} 發球起點 ${s1.startZone} 和 ${serverInfoStr(tl[d.index])} 不符`);
    assert.equal(zoneCol(s1.endZone), want, `${d.id} 發球落點 ${s1.endZone}`);
    assert.equal(s1.hitter, `${tl[d.index].serveTeam}_${tl[d.index].server}`);
    assert.equal(s2.hitter, `${tl[d.index].receiverTeam}_${tl[d.index].receiver}`);
    assert.equal(s2.startZone, s1.endZone, `${d.id} 接發者在發球落點擊球`);
    if (s1.type === '發短') assert.ok(s1.endZone <= 3, `${d.id} 發短落在前排`);
    else { assert.equal(s1.type, '發偷後場'); assert.ok(s1.endZone >= 7, `${d.id} 偷後場落在後排`); }
  }
});

test('示範資料：統計像一場真的比賽（四種主導態勢都有、沒有一種超過一半；重殺直接得分率兩到三成多；助攻率明顯大於 0）', () => {
  const m = makeDemoMatch();
  const n = m.rallies.length;
  const count = {};
  for (const r of rallyRows(m)) if (r.Rally_Pattern) count[r.Rally_Pattern] = (count[r.Rally_Pattern] || 0) + 1;
  for (const p of V.rallyPatterns('WD')) {
    assert.ok(count[p] > 0, `${p} 沒有出現：${JSON.stringify(count)}`);
    assert.ok(count[p] <= n / 2, `${p} 佔太多：${count[p]}/${n}`);
  }
  const st = computeStats(m);
  assert.ok(st.smash.p >= 0.2 && st.smash.p <= 0.35, `重殺直接得分率 ${st.smash.n}/${st.smash.d}`);
  assert.ok(st.assist.n > 0 && st.assist.p >= 0.1, `助攻率 ${st.assist.n}/${st.assist.d}`);
  // 受迫失誤兩種記法都有出現（沒接好的那一拍有記／沒記）
  const forced = deriveMatch(m).filter(d => d.endType.v === '受迫失誤');
  assert.ok(forced.some(d => d.lastShot.team === d.winner.v) && forced.some(d => d.lastShot.team !== d.winner.v));
});

// =====================================================================
// 3D 重播資料
// =====================================================================
/** 一段球路過網（y = 0）時的高度。 */
function zAtNet(seg) {
  const s = seg.from.y / (seg.from.y - seg.to.y);
  return seg.from.z + (seg.to.z - seg.from.z) * s + 4 * seg.h * s * (1 - s);
}
const finite = (o) => Object.values(o).every(v => typeof v !== 'number' || Number.isFinite(v));

test('重播：區域代表點與左右（我方左 x < 0、對方左 x > 0），單打用單打寬', () => {
  const near = (p, x, y) => assert.ok(Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9, `得到 (${p.x}, ${p.y})，預期 (${x}, ${y})`);
  near(zonePoint('Us', 7), -6.10 / 3, -5.52);       // 後排中心：前發球線 1.98 + 4.72 × 3/4
  near(zonePoint('Opp', 7), 6.10 / 3, 5.52);
  near(zonePoint('Us', 2), 0, -0.99);
  near(zonePoint('Opp', 6, true), -5.18 / 3, 3.16);  // 中排中心：1.98 + 4.72 / 4
  assert.equal(COURT.length, 13.40); assert.equal(COURT.netCenter, 1.524); assert.equal(COURT.netPost, 1.55);
});

test('重播：我方左後場直線殺球，起點與終點的 x 同號（左右沒有弄反）', () => {
  // 我方 A 在左後場（7）殺直線，落在對方的右後場（9）
  const m = build({ rallies: [{ winner: 'Us', shots: [S('A', '發短', 3), S('1', '防守挑球', 1), S('A', '重殺', 7, { endZone: 9 })] }] });
  assert.equal(deriveRally(m, 0, scoreTimeline(m)[0]).shots[2].direction, '直線');
  const rp = buildReplay(m, 0);
  const seg = rp.shots[2];
  assert.ok(seg.from.x < 0 && seg.to.x < 0, `起點 x=${seg.from.x}、終點 x=${seg.to.x}`);
  assert.ok(seg.from.y < 0 && seg.to.y > 0);
  // 斜線：落在對方的左後場（7）→ x 異號
  const m2 = build({ rallies: [{ winner: 'Us', shots: [S('A', '發短', 3), S('1', '防守挑球', 1), S('A', '重殺', 7, { endZone: 7 })] }] });
  const s2 = buildReplay(m2, 0).shots[2];
  assert.ok(s2.from.x < 0 && s2.to.x > 0);
});

test('重播：相鄰兩拍相接、過網高於網頂、有時刻時段落時間等於時刻差、雙打 4 位球員', () => {
  const m = statsMatch();
  const rp = buildReplay(m, 5);   // R6，每拍都有時刻
  assert.ok(rp.ok);
  assert.equal(rp.timed, true);
  assert.equal(rp.players.length, 4);
  assert.equal(rp.court.width, 6.10); assert.equal(rp.court.singles, false);
  assert.equal(rp.shots.length, 11);
  for (let k = 0; k < rp.shots.length - 1; k++) {
    assert.deepEqual(rp.shots[k].to, rp.shots[k + 1].from, `第 ${k + 1} 拍與下一拍相接`);
    assert.equal(rp.shots[k].end, 'next');
    assert.ok(Math.abs((rp.shots[k].t1 - rp.shots[k].t0) - 1) < 1e-9, '時刻差 1 秒');
  }
  assert.equal(rp.shots[0].t0, 0);
  assert.equal(rp.shots.at(-1).end, 'in');
  assert.equal(rp.shots.at(-1).to.z, 0);
  assert.ok(Math.abs(rp.duration - (10 + FLIGHT_SEC.smash + 0.6)) < 1e-9);   // 最後一拍封網撲球用預設飛行時間，再停 0.6 秒
  for (const seg of rp.shots) if (Math.sign(seg.from.y) !== Math.sign(seg.to.y)) assert.ok(zAtNet(seg) > COURT.netPost, `第 ${seg.no} 拍過網高度 ${zAtNet(seg)}`);
  // 弧線：挑球比殺球高
  assert.ok(rp.shots[1].apexZ > 5 && rp.shots[2].apexZ < 2.7);
  // 擊球那一刻擊球者在起點
  const at = sampleReplay(rp, rp.shots[2].t0);
  const hitter = at.players.find(p => p.id === rp.shots[2].hitter);
  assert.equal(rp.shots[2].hitter, 'Us_A');
  assert.ok(Math.hypot(hitter.x - rp.shots[2].from.x, hitter.y - rp.shots[2].from.y) < 1e-9);
  assert.equal(at.shotNo, 3);
  // 球員不跑出球場外 1 公尺以上
  for (const p of rp.players) for (const k of p.keys) assert.ok(Math.abs(k.x) <= 6.10 / 2 + 1 + 1e-9 && Math.abs(k.y) <= 6.70 + 1 + 1e-9);
});

test('重播：掛網的球停在網上再掉回擊球方；出界的終點在界外', () => {
  const m = statsMatch();
  const net = buildReplay(m, 1).shots.at(-1);   // R2 對方 2 接發撲掛網
  assert.equal(net.end, 'net'); assert.equal(net.to.y, 0); assert.ok(net.to.z < COURT.netCenter);
  const rp = buildReplay(m, 1);
  const after = sampleReplay(rp, net.t1 + 0.2);
  assert.ok(after.ball && after.ball.y > 0, '對方打的掛網球掉回對方那一側（y > 0）');
  assert.equal(sampleReplay(rp, rp.duration).ball, null);
  const out = buildReplay(m, 2).shots.at(-1);   // R3 我方封網撲球出界（不是長球 → 出邊線）
  assert.equal(out.end, 'out');
  assert.ok(Math.abs(out.to.x) > 6.10 / 2, `x=${out.to.x}`);
  assert.ok(zAtNet(out) > COURT.netPost);
  // 長球出界 → 出底線
  const ml = build({ rallies: [{ winner: 'Us', shots: [S('A', '發短', 3), S('1', '防守挑球', 1, { endZone: 'OUT' })] }] });
  const lo = buildReplay(ml, 0).shots.at(-1);
  assert.ok(lo.to.y < -6.70, `y=${lo.to.y}`);
});

test('重播：缺時刻與缺起點時有補，並記在 notes；單打只有兩位球員且用單打寬', () => {
  const m = build({ meta: { discipline: 'WS' }, rallies: [{ winner: 'Us', shots: [{ type: '發高遠' }, { type: '高遠球', startZone: 8 }, { type: '劈吊' }, { type: '挑球', startZone: 2, endZone: 'OUT' }] }] });
  const rp = buildReplay(m, 0);
  assert.equal(rp.timed, false);
  assert.ok(rp.notes.some(n => n.includes('預設飛行時間')));
  assert.ok(rp.notes.some(n => n.includes('缺起點')));
  assert.equal(rp.players.length, 2);
  assert.deepEqual(rp.players.map(p => p.id), ['Us_A', 'Opp_1']);
  assert.equal(rp.court.width, 5.18); assert.equal(rp.court.singles, true);
  assert.ok(Math.abs(rp.shots[0].t1 - FLIGHT_SEC.serveLong) < 1e-9);
  assert.ok(Math.abs(rp.shots[1].t1 - rp.shots[1].t0 - FLIGHT_SEC.lift) < 1e-9);
  // 第 3 拍缺起點 → 用第 2 拍的落點（第 2 拍落點沒填、也沒有下一拍起點 → 用劈吊常見的後場位置）
  assert.ok(rp.shots[2].from.y < -4);
  // 沒有逐拍的回合不能重播
  const rm = build({ rallies: [{ winner: 'Us', totalShots: 5 }] });
  assert.equal(buildReplay(rm, 0).ok, false);
  assert.equal(buildReplay(rm, 3).ok, false);
});

test('重播：sampleReplay 在任意時刻都回傳有限的數值；示範資料每一回合都能重播', () => {
  const demo = makeDemoMatch();
  demo.rallies.forEach((r, i) => {
    const rp = buildReplay(demo, i);
    assert.ok(rp.ok, `${r.id} ${rp.reason}`);
    assert.equal(rp.players.length, 4);
    assert.ok(rp.duration > 0 && Number.isFinite(rp.duration));
    for (const seg of rp.shots) {
      assert.ok(finite(seg.from) && finite(seg.to) && Number.isFinite(seg.apexZ));
      if (seg.end !== 'net' && Math.sign(seg.from.y) !== Math.sign(seg.to.y)) assert.ok(zAtNet(seg) > COURT.netPost, `${r.id} 第 ${seg.no} 拍過網太低`);
    }
    for (let k = -2; k <= 42; k++) {
      const st = sampleReplay(rp, (rp.duration * k) / 40);
      assert.ok(Number.isFinite(st.t) && Number.isInteger(st.shotNo));
      for (const p of st.players) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${r.id} t=${st.t}`);
      if (st.ball) assert.ok(finite(st.ball) && st.ball.z >= 0);
    }
  });
  // 飛行中的球一定有位置；回合開始前夾到 0
  const rp = buildReplay(demo, 0);
  assert.ok(sampleReplay(rp, rp.shots[0].t0 + 0.1).ball);
  assert.equal(sampleReplay(rp, -5).t, 0);
  assert.equal(sampleReplay(rp, NaN).t, 0);
});
