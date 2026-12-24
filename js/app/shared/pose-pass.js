// 整支影片跑姿勢（平台共用模組，只用不改）：一個人、整支影片，逐格得到 33 個關節點。
// 做法照 analyze.js 的 prepare／run（去掉槓片），點選要分析的人照 tennis-analyze.js 的 detectAround（裁切後再偵測）。
// 影格格式與 js/core/session.js 的 raw.frames 相同：{ t（真實秒數，已除以慢動作倍率）, tv（影片時間）, lm, world }。
import { loadVideo, estimateFps, forEachFrame, seekFrame } from '../frames.js';
import { sniffContainer, loadFailureMessage } from '../../core/filetype.js';
import { createPoseEngine } from '../pose-engine.js';
import { rgbaToGray } from '../../core/plate.js';
import { createCameraMonitor } from '../../core/camera.js';

export const POSE_PASS_DEFAULTS = { model: 'full', slow: 1, maxSide: 720, maxSideLimit: 1920, cropSide: 512 };
const CORE = [11, 12, 23, 24, 25, 26];
const MSG_BROKEN = '這支影片大部分的畫面讀不出來，檔案可能不完整或已損壞（例如傳輸中斷）。請從手機重新匯出或重新傳一次原始影片。';
const MSG_NODIM = '讀不到影片的畫面或長度。請改用 MP4（H.264）格式的影片。';

// 引擎在模組內快取：整個畫面用 VIDEO 模式（模型自己追蹤），點選了人就用 IMAGE 模式（每格重新裁切）。
const engines = new Map();
let tsBase = 0;
async function getEngine(model, mode, onStatus) {
  const key = model + '|' + mode;
  if (engines.has(key)) return engines.get(key);
  let eng;
  try { eng = await createPoseEngine({ model, mode, onStatus }); }
  catch (e) {
    console.warn('pose engine unavailable', e);
    eng = { delegate: '—', model: 'none', unavailable: e?.code === 'POSE_MODEL_MISSING' ? 'missing' : 'failed', detect: () => null, close() {} };
  }
  engines.set(key, eng);
  return eng;
}
/** 使用者換了或移除了姿勢模型之後呼叫：下次分析重新建立引擎。 */
export function resetPoseEngine() {
  for (const e of engines.values()) { try { e.close(); } catch { /* 已關閉 */ } }
  engines.clear();
  tsBase = 0;
}

const usable = (lm) => { if (!lm) return false; let s = 0; for (const i of CORE) s += lm[i][3]; return s / CORE.length >= 0.45; };
function boxOf(lm) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { if (p[3] < 0.2) continue; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  if (!Number.isFinite(x0)) return null;
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}
const tick = () => new Promise(r => setTimeout(r, 0));

/** 把影片的一塊（原始像素，可以超出邊界）畫到正方形畫布上偵測，座標換回分析解析度。 */
function makeCropDetector(video, eng, vw, vh, k, side) {
  const canvas = document.createElement('canvas');
  canvas.width = side; canvas.height = side;
  const g = canvas.getContext('2d');
  return (rg) => {
    const sx0 = Math.max(0, rg.x), sy0 = Math.max(0, rg.y), sx1 = Math.min(vw, rg.x + rg.w), sy1 = Math.min(vh, rg.y + rg.h);
    const f = Math.min(side / rg.w, side / rg.h);
    const dw = Math.max(16, Math.round(rg.w * f)), dh = Math.max(16, Math.round(rg.h * f));
    if (canvas.width !== dw || canvas.height !== dh) { canvas.width = dw; canvas.height = dh; }
    g.fillStyle = '#000'; g.fillRect(0, 0, dw, dh);
    if (sx1 > sx0 && sy1 > sy0) g.drawImage(video, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - rg.x) * f, (sy0 - rg.y) * f, (sx1 - sx0) * f, (sy1 - sy0) * f);
    let det = null;
    try { det = eng.detect(canvas, 0); } catch { det = null; }
    if (!det) return null;
    const lm = det.lm.map(p => [(rg.x + p.x * rg.w) * k, (rg.y + p.y * rg.h) * k, p.z, p.v]);
    if (!usable(lm)) return null;
    return { lm, world: det.world ? det.world.map(p => [p.x, p.y, p.z]) : null };
  };
}
/** 以人的外框（分析解析度）為中心的裁切區域（原始像素）。 */
function cropAround(box, k, vw, vh) {
  const side = Math.min(Math.max(vw, vh) * 1.2, Math.max(Math.max(box.w, box.h) / k * 2.2, Math.min(vw, vh) * 0.24));
  return { x: box.cx / k - side / 2, y: box.cy / k - side / 2, w: side, h: side };
}

/**
 * 整支影片跑姿勢。
 * opts：
 *   model      'lite'｜'full'｜'heavy'（使用者自己載入的模型由 model-store 處理）
 *   slow       慢動作倍率（120 fps 的慢動作檔用 4 倍播放就填 4）；t 會除以它
 *   maxSide    分析解析度的長邊（預設 720，最大 1920；不會比原始畫面大）。人只佔畫面一小部分時調大
 *   fpsCap     取樣上限：每「真實秒」最多幾格（慢動作檔已換算）；null（預設）＝每一格都用，不會降到 30
 *   start、end 只分析這一段（影片時間，秒）；end 為 null 到結尾
 *   signal     AbortSignal；取消時丟 AbortError
 *   onStatus(text)、onProgress(p, stats)
 *   pick       { x, y }（分析解析度座標）：畫面裡不只一個人時，指定要分析的人（在 start 那一格附近找，之後每格裁切追蹤）
 * 回傳 { url, width, height, fps, fpsNative, fpsMeasured, step, slow, duration, frames, cam, frameStats, timing, poseUnavailable, picked, firstFrame }
 *   fps：分析的取樣率（每真實秒幾格）；fpsNative：影片檔本身的幀率（量得到就是量到的值，量不到假設 30，fpsMeasured=false）
 *   picked：有給 pick 時，是否在那個位置找到人（找不到時退回整個畫面）
 *   url 是影片的 object URL，呼叫端用完要 URL.revokeObjectURL（回放時可以直接用）。
 */
export async function runPosePass(file, opts = {}) {
  const o = { ...POSE_PASS_DEFAULTS, start: 0, end: null, fpsCap: null, pick: null, ...opts };
  const onStatus = o.onStatus || (() => {});
  const slow = Number(o.slow) > 0 ? Number(o.slow) : 1;
  const url = URL.createObjectURL(file);
  let video;
  try { video = await loadVideo(url); } catch (e) {
    URL.revokeObjectURL(url);
    let msg = null;
    try { msg = loadFailureMessage(sniffContainer(new Uint8Array(await file.slice(0, 16).arrayBuffer()))); } catch { msg = null; }
    throw msg ? new Error(msg) : e;
  }
  const vw = video.videoWidth, vh = video.videoHeight, duration = video.duration;
  const fail = (msg) => { try { video.removeAttribute('src'); video.load(); } catch { /* 忽略 */ } URL.revokeObjectURL(url); return new Error(msg); };
  if (!vw || !vh || !Number.isFinite(duration) || duration <= 0) throw fail(MSG_NODIM);
  const maxSide = Math.min(o.maxSideLimit, Math.max(160, Number(o.maxSide) || POSE_PASS_DEFAULTS.maxSide));
  const k = Math.min(1, maxSide / Math.max(vw, vh));
  const W = Math.round(vw * k / 2) * 2, H = Math.round(vh * k / 2) * 2;
  const kx = W / vw;   // 原始像素 → 分析解析度
  onStatus('量測影片幀率…');
  const fpsEst = await estimateFps(video);
  const fpsNative = fpsEst ?? 30;
  const realFps = fpsNative * slow;
  const step = o.fpsCap ? Math.max(1, Math.ceil(realFps / o.fpsCap - 1e-6)) : 1;
  const stepFps = fpsNative / step;
  const start = Math.max(0, Math.min(duration - 0.05, Number(o.start) || 0));
  const end = o.end == null ? duration : Math.max(start + 0.05, Math.min(duration, Number(o.end)));

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // 第一格：給標記點與預覽用，也用來挑鏡頭監測的背景
  const sk = await seekFrame(video, start, { frameDur: 1 / fpsNative, settle: 400 });
  if (sk.timedOut && video.readyState < 2) throw fail(MSG_BROKEN);
  ctx.drawImage(video, 0, 0, W, H);
  const firstFrame = document.createElement('canvas');
  firstFrame.width = W; firstFrame.height = H;
  firstFrame.getContext('2d').drawImage(canvas, 0, 0);

  const mode = o.pick ? 'IMAGE' : 'VIDEO';
  const eng = await getEngine(o.model, mode, onStatus);
  const poseUnavailable = eng.unavailable || null;
  let box = null, picked = null;
  const cropDet = o.pick && !poseUnavailable ? makeCropDetector(video, eng, vw, vh, kx, o.cropSide) : null;
  if (cropDet) {
    onStatus('在點的位置找人…');
    const px = o.pick.x / kx, py = o.pick.y / kx;
    picked = false;
    for (const frac of [0.32, 0.55, 0.85]) {
      const side = Math.min(vw, vh) * frac;
      const f = cropDet({ x: px - side / 2, y: py - side / 2, w: side, h: side });
      if (!f) continue;
      const b = boxOf(f.lm);
      if (!b || Math.abs(o.pick.x - b.cx) > b.w * 0.5 + side * kx * 0.1 || Math.abs(o.pick.y - b.cy) > b.h * 0.5 + side * kx * 0.1) continue;
      const again = cropDet(cropAround(b, kx, vw, vh));
      box = boxOf((again || f).lm); picked = true;
      break;
    }
  }
  // 鏡頭有沒有在動：挑幾塊人不會經過的背景（排除第一格裡的人，往外留一些）
  let monitor = null;
  try {
    let first = null;
    if (box) first = box;
    else if (!poseUnavailable && mode === 'VIDEO') {
      let det = null;
      try { det = eng.detect(canvas, tsBase + 1); } catch { det = null; }
      const lm = det ? det.lm.map(p => [p.x * W, p.y * H, p.z, p.v]) : null;
      if (usable(lm)) first = boxOf(lm);
    }
    const exclude = first ? [{ x0: first.cx - first.w, y0: first.cy - first.h * 0.8, x1: first.cx + first.w, y1: first.cy + first.h * 0.8 }] : [];
    monitor = createCameraMonitor(rgbaToGray(ctx.getImageData(0, 0, W, H).data), W, H, { exclude });
    if (monitor.patches.length < 2) monitor = null;
  } catch (e) { console.warn('camera monitor failed', e); monitor = null; }

  onStatus(poseUnavailable ? '逐格讀取影片…（沒有姿勢模型）' : '逐格分析姿勢…');
  await tick();
  const frames = [], cam = [];
  let lost = 0;
  const t0 = performance.now();
  const base = tsBase + 10;
  const frameStats = await forEachFrame(video, { fps: stepFps, start, end, signal: o.signal, onProgress: o.onProgress }, async (fr) => {
    ctx.drawImage(video, 0, 0, W, H);
    const t = fr.t / slow;
    let lm = null, world = null;
    if (!poseUnavailable) {
      if (cropDet) {
        let found = box ? cropDet(cropAround(box, kx, vw, vh)) : null;
        if (found) { const nb = boxOf(found.lm); if (lost === 0 && box && nb && Math.hypot(nb.cx - box.cx, nb.cy - box.cy) > Math.max(box.w, box.h) * 1.2) found = null; }
        if (!found && (!box || lost >= 3)) { found = cropDet({ x: 0, y: 0, w: vw, h: vh }); if (found) { const again = cropDet(cropAround(boxOf(found.lm), kx, vw, vh)); if (again) found = again; } }
        if (found) { box = boxOf(found.lm); lost = 0; lm = found.lm; world = found.world; } else lost++;
      } else {
        let det = null;
        try { det = eng.detect(canvas, base + fr.t * 1000); } catch { det = null; }
        if (det) {
          const p = det.lm.map(q => [q.x * W, q.y * H, q.z, q.v]);
          if (usable(p)) { lm = p; world = det.world ? det.world.map(q => [q.x, q.y, q.z]) : null; }
        }
      }
    }
    frames.push({ t, tv: fr.t, lm, world });
    if (monitor) { const c = monitor.update(rgbaToGray(ctx.getImageData(0, 0, W, H).data), W, H); cam.push(c ? { t, dx: c.dx, dy: c.dy, n: c.n, spread: c.spread } : { t, dx: NaN, dy: NaN }); }
  });
  tsBase = base + duration * 1000 + 2000;
  if (!frames.length) throw fail(MSG_BROKEN);
  try { video.pause(); video.removeAttribute('src'); video.load(); } catch { /* 忽略 */ }
  return {
    url, width: W, height: H, fps: stepFps * slow, fpsNative, fpsMeasured: fpsEst != null, step, slow, duration,
    frames, cam: monitor ? cam : null, frameStats,
    timing: { msPerFrame: (performance.now() - t0) / Math.max(1, frames.length), delegate: eng.delegate, model: eng.model },
    poseUnavailable, picked, firstFrame,
  };
}
