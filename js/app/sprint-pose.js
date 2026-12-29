// 短跑：影片 → 第一格畫面（標記用）與逐格姿勢（docs/sprint/SPEC_V2.md 第 2、3 節）。姿勢來源目前只有 MediaPipe（docs/sprint/POSE_FEASIBILITY.md）。
import { runPosePass } from './shared/pose-pass.js';
import { loadVideo, seekFrame } from './frames.js';
import { summarizeCamera } from '../core/camera.js';

export const MAX_REAL_SEC = 12;
/** 分析解析度的長邊：飛行區的跑者在畫面裡比較小，用 1920。 */
export const maxSideOf = (mode) => (mode === 'flyzone' ? 1920 : 1280);

/** 第一格的畫面（分析解析度），canvas.duration＝影片長度（秒）。 */
export async function firstFrameCanvas(file, { slow = 1, maxSide = 1280 } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const v = await loadVideo(url);
    const k = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    const W = Math.round(v.videoWidth * k / 2) * 2, H = Math.round(v.videoHeight * k / 2) * 2;
    await seekFrame(v, Math.min(0.1 * slow, (v.duration || 1) / 2), { settle: 300 });
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    c.getContext('2d').drawImage(v, 0, 0, W, H);
    c.duration = v.duration;
    v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ }
    return c;
  } finally { URL.revokeObjectURL(url); }
}
/** 標記點換到分析解析度（正常情況 k 是 1）。 */
export const scaleMarkers = (ms, k) => ms && ms.map(p => ({ ...p, x: p.x * k, y: p.y * k, ...(p.xFar != null ? { xFar: p.xFar * k, yFar: p.yFar * k } : {}) }));

/** 整支影片跑姿勢。取消時丟 AbortError；沒有模型時 { poseUnavailable }。ctx：平台的 setStatus、setProgress、fmtEta。 */
export async function posePass(file, { model, slow, mode, end, signal }, ctx) {
  const t0 = performance.now();
  const pass = await runPosePass(file, { model, slow, maxSide: maxSideOf(mode), end, signal, onStatus: (x) => ctx.setStatus(x),
    onProgress: (p) => { ctx.setProgress(p); const el = (performance.now() - t0) / 1000; if (p > 0.05) ctx.setStatus(`逐格分析姿勢… 約剩 ${ctx.fmtEta(el / p * (1 - p))}`); } });
  return { ...pass, camSummary: pass.cam ? summarizeCamera(pass.cam) : null, pose: { source: 'mediapipe', model } };
}
/** 示範資料用：由合成的畫面座標做出 MediaPipe 形式的 world（公尺、y 朝下、原點在髖中點），給 3D 人形看形狀。只給「模擬資料」用。 */
export function demoWorld(frames, mPerPx) {
  const WIDE = { 11: 0.18, 13: 0.2, 15: 0.18, 23: 0.1, 25: 0.1, 27: 0.09, 29: 0.09, 31: 0.09 };
  return frames.map((f) => {
    if (!f.lm) return f;
    const hx = (f.lm[23][0] + f.lm[24][0]) / 2, hy = (f.lm[23][1] + f.lm[24][1]) / 2;
    return { ...f, world: f.lm.map((p, i) => [(p[0] - hx) * mPerPx, (p[1] - hy) * mPerPx, WIDE[i] != null ? -WIDE[i] : WIDE[i - 1] != null ? WIDE[i - 1] : 0]) };
  });
}
