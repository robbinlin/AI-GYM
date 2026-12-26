// 兩次對照的通用部分（docs/SPORTS_SCIENCE_SPEC.md D.0）：結論、算法版本、拍攝位置、同步範圍、動作片段的存取。
// 平台共用的純計算模組：不碰 DOM，Node 可測。
//
// 來源：網球的 js/sports/tennis/compare.js（網球的檔案不改、行為不變）。
//   - 重新匯出（和網球完全相同，網球改了這裡也跟著改）：syncRange、fitWeak、project、VERDICT_NAME、verdictLabel、VERDICT_NOTE
//   - 參數化的複本（網球那份寫死網球的指標與門檻；這裡由呼叫端給）：verdict、metricChanged、camDiff
//     以網球的參數呼叫時結果和網球的版本逐項相同（tests/unit/shared-compare.test.mjs 檢查）。
//   - 新寫：中性的結論（neutral 模式：數字變大／變小／差不多／無法判定，給還沒有好壞門檻的運動，例如高爾夫）、通用的動作片段（makeClip／validateClip／motionFromClip）
//
//   verdict(valsA, valsB, o) → { code, maybe, label, why, mA, mB, nA, nB, delta, M, SE, mode }
//     o：{ mode: 'goal'|'neutral'（預設：有 gap 就是 goal）, noiseFloor（雜訊門檻的底限，同單位；必要）, sigma0（單一次的量測雜訊下限）,
//          gap(v)（離目標的差距，≥ 0；goal 模式必要）, side(v)（在建議範圍的哪一邊：−1／0／1）, sensitive（受拍攝角度影響）,
//          cam（camDiff 的結果）, fmt(v)（數字的文字，預設四捨五入到 1 位）, fewN（少於幾次算「少」，預設 3）, unknownWhy }
//     goal 模式的 code：'better'｜'worse'｜'same'｜'bothOk'｜'crossed'｜'unknown'（沿用網球的用語）
//     neutral 模式的 code：'bigger'｜'smaller'｜'same'｜'unknown'（不說進步或退步）
//   metricChanged(algoA, algoB, key, defs)
//   camDiff(a, b, fa, fb, { faceDiff, faceMinR, angleDiff, dirSure })：預設值＝網球的
//   makeClip(frames, ranges, { width, height, fps, meta })、validateClip(c)、motionFromClip(clip, seg)
import { syncRange as tnSyncRange, fitWeak as tnFitWeak, project as tnProject, VERDICT_NAME as TN_VERDICT_NAME, verdictLabel as tnVerdictLabel, VERDICT_NOTE as TN_VERDICT_NOTE } from '../tennis/compare.js';

export const syncRange = tnSyncRange;
export const fitWeak = tnFitWeak;
export const project = tnProject;
export const VERDICT_NAME = TN_VERDICT_NAME;
export const verdictLabel = tnVerdictLabel;
export const VERDICT_NOTE = TN_VERDICT_NOTE;
/** 中性的結論用語（沒有好壞門檻的運動）。 */
export const NEUTRAL_NAME = { bigger: '數字變大', smaller: '數字變小', same: '差不多', unknown: '無法判定' };
export const neutralLabel = (code, maybe) => `${maybe && (code === 'bigger' || code === 'smaller') ? '可能' : ''}${NEUTRAL_NAME[code] || '—'}`;

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((x, y) => x - y); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const robustSigma = (vals, md) => 1.4826 * median(vals.map(v => Math.abs(v - md)));
const defaultFmt = (v) => (fin(v) ? String(Math.round(v * 10) / 10) : '—');

/** 見檔頭。valsA、valsB：之前、這次的數值（已經挑好可以比的那幾次）。 */
export function verdict(valsA, valsB, o = {}) {
  const mode = o.mode || (typeof o.gap === 'function' ? 'goal' : 'neutral');
  const fmt = o.fmt || defaultFmt, amount = (v) => fmt(Math.abs(v));
  const A = (valsA || []).filter(fin), B = (valsB || []).filter(fin);
  const nA = A.length, nB = B.length, mA = median(A), mB = median(B);
  const floor = fin(o.noiseFloor) ? o.noiseFloor : 0, s0 = fin(o.sigma0) ? o.sigma0 : 0, fewN = o.fewN ?? 3;
  const base = { mode, nA, nB, mA, mB, maybe: false, delta: null, M: null, SE: null };
  const label = (code, maybe) => (mode === 'goal' ? verdictLabel(code, maybe) : neutralLabel(code, maybe));
  const done = (code, why, extra = {}) => { const r = { ...base, ...extra, code, why }; r.label = label(code, r.maybe); return r; };
  if (!nA || !nB) return done('unknown', o.unknownWhy || (!nA && !nB ? '兩段影片都量不到這一項。' : !nA ? '之前那段影片量不到這一項。' : '這段影片量不到這一項。'));
  const cam = o.cam || { differs: false, known: true };
  const sensitive = !!o.sensitive;
  if (sensitive && cam.differs) return done('unknown', '兩段影片的拍攝角度不同，這個指標不能直接比。');
  let delta;
  if (mode === 'goal') {
    const gA = o.gap(mA), gB = o.gap(mB);
    if (gA === 0 && gB === 0) return done('bothOk', '兩次的中位數都有達標。');
    const sideA = o.side ? o.side(mA) : 0, sideB = o.side ? o.side(mB) : 0;
    if (sideA && sideB && sideA !== sideB) return done('crossed', `之前在建議範圍的${sideA < 0 ? '下方' : '上方'}、這次在${sideB < 0 ? '下方' : '上方'}：離範圍 ${amount(gA)} → ${amount(gB)}，方向相反，不能說差不多，也不能說進步。`);
    delta = gA - gB;
  } else delta = mB - mA;
  const sgA = Math.max(robustSigma(A, mA), s0), sgB = Math.max(robustSigma(B, mB), s0);
  const SE = Math.sqrt(sgA ** 2 / nA + sgB ** 2 / nB);
  const M = Math.max(floor, 1.5 * SE);
  const few = nA < fewN || nB < fewN, camUnknown = sensitive && !cam.known;
  const maybe = few || camUnknown;
  const notes = [few ? `拍數少：之前 ${nA} 拍、這次 ${nB} 拍` : '', camUnknown ? '其中一筆沒有拍攝角度的資料' : ''].filter(Boolean).join('；');
  const tail = notes ? `（${notes}）` : '';
  const noise = `這個指標的量測雜訊（約 ${amount(M)}${M > floor ? '，這兩次每拍之間差很多，所以比平常大' : ''}）`;
  if (mode === 'goal') {
    if (delta >= M) return done('better', `離目標的差距少了 ${amount(delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
    if (delta <= -M) return done('worse', `離目標的差距多了 ${amount(delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
    return done('same', `差了 ${amount(delta)}，在${noise}以內，看不出差別。${tail}`, { delta, M, SE });
  }
  if (delta >= M) return done('bigger', `中位數 ${fmt(mA)} → ${fmt(mB)}，大了 ${amount(delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
  if (delta <= -M) return done('smaller', `中位數 ${fmt(mA)} → ${fmt(mB)}，小了 ${amount(delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
  return done('same', `差了 ${amount(delta)}，在${noise}以內，看不出差別。${tail}`, { delta, M, SE });
}

/** 這個指標的定義在兩個算法版本之間有沒有改過（不認得的版本一律當成改過）。defs：{ 版本: { 指標: 定義版本 } }。 */
export function metricChanged(algoA, algoB, key, defs = {}) {
  if (algoA === algoB) return false;
  const a = defs[algoA], b = defs[algoB];
  if (!a || !b) return true;
  return a[key] == null || a[key] !== b[key];
}

export const CAM_DEFAULTS = { faceDiff: 25, faceMinR: 0.5, angleDiff: 20, dirSure: 0.3 };
const wrap180 = (d) => { let x = ((d % 360) + 360) % 360; return x > 180 ? 360 - x : x; };
/**
 * 拍攝位置是否不同。a、b：{ angle, toward, right, tz?, tx? }（各運動自己算的拍攝角度）；fa、fb：{ deg, r }（球員面向）。
 * 兩邊都有夠集中的面向（r ≥ faceMinR）時只看它：差超過 faceDiff 度就是位置不同。回傳 { differs, deg, known, why }。
 */
export function camDiff(a, b, fa, fb, o = {}) {
  const P = { ...CAM_DEFAULTS, ...o };
  if (fa && fb && fin(fa.deg) && fin(fb.deg) && fa.r >= P.faceMinR && fb.r >= P.faceMinR) {
    const deg = wrap180(fa.deg - fb.deg);
    return { differs: deg > P.faceDiff, deg, known: true, why: deg > P.faceDiff ? 'face' : null };
  }
  if (!a || !b || !fin(a.angle) || !fin(b.angle)) return { differs: false, deg: null, known: false };
  const deg = Math.abs(a.angle - b.angle);
  const sure = (x) => x == null || Math.abs(x) >= P.dirSure;
  const towardDiff = a.toward !== b.toward && sure(a.tz) && sure(b.tz);
  const rightDiff = a.right !== b.right && sure(a.tx) && sure(b.tx);
  const why = deg > P.angleDiff ? 'angle' : a.angle < 60 && b.angle < 60 && towardDiff ? 'toward' : a.angle > 30 && b.angle > 30 && rightDiff ? 'right' : null;
  return { differs: !!why, deg, known: true, why };
}

// ---------- 動作片段（通用）：一段影格的 3D 與畫面座標，存在裝置上供之後對照 ----------
export const CLIP_V = 1;
const q16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
/**
 * frames：[{ t（秒）, world: [[x,y,z]×33]|null, lm: [[x_px,y_px,…]×33]|null }]；ranges：[{ key, a, b, c }]（格數，含兩端；c＝錨點格）。
 * world：毫米、16 位元；img：佔畫面寬高的萬分比、16 位元；tv：毫秒。沒有 world（或 lm）的格存成 0，並在 miss 標記。
 * 回傳 { v, width, height, fps, meta, savedAt, segs: [{ key, a, b, c, tv, world, img, miss }] }。
 */
export function makeClip(frames, ranges, o = {}) {
  const W = o.width || 1, H = o.height || 1;
  const segs = [];
  for (const r of ranges || []) {
    if (!Number.isInteger(r.a) || !Number.isInteger(r.b) || r.b < r.a) continue;
    const n = r.b - r.a + 1;
    const world = new Int16Array(n * 99), img = new Int16Array(n * 66), tv = new Int32Array(n), miss = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const f = frames[r.a + k] || {};
      const p = f.world, q = f.lm;
      if (!p || !q) miss[k] = 1;
      for (let j = 0; j < 33; j++) {
        if (p) { world[k * 99 + j * 3] = q16(p[j][0] * 1000); world[k * 99 + j * 3 + 1] = q16(p[j][1] * 1000); world[k * 99 + j * 3 + 2] = q16(p[j][2] * 1000); }
        if (q) { img[k * 66 + j * 2] = q16(q[j][0] / W * 10000); img[k * 66 + j * 2 + 1] = q16(q[j][1] / H * 10000); }
      }
      tv[k] = Math.round((f.tv ?? f.t ?? 0) * 1000);
    }
    segs.push({ key: r.key ?? segs.length, a: r.a, b: r.b, c: Number.isInteger(r.c) ? r.c : r.a, tv, world, img, miss });
  }
  return { v: CLIP_V, width: W, height: H, fps: o.fps || null, meta: o.meta || {}, savedAt: o.savedAt || new Date().toISOString(), segs };
}
/** 驗證讀回來的片段（當成不可信）。不合格回傳 null。 */
export function validateClip(c) {
  if (!c || typeof c !== 'object' || c.v !== CLIP_V || !Array.isArray(c.segs) || c.segs.length > 200) return null;
  if (!(c.width > 0) || !(c.height > 0)) return null;
  for (const s of c.segs) {
    if (!s || !Number.isInteger(s.a) || !Number.isInteger(s.b) || !Number.isInteger(s.c) || s.b < s.a || s.c < s.a || s.c > s.b) return null;
    const n = s.b - s.a + 1;
    if (!(s.world instanceof Int16Array) || s.world.length !== n * 99 || !(s.img instanceof Int16Array) || s.img.length !== n * 66 || !(s.tv instanceof Int32Array) || s.tv.length !== n) return null;
    if (s.miss != null && (!(s.miss instanceof Uint8Array) || s.miss.length !== n)) return null;
  }
  return c;
}
/** 片段的一段 → 「動作」：本地格數 0…n−1，c＝錨點格；at(i)：3D（公尺）；img(i)：畫面像素 [[x,y,0,1]]；tv(i)：秒；missing(i)。 */
export function motionFromClip(clip, s) {
  const n = s.b - s.a + 1, W = clip.width, H = clip.height;
  const ci = (i) => Math.max(0, Math.min(n - 1, Math.round(i)));
  const cacheW = new Array(n), cacheI = new Array(n);
  const at = (i) => { const k = ci(i); if (!cacheW[k]) { const p = new Array(33); for (let j = 0; j < 33; j++) p[j] = [s.world[k * 99 + j * 3] / 1000, s.world[k * 99 + j * 3 + 1] / 1000, s.world[k * 99 + j * 3 + 2] / 1000]; cacheW[k] = p; } return cacheW[k]; };
  const img = (i) => { const k = ci(i); if (!cacheI[k]) { const p = new Array(33); for (let j = 0; j < 33; j++) p[j] = [s.img[k * 66 + j * 2] / 10000 * W, s.img[k * 66 + j * 2 + 1] / 10000 * H, 0, 1]; cacheI[k] = p; } return cacheI[k]; };
  return { kind: 'clip', key: s.key, n, c: s.c - s.a, offset: s.a, at, img, tv: (i) => s.tv[ci(i)] / 1000, missing: (i) => !!s.miss?.[ci(i)] };
}
