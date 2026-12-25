// 沙灘排球功能 A：統計、選項過濾、匯出、驗證、示範資料（docs/beach-volleyball/SPEC.md 8.1 最後一段）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, addRally, validateMatch, endTypeOptions, updateRally, deleteRally, insertRally } from '../../js/sports/beach-volleyball/model.js';
import { computeStats } from '../../js/sports/beach-volleyball/stats.js';
import { ralliesCsv, matchJson, parseMatchJson, summaryText, RALLY_FIELDS, RALLY_EXTRA_FIELDS } from '../../js/sports/beach-volleyball/export.js';
import { makeDemoMatch } from '../../js/sports/beach-volleyball/demo.js';
import { scoreTimeline, timelineIssues } from '../../js/sports/beach-volleyball/rules.js';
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
