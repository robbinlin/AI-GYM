// 軟式網球的規則引擎（規格 docs/racket-variants/SPEC.md 3.2、3.3）：由每一分的得分方推出局分、局數、發球者、發球區、
// 接發者、報分、局點、賽末點、換邊。純函式；比分與發球資訊不存，每次重算。
// 規則參數（scoring）只是可選的組合，不斷言哪一種是正式規則；預設值是規格第 12 節待確認的版本。
import { isDoubles, playersOf, teamOfPlayer, DEFAULT_SCORING, GAMES } from './vocab.js';

const other = (t) => (t === 'Us' ? 'Opp' : 'Us');
const lower = (o) => ({ us: o.Us, opp: o.Opp });

export function scoringOf(match) {
  const s = match?.meta?.scoring || {};
  return {
    games: GAMES.includes(s.games) ? s.games : DEFAULT_SCORING.games,
    finalGame: s.finalGame === 'normal' ? 'normal' : 'tiebreak7',
    partnerServeEvery: s.partnerServeEvery === 'game' ? 'game' : 2,
    finalEndChange: s.finalEndChange === 'none' ? 'none' : '2then4',
    endChange: s.endChange === 'none' ? 'none' : 'odd',
  };
}
export const gamesToWin = (games) => Math.ceil(games / 2);
/** 這一局結束了嗎（回傳贏方或 null）：一般局先得 4 分且領先 2 分；決勝局（7 分制）先得 7 分且領先 2 分。 */
export function gameWinner(points, final) {
  const target = final ? 7 : 4;
  for (const t of ['Us', 'Opp']) if (points[t] >= target && points[t] - points[other(t)] >= 2) return t;
  return null;
}
/** 報分（發球方在前）。一般局：0–3；雙方都 ≥ 3 且同分＝平分；差 1＝發球方領先／接發方領先。決勝局直接用數字。 */
export function callOf(sv, rv, final) {
  if (final) return `${sv}-${rv}`;
  if (sv >= 3 && rv >= 3) { if (sv === rv) return '平分'; if (sv - rv === 1) return '發球方領先'; if (rv - sv === 1) return '接發方領先'; }
  return `${sv}-${rv}`;
}

const DEF_ORDER = (disc) => ({ Us: playersOf('Us', disc), Opp: playersOf('Opp', disc) });
const DEF_RECV = (disc) => { const u = playersOf('Us', disc), o = playersOf('Opp', disc); return { Us: { right: u[0], left: u[1] ?? u[0] }, Opp: { right: o[0], left: o[1] ?? o[0] } }; };

/**
 * 逐分推導。回傳和 match.rallies 一一對應的陣列，每一筆：
 * { game, isFinalGame, pointsBefore:{us,opp}, pointsAfter, gamesBefore, gamesAfter, serveTeam, receiverTeam, server, serveCourt, receiver,
 *   callBefore, isDeuce, gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver, afterMatch, scoreKnown, overridden, complete, kind, winner }
 * 規則（規格 3.3）：
 *  1. 發球區：這一局已打的分數 n 為偶數 → 右區，奇數 → 左區。
 *  2. 一般局整局由同一隊發；局與局之間交替（games[] 可以逐局指定）。
 *  3. 雙打一般局：partnerServeEvery = 2 → floor(n/2) 偶數由 serveOrder[0] 發、奇數由 serveOrder[1]；'game' → 該隊第 j 個發球局由 serveOrder[j mod 2] 發完。
 *  4. 決勝局（雙方局數都是 (games−1)/2，而且 finalGame = 'tiebreak7'）：k = floor(n/2)；X＝這一局先發的隊、Y 另一隊；
 *     雙打順序環 [X0, Y0, X1, Y1]，第 k 輪由第 k mod 4 位發；單打 X、Y 交替。
 *  5. 接發者：接發隊在 receive 裡負責那一區的人。
 *  6–10. 局與場的結束、報分、局點、換邊（奇數局後；決勝局 n_after mod 4 = 2）。
 *  11. override { server, receiver } 從那裡接續；meta.startState { game, games, points }；meta.edited 比分未知、發球只看 override。
 */
export function scoreTimeline(match) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const sc = scoringOf(match);
  const need = gamesToWin(sc.games);
  const edited = match.meta.edited === true;
  const ss = match.meta.startState;
  let game = ss?.game ?? 1;
  let games = { Us: ss?.games?.us ?? 0, Opp: ss?.games?.opp ?? 0 };
  let points = { Us: ss?.points?.us ?? 0, Opp: ss?.points?.opp ?? 0 };
  const served = { Us: 0, Opp: 0 };   // 'game' 模式：各隊已經發過幾個發球局（影片開始以後）
  let order = DEF_ORDER(disc), recv = DEF_RECV(disc);
  let X = 'Us';
  const startGame = (no, prevX) => {
    const g = (match.games || []).find(x => x.no === no) || {};
    X = g.serveTeam === 'Us' || g.serveTeam === 'Opp' ? g.serveTeam : prevX ? other(prevX) : 'Us';
    if (g.serveOrder) for (const t of ['Us', 'Opp']) if (Array.isArray(g.serveOrder[t])) order[t] = [...g.serveOrder[t]];
    if (g.receive) for (const t of ['Us', 'Opp']) if (g.receive[t]) recv[t] = { ...recv[t], ...g.receive[t] };
  };
  startGame(game, null);
  const isFinal = () => sc.finalGame === 'tiebreak7' && games.Us === need - 1 && games.Opp === need - 1;
  /** 這一分的發球隊與發球者（不含 override）。 */
  const whoServes = (n) => {
    if (isFinal()) {
      const k = Math.floor(n / 2), Y = other(X);
      if (!dbl) { const t = k % 2 === 0 ? X : Y; return { team: t, server: playersOf(t, disc)[0] }; }
      const ring = [[X, order[X][0]], [Y, order[Y][0]], [X, order[X][1]], [Y, order[Y][1]]];
      const [t, p] = ring[k % 4];
      return { team: t, server: p };
    }
    if (!dbl) return { team: X, server: playersOf(X, disc)[0] };
    const idx = sc.partnerServeEvery === 'game' ? served[X] % 2 : Math.floor(n / 2) % 2;
    return { team: X, server: order[X][idx] };
  };
  let matchOver = false, pendingNewGame = false, lastServer = null;
  const out = [];
  for (const r of match.rallies || []) {
    if (pendingNewGame) {
      served[X]++;
      game++; points = { Us: 0, Opp: 0 };
      startGame(game, X);
      pendingNewGame = false;
    }
    const afterMatch = matchOver;
    const final = isFinal();
    const n = points.Us + points.Opp;
    const serveCourt = n % 2 === 0 ? 'right' : 'left';
    const o = r.override && (r.override.server || r.override.receiver) ? r.override : null;
    let team, server, receiver;
    if (edited) {
      server = o?.server ?? (!dbl ? null : null);
      team = server ? teamOfPlayer(server) : (lastServer ? teamOfPlayer(lastServer) : X);
      if (!dbl) server = playersOf(team, disc)[0];
      receiver = o?.receiver ?? (!dbl ? playersOf(other(team), disc)[0] : null);
      if (o?.server) lastServer = o.server;
    } else {
      if (o?.server && playersOf(teamOfPlayer(o.server) || 'Us', disc).includes(o.server)) applyOverrideServer(o.server, n);
      ({ team, server } = whoServes(n));
      const rt = other(team);
      if (o?.receiver && playersOf(rt, disc).includes(o.receiver) && dbl) {
        const side = serveCourt, otherSide = side === 'right' ? 'left' : 'right';
        if (recv[rt][side] !== o.receiver) recv[rt] = { [side]: o.receiver, [otherSide]: recv[rt][side] };
      }
      receiver = dbl ? recv[rt][serveCourt] : playersOf(rt, disc)[0];
    }
    const rt = other(team);
    const before = { ...points }, gamesBefore = { ...games };
    let gamePointFor = null;
    if (!edited && !afterMatch) for (const t of [team, rt]) { const p = { ...points }; p[t]++; if (gameWinner(p, final) === t) { gamePointFor = t; break; } }
    const matchPointFor = gamePointFor && games[gamePointFor] + 1 >= need ? gamePointFor : null;
    const w = r.winner === 'Us' || r.winner === 'Opp' ? r.winner : null;
    const counted = r.kind !== 'let' && w && !afterMatch && !edited;
    let gameOver = false, endChangeAfter = false;
    if (counted) {
      points[w]++;
      const gw = gameWinner(points, final);
      if (gw) {
        gameOver = true; games[gw]++;
        if (games[gw] >= need) matchOver = true;
        else { pendingNewGame = true; if (sc.endChange === 'odd' && game % 2 === 1) endChangeAfter = true; }
      } else if (final && sc.finalEndChange === '2then4' && (points.Us + points.Opp) % 4 === 2) endChangeAfter = true;
    }
    out.push({
      game, isFinalGame: final, pointsBefore: lower(before), pointsAfter: lower(points), gamesBefore: lower(gamesBefore), gamesAfter: lower(games),
      serveTeam: team, receiverTeam: rt, server, serveCourt: edited ? null : serveCourt, receiver,
      callBefore: edited ? null : callOf(before[team], before[rt], final), isDeuce: !edited && !final && before.Us >= 3 && before.Us === before.Opp,
      gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver: gameOver && matchOver, afterMatch,
      scoreKnown: !edited, overridden: !!o, complete: !!w || r.kind === 'let', kind: r.kind === 'let' ? 'let' : 'point', winner: w,
    });
  }
  return out;

  /** 手動指定的發球者：調整這一局的先發隊、發球順序（或決勝局的順序環），讓推導剛好得到他，之後照新的安排接續。 */
  function applyOverrideServer(p, n) {
    const t = teamOfPlayer(p);
    if (isFinal()) {
      const k = Math.floor(n / 2);
      if (!dbl) { if ((k % 2 === 0 ? X : other(X)) !== t) X = other(X); return; }
      // 順序環 [X0, Y0, X1, Y1]：t 要在第 k mod 4 位
      const pos = k % 4;
      if ((pos % 2 === 0) !== (t === X)) X = other(X);
      const want = pos < 2 ? 0 : 1;
      if (order[t][want] !== p) order[t] = [order[t][1], order[t][0]];
      return;
    }
    if (X !== t) X = t;
    if (!dbl) return;
    const idx = sc.partnerServeEvery === 'game' ? served[X] % 2 : Math.floor(n / 2) % 2;
    if (order[t][idx] !== p) order[t] = [order[t][1], order[t][0]];
  }
}

/** 打完最後一個已記回合之後的狀態（比分列用）。 */
export function matchState(match) {
  const tl = scoreTimeline({ ...match, rallies: [...(match.rallies || []), { kind: 'point', winner: null, shots: [] }] });
  const e = tl[tl.length - 1];
  return { ...e, matchOver: e.afterMatch };
}
/** 每局比分 [{ game, us, opp, done }]。 */
export function gameScores(match) {
  const by = new Map();
  for (const e of scoreTimeline(match)) { if (e.afterMatch) continue; by.set(e.game, { game: e.game, us: e.pointsAfter.us, opp: e.pointsAfter.opp, done: e.gameOver || by.get(e.game)?.done || false }); }
  return [...by.values()].sort((a, b) => a.game - b.game);
}

export function startStateErrors(ss, sc) {
  const errs = [];
  if (!ss || typeof ss !== 'object' || Array.isArray(ss)) return ['影片開始時的狀態（startState）不是物件'];
  const need = gamesToWin(sc.games);
  const int = (v) => Number.isInteger(v) && v >= 0;
  if (!(Number.isInteger(ss.game) && ss.game >= 1 && ss.game <= sc.games)) errs.push(`影片開始時的局數要是 1–${sc.games}：${ss.game}`);
  if (!int(ss.games?.us) || !int(ss.games?.opp) || ss.games.us >= need || ss.games.opp >= need) errs.push('影片開始時的局數比不正確');
  else if (Number.isInteger(ss.game) && ss.games.us + ss.games.opp !== ss.game - 1) errs.push('影片開始時的局數比和第幾局對不上');
  if (!int(ss.points?.us) || !int(ss.points?.opp) || ss.points.us > 60 || ss.points.opp > 60) errs.push('影片開始時的比分不正確');
  else if (int(ss.games?.us) && int(ss.games?.opp)) {
    const final = sc.finalGame === 'tiebreak7' && ss.games.us === need - 1 && ss.games.opp === need - 1;
    if (gameWinner({ Us: ss.points.us, Opp: ss.points.opp }, final)) errs.push('影片開始時的比分已經分出這一局的勝負');
  }
  return errs;
}

export function timelineIssues(match) {
  const tl = scoreTimeline(match);
  const out = [];
  let lastT = null;
  (match.rallies || []).forEach((r, i) => {
    const e = tl[i], id = r.id || `第 ${i + 1} 分`;
    if (e.afterMatch && r.kind !== 'let') out.push({ index: i, id, msg: `${id}：比賽已經結束，這一分不計分` });
    if (r.kind !== 'let' && !r.winner) out.push({ index: i, id, msg: `${id}：還沒填得分方` });
    const t = Number.isFinite(r.tStart) ? r.tStart : Number.isFinite(r.shots?.[0]?.t) ? r.shots[0].t : null;
    if (t != null && lastT != null && t < lastT - 0.05) out.push({ index: i, id, msg: `${id}：時間比上一分早` });
    if (t != null) lastT = Number.isFinite(r.tEnd) ? r.tEnd : t;
    if (r.serveNo === 2 && r.errorReason === '雙發失誤' && r.winner && r.winner === e.serveTeam) out.push({ index: i, id, msg: `${id}：記成雙發失誤，得分方卻是發球方` });
  });
  return out;
}
