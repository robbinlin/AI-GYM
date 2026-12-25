// 影片分析流程：預掃（估幀率、抽樣找人、試著自動找槓片）→ 逐格分析（姿勢＋槓片追蹤）。
import { loadVideo, estimateFps, forEachFrame, seekFrame } from './frames.js';
import { sniffContainer, loadFailureMessage } from '../core/filetype.js';
import { createPoseEngine } from './pose-engine.js';
import { rgbaToGray } from '../core/plate.js';
import { createPlateTracker } from '../core/ncc.js';
import { createCameraMonitor } from '../core/camera.js';
import { autoPlate, anchorOf, snapManual as snapCore, plateEllipseRobust as ellipseCore, findAtTap as tapCore } from '../core/plate-init.js';
import { bodyHeightPx, analyzeView } from '../core/pose-metrics.js';
import { getExercise, JUMP_ID } from '../core/exercises/index.js';

const MAX_SIDE = 960;       // 分析用的畫面長邊
const HI_SIDE = 1280;       // 找槓片用的畫面長邊
const PREPASS_SAMPLES = 12;
const MSG_BROKEN = '這支影片大部分的畫面讀不出來，檔案可能不完整或已損壞（例如傳輸中斷）。請從手機重新匯出或重新傳一次原始影片。';
const MAX_ANALYSIS_FPS = 60;
// 抓舉、挺舉：槓鈴最快每秒超過 2 公尺，慢動作影片多用一些格（docs/lifts/SPEC.md 第 3 節）
const MAX_OLYMPIC_FPS = 120;
// 垂直跳：高度由滯空時間換算，時間解析度就是準確度，所以慢動作影片的每一格都要用。
const MAX_JUMP_FPS = 240;
// 垂直跳：把送給姿勢模型的時間戳放大。模型在「影片模式」會依時間差平滑關節點，
// 落地後的腳會慢一兩格才貼回地面（實測小跳高估約 2 cm）；時間差夠大時平滑幾乎不作用，
// 但前後格的追蹤仍然保留。這個做法依賴模型內部行為，換模型版本時要重新驗證。
const JUMP_TS_SCALE = 3000;

let engine = null, engineKey = '';
let tsBase = 0;

async function getEngine(model, onStatus) {
  if (engine && engineKey === model) return engine;
  if (engine) { try { engine.close(); } catch { /* 已關閉 */ } engine = null; }
  try { engine = await createPoseEngine({ model, onStatus }); }
  catch (e) {
    // 沒有模型，或這個環境跑不動姿勢偵測：改成只追蹤槓片，不讓整個分析失敗。
    console.warn('pose engine unavailable', e);
    engine = { delegate: '—', model: 'none', unavailable: e?.code === 'POSE_MODEL_MISSING' ? 'missing' : 'failed', detect: () => null, close() {} };
  }
  engineKey = model;
  tsBase = 0;
  return engine;
}

/** 使用者換了模型檔之後呼叫：下次分析重新建立姿勢引擎。 */
export function resetEngine() {
  if (engine) { try { engine.close(); } catch { /* 已關閉 */ } }
  engine = null; engineKey = '';
}

function toPx(res, W, H) {
  if (!res) return { lm: null, world: null };
  return {
    lm: res.lm.map(p => [p.x * W, p.y * H, p.z, p.v]),
    world: res.world ? res.world.map(p => [p.x, p.y, p.z]) : null,
  };
}

/** 姿勢是否像一個完整的人：主要關節可見度夠高。 */
function poseUsable(lm) {
  if (!lm) return false;
  const need = [11, 12, 23, 24, 25, 26];
  let s = 0; for (const i of need) s += lm[i][3];
  return s / need.length >= 0.45;
}

/**
 * 預掃。回傳 prep：{ video, url, W, H, fps, duration, samples:[{ t, lm, gray, canvas }], bodyH, auto, engineInfo }
 * auto：自動找到的槓片 { cx, cy, r, rings, sampleIndex, confident } 或 null。
 */
export async function prepare(file, settings, onStatus = () => {}) {
  const url = URL.createObjectURL(file);
  let video;
  try { video = await loadVideo(url); } catch (e) {
    URL.revokeObjectURL(url);
    // 讀不出來時看一下檔案開頭：根本不是影片、或是瀏覽器不支援的舊格式，說明要不一樣
    let msg = null;
    try { msg = loadFailureMessage(sniffContainer(new Uint8Array(await file.slice(0, 16).arrayBuffer()))); } catch { msg = null; }
    throw msg ? new Error(msg) : e;
  }
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || !Number.isFinite(video.duration) || video.duration <= 0) {
    URL.revokeObjectURL(url);
    throw new Error('讀不到影片的畫面或長度。請改用 MP4（H.264）格式的影片。');
  }
  const k = Math.min(1, MAX_SIDE / Math.max(vw, vh));
  const W = Math.round(vw * k / 2) * 2, H = Math.round(vh * k / 2) * 2;
  onStatus('量測影片幀率…');
  const fpsEst = await estimateFps(video);
  const fps = fpsEst ?? 30;
  const eng = await getEngine(settings.model || 'full', onStatus);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // 找槓片用較高解析度的畫面（圓形邊緣比較清楚）
  const kHi = Math.min(Math.max(vw, vh), HI_SIDE) / Math.max(W, H);
  const hiW = Math.round(W * kHi), hiH = Math.round(H * kHi);
  const hiCanvas = document.createElement('canvas');
  hiCanvas.width = hiW; hiCanvas.height = hiH;
  const hiCtx = hiCanvas.getContext('2d', { willReadFrequently: true });
  const hiGrays = [];
  const duration = video.duration;
  const samples = [];
  onStatus('抽樣檢查畫面…');
  let deadSamples = 0;
  for (let i = 0; i < PREPASS_SAMPLES; i++) {
    const want = Math.min(duration - 0.05, (i / (PREPASS_SAMPLES - 1)) * Math.max(0, duration - 0.12));
    const sk = await seekFrame(video, Math.max(0, want), { frameDur: 1 / fps, settle: 400 });
    if (sk.timedOut) deadSamples++;
    // 抽樣的位置大多讀不到：檔案不完整或損壞。現在就說清楚，不要讓使用者等完一整輪才看到「沒有抓到動作」
    if (deadSamples >= 4 && deadSamples >= (i + 1) * 0.6) {
      URL.revokeObjectURL(url);
      throw new Error(MSG_BROKEN);
    }
    if (sk.timedOut) { onStatus(`抽樣檢查畫面… ${i + 1}/${PREPASS_SAMPLES}`); continue; } // 這個位置讀不到：畫面是舊的，不能拿來對位或找槓片
    ctx.drawImage(video, 0, 0, W, H);
    const tMs = tsBase + 1 + i * 400;
    let det = null;
    try { det = eng.detect(canvas, tMs); } catch { det = null; }
    const { lm } = toPx(det, W, H);
    const img = ctx.getImageData(0, 0, W, H);
    const gray = rgbaToGray(img.data);
    if (kHi > 1.05) { hiCtx.drawImage(video, 0, 0, hiW, hiH); hiGrays.push(rgbaToGray(hiCtx.getImageData(0, 0, hiW, hiH).data)); }
    else hiGrays.push(gray);
    const snap = document.createElement('canvas');
    snap.width = W; snap.height = H;
    snap.getContext('2d').drawImage(canvas, 0, 0);
    samples.push({ t: sk.sure ? sk.t : video.currentTime, lm: poseUsable(lm) ? lm : null, gray, canvas: snap });
    onStatus(`抽樣檢查畫面… ${i + 1}/${PREPASS_SAMPLES}`);
    await tick();
  }
  tsBase += PREPASS_SAMPLES * 400 + 2000;
  if (samples.length < 3) { URL.revokeObjectURL(url); throw new Error(MSG_BROKEN); }
  if (deadSamples) {
    // 讀過壞掉的位置後，影片元素常常整個卡住。重新載入一次，分析時讀到壞的地方會自己停下來。
    try { video.removeAttribute('src'); video.load(); } catch { /* 忽略 */ }
    try { video = await loadVideo(url); } catch (e) { URL.revokeObjectURL(url); throw e; }
  }
  // 模型載入了，但每一格偵測都出錯（常見原因：這個瀏覽器沒有 WebGL）：當成跑不動，改成只追蹤槓片，並明講原因。
  if (eng.stats && eng.stats.calls >= 3 && eng.stats.errors === eng.stats.calls) {
    console.warn('pose detection fails on every frame; falling back to bar only');
    try { eng.close(); } catch { /* 已關閉 */ }
    engine = { delegate: '—', model: 'none', unavailable: 'failed', detect: () => null, close() {} };
  }
  const withPose = samples.filter(s => s.lm);
  const bodyH = withPose.length ? bodyHeightPx(withPose) : NaN;
  const prep = { file, url, video, W, H, fps, fpsMeasured: fpsEst != null, duration, samples, bodyH, hi: kHi > 1.05 ? { W: hiW, H: hiH, k: hiW / W, grays: hiGrays } : null, exercise: settings.exercise, side: withPose.length ? analyzeView(withPose)?.side : null, auto: null, poseSamples: withPose.length, poseUnavailable: engine.unavailable || null, engineInfo: { delegate: engine.delegate, model: engine.model } };
  if (withPose.length >= 3 && settings.exercise !== 'none' && settings.exercise !== JUMP_ID) {
    onStatus('尋找槓片…');
    await tick();
    try { prep.auto = autoPlate(prep); } catch (e) { console.warn('auto plate failed', e); prep.auto = null; }
  }
  return prep;
}

function tick() { return new Promise(r => setTimeout(r, 0)); }

/**
 * 逐格分析。
 * init：槓片 { cx, cy, r, rings, sampleIndex } 或 null（只分析姿勢）。
 * 回傳 raw（給 computeResults）。
 */
export async function run(prep, init, settings, hooks = {}) {
  const { video, W, H } = prep;
  const slow = settings.slow || 1;
  const eng = await getEngine(settings.model || 'full', hooks.onStatus);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const fileFps = prep.fps;
  const jump = settings.exercise === JUMP_ID;
  const ex = jump ? null : getExercise(settings.exercise);
  const tsScale = jump ? JUMP_TS_SCALE : 1;
  const step = Math.max(1, Math.ceil((fileFps * slow) / (jump ? MAX_JUMP_FPS : ex.kind === 'olympic' ? MAX_OLYMPIC_FPS : MAX_ANALYSIS_FPS) - 1e-6));
  const stepFps = fileFps / step;
  const start = init ? prep.samples[init.sampleIndex].t : 0;
  let tracker = null;
  // 追蹤的搜尋範圍：動作模組可以放大（奧舉的槓鈴很快）；沒有設定就用追蹤器的預設，行為不變
  if (init) tracker = createPlateTracker(prep.samples[init.sampleIndex].gray, W, H, init, ex?.tracker?.searchR ? { search: Math.max(12, ex.tracker.searchR * init.r) } : {});
  const frames = [], samples = [], cam = [];
  // 鏡頭有沒有在動：挑幾塊人和槓鈴不會經過的背景，逐格量它們的位移
  let monitor = null;
  try {
    const s0 = prep.samples[init ? init.sampleIndex : 0];
    const exclude = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const sp of prep.samples) if (sp.lm) for (const q of sp.lm) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    // 跳起來的時候人會往上超出抽樣時看到的範圍：垂直跳把頭頂上方半個身高也排除
    if (Number.isFinite(x0)) { const m = (y1 - y0) * (jump ? 0.2 : 0.12); exclude.push({ x0: x0 - m, y0: y0 - m - (jump ? (y1 - y0) * 0.5 : 0), x1: x1 + m, y1: y1 + m }); }
    if (init) { const rr = (init.ellipse ? Math.max(init.ellipse.a, init.ellipse.b) : init.r) * 1.4; exclude.push({ x0: init.cx - rr, y0: Number.isFinite(y0) ? Math.min(y0, init.cy - rr) : 0, x1: init.cx + rr, y1: Number.isFinite(y1) ? Math.max(y1, init.cy + rr) : H }); }
    monitor = createCameraMonitor(s0.gray, W, H, { exclude });
    if (monitor.patches.length < 2) monitor = null;
  } catch (e) { console.warn('camera monitor failed', e); monitor = null; }
  const anchor = anchorOf(prep);
  let prevWrist = init && prep.samples[init.sampleIndex].lm ? anchor(prep.samples[init.sampleIndex].lm) : null;
  const t0 = performance.now();
  const base = tsBase + 1;
  const frameStats = await forEachFrame(video, { fps: stepFps, start, signal: hooks.signal, onProgress: hooks.onProgress }, async (fr) => {
    ctx.drawImage(video, 0, 0, W, H);
    let det = null;
    try { det = eng.detect(canvas, base + fr.t * 1000 * tsScale); } catch { det = null; }
    const p = toPx(det, W, H);
    const usable = poseUsable(p.lm);
    const t = fr.t / slow;
    frames.push({ t, tv: fr.t, lm: usable ? p.lm : null, world: usable ? p.world : null });
    let bar = null;
    const gray = tracker || monitor ? rgbaToGray(ctx.getImageData(0, 0, W, H).data) : null;
    if (monitor) { const c = monitor.update(gray, W, H); cam.push(c ? { t, dx: c.dx, dy: c.dy, n: c.n, spread: c.spread } : { t, dx: NaN, dy: NaN }); }
    if (tracker) {
      let hint = null;
      const wc = usable ? anchor(p.lm) : null;
      if (wc && prevWrist) hint = { x: wc.x - prevWrist.x, y: wc.y - prevWrist.y };
      if (wc) prevWrist = wc;
      const r = tracker.track(gray, W, H, hint, wc);
      bar = { t, x: r.cx, y: r.cy, conf: r.conf, found: r.found, mode: r.mode };
      samples.push(bar);
    }
    hooks.onFrame?.({ canvas, t, tv: fr.t, lm: usable ? p.lm : null, bar, r: init?.r, index: fr.index, total: fr.total });
  });
  tsBase = base + video.duration * 1000 * tsScale + 2000;
  return {
    source: 'video', width: W, height: H, fps: stepFps * slow, slow,
    // scaleR：換算比例尺用的半徑。鏡頭偏斜、槓片成橢圓時用垂直半徑（垂直位移被壓縮的比例和它一樣）
    frames, cam: monitor ? cam : null, frameStats, bar: init ? { r: init.r, scaleR: init.ellipse?.b ?? init.r, ellipse: init.ellipse ?? null, samples, init } : null,
    settings: { exercise: settings.exercise, plateM: settings.plateM, loadKg: settings.loadKg, heightM: settings.heightM, ...(settings.sumo ? { sumo: true } : {}) },
    timing: { msPerFrame: (performance.now() - t0) / Math.max(1, frames.length), delegate: eng.delegate, model: eng.model },
    poseUnavailable: eng.unavailable || null,
  };
}

export function disposePrep(prep) {
  if (!prep) return;
  try { prep.video.pause(); prep.video.removeAttribute('src'); prep.video.load(); } catch { /* 無妨 */ }
  URL.revokeObjectURL(prep.url);
}

export function snapManual(prep, sampleIndex, circle) { return snapCore(prep, sampleIndex, circle); }
/** 使用者在槓片上點一下：找出包含這個點的圓。找不到回傳 null。 */
export function findAtTap(prep, sampleIndex, pt) { try { return tapCore(prep, sampleIndex, pt); } catch (e) { console.warn('tap find failed', e); return null; } }
export function plateEllipse(prep, sampleIndex, circle) { return ellipseCore(prep, sampleIndex, circle); }
