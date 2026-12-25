// 球拍類比賽標記的共用核心（「標記核心＋規則外掛」，規格 docs/racket-variants/SPEC.md 第 2 節）。
// 這個檔在 js/sports/pickleball/kit.js 與 js/sports/soft-tennis/kit.js 各有一份，內容逐字相同（tests/unit/pickleball-kit.test.mjs 檢查）；
// 平台把它搬到 js/sports/shared/ 之前不能各自修改（請求寫在 docs/pickleball/PLATFORM_REQUESTS.md）。
// 只 import 平台共用的模組；運動自己的規則、選項表由呼叫端用 S（運動定義）傳進來，這裡不認得任何運動。
//
// S（運動定義）要有：
//   id, VERSION, DISCIPLINE_IDS, isDoubles(disc), playersOf(team, disc), scoreTimeline(match),
//   shotTypes(disc)（全部技術）, END_TYPES, errorReasons(disc), keyPlayers(disc),
//   suggestInitiative(type, i), errorReasonFor(dshots, rally)（最後一拍 OUT／NET 時的失分原因建議）,
//   normMeta(meta, errors) → 運動自己的 meta 欄位（scoring、startState…）, normGames(games, meta, errors) → games,
//   normRally(r, tag, errors, disc) → 回合的附加欄位, normShot(s, tag, errors, disc) → 擊球的附加欄位, newShotExtra(o)、newRallyExtra(o)
import { isZone, isEndZone, directionOf } from '../shared/tagging-zones.js';

export const TEAMS = ['Us', 'Opp'];
export const TEAM_NAME = { Us: '我方', Opp: '對方' };
export const other = (team) => (team === 'Us' ? 'Opp' : 'Us');
export const HANDS = ['FH', 'BH'];
export const HAND_NAME = { FH: '正手', BH: '反手' };
export const DIRECTIONS = ['直線', '斜線', '中路'];
export const INITIATIVES = ['主動', '相持', '被動'];
export const KINDS = ['point', 'let'];
export const hitterCode = (team, player) => `${team}_${player}`;

export const clone = (o) => JSON.parse(JSON.stringify(o));
const nowIso = () => new Date().toISOString();
export const rid = (n) => `R${String(n).padStart(3, '0')}`;
export const isStr = (v) => typeof v === 'string';
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const nullOr = (v, ok) => v === null || v === undefined || ok(v);
/** 文字欄位：去掉控制字元、限制長度。 */
export const cleanText = (v, max = 200) => (isStr(v) ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max) : '');

/** 比賽 id：前綴＋時間戳記＋4 碼亂數。 */
export function makeMatchId(prefix, t = nowIso(), random = Math.random) {
  let suf = '';
  for (let k = 0; k < 4; k++) suf += Math.floor(random() * 36).toString(36);
  return `${prefix}-${(Date.parse(t) || Date.now()).toString(36)}-${suf}`;
}

/** 有效值與來源（手動優先；和自動建議相同時仍算 'auto'）。 */
export const pick = (manual, auto) => (manual != null && manual !== '' ? { v: manual, src: manual === auto ? 'auto' : 'manual' } : auto != null ? { v: auto, src: 'auto' } : { v: null, src: null });

/** 第 i 拍（0 起算）是哪一隊：第 1 拍是發球方，之後交替。發球方不知道時為 null。 */
export const shotTeam = (serveTeam, i) => (serveTeam ? (i % 2 === 0 ? serveTeam : other(serveTeam)) : null);

/** 一個空的回合。 */
export function newRally(S, o = {}) {
  return {
    id: '', game: 1, kind: o.kind === 'let' ? 'let' : 'point',
    tStart: o.tStart ?? null, tEnd: o.tEnd ?? null, shots: (o.shots || []).map(s => newShot(S, s)),
    totalShots: o.totalShots ?? null, winner: o.winner ?? null, endType: o.endType ?? null, errorReason: o.errorReason ?? null,
    keyPlayer: o.keyPlayer ?? null, override: o.override ?? null, note: o.note ?? '',
    ...(S.newRallyExtra ? S.newRallyExtra(o) : {}),
  };
}
/** 一拍。no 與 team 由 syncMatch 決定。 */
export function newShot(S, o = {}) {
  return {
    no: o.no ?? 0, t: o.t ?? null, team: o.team ?? null, player: o.player ?? null,
    startZone: o.startZone ?? null, endZone: o.endZone ?? null, type: o.type ?? null, hand: o.hand ?? null,
    direction: o.direction ?? null, initiative: o.initiative ?? null,
    ...(S.newShotExtra ? S.newShotExtra(o) : {}),
  };
}

/** 讓 id、局數、拍序、擊球隊伍和推導結果一致。回傳新的 match。 */
export function syncMatch(S, match, opts = {}) {
  const m = clone(match);
  m.rallies.forEach((r, i) => { r.id = rid(i + 1); });
  const tl = S.scoreTimeline(m);
  const disc = m.meta.discipline;
  m.rallies.forEach((r, i) => {
    r.game = tl[i].game;
    r.shots.forEach((s, k) => {
      s.no = k + 1;
      s.team = shotTeam(tl[i].serveTeam, k);
      if (!S.isDoubles(disc) && s.team) s.player = S.playersOf(s.team, disc)[0];
    });
  });
  if (opts.touch !== false) m.updatedAt = opts.now || nowIso();
  return m;
}

// ---------- 修改（都回傳新的 match，不改傳進來的那份） ----------
const edit = (S, match, fn, opts) => { const m = clone(match); fn(m); return syncMatch(S, m, opts); };
export const addRally = (S, match, rally = {}, at = match.rallies.length, opts) => edit(S, match, m => m.rallies.splice(at, 0, newRally(S, rally)), opts);
export const removeRally = (S, match, i, opts) => edit(S, match, m => m.rallies.splice(i, 1), opts);
export const updateRally = (S, match, i, patch, opts) => edit(S, match, m => {
  const r = m.rallies[i];
  Object.assign(r, clone(patch));
  if (patch.shots) r.shots = patch.shots.map(s => newShot(S, s));
}, opts);
export const addShot = (S, match, i, shot = {}, at = match.rallies[i].shots.length, opts) => edit(S, match, m => m.rallies[i].shots.splice(at, 0, newShot(S, shot)), opts);
export const removeShot = (S, match, i, k, opts) => edit(S, match, m => m.rallies[i].shots.splice(k, 1), opts);
export const updateShot = (S, match, i, k, patch, opts) => edit(S, match, m => Object.assign(m.rallies[i].shots[k], clone(patch)), opts);
export const updateMeta = (S, match, patch, opts) => edit(S, match, m => Object.assign(m.meta, clone(patch)), opts);
/** 設定（或補上）第 no 局的開局安排；patch 的欄位覆蓋。 */
export const setGame = (S, match, no, patch, opts) => edit(S, match, m => {
  const g = m.games.find(x => x.no === no);
  if (g) Object.assign(g, clone(patch)); else m.games.push({ no, ...clone(patch) });
  m.games.sort((a, b) => a.no - b.no);
}, opts);

// ---------- 推導 ----------
/** 回合時長：tEnd − 第一拍的 t（沒有就用 tStart）。 */
export function rallyDuration(rally) {
  const t0 = Number.isFinite(rally.shots?.[0]?.t) ? rally.shots[0].t : rally.tStart;
  return Number.isFinite(rally.tEnd) && Number.isFinite(t0) ? Math.max(0, rally.tEnd - t0) : null;
}
/** 總拍數：有逐拍用拍數，否則用手填的 totalShots。 */
export const totalShotsOf = (rally) => (rally.shots?.length ? rally.shots.length : Number.isFinite(rally.totalShots) && rally.totalShots > 0 ? rally.totalShots : null);

/**
 * 每一拍的推導：隊伍交替、擊球者（雙打沒填時第 1 拍＝發球者、第 2 拍＝接發者；who 是 scoreTimeline 的那一筆）、
 * 落點由下一拍的起點帶入、方向、主動性。回傳
 * [{ no, t, team, player, hitter, startZone, endZone, endZoneSrc, type, hand, direction, directionSrc, initiative, initiativeSrc, raw }]
 */
export function deriveShots(S, match, rally, serveTeam, who = null) {
  const disc = match.meta.discipline;
  const dbl = S.isDoubles(disc);
  const shots = rally.shots || [];
  return shots.map((s, i) => {
    const team = shotTeam(serveTeam, i);
    const valid = team ? S.playersOf(team, disc) : [];
    // 雙打沒填擊球者時：第 1 拍是發球者、第 2 拍是接發者（由規則引擎推得）
    const auto = i === 0 ? who?.server : i === 1 ? who?.receiver : null;
    const player = team ? (dbl ? (valid.includes(s.player) ? s.player : valid.includes(auto) ? auto : null) : valid[0]) : null;
    const nextStart = shots[i + 1]?.startZone;
    const ez = pick(s.endZone, isZone(nextStart) ? nextStart : null);
    const dir = pick(s.direction, directionOf(s.startZone, ez.v));
    const ini = pick(s.initiative, S.suggestInitiative(s.type, i));
    return {
      no: i + 1, t: Number.isFinite(s.t) ? s.t : null, team, player, hitter: player ? hitterCode(team, player) : (team || ''),
      startZone: isZone(s.startZone) ? s.startZone : null, endZone: ez.v, endZoneSrc: ez.src, type: s.type || null, hand: s.hand || null,
      direction: dir.v, directionSrc: dir.src, initiative: ini.v, initiativeSrc: ini.src, raw: s,
    };
  });
}

/**
 * 從最後一拍建議得分方與結局：OUT／NET → 擊球方失誤（對方得分），原因由 S.errorReasonFor 決定，非受迫失誤；
 * 落點 1–9 → 擊球方主動得分。S.outcomeHint(dshots, rally) 可以先給一個建議（例如匹克球發球落在廚房）。
 */
export function suggestOutcome(S, dshots, rally) {
  const hint = S.outcomeHint?.(dshots, rally);
  if (hint) return hint;
  const last = dshots.at(-1);
  if (!last || !last.team) return { winner: null, endType: null, errorReason: null };
  if (last.endZone === 'OUT' || last.endZone === 'NET') return { winner: other(last.team), endType: '非受迫失誤', errorReason: S.errorReasonFor(dshots, rally) };
  if (isZone(last.endZone)) return { winner: last.team, endType: '主動得分', errorReason: null };
  return { winner: null, endType: null, errorReason: null };
}

/** 一隊自己的擊球序列裡，同一位球員連續出現的最長一串（被針對指標）。 */
export function longestRun(dshots, team) {
  let best = null, cur = null, n = 0;
  for (const s of dshots) {
    if (s.team !== team) continue;
    if (s.player && s.player === cur) n++; else { cur = s.player; n = s.player ? 1 : 0; }
    if (cur && (!best || n > best.run)) best = { player: cur, run: n };
  }
  return best;
}

/**
 * 推導一整個回合（tl 是 scoreTimeline 這一回合的那一筆）。回傳
 * { index, id, tl, shots, total, duration, winner, endType, errorReason, keyPlayer（各為 { v, src }）, targeted, lastShot }
 */
export function deriveRally(S, match, i, tl, opts = {}) {
  const disc = match.meta.discipline;
  const r = match.rallies[i];
  const shots = deriveShots(S, match, r, tl.serveTeam, tl);
  const sug = r.kind === 'let' ? { winner: null } : suggestOutcome(S, shots, r);
  const winner = r.kind === 'let' ? { v: null, src: null } : pick(r.winner, sug.winner);
  const agree = sug.winner && winner.v === sug.winner;
  const endType = pick(r.endType, agree ? sug.endType : null);
  const errorReason = pick(r.errorReason, agree ? sug.errorReason : null);
  const last = shots.at(-1);
  const usErr = winner.v === 'Opp' && last && last.team === 'Us' && (endType.v === '受迫失誤' || endType.v === '非受迫失誤');
  const keyPlayer = pick(r.keyPlayer, usErr ? last.player : null);
  const thr = opts.targetedRun ?? 4;
  const tg = (team) => { const x = longestRun(shots, team); return x ? { ...x, targeted: x.run >= thr } : null; };
  return {
    index: i, id: r.id, tl, shots, total: totalShotsOf(r), duration: rallyDuration(r),
    winner, endType, errorReason, keyPlayer,
    targeted: S.isDoubles(disc) ? { Us: tg('Us'), Opp: tg('Opp') } : null, lastShot: last || null,
  };
}
export function deriveMatch(S, match, opts = {}) {
  const tl = S.scoreTimeline(match);
  return (match.rallies || []).map((r, i) => deriveRally(S, match, i, tl[i], opts));
}

/** 比賽紀錄裡回合的「有效得分方」：手填優先，否則從最後一拍推（scoreTimeline 只用手填的 winner，見各運動的 rules.js）。 */
export function effectiveWinners(S, match) {
  return deriveMatch(S, match).map(d => d.winner.v);
}

// ---------- 驗證 ----------
/**
 * 驗證並補預設。回傳 { ok, errors, match }。共同的欄位在這裡檢查，運動自己的欄位交給 S.normMeta／normGames／normRally／normShot。
 * 拒絕：不是物件、sport 不對、版本較新、賽別不認得、型別或代碼錯誤。
 */
export function validateMatch(S, obj) {
  const errors = [];
  const fail = () => ({ ok: false, errors, match: null });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { errors.push('不是比賽紀錄（應該是一個物件）'); return fail(); }
  if (obj.sport !== S.id) { errors.push(`這不是這個運動的紀錄（sport 是「${cleanText(String(obj.sport ?? '未填'), 40)}」，應該是「${S.id}」）`); return fail(); }
  const version = obj.version ?? 1;
  if (!Number.isInteger(version) || version < 1) { errors.push(`版本號不正確：${obj.version}`); return fail(); }
  if (version > S.VERSION) { errors.push(`這份紀錄是較新的版本（第 ${version} 版），這個程式只認得到第 ${S.VERSION} 版，請更新程式後再匯入`); return fail(); }
  const meta = obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta) ? obj.meta : null;
  if (!meta) { errors.push('缺少比賽資訊（meta）'); return fail(); }
  const disc = meta.discipline ?? S.DISCIPLINE_IDS[0];
  if (!S.DISCIPLINE_IDS.includes(disc)) { errors.push(`不認得的賽別：${cleanText(String(disc), 20)}`); return fail(); }
  const mode = meta.mode ?? 'shot';
  if (!['shot', 'rally'].includes(mode)) errors.push(`標記模式只能是 shot 或 rally：${mode}`);
  const teamMeta = (key, team) => {
    const t = meta[key] && typeof meta[key] === 'object' ? meta[key] : {};
    const ids = S.playersOf(team, disc);
    const given = Array.isArray(t.players) ? t.players : [];
    for (const p of given) if (!ids.includes(p?.id)) errors.push(`${key} 的球員代碼不正確：${cleanText(String(p?.id), 10)}（只能是 ${ids.join('、')}）`);
    return {
      name: cleanText(t.name, 60),
      players: ids.map(id => { const g = given.find(p => p?.id === id); return { id, name: cleanText(g?.name, 40), hand: g?.hand === 'L' ? 'L' : 'R' }; }),
    };
  };
  const video = meta.video && typeof meta.video === 'object' ? { name: cleanText(meta.video.name, 200), duration: isNum(meta.video.duration) ? meta.video.duration : null } : null;
  const out = {
    sport: S.id, version: S.VERSION,
    id: isStr(obj.id) && /^[A-Za-z0-9_-]{1,60}$/.test(obj.id) ? obj.id : makeMatchId(S.idPrefix),
    createdAt: isStr(obj.createdAt) ? obj.createdAt : nowIso(),
    updatedAt: isStr(obj.updatedAt) ? obj.updatedAt : (isStr(obj.createdAt) ? obj.createdAt : nowIso()),
    meta: {
      title: cleanText(meta.title, 120), date: cleanText(meta.date, 20), event: cleanText(meta.event, 120),
      discipline: disc, us: teamMeta('us', 'Us'), opp: teamMeta('opp', 'Opp'), video, mode,
      ...S.normMeta(meta, errors, disc),
    },
    games: [], rallies: [],
  };
  if (meta.demo === true) out.meta.demo = true;
  if (meta.edited != null && typeof meta.edited !== 'boolean') errors.push(`精華剪輯（edited）只能是 true 或 false：${meta.edited}`);
  else if (meta.edited === true) out.meta.edited = true;
  if (obj.games !== undefined && !Array.isArray(obj.games)) errors.push('games 應該是陣列');
  out.games = S.normGames(Array.isArray(obj.games) ? obj.games : [], out.meta, errors);
  if (obj.rallies !== undefined && !Array.isArray(obj.rallies)) { errors.push('rallies 應該是陣列'); return fail(); }
  if ((obj.rallies || []).length > 2000) { errors.push('回合數超過 2000，不像是一場比賽的紀錄'); return fail(); }
  const types = S.shotTypes(disc), kps = S.keyPlayers(disc), reasons = S.errorReasons(disc);
  const allPlayers = [...S.playersOf('Us', disc), ...S.playersOf('Opp', disc)];
  (obj.rallies || []).forEach((r, i) => {
    const tag = `第 ${i + 1} 回合`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push(`${tag} 不是物件`); return; }
    const e0 = errors.length;
    if (!nullOr(r.kind, v => KINDS.includes(v))) errors.push(`${tag} 的種類只能是 point 或 let：${r.kind}`);
    if (!nullOr(r.winner, w => TEAMS.includes(w))) errors.push(`${tag} 的得分方不正確：${r.winner}`);
    if (!nullOr(r.endType, v => S.END_TYPES.includes(v))) errors.push(`${tag} 的結局性質不正確：${r.endType}`);
    if (!nullOr(r.errorReason, v => reasons.includes(v))) errors.push(`${tag} 的失分原因不正確：${cleanText(String(r.errorReason), 20)}`);
    if (!nullOr(r.keyPlayer, v => kps.includes(v))) errors.push(`${tag} 的責任人不正確：${r.keyPlayer}`);
    if (!nullOr(r.tStart, isNum) || !nullOr(r.tEnd, isNum)) errors.push(`${tag} 的時間不是數字`);
    if (!nullOr(r.totalShots, v => Number.isInteger(v) && v >= 0 && v < 1000)) errors.push(`${tag} 的總拍數不正確：${r.totalShots}`);
    if (r.shots !== undefined && !Array.isArray(r.shots)) errors.push(`${tag} 的 shots 應該是陣列`);
    if ((r.shots || []).length > 500) errors.push(`${tag} 的拍數超過 500`);
    if (r.note != null && !isStr(r.note)) errors.push(`${tag} 的備註不是文字`);
    const extra = S.normRally(r, tag, errors, disc);
    const shots = [];
    (Array.isArray(r.shots) ? r.shots : []).forEach((s, k) => {
      const st = `${tag}第 ${k + 1} 拍`;
      if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(`${st} 不是物件`); return; }
      if (!nullOr(s.t, isNum)) errors.push(`${st} 的時間不是數字`);
      if (!nullOr(s.player, v => allPlayers.includes(v))) errors.push(`${st} 的球員代碼不正確：${cleanText(String(s.player), 10)}`);
      if (!nullOr(s.startZone, isZone)) errors.push(`${st} 的起點區域不正確：${s.startZone}`);
      if (!nullOr(s.endZone, isEndZone)) errors.push(`${st} 的落點區域不正確：${s.endZone}`);
      if (!nullOr(s.type, v => types.includes(v))) errors.push(`${st} 的技術不正確：${cleanText(String(s.type), 20)}`);
      if (!nullOr(s.hand, v => HANDS.includes(v))) errors.push(`${st} 的正反手不正確：${s.hand}`);
      if (!nullOr(s.direction, v => DIRECTIONS.includes(v))) errors.push(`${st} 的方向不正確：${s.direction}`);
      if (!nullOr(s.initiative, v => INITIATIVES.includes(v))) errors.push(`${st} 的主動性不正確：${s.initiative}`);
      const sx = S.normShot(s, st, errors, disc);
      shots.push(newShot(S, { ...s, ...sx }));
    });
    if (errors.length > e0) return;
    out.rallies.push({
      id: '', game: 1, kind: r.kind === 'let' ? 'let' : 'point', tStart: r.tStart ?? null, tEnd: r.tEnd ?? null, shots,
      totalShots: r.totalShots ?? null, winner: r.kind === 'let' ? null : r.winner ?? null, endType: r.endType ?? null, errorReason: r.errorReason ?? null,
      keyPlayer: r.keyPlayer ?? null, override: extra.override ?? null, note: cleanText(r.note, 500),
      ...extra.fields,
    });
  });
  if (errors.length) return fail();
  return { ok: true, errors: [], match: syncMatch(S, out, { touch: false }) };
}

/** 匯入 JSON 文字：{ ok, errors, match }。 */
export function parseMatchJson(S, text) {
  if (String(text).length > 5_000_000) return { ok: false, errors: ['檔案太大（超過 5 MB），不像是比賽紀錄'], match: null };
  let obj;
  try { obj = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`不是有效的 JSON：${e.message}`], match: null }; }
  return validateMatch(S, obj);
}
export const matchJson = (match) => JSON.stringify(match, null, 2);

// ---------- 匯出的小工具 ----------
/** 秒數：最多兩位小數；缺資料為空字串。 */
export const sec = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '');
export const str = (v) => (v == null ? '' : String(v));
/** 使用者輸入的文字放進 CSV 前：開頭是 = + - @ 時前面加單引號，避免試算表當成公式。 */
export const safeText = (v) => { const s = str(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };

// ---------- 復原堆疊 ----------
/** 介面用的復原步數（規格：至少 30 步）。 */
export const UNDO_LIMIT = 100;
/** 復原／重做（每一步存整份 match；limit 預設 UNDO_LIMIT）。介面（<id>-tagui.js）用的就是這一個。 */
export function createUndo(limit = UNDO_LIMIT) {
  let past = [], future = [];
  return {
    push(prev) { past.push(prev); if (past.length > limit) past.shift(); future = []; },
    undo(cur) { if (!past.length) return null; future.push(cur); return past.pop(); },
    redo(cur) { if (!future.length) return null; past.push(cur); return future.pop(); },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get depth() { return past.length; },
    clear() { past = []; future = []; },
  };
}

// ---------- 統計的小工具 ----------
/** 拍數區間：bins = [[1,2],[3,4],[5,8],[9,Infinity]] → 標籤。 */
export const binLabel = (b) => (b[1] === Infinity ? `${b[0]}+` : `${b[0]}–${b[1]}`);
export const binOf = (bins, n) => (Number.isFinite(n) ? bins.find(b => n >= b[0] && n <= b[1]) ?? null : null);
