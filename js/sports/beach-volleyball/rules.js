// 沙灘排球的計分、發球順序與換邊（docs/beach-volleyball/SPEC.md 5.2）。純函式，Node 可直接測。
// 比分、發球者、換邊都不存在紀錄裡，每次由回合序列重算。隊伍代號：'Us'（我方）、'Opp'（對方）。
// 規則數字（21 分、每 7 分換邊…）都是 match.meta.scoring 的可調設定，預設值是規劃者的理解，不在介面斷言現行正式規則。

export const DEFAULT_SCORING = Object.freeze({ setPoints: 21, finalSetPoints: 15, bestOf: 3, cap: null, switchEvery: 7, finalSwitchEvery: 5, ttoAt: 21 });
export const TEAMS = ['Us', 'Opp'];
export const other = (t) => (t === 'Us' ? 'Opp' : 'Us');
const key = (t) => (t === 'Us' ? 'us' : 'opp');
const FLIP = { left: 'right', right: 'left', near: 'far', far: 'near' };
export const flipSide = (s) => (s ? FLIP[s] ?? null : null);

export function scoringOf(match) {
  // 只有局分、局數、換邊這幾項：null／undefined 一律用預設值（驗證已經拒絕這種檔案，這裡是第二道保護）；cap、ttoAt 的 null 是「沒有」
  const s = { ...DEFAULT_SCORING };
  for (const [k, v] of Object.entries(match?.meta?.scoring || {})) if (v != null || k === 'cap' || k === 'ttoAt') s[k] = v;
  return s;
}
/** 第 setNo 局（從 1 起）是不是決勝局 */
export const isFinalSet = (sc, setNo) => setNo >= sc.bestOf;
/** 第 setNo 局的局分 */
export const targetOf = (sc, setNo) => (isFinalSet(sc, setNo) ? sc.finalSetPoints : sc.setPoints);
/** 這個比分這一局結束了嗎？回傳贏的隊或 null */
export function setWinner(sc, setNo, p) {
  const t = targetOf(sc, setNo);
  for (const team of TEAMS) {
    const a = p[key(team)], b = p[key(other(team))];
    if (sc.cap != null && a >= sc.cap && a > b) return team;
    if (a >= t && a - b >= 2) return team;
  }
  return null;
}
export const setsToWin = (sc) => Math.ceil(sc.bestOf / 2);

/** 球員所屬隊伍：我方 A、B；對方 1、2（也接受 meta 裡的自訂 id）。 */
export function teamOfPlayer(match, pid) {
  if (pid == null) return null;
  const us = match?.meta?.us?.players?.map(p => p.id) ?? ['A', 'B'];
  const opp = match?.meta?.opp?.players?.map(p => p.id) ?? ['1', '2'];
  if (us.includes(pid)) return 'Us';
  if (opp.includes(pid)) return 'Opp';
  return null;
}
function defaultOrder(match) {
  return {
    Us: (match?.meta?.us?.players ?? [{ id: 'A' }, { id: 'B' }]).map(p => p.id).slice(0, 2),
    Opp: (match?.meta?.opp?.players ?? [{ id: '1' }, { id: '2' }]).map(p => p.id).slice(0, 2),
  };
}

/**
 * 逐回合推算。回傳陣列（與 match.rallies 同順序），每一項：
 * { id, set, kind, scoreBefore, scoreAfter, setsBefore, setsAfter, serveTeam, server, serviceTurn, isSideout,
 *   switchAfter, ttoAfter, usSide, setPointFor, matchPointFor, setOver, matchOver, setWinner, scoreKnown, counted }
 * 回合依 match.rallies 的順序處理；rally.set 比目前的局大時開新的一局。
 */
export function scoreTimeline(match) {
  const sc = scoringOf(match);
  const meta = match?.meta ?? {};
  const edited = !!meta.edited;
  const start = meta.startScore ?? null;
  const out = [];
  let setNo = start?.set ?? 1;
  const sets = { us: start?.sets?.us ?? 0, opp: start?.sets?.opp ?? 0 };
  let points = { us: start?.points?.us ?? 0, opp: start?.points?.opp ?? 0 };
  let st = null; // 這一局的狀態
  let prevSetFirst = null, prevOrder = null;
  let usSide = meta.usSideAtStart ?? null;
  let matchOver = false;
  let started = false;
  let ttoDone = false;

  const setInfo = (n) => (match?.sets ?? []).find(s => s.no === n) ?? null;
  function beginSet(n, keepPoints) {
    const info = setInfo(n);
    const first = info?.serveTeam ?? (prevSetFirst ? other(prevSetFirst) : 'Us');
    const fallback = prevOrder ?? defaultOrder(match);
    const order = { Us: info?.serveOrder?.Us ?? fallback.Us, Opp: info?.serveOrder?.Opp ?? fallback.Opp }; // 只給一隊時，另一隊沿用
    st = { first, order, serveTeam: first, turns: { Us: 0, Opp: 0 }, server: null, turnNo: 0, over: false };
    st.server = order[first][0]; st.turns[first] = 1;
    prevSetFirst = first; prevOrder = order;
    if (!keepPoints) points = { us: 0, opp: 0 };
    ttoDone = false;
    if (info?.usSideAtStart) usSide = info.usSideAtStart;
  }

  for (const r of match?.rallies ?? []) {
    // 局數由比分推：上一局打完，下一個回合就是下一局（回合存的 set 只是紀錄，不同時 timelineIssues 會報）。
    // 只有「精華剪輯」（edited，比分未知）時才照回合存的 set 換局。
    if (!started) { setNo = edited ? (r.set ?? setNo) : setNo; beginSet(setNo, !!start); started = true; }
    else if (edited) {
      const want = r.set ?? setNo;
      if (want > setNo) { usSide = flipSide(usSide); setNo = want; beginSet(setNo, false); }
    } else if (st.over && !matchOver) { setNo++; beginSet(setNo, false); }
    // override：這一分的發球隊與發球者
    if (r.override?.serveTeam && TEAMS.includes(r.override.serveTeam)) {
      const t = r.override.serveTeam;
      if (t !== st.serveTeam) { st.serveTeam = t; st.turnNo++; }
      const srv = r.override.server ?? null;
      if (srv) { st.server = srv; const idx = st.order[t].indexOf(srv); if (idx >= 0) st.turns[t] = idx + 1; }
    }
    const scoring = r.kind !== 'replay' && (r.winner === 'Us' || r.winner === 'Opp');
    const ignored = scoring && matchOver; // 比賽結束後還記的分：不計入比分，也不計入統計
    const counted = scoring && !ignored;
    const before = { ...points };
    const setsBefore = { ...sets };
    const serveTeam = st.serveTeam;
    const server = edited ? (r.override?.server ?? null) : st.server;
    const serviceTurn = st.turnNo;
    // 局點／賽末點：這一分若由某隊拿下就結束這一局
    let setPointFor = null, matchPointFor = null;
    if (!edited && !st.over && !matchOver) {
      for (const t of TEAMS) {
        const p2 = { ...before }; p2[key(t)]++;
        if (setWinner(sc, setNo, p2) === t) { setPointFor = setPointFor ? 'both' : t; if (sets[key(t)] + 1 >= setsToWin(sc)) matchPointFor = matchPointFor ? 'both' : t; }
      }
    }
    let isSideout = false, switchAfter = false, ttoAfter = false, winnerOfSet = null;
    const sideDuring = usSide;
    if (counted) {
      const w = r.winner;
      points[key(w)]++;
      isSideout = w !== serveTeam;
      if (isSideout) {
        st.serveTeam = w; st.turnNo++;
        st.server = st.order[w][st.turns[w] % 2]; st.turns[w]++;
      }
      winnerOfSet = edited ? null : setWinner(sc, setNo, points);
      const total = points.us + points.opp;
      if (winnerOfSet) {
        st.over = true; sets[key(winnerOfSet)]++;
        if (sets[key(winnerOfSet)] >= setsToWin(sc)) matchOver = true;
        usSide = flipSide(usSide); // 每局結束後換邊（下一局可在 sets[].usSideAtStart 改）
      } else if (!edited) {
        const every = isFinalSet(sc, setNo) ? sc.finalSwitchEvery : sc.switchEvery;
        if (every && total % every === 0) { switchAfter = true; usSide = flipSide(usSide); }
        if (sc.ttoAt != null && !isFinalSet(sc, setNo) && !ttoDone && total === sc.ttoAt) { ttoAfter = true; ttoDone = true; }
      }
    }
    out.push({
      id: r.id, set: setNo, storedSet: r.set ?? null, kind: r.kind ?? 'point', counted, ignored,
      scoreBefore: before, scoreAfter: { ...points }, setsBefore, setsAfter: { ...sets },
      serveTeam, server, serviceTurn, isSideout, switchAfter, ttoAfter, usSide: sideDuring, order: { Us: [...st.order.Us], Opp: [...st.order.Opp] },
      setPointFor, matchPointFor, setOver: !!winnerOfSet, setWinner: winnerOfSet, matchOver, scoreKnown: !edited,
    });
  }
  return out;
}

/** 目前（最後一個回合之後）的狀態：下一分的發球隊、發球者、比分、哪一邊、再幾分換邊。 */
export function currentState(match) {
  const tl = scoreTimeline(match);
  const sc = scoringOf(match);
  if (!tl.length) {
    const info = (match?.sets ?? []).find(s => s.no === (match?.meta?.startScore?.set ?? 1));
    const first = info?.serveTeam ?? 'Us';
    const d0 = defaultOrder(match);
    const order = { Us: info?.serveOrder?.Us ?? d0.Us, Opp: info?.serveOrder?.Opp ?? d0.Opp };
    const p = match?.meta?.startScore?.points ?? { us: 0, opp: 0 };
    const setNo = match?.meta?.startScore?.set ?? 1;
    const every = isFinalSet(sc, setNo) ? sc.finalSwitchEvery : sc.switchEvery;
    const total = (p.us ?? 0) + (p.opp ?? 0);
    return { set: setNo, points: { us: p.us ?? 0, opp: p.opp ?? 0 }, sets: { us: 0, opp: 0, ...(match?.meta?.startScore?.sets ?? {}) }, serveTeam: first, server: order[first][0], order, usSide: info?.usSideAtStart ?? match?.meta?.usSideAtStart ?? null, toSwitch: every - (total % every), matchOver: false, setOver: false, scoreKnown: !match?.meta?.edited, ralliesInSet: 0 };
  }
  // 再加一個假的回合就能讀到「下一分」的發球隊與發球者
  const last = tl[tl.length - 1];
  const probe = scoreTimeline({ ...match, rallies: [...match.rallies, { id: '__probe', set: last.setOver ? last.set + 1 : last.set, kind: 'replay', winner: null }] });
  const nx = probe[probe.length - 1];
  const setNo = nx.set;
  const every = isFinalSet(sc, setNo) ? sc.finalSwitchEvery : sc.switchEvery;
  const total = nx.scoreBefore.us + nx.scoreBefore.opp;
  return { set: setNo, points: nx.scoreBefore, sets: nx.setsBefore, serveTeam: nx.serveTeam, server: nx.server, order: nx.order, usSide: nx.usSide, toSwitch: every - (total % every), matchOver: last.matchOver, setOver: last.setOver, setPointFor: nx.setPointFor, matchPointFor: nx.matchPointFor, scoreKnown: nx.scoreKnown, ralliesInSet: tl.filter(d => d.set === setNo).length, lastSet: last.set, lastScore: last.scoreAfter };
}

/** 紀錄裡可能的問題（不擋操作，只提示）。回傳 [{ id, msg }] */
export function timelineIssues(match, tl = scoreTimeline(match)) {
  const issues = [];
  const rallies = match?.rallies ?? [];
  rallies.forEach((r, i) => {
    const d = tl[i];
    if (r.kind !== 'replay' && !r.winner && i < rallies.length - 1) issues.push({ id: r.id, msg: '這個回合還沒記得分方，後面卻已經有回合。' });
    if (d.ignored) issues.push({ id: r.id, msg: '比賽已經結束，這一分不計入比分與統計。' });
    if (d.scoreKnown && d.storedSet != null && d.storedSet !== d.set) issues.push({ id: r.id, msg: `這個回合記在第 ${d.storedSet} 局，依比分算是第 ${d.set} 局（前面的回合改過，或上一局沒打完／已經結束）。` });
    if (d.counted && r.winner) {
      const recvTeam = other(d.serveTeam);
      if (r.receiver && teamOfPlayer(match, r.receiver) !== recvTeam) issues.push({ id: r.id, msg: '接發球的人不是接發球隊的球員。' });
      const at = r.attacker ? teamOfPlayer(match, r.attacker) : null;
      if (r.endType === '攻擊得分' && at && at !== r.winner) issues.push({ id: r.id, msg: '「攻擊得分」的進攻者是失分的一方。' });
      if ((r.endType === '攻擊失誤' || r.endType === '攔網得分') && at && at === r.winner) issues.push({ id: r.id, msg: `「${r.endType}」的進攻者應該是失分的一方。` });
      if (r.endType === '發球得分' && r.winner !== d.serveTeam) issues.push({ id: r.id, msg: '「發球得分」但得分的不是發球隊。' });
      if (r.endType === '發球失誤' && r.winner === d.serveTeam) issues.push({ id: r.id, msg: '「發球失誤」但得分的是發球隊。' });
    }
  });
  return issues;
}
