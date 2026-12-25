// 軟式網球規則引擎的檢查（手算序列＋隨機比賽的性質），給 soft-tennis.test.mjs 與 soft-tennis-mutation.test.mjs 共用。
// 手算序列的預期值是照規格 3.3 一步一步手推後寫死的，不是用程式算出來再比對自己。
import { createMatch } from '../../js/sports/soft-tennis/model.js';
import { rng } from '../../js/sports/shared/rng.js';
import { gameWinner } from '../../js/sports/soft-tennis/rules.js';

const W = (s) => [...s].map(c => ({ winner: c === 'U' ? 'Us' : 'Opp' }));
const R_ = 'R', L_ = 'L';
const side = (e) => (e.serveCourt === 'right' ? R_ : e.serveCourt === 'left' ? L_ : null);

// 每一列：[報分, 發球者, 發球區, 接發者]
const G1 = { seq: 'UUOUOU', rows: [['0-0', 'A', R_, '1'], ['1-0', 'A', L_, '2'], ['2-0', 'B', R_, '1'], ['2-1', 'B', L_, '2'], ['3-1', 'A', R_, '1'], ['3-2', 'A', L_, '2']] };
// 第 2 局對方發：打到平分後 6-4
const G2 = { seq: 'OOOUUUOUOO', rows: [['0-0', '1', R_, 'A'], ['1-0', '1', L_, 'B'], ['2-0', '2', R_, 'A'], ['3-0', '2', L_, 'B'], ['3-1', '1', R_, 'A'], ['3-2', '1', L_, 'B'],
  ['平分', '2', R_, 'A'], ['發球方領先', '2', L_, 'B'], ['平分', '1', R_, 'A'], ['發球方領先', '1', L_, 'B']] };
// 決勝局（局數 3-3，對方先發）：順序環 [1, A, 2, B]，每人 2 分；之後 6-6 打到 9-7
const FINAL = { seq: 'UOUOUOUOUOUO' + 'UOUU', rows: [['0-0', '1', R_, 'A'], ['0-1', '1', L_, 'B'], ['1-1', 'A', R_, '1'], ['2-1', 'A', L_, '2'], ['2-2', '2', R_, 'A'], ['2-3', '2', L_, 'B'],
  ['3-3', 'B', R_, '1'], ['4-3', 'B', L_, '2'], ['4-4', '1', R_, 'A'], ['4-5', '1', L_, 'B'], ['5-5', 'A', R_, '1'], ['6-5', 'A', L_, '2'],
  ['6-6', '2', R_, 'A'], ['6-7', '2', L_, 'B'], ['7-7', 'B', R_, '1'], ['8-7', 'B', L_, '2']], endChange: '0100010001000100' };

export const HAND = {
  twoGames: () => createMatch({ discipline: 'MD', rallies: W(G1.seq + G2.seq) }),
  final: () => createMatch({ discipline: 'MD', startState: { game: 7, games: { us: 3, opp: 3 }, points: { us: 0, opp: 0 } }, serveTeam: 'Opp', rallies: W(FINAL.seq) }),
  perGame: () => createMatch({ discipline: 'MD', scoring: { partnerServeEvery: 'game' }, rallies: W('UUUU' + 'OOOO' + 'UUUU' + 'OOOO') }),
  singles: () => createMatch({ discipline: 'MS', scoring: { games: 3 }, startState: { game: 3, games: { us: 1, opp: 1 }, points: { us: 0, opp: 0 } }, serveTeam: 'Us', rallies: W('UOUOUO') }),
  normalFinal: () => createMatch({ discipline: 'MD', scoring: { games: 3, finalGame: 'normal' }, startState: { game: 3, games: { us: 1, opp: 1 }, points: { us: 0, opp: 0 } }, rallies: W('UUUU') }),
};

function rowsCheck(tl, rows, name, from = 0) {
  const errs = [];
  rows.forEach((row, i) => {
    const e = tl[from + i];
    const got = e ? [e.callBefore, e.server, side(e), e.receiver] : null;
    if (JSON.stringify(got) !== JSON.stringify(row)) errs.push(`${name} 第 ${i + 1} 分：預期 ${JSON.stringify(row)}，得到 ${JSON.stringify(got)}`);
  });
  return errs;
}

export function handChecks(scoreTimeline) {
  const errs = [];
  const t2 = scoreTimeline(HAND.twoGames());
  errs.push(...rowsCheck(t2, G1.rows, '第 1 局 4-2'));
  if (!t2[5]?.gameOver || !t2[5].endChangeAfter || t2[5].pointsAfter.us !== 4) errs.push('第 1 局應該 4-2 結束並換邊（奇數局）');
  if (t2[2]?.gamePointFor !== null || t2[4]?.gamePointFor !== 'Us') errs.push('局點判斷不正確（3-1 是我方局點，2-0 不是）');
  errs.push(...rowsCheck(t2, G2.rows, '第 2 局（平分後 6-4）', 6));
  if (t2[6]?.serveTeam !== 'Opp' || !t2[12]?.isDeuce || t2[13]?.isDeuce) errs.push('第 2 局應由對方發；3-3 是平分');
  if (!t2[15]?.gameOver || t2[15].endChangeAfter || t2[15].pointsAfter.opp !== 6) errs.push('第 2 局應該 4-6 結束，偶數局不換邊');
  if (t2[14]?.gameOver) errs.push('5-4 不應該結束一局');
  const tf = scoreTimeline(HAND.final());
  errs.push(...rowsCheck(tf, FINAL.rows, '決勝局'));
  if (!tf.every(e => e.isFinalGame)) errs.push('局數 3-3 的第 7 局應該是決勝局');
  const ch = tf.map(e => (e.endChangeAfter ? 1 : 0)).join('');
  if (ch !== FINAL.endChange) errs.push(`決勝局換邊：預期 ${FINAL.endChange}，得到 ${ch}`);
  if (!tf[15]?.gameOver || !tf[15].matchOver || tf[15].pointsAfter.us !== 9 || tf[15].pointsAfter.opp !== 7) errs.push('決勝局應該 9-7 結束比賽');
  if (tf[13]?.gameOver || tf[14]?.gameOver) errs.push('決勝局 7-7、8-7 不應該結束');
  const tg = scoreTimeline(HAND.perGame());
  const servers = [0, 4, 8, 12].map(i => tg[i]?.server).join('');
  if (servers !== 'A1B2') errs.push(`一局由同一人發完：四局的發球者應該是 A1B2，得到 ${servers}`);
  if (!tg.slice(0, 4).every(e => e.server === 'A')) errs.push('一局由同一人發完：第 1 局整局都是 A');
  const ts = scoreTimeline(HAND.singles());
  const sv = ts.map(e => e.server).join('');
  if (sv !== 'AA11AA') errs.push(`單打決勝局：發球者應該是 AA11AA，得到 ${sv}`);
  if (ts[0]?.receiver !== '1' || ts[2]?.receiver !== 'A') errs.push('單打的接發者就是對手');
  const tn = scoreTimeline(HAND.normalFinal());
  if (tn[0]?.isFinalGame || !tn[3]?.gameOver || !tn[3].matchOver) errs.push('決勝局照一般局：4-0 就結束');
  return errs;
}

// ---------- 隨機比賽 ----------
export function randomMatch(seed) {
  const R = rng(seed);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const games = pick([3, 5, 7, 7, 9]);
  const disc = R() < 0.75 ? pick(['MD', 'WD', 'XD']) : pick(['MS', 'WS']);
  const scoring = { games, partnerServeEvery: R() < 0.5 ? 2 : 'game', finalGame: R() < 0.7 ? 'tiebreak7' : 'normal', finalEndChange: R() < 0.8 ? '2then4' : 'none', endChange: R() < 0.8 ? 'odd' : 'none' };
  const dbl = !disc.endsWith('S');
  const g0 = { no: 1, serveTeam: R() < 0.5 ? 'Us' : 'Opp' };
  if (dbl && R() < 0.6) g0.serveOrder = { Us: R() < 0.5 ? ['A', 'B'] : ['B', 'A'], Opp: R() < 0.5 ? ['1', '2'] : ['2', '1'] };
  if (dbl && R() < 0.6) g0.receive = { Us: R() < 0.5 ? { right: 'A', left: 'B' } : { right: 'B', left: 'A' }, Opp: R() < 0.5 ? { right: '1', left: '2' } : { right: '2', left: '1' } };
  const bias = 0.3 + R() * 0.4;
  const rallies = [];
  const n = 30 + Math.floor(R() * 300);
  for (let k = 0; k < n; k++) rallies.push(R() < 0.05 ? { kind: 'let' } : { winner: R() < bias ? 'Us' : 'Opp' });
  return createMatch({ discipline: disc, scoring, games: [g0], rallies });
}

/** 隨機比賽的性質（規格 6.1 第 1–10 項）。 */
export function propertyChecks(scoreTimeline, nMatches = 300, seed0 = 1) {
  const errs = [];
  for (let s = 0; s < nMatches; s++) {
    const seed = seed0 + s * 104729;
    const bad = (msg) => { if (errs.length < 20) errs.push(`[seed ${seed}] ${msg}`); };
    const m = randomMatch(seed);
    const sc = m.meta.scoring, dbl = !m.meta.discipline.endsWith('S');
    const need = Math.ceil(sc.games / 2);
    const tl = scoreTimeline(m);
    if (tl.length !== m.rallies.length) { bad('時間線長度和回合數不同'); continue; }
    let wins = { us: 0, opp: 0 }, overSeen = false, prevGameTeam = null, game = null, gameTeam = null, gameServers = [], recvSide = {};
    const serveSeq = { Us: [], Opp: [] };   // 'game' 模式：各隊每個發球局的發球者
    for (let i = 0; i < tl.length; i++) {
      const e = tl[i], r = m.rallies[i];
      const counted = r.kind !== 'let' && !e.afterMatch;
      if (!counted) { if (JSON.stringify(e.pointsAfter) !== JSON.stringify(e.pointsBefore)) bad(`第 ${i + 1} 分（重打或比賽結束後）改變了比分`); continue; }
      if (overSeen) bad(`第 ${i + 1} 分：比賽結束後還在計分`);
      const n = e.pointsBefore.us + e.pointsBefore.opp;
      if (game !== e.game) {
        // 新的一局
        if (n !== 0) bad(`第 ${e.game} 局不是從 0-0 開始`);
        if (game != null && !e.isFinalGame && prevGameTeam && gameTeam === prevGameTeam) { /* 前一局的發球隊（gameTeam）與再前一局比較在下面 */ }
        if (game != null && !e.isFinalGame && gameTeam != null && e.serveTeam === gameTeam) bad(`第 ${e.game} 局：相鄰兩局的發球隊應該不同`);
        prevGameTeam = gameTeam; game = e.game; gameTeam = e.serveTeam; gameServers = []; recvSide = {};
        if (!e.isFinalGame) serveSeq[e.serveTeam].push(e.server);
      }
      // 5. 發球區
      if (e.serveCourt !== (n % 2 === 0 ? 'right' : 'left')) bad(`第 ${i + 1} 分：發球區不對`);
      // 6. 接發者屬於接發隊、一局內每位接發者只接固定一區
      if (dbl) {
        if (!(e.receiverTeam === 'Us' ? ['A', 'B'] : ['1', '2']).includes(e.receiver)) bad(`第 ${i + 1} 分：接發者不屬於接發隊`);
        const key = `${e.receiverTeam}_${e.receiver}`;
        if (recvSide[key] && recvSide[key] !== e.serveCourt) bad(`第 ${i + 1} 分：同一位接發者在一局內接了兩個區`);
        recvSide[key] = e.serveCourt;
      }
      if (e.serveTeam === e.receiverTeam) bad('發球隊和接發隊相同');
      if (!(e.serveTeam === 'Us' ? ['A', 'B'] : ['1', '2']).includes(e.server)) bad(`第 ${i + 1} 分：發球者不屬於發球隊`);
      // 7. 決勝局
      if (e.isFinalGame !== (sc.finalGame === 'tiebreak7' && e.gamesBefore.us === need - 1 && e.gamesBefore.opp === need - 1)) bad(`第 ${i + 1} 分：決勝局的判斷不正確`);
      gameServers.push(`${e.serveTeam}_${e.server}`);
      if (e.isFinalGame) {
        const k = Math.floor(n / 2);
        // 每 2 分換人：同一輪的兩分同一人；相鄰兩輪換隊；四人循環
        if (n % 2 === 1 && gameServers.at(-1) !== gameServers.at(-2)) bad(`第 ${i + 1} 分：決勝局同一輪的兩分應該同一人發`);
        if (n % 2 === 0 && n >= 2 && gameServers.at(-1).split('_')[0] === gameServers[n - 2].split('_')[0]) bad(`第 ${i + 1} 分：決勝局相鄰兩輪應該換隊`);
        if (dbl && n >= 8 && gameServers.at(-1) !== gameServers[n - 8]) bad(`第 ${i + 1} 分：決勝局四人循環不對`);
        if (dbl && n % 2 === 0 && n >= 4 && gameServers.at(-1) === gameServers[n - 4]) bad(`第 ${i + 1} 分：決勝局同隊兩人應該輪流`);
        if (!dbl && n % 2 === 0 && n >= 2 && gameServers.at(-1) === gameServers[n - 2]) bad('單打決勝局應該兩人交替');
        void k;
      } else {
        // 3. 一般局整局同一隊發
        if (e.serveTeam !== gameTeam) bad(`第 ${i + 1} 分：一般局中途換了發球隊`);
        if (dbl && sc.partnerServeEvery === 2) {
          const want = gameServers[n % 4 < 2 ? n - (n % 4) : n - (n % 4) + 2] ?? null;
          if (n % 2 === 1 && gameServers.at(-1) !== gameServers.at(-2)) bad(`第 ${i + 1} 分：每 2 分換人（同一組兩分同一人）`);
          if (n % 2 === 0 && n >= 2 && gameServers.at(-1) === gameServers[n - 2]) bad(`第 ${i + 1} 分：同一人連發超過 2 分`);
          void want;
        }
        if (dbl && sc.partnerServeEvery === 'game' && n > 0 && gameServers.at(-1) !== gameServers[0]) bad(`第 ${i + 1} 分：一局由同一人發完`);
      }
      // 賽末點＝局點而且那一方再贏一局就贏得比賽
      if (e.matchPointFor !== (e.gamePointFor && (e.gamePointFor === 'Us' ? e.gamesBefore.us : e.gamesBefore.opp) + 1 >= need ? e.gamePointFor : null)) bad(`第 ${i + 1} 分：賽末點判斷不正確`);
      // 9. 局點
      if (e.gamePointFor) { if (r.winner === e.gamePointFor && !e.gameOver) bad(`第 ${i + 1} 分：局點方贏了卻沒有結束一局`); }
      else if (e.gameOver) bad(`第 ${i + 1} 分：沒有局點卻結束了一局`);
      // 1. 終局分數合法
      if (e.gameOver) {
        const t = e.isFinalGame ? 7 : 4;
        const hi = Math.max(e.pointsAfter.us, e.pointsAfter.opp), lo = Math.min(e.pointsAfter.us, e.pointsAfter.opp);
        if (hi < t || hi - lo < 2 || (hi > t && hi - lo !== 2)) bad(`第 ${i + 1} 分：終局分數不合法 ${e.pointsAfter.us}-${e.pointsAfter.opp}`);
        if (!gameWinner({ Us: e.pointsAfter.us, Opp: e.pointsAfter.opp }, e.isFinalGame)) bad('gameWinner 和 gameOver 不一致');
        wins[r.winner === 'Us' ? 'us' : 'opp']++;
        if (JSON.stringify(e.gamesAfter) !== JSON.stringify(wins)) bad(`第 ${i + 1} 分：局數比不正確`);
        const over = wins.us >= need || wins.opp >= need;
        if (over !== e.matchOver) bad(`第 ${i + 1} 分：比賽結束的判斷不正確`);
        if (wins.us + wins.opp > sc.games) bad('局數和超過局數制');
        if (over) overSeen = true;
        // 8. 一般局換邊只在奇數局結束
        if (e.endChangeAfter !== (!over && sc.endChange === 'odd' && e.game % 2 === 1)) bad(`第 ${i + 1} 分：一般局換邊不對（第 ${e.game} 局）`);
      } else {
        if (e.matchOver) bad('沒有結束一局卻結束比賽');
        const na = n + 1;
        if (e.endChangeAfter !== (e.isFinalGame && sc.finalEndChange === '2then4' && na % 4 === 2)) bad(`第 ${i + 1} 分：決勝局換邊不在第 2、6、10… 分之後`);
      }
    }
    // 4. 'game' 模式：該隊相鄰兩個發球局不同人
    if (dbl && sc.partnerServeEvery === 'game') for (const t of ['Us', 'Opp']) for (let k = 1; k < serveSeq[t].length; k++) if (serveSeq[t][k] === serveSeq[t][k - 1]) bad(`${t} 相鄰兩個發球局同一人發`);
    // 10. 前綴、插入重打、和推導相同的手動指定
    const k = Math.floor(m.rallies.length / 2);
    if (JSON.stringify(scoreTimeline({ ...m, rallies: m.rallies.slice(0, k) })) !== JSON.stringify(tl.slice(0, k))) bad('前綴的時間線和整場的前段不同');
    const j = Math.floor(m.rallies.length / 3);
    const wl = scoreTimeline({ ...m, rallies: [...m.rallies.slice(0, j), { kind: 'let', winner: null }, ...m.rallies.slice(j)] });
    if (JSON.stringify([...wl.slice(0, j), ...wl.slice(j + 1)]) !== JSON.stringify(tl)) bad('插入重打改變了其他分');
    const q = Math.floor(m.rallies.length / 4);
    if (!tl[q].afterMatch) {
      const same = scoreTimeline({ ...m, rallies: m.rallies.map((r, i) => (i === q ? { ...r, override: { server: tl[q].server, receiver: tl[q].receiver } } : r)) }).map(e => ({ ...e, overridden: false }));
      if (JSON.stringify(same) !== JSON.stringify(tl.map(e => ({ ...e, overridden: false })))) bad('手動指定和推導相同的發球資訊改變了結果');
      const others = (tl[q].serveTeam === 'Us' ? ['1', '2'] : ['A', 'B']).filter(p => (dbl ? true : p === '1' || p === 'A'));
      const diff = scoreTimeline({ ...m, rallies: m.rallies.map((r, i) => (i === q ? { ...r, override: { server: others[0] } } : r)) });
      if (diff[q].server !== others[0] || !diff[q].overridden) bad('手動指定的發球者沒有生效');
      if (JSON.stringify(diff.slice(0, q)) !== JSON.stringify(tl.slice(0, q))) bad('手動指定改變了之前的分');
    }
  }
  return errs;
}
