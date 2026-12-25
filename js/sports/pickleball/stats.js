// 匹克球的統計（規格 4.8）。所有比率都有分子分母與「是哪些回合」（ids：分子、all：分母），介面點數字就能回到回合清單。
// filter：{ game: 局數|null, serve: 'Us'（我方發球的回合）|'Opp'（我方接發）|null }
import { ratio } from '../shared/ratio.js';
import { isZone, zoneRow } from '../shared/tagging-zones.js';
import { deriveMatch } from './derive.js';
import { gameScores } from './rules.js';
import { binOf, binLabel, TEAMS } from './kit.js';
import { THIRD_TYPES, RETURN_TYPES, DINK, SPEEDUP, RALLY_BINS, ERROR_REASONS, isDoubles } from './vocab.js';

const SMALL = 5;
const R = (n, d) => ratio(n.length, d.length, n, d, SMALL);
const avg = (a) => (a.length ? a.reduce((x, v) => x + v, 0) / a.length : null);
const max = (a) => (a.length ? Math.max(...a) : null);
const failed = (s) => s && (s.endZone === 'OUT' || s.endZone === 'NET');

/** 有計分的回合（重打、沒填得分方、比賽結束後的不算）。 */
export function countedRallies(match, filter = {}) {
  return deriveMatch(match).filter(d => {
    const r = match.rallies[d.index];
    if (r.kind === 'let' || !r.winner || d.tl.afterMatch) return false;
    if (filter.game != null && d.tl.game !== filter.game) return false;
    if (filter.serve && d.tl.serveTeam !== filter.serve) return false;
    return true;
  });
}

export function computeStats(match, filter = {}) {
  const ds = countedRallies(match, filter);
  const dbl = isDoubles(match.meta.discipline);
  const id = (d) => d.id;
  const won = (d) => match.rallies[d.index].winner === 'Us';
  const ids = (a) => a.map(id);

  // 總覽
  const totals = ds.map(d => d.total).filter(Number.isFinite), durs = ds.map(d => d.duration).filter(Number.isFinite);
  const overview = {
    games: gameScores(match), rallies: ds.length, sideOuts: ds.filter(d => d.tl.sideOutAfter).length, ids: ids(ds), sideOutIds: ids(ds.filter(d => d.tl.sideOutAfter)),
    longestIds: ids(ds.filter(d => Number.isFinite(d.total) && d.total === max(totals))),
    shots: { avg: avg(totals), max: max(totals), n: totals.length }, duration: { avg: avg(durs), max: max(durs), n: durs.length },
    won: ds.filter(won).length, lost: ds.filter(d => !won(d)).length,
    pointsScored: { Us: ds.filter(d => d.tl.pointScored === 1 && match.rallies[d.index].winner === 'Us').length, Opp: ds.filter(d => d.tl.pointScored === 1 && match.rallies[d.index].winner === 'Opp').length },
  };

  // 發球輪：連續由同一隊發球的回合（同一局內）＝一個發球輪
  // 發球輪從「沒有發球篩選」的回合建，再依篩選挑發球輪（否則只看我方發球時，一局的幾個發球輪會被併成一個）
  const turns = { Us: [], Opp: [] };
  let cur = null;
  for (const d of countedRallies(match, { game: filter.game })) {
    if (!cur || cur.team !== d.tl.serveTeam || cur.game !== d.tl.game) { cur = { team: d.tl.serveTeam, game: d.tl.game, points: 0, ids: [] }; turns[cur.team].push(cur); }
    if (d.tl.pointScored === 1 && match.rallies[d.index].winner === cur.team) cur.points++;
    cur.ids.push(d.id);
  }
  if (filter.serve) turns[filter.serve === 'Us' ? 'Opp' : 'Us'] = [];
  const servers = {};
  for (const d of ds) {
    const code = d.tl.server ? `${d.tl.serveTeam}_${d.tl.server}` : d.tl.serveTeam;
    (servers[code] ||= { all: [], won: [] }).all.push(d.id);
    if (match.rallies[d.index].winner === d.tl.serveTeam) servers[code].won.push(d.id);
  }
  const serving = (t) => ds.filter(d => d.tl.serveTeam === t);
  const serve = {
    perTurn: Object.fromEntries(TEAMS.map(t => [t, { turns: turns[t].length, avg: avg(turns[t].map(x => x.points)) }])),
    winServing: R(ids(serving('Us').filter(won)), ids(serving('Us'))),
    winReceiving: R(ids(serving('Opp').filter(won)), ids(serving('Opp'))),
    perServer: Object.fromEntries(Object.entries(servers).map(([k, v]) => [k, ratio(v.won.length, v.all.length, v.won, v.all, SMALL)])),
    faults: Object.fromEntries(TEAMS.map(t => [t, ids(ds.filter(d => d.tl.serveTeam === t && d.errorReason.v === '發球失誤'))])),
  };

  // 第三拍（我方發球、至少 3 拍）
  const withThird = serving('Us').filter(d => d.shots.length >= 3);
  const third = {
    byType: Object.fromEntries(THIRD_TYPES.map(t => { const a = withThird.filter(d => d.thirdShot === t); return [t, { n: a.length, ids: ids(a), win: R(ids(a.filter(won)), ids(a)) }]; })),
    errors: R(ids(withThird.filter(d => d.shots.length === 3 && failed(d.shots[2]))), ids(withThird)),
  };
  // 回發球（我方接發、至少 2 拍）
  const withReturn = serving('Opp').filter(d => d.shots.length >= 2);
  const returns = {
    byType: Object.fromEntries(RETURN_TYPES.slice(0, 2).map(t => { const a = withReturn.filter(d => d.shots[1].type === t); return [t, { n: a.length, ids: ids(a), win: R(ids(a.filter(won)), ids(a)) }]; })),
    errors: R(ids(withReturn.filter(d => d.shots.length === 2 && failed(d.shots[1]))), ids(withReturn)),
  };
  // 網前：丁克回合、丁克失誤、快打
  const dinkR = ds.filter(d => d.dink);
  const lastBy = (team, type) => ds.filter(d => d.lastShot && d.lastShot.team === team && d.lastShot.type === type);
  const net = {
    dinkRallies: { n: dinkR.length, ids: ids(dinkR), win: R(ids(dinkR.filter(won)), ids(dinkR)) },
    dinkErrors: Object.fromEntries(TEAMS.map(t => [t, ids(lastBy(t, DINK).filter(d => failed(d.lastShot)))])),
    speedups: Object.fromEntries(TEAMS.map(t => {
      const all = ds.filter(d => d.shots.some(s => s.team === t && s.type === SPEEDUP));
      return [t, { count: ds.reduce((n, d) => n + d.shots.filter(s => s.team === t && s.type === SPEEDUP).length, 0), rallies: ids(all),
        winners: ids(lastBy(t, SPEEDUP).filter(d => isZone(d.lastShot.endZone) && match.rallies[d.index].winner === t)),
        errors: ids(lastBy(t, SPEEDUP).filter(d => failed(d.lastShot))) }];
    })),
  };
  // 到網前
  const dist = (a, team) => { const o = {}; for (const d of a) { const k = d.kitchen[team] ?? '沒到'; (o[k] ||= []).push(d.id); } return o; };
  const arrived = ds.filter(d => d.kitchen.Us != null || d.kitchen.Opp != null);
  const recvFirst = arrived.filter(d => { const rt = d.tl.receiverTeam, st = d.tl.serveTeam; const a = d.kitchen[rt], b = d.kitchen[st]; return a != null && (b == null || a < b); });
  const kitchen = { usServing: dist(serving('Us'), 'Us'), usReceiving: dist(serving('Opp'), 'Us'), receiverFirst: R(ids(recvFirst), ids(arrived)) };

  // 落點九宮格：每隊擊球的落點次數與得分數（得分＝這一拍是回合最後一拍、落在界內、而且擊球隊贏）
  const zones = Object.fromEntries(TEAMS.map(t => [t, Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map(z => [z, { n: 0, won: 0, ids: [] }]))]));
  for (const d of ds) d.shots.forEach((s, k) => {
    if (!s.team || !isZone(s.endZone)) return;
    const c = zones[s.team][s.endZone]; c.n++; if (!c.ids.includes(d.id)) c.ids.push(d.id);
    if (k === d.shots.length - 1 && match.rallies[d.index].winner === s.team) c.won++;
  });

  // 違規（非截擊區、兩跳）：每位球員（責任人；沒填時用失分方最後擊球的人）
  const violations = {};
  for (const reason of ['非截擊區違規（進廚房截擊）', '兩跳規則違規']) {
    violations[reason] = {};
    for (const d of ds.filter(x => x.errorReason.v === reason)) {
      const loser = match.rallies[d.index].winner === 'Us' ? 'Opp' : 'Us';
      // 責任人只記我方的失分；對方違規時用對方最後擊球的人
      const who = loser === 'Us' && d.keyPlayer.v && d.keyPlayer.v !== 'AB配合' ? `Us_${d.keyPlayer.v}` : (d.lastShot?.team === loser && d.lastShot.player ? `${loser}_${d.lastShot.player}` : loser);
      (violations[reason][who] ||= []).push(d.id);
    }
  }
  // 回合長度
  const lengths = RALLY_BINS.map(b => { const a = ds.filter(d => binOf([b], d.total)); return { bin: binLabel(b), n: a.length, ids: ids(a), win: R(ids(a.filter(won)), ids(a)) }; });
  // 失分原因、責任人、每位球員的非受迫失誤
  const reasons = { Us: {}, Opp: {} };
  for (const d of ds) {
    const loser = match.rallies[d.index].winner === 'Us' ? 'Opp' : 'Us';
    const k = d.errorReason.v || (d.endType.v === '主動得分' ? '對方主動得分' : '未填');
    (reasons[loser][k] ||= []).push(d.id);
  }
  const keyPlayers = {};
  for (const d of ds.filter(x => match.rallies[x.index].winner === 'Opp' && x.keyPlayer.v)) (keyPlayers[d.keyPlayer.v] ||= []).push(d.id);
  const unforced = {};
  for (const d of ds.filter(x => x.endType.v === '非受迫失誤')) {
    const loser = match.rallies[d.index].winner === 'Us' ? 'Opp' : 'Us';
    const who = loser === 'Us' && d.keyPlayer.v && d.keyPlayer.v !== 'AB配合' ? `Us_${d.keyPlayer.v}` : d.lastShot?.team === loser && d.lastShot.player ? `${loser}_${d.lastShot.player}` : loser;
    (unforced[who] ||= []).push(d.id);
  }
  // 被針對（雙打）
  const targeted = dbl ? Object.fromEntries(TEAMS.map(t => [t, ids(ds.filter(d => d.targeted?.[t]?.targeted))])) : null;

  return { filter, overview, serve, third, returns, net, kitchen, zones, violations, lengths, reasons, keyPlayers, unforced, targeted, ERROR_REASONS };
}
