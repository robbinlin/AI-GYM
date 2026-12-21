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
 * 還在進行中（沒有結束、也打得出來）的一局比分：較高的一方還沒到局分；或到了局分以後兩邊只差 1 分而且還沒到封頂。
 * 例如 21 分制：14-13、20-20、25-24 可以；22-5（局早就結束了）、21-19、30-29 不行。
 */
export function isOngoingScore(us, opp, scoring) {
  if (!Number.isInteger(us) || !Number.isInteger(opp) || us < 0 || opp < 0) return false;
  const a = Math.max(us, opp), b = Math.min(us, opp);
  return a < scoring.points || (a - b <= 1 && a < scoring.cap);
}

/**
 * 影片開始時的比分（meta.startScore）：{ game（第幾局）, games:{ us, opp }（之前各贏了幾局）, points:{ us, opp }（這一局的分數）}。
 * 沒有設定時是第 1 局 0-0。回傳 { game, games:{Us,Opp}, points:{Us,Opp}, isDefault }。
 */
export function startScoreOf(match) {
  const s = match?.meta?.startScore;
  if (!s) return { game: 1, games: { Us: 0, Opp: 0 }, points: { Us: 0, Opp: 0 }, isDefault: true };
  const game = Number.isInteger(s.game) && s.game >= 1 ? s.game : 1;
  const games = { Us: s.games?.us | 0, Opp: s.games?.opp | 0 }, points = { Us: s.points?.us | 0, Opp: s.points?.opp | 0 };
  return { game, games, points, isDefault: game === 1 && !points.Us && !points.Opp && !games.Us && !games.Opp };
}
/**
 * 檢查影片開始時的比分（validateMatch 與設定畫面用）。回傳錯誤清單（空＝可以）。
 * 規則：局數 1–3；之前贏的局數各 0–1、合計＝局數−1；這一局的分數要是「還在進行中」的比分（isOngoingScore）。
 */
export function startScoreErrors(s, scoring) {
  const errs = [];
  if (!s || typeof s !== 'object') return ['影片開始時的比分不是物件'];
  const g = s.game, gu = s.games?.us ?? 0, go = s.games?.opp ?? 0, pu = s.points?.us ?? 0, po = s.points?.opp ?? 0;
  if (!Number.isInteger(g) || g < 1 || g > 2 * GAMES_TO_WIN - 1) errs.push(`影片開始時的局數只能是 1–${2 * GAMES_TO_WIN - 1}：${g}`);
  if (![gu, go].every(v => Number.isInteger(v) && v >= 0 && v < GAMES_TO_WIN)) errs.push(`影片開始前各隊贏的局數只能是 0–${GAMES_TO_WIN - 1}`);
  else if (Number.isInteger(g) && gu + go !== g - 1) errs.push(`影片開始前贏的局數（${gu}-${go}）和第 ${g} 局對不上`);
  if (!Number.isInteger(pu) || !Number.isInteger(po) || pu < 0 || po < 0) errs.push('影片開始時的分數要是 0 以上的整數');
  else if (!isOngoingScore(pu, po, scoring)) errs.push(`影片開始時的分數 ${pu}-${po} 不是一局進行中的比分（${scoring.points} 分制，最高 ${scoring.cap} 分）`);
  return errs;
}

/** 這場是不是精華剪輯（meta.edited）：回合之間不連續，比分與發球不能從前一回合推。 */
export const isEdited = (match) => match?.meta?.edited === true;

/** 一個回合在影片上的時刻（開始時間，沒有就用第一拍的時刻）；都沒有回傳 null。 */
export function rallyTime(r) {
  if (Number.isFinite(r?.tStart)) return r.tStart;
  const s = (r?.shots || []).find(x => Number.isFinite(x.t));
  return s ? s.t : null;
}
/** 回合結束的時刻（tEnd，沒有就用最後一拍、再沒有就用開始的時刻）；都沒有回傳 null。 */
function rallyEnd(r) {
  if (Number.isFinite(r?.tEnd)) return r.tEnd;
  const s = (r?.shots || []).filter(x => Number.isFinite(x.t)).at(-1);
  return s ? s.t : rallyTime(r);
}

/**
 * 換邊（meta.sideChanges）：[{ t（影片秒數）, nearTeam（之後靠近鏡頭的隊）, game（因為新的一局而換邊時＝那一局；第 3 局中場換邊為 null）}]，依時間排序。
 * 沒有設定時回傳空陣列。
 */
export function sideChangesOf(match) {
  const a = match?.meta?.sideChanges;
  return Array.isArray(a) ? a.filter(c => c && Number.isFinite(c.t)).slice().sort((x, y) => x.t - y.t) : [];
}
/**
 * 換邊的局數依時間重新編號（檢查畫面增刪換邊、scoreTimeline 讀紀錄都用這個）：依時間排序，「開新局」的換邊
 * （game 不是 null；undefined＝新加的、能開新局就開）依序是 startGame＋1、＋2…；超過第 3 局的那幾次改成中場換邊（null）。
 * game 為 null（第 3 局中場換邊）的維持 null。只改 game，其他欄位照抄。回傳新的陣列。
 */
export function renumberSideChanges(list, startGame = 1) {
  const maxGame = 2 * GAMES_TO_WIN - 1;
  let g = Number.isInteger(startGame) && startGame >= 1 ? startGame : 1;
  return (Array.isArray(list) ? list : []).filter(c => c && Number.isFinite(c.t)).slice().sort((a, b) => a.t - b.t).map(c => {
    if (c.game === null) return { ...c, game: null };
    if (g >= maxGame) return { ...c, game: null };
    g++;
    return { ...c, game: g };
  });
}
/** 時刻 t 靠近鏡頭的隊：initial（影片開始時）＋ 換邊清單（t 之前最後一次換邊）。changes：[{ t, nearTeam }]。 */
export function nearTeamAt(changes, t, initial = 'Us') {
  let n = initial === 'Opp' ? 'Opp' : 'Us';
  for (const c of changes || []) if (Number.isFinite(c?.t) && c.t <= t + 1e-9 && (c.nearTeam === 'Us' || c.nearTeam === 'Opp')) n = c.nearTeam;
  return n;
}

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
 * { index, id, game, scoreBefore:{us,opp}, scoreAfter:{us,opp}, gamesBefore:{us,opp}（各隊已經贏的局：影片開始前的＋打完的局）,
 *   serveTeam:'Us'|'Opp', server, serveSide:'右'|'左', receiver, receiverTeam（精華剪輯時沒看到的 server／serveSide／receiver 為 null）,
 *   isKeyPoint, gameOver（這一回合結束了這一局）, matchOver（這一回合結束時比賽已分勝負）,
 *   afterMatch（這一回合開始前比賽就已經分出勝負）, overridden, complete（winner 有值）,
 *   right:{Us,Opp}（回合開始時各隊站右區的人，除錯與介面用）, scoreKnown（比分可信；精華剪輯為 false）,
 *   forcedGame（這一回合因為換邊而開了新的一局，前一局沒有打到局分）}
 * 沒記完（winner 為 null）的回合不改變比分與發球。
 * 換邊（meta.sideChanges）裡有 game 的那一筆：之後第一個回合起是新的一局（比分歸零），即使前一局的比分沒有打到局分。
 *   局數依時間重新編號（renumberSideChanges：每一次開新局的換邊就是下一局，紀錄裡的局數重複或順序不對也一樣），
 *   沒打完的那一局不算任何一方贏（局數只算打到局分的局，所以換邊本身不會讓比賽結束），新的一局由比分領先的一方先發（平手或精華剪輯時沿用發球方）。
 *   回合的時刻：tStart，沒有就用第一拍、tEnd，再沒有就用上一回合結束的時刻；整場都沒有時間（沒有影片的手動紀錄）時換邊不會開新局。
 * 精華剪輯（meta.edited）：回合之間不連續，得分方不改變比分與發球權，每一回合的發球方只看 override（畫面上看到的），
 *   沒有就沿用上一回合的；比分一律標成未知（scoreKnown＝false），也沒有關鍵分。
 *   發球者、站位與接發者也只看 override：沒看到的是 null（不從比分推，因為比分不知道）；單打的發球者與接發者只有一個人，照填。
 */
export function scoreTimeline(match) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const sc = scoringOf(match);
  const out = [];
  // 影片不一定從第 1 局 0-0 開始（meta.startScore）：從那個局數、局分與比分接著推
  const s0 = startScoreOf(match);
  let game = s0.game, score = { ...s0.points }, games = { ...s0.games }, matchOver = false;
  let start = gameStart(match, game, null);
  let serveTeam = start.firstServer.team;
  // 每隊目前站在右發球區的是誰。開局安排是「第一球的發球者與接發者」：發球者依自己隊的分數奇偶站右或左區，
  // 接發者站同名的那一區（0-0 時兩人都在右區）
  let right;
  {
    const side = sideFor(score[serveTeam]), rt = other(serveTeam);
    const sv = start.firstServer.player, rc = start.firstReceiver.player;
    right = side === '右' ? { [serveTeam]: sv, [rt]: rc } : { [serveTeam]: dbl ? partnerOf(serveTeam, sv, disc) : sv, [rt]: dbl ? partnerOf(rt, rc, disc) : rc };
    // 下一局的預設安排用「開局時站右區的人」
    start = { firstServer: { team: serveTeam, player: right[serveTeam] }, firstReceiver: { team: rt, player: right[rt] }, fromGames: start.fromGames };
  }
  let pendingNewGame = null;   // 上一回合結束一局時，記下贏方，下一回合開新局
  const edited = isEdited(match);
  // 開新局的換邊：局數依時間重新編號（紀錄裡的局數重複或順序不對時也不會漏掉）
  const newGames = renumberSideChanges(sideChangesOf(match), s0.game).filter(c => Number.isInteger(c.game) && c.game > game);
  let ng = 0;
  let lastT = null;   // 上一回合結束的時刻（沒有時間的回合用）
  (match.rallies || []).forEach((r, index) => {
    // 換邊帶來的新局：這一回合在那次換邊之後
    let forced = null;
    const own = rallyTime(r) ?? rallyEnd(r);
    const rt0 = own ?? lastT;
    if (rt0 != null) while (ng < newGames.length && newGames[ng].t <= rt0 + 1e-9) { if (newGames[ng].game > game) forced = newGames[ng]; ng++; }
    { const e = rallyEnd(r); if (e != null) lastT = e; else if (own != null) lastT = own; }
    let forcedGame = false;
    if (pendingNewGame) {
      game = forced ? Math.max(game + 1, forced.game) : game + 1;
    } else if (forced && forced.game > game) {
      // 前一局沒有打到局分（片段、漏掉的回合、精華剪輯）：不算任何一方贏（局數只算打完的局，換邊本身不會讓比賽結束）；
      // 新的一局由比分領先的一方先發（平手或精華剪輯時沿用發球方）
      const lead = edited || score.Us === score.Opp ? null : score.Us > score.Opp ? 'Us' : 'Opp';
      pendingNewGame = lead || serveTeam;
      game = forced.game; forcedGame = true;
    }
    if (pendingNewGame) {
      score = { Us: 0, Opp: 0 };
      start = gameStart(match, game, pendingNewGame, start);
      serveTeam = start.firstServer.team;
      right = { [start.firstServer.team]: start.firstServer.player, [start.firstReceiver.team]: start.firstReceiver.player };
      pendingNewGame = null;
    }
    const afterMatch = matchOver;
    const o = r.override && (r.override.serveTeam || r.override.server || r.override.serveSide) ? r.override : null;
    if (o?.serveTeam) serveTeam = o.serveTeam;
    const rt = other(serveTeam);
    let serveSide, server, receiver;
    if (edited) {
      // 精華剪輯：比分不知道，站位、發球者、接發者都推不出來，只用看到的（override）；單打只有一個人可選
      serveSide = o?.serveSide || null;
      server = o?.server || (!dbl ? playersOf(serveTeam, disc)[0] : null);
      receiver = !dbl ? playersOf(rt, disc)[0] : null;
      if (dbl && server && serveSide) right[serveTeam] = serveSide === '右' ? server : partnerOf(serveTeam, server, disc);
    } else {
      serveSide = o?.serveSide || sideFor(score[serveTeam]);
      if (o?.server) {
        server = o.server;
        // 手動指定的發球者站到指定的那一邊，隊友站另一邊；之後從這裡接著推
        if (dbl) right[serveTeam] = serveSide === '右' ? server : partnerOf(serveTeam, server, disc);
      } else {
        server = !dbl ? right[serveTeam] : serveSide === '右' ? right[serveTeam] : partnerOf(serveTeam, right[serveTeam], disc);
      }
      // 接發球員：對方目前站在同名發球區的人（兩隊面對面，各自的右區互為對角）
      receiver = !dbl ? right[rt] : serveSide === '右' ? right[rt] : partnerOf(rt, right[rt], disc);
    }
    const scoreBefore = { us: score.Us, opp: score.Opp };
    const entry = {
      index, id: r.id, game, scoreBefore, gamesBefore: { us: games.Us, opp: games.Opp },
      serveTeam, server, serveSide, receiverTeam: rt, receiver,
      isKeyPoint: !edited && (score.Us >= sc.keyPointFrom || score.Opp >= sc.keyPointFrom),
      gameOver: false, matchOver, afterMatch, overridden: !!o, complete: r.winner === 'Us' || r.winner === 'Opp',
      right: { Us: right.Us, Opp: right.Opp }, scoreKnown: !edited, forcedGame,
    };
    const w = r.winner;
    if (!edited && (w === 'Us' || w === 'Opp')) {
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

/**
 * 這一場目前的狀態（介面比分列、下一回合要用）：下一回合的發球資訊、各局比分、勝局數（won：{ Us, Opp }，含影片開始前贏的局）。
 * opts.t：目前的影片時間（有影片時）。下一回合當成在這個時刻開始，所以已經過了的換邊會讓下一回合開新局；
 * 沒有給時當成接在最後一個回合之後（最後一個回合之後的換邊要等記了下一回合才會開新局）。
 */
export function matchState(match, opts = {}) {
  const tl = scoreTimeline(match);
  const nx = { id: '__next', winner: null, override: null, ...(Number.isFinite(opts.t) ? { tStart: opts.t } : {}) };
  const next = scoreTimeline({ ...match, rallies: [...(match.rallies || []), nx] }).at(-1);
  const games = gameScores(match, tl);
  return { timeline: tl, next, games, won: gamesWon(match, games) };
}

/** 各隊贏的局數：影片開始前已經贏的局（meta.startScore）＋影片裡打到局分結束的局。沒打完的局（換邊開了新局）不算。回傳 { Us, Opp }。 */
export function gamesWon(match, games = gameScores(match)) {
  const s0 = startScoreOf(match);
  return {
    Us: s0.games.Us + games.filter(g => g.complete && g.winner === 'Us').length,
    Opp: s0.games.Opp + games.filter(g => g.complete && g.winner === 'Opp').length,
  };
}

/** 各局比分：[{ game, us, opp, winner|null, complete }]；精華剪輯時多一個 known: false（比分未記錄）。 */
export function gameScores(match, tl = scoreTimeline(match)) {
  const res = [];
  for (const e of tl) {
    let g = res.find(x => x.game === e.game);
    if (!g) { g = { game: e.game, us: 0, opp: 0, winner: null, complete: false, ...(e.scoreKnown === false ? { known: false } : {}) }; res.push(g); }
    g.us = e.scoreAfter.us; g.opp = e.scoreAfter.opp;
    if (e.gameOver) { g.complete = true; g.winner = g.us > g.opp ? 'Us' : 'Opp'; }
  }
  return res;
}

/** 匯出字串：Set_Score（這一回合開始前）＝「局_我方-對方」；比分未知（精華剪輯）時是「局_?-?」。 */
export const setScoreStr = (e) => (e.scoreKnown === false ? `${e.game}_?-?` : `${e.game}_${e.scoreBefore.us}-${e.scoreBefore.opp}`);
export const scoreAfterStr = (e) => (e.scoreKnown === false ? `${e.game}_?-?` : `${e.game}_${e.scoreAfter.us}-${e.scoreAfter.opp}`);
/** 比分的顯示文字：「15-14」；比分未知（精華剪輯）時「比分未記錄」。 */
export const scoreText = (us, opp, known = true) => (known === false ? '比分未記錄' : `${us}-${opp}`);
/** Server_Info：「球員_左／右」；發球者或站位不知道（精華剪輯沒看到發球）時是空字串。 */
export const serverInfoStr = (e) => (e.server && e.serveSide ? `${e.server}_${e.serveSide}` : '');
/** 接發球員與站位（和發球者同名的那一區）；不知道時是空字串。 */
export const receiverInfoStr = (e) => (e.receiver && e.serveSide ? `${e.receiver}_${e.serveSide}` : '');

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
  const edited = isEdited(match);
  tl.forEach((e, i) => {
    const r = match.rallies[i];
    const tag = `${r.id || i + 1}`;
    const s = { Us: e.scoreBefore.us, Opp: e.scoreBefore.opp };
    if (s.Us > sc.cap || s.Opp > sc.cap) issues.push(`${tag}：比分超過封頂`);
    // 精華剪輯時沒看到的發球者／接發者是 null（不知道），不算錯
    if (!(edited && e.server == null) && !playersOf(e.serveTeam, disc).includes(e.server)) issues.push(`${tag}：發球者 ${e.server} 不屬於 ${e.serveTeam}`);
    if (!(edited && e.receiver == null) && !playersOf(e.receiverTeam, disc).includes(e.receiver)) issues.push(`${tag}：接發者 ${e.receiver} 不屬於 ${e.receiverTeam}`);
    if (!edited && !e.overridden && e.serveSide !== sideFor(s[e.serveTeam])) issues.push(`${tag}：站位和發球方分數的奇偶不符`);
    const prev = tl[i - 1];
    if (!edited && !e.overridden && prev && prev.game === e.game && prev.complete && match.rallies[i - 1].winner !== e.serveTeam) issues.push(`${tag}：發球方不是上一分的贏方`);
    if (e.afterMatch) issues.push(`${tag}：比賽已經結束後還有回合`);
    if (!e.complete && i !== tl.length - 1) issues.push(`${tag}：中間有沒記完的回合`);
    if (prev && prev.gameOver && (e.game !== prev.game + 1 || s.Us || s.Opp)) issues.push(`${tag}：局結束後沒有從 0-0 開新局`);
    if (prev && !prev.gameOver && !e.forcedGame && e.game !== prev.game) issues.push(`${tag}：局還沒結束就換局`);
    const a = Math.max(e.scoreAfter.us, e.scoreAfter.opp), b = Math.min(e.scoreAfter.us, e.scoreAfter.opp);
    if (e.complete && !e.gameOver && isGameWon(a, b, sc)) issues.push(`${tag}：已達局分卻沒結束這一局`);
  });
  return issues;
}
