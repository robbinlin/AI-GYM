// 網球「我的進度」的資料格式（規格第 5 節）：索引、紀錄、驗證、遷移、匯出入、刪除規則、CSV。
// 這個檔案不碰 DOM 也不碰 localStorage（儲存在 js/app/tennis-storage.js），可以在 node 裡測。
// 匯入的檔案與存在裝置上的資料都當成不可信：型別、長度、數值都檢查，使用者打的字一律只當文字。
import { METRICS, METRIC, applies, gapOf } from './metrics.js';
import { csvSafe } from './session.js';
import { ISSUES } from './diagnose.js';
import { SPACING_MODE, spaceFlag } from './spacing.js';
import { TYPE_NAME } from './strokes.js';

export const PROGRESS_V = 1;
export const FORMAT = 'motionlab-tennis-progress';
export const LIMITS = {
  profiles: 12, sessions: 300, bytes: 2.5 * 1024 * 1024, warnFrac: 0.8, strokes: 60, importBytes: 5 * 1024 * 1024,
  name: 24, label: 40, note: 200, focusLog: 200,
};
export const TYPES = ['forehand', 'backhand1', 'backhand2', 'serve', 'unknown'];
export const METRIC_KEYS = METRICS.map(m => m.key);
/** 可以當練習重點的指標（揮拍空間要等分類模式上線，見規格 4.2.5）。 */
export const FOCUS_METRICS = ['turn', 'knee', 'lean', 'finish', 'offImpact', 'offPrep', 'space'];
const ISSUE_KEYS = new Set([...ISSUES.map(i => i.key), 'spaceTight', 'spaceFar']);
const VIEWS = ['side', 'diagonal', 'frontback', 'unknown'];
const CONFS = ['high', 'mid', 'low'];
const ID_RE = /^[A-Za-z0-9]{1,40}$/;

export const isId = (v) => typeof v === 'string' && ID_RE.test(v);
export const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const finOrNull = (v) => v === null || fin(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
/** 時間：只收嚴格的 ISO-8601（例如 2026-12-23T09:30:00.000Z 或 …+08:00）。Date.parse 會接受「=HYPERLINK(...) 2020」這種字串，不能只靠它。 */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
export const isoOk = (v) => typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));
/** 算法版本：tn-<數字>。 */
const ALGO_RE = /^tn-\d{1,3}$/;
export const algoOk = (v) => typeof v === 'string' && ALGO_RE.test(v);
/** 依實際時間排序用（不是比字串：時區寫法不同的時間字串，字串順序和時間順序不一定一樣）。 */
export const atMs = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? 0 : t; };
export const byAt = (a, b) => atMs(a.at) - atMs(b.at);
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : null);
/** 指標值存檔時的位數：角度與公分 1 位，揮拍空間 2 位。 */
const roundMetric = (k, v) => (v == null ? null : METRIC[k]?.digits ? r2(v) : r1(v));
/** 只保留指定的鍵（避免 __proto__ 之類的鍵被當成一般欄位寫進物件）。 */
function pickKeys(obj, allowed, fn) {
  const out = {};
  if (!isPlain(obj)) return out;
  for (const k of Object.keys(obj)) if (allowed(k)) { const v = fn(obj[k], k); if (v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true }); }
  return out;
}
/** 原樣保留不認得的欄位（往後相容），再用驗證過的欄位蓋過去。 */
const keep = (obj, fixed) => ({ ...obj, ...fixed });

/** id：時間的 36 進位＋4 個隨機字元（和 store.js 一樣）。 */
export function newId(now = Date.now(), rnd = Math.random) {
  let s = ''; for (let i = 0; i < 4; i++) s += Math.floor(rnd() * 36).toString(36);
  return Math.floor(now).toString(36) + s;
}
export const emptyIndex = () => ({ v: PROGRESS_V, activeProfile: null, autoSave: true, profiles: [], sessions: [], pairs: [] });
/** 名稱：去掉頭尾空白與控制字元，最多 max 個字。空的回傳 ''。 */
export function cleanName(v, max = LIMITS.name) {
  if (typeof v !== 'string') return '';
  return [...v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('');
}

// ---------- 驗證 ----------
function validFocus(f) {
  if (f == null) return null;
  if (!isPlain(f) || !FOCUS_METRICS.includes(f.metric) || !TYPES.includes(f.type)) return undefined;
  return keep(f, { metric: f.metric, type: f.type, setAt: isoOk(f.setAt) ? f.setAt : null, baseline: isId(f.baseline) ? f.baseline : null });
}
export function validateProfile(p) {
  if (!isPlain(p) || !isId(p.id)) return { ok: false, error: '球員的 id 不對' };
  const name = cleanName(p.name);
  if (!name) return { ok: false, error: '球員名稱是空的' };
  const focus = validFocus(p.focus);
  if (focus === undefined) return { ok: false, error: '練習重點的格式不對' };
  const log = Array.isArray(p.focusLog) ? p.focusLog.filter(x => isPlain(x) && FOCUS_METRICS.includes(x.metric) && TYPES.includes(x.type)).slice(-LIMITS.focusLog).map(x => keep(x, { metric: x.metric, type: x.type, from: isoOk(x.from) ? x.from : null, to: isoOk(x.to) ? x.to : null })) : [];
  return { ok: true, profile: keep(p, { id: p.id, name, hand: p.hand === 'R' || p.hand === 'L' ? p.hand : '', createdAt: isoOk(p.createdAt) ? p.createdAt : null, updatedAt: isoOk(p.updatedAt) ? p.updatedAt : null, demo: p.demo === true, focus, focusLog: log }) };
}
/** trend 的一格：[中位數, 第25百分位, 第75百分位, 有效拍數, 超過問題門檻的拍數, 未達標的拍數（第 6 個，較早的紀錄沒有）]。 */
function validTrendCell(a) {
  if (!Array.isArray(a) || (a.length !== 5 && a.length !== 6)) return undefined;
  if (!fin(a[0]) || !finOrNull(a[1]) || !finOrNull(a[2])) return undefined;   // 中位數是 null 會被畫在 0：拒絕
  const n = a[3], cnt = (x) => Number.isInteger(x) && x >= 0 && x <= n;
  if (!Number.isInteger(n) || n < 1 || n > 10000 || !cnt(a[4]) || (a.length === 6 && !cnt(a[5]))) return undefined;
  return a.slice();
}
function validTrend(t) {
  return pickKeys(t, k => TYPES.includes(k), (byM) => pickKeys(byM, k => METRIC_KEYS.includes(k), validTrendCell));
}
const validTypes = (t) => pickKeys(t, k => TYPES.includes(k), v => (Number.isInteger(v) && v >= 0 && v <= 10000 ? v : undefined));
export function validateSummary(s) {
  if (!isPlain(s) || !isId(s.id) || !isId(s.profileId)) return { ok: false, error: '紀錄摘要的 id 不對' };
  if (!isoOk(s.at)) return { ok: false, error: '紀錄的時間不對' };
  if (!Number.isInteger(s.n) || s.n < 0 || s.n > 10000) return { ok: false, error: '拍數不對' };
  if (s.algo != null && !algoOk(s.algo)) return { ok: false, error: '算法版本不對' };
  return { ok: true, summary: keep(s, {
    id: s.id, profileId: s.profileId, at: s.at, label: str(s.label, LIMITS.label), hand: s.hand === 'L' ? 'L' : 'R', view: VIEWS.includes(s.view) ? s.view : 'unknown',
    n: s.n, types: validTypes(s.types), main: typeof s.main === 'string' && ISSUE_KEYS.has(s.main) ? s.main : null, algo: s.algo || 'tn-1', updatedAt: isoOk(s.updatedAt) ? s.updatedAt : null,
    hasClip: s.hasClip === true, hasVideo: s.hasVideo === true, demo: s.demo === true, bytes: Number.isInteger(s.bytes) && s.bytes >= 0 ? s.bytes : 0, trend: validTrend(s.trend),
  }) };
}
export function validatePair(p) {
  if (!isPlain(p) || !isId(p.id) || !isId(p.profileId) || !isId(p.a) || !isId(p.b) || p.a === p.b) return { ok: false, error: '對照組的 id 不對' };
  if (!FOCUS_METRICS.includes(p.metric) && !METRIC_KEYS.includes(p.metric)) return { ok: false, error: '對照組的指標不認得' };
  if (!TYPES.includes(p.type)) return { ok: false, error: '對照組的拍型不認得' };
  return { ok: true, pair: keep(p, { id: p.id, profileId: p.profileId, a: p.a, b: p.b, metric: p.metric, type: p.type,
    strokeA: Number.isInteger(p.strokeA) ? p.strokeA : null, strokeB: Number.isInteger(p.strokeB) ? p.strokeB : null,
    anchor: str(p.anchor, 16) || 'metric', verdict: str(p.verdict, 24), maybe: p.maybe === true, stale: p.stale === true, uA: isoOk(p.uA) ? p.uA : null, uB: isoOk(p.uB) ? p.uB : null, medA: finOrNull(p.medA) ? p.medA : null, medB: finOrNull(p.medB) ? p.medB : null, at: isoOk(p.at) ? p.at : null }) };
}

/**
 * 驗證索引。結構不對（不是物件、v 不是整數、缺陣列）回傳 ok:false；個別壞掉的列丟掉並記在 errors。
 * 不認得的欄位原樣保留。opts.allowNewer：較新版本的資料只做唯讀顯示時用。
 */
export function validateIndex(obj, opts = {}) {
  if (!isPlain(obj)) return { ok: false, errors: ['索引不是物件'] };
  if (!Number.isInteger(obj.v) || obj.v < 0) return { ok: false, errors: ['索引沒有版本'] };
  if (obj.v > PROGRESS_V && !opts.allowNewer) return { ok: false, errors: ['索引是較新的版本'], newer: true };
  for (const k of ['profiles', 'sessions', 'pairs']) if (!Array.isArray(obj[k])) return { ok: false, errors: [`索引缺少 ${k}`] };
  const errors = [];
  const profiles = [], pids = new Set();
  for (const p of obj.profiles) { const r = validateProfile(p); if (r.ok && !pids.has(r.profile.id)) { profiles.push(r.profile); pids.add(r.profile.id); } else errors.push(r.error || '球員重複'); }
  const sessions = [], sids = new Set();
  for (const s of obj.sessions) { const r = validateSummary(s); if (r.ok && pids.has(r.summary.profileId) && !sids.has(r.summary.id)) { sessions.push(r.summary); sids.add(r.summary.id); } else errors.push(r.error || '紀錄的球員不存在或重複'); }
  const pairs = [];
  for (const p of obj.pairs) { const r = validatePair(p); if (r.ok && sids.has(r.pair.a) && sids.has(r.pair.b)) pairs.push(r.pair); else errors.push(r.error || '對照組的紀錄不存在'); }
  for (const p of profiles) if (p.focus && p.focus.baseline && !sids.has(p.focus.baseline)) p.focus = { ...p.focus, baseline: null };
  const index = keep(obj, { v: obj.v, activeProfile: pids.has(obj.activeProfile) ? obj.activeProfile : profiles[0]?.id ?? null, autoSave: obj.autoSave !== false, profiles, sessions, pairs });
  return { ok: true, index, errors };
}

function validSp(sp) {
  if (sp == null) return null;
  if (!isPlain(sp)) return undefined;
  const nums = {};
  for (const k of ['side', 'spread', 'front', 'frontLo', 'frontHi', 'q', 'qc', 'ex', 'kz']) { if (sp[k] != null && !fin(sp[k])) return undefined; nums[k] = sp[k] ?? null; }
  return keep(sp, { ...nums, conf: CONFS.includes(sp.conf) ? sp.conf : 'low', reasons: Array.isArray(sp.reasons) ? sp.reasons.filter(x => typeof x === 'string').slice(0, 12).map(x => x.slice(0, 16)) : [], caps: Array.isArray(sp.caps) ? sp.caps.filter(x => typeof x === 'string').slice(0, 6).map(x => x.slice(0, 16)) : [], cls: ['tight', 'ok', 'far'].includes(sp.cls) ? sp.cls : null, near: sp.near === true });
}
function validStroke(s) {
  if (!isPlain(s) || !Number.isInteger(s.key) || !Number.isInteger(s.c) || !TYPES.includes(s.type)) return null;
  if (!Number.isInteger(s.i) || s.i < 0 || s.i > 10000) return null;   // 拍次是負的或不是整數：這一拍不可信
  const m = pickKeys(s.m, k => METRIC_KEYS.includes(k), v => (finOrNull(v) ? v : undefined));
  const f = pickKeys(s.f, k => METRIC_KEYS.includes(k), v => (Number.isInteger(v) && Math.abs(v) <= 100 ? v : undefined));
  const sp = validSp(s.sp);
  if (sp === undefined) return null;
  return keep(s, { i: s.i, key: s.key, c: s.c, t: fin(s.t) ? s.t : 0, type: s.type, typeAuto: TYPES.includes(s.typeAuto) ? s.typeAuto : s.type,
    manual: s.manual === true, partial: s.partial === true, peak: fin(s.peak) ? s.peak : null, m, f, sp, flags: Array.isArray(s.flags) ? s.flags.filter(k => METRIC_KEYS.includes(k)) : [] });
}
function validEdits(e) {
  const typeKey = (k) => /^-?\d{1,7}$/.test(k);
  return {
    types: pickKeys(e?.types, typeKey, v => (TYPES.includes(v) ? v : undefined)),
    shift: pickKeys(e?.shift, typeKey, v => (Number.isInteger(v) && Math.abs(v) <= 60 ? v : undefined)),
    skip: Array.isArray(e?.skip) ? e.skip.filter(Number.isInteger).slice(0, 500) : [],
    add: Array.isArray(e?.add) ? e.add.filter(fin).slice(0, 500) : [],
  };
}
/** 驗證一筆完整的紀錄。回傳 { ok, session, errors }。 */
export function validateSession(obj) {
  if (!isPlain(obj)) return { ok: false, errors: ['紀錄不是物件'] };
  if (!Number.isInteger(obj.v) || obj.v > PROGRESS_V) return { ok: false, errors: ['紀錄的版本不對'] };
  if (!isId(obj.id) || !isId(obj.profileId)) return { ok: false, errors: ['紀錄的 id 不對'] };
  if (!isoOk(obj.at)) return { ok: false, errors: ['紀錄的時間不對'] };
  if (obj.algo != null && !algoOk(obj.algo)) return { ok: false, errors: ['算法版本不對'] };
  if (!Array.isArray(obj.strokes) || obj.strokes.length > LIMITS.strokes) return { ok: false, errors: ['逐拍資料不對'] };
  const strokes = obj.strokes.map(validStroke);
  if (strokes.some(s => s == null)) return { ok: false, errors: ['有一拍的資料不對'] };
  const src = isPlain(obj.source) ? obj.source : {};
  const source = keep(src, { name: str(src.name, 200), head: typeof src.head === 'string' && /^[0-9a-f]{1,64}$/.test(src.head) ? src.head : null, size: fin(src.size) ? src.size : null, lastModified: fin(src.lastModified) ? src.lastModified : null, duration: fin(src.duration) ? src.duration : null, width: fin(src.width) ? src.width : null, height: fin(src.height) ? src.height : null, fps: fin(src.fps) ? src.fps : null, slow: fin(src.slow) ? src.slow : 1 });
  const q = isPlain(obj.quality) ? obj.quality : {};
  const quality = keep(q, { total: fin(q.total) ? q.total : null, detected: fin(q.detected) ? q.detected : null, filled: fin(q.filled) ? q.filled : null, model: str(q.model, 40), playerFrac: fin(q.playerFrac) ? q.playerFrac : null });
  const cam = pickKeys(obj.cam, k => TYPES.includes(k), c => (isPlain(c) && fin(c.angle) ? { angle: c.angle, toward: c.toward === true, right: c.right === true, ...(fin(c.tz) ? { tz: c.tz } : {}), ...(fin(c.tx) ? { tx: c.tx } : {}) } : undefined));
  const n = Number.isInteger(obj.n) && obj.n >= strokes.length ? obj.n : strokes.length;
  const session = keep(obj, {
    v: obj.v, id: obj.id, profileId: obj.profileId, at: obj.at, updatedAt: isoOk(obj.updatedAt) ? obj.updatedAt : obj.at,
    label: cleanName(obj.label, LIMITS.label), note: str(obj.note, LIMITS.note), demo: obj.demo === true, algo: obj.algo || 'tn-1',
    source, hand: obj.hand === 'L' ? 'L' : 'R', handAuto: obj.handAuto === true, view: VIEWS.includes(obj.view) ? obj.view : 'unknown', cam, quality,
    face: isPlain(obj.face) && fin(obj.face.deg) && Math.abs(obj.face.deg) <= 180 && fin(obj.face.r) && obj.face.r >= 0 && obj.face.r <= 1 ? { deg: obj.face.deg, r: obj.face.r } : null,
    T: fin(obj.T) ? obj.T : null, edits: validEdits(obj.edits), strokes, truncated: obj.truncated === true, n, types: validTypes(obj.types),
    diag: { main: Array.isArray(obj.diag?.main) ? obj.diag.main.filter(k => ISSUE_KEYS.has(k)) : [], minor: Array.isArray(obj.diag?.minor) ? obj.diag.minor.filter(k => ISSUE_KEYS.has(k)) : [] },
    trend: validTrend(obj.trend),
  });
  return { ok: true, session, errors: [] };
}

// ---------- 遷移 ----------
/** migrations[v]：把 v 版的索引變成 v+1 版（純函式）。目前只有 v1，沒有要搬的舊資料。 */
export const MIGRATIONS = {};
/** 依序套用遷移。回傳 { ok, obj, migrated }；缺少某一步的遷移函式時 ok:false。 */
export function migrateIndex(obj, migrations = MIGRATIONS) {
  let cur = obj, migrated = false;
  while (isPlain(cur) && Number.isInteger(cur.v) && cur.v < PROGRESS_V) {
    const fn = migrations[cur.v];
    if (typeof fn !== 'function') return { ok: false, obj, migrated };
    const next = fn(structuredClone(cur));
    if (!isPlain(next) || !Number.isInteger(next.v) || next.v <= cur.v) return { ok: false, obj, migrated };
    cur = next; migrated = true;
  }
  return { ok: true, obj: cur, migrated };
}

// ---------- 從分析結果產生紀錄 ----------
const quantile = (sorted, p) => { if (!sorted.length) return null; const x = (sorted.length - 1) * p, lo = Math.floor(x), hi = Math.ceil(x); return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo); };
const median = (a) => quantile(a.slice().sort((x, y) => x - y), 0.5);
/** 這一拍的這個指標算不算超標（一律用目前的門檻從數值重算，不看存起來的 flags）。 */
export function isBad(key, v, stroke, mode = SPACING_MODE) {
  const m = METRIC[key];
  if (!m || v == null || !fin(v) || m.refOnly) return false;
  if (m.spacing) return spaceFlag({ ...(stroke.sp || {}), space: v }, stroke.type, mode);
  return m.bad(v);
}
/**
 * 每拍型、每指標的 [中位數, 第25百分位, 第75百分位, 有效拍數, 超過問題門檻的拍數, 未達標的拍數]。strokes 是存檔格式（m、type、sp）。
 * 「超過問題門檻」用 isBad（結果頁問題卡的界線）；「未達標」用 gapOf（離目標還有差距）。兩個定義和結論卡、時間線一樣。
 */
export function trendOf(strokes, mode = SPACING_MODE) {
  const out = {};
  for (const type of TYPES) {
    const ss = strokes.filter(s => s.type === type);
    if (!ss.length) continue;
    const byM = {};
    for (const m of METRICS) {
      if (!applies(m.key, type)) continue;
      const vals = ss.map(s => s.m?.[m.key]).filter(fin);
      if (!vals.length) continue;
      const sorted = vals.slice().sort((a, b) => a - b);
      byM[m.key] = [roundMetric(m.key, quantile(sorted, 0.5)), roundMetric(m.key, quantile(sorted, 0.25)), roundMetric(m.key, quantile(sorted, 0.75)), vals.length, ss.filter(s => isBad(m.key, s.m?.[m.key], s, mode)).length, vals.filter(v => gapOf(m.key, v) > 0).length];
    }
    out[type] = byM;
  }
  return out;
}
/** 一筆紀錄裡某拍型、某指標的超標拍數（用目前的門檻重算）。 */
export const badCount = (session, type, key, mode) => session.strokes.filter(s => s.type === type && isBad(key, s.m?.[key], s, mode)).length;

/** 拍攝角度（規格 8.2）：每個拍型一組 { angle（度，0＝朝向或背向鏡頭）, toward, right }。 */
export function camOf(strokes) {
  const out = {};
  for (const type of TYPES) {
    const ds = strokes.filter(s => s.type === type && s.dir).map(s => s.dir);
    if (!ds.length) continue;
    // tz、tx：擊球方向 z、x 分量的中位數（帶正負號）。接近 0 表示每拍的方向一下朝鏡頭、一下背向，toward／right 不可靠（比較時就不看）
    const tz = median(ds.map(d => d[2])), tx = median(ds.map(d => d[0]));
    out[type] = { angle: r1(median(ds.map(d => Math.atan2(Math.abs(d[0]), Math.abs(d[2])) * 180 / Math.PI))), toward: tz > 0, right: tx > 0, tz: r2(tz), tx: r2(tx) };
  }
  return out;
}
function storeStroke(s) {
  const m = {};
  for (const k of METRIC_KEYS) if (k in s.metrics) m[k] = roundMetric(k, s.metrics[k]);
  const sp = s.sp ? { side: r3(s.sp.side), spread: r3(s.sp.spread), front: r3(s.sp.front), frontLo: r3(s.sp.frontLo), frontHi: r3(s.sp.frontHi), q: r3(s.sp.q), qc: r3(s.sp.qc), ex: r3(s.sp.ex), kz: r3(s.sp.kz), conf: s.sp.conf, reasons: s.sp.reasons.slice(), caps: (s.sp.caps || []).slice(), cls: s.sp.cls, near: !!s.sp.near } : null;
  return { i: s.index, key: s.key, c: s.c, t: r2(s.time) ?? 0, type: s.type, typeAuto: s.typeAuto, manual: !!s.manual, partial: !!s.partial, peak: r2(s.peak), m, f: { ...(s.mf || {}) }, sp, flags: s.flags.slice() };
}
/** 影片檔名去掉副檔名，當成紀錄的預設名稱。 */
export const labelFromName = (name) => cleanName(String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, ''), LIMITS.label) || '未命名的影片';

/**
 * 分析結果 → 一筆紀錄（不含影片內容）。
 * meta：{ id, profileId, at, updatedAt?, label, note?, demo, source: { name, size, lastModified, duration, width, height, fps, slow }, edits }
 */
export function sessionFromResult(res, meta) {
  const all = res.strokes.map(storeStroke);
  const types = {}; for (const s of all) types[s.type] = (types[s.type] || 0) + 1;
  // 擊球格球員高度佔畫面高度的比例（各拍中位數）
  const H = meta.source?.height;
  const fr = H && res.S?.img ? res.strokes.map(s => { const p = res.S.img[s.c]; return (Math.max(p[27][1], p[28][1]) - p[0][1]) / H; }) : [];
  return {
    v: PROGRESS_V, id: meta.id, profileId: meta.profileId, at: meta.at, updatedAt: meta.updatedAt || meta.at,
    label: cleanName(meta.label, LIMITS.label) || '未命名的影片', note: str(meta.note || '', LIMITS.note), demo: !!meta.demo, algo: res.algo || 'tn-1',
    source: { name: str(meta.source?.name || '', 200), head: typeof meta.source?.head === 'string' ? meta.source.head.slice(0, 64) : null, size: meta.source?.size ?? null, lastModified: meta.source?.lastModified ?? null, duration: meta.source?.duration ?? null, width: meta.source?.width ?? null, height: meta.source?.height ?? null, fps: r2(meta.source?.fps ?? res.quality?.sourceFps) ?? null, slow: meta.source?.slow ?? 1 },
    hand: res.hand, handAuto: !!res.handAuto, view: res.view || 'unknown', cam: camOf(res.strokes), face: res.facing && fin(res.facing.deg) && fin(res.facing.r) ? { deg: res.facing.deg, r: res.facing.r } : null,
    quality: { total: res.quality?.total ?? null, detected: res.quality?.detected ?? null, filled: res.quality?.filled ?? null, model: str(res.quality?.model || '', 40), playerFrac: fr.length ? r3(median(fr)) : null },
    T: r2(res.T), edits: validEdits(meta.edits), strokes: all.slice(0, LIMITS.strokes), truncated: all.length > LIMITS.strokes, n: all.length, types,
    diag: { main: res.diag.main.map(i => i.key), minor: res.diag.minor.map(i => i.key) }, trend: trendOf(all),
  };
}
/** 索引裡的摘要（列表與時間線只讀這個）。 */
export function summarize(session, extra = {}) {
  return {
    id: session.id, profileId: session.profileId, at: session.at, updatedAt: session.updatedAt || session.at, label: session.label, hand: session.hand, view: session.view,
    n: session.n ?? session.strokes.length, types: { ...(session.types || {}) }, main: session.diag?.main?.[0] ?? null, algo: session.algo,
    hasClip: !!extra.hasClip, hasVideo: !!extra.hasVideo, demo: !!session.demo, bytes: JSON.stringify(session).length, trend: session.trend || trendOf(session.strokes),
  };
}

// ---------- 刪除規則（規格 4.6） ----------
/** 刪一筆紀錄：對照組一併刪；是基準的話基準清空（練習重點保留）。回傳新的索引（不改原物件）。 */
export function removeSessionFrom(index, id) {
  return { ...index, sessions: index.sessions.filter(s => s.id !== id), pairs: index.pairs.filter(p => p.a !== id && p.b !== id),
    profiles: index.profiles.map(p => (p.focus && p.focus.baseline === id ? { ...p, focus: { ...p.focus, baseline: null } } : p)) };
}
/** 刪球員：連同他的全部紀錄與對照組。回傳 { index, removed: [紀錄 id] }。 */
export function removeProfileFrom(index, pid) {
  const removed = index.sessions.filter(s => s.profileId === pid).map(s => s.id);
  const profiles = index.profiles.filter(p => p.id !== pid);
  return { removed, index: { ...index, profiles, sessions: index.sessions.filter(s => s.profileId !== pid), pairs: index.pairs.filter(p => p.profileId !== pid && !removed.includes(p.a) && !removed.includes(p.b)), activeProfile: index.activeProfile === pid ? profiles[0]?.id ?? null : index.activeProfile } };
}
/** 「刪除最舊的 n 筆」：不含任何球員目前的基準，也不含在對照組裡的紀錄。 */
export function oldestDeletable(index, n = 20) {
  const keepIds = new Set([...index.profiles.map(p => p.focus?.baseline).filter(Boolean), ...index.pairs.flatMap(p => [p.a, p.b])]);
  return index.sessions.filter(s => !keepIds.has(s.id)).sort(byAt).slice(0, n).map(s => s.id);
}

// ---------- 匯出 ----------
export const EXPORT_NOTE = '動析 Motion Lab 網球「我的進度」的匯出檔：球員、每次分析的摘要與逐拍數字。不含動作片段（關節點座標）與影片。檔案裡有球員名稱、影片檔名與備註，傳給別人前請留意。';
/** 匯出 JSON 的內容。sessions：完整紀錄的陣列（已讀好）。opts：{ profileId（null＝全部）, includeDemo, now } */
export function exportObject(index, sessions, opts = {}) {
  const pick = (pid, demo) => (opts.profileId == null || pid === opts.profileId) && (opts.includeDemo || !demo);
  const profiles = index.profiles.filter(p => pick(p.id, p.demo));
  const pids = new Set(profiles.map(p => p.id));
  const ss = sessions.filter(s => pids.has(s.profileId) && pick(s.profileId, s.demo));
  const sids = new Set(ss.map(s => s.id));
  return { format: FORMAT, v: PROGRESS_V, note: EXPORT_NOTE, exportedAt: new Date(opts.now ?? Date.now()).toISOString(), profiles, sessions: ss, pairs: index.pairs.filter(p => sids.has(p.a) && sids.has(p.b)) };
}
export const exportFilename = (now = Date.now(), ext = 'json') => { const d = new Date(now), z = (n) => String(n).padStart(2, '0'); return `motionlab_tennis_progress_${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}.${ext}`; };

/** CSV 的儲存格：以 = + - @、Tab、CR 開頭的文字前面加單引號，避免試算表把它當公式（單純的數字不改）。每一格都過這一關。 */
export const safeText = csvSafe;
const q = (x) => `"${csvSafe(x).replace(/"/g, '""')}"`;
function focusAt(profile, at) {
  const t = Date.parse(at);
  for (const f of profile.focusLog || []) if (Date.parse(f.from) <= t && (!f.to || t <= Date.parse(f.to))) return f;
  if (profile.focus && (!profile.focus.setAt || Date.parse(profile.focus.setAt) <= t)) return profile.focus;
  return null;
}
/** 每拍一列的 CSV（UTF-8 加 BOM、CRLF、欄位一律加雙引號）。 */
export function progressCsv(index, sessions, opts = {}) {
  const prof = Object.fromEntries(index.profiles.map(p => [p.id, p]));
  const head = ['球員', '紀錄時間', '紀錄名稱', '備註', '拍次', '影片時間（秒）', '拍型', ...METRICS.map(m => `${m.short || m.name}（${m.unit}）`), '揮拍空間信心', '超標項目', '當時的練習重點', '是否基準', '對照組編號', '算法版本'];
  const rows = [head.map(q).join(',')];
  const conf = { high: '高', mid: '中', low: '低' };
  for (const s of sessions) {
    const p = prof[s.profileId]; if (!p) continue;
    if (opts.profileId != null && s.profileId !== opts.profileId) continue;
    const f = focusAt(p, s.at), focusText = f ? `${METRIC[f.metric]?.name || f.metric}（${TYPE_NAME[f.type] || f.type}）` : '';
    const isBase = Object.values(prof).some(pp => pp.focus?.baseline === s.id) ? '是' : '';
    const pairIds = index.pairs.filter(x => x.a === s.id || x.b === s.id).map(x => x.id).join('／');
    for (const st of s.strokes) {
      const cells = [q(p.name), q(s.at), q(s.label), q(s.note), q(st.i + 1), q(fin(st.t) ? st.t.toFixed(2) : ''), q(TYPE_NAME[st.type] || st.type),
        ...METRICS.map(m => q(!applies(m.key, st.type) ? '不適用' : st.m?.[m.key] == null ? '' : st.m[m.key])),
        q(st.sp && applies('space', st.type) ? conf[st.sp.conf] : ''), q(st.flags.map(k => METRIC[k]?.name || k).join('／')), q(focusText), q(isBase), q(pairIds), q(s.algo)];
      rows.push(cells.join(','));
    }
  }
  return '\uFEFF' + rows.join('\r\n');
}

// ---------- 匯入 ----------
export const IMPORT_MSG = {
  size: '檔案太大（上限 5 MB），沒有匯入。',
  json: '這個檔案不是合法的 JSON，沒有匯入。',
  format: '這不是「我的進度」匯出的檔案，沒有匯入。',
  newer: '這個檔案是較新版本建立的，這個版本讀不了。請重新整理頁面取得新版後再匯入。',
  shape: '檔案的內容格式不對，沒有匯入。',
};
/**
 * 讀匯入檔並做預覽（不改動任何資料）。text：檔案內容；size：檔案大小（位元組，可省略）。
 * 回傳 { ok:false, reason } 或 { ok:true, plan }；plan：{ profiles, sessions（要匯入的）, pairs, counts: { profiles, sessions, dup, bad }, conflicts: [{ id, name, existingId, existingName }] }
 */
export function planImport(text, index, size) {
  if ((size ?? 0) > LIMITS.importBytes || typeof text !== 'string' || text.length > LIMITS.importBytes) return { ok: false, reason: 'size' };
  let obj;
  try { obj = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { return { ok: false, reason: 'json' }; }
  if (!isPlain(obj) || obj.format !== FORMAT) return { ok: false, reason: 'format' };
  if (!Number.isInteger(obj.v)) return { ok: false, reason: 'format' };
  if (obj.v > PROGRESS_V) return { ok: false, reason: 'newer' };
  if (!Array.isArray(obj.profiles) || !Array.isArray(obj.sessions) || (obj.pairs != null && !Array.isArray(obj.pairs))) return { ok: false, reason: 'shape' };
  if (obj.profiles.length > 1000 || obj.sessions.length > 5000) return { ok: false, reason: 'shape' };
  const profiles = [], pids = new Set();
  let bad = 0;
  for (const p of obj.profiles) { const r = validateProfile(p); if (r.ok && !pids.has(r.profile.id)) { profiles.push(r.profile); pids.add(r.profile.id); } else bad++; }
  const have = new Set(index.sessions.map(s => s.id));
  const sessions = [], seen = new Set();
  let dup = 0, badS = 0;
  for (const s of obj.sessions) {
    const r = validateSession(s);
    if (!r.ok || !pids.has(r.session.profileId) || seen.has(r.session.id)) { badS++; continue; }
    seen.add(r.session.id);
    if (have.has(r.session.id)) { dup++; continue; }
    // 時間線只讀 trend：匯入檔裡的 trend 不可信，一律從逐拍數字重算（拍數超過 60 的紀錄只剩前 60 拍可以算）
    r.session.trend = trendOf(r.session.strokes);
    sessions.push(r.session);
  }
  const pairs = [];
  for (const p of obj.pairs || []) { const r = validatePair(p); if (r.ok) pairs.push(r.pair); }
  const exist = Object.fromEntries(index.profiles.map(p => [p.id, p]));
  const conflicts = [];
  for (const p of profiles) {
    if (exist[p.id]) continue;
    const same = index.profiles.find(e => e.name === p.name);
    if (same && sessions.some(s => s.profileId === p.id)) conflicts.push({ id: p.id, name: p.name, existingId: same.id, existingName: same.name });
  }
  return { ok: true, plan: { profiles, sessions, pairs, counts: { profiles: profiles.length, sessions: obj.sessions.length, dup, bad: badS + bad }, conflicts } };
}
/**
 * 套用匯入（純函式）。choices：{ [匯入的球員 id]: 'merge'（合併到同名的現有球員）| 'new'（另存為新的球員） }，沒選的衝突一律當 'new'。
 * 回傳 { ok:false, reason:'limit', over: { profiles, sessions } } 或 { ok:true, index, sessions（要寫入的完整紀錄）, added }
 */
export function applyImport(index, plan, choices = {}) {
  const map = {};
  for (const c of plan.conflicts) if (choices[c.id] === 'merge') map[c.id] = c.existingId;
  const profiles = index.profiles.map(p => ({ ...p }));
  const byId = Object.fromEntries(profiles.map(p => [p.id, p]));
  for (const p of plan.profiles) {
    const target = map[p.id] || p.id;
    if (byId[target]) {
      const cur = byId[target];
      if (!map[p.id] && p.updatedAt && (!cur.updatedAt || p.updatedAt > cur.updatedAt)) cur.name = p.name;
      if (!cur.focus && p.focus && !map[p.id]) cur.focus = p.focus;
      continue;
    }
    const np = { ...p }; profiles.push(np); byId[np.id] = np;
  }
  const sessions = plan.sessions.map(s => (map[s.profileId] ? { ...s, profileId: map[s.profileId] } : s));
  const over = { profiles: Math.max(0, profiles.length - LIMITS.profiles), sessions: Math.max(0, index.sessions.length + sessions.length - LIMITS.sessions) };
  if (over.profiles || over.sessions) return { ok: false, reason: 'limit', over };
  const summaries = [...index.sessions, ...sessions.map(s => summarize(s))];
  const sids = new Set(summaries.map(s => s.id));
  const pairIds = new Set(index.pairs.map(p => p.id));
  const pairs = [...index.pairs];
  for (const p of plan.pairs) {
    const pp = map[p.profileId] ? { ...p, profileId: map[p.profileId] } : p;
    if (sids.has(pp.a) && sids.has(pp.b) && !pairIds.has(pp.id)) { pairs.push(pp); pairIds.add(pp.id); }
  }
  // 匯入的基準如果不在這台裝置上，清空
  for (const p of profiles) if (p.focus?.baseline && !sids.has(p.focus.baseline)) p.focus = { ...p.focus, baseline: null };
  return { ok: true, index: { ...index, profiles, sessions: summaries, pairs, activeProfile: index.activeProfile ?? profiles[0]?.id ?? null }, sessions, added: sessions.length };
}

// ---------- 時間線（規格 4.6.3；只讀索引） ----------
const ISSUE_METRIC = (k) => (k === 'spaceTight' || k === 'spaceFar' ? 'space' : k);
/** 這位球員有紀錄的拍型（依拍數多到少），以及預設的拍型（練習重點的拍型；沒有就選拍數最多的）。 */
export function timelineTypes(index, profileId) {
  const cnt = {};
  for (const s of index.sessions) if (s.profileId === profileId) for (const [t, n] of Object.entries(s.types || {})) if (s.trend?.[t] && Object.keys(s.trend[t]).length) cnt[t] = (cnt[t] || 0) + n;
  const types = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || TYPES.indexOf(a) - TYPES.indexOf(b));
  const focus = index.profiles.find(p => p.id === profileId)?.focus;
  return { types, counts: cnt, def: focus && types.includes(focus.type) ? focus.type : types[0] ?? null };
}
/** 這個拍型要畫哪些指標：main＝練習重點與曾經是主要問題的指標；other＝其餘有資料的指標。 */
export function timelineMetrics(index, profileId, type) {
  const ss = index.sessions.filter(s => s.profileId === profileId);
  const has = METRICS.filter(m => ss.some(s => s.trend?.[type]?.[m.key])).map(m => m.key);
  const focus = index.profiles.find(p => p.id === profileId)?.focus;
  const want = new Set();
  if (focus && focus.type === type) want.add(focus.metric);
  for (const p of index.profiles.find(x => x.id === profileId)?.focusLog || []) if (p.type === type) want.add(p.metric);
  for (const s of ss) if (s.main && (s.types?.[type] || 0) > 0) want.add(ISSUE_METRIC(s.main));
  const main = has.filter(k => want.has(k));
  return { main, other: has.filter(k => !want.has(k)) };
}
/**
 * 一張時間線圖的資料。points：依時間先後（等距），只放這個拍型有這個指標的紀錄；
 * 每點 { id, at, label, med, q1, q3, n, nBad（超過問題門檻）, nGoal（未達標；較早的紀錄沒有這個數字時是 null）, hollow（有效拍數少於 3）, algo, demo, baseline }。
 * focus：練習重點的期間 [{ i0, i1, metric, type, current }]（點的索引，含）；pairs：[{ id, ia, ib, verdict }]；breaks：算法改版的位置（這一點和前一點的 algo 不同）。
 * 紀錄超過 limit 筆時只取最近的 limit 筆（offset：再往前跳過幾筆，「看更早的」用）。
 */
export function timeline(index, profileId, type, metric, { limit = 60, offset = 0 } = {}) {
  const prof = index.profiles.find(p => p.id === profileId);
  const all = index.sessions.filter(s => s.profileId === profileId && s.trend?.[type]?.[metric]).sort((a, b) => byAt(a, b) || a.id.localeCompare(b.id));
  const end = Math.max(0, all.length - offset), start = Math.max(0, end - limit);
  const baseIds = new Set(index.profiles.map(p => p.focus?.baseline).filter(Boolean));
  const points = all.slice(start, end).map(s => {
    const t = s.trend[type][metric];
    return { id: s.id, at: s.at, label: s.label, med: t[0], q1: t[1], q3: t[2], n: t[3], nBad: t[4], nGoal: t[5] ?? null, hollow: !(t[3] >= 3), algo: s.algo, demo: s.demo, baseline: baseIds.has(s.id) && prof?.focus?.type === type && prof?.focus?.metric === metric };
  });
  const pos = new Map(points.map((p, i) => [p.id, i]));
  const periods = [...(prof?.focusLog || []).map(f => ({ ...f, current: false })), ...(prof?.focus ? [{ metric: prof.focus.metric, type: prof.focus.type, from: prof.focus.setAt, to: null, current: true }] : [])];
  const focus = [];
  for (const f of periods) {
    if (f.type !== type) continue;
    const t0 = Date.parse(f.from), t1 = f.to ? Date.parse(f.to) : Infinity;
    const inside = points.map((p, i) => [Date.parse(p.at), i]).filter(([t]) => t >= t0 - 1000 && t <= t1).map(([, i]) => i);
    if (inside.length) focus.push({ i0: inside[0], i1: inside[inside.length - 1], metric: f.metric, type: f.type, current: f.current });
  }
  const pairs = index.pairs.filter(p => p.profileId === profileId && p.metric === metric && p.type === type && pos.has(p.a) && pos.has(p.b)).map(p => ({ id: p.id, ia: pos.get(p.a), ib: pos.get(p.b), verdict: p.verdict, maybe: !!p.maybe, stale: !!p.stale }));
  const breaks = points.map((p, i) => (i && p.algo !== points[i - 1].algo ? i : -1)).filter(i => i > 0);
  return { metric, type, points, focus, pairs, breaks, total: all.length, earlier: start, offset };
}
