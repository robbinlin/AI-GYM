// 軟式網球的統計（規格 3.5）。所有比率都有分子分母與回合 id（ids：分子、all：分母）。
// filter：{ game: 局數|null, serve: 'Us'（我方發球）|'Opp'（我方接發）|null }
import { ratio } from '../shared/ratio.js';
import { isZone, zoneRow } from '../shared/tagging-zones.js';
import { deriveMatch } from './derive.js';
import { gameScores } from './rules.js';
import { binOf, binLabel, TEAMS } from './kit.js';
import { RALLY_BINS, DRIVES, VOLLEYS, LOB, FORMATIONS, isDoubles, playersOf } from './vocab.js';

const SMALL = 5;
const R = (n, d) => ratio(n.length, d.length, n, d, SMALL);
const avg = (a) => (a.length ? a.reduce((x, v) => x + v, 0) / a.length : null);
const max = (a) => (a.length ? Math.max(...a) : null);
const failed = (s) => s && (s.endZone === 'OUT' || s.endZone === 'NET');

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
  const disc = match.meta.discipline, dbl = isDoubles(disc);
  const W = (d) => match.rallies[d.index].winner;
  const won = (d) => W(d) === 'Us';
  const ids = (a) => a.map(d => d.id);
  const totals = ds.map(d => d.total).filter(Number.isFinite), durs = ds.map(d => d.duration).filter(Number.isFinite);
  // 發球局保住／被破（一般局；整局同一隊發）
  const tl = deriveMatch(match).map(d => d.tl);
  const held = { Us: 0, Opp: 0 }, broken = { Us: 0, Opp: 0 };
  for (const e of tl) if (e.gameOver && !e.isFinalGame && (filter.game == null || e.game === filter.game) && (!filter.serve || e.serveTeam === filter.serve)) { const winner = e.pointsAfter.us > e.pointsAfter.opp ? 'Us' : 'Opp'; if (winner === e.serveTeam) held[e.serveTeam]++; else broken[e.serveTeam]++; }
  const overview = {
    games: gameScores(match), points: ds.length, won: ds.filter(won).length, lost: ds.filter(d => !won(d)).length, held, broken,
    ids: ids(ds), wonIds: ids(ds.filter(won)), lostIds: ids(ds.filter(d => !won(d))), longestIds: ids(ds.filter(d => Number.isFinite(d.total) && d.total === max(totals))),
    shots: { avg: avg(totals), max: max(totals), n: totals.length }, duration: { avg: avg(durs), max: max(durs), n: durs.length },
  };
  // 發球（我方發球的分）
  const us = ds.filter(d => d.tl.serveTeam === 'Us');
  const withNo = us.filter(d => d.serveNo === 1 || d.serveNo === 2);
  const first = us.filter(d => d.serveNo === 1), second = us.filter(d => d.serveNo === 2);
  const perServer = {};
  for (const d of us) { const k = d.tl.server; (perServer[k] ||= { all: [], won: [] }).all.push(d.id); if (won(d)) perServer[k].won.push(d.id); }
  const byCourt = (c) => { const a = us.filter(d => d.tl.serveCourt === c); return R(ids(a.filter(won)), ids(a)); };
  const serve = {
    firstIn: R(ids(first), ids(withNo)), firstWin: R(ids(first.filter(won)), ids(first)), secondWin: R(ids(second.filter(won)), ids(second)),
    doubleFaults: { Us: ids(ds.filter(d => d.tl.serveTeam === 'Us' && d.errorReason.v === '雙發失誤')), Opp: ids(ds.filter(d => d.tl.serveTeam === 'Opp' && d.errorReason.v === '雙發失誤')) },
    perServer: Object.fromEntries(Object.entries(perServer).map(([k, v]) => [k, ratio(v.won.length, v.all.length, v.won, v.all, SMALL)])),
    right: byCourt('right'), left: byCourt('left'),
  };
  // 接發（對方發球的分）
  const opp = ds.filter(d => d.tl.serveTeam === 'Opp');
  const perReceiver = {};
  for (const d of opp) { const k = d.tl.receiver; (perReceiver[k] ||= { all: [], won: [], err: [] }).all.push(d.id); if (won(d)) perReceiver[k].won.push(d.id); if (!won(d) && d.errorReason.v === '接發球失誤') perReceiver[k].err.push(d.id); }
  const receive = Object.fromEntries(Object.entries(perReceiver).map(([k, v]) => [k, { win: ratio(v.won.length, v.all.length, v.won, v.all, SMALL), errors: ratio(v.err.length, v.all.length, v.err, v.all, SMALL) }]));
  // 關鍵分
  const sub = (f) => { const a = ds.filter(f); return R(ids(a.filter(won)), ids(a)); };
  const key = {
    gamePoint: sub(d => d.tl.gamePointFor != null), matchPoint: sub(d => d.tl.matchPointFor != null),
    deuce: sub(d => !d.tl.isFinalGame && d.tl.pointsBefore.us >= 3 && d.tl.pointsBefore.opp >= 3), finalGame: sub(d => d.tl.isFinalGame),
  };
  // 前衛（我方每位球員在網前的擊球）
  const net = {};
  for (const p of playersOf('Us', disc)) {
    const shots = ds.flatMap(d => d.shots.filter(s => s.team === 'Us' && s.player === p && isZone(s.startZone) && zoneRow(s.startZone) === 0).map(s => ({ d, s })));
    const lastBy = ds.filter(d => d.lastShot && d.lastShot.team === 'Us' && d.lastShot.player === p && VOLLEYS.includes(d.lastShot.type));
    net[p] = { netShots: shots.length, rallies: [...new Set(shots.map(x => x.d.id))], volleyWinners: ids(lastBy.filter(d => won(d) && isZone(d.lastShot.endZone))), volleyErrors: ids(lastBy.filter(d => !won(d) && failed(d.lastShot))) };
  }
  const usShotRallies = ds.filter(d => d.shots.some(s => s.team === 'Us'));
  const involved = usShotRallies.filter(d => d.shots.some(s => s.team === 'Us' && s.role === '前衛'));
  // 後衛：底線抽球、方向分布、高吊球比例、失誤
  const usShots = ds.flatMap(d => d.shots.filter(s => s.team === 'Us').map(s => ({ d, s })));
  const drives = usShots.filter(x => DRIVES.includes(x.s.type));
  const dir = {}; for (const x of drives) { const k = x.s.direction || '未知'; (dir[k] ||= []).push(x.d.id); }
  const back = {
    drives: drives.length, driveRallies: [...new Set(drives.map(x => x.d.id))], direction: dir,
    lobShare: ratio(usShots.filter(x => x.s.type === LOB).length, usShots.length, [...new Set(usShots.filter(x => x.s.type === LOB).map(x => x.d.id))], [], SMALL),
    errors: ids(ds.filter(d => !won(d) && d.lastShot?.team === 'Us' && DRIVES.concat([LOB, '中高球（半高球）', '切球短球']).includes(d.lastShot.type) && failed(d.lastShot))),
  };
  const zones = Object.fromEntries(TEAMS.map(t => [t, Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map(z => [z, { n: 0, won: 0, ids: [] }]))]));
  for (const d of ds) d.shots.forEach((s, k) => {
    if (!s.team || !isZone(s.endZone)) return;
    const c = zones[s.team][s.endZone]; c.n++; if (!c.ids.includes(d.id)) c.ids.push(d.id);
    if (k === d.shots.length - 1 && W(d) === s.team) c.won++;
  });
  const lengths = RALLY_BINS.map(b => { const a = ds.filter(d => binOf([b], d.total)); return { bin: binLabel(b), n: a.length, ids: ids(a), win: R(ids(a.filter(won)), ids(a)) }; });
  const reasons = { Us: {}, Opp: {} };
  for (const d of ds) { const loser = W(d) === 'Us' ? 'Opp' : 'Us'; const k = d.errorReason.v || (d.endType.v === '主動得分' ? '對方主動得分' : '未填'); (reasons[loser][k] ||= []).push(d.id); }
  const keyPlayers = {};
  for (const d of ds.filter(x => W(x) === 'Opp' && x.keyPlayer.v)) (keyPlayers[d.keyPlayer.v] ||= []).push(d.id);
  const formation = Object.fromEntries(FORMATIONS.map(f => { const a = ds.filter(d => d.formation.Us.v === f); return [f, R(ids(a.filter(won)), ids(a))]; }));
  return { filter, overview, serve, receive, key, net, netInvolvement: R(ids(involved), ids(usShotRallies)), back, zones, lengths, reasons, keyPlayers, formation, doubles: dbl };
}
