// 網球影片的逐格姿勢偵測。球員在畫面裡通常很小，所以每一格都以上一格的人為中心裁切、放大後再偵測。
import { loadVideo, estimateFps, forEachFrame, seekFrame } from './frames.js';
import { sniffContainer, loadFailureMessage } from '../core/filetype.js';
import { createPoseEngine } from './pose-engine.js';

const CROP = 768;            // 裁切後放大到這個邊長再偵測
const CROP_SCALE = 2.2;      // 裁切邊長＝人的外框長邊 × 2.2
const MIN_SIDE_FRAC = 0.24;  // 裁切邊長至少是畫面短邊的這個比例（1080p 約 260 px）
const TARGET_FPS = 30;
const CORE = [11, 12, 23, 24, 25, 26];

let engine = null, engineKey = '';
async function getEngine(model, onStatus) {
  if (engine && engineKey === model) return engine;
  if (engine) { try { engine.close(); } catch { /* 已關閉 */ } engine = null; }
  engine = await createPoseEngine({ model, onStatus, mode: 'IMAGE' });
  engineKey = model;
  return engine;
}
export function resetTennisEngine() { if (engine) { try { engine.close(); } catch { /* 已關閉 */ } } engine = null; engineKey = ''; }

const usable = (lm) => { let s = 0; for (const i of CORE) s += lm[i][3]; return s / CORE.length >= 0.45; };
function boxOf(lm) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { if (p[3] < 0.2) continue; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  if (!Number.isFinite(x0)) return null;
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

/** 建立偵測器：detect(region) 把影片的某一塊畫到正方形畫布上偵測，座標換算回原始畫面（像素）。 */
function makeDetector(video, eng, vw, vh) {
  const canvas = document.createElement('canvas');
  canvas.width = CROP; canvas.height = CROP;
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  return {
    canvas,
    detect(rg) {
      // rg：{ x, y, w, h }（原始畫面的像素，可以超出邊界；超出的部分填黑）
      const sx0 = Math.max(0, rg.x), sy0 = Math.max(0, rg.y), sx1 = Math.min(vw, rg.x + rg.w), sy1 = Math.min(vh, rg.y + rg.h);
      const k = Math.min(CROP / rg.w, CROP / rg.h);
      const dw = Math.round(rg.w * k), dh = Math.round(rg.h * k);
      if (canvas.width !== dw || canvas.height !== dh) { canvas.width = dw; canvas.height = dh; }
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, dw, dh);
      if (sx1 > sx0 && sy1 > sy0) ctx.drawImage(video, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - rg.x) * k, (sy0 - rg.y) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
      let det = null;
      try { det = eng.detect(canvas, 0); } catch { det = null; }
      if (!det) return null;
      const lm = det.lm.map(p => [rg.x + p.x * rg.w, rg.y + p.y * rg.h, p.z, p.v]);
      if (!usable(lm)) return null;
      return { lm, world: det.world ? det.world.map(p => [p.x, p.y, p.z]) : null, k };
    },
  };
}
const cropAround = (box, vw, vh) => {
  const side = Math.min(Math.max(vw, vh) * 1.2, Math.max(Math.max(box.w, box.h) * CROP_SCALE, Math.min(vw, vh) * MIN_SIDE_FRAC));
  return { x: box.cx - side / 2, y: box.cy - side / 2, w: side, h: side };
};
/** 上一格沒抓到人時的搜尋順序：整個畫面 → 畫面中段的帶狀區域。 */
function searchRegions(vw, vh) {
  const full = { x: 0, y: 0, w: vw, h: vh };
  return vw >= vh
    ? [full, { x: vw * 0.15, y: vh * 0.1, w: vw * 0.7, h: vh * 0.8 }, { x: 0, y: vh * 0.2, w: vw * 0.55, h: vh * 0.7 }, { x: vw * 0.45, y: vh * 0.2, w: vw * 0.55, h: vh * 0.7 }]
    : [full, { x: 0, y: vh * 0.25, w: vw, h: vh * 0.55 }, { x: 0, y: vh * 0.45, w: vw, h: vh * 0.5 }];
}

/**
 * 預備：讀影片、量幀率、在開頭找一次人。
 * 回傳 prep：{ file, url, video, vw, vh, fps, duration, first: { canvas, box|null, lm|null, t }, engineInfo }
 */
export async function prepareTennis(file, settings, onStatus = () => {}) {
  const url = URL.createObjectURL(file);
  let video;
  try { video = await loadVideo(url); } catch (e) {
    URL.revokeObjectURL(url);
    let msg = null;
    try { msg = loadFailureMessage(sniffContainer(new Uint8Array(await file.slice(0, 16).arrayBuffer()))); } catch { msg = null; }
    throw msg ? new Error(msg) : e;
  }
  const vw = video.videoWidth, vh = video.videoHeight, duration = video.duration;
  if (!vw || !vh || !Number.isFinite(duration) || duration <= 0) { URL.revokeObjectURL(url); throw new Error('讀不到影片的畫面或長度。請改用 MP4（H.264）格式的影片。'); }
  onStatus('量測影片幀率…');
  const fpsEst = await estimateFps(video);
  const fps = fpsEst ?? 30;
  let eng;
  try { eng = await getEngine(settings.model || 'full', onStatus); }
  catch (e) { URL.revokeObjectURL(url); throw e?.code === 'POSE_MODEL_MISSING' ? Object.assign(new Error('網球分析需要姿勢模型，這個頁面沒有內建。請先在首頁的「姿勢模型」區塊載入模型檔。'), { code: e.code }) : e; }
  onStatus('在畫面裡找球員…');
  const det = makeDetector(video, eng, vw, vh);
  const regions = searchRegions(vw, vh);
  let first = null;
  // 開頭幾個時間點各試一次，找到人為止
  for (const want of [0.05, 0.6, 1.5, 3]) {
    if (want > duration - 0.05) break;
    const sk = await seekFrame(video, want, { frameDur: 1 / fps, settle: 400 });
    if (sk.timedOut) continue;
    const snap = document.createElement('canvas');
    const k = Math.min(1, 960 / Math.max(vw, vh));
    snap.width = Math.round(vw * k); snap.height = Math.round(vh * k);
    snap.getContext('2d').drawImage(video, 0, 0, snap.width, snap.height);
    let found = null;
    for (const rg of regions) { found = det.detect(rg); if (found) break; }
    if (found) { // 找到之後再用裁切放大的方式確認一次，位置比較準
      const again = det.detect(cropAround(boxOf(found.lm), vw, vh));
      if (again) found = again;
    }
    first = { canvas: snap, k, t: sk.sure ? sk.t : video.currentTime, lm: found?.lm || null, box: found ? boxOf(found.lm) : null };
    if (found) break;
  }
  if (!first) { URL.revokeObjectURL(url); throw new Error('這支影片的畫面讀不出來，檔案可能不完整或已損壞。請重新匯出或重新傳一次原始影片。'); }
  return { file, url, video, vw, vh, fps, fpsMeasured: fpsEst != null, duration, first, engineInfo: { delegate: eng.delegate, model: eng.model } };
}

/**
 * 逐格偵測。start：{ cx, cy, w, h }（原始畫面像素）要追蹤的人的外框；沒有就整個畫面自己找。
 * 回傳 raw（給 analyzeTennis）。
 */
export async function runTennis(prep, start, settings, hooks = {}) {
  const { video, vw, vh } = prep;
  const slow = settings.slow || 1;
  const eng = await getEngine(settings.model || 'full', hooks.onStatus);
  const det = makeDetector(video, eng, vw, vh);
  const regions = searchRegions(vw, vh);
  const step = Math.max(1, Math.round((prep.fps * slow) / TARGET_FPS));
  const stepFps = prep.fps / step;
  const frames = [];
  let box = start || null, lost = 0, refinds = 0, lostFrames = 0, jumps = 0;
  const t0 = performance.now();
  const frameStats = await forEachFrame(video, { fps: stepFps, start: 0, signal: hooks.signal, onProgress: hooks.onProgress }, async (fr) => {
    let found = null, region = null;
    if (box) { region = cropAround(box, vw, vh); found = det.detect(region); }
    if (found) {
      // 外框突然跳很遠：多半是追到別人，這一格不要，下一格重新找
      const nb = boxOf(found.lm);
      if (lost === 0 && Math.hypot(nb.cx - box.cx, nb.cy - box.cy) > Math.max(box.w, box.h) * 1.2) { found = null; jumps++; }
    }
    if (!found && (!box || lost >= 3)) {
      for (const rg of regions) { region = rg; found = det.detect(rg); if (found) break; }
      if (found) { const again = det.detect(cropAround(boxOf(found.lm), vw, vh)); if (again) found = again; refinds++; }
    }
    if (found) { box = boxOf(found.lm); lost = 0; } else { lost++; lostFrames++; }
    frames.push({ t: fr.t / slow, tv: fr.t, lm: found ? found.lm : null, world: found ? found.world : null });
    hooks.onFrame?.({ canvas: det.canvas, region, lm: found ? found.lm : null, index: fr.index, total: fr.total, t: fr.t });
  });
  return {
    sport: 'tennis', source: 'video', width: vw, height: vh, fps: stepFps * slow, slow, frames, frameStats,
    track: { lostFrames, refinds, jumps },
    timing: { msPerFrame: (performance.now() - t0) / Math.max(1, frames.length), delegate: eng.delegate, model: eng.model },
    settings: { hand: settings.hand || '', slow },
  };
}

/** 使用者在畫面上點了一個位置：在那附近找人（影片停在確認畫面的那一格）。找不到回傳 null。 */
export async function detectAround(prep, pt, settings) {
  const { video, vw, vh } = prep;
  const eng = await getEngine(settings.model || 'full');
  const det = makeDetector(video, eng, vw, vh);
  for (const frac of [0.32, 0.55, 0.85]) {
    const side = Math.min(vw, vh) * frac;
    const f = det.detect({ x: pt.cx - side / 2, y: pt.cy - side / 2, w: side, h: side });
    if (!f) continue;
    const b = boxOf(f.lm);
    // 點的位置要落在這個人的外框附近，才算是同一個人
    if (Math.abs(pt.cx - b.cx) > b.w * 0.5 + side * 0.1 || Math.abs(pt.cy - b.cy) > b.h * 0.5 + side * 0.1) continue;
    const again = det.detect(cropAround(b, vw, vh));
    const use = again || f;
    return { lm: use.lm, box: boxOf(use.lm) };
  }
  return null;
}

export function disposeTennisPrep(prep) {
  if (!prep) return;
  try { prep.video.pause(); prep.video.removeAttribute('src'); prep.video.load(); } catch { /* 忽略 */ }
}
