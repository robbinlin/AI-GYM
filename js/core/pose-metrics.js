// 姿勢關節點 → 側面視角的關節角度與每一下的姿勢指標。純函式。
// 影格格式：{ t, lm: [[x_px, y_px, z, visibility] × 33] | null, world: [[x, y, z] × 33] | null }
import { savgol, sgWindowFor, median, fillGaps, clamp, hampel } from './signal.js';

export const LM = {
  nose: 0, lear: 7, rear: 8, lsh: 11, rsh: 12, lel: 13, rel: 14, lwr: 15, rwr: 16,
  lhip: 23, rhip: 24, lkn: 25, rkn: 26, lank: 27, rank: 28, lheel: 29, rheel: 30, ltoe: 31, rtoe: 32,
};
const SIDE = {
  L: { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, ank: 27, heel: 29, toe: 31, ear: 7 },
  R: { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, ank: 28, heel: 30, toe: 32, ear: 8 },
};
const deg = r => r * 180 / Math.PI;

/** 三點夾角（度），b 為頂點。 */
export function angleAt(a, b, c) {
  const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1];
  const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (d < 1e-9) return NaN;
  return deg(Math.acos(clamp((ux * vx + uy * vy) / d, -1, 1)));
}

/** 兩手腕的加權中心（像素）。槓鈴握在手上，手腕位移可當槓鈴位移的粗略提示。 */
export function wristCenter(lm) {
  const a = lm[LM.lwr], b = lm[LM.rwr];
  const wa = a[3] + 0.05, wb = b[3] + 0.05;
  return { x: (a[0] * wa + b[0] * wb) / (wa + wb), y: (a[1] * wa + b[1] * wb) / (wa + wb) };
}

/** 站直時腳踝到鼻子的像素高度（取高分位數，蹲下時會變矮）。 */
export function bodyHeightPx(frames) {
  const hs = [];
  for (const f of frames) {
    if (!f.lm) continue;
    hs.push(Math.max(f.lm[LM.lank][1], f.lm[LM.rank][1]) - f.lm[LM.nose][1]);
  }
  if (!hs.length) return NaN;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length * 0.9)];
}

/**
 * 判斷哪一側面對鏡頭、人面向畫面左或右、以及離正側面有多遠。
 * yawDeg：0 = 正側面，90 = 正面或背面。用「雙肩在畫面上的水平間距 ÷ 軀幹長」估計。
 */
export function analyzeView(frames) {
  let vl = 0, vr = 0, n = 0;
  const face = [], ratioSh = [], ratioHip = [], zdiff = [];
  for (const f of frames) {
    const l = f.lm; if (!l) continue;
    n++;
    for (const k of ['sh', 'hip', 'kn', 'ank']) { vl += l[SIDE.L[k]][3]; vr += l[SIDE.R[k]][3]; }
    zdiff.push((l[LM.lhip][2] + l[LM.lsh][2]) - (l[LM.rhip][2] + l[LM.rsh][2]));
    const shx = (l[LM.lsh][0] + l[LM.rsh][0]) / 2, shy = (l[LM.lsh][1] + l[LM.rsh][1]) / 2;
    const hx = (l[LM.lhip][0] + l[LM.rhip][0]) / 2, hy = (l[LM.lhip][1] + l[LM.rhip][1]) / 2;
    const torso = Math.hypot(shx - hx, shy - hy);
    if (torso > 1) {
      ratioSh.push(Math.abs(l[LM.lsh][0] - l[LM.rsh][0]) / torso);
      ratioHip.push(Math.abs(l[LM.lhip][0] - l[LM.rhip][0]) / torso);
    }
    // 面向：腳尖在腳跟的哪一邊；鼻子在耳朵的哪一邊當備援
    const toe = (l[LM.ltoe][0] + l[LM.rtoe][0]) / 2, heel = (l[LM.lheel][0] + l[LM.rheel][0]) / 2;
    const nose = l[LM.nose][0], ear = (l[LM.lear][0] + l[LM.rear][0]) / 2;
    face.push(Math.sign(toe - heel) * 2 + Math.sign(nose - ear));
  }
  if (!n) return null;
  // 兩側可見度差不多時，用深度（z 越小越靠近鏡頭）決定
  let side = vl >= vr ? 'L' : 'R';
  if (Math.abs(vl - vr) / Math.max(vl, vr, 1e-6) < 0.04) side = median(zdiff) < 0 ? 'L' : 'R';
  const facing = median(face) >= 0 ? 1 : -1; // +1 面向畫面右方
  // 肩寬約為軀幹長的 0.75 倍、髖寬約 0.5 倍（一般成人比例，僅作粗估）
  const ySh = deg(Math.asin(clamp(median(ratioSh) / 0.75, 0, 1)));
  const yHip = deg(Math.asin(clamp(median(ratioHip) / 0.5, 0, 1)));
  const yawDeg = Math.min(ySh, yHip) * 0.5 + Math.max(ySh, yHip) * 0.5;
  const level = yawDeg < 22 ? 'good' : yawDeg < 38 ? 'ok' : 'poor';
  return { side, facing, yawDeg, level, visibility: Math.max(vl, vr) / (n * 4) };
}

function smoothSeries(t, raw, fps, minAbs = 0) {
  const filled = fillGaps(hampel(raw, 3, 4, minAbs)).values;
  if (filled.length < 5) return Array.from(filled);
  const win = sgWindowFor(fps, 0.22);
  return savgol(Array.from(filled), win, 2, 0, 1 / fps);
}

/**
 * 逐格姿勢序列。角度定義（側面 2D）：
 *   knee：髖–膝–踝夾角，站直約 180°。
 *   hip：肩–髖–膝夾角，站直約 180°。
 *   trunk：軀幹（髖→肩）偏離鉛直線的角度，往前傾為正。
 *   thigh：大腿（膝→髖）相對水平的角度，髖高於膝為正；0° 表示髖與膝同高（約等於蹲到平行）。
 *   shin：小腿（踝→膝）偏離鉛直線的角度，膝往前為正。
 * 另外輸出髖、肩、膝的像素座標，給時序分析與畫面疊圖用。
 */
export function poseSeries(frames, view, opts = {}) {
  const S = SIDE[view.side], fc = view.facing;
  const n = frames.length;
  const t = frames.map(f => f.t);
  const dts = []; for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const fps = opts.fps ?? (dts.length ? 1 / median(dts) : 30);
  const raw = { knee: [], hip: [], trunk: [], thigh: [], shin: [], hipX: [], hipY: [], shX: [], shY: [], knX: [], knY: [], ankX: [], ankY: [], toeX: [], heelY: [], toeY: [], midFootX: [] };
  for (const f of frames) {
    const l = f.lm;
    if (!l) { for (const k in raw) raw[k].push(NaN); continue; }
    const sh = l[S.sh], hp = l[S.hip], kn = l[S.kn], an = l[S.ank], toe = l[S.toe], heel = l[S.heel];
    raw.knee.push(angleAt(hp, kn, an));
    raw.hip.push(angleAt(sh, hp, kn));
    raw.trunk.push(deg(Math.atan2((sh[0] - hp[0]) * fc, hp[1] - sh[1])));
    raw.thigh.push(deg(Math.atan2(kn[1] - hp[1], Math.abs(kn[0] - hp[0]) + 1e-6)));
    raw.shin.push(deg(Math.atan2((kn[0] - an[0]) * fc, an[1] - kn[1])));
    raw.hipX.push(hp[0]); raw.hipY.push(hp[1]); raw.shX.push(sh[0]); raw.shY.push(sh[1]);
    raw.knX.push(kn[0]); raw.knY.push(kn[1]); raw.ankX.push(an[0]); raw.ankY.push(an[1]);
    raw.toeX.push(toe[0]); raw.heelY.push(heel[1]); raw.toeY.push(toe[1]);
    raw.midFootX.push((heel[0] + toe[0]) / 2);
  }
  const out = { t, fps, side: view.side, facing: fc };
  const isAngle = new Set(['knee', 'hip', 'trunk', 'thigh', 'shin']);
  for (const k in raw) {
    out[k] = smoothSeries(t, raw[k], fps, isAngle.has(k) ? 8 : 6);
    if (k === 'knee' || k === 'hip') out[k] = out[k].map(v => clamp(v, 0, 180));
  }
  out.valid = frames.map(f => !!f.lm);
  return out;
}

function idxAt(t, time) {
  let lo = 0, hi = t.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(t[lo - 1] - time) < Math.abs(t[lo] - time)) lo--;
  return lo;
}

/**
 * 每一下的姿勢指標。
 * reps：[{ tStart（向心起點＝最低點）, tEnd, ecc?: { tStart } }]，時間軸與 series.t 相同。
 * bar（可省略）：{ t, x, y }，槓鈴圓心的像素座標，與姿勢同一個畫面座標系。
 * pxPerM（可省略）：換算公分用。
 */
export function repPoseMetrics(series, reps, opts = {}) {
  const { t } = series;
  const fc = series.facing;
  const out = [];
  for (const r of reps) {
    const iB = idxAt(t, r.tStart), iE = idxAt(t, r.tEnd);
    const iS = r.ecc ? idxAt(t, r.ecc.tStart) : Math.max(0, iB - Math.round(series.fps * 1.2));
    if (iE <= iB) { out.push(null); continue; }
    // 最低點附近找最小大腿角（槓鈴最低點與髖最低點可能差幾格）
    const w = Math.max(2, Math.round(series.fps * 0.25));
    let thighMin = Infinity, iDeep = iB;
    for (let i = Math.max(iS, iB - w); i <= Math.min(iE, iB + w); i++) if (series.thigh[i] < thighMin) { thighMin = series.thigh[i]; iDeep = i; }
    let kneeMin = Infinity, hipMin = Infinity, trunkMax = -Infinity, shinMax = -Infinity;
    for (let i = iS; i <= iE; i++) {
      if (series.knee[i] < kneeMin) kneeMin = series.knee[i];
      if (series.hip[i] < hipMin) hipMin = series.hip[i];
      if (series.trunk[i] > trunkMax) trunkMax = series.trunk[i];
      if (series.shin[i] > shinMax) shinMax = series.shin[i];
    }
    const trunkBottom = series.trunk[iDeep];
    // 起身前段（向心的前 40% 時間）：髖與肩各上升多少、軀幹多傾了幾度
    const iQ = iB + Math.max(2, Math.round((iE - iB) * 0.4));
    let trunkPeakEarly = -Infinity;
    for (let i = iB; i <= Math.min(iQ, iE); i++) if (series.trunk[i] > trunkPeakEarly) trunkPeakEarly = series.trunk[i];
    const hipRise = series.hipY[iB] - series.hipY[Math.min(iQ, iE)];
    const shRise = series.shY[iB] - series.shY[Math.min(iQ, iE)];
    const totalHip = series.hipY[iB] - series.hipY[iE];
    const totalSh = series.shY[iB] - series.shY[iE];
    // 用占全程的比例比較，身材比例不同也能比
    const hipFrac = totalHip > 1 ? hipRise / totalHip : NaN;
    const shFrac = totalSh > 1 ? shRise / totalSh : NaN;
    const m = {
      index: r.index,
      thighAtBottom: thighMin, kneeMin, hipMin,
      trunkAtBottom: trunkBottom, trunkMax, trunkRiseEarly: trunkPeakEarly - trunkBottom,
      shinMax, hipFracEarly: hipFrac, shFracEarly: shFrac,
      hipLead: Number.isFinite(hipFrac) && Number.isFinite(shFrac) ? hipFrac - shFrac : NaN,
      tDeep: t[iDeep],
    };
    // 槓鈴相對足中（腳跟與腳尖的中點）的前後位置
    if (opts.bar && opts.pxPerM) {
      const bt = opts.bar.t, bx = opts.bar.x;
      const at = time => bx[idxAt(bt, time)];
      const rel = i => (at(t[i]) - series.midFootX[i]) * fc / opts.pxPerM;
      m.barVsFootBottom = rel(iDeep);
      m.barVsFootTop = rel(iE);
      let mx = -Infinity;
      for (let i = iS; i <= iE; i++) { const v = rel(i); if (Number.isFinite(v) && v > mx) mx = v; }
      m.barVsFootMaxFwd = mx;
    }
    out.push(m);
  }
  return out;
}

/**
 * 沒有槓鈴時，用肩膀的位置當「槓鈴」的替代點（背蹲時槓就架在肩上）。
 * 回傳與追蹤器相同格式的 samples：[{ t, x, y }]（像素）。
 */
export function shoulderProxySamples(frames, view) {
  const S = SIDE[view.side];
  const bh = bodyHeightPx(frames) || 100;
  // 姿勢模型偶爾會整個人跳掉一格，先把這種突波拿掉
  const xs = hampel(frames.map(f => (f.lm ? f.lm[S.sh][0] : NaN)), 3, 5, bh * 0.05);
  const ys = hampel(frames.map(f => (f.lm ? f.lm[S.sh][1] : NaN)), 3, 5, bh * 0.05);
  return frames.map((f, i) => ({ t: f.t, x: Number.isFinite(ys[i]) ? xs[i] : NaN, y: Number.isFinite(xs[i]) ? ys[i] : NaN }));
}

/** 用身高估計比例尺：站直時腳踝到鼻子約為身高的 0.89 倍（一般成人比例，粗估）。 */
export function mPerPxFromHeight(frames, heightM) {
  const h = bodyHeightPx(frames);
  return Number.isFinite(h) && h > 0 ? (heightM * 0.89) / h : NaN;
}

export const SIDE_INDEX = SIDE;
