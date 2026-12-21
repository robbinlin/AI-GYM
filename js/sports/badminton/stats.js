// 羽球統計（規格第 6 節）：從推導後的回合算出總覽、回合長度、與回答教練問題的各項指標。
// 每個比率都同時給分子、分母、以及分子／分母各是哪些回合（ids、all），介面可以點回對應回合；
// 分母小於 smallSample（預設 5）時 small＝true，介面標示「樣本少」。
// 只統計「已記完」（存了得分方）的回合，和 rules.js 推進比分的依據一致；比賽分出勝負後才記的回合照樣算進來（rules.js 會標示 afterMatch）。
import { isDoubles, playersOf, hitterCode, SHOT_BINS, shotBin, DEFAULTS, DIRECTIONS } from './vocab.js';
import { ZONES, zoneRow } from './zones.js';
import { deriveMatch } from './derive.js';
import { gameScores, serverInfoStr, receiverInfoStr, scoreTimeline, startScoreOf } from './rules.js';
import { zoneAtPoint } from './replay.js';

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
  // 發球者或站位不知道（精華剪輯沒看到發球，字串是空的）的回合不分組
  const byServer = {
    serve: groupRatio(set.filter(x => x.tl.serveTeam === 'Us' && serverInfoStr(x.tl)), x => serverInfoStr(x.tl)),
    receive: groupRatio(set.filter(x => x.tl.serveTeam === 'Opp' && receiverInfoStr(x.tl)), x => receiverInfoStr(x.tl)),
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
    // 自動分析量到的球員位置（match.track）才有；沒有時為 null，其他數字不受影響
    movement: match.track ? movementStats(match, { rallyIds: ids(set) }) : null,
  };
}

// ---------- 移動統計（規格 11.5 第 6 項） ----------
export const MOVE_DEFAULTS = { maxStepGap: 0.45, vMax: 9, smoothN: 3 };

/**
 * 每位球員的移動距離、平均與最高速度（平滑後）、站位熱區（九宮格的停留時間比例）。資料來自 match.track（自動分析時只放
 * 主機位、信心高的樣本）。opts：{ rallyIds（只算這些回合的時間範圍；回合沒有時間時算全部）, maxStepGap（相鄰樣本超過這個秒數不連起來）, vMax（超過視為量測跳動，丟掉）}。
 * 回傳 { players: { 代碼: { distance（m）, time（s）, avgSpeed, maxSpeed（m/s）, samples, heat: { 1..9: 比例 }, heatN } }, rallies（用到幾個回合的時間）}；沒有 track 回傳 null。
 */
export function movementStats(match, opts = {}) {
  const tk = match.track;
  if (!tk || !tk.players) return null;
  const P = { ...MOVE_DEFAULTS, ...opts };
  const singles = !isDoubles(match.meta.discipline);
  const want = opts.rallyIds ? new Set(opts.rallyIds) : null;
  const wins = (match.rallies || []).filter(r => (!want || want.has(r.id)) && Number.isFinite(r.tStart) && Number.isFinite(r.tEnd)).map(r => [r.tStart, r.tEnd]);
  const useAll = !wins.length && !want;
  const inWin = (t) => useAll || wins.some(([a, b]) => t >= a - 1e-6 && t <= b + 1e-6);
  const players = {};
  for (const [code, arr0] of Object.entries(tk.players)) {
    const team = code.split('_')[0];
    const arr = arr0.filter(q => inWin(q[0]));
    // 平滑：連續的一段裡做 smoothN 點移動平均
    const sm = arr.map((q, i) => {
      const h = (P.smoothN - 1) >> 1;
      let sx = 0, sy = 0, c = 0;
      for (let j = i - h; j <= i + h; j++) {
        const r = arr[j];
        if (!r || Math.abs(r[0] - q[0]) > P.maxStepGap * (Math.abs(j - i))) continue;
        sx += r[1]; sy += r[2]; c++;
      }
      return [q[0], sx / c, sy / c];
    });
    let distance = 0, time = 0, maxSpeed = 0;
    const speeds = [];
    for (let i = 1; i < sm.length; i++) {
      const dt = sm[i][0] - sm[i - 1][0];
      if (!(dt > 0) || dt > P.maxStepGap) { speeds.push(null); continue; }
      const d = Math.hypot(sm[i][1] - sm[i - 1][1], sm[i][2] - sm[i - 1][2]);
      const v = d / dt;
      if (v > P.vMax) { speeds.push(null); continue; }
      distance += d; time += dt; speeds.push(v);
    }
    // 最高速度：相鄰兩步的平均（再平滑一次，避免單一步的雜訊）
    for (let i = 1; i < speeds.length; i++) if (speeds[i] != null && speeds[i - 1] != null) maxSpeed = Math.max(maxSpeed, (speeds[i] + speeds[i - 1]) / 2);
    const heat = Object.fromEntries(ZONES.map(z => [z, 0]));
    let heatN = 0;
    for (const q of arr) { const z = zoneAtPoint(team, q[1], q[2], singles); if (z) { heat[z]++; heatN++; } }
    if (heatN) for (const z of ZONES) heat[z] /= heatN;
    players[code] = { distance, time, avgSpeed: time > 0 ? distance / time : null, maxSpeed: time > 0 ? maxSpeed : null, samples: arr.length, heat, heatN };
  }
  return { players, rallies: wins.length };
}

// ---------- 球種群組與「播放到某一刻」的統計（觀看與分享用） ----------
/**
 * 球種群組：播放時的即時數據、總結卡、匯出影片的球種分布都用這一份。每一種球（雙打與單打的選項表，見 vocab.js）
 * 只屬於一個群組；「發短」單獨算；「其他」自成一組。「殺球數」＝殺球群組的次數（雙打就是重殺＋點殺）。
 * 單打才有的球種依動作的性質歸類（例如接發殺算殺球、吊球算吊球、搓球與放網算網前、推球算推撲、發平快算平抽擋）。
 */
export const SHOT_GROUPS = [
  { id: 'smash', name: '殺球', types: ['重殺', '點殺', '接發殺'] },
  { id: 'drop', name: '吊球', types: ['劈吊', '滑板', '吊球'] },
  { id: 'net', name: '網前', types: ['網前放網', '勾對角', '接發放', '封網撲球', '接殺擋網', '放網', '搓球', '撲球'] },
  { id: 'lift', name: '挑高', types: ['高遠球', '防守挑球', '接發挑', '發偷後場', '發高遠', '平高球', '挑球', '接殺挑'] },
  { id: 'drive', name: '平抽擋', types: ['平抽', '平擋', '彈後場', '發平快'] },
  { id: 'push', name: '推撲', types: ['接發推', '接發撲', '推球'] },
  { id: 'serveShort', name: '發短', types: ['發短'] },
  { id: 'other', name: '其他', types: ['其他'] },
];
export const SHOT_GROUP_IDS = SHOT_GROUPS.map(g => g.id);
const GROUP_OF = new Map(SHOT_GROUPS.flatMap(g => g.types.map(t => [t, g.id])));
/** 球種 → 群組 id（沒有球種或不認得的球種回傳 null）。 */
export const shotGroupOf = (type) => (type ? GROUP_OF.get(type) ?? null : null);
export const shotGroupName = (id) => SHOT_GROUPS.find(g => g.id === id)?.name ?? null;
/** 這一拍的球種是不是自動分析的建議值（使用者還沒改過）。 */
export const isSuggestedType = (s) => !!s?.type && !!s.auto && Array.isArray(s.auto.fields) && s.auto.fields.includes('type');

/** 回合開始的時間：第一拍有時刻就用它，否則 tStart。 */
export function rallyStartTime(r) {
  const s = (r.shots || []).find(x => Number.isFinite(x.t));
  return s ? s.t : Number.isFinite(r.tStart) ? r.tStart : null;
}
/** 回合結束的時間：tEnd；沒有時用最後一個有時刻的拍子＋0.8 秒；都沒有回傳 null。 */
export function rallyEndTime(r) {
  if (Number.isFinite(r.tEnd)) return r.tEnd;
  const ts = (r.shots || []).map(x => x.t).filter(Number.isFinite);
  return ts.length ? Math.max(...ts) + 0.8 : null;
}

const emptyGroups = () => Object.fromEntries(SHOT_GROUP_IDS.map(id => [id, 0]));

/**
 * 依條件累計擊球：每位球員的擊球數、殺球數、各群組次數、最後一拍；每隊的總數與群組分布。
 * keep(s, rally, k)：要不要算這一拍。回傳 { players: { 代碼: {...} }, teams: { Us, Opp } }。
 */
function tallyShots(match, tl, keep) {
  const disc = match.meta.discipline;
  const players = {};
  for (const team of ['Us', 'Opp']) for (const p of playersOf(team, disc)) players[hitterCode(team, p)] = { team, player: p, shots: 0, smashes: 0, groups: emptyGroups(), untyped: 0, last: null, lastT: null, lastSuggested: false, lastRally: null };
  const teams = { Us: { shots: 0, groups: emptyGroups(), untyped: 0 }, Opp: { shots: 0, groups: emptyGroups(), untyped: 0 } };
  (match.rallies || []).forEach((r, i) => {
    (r.shots || []).forEach((s, k) => {
      if (!keep(s, r, k)) return;
      const team = s.team === 'Us' || s.team === 'Opp' ? s.team : tl[i] ? (k % 2 === 0 ? tl[i].serveTeam : (tl[i].serveTeam === 'Us' ? 'Opp' : 'Us')) : null;
      if (!team) return;
      const g = shotGroupOf(s.type);
      const T = teams[team];
      T.shots++;
      if (g) T.groups[g]++; else T.untyped++;
      const P = players[hitterCode(team, s.player)];
      if (!P) return;   // 雙打沒填擊球者（或代碼不屬於這一隊）：只算進隊伍
      P.shots++;
      if (g) P.groups[g]++; else P.untyped++;
      if (g === 'smash') P.smashes++;
      // 最後一拍：時刻最晚的（沒有時刻的拍子依順序）
      if (P.lastT == null || !Number.isFinite(s.t) || s.t >= P.lastT) { P.last = s.type || null; P.lastT = Number.isFinite(s.t) ? s.t : P.lastT; P.lastSuggested = isSuggestedType(s); P.lastRally = i; }
    });
  });
  return { players, teams };
}

/**
 * 播放到影片時間 t 時的統計（只算擊球時刻 ≤ t 的拍子；沒有時刻的拍子不算）。純函式。
 * 回傳 {
 *   t,
 *   rally: 目前（最後一個已經開始的）回合 { index, id, no（第幾回合，整場）, game, shots（這一回合到 t 為止的拍數）,
 *          elapsed（離這一回合第一拍幾秒；回合結束後停在結束時）, ended, winner（已經結束而且知道得分方時）} 或 null（還沒開始）,
 *   score: { game, us, opp, known }（進行中的回合用開始前的比分；回合結束而且有得分方後用結束後的比分；精華剪輯時 known＝false、us／opp＝null）,
 *   players: { 代碼: { shots, smashes, groups, untyped, last（最後一拍的球種，可為 null）, lastT, lastSuggested } },
 *   teams: { Us: { shots, groups, untyped }, Opp: {...} },
 * }
 * tl：可以傳入已經算好的 scoreTimeline(match)（播放時每一格都要算，省一點時間）。
 */
export function statsUpTo(match, t, tl = scoreTimeline(match)) {
  const T = Number(t);
  const { players, teams } = tallyShots(match, tl, (s) => Number.isFinite(s.t) && s.t <= T + 1e-9);
  let rally = null;
  (match.rallies || []).forEach((r, i) => {
    const t0 = rallyStartTime(r);
    if (!Number.isFinite(t0) || t0 > T + 1e-9) return;
    if (rally && t0 < rally.t0) return;   // 時間順序亂掉的回合（插入的回合）：以最晚開始的為準
    const timed = r.shots.filter(s => Number.isFinite(s.t) && s.t <= T + 1e-9);
    const first = r.shots.find(s => Number.isFinite(s.t));
    const tEnd = rallyEndTime(r);
    const ended = Number.isFinite(tEnd) && T >= tEnd;
    const known = r.winner === 'Us' || r.winner === 'Opp';
    const e = tl[i];
    rally = {
      index: i, id: r.id, no: i + 1, game: e?.game ?? r.game ?? 1, t0,
      shots: timed.length,
      elapsed: first && T >= first.t ? Math.min(T, ended ? tEnd : T) - first.t : 0,
      ended, winner: ended && known ? r.winner : null,
    };
  });
  let score;
  const known = match.meta?.edited !== true;   // 精華剪輯：比分未記錄（known＝false，us／opp 為 null）
  if (!rally) { const s0 = startScoreOf(match); score = { game: s0.game, us: s0.points.Us, opp: s0.points.Opp }; }   // 影片開始時的比分（預設第 1 局 0-0）
  else {
    const e = tl[rally.index];
    const sc = rally.winner ? e.scoreAfter : e.scoreBefore;
    score = { game: e.game, us: sc.us, opp: sc.opp };
  }
  if (!known) score = { game: score.game, us: null, opp: null, known: false };
  if (rally) rally.elapsed = Math.max(0, rally.elapsed);
  return { t: T, rally, score, players, teams };
}

/** 整場的擊球累計（包含沒有時刻的拍子）：總結卡用。回傳格式同 statsUpTo 的 players／teams。 */
export function shotTally(match, tl = scoreTimeline(match)) {
  return tallyShots(match, tl, () => true);
}
