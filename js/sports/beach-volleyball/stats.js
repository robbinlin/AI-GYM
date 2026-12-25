// 沙灘排球記分表的統計（docs/beach-volleyball/SPEC.md 6.1）。純函式，Node 可直接測。
// 所有比率同時給分子分母（ratio：{ n, d, p, small, ids, all }）；分母 < 5 標「樣本少」。
import { ratio } from '../shared/ratio.js';
import { scoreTimeline, scoringOf, targetOf, other, teamOfPlayer } from './rules.js';

export const SMALL = 5;
const R = (n, d, ids = [], all = []) => ratio(n, d, ids, all, SMALL);
const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const k = (t) => (t === 'Us' ? 'us' : 'opp');

/** 把回合與推算結果配在一起，套上篩選。filter：{ set, side, late } */
export function rows(match, filter = {}) {
  const tl = scoreTimeline(match);
  const sc = scoringOf(match);
  return (match.rallies ?? []).map((r, i) => ({ r, d: tl[i] })).filter(({ r, d }) => {
    if (!d.counted) return false;
    if (filter.set != null && d.set !== filter.set) return false;
    if (filter.side != null && d.usSide !== filter.side) return false;
    if (filter.late) { const t = targetOf(sc, d.set); if (Math.max(d.scoreBefore.us, d.scoreBefore.opp) < t - 5) return false; }
    return true;
  });
}

export function computeStats(match, filter = {}) {
  const all = rows(match, filter);
  const tlAll = scoreTimeline(match);
  const players = { Us: (match.meta?.us?.players ?? []).map(p => p.id), Opp: (match.meta?.opp?.players ?? []).map(p => p.id) };
  const ids = (list) => list.map(x => x.r.id);

  // ---- 總覽 ----
  const setsSeen = [...new Set(tlAll.filter(d => d.counted).map(d => d.set))];
  const setScores = setsSeen.map(no => { const last = [...tlAll].reverse().find(d => d.set === no && d.counted); return { set: no, us: last.scoreAfter.us, opp: last.scoreAfter.opp, winner: last.setWinner }; });
  const durs = all.map(x => (x.r.tEnd != null && x.r.tStart != null ? x.r.tEnd - x.r.tStart : null)).filter(v => v != null && v >= 0);
  const longestRun = { Us: 0, Opp: 0 };
  let cur = null, run = 0, lastSet = null;
  for (const { r, d } of all) {
    if (d.set !== lastSet) { cur = null; run = 0; lastSet = d.set; }
    if (r.winner === cur) run++; else { cur = r.winner; run = 1; }
    longestRun[cur] = Math.max(longestRun[cur], run);
  }
  const overview = { setScores, rallies: all.length, avgDuration: avg(durs), longestRun };

  // ---- 接發球輪得分率（sideout）與發球輪得分率（break） ----
  const sideout = {}, breakPt = {};
  for (const t of ['Us', 'Opp']) {
    const recv = all.filter(x => x.d.serveTeam !== t), won = recv.filter(x => x.r.winner === t);
    sideout[t] = { team: R(won.length, recv.length, ids(won), ids(recv)), byReceiver: {} };
    for (const p of players[t]) {
      const rp = recv.filter(x => x.r.receiver === p), wp = rp.filter(x => x.r.winner === t);
      sideout[t].byReceiver[p] = R(wp.length, rp.length, ids(wp), ids(rp));
    }
    const srv = all.filter(x => x.d.serveTeam === t), sw = srv.filter(x => x.r.winner === t);
    breakPt[t] = { team: R(sw.length, srv.length, ids(sw), ids(srv)), byServer: {} };
    for (const p of players[t]) {
      const sp = srv.filter(x => x.d.server === p), spw = sp.filter(x => x.r.winner === t);
      breakPt[t].byServer[p] = R(spw.length, sp.length, ids(spw), ids(sp));
    }
  }

  // ---- 發球 ----
  const serve = {};
  for (const t of ['Us', 'Opp']) for (const p of players[t]) {
    const sp = all.filter(x => x.d.serveTeam === t && x.d.server === p);
    const aces = sp.filter(x => x.r.endType === '發球得分' && x.r.winner === t);
    const errs = sp.filter(x => x.r.endType === '發球失誤' && x.r.winner !== t);
    // 每個發球輪連得幾分
    const turns = new Map();
    for (const x of sp) { const key = `${x.d.set}:${x.d.serviceTurn}`; turns.set(key, (turns.get(key) ?? 0) + (x.r.winner === t ? 1 : 0)); }
    const kinds = {};
    for (const x of sp) if (x.r.serveKind) kinds[x.r.serveKind] = (kinds[x.r.serveKind] ?? 0) + 1;
    serve[p] = { team: t, serves: sp.length, aces: R(aces.length, sp.length, ids(aces), ids(sp)), errors: R(errs.length, sp.length, ids(errs), ids(sp)), turns: turns.size, avgPointsPerTurn: turns.size ? [...turns.values()].reduce((a, b) => a + b, 0) / turns.size : null, kinds };
  }

  // ---- 發球找誰：t 發球時，對方兩人各接了幾球、各自的接發球輪得分率 ----
  const targeting = {};
  for (const t of ['Us', 'Opp']) {
    const srv = all.filter(x => x.d.serveTeam === t && x.r.receiver);
    targeting[t] = {};
    for (const p of players[other(t)]) {
      const rp = srv.filter(x => x.r.receiver === p), so = rp.filter(x => x.r.winner === other(t));
      targeting[t][p] = { share: R(rp.length, srv.length, ids(rp), ids(srv)), sideout: R(so.length, rp.length, ids(so), ids(rp)) };
    }
  }

  // ---- 進攻 ----
  const attack = {};
  for (const t of ['Us', 'Opp']) for (const p of players[t]) {
    const ap = all.filter(x => x.r.attacker === p);
    const kills = ap.filter(x => x.r.endType === '攻擊得分' && x.r.winner === t);
    const errs = ap.filter(x => x.r.endType === '攻擊失誤' && x.r.winner !== t);
    const blocked = ap.filter(x => x.r.endType === '攔網得分' && x.r.winner !== t);
    const byKind = {}, byDir = {};
    for (const x of ap) {
      if (x.r.attackKind) { const b = (byKind[x.r.attackKind] ??= { n: 0, kills: 0 }); b.n++; if (kills.includes(x)) b.kills++; }
      if (x.r.attackDir) byDir[x.r.attackDir] = (byDir[x.r.attackDir] ?? 0) + 1;
    }
    attack[p] = {
      team: t, attempts: ap.length, kills: R(kills.length, ap.length, ids(kills), ids(ap)), errors: R(errs.length, ap.length, ids(errs), ids(ap)),
      blocked: R(blocked.length, ap.length, ids(blocked), ids(ap)),
      efficiency: ap.length ? (kills.length - errs.length - blocked.length) / ap.length : null, small: ap.length < SMALL, byKind, byDir,
    };
  }

  // ---- 攔網、得失分來源 ----
  const blocks = {};
  for (const t of ['Us', 'Opp']) { const b = all.filter(x => x.r.endType === '攔網得分' && x.r.winner === t); blocks[t] = { n: b.length, ids: ids(b) }; }
  const sources = { won: {}, lost: {} };
  for (const x of all) { const e = x.r.endType ?? '未記'; const o = x.r.winner === 'Us' ? sources.won : sources.lost; o[e] = (o[e] ?? 0) + 1; }

  // ---- 哪一邊（需要 usSideAtStart） ----
  const sides = {};
  for (const x of all) { const s = x.d.usSide; if (!s) continue; const o = (sides[s] ??= { won: [], all: [] }); o.all.push(x.r.id); if (x.r.winner === 'Us') o.won.push(x.r.id); }
  const sideRates = Object.fromEntries(Object.entries(sides).map(([s, o]) => [s, R(o.won.length, o.all.length, o.won, o.all)]));

  // ---- 分段：每次換邊之間的得分；局末 ----
  const segments = [];
  let seg = null;
  for (const { r, d } of rows(match, { set: filter.set })) {
    if (!seg || seg.set !== d.set) { seg = { set: d.set, from: d.scoreBefore, us: 0, opp: 0 }; segments.push(seg); }
    seg[k(r.winner)]++;
    if (d.switchAfter) seg = null;
  }
  const late = rows(match, { ...filter, late: true }), lateWon = late.filter(x => x.r.winner === 'Us');
  return { overview, sideout, breakPt, serve, targeting, attack, blocks, sources, sides: sideRates, segments, late: R(lateWon.length, late.length, ids(lateWon), ids(late)), filter };
}

export { teamOfPlayer };
