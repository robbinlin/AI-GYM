// 結果頁用的純函式（不碰 DOM）：每次分析後預先算好逐格的球員位置與球的軌跡（播放時只查表）、
// 修正動作 → opts、復原／重做、匯出 JSON／CSV、匯入檢查、結果的指紋（比較兩次結果是否完全相同）。
import { trajectory } from './physics.js';
import { trackAt } from './tracker.js';
import { EVENT_NAME, EVENT_TYPES } from './events.js';
import { NET_HEIGHT } from './court.js';
import { isTouch, nonNeg } from './ui-values.js';

export const EXPORT_KIND = 'motionlab-volleyball';
export const EXPORT_VERSION = 1;

/** 二分搜尋：times 遞增，回傳最後一個 ≤ t 的索引（t 比第一個小時回傳 0）。 */
export function indexAt(times, t) {
  let lo = 0, hi = times.length - 1;
  if (hi < 0) return -1;
  if (t <= times[0]) return 0;
  if (t >= times[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= t) lo = m; else hi = m; }
  return lo;
}

/**
 * 每次分析後算一次：
 *   times：取樣時刻（原始格的時間）
 *   players：[{ id, team, name, label, x: Float32Array, y: Float32Array（沒有位置的格是 NaN）}]（只有可見的追蹤）
 *   ball：{ x, y, z, speed: Float32Array, seg: Int16Array（-1 = 沒有球）, conf: Uint8Array（0 low, 1 medium, 2 high）}
 *   segments：每段的取樣（給 3D 軌跡線），[{ key, confidence, i0, i1 }]，i0..i1 是 times 的索引範圍
 *   speedMax：球速上限（上色用）
 */
export function buildReplay(res, raw) {
  const times = Float64Array.from(raw.frames.map(f => f.t));
  const n = times.length;
  const players = [];
  for (const tr of res.tracks) {
    if (!tr.visible) continue;
    const x = new Float32Array(n).fill(NaN), y = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const p = trackAt(tr, times[i], 0.05);
      if (p) { x[i] = p[0]; y[i] = p[1]; }
    }
    players.push({ id: tr.id, team: tr.team, name: tr.name || '', label: playerLabel(tr), x, y });
  }
  const bx = new Float32Array(n).fill(NaN), by = new Float32Array(n).fill(NaN), bz = new Float32Array(n).fill(NaN), sp = new Float32Array(n).fill(NaN);
  const seg = new Int16Array(n).fill(-1), conf = new Uint8Array(n);
  const RANK = { low: 0, medium: 1, high: 2 };
  const segments = [];
  let speedMax = 0;
  res.ball.segments.forEach((s, si) => {
    let i0 = indexAt(times, s.tStart);
    if (times[i0] < s.tStart - 1e-9) i0++;
    let i1 = indexAt(times, s.tEnd);
    if (times[i1] > s.tEnd + 1e-9) i1--;
    if (i1 < i0) return;
    const ts = [];
    for (let i = i0; i <= i1; i++) ts.push(times[i]);
    const { P, V } = trajectory(s.p, s.v, s.tref, ts, s.k);
    for (let j = 0; j < ts.length; j++) {
      const i = i0 + j;
      bx[i] = P[j][0]; by[i] = P[j][1]; bz[i] = P[j][2];
      sp[i] = Math.hypot(V[j][0], V[j][1], V[j][2]);
      if (s.confidence !== 'low') speedMax = Math.max(speedMax, sp[i]);
      seg[i] = si; conf[i] = RANK[s.confidence] ?? 0;
    }
    segments.push({ key: s.key, index: si, confidence: s.confidence, i0, i1 });
  });
  return { times, players, ball: { x: bx, y: by, z: bz, speed: sp, seg, conf }, segments, speedMax: speedMax || 20, t0: n ? times[0] : 0, t1: n ? times[n - 1] : 0 };
}

/** 顯示用的球員名稱：使用者取的名字，沒有就用「A隊 #3」這種編號。 */
export function playerLabel(tr) { return tr.name ? tr.name : `${tr.team}隊 #${tr.id}`; }

// ---------- 修正 → opts ----------
const uniq = (a) => [...new Set(a)];
const clone = (o) => JSON.parse(JSON.stringify(o || {}));

/**
 * 套用一個修正，回傳新的 opts（不改原本的）。edit：
 *   { type: 'hide', id } / { type: 'restore', id }（救回被判為場外或多出來的，也會取消隱藏）
 *   { type: 'merge', into, from } / { type: 'team', id, team } / { type: 'name', id, name }
 *   { type: 'label', key, value }（value 空字串＝回到自動判斷）/ { type: 'contactRemove', key } / { type: 'contactAdd', t }
 *   { type: 'ballPoint', t, u, v }（同一格再點一次會取代）/ { type: 'ballPointClear', t }
 *   { type: 'rallyEnd', t, winner? } / { type: 'rallyEndClear', t }
 *   標註（不影響分析，見 analysisOpts）：{ type: 'recvRate', key, score（0–3）, reason } / { type: 'recvRateClear', key }（接發球的教練評分）、
 *   { type: 'rallyConfirm', key, fp } / { type: 'rallyUnconfirm', key }（回合已人工確認；key、fp 見 load.js 的 rallyKey、rallyFingerprint）
 */
export function applyEdit(opts, edit) {
  const o = clone(opts);
  switch (edit.type) {
    case 'hide': o.hideTracks = uniq([...(o.hideTracks || []), edit.id]); o.restore = (o.restore || []).filter(x => x !== edit.id); break;
    case 'restore': o.restore = uniq([...(o.restore || []), edit.id]); o.hideTracks = (o.hideTracks || []).filter(x => x !== edit.id); break;
    case 'merge': if (edit.into !== edit.from) o.mergeTracks = [...(o.mergeTracks || []), [edit.into, edit.from]]; break;
    case 'team': o.teamOf = { ...(o.teamOf || {}), [edit.id]: edit.team }; break;
    case 'name': { const nm = { ...(o.names || {}) }; const s = String(edit.name || '').trim().slice(0, 40); if (s) nm[edit.id] = s; else delete nm[edit.id]; o.names = nm; break; }
    case 'label': { const lb = { ...(o.labels || {}) }; if (edit.value && EVENT_TYPES.includes(edit.value)) lb[edit.key] = edit.value; else delete lb[edit.key]; o.labels = lb; break; }
    case 'contactRemove': o.contactsRemove = uniq([...(o.contactsRemove || []), edit.key]); break;
    case 'contactAdd': o.contactsAdd = uniq([...(o.contactsAdd || []), round4(edit.t)]); break;
    case 'ballPoint': o.ballPoints = [...(o.ballPoints || []).filter(b => Math.abs(b.t - edit.t) > 1e-6), { t: round4(edit.t), u: round2(edit.u), v: round2(edit.v) }].sort((a, b) => a.t - b.t); break;
    case 'ballPointClear': o.ballPoints = (o.ballPoints || []).filter(b => Math.abs(b.t - edit.t) > 1e-6); break;
    case 'rallyEnd': o.rallyEnds = [...(o.rallyEnds || []).filter(e => Math.abs(rt(e) - edit.t) > 1e-6), edit.winner ? { t: round4(edit.t), winner: edit.winner } : round4(edit.t)].sort((a, b) => rt(a) - rt(b)); break;
    case 'rallyEndClear': o.rallyEnds = (o.rallyEnds || []).filter(e => Math.abs(rt(e) - edit.t) > 1e-6); break;
    case 'recvRate': { if (!(Number.isInteger(edit.score) && edit.score >= 0 && edit.score <= 3)) throw new Error('接發球評分要是 0–3 的整數'); o.recvRatings = { ...(o.recvRatings || {}), [String(edit.key)]: { s: edit.score, r: String(edit.reason || '') } }; break; }
    case 'recvRateClear': { const r = { ...(o.recvRatings || {}) }; delete r[String(edit.key)]; o.recvRatings = r; break; }
    // 確認時一起存回合內容的指紋（load.js 的 rallyFingerprint）；舊版存的鍵陣列直接換成新的格式
    case 'rallyConfirm': o.confirmed = { ...(o.confirmed && !Array.isArray(o.confirmed) ? o.confirmed : {}), [String(edit.key)]: String(edit.fp ?? '') }; break;
    case 'rallyUnconfirm': { const c = { ...(o.confirmed && !Array.isArray(o.confirmed) ? o.confirmed : {}) }; delete c[String(edit.key)]; o.confirmed = c; break; }
    default: throw new Error('unknown edit ' + edit.type);
  }
  for (const k of Object.keys(o)) { const v = o[k]; if ((Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) delete o[k]; }
  return o;
}
const rt = (e) => (typeof e === 'number' ? e : e.t);
const round4 = (x) => Math.round(x * 1e4) / 1e4;
const round2 = (x) => Math.round(x * 100) / 100;

/** 修正的白話描述（復原清單用）。 */
export function describeEdit(e, nameOf = (id) => `#${id}`) {
  const tt = (t) => `${t.toFixed(2)} 秒`;
  switch (e.type) {
    case 'hide': return `隱藏 ${nameOf(e.id)}`;
    case 'restore': return `顯示 ${nameOf(e.id)}`;
    case 'merge': return `把 ${nameOf(e.from)} 合併到 ${nameOf(e.into)}`;
    case 'team': return `${nameOf(e.id)} 改到 ${e.team} 隊`;
    case 'name': return e.name ? `${nameOf(e.id)} 改名為「${e.name}」` : `清除 ${nameOf(e.id)} 的名稱`;
    case 'label': return e.value ? `事件改為「${EVENT_NAME[e.value]}」` : '事件類型改回自動判斷';
    case 'contactRemove': return '刪除一個觸球';
    case 'contactAdd': return `在 ${tt(e.t)} 新增觸球`;
    case 'ballPoint': return `在 ${tt(e.t)} 標出球的位置`;
    case 'ballPointClear': return `清除 ${tt(e.t)} 的球位置`;
    case 'rallyEnd': return `在 ${tt(e.t)} 結束回合${e.winner ? `（${e.winner} 隊得分）` : ''}`;
    case 'rallyEndClear': return `取消 ${tt(e.t)} 的回合結束`;
    // 評分的描述不寫分數：修正紀錄在練習模式也看得到，不能先洩漏教練的分數
    case 'recvRate': return '記一次接發球評分';
    case 'recvRateClear': return '清除一次接發球評分';
    case 'rallyConfirm': return '確認一個回合';
    case 'rallyUnconfirm': return '取消確認一個回合';
    default: return e.type;
  }
}

/** 只是標註、不影響分析的 opts 鍵（評分與回合確認）。 */
export const ANNOT_KEYS = ['recvRatings', 'confirmed'];
/** 給 analyzeVolleyball 的 opts：拿掉標註（改評分、確認回合時不必重算，快取也不會失效）。 */
export function analysisOpts(opts) {
  const o = { ...(opts || {}) };
  for (const k of ANNOT_KEYS) delete o[k];
  return o;
}

/** 復原／重做：存的是每一步的 opts 快照（opts 很小）。 */
export function createHistory(initial = {}) {
  const stack = [{ opts: clone(initial), edit: null }];
  let pos = 0;
  return {
    get opts() { return stack[pos].opts; },
    get canUndo() { return pos > 0; },
    get canRedo() { return pos < stack.length - 1; },
    get position() { return pos; },
    get size() { return stack.length; },
    entries() { return stack.slice(1).map((s, i) => ({ edit: s.edit, done: i < pos })); },
    push(edit) { const next = applyEdit(stack[pos].opts, edit); stack.splice(pos + 1); stack.push({ opts: next, edit }); pos++; return next; },
    undo() { if (pos > 0) pos--; return stack[pos].opts; },
    redo() { if (pos < stack.length - 1) pos++; return stack[pos].opts; },
    reset(o = {}) { stack.splice(0, stack.length, { opts: clone(o), edit: null }); pos = 0; },
  };
}

// ---------- 比較用的指紋 ----------
/** 把結果轉成穩定的字串（略過函式；typed array 轉一般陣列）。兩次分析輸入相同時字串必須完全相同。 */
export function resultFingerprint(res) {
  const seen = new WeakSet();
  return JSON.stringify(res, function (k, v) {
    if (typeof v === 'function') return undefined;
    if (ArrayBuffer.isView(v)) return Array.from(v);
    if (v && typeof v === 'object') { if (seen.has(v)) return '[ref]'; seen.add(v); }
    return v;
  });
}

// ---------- 匯出／匯入 ----------
/** 匯出完整的重現資料：raw（逐格偵測）、校正點、opts、網高、版本。 */
export function makeExport({ raw, calibPoints, netHeight, opts, appVersion, simulated = false, source = '' }) {
  return {
    kind: EXPORT_KIND, version: EXPORT_VERSION, appVersion: appVersion || '', simulated: !!simulated, source,
    netHeight, calib: { points: calibPoints.map(p => ({ id: p.id, u: p.u, v: p.v })), width: raw.width, height: raw.height },
    opts: clone(opts), raw,
  };
}

/** 檢查匯入的 JSON。回傳 { ok, data } 或 { ok:false, error（白話）}。 */
export function parseImport(obj) {
  if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch { return { ok: false, error: '這不是 JSON 檔，或檔案不完整。' }; } }
  if (!obj || obj.kind !== EXPORT_KIND) return { ok: false, error: '這不是排球分析匯出的檔案。' };
  if (obj.version > EXPORT_VERSION) return { ok: false, error: '這個檔案是用較新的版本匯出的，請更新頁面後再試。' };
  const raw = obj.raw;
  if (!raw || !Array.isArray(raw.frames) || !raw.frames.length || !(raw.width > 0) || !(raw.height > 0)) return { ok: false, error: '檔案裡沒有逐格的偵測資料。' };
  if (!obj.calib || !Array.isArray(obj.calib.points)) return { ok: false, error: '檔案裡沒有校正點。' };
  const netHeight = Number.isFinite(obj.netHeight) ? obj.netHeight : (raw.netHeight ?? NET_HEIGHT.men);
  return { ok: true, data: { raw: { ...raw, netHeight }, calibPoints: obj.calib.points, netHeight, opts: obj.opts || {}, simulated: !!obj.simulated, appVersion: obj.appVersion || '', source: obj.source || '' } };
}

const csvCell = (v) => { if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return ''; const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const fx = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');

/** 逐格位置 CSV：每格一列，欄位是時間、球的 x,y,z,速度,信心，接著每位球員的 x,y。 */
export function positionsCsv(replay) {
  const CONF = ['low', 'medium', 'high'];
  const head = ['t_s', 'ball_x_m', 'ball_y_m', 'ball_z_m', 'ball_speed_mps', 'ball_confidence'];
  for (const p of replay.players) head.push(`${p.label}_x_m`, `${p.label}_y_m`);
  const rows = [head.map(csvCell).join(',')];
  const b = replay.ball;
  for (let i = 0; i < replay.times.length; i++) {
    const has = b.seg[i] >= 0;
    const r = [fx(replay.times[i], 3), has ? fx(b.x[i], 3) : '', has ? fx(b.y[i], 3) : '', has ? fx(b.z[i], 3) : '', has ? fx(b.speed[i], 2) : '', has ? CONF[b.conf[i]] : ''];
    for (const p of replay.players) r.push(fx(p.x[i], 3), fx(p.y[i], 3));
    rows.push(r.map(csvCell).join(','));
  }
  return rows.join('\n') + '\n';
}

/** 事件表 CSV。 */
export function eventsCsv(res, nameOf = (id) => (id == null ? '' : `#${id}`)) {
  const head = ['rally', 't_s', 'type', 'type_name', 'team', 'player', 'x_m', 'y_m', 'z_m', 'speed_out_mps', 'confidence', 'reason'];
  const rows = [head.join(',')];
  for (const e of res.events.filter(isTouch)) {
    const vo = e.vOut ? Math.hypot(...e.vOut) : NaN;
    rows.push([e.rally + 1, fx(e.t, 3), e.type, e.name, e.team, nameOf(e.player), fx(e.p?.[0], 2), fx(e.p?.[1], 2), fx(nonNeg(e.p?.[2]), 2), fx(vo, 2), e.confidence, e.reason].map(csvCell).join(','));
  }
  return rows.join('\n') + '\n';
}
