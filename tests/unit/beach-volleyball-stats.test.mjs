// 沙灘排球功能 A：統計、選項過濾、匯出、驗證、示範資料（docs/beach-volleyball/SPEC.md 8.1 最後一段）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, addRally, validateMatch, endTypeOptions, updateRally, deleteRally, insertRally, normalizeSets, setSetInfo, withValidId } from '../../js/sports/beach-volleyball/model.js';
import { computeStats } from '../../js/sports/beach-volleyball/stats.js';
import { ralliesCsv, matchJson, parseMatchJson, summaryText, RALLY_FIELDS, RALLY_EXTRA_FIELDS } from '../../js/sports/beach-volleyball/export.js';
import { makeDemoMatch, simulateMatch } from '../../js/sports/beach-volleyball/demo.js';
import { scoreTimeline, timelineIssues, currentState, scoringOf } from '../../js/sports/beach-volleyball/rules.js';
import { checkLandmarks, landmarks, inCourt, sideOf, COURT } from '../../js/sports/beach-volleyball/court.js';

function small() {
  let m = createMatch({ now: 0, id: 's', usSideAtStart: 'left' });
  const R = (f) => { m = addRally(m, { set: 1, ...f }, 0); };
  R({ winner: 'Opp', receiver: '1', endType: '攻擊得分', attacker: '1', attackKind: '扣球', attackDir: '斜線', tStart: 0, tEnd: 6 });
  R({ winner: 'Us', receiver: 'A', endType: '攻擊得分', attacker: 'A', attackKind: '吊球', attackDir: '直線', tStart: 20, tEnd: 28 });
  R({ winner: 'Us', receiver: '2', endType: '發球得分', serveKind: '跳發', tStart: 40, tEnd: 42 });
  R({ winner: 'Opp', receiver: '2', endType: '攻擊得分', attacker: '2', attackKind: '扣球', tStart: 60, tEnd: 70 });
  R({ winner: 'Opp', receiver: 'B', endType: '攔網得分', attacker: 'B', tStart: 80, tEnd: 85 });
  R({ winner: 'Us', receiver: 'B', endType: '攻擊失誤', attacker: '1', tStart: 100, tEnd: 109 });
  return m;
}

test('手寫小比賽：接發球輪得分率、發球、發球找誰、進攻、攔網、哪一邊', () => {
  const m = small();
  assert.deepEqual(timelineIssues(m), []);
  const tl = scoreTimeline(m);
  assert.deepEqual(tl.map(d => d.server), ['A', '1', 'B', 'B', '2', '2']);
  const s = computeStats(m);
  const nd = (r) => [r.n, r.d];
  assert.deepEqual(nd(s.sideout.Us.team), [2, 3]);
  assert.deepEqual(nd(s.sideout.Us.byReceiver.A), [1, 1]);
  assert.deepEqual(nd(s.sideout.Us.byReceiver.B), [1, 2]);
  assert.deepEqual(nd(s.sideout.Opp.team), [2, 3]);
  assert.deepEqual(nd(s.sideout.Opp.byReceiver['2']), [1, 2]);
  assert.equal(s.sideout.Us.team.small, true, '分母 < 5 標樣本少');
  assert.deepEqual(nd(s.breakPt.Us.team), [1, 3]);
  assert.deepEqual(nd(s.targeting.Us['1'].share), [1, 3]);
  assert.deepEqual(nd(s.targeting.Us['2'].share), [2, 3]);
  assert.deepEqual(nd(s.targeting.Us['2'].sideout), [1, 2]);
  assert.equal(s.serve.B.serves, 2); assert.deepEqual(nd(s.serve.B.aces), [1, 2]); assert.equal(s.serve.B.turns, 1); assert.equal(s.serve.B.avgPointsPerTurn, 1);
  assert.equal(s.serve.A.avgPointsPerTurn, 0);
  assert.equal(s.attack['1'].attempts, 2); assert.equal(s.attack['1'].efficiency, 0);
  assert.equal(s.attack.A.efficiency, 1); assert.equal(s.attack.B.efficiency, -1);
  assert.deepEqual(nd(s.attack.B.blocked), [1, 1]);
  assert.equal(s.blocks.Opp.n, 1); assert.equal(s.blocks.Us.n, 0);
  assert.deepEqual(s.sources.won, { 攻擊得分: 1, 發球得分: 1, 攻擊失誤: 1 });
  assert.deepEqual(nd(s.sides.left), [3, 6]);
  assert.equal(s.overview.rallies, 6); assert.equal(s.overview.avgDuration, (6 + 8 + 2 + 10 + 5 + 9) / 6);
  assert.deepEqual(s.overview.longestRun, { Us: 2, Opp: 2 });
  // 每個數字點得回回合：ids 是分子的回合
  assert.deepEqual(s.sideout.Us.team.ids, ['R002', 'R006']);
  // 篩選：局、哪一邊
  assert.equal(computeStats(m, { set: 2 }).overview.rallies, 0);
  assert.equal(computeStats(m, { side: 'right' }).overview.rallies, 0);
});

test('選項過濾：得分方是接發隊時沒有「發球得分」、是發球隊時沒有「發球失誤」', () => {
  assert.ok(!endTypeOptions('Opp', 'Us').includes('發球得分'));
  assert.ok(endTypeOptions('Opp', 'Us').includes('發球失誤'));
  assert.ok(endTypeOptions('Us', 'Us').includes('發球得分'));
  assert.ok(!endTypeOptions('Us', 'Us').includes('發球失誤'));
  assert.equal(endTypeOptions(null, 'Us').length, 8);
});

test('CSV：表頭、BOM、跳脫；JSON 來回相同；壞檔與新版本被拒絕', () => {
  let m = small();
  m = updateRally(m, 'R003', { note: '他說 "好球", 對吧\n第二行' });
  const csv = ralliesCsv(m);
  assert.ok(csv.startsWith('\uFEFF'));
  const header = csv.slice(1).split('\r\n')[0];
  assert.equal(header, [...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS].join(','));
  assert.ok(header.startsWith('Set,Score_Before,Rally_ID,Serve_Team,Server,Receiver,Winner,Sideout,End_Type,Attacker,Attack_Kind,Attack_Dir,Serve_Kind,Us_Side,Switch_After,Duration_Sec'));
  assert.ok(csv.includes('"他說 ""好球"", 對吧\n第二行"'));
  const lines = csv.slice(1).split('\r\n');
  assert.ok(lines[1].startsWith('1,0-0,R001,我方,甲,1 號,對方,Y,攻擊得分,1 號,扣球,斜線,,左,N,6.0'));
  const back = parseMatchJson(matchJson(m));
  assert.equal(back.ok, true); assert.deepEqual(back.match, m);
  assert.equal(parseMatchJson('{oops').ok, false);
  assert.equal(parseMatchJson(JSON.stringify({ ...m, sport: 'volleyball' })).ok, false);
  assert.match(parseMatchJson(JSON.stringify({ ...m, version: 99 })).errors.join(), /比這個程式新/);
  assert.equal(validateMatch({ ...m, rallies: [{ ...m.rallies[0], winner: 'X' }] }).ok, false);
  assert.equal(validateMatch({ ...m, rallies: [{ ...m.rallies[0], receiver: 'Z' }] }).ok, false);
  assert.equal(validateMatch({ ...m, rallies: [m.rallies[0], m.rallies[0]] }).ok, false, '編號重複');
  assert.equal(validateMatch({ ...m, meta: { ...m.meta, us: { name: 'x', players: [{ id: 'A', name: 'a' }] } } }).ok, false);
  // 名稱是帶標籤的字串：資料照存，不解讀
  const t = createMatch({ now: 0, usName: '<b>隊</b>' });
  assert.equal(parseMatchJson(matchJson(t)).match.meta.us.name, '<b>隊</b>');
});

test('編輯：改、刪、插入都回傳新物件，原物件不變', () => {
  const m = small();
  const snap = JSON.stringify(m);
  const a = deleteRally(m, 'R001');
  const b = insertRally(m, 0, { set: 1, winner: 'Us' });
  assert.equal(a.rallies.length, 5); assert.equal(b.rallies.length, 7); assert.equal(b.rallies[0].id, 'R007');
  assert.equal(JSON.stringify(m), snap);
});

test('示範資料：固定種子、沒有不一致、接發球輪得分率在 50–75%、摘要註明人工標記', () => {
  const a = makeDemoMatch(), b = makeDemoMatch();
  assert.deepEqual(a, b);
  assert.deepEqual(timelineIssues(a), []);
  assert.equal(validateMatch(a).ok, true);
  const tl = scoreTimeline(a);
  assert.equal(tl[tl.length - 1].matchOver, true);
  const s = computeStats(a);
  for (const t of ['Us', 'Opp']) assert.ok(s.sideout[t].team.p >= 0.5 && s.sideout[t].team.p <= 0.75, `${t} ${s.sideout[t].team.p}`);
  assert.match(summaryText(a), /人工標記/);
});

test('球場：四個角都要、網頂至少一個；界內與兩側', () => {
  assert.equal(landmarks().length, 8);
  assert.equal(COURT.halfLen, 8); assert.equal(COURT.halfWid, 4);
  const ok = { c1: [1, 1], c2: [2, 2], c3: [3, 3], c4: [4, 4], n1: [5, 5] };
  assert.equal(checkLandmarks(ok).ok, true);
  const noCorner = { ...ok, c3: null };
  assert.equal(checkLandmarks(noCorner).ok, false);
  assert.match(checkLandmarks(noCorner).message, /四個角都入鏡/);
  assert.equal(checkLandmarks({ c1: 1, c2: 1, c3: 1, c4: 1 }).ok, false);
  assert.equal(inCourt(7.9, 3.9), true); assert.equal(inCourt(8.5, 0), false); assert.equal(inCourt(8.5, 0, 1), true);
  assert.equal(sideOf(-1), 'A'); assert.equal(sideOf(1), 'B'); assert.equal(sideOf(0), null);
});

// ---------------- 第 1 輪審查之後加的（docs/beach-volleyball/TEST_REPORT.md 第 7 節） ----------------
function play(m, seq) {
  for (const ch of seq) m = addRally(m, { set: currentState(m).set, winner: ch === 'U' ? 'Us' : 'Opp' }, 0);
  return m;
}
const base2 = (o = {}) => createMatch({ now: 0, id: 'r1', usSideAtStart: 'left', ...o });

test('統計：局末 5 分的範圍、最長連續得分不跨局、換邊之間的分段', () => {
  // 10-10 → 我方連 6 分 16-10 → 對方 3 分：局末（任一方 ≥ 16）的只有後面 3 分，我方 0 分
  const m = play(base2(), 'UO'.repeat(10) + 'U'.repeat(6) + 'OOO');
  const s = computeStats(m);
  assert.deepEqual([s.late.n, s.late.d], [0, 3]);
  assert.equal(computeStats(m, { late: true }).overview.rallies, 3);
  // 第 1 局最後我方連 2 分（21-19），第 2 局一開始我方連 3 分：最長是 3，不是 5
  const m2 = play(base2(), 'UO'.repeat(19) + 'UU' + 'UUU');
  assert.equal(computeStats(m2).overview.longestRun.Us, 3);
  // 分段：第 1 局我方連 10 分 → 0-0 到 7-0 一段（7 分），7-0 之後一段（3 分）
  const seg = computeStats(play(base2(), 'U'.repeat(10))).segments;
  assert.deepEqual(seg.map(x => [x.set, x.us, x.opp]), [[1, 7, 0], [1, 3, 0]]);
});

test('統計：發球失誤只算「發球隊失分」的；比賽結束後多記的分不進統計', () => {
  let m = base2();
  m = addRally(m, { set: 1, winner: 'Us', endType: '發球失誤' }, 0); // 不一致：我方發球、我方得分
  m = addRally(m, { set: 1, winner: 'Opp', endType: '發球失誤' }, 0); // 我方發球失誤
  const s = computeStats(m);
  assert.deepEqual([s.serve.A.errors.n, s.serve.A.serves], [1, 2]);
  let over = play(base2({ scoring: { bestOf: 1, finalSetPoints: 3 } }), 'UUU');
  over = addRally(over, { set: 2, winner: 'Opp', endType: '攻擊得分', attacker: '1' }, 0);
  const so = computeStats(over);
  assert.equal(so.overview.rallies, 3);
  assert.equal(so.attack['1'].attempts, 0);
  assert.match(timelineIssues(over).map(x => x.msg).join('|'), /不計入比分與統計/);
});

test('改了前面的回合：局數照比分重推、存的局數不同時有提示、normalizeSets 會改回來', () => {
  let m = play(base2(), 'UO'.repeat(19) + 'UU' + 'UUUUU'); // 第 1 局 21-19，第 2 局 5-0
  m = updateRally(m, m.rallies[39].id, { winner: 'Opp' }); // 局點那一分改成對方 → 20-20
  const tl = scoreTimeline(m);
  assert.deepEqual(tl[41].scoreAfter, { us: 22, opp: 20 }); assert.equal(tl[41].setOver, true);
  assert.equal(tl[44].set, 2); assert.deepEqual(tl[44].setsAfter, { us: 1, opp: 0 });
  const msgs = timelineIssues(m).map(x => x.msg);
  assert.ok(msgs.some(x => /依比分算是第 1 局/.test(x)), msgs.join('|'));
  const { match, moved } = normalizeSets(m);
  assert.equal(moved, 2);
  assert.deepEqual(timelineIssues(match), []);
  assert.deepEqual(match.rallies.slice(40, 42).map(r => r.set), [1, 1]);
});

test('每一局開始前改發球隊、發球順序、起始邊（setSetInfo）', () => {
  let m = play(base2(), 'U'.repeat(21)); // 第 1 局 21-0
  assert.equal(currentState(m).serveTeam, 'Opp', '預設第 2 局由另一隊先發');
  m = setSetInfo(m, 2, { serveTeam: 'Us', serveOrder: { Us: ['B', 'A'], Opp: ['2', '1'] }, usSideAtStart: 'left' }, 0);
  const st = currentState(m);
  assert.deepEqual([st.set, st.serveTeam, st.server, st.usSide], [2, 'Us', 'B', 'left']);
  m = play(m, 'O');
  assert.equal(currentState(m).server, '2');
});

test('技術暫停：開始時總分已超過 21（startScore）不會在第一分觸發', () => {
  const m = play(base2({ startScore: { set: 1, sets: { us: 0, opp: 0 }, points: { us: 15, opp: 10 } } }), 'UO');
  assert.equal(scoreTimeline(m).some(d => d.ttoAfter), false);
});

test('匯入驗證：壞的局數、備註、起始邊、發球修正、計分設定、發球順序、開始比分、文字欄位、重複的球員代號都拒絕', () => {
  const ok = play(base2(), 'UOU');
  assert.equal(validateMatch(ok).ok, true);
  const bad = [
    (m) => { m.rallies[0].set = 0; }, (m) => { m.rallies[0].set = 1e9; }, (m) => { m.rallies[0].note = 5; },
    (m) => { m.meta.usSideAtStart = 'up'; }, (m) => { m.sets[0].usSideAtStart = 'up'; },
    (m) => { m.rallies[0].override = { serveTeam: 'X' }; }, (m) => { m.rallies[0].override = { serveTeam: 'Us', server: '1' }; },
    (m) => { m.meta.scoring.setPoints = 0; }, (m) => { m.meta.scoring.bestOf = 2; }, (m) => { m.meta.scoring.cap = 5; },
    (m) => { m.meta.scoring.switchEvery = null; m.meta.scoring.switchEvery = 'x'; }, (m) => { m.meta.scoring.ttoAt = -1; },
    (m) => { m.sets[0].serveOrder = { Us: ['A', 'A'] }; }, (m) => { m.sets[0].serveOrder = { Us: ['A', '1'] }; },
    (m) => { m.meta.startScore = { set: 1, sets: { us: 0, opp: 0 }, points: { us: -1, opp: 0 } }; },
    (m) => { m.meta.title = 5; }, (m) => { m.meta.us.name = {}; }, (m) => { m.meta.opp.players[0].id = 'A'; },
  ];
  bad.forEach((f, i) => { const m = JSON.parse(JSON.stringify(ok)); f(m); assert.equal(validateMatch(m).ok, false, `第 ${i + 1} 種壞資料沒有被拒絕`); });
  { const m = JSON.parse(JSON.stringify(ok)); m.version = 2; assert.match(validateMatch(m).errors.join(), /比這個程式新/, '版本 2（只比現在新一版）也要拒絕'); }
  { const m = JSON.parse(JSON.stringify(ok)); m.meta.opp.players[0].id = 'A'; assert.match(validateMatch(m).errors.join(), /不能重複/); }
  // 審查時能讓畫面壞掉的那一種：serveOrder 一隊是 null → 視為沒給，另一隊沿用，算得出來
  const m = JSON.parse(JSON.stringify(ok)); m.sets[0].serveOrder = { Us: null };
  assert.equal(validateMatch(m).ok, true);
  assert.doesNotThrow(() => scoreTimeline(m));
});

test('CSV：公式注入防護、Score_After、比分欄位', () => {
  let m = createMatch({ now: 0, usName: '=1+1', usPlayers: ['@SUM(A1)', '-甲'], oppName: '+對', usSideAtStart: 'left' });
  m = addRally(m, { set: 1, winner: 'Opp', note: '=HYPERLINK("x")' }, 0);
  const line = ralliesCsv(m).slice(1).split('\r\n')[1];
  assert.ok(line.startsWith("1,0-0,R001,'=1+1,'@SUM(A1),,'+對,Y,"), line);
  assert.ok(line.includes(`"'=HYPERLINK(""x"")"`), line);
  assert.ok(!/,=|,@|,\+/.test(line), line);
  assert.ok(line.includes(',0-1,'), 'Score_After 是這一分之後的比分');
});

test('示範與模擬：接發球輪得分率跟著指定的那一隊', () => {
  const m = simulateMatch({ seed: 3, pSideout: { Us: 0.9, Opp: 0.3 }, details: false });
  const s = computeStats(m);
  assert.ok(s.sideout.Us.team.p > 0.75 && s.sideout.Opp.team.p < 0.45, `${s.sideout.Us.team.p} ${s.sideout.Opp.team.p}`);
});

// ---------------- 第 2 輪審查之後加的 ----------------
test('沒有可用 id 的紀錄：換一個新的 id（不拒絕、不丟掉）；撞到裝置上的 id 也換', () => {
  const m = play(base2(), 'UO');
  for (const bad of [undefined, null, 5, '', 'a b', '../x']) {
    const x = { ...m, id: bad };
    assert.equal(validateMatch(x).ok, true, `id=${String(bad)} 的紀錄照樣可以載入`);
    const y = withValidId(x, []);
    assert.equal(typeof y.id, 'string'); assert.match(y.id, /^[A-Za-z0-9_.-]{1,80}$/);
    assert.deepEqual(y.rallies, m.rallies);
  }
  assert.equal(withValidId(m, []), m, '可用而且沒撞到：原物件不動');
  const z = withValidId(m, [m.id]);
  assert.notEqual(z.id, m.id); assert.ok(z.id.startsWith(m.id));
  assert.notEqual(withValidId({ ...m, id: 5 }, [], 1).id, withValidId({ ...m, id: 5 }, [], 1).id, '同一毫秒換兩次也不會一樣');
});

test('計分設定：有寫就要是數字（null、文字拒絕）；cap、ttoAt 的 null 是「沒有」', () => {
  const ok = play(base2(), 'UOU');
  for (const k of ['setPoints', 'finalSetPoints', 'bestOf', 'switchEvery', 'finalSwitchEvery']) {
    for (const v of [null, '21', NaN]) {
      const m = JSON.parse(JSON.stringify(ok)); m.meta.scoring[k] = v;
      if (Number.isNaN(v)) m.meta.scoring[k] = 'NaN';
      assert.equal(validateMatch(m).ok, false, `${k}=${String(v)} 應該拒絕`);
    }
  }
  const m = JSON.parse(JSON.stringify(ok)); m.meta.scoring.cap = null; m.meta.scoring.ttoAt = null;
  assert.equal(validateMatch(m).ok, true);
  // 第二道保護：就算沒經過驗證，null 也用預設值
  const sc = scoringOf({ meta: { scoring: { setPoints: null, switchEvery: null, cap: null, ttoAt: null } } });
  assert.deepEqual([sc.setPoints, sc.switchEvery, sc.cap, sc.ttoAt], [21, 7, null, null]);
});

test('CSV 防護：- Tab CR 開頭也加 \'；接發球的人也有防護', () => {
  let m = createMatch({ now: 0, usName: '-2+3', usPlayers: ['\t甲', '\r乙'], oppPlayers: ['=1號', '2 號'], usSideAtStart: 'left' });
  m = addRally(m, { set: 1, winner: 'Opp', receiver: '1', note: '-備註' }, 0);
  m = addRally(m, { set: 1, winner: 'Us', receiver: 'B' }, 0);
  const csv = ralliesCsv(m);
  assert.ok(csv.includes(",'-2+3,"), 'Serve_Team 的 -');
  assert.ok(csv.includes(",'\t甲,"), 'Server 的 Tab');
  assert.ok(csv.includes(",'=1號,"), 'Receiver 的 =');
  assert.ok(csv.includes(`"'\r乙"`), 'Receiver 的 CR（含 CR 的格子要加引號）');
  assert.ok(csv.includes(",'-備註"), 'Note 的 -');
});

test('normalizeSets：精華剪輯（比分未知）時不改存的局數', () => {
  let m = createMatch({ now: 0, edited: true, usSideAtStart: 'left' });
  for (const set of [1, 1, 2, 2, 3]) m = addRally(m, { set, winner: 'Us' }, 0);
  m = updateRally(m, m.rallies[1].id, { winner: 'Opp' });
  const { match, moved } = normalizeSets(m);
  assert.equal(moved, 0);
  assert.deepEqual(match.rallies.map(r => r.set), [1, 1, 2, 2, 3]);
  assert.deepEqual(scoreTimeline(match).map(d => d.set), [1, 1, 2, 2, 3]);
});
