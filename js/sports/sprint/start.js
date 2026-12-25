// 短跑：起跑事件（靜止段、第一個動作、後腳／前腳離地、起跑離地時間、離地時的速度與軀幹角、第一步步長）。純函式。
// 規格：docs/sprint/SPEC.md 5.4。
import { median } from '../../core/signal.js';

export const START_DEFAULTS = {
  minStaticSec: 0.3,      // 靜止段至少 0.3 秒
  footMoveFrac: 0.03,     // 腳尖離開靜止位置超過 0.03 H
};

/**
 * 輸入 s：{ t, pos（髖的逐格水平位置，像素，已補洞）, tracks（trackFeet 的兩隻腳）, H, fps }；o：{ dirSign }
 * 回傳 null（沒有靜止段）或 { tFirstMove, tRearOff, tFrontOff, clearanceSec, iStaticEnd, rear: track, front: track, frontToeX, rearToeX, noise }
 */
export function detectStart(s, o = {}) {
  const P = { ...START_DEFAULTS, ...(o.params || {}) };
  const { t, tracks, H } = s;
  const n = t.length, fps = s.fps, dir = o.dirSign || 1;
  // 用髖的逐格位置（規格寫「髖或肩」；合成與真實起跑時肩膀一開始可能往後，所以只用髖）。
  // 靜止段：開頭 0.3 秒的位置中位數與雜訊；位置第一次持續 3 格離開 max(5σ, 1.5% H) 的地方就是「已經在動」
  const pos = s.pos;
  const i03 = t.findIndex(x => x - t[0] >= P.minStaticSec);
  if (i03 < 3) return null;
  const base = Array.from(pos.slice(0, i03 + 1)).filter(Number.isFinite);
  const x0 = median(base), sig = 1.4826 * median(base.map(x => Math.abs(x - x0))) || 0.3;
  if (sig > 0.01 * H) return null;   // 開頭 0.3 秒裡髖已經在動（位置的離散超過 1% H）：沒有靜止段
  const band = Math.max(5 * sig, 0.015 * H);
  let iMove = -1;
  for (let i = 0; i + 2 < n; i++) if ([i, i + 1, i + 2].every(k => Math.abs(pos[k] - x0) > band)) { iMove = i; break; }
  if (iMove < 0 || t[iMove] - t[0] < P.minStaticSec) return null;
  const iSE = Math.max(1, iMove - 1);
  // 起點細修：從靜止開始加速時位移約和（t − t0）² 成正比 → √位移 對時間是直線，外推到 0 就是 t0（規格 5.4 的修訂，見 SPEC）
  let tFirstMove = t[iMove];
  const lo = Math.max(4 * sig, 0.004 * H), hi = Math.max(band * 2, 0.12 * H);
  const ts = [], ys = [];
  for (let i = Math.max(0, iMove - Math.round(0.3 * fps)); i < n; i++) {
    const dd = (pos[i] - x0) * dir;
    if (dd > hi) break;
    if (dd >= lo) { ts.push(t[i]); ys.push(Math.sqrt(dd)); } else { ts.length = 0; ys.length = 0; }
  }
  if (ts.length >= 3) {
    const m = ts.length, tm = ts.reduce((a, b) => a + b, 0) / m, ym = ys.reduce((a, b) => a + b, 0) / m;
    let sxx = 0, sxy = 0; for (let q = 0; q < m; q++) { sxx += (ts[q] - tm) ** 2; sxy += (ts[q] - tm) * (ys[q] - ym); }
    const b = sxy / sxx, t0 = tm - ym / b;
    if (b > 0 && Number.isFinite(t0) && t0 <= ts[0] && t0 >= t[0] + P.minStaticSec * 0.5) tFirstMove = t0;
  }
  const j = Math.max(0, t.findIndex(x => x >= tFirstMove));
  const noisePx = sig, thr = band;
  // 靜止段兩隻腳的位置：在後面（和跑的方向相反）的是後腳
  const pos2 = tracks.map(T => median(T.toeX.slice(0, iSE + 1)));
  const rear = (pos2[0] - pos2[1]) * dir < 0 ? 0 : 1, front = 1 - rear;
  // 腳離開起跑架：腳尖離開靜止位置超過 0.03 H 的那一刻之前，用「位移約 1–3.5% H」那幾格的直線外推回位移 0 的時刻
  const off = (tr) => {
    const T = tracks[tr], fx0 = pos2[tr], y0 = median(T.toeY.slice(0, iSE + 1));
    const ds0 = []; for (let i = 0; i <= iSE; i++) { const d = Math.hypot(T.toeX[i] - fx0, T.toeY[i] - y0); if (Number.isFinite(d)) ds0.push(d); }
    const sigF = 1.4826 * median(ds0) || 0.5;
    const lim = P.footMoveFrac * H;
    const disp = (i) => Math.hypot(T.toeX[i] - fx0, T.toeY[i] - y0);
    let iL = -1;
    for (let i = j; i + 1 < n; i++) if (disp(i) > lim && disp(i + 1) > lim) { iL = i; break; }
    if (iL < 0) return null;
    const lo = Math.max(3 * sigF, 0.01 * H), hi = Math.max(lo * 2.5, 0.035 * H);
    const ts = [], ds = [];
    for (let i = Math.max(j, iL - Math.round(0.1 * fps)); i < n; i++) { const d = disp(i); if (!Number.isFinite(d)) continue; if ((d > hi && ts.length >= 3) || d > 0.1 * H) break; if (d >= lo) { ts.push(t[i]); ds.push(d); } }   // 至少 3 格（低幀率時延伸）
    if (ts.length >= 2) {
      const m = ts.length, tm = ts.reduce((a, b) => a + b, 0) / m, dm = ds.reduce((a, b) => a + b, 0) / m;
      let sxx = 0, sxy = 0; for (let q = 0; q < m; q++) { sxx += (ts[q] - tm) ** 2; sxy += (ts[q] - tm) * (ds[q] - dm); }
      const b = sxx > 0 ? sxy / sxx : NaN, t0 = tm - dm / b;
      if (b > 0 && Number.isFinite(t0) && t0 <= ts[0] + 1e-9 && t0 >= tFirstMove - 0.05) return t0;
    }
    return t[iL] - 0.5 / fps;
  };
  const tRearOff = off(rear), tFrontOff = off(front);
  return { tFirstMove, iStaticEnd: iSE, iMove: j, tRearOff, tFrontOff, clearanceSec: tFrontOff != null ? tFrontOff - tFirstMove : null, rear, front, frontToeX: pos2[front], rearToeX: pos2[rear], noisePx, thrPx: thr };
}
