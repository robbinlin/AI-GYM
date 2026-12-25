// 桌球的規則引擎（規格第 5 節）：比分、局、發球輪替、雙打的發球與接發順序、決勝局換邊、輪換發球法。純函式。
// 比分與發球都不存，每次由 games 與前面各回合重新推（scoreTimeline）。規則條文是規劃者的理解，全部做成可調的設定。
//
// 人以 { team, player } 表示（例如 { team:'Us', player:'A' }）。單打把「搭檔」當成自己，雙打的順序環公式就同時適用：
//   換發：新 server＝舊 receiver，新 receiver＝partnerOf(舊 server)。
//   單打：partnerOf(自己)＝自己，所以新 receiver＝舊 server，兩人交替。
import { isDoubles, playersOf, partnerOf, other, gamesToWin, defaultScoring, TEAMS, scoringErrors, DEFAULTS } from './vocab.js';

const same = (a, b) => !!a && !!b && a.team === b.team && a.player === b.player;
const person = (p) => (p ? { team: p.team, player: p.player } : null);
const validPerson = (p, disc) => !!p && TEAMS.includes(p.team) && playersOf(p.team, disc).includes(p.player);
const partner = (p, disc) => ({ team: p.team, player: partnerOf(p.team, p.player, disc) });
/** 換發一次（5.3 第 2 點）。 */
const rotate = (st, disc) => ({ server: st.receiver, receiver: partner(st.server, disc) });
/** 單打的接發者＝對方唯一的球員。 */
const singlesReceiver = (server, disc) => ({ team: other(server.team), player: playersOf(other(server.team), disc)[0] });
/** 順序環 [s, r, partner(s), partner(r)] 裡排在 x 前一位的人（「發球給 x 的人」）。 */
function predecessor(st, x, disc) {
  const ring = [st.server, st.receiver, partner(st.server, disc), partner(st.receiver, disc)];
  const k = ring.findIndex(p => same(p, x));
  return person(ring[(k + 3) % 4]);
}

/** 這場比賽的計分設定（缺的補預設）。 */
export function scoringOf(match) {
  const s = match?.meta?.scoring || {};
  const base = defaultScoring(Number.isInteger(s.points) ? s.points : 11);
  return { ...base, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v != null)) };
}
/** 平分門檻：雙方都到 points−1 時的總分。 */
export const deuceTotal = (sc) => 2 * (sc.points - 1);
/** 一局裡總分 n 時是第幾輪（0 起算）：平分前每 serveEvery 球一輪，平分後每球一輪。 */
export function turnIndex(n, sc) {
  const D = deuceTotal(sc);
  return n < D ? Math.floor(n / sc.serveEvery) : D / sc.serveEvery + (n - D);
}
/** 這是這一輪的第幾個發球（1 起算）。 */
export function serveNoAt(n, sc, expedite = false) {
  if (expedite) return 1;
  return n < deuceTotal(sc) ? (n % sc.serveEvery) + 1 : 1;
}
/** 一局結束了沒有：某方 ≥ points 且領先 ≥ 2（沒有封頂）。 */
export const gameWon = (a, b, sc) => a >= sc.points && a - b >= 2;
/** 一局進行中的比分（還沒有人贏）。 */
export const isOngoingScore = (us, opp, sc) => Number.isInteger(us) && Number.isInteger(opp) && us >= 0 && opp >= 0 && !gameWon(us, opp, sc) && !gameWon(opp, us, sc) && Math.abs(us - opp) <= (us >= sc.points - 1 && opp >= sc.points - 1 ? 1 : Infinity);

/** 精華剪輯（回合不連續，比分未知）。 */
export const isEdited = (match) => match?.meta?.edited === true;

/** 影片開始時的比分（沒有就是第 1 局 0-0）。 */
export function startOf(match) {
  const s = match?.meta?.startScore;
  if (!s) return { game: 1, games: { us: 0, opp: 0 }, points: { us: 0, opp: 0 } };
  return { game: s.game ?? 1, games: { us: s.games?.us ?? 0, opp: s.games?.opp ?? 0 }, points: { us: s.points?.us ?? 0, opp: s.points?.opp ?? 0 } };
}
/** 檢查影片開始時的比分（5.7）。回傳錯誤清單。 */
export function startScoreErrors(s, sc) {
  if (!s) return [];
  const errs = [];
  const toWin = gamesToWin(sc.bestOf);
  const int = (v) => Number.isInteger(v) && v >= 0;
  if (!Number.isInteger(s.game) || s.game < 1 || s.game > sc.bestOf) errs.push(`開始的局數要是 1–${sc.bestOf}：${s.game}`);
  const gu = s.games?.us, go = s.games?.opp, pu = s.points?.us, po = s.points?.opp;
  if (!int(gu) || !int(go)) errs.push('之前各贏幾局要是 0 以上的整數');
  else {
    if (Number.isInteger(s.game) && gu + go !== s.game - 1) errs.push(`之前贏的局數合計（${gu + go}）要等於局數減 1（${s.game - 1}）`);
    if (gu >= toWin || go >= toWin) errs.push(`之前贏的局數不能已經到 ${toWin} 局（比賽已經結束）`);
  }
  if (!int(pu) || !int(po)) errs.push('這一局的比分要是 0 以上的整數');
  else if (!isOngoingScore(pu, po, sc)) errs.push(`這一局的比分 ${pu}-${po} 不是進行中的比分`);
  return errs;
}

const key = (team) => (team === 'Us' ? 'us' : 'opp');
const teamOfKey = (k) => (k === 'us' ? 'Us' : 'Opp');

/**
 * 走過所有回合，回傳每一回合一筆（規格 5 節開頭）：
 * { index, game, kind, scoreBefore:{us,opp}, scoreAfter, gamesBefore:{us,opp}, gamesAfter, serveTeam, server:{team,player}|null,
 *   receiver|null, serveNo|null, isDeuce, isKeyPoint, gamePointFor, matchPointFor, endsSwitchedAfter, expedite, gameOver, matchOver,
 *   afterMatch, scoreKnown, counts, overridden, deciding }
 * - counts：這一回合有沒有改變比分（point／penalty 而且填了得分方）。
 * - gameOver：這一球結束了這一局（之後換邊）；endsSwitchedAfter：決勝局到 decidingSwitchAt 分的那一球（之後換邊）。
 * - matchOver：從結束比賽的那一球起為真；afterMatch：比賽結束之後才記的回合（不計入統計）。
 */
export function scoreTimeline(match) {
  const sc = scoringOf(match);
  const disc = match?.meta?.discipline;
  const toWin = gamesToWin(sc.bestOf);
  const edited = isEdited(match);
  const st0 = startOf(match);
  const gamesArr = Array.isArray(match?.games) ? match.games : [];
  const pts = { ...st0.points }, games = { ...st0.games };
  let gameNo = st0.game;
  let expediteOn = false, matchOver = false;
  let gs = null;
  const firstTeams = {};   // 每一局實際用的先發隊伍（含 override 之後重算的），給 timelineIssues

  /** 第 gameNo 局開始（或影片開始那一局）的狀態。prev：上一局結束時的狀態（影片開始那一局沒有）。 */
  function initGame(prev) {
    const entry = gamesArr.find(g => g && g.no === gameNo) || null;
    const deciding = games.us === toWin - 1 && games.opp === toWin - 1;
    if (!prev) {
      // 影片開始的那一局：firstServer／firstReceiver＝影片第一球的發球者／接發者
      const fallbackTeam = 'Us';
      const server = validPerson(entry?.firstServer, disc) ? person(entry.firstServer) : { team: fallbackTeam, player: playersOf(fallbackTeam, disc)[0] };
      let receiver;
      if (!isDoubles(disc)) receiver = singlesReceiver(server, disc);
      else receiver = validPerson(entry?.firstReceiver, disc) && entry.firstReceiver.team !== server.team ? person(entry.firstReceiver) : { team: other(server.team), player: playersOf(other(server.team), disc)[0] };
      const n = pts.us + pts.opp;
      // 這一局真正的先發隊伍：第 turnIndex(n) 輪由 server 的隊伍發，偶數輪是先發隊
      const firstTeam = turnIndex(n, sc) % 2 === 0 ? server.team : other(server.team);
      const switched = deciding && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt;   // 開始時已經過了換邊分數：視為已換過
      firstTeams[gameNo] = firstTeam;
      return { no: gameNo, firstTeam, firstReceiver: receiver, server, receiver, deciding, switched, ruleTeamOk: true };
    }
    // 第 2 局以後：先發隊伍＝上一局先接發的一方（先發方每局交替）
    const firstTeam = other(prev.firstTeam);
    let server;
    const ruleTeamOk = !entry || !entry.firstServer || entry.firstServer.team === firstTeam;
    if (entry && validPerson(entry.firstServer, disc) && entry.firstServer.team === firstTeam) server = person(entry.firstServer);
    else if (prev.firstReceiver && prev.firstReceiver.team === firstTeam) server = person(prev.firstReceiver);
    else server = { team: firstTeam, player: playersOf(firstTeam, disc)[0] };
    // 先接發者不由使用者選：上一局結束時的順序環裡，發球給這位先發者的人
    const receiver = isDoubles(disc) ? predecessor(prev, server, disc) : singlesReceiver(server, disc);
    firstTeams[gameNo] = firstTeam;
    return { no: gameNo, firstTeam, firstReceiver: receiver, server, receiver, deciding, switched: false, ruleTeamOk };
  }

  if (!edited) gs = initGame(null);
  const out = [];
  const rallies = Array.isArray(match?.rallies) ? match.rallies : [];
  for (let i = 0; i < rallies.length; i++) {
    const r = rallies[i] || {};
    const kind = r.kind === 'let' || r.kind === 'penalty' ? r.kind : 'point';
    const winner = TEAMS.includes(r.winner) ? r.winner : null;
    const counts = kind !== 'let' && !!winner;
    const scoreBefore = { ...pts }, gamesBefore = { ...games };
    const base = {
      index: i, game: gameNo, kind, scoreBefore, gamesBefore, scoreAfter: { ...pts }, gamesAfter: { ...games },
      isDeuce: false, isKeyPoint: false, gamePointFor: null, matchPointFor: null, endsSwitchedAfter: false, gameOver: false,
      matchOver, afterMatch: matchOver, scoreKnown: !edited, counts: counts && !matchOver && !edited, overridden: false, deciding: !!gs?.deciding,
      expedite: expediteOn,
    };
    if (matchOver) { out.push({ ...base, serveTeam: null, server: null, receiver: null, serveNo: null, counts: false }); continue; }
    if (r.expediteStart === true) expediteOn = true;
    base.expedite = expediteOn;

    // 這一球的發球者：override 優先，之後從它接著推（5.3 第 4 點）
    let server = gs ? gs.server : null, receiver = gs ? gs.receiver : null;
    const ov = r.override;
    if (ov && validPerson(ov.server, disc)) {
      server = person(ov.server);
      if (!isDoubles(disc)) receiver = singlesReceiver(server, disc);
      else if (validPerson(ov.receiver, disc) && ov.receiver.team !== server.team) receiver = person(ov.receiver);
      else receiver = receiver && receiver.team !== server.team ? receiver : { team: other(server.team), player: playersOf(other(server.team), disc)[0] };
      base.overridden = true;
      if (gs) {
        gs.server = server; gs.receiver = receiver;
        // 這一局真正的先發隊伍也跟著改（和影片中途開始一樣由總分推）：否則下一局的先發方會錯（第 1 輪審查第 4 項）
        const n0 = pts.us + pts.opp;
        if (!expediteOn) gs.firstTeam = turnIndex(n0, sc) % 2 === 0 ? server.team : other(server.team);
        firstTeams[gs.no] = gs.firstTeam;
        if (n0 === 0) gs.firstReceiver = person(receiver);
      }
    }

    if (edited) {
      // 精華剪輯：比分未知；發球者只看 override（單打也留空）
      out.push({ ...base, serveTeam: server?.team ?? null, server: base.overridden ? server : null, receiver: base.overridden ? receiver : null, serveNo: null, counts: false });
      continue;
    }

    const n = pts.us + pts.opp;
    const P = sc.points;
    const e = {
      ...base,
      serveTeam: server.team, server: person(server), receiver: person(receiver),
      serveNo: serveNoAt(n, sc, expediteOn),
      isDeuce: pts.us >= P - 1 && pts.opp >= P - 1,
      isKeyPoint: Math.max(pts.us, pts.opp) >= sc.keyPointFrom,
    };
    for (const k of ['us', 'opp']) {
      const a = pts[k] + 1, b = pts[k === 'us' ? 'opp' : 'us'];
      if (gameWon(a, b, sc)) { e.gamePointFor = teamOfKey(k); if (games[k] + 1 >= toWin) e.matchPointFor = teamOfKey(k); }
    }
    if (e.counts) {
      const wk = key(winner);
      pts[wk]++;
      e.scoreAfter = { ...pts };
      if (gameWon(pts[wk], pts[wk === 'us' ? 'opp' : 'us'], sc)) {
        e.gameOver = true;
        games[wk]++;
        e.gamesAfter = { ...games };
        if (games[wk] >= toWin) { matchOver = true; e.matchOver = true; }
        else {
          const prev = gs;
          gameNo++;
          pts.us = 0; pts.opp = 0;
          gs = initGame(prev);
        }
      } else {
        // 換發：平分前每 serveEvery 球、平分後與輪換發球法每球
        if (expediteOn || turnIndex(n + 1, sc) !== turnIndex(n, sc)) {
          const nx = rotate(gs, disc);
          gs.server = nx.server; gs.receiver = nx.receiver;
        }
        // 決勝局：第一次有一方到 decidingSwitchAt 分時，先照換發算出下一球，再把接發者換成他的搭檔（只做一次）
        if (gs.deciding && !gs.switched && Math.max(pts.us, pts.opp) >= sc.decidingSwitchAt) {
          gs.receiver = partner(gs.receiver, disc);
          gs.switched = true;
          e.endsSwitchedAfter = true;
        }
      }
    }
    out.push(e);
  }
  // 不在 JSON 裡（不可列舉），前綴比較不受影響
  Object.defineProperty(out, 'firstTeams', { value: firstTeams, enumerable: false });
  return out;
}

/** 第 g 局的先發隊伍：時間線有走到的局用實際值；之後的局從最後一局往後交替推。沒有資料回傳 null。 */
export function firstTeamOfGame(tl, g) {
  const ft = tl.firstTeams || {};
  if (ft[g]) return ft[g];
  const known = Object.keys(ft).map(Number).filter(k => k < g).sort((a, b) => b - a)[0];
  if (known == null) return null;
  return (g - known) % 2 === 0 ? ft[known] : other(ft[known]);
}

/** 回合總表的 Set_Score：回合開始前的「局_我方-對方」，如 2_9-10；精華剪輯寫 局_?-?。 */
export const setScoreStr = (e) => (e.scoreKnown ? `${e.game}_${e.scoreBefore.us}-${e.scoreBefore.opp}` : `${e.game}_?-?`);
export const scoreAfterStr = (e) => (e.scoreKnown ? `${e.game}_${e.scoreAfter.us}-${e.scoreAfter.opp}` : `${e.game}_?-?`);
export const personCode = (p) => (p ? `${p.team}_${p.player}` : '');

/** 各局的比分（只算到目前記的回合）：[{ game, us, opp, done }]。精華剪輯回傳 []。 */
export function gameScores(match, tl = scoreTimeline(match)) {
  if (isEdited(match)) return [];
  const st = startOf(match);
  const out = [];
  const byGame = new Map();
  for (const e of tl) {
    if (e.afterMatch) continue;
    byGame.set(e.game, { game: e.game, us: e.scoreAfter.us, opp: e.scoreAfter.opp, done: e.gameOver });
  }
  if (!byGame.size) byGame.set(st.game, { game: st.game, us: st.points.us, opp: st.points.opp, done: false });
  for (const v of [...byGame.values()].sort((a, b) => a.game - b.game)) out.push(v);
  return out;
}

/** 目前（下一個回合開始前）的狀態：{ game, score, games, server, receiver, serveNo, matchOver, ... }，給比分列用。 */
export function currentState(match) {
  const tl = scoreTimeline({ ...match, rallies: [...(match.rallies || []), { kind: 'point', winner: null }] });
  return tl[tl.length - 1];
}

/**
 * 輪換發球法開始時的預設發球者（規格 5.5；第 2 輪審查第 4 項）：比賽中斷時球不在比賽中的情況，
 * 規則是由上一球的接發者發球（球還在比賽中則由原發球者重發，介面請使用者自己選）。
 * 這一局還沒有打過任何一球時，用照比分推的下一位發球者。回傳 { team, player } 或 null。
 */
export function expediteDefaultServer(match) {
  const tl = scoreTimeline(match);
  const cs = currentState(match);
  for (let i = tl.length - 1; i >= 0; i--) {
    const e = tl[i];
    if (e.afterMatch || !e.receiver) continue;
    if (e.game !== cs.game) break;
    return { ...e.receiver };
  }
  return cs.server ? { ...cs.server } : null;
}

/**
 * 這一回合某隊在畫面的哪一邊（5.6）。meta.usEndAtStart：影片開始時我方在 'left'／'right'。
 * 之前每結束一局換一次邊，決勝局到換邊分數再換一次。沒有設定時回傳 null。
 */
export function endOf(match, team, rallyIndex, tl = scoreTimeline(match)) {
  const s = match?.meta?.usEndAtStart;
  if (s !== 'left' && s !== 'right') return null;
  let flips = 0;
  for (let i = 0; i < Math.min(rallyIndex, tl.length); i++) if (tl[i].gameOver || tl[i].endsSwitchedAfter) flips++;
  const usSide = flips % 2 === 0 ? s : (s === 'left' ? 'right' : 'left');
  return team === 'Us' ? usSide : (usSide === 'left' ? 'right' : 'left');
}

/**
 * 自我檢查（5.8）：回傳 [{ index（回合索引，-1＝整場）, code, msg }]。
 *   unfinished：中間有沒記完的回合；afterMatch：比賽結束後還有回合；firstServer：games 裡的先發方和規則不符；
 *   doubleTurn：雙打 override 讓同一隊連發兩輪；letWinner：重發回合卻有得分方；expediteCheck：輪換發球法下發球方得分而拍數 ≥ 26；
 *   scoring：計分設定不合法。
 */
export function timelineIssues(match) {
  const out = [];
  const sc = scoringOf(match);
  for (const m of scoringErrors(sc)) out.push({ index: -1, code: 'scoring', msg: m });
  const tl = scoreTimeline(match);
  const rallies = match.rallies || [];
  rallies.forEach((r, i) => {
    const e = tl[i];
    const kind = r.kind || 'point';
    if (kind !== 'let' && !TEAMS.includes(r.winner) && i < rallies.length - 1) out.push({ index: i, code: 'unfinished', msg: `第 ${i + 1} 回合沒有填得分方，後面的比分與發球可能不對` });
    if (e.afterMatch) out.push({ index: i, code: 'afterMatch', msg: `第 ${i + 1} 回合在比賽結束之後` });
    if (kind === 'let' && r.winner != null) out.push({ index: i, code: 'letWinner', msg: `第 ${i + 1} 回合是重發，卻填了得分方` });
    if (e.expedite && kind === 'point' && r.winner && e.serveTeam === r.winner) {
      const n = Array.isArray(r.shots) && r.shots.length ? r.shots.length : r.totalShots;
      if (Number.isFinite(n) && n >= DEFAULTS.expediteCheckShots) out.push({ index: i, code: 'expediteCheck', msg: `第 ${i + 1} 回合：輪換發球法下發球方得分但已經 ${n} 拍，請確認接發方是否回擊滿 13 板` });
    }
  });
  // 先發方：第 2 局以後的 games 項目的隊伍要是上一局先接發的一方。期待值用時間線實際推出的（第 1 球 override 改過的也算；第 2 輪審查第 1 項）
  if (!isEdited(match)) {
    const st = startOf(match);
    for (const g of (match.games || []).filter(g => g && g.no > st.game).sort((a, b) => a.no - b.no)) {
      const want = firstTeamOfGame(tl, g.no);
      if (want && g.firstServer && g.firstServer.team !== want) out.push({ index: -1, code: 'firstServer', msg: `第 ${g.no} 局的先發方應該是${want === 'Us' ? '我方' : '對方'}（上一局先接發的一方）` });
    }
  }
  // 雙打：override 讓同一隊連發兩輪
  if (isDoubles(match?.meta?.discipline)) {
    let prevTeam = null, prevTurn = null, prevGame = null;
    tl.forEach((e, i) => {
      if (!e.server || e.afterMatch || e.kind === 'let') return;
      const turn = `${e.game}:${turnIndex(e.scoreBefore.us + e.scoreBefore.opp, sc)}`;
      if (e.overridden && prevTurn != null && prevGame === e.game && turn !== prevTurn && prevTeam === e.server.team && !e.expedite)
        out.push({ index: i, code: 'doubleTurn', msg: `第 ${i + 1} 回合手動指定的發球者讓${e.server.team === 'Us' ? '我方' : '對方'}連發兩輪` });
      if (turn !== prevTurn) { prevTeam = e.server.team; prevTurn = turn; prevGame = e.game; }
    });
  }
  return out;
}

export { same as samePerson };
