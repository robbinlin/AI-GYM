// 跆拳道（js/sports/taekwondo/）的單元測試（規格 10.1）：manifest、規則引擎（手寫比賽＋300 場隨機比賽）、推導欄位、統計、匯出、匯入、示範資料。
// 預期值是照規格手算後寫死的。故意改壞的測試在 taekwondo-mutation.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/taekwondo/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';
import { scoreTimeline, pointsOf, clockOf, timelineIssues } from '../../js/sports/taekwondo/rules.js';
import { createMatch, validateMatch, parseMatchJson, addEvent, updateEvent, removeEvent, updateRound, sortEvents, VERSION, createUndo, UNDO_LIMIT, latestTime, latestEventTime } from '../../js/sports/taekwondo/model.js';
import { deriveEvents, phaseOf } from '../../js/sports/taekwondo/derive.js';
import { computeStats } from '../../js/sports/taekwondo/stats.js';
import { EVENT_FIELDS, EVENT_EXTRA_FIELDS, ROUND_FIELDS, eventsCsv, roundsCsv, matchJson, summaryText } from '../../js/sports/taekwondo/export.js';
import { makeDemoMatch, DEMO_SEED } from '../../js/sports/taekwondo/demo.js';
import { DEFAULT_POINTS, DISCLAIMER } from '../../js/sports/taekwondo/vocab.js';
import { handChecks, propertyChecks, S, G, A } from './taekwondo-checks.mjs';

test('taekwondo：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'taekwondo');
  assert.equal(getSport('taekwondo'), manifest);
});

test('規則：手寫比賽（bo3 的四種結束、平分逐項比較、2-0、1-1；累計制的分差、減分、黃金回合三種結束；修正；提前結束）', () => {
  assert.deepEqual(handChecks(scoreTimeline), []);
});

test('規則：300 場隨機比賽的性質（青紅對調、前綴、刪掉不計分事件、分值乘 2、平分項目拿掉、判定優先…）', () => {
  assert.deepEqual(propertyChecks(scoreTimeline, 300, 1), []);
});

test('規則：pointsOf 與分值表', () => {
  const r = { points: DEFAULT_POINTS };
  assert.deepEqual(pointsOf(S(1, 'chung', 'punch'), r), { to: 'chung', pts: 1, gamjeomOf: null, issue: null });
  assert.equal(pointsOf(S(1, 'chung', 'trunkTurn'), r).pts, 4);
  assert.equal(pointsOf(S(1, 'chung', 'headTurn'), r).pts, 5);
  assert.deepEqual(pointsOf(G(1, 'chung'), r), { to: 'hong', pts: 1, gamjeomOf: 'chung', issue: null });
  assert.equal(pointsOf({ kind: 'score', by: 'hong', technique: '旋踢', target: null }, r).issue, 'noTarget');
  assert.equal(pointsOf({ kind: 'score', by: 'hong', technique: '正拳', target: 'head' }, r).issue, 'punchHead');
  assert.equal(pointsOf({ kind: 'score', by: 'hong', points: 7, target: 'head' }, r).pts, 7);
  assert.equal(pointsOf(A(1, 'hong', -2), r).pts, -2);
  assert.equal(pointsOf({ kind: 'note', by: 'hong' }, r).pts, 0);
});

test('規則：回合時鐘扣掉暫停', () => {
  const rd = { tStart: 10, pauses: [[20, 30], [40, null]] };
  assert.equal(clockOf(rd, 15), 5);
  assert.equal(clockOf(rd, 25), 10);
  assert.equal(clockOf(rd, 35), 15);
  assert.equal(clockOf(rd, 50), 20);
  assert.equal(clockOf({ tStart: null }, 5), null);
});

test('推導：Lead_Change、Run、Phase、First_Score、Source、分差（我方視角）', () => {
  const m = createMatch({ perspective: 'hong', rounds: [{ no: 1, tStart: 0, tEnd: 130, pauses: [], decision: null }], events: [
    S(1, 'chung', 'trunk', 10), S(1, 'hong', 'head', 50), G(1, 'chung', 60), S(1, 'chung', 'punch', 70), S(1, 'chung', 'head', 100), { kind: 'note', round: 1, by: 'chung', t: 110 },
  ] });
  const { rows } = deriveEvents(m);
  assert.deepEqual(rows.map(r => r.leadChange), [false, true, false, false, true, false]);
  assert.deepEqual(rows.map(r => r.run), [1, 1, 2, 1, 2, null]);
  assert.deepEqual(rows.map(r => r.phase), ['前段', '中段', '中段', '中段', '後段', '後段']);
  assert.deepEqual(rows.map(r => r.firstScore), [true, false, false, false, false, false]);
  assert.deepEqual(rows.map(r => r.source), ['技術', '技術', '對方減分', '技術', '技術', null]);
  assert.deepEqual(rows.map(r => r.diffAfter), [-2, 1, 2, 1, -2, -2]);
  assert.equal(phaseOf(null, 120), null);
});

test('統計：手寫比賽逐項核對分子分母', () => {
  const m = createMatch({ trackAttempts: true, rounds: [{ no: 1, tStart: 0, tEnd: 120, pauses: [[30, 60]], decision: null }], events: [
    { ...S(1, 'chung', 'head', 5), leg: 'R', stance: '後腳', situation: '反擊' }, S(1, 'chung', 'trunkTurn', 70), S(1, 'hong', 'punch', 75), G(1, 'hong', 80),
    { kind: 'gamjeom', round: 1, by: 'hong', t: 90, reason: '出界' }, { kind: 'attempt', round: 1, by: 'chung', t: 95, technique: '旋踢', target: 'head' }, A(1, 'hong', 2),
  ] });
  const st = computeStats(m);
  assert.deepEqual(st.overview.totals, { chung: 9, hong: 3 });
  assert.equal(st.overview.effectiveSec, 90);
  assert.equal(st.sources.chung.head.pts, 3); assert.equal(st.sources.chung.trunkTurn.n, 1); assert.equal(st.sources.chung.gamjeom.pts, 2);
  assert.equal(st.sources.hong.adjust.pts, 2); assert.equal(st.sources.hong.punch.n, 1);
  assert.deepEqual([st.headTurn.chung.head.n, st.headTurn.chung.head.d], [3, 9]);
  assert.deepEqual([st.headTurn.chung.turning.n, st.headTurn.chung.turning.d], [4, 9]);
  assert.deepEqual([st.legs.chung.fill.n, st.legs.chung.fill.d], [1, 2]);
  assert.equal(st.legs.chung.by.R.pts, 3);
  assert.deepEqual(Object.keys(st.gamjeom.hong.reasons).sort(), ['出界', '未填']);
  assert.deepEqual([st.gamjeom.hong.shareOfOpp.n, st.gamjeom.hong.shareOfOpp.d], [2, 9]);
  assert.deepEqual([st.attempts.chung['旋踢'].n, st.attempts.chung['旋踢'].d], [1, 2]);
  assert.equal(st.longestRun.n, 2);
  assert.equal(st.leadChanges.length, 0);
  assert.equal(computeStats(m, { side: 'hong' }).sources.chung, undefined);
});

test('修改：新增、改、刪事件都回傳新物件；事件依回合與時間排序；id 不重複', () => {
  let m = createMatch({});
  const m0 = m;
  m = addEvent(m, S(1, 'chung', 'trunk', 20));
  m = addEvent(m, S(1, 'hong', 'trunk', 10));
  m = addEvent(m, S(2, 'hong', 'head', 5));
  assert.equal(m0.events.length, 0);
  assert.deepEqual(m.events.map(e => e.id), ['E002', 'E001', 'E003']);
  m = updateEvent(m, 'E002', { t: 30 });
  assert.deepEqual(m.events.map(e => e.id), ['E001', 'E002', 'E003']);
  m = removeEvent(m, 'E001');
  m = addEvent(m, G(1, 'hong', 40));
  assert.deepEqual(m.events.map(e => e.id), ['E002', 'E004', 'E003']);
  m = updateRound(m, 1, { tEnd: 50 });
  assert.equal(m.rounds.find(r => r.no === 1).tEnd, 50);
  assert.deepEqual(sortEvents([{ round: 2, t: null }, { round: 1, t: 5 }]).map(e => e.round), [1, 2]);
});

test('復原堆疊（介面用的 createUndo）至少 30 步；碼表接續的時間；回合數只能是奇數（每回合獨立計分）', () => {
  assert.ok(UNDO_LIMIT >= 30);
  const u = createUndo(UNDO_LIMIT);
  for (let k = 0; k < 40; k++) u.push(k);
  let cur = 40;
  for (let k = 0; k < 35; k++) cur = u.undo(cur);
  assert.equal(cur, 5);
  const m = createMatch({ rounds: [{ no: 1, tStart: 3, tEnd: null, pauses: [[5, 7]], decision: null }], events: [S(1, 'chung', 'trunk', 4.1), S(1, 'hong', 'head', 9.5)] });
  assert.equal(latestTime(m), 9.5);
  assert.equal(latestEventTime(m, 1), 9.5);
  assert.equal(latestEventTime(m, 2), -Infinity);
  assert.equal(validateMatch({ ...JSON.parse(JSON.stringify(m)), meta: { ...m.meta, rules: { ...m.meta.rules, rounds: 2 } } }).ok, false);
  assert.equal(validateMatch({ ...JSON.parse(JSON.stringify(m)), meta: { ...m.meta, rules: { ...m.meta.rules, rounds: 5 } } }).ok, true);
  assert.equal(createMatch({ format: 'cumulative', rules: { rounds: 2 } }).meta.rules.rounds, 2);
});

test('匯出：CSV 表頭逐字相符、BOM、跳脫、公式開頭加單引號', () => {
  assert.deepEqual(EVENT_FIELDS, ['Round', 'Event_No', 'Video_Time', 'Round_Clock', 'Kind', 'By', 'Technique', 'Target', 'Turning', 'Points', 'Score_Chung_After', 'Score_Hong_After', 'Leg', 'Stance', 'Situation', 'Reason']);
  assert.deepEqual(EVENT_EXTRA_FIELDS, ['Diff_After', 'Lead_Change', 'Phase', 'Run', 'First_Score', 'Source', 'Ignored', 'Note']);
  assert.deepEqual(ROUND_FIELDS, ['Round', 'Golden', 'Score_Chung', 'Score_Hong', 'Gamjeom_Chung', 'Gamjeom_Hong', 'Winner', 'Method', 'Criteria', 'Duration_Sec', 'Effective_Sec']);
  const m = createMatch({ rounds: [{ no: 1, tStart: 0, tEnd: 100, pauses: [], decision: null }], events: [{ ...S(1, 'chung', 'head', 12.345), note: '=SUM(A1),"x"' }, G(1, 'hong', 20)] });
  const ev = eventsCsv(m).split('\r\n');
  assert.ok(ev[0].startsWith('\uFEFFRound,Event_No,Video_Time,'));
  assert.equal(ev[1], `1,1,12.35,12.35,score,chung,旋踢,head,0,3,3,0,,,,,3,0,前段,1,1,技術,0,"'=SUM(A1),""x"""`);
  assert.equal(ev[2], '1,2,20,20,gamjeom,hong,,,,1,4,0,,,,,4,0,前段,2,0,對方減分,0,');
  assert.equal(roundsCsv(m).split('\r\n')[1], '1,0,4,0,0,1,chung,PTF,,100,100');
});

test('匯入：JSON 來回相同；名稱裡的標籤只是文字；10 種竄改過的檔案被拒絕並有中文原因', () => {
  const m = makeDemoMatch();
  const back = parseMatchJson(matchJson(m));
  assert.ok(back.ok, back.errors.join('；'));
  assert.deepEqual(back.match, m);
  assert.equal(parseMatchJson(matchJson(createMatch({ chung: { name: '<script>x</script>' } }))).match.meta.chung.name, '<script>x</script>');
  const base = JSON.parse(matchJson(createMatch({ events: [S(1, 'chung', 'trunk')] })));
  const bad = [
    ['不是 JSON', '{'], ['陣列', '[1]'], ['別的運動', JSON.stringify({ ...base, sport: 'karate' })], ['較新的版本', JSON.stringify({ ...base, version: VERSION + 1 })],
    ['賽制', JSON.stringify({ ...base, meta: { ...base.meta, rules: { ...base.meta.rules, format: 'bo5' } } })], ['分值', JSON.stringify({ ...base, meta: { ...base.meta, rules: { ...base.meta.rules, points: { head: -3 } } } })],
    ['事件種類', JSON.stringify({ ...base, events: [{ kind: 'kick', by: 'chung', round: 1 }] })], ['一方', JSON.stringify({ ...base, events: [{ kind: 'score', by: 'blue', round: 1 }] })],
    ['回合', JSON.stringify({ ...base, events: [{ kind: 'score', by: 'chung', round: 9 }] })], ['技術', JSON.stringify({ ...base, events: [{ kind: 'score', by: 'chung', round: 1, technique: '飛踢' }] })],
    ['回合時間倒過來', JSON.stringify({ ...base, rounds: [{ no: 1, tStart: 50, tEnd: 10 }] })], ['提前結束', JSON.stringify({ ...base, ended: { round: 1, winner: 'chung', method: 'PTF' } })],
  ];
  for (const [name, text] of bad) {
    const r = parseMatchJson(text);
    assert.equal(r.ok, false, `${name} 應該被拒絕`);
    assert.ok(/[\u4e00-\u9fff]/.test(r.errors[0] || ''), `${name} 要有中文原因`);
  }
  assert.equal(validateMatch(42).ok, false);
});

test('示範資料：同種子相同、bo3 三回合、每回合 8–20 筆事件、通過 timelineIssues、有減分與比分修正', () => {
  const a = makeDemoMatch(DEMO_SEED);
  assert.deepEqual(a, makeDemoMatch(DEMO_SEED));
  const tl = scoreTimeline(a);
  assert.deepEqual(timelineIssues(a), []);
  assert.equal(tl.rounds.filter(r => r.over).length, 3);
  for (const no of [1, 2, 3]) { const n = a.events.filter(e => e.round === no).length; assert.ok(n >= 1 && n <= 20, `第 ${no} 回合 ${n} 筆`); }
  assert.ok(a.events.length >= 24);
  assert.ok(a.events.some(e => e.kind === 'gamjeom') && a.events.some(e => e.kind === 'adjust'));
  assert.ok(tl.entries.every(x => !x.ignored));
  assert.ok(tl.result);
  assert.match(summaryText(a), /不代表正式成績/);
  assert.match(DISCLAIMER, /不判定踢擊是否有效/);
});
