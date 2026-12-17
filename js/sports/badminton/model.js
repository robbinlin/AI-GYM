// 羽球比賽紀錄的資料模型（規格第 3 節）：建立、驗證與補預設、以及增刪改回合與擊球。
// 存檔、匯出、匯入都是同一份 JSON。所有修改函式都回傳新的 match（不改傳進來的那份），介面做復原時直接保留舊物件即可。
// 比分與發球資訊不存，每次由 rules.js 重新推導；這裡只負責讓 id、拍序、局數、擊球隊伍和推導結果保持一致。
import { DISCIPLINE_IDS, SCORING, TEAMS, isDoubles, playersOf, END_TYPES, keyPlayers, SIDES, shotTypes, DIRECTIONS, INITIATIVES, FORMATIONS } from './vocab.js';
import { isZone, isEndZone } from './zones.js';
import { scoreTimeline } from './rules.js';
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
 *   usPlayers:[名稱…], oppPlayers:[名稱…], mode('shot'|'rally'), video, firstServer, firstReceiver, id, now, random（產生 id 尾碼的亂數來源） }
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
    },
    games: [{ no: 1, firstServer: { ...fs }, firstReceiver: { ...fr } }],
    rallies: [],
  };
}

/** 一個空的回合（winner 為 null＝還沒記完）。id 與 game 由 syncMatch 決定。 */
export function newRally(o = {}) {
  return {
    id: '', game: 1, tStart: o.tStart ?? null, tEnd: o.tEnd ?? null, shots: (o.shots || []).map(newShot),
    totalShots: o.totalShots ?? null, winner: o.winner ?? null, endType: o.endType ?? null, errorReason: o.errorReason ?? null,
    keyPlayer: o.keyPlayer ?? null, pattern: o.pattern ?? null, override: o.override ?? null, note: o.note ?? '',
  };
}

/** 一拍。no 與 team 由 syncMatch 決定。 */
export function newShot(o = {}) {
  return {
    no: o.no ?? 0, t: o.t ?? null, team: o.team ?? null, player: o.player ?? null,
    startZone: o.startZone ?? null, endZone: o.endZone ?? null, type: o.type ?? null,
    direction: o.direction ?? null, initiative: o.initiative ?? null, formation: o.formation ?? null,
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
  if (!out.games.some(g => g.no === 1)) out.games.push({ no: 1, firstServer: { team: 'Us', player: playersOf('Us', disc)[0] }, firstReceiver: { team: 'Opp', player: playersOf('Opp', disc)[0] } });
  out.games.sort((a, b) => a.no - b.no);
  // 回合與擊球
  if (obj.rallies !== undefined && !Array.isArray(obj.rallies)) { errors.push('rallies 應該是陣列'); return fail(); }
  const types = shotTypes(disc), kps = keyPlayers(disc);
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
    });
    if (errors.length > e0) return;
    out.rallies.push({
      id: '', game: 1, tStart: r.tStart ?? null, tEnd: r.tEnd ?? null,
      shots: (r.shots || []).map(newShot),
      totalShots: r.totalShots ?? null, winner: r.winner ?? null, endType: r.endType ?? null, errorReason: r.errorReason ?? null,
      keyPlayer: r.keyPlayer ?? null, pattern: r.pattern ?? null,
      override: o && (o.serveTeam || o.server || o.serveSide) ? { serveTeam: o.serveTeam ?? null, server: o.server ?? null, serveSide: o.serveSide ?? null } : null,
      note: isStr(r.note) ? r.note : '',
    });
  });
  if (errors.length) return fail();
  return { ok: true, errors: [], match: syncMatch(out, { touch: false }) };
}
