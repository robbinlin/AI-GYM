// 桌球標記核心（規格 10.1 的推導、統計、匯出／匯入、示範資料）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../../js/sports/table-tennis/rules.js';
import * as derive from '../../js/sports/table-tennis/derive.js';
import * as model from '../../js/sports/table-tennis/model.js';
import * as vocab from '../../js/sports/table-tennis/vocab.js';
import * as zones from '../../js/sports/table-tennis/zones.js';
import { computeStats } from '../../js/sports/table-tennis/stats.js';
import * as ex from '../../js/sports/table-tennis/export.js';
import { demoMatch } from '../../js/sports/table-tennis/demo.js';

/** 手寫的小比賽（單打，我方 A 先發）。註解寫每一回合的發球方與結果。 */
function smallMatch() {
  let m = model.createMatch({ discipline: 'MS', id: 'tt-test-0001', now: '2026-01-01T00:00:00.000Z', usPlayers: [{ name: '甲', hand: 'R' }], oppPlayers: [{ name: '丙', hand: 'R' }] });
  const R = (o) => { m = model.addRally(m, o, '2026-01-01T00:00:00.000Z'); };
  R({ tStart: 1, tEnd: 2, winner: 'Us', endType: '主動得分', shots: [{ type: '下旋', endZone: 3, hand: 'FH' }] });                                 // R001 我方發（0-0）發球直接得分
  R({ tStart: 5, tEnd: 6.5, winner: 'Us', endType: '非受迫失誤', errorReason: '接發球失誤', shots: [{ type: '不轉', endZone: 2 }, { type: '劈長', endZone: 'OUT', hand: 'BH' }] });   // R002 我方發（1-0）對方接發失誤
  R({ tStart: 10, tEnd: 13, winner: 'Opp', endType: '主動得分', shots: [{ type: '下旋', endZone: 2 }, { type: '擺短', endZone: 1, hand: 'FH' }, { type: '拉球（弧圈球）', endZone: 9, hand: 'FH' }] });   // R003 對方發（2-0）第 3 拍搶攻得分
  R({ tStart: 20, tEnd: 25, winner: 'Us', endType: '受迫失誤', errorReason: '下網', shots: [{ type: '側下旋', endZone: 5 }, { type: '搓球', endZone: 4, hand: 'BH' }, { type: '搓球', endZone: 6, hand: 'BH' }, { type: '拉球（弧圈球）', endZone: 7, hand: 'FH' }, { type: '擋球', endZone: 'NET', hand: 'BH' }] });   // R004 對方發（2-1）我方第 4 拍逼出失誤
  R({ kind: 'let', tStart: 30, tEnd: 31 });                                                                                                         // R005 重發
  R({ tStart: 35, tEnd: 39, winner: 'Opp', endType: '主動得分', shots: [{ type: '上旋急長', endZone: 8 }, { type: '挑打', endZone: 3, hand: 'FH' }, { type: '快攻', endZone: 5, hand: 'FH' }, { type: '反拉', endZone: 1, hand: 'BH' }] });   // R006 我方發（3-1）對方第 4 拍得分
  R({ kind: 'penalty', winner: 'Opp' });                                                                                                            // R007 判罰（3-2）
  return m;
}

test('table-tennis 推導：方向對照表、Placement 的左右手、發球長短', () => {
  assert.equal(zones.directionOf(2, 1), '斜線');      // 起點中欄、落點側欄
  assert.equal(zones.directionOf(1, 9), '直線');      // 左 → 對方的右
  assert.equal(zones.directionOf(1, 7), '斜線');      // 左 → 對方的左
  assert.equal(zones.directionOf(null, 5), '中路');
  assert.equal(zones.directionOf(3, 'OUT'), null);
  assert.equal(zones.placementOf(9, 'R'), '正手位長');
  assert.equal(zones.placementOf(9, 'L'), '反手位長');
  assert.equal(zones.placementOf(1, 'R'), '反手位短');
  assert.equal(zones.placementOf(4, 'L'), '正手位半出台');
  assert.equal(zones.placementOf(2, 'L'), '中路短');
  assert.equal(zones.placementOf('NET', 'R'), null);
  const m = smallMatch();
  const tl = rules.scoreTimeline(m);
  const d3 = derive.deriveShots(m, m.rallies[2], tl[2]);
  assert.deepEqual(d3.map(s => s.hitterCode), ['Opp_1', 'Us_A', 'Opp_1']);
  assert.deepEqual(d3.map(s => s.direction.v), ['中路', '斜線', '直線']);
  assert.equal(d3[2].placement, '正手位長');           // 落在我方，接球者甲右手
  assert.equal(d3[0].serveLength, '短');
  assert.deepEqual(d3.map(s => s.initiative.v), ['相持', '相持', '主動']);
  // 左手接球者
  const mL = model.updateMeta(m, { us: { ...m.meta.us, players: [{ ...m.meta.us.players[0], hand: 'L' }] } });
  assert.equal(derive.deriveShots(mL, mL.rallies[2], tl[2])[2].placement, '反手位長');
  // 雙打發球一律斜線
  const md = model.syncMatch({ ...model.createMatch({ discipline: 'MD' }), rallies: [model.newRally({ shots: [{ endZone: 3 }, { endZone: 5 }] })] });
  const tld = rules.scoreTimeline(md);
  assert.equal(derive.deriveShots(md, md.rallies[0], tld[0])[0].direction.v, '斜線');
});

test('table-tennis 推導：得分方與結局建議、得分的那一拍', () => {
  const m = smallMatch();
  const tl = rules.scoreTimeline(m);
  const sug = (i) => derive.suggestOutcome(derive.deriveShots(m, m.rallies[i], tl[i]));
  assert.deepEqual(sug(0), { winner: 'Us', endType: '主動得分', errorReason: null });
  assert.deepEqual(sug(1), { winner: 'Us', endType: '非受迫失誤', errorReason: '接發球失誤' });
  assert.deepEqual(sug(3), { winner: 'Us', endType: '非受迫失誤', errorReason: '下網' });
  const m2 = model.syncMatch({ ...model.createMatch({ discipline: 'MS' }), rallies: [model.newRally({ shots: [{ endZone: 'NET' }] }), model.newRally({ shots: [{ endZone: 2 }, { endZone: 5 }, { endZone: 'OUT' }] })] });
  const t2 = rules.scoreTimeline(m2);
  assert.deepEqual(derive.suggestOutcome(derive.deriveShots(m2, m2.rallies[0], t2[0])), { winner: 'Opp', endType: '非受迫失誤', errorReason: '發球失誤' });
  assert.equal(derive.suggestOutcome(derive.deriveShots(m2, m2.rallies[1], t2[1])).errorReason, '出界');
  const dm = derive.deriveMatch(m);
  assert.deepEqual(dm.map(d => d.winShot), [0, null, 2, 3, null, 3, null]);
  // 手動改擊球者：照使用者的、標示不一致
  const m3 = model.updateShot(m, 2, 1, { team: 'Opp', player: '1', fixed: true });
  const d3 = derive.deriveMatch(m3)[2];
  assert.equal(d3.shots[1].hitterCode, 'Opp_1');
  assert.equal(d3.mismatch, true);
});

test('table-tennis 統計：手寫小比賽逐項核對分子與分母', () => {
  const st = computeStats(smallMatch());
  const nd = (r) => [r.n, r.d];
  assert.equal(st.overview.rallies, 6);
  assert.equal(st.overview.lets, 1);
  assert.deepEqual(st.overview.won, { 主動得分: 1, 對方受迫失誤: 1, 對方非受迫失誤: 1, 判罰: 0, 未填: 0, total: 3 });
  assert.deepEqual(st.overview.lost, { 對方主動得分: 2, 我方受迫失誤: 0, 我方非受迫失誤: 0, 判罰: 1, 未填: 0, total: 3 });
  assert.deepEqual([st.overview.shots.avg, st.overview.shots.max], [3, 5]);
  assert.equal(st.overview.duration.max, 5);
  assert.deepEqual(st.lengths.map(l => [l.id, l.count, l.usWin.n, l.usWin.d]), [['1-2', 2, 2, 2], ['3-4', 2, 0, 2], ['5-8', 1, 1, 1], ['9+', 0, 0, 0]]);
  // 三段法
  const P = (t, ph) => [st.phases[t][ph].W, st.phases[t][ph].L, st.phases[t][ph].usage.n, st.phases[t][ph].usage.d];
  assert.deepEqual(P('Us', '發搶段'), [2, 0, 2, 5]);
  assert.deepEqual(P('Us', '接搶段'), [1, 1, 2, 5]);
  assert.deepEqual(P('Us', '相持段'), [0, 1, 1, 5]);
  assert.deepEqual(P('Opp', '發搶段'), [1, 0, 1, 5]);
  assert.deepEqual(P('Opp', '接搶段'), [1, 2, 3, 5]);
  assert.deepEqual(P('Opp', '相持段'), [0, 1, 1, 5]);
  assert.equal(st.unphased, 1);
  assert.equal(st.phases.Us['發搶段'].rate.small, true);
  // 發球與接發球
  assert.deepEqual(nd(st.serve.win.Us), [2, 3]);   // R007 是判罰，不算發球輪
  assert.deepEqual(st.serve.win.Us.ids, ['R001', 'R002']);
  assert.deepEqual(nd(st.serve.win.Opp), [1, 2]);
  assert.deepEqual(nd(st.serve.byServeNo[1]), [1, 2]);   // R001（第 1 球）勝、R006（第 1 球）負
  assert.deepEqual(nd(st.serve.byServeNo[2]), [1, 1]);   // R002 勝（R007 判罰不算）
  assert.deepEqual(Object.keys(st.serve.byServeNo), ['1', '2']);
  assert.deepEqual(nd(st.serve.direct), [2, 3]);
  assert.deepEqual(nd(st.serve.faults), [0, 3]);
  assert.deepEqual(nd(st.serve.third), [1, 1]);
  assert.deepEqual(nd(st.serve.thirdWin), [0, 1]);
  assert.deepEqual(nd(st.receive.win), [1, 2]);
  assert.deepEqual(nd(st.receive.errors), [0, 2]);
  assert.deepEqual(nd(st.receive.attacked), [1, 2]);
  assert.deepEqual(st.receive.types.map(t => [t.type, t.count, t.win.n]), [['擺短', 1, 0], ['搓球', 1, 1]]);
  const s1 = st.serve.types.find(t => t.type === '下旋');
  assert.deepEqual([s1.length, s1.side, s1.count, s1.win.n], ['短', '正手位', 1, 1]);
  // 技術、落點、正反手
  const tUs = (type, hand) => st.tech.Us.find(t => t.type === type && t.hand === hand);
  assert.deepEqual([tUs('拉球（弧圈球）', 'FH').count, tUs('拉球（弧圈球）', 'FH').wins], [1, 1]);
  assert.equal(st.tech.Opp.find(t => t.type === '擋球').errors, 1);
  assert.deepEqual(st.place.Us.zones[3], { count: 1, wins: 1 });
  assert.deepEqual(st.place.Us.zones[5], { count: 1, wins: 0 });
  assert.equal(st.place.Opp.net, 1);
  assert.equal(st.place.Opp.out, 1);
  assert.deepEqual(st.place.Opp.zones[1], { count: 1, wins: 1 });
  assert.equal(st.hands.Us_A.FH.count, 4);
  assert.equal(st.hands.Us_A.BH.count, 1);
  assert.deepEqual([st.hands.Us_A.fhShare.n, st.hands.Us_A.fhShare.d], [4, 5]);
  assert.equal(st.hands.Us_A.FH.wins, 2);   // R001 發球直接得分、R004 第 4 拍逼出失誤
  // 連續得失分、關鍵分、失分原因
  assert.deepEqual(st.streaks, { win: 2, loss: 2 });
  assert.equal(st.keyPoint.key.win.d, 0);
  assert.deepEqual(nd(st.keyPoint.other.win), [3, 6]);
  assert.equal(st.errorReasons['對方主動得分'].n, 2);
  // 篩選
  assert.equal(computeStats(smallMatch(), { serve: 'Opp' }).overview.rallies, 2);
  assert.equal(computeStats(smallMatch(), { game: 2 }).overview.rallies, 0);
  assert.equal(computeStats(smallMatch(), { keyOnly: true }).overview.rallies, 0);
  assert.equal(computeStats(smallMatch(), { player: 'Us_A' }).overview.rallies, 6);
});

test('table-tennis 統計：救回對方局點、連續得失分每局分開算、21 分制每一輪 5 球都有', () => {
  // 第 1 局：對方 10-0 局點，我方連得 3 分（救回 3 個局點）後對方得分 11-3；第 2 局：我方連得 2 分
  let m = model.createMatch({ discipline: 'MS', id: 'tt-test-0002', now: '2026-01-01T00:00:00.000Z' });
  const seq = 'O'.repeat(10) + 'UUU' + 'O' + 'UU';
  for (const c of seq) m = model.addRally(m, { winner: c === 'U' ? 'Us' : 'Opp' }, '2026-01-01T00:00:00.000Z');
  const st = computeStats(m);
  assert.deepEqual([st.keyPoint.gamePointOppSaved.n, st.keyPoint.gamePointOppSaved.d], [3, 4]);
  assert.deepEqual(st.streaks, { win: 3, loss: 10 });
  // 第 1 局交替得分到 10 平，我方再連得 2 分（12-10）；第 2 局我方先連得 2 分。每局分開算 → 最長連得 2（不分局會是 4）
  let m2 = model.createMatch({ discipline: 'MS', id: 'tt-test-0003', now: '2026-01-01T00:00:00.000Z' });
  for (const c of 'UO'.repeat(10) + 'UU' + 'UU') m2 = model.addRally(m2, { winner: c === 'U' ? 'Us' : 'Opp' }, '2026-01-01T00:00:00.000Z');
  assert.equal(scoreTimelineGames(m2), '12-10 2-0');
  assert.deepEqual(computeStats(m2).streaks, { win: 2, loss: 1 });
  // 21 分制：每人連發 5 球，這一輪第 1–5 球都有
  let m3 = model.createMatch({ discipline: 'MS', points: 21, id: 'tt-test-0004', now: '2026-01-01T00:00:00.000Z' });
  for (let i = 0; i < 10; i++) m3 = model.addRally(m3, { winner: 'Us' }, '2026-01-01T00:00:00.000Z');
  const s3 = computeStats(m3);
  assert.deepEqual(Object.keys(s3.serve.byServeNo), ['1', '2', '3', '4', '5']);
  assert.ok([1, 2, 3, 4, 5].every(k => s3.serve.byServeNo[k].d === 1));
});
const scoreTimelineGames = (m) => rules.gameScores(m).map(g => `${g.us}-${g.opp}`).join(' ');

test('table-tennis 統計：雙打的組合勝率與關鍵分、局點', () => {
  const m = demoMatch({ seed: 11, discipline: 'XD' });
  const st = computeStats(m);
  const sumCombos = Object.values(st.doubles.combos).reduce((s, r) => s + r.d, 0);
  assert.equal(sumCombos, st.overview.rallies - m.rallies.filter(r => r.kind === 'penalty').length);   // 判罰沒有發球
  const tl = rules.scoreTimeline(m);
  const gpUs = tl.filter(e => e.counts && e.gamePointFor === 'Us').length;
  assert.equal(st.keyPoint.gamePointUs.d, gpUs);
  const key = tl.filter(e => e.counts && e.isKeyPoint).length;
  assert.equal(st.keyPoint.key.win.d, key);
  assert.equal(computeStats(m, { keyOnly: true }).overview.rallies, key);
});

test('table-tennis 匯出：兩張表的表頭逐字相符、BOM、引號跳脫、公式開頭字元', () => {
  let m = smallMatch();
  m = model.updateRally(m, 0, { note: '=1+1' });
  m = model.updateRally(m, 1, { note: 'a,"b"\n第二行' });
  const rc = ex.ralliesCsv(m), sc = ex.shotsCsv(m);
  assert.ok(rc.startsWith('\uFEFF'));
  assert.ok(sc.startsWith('\uFEFF'));
  assert.equal(rc.slice(1).split('\r\n')[0], 'Set_Score,Rally_ID,Serve_Team,Server,Receiver,Serve_No,Total_Shots,Duration_Sec,Winner,End_Type,Error_Reason,Phase_Us,Phase_Opp,Win_Shot_No,Game,Score_After,Kind,Key_Point,Game_Point,Shot_Bin,Start_Time,End_Time,Source,Note');
  assert.equal(sc.slice(1).split('\r\n')[0], 'Rally_ID,Shot_No,Hitter,Hand,Shot_Type,End_Zone,Placement,Direction,Initiative,Phase,Distance,Time_Sec');
  assert.ok(rc.includes(",'=1+1\r\n"));
  assert.ok(rc.includes('"a,""b""\n第二行"'));
  const rows = ex.rallyRows(m);
  assert.deepEqual([rows[0].Set_Score, rows[2].Set_Score, rows[3].Set_Score, rows[5].Set_Score, rows[6].Set_Score], ['1_0-0', '1_2-0', '1_2-1', '1_3-1', '1_3-2']);
  assert.deepEqual(rows.map(r => r.Serve_No), ['1', '2', '1', '2', '1', '1', '2']);
  assert.deepEqual([rows[3].Win_Shot_No, rows[3].Phase_Us, rows[3].Phase_Opp], ['4', '接搶段', '相持段']);
  assert.equal(rows[4].Kind, 'let');
  const srows = ex.shotRows(m);
  assert.equal(srows.find(r => r.Rally_ID === 'R004' && r.Shot_No === '5').End_Zone, '下網');
  assert.equal(srows.find(r => r.Rally_ID === 'R002' && r.Shot_No === '2').End_Zone, '出界');
  assert.equal(ex.csvSafe('-3.5'), '-3.5');
  assert.equal(ex.csvSafe('@x'), "'@x");
  assert.equal(ex.csvSafe('+x'), "'+x");
  assert.equal(ex.csvSafe('\n=1+1'), "'\n=1+1");   // 前面有換行或空白也要擋
  assert.equal(ex.csvSafe('  @x'), "'  @x");
  assert.equal(ex.csvSafe('-1e5'), '-1e5');
});

test('table-tennis 改設定（rebaseMatch）：雙打改單打、七戰改三戰，結果一定通過 validateMatch；握拍與風格保留', () => {
  let m = model.createMatch({ discipline: 'MD', scoring: { bestOf: 7 }, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, usPlayers: [{ name: '甲', grip: 'penhold', style: '快攻' }, { name: '乙' }] });
  for (let i = 0; i < 11; i++) m = model.addRally(m, { winner: 'Us' });
  m = model.setGameFirst(m, 2, { team: 'Opp', player: '2' });
  m = model.setGameFirst(m, 6, { team: 'Us', player: 'B' });
  m = model.addRally(m, { winner: 'Opp', shots: [{ endZone: 3 }, { endZone: 'OUT', team: 'Opp', player: '2', fixed: true }] });
  m = model.updateRally(m, 11, { override: { server: { team: 'Opp', player: '2' }, receiver: { team: 'Us', player: 'B' } } });
  const base = model.createMatch({ discipline: 'MS', scoring: { bestOf: 3 }, usPlayers: [{ name: '甲' }], id: m.id, now: m.createdAt });
  const out = model.rebaseMatch(m, base);
  const v = model.validateMatch(JSON.parse(JSON.stringify(out)));
  assert.equal(v.ok, true, v.errors.join('；'));
  assert.equal(out.rallies.length, 12);
  assert.deepEqual(out.games.map(g => g.no), [1]);           // 第 2 局的 Opp_2、第 6 局（超過三戰）都丟掉
  assert.equal(out.rallies[11].override, null);
  assert.equal(out.rallies[11].shots[1].fixed, undefined);
  assert.deepEqual([out.meta.us.players[0].grip, out.meta.us.players[0].style], ['penhold', '快攻']);
  // 只改標題：開局安排與回合都保留
  const same = model.rebaseMatch(m, model.createMatch({ discipline: 'MD', scoring: { bestOf: 7 }, title: '新標題', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, id: m.id, now: m.createdAt }));
  assert.deepEqual(same.games.map(g => `${g.no}${g.firstServer.team}${g.firstServer.player}`), ['1UsA', '2Opp2', '6UsB']);
  assert.deepEqual(same.rallies[11].override.server, { team: 'Opp', player: '2' });
  assert.equal(model.validateMatch(JSON.parse(JSON.stringify(same))).ok, true);
});

test('table-tennis 匯入：JSON 匯出再匯入完全相同；名稱的標籤只是文字', () => {
  const m = model.updateMeta(demoMatch({ seed: 5, discipline: 'MD' }), { title: '<img src=x onerror=alert(1)>' });
  const back = ex.parseMatchJson(ex.matchJson(m));
  assert.equal(back.ok, true, back.errors.join('；'));
  assert.deepEqual(back.match, m);
  assert.equal(back.match.meta.title, '<img src=x onerror=alert(1)>');
  // 控制字元去掉、長度上限
  const j = JSON.parse(ex.matchJson(m));
  j.meta.title = 'a\u0007b' + 'x'.repeat(500);
  const c = ex.parseMatchJson(JSON.stringify(j));
  assert.equal(c.ok, true);
  assert.equal(c.match.meta.title.length, vocab.LIMITS.title);
  assert.ok(c.match.meta.title.startsWith('abx'));
});

test('table-tennis 匯入：竄改過的檔案被拒絕並有中文原因（至少 10 種），較新版本與錯的 sport 也拒絕', () => {
  const good = JSON.parse(ex.matchJson(smallMatch()));
  const T = (fn) => { const o = JSON.parse(JSON.stringify(good)); fn(o); return JSON.stringify(o); };
  const bad = {
    '不是 JSON': '{ "sport": ',
    '陣列': '[]',
    '錯的 sport': T(o => { o.sport = 'badminton'; }),
    '較新版本': T(o => { o.version = 2; }),
    '賽別': T(o => { o.meta.discipline = 'XX'; }),
    '計分設定': T(o => { o.meta.scoring.serveEvery = 3; }),
    '得分方': T(o => { o.rallies[0].winner = 'Them'; }),
    '落點': T(o => { o.rallies[0].shots[0].endZone = 12; }),
    '開始比分': T(o => { o.meta.startScore = { game: 2, games: { us: 0, opp: 0 }, points: { us: 3, opp: 1 } }; }),
    '沒有 games': T(o => { delete o.games; }),
    '技術': T(o => { o.rallies[2].shots[1].type = '亂打'; }),
    '負的時間': T(o => { o.rallies[0].tStart = -5; }),
    '發球者': T(o => { o.rallies[0].override = { server: { team: 'Us', player: '9' } }; }),
    '回合種類': T(o => { o.rallies[0].kind = 'ace'; }),
    '持拍手': T(o => { o.meta.us.players[0].hand = 'X'; }),
  };
  for (const [name, text] of Object.entries(bad)) {
    const r = ex.parseMatchJson(text);
    assert.equal(r.ok, false, `${name} 應該被拒絕`);
    assert.ok(r.errors.length && /[\u4e00-\u9fff]/.test(r.errors[0]), `${name} 要有中文原因：${r.errors[0]}`);
  }
  assert.ok(Object.keys(bad).length >= 10);
  assert.match(ex.parseMatchJson(T(o => { o.version = 2; })).errors[0], /較新版本/);
  assert.match(ex.parseMatchJson(T(o => { o.sport = 'badminton'; })).errors[0], /不是桌球/);
});

test('table-tennis 示範資料：同一個種子兩次相同、通過自我檢查、雙打發球落在對角、三段法三段都有資料', () => {
  for (const disc of ['MS', 'WS', 'MD', 'WD', 'XD']) {
    const a = demoMatch({ seed: 21, discipline: disc }), b = demoMatch({ seed: 21, discipline: disc });
    assert.deepEqual(a, b);
    assert.deepEqual(rules.timelineIssues(a), [], disc);
    assert.equal(model.matchFinished(a), true);
    const st = computeStats(a);
    for (const t of vocab.TEAMS) for (const ph of vocab.PHASES) assert.ok(st.phases[t][ph].W + st.phases[t][ph].L > 0, `${disc} ${t} ${ph}`);
    if (vocab.isDoubles(disc)) for (const r of a.rallies) if (r.shots.length && zones.isZone(r.shots[0].endZone)) assert.equal(zones.zoneCol(r.shots[0].endZone), 2, '雙打發球落在接發者的右半區');
    assert.ok(a.rallies.some(r => r.kind === 'let') && a.rallies.some(r => r.kind === 'penalty'));
    // 示範的得分方與最後一拍一致
    for (const d of derive.deriveMatch(a)) if (d.shots.length) assert.equal(d.suggestion.winner, a.rallies[d.index].winner);
  }
  assert.notDeepEqual(demoMatch({ seed: 1 }).rallies, demoMatch({ seed: 2 }).rallies);
});

// ---------- 第 2 輪審查 ----------
import { snapFps, frameStepTarget, frameLabel } from '../../js/sports/table-tennis/video.js';

test('table-tennis 第 2 輪：雙打第 1 球手動改發球者後，自我檢查用引擎推出的第 2 局先發方', () => {
  let m = model.createMatch({ discipline: 'MD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } });
  for (let i = 0; i < 11; i++) m = model.addRally(m, { winner: 'Us' });
  m = model.updateRally(m, 0, { override: { server: { team: 'Opp', player: '1' }, receiver: { team: 'Us', player: 'A' } } });
  const ok = model.setGameFirst(m, 2, { team: 'Us', player: 'B' });
  assert.equal(rules.scoreTimeline(model.addRally(ok, { winner: 'Opp' }))[11].serveTeam, 'Us');
  assert.deepEqual(rules.timelineIssues(ok).filter(x => x.code === 'firstServer'), []);
  const bad = model.setGameFirst(m, 2, { team: 'Opp', player: '2' });
  assert.equal(rules.timelineIssues(bad).filter(x => x.code === 'firstServer').length, 1);
  // 還沒打到的局：從最後一局往後交替推
  const far = model.setGameFirst(ok, 4, { team: 'Us', player: 'A' });
  assert.equal(rules.timelineIssues(far).filter(x => x.code === 'firstServer').length, 0);   // 第 2 局我方、第 3 局對方、第 4 局我方
});

test('table-tennis 第 2 輪：改設定在雙打之間（男雙→混雙）保留 override 與手動擊球者；單打↔雙打才清掉並回報數量', () => {
  let m = model.createMatch({ discipline: 'MD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } });
  m = model.addRally(m, { winner: 'Us', override: { server: { team: 'Us', player: 'B' }, receiver: { team: 'Opp', player: '2' } }, shots: [{ endZone: 3, team: 'Opp', player: '2', fixed: true }] });
  const info = {};
  const xd = model.rebaseMatch(m, model.createMatch({ discipline: 'XD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, id: m.id, now: m.createdAt }), undefined, info);
  assert.deepEqual(xd.rallies[0].override.server, { team: 'Us', player: 'B' });
  assert.equal(xd.rallies[0].shots[0].fixed, true);
  assert.deepEqual([info.overrides, info.hitters], [0, 0]);
  const info2 = {};
  const ms = model.rebaseMatch(m, model.createMatch({ discipline: 'MS', id: m.id, now: m.createdAt }), undefined, info2);
  assert.equal(ms.rallies[0].override, null);
  assert.deepEqual([info2.overrides, info2.hitters], [1, 1]);
  assert.equal(model.validateMatch(JSON.parse(JSON.stringify(ms))).ok, true);
});

test('table-tennis 第 2 輪：影片開始的那一局改了，原本開始那一局的項目要丟掉', () => {
  const m = model.createMatch({ discipline: 'MS', startScore: { game: 3, games: { us: 1, opp: 1 }, points: { us: 2, opp: 3 } }, firstServer: { team: 'Opp', player: '1' } });
  const info = {};
  const out = model.rebaseMatch(m, model.createMatch({ discipline: 'MS', firstServer: { team: 'Us', player: 'A' }, id: m.id, now: m.createdAt }), undefined, info);
  assert.deepEqual(out.games.map(g => g.no), [1]);
  assert.equal(info.games, 1);
  assert.deepEqual(rules.timelineIssues(out).filter(x => x.code === 'firstServer'), []);
});

test('table-tennis 第 2 輪：輪換發球法的預設發球者＝上一球的接發者（一輪中間時和照比分推的不同）', () => {
  let m = model.createMatch({ discipline: 'MS', scoring: { expedite: true } });
  m = model.addRally(m, { winner: 'Us' });               // 1-0：我方 A 發、對方 1 接；照比分下一球仍是我方發（第 2 球）
  assert.equal(rules.currentState(m).server.team, 'Us');
  assert.deepEqual(rules.expediteDefaultServer(m), { team: 'Opp', player: '1' });
  assert.deepEqual(rules.expediteDefaultServer(model.createMatch({ discipline: 'MS' })), { team: 'Us', player: 'A' });   // 這一局還沒打
});

test('table-tennis 第 2 輪：逐格對齊常見幀率、跳到格的中間（WebM 整數毫秒的時間戳也每次前進一格）', () => {
  assert.equal(snapFps(62.5), 60);
  assert.equal(snapFps(30.4), 30);
  assert.equal(snapFps(29.9), 29.97);
  assert.equal(snapFps(24.05), 24);
  assert.equal(snapFps(43), 43);
  assert.equal(snapFps(2), null);
  assert.equal(frameLabel(60), '1 格（1/60 秒）');
  assert.equal(frameLabel(29.97), '1 格（1/29.97 秒）');
  assert.equal(frameLabel(null), '1/30 秒');
  for (const fps of [30, 60, 25, 29.97]) {
    const fd = 1 / fps;
    const stamp = (k) => Math.round(k * fd * 1000) / 1000;                 // WebM：整數毫秒
    const shown = (t) => { let k = 0; while (stamp(k + 1) <= t + 1e-9) k++; return k; };   // 播放器顯示時間戳 ≤ t 的最後一格
    let t = 1.0, prev = shown(t);
    for (let i = 0; i < 24; i++) { t = frameStepTarget(t, 1, fd); const k = shown(t); assert.equal(k, prev + 1, `${fps} fps 第 ${i + 1} 下`); prev = k; }
    for (let i = 0; i < 5; i++) { t = frameStepTarget(t, -1, fd); const k = shown(t); assert.equal(k, prev - 1, `${fps} fps 往回第 ${i + 1} 下`); prev = k; }
  }
});
