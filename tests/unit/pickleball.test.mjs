// 匹克球（js/sports/pickleball/）的單元測試：manifest、規則引擎（手算序列＋300 場隨機比賽的性質）、推導、一致性提示、統計、匯出、匯入、示範資料。
// 預期值是照規格手算後直接寫死的。故意改壞的測試在 pickleball-mutation.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/pickleball/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';
import { scoreTimeline, matchState, gameScores, timelineIssues, parseCall } from '../../js/sports/pickleball/rules.js';
import { createMatch, validateMatch, parseMatchJson, addRally, removeRally, updateRally, addShot, updateShot, VERSION } from '../../js/sports/pickleball/model.js';
import { deriveMatch, consistencyNotes, kitchenArrival, isDinkRally } from '../../js/sports/pickleball/derive.js';
import { computeStats } from '../../js/sports/pickleball/stats.js';
import { RALLY_FIELDS, RALLY_EXTRA_FIELDS, SHOT_FIELDS, ralliesCsv, shotsCsv, rallyRows, matchJson, summaryText } from '../../js/sports/pickleball/export.js';
import { makeDemoMatch, DEMO_SEED } from '../../js/sports/pickleball/demo.js';
import { createUndo, safeText, UNDO_LIMIT } from '../../js/sports/pickleball/kit.js';
import { PLUG } from '../../js/app/pickleball-plug.js';
import { handChecks, propertyChecks } from './pickleball-checks.mjs';

const W = (s) => [...s].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));

test('pickleball：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'pickleball');
  assert.equal(getSport('pickleball'), manifest);
});

test('規則：手算序列（發球方得分制雙打 20 回合、單打 12 回合、每球得分制三種各 12 回合、決勝局換邊）', () => {
  assert.deepEqual(handChecks(scoreTimeline), []);
});

test('規則：300 場隨機比賽的性質（模式、單雙打、分數、局數、凍結、互換隨機）', () => {
  assert.deepEqual(propertyChecks(scoreTimeline, 300, 1), []);
});

test('規則：matchState 是「下一分」的狀態；gameScores；報分字串解析', () => {
  const m = createMatch({ discipline: 'XD', rallies: W('UUO') });
  const st = matchState(m);
  assert.equal(st.callBefore, '0-2-1');
  assert.equal(st.serveTeam, 'Opp');
  assert.equal(st.server, '1');
  assert.deepEqual(gameScores(m), [{ game: 1, us: 2, opp: 0, done: false }]);
  assert.deepEqual(parseCall('4-2-1'), { serving: 4, receiving: 2, serverNo: 1 });
  assert.equal(parseCall('4–2'), null);
});

test('規則：重打與沒填得分方不改變狀態；比賽結束後的回合被標出來', () => {
  const m = createMatch({ discipline: 'MS', scoring: { bestOf: 1 }, rallies: [...W('UUUUUUUUUUU'), { winner: 'Us' }, { kind: 'let' }] });
  const tl = scoreTimeline(m);
  assert.ok(tl[10].matchOver);
  assert.ok(tl[11].afterMatch && tl[12].afterMatch);
  assert.ok(timelineIssues(m).some(x => x.index === 11));
  const m2 = createMatch({ discipline: 'XD', rallies: [{ winner: 'Us' }, { kind: 'let' }, { winner: null }, { winner: 'Us' }] });
  const t2 = scoreTimeline(m2);
  assert.equal(t2[1].callBefore, '1-0-2');
  assert.equal(t2[2].callBefore, '1-0-2');
  assert.equal(t2[3].callBefore, '1-0-2');
  assert.equal(t2[3].scoreAfter.us, 2);
});

test('規則：精華剪輯——比分未知，發球方只看手動指定', () => {
  const m = createMatch({ discipline: 'XD', edited: true, rallies: [{ winner: 'Us' }, { winner: 'Opp', override: { serveTeam: 'Opp', server: '2' } }, { winner: 'Us' }] });
  const tl = scoreTimeline(m);
  assert.ok(tl.every(e => !e.scoreKnown && e.callBefore == null));
  assert.equal(tl[0].serveTeam, 'Us');
  assert.equal(tl[1].serveTeam, 'Opp');
  assert.equal(tl[1].server, '2');
  assert.equal(tl[2].serveTeam, 'Opp');
  assert.equal(tl[2].server, null);
});

test('規則：影片從中途開始（發球方得分制雙打 7-5-2，我方 B 發球）', () => {
  const m = createMatch({ discipline: 'XD', startState: { game: 2, games: { us: 1, opp: 0 }, points: { us: 7, opp: 5 }, serveTeam: 'Us', server: 'B', serverNo: 2 }, rallies: W('UO') });
  const tl = scoreTimeline(m);
  assert.equal(tl[0].game, 2);
  assert.equal(tl[0].callBefore, '7-5-2');
  assert.equal(tl[0].server, 'B');
  // 我方 7 分（奇數）：開局站右的 A 在左、B 在右 → B 在右區發
  assert.equal(tl[0].serveCourt, 'right');
  assert.equal(tl[1].callBefore, '8-5-2');
  assert.equal(tl[1].serveCourt, 'left');
  assert.ok(tl[1].sideOutAfter);
  assert.equal(matchState(m).callBefore, '5-8-1');
});

test('推導：發球落在廚房 → 建議接發方得分、原因發球失誤；第 1、2 拍失誤的原因', () => {
  const m = createMatch({ discipline: 'XD', rallies: [
    { shots: [{ type: '高深發球', endZone: 2 }] },
    { shots: [{ type: '高深發球', startZone: 8 }, { type: '回發球（深）', endZone: 'NET' }] },
    { shots: [{ type: '高深發球', endZone: 'OUT' }] },
    { shots: [{}, {}, {}, { type: '抽球', endZone: 'OUT' }] },
  ] });
  const d = deriveMatch(m);
  assert.equal(d[0].winner.v, 'Opp'); assert.equal(d[0].errorReason.v, '發球失誤');
  assert.equal(d[1].winner.v, 'Us'); assert.equal(d[1].errorReason.v, '回發球失誤'); assert.equal(d[1].keyPlayer.v, null);
  assert.equal(d[2].winner.v, 'Opp'); assert.equal(d[2].errorReason.v, '發球失誤');
  assert.equal(d[3].winner.v, 'Us'); assert.equal(d[3].errorReason.v, '出界'); assert.equal(d[3].endType.v, '非受迫失誤');
  // 手動優先
  const m2 = updateRally(m, 3, { winner: 'Opp', endType: '主動得分' });
  const d2 = deriveMatch(m2)[3];
  assert.equal(d2.winner.v, 'Opp'); assert.equal(d2.winner.src, 'manual'); assert.equal(d2.errorReason.v, null);
});

test('一致性提示：兩跳規則、廚房內截擊、發球落在廚房，各觸發一次；正常的回合沒有提示', () => {
  const m = createMatch({ discipline: 'XD', rallies: [
    { shots: [{ type: '高深發球' }, { type: '回發球（深）', contact: '截擊（不落地）', startZone: 8 }] },
    { shots: [{ type: '高深發球' }, { type: '回發球（深）' }, { type: '第三拍小球' }, { type: '截擊', contact: '截擊（不落地）', startZone: 2 }] },
    { shots: [{ type: '高深發球', endZone: 1 }] },
    { shots: [{ type: '高深發球' }, { type: '回發球（深）' }, { type: '第三拍小球', contact: '落地後擊球' }, { type: '截擊', contact: '截擊（不落地）', startZone: 5 }] },
  ] });
  const d = deriveMatch(m);
  assert.deepEqual(d[0].notes.map(n => n.code), ['twoBounce']);
  assert.deepEqual(d[1].notes.map(n => n.code), ['kitchenVolley']);
  assert.deepEqual(d[2].notes.map(n => n.code), ['serveKitchen']);
  assert.deepEqual(d[3].notes, []);
  assert.match(d[0].notes[0].msg, /兩跳規則/);
  assert.match(d[1].notes[0].msg, /非截擊區內截擊/);
});

test('到網前、第三拍、丁克回合', () => {
  const m = createMatch({ discipline: 'XD', rallies: [{ winner: 'Us', shots: [
    { startZone: 8 }, { startZone: 7 }, { startZone: 9, type: '第三拍小球' }, { startZone: 2, type: '丁克（網前小球）' },
    { startZone: 1, type: '丁克（網前小球）' }, { startZone: 3, type: '丁克（網前小球）' }, { startZone: 2, type: '丁克（網前小球）' }, { startZone: 2, type: '快打（加速球）', endZone: 5 },
  ] }] });
  const d = deriveMatch(m)[0];
  assert.deepEqual(d.kitchen, { Us: 5, Opp: 4 });
  assert.equal(d.thirdShot, '第三拍小球');
  assert.ok(d.dink);
  assert.equal(kitchenArrival(d.shots, 'Opp'), 4);
  assert.ok(!isDinkRally(d.shots.slice(0, 6)));
  assert.deepEqual(consistencyNotes(d.shots), []);
});

test('統計：手寫小比賽逐項核對分子分母', () => {
  const m = createMatch({ discipline: 'XD', rallies: [
    { winner: 'Us', shots: [{ startZone: 8 }, { startZone: 8, type: '回發球（深）' }, { startZone: 8, type: '第三拍小球', endZone: 5 }] },         // R001 0-0-2 我方發、贏
    { winner: 'Opp', shots: [{ startZone: 8 }, { startZone: 8 }, { startZone: 8, type: '第三拍抽球', endZone: 'NET' }] },                        // R002 1-0-2 我方發、輸 → 換發
    { winner: 'Us', shots: [{ startZone: 8 }, { startZone: 8, type: '回發球（短）' }, { startZone: 8 }, { startZone: 1, type: '丁克（網前小球）', endZone: 'OUT' }] },  // R003 對方發、我方贏
    { winner: 'Opp', shots: [{ startZone: 8 }, { startZone: 8, type: '回發球（深）', endZone: 'OUT' }] },                                       // R004 對方第 2 發球員、我方回發球失誤
    { kind: 'let' },
  ] });
  const st = computeStats(m);
  assert.equal(st.overview.rallies, 4);
  assert.equal(st.overview.sideOuts, 1);
  assert.deepEqual([st.serve.winServing.n, st.serve.winServing.d], [1, 2]);
  assert.deepEqual(st.serve.winServing.ids, ['R001']);
  assert.deepEqual([st.serve.winReceiving.n, st.serve.winReceiving.d], [1, 2]);
  assert.equal(st.third.byType['第三拍小球'].n, 1);
  assert.deepEqual([st.third.byType['第三拍小球'].win.n, st.third.byType['第三拍小球'].win.d], [1, 1]);
  assert.deepEqual([st.third.errors.n, st.third.errors.d], [1, 2]);
  assert.deepEqual([st.returns.byType['回發球（深）'].n, st.returns.byType['回發球（短）'].n], [1, 1]);
  assert.deepEqual([st.returns.errors.n, st.returns.errors.d], [1, 2]);
  assert.deepEqual(st.serve.perTurn.Us, { turns: 1, avg: 1 });
  assert.deepEqual(st.serve.perTurn.Opp, { turns: 1, avg: 1 });
  assert.equal(st.zones.Us[5].n, 1); assert.equal(st.zones.Us[5].won, 1);
  assert.deepEqual(st.reasons.Us['回發球失誤'], ['R004']);
  assert.deepEqual(st.lengths.map(b => b.n), [3, 1, 0, 0]);
  const s2 = computeStats(m, { serve: 'Us' });
  assert.equal(s2.overview.rallies, 2);
  // 篩選「我方發球」時，發球輪仍照整場的切法（不會把一局的幾個發球輪併成一個）
  const demo = makeDemoMatch();
  const all = computeStats(demo), us = computeStats(demo, { serve: 'Us' });
  assert.deepEqual(us.serve.perTurn.Us, all.serve.perTurn.Us);
  assert.equal(us.serve.perTurn.Opp.turns, 0);
  // 違規：對方進廚房截擊、我方得分 → 記在對方最後擊球的人，不記在我方的責任人
  const vm = createMatch({ discipline: 'XD', rallies: [{ winner: 'Us', errorReason: '非截擊區違規（進廚房截擊）', keyPlayer: 'A', shots: [{}, { player: '2', contact: '截擊（不落地）' }] }] });
  assert.deepEqual(Object.keys(computeStats(vm).violations['非截擊區違規（進廚房截擊）']), ['Opp_2']);
  assert.equal(computeStats(m, { game: 2 }).overview.rallies, 0);
});

test('匯出：CSV 表頭逐字相符、BOM、跳脫、公式開頭加單引號', () => {
  assert.deepEqual(RALLY_FIELDS, ['Game_No', 'Call', 'Rally_ID', 'Serve_Team', 'Server', 'Server_No', 'Serve_Court', 'Receiver', 'Total_Shots', 'Duration_Sec', 'Winner', 'Point_Scored', 'Side_Out', 'End_Type', 'Error_Reason', 'Key_Player']);
  assert.deepEqual(RALLY_EXTRA_FIELDS, ['Score_After', 'Game_Point', 'Third_Shot', 'Kitchen_Arrival_Us', 'Kitchen_Arrival_Opp', 'Start_Time', 'End_Time', 'Note', 'Score_Us_Before', 'Score_Opp_Before']);
  assert.deepEqual(SHOT_FIELDS, ['Rally_ID', 'Shot_No', 'Hitter', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Contact', 'Hand', 'Direction', 'Initiative', 'Time_Sec']);
  const m = createMatch({ discipline: 'XD', rallies: [{ winner: 'Us', note: '=HYPERLINK("x"),好球', tStart: 1.234, tEnd: 5.6, shots: [{ t: 1.5, type: '高深發球', startZone: 8, hand: 'FH' }, { t: 2.5, endZone: 'NET' }] }, { winner: 'Opp' }] });
  const csv = ralliesCsv(m);
  assert.ok(csv.startsWith('\uFEFFGame_No,Call,Rally_ID,'));
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[1], `1,0-0-2,R001,Us,Us_A,2,右,Opp_1,2,4.1,Us,1,0,非受迫失誤,回發球失誤,,1-0,,,,,1.23,5.6,"'=HYPERLINK(""x""),好球",0,0`);
  assert.equal(lines[2], '1,1-0-2,R002,Us,Us_A,2,左,Opp_2,,,Opp,0,1,,,,1-0,,,,,,,,1,0');
  // 沒按得分方的回合：Winner 與建議的結局、原因都不寫（只有程式的建議，不是使用者確認的）
  const un = ralliesCsv(createMatch({ discipline: 'XD', rallies: [{ shots: [{ type: '高深發球' }, { endZone: 'OUT' }] }] })).split('\r\n')[1].split(',');
  assert.deepEqual([un[10], un[13], un[14]], ['', '', '']);
  // 只有備註是自由輸入的文字欄，其他文字欄都在 validateMatch 的白名單裡；新增自由文字欄時要記得用 safeText
  assert.deepEqual([...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS].filter(f => /Note/.test(f)), ['Note']);
  const sc = shotsCsv(m).split('\r\n');
  assert.equal(sc[1], 'R001,1,Us_A,8,,高深發球,,FH,,相持,1.5');
  assert.equal(sc[2], 'R001,2,Opp_1,,掛網,,,,,,2.5');
  assert.equal(shotsCsv(createMatch({ discipline: 'XD', rallies: [{ shots: [{}, {}, {}] }] })).split('\r\n')[3].split(',')[2], 'Us');
  assert.equal(safeText('-3'), "'-3");
  assert.equal(rallyRows(m)[0].Third_Shot, '');
});

test('匯入：JSON 來回相同；名稱裡的標籤只是文字；竄改過的檔案被拒絕並有中文原因', () => {
  const m = makeDemoMatch();
  const back = parseMatchJson(matchJson(m));
  assert.ok(back.ok, back.errors.join('；'));
  assert.deepEqual(back.match, m);
  const tagged = createMatch({ usName: '<img src=x onerror=alert(1)>', title: '<b>x</b>' });
  assert.equal(parseMatchJson(matchJson(tagged)).match.meta.us.name, '<img src=x onerror=alert(1)>');
  const base = JSON.parse(matchJson(createMatch({ rallies: W('UO') })));
  const bad = [
    ['不是 JSON', '{"sport":'],
    ['陣列', '[]'],
    ['別的運動', JSON.stringify({ ...base, sport: 'badminton' })],
    ['較新的版本', JSON.stringify({ ...base, version: VERSION + 1 })],
    ['不認得的賽別', JSON.stringify({ ...base, meta: { ...base.meta, discipline: 'XX' } })],
    ['分數不對', JSON.stringify({ ...base, meta: { ...base.meta, scoring: { ...base.meta.scoring, points: 12 } } })],
    ['得分方不對', JSON.stringify({ ...base, rallies: [{ winner: 'Them' }] })],
    ['落點不對', JSON.stringify({ ...base, rallies: [{ shots: [{ endZone: 10 }] }] })],
    ['球員代碼不對', JSON.stringify({ ...base, rallies: [{ shots: [{ player: 'C' }] }] })],
    ['技術不認得', JSON.stringify({ ...base, rallies: [{ shots: [{ type: '殺球' }] }] })],
    ['擊球方式不對', JSON.stringify({ ...base, rallies: [{ shots: [{ contact: 'fly' }] }] })],
    ['開始比分已分勝負', JSON.stringify({ ...base, meta: { ...base.meta, startState: { game: 1, games: { us: 0, opp: 0 }, points: { us: 11, opp: 3 } } } })],
  ];
  for (const [name, text] of bad) {
    const r = parseMatchJson(text);
    assert.equal(r.ok, false, `${name} 應該被拒絕`);
    assert.ok(r.errors.length && /[\u4e00-\u9fff]/.test(r.errors[0]), `${name} 要有中文原因：${r.errors}`);
  }
  assert.equal(validateMatch(null).ok, false);
});

test('修改：新增、刪除、改回合與擊球都回傳新的物件，id 連號、擊球隊伍交替', () => {
  let m = createMatch({ discipline: 'XD' });
  const m0 = m;
  m = addRally(m, { winner: 'Us' });
  m = addRally(m, { winner: 'Opp' });
  m = addRally(m, { winner: 'Us' }, 0);
  assert.equal(m0.rallies.length, 0);
  assert.deepEqual(m.rallies.map(r => r.id), ['R001', 'R002', 'R003']);
  m = addShot(m, 1, { type: '高深發球' });
  m = addShot(m, 1, {});
  m = addShot(m, 1, {});
  assert.deepEqual(m.rallies[1].shots.map(s => s.team), ['Us', 'Opp', 'Us']);
  m = updateShot(m, 1, 1, { player: '2' });
  assert.equal(m.rallies[1].shots[1].player, '2');
  m = removeRally(m, 0);
  assert.deepEqual(m.rallies.map(r => r.id), ['R001', 'R002']);
  const s = addShot(addShot(createMatch({ discipline: 'MS', rallies: [{}] }), 0, {}), 0, {});
  assert.deepEqual(s.rallies[0].shots.map(x => x.player), ['A', '1']);
});

test('復原堆疊：介面用的就是這一個（kit.createUndo、UNDO_LIMIT），至少 30 步，重做在新動作後清空', () => {
  assert.equal(PLUG.core.createUndo, createUndo);
  assert.equal(PLUG.core.UNDO_LIMIT, UNDO_LIMIT);
  assert.ok(UNDO_LIMIT >= 30);
  const u = PLUG.core.createUndo(PLUG.core.UNDO_LIMIT);
  for (let k = 0; k < 40; k++) u.push(k);
  assert.equal(u.depth, 40);
  let cur = 40;
  for (let k = 0; k < 35; k++) cur = u.undo(cur);
  assert.equal(cur, 5);
  cur = u.redo(cur); assert.equal(cur, 6);
  u.push(cur);
  assert.equal(u.canRedo, false);
});

test('示範資料：同一個種子結果相同、通過 timelineIssues、沒有一致性提示、比賽打完', () => {
  const a = makeDemoMatch(DEMO_SEED), b = makeDemoMatch(DEMO_SEED);
  assert.deepEqual(a, b);
  assert.ok(a.meta.demo);
  assert.deepEqual(timelineIssues(a), []);
  assert.ok(scoreTimeline(a).at(-1).matchOver);
  assert.ok(deriveMatch(a).every(d => d.notes.length === 0));
  const st = computeStats(a);
  assert.ok(st.overview.rallies > 30);
  assert.ok(st.serve.winServing.d > 5 && st.kitchen.receiverFirst.d > 5);
  assert.match(summaryText(a), /模擬資料/);
  assert.ok(makeDemoMatch(1).rallies.length > 0);
});
