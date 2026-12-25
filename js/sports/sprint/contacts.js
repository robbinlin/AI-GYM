// 短跑：著地與離地（每一隻腳各自判斷，不依賴左右標籤）。純函式。規格：docs/sprint/SPEC.md 5.2。
// 沿用垂直跳的想法（js/core/jump.js：腳的最低點離地超過門檻才算騰空、門檻是「身高比例」與「雜訊倍數」取大的、
// 格與格之間的時刻用騰空那幾格的高度直線外推到地面），加上「鏡頭固定時，踩在地上的腳在畫面上不動」。
import { savgol, sgWindowFor, median, hampel, fillGaps } from '../../core/signal.js';
import { JUMP_DEFAULTS } from '../../core/jump.js';

export const CONTACT_DEFAULTS = {
  thrBodyFrac: 0.02,            // 觸地高度門檻下限：身高的 2%（規格 5.2；垂直跳是 1.2%）
  thrSigma: JUMP_DEFAULTS.thrSigma,   // 或：腳部訊號雜訊的 4 倍，取大的
  staticFrac: 0.25,             // |腳的水平速度| < 0.25 × |髖的水平速度|
  staticMinBodyPerSec: 0.08,    // 髖幾乎不動時（起跑前），腳的速度門檻下限：每秒 0.08 H
  minContactSec: 0.04,          // 至少 max(2 格, 0.04 秒)
  mergeGapSec: 0.02,            // 相鄰兩段觸地間隔 < 0.02 秒的併成一段
  edgeSec: 0.04,                // 外推用的騰空影格：著地前／離地後最多這麼長（至少 2 格）
  visMin: 0.2,
};
const FOOT = [{ ank: 27, heel: 29, toe: 31 }, { ank: 28, heel: 30, toe: 32 }];

/**
 * 兩隻腳的軌跡（依位置連續性分配，不管模型標的是左還是右）。
 * 回傳 tracks：[{ toeX, toeY, heelX, heelY, ankX, ankY, vis }, …]（每格的值，看不到時 NaN）與 swaps（對調的格數）。
 */
export function trackFeet(frames) {
  const n = frames.length;
  const tr = [0, 1].map(() => ({ toeX: new Array(n).fill(NaN), toeY: new Array(n).fill(NaN), heelX: new Array(n).fill(NaN), heelY: new Array(n).fill(NaN), ankX: new Array(n).fill(NaN), ankY: new Array(n).fill(NaN), vis: new Array(n).fill(0), src: new Array(n).fill(-1) }));
  const feat = (lm, f) => [lm[f.toe][0], lm[f.toe][1], lm[f.heel][0], lm[f.heel][1], lm[f.ank][0], lm[f.ank][1], Math.min(lm[f.toe][3], lm[f.heel][3], lm[f.ank][3])];
  let prev = null, prev2 = null, swaps = 0;
  for (let i = 0; i < n; i++) {
    const lm = frames[i].lm; if (!lm) continue;
    const a = feat(lm, FOOT[0]), b = feat(lm, FOOT[1]);
    let keep = true;
    if (prev) {
      const pred = [0, 1].map(k => prev[k].map((v, j) => (prev2 && j < 6 ? v + (v - prev2[k][j]) * 0.5 : v)));
      const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) + Math.hypot(p[2] - q[2], p[3] - q[3]);
      keep = d(a, pred[0]) + d(b, pred[1]) <= d(b, pred[0]) + d(a, pred[1]);
    }
    const cur = keep ? [a, b] : [b, a];
    if (!keep) swaps++;
    for (const k of [0, 1]) { const c = cur[k], T = tr[k]; T.toeX[i] = c[0]; T.toeY[i] = c[1]; T.heelX[i] = c[2]; T.heelY[i] = c[3]; T.ankX[i] = c[4]; T.ankY[i] = c[5]; T.vis[i] = c[6]; T.src[i] = keep ? k : 1 - k; }
    prev2 = prev; prev = cur;
  }
  return { tracks: tr, swaps };
}

const clean = (arr, fps, span, minAbs) => {
  const f = fillGaps(hampel(arr, 3, 4, minAbs)).values;
  return f.length >= 5 ? savgol(Array.from(f), sgWindowFor(fps, span), 2, 0, 1 / fps) : Float64Array.from(f);
};
const deriv = (arr, fps, span) => (arr.length >= 5 ? savgol(Array.from(arr), sgWindowFor(fps, span), 2, 1, 1 / fps) : new Float64Array(arr.length));

/**
 * 找觸地。frames：pose-pass 影格；o：{ fps, H（身高像素）, groundY(x) | null, dirSign, cameraMoving }
 * 回傳 { contacts: [{ track, tTouch, tOff, iStart, iEnd, xPx, partial: 'start'|'end'|null, notes: [] }], thr, noise, groundY, swaps, tracks }
 */
export function detectContacts(frames, o = {}) {
  const P = { ...CONTACT_DEFAULTS, ...(o.params || {}) };
  const n = frames.length, fps = o.fps, H = o.H;
  const t = frames.map(f => f.t);
  const { tracks, swaps } = trackFeet(frames);
  // 髖的水平位置與速度
  const hipXraw = frames.map(f => (f.lm ? (f.lm[23][0] + f.lm[24][0]) / 2 : NaN));
  const hipX = clean(hipXraw, fps, 0.1, H * 0.05);
  const vhip = deriv(hipX, fps, 0.1);
  // 地面線：有標記用標記；沒有就用「所有影格兩腳最低點的第 95 百分位」的水平線
  let groundY = o.groundY;
  if (!groundY) {
    const lows = [];
    for (const T of tracks) for (let i = 0; i < n; i++) { const y = Math.max(T.toeY[i], T.heelY[i]); if (Number.isFinite(y)) lows.push(y); }
    lows.sort((a, b) => a - b);
    const g = lows.length ? lows[Math.floor(lows.length * 0.95)] : NaN;
    groundY = () => g;
  }
  const out = [];
  let noiseAll = [];
  const F0shift = [];
  const per = tracks.map((T) => {
    const low = T.toeY.map((y, i) => { const a = T.vis[i] >= P.visMin ? Math.max(y, T.heelY[i]) : NaN; return a; });
    const lowS = clean(low, fps, 0.02, H * 0.03);
    const fx = clean(T.toeX.map((x, i) => (T.vis[i] >= P.visMin ? x : NaN)), fps, 0.02, H * 0.05);
    const vfx = deriv(fx, fps, 0.04);
    const hgt0 = lowS.map((y, i) => groundY(fx[i]) - y);
    // 跑者沒有剛好在標記那條線上時，腳踩地的高度和標記的地面線差一個固定量（靠近鏡頭的腳在畫面上比較低）：
    // 用第 10 百分位（一隻腳踩在地上的影格約占兩到三成，所以第 10 百分位落在觸地影格的下半；真實影片要再確認）把地面線平移到腳真正踩到的高度（線的斜率仍用標記的）
    const hs = hgt0.filter(Number.isFinite).sort((p, q) => p - q);
    const shift = hs.length ? hs[Math.floor(hs.length * 0.1)] : 0;
    F0shift.push(shift);
    const hgt = hgt0.map(h => h - shift);
    // 外推用沒有平滑的高度：著地那一刻高度的轉折很尖，平滑會把轉折磨圓，著地時刻被往前推
    const hraw = low.map((y, i) => groundY(Number.isFinite(fx[i]) ? fx[i] : T.toeX[i]) - y - shift);
    // 雜訊：原始值和平滑值的差（中位數絕對偏差）
    const res = low.map((y, i) => (Number.isFinite(y) ? Math.abs(y - lowS[i]) : NaN)).filter(Number.isFinite);
    noiseAll = noiseAll.concat(res);
    return { T, low, lowS, fx, vfx, hgt, hraw, valid: low.map(Number.isFinite) };
  });
  const noise = 1.4826 * median(noiseAll) || 0;
  const thr = Math.max(P.thrBodyFrac * H, P.thrSigma * noise);
  const minN = Math.max(2, Math.ceil(P.minContactSec * fps - 1e-6));
  const vMin = P.staticMinBodyPerSec * H;
  per.forEach((F, k) => {
    const on = F.hgt.map((h, i) => F.valid[i] && h < thr && (o.cameraMoving || Math.abs(F.vfx[i]) < Math.max(P.staticFrac * Math.abs(vhip[i]), vMin)));
    // 連續段
    let runs = [];
    for (let i = 0; i < n; i++) {
      if (!on[i]) continue;
      let j = i; while (j + 1 < n && on[j + 1]) j++;
      runs.push([i, j]); i = j;
    }
    // 間隔很短的併成一段
    const merged = [];
    for (const r of runs) { const last = merged[merged.length - 1]; if (last && t[r[0]] - t[last[1]] < P.mergeGapSec + 1e-9) last[1] = r[1]; else merged.push([...r]); }
    runs = merged.filter(r => r[1] - r[0] + 1 >= minN);
    const kE = Math.max(2, Math.round(P.edgeSec * fps));   // edgeSec 0.04：雜訊約 0.5–1 像素時，太少格的斜率不穩
    const edge = (idx) => {   // 騰空那幾格的高度直線外推到地面（h = 0）
      const ts = [], hs = [];
      for (const i of idx) if (i >= 0 && i < n && F.valid[i] && Number.isFinite(F.hraw[i])) { ts.push(t[i]); hs.push(F.hraw[i]); }
      if (ts.length < 2) return null;
      const m = ts.length, tm = ts.reduce((a, b) => a + b, 0) / m, hm = hs.reduce((a, b) => a + b, 0) / m;
      let sxx = 0, sxy = 0; for (let q = 0; q < m; q++) { sxx += (ts[q] - tm) ** 2; sxy += (ts[q] - tm) * (hs[q] - hm); }
      if (sxx < 1e-12 || Math.abs(sxy / sxx) < 1e-6) return null;
      const slope = sxy / sxx;
      return tm - hm / slope;
    };
    // 段的兩端只用高度再往外延伸（最多 0.03 秒）：速度用的平滑窗在低幀率時很長，「腳不動」會比腳真的離地早幾格不成立
    const ext = Math.max(1, Math.round(0.03 * fps));
    runs = runs.map(([a0, b0]) => {
      let a = a0, b = b0;
      while (a > 0 && a0 - a < ext && F.valid[a - 1] && F.hraw[a - 1] < thr) a--;
      while (b < n - 1 && b - b0 < ext && F.valid[b + 1] && F.hraw[b + 1] < thr) b++;
      return [a, b];
    });
    // 外推用的騰空影格：從段的邊緣往外，高度在門檻的 0.8–5 倍之間（明顯離地、但還在著地／離地附近）的最近 kE 格
    const pick = (i0, step) => {
      const idx = [];
      for (let i = i0, k = 0; i >= 0 && i < n && k < Math.ceil(0.06 * fps) + 2 && idx.length < kE; i += step, k++) {
        const hh = F.hraw[i];
        if (!F.valid[i] || !Number.isFinite(hh)) continue;
        if (hh > 6 * thr) break;
        if (hh >= 0.8 * thr) idx.push(i);
      }
      return idx;
    };
    for (const [a, b] of runs) {
      const partial = a === 0 || !F.valid[a - 1] && !F.valid[Math.max(0, a - 2)] ? 'start' : b === n - 1 ? 'end' : null;
      let tTouch = null, tOff = null;
      if (a > 0) {
        tTouch = edge(pick(a - 1, -1));
        // 觸地段是從「低於門檻」開始算的，真正碰到地面（高度 0）可以比第一格晚一點
        if (!(tTouch != null && tTouch > t[a - 1] - 1 / fps && tTouch <= Math.min(t[b], t[a] + 0.03))) tTouch = (t[a - 1] + t[a]) / 2;
      }
      if (b < n - 1) {
        tOff = edge(pick(b + 1, 1));
        if (!(tOff != null && tOff >= Math.max(t[a], t[b] - 0.03) && tOff < t[b + 1] + 1 / fps)) tOff = (t[b] + t[b + 1]) / 2;
      }
      const xs = []; for (let i = a; i <= b; i++) if (Number.isFinite(F.fx[i])) xs.push(F.fx[i]);
      out.push({ track: k, iStart: a, iEnd: b, tTouch, tOff, xPx: median(xs), partial: a === 0 ? 'start' : b === n - 1 ? 'end' : partial === 'start' ? 'start' : null, notes: [] });
    }
  });
  out.sort((p, q) => (p.tTouch ?? t[p.iStart]) - (q.tTouch ?? t[q.iStart]));
  return { contacts: out, thr, noise, groundY, groundShift: F0shift, swaps, tracks, hipX, vhip, per };
}
