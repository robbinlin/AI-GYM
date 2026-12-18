// 羽球「觀看與分享」的純函式：球種群組、播放到某一刻的統計（statsUpTo）、疊圖要顯示什麼（overlayAt）、
// 總結卡的資料、匯出影片的範圍與格式選擇。預期值照定義手算後寫死。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../../js/sports/badminton/vocab.js';
import { validateMatch } from '../../js/sports/badminton/model.js';
import { SHOT_GROUPS, SHOT_GROUP_IDS, shotGroupOf, statsUpTo, shotTally, isSuggestedType, rallyStartTime, rallyEndTime } from '../../js/sports/badminton/stats.js';
import { overlayAt, winnerText, summaryCardData, exportRanges, pickRecordMime, safeFileStem, fileBase, LABEL_SEC, BANNER_SEC, RALLY_PAD } from '../../js/sports/badminton/share.js';
import { makeDemoMatch } from '../../js/sports/badminton/demo.js';

function build(raw) {
  const r = validateMatch({ version: 1, ...raw, meta: { discipline: 'WD', ...(raw.meta || {}) } });
  assert.ok(r.ok, `建立失敗：${r.errors.join('；')}`);
  return r.match;
}
const S = (t, player, type, extra = {}) => ({ t, player, type, ...extra });

// =====================================================================
// 球種群組
// =====================================================================
test('球種群組：每一種賽別的每一個球種都剛好屬於一個群組', () => {
  for (const d of V.DISCIPLINE_IDS) {
    for (const type of V.shotTypes(d)) {
      const owners = SHOT_GROUPS.filter(g => g.types.includes(type)).map(g => g.id);
      assert.equal(owners.length, 1, `${d} 的「${type}」屬於 ${owners.length} 個群組：${owners.join('、')}`);
      assert.equal(shotGroupOf(type), owners[0]);
    }
  }
});
test('球種群組：群組裡的每一種球都是選項表裡真的有的球種（沒有打錯字）', () => {
  const all = new Set(V.DISCIPLINE_IDS.flatMap(d => V.shotTypes(d)));
  for (const g of SHOT_GROUPS) for (const t of g.types) assert.ok(all.has(t), `群組「${g.name}」的「${t}」不在選項表裡`);
});
test('球種群組：雙打照使用者的分組（殺球、吊球、網前、挑高、平抽擋、推撲、發短另算）', () => {
  const want = {
    smash: ['重殺', '點殺'], drop: ['劈吊', '滑板'],
    net: ['網前放網', '勾對角', '接發放', '封網撲球', '接殺擋網'],
    lift: ['高遠球', '防守挑球', '接發挑', '發偷後場'],
    drive: ['平抽', '平擋', '彈後場'], push: ['接發推', '接發撲'], serveShort: ['發短'], other: ['其他'],
  };
  const dbl = new Set(V.shotTypes('WD'));
  for (const [id, types] of Object.entries(want)) {
    const got = SHOT_GROUPS.find(g => g.id === id).types.filter(t => dbl.has(t));
    assert.deepEqual(got.sort(), [...types].sort(), id);
  }
  assert.deepEqual(SHOT_GROUP_IDS, ['smash', 'drop', 'net', 'lift', 'drive', 'push', 'serveShort', 'other']);
  assert.deepEqual(SHOT_GROUPS.map(g => g.name), ['殺球', '吊球', '網前', '挑高', '平抽擋', '推撲', '發短', '其他']);
  assert.equal(shotGroupOf(null), null);
  assert.equal(shotGroupOf('不存在的球'), null);
});

// =====================================================================
// statsUpTo
// =====================================================================
// 女雙，我方先發（A 發、對方 1 接）。R001：10.0–14.6，5 拍，我方得分；R002：20.0–…，我方再發（A 換到左區…發球者仍是 A），
// 第 3 拍沒有時刻，對方得分（沒有 tEnd：結束時間＝最後一拍 22.4＋0.8＝23.2）。
const M1 = () => build({
  meta: { us: { name: '', players: [{ id: 'A', name: '' }, { id: 'B', name: '' }] }, opp: { name: '', players: [{ id: '1', name: '' }, { id: '2', name: '' }] } },
  games: [{ no: 1, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }],
  rallies: [
    { tStart: 9.5, tEnd: 14.6, winner: 'Us', shots: [S(10.0, 'A', '發短'), S(10.7, '1', '接發推'), S(11.5, 'B', '重殺'), S(12.1, '2', '接殺擋網'), S(13.0, 'B', '點殺')] },
    { tStart: 19.5, tEnd: null, winner: 'Opp', shots: [S(20.0, 'A', '發短'), S(20.6, '1', null), S(null, 'A', '平抽'), S(22.4, '2', '重殺')] },
  ],
});

test('statsUpTo：第一個回合開始前沒有回合、比分 0:0、所有人都是 0', () => {
  const st = statsUpTo(M1(), 5);
  assert.equal(st.rally, null);
  assert.deepEqual(st.score, { game: 1, us: 0, opp: 0 });
  for (const p of Object.values(st.players)) { assert.equal(p.shots, 0); assert.equal(p.last, null); }
  assert.equal(st.teams.Us.shots, 0);
});
test('statsUpTo：回合進行中只算時刻 ≤ t 的拍子，回合時間從第一拍算', () => {
  const st = statsUpTo(M1(), 11.5);
  assert.equal(st.rally.no, 1); assert.equal(st.rally.id, 'R001');
  assert.equal(st.rally.shots, 3);                    // 10.0、10.7、11.5（剛好等於 t 也算）
  assert.ok(Math.abs(st.rally.elapsed - 1.5) < 1e-9);
  assert.equal(st.rally.ended, false); assert.equal(st.rally.winner, null);
  assert.deepEqual(st.score, { game: 1, us: 0, opp: 0 });
  assert.equal(st.players.Us_A.shots, 1); assert.equal(st.players.Us_A.last, '發短');
  assert.equal(st.players.Us_B.shots, 1); assert.equal(st.players.Us_B.smashes, 1); assert.equal(st.players.Us_B.last, '重殺');
  assert.equal(st.players.Opp_1.shots, 1); assert.equal(st.players.Opp_2.shots, 0);
  assert.deepEqual(st.teams.Us.groups, { smash: 1, drop: 0, net: 0, lift: 0, drive: 0, push: 0, serveShort: 1, other: 0 });
  assert.deepEqual(st.teams.Opp.groups, { smash: 0, drop: 0, net: 0, lift: 0, drive: 0, push: 1, serveShort: 0, other: 0 });
  // 剛好在下一拍之前一點點：還是 3 拍
  assert.equal(statsUpTo(M1(), 12.0999).rally.shots, 3);
});
test('statsUpTo：回合結束後比分變成結束後的比分，回合時間停在結束時', () => {
  const st = statsUpTo(M1(), 16);
  assert.equal(st.rally.no, 1); assert.equal(st.rally.ended, true); assert.equal(st.rally.winner, 'Us');
  assert.equal(st.rally.shots, 5);
  assert.ok(Math.abs(st.rally.elapsed - 4.6) < 1e-9);   // 14.6 − 10.0
  assert.deepEqual(st.score, { game: 1, us: 1, opp: 0 });
  assert.equal(st.players.Us_B.smashes, 2);              // 重殺＋點殺
  assert.equal(st.players.Us_B.last, '點殺');
  // 結束前一刻還是 0:0
  assert.deepEqual(statsUpTo(M1(), 14.59).score, { game: 1, us: 0, opp: 0 });
});
test('statsUpTo：第二回合；沒有時刻的拍子不算；沒有球種的算進「未填」；沒有 tEnd 時用最後一拍＋0.8 秒', () => {
  const m = M1();
  const st = statsUpTo(m, 21);
  assert.equal(st.rally.no, 2);
  assert.equal(st.rally.shots, 2);
  assert.deepEqual(st.score, { game: 1, us: 1, opp: 0 });   // 第二回合進行中：開始前的比分
  assert.equal(st.players.Opp_1.shots, 2); assert.equal(st.players.Opp_1.last, null); assert.equal(st.players.Opp_1.untyped, 1);
  assert.equal(st.teams.Opp.untyped, 1);
  const end = statsUpTo(m, 23.3);
  assert.equal(rallyEndTime(m.rallies[1]), 22.4 + 0.8);
  assert.equal(end.rally.ended, true); assert.equal(end.rally.winner, 'Opp');
  assert.deepEqual(end.score, { game: 1, us: 1, opp: 1 });
  assert.equal(end.players.Us_A.shots, 2);                 // 沒有時刻的「平抽」不算
  assert.equal(end.teams.Us.shots + end.teams.Opp.shots, 8);
  // 整場累計（總結卡）把沒有時刻的拍子也算進來
  const all = shotTally(m);
  assert.equal(all.players.Us_A.shots, 3);
  assert.equal(all.teams.Us.shots + all.teams.Opp.shots, 9);
});
test('statsUpTo：回合結束但得分方未知時，比分不變、winner 為 null', () => {
  const m = build({ rallies: [{ tStart: 1, tEnd: 4, winner: null, shots: [S(1.2, 'A', '發短'), S(1.9, '1', '接發放')] }] });
  const st = statsUpTo(m, 10);
  assert.equal(st.rally.ended, true); assert.equal(st.rally.winner, null);
  assert.deepEqual(st.score, { game: 1, us: 0, opp: 0 });
});
test('statsUpTo：一局結束後顯示那一局的最後比分，下一回合開始才換到下一局 0:0', () => {
  // 15 分制：我方連贏 15 分（每回合 2 秒）
  const rallies = Array.from({ length: 16 }, (_, i) => ({ tStart: i * 2, tEnd: i * 2 + 1.5, winner: i < 15 ? 'Us' : 'Opp', shots: [S(i * 2 + 0.1, 'A', '發短')] }));
  const m = build({ meta: { scoring: { points: 15, keyPointFrom: 11 } }, rallies });
  assert.deepEqual(statsUpTo(m, 29.9).score, { game: 1, us: 15, opp: 0 });
  assert.deepEqual(statsUpTo(m, 30.2).score, { game: 2, us: 0, opp: 0 });
  assert.equal(statsUpTo(m, 30.2).rally.game, 2);
});
test('statsUpTo：示範比賽在比賽結束後和整場累計一致（每一拍都有時刻）', () => {
  const m = makeDemoMatch();
  const end = Math.max(...m.rallies.map(r => r.tEnd)) + 10;
  const a = statsUpTo(m, end), b = shotTally(m);
  assert.deepEqual(a.players, b.players);
  assert.deepEqual(a.teams, b.teams);
  const n = m.rallies.reduce((s, r) => s + r.shots.length, 0);
  assert.equal(a.teams.Us.shots + a.teams.Opp.shots, n);
  assert.equal(Object.values(a.players).reduce((s, p) => s + p.shots, 0), n);
  // 殺球數＝重殺＋點殺
  const sm = m.rallies.flatMap(r => r.shots).filter(s => s.team === 'Us' && s.player === 'A' && ['重殺', '點殺'].includes(s.type)).length;
  assert.equal(a.players.Us_A.smashes, sm);
  assert.equal(a.rally.no, m.rallies.length);
});
test('statsUpTo：拍數隨時間單調增加', () => {
  const m = makeDemoMatch();
  let prev = -1;
  for (let t = 0; t < 200; t += 0.37) { const st = statsUpTo(m, t); const n = st.teams.Us.shots + st.teams.Opp.shots; assert.ok(n >= prev); prev = n; }
});

// =====================================================================
// overlayAt
// =====================================================================
test('overlayAt：擊球時刻出現球種標籤，LABEL_SEC 秒後消失', () => {
  const m = M1();
  assert.equal(LABEL_SEC, 0.8);
  const a = overlayAt(m, 11.5);
  assert.equal(a.label.text, '重殺'); assert.equal(a.label.code, 'Us_B'); assert.equal(a.label.no, 3); assert.equal(a.label.suggested, false);
  assert.equal(a.hitter, 'Us_B');
  assert.equal(a.label.alpha, 1);
  assert.equal(overlayAt(m, 11.49).label.text, '接發推');       // 前一拍（10.7）還在 0.8 秒內
  assert.equal(overlayAt(m, 12.09).label.text, '重殺');
  assert.equal(overlayAt(m, 12.1).label.text, '接殺擋網');        // 下一拍出現就換成下一拍
  assert.equal(overlayAt(m, 13.0 + 0.79).label.text, '點殺');
  assert.equal(overlayAt(m, 13.0 + 0.81).label, null);
  assert.ok(overlayAt(m, 13.0 + 0.7).label.alpha < 1);           // 最後 0.2 秒淡出
  assert.equal(overlayAt(m, 9.9).label, null);
});
test('overlayAt：沒有球種的拍子顯示「擊球」；自動分析的建議球種標 suggested', () => {
  const m = M1();
  assert.equal(overlayAt(m, 20.7).label.text, '擊球');
  const m2 = build({ rallies: [{ tStart: 1, tEnd: 3, winner: 'Us', shots: [S(1.2, 'A', '發短', { auto: { conf: 0.8, fields: ['t', 'team', 'player', 'type'], typeSuggested: true } }), S(1.9, '1', '接發放', { auto: { conf: 0.8, fields: ['t', 'team', 'player'], typeSuggested: false } })] }] });
  assert.equal(overlayAt(m2, 1.3).label.suggested, true);
  assert.equal(overlayAt(m2, 2.0).label.suggested, false);
  assert.equal(isSuggestedType(m2.rallies[0].shots[0]), true);
});
test('overlayAt：回合結束時出現得分橫幅 BANNER_SEC 秒；得分方未知時沒有', () => {
  const m = M1();
  assert.equal(BANNER_SEC, 1.2);
  assert.equal(overlayAt(m, 14.5).banner, null);
  const b = overlayAt(m, 14.6);
  assert.equal(b.banner.winner, 'Us'); assert.equal(b.banner.id, 'R001');
  assert.equal(overlayAt(m, 14.6 + 1.19).banner.winner, 'Us');
  assert.equal(overlayAt(m, 14.6 + 1.21).banner, null);
  assert.equal(overlayAt(m, 23.3).banner.winner, 'Opp');
  const m3 = build({ rallies: [{ tStart: 1, tEnd: 4, winner: null, shots: [S(1.2, 'A', '發短')] }] });
  assert.equal(overlayAt(m3, 4.1).banner, null);
  assert.equal(winnerText(m, 'Us'), '我方得分');
  assert.equal(winnerText({ meta: { us: { name: '台北' }, opp: { name: '' } } }, 'Us'), '台北得分');
  assert.equal(winnerText({ meta: { us: { name: '台北' }, opp: { name: '' } } }, 'Opp'), '對方得分');
});

// =====================================================================
// 總結卡、匯出範圍、格式
// =====================================================================
test('summaryCardData：比分、回合數、最長回合、每位球員與兩隊的群組加總一致', () => {
  const m = M1();
  const c = summaryCardData(m);
  assert.deepEqual(c.games, [{ game: 1, us: 1, opp: 1, complete: false }]);
  assert.equal(c.rallies, 2); assert.equal(c.totalRallies, 2);
  assert.deepEqual(c.longest, { shots: 5, id: 'R001' });
  assert.equal(c.players.length, 4);
  assert.equal(c.players.reduce((s, p) => s + p.shots, 0), 9);
  assert.equal(c.hasAuto, false); assert.equal(c.suggested, 0);
  assert.equal(c.discipline, '女子雙打'); assert.equal(c.us, '我方');
  const d = summaryCardData(makeDemoMatch());
  assert.equal(d.games.length, 2); assert.deepEqual(d.gamesWon, { us: 2, opp: 0 });
  for (const t of ['Us', 'Opp']) assert.equal(Object.values(d.teams[t].groups).reduce((a, b) => a + b, 0) + d.teams[t].untyped, d.teams[t].shots);
});
test('exportRanges：整段、分析的片段（或有標記的部分）、每一回合（前後多留，夾在影片長度內）', () => {
  const m = M1();
  const r = exportRanges(m, { duration: 30 });
  assert.deepEqual(r.map(x => x.id), ['all', 'segment', 'rally:R001', 'rally:R002']);
  assert.deepEqual([r[0].t0, r[0].t1], [0, 30]);
  assert.equal(r[1].label, '有標記的部分');
  assert.ok(Math.abs(r[1].t0 - (10 - RALLY_PAD.before)) < 1e-9);
  assert.ok(Math.abs(r[1].t1 - (23.2 + RALLY_PAD.after)) < 1e-9);
  assert.ok(Math.abs(r[2].t0 - 9) < 1e-9); assert.ok(Math.abs(r[2].t1 - (14.6 + RALLY_PAD.after)) < 1e-9);
  assert.equal(r[3].rallyIndex, 1);
  const s = exportRanges(m, { duration: 22.5, segment: { t0: 8, t1: 40 } });
  assert.equal(s[1].label, '分析的片段'); assert.deepEqual([s[1].t0, s[1].t1], [8, 22.5]);
  assert.equal(s.at(-1).t1, 22.5);
  assert.equal(exportRanges(m, {}).some(x => x.id === 'all'), false);
  assert.ok(exportRanges(m, { duration: 30 }).every(x => x.t1 > x.t0 && x.t0 >= 0 && x.t1 <= 30));
  assert.equal(rallyStartTime(m.rallies[0]), 10);
});
test('pickRecordMime：優先 MP4，沒有時 WebM，都不支援時 null', () => {
  assert.deepEqual(pickRecordMime(t => t === 'video/mp4' || t.startsWith('video/webm')), { mime: 'video/mp4', ext: 'mp4' });
  assert.deepEqual(pickRecordMime(t => t === 'video/webm;codecs=vp8,opus'), { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' });
  assert.equal(pickRecordMime(() => false), null);
  assert.equal(pickRecordMime(() => { throw new Error('x'); }), null);
  assert.equal(safeFileStem('a/b: c?'), 'a_b_c');
  assert.equal(safeFileStem(''), 'match');
  assert.equal(safeFileStem('女雙決賽', 'x'), 'x');
  assert.equal(fileBase({ id: 'bm-abc-12', meta: { date: '2026-12-18' } }), 'badminton_2026-12-18');
  assert.equal(fileBase({ id: 'bm-abc-12', meta: { date: '' } }), 'badminton_bm-abc-12');
});

// =====================================================================
// 影片開始時的比分（meta.startScore）
// =====================================================================
import { scoreTimeline, setScoreStr, serverInfoStr, receiverInfoStr, timelineIssues, isOngoingScore, startScoreErrors, startScoreOf, gameScores, matchState, scoringOf } from '../../js/sports/badminton/rules.js';
import { createMatch, normStartScore } from '../../js/sports/badminton/model.js';
import { ralliesCsv, matchJson, parseMatchJson } from '../../js/sports/badminton/export.js';
import { inMainView } from '../../js/sports/badminton/share.js';
import { mainViewSegments, analyzeObservations } from '../../js/sports/badminton/auto/index.js';
import { simulateObservations } from '../../js/sports/badminton/auto/sim.js';

const SS = (game, gu, go, pu, po) => ({ game, games: { us: gu, opp: go }, points: { us: pu, opp: po } });
const W = (s) => [...s].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));

test('開始比分：合法與不合法的比分（21 分制與 15 分制）', () => {
  const s21 = scoringOf({ meta: { scoring: { points: 21 } } }), s15 = scoringOf({ meta: { scoring: { points: 15 } } });
  for (const [a, b] of [[14, 13], [0, 0], [20, 20], [25, 24], [29, 29], [20, 5], [0, 20]]) assert.ok(isOngoingScore(a, b, s21), `${a}-${b}`);
  for (const [a, b] of [[22, 5], [21, 19], [30, 29], [25, 20], [21, 0], [-1, 3], [1.5, 0]]) assert.ok(!isOngoingScore(a, b, s21), `${a}-${b}`);
  assert.ok(isOngoingScore(14, 14, s15)); assert.ok(isOngoingScore(20, 20, s15)); assert.ok(!isOngoingScore(16, 10, s15)); assert.ok(!isOngoingScore(15, 13, s15));
  assert.deepEqual(startScoreErrors(SS(1, 0, 0, 14, 13), s21), []);
  assert.deepEqual(startScoreErrors(SS(3, 1, 1, 0, 0), s21), []);
  assert.ok(startScoreErrors(SS(1, 0, 0, 22, 5), s21).some(e => /22-5/.test(e)));
  assert.ok(startScoreErrors(SS(2, 1, 1, 3, 3), s21).length);   // 第 2 局卻已經各贏一局
  assert.ok(startScoreErrors(SS(4, 2, 1, 3, 3), s21).length);
  assert.ok(startScoreErrors(SS(2, 2, 0, 3, 3), s21).length);
});
test('開始比分：validateMatch 接受合法的、拒絕不合法的；第 1 局 0-0 不存；舊紀錄照舊', () => {
  assert.equal(build({ meta: { startScore: SS(1, 0, 0, 0, 0) } }).meta.startScore, undefined);
  assert.deepEqual(build({ meta: { startScore: SS(1, 0, 0, 14, 13) } }).meta.startScore, SS(1, 0, 0, 14, 13));
  const bad = validateMatch({ version: 1, meta: { discipline: 'WD', startScore: SS(1, 0, 0, 22, 5) } });
  assert.equal(bad.ok, false); assert.ok(bad.errors.some(e => /22-5/.test(e)));
  assert.equal(validateMatch({ version: 1, meta: { discipline: 'WD', scoring: { points: 15 }, startScore: SS(1, 0, 0, 16, 10) } }).ok, false);
  assert.equal(validateMatch({ version: 1, meta: { discipline: 'WD', startScore: 'x' } }).ok, false);
  const old = build({ rallies: W('UUOU') });
  assert.equal(old.meta.startScore, undefined);
  assert.deepEqual(startScoreOf(old), { game: 1, games: { Us: 0, Opp: 0 }, points: { Us: 0, Opp: 0 }, isDefault: true });
  assert.equal(normStartScore(SS(1, 0, 0, 0, 0)), null);
  // JSON 匯出再匯入一樣
  const m = build({ meta: { startScore: SS(2, 0, 1, 7, 9) }, games: [{ no: 2, firstServer: { team: 'Opp', player: '2' }, firstReceiver: { team: 'Us', player: 'B' } }], rallies: W('UO') });
  const back = parseMatchJson(matchJson(m));
  assert.ok(back.ok); assert.deepEqual(back.match.meta.startScore, m.meta.startScore); assert.deepEqual(scoreTimeline(back.match), scoreTimeline(m));
  // createMatch 把開局安排記在開始的那一局
  const cm = createMatch({ discipline: 'WD', startScore: SS(2, 1, 0, 3, 4), firstServer: { team: 'Opp', player: '1' }, firstReceiver: { team: 'Us', player: 'A' } });
  assert.deepEqual(cm.games.map(g => g.no), [2]); assert.deepEqual(cm.meta.startScore, SS(2, 1, 0, 3, 4));
  assert.ok(validateMatch(cm).ok);
});
test('開始比分：雙打 14-13 我方發球——站位、發球者、接發者照奇偶推，Set_Score 從 1_14-13 開始', () => {
  // 我方 14（偶數）→ A 在右區發、對方 1 在右區接
  const m = build({ meta: { startScore: SS(1, 0, 0, 14, 13) }, games: [{ no: 1, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }], rallies: W('UOO') });
  const tl = scoreTimeline(m);
  assert.deepEqual(tl.map(setScoreStr), ['1_14-13', '1_15-13', '1_15-14']);
  assert.deepEqual(tl.map(serverInfoStr), ['A_右', 'A_左', '1_右']);
  assert.deepEqual(tl.map(receiverInfoStr), ['1_右', '2_左', 'B_右']);   // 我方得分後 A、B 換位 → 右區是 B
  assert.deepEqual(timelineIssues(m), []);
  assert.equal(ralliesCsv(m).split('\r\n')[1].split(',')[0], '1_14-13');
  assert.deepEqual(statsUpTo(m, -1).score, { game: 1, us: 14, opp: 13 });
  assert.deepEqual(matchState(build({ meta: { startScore: SS(1, 0, 0, 14, 13) } })).next.scoreBefore, { us: 14, opp: 13 });
});
test('開始比分：對方 13（奇數）發球時從左區發，接發者是我方左區的人', () => {
  const m = build({ meta: { startScore: SS(1, 0, 0, 12, 13) }, games: [{ no: 1, firstServer: { team: 'Opp', player: '2' }, firstReceiver: { team: 'Us', player: 'B' } }], rallies: W('OU') });
  const tl = scoreTimeline(m);
  assert.deepEqual([tl[0].serveSide, tl[0].server, tl[0].receiver], ['左', '2', 'B']);
  assert.deepEqual(tl[0].right, { Us: 'A', Opp: '1' });
  // 對方得分 → 14：同一人（2）換到右區發，接發者是我方右區的 A
  assert.deepEqual([tl[1].serveSide, tl[1].server, tl[1].receiver], ['右', '2', 'A']);
  assert.deepEqual(timelineIssues(m), []);
  // 單打：5-3 我方發球 → 左區
  const s = build({ meta: { discipline: 'WS', startScore: SS(1, 0, 0, 5, 3) }, rallies: W('U') });
  assert.equal(scoreTimeline(s)[0].serveSide, '左');
});
test('開始比分：在正確的分數結束一局、換局從 0-0、第 3 局打完比賽結束', () => {
  const m = build({ meta: { startScore: SS(1, 0, 0, 20, 19) }, rallies: W('UO') });
  const tl = scoreTimeline(m);
  assert.equal(tl[0].gameOver, true); assert.deepEqual(tl[0].scoreAfter, { us: 21, opp: 19 });
  assert.equal(tl[1].game, 2); assert.deepEqual(tl[1].scoreBefore, { us: 0, opp: 0 });
  assert.equal(tl[1].serveTeam, 'Us');   // 上一局的贏方先發
  const cap = build({ meta: { startScore: SS(1, 0, 0, 29, 29) }, rallies: W('O') });
  assert.equal(scoreTimeline(cap)[0].gameOver, true);
  const deuce = build({ meta: { startScore: SS(1, 0, 0, 20, 20) }, rallies: W('UO') });
  assert.equal(scoreTimeline(deuce).some(e => e.gameOver), false);
  const g3 = build({ meta: { startScore: SS(3, 1, 1, 20, 10) }, games: [{ no: 3, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }], rallies: W('U') });
  const e3 = scoreTimeline(g3)[0];
  assert.equal(e3.game, 3); assert.deepEqual(e3.gamesBefore, { us: 1, opp: 1 }); assert.equal(e3.matchOver, true);
  assert.deepEqual(gameScores(g3), [{ game: 3, us: 21, opp: 10, winner: 'Us', complete: true }]);
  assert.deepEqual(summaryCardData(g3).gamesWon, { us: 2, opp: 1 });
  assert.deepEqual(summaryCardData(g3).startScore, { game: 3, us: 20, opp: 10, gamesUs: 1, gamesOpp: 1 });
  // 15 分制：14-13 → 我方得分 15-13 結束
  const f = build({ meta: { scoring: { points: 15, keyPointFrom: 11 }, startScore: SS(1, 0, 0, 14, 13) }, rallies: W('U') });
  assert.equal(scoreTimeline(f)[0].gameOver, true);
});

// =====================================================================
// 主鏡頭的時段（match.track.segments）
// =====================================================================
test('主鏡頭時段：從 view 連成段落（前後各加半格）；inMainView 沒有時段時一律是', () => {
  const fr = [0, 0.08, 0.16, 0.24, 0.32, 0.4, 0.48].map((t, i) => ({ t, view: [1, 1, 1, 0.2, 0.1, 0.9, 0.9][i] }));
  assert.deepEqual(mainViewSegments(fr, 12.5), [[-0.04, 0.2], [0.36, 0.52]]);
  const m = { track: { segments: [[1, 2], [5, 6]] } };
  assert.equal(inMainView(m, 1.5), true); assert.equal(inMainView(m, 3), false); assert.equal(inMainView(m, 6.01), true); assert.equal(inMainView(m, 6.1), false);
  assert.equal(inMainView({ track: { hz: 5, players: {} } }, 3), true);
  assert.equal(inMainView({}, 3), true);
});
test('主鏡頭時段：validateMatch 保留並檢查 track.segments；舊紀錄沒有也可以', () => {
  const ok = build({ track: { hz: 5, players: { Us_A: [[1, 0, -2]] }, segments: [[3, 4], [1, 2]] } });
  assert.deepEqual(ok.track.segments, [[1, 2], [3, 4]]);
  assert.equal(build({ track: { hz: 5, players: {} } }).track.segments, undefined);
  for (const bad of [[[2, 1]], [[1]], 'x', [[1, 'a']]]) assert.equal(validateMatch({ version: 1, meta: { discipline: 'WD' }, track: { hz: 5, players: {}, segments: bad } }).ok, false);
});
test('自動分析（模擬）：track.segments 和每一格的 view 一致；給了開始比分時 Set_Score 從那裡開始', () => {
  const o = simulateObservations({ seed: 5, rallies: 4, discipline: 'WD' });
  const e = scoreTimeline(makeDemoMatch({ seed: 105 }))[o.truth.matchSlice.start];
  const ss = { game: e.game, games: e.gamesBefore, points: e.scoreBefore };
  assert.ok(e.scoreBefore.us + e.scoreBefore.opp > 0, '這個種子要從非 0-0 開始');
  const r = analyzeObservations({ frames: o.frames, cam: o.cam, fps: o.fps, audio: o.audio, meta: { discipline: 'WD', nearTeam: o.meta.nearTeam, startScore: ss } });
  const m = r.match;
  assert.ok(m.track.segments.length >= 2);
  assert.ok(o.frames.every(f => inMainView(m, f.t, 0) === (f.view >= 0.5)));
  assert.ok(o.frames.some(f => f.view < 0.5), '模擬裡要有切走的畫面');
  assert.deepEqual(m.meta.startScore, normStartScore(ss));
  assert.equal(setScoreStr(scoreTimeline(m)[0]), setScoreStr(e));
  assert.ok(validateMatch(JSON.parse(JSON.stringify(m))).ok);
});
