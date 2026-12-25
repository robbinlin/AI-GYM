// 各動作模組共用的小工具（純函式）。
import { diagnoseSquat } from '../diagnose.js';
import { median, savgol, sgWindowFor, fillGaps, hampel, clamp } from '../signal.js';
import { SIDE_INDEX, angleAt } from '../pose-metrics.js';

export const fin = Number.isFinite;
const deg = r => r * 180 / Math.PI;

/** 排好序的時間陣列裡，最接近 time 的索引。 */
export function idxAt(t, time) {
  let lo = 0, hi = t.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(t[lo - 1] - time) < Math.abs(t[lo] - time)) lo--;
  return lo;
}

/** 在 [t0, t1] 內，序列 v（時間軸 t）的值。fn：'median'|'max'|'min'。沒有有效值回 NaN。 */
export function windowStat(t, v, t0, t1, fn = 'median') {
  const vals = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 - 1e-9 && t[i] <= t1 + 1e-9 && fin(v[i])) vals.push(v[i]);
  if (!vals.length) {
    const i = idxAt(t, (t0 + t1) / 2);
    return i >= 0 && fin(v[i]) ? v[i] : NaN;
  }
  if (fn === 'max') return Math.max(...vals);
  if (fn === 'min') return Math.min(...vals);
  return median(vals);
}

/** 線性內插 v 在時間 time 的值。 */
export function interpAt(t, v, time) {
  const n = t.length;
  if (!n) return NaN;
  if (time <= t[0]) return v[0];
  if (time >= t[n - 1]) return v[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= time) lo = m; else hi = m; }
  const f = (time - t[lo]) / Math.max(1e-9, t[hi] - t[lo]);
  return v[lo] + f * (v[hi] - v[lo]);
}

/**
 * 靠鏡頭那一側的指定關節，可見度都 ≥ minVis 的影格比例（在 [t0, t1] 內；不給時間就是整段）。
 * parts：SIDE_INDEX 的鍵，例如 ['hip', 'kn', 'ank']。沒有姿勢的影格算看不清楚。
 */
export function visibleShare(frames, side, parts, minVis, t0 = -Infinity, t1 = Infinity) {
  if (!side) return 0;
  const S = SIDE_INDEX[side];
  let n = 0, ok = 0;
  for (const f of frames) {
    if (f.t < t0 || f.t > t1) continue;
    n++;
    if (f.lm && parts.every(p => f.lm[S[p]][3] >= minVis)) ok++;
  }
  return n ? ok / n : 0;
}

function smooth(raw, fps, spanSec, minAbs) {
  const filled = fillGaps(hampel(raw, 3, 4, minAbs)).values;
  if (filled.length < 5) return Array.from(filled);
  return savgol(Array.from(filled), sgWindowFor(fps, spanSec), 3, 0, 1 / fps);
}

/**
 * 時間解析度較高的姿勢序列（給奧舉與手肘角用）。pose-metrics 的 poseSeries 用 0.22 秒的平滑窗，
 * 抓舉的過渡期只有 0.1–0.2 秒，會被抹平；這裡另外算一份，預設 0.08 秒、三次多項式。
 * 角度定義和 poseSeries 相同，另加 elbow（肩–肘–腕）。
 */
export function fastPoseSeries(frames, view, opts = {}) {
  const S = SIDE_INDEX[view.side], fc = view.facing;
  const t = frames.map(f => f.t);
  const dts = []; for (let i = 1; i < t.length; i++) dts.push(t[i] - t[i - 1]);
  const fps = opts.fps ?? (dts.length ? 1 / median(dts) : 30);
  const span = opts.spanSec ?? 0.08;
  const keys = ['knee', 'hip', 'trunk', 'thigh', 'elbow', 'hipX', 'hipY', 'ankX', 'ankY', 'midFootX', 'knY'];
  const raw = Object.fromEntries(keys.map(k => [k, []]));
  for (const f of frames) {
    const l = f.lm;
    if (!l) { for (const k of keys) raw[k].push(NaN); continue; }
    const sh = l[S.sh], el = l[S.el], wr = l[S.wr], hp = l[S.hip], kn = l[S.kn], an = l[S.ank], toe = l[S.toe], heel = l[S.heel];
    raw.knee.push(angleAt(hp, kn, an));
    raw.hip.push(angleAt(sh, hp, kn));
    raw.trunk.push(deg(Math.atan2((sh[0] - hp[0]) * fc, hp[1] - sh[1])));
    raw.thigh.push(deg(Math.atan2(kn[1] - hp[1], Math.abs(kn[0] - hp[0]) + 1e-6)));
    raw.elbow.push(angleAt(sh, el, wr));
    raw.hipX.push(hp[0]); raw.hipY.push(hp[1]); raw.ankX.push(an[0]); raw.ankY.push(an[1]); raw.knY.push(kn[1]);
    raw.midFootX.push((heel[0] + toe[0]) / 2);
  }
  const ang = new Set(['knee', 'hip', 'trunk', 'thigh', 'elbow']);
  const out = { t, fps, side: view.side, facing: fc };
  for (const k of keys) {
    out[k] = smooth(raw[k], fps, span, ang.has(k) ? 8 : 6);
    if (k === 'knee' || k === 'hip' || k === 'elbow') out[k] = out[k].map(v => clamp(v, 0, 180));
  }
  return out;
}

/** 樣本標準差。 */
export function sd(a) {
  const v = a.filter(fin);
  if (v.length < 2) return NaN;
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}

/**
 * 「只有速度相關」的診斷：深蹲規則裡和姿勢無關的幾條（速度流失、行程不一致、卡點），
 * 加上「這個動作目前只提供速度分析」的說明。這是重構前 session.js 給深蹲以外動作的那一段，文字不變。
 */
export function speedOnlyDiagnose(reps, pose, ctx) {
  const d = diagnoseSquat(reps, null, { ...ctx, hasBar: false, view: null });
  const keep = new Set(['vel_loss', 'rom_var', 'sticking']);
  const diag = { main: d.main.filter(i => keep.has(i.id)), notes: d.notes.filter(i => keep.has(i.id)), good: d.good.filter(i => i.id === 'loss_ok'), warnings: d.warnings.filter(w => w.id === 'scale') };
  diag.warnings.push({ id: 'module', title: '這個動作目前只提供速度分析', text: '姿勢診斷規則目前只做了深蹲。臥推、硬舉等動作會顯示槓鈴速度、行程與路徑，以及關節角度曲線，但不會給姿勢建議。' });
  return diag;
}

/** 速度相關的既有規則（速度流失、行程不一致、卡點）：不加「只提供速度分析」的說明，給有自己規則的動作合併用。 */
export function speedRules(reps, ctx) {
  const d = diagnoseSquat(reps, null, { ...ctx, hasBar: false, view: null });
  const keep = new Set(['vel_loss', 'rom_var', 'sticking']);
  return {
    issues: [...d.main, ...d.notes].filter(i => keep.has(i.id)),
    good: d.good.filter(i => i.id === 'loss_ok'),
    warnings: d.warnings.filter(w => w.id === 'scale'),
  };
}

/** 共同的拍攝指引（第 3 節）。 */
export const GUIDE_COMMON = [
  '手機固定（腳架或靠穩），橫拍直拍都可以。',
  '正側面拍：鏡頭對著槓鈴的一端，看到的槓片要是正圓。',
  '靠鏡頭這一側的整片槓片全程都要在畫面裡。',
  '不要用超廣角（0.5×），光線要足。',
];
