// 匹克球的規則引擎（規格 docs/racket-variants/SPEC.md 4.3–4.6）：由每個回合的得分方推出比分、發球者、第幾發球員、
// 發球區、接發者、四人位置、換發球權、局點、換邊。純函式；比分與發球資訊不存，每次重算。
// 規則參數（scoring）只是可選的組合，不斷言哪一種是正式規則。
import { isDoubles, playersOf, partnerOf, DEFAULT_SCORING, END_CHANGE_DEFAULT, POINTS, BEST_OF, COURT_NAME } from './vocab.js';

const other = (t) => (t === 'Us' ? 'Opp' : 'Us');
const lower = (o) => ({ us: o.Us, opp: o.Opp });

/** 這場的計分參數（補預設）。 */
export function scoringOf(match) {
  const s = match?.meta?.scoring || {};
  const points = POINTS.includes(s.points) ? s.points : DEFAULT_SCORING.points;
  return {
    mode: s.mode === 'rally' ? 'rally' : 'sideout',
    points,
    bestOf: BEST_OF.includes(s.bestOf) ? s.bestOf : DEFAULT_SCORING.bestOf,
    endChangeAt: s.endChangeAt === null ? null : Number.isInteger(s.endChangeAt) && s.endChangeAt > 0 ? s.endChangeAt : END_CHANGE_DEFAULT[points],
    firstTurnSingleServer: true,
    rallyFreezeAt: Number.isInteger(s.rallyFreezeAt) && s.rallyFreezeAt > 0 ? s.rallyFreezeAt : null,
    rallyPlayersSwap: s.rallyPlayersSwap === true,
  };
}
export const gamesToWin = (bestOf) => Math.ceil(bestOf / 2);
/** 一局是否結束：某方 ≥ points 且領先 ≥ 2。回傳贏方或 null。 */
export function gameWinner(score, points) {
  for (const t of ['Us', 'Opp']) if (score[t] >= points && score[t] - score[other(t)] >= 2) return t;
  return null;
}

/** 第 no 局的開局安排（沒寫的沿用上一局；第一局預設我方發、A 與 1 站右區）。 */
function gameStart(match, no, prev) {
  const g = (match.games || []).find(x => x.no === no) || {};
  const serveTeam = g.serveTeam === 'Us' || g.serveTeam === 'Opp' ? g.serveTeam : prev ? other(prev.serveTeam) : 'Us';
  const startRight = { ...(prev?.startRight || { Us: 'A', Opp: '1' }), ...(g.startRight || {}) };
  return { serveTeam, startRight };
}

/**
 * 逐回合推導。回傳陣列（和 match.rallies 一一對應），每一筆：
 * { game, isFinalGame, scoreBefore:{us,opp}, scoreAfter, gamesBefore, gamesAfter, serveTeam, receiverTeam, server, serverNo（雙打發球方得分制才有，否則 null）,
 *   serveCourt:'right'|'left'|null, receiver, positions:{ Us:{right,left}, Opp:{right,left} }, callBefore, kind, winner,
 *   pointScored（1／0；重打或沒填為 null）, sideOutAfter, gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver, afterMatch,
 *   scoreKnown, overridden, complete }
 * 規則：
 *  - 發球方得分制：只有發球方會得分；雙打每局第一個發球輪只有一位發球者（從「第 2 發球員」開始，報分 0-0-2）。
 *    發球方贏：+1，同一人換到另一個半區繼續發。發球方輸：第 1 發球員 → 換搭檔（第 2 發球員）；第 2 發球員或單打 → 換發球權，
 *    新發球隊站右半區的人當第 1 發球員。位置：某隊分數偶數時，該隊開局站右半區的人在右半區。
 *  - 每球得分制：贏方 +1（rallyFreezeAt：分數 ≥ 該值的一方只有在自己發球時贏才得分，接發時贏只取得發球權）；接發方贏 → 換發球權。
 *    發球者＝發球隊站在「依該隊分數奇偶決定的半區」的人。位置：rallyPlayersSwap 為 false 時整局不變；true 時發球方贏一分兩人互換。
 *  - kind 'let'（重打）、winner null（還沒記完）：不改變狀態。
 *  - override { serveTeam, server, serverNo }：手動指定，之後從這裡接續（每球得分制指定發球者時回推站位）。
 *  - meta.startState { game, games, points, serveTeam, server, serverNo, startRight }：影片從中途開始。
 *  - meta.edited（精華剪輯）：比分未知（scoreKnown=false），得分方不改變比分與發球權，發球方與發球者只看 override。
 */
export function scoreTimeline(match) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const sc = scoringOf(match);
  const need = gamesToWin(sc.bestOf);
  const edited = match.meta.edited === true;
  const ss = match.meta.startState;
  let game = ss?.game ?? 1;
  let games = { Us: ss?.games?.us ?? 0, Opp: ss?.games?.opp ?? 0 };
  let score = { Us: ss?.points?.us ?? 0, Opp: ss?.points?.opp ?? 0 };
  let start = gameStart(match, game, null);
  if (ss?.startRight) start.startRight = { ...start.startRight, ...ss.startRight };
  let serveTeam = ss?.serveTeam === 'Us' || ss?.serveTeam === 'Opp' ? ss.serveTeam : start.serveTeam;
  const swaps = { Us: 0, Opp: 0 };   // 每球得分制、rallyPlayersSwap：發球方得分造成的互換次數
  let SR = { ...start.startRight };
  const rightOf = (team) => {
    if (!dbl) return playersOf(team, disc)[0];
    const even = sc.mode === 'sideout' ? score[team] % 2 === 0 : swaps[team] % 2 === 0;
    return even ? SR[team] : partnerOf(team, SR[team], disc);
  };
  const courtOf = (team, player) => (dbl ? (rightOf(team) === player ? 'right' : 'left') : (score[team] % 2 === 0 ? 'right' : 'left'));
  const playerAt = (team, court) => (dbl ? (court === 'right' ? rightOf(team) : partnerOf(team, rightOf(team), disc)) : playersOf(team, disc)[0]);
  /** 每球得分制（與單打）的發球者：發球隊依自己分數奇偶決定半區，站在那裡的人。 */
  const parityServer = (team) => playerAt(team, score[team] % 2 === 0 ? 'right' : 'left');
  let server, serverNo;
  const initServer = () => {
    if (sc.mode === 'sideout' && dbl) { server = rightOf(serveTeam); serverNo = sc.firstTurnSingleServer ? 2 : 1; }
    else { server = sc.mode === 'rally' ? parityServer(serveTeam) : playersOf(serveTeam, disc)[0]; serverNo = null; }
  };
  initServer();
  // 這一個發球輪還沒打過任何一分（局開始、換發球權之後）：發球方得分制雙打這時的發球者一定站右區
  let turnFresh = !ss || (score.Us === 0 && score.Opp === 0);
  let firstTurn = turnFresh;   // 這一局的第一個發球輪（只有第 2 發球員）
  if (ss && !edited) {
    if (ss.server && playersOf(serveTeam, disc).includes(ss.server)) {
      // 使用者指定的發球者和站位推得的不同時，以使用者為準並回推站位：每球得分制一律；發球方得分制雙打只在發球輪的第一分（0-0，局開始）
      // ——這時發球者一定站右區；比賽中途開始、分數不是 0-0 時發球者可以站任一邊，不回推
      if (sc.mode === 'rally' && dbl && parityServer(serveTeam) !== ss.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);
      if (sc.mode === 'sideout' && dbl && turnFresh && rightOf(serveTeam) !== ss.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);
      server = ss.server;
    }
    if (sc.mode === 'sideout' && dbl && (ss.serverNo === 1 || ss.serverNo === 2)) serverNo = ss.serverNo;
  }
  let matchOver = false;
  let pendingNewGame = false;
  const out = [];
  for (const r of match.rallies || []) {
    if (pendingNewGame) {
      game += 1;
      score = { Us: 0, Opp: 0 }; swaps.Us = 0; swaps.Opp = 0;
      start = gameStart(match, game, start);
      SR = { ...start.startRight };
      serveTeam = start.serveTeam;
      initServer();
      turnFresh = true; firstTurn = true;
      pendingNewGame = false;
    }
    const afterMatch = matchOver;
    const o = r.override && (r.override.serveTeam || r.override.server || r.override.serverNo) ? r.override : null;
    if (o) {
      if (o.serveTeam === 'Us' || o.serveTeam === 'Opp') {
        if (o.serveTeam !== serveTeam) { serveTeam = o.serveTeam; turnFresh = true; if (!edited) { if (sc.mode === 'sideout' && dbl) { server = rightOf(serveTeam); serverNo = firstTurn && score.Us === 0 && score.Opp === 0 && sc.firstTurnSingleServer ? 2 : 1; } else initServer(); } }
      }
      if (o.server && playersOf(serveTeam, disc).includes(o.server)) {
        if (!edited && sc.mode === 'rally' && dbl && parityServer(serveTeam) !== o.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);
        // 發球方得分制雙打：發球輪的第一分（局開始、換發球權）發球者一定站右區 → 和推得的站位不同時回推站位；發球輪中途的發球者可以站任一邊
        if (!edited && sc.mode === 'sideout' && dbl && turnFresh && rightOf(serveTeam) !== o.server) SR[serveTeam] = partnerOf(serveTeam, SR[serveTeam], disc);
        server = o.server;
      }
      if (sc.mode === 'sideout' && dbl && (o.serverNo === 1 || o.serverNo === 2)) serverNo = o.serverNo;
    }
    if (!edited && sc.mode === 'rally') server = parityServer(serveTeam);
    const rt = other(serveTeam);
    const isFinalGame = games.Us === games.Opp && games.Us === need - 1;
    const before = { ...score };
    const gamesBefore = { ...games };
    const positions = dbl ? { Us: { right: rightOf('Us'), left: playerAt('Us', 'left') }, Opp: { right: rightOf('Opp'), left: playerAt('Opp', 'left') } } : null;
    let serveCourt = null, receiver = null, callBefore = null, srv = server;
    if (edited) {
      srv = o?.server && playersOf(serveTeam, disc).includes(o.server) ? o.server : (!dbl ? playersOf(serveTeam, disc)[0] : null);
      receiver = !dbl ? playersOf(rt, disc)[0] : null;
    } else {
      serveCourt = courtOf(serveTeam, server);
      receiver = playerAt(rt, serveCourt);
      callBefore = sc.mode === 'sideout' && dbl ? `${score[serveTeam]}-${score[rt]}-${serverNo}` : `${score[serveTeam]}-${score[rt]}`;
    }
    // 局點：這一分若他贏就得局（發球方得分制只有發球方可能）
    let gamePointFor = null;
    if (!edited && !afterMatch) {
      const wouldWin = (w) => { const s = { ...score }; if (scores(w)) s[w]++; return gameWinner(s, sc.points) === w; };
      const scores = (w) => (sc.mode === 'sideout' ? w === serveTeam : !(sc.rallyFreezeAt != null && score[w] >= sc.rallyFreezeAt && w !== serveTeam));
      if (wouldWin(serveTeam)) gamePointFor = serveTeam; else if (wouldWin(rt)) gamePointFor = rt;
    }
    const matchPointFor = gamePointFor && games[gamePointFor] + 1 >= need ? gamePointFor : null;
    const w = r.winner === 'Us' || r.winner === 'Opp' ? r.winner : null;
    const serveTeamBefore = serveTeam, serverNoBefore = serverNo;
    const counted = r.kind !== 'let' && w && !afterMatch;
    let pointScored = null, sideOutAfter = false, gameOver = false, endChangeAfter = false;
    if (counted && !edited) {
      if (sc.mode === 'sideout') {
        if (w === serveTeam) { score[w]++; pointScored = 1; turnFresh = false; }
        else {
          pointScored = 0;
          if (dbl && serverNo === 1) { server = partnerOf(serveTeam, server, disc); serverNo = 2; turnFresh = false; }
          else { serveTeam = other(serveTeam); sideOutAfter = true; turnFresh = true; firstTurn = false; if (dbl) { server = rightOf(serveTeam); serverNo = 1; } else server = playersOf(serveTeam, disc)[0]; }
        }
      } else {
        const frozen = sc.rallyFreezeAt != null && score[w] >= sc.rallyFreezeAt && w !== serveTeam;
        if (!frozen) { score[w]++; pointScored = 1; } else pointScored = 0;
        if (w === serveTeam) { if (sc.rallyPlayersSwap) swaps[w]++; turnFresh = false; }
        else { serveTeam = w; sideOutAfter = true; turnFresh = true; firstTurn = false; }
        server = parityServer(serveTeam);
      }
      const gw = gameWinner(score, sc.points);
      if (gw) {
        gameOver = true; games[gw]++;
        if (games[gw] >= need) matchOver = true; else { pendingNewGame = true; endChangeAfter = true; }
      } else if (isFinalGame && sc.endChangeAt != null) {
        const mb = Math.max(before.Us, before.Opp), ma = Math.max(score.Us, score.Opp);
        if (mb < sc.endChangeAt && ma >= sc.endChangeAt) endChangeAfter = true;
      }
    }
    out.push({
      game, isFinalGame, scoreBefore: lower(before), scoreAfter: lower(score), gamesBefore: lower(gamesBefore), gamesAfter: lower(games),
      serveTeam: serveTeamBefore, receiverTeam: rt, server: srv, serverNo: sc.mode === 'sideout' && dbl && !edited ? serverNoBefore : null,
      serveCourt, receiver, positions, callBefore, kind: r.kind === 'let' ? 'let' : 'point', winner: w,
      pointScored, sideOutAfter, gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver: gameOver && matchOver, afterMatch,
      scoreKnown: !edited, overridden: !!o, complete: !!w || r.kind === 'let',
    });
  }
  return out;
}

/** 打完最後一個已記回合之後的狀態（比分列用）：{ game, score, games, serveTeam, server, serverNo, serveCourt, receiver, callBefore, matchOver, … }。 */
export function matchState(match) {
  const probe = { ...match, rallies: [...(match.rallies || []), { kind: 'point', winner: null, shots: [] }] };
  const tl = scoreTimeline(probe);
  const e = tl[tl.length - 1];
  return { ...e, score: e.scoreBefore, games: e.gamesBefore, matchOver: e.afterMatch };
}

/** 每局的比分 [{ game, us, opp, done }]（從最後一分推）。 */
export function gameScores(match) {
  const tl = scoreTimeline(match);
  const byGame = new Map();
  for (const e of tl) {
    if (e.afterMatch) continue;
    byGame.set(e.game, { game: e.game, us: e.scoreAfter.us, opp: e.scoreAfter.opp, done: e.gameOver || byGame.get(e.game)?.done || false });
  }
  return [...byGame.values()].sort((a, b) => a.game - b.game);
}

const TEAMLABEL = { Us: '我方', Opp: '對方' };
/** 報分（給畫面與匯出）：雙打發球方得分制「4-2-1」；其他「4-2」；比分未知「—」。 */
export const callStr = (e) => e.callBefore ?? '—';
export const courtStr = (c) => (c ? COURT_NAME[c] : '');
/** 發球者文字：「我方 A（第 1 發球員）」。 */
export const serverStr = (e) => `${TEAMLABEL[e.serveTeam] || ''}${e.server ? ` ${e.server}` : ''}${e.serverNo ? `（第 ${e.serverNo} 發球員）` : ''}`;
/** 這一分之後的比分（我方-對方）。 */
export const scoreAfterStr = (e) => (e.scoreKnown ? `${e.scoreAfter.us}-${e.scoreAfter.opp}` : '');

/** 開局與中途開始的設定錯誤（validateMatch 用）。 */
export function startStateErrors(ss, sc, disc) {
  const errs = [];
  if (!ss || typeof ss !== 'object' || Array.isArray(ss)) return ['影片開始時的狀態（startState）不是物件'];
  const need = gamesToWin(sc.bestOf);
  const int = (v) => Number.isInteger(v) && v >= 0;
  if (!(Number.isInteger(ss.game) && ss.game >= 1 && ss.game <= sc.bestOf)) errs.push(`影片開始時的局數要是 1–${sc.bestOf}：${ss.game}`);
  if (!int(ss.games?.us) || !int(ss.games?.opp) || ss.games.us >= need || ss.games.opp >= need) errs.push('影片開始時的局數比不正確');
  else if (Number.isInteger(ss.game) && ss.games.us + ss.games.opp !== ss.game - 1) errs.push('影片開始時的局數比和第幾局對不上');
  if (!int(ss.points?.us) || !int(ss.points?.opp)) errs.push('影片開始時的比分不正確');
  else if (gameWinner({ Us: ss.points.us, Opp: ss.points.opp }, sc.points)) errs.push('影片開始時的比分已經分出這一局的勝負');
  else if (ss.points.us > 200 || ss.points.opp > 200) errs.push('影片開始時的比分太大');
  if (ss.serveTeam != null && ss.serveTeam !== 'Us' && ss.serveTeam !== 'Opp') errs.push(`影片開始時的發球方不正確：${ss.serveTeam}`);
  if (ss.server != null && !(ss.serveTeam && playersOf(ss.serveTeam, disc).includes(ss.server))) errs.push(`影片開始時的發球者不正確：${ss.server}`);
  if (ss.serverNo != null && ss.serverNo !== 1 && ss.serverNo !== 2) errs.push(`影片開始時的第幾發球員只能是 1 或 2：${ss.serverNo}`);
  if (ss.startRight != null) for (const t of ['Us', 'Opp']) if (ss.startRight[t] != null && !playersOf(t, disc).includes(ss.startRight[t])) errs.push(`影片開始時的站位不正確：${ss.startRight[t]}`);
  return errs;
}

/**
 * 時間線的問題（不擋輸入，只提示）：比賽結束後還有回合、沒填得分方、回合時間倒退、手動指定的發球者不屬於發球方。
 * 回傳 [{ index, id, msg }]。
 */
export function timelineIssues(match) {
  const tl = scoreTimeline(match);
  const out = [];
  let lastT = null;
  (match.rallies || []).forEach((r, i) => {
    const e = tl[i], id = r.id || `第 ${i + 1} 回合`;
    if (e.afterMatch && r.kind !== 'let') out.push({ index: i, id, msg: `${id}：比賽已經結束，這一回合不計分` });
    if (r.kind !== 'let' && !r.winner) out.push({ index: i, id, msg: `${id}：還沒填得分方` });
    const t = Number.isFinite(r.tStart) ? r.tStart : Number.isFinite(r.shots?.[0]?.t) ? r.shots[0].t : null;
    if (t != null && lastT != null && t < lastT - 0.05) out.push({ index: i, id, msg: `${id}：時間比上一回合早` });
    if (t != null) lastT = Number.isFinite(r.tEnd) ? r.tEnd : t;
    if (r.override?.server && r.override.serveTeam && !playersOf(r.override.serveTeam, match.meta.discipline).includes(r.override.server)) out.push({ index: i, id, msg: `${id}：手動指定的發球者不屬於發球方` });
  });
  return out;
}

/** 解析報分字串（「4-2-1」或「4-2」）→ { serving, receiving, serverNo }；格式不對回 null。 */
export function parseCall(s) {
  const m = /^(\d+)-(\d+)(?:-(1|2))?$/.exec(String(s ?? ''));
  return m ? { serving: +m[1], receiving: +m[2], serverNo: m[3] ? +m[3] : null } : null;
}
