// 羽球統計（規格第 6 節）：從推導後的回合算出總覽、回合長度、與回答教練問題的各項指標。
// 每個比率都同時給分子、分母、以及分子／分母各是哪些回合（ids、all），介面可以點回對應回合；
// 分母小於 smallSample（預設 5）時 small＝true，介面標示「樣本少」。
// 只統計「已記完」（存了得分方）的回合，和 rules.js 推進比分的依據一致；比賽分出勝負後才記的回合照樣算進來（rules.js 會標示 afterMatch）。
import { isDoubles, playersOf, hitterCode, SHOT_BINS, shotBin, DEFAULTS, DIRECTIONS } from './vocab.js';
import { ZONES, zoneRow } from './zones.js';
import { deriveMatch } from './derive.js';
import { gameScores, serverInfoStr, receiverInfoStr, scoreTimeline } from './rules.js';

/** 比率物件。ids＝分子的回合 id，all＝分母的回合 id（以回合為單位時）。 */
export function ratio(n, d, ids = [], all = [], small = DEFAULTS.smallSample) {
  return { n, d, p: d ? n / d : null, small: d < small, ids, all };
}

const avg = (a) => (a.length ? a.reduce((x, v) => x + v, 0) / a.length : null);
const max = (a) => (a.length ? Math.max(...a) : null);

/**
 * filter：{ game: 局數|null, keyOnly: 只看關鍵分, serve: 'Us'（我方發球局）|'Opp'（接發局）|null }
 * opts：{ longRally（多拍門檻，預設 11）, targetedRun（被針對門檻，預設 4）, smallSample（預設 5） }
 */
export function computeStats(match, filter = {}, opts = {}) {
  const longRally = opts.longRally ?? DEFAULTS.longRally;
  const thr = opts.targetedRun ?? DEFAULTS.targetedRun;
  const small = opts.smallSample ?? DEFAULTS.smallSample;
  const R = (n, d, ids, all) => ratio(n, d, ids, all, small);
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const tl = scoreTimeline(match);
  const all = deriveMatch(match, { targetedRun: thr });
  const pass = (x) => x.tl.complete && (filter.game == null || x.tl.game === filter.game) && (!filter.keyOnly || x.tl.isKeyPoint) && (!filter.serve || x.tl.serveTeam === filter.serve);
  const set = all.filter(pass);
  const won = set.filter(x => x.winner.v === 'Us'), lost = set.filter(x => x.winner.v === 'Opp');
  const ids = (a) => a.map(x => x.id);
  /** 在 base 裡符合 cond 的比率（以回合為單位）。 */
  const rr = (base, cond) => { const hit = base.filter(cond); return R(hit.length, base.length, ids(hit), ids(base)); };
  const usWin = (x) => x.winner.v === 'Us';
  const usUE = (x) => x.winner.v === 'Opp' && x.endType.v === '非受迫失誤';
  const withShots = set.filter(x => x.shots.length);

  // ---------- 6.1 總覽 ----------
  const totals = set.map(x => x.total).filter(Number.isFinite);
  const durs = set.map(x => x.duration).filter(Number.isFinite);
  const bucket = (arr, keyOf, keys) => { const o = Object.fromEntries(keys.map(k => [k, 0])); for (const x of arr) o[keyOf(x)]++; return o; };
  const overview = {
    games: gameScores(match, tl),
    rallies: set.length,
    shots: { avg: avg(totals), max: max(totals), n: totals.length },
    duration: { avg: avg(durs), max: max(durs), n: durs.length },
    won: { total: won.length, ...bucket(won, x => ({ 主動得分: '主動得分', 受迫失誤: '對方受迫失誤', 非受迫失誤: '對方非受迫失誤' }[x.endType.v] || '未填'), ['主動得分', '對方受迫失誤', '對方非受迫失誤', '未填']) },
    lost: { total: lost.length, ...bucket(lost, x => ({ 主動得分: '對方主動得分', 受迫失誤: '我方受迫失誤', 非受迫失誤: '我方非受迫失誤' }[x.endType.v] || '未填'), ['對方主動得分', '我方受迫失誤', '我方非受迫失誤', '未填']) },
  };

  // ---------- 6.2 回合長度 ----------
  const bins = SHOT_BINS.map(b => { const inBin = set.filter(x => shotBin(x.total) === b.id); return { id: b.id, rallies: inBin.length, win: rr(inBin, usWin) }; });

  // ---------- 6.3 指標 ----------
  const serveWin = { Us: rr(set.filter(x => x.tl.serveTeam === 'Us'), usWin), Opp: rr(set.filter(x => x.tl.serveTeam === 'Opp'), usWin) };
  const groupRatio = (base, keyOf) => {
    const keys = [...new Set(base.map(keyOf))].sort();
    return Object.fromEntries(keys.map(k => [k, rr(base.filter(x => keyOf(x) === k), usWin)]));
  };
  const byServer = {
    serve: groupRatio(set.filter(x => x.tl.serveTeam === 'Us'), x => serverInfoStr(x.tl)),
    receive: groupRatio(set.filter(x => x.tl.serveTeam === 'Opp'), x => receiverInfoStr(x.tl)),
  };
  const kp = set.filter(x => x.tl.isKeyPoint), nk = set.filter(x => !x.tl.isKeyPoint);
  const keyPoint = { key: { win: rr(kp, usWin), ue: rr(kp, usUE) }, other: { win: rr(nk, usWin), ue: rr(nk, usUE) } };
  // 多拍後的下一分：前一回合（同一局、已記完）總拍數 ≥ 門檻
  const afterLongOf = (x) => { const p = all[x.index - 1]; return !!(p && p.winner.v && p.tl.game === x.tl.game && Number.isFinite(p.total) && p.total >= longRally); };
  const afterLong = { threshold: longRally, after: { ue: rr(set.filter(afterLongOf), usUE) }, other: { ue: rr(set.filter(x => !afterLongOf(x)), usUE) } };
  const dist = (base, keyOf) => {
    const keys = [...new Set(base.map(keyOf))];
    return Object.fromEntries(keys.map(k => [k, rr(base, x => keyOf(x) === k)]));
  };
  // 對方主動得分而且沒填的，歸在「對方主動得分」，不算「未填」
  const orNone = (v, x) => v || (x.endType.v === '主動得分' ? '對方主動得分' : '未填');
  const errorReasons = dist(lost, x => orNone(x.errorReason.v, x));
  const keyPlayers = dbl ? dist(lost, x => orNone(x.keyPlayer.v, x)) : null;

  // 逐拍的指標（只看有逐拍的回合）
  // 每一拍包成 { x（回合）, s（推導後的拍）, k（拍的索引） }
  const shotsOf = (team) => withShots.flatMap(x => x.shots.map((s, k) => ({ x, s, k })).filter(o => o.s.team === team));
  const usShots = shotsOf('Us');
  const isLast = (o) => o.k === o.x.shots.length - 1;
  // 是不是「得分的那一拍」（定義見 derive.js 的 winningShotIndex）
  const lastWin = (o) => o.x.winShot === o.k;
  const shotRatio = (base, cond) => { const hit = base.filter(cond); return R(hit.length, base.length, [...new Set(hit.map(o => o.x.id))], [...new Set(base.map(o => o.x.id))]); };
  // 重殺直接得分率：我方的重殺裡，是「得分的那一拍」的比例
  const smash = shotRatio(usShots.filter(o => o.s.type === '重殺'), lastWin);
  // 點殺／劈吊／滑板的助攻率：我方的下一次擊球（k+2）就是「得分的那一拍」
  const setup = usShots.filter(o => ['點殺', '劈吊', '滑板'].includes(o.s.type));
  const assist = shotRatio(setup, o => o.x.winShot === o.k + 2);
  // 附帶：這一拍本身就是「得分的那一拍」（不算在助攻率裡）
  const setupDirect = shotRatio(setup, lastWin);

  const perTeam = (fn) => Object.fromEntries(['Us', 'Opp'].map(t => [t, fn(shotsOf(t), t)]));
  const byType = perTeam((arr) => {
    const o = {};
    for (const it of arr) {
      const k = it.s.type || '未填';
      o[k] ??= { count: 0, win: 0, err: 0 };
      o[k].count++;
      if (lastWin(it)) o[k].win++;
      if (isLast(it) && (it.s.endZone === 'OUT' || it.s.endZone === 'NET')) o[k].err++;
    }
    return o;
  });
  const direction = perTeam((arr) => {
    const counts = Object.fromEntries(DIRECTIONS.map(d => [d, 0])), winning = Object.fromEntries(DIRECTIONS.map(d => [d, 0]));
    for (const it of arr) if (it.s.direction) { counts[it.s.direction]++; if (lastWin(it)) winning[it.s.direction]++; }
    return { counts, winning };
  });
  // 落點：我方擊球落在對方半場、對方擊球落在我方半場（都是接球方視角的區域）
  const landing = perTeam((arr) => {
    const zones = Object.fromEntries(ZONES.map(z => [z, { count: 0, win: 0 }]));
    let OUT = 0, NET = 0;
    for (const it of arr) {
      const z = it.s.endZone;
      if (z === 'OUT') OUT++; else if (z === 'NET') NET++;
      else if (zones[z]) { zones[z].count++; if (lastWin(it)) zones[z].win++; }
    }
    return { zones, OUT, NET };
  });
  // 前後場比例：每位球員擊球起點的前／中／後排
  const frontBack = {};
  for (const team of ['Us', 'Opp']) for (const p of playersOf(team, disc)) {
    const arr = shotsOf(team).filter(o => o.s.player === p && o.s.startZone);
    const row = (r) => shotRatio(arr, o => zoneRow(o.s.startZone) === r);
    frontBack[hitterCode(team, p)] = { front: row(0), mid: row(1), back: row(2) };
  }
  // 被針對（只有雙打）：每位球員「連續擊球 ≥ 門檻」的回合數、最長連續數、佔該隊擊球的比例
  let targeted = null;
  if (dbl) {
    targeted = {};
    for (const team of ['Us', 'Opp']) {
      const teamShots = shotsOf(team);
      for (const p of playersOf(team, disc)) {
        let maxRun = 0; const hitIds = [];
        for (const x of withShots) {
          let run = 0, best = 0;
          for (const s of x.shots) { if (s.team !== team) continue; run = s.player === p ? run + 1 : 0; best = Math.max(best, run); }
          maxRun = Math.max(maxRun, best);
          if (best >= thr) hitIds.push(x.id);
        }
        targeted[hitterCode(team, p)] = { rallies: hitIds.length, ids: hitIds, maxRun, share: shotRatio(teamShots, o => o.s.player === p) };
      }
    }
  }
  // 失去主動權的那一拍：我方失分（有逐拍）的回合裡，我方第一次「被動」是第幾拍
  const lostShots = lost.filter(x => x.shots.length);
  const lostInitiative = { rallies: lostShots.length, dist: {}, none: 0, ids: {} };
  for (const x of lostShots) {
    const f = x.shots.find(s => s.team === 'Us' && s.initiative === '被動');
    if (!f) { lostInitiative.none++; continue; }
    lostInitiative.dist[f.no] = (lostInitiative.dist[f.no] || 0) + 1;
    (lostInitiative.ids[f.no] ??= []).push(x.id);
  }
  // 攻守轉換：每回合平均 Transition_Cnt（只看有逐拍的回合），得分與失分回合並列
  const tr = (arr) => { const v = arr.map(x => x.transitions.count); const sum = v.reduce((a, b) => a + b, 0); return { sum, n: v.length, avg: v.length ? sum / v.length : null }; };
  const transitions = { all: tr(withShots), won: tr(withShots.filter(usWin)), lost: tr(withShots.filter(x => !usWin(x))) };

  return {
    filter: { game: filter.game ?? null, keyOnly: !!filter.keyOnly, serve: filter.serve ?? null },
    doubles: dbl, rallyIds: ids(set),
    overview, bins, serveWin, byServer, keyPoint, afterLong, errorReasons, keyPlayers,
    smash, assist, setupDirect, byType, direction, landing, frontBack, targeted, lostInitiative, transitions,
  };
}
