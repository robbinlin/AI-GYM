// 統計（規格 6.3）：computeStats(match, filter)。所有比率同時給分子、分母與回合 id（介面點數字看回合清單）。
// 只用使用者存的得分方與結局（手動確認過的值）；比賽結束之後才記的回合、重發回合不計入。
import { isDoubles, SHOT_BINS, shotBin, PHASES, groupOf, other, DEFAULTS, ALL_SHOT_TYPES, playersOf, TEAMS } from './vocab.js';
import { ratio as sharedRatio } from '../shared/ratio.js';
import { isZone, zoneCol, sideFor, rowName, SIDE_NAMES } from './zones.js';
import { scoreTimeline, gameScores } from './rules.js';
import { deriveMatch, handOf } from './derive.js';

/** 比例：{ n, d, p, small, ids }（ids＝分子的回合 id，all＝分母的回合 id）。 */
export const ratio = (n, d, ids = [], all = [], small = DEFAULTS.smallSample) => sharedRatio(n, d, ids, all, small);
const R = () => ({ n: 0, d: 0, ids: [], all: [] });
const fin = (c) => ratio(c.n, c.d, c.ids, c.all);
const hit = (c, ok, id) => { c.d++; c.all.push(id); if (ok) { c.n++; c.ids.push(id); } };
const avg = (a) => (a.length ? a.reduce((x, v) => x + v, 0) / a.length : null);
const max = (a) => (a.length ? Math.max(...a) : null);
const pcode = (p) => (p ? `${p.team}_${p.player}` : null);
const isErr = (z) => z === 'OUT' || z === 'NET';

/**
 * filter：{ game: 局數|null, keyOnly: 只看關鍵分, serve: 'Us'（我方發球輪）|'Opp'（接發輪）|null, player: 'Us_A' 等|null（只看這位球員發球、接發或有擊球的回合） }
 * 回傳每個區塊的統計；說明見各區塊的註解。
 */
export function computeStats(match, filter = {}) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const tl = scoreTimeline(match);
  const all = deriveMatch(match, tl);
  const inFilter = (d) => {
    const e = d.tl;
    if (filter.game != null && e.game !== filter.game) return false;
    if (filter.keyOnly && !e.isKeyPoint) return false;
    if (filter.serve && e.serveTeam !== filter.serve) return false;
    if (filter.player) {
      const involved = pcode(e.server) === filter.player || pcode(e.receiver) === filter.player || d.shots.some(s => s.hitterCode === filter.player);
      if (!involved) return false;
    }
    return true;
  };
  // 計分的回合：point／penalty、有存得分方、不在比賽結束之後
  const scored = all.filter(d => d.tl.counts || (d.tl.scoreKnown === false && match.rallies[d.index].winner && match.rallies[d.index].kind !== 'let'))
    .filter(d => !d.tl.afterMatch).filter(inFilter);
  const W = (d) => match.rallies[d.index].winner;
  const ET = (d) => match.rallies[d.index].endType;
  const ER = (d) => match.rallies[d.index].errorReason;
  const usWon = (d) => W(d) === 'Us';

  // ---------- 總覽 ----------
  const totals = scored.map(d => d.total).filter(Number.isFinite);
  const durs = scored.map(d => d.duration).filter(Number.isFinite);
  const won = { 主動得分: 0, 對方受迫失誤: 0, 對方非受迫失誤: 0, 判罰: 0, 未填: 0, total: 0 };
  const lost = { 對方主動得分: 0, 我方受迫失誤: 0, 我方非受迫失誤: 0, 判罰: 0, 未填: 0, total: 0 };
  for (const d of scored) {
    const r = match.rallies[d.index];
    const et = ET(d);
    const box = usWon(d) ? won : lost;
    box.total++;
    if (r.kind === 'penalty') { box['判罰']++; continue; }
    if (usWon(d)) won[et === '主動得分' ? '主動得分' : et === '受迫失誤' ? '對方受迫失誤' : et === '非受迫失誤' ? '對方非受迫失誤' : '未填']++;
    else lost[et === '主動得分' ? '對方主動得分' : et === '受迫失誤' ? '我方受迫失誤' : et === '非受迫失誤' ? '我方非受迫失誤' : '未填']++;
  }
  const overview = {
    games: gameScores(match, tl), rallies: scored.length, lets: all.filter(d => d.tl.kind === 'let' && inFilter(d)).length,
    shots: { avg: avg(totals), max: max(totals), n: totals.length },
    duration: { avg: avg(durs), max: max(durs), n: durs.length },
    won, lost, usWin: (() => { const c = R(); for (const d of scored) hit(c, usWon(d), d.id); return fin(c); })(),
  };

  // ---------- 回合長度 ----------
  const lengths = SHOT_BINS.map(b => {
    const c = R();
    for (const d of scored) if (shotBin(d.total) === b.id) hit(c, usWon(d), d.id);
    return { id: b.id, count: c.d, usWin: fin(c) };
  });

  // ---------- 三段法 ----------
  const phased = scored.filter(d => d.phases.how !== 'none');
  const phases = {};
  for (const t of TEAMS) {
    phases[t] = {};
    const denom = phased.length;
    for (const ph of PHASES) {
      const Wd = phased.filter(d => d.phases[t] === ph && W(d) === t), Ld = phased.filter(d => d.phases[t] === ph && W(d) !== t);
      phases[t][ph] = {
        W: Wd.length, L: Ld.length,
        rate: ratio(Wd.length, Wd.length + Ld.length, Wd.map(d => d.id), [...Wd, ...Ld].map(d => d.id)),
        usage: ratio(Wd.length + Ld.length, denom, [...Wd, ...Ld].map(d => d.id), phased.map(d => d.id)),
      };
    }
  }
  const unphased = scored.length - phased.length;

  // ---------- 發球 ----------
  // 判罰一分沒有發球，不算進發球輪／接發輪的統計（第 1 輪審查第 13 項）
  const serveRallies = (team) => scored.filter(d => d.tl.serveTeam === team && match.rallies[d.index].kind !== 'penalty');
  const serve = { win: {}, byServer: {}, byServeNo: {}, types: [], direct: null, faults: null, third: null, thirdWin: null };
  for (const t of TEAMS) { const c = R(); for (const d of serveRallies(t)) hit(c, W(d) === t, d.id); serve.win[t] = fin(c); }
  for (const t of TEAMS) for (const p of playersOf(t, disc)) {
    const c = R(); const code = `${t}_${p}`;
    for (const d of serveRallies(t)) if (pcode(d.tl.server) === code) hit(c, W(d) === t, d.id);
    serve.byServer[code] = fin(c);
  }
  // 這一輪的第幾球：1 到 serveEvery（21 分制每人 5 球；第 1 輪審查第 12 項）
  const serveEvery = match.meta.scoring?.serveEvery ?? 2;
  for (let no = 1; no <= serveEvery; no++) { const c = R(); for (const d of serveRallies('Us')) if (d.tl.serveNo === no) hit(c, usWon(d), d.id); serve.byServeNo[no] = fin(c); }
  // 發球旋轉 × 長短 × 落點欄（我方發球）
  const typeMap = new Map();
  const usServe = serveRallies('Us').filter(d => d.shots.length);
  for (const d of usServe) {
    const s = d.shots[0];
    const k = `${s.type ?? '未填'}|${s.serveLength ?? '—'}|${isZone(s.endZone) ? sideFor(s.endZone, handOf(match, s.receiver)) : '—'}`;
    if (!typeMap.has(k)) typeMap.set(k, R());
    hit(typeMap.get(k), usWon(d), d.id);
  }
  serve.types = [...typeMap.entries()].map(([k, c]) => { const [type, length, side] = k.split('|'); return { type, length, side, count: c.d, win: fin(c) }; }).sort((a, b) => b.count - a.count);
  { // 直接得分：對方接發失誤（第 2 拍出界／下網）或沒碰到（只有 1 拍且落在界內）
    const c = R(), f = R();
    for (const d of usServe) {
      const n = d.shots.length, last = d.shots[n - 1];
      hit(c, usWon(d) && ((n === 1 && isZone(last.endZone)) || (n === 2 && isErr(last.endZone))), d.id);
      hit(f, n === 1 && isErr(last.endZone), d.id);
    }
    serve.direct = fin(c); serve.faults = fin(f);
  }
  { // 第 3 拍搶攻：我方發球、有第 3 拍且填了技術
    const c = R(), w = R();
    for (const d of usServe) {
      const s3 = d.shots[2];
      if (!s3 || !s3.type) continue;
      const atk = groupOf(s3.type, 3) === 'attack';
      hit(c, atk, d.id);
      if (atk) hit(w, usWon(d), d.id);
    }
    serve.third = fin(c); serve.thirdWin = fin(w);
  }

  // ---------- 接發球 ----------
  const recv = { win: null, types: [], errors: null, attacked: null };
  { const c = R(); for (const d of serveRallies('Opp')) hit(c, usWon(d), d.id); recv.win = fin(c); }
  const recvRallies = serveRallies('Opp').filter(d => d.shots.length >= 2);
  const rmap = new Map();
  for (const d of recvRallies) { const k = d.shots[1].type ?? '未填'; if (!rmap.has(k)) rmap.set(k, R()); hit(rmap.get(k), usWon(d), d.id); }
  recv.types = [...rmap.entries()].map(([type, c]) => ({ type, count: c.d, win: fin(c) })).sort((a, b) => b.count - a.count);
  { const c = R(); for (const d of recvRallies) hit(c, d.shots.length === 2 && isErr(d.shots[1].endZone), d.id); recv.errors = fin(c); }
  { const c = R(); for (const d of recvRallies) { const s3 = d.shots[2]; if (!s3 || !s3.type) continue; hit(c, groupOf(s3.type, 3) === 'attack', d.id); } recv.attacked = fin(c); }

  // ---------- 技術 ----------
  const tech = {};
  for (const t of TEAMS) tech[t] = [];
  const tmap = new Map();
  for (const d of scored) {
    d.shots.forEach((s, k) => {
      if (!s.hitter) return;
      const key = `${s.hitter.team}|${s.type ?? '未填'}|${s.hand ?? '—'}`;
      if (!tmap.has(key)) tmap.set(key, { count: 0, wins: 0, errors: 0, ids: [] });
      const o = tmap.get(key);
      o.count++; o.ids.push(d.id);
      if (d.winShot === k) o.wins++;
      if (k === d.shots.length - 1 && isErr(s.endZone)) o.errors++;
    });
  }
  for (const [key, o] of tmap) { const [team, type, hand] = key.split('|'); tech[team].push({ type, hand, ...o }); }
  for (const t of TEAMS) tech[t].sort((a, b) => b.count - a.count || ALL_SHOT_TYPES.indexOf(a.type) - ALL_SHOT_TYPES.indexOf(b.type));

  // ---------- 落點 ----------
  const place = {};
  for (const t of TEAMS) {
    const zones = {}; for (let z = 1; z <= 9; z++) zones[z] = { count: 0, wins: 0 };
    const sides = Object.fromEntries(SIDE_NAMES.map(s => [s, { count: 0, wins: 0 }]));
    const rows = { 短: { count: 0, wins: 0 }, 半出台: { count: 0, wins: 0 }, 長: { count: 0, wins: 0 } };
    let out = 0, net = 0;
    for (const d of scored) d.shots.forEach((s, k) => {
      if (s.hitter?.team !== t) return;
      if (s.endZone === 'OUT') { out++; return; }
      if (s.endZone === 'NET') { net++; return; }
      if (!isZone(s.endZone)) return;
      const w = d.winShot === k ? 1 : 0;
      zones[s.endZone].count++; zones[s.endZone].wins += w;
      const sd = sideFor(s.endZone, handOf(match, s.receiver));
      sides[sd].count++; sides[sd].wins += w;
      const rn = rowName(s.endZone); rows[rn].count++; rows[rn].wins += w;
    });
    place[t] = { zones, sides, rows, out, net };
  }

  // ---------- 正反手（每位球員） ----------
  const hands = {};
  for (const t of TEAMS) for (const p of playersOf(t, disc)) {
    const code = `${t}_${p}`;
    const o = { FH: { count: 0, wins: 0, errors: 0 }, BH: { count: 0, wins: 0, errors: 0 }, none: 0 };
    for (const d of scored) d.shots.forEach((s, k) => {
      if (s.hitterCode !== code) return;
      if (s.hand !== 'FH' && s.hand !== 'BH') { o.none++; return; }
      o[s.hand].count++;
      if (d.winShot === k) o[s.hand].wins++;
      if (k === d.shots.length - 1 && isErr(s.endZone)) o[s.hand].errors++;
    });
    const tot = o.FH.count + o.BH.count;
    o.fhShare = ratio(o.FH.count, tot); o.bhShare = ratio(o.BH.count, tot);
    hands[code] = o;
  }

  // ---------- 關鍵分 ----------
  const keyPoint = {};
  for (const [k, pred] of [['key', (d) => d.tl.isKeyPoint], ['other', (d) => !d.tl.isKeyPoint]]) {
    const c = R(), u = R();
    for (const d of scored.filter(pred)) { hit(c, usWon(d), d.id); hit(u, !usWon(d) && ET(d) === '非受迫失誤', d.id); }
    keyPoint[k] = { win: fin(c), unforced: fin(u) };
  }
  { const c = R(); for (const d of scored) if (d.tl.gamePointFor === 'Us') hit(c, usWon(d), d.id); keyPoint.gamePointUs = fin(c); }
  { const c = R(); for (const d of scored) if (d.tl.matchPointFor === 'Us') hit(c, usWon(d), d.id); keyPoint.matchPointUs = fin(c); }
  { const c = R(); for (const d of scored) if (d.tl.gamePointFor === 'Opp') hit(c, usWon(d), d.id); keyPoint.gamePointOppSaved = fin(c); }

  // ---------- 連續得失分（依回合順序，篩選後的） ----------
  let runW = 0, runL = 0, bestW = 0, bestL = 0, lastGame = null;
  for (const d of scored) {
    if (d.tl.game !== lastGame) { runW = 0; runL = 0; lastGame = d.tl.game; }
    if (usWon(d)) { runW++; runL = 0; } else { runL++; runW = 0; }
    bestW = Math.max(bestW, runW); bestL = Math.max(bestL, runL);
  }
  const streaks = { win: bestW, loss: bestL };

  // ---------- 失分原因（我方失分） ----------
  const errorReasons = {};
  for (const d of scored.filter(d => !usWon(d))) {
    const k = ET(d) === '主動得分' ? '對方主動得分' : ER(d) ?? '未填';
    if (!errorReasons[k]) errorReasons[k] = R();
    errorReasons[k].n++; errorReasons[k].ids.push(d.id);
  }
  for (const k of Object.keys(errorReasons)) { const c = errorReasons[k]; errorReasons[k] = ratio(c.n, lost.total, c.ids); }

  // ---------- 雙打 ----------
  let doubles = null;
  if (dbl) {
    const combos = {};
    for (const s of ['A', 'B']) for (const r of ['1', '2']) { combos[`Us_${s}→Opp_${r}`] = R(); combos[`Opp_${r}→Us_${s}`] = R(); }
    for (const d of scored) {
      if (match.rallies[d.index].kind === 'penalty') continue;
      const k = `${pcode(d.tl.server)}→${pcode(d.tl.receiver)}`;
      if (combos[k]) hit(combos[k], usWon(d), d.id);
    }
    const players = {};
    for (const t of TEAMS) for (const p of playersOf(t, disc)) {
      const code = `${t}_${p}`;
      let wins = 0, errors = 0;
      for (const d of scored) d.shots.forEach((s, k) => { if (s.hitterCode !== code) return; if (d.winShot === k) wins++; if (k === d.shots.length - 1 && isErr(s.endZone)) errors++; });
      players[code] = { wins, errors };
    }
    doubles = { combos: Object.fromEntries(Object.entries(combos).map(([k, c]) => [k, fin(c)])), players };
  }

  return { filter: { ...filter }, overview, lengths, phases, unphased, serve, receive: recv, tech, place, hands, keyPoint, streaks, errorReasons, doubles, ids: scored.map(d => d.id) };
}
export { other, zoneCol };
