// 匹克球規則引擎的檢查（手算序列＋隨機比賽的性質），給 pickleball.test.mjs 與 pickleball-mutation.test.mjs 共用。
// 手算序列的預期值是照規格 4.4–4.6 一步一步手推後直接寫死的，不是用程式算出來再比對自己。
// 每個檢查函式收一個 scoreTimeline（正常版或故意改壞的版本），回傳「不符合的地方」的文字陣列（空陣列＝通過）。
import { createMatch } from '../../js/sports/pickleball/model.js';
import { rng } from '../../js/sports/shared/rng.js';
import { parseCall, gameWinner } from '../../js/sports/pickleball/rules.js';

const W = (s) => [...s].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));
const code = (team, p) => `${team === 'Us' ? 'U' : 'O'}${p}`;

// 欄位：報分、發球者、第幾發球員、發球區（R／L）、接發者、這一分之後換發球權
const SIDEOUT_DBL = {
  seq: 'UUOOUOUUOOOUOOUOOUUO',
  rows: [
    ['0-0-2', 'UA', 2, 'R', 'O1', 0], ['1-0-2', 'UA', 2, 'L', 'O2', 0], ['2-0-2', 'UA', 2, 'R', 'O1', 1], ['0-2-1', 'O1', 1, 'R', 'UA', 0],
    ['1-2-1', 'O1', 1, 'L', 'UB', 0], ['1-2-2', 'O2', 2, 'R', 'UA', 0], ['2-2-2', 'O2', 2, 'L', 'UB', 1], ['2-2-1', 'UA', 1, 'R', 'O1', 0],
    ['3-2-1', 'UA', 1, 'L', 'O2', 0], ['3-2-2', 'UB', 2, 'R', 'O1', 1], ['2-3-1', 'O1', 1, 'R', 'UB', 0], ['3-3-1', 'O1', 1, 'L', 'UA', 0],
    ['3-3-2', 'O2', 2, 'R', 'UB', 0], ['4-3-2', 'O2', 2, 'L', 'UA', 0], ['5-3-2', 'O2', 2, 'R', 'UB', 1], ['3-5-1', 'UB', 1, 'R', 'O2', 0],
    ['3-5-2', 'UA', 2, 'L', 'O1', 1], ['5-3-1', 'O2', 1, 'R', 'UB', 0], ['5-3-2', 'O1', 2, 'L', 'UA', 1], ['3-5-1', 'UB', 1, 'R', 'O2', 0],
  ],
  // 四人位置（我方右、我方左、對方右、對方左），抽幾個回合手推
  positions: { 0: 'AB12', 1: 'BA12', 4: 'AB21', 8: 'BA12', 13: 'BA12', 14: 'BA21' },
};
const SIDEOUT_SGL = {
  seq: 'UUOUOOUOOUUU',
  rows: [['0-0', 'UA', null, 'R', 'O1', 0], ['1-0', 'UA', null, 'L', 'O1', 0], ['2-0', 'UA', null, 'R', 'O1', 1], ['0-2', 'O1', null, 'R', 'UA', 1],
    ['2-0', 'UA', null, 'R', 'O1', 1], ['0-2', 'O1', null, 'R', 'UA', 0], ['1-2', 'O1', null, 'L', 'UA', 1], ['2-1', 'UA', null, 'R', 'O1', 1],
    ['1-2', 'O1', null, 'L', 'UA', 0], ['2-2', 'O1', null, 'R', 'UA', 1], ['2-2', 'UA', null, 'R', 'O1', 0], ['3-2', 'UA', null, 'L', 'O1', 0]],
};
const RALLY_FIXED = {
  seq: 'UUOOUOUOOUUO',
  rows: [['0-0', 'UA', null, 'R', 'O1', 0], ['1-0', 'UB', null, 'L', 'O2', 0], ['2-0', 'UA', null, 'R', 'O1', 1], ['1-2', 'O2', null, 'L', 'UB', 0],
    ['2-2', 'O1', null, 'R', 'UA', 1], ['3-2', 'UB', null, 'L', 'O2', 1], ['3-3', 'O2', null, 'L', 'UB', 1], ['4-3', 'UA', null, 'R', 'O1', 1],
    ['4-4', 'O1', null, 'R', 'UA', 0], ['5-4', 'O2', null, 'L', 'UB', 1], ['5-5', 'UB', null, 'L', 'O2', 0], ['6-5', 'UA', null, 'R', 'O1', 1]],
};
const RALLY_SWAP = {
  seq: 'UUOOUOUOOUUO',
  rows: [['0-0', 'UA', null, 'R', 'O1', 0], ['1-0', 'UA', null, 'L', 'O2', 0], ['2-0', 'UA', null, 'R', 'O1', 1], ['1-2', 'O2', null, 'L', 'UB', 0],
    ['2-2', 'O2', null, 'R', 'UA', 1], ['3-2', 'UB', null, 'L', 'O1', 1], ['3-3', 'O1', null, 'L', 'UB', 1], ['4-3', 'UA', null, 'R', 'O2', 1],
    ['4-4', 'O2', null, 'R', 'UA', 0], ['5-4', 'O2', null, 'L', 'UB', 1], ['5-5', 'UB', null, 'L', 'O2', 0], ['6-5', 'UB', null, 'R', 'O1', 1]],
};
// 凍結（rallyFreezeAt = 9）：影片從 8-9（對方發球）開始
const RALLY_FREEZE = {
  seq: 'UOUUOOUOOUOO',
  rows: [['8-9', 'O1', null, 'R', 'UA', 1], ['9-8', 'UB', null, 'L', 'O2', 1], ['9-9', 'O2', null, 'L', 'UB', 1], ['9-9', 'UB', null, 'L', 'O2', 0],
    ['10-9', 'UA', null, 'R', 'O1', 1], ['9-10', 'O2', null, 'L', 'UB', 0], ['10-10', 'O1', null, 'R', 'UA', 1], ['10-10', 'UA', null, 'R', 'O1', 1],
    ['10-10', 'O1', null, 'R', 'UA', 0], ['11-10', 'O2', null, 'L', 'UB', 1], ['10-11', 'UA', null, 'R', 'O1', 1], ['11-10', 'O2', null, 'L', 'UB', 0]],
  pointScored: [0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1],
};

/** 手算序列的比賽（給測試用 createMatch 建；engine 只用來算時間線）。 */
export const HAND = {
  sideoutDoubles: () => createMatch({ discipline: 'XD', rallies: W(SIDEOUT_DBL.seq) }),
  sideoutSingles: () => createMatch({ discipline: 'MS', rallies: W(SIDEOUT_SGL.seq) }),
  rallyFixed: () => createMatch({ discipline: 'MD', scoring: { mode: 'rally', points: 11 }, rallies: W(RALLY_FIXED.seq) }),
  rallySwap: () => createMatch({ discipline: 'MD', scoring: { mode: 'rally', points: 11, rallyPlayersSwap: true }, rallies: W(RALLY_SWAP.seq) }),
  rallyFreeze: () => createMatch({ discipline: 'MD', scoring: { mode: 'rally', points: 11, rallyFreezeAt: 9 }, startState: { game: 1, games: { us: 0, opp: 0 }, points: { us: 9, opp: 8 }, serveTeam: 'Opp' }, rallies: W(RALLY_FREEZE.seq) }),
  finalGame: () => createMatch({ discipline: 'XD', startState: { game: 3, games: { us: 1, opp: 1 }, points: { us: 5, opp: 4 }, serveTeam: 'Us', server: 'A', serverNo: 1 }, rallies: W('UOOOO') }),
};

function rowsCheck(tl, spec, name) {
  const errs = [];
  spec.rows.forEach((row, i) => {
    const e = tl[i];
    if (!e) { errs.push(`${name} 第 ${i + 1} 回合不存在`); return; }
    const got = [e.callBefore, code(e.serveTeam, e.server), e.serverNo, e.serveCourt === 'right' ? 'R' : e.serveCourt === 'left' ? 'L' : null, code(e.receiverTeam, e.receiver), e.sideOutAfter ? 1 : 0];
    if (JSON.stringify(got) !== JSON.stringify(row)) errs.push(`${name} 第 ${i + 1} 回合：預期 ${JSON.stringify(row)}，得到 ${JSON.stringify(got)}`);
  });
  for (const [k, p] of Object.entries(spec.positions || {})) {
    const e = tl[k], got = e && e.positions ? `${e.positions.Us.right}${e.positions.Us.left}${e.positions.Opp.right}${e.positions.Opp.left}` : null;
    if (got !== p) errs.push(`${name} 第 ${+k + 1} 回合的位置：預期 ${p}，得到 ${got}`);
  }
  if (spec.pointScored) spec.pointScored.forEach((v, i) => { if (tl[i]?.pointScored !== v) errs.push(`${name} 第 ${i + 1} 回合 Point_Scored：預期 ${v}，得到 ${tl[i]?.pointScored}`); });
  return errs;
}

/** 手算序列全部檢查。 */
export function handChecks(scoreTimeline) {
  const errs = [];
  errs.push(...rowsCheck(scoreTimeline(HAND.sideoutDoubles()), SIDEOUT_DBL, '發球方得分制雙打'));
  errs.push(...rowsCheck(scoreTimeline(HAND.sideoutSingles()), SIDEOUT_SGL, '發球方得分制單打'));
  errs.push(...rowsCheck(scoreTimeline(HAND.rallyFixed()), RALLY_FIXED, '每球得分制（不互換）'));
  errs.push(...rowsCheck(scoreTimeline(HAND.rallySwap()), RALLY_SWAP, '每球得分制（互換）'));
  const fz = scoreTimeline(HAND.rallyFreeze());
  errs.push(...rowsCheck(fz, RALLY_FREEZE, '每球得分制（凍結 9 分）'));
  if (!fz[11]?.gameOver || fz[11].scoreAfter.opp !== 12 || fz[11].scoreAfter.us !== 10) errs.push('凍結序列第 12 回合應該以 10-12 結束這一局');
  const fg = scoreTimeline(HAND.finalGame());
  const calls = fg.map(e => e.callBefore).join(' ');
  if (calls !== '5-4-1 6-4-1 6-4-2 4-6-1 5-6-1') errs.push(`決勝局報分：得到 ${calls}`);
  const ch = fg.map(e => (e.endChangeAfter ? 1 : 0)).join('');
  if (ch !== '10000') errs.push(`決勝局換邊（6 分）：預期 10000，得到 ${ch}`);
  if (!fg.every(e => e.isFinalGame)) errs.push('第 3 局（局數 1-1）應該是決勝局');
  // 非決勝局到 6 分不換邊
  const g1 = scoreTimeline(createMatch({ discipline: 'XD', rallies: W('UUUUUU') }));
  if (g1.some(e => e.endChangeAfter)) errs.push('第 1 局到 6 分不應該換邊');
  // 一局打完換邊、局數與下一局的發球方
  const full = scoreTimeline(createMatch({ discipline: 'MS', rallies: W('UUUUUUUUUUU' + 'O' + 'OOOOOOOOOOO') }));
  if (!full[10]?.gameOver || !full[10].endChangeAfter || full[11]?.game !== 2) errs.push('單打 11-0 應該結束第 1 局並換邊');
  if (full[11]?.serveTeam !== 'Opp' || full[11]?.callBefore !== '0-0') errs.push(`第 2 局應該由對方先發（0-0），得到 ${full[11]?.serveTeam} ${full[11]?.callBefore}`);
  // 雙打每局第一分一定是 0-0-2
  const dg = scoreTimeline(createMatch({ discipline: 'XD', bestOf: 3, rallies: W('UUUUUUUUUUU' + 'UU') }));
  if (dg[11]?.callBefore !== '0-0-2' || dg[11]?.serveTeam !== 'Opp') errs.push(`雙打第 2 局應該從 0-0-2 開始，由對方發球，得到 ${dg[11]?.callBefore} ${dg[11]?.serveTeam}`);
  // 手動指定（規格 4.5 第 10 點）：發球輪的第一分指定的發球者一定站右區 → 回推站位；指定第幾發球員
  const ov = (rallies, disc = 'XD', scoring) => scoreTimeline(createMatch({ discipline: disc, scoring, rallies })).map(e => [e.callBefore, code(e.serveTeam, e.server), e.serverNo, e.serveCourt === 'right' ? 'R' : 'L', code(e.receiverTeam, e.receiver)].join(' '));
  const eqs = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`${name}：預期 ${JSON.stringify(want)}，得到 ${JSON.stringify(got)}`); };
  eqs('局開始指定 B 發球', ov([{ winner: 'Us', override: { serveTeam: 'Us', server: 'B' } }, { winner: 'Us' }, { winner: 'Opp' }]), ['0-0-2 UB 2 R O1', '1-0-2 UB 2 L O2', '2-0-2 UB 2 R O1']);
  eqs('換發球權時指定對方 2 發球', ov([{ winner: 'Us' }, { winner: 'Us', override: { serveTeam: 'Opp', server: '2' } }, { winner: 'Opp' }, { winner: 'Us' }]), ['0-0-2 UA 2 R O1', '0-1-1 O2 1 R UB', '0-1-2 O1 2 L UA', '1-1-2 O1 2 R UB']);
  eqs('局開始指定對方先發（仍是第 2 發球員）', ov([{ winner: 'Opp', override: { serveTeam: 'Opp', server: '2' } }, { winner: 'Us' }]), ['0-0-2 O2 2 R UA', '1-0-2 O2 2 L UB']);
  // 第 2 局第一分手動指定（局與局之間要重新算「發球輪第一分」）
  eqs('第 2 局第一分指定對方 2 發球', ov([...W('UUUUUUUUUUU'), { winner: 'Us', override: { serveTeam: 'Opp', server: '2' } }]).slice(11), ['0-0-2 O2 2 R UA']);
  // 影片從第 2 局 0-0 開始、指定對方 2 發球：也是發球輪第一分，站右區
  const mid = scoreTimeline(createMatch({ discipline: 'XD', startState: { game: 2, games: { us: 1, opp: 0 }, points: { us: 0, opp: 0 }, serveTeam: 'Opp', server: '2', serverNo: 2 }, rallies: W('OU') }))
    .map(e => [e.callBefore, code(e.serveTeam, e.server), e.serveCourt === 'right' ? 'R' : 'L', code(e.receiverTeam, e.receiver)].join(' '));
  eqs('中途開始 0-0 指定發球者', mid, ['0-0-2 O2 R UA', '1-0-2 O2 L UB']);
  eqs('指定第 1 發球員', ov([{ winner: 'Us' }, { winner: 'Opp', override: { serverNo: 1 } }, { winner: 'Us' }]), ['0-0-2 UA 2 R O1', '1-0-1 UA 1 L O2', '1-0-2 UB 2 R O1']);
  eqs('每球得分制指定發球者並回推站位', ov([{ winner: 'Us', override: { serveTeam: 'Us', server: 'B' } }, { winner: 'Us' }], 'MD', { mode: 'rally' }).map(x => x.replace(/ +/g, ' ')), ['0-0 UB R O1', '1-0 UA L O2']);
  return errs;
}

// ---------- 隨機比賽 ----------
/** 產生一場隨機比賽（模式、單雙打、分數、局數、凍結、互換、各局安排都隨機；winner 偏向一方；插入重打與比賽結束後的回合）。 */
export function randomMatch(seed) {
  const R = rng(seed);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const mode = R() < 0.6 ? 'sideout' : 'rally';
  const points = pick([11, 11, 15, 21]);
  const bestOf = pick([1, 3, 3, 5]);
  const disc = R() < 0.75 ? pick(['XD', 'MD', 'WD']) : pick(['MS', 'WS']);
  const dbl = !disc.endsWith('S');
  const scoring = { mode, points, bestOf, endChangeAt: R() < 0.8 ? { 11: 6, 15: 8, 21: 11 }[points] : pick([null, 3, 5]) };
  if (mode === 'rally') { scoring.rallyFreezeAt = R() < 0.5 ? points - 1 - Math.floor(R() * 3) : null; scoring.rallyPlayersSwap = R() < 0.5; }
  const games = [];
  for (let g = 1; g <= bestOf; g++) if (g === 1 || R() < 0.4) games.push({ no: g, ...(R() < 0.8 ? { serveTeam: R() < 0.5 ? 'Us' : 'Opp' } : {}), ...(dbl && R() < 0.7 ? { startRight: { Us: pick(['A', 'B']), Opp: pick(['1', '2']) } } : {}) });
  if (!games[0].serveTeam) games[0].serveTeam = 'Us';
  const bias = 0.3 + R() * 0.4;
  const rallies = [];
  const n = 40 + Math.floor(R() * 260);
  for (let k = 0; k < n; k++) rallies.push(R() < 0.05 ? { kind: 'let' } : { winner: R() < bias ? 'Us' : 'Opp' });
  const m = createMatch({ discipline: disc, scoring, rallies });
  m.games = games.map(g => ({ ...g }));   // 直接放進去（測試要知道每局的安排）
  return m;
}

/**
 * 隨機比賽的性質（規格 6.2 第 1–10 項）。回傳不符合的地方（最多 20 筆）。
 * scoreTimeline：要檢查的引擎。nMatches：場數。
 */
export function propertyChecks(scoreTimeline, nMatches = 300, seed0 = 1) {
  const errs = [];
  const bad = (m, msg) => { if (errs.length < 20) errs.push(`[seed ${m.__seed}] ${msg}`); };
  for (let s = 0; s < nMatches; s++) {
    const m = randomMatch(seed0 + s * 7919);
    m.__seed = seed0 + s * 7919;
    const sc = m.meta.scoring, dbl = !m.meta.discipline.endsWith('S');
    const need = Math.ceil(sc.bestOf / 2);
    const tl = scoreTimeline(m);
    if (tl.length !== m.rallies.length) { bad(m, '時間線長度和回合數不同'); continue; }
    let firstOfGame = null, turnServers = [], turnTeam = null, turnFirstOfGame = true, gameFirstPos = null;
    let wins = { us: 0, opp: 0 }, matchOverSeen = false;
    for (let i = 0; i < tl.length; i++) {
      const e = tl[i], r = m.rallies[i];
      const sb = e.scoreBefore, sa = e.scoreAfter;
      const st = e.serveTeam === 'Us' ? 'us' : 'opp', rt = st === 'us' ? 'opp' : 'us';
      const counted = r.kind !== 'let' && !e.afterMatch;
      if (!counted) {
        if (sa.us !== sb.us || sa.opp !== sb.opp) bad(m, `第 ${i + 1} 回合（重打或比賽結束後）改變了比分`);
        if (e.afterMatch && !matchOverSeen) bad(m, `第 ${i + 1} 回合標成比賽結束後，但比賽還沒結束`);
        if (r.kind === 'let' && i + 1 < tl.length && JSON.stringify(tl[i + 1].scoreBefore) !== JSON.stringify(sb) && !e.afterMatch) bad(m, '重打之後的比分變了');
        continue;
      }
      if (matchOverSeen) bad(m, `第 ${i + 1} 回合：比賽結束後還在計分`);
      // 新的一局
      if (firstOfGame !== e.game) {
        firstOfGame = e.game; turnServers = []; turnTeam = null; turnFirstOfGame = true; gameFirstPos = e.positions;
        if (sb.us !== 0 || sb.opp !== 0) bad(m, `第 ${e.game} 局不是從 0-0 開始`);
        if (sc.mode === 'sideout' && dbl && e.callBefore !== '0-0-2') bad(m, `雙打第 ${e.game} 局的第一個報分是 ${e.callBefore}`);
        const g = m.games.find(x => x.no === e.game);
        if (g?.serveTeam && e.serveTeam !== g.serveTeam) bad(m, `第 ${e.game} 局的發球方應該是 ${g.serveTeam}`);
      }
      const dUs = sa.us - sb.us, dOpp = sa.opp - sb.opp;
      if (dUs < 0 || dOpp < 0 || dUs + dOpp > 1) bad(m, `第 ${i + 1} 回合比分變化不正確`);
      if (sc.mode === 'sideout') {
        // 1. 只有發球方能得分
        if ((st === 'us' ? dOpp : dUs) !== 0) bad(m, `第 ${i + 1} 回合：接發方得分了`);
        if (r.winner !== e.serveTeam && e.pointScored !== 0) bad(m, `第 ${i + 1} 回合：接發方贏，Point_Scored 應該是 0`);
        if (r.winner === e.serveTeam && (e.pointScored !== 1 || (st === 'us' ? dUs : dOpp) !== 1)) bad(m, `第 ${i + 1} 回合：發球方贏卻沒有得分`);
      } else {
        // 8. 每球得分制
        const frozen = sc.rallyFreezeAt != null && sb[r.winner === 'Us' ? 'us' : 'opp'] >= sc.rallyFreezeAt && r.winner !== e.serveTeam;
        if (!frozen && dUs + dOpp !== 1) bad(m, `第 ${i + 1} 回合：每球得分制應該恰好 +1`);
        if (frozen && dUs + dOpp !== 0) bad(m, `第 ${i + 1} 回合：被凍結的一方在接發時贏不應該得分`);
        if (sc.rallyFreezeAt != null) for (const t of ['us', 'opp']) if (sb[t] >= sc.rallyFreezeAt && sa[t] > sb[t] && (t === 'us' ? 'Us' : 'Opp') !== e.serveTeam) bad(m, `第 ${i + 1} 回合：凍結的一方在接發時得分`);
      }
      // 9. 報分能解析回同樣的狀態
      const pc = parseCall(e.callBefore);
      if (!pc || pc.serving !== sb[st] || pc.receiving !== sb[rt] || (sc.mode === 'sideout' && dbl ? pc.serverNo !== e.serverNo : pc.serverNo !== null)) bad(m, `第 ${i + 1} 回合的報分 ${e.callBefore} 和狀態不符`);
      // 5. 接發者在發球者的對角（同名半區），而且屬於接發隊
      if (dbl) {
        const P = e.positions;
        if (P[e.serveTeam][e.serveCourt] !== e.server) bad(m, `第 ${i + 1} 回合：發球者不在他的發球區`);
        if (P[e.receiverTeam][e.serveCourt] !== e.receiver) bad(m, `第 ${i + 1} 回合：接發者不在同名半區`);
        // 3. 位置不變式：每隊分數偶數時站右區的人＝開局站右區的人（發球方得分制）；每球得分制不互換時整局不變
        if (sc.mode === 'sideout' || !sc.rallyPlayersSwap) for (const t of ['Us', 'Opp']) {
          const even = sc.mode === 'sideout' ? sb[t === 'Us' ? 'us' : 'opp'] % 2 === 0 : true;
          if ((P[t].right === gameFirstPos[t].right) !== even) bad(m, `第 ${i + 1} 回合：${t} 的位置和分數奇偶不符`);
        }
      } else {
        // 6. 單打：發球區＝發球者分數的奇偶
        if (e.serveCourt !== (sb[st] % 2 === 0 ? 'right' : 'left')) bad(m, `第 ${i + 1} 回合：單打發球區和分數奇偶不符`);
      }
      // 2、4. 發球輪
      if (turnTeam !== e.serveTeam) {
        if (turnTeam != null) {
          if (sc.mode === 'sideout' && dbl && turnServers.length > (turnFirstOfGame ? 1 : 2)) bad(m, `發球輪的發球者太多：${turnServers.join(',')}`);
          turnFirstOfGame = false;
        }
        turnTeam = e.serveTeam; turnServers = [];
        if (sc.mode === 'sideout' && dbl && i > 0 && tl[i - 1].sideOutAfter && tl[i - 1].game === e.game && e.serveCourt !== 'right') bad(m, `第 ${i + 1} 回合：換發球權後第一位發球者不在右區`);
        if (sc.mode === 'sideout' && dbl && i > 0 && tl[i - 1].sideOutAfter && tl[i - 1].game === e.game && e.serverNo !== 1) bad(m, `第 ${i + 1} 回合：換發球權後應該是第 1 發球員`);
      }
      if (!turnServers.includes(e.server)) turnServers.push(e.server);
      if (sc.mode === 'sideout' && dbl && turnFirstOfGame && e.serverNo !== 2) bad(m, `第 ${i + 1} 回合：每局第一個發球輪應該只有第 2 發球員`);
      const next = tl[i + 1];
      if (next && !next.afterMatch && next.game === e.game && m.rallies[i + 1].kind !== 'let') {
        if (r.winner === e.serveTeam && (sc.mode === 'sideout' || sc.rallyPlayersSwap || !dbl)) {
          if (next.server !== e.server || next.serveTeam !== e.serveTeam) bad(m, `第 ${i + 2} 回合：發球方得分後應該同一人繼續發`);
          else if ((sc.mode === 'sideout' || sc.rallyPlayersSwap) && dbl && next.serveCourt === e.serveCourt && !(sc.mode === 'rally' && dUs + dOpp === 0)) bad(m, `第 ${i + 2} 回合：發球方得分後應該換到另一個半區`);
          if (sc.mode === 'sideout' && next.serverNo !== e.serverNo) bad(m, `第 ${i + 2} 回合：發球方得分時第幾發球員不應該改變`);
        }
        if (sc.mode === 'sideout' && dbl && r.winner !== e.serveTeam && e.serverNo === 1 && (next.serverNo !== 2 || next.serveTeam !== e.serveTeam)) bad(m, `第 ${i + 2} 回合：第 1 發球員輸了應該換第 2 發球員`);
        if (r.winner !== e.serveTeam && !e.sideOutAfter && !(sc.mode === 'sideout' && dbl && e.serverNo === 1)) bad(m, `第 ${i + 1} 回合：應該換發球權`);
        if (e.sideOutAfter && next.serveTeam === e.serveTeam) bad(m, `第 ${i + 2} 回合：換發球權後發球方沒有換`);
        // 接發隊的位置在對方的發球輪中不變
        if (dbl && next.serveTeam === e.serveTeam && JSON.stringify(next.positions[e.receiverTeam]) !== JSON.stringify(e.positions[e.receiverTeam])) bad(m, `第 ${i + 2} 回合：接發隊在對方的發球輪中換了位置`);
      }
      // 賽末點＝局點而且那一方再贏一局就贏得比賽
      if (e.matchPointFor !== (e.gamePointFor && (e.gamePointFor === 'Us' ? e.gamesBefore.us : e.gamesBefore.opp) + 1 >= need ? e.gamePointFor : null)) bad(`第 ${i + 1} 回合：賽末點判斷不正確`);
      // 局點：他贏這一分就得局
      if (e.gamePointFor) {
        if (r.winner === e.gamePointFor && !e.gameOver) bad(m, `第 ${i + 1} 回合：局點方贏了卻沒有結束這一局`);
        if (sc.mode === 'sideout' && e.gamePointFor !== e.serveTeam) bad(m, '發球方得分制的局點只可能是發球方');
      } else if (e.gameOver) bad(m, `第 ${i + 1} 回合：沒有局點卻結束了一局`);
      // 7. 終局分數合法
      if (e.gameOver) {
        const w = gameWinner({ Us: sa.us, Opp: sa.opp }, sc.points);
        if (!w || w !== r.winner) bad(m, `第 ${i + 1} 回合：終局分數不合法 ${sa.us}-${sa.opp}`);
        const hi = Math.max(sa.us, sa.opp), lo = Math.min(sa.us, sa.opp);
        if (hi > sc.points && hi - lo !== 2) bad(m, `第 ${i + 1} 回合：延長後應該恰好領先 2 分 ${sa.us}-${sa.opp}`);
        if ((sc.mode === 'sideout' || sc.rallyFreezeAt != null) && r.winner !== e.serveTeam) bad(m, `第 ${i + 1} 回合：這一局的最後一分應該是發球方贏的`);
        wins[r.winner === 'Us' ? 'us' : 'opp']++;
        if (JSON.stringify(e.gamesAfter) !== JSON.stringify(wins)) bad(m, `第 ${i + 1} 回合：局數比不正確`);
        const over = wins.us >= need || wins.opp >= need;
        if (over !== e.matchOver) bad(m, `第 ${i + 1} 回合：比賽結束的判斷不正確`);
        if (over) matchOverSeen = true;
        if (!over && !e.endChangeAfter) bad(m, `第 ${i + 1} 回合：一局結束後應該換邊`);
      } else {
        if (e.matchOver) bad(m, `第 ${i + 1} 回合：沒有結束一局卻結束比賽`);
        if (e.endChangeAfter) {
          if (!e.isFinalGame || sc.endChangeAt == null) bad(m, `第 ${i + 1} 回合：非決勝局中途換邊`);
          else if (!(Math.max(sb.us, sb.opp) < sc.endChangeAt && Math.max(sa.us, sa.opp) >= sc.endChangeAt)) bad(m, `第 ${i + 1} 回合：決勝局換邊不在第一次到 ${sc.endChangeAt} 分的時候`);
        } else if (e.isFinalGame && sc.endChangeAt != null && Math.max(sb.us, sb.opp) < sc.endChangeAt && Math.max(sa.us, sa.opp) >= sc.endChangeAt) bad(m, `第 ${i + 1} 回合：決勝局第一次到 ${sc.endChangeAt} 分應該換邊`);
      }
      if (e.isFinalGame !== (e.gamesBefore.us === need - 1 && e.gamesBefore.opp === need - 1)) bad(m, `第 ${i + 1} 回合：決勝局的判斷不正確`);
    }
    // 10. 前綴：前 k 回合的時間線＝整場時間線的前 k 筆
    const k = Math.floor(m.rallies.length / 2);
    const pre = scoreTimeline({ ...m, rallies: m.rallies.slice(0, k) });
    if (JSON.stringify(pre) !== JSON.stringify(tl.slice(0, k))) bad(m, '前綴的時間線和整場的前段不同');
    // 10. 插入重打：其他回合的結果不變
    const j = Math.floor(m.rallies.length / 3);
    const withLet = scoreTimeline({ ...m, rallies: [...m.rallies.slice(0, j), { kind: 'let', winner: null, shots: [] }, ...m.rallies.slice(j)] });
    if (JSON.stringify([...withLet.slice(0, j), ...withLet.slice(j + 1)]) !== JSON.stringify(tl)) bad(m, '插入重打改變了其他回合');
    // 10. 手動指定和推導相同的發球資訊：結果不變；指定不同的發球方：那一回合照指定，之後從那裡接續
    const q = Math.min(tl.length - 1, Math.floor(m.rallies.length / 4));
    if (!tl[q].afterMatch && m.rallies[q].kind !== 'let') {
      const same = { ...m, rallies: m.rallies.map((r, i) => (i === q ? { ...r, override: { serveTeam: tl[q].serveTeam, server: tl[q].server, serverNo: tl[q].serverNo } } : r)) };
      const t2 = scoreTimeline(same).map(e => ({ ...e, overridden: false }));
      if (JSON.stringify(t2) !== JSON.stringify(tl.map(e => ({ ...e, overridden: false })))) bad(m, '手動指定和推導相同的發球資訊改變了結果');
      const flip = tl[q].serveTeam === 'Us' ? 'Opp' : 'Us';
      const diff = { ...m, rallies: m.rallies.map((r, i) => (i === q ? { ...r, override: { serveTeam: flip } } : r)) };
      const t3 = scoreTimeline(diff);
      if (t3[q].serveTeam !== flip || !t3[q].overridden) bad(m, '手動指定的發球方沒有生效');
      if (JSON.stringify(t3.slice(0, q)) !== JSON.stringify(tl.slice(0, q))) bad(m, '手動指定改變了之前的回合');
    }
  }
  return errs;
}
