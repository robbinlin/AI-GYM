// 羽球比賽紀錄的資料模型（規格第 3 節）：建立、驗證與補預設、以及增刪改回合與擊球。
// 存檔、匯出、匯入都是同一份 JSON。所有修改函式都回傳新的 match（不改傳進來的那份），介面做復原時直接保留舊物件即可。
// 比分與發球資訊不存，每次由 rules.js 重新推導；這裡只負責讓 id、拍序、局數、擊球隊伍和推導結果保持一致。
import { DISCIPLINE_IDS, SCORING, TEAMS, isDoubles, playersOf, END_TYPES, keyPlayers, SIDES, shotTypes, DIRECTIONS, INITIATIVES, FORMATIONS, GAMES_TO_WIN } from './vocab.js';
import { isZone, isEndZone } from './zones.js';
import { scoreTimeline, startScoreErrors, scoringOf } from './rules.js';
import { shotTeam } from './derive.js';

export const VERSION = 1;

const clone = (o) => JSON.parse(JSON.stringify(o));
const nowIso = () => new Date().toISOString();
const rid = (n) => `R${String(n).padStart(3, '0')}`;

/** 預設的球員清單（雙打兩位、單打一位），名稱空白。 */
function defaultPlayers(team, discipline, names = []) {
  return playersOf(team, discipline).map((id, k) => ({ id, name: names[k] ?? '' }));
}

/** 比賽 id：時間戳記＋4 碼亂數，同一毫秒建立的兩場也不會撞號。random 可注入（測試用），預設 Math.random。 */
export function makeMatchId(t = nowIso(), random = Math.random) {
  let suf = '';
  for (let k = 0; k < 4; k++) suf += Math.floor(random() * 36).toString(36);
  return `bm-${(Date.parse(t) || Date.now()).toString(36)}-${suf}`;
}

/**
 * 建立一場新比賽。opts：{ discipline, points(21|15), keyPointFrom, title, date, event, usName, oppName,
 *   usPlayers:[名稱…], oppPlayers:[名稱…], mode('shot'|'rally'), video, firstServer, firstReceiver, id, now, random（產生 id 尾碼的亂數來源）,
 *   edited（精華剪輯：回合之間不連續）, sideChanges（換邊：[{ t, nearTeam, game }]，見 rules.js） }
 */
export function createMatch(opts = {}) {
  const discipline = DISCIPLINE_IDS.includes(opts.discipline) ? opts.discipline : 'WD';
  const points = SCORING[opts.points] ? opts.points : 21;
  const t = opts.now || nowIso();
  const fs = opts.firstServer || { team: 'Us', player: playersOf('Us', discipline)[0] };
  const fr = opts.firstReceiver || { team: fs.team === 'Us' ? 'Opp' : 'Us', player: playersOf(fs.team === 'Us' ? 'Opp' : 'Us', discipline)[0] };
  return {
    version: VERSION,
    id: opts.id || makeMatchId(t, opts.random),
    createdAt: t, updatedAt: t,
    meta: {
      title: opts.title || '', date: opts.date || '', event: opts.event || '',
      discipline,
      scoring: { points, keyPointFrom: Number.isFinite(opts.keyPointFrom) ? opts.keyPointFrom : SCORING[points].keyPointFrom },
      us: { name: opts.usName || '', players: defaultPlayers('Us', discipline, opts.usPlayers) },
      opp: { name: opts.oppName || '', players: defaultPlayers('Opp', discipline, opts.oppPlayers) },
      video: opts.video || null,
      mode: opts.mode === 'rally' ? 'rally' : 'shot',
      ...(normStartScore(opts.startScore) ? { startScore: normStartScore(opts.startScore) } : {}),
      ...(opts.edited === true ? { edited: true } : {}),
      ...(Array.isArray(opts.sideChanges) && opts.sideChanges.length ? { sideChanges: normSideChanges(opts.sideChanges) } : {}),
    },
    // 開局安排記在影片開始的那一局（沒有設定開始比分時就是第 1 局）
    games: [{ no: normStartScore(opts.startScore)?.game ?? 1, firstServer: { ...fs }, firstReceiver: { ...fr } }],
    rallies: [],
  };
}

/**
 * 影片開始時的比分（meta.startScore）整理成 { game, games:{us,opp}, points:{us,opp} }；第 1 局 0-0（預設）或沒有時回傳 null（不存）。
 * 只整理格式，合不合法由 validateMatch（startScoreErrors）判斷。
 */
export function normStartScore(s) {
  if (!s || typeof s !== 'object') return null;
  const n = (v) => (v == null || v === '' ? 0 : Number(v));
  const o = { game: n(s.game ?? 1), games: { us: n(s.games?.us), opp: n(s.games?.opp) }, points: { us: n(s.points?.us), opp: n(s.points?.opp) } };
  return o.game === 1 && !o.games.us && !o.games.opp && !o.points.us && !o.points.opp ? null : o;
}

/** 換邊的時間上限（影片秒數）：24 小時。比這個大的（例如 1e308）四捨五入後會變成 Infinity、存檔後變成 null，所以當成錯誤。 */
export const SIDE_CHANGE_MAX_T = 24 * 3600;
/** 換邊清單整理成 [{ t, nearTeam, game }]（依時間排序，t 取到 0.01 秒）。只整理格式，合不合法由 sideChangeErrors 判斷。 */
export function normSideChanges(a) {
  if (!Array.isArray(a)) return [];
  return a.map(c => ({ t: Math.round(Number(c?.t) * 100) / 100, nearTeam: c?.nearTeam, game: c?.game == null || c?.game === '' ? null : Number(c.game) }))
    .sort((x, y) => x.t - y.t);
}
/** 檢查換邊清單（validateMatch 用）。回傳錯誤清單。 */
export function sideChangeErrors(a) {
  if (!Array.isArray(a)) return ['換邊（sideChanges）要是陣列'];
  const errs = [];
  a.forEach((c, k) => {
    const tag = `第 ${k + 1} 個換邊`;
    if (!c || typeof c !== 'object') { errs.push(`${tag} 不是物件`); return; }
    // 時間要是 0–24 小時的有限數字，而且取到 0.01 秒以後還是有限的（normSideChanges 會四捨五入）
    if (!(typeof c.t === 'number' && Number.isFinite(c.t) && c.t >= 0 && c.t <= SIDE_CHANGE_MAX_T && Number.isFinite(Math.round(c.t * 100) / 100))) errs.push(`${tag} 的時間不正確（要在 0–${SIDE_CHANGE_MAX_T} 秒）：${c.t}`);
    if (!TEAMS.includes(c.nearTeam)) errs.push(`${tag} 的近端隊伍只能是 Us 或 Opp：${c.nearTeam}`);
    if (!(c.game == null || (Number.isInteger(c.game) && c.game >= 2 && c.game <= 2 * GAMES_TO_WIN - 1))) errs.push(`${tag} 的局數只能是 2–${2 * GAMES_TO_WIN - 1} 或空白：${c.game}`);
  });
  return errs;
}

/** 一個空的回合（winner 為 null＝還沒記完）。id 與 game 由 syncMatch 決定。 */
export function newRally(o = {}) {
  return {
    id: '', game: 1, tStart: o.tStart ?? null, tEnd: o.tEnd ?? null, shots: (o.shots || []).map(newShot),
    totalShots: o.totalShots ?? null, winner: o.winner ?? null, endType: o.endType ?? null, errorReason: o.errorReason ?? null,
    keyPlayer: o.keyPlayer ?? null, pattern: o.pattern ?? null, override: o.override ?? null, note: o.note ?? '',
    ...(o.auto ? { auto: clone(o.auto) } : {}),
  };
}

/** 一拍。no 與 team 由 syncMatch 決定。 */
export function newShot(o = {}) {
  return {
    no: o.no ?? 0, t: o.t ?? null, team: o.team ?? null, player: o.player ?? null,
    startZone: o.startZone ?? null, endZone: o.endZone ?? null, type: o.type ?? null,
    direction: o.direction ?? null, initiative: o.initiative ?? null, formation: o.formation ?? null,
    ...(o.auto ? { auto: clone(o.auto) } : {}),
    ...(SHOT_TSRC.includes(o.tSrc) ? { tSrc: o.tSrc } : {}),
  };
}

/**
 * 讓推導得出的東西和存的值一致：回合 id 整場連號（R001…）、rally.game＝推導出的局數、
 * shot.no＝順序、shot.team＝依發球方交替、單打的 shot.player＝該隊唯一的球員。回傳新的 match。
 */
export function syncMatch(match, opts = {}) {
  const m = clone(match);
  m.rallies.forEach((r, i) => { r.id = rid(i + 1); });
  const tl = scoreTimeline(m);
  const disc = m.meta.discipline;
  m.rallies.forEach((r, i) => {
    r.game = tl[i].game;
    r.shots.forEach((s, k) => {
      s.no = k + 1;
      s.team = shotTeam(tl[i].serveTeam, k);
      // 單打一定是那一隊唯一的球員。雙打的球員代碼不清掉：插入或刪除前面的回合會讓發球方翻轉，
      // 之後若再翻回來，原本記的人還在；不屬於這一隊時推導會當成「沒填」（derive.js）。
      if (!isDoubles(disc)) s.player = playersOf(s.team, disc)[0];
    });
  });
  if (opts.touch !== false) m.updatedAt = opts.now || nowIso();
  return m;
}

// ---------- 修改（都回傳新的 match） ----------
const edit = (match, fn, opts) => { const m = clone(match); fn(m); return syncMatch(m, opts); };

/** 在 at 的位置插入一回合（預設接在最後）。 */
export const addRally = (match, rally = {}, at = match.rallies.length, opts) => edit(match, m => m.rallies.splice(at, 0, newRally(rally)), opts);
export const removeRally = (match, i, opts) => edit(match, m => m.rallies.splice(i, 1), opts);
/** patch 裡的欄位直接覆蓋（shots 若有給就整個換掉）。 */
export const updateRally = (match, i, patch, opts) => edit(match, m => {
  const r = m.rallies[i];
  Object.assign(r, clone(patch));
  if (patch.shots) r.shots = patch.shots.map(newShot);
}, opts);
export const addShot = (match, i, shot = {}, at = match.rallies[i].shots.length, opts) => edit(match, m => m.rallies[i].shots.splice(at, 0, newShot(shot)), opts);
export const removeShot = (match, i, k, opts) => edit(match, m => m.rallies[i].shots.splice(k, 1), opts);
export const updateShot = (match, i, k, patch, opts) => edit(match, m => Object.assign(m.rallies[i].shots[k], clone(patch)), opts);
/** 設定第 no 局的開局安排（誰先發、誰先接）。 */
export const setGameStart = (match, no, firstServer, firstReceiver, opts) => edit(match, m => {
  m.games = m.games.filter(g => g.no !== no).concat([{ no, firstServer: { ...firstServer }, firstReceiver: { ...firstReceiver } }]).sort((a, b) => a.no - b.no);
}, opts);
export const updateMeta = (match, patch, opts) => edit(match, m => Object.assign(m.meta, clone(patch)), opts);

// ---------- 驗證 ----------
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const nullOr = (v, ok) => v === null || v === undefined || ok(v);

// ---------- 自動分析的附加欄位（規格 11.5 第 5 項）；沒有的舊紀錄照舊 ----------
/** shot.auto 的 fields 可以列的欄位（使用者改過的欄位由介面移除）。 */
export const AUTO_SHOT_FIELDS = ['t', 'team', 'player', 'startZone', 'endZone', 'type'];
const isConf = (v) => isNum(v) && v >= 0 && v <= 1;
/** 檢查 shot.auto；回傳整理過的物件，錯誤推進 errors。 */
function checkShotAuto(a, tag, errors) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) { errors.push(`${tag} 的自動分析資訊（auto）不是物件`); return null; }
  if (!isConf(a.conf)) errors.push(`${tag} 的自動分析信心（auto.conf）要是 0–1 的數字`);
  const fields = a.fields ?? [];
  if (!Array.isArray(fields) || fields.some(f => !AUTO_SHOT_FIELDS.includes(f))) errors.push(`${tag} 的自動欄位清單（auto.fields）不正確`);
  if (a.typeSuggested !== undefined && typeof a.typeSuggested !== 'boolean') errors.push(`${tag} 的 auto.typeSuggested 要是 true／false`);
  return { conf: a.conf, fields: Array.isArray(fields) ? [...fields] : [], typeSuggested: !!a.typeSuggested };
}
function checkRallyAuto(a, tag, errors) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) { errors.push(`${tag} 的自動分析資訊（auto）不是物件`); return null; }
  if (!isConf(a.conf)) errors.push(`${tag} 的自動分析信心（auto.conf）要是 0–1 的數字`);
  if (!nullOr(a.winnerFrom, v => v === 'nextServe')) errors.push(`${tag} 的得分方來源（auto.winnerFrom）只能是 nextServe 或 null`);
  const issues = a.issues ?? [];
  if (!Array.isArray(issues) || issues.some(x => !isStr(x))) errors.push(`${tag} 的自動分析問題清單（auto.issues）要是文字陣列`);
  return { conf: a.conf, winnerFrom: a.winnerFrom ?? null, issues: Array.isArray(issues) ? [...issues] : [] };
}
/** 檢查 match.track：{ hz, players: { 擊球者代碼: [[t, x, y]…] }, segments?: [[t0, t1]…] }。 */
function checkTrack(tk, disc, errors, notes = []) {
  if (!tk || typeof tk !== 'object' || Array.isArray(tk)) { errors.push('球員位置（track）不是物件'); return null; }
  if (!(isNum(tk.hz) && tk.hz > 0)) errors.push(`球員位置的取樣率（track.hz）不正確：${tk.hz}`);
  const codes = TEAMS.flatMap(team => playersOf(team, disc).map(p => `${team}_${p}`));
  const players = {};
  if (!tk.players || typeof tk.players !== 'object' || Array.isArray(tk.players)) { errors.push('球員位置（track.players）不是物件'); return null; }
  for (const [code, arr] of Object.entries(tk.players)) {
    if (!codes.includes(code)) { errors.push(`球員位置的球員代碼不正確：${code}`); continue; }
    if (!Array.isArray(arr) || arr.some(q => !Array.isArray(q) || q.length !== 3 || !q.every(isNum))) { errors.push(`${code} 的位置資料要是 [t, x, y] 的陣列`); continue; }
    players[code] = arr.map(q => [q[0], q[1], q[2]]);
  }
  // 外部負荷用的校正資訊（運科規格 B.5；load.js 的 trackLoadInfo。新的自動分析才有，舊紀錄沒有時照舊）：{ nearTeam, sigmaK: { near, far } }
  const load = tk.load != null ? checkTrackLoad(tk.load, notes) : null;
  // 原始幀率的腳點（SCIENCE_SPEC A.6；細看才有）：不合格時丟掉這一項、記一句（比照 track.load）
  const hi = tk.hi != null ? checkTrackHi(tk.hi, codes, notes) : null;
  const withLoad = (o) => { const a = load ? { ...o, load } : o; return hi ? { ...a, hi } : a; };
  // 主鏡頭的時段（自動分析才有；舊紀錄沒有時照舊）：[[t0, t1]…]，t0 ≤ t1，依時間排序
  if (tk.segments != null) {
    if (!Array.isArray(tk.segments) || tk.segments.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(isNum) || q[0] > q[1])) { errors.push('主鏡頭的時段（track.segments）要是 [開始, 結束] 的陣列'); return withLoad({ hz: tk.hz, players }); }
    return withLoad({ hz: tk.hz, players, segments: tk.segments.map(q => [q[0], q[1]]).sort((a, b) => a[0] - b[0]) });
  }
  return withLoad({ hz: tk.hz, players });
}
/** track.load 的相對比例尺誤差上限：超過的（± 一定超過 30 %，數字也不會顯示）不存。load.js 的 trackLoadInfo 用同一個值。 */
export const TRACK_SIGMA_K_MAX = 0.5;
/**
 * 檢查 track.load：{ nearTeam: 'Us'|'Opp', sigmaK: { near, far }（0 ≤ σk < TRACK_SIGMA_K_MAX）}。
 * 它只是選填的附註：不合格時丟掉這一項、在 notes 記一句，比賽紀錄本身照樣能開（不推進 errors）。
 */
export function checkTrackLoad(L, notes = []) {
  const okS = (v) => isNum(v) && v >= 0 && v < TRACK_SIGMA_K_MAX;
  if (!L || typeof L !== 'object' || !TEAMS.includes(L.nearTeam) || !L.sigmaK || !okS(L.sigmaK.near) || !okS(L.sigmaK.far)) { notes.push('外部負荷的校正資訊（track.load）不合格，已略過：移動距離要重新做一次自動分析才會顯示'); return null; }
  return { nearTeam: L.nearTeam, sigmaK: { near: L.sigmaK.near, far: L.sigmaK.far } };
}
/** 存檔前用：track.load 不合格時拿掉（回傳新的 match；合格或沒有時原樣回傳）。 */
export function cleanTrackLoad(match) {
  if (!match?.track || match.track.load == null) return match;
  const L = checkTrackLoad(match.track.load);
  if (L) return match;
  const track = { ...match.track }; delete track.load;
  return { ...match, track };
}

/**
 * 驗證並補預設。回傳 { ok, errors:[原因…], match }；ok 為 false 時 match 為 null。
 * - version 比這一版新 → 拒絕（請更新程式）。
 * - 缺的欄位補預設值；型別或代碼錯誤 → 回報原因。
 * - 通過後會跑一次 syncMatch（不更新 updatedAt），所以 id、拍序、擊球隊伍一定一致。
 */
export function validateMatch(obj) {
  const errors = [];
  const fail = () => ({ ok: false, errors, match: null });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { errors.push('不是比賽紀錄（應該是一個物件）'); return fail(); }
  const version = obj.version ?? 1;
  if (!Number.isInteger(version) || version < 1) { errors.push(`版本號不正確：${obj.version}`); return fail(); }
  if (version > VERSION) { errors.push(`這份紀錄是較新的版本（第 ${version} 版），這個程式只認得到第 ${VERSION} 版，請更新程式後再匯入`); return fail(); }
  const meta = obj.meta && typeof obj.meta === 'object' ? obj.meta : null;
  if (!meta) { errors.push('缺少比賽資訊（meta）'); return fail(); }
  const disc = meta.discipline ?? 'WD';
  if (!DISCIPLINE_IDS.includes(disc)) { errors.push(`不認得的賽別：${disc}`); return fail(); }
  const points = meta.scoring?.points ?? 21;
  if (!SCORING[points]) errors.push(`計分制只能是 21 或 15：${points}`);
  const kp = meta.scoring?.keyPointFrom ?? SCORING[points]?.keyPointFrom ?? 15;
  if (!Number.isInteger(kp) || kp < 0) errors.push(`關鍵分門檻不正確：${kp}`);
  const mode = meta.mode ?? 'shot';
  if (!['shot', 'rally'].includes(mode)) errors.push(`標記模式只能是 shot 或 rally：${mode}`);
  const teamMeta = (key, team) => {
    const t = meta[key] && typeof meta[key] === 'object' ? meta[key] : {};
    const ids = playersOf(team, disc);
    const given = Array.isArray(t.players) ? t.players : [];
    for (const p of given) if (!ids.includes(p?.id)) errors.push(`${key} 的球員代碼不正確：${p?.id}（${disc} 只能是 ${ids.join('、')}）`);
    return { name: isStr(t.name) ? t.name : '', players: ids.map(id => ({ id, name: isStr(given.find(p => p?.id === id)?.name) ? given.find(p => p.id === id).name : '' })) };
  };
  const video = meta.video && typeof meta.video === 'object' ? { name: isStr(meta.video.name) ? meta.video.name : '', duration: isNum(meta.video.duration) ? meta.video.duration : null } : null;
  const out = {
    version: VERSION,
    id: isStr(obj.id) && obj.id ? obj.id : makeMatchId(),
    createdAt: isStr(obj.createdAt) ? obj.createdAt : nowIso(),
    updatedAt: isStr(obj.updatedAt) ? obj.updatedAt : (isStr(obj.createdAt) ? obj.createdAt : nowIso()),
    meta: {
      title: isStr(meta.title) ? meta.title : '', date: isStr(meta.date) ? meta.date : '', event: isStr(meta.event) ? meta.event : '',
      discipline: disc, scoring: { points, keyPointFrom: kp },
      us: teamMeta('us', 'Us'), opp: teamMeta('opp', 'Opp'), video, mode,
    },
    games: [], rallies: [],
  };
  if (meta.demo === true) out.meta.demo = true;
  // 精華剪輯（回合之間不連續）：只能是 true／false，false 不存
  if (meta.edited != null && typeof meta.edited !== 'boolean') errors.push(`精華剪輯（edited）只能是 true 或 false：${meta.edited}`);
  else if (meta.edited === true) out.meta.edited = true;
  // 換邊（可省略）
  if (meta.sideChanges != null) {
    const errs = sideChangeErrors(meta.sideChanges);
    errors.push(...errs);
    if (!errs.length && meta.sideChanges.length) {
      // 整理後再檢查一次（例如四捨五入以後超出範圍），確保存下去的紀錄重新讀進來一定通過
      const norm = normSideChanges(meta.sideChanges);
      const errs2 = sideChangeErrors(norm);
      if (errs2.length) errors.push(...errs2); else out.meta.sideChanges = norm;
    }
  }
  // 影片開始時的比分（可省略＝第 1 局 0-0）
  if (meta.startScore != null) {
    const ss = normStartScore(meta.startScore);
    const errs = ss ? startScoreErrors(ss, scoringOf({ meta: { scoring: { points, keyPointFrom: kp } } })) : (typeof meta.startScore === 'object' ? [] : ['影片開始時的比分不是物件']);
    errors.push(...errs);
    if (ss && !errs.length) out.meta.startScore = ss;
  }
  // 開局安排
  const okPlayer = (x) => x && TEAMS.includes(x.team) && playersOf(x.team, disc).includes(x.player);
  const games = Array.isArray(obj.games) ? obj.games : [];
  if (obj.games !== undefined && !Array.isArray(obj.games)) errors.push('games 應該是陣列');
  for (const g of games) {
    if (!Number.isInteger(g?.no) || g.no < 1) { errors.push(`局的編號不正確：${g?.no}`); continue; }
    if (!okPlayer(g.firstServer) || !okPlayer(g.firstReceiver)) { errors.push(`第 ${g.no} 局的發球或接發球員代碼不正確`); continue; }
    if (g.firstServer.team === g.firstReceiver.team) { errors.push(`第 ${g.no} 局的發球與接發球員是同一隊`); continue; }
    if (out.games.some(x => x.no === g.no)) { errors.push(`第 ${g.no} 局的開局安排重複`); continue; }
    out.games.push({ no: g.no, firstServer: { team: g.firstServer.team, player: g.firstServer.player }, firstReceiver: { team: g.firstReceiver.team, player: g.firstReceiver.player } });
  }
  if (!out.games.some(g => g.no === (out.meta.startScore?.game ?? 1))) out.games.push({ no: out.meta.startScore?.game ?? 1, firstServer: { team: 'Us', player: playersOf('Us', disc)[0] }, firstReceiver: { team: 'Opp', player: playersOf('Opp', disc)[0] } });
  out.games.sort((a, b) => a.no - b.no);
  // 回合與擊球
  if (obj.rallies !== undefined && !Array.isArray(obj.rallies)) { errors.push('rallies 應該是陣列'); return fail(); }
  const types = shotTypes(disc), kps = keyPlayers(disc);
  const trackNotesSci = [];
  (obj.rallies || []).forEach((r, i) => {
    const tag = `第 ${i + 1} 回合`;
    if (!r || typeof r !== 'object') { errors.push(`${tag} 不是物件`); return; }
    const e0 = errors.length;
    if (!nullOr(r.winner, w => TEAMS.includes(w))) errors.push(`${tag} 的得分方不正確：${r.winner}`);
    if (!nullOr(r.endType, v => END_TYPES.includes(v))) errors.push(`${tag} 的結局性質不正確：${r.endType}`);
    if (!nullOr(r.errorReason, isStr)) errors.push(`${tag} 的失分原因不正確`);
    if (!nullOr(r.keyPlayer, v => kps.includes(v))) errors.push(`${tag} 的責任人不正確：${r.keyPlayer}`);
    if (!nullOr(r.pattern, isStr)) errors.push(`${tag} 的主導態勢不正確`);
    if (!nullOr(r.tStart, isNum) || !nullOr(r.tEnd, isNum)) errors.push(`${tag} 的時間不是數字`);
    if (!nullOr(r.totalShots, v => Number.isInteger(v) && v >= 0)) errors.push(`${tag} 的總拍數不正確：${r.totalShots}`);
    if (r.shots !== undefined && !Array.isArray(r.shots)) errors.push(`${tag} 的 shots 應該是陣列`);
    const o = r.override;
    if (o != null) {
      if (typeof o !== 'object') errors.push(`${tag} 的手動發球資訊不正確`);
      else {
        if (!nullOr(o.serveTeam, v => TEAMS.includes(v))) errors.push(`${tag} 的手動發球方不正確：${o.serveTeam}`);
        if (!nullOr(o.serveSide, v => SIDES.includes(v))) errors.push(`${tag} 的手動站位不正確：${o.serveSide}`);
        if (o.server != null && !(o.serveTeam ? playersOf(o.serveTeam, disc) : [...playersOf('Us', disc), ...playersOf('Opp', disc)]).includes(o.server)) errors.push(`${tag} 的手動發球者不正確：${o.server}`);
        if (o.server != null && !o.serveTeam) errors.push(`${tag} 指定發球者時也要指定發球方`);
      }
    }
    (Array.isArray(r.shots) ? r.shots : []).forEach((s, k) => {
      const st = `${tag}第 ${k + 1} 拍`;
      if (!s || typeof s !== 'object') { errors.push(`${st} 不是物件`); return; }
      if (!nullOr(s.t, isNum)) errors.push(`${st} 的時間不是數字`);
      if (!nullOr(s.player, v => [...playersOf('Us', disc), ...playersOf('Opp', disc)].includes(v))) errors.push(`${st} 的球員代碼不正確：${s.player}`);
      if (!nullOr(s.startZone, isZone)) errors.push(`${st} 的起點區域不正確：${s.startZone}`);
      if (!nullOr(s.endZone, isEndZone)) errors.push(`${st} 的落點區域不正確：${s.endZone}`);
      if (!nullOr(s.type, v => types.includes(v))) errors.push(`${st} 的球種不正確：${s.type}`);
      if (!nullOr(s.direction, v => DIRECTIONS.includes(v))) errors.push(`${st} 的方向不正確：${s.direction}`);
      if (!nullOr(s.initiative, v => INITIATIVES.includes(v))) errors.push(`${st} 的主動性不正確：${s.initiative}`);
      if (!nullOr(s.formation, v => FORMATIONS.includes(v))) errors.push(`${st} 的隊形不正確：${s.formation}`);
      if (s.auto != null) checkShotAuto(s.auto, st, errors);
      if (s.tSrc != null && !SHOT_TSRC.includes(s.tSrc)) trackNotesSci.push(`${st} 的擊球時刻來源（tSrc）不認得，已略過：${s.tSrc}`);
    });
    const rAuto = r.auto != null ? checkRallyAuto(r.auto, tag, errors) : null;
    if (errors.length > e0) return;
    out.rallies.push({
      id: '', game: 1, tStart: r.tStart ?? null, tEnd: r.tEnd ?? null,
      shots: (r.shots || []).map(newShot),
      totalShots: r.totalShots ?? null, winner: r.winner ?? null, endType: r.endType ?? null, errorReason: r.errorReason ?? null,
      keyPlayer: r.keyPlayer ?? null, pattern: r.pattern ?? null,
      override: o && (o.serveTeam || o.server || o.serveSide) ? { serveTeam: o.serveTeam ?? null, server: o.server ?? null, serveSide: o.serveSide ?? null } : null,
      note: isStr(r.note) ? r.note : '',
      ...(rAuto ? { auto: rAuto } : {}),
    });
    const last = out.rallies[out.rallies.length - 1];
    (r.shots || []).forEach((s, k) => { if (s.auto != null) last.shots[k].auto = checkShotAuto(s.auto, '', []); });
  });
  const trackNotes = [];
  if (obj.track != null) { const tk = checkTrack(obj.track, disc, errors, trackNotes); if (tk) out.track = tk; }
  // 細看的事件（SCIENCE_SPEC A.6）：選填；格式錯只丟掉不合格的部分、記 warning，紀錄照開
  if (obj.sci != null) { const sc = checkSci(obj.sci, disc, trackNotesSci); if (sc) out.sci = sc; }
  trackNotes.push(...trackNotesSci);
  if (errors.length) return fail();
  const synced = syncMatch(out, { touch: false });
  // 擊球隊伍由發球方與輪流推出來；雙打的球員代碼插入、刪除回合後可能暫時不屬於那一隊（見 syncMatch 的說明），
  // 這種情形不拒絕（推導時當成沒填），但回報出來，介面與自動分析都要能看到
  const warnings = [...teamPlayerMismatches(synced).map(x => `${x.rallyId} 第 ${x.no} 拍：擊球隊伍是 ${x.team}，球員代碼卻是 ${x.player}`), ...trackNotes];
  return { ok: true, errors: [], warnings, match: synced };
}

/** 擊球隊伍和球員代碼不一致的拍（我方只能是 A／B、對方只能是 1／2）。回傳 [{ rally（索引）, rallyId, no, team, player }]。 */
export function teamPlayerMismatches(match) {
  const disc = match.meta.discipline;
  const out = [];
  (match.rallies || []).forEach((r, i) => (r.shots || []).forEach(s => {
    if (s.player != null && s.team && !playersOf(s.team, disc).includes(s.player)) out.push({ rally: i, rallyId: r.id, no: s.no, team: s.team, player: s.player });
  }));
  return out;
}

// ---------- 回合面板與運科數據的選填欄位（docs/badminton/SCIENCE_SPEC.md A.3、A.6；沒有的舊紀錄照舊） ----------
/** shot.tSrc：擊球時刻的來源。人工：'frame'（逐格，前後一格）、'key'（邊播邊按；沒有這一欄的人工紀錄當成這個）；自動：'audio'（有聲音）、'pose'（只用姿勢）。 */
export const SHOT_TSRC = ['frame', 'key', 'audio', 'pose'];
const isCode = (c, codes) => typeof c === 'string' && codes.includes(c);
/** track.hi：{ hz, players: { 代碼: [[t, x, y, conf]…] } }，時間要遞增。不合格回傳 null 並記一句。 */
export function checkTrackHi(hi, codes, notes = []) {
  const bad = (why) => { notes.push(`原始幀率的球員位置（track.hi）不合格，已略過：${why}`); return null; };
  if (!hi || typeof hi !== 'object' || Array.isArray(hi)) return bad('不是物件');
  if (!(isNum(hi.hz) && hi.hz > 0 && hi.hz <= 240)) return bad(`取樣率不正確：${hi.hz}`);
  if (!hi.players || typeof hi.players !== 'object' || Array.isArray(hi.players)) return bad('players 不是物件');
  const players = {};
  for (const [code, arr] of Object.entries(hi.players)) {
    if (!isCode(code, codes)) return bad(`球員代碼不正確：${code}`);
    if (!Array.isArray(arr) || arr.some(q => !Array.isArray(q) || q.length !== 4 || !q.every(isNum))) return bad(`${code} 的資料要是 [t, x, y, conf] 的陣列`);
    for (let i = 1; i < arr.length; i++) if (!(arr[i][0] > arr[i - 1][0])) return bad(`${code} 的時間沒有遞增`);
    players[code] = arr.map(q => [q[0], q[1], q[2], q[3]]);
  }
  return { hz: hi.hz, players };
}
const SCI_EVENT = {
  jumps: { num: ['tTo', 'tLand', 'tf', 'sdTf'], opt: ['hipRise', 'sdHip', 'peakFoot', 'hipTo', 'hipLand'], order: ['tTo', 'tLand'] },
  lunges: { num: ['t', 'stride', 'hipDrop'], opt: ['sdStride', 'sdHipDrop', 'hipStand', 'netDist'] },
  starts: { num: ['afterShot', 'tHit', 'tOnset'], opt: ['d05', 'sdD05', 'noise'] },
  splits: { num: ['afterShot', 'tLand'], opt: ['tTo'] },
};
/**
 * 檢查 match.sci：{ version, fps, bodyPx:{ 代碼: px }, input?:{ bodyMassKg:{ 代碼: kg } }, jumps, lunges, starts, splits, meta? }。
 * 最上層不對（不是物件、版本或幀率不對）→ 整個丟掉；個別事件缺欄、NaN、時間倒退 → 只丟那一筆。都記在 notes，不推進 errors。
 */
export function checkSci(sc, disc, notes = []) {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc) || sc.version !== 1 || !(isNum(sc.fps) && sc.fps > 0 && sc.fps <= 240)) {
    notes.push('細看的事件（sci）格式不對，已略過：要重新細看才會有跳躍、跨步等數字'); return null;
  }
  const codes = TEAMS.flatMap(team => playersOf(team, disc).map(p => `${team}_${p}`));
  const out = { version: 1, fps: sc.fps, bodyPx: {}, jumps: [], lunges: [], starts: [], splits: [] };
  if (sc.bodyPx && typeof sc.bodyPx === 'object') for (const [c, v] of Object.entries(sc.bodyPx)) if (isCode(c, codes) && isNum(v) && v > 0) out.bodyPx[c] = v;
  if (sc.input?.bodyMassKg && typeof sc.input.bodyMassKg === 'object') {
    const bm = {};
    for (const [c, v] of Object.entries(sc.input.bodyMassKg)) if (isCode(c, codes) && isNum(v) && v >= 20 && v <= 250) bm[c] = v;
    if (Object.keys(bm).length) out.input = { bodyMassKg: bm };
  }
  if (sc.meta && typeof sc.meta === 'object' && !Array.isArray(sc.meta)) out.meta = clone(sc.meta);
  let dropped = 0;
  for (const [kind, spec] of Object.entries(SCI_EVENT)) {
    const arr = sc[kind] == null ? [] : sc[kind];
    if (!Array.isArray(arr)) { dropped++; continue; }
    for (const e of arr) {
      const ok = e && typeof e === 'object' && isStr(e.rally) && isCode(e.player, codes) && spec.num.every(k => isNum(e[k]))
        && spec.opt.every(k => e[k] == null || isNum(e[k])) && (!spec.order || e[spec.order[1]] > e[spec.order[0]])
        && (e.ok == null || typeof e.ok === 'boolean') && (e.src == null || e.src === 'auto' || e.src === 'manual')
        && (e.shotNo == null || (Number.isInteger(e.shotNo) && e.shotNo >= 1)) && (kind !== 'lunges' || e.side == null || e.side === 'L' || e.side === 'R')
        && (e.fps == null || (isNum(e.fps) && e.fps >= 1 && e.fps <= 240)) && (kind !== 'jumps' || Math.abs(e.tf - (e.tLand - e.tTo)) < 0.02)
        && ['smash', 'bent', 'noisy', 'nudged'].every(k => e[k] == null || typeof e[k] === 'boolean');
      if (!ok) { dropped++; continue; }
      const c = clone(e);
      if (kind === 'jumps' || kind === 'lunges') { c.src = e.src || 'auto'; c.ok = e.ok ?? null; c.shotNo = e.shotNo ?? null; }
      out[kind].push(c);
    }
    out[kind].sort((a, b) => (a.tTo ?? a.t ?? a.tHit ?? a.tLand) - (b.tTo ?? b.t ?? b.tHit ?? b.tLand));
  }
  if (dropped) notes.push(`細看的事件有 ${dropped} 筆格式不對（缺欄、不是數字或時間倒退），已略過`);
  return out;
}
