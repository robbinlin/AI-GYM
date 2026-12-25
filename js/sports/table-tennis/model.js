// 桌球比賽紀錄的資料模型（規格第 4 節）：建立、驗證與補預設、遷移，以及增刪改回合與擊球。
// 存檔、匯出、匯入都是同一份 JSON。所有修改函式都回傳新的 match（不改傳進來的那份），介面做復原時直接保留舊物件。
// 比分、發球者、接發者、擊球者、段落都不存，每次由 rules.js／derive.js 重新推；這裡只讓 id、拍序、局數、擊球者和推導一致。
import {
  DISCIPLINE_IDS, TEAMS, isDoubles, playersOf, defaultScoring, scoringErrors, END_TYPES, ERROR_REASONS, KINDS, HANDS, GRIPS,
  STROKE_HANDS, ALL_SHOT_TYPES, DIRECTIONS, INITIATIVES, DISTS, LIMITS, gamesToWin, other,
} from './vocab.js';
import { isEndZone } from './zones.js';
import { scoreTimeline, startScoreErrors, scoringOf } from './rules.js';
import { hitterAt } from './derive.js';

export const SPORT = 'table-tennis';
export const VERSION = 1;
/** 遷移：MIGRATIONS[v] 把第 v 版升成第 v+1 版（一版一個純函式，只往上升）。目前只有第 1 版。 */
export const MIGRATIONS = {};

const clone = (o) => JSON.parse(JSON.stringify(o));
const nowIso = () => new Date().toISOString();
const rid = (n) => `R${String(n).padStart(3, '0')}`;

/** 比賽 id：時間戳記＋4 碼亂數。random 可注入（測試用）。 */
export function makeMatchId(t = nowIso(), random = Math.random) {
  let suf = '';
  for (let k = 0; k < 4; k++) suf += Math.floor(random() * 36).toString(36);
  return `tt-${(Date.parse(t) || Date.now()).toString(36)}-${suf}`;
}

function defaultPlayers(team, discipline, given = []) {
  return playersOf(team, discipline).map((id, k) => {
    const g = typeof given[k] === 'string' ? { name: given[k] } : (given[k] || {});
    return { id, name: g.name ?? '', hand: g.hand === 'L' ? 'L' : 'R', grip: GRIPS.includes(g.grip) ? g.grip : null, style: g.style ?? '' };
  });
}

/** 影片開始時的比分整理成 { game, games:{us,opp}, points:{us,opp} }；第 1 局 0-0 或沒有時回傳 null（不存）。 */
export function normStartScore(s) {
  if (!s || typeof s !== 'object') return null;
  const n = (v) => (v == null || v === '' ? 0 : Number(v));
  const o = { game: n(s.game ?? 1), games: { us: n(s.games?.us), opp: n(s.games?.opp) }, points: { us: n(s.points?.us), opp: n(s.points?.opp) } };
  return o.game === 1 && !o.games.us && !o.games.opp && !o.points.us && !o.points.opp ? null : o;
}

/**
 * 建立一場新比賽。opts：{ discipline, scoring:{…}, points, title, date, event, usName, oppName, usPlayers, oppPlayers（名稱字串或 {name,hand,grip,style}）,
 *   mode, video, firstServer, firstReceiver, startScore, edited, usEndAtStart, id, now, random }
 */
export function createMatch(opts = {}) {
  const discipline = DISCIPLINE_IDS.includes(opts.discipline) ? opts.discipline : 'MS';
  const base = defaultScoring(Number.isInteger(opts.points) ? opts.points : opts.scoring?.points ?? 11);
  const scoring = { ...base, ...(opts.scoring || {}) };
  const t = opts.now || nowIso();
  const fs = opts.firstServer || { team: 'Us', player: playersOf('Us', discipline)[0] };
  const ft = other(fs.team);
  const fr = isDoubles(discipline) ? (opts.firstReceiver || { team: ft, player: playersOf(ft, discipline)[0] }) : null;
  const ss = normStartScore(opts.startScore);
  return {
    sport: SPORT, version: VERSION,
    id: opts.id || makeMatchId(t, opts.random),
    createdAt: t, updatedAt: t,
    meta: {
      title: opts.title || '', date: opts.date || '', event: opts.event || '',
      discipline, scoring,
      us: { name: opts.usName || '', players: defaultPlayers('Us', discipline, opts.usPlayers) },
      opp: { name: opts.oppName || '', players: defaultPlayers('Opp', discipline, opts.oppPlayers) },
      video: opts.video ? { name: String(opts.video.name ?? ''), duration: Number.isFinite(opts.video.duration) ? Math.round(opts.video.duration * 1000) / 1000 : null } : null,
      mode: opts.mode === 'rally' ? 'rally' : 'shot',
      ...(ss ? { startScore: ss } : {}),
      ...(opts.edited === true ? { edited: true } : {}),
      ...(opts.usEndAtStart === 'left' || opts.usEndAtStart === 'right' ? { usEndAtStart: opts.usEndAtStart } : {}),
      ...(opts.demo ? { demo: true } : {}),
    },
    games: [{ no: ss?.game ?? 1, firstServer: { ...fs }, firstReceiver: fr ? { ...fr } : null }],
    rallies: [],
  };
}

/** 一個空的回合（winner 為 null＝還沒記完）。id 與 game 由 syncMatch 決定。 */
export function newRally(o = {}) {
  return {
    id: '', game: 1, kind: KINDS.includes(o.kind) ? o.kind : 'point',
    tStart: o.tStart ?? null, tEnd: o.tEnd ?? null, shots: (o.shots || []).map(newShot),
    totalShots: o.totalShots ?? null, winner: o.winner ?? null, endType: o.endType ?? null, errorReason: o.errorReason ?? null,
    override: o.override ?? null, note: o.note ?? '',
    ...(o.expediteStart ? { expediteStart: true } : {}),
    ...(o.auto ? { auto: clone(o.auto) } : {}),
  };
}
/** 一拍。no、team、player 由 syncMatch 決定（fixed＝使用者手動指定擊球者，照他的）。 */
export function newShot(o = {}) {
  return {
    no: o.no ?? 0, t: o.t ?? null, team: o.team ?? null, player: o.player ?? null,
    hand: o.hand ?? null, type: o.type ?? null, endZone: o.endZone ?? null, dist: o.dist ?? null,
    direction: o.direction ?? null, initiative: o.initiative ?? null,
    ...(o.fixed ? { fixed: true } : {}),
  };
}

/** 讓推導得出的東西和存的值一致：回合 id 整場連號、rally.game、shot.no、shot.team／player（沒有手動指定時照規則）。 */
export function syncMatch(match) {
  const m = clone(match);
  m.rallies.forEach((r, i) => { r.id = rid(i + 1); });
  const tl = scoreTimeline(m);
  m.rallies.forEach((r, i) => {
    r.game = tl[i].game;
    r.shots.forEach((s, k) => {
      s.no = k + 1;
      if (s.fixed === true) return;
      const h = hitterAt(tl[i], k + 1, m.meta.discipline);
      s.team = h?.team ?? null; s.player = h?.player ?? null;
    });
  });
  return m;
}
const touch = (m, now) => { m.updatedAt = now || nowIso(); return m; };

// ---------- 修改（都回傳新的 match） ----------
export const addRally = (match, r = {}, now) => touch(syncMatch({ ...clone(match), rallies: [...match.rallies, newRally(r)] }), now);
export function insertRally(match, index, r = {}, now) {
  const m = clone(match);
  m.rallies.splice(Math.max(0, Math.min(index, m.rallies.length)), 0, newRally(r));
  return touch(syncMatch(m), now);
}
export function updateRally(match, index, patch, now) {
  const m = clone(match);
  if (!m.rallies[index]) return match;
  const r = { ...m.rallies[index], ...clone(patch) };
  if (r.kind === 'let') { r.winner = null; r.endType = null; r.errorReason = null; }
  if (r.kind === 'penalty') r.shots = [];
  m.rallies[index] = r;
  return touch(syncMatch(m), now);
}
export function deleteRally(match, index, now) {
  const m = clone(match);
  m.rallies.splice(index, 1);
  return touch(syncMatch(m), now);
}
export function addShot(match, ri, s = {}, now) {
  const m = clone(match);
  if (!m.rallies[ri]) return match;
  m.rallies[ri].shots.push(newShot(s));
  return touch(syncMatch(m), now);
}
export function insertShot(match, ri, si, s = {}, now) {
  const m = clone(match);
  if (!m.rallies[ri]) return match;
  m.rallies[ri].shots.splice(si, 0, newShot(s));
  return touch(syncMatch(m), now);
}
export function updateShot(match, ri, si, patch, now) {
  const m = clone(match);
  const s = m.rallies[ri]?.shots?.[si];
  if (!s) return match;
  Object.assign(s, clone(patch));
  return touch(syncMatch(m), now);
}
export function deleteShot(match, ri, si, now) {
  const m = clone(match);
  if (!m.rallies[ri]) return match;
  m.rallies[ri].shots.splice(si, 1);
  return touch(syncMatch(m), now);
}
/** 設定某一局的先發者（第 1 局：先發與先接發；第 2 局以後：只有先發球員，隊伍由規則決定）。 */
export function setGameFirst(match, no, firstServer, firstReceiver = null, now) {
  const m = clone(match);
  const i = m.games.findIndex(g => g.no === no);
  const g = { no, firstServer: { ...firstServer }, firstReceiver: firstReceiver ? { ...firstReceiver } : null };
  if (i >= 0) m.games[i] = g; else m.games.push(g);
  m.games.sort((a, b) => a.no - b.no);
  return touch(syncMatch(m), now);
}
/** 改比賽設定（meta 的部分欄位）。改到計分、賽別時重算。 */
export function updateMeta(match, patch, now) {
  const m = clone(match);
  m.meta = { ...m.meta, ...clone(patch) };
  return touch(syncMatch(m), now);
}

/**
 * 「改設定」：用新的設定（base＝createMatch 的結果，含新的 meta 與影片開始那一局的開局安排）換掉 cur 的設定，保留回合。
 * 讓結果一定通過 validateMatch（第 1 輪審查第 3 項）：
 *   - 其他局的開局安排：局數超過新的 bestOf、先發球員在新賽別裡不存在、或隊伍不合法的丟掉（之後照規則推）；
 *     影片開始的那一局改了時，原本開始那一局的項目也丟掉（它的意思是「影片第一球」，不是那一局的先發；第 2 輪審查第 5 項）；
 *   - 單打↔雙打改變時，回合裡的 override 與手動指定的擊球者清掉（球員代碼不一樣）；單打之間、雙打之間換賽別都保留（第 2 輪審查第 2 項）；
 *   - 球員的握拍與風格（介面沒有欄位）沿用原本的值。
 * info（可省略）會填 { overrides, hitters, games }：清掉了幾個，給介面說明。
 */
export function rebaseMatch(cur, base, now, info = {}) {
  const disc = base.meta.discipline, bestOf = base.meta.scoring.bestOf;
  const okPerson = (p) => !!p && TEAMS.includes(p.team) && playersOf(p.team, disc).includes(p.player);
  const oldStart = cur.meta.startScore?.game ?? 1, newStart = base.games[0].no;
  const candidates = (cur.games || []).filter(g => g.no !== newStart && !(g.no === oldStart && oldStart !== newStart));
  const keepGames = candidates.filter(g => g.no >= 1 && g.no <= bestOf && okPerson(g.firstServer))
    .map(g => ({ no: g.no, firstServer: { ...g.firstServer }, firstReceiver: isDoubles(disc) && okPerson(g.firstReceiver) && g.firstReceiver.team !== g.firstServer.team ? { ...g.firstReceiver } : null }));
  const sameKind = isDoubles(cur.meta.discipline) === isDoubles(disc);
  info.games = (cur.games || []).filter(g => g.no !== newStart).length - keepGames.length;
  info.overrides = sameKind ? 0 : cur.rallies.filter(r => r.override).length;
  info.hitters = sameKind ? 0 : cur.rallies.reduce((n, r) => n + r.shots.filter(x => x.fixed).length, 0);
  const keepExtra = (side) => (base.meta[side].players || []).map(p => {
    const old = cur.meta[side]?.players?.find(x => x.id === p.id);
    return { ...p, grip: p.grip ?? old?.grip ?? null, style: p.style || old?.style || '' };
  });
  const out = clone({
    ...base,
    meta: { ...base.meta, us: { ...base.meta.us, players: keepExtra('us') }, opp: { ...base.meta.opp, players: keepExtra('opp') }, ...(cur.meta.demo ? { demo: true } : {}) },
    games: [...base.games, ...keepGames].sort((a, b) => a.no - b.no),
    rallies: sameKind ? cur.rallies : cur.rallies.map(r => ({ ...r, override: null, shots: r.shots.map(x => { const y = { ...x, team: null, player: null }; delete y.fixed; return y; }) })),
    createdAt: cur.createdAt, id: cur.id,
  });
  return touch(syncMatch(out), now);
}

// ---------- 驗證 ----------
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
/** 字串：去掉控制字元、限制長度；不是字串的回傳預設值。 */
export function cleanStr(v, max, dflt = '') {
  if (v == null) return dflt;
  if (typeof v !== 'string' && typeof v !== 'number') return dflt;
  return String(v).replace(CTRL, '').slice(0, max);
}
const finiteOrNull = (v) => (v == null ? null : (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 86400 ? Math.round(v * 1000) / 1000 : undefined));
const validPerson = (p, disc) => !!p && typeof p === 'object' && TEAMS.includes(p.team) && playersOf(p.team, disc).includes(p.player);

/**
 * 驗證並補預設值。回傳 { ok, errors（中文）, warnings, match（ok 時是整理過的新物件）}。
 * 擋：不是物件、sport 不對、version 比這一版新、賽別不對、計分設定不合法、開始比分不合法、回合或擊球的欄位不合法。
 */
export function validateMatch(obj) {
  const errors = [], warnings = [];
  const fail = (msg) => ({ ok: false, errors: [msg], warnings, match: null });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fail('檔案內容不是一場比賽紀錄（不是物件）');
  if (obj.sport !== SPORT) return fail(`這不是桌球的紀錄（sport 是「${cleanStr(obj.sport, 40, '空白')}」）`);
  let v = obj.version;
  if (!Number.isInteger(v) || v < 1) return fail(`版本號不正確：${cleanStr(String(v), 20)}`);
  if (v > VERSION) return fail(`這是較新版本（第 ${v} 版）的程式存的紀錄，這一版只認得到第 ${VERSION} 版，請更新後再開啟`);
  let src = clone(obj);
  while (src.version < VERSION) {
    const fn = MIGRATIONS[src.version];
    if (typeof fn !== 'function') return fail(`第 ${src.version} 版的紀錄沒有遷移方法`);
    src = fn(src);
  }
  const meta = src.meta;
  if (!meta || typeof meta !== 'object') return fail('缺少比賽資訊（meta）');
  if (!DISCIPLINE_IDS.includes(meta.discipline)) return fail(`賽別不正確：${cleanStr(meta.discipline, 20, '空白')}`);
  const disc = meta.discipline;
  const sc = { ...defaultScoring(Number.isInteger(meta.scoring?.points) ? meta.scoring.points : 11), ...(meta.scoring && typeof meta.scoring === 'object' ? meta.scoring : {}) };
  const scErr = scoringErrors(sc);
  if (scErr.length) return { ok: false, errors: scErr, warnings, match: null };
  const team = (t, side) => {
    const tt = t && typeof t === 'object' ? t : {};
    const given = Array.isArray(tt.players) ? tt.players : [];
    const players = playersOf(side, disc).map((id) => {
      const g = given.find(p => p && p.id === id) || {};
      if (g.hand != null && !HANDS.includes(g.hand)) errors.push(`球員 ${id} 的持拍手只能是 R 或 L：${cleanStr(String(g.hand), 10)}`);
      if (g.grip != null && !GRIPS.includes(g.grip)) errors.push(`球員 ${id} 的握拍只能是 shakehand 或 penhold`);
      return { id, name: cleanStr(g.name, LIMITS.name), hand: g.hand === 'L' ? 'L' : 'R', grip: GRIPS.includes(g.grip) ? g.grip : null, style: cleanStr(g.style, LIMITS.style) };
    });
    return { name: cleanStr(tt.name, LIMITS.name), players };
  };
  const ss = normStartScore(meta.startScore);
  if (meta.startScore != null && typeof meta.startScore !== 'object') errors.push('影片開始時的比分（startScore）格式不正確');
  if (ss) errors.push(...startScoreErrors(ss, sc));
  if (meta.mode != null && meta.mode !== 'shot' && meta.mode !== 'rally') errors.push(`標記模式只能是 shot 或 rally：${cleanStr(String(meta.mode), 20)}`);
  let video = null;
  if (meta.video != null) {
    if (typeof meta.video !== 'object') errors.push('影片資訊（video）格式不正確');
    else video = { name: cleanStr(meta.video.name, LIMITS.title), duration: finiteOrNull(meta.video.duration) ?? null };
  }
  const outMeta = {
    title: cleanStr(meta.title, LIMITS.title), date: cleanStr(meta.date, LIMITS.short), event: cleanStr(meta.event, LIMITS.event),
    discipline: disc, scoring: { points: sc.points, bestOf: sc.bestOf, serveEvery: sc.serveEvery, keyPointFrom: sc.keyPointFrom, decidingSwitchAt: sc.decidingSwitchAt, expedite: sc.expedite },
    us: team(meta.us, 'Us'), opp: team(meta.opp, 'Opp'),
    video, mode: meta.mode === 'rally' ? 'rally' : 'shot',
    ...(ss ? { startScore: ss } : {}),
    ...(meta.edited === true ? { edited: true } : {}),
    ...(meta.usEndAtStart === 'left' || meta.usEndAtStart === 'right' ? { usEndAtStart: meta.usEndAtStart } : {}),
    ...(meta.demo === true ? { demo: true } : {}),
  };
  // games
  if (!Array.isArray(src.games) || !src.games.length) return { ok: false, errors: [...errors, '缺少開局安排（games）'], warnings, match: null };
  const games = [];
  const seen = new Set();
  for (const [k, g] of src.games.entries()) {
    if (!g || typeof g !== 'object') { errors.push(`第 ${k + 1} 筆開局安排不是物件`); continue; }
    if (!Number.isInteger(g.no) || g.no < 1 || g.no > sc.bestOf) { errors.push(`開局安排的局數不正確：${cleanStr(String(g.no), 10)}`); continue; }
    if (seen.has(g.no)) { errors.push(`第 ${g.no} 局的開局安排重複`); continue; }
    seen.add(g.no);
    if (!validPerson(g.firstServer, disc)) errors.push(`第 ${g.no} 局的先發球員不正確`);
    let fr = null;
    if (isDoubles(disc) && g.firstReceiver != null) {
      if (!validPerson(g.firstReceiver, disc) || g.firstReceiver.team === g.firstServer?.team) errors.push(`第 ${g.no} 局的先接發球員不正確`);
      else fr = { team: g.firstReceiver.team, player: g.firstReceiver.player };
    }
    if (validPerson(g.firstServer, disc)) games.push({ no: g.no, firstServer: { team: g.firstServer.team, player: g.firstServer.player }, firstReceiver: fr });
  }
  games.sort((a, b) => a.no - b.no);
  // rallies
  if (!Array.isArray(src.rallies)) return { ok: false, errors: [...errors, '回合清單（rallies）不是陣列'], warnings, match: null };
  if (src.rallies.length > LIMITS.rallies) return { ok: false, errors: [...errors, `回合太多（上限 ${LIMITS.rallies}）`], warnings, match: null };
  const rallies = src.rallies.map((r, i) => {
    const tag = `第 ${i + 1} 回合`;
    if (!r || typeof r !== 'object') { errors.push(`${tag}不是物件`); return null; }
    const kind = r.kind == null ? 'point' : r.kind;
    if (!KINDS.includes(kind)) errors.push(`${tag}的種類只能是 point、let、penalty：${cleanStr(String(kind), 20)}`);
    if (r.winner != null && !TEAMS.includes(r.winner)) errors.push(`${tag}的得分方只能是 Us、Opp 或空白：${cleanStr(String(r.winner), 20)}`);
    if (kind === 'let' && r.winner != null) warnings.push(`${tag}是重發卻有得分方，已清掉`);
    if (r.endType != null && !END_TYPES.includes(r.endType)) errors.push(`${tag}的結局不在選項裡：${cleanStr(String(r.endType), 20)}`);
    if (r.errorReason != null && !ERROR_REASONS.includes(r.errorReason)) errors.push(`${tag}的失誤原因不在選項裡：${cleanStr(String(r.errorReason), 20)}`);
    const tStart = finiteOrNull(r.tStart), tEnd = finiteOrNull(r.tEnd);
    if (tStart === undefined || tEnd === undefined) errors.push(`${tag}的時間不正確（要是 0–86400 秒的數字或空白）`);
    if (r.totalShots != null && !(Number.isInteger(r.totalShots) && r.totalShots >= 0 && r.totalShots <= LIMITS.shots)) errors.push(`${tag}的總拍數不正確：${cleanStr(String(r.totalShots), 20)}`);
    if (r.shots != null && !Array.isArray(r.shots)) errors.push(`${tag}的擊球清單不是陣列`);
    const shotsIn = Array.isArray(r.shots) ? r.shots : [];
    if (shotsIn.length > LIMITS.shots) errors.push(`${tag}的拍數太多（上限 ${LIMITS.shots}）`);
    let override = null;
    if (r.override != null) {
      if (typeof r.override !== 'object' || !validPerson(r.override.server, disc)) errors.push(`${tag}手動指定的發球者不正確`);
      else {
        override = { server: { team: r.override.server.team, player: r.override.server.player }, receiver: null };
        if (r.override.receiver != null) {
          if (!validPerson(r.override.receiver, disc) || r.override.receiver.team === r.override.server.team) errors.push(`${tag}手動指定的接發者不正確`);
          else override.receiver = { team: r.override.receiver.team, player: r.override.receiver.player };
        }
      }
    }
    const shots = shotsIn.slice(0, LIMITS.shots).map((s, k) => {
      const st = `${tag}第 ${k + 1} 拍`;
      if (!s || typeof s !== 'object') { errors.push(`${st}不是物件`); return newShot(); }
      if (s.hand != null && !STROKE_HANDS.includes(s.hand)) errors.push(`${st}的正反手只能是 FH 或 BH`);
      if (s.type != null && !ALL_SHOT_TYPES.includes(s.type)) errors.push(`${st}的技術不在選項裡：${cleanStr(String(s.type), 20)}`);
      if (s.endZone != null && !isEndZone(s.endZone)) errors.push(`${st}的落點不正確：${cleanStr(String(s.endZone), 10)}`);
      if (s.dist != null && !DISTS.includes(s.dist)) errors.push(`${st}的離台距離不在選項裡`);
      if (s.direction != null && !DIRECTIONS.includes(s.direction)) errors.push(`${st}的方向不在選項裡`);
      if (s.initiative != null && !INITIATIVES.includes(s.initiative)) errors.push(`${st}的主動性不在選項裡`);
      const t = finiteOrNull(s.t);
      if (t === undefined) errors.push(`${st}的時間不正確`);
      const fixed = s.fixed === true && validPerson(s, disc);
      return newShot({ t: t ?? null, team: fixed ? s.team : null, player: fixed ? s.player : null, hand: s.hand ?? null, type: s.type ?? null, endZone: s.endZone ?? null, dist: s.dist ?? null, direction: s.direction ?? null, initiative: s.initiative ?? null, fixed });
    });
    let auto;
    if (r.auto != null) {
      if (typeof r.auto !== 'object') errors.push(`${tag}的自動資料格式不正確`);
      else {
        const conf = Number(r.auto.conf);
        const onsets = Array.isArray(r.auto.onsets) ? r.auto.onsets.slice(0, 2000).filter(o => Array.isArray(o) && Number.isFinite(o[0])).map(o => [Math.round(o[0] * 1000) / 1000, o[1] === 'racket' || o[1] === 'table' ? o[1] : null]) : [];
        auto = { conf: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0, onsets, shotsFrom: 'audio', issues: Array.isArray(r.auto.issues) ? r.auto.issues.slice(0, 20).map(x => cleanStr(x, 60)) : [] };
        if (r.auto.shotsApprox === true) auto.shotsApprox = true;
        if (Array.isArray(r.auto.autoFields)) auto.autoFields = r.auto.autoFields.filter(f => typeof f === 'string').slice(0, 10).map(f => cleanStr(f, 20));
      }
    }
    return newRally({
      kind: KINDS.includes(kind) ? kind : 'point', tStart: tStart ?? null, tEnd: tEnd ?? null, shots: kind === 'penalty' ? [] : shots,
      totalShots: Number.isInteger(r.totalShots) ? r.totalShots : null, winner: kind === 'let' ? null : (TEAMS.includes(r.winner) ? r.winner : null),
      endType: kind === 'let' ? null : (END_TYPES.includes(r.endType) ? r.endType : null), errorReason: kind === 'let' ? null : (ERROR_REASONS.includes(r.errorReason) ? r.errorReason : null),
      override, note: cleanStr(r.note, LIMITS.note), expediteStart: r.expediteStart === true, auto,
    });
  });
  if (errors.length) return { ok: false, errors, warnings, match: null };
  const out = {
    sport: SPORT, version: VERSION,
    id: /^[A-Za-z0-9_-]{4,60}$/.test(String(src.id || '')) ? src.id : makeMatchId(),
    createdAt: cleanStr(src.createdAt, 40) || nowIso(), updatedAt: cleanStr(src.updatedAt, 40) || nowIso(),
    meta: outMeta, games, rallies,
  };
  if (!out.games.find(g => g.no === (ss?.game ?? 1))) return { ok: false, errors: [`缺少第 ${ss?.game ?? 1} 局（影片開始那一局）的開局安排`], warnings, match: null };
  return { ok: true, errors: [], warnings, match: syncMatch(out) };
}

/** 比賽結束了沒有（給介面擋「開始回合」）。 */
export function matchFinished(match) {
  const tl = scoreTimeline(match);
  return tl.some(e => e.matchOver);
}
export { scoringOf, gamesToWin };
