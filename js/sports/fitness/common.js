// 體能檢測的共用純計算：訊號、資料品質、拒絕與信心規則（規格 docs/fitness/SPEC.md 第 4、6 節）。
// 不碰 DOM；只 import js/core/ 與自己的資料夾。影格格式與 runPosePass 相同：{ t, lm: [[x, y, z, vis] × 33] | null, world }。
import { median, savgol, sgWindowFor, hampel, fillGaps } from '../../core/signal.js';
import { LM, SIDE_INDEX, angleAt, analyzeView, bodyHeightPx } from '../../core/pose-metrics.js';
import { summarizeCamera } from '../../core/camera.js';

export { LM, SIDE_INDEX, angleAt, analyzeView, bodyHeightPx, median };

/** 所有測驗共用的門檻（暫定）。 */
export const COMMON_DEFAULTS = {
  visMin: 0.5,          // 關節點可見度門檻
  posePctMin: 0.8,      // 找到人的影格比例下限
  keyVisMin: 0.7,       // 關鍵關節可見的影格比例下限
  fpsMin: 15,           // 有效幀率下限（拒絕）
  fpsMedium: 24,        // 15–24 fps：信心最高為中
  croppedFrac: 0.08,    // 頭或腳超出畫面的影格比例
  cropMarginPx: 2,
  jumpFrac: 0.25,       // 身分跳動：相鄰兩格髖中點位移 > 0.25 H
  jumpMax: 5,           // 跳動超過 5 次 → 拒絕
  marginDeg: 5,         // 落在門檻 ±5° 內 → 信心中
  marginU: 0.05,        // 落在門檻 ±0.05 內 → 信心中
};

export const MOUTH_L = 9, MOUTH_R = 10;
const FACE = [0, 1, 2, 3, 4, 5, 6, 7, 8, MOUTH_L, MOUTH_R];

export const VIEW_NAME = { good: '接近正側面', ok: '斜側面', poor: '接近正面或背面' };

// ---------- 小工具 ----------
export const isNum = Number.isFinite;
export const vis = (lm, i) => (lm && lm[i] ? lm[i][3] : 0);
export const pt = (lm, i) => (lm && lm[i] ? lm[i] : null);
export function mid(lm, a, b) {
  const p = lm[a], q = lm[b];
  const wa = p[3] + 0.05, wb = q[3] + 0.05;
  return [(p[0] * wa + q[0] * wb) / (wa + wb), (p[1] * wa + q[1] * wb) / (wa + wb)];
}
export const hipMid = (lm) => mid(lm, LM.lhip, LM.rhip);
export const shMid = (lm) => mid(lm, LM.lsh, LM.rsh);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function torsoLen(lm) { return dist(shMid(lm), hipMid(lm)); }

/** 百分位數（p 介於 0 到 1）。 */
export function quantile(arr, p) {
  const a = Array.from(arr).filter(isNum).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const x = (a.length - 1) * p, i = Math.floor(x), f = x - i;
  return i + 1 < a.length ? a[i] + (a[i + 1] - a[i]) * f : a[i];
}
/** 穩健的標準差（中位數絕對偏差 × 1.4826）。 */
export function robustStd(arr) {
  const m = median(arr);
  if (!isNum(m)) return NaN;
  return median(Array.from(arr).filter(isNum).map(v => Math.abs(v - m))) * 1.4826;
}
export function std(arr) {
  const a = Array.from(arr).filter(isNum);
  if (a.length < 2) return NaN;
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
}
export const meanOf = (arr) => { const a = Array.from(arr).filter(isNum); return a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN; };

/** 影格的取樣率（每秒幾格，用相鄰時間差的中位數）。 */
export function framesFps(frames) {
  const d = [];
  for (let i = 1; i < frames.length; i++) { const x = frames[i].t - frames[i - 1].t; if (x > 0) d.push(x); }
  return d.length ? 1 / median(d) : 30;
}
/** 時間 → 最接近的影格索引（times 遞增）。 */
export function idxAt(times, time) {
  let lo = 0, hi = times.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] < time) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(times[lo - 1] - time) <= Math.abs(times[lo] - time)) lo--;
  return lo;
}
/** 逐格取值（沒有人或 fn 回傳非數字 → NaN）。 */
export function series(frames, fn) {
  const out = new Float64Array(frames.length);
  for (let i = 0; i < frames.length; i++) { const lm = frames[i].lm; let v = NaN; if (lm) { try { v = fn(lm, frames[i]); } catch { v = NaN; } } out[i] = isNum(v) ? v : NaN; }
  return out;
}
/** 去突波、補洞、Savitzky–Golay 平滑（零相位；離線用）。 */
export function smooth(raw, fps, spanSec = 0.2, minAbs = 0) {
  const n = raw.length;
  if (!n) return new Float64Array(0);
  const filled = fillGaps(hampel(raw, 3, 4, minAbs)).values;
  if (n < 5) return Float64Array.from(filled);
  return savgol(Array.from(filled), sgWindowFor(fps, spanSec), 2, 0, 1 / fps);
}
/** 角度序列的平滑（Savitzky–Golay 在急轉處會略為超出範圍，夾回 0–180°）。 */
export function smoothAngle(raw, fps, spanSec = 0.15) {
  return smooth(raw, fps, spanSec, 8).map(v => (v < 0 ? 0 : v > 180 ? 180 : v));
}
/** 平滑後的一階導數（每秒）。 */
export function derivative(raw, fps, spanSec = 0.2, minAbs = 0) {
  const n = raw.length;
  if (n < 5) return new Float64Array(n);
  const filled = fillGaps(hampel(raw, 3, 4, minAbs)).values;
  return savgol(Array.from(filled), sgWindowFor(fps, spanSec), 2, 1, 1 / fps);
}
/** 因果的指數平滑（即時模式用）：time constant tau 秒。 */
export function createEma(tau = 0.1) {
  let v = NaN, lastT = NaN;
  return (x, t) => {
    if (!isNum(x)) return v;
    if (!isNum(v)) { v = x; lastT = t; return v; }
    const dt = isNum(t) && isNum(lastT) ? Math.max(0, t - lastT) : 1 / 30;
    const a = 1 - Math.exp(-dt / Math.max(1e-3, tau));
    v += a * (x - v); lastT = t;
    return v;
  };
}

/** 一段時間內持續成立：從 i0 起找第一個「cond 連續成立至少 minSec 秒」的起點；找不到回 -1。 */
export function firstSustained(times, cond, i0, i1, minSec) {
  let run = -1;
  for (let i = i0; i <= i1; i++) {
    if (cond(i)) { if (run < 0) run = i; if (times[i] - times[run] >= minSec - 1e-9) return run; }
    else run = -1;
  }
  return -1;
}

// ---------- 資料品質（規格第 6 節） ----------
/** 身分跳動：相鄰兩格的髖中點位移 > frac × H 的次數與時間。 */
export function identityJumps(frames, H, frac = COMMON_DEFAULTS.jumpFrac) {
  const times = [];
  let prev = null;
  for (const f of frames) {
    if (!f.lm) { prev = null; continue; }
    const p = hipMid(f.lm);
    if (prev && dist(p, prev) > frac * H) times.push(f.t);
    prev = p;
  }
  return { count: times.length, times };
}
/** 頭（鼻子）或腳（腳踝、腳跟）超出畫面的影格比例。 */
export function croppedFractions(frames, width, height, m = COMMON_DEFAULTS.cropMarginPx) {
  let head = 0, feet = 0, n = 0;
  if (!width || !height) return { head: 0, feet: 0 };
  for (const f of frames) {
    const l = f.lm; if (!l) continue;
    n++;
    const no = l[LM.nose];
    if (no[1] < m || no[0] < m || no[0] > width - m) head++;
    const ys = [LM.lank, LM.rank, LM.lheel, LM.rheel].map(i => l[i][1]);
    if (Math.max(...ys) > height - m) feet++;
  }
  return n ? { head: head / n, feet: feet / n } : { head: 0, feet: 0 };
}
/** 一組關節都可見（≥ visMin）的影格比例（分母＝所有影格）。 */
export function keyVisFrac(frames, ids, min = COMMON_DEFAULTS.visMin) {
  if (!frames.length) return 0;
  let ok = 0;
  for (const f of frames) if (f.lm && ids.every(i => f.lm[i][3] >= min)) ok++;
  return ok / frames.length;
}
export function faceVisibleFrac(frames, min = COMMON_DEFAULTS.visMin) {
  let n = 0, ok = 0;
  for (const f of frames) { if (!f.lm) continue; n++; if ([0, MOUTH_L, MOUTH_R].every(i => f.lm[i][3] >= min)) ok++; }
  return n ? ok / n : 0;
}

const PART_NAME = { elbow: '手肘', knee: '膝蓋', hip: '髖部', ankle: '腳踝', wrist: '手腕', shoulder: '肩膀', face: '臉（鼻子與嘴）' };

/**
 * 共通的品質檢查。回傳 { fps, posePct, keyPct, view, H, cropped, jumps, camera, warnings, refused, capMedium }。
 * o：{ width, height, cam, keyIds, keyPart（白話部位名）, needFeet, needHead, refuseCameraMove, d（門檻） }
 */
export function baseQuality(frames, o = {}) {
  const d = { ...COMMON_DEFAULTS, ...(o.d || {}) };
  const warnings = [];
  const fps = o.fps ?? framesFps(frames);
  const withPose = frames.filter(f => f.lm);
  const posePct = frames.length ? withPose.length / frames.length : 0;
  const view = withPose.length ? analyzeView(withPose) : null;
  const H = withPose.length ? (o.H ?? bodyHeightPx(withPose)) : NaN;
  const keyIds = o.keyIds || [];
  const keyPct = keyIds.length ? keyVisFrac(frames, keyIds, d.visMin) : posePct;
  const cropped = croppedFractions(frames, o.width, o.height, d.cropMarginPx);
  const jumps = isNum(o.jumpH ?? H) && (o.jumpH ?? H) > 0 ? identityJumps(frames, o.jumpH ?? H, d.jumpFrac) : { count: 0, times: [] };
  const camera = robustCamera(o.cam);
  let refused = null, capMedium = false;
  const refuse = (id, text) => { if (!refused) refused = { id, text }; };
  if (!frames.length || !withPose.length) refuse('no_person', '整支影片都沒有找到人。請確認受測者全身在畫面裡、光線足夠，再重新拍一次。');
  if (fps < d.fpsMin) refuse('low_fps', `影片的有效幀率只有每秒 ${fps.toFixed(0)} 格，低於 ${d.fpsMin} 格，動作的起訖抓不準。請用一般錄影模式（每秒 30 格以上）重拍。`);
  else if (fps < d.fpsMedium) { capMedium = true; warnings.push({ id: 'fps_medium', text: `影片每秒只有 ${fps.toFixed(0)} 格，起訖時間的誤差約 ±${(1 / fps).toFixed(2)} 秒，信心最高為中。` }); }
  if (posePct < d.posePctMin) refuse('pose_low', `只有 ${(posePct * 100).toFixed(0)}% 的畫面找得到人（至少要 ${(d.posePctMin * 100).toFixed(0)}%）。請讓受測者全程都在畫面裡、不要被擋住。`);
  if (keyIds.length && keyPct < d.keyVisMin) refuse('key_hidden', `${o.keyPart ? PART_NAME[o.keyPart] || o.keyPart : '關鍵部位'}看得清楚的畫面只有 ${(keyPct * 100).toFixed(0)}%（至少要 ${(d.keyVisMin * 100).toFixed(0)}%）。請調整角度，讓這個部位不被身體或衣服擋住。`);
  if (o.needFeet && cropped.feet > d.croppedFrac) refuse('feet_cropped', `有 ${(cropped.feet * 100).toFixed(0)}% 的畫面腳超出畫面，量不出腳的位置。請把手機放遠一點，讓腳完整入鏡。`);
  else if (cropped.feet > d.croppedFrac) warnings.push({ id: 'feet_cropped', text: `有 ${(cropped.feet * 100).toFixed(0)}% 的畫面腳超出畫面，用到腳的判定不做。` });
  if (o.needHead && cropped.head > d.croppedFrac) warnings.push({ id: 'head_cropped', text: `有 ${(cropped.head * 100).toFixed(0)}% 的畫面頭超出畫面，用到頭的判定不做。` });
  if (jumps.count > d.jumpMax) refuse('identity', '畫面裡可能有第二個人（例如在旁邊保護的人），追蹤的對象跳來跳去，這支影片沒辦法分析。請讓保護者站在畫面外或鏡頭的遠側。');
  if (camera.known && camera.moving) {
    if (o.refuseCameraMove) refuse('camera_moving', `鏡頭在拍攝過程中有移動（約 ${camera.rangePx.toFixed(0)} 像素），地面高度與比例尺都會跑掉，這個測驗沒辦法分析。請把手機固定好再拍。`);
    else warnings.push({ id: 'camera_moving', text: `鏡頭在拍攝過程中有移動（約 ${camera.rangePx.toFixed(0)} 像素）。次數照算，但請下次把手機固定好。` });
  }
  return { fps, posePct, keyPct, view, H, cropped, jumps, camera, warnings, refused, capMedium };
}

/**
 * 鏡頭有沒有在動：共用的 summarizeCamera 用最大減最小，人走過背景區塊時會有幾格離群值（實測：CDC 起身行走影片
 * 5–95 百分位只差 1 像素，最大最小卻差 13 像素）。這裡改用 5–95 百分位的範圍判斷（≥ 3 像素算在動）。
 */
export function robustCamera(cam, movePx = 3) {
  const base = cam ? summarizeCamera(cam) : { known: false, moving: false };
  if (!base.known) return { ...base, moving: false };
  const ok = cam.filter(c => c && isNum(c.dx));
  const rx = quantile(ok.map(c => c.dx), 0.95) - quantile(ok.map(c => c.dx), 0.05);
  const ry = quantile(ok.map(c => c.dy), 0.95) - quantile(ok.map(c => c.dy), 0.05);
  const rangePx = Math.hypot(rx, ry);
  return { ...base, rangePx, rawRangePx: base.rangePx, moving: rangePx >= movePx };
}

/** 結果物件的骨架（規格第 4 節）。 */
export function makeResult(test, q, extra = {}) {
  return {
    ok: true, test, v: 1,
    headline: null, conf: 'low',
    reps: [], timing: null, phases: [],
    quality: {
      fps: q ? Math.round(q.fps * 10) / 10 : null,
      posePct: q ? Math.round(q.posePct * 1000) / 1000 : null,
      view: q?.view ? { level: q.view.level, yawDeg: Math.round(q.view.yawDeg), side: q.view.side } : null,
      warnings: q ? q.warnings.slice() : [],
    },
    refused: q?.refused || null,
    ...extra,
  };
}

/** 信心（規格第 6 節）：high＝沒有觸發任何條件且每一下離門檻有餘裕；有邊界 → medium；降級 → low。 */
export function decideConf({ degraded = false, capMedium = false, borderline = false, viewOk = true, extraMedium = false }) {
  if (degraded) return 'low';
  if (capMedium || borderline || !viewOk || extraMedium) return 'medium';
  return 'high';
}

export const CONF_TEXT = { high: '高', medium: '中', low: '低' };

/** 手動改判之後重新算大數字（計次類）：有效次數＝視窗內 valid 的下數。 */
export function countValid(reps) { return reps.filter(r => r.inWindow !== false && !r.deleted && r.valid).length; }
export function countAttempts(reps) { return reps.filter(r => r.inWindow !== false && !r.deleted).length; }

/** 角度（畫面上的 2D），三個點有任何一個不可見回 NaN。 */
export function angle3(lm, a, b, c, min = COMMON_DEFAULTS.visMin) {
  if (lm[a][3] < min || lm[b][3] < min || lm[c][3] < min) return NaN;
  return angleAt(lm[a], lm[b], lm[c]);
}
/** 不管可見度的角度（平滑前的原始值；缺的由 hampel／補洞處理）。 */
export function angle3raw(lm, a, b, c) { return angleAt(lm[a], lm[b], lm[c]); }

export const FACE_IDS = FACE;
export const round = (v, d = 2) => (isNum(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
