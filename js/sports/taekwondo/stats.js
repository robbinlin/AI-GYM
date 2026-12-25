// 跆拳道的統計（規格第 7 節）：computeStats(match, filter)。所有比率同時給分子分母與事件 id（ids：分子、all：分母）；分母 < 5 標「樣本少」。
// filter：{ round: 回合編號|null, side: 'chung'|'hong'|null }
import { ratio } from '../shared/ratio.js';
import { deriveEvents } from './derive.js';
import { SIDES, other, PUNCH, TECH_NAMES, LEGS, STANCES, SITUATIONS, GAMJEOM_REASONS } from './vocab.js';

const SMALL = 5;
const R = (n, d) => ratio(n.length, d.length, n, d, SMALL);
const by = () => ({ chung: [], hong: [] });

export function computeStats(match, filter = {}) {
  const { tl, rows } = deriveEvents(match);
  const inR = (r) => filter.round == null || r.e.round === filter.round;
  const all = rows.filter(r => inR(r) && !r.ignored);
  const sideOk = (s) => !filter.side || filter.side === s;
  const counted = all.filter(r => r.points > 0 || r.e.kind === 'adjust');
  const id = (r) => r.e.id;
  // 總覽
  const effective = tl.rounds.filter(r => filter.round == null || r.no === filter.round).map(r => r.effectiveSec).filter(v => v != null);
  const effSec = effective.length ? effective.reduce((a, b) => a + b, 0) : null;
  const totals = { chung: 0, hong: 0 };
  for (const r of counted) if (r.x.to) totals[r.x.to] += r.points;
  const overview = { rounds: tl.rounds.filter(r => r.played || r.over), result: tl.result, totals, effectiveSec: effSec, perMin: effSec ? { chung: totals.chung / (effSec / 60), hong: totals.hong / (effSec / 60) } : null };
  // 得分來源
  const sourceKey = (r) => {
    const e = r.e;
    if (e.kind === 'gamjeom') return 'gamjeom';
    if (e.kind === 'adjust') return 'adjust';
    if (e.kind !== 'score') return null;
    if (e.technique === PUNCH) return 'punch';
    if (e.target === 'head') return e.turning ? 'headTurn' : 'head';
    if (e.target === 'trunk') return e.turning ? 'trunkTurn' : 'trunk';
    return null;
  };
  const sources = {};
  for (const s of SIDES) {
    if (!sideOk(s)) continue;
    sources[s] = {};
    for (const k of ['punch', 'trunk', 'trunkTurn', 'head', 'headTurn', 'gamjeom', 'adjust']) sources[s][k] = { n: 0, pts: 0, ids: [] };
    for (const r of counted.filter(r => r.x.to === s)) { const k = sourceKey(r); if (!k) continue; const o = sources[s][k]; o.n++; o.pts += r.points; o.ids.push(id(r)); }
  }
  // 技術 × 部位
  const scores = all.filter(r => r.e.kind === 'score' && r.points > 0);
  const techTarget = {};
  for (const s of SIDES) {
    if (!sideOk(s)) continue;
    techTarget[s] = {};
    for (const t of TECH_NAMES) {
      const a = scores.filter(r => r.e.by === s && r.e.technique === t);
      if (!a.length) continue;
      techTarget[s][t] = { trunk: { n: a.filter(r => r.e.target === 'trunk').length, pts: a.filter(r => r.e.target === 'trunk').reduce((x, r) => x + r.points, 0), ids: a.filter(r => r.e.target === 'trunk').map(id) },
        head: { n: a.filter(r => r.e.target === 'head').length, pts: a.filter(r => r.e.target === 'head').reduce((x, r) => x + r.points, 0), ids: a.filter(r => r.e.target === 'head').map(id) } };
    }
  }
  // 頭部與轉身佔比（以分數計：分子分母都是分數，ids 是事件）
  const share = (s, f) => { const mine = scores.filter(r => r.e.by === s); const hit = mine.filter(f); return { ...ratio(hit.reduce((x, r) => x + r.points, 0), totals[s], hit.map(id), counted.filter(r => r.x.to === s).map(id), SMALL) }; };
  const headTurn = {};
  for (const s of SIDES) if (sideOk(s)) headTurn[s] = { head: share(s, r => r.e.target === 'head'), turning: share(s, r => r.e.turning === true) };
  // 左右腳、前後腳、情境（有填才算，附填寫率）
  const filled = (key, vals) => {
    const out = {};
    for (const s of SIDES) {
      if (!sideOk(s)) continue;
      const mine = scores.filter(r => r.e.by === s);
      out[s] = { fill: R(mine.filter(r => r.e[key] != null).map(id), mine.map(id)), by: Object.fromEntries(vals.map(v => { const a = mine.filter(r => r.e[key] === v); return [v, { n: a.length, pts: a.reduce((x, r) => x + r.points, 0), ids: a.map(id) }]; })) };
    }
    return out;
  };
  // 減分
  const gj = {};
  for (const s of SIDES) {
    if (!sideOk(s)) continue;
    const mine = all.filter(r => r.e.kind === 'gamjeom' && r.e.by === s);
    const reasons = {}; for (const r of mine) { const k = r.e.reason || '未填'; (reasons[k] ||= []).push(id(r)); }
    const phases = {}; for (const r of mine) { const k = r.phase || '沒有時鐘'; (phases[k] ||= []).push(id(r)); }
    const given = mine.reduce((x, r) => x + r.points, 0);
    gj[s] = { ids: mine.map(id), reasons, phases, shareOfOpp: ratio(given, totals[other(s)], mine.map(id), [], SMALL) };
  }
  void GAMJEOM_REASONS;
  // 時間：前中後段、每 30 秒
  const phases = {}, bins = {};
  for (const r of counted.filter(r => r.points > 0 && r.x.to && sideOk(r.x.to))) {
    const p = r.phase || '沒有時鐘'; (phases[p] ||= { chung: 0, hong: 0, ids: [] }); phases[p][r.x.to] += r.points; phases[p].ids.push(id(r));
    if (r.clock != null) { const b = Math.floor(r.clock / 30); (bins[b] ||= { chung: 0, hong: 0, ids: [] }); bins[b][r.x.to] += r.points; bins[b].ids.push(id(r)); }
  }
  // 走勢
  const trend = {};
  let leadChanges = [], maxLead = { chung: 0, hong: 0 }, longest = { side: null, n: 0, ids: [] }, curRun = { side: null, ids: [], round: null };
  for (const r of rows.filter(inR)) {
    (trend[r.e.round] ||= []).push({ id: id(r), clock: r.clock, diff: r.x.scoreAfter.chung - r.x.scoreAfter.hong, ignored: r.ignored });
    if (r.ignored) continue;
    if (r.leadChange) leadChanges.push(id(r));
    const d = r.x.scoreAfter.chung - r.x.scoreAfter.hong;
    if (d > maxLead.chung) maxLead.chung = d; if (-d > maxLead.hong) maxLead.hong = -d;
    if (r.points > 0 && r.x.to) {
      if (curRun.round !== r.e.round || curRun.side !== r.x.to) curRun = { side: r.x.to, ids: [], round: r.e.round };
      curRun.ids.push(id(r));
      if (curRun.ids.length > longest.n) longest = { side: curRun.side, n: curRun.ids.length, ids: [...curRun.ids] };
    }
  }
  // 先得分
  const firstR = tl.rounds.filter(rd => filter.round == null || rd.no === filter.round).map(rd => ({ rd, first: rows.find(r => r.e.round === rd.no && r.firstScore) })).filter(x => x.first && x.rd.winner);
  const firstWin = R(firstR.filter(x => x.first.x.to === x.rd.winner).map(x => x.first.e.id), firstR.map(x => x.first.e.id));
  firstWin.small = true;   // 一場只有 2–3 個回合，一律標樣本少
  // 得分率（trackAttempts）
  let attempts = null;
  if (match.meta.trackAttempts) {
    attempts = {};
    for (const s of SIDES) {
      if (!sideOk(s)) continue;
      attempts[s] = {};
      for (const t of TECH_NAMES) {
        const hit = scores.filter(r => r.e.by === s && r.e.technique === t), miss = all.filter(r => r.e.kind === 'attempt' && r.e.by === s && r.e.technique === t);
        if (hit.length || miss.length) attempts[s][t] = R(hit.map(id), [...hit, ...miss].map(id));
      }
      const n = scores.filter(r => r.e.by === s).length + all.filter(r => r.e.kind === 'attempt' && r.e.by === s).length;
      attempts[s].perMin = effSec ? n / (effSec / 60) : null;
    }
  }
  return { filter, overview, sources, techTarget, headTurn, legs: filled('leg', LEGS), stances: filled('stance', STANCES), situations: filled('situation', SITUATIONS), gamjeom: gj, phases, bins, trend, leadChanges, maxLead, longestRun: longest, firstWin, attempts };
}
