// 桌球規則引擎（規格 10.1）：手算序列、雙打擊球順序、三段法，以及至少 300 場隨機比賽的性質測試。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../../js/sports/table-tennis/rules.js';
import * as derive from '../../js/sports/table-tennis/derive.js';
import * as model from '../../js/sports/table-tennis/model.js';
import * as vocab from '../../js/sports/table-tennis/vocab.js';
import { rng } from '../../js/sports/shared/rng.js';
import { handSequences, deriveChecks, propertySuite, matchFrom, reviewSequences } from './table-tennis-checks.mjs';

const M = { rules, derive, model, vocab, rng };

test('table-tennis 規則：手算序列（單打 11-9、10 平後、雙打前 16 球、第 2 局接發者、決勝局兩種換邊時機、let、局數）', () => {
  handSequences(M);
});

test('table-tennis 規則：第 1 輪審查補的序列（第 1 球 override 改先發方、中途開始在奇數輪、輪換發球法跨局、賽末點、關鍵分邊界）', () => {
  reviewSequences(M);
});

test('table-tennis 規則：雙打 6 拍四人循環；三段法四種結束方式與兩種記法一致', () => {
  deriveChecks(M);
});

test('table-tennis 規則：300 場隨機比賽（賽別、bestOf、11／21 分制、偏向一方）每一場性質 1–11 都成立', () => {
  const st = propertySuite(M, 300, 1000);
  assert.equal(st.matches, 300);
  // 抽樣要涵蓋雙打、21 分制、決勝局換邊、每一種局數
  assert.ok(st.doubles >= 60, `雙打場數 ${st.doubles}`);
  assert.ok(st.p21 >= 30, `21 分制場數 ${st.p21}`);
  assert.ok(st.deciding >= 20, `有決勝局換邊的場數 ${st.deciding}`);
  for (const b of [1, 3, 5, 7]) assert.ok(st.bestOf[b] >= 30, `bestOf ${b} 的場數 ${st.bestOf[b]}`);
});

test('table-tennis 規則：21 分制每人連發 5 球、20 平後每球換發', () => {
  const m = matchFrom(M, { discipline: 'MS', points: 21 }, 'UO'.repeat(10) + 'UO'.repeat(10) + 'UO');
  const tl = rules.scoreTimeline(m);
  assert.equal(tl.slice(0, 10).map(e => e.serveTeam[0]).join(''), 'UUUUUOOOOO');
  assert.equal(tl.slice(0, 10).map(e => e.serveNo).join(''), '1234512345');
  assert.equal(tl[40].isDeuce, true);
  assert.equal(tl.slice(40, 42).map(e => e.serveNo).join(''), '11');
  assert.notEqual(tl[40].serveTeam, tl[41].serveTeam);
});

test('table-tennis 規則：計分設定的拒絕條件（serveEvery 要能整除 2·(points−1)）', () => {
  assert.deepEqual(vocab.scoringErrors(vocab.defaultScoring(11)), []);
  assert.deepEqual(vocab.scoringErrors(vocab.defaultScoring(21)), []);
  assert.equal(vocab.scoringErrors({ ...vocab.defaultScoring(11), serveEvery: 3 }).length, 1);
  assert.equal(vocab.scoringErrors({ ...vocab.defaultScoring(11), points: 15, serveEvery: 3 }).length, 1);   // 2×14＝28 不是 3 的倍數
  assert.equal(vocab.scoringErrors({ ...vocab.defaultScoring(11), bestOf: 4 }).length, 1);
});

test('table-tennis 規則：影片中途開始（startScore）與精華剪輯', () => {
  // 第 3 局 5-3 開始，影片第一球對方發
  const m = matchFrom(M, { discipline: 'MS', startScore: { game: 3, games: { us: 1, opp: 1 }, points: { us: 5, opp: 3 } }, firstServer: { team: 'Opp', player: '1' } }, 'UUUUUU');
  const tl = rules.scoreTimeline(m);
  assert.equal(tl[0].game, 3);
  assert.equal(tl[0].serveNo, 1);               // 總分 8：第 5 輪第 1 球
  assert.equal(tl.map(e => e.serveTeam[0]).join(''), 'OOUUOO');
  assert.equal(tl[5].gameOver, true);
  assert.deepEqual(tl[5].gamesAfter, { us: 2, opp: 1 });
  // 下一局的先發隊伍：第 3 局的先發隊伍是第 4 輪（偶數輪）由對方……總分 8 → 第 4 輪（0 起算）是先發隊 → 第 3 局先發＝對方 → 第 4 局先發＝我方
  const m2 = matchFrom(M, { discipline: 'MS', startScore: { game: 3, games: { us: 1, opp: 1 }, points: { us: 5, opp: 3 } }, firstServer: { team: 'Opp', player: '1' } }, 'UUUUUUO');
  assert.equal(rules.scoreTimeline(m2)[6].serveTeam, 'Us');
  assert.deepEqual(rules.startScoreErrors({ game: 2, games: { us: 0, opp: 0 }, points: { us: 1, opp: 1 } }, rules.scoringOf(m)).length, 1);
  assert.deepEqual(rules.startScoreErrors({ game: 1, games: { us: 0, opp: 0 }, points: { us: 11, opp: 3 } }, rules.scoringOf(m)).length, 1);
  assert.deepEqual(rules.startScoreErrors({ game: 4, games: { us: 3, opp: 0 }, points: { us: 0, opp: 0 } }, rules.scoringOf(m)).length >= 1, true);
  // 決勝局開始時已經過了換邊分數：不再換
  const m3 = matchFrom(M, { discipline: 'MD', startScore: { game: 5, games: { us: 2, opp: 2 }, points: { us: 6, opp: 2 } }, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }, 'UOUOUO');
  assert.equal(rules.scoreTimeline(m3).filter(e => e.endsSwitchedAfter).length, 0);
  // 精華剪輯：比分未知、發球者只看 override
  const m4 = matchFrom(M, { discipline: 'MS', edited: true }, 'UUO');
  const t4 = rules.scoreTimeline(m4);
  assert.equal(t4.every(e => !e.scoreKnown && e.server == null && !e.isKeyPoint), true);
  assert.equal(rules.setScoreStr(t4[0]), '1_?-?');
  m4.rallies[1].override = { server: { team: 'Opp', player: '1' }, receiver: null };
  assert.equal(rules.scoreTimeline(m4)[1].server.team, 'Opp');
});

test('table-tennis 規則：輪換發球法（從某一球起每球換發；新的一局也是）', () => {
  const m = matchFrom(M, { discipline: 'MS', scoring: { expedite: true } }, 'UOUOUOUO');
  m.rallies[4].expediteStart = true;
  m.rallies[4].override = { server: { team: 'Us', player: 'A' }, receiver: null };
  const tl = rules.scoreTimeline(m);
  assert.equal(tl.slice(4).map(e => e.serveTeam[0]).join(''), 'UOUO');
  assert.equal(tl.slice(4).every(e => e.serveNo === 1 && e.expedite), true);
  // 拍數 ≥ 26 而發球方得分：提示檢查
  m.rallies[6].totalShots = 30; m.rallies[6].winner = 'Us';
  assert.ok(rules.timelineIssues(m).some(x => x.code === 'expediteCheck'));
});

test('table-tennis 規則：timelineIssues（沒記完、比賽結束後、let 有得分方、先發方不符、雙打連發兩輪）', () => {
  const m = matchFrom(M, { discipline: 'MS', scoring: { bestOf: 1 } }, 'U'.repeat(12));
  m.rallies.splice(3, 0, model.newRally({ winner: null }));
  m.rallies.push(model.newRally({ kind: 'let', winner: 'Us' }));
  const codes = rules.timelineIssues(m).map(x => x.code);
  assert.ok(codes.includes('unfinished'));
  assert.ok(codes.includes('afterMatch'));
  assert.ok(codes.includes('letWinner'));
  const g = matchFrom(M, { discipline: 'MS', games: [{ no: 1, firstServer: { team: 'Us', player: 'A' } }, { no: 2, firstServer: { team: 'Us', player: 'A' } }] }, 'U'.repeat(13));
  assert.ok(rules.timelineIssues(g).some(x => x.code === 'firstServer'));
  const d = matchFrom(M, { discipline: 'MD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }, 'UUUU');
  d.rallies[2].override = { server: { team: 'Us', player: 'B' }, receiver: { team: 'Opp', player: '2' } };
  assert.ok(rules.timelineIssues(d).some(x => x.code === 'doubleTurn'));
  assert.deepEqual(rules.timelineIssues(matchFrom(M, { discipline: 'MS' }, 'UOUO')), []);
});

test('table-tennis 規則：endOf（我方在畫面哪一邊，每局換邊、決勝局 5 分再換）', () => {
  const m = matchFrom(M, { discipline: 'MS', scoring: { bestOf: 3 }, usEndAtStart: 'left' }, 'U'.repeat(11) + 'O'.repeat(11) + 'UUUUUU');
  const tl = rules.scoreTimeline(m);
  assert.equal(rules.endOf(m, 'Us', 0, tl), 'left');
  assert.equal(rules.endOf(m, 'Us', 11, tl), 'right');
  assert.equal(rules.endOf(m, 'Opp', 11, tl), 'left');
  assert.equal(rules.endOf(m, 'Us', 22, tl), 'left');
  assert.equal(rules.endOf(m, 'Us', 27, tl), 'right');   // 決勝局 5-0 之後換邊
});
