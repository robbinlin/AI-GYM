// 比分與發球的推導（規格 5.1）：只看 match.games 的開局安排和各回合的 winner／override，
// 重新算出每一回合開始前的比分、發球方、發球球員、站位、接發球員、是否關鍵分、局與比賽是否結束。
// 比分與發球資訊不存在回合裡，任何時候改了前面的回合，後面全部重算，不會有「存下來的比分和實際不符」。
import { SCORING, GAMES_TO_WIN, isDoubles, other, playersOf, partnerOf } from './vocab.js';

/** 計分設定（缺的補預設）。 */
export function scoringOf(match) {
  const s = match?.meta?.scoring || {};
  const base = SCORING[s.points] || SCORING[21];
  return { points: base.points, cap: base.cap, keyPointFrom: Number.isFinite(s.keyPointFrom) ? s.keyPointFrom : base.keyPointFrom };
}

/** 這個分數算不算一局結束：達到局分且領先 2 分，或到封頂分。a＝剛得分的一方。 */
export function isGameWon(a, b, scoring) {
  return (a >= scoring.points && a - b >= 2) || a >= scoring.cap;
}

/** 站位：分數偶數在右、奇數在左。 */
export const sideFor = (score) => (score % 2 === 0 ? '右' : '左');

/**
 * 第 gameNo 局（從 1 起算）的開局安排。match.games 裡有就用；沒有就用預設：
 * 上一局的贏方先發球，兩隊都由「上一局開局時站在右區的人」站右區（也就是球員沿用）。
 * prevWinner：上一局的贏方；prevStart：上一局實際的開局安排（第 1 局兩者都不需要）。
 */
export function gameStart(match, gameNo, prevWinner = null, prevStart = null) {
  const g = (match.games || []).find(x => x.no === gameNo);
  if (g?.firstServer && g?.firstReceiver) return { firstServer: { ...g.firstServer }, firstReceiver: { ...g.firstReceiver }, fromGames: true };
  const disc = match.meta.discipline;
  if (gameNo === 1 || !prevWinner || !prevStart) {
    return { firstServer: { team: 'Us', player: playersOf('Us', disc)[0] }, firstReceiver: { team: 'Opp', player: playersOf('Opp', disc)[0] }, fromGames: false };
  }
  // 上一局開局時各隊站右區的人
  const prev = prevStart;
  const rightOf = (team) => (prev.firstServer.team === team ? prev.firstServer.player : prev.firstReceiver.player);
  return {
    firstServer: { team: prevWinner, player: rightOf(prevWinner) },
    firstReceiver: { team: other(prevWinner), player: rightOf(other(prevWinner)) },
    fromGames: false,
  };
}

/**
 * 走過所有回合。回傳陣列，每一回合一筆：
 * { index, id, game, scoreBefore:{us,opp}, scoreAfter:{us,opp}, gamesBefore:{us,opp},
 *   serveTeam:'Us'|'Opp', server, serveSide:'右'|'左', receiver, receiverTeam,
 *   isKeyPoint, gameOver（這一回合結束了這一局）, matchOver（這一回合結束時比賽已分勝負）,
 *   afterMatch（這一回合開始前比賽就已經分出勝負）, overridden, complete（winner 有值）,
 *   right:{Us,Opp}（回合開始時各隊站右區的人，除錯與介面用） }
 * 沒記完（winner 為 null）的回合不改變比分與發球。
 */
export function scoreTimeline(match) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const sc = scoringOf(match);
  const out = [];
  let game = 1, score = { Us: 0, Opp: 0 }, games = { Us: 0, Opp: 0 }, matchOver = false;
  let start = gameStart(match, 1, null);
  let serveTeam = start.firstServer.team;
  // 每隊目前站在右發球區的是誰
  let right = { [start.firstServer.team]: start.firstServer.player, [start.firstReceiver.team]: start.firstReceiver.player };
  let pendingNewGame = null;   // 上一回合結束一局時，記下贏方，下一回合開新局
  (match.rallies || []).forEach((r, index) => {
    if (pendingNewGame) {
      game++; score = { Us: 0, Opp: 0 };
      start = gameStart(match, game, pendingNewGame, start);
      serveTeam = start.firstServer.team;
      right = { [start.firstServer.team]: start.firstServer.player, [start.firstReceiver.team]: start.firstReceiver.player };
      pendingNewGame = null;
    }
    const afterMatch = matchOver;
    const o = r.override && (r.override.serveTeam || r.override.server || r.override.serveSide) ? r.override : null;
    if (o?.serveTeam) serveTeam = o.serveTeam;
    const serveSide = o?.serveSide || sideFor(score[serveTeam]);
    let server;
    if (o?.server) {
      server = o.server;
      // 手動指定的發球者站到指定的那一邊，隊友站另一邊；之後從這裡接著推
      if (dbl) right[serveTeam] = serveSide === '右' ? server : partnerOf(serveTeam, server, disc);
    } else {
      server = !dbl ? right[serveTeam] : serveSide === '右' ? right[serveTeam] : partnerOf(serveTeam, right[serveTeam], disc);
    }
    const rt = other(serveTeam);
    // 接發球員：對方目前站在同名發球區的人（兩隊面對面，各自的右區互為對角）
    const receiver = !dbl ? right[rt] : serveSide === '右' ? right[rt] : partnerOf(rt, right[rt], disc);
    const scoreBefore = { us: score.Us, opp: score.Opp };
    const entry = {
      index, id: r.id, game, scoreBefore, gamesBefore: { us: games.Us, opp: games.Opp },
      serveTeam, server, serveSide, receiverTeam: rt, receiver,
      isKeyPoint: score.Us >= sc.keyPointFrom || score.Opp >= sc.keyPointFrom,
      gameOver: false, matchOver, afterMatch, overridden: !!o, complete: r.winner === 'Us' || r.winner === 'Opp',
      right: { Us: right.Us, Opp: right.Opp },
    };
    const w = r.winner;
    if (w === 'Us' || w === 'Opp') {
      score[w]++;
      if (w === serveTeam) {
        // 發球方得分：同一人繼續發，發球方兩人左右互換
        if (dbl) right[serveTeam] = partnerOf(serveTeam, right[serveTeam], disc);
      } else {
        // 接發方得分：都不換位，接發方取得發球權
        serveTeam = w;
      }
      if (isGameWon(score[w], score[other(w)], sc)) {
        entry.gameOver = true;
        games[w]++;
        if (games[w] >= GAMES_TO_WIN) matchOver = true;
        pendingNewGame = w;
      }
    }
    entry.scoreAfter = { us: score.Us, opp: score.Opp };
    entry.matchOver = matchOver;
    out.push(entry);
  });
  return out;
}

/** 這一場目前的狀態（介面比分列、下一回合要用）：下一回合的發球資訊、各局比分、勝局數。 */
export function matchState(match) {
  const tl = scoreTimeline(match);
  const next = scoreTimeline({ ...match, rallies: [...(match.rallies || []), { id: '__next', winner: null, override: null }] }).at(-1);
  return { timeline: tl, next, games: gameScores(match, tl) };
}

/** 各局比分：[{ game, us, opp, winner|null, complete }]。 */
export function gameScores(match, tl = scoreTimeline(match)) {
  const res = [];
  for (const e of tl) {
    let g = res.find(x => x.game === e.game);
    if (!g) { g = { game: e.game, us: 0, opp: 0, winner: null, complete: false }; res.push(g); }
    g.us = e.scoreAfter.us; g.opp = e.scoreAfter.opp;
    if (e.gameOver) { g.complete = true; g.winner = g.us > g.opp ? 'Us' : 'Opp'; }
  }
  return res;
}

/** 匯出字串：Set_Score（這一回合開始前）＝「局_我方-對方」。 */
export const setScoreStr = (e) => `${e.game}_${e.scoreBefore.us}-${e.scoreBefore.opp}`;
export const scoreAfterStr = (e) => `${e.game}_${e.scoreAfter.us}-${e.scoreAfter.opp}`;
/** Server_Info：「球員_左／右」。 */
export const serverInfoStr = (e) => `${e.server}_${e.serveSide}`;
/** 接發球員與站位（和發球者同名的那一區）。 */
export const receiverInfoStr = (e) => `${e.receiver}_${e.serveSide}`;

/**
 * 自我檢查：重新驗證時間線是否合法，回傳問題清單（空陣列＝沒問題）。示範資料與測試用。
 * 檢查：比分不超過封頂、局在該結束時結束、沒有手動改的回合裡發球方是上一分的贏方、
 * 站位符合奇偶、發球者與接發者各屬兩隊且是合法球員、比賽結束後沒有回合、沒記完的回合只能是最後一個。
 */
export function timelineIssues(match) {
  const issues = [];
  const tl = scoreTimeline(match);
  const sc = scoringOf(match);
  const disc = match.meta.discipline;
  tl.forEach((e, i) => {
    const r = match.rallies[i];
    const tag = `${r.id || i + 1}`;
    const s = { Us: e.scoreBefore.us, Opp: e.scoreBefore.opp };
    if (s.Us > sc.cap || s.Opp > sc.cap) issues.push(`${tag}：比分超過封頂`);
    if (!playersOf(e.serveTeam, disc).includes(e.server)) issues.push(`${tag}：發球者 ${e.server} 不屬於 ${e.serveTeam}`);
    if (!playersOf(e.receiverTeam, disc).includes(e.receiver)) issues.push(`${tag}：接發者 ${e.receiver} 不屬於 ${e.receiverTeam}`);
    if (!e.overridden && e.serveSide !== sideFor(s[e.serveTeam])) issues.push(`${tag}：站位和發球方分數的奇偶不符`);
    const prev = tl[i - 1];
    if (!e.overridden && prev && prev.game === e.game && prev.complete && match.rallies[i - 1].winner !== e.serveTeam) issues.push(`${tag}：發球方不是上一分的贏方`);
    if (e.afterMatch) issues.push(`${tag}：比賽已經結束後還有回合`);
    if (!e.complete && i !== tl.length - 1) issues.push(`${tag}：中間有沒記完的回合`);
    if (prev && prev.gameOver && (e.game !== prev.game + 1 || s.Us || s.Opp)) issues.push(`${tag}：局結束後沒有從 0-0 開新局`);
    if (prev && !prev.gameOver && e.game !== prev.game) issues.push(`${tag}：局還沒結束就換局`);
    const a = Math.max(e.scoreAfter.us, e.scoreAfter.opp), b = Math.min(e.scoreAfter.us, e.scoreAfter.opp);
    if (e.complete && !e.gameOver && isGameWon(a, b, sc)) issues.push(`${tag}：已達局分卻沒結束這一局`);
  });
  return issues;
}
