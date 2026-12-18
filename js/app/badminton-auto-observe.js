// 羽球自動分析的瀏覽器端觀測（規格 11.4）：逐格（預設每秒 12.5 格）偵測球員、每人的姿勢與上衣顏色，
// 輸出核心（js/sports/badminton/auto/）要的 frame 物件：
//   frame = { t, view, persons: [{ box:[x,y,w,h], score, foot:[u,v], lm:[[u,v,vis]×33]|null, hist:[…]|null }] }
// - view：這一格和校正時的畫面有多像（0..1）。轉播切到特寫或重播時接近 0，這些格不做偵測（省時間），persons 為空。
// - 只偵測球場範圍（球場投影外框，左右各加 1.5 m、底線外加 2 m、往上 2.2 m 的投影）。
// - 偵測器預設每 2 格跑一次；中間那一格用上一格每個人的位置裁切、只跑姿勢，由姿勢的關鍵點推出新的外框（追蹤）。
// - 另外解碼片段的聲音（單聲道、22.05 kHz），給核心找擊球聲（decodeSegmentAudio）。
// - 座標一律是影片原始解析度的像素、左上角為原點。
// 偵測器與姿勢模型在開始時才載入，所以這個檔案的純函式在 Node 也能 import。
import { forEachFrame } from './frames.js';
import { torsoRegion, torsoHist, softwareGL } from './volleyball-detect.js';
import { project, imageToGround } from '../sports/volleyball/calib.js';
import { chooseTiling } from '../sports/volleyball/tiling.js';
import { COURT } from '../sports/badminton/replay.js';

export const DEFAULT_FPS = 12.5;
export const VIEW_MIN = 0.5;          // view 低於這個值的格不做偵測
export const MAX_CANDIDATES = 6;      // 每格最多留給追蹤的候選人數
export const OUTSIDE_KEEP = 2.0;      // 腳點在球場外 2 m 以內才留
export const ROI_SIDE = 1.5, ROI_END = 2.0, ROI_UP = 2.2;
export const POSE_CROP = 256;         // 姿勢的裁切邊長（px）
export const CROP_SCALE = 1.5;        // 裁切＝外框長邊 × 1.5
export const VIEW_W = 192;            // 算 view 用的縮小畫面寬度
export const AUDIO_RATE = 22050;
export const AUDIO_MAX_VIDEO_SEC = 1200;          // 影片超過 20 分鐘就不讀聲音（見 decodeSegmentAudio）
export const AUDIO_MAX_FILE_BYTES = 1.5e9;      // 聲音重新取樣成這個取樣率（擊球聲的能量在幾 kHz，夠用；5 分鐘約 26 MB）
const HALF_W = COURT.widthDoubles / 2, HALF_L = COURT.halfLength;

const abortErr = () => new DOMException('已取消', 'AbortError');
const r1 = (x) => Math.round(x * 10) / 10;

// ---------------------------------------------------------------- 純函式（Node 可測）

/**
 * 偵測範圍 [x, y, w, h]（原始像素）：球場地面外擴（左右 1.5 m、底線外 2 m）的格點，加上同一批點往上 2.2 m，投影後的外接框。
 * 在相機後方的點投影不出來：代表那一側超出畫面，往畫面下緣延伸（端線後方的低機位，近端底線外常在畫面外）。
 */
export function courtRoi(cam, width, height, { margin = 0.02, yFrom = -(HALF_L + ROI_END), yTo = HALF_L + ROI_END } = {}) {
  const xs = [], ys = [];
  const X0 = HALF_W + ROI_SIDE;
  for (let i = 0; i <= 8; i++) xs.push(-X0 + 2 * X0 * i / 8);
  for (let j = 0; j <= 12; j++) ys.push(yFrom + (yTo - yFrom) * j / 12);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = 0;
  for (const x of xs) for (const y of ys) for (const z of [0, ROI_UP]) {
    const q = project(cam, [x, y, z]);
    if (!q) { behind++; continue; }
    const u = Math.max(-1e6, Math.min(1e6, q[0])), v = Math.max(-1e6, Math.min(1e6, q[1]));
    if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
  }
  if (!Number.isFinite(x0)) return [0, 0, width, height];
  if (behind) y1 = Math.max(y1, height);
  const m = margin * Math.min(width, height);
  const ax = Math.max(0, Math.floor(x0 - m)), ay = Math.max(0, Math.floor(y0 - m));
  const bx = Math.min(width, Math.ceil(x1 + m)), by = Math.min(height, Math.ceil(y1 + m));
  if (bx - ax < 16 || by - ay < 16) return [0, 0, width, height];
  return [ax, ay, bx - ax, by - ay];
}

/** 球場的地面線段（雙打與單打邊線、底線、前後發球線、中線），世界座標 [[x,y],[x,y]]。 */
export function courtGroundLines() {
  const W = HALF_W, Ws = COURT.widthSingles / 2, L = HALF_L, S = COURT.shortServiceLine, D = L - COURT.doublesLongServiceFromBack;
  const seg = [];
  for (const x of [-W, W, -Ws, Ws]) seg.push([[x, -L], [x, L]]);
  for (const y of [-L, L, -S, S, -D, D]) seg.push([[-W, y], [W, y]]);
  seg.push([[0, S], [0, L]], [[0, -L], [0, -S]]);
  return seg;
}

/** 腳點（地面）離球場線外多遠（m）；在場內為 0。 */
export function outsideDist(x, y) {
  const dx = Math.max(0, Math.abs(x) - HALF_W), dy = Math.max(0, Math.abs(y) - HALF_L);
  return Math.hypot(dx, dy);
}

/**
 * 算 view 用的遮罩：縮小畫面（vw×vh）上離投影的球場線 ≤ rad 個像素的點（線本身和兩側的場地），
 * 也就是轉播切走時一定會變的地方。回傳 Uint8Array（1＝要比較）。
 */
export function viewMask(cam, vw, vh, { rad = 2 } = {}) {
  const k = vw / cam.width;
  const mask = new Uint8Array(vw * vh);
  for (const [a, b] of courtGroundLines()) {
    const n = 60;
    for (let i = 0; i <= n; i++) {
      const q = project(cam, [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, 0]);
      if (!q) continue;
      const cu = q[0] * k, cv = q[1] * k;
      for (let dv = -rad; dv <= rad; dv++) for (let du = -rad; du <= rad; du++) {
        const u = Math.round(cu + du), v = Math.round(cv + dv);
        if (u >= 0 && v >= 0 && u < vw && v < vh) mask[v * vw + u] = 1;
      }
    }
  }
  return mask;
}

/** RGBA → 灰階（0..1）。 */
export function greyOf(rgba, n, out = new Float32Array(n)) {
  for (let p = 0, j = 0; p < n; p++, j += 4) out[p] = (0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) / 255;
  return out;
}

/**
 * 和參考畫面有多像（0..1）：只看遮罩裡、不在任何人外框裡的像素；先扣掉兩張圖在這些像素上的平均亮度（轉播的曝光會小幅變動），
 * 再算差異小於 tol 的比例，乘上兩者的相關係數（夾在 0..1）：特寫畫面裡大片同色的地方也可能「差不多亮」，
 * 但不會剛好在球場線的位置有亮線。boxes：要排除的外框（縮小畫面座標 [x,y,w,h]）。
 */
export function viewScore(grey, ref, mask, vw, vh, boxes = [], { tol = 0.1 } = {}) {
  const ex = new Uint8Array(vw * vh);
  for (const [x, y, w, h] of boxes) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y)), x1 = Math.min(vw, Math.ceil(x + w)), y1 = Math.min(vh, Math.ceil(y + h));
    for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) ex[v * vw + u] = 1;
  }
  let n = 0, sg = 0, sr = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && !ex[i]) { n++; sg += grey[i]; sr += ref[i]; }
  if (n < 20) return 0;
  const mg = sg / n, mr = sr / n;
  let ok = 0, cgr = 0, cgg = 0, crr = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && !ex[i]) {
    const a = grey[i] - mg, b = ref[i] - mr;
    if (Math.abs(a - b) < tol) ok++;
    cgr += a * b; cgg += a * a; crr += b * b;
  }
  const corr = cgg > 1e-9 && crr > 1e-9 ? cgr / Math.sqrt(cgg * crr) : 0;
  return Math.round(Math.max(0, Math.min(1, (ok / n) * Math.max(0, corr))) * 1000) / 1000;
}

/** 姿勢的裁切範圍（原始像素）：外框中心、邊長＝長邊 × 1.5 的正方形。 */
export function cropOf(box) {
  const [x, y, w, h] = box;
  const side = Math.max(w, h) * CROP_SCALE;
  return { x: x + w / 2 - side / 2, y: y + h / 2 - side / 2, side };
}

/** 腳點：兩腳踝（27、28）中點（只看得到一隻就用那一隻）；沒有就用外框底邊中點。 */
export function footOf(box, lm) {
  if (lm) {
    const a = lm[27], b = lm[28];
    const va = a && a[2] >= 0.3, vb = b && b[2] >= 0.3;
    if (va && vb) return [r1((a[0] + b[0]) / 2), r1((a[1] + b[1]) / 2)];
    if (va) return [r1(a[0]), r1(a[1])];
    if (vb) return [r1(b[0]), r1(b[1])];
  }
  return [r1(box[0] + box[2] / 2), r1(box[1] + box[3])];
}

/**
 * 由姿勢關鍵點推外框（追蹤的那幾格用）：看得到的點的外接框，往上補頭頂（框高 10%）、左右各補 15%、往下補 4%。
 * 看得到的點太少（< 8）回傳 null。
 */
export function boxFromLandmarks(lm) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const p of lm) {
    if (!(p[2] >= 0.3)) continue;
    n++;
    if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
  }
  if (n < 8 || !(x1 > x0) || !(y1 > y0)) return null;
  const w = x1 - x0, hh = y1 - y0;
  return [r1(x0 - 0.15 * w), r1(y0 - 0.1 * hh), r1(w * 1.3), r1(hh * 1.14)];
}

const iouArr = (a, b) => {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[0] + a[2], b[0] + b[2]), y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (a[2] * a[3] + b[2] * b[3] - i + 1e-9);
};
export { iouArr as boxIou };

/**
 * 姿勢是不是這個外框裡的那個人：裁切範圍裡常有別人（雙打的搭檔、網前的對手），姿勢模型會挑最明顯的那位。
 * 關鍵點推出的外框要和這個外框重疊（IoU ≥ 0.35），髖部中點要在外框的左右範圍內。
 */
export function poseFitsBox(lm, box) {
  const b = boxFromLandmarks(lm);
  if (!b || iouArr(b, box) < 0.35) return false;
  const hx = (lm[23][0] + lm[24][0]) / 2;
  return hx >= box[0] && hx <= box[0] + box[2];
}

/**
 * 挑候選：腳點換到地面後在球場外 2 m 以內才留；場內（或線外 0.5 m 內）的排前面，其次依分數；最多 6 個。
 * persons：[{ box, score, foot, … }]。回傳 [{ …, ground:[x,y], out }]。
 */
export function selectCandidates(persons, cam, { max = MAX_CANDIDATES, keep = OUTSIDE_KEEP } = {}) {
  const out = [];
  for (const p of persons) {
    const g = imageToGround(cam, p.foot[0], p.foot[1], 0);
    if (!g) continue;
    const d = outsideDist(g[0], g[1]);
    if (d > keep) continue;
    out.push({ ...p, ground: g, out: d });
  }
  out.sort((a, b) => (a.out > 0.5) - (b.out > 0.5) || b.score - a.score);
  return out.slice(0, max);
}

/** 單聲道化並切出 [t0, t1)。channels：Float32Array[]。 */
export function monoSlice(channels, rate, t0, t1) {
  const a = Math.max(0, Math.floor(t0 * rate)), b = Math.min(channels[0].length, Math.ceil(t1 * rate));
  const out = new Float32Array(Math.max(0, b - a));
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[a + i] / channels.length;
  return out;
}

/** 有沒有聲音（不是整段靜音）：均方根 > 1e-4。 */
export function hasSignal(samples) {
  let s = 0; const n = samples.length; if (!n) return false;
  const step = Math.max(1, Math.floor(n / 200000));
  let m = 0;
  for (let i = 0; i < n; i += step) { s += samples[i] * samples[i]; m++; }
  return Math.sqrt(s / m) > 1e-4;
}

// ---------------------------------------------------------------- 瀏覽器端

/** 參考畫面（校正那一格）：縮小灰階＋遮罩。canvas：原始解析度的畫面。 */
export function makeViewRef(canvas, cam) {
  const W = canvas.width, H = canvas.height;
  const vw = Math.min(VIEW_W, W), vh = Math.max(2, Math.round(H * vw / W));
  const c = document.createElement('canvas'); c.width = vw; c.height = vh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, vw, vh);
  const grey = greyOf(g.getImageData(0, 0, vw, vh).data, vw * vh);
  return { vw, vh, grey, mask: viewMask(cam, vw, vh) };
}

/**
 * 解碼影片檔的聲音，只留 [t0, t1) 這一段、單聲道、22.05 kHz。
 * 回傳 { ok:true, samples, sampleRate, t0 } 或 { ok:false, reason:'decode'|'silent'|'unsupported'|'long' }。
 * 整個檔案先讀成 ArrayBuffer 交給瀏覽器解碼（decodeAudioData 只吃整個檔案）；用低取樣率的 OfflineAudioContext 解，
 * 解出來就是 22.05 kHz（瀏覽器負責重新取樣），比原本 48 kHz 省一半以上的記憶體。
 */
export async function decodeSegmentAudio(file, t0, t1, { signal, duration = null } = {}) {
  const AC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!AC || !file) return { ok: false, reason: 'unsupported' };
  // 瀏覽器只能整支檔案一起解碼：影片很長（或檔案很大）時，整支的聲音解出來會吃掉太多記憶體（20 分鐘約 200 MB，1 小時約 600 MB），寧可不用聲音
  if ((Number.isFinite(duration) && duration > AUDIO_MAX_VIDEO_SEC) || file.size > AUDIO_MAX_FILE_BYTES) return { ok: false, reason: 'long' };
  let buf;
  try { buf = await file.arrayBuffer(); } catch { return { ok: false, reason: 'decode' }; }
  if (signal?.aborted) throw abortErr();
  let audio;
  try {
    const ctx = new AC(1, Math.max(1, Math.round(AUDIO_RATE)), AUDIO_RATE);
    audio = await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p?.then) p.then(res, rej); });
  } catch { return { ok: false, reason: 'decode' }; }
  buf = null;
  if (!audio || !audio.length) return { ok: false, reason: 'decode' };
  const chans = [];
  for (let c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c));
  const samples = monoSlice(chans, audio.sampleRate, t0, t1);
  if (!hasSignal(samples)) return { ok: false, reason: 'silent' };
  return { ok: true, samples, sampleRate: audio.sampleRate, t0 };
}

/**
 * 逐格觀測。video：已載入的 <video>（frames.js 的 loadVideo）。
 * opts：
 *   cam        校正好的相機（要有 P、R、C、f、width、height）
 *   ref        makeViewRef(校正畫面, cam) 的結果；沒有就不算 view（一律 1）
 *   t0, t1     片段（秒）
 *   fps        每秒幾格（預設 12.5）
 *   players    場上人數（雙打 4、單打 2）：決定每格最多做幾個人的姿勢（人數＋1）
 *   detEvery   偵測器每幾格跑一次（預設 2；1＝每格都跑）
 *   detModel   'lite2'（預設）｜'lite0'；poseModel 'full'（預設）｜'lite'
 *   tiling     偵測的分塊（預設依範圍大小決定）
 *   onProgress({ fraction, elapsedSec, etaSec, frames, t, message })；signal：AbortSignal（停止時保留已分析的部分）
 *   engines    測試用：{ detector, pose } 直接用現成的引擎
 * 回傳 { frames, fps, width, height, aborted, meta: { segment, roi, timing, counts, … } }。
 */
export async function observeBadminton(video, opts = {}) {
  const { cam, ref = null, onProgress, signal, players = 4, detEvery = 2 } = opts;
  const fps = opts.fps ?? DEFAULT_FPS;
  const W = video.videoWidth, H = video.videoHeight;
  if (!W || !H) throw new Error('讀不到影片的畫面大小。');
  if (!cam) throw new Error('還沒有校正球場。');
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  const t0 = Math.max(0, opts.t0 ?? 0), t1 = Math.min(dur || Infinity, opts.t1 ?? dur);
  if (!(t1 > t0)) throw new Error('分析片段的起點必須早於終點。');
  if (signal?.aborted) throw abortErr();
  if (cam.width && Math.abs(cam.width - W) > 1) throw new Error('校正用的畫面大小和影片不同，請重新校正。');
  const tAll = performance.now();
  const status = (message) => onProgress?.({ fraction: 0, elapsedSec: 0, etaSec: null, frames: 0, message });

  const roi = opts.roi || courtRoi(cam, W, H);
  let detector = opts.engines?.detector, pose = opts.engines?.pose, own = false;
  const tLoad = performance.now();
  if (!detector || !pose) {
    own = true;
    const soft = softwareGL();
    const { createPersonDetector } = await import('./volleyball-detect.js');
    const { createPoseEngine } = await import('./pose-engine.js');
    detector = await createPersonDetector({ model: opts.detModel || 'lite2', delegate: soft ? 'CPU' : 'GPU', onStatus: status, withHist: true });
    if (signal?.aborted) { detector.close(); throw abortErr(); }
    status('載入姿勢模型…');
    try { pose = await createPoseEngine({ model: opts.poseModel || 'full', delegate: soft ? 'CPU' : 'GPU', mode: 'IMAGE' }); }
    catch (e) { detector.close(); throw e; }
  }
  const loadMs = performance.now() - tLoad;
  const tiling = opts.tiling || chooseTiling(roi, { inputSize: detector.info?.inputSize || 448 });

  const full = document.createElement('canvas'); full.width = W; full.height = H;
  const fctx = full.getContext('2d', { willReadFrequently: true });
  const crop = document.createElement('canvas'); crop.width = POSE_CROP; crop.height = POSE_CROP;
  const cctx = crop.getContext('2d');
  const vw = ref?.vw || Math.min(VIEW_W, W), vh = ref?.vh || Math.max(2, Math.round(H * vw / W));
  const small = document.createElement('canvas'); small.width = vw; small.height = vh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  const grey = new Float32Array(vw * vh);
  const kv = vw / W;

    const tm = { draw: 0, view: 0, det: 0, pose: 0, hist: 0 };
  const cnt = { frames: 0, lowView: 0, detFrames: 0, trackFrames: 0, detCalls: 0, poseCalls: 0, posesFound: 0, poseRejected: 0, carried: 0, persons: 0 };
  const frames = [];
  let prev = null;         // 上一格的 persons（追蹤與 view 排除用）
  let sinceDet = 0;

  function runPose(box) {
    const c = cropOf(box);
    const k = POSE_CROP / c.side;
    cctx.fillStyle = '#000'; cctx.fillRect(0, 0, POSE_CROP, POSE_CROP);
    const sx0 = Math.max(0, c.x), sy0 = Math.max(0, c.y), sx1 = Math.min(W, c.x + c.side), sy1 = Math.min(H, c.y + c.side);
    if (!(sx1 > sx0 && sy1 > sy0)) return null;
    cctx.drawImage(full, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - c.x) * k, (sy0 - c.y) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
    const ta = performance.now();
    let r = null;
    try { r = pose.detect(crop, 0); } catch { r = null; }
    tm.pose += performance.now() - ta; cnt.poseCalls++;
    if (!r) return null;
    cnt.posesFound++;
    return r.lm.map(q => [r1(c.x + q.x * c.side), r1(c.y + q.y * c.side), Math.round((q.v ?? 0) * 100) / 100]);
  }
  function histOf(box) {
    const ta = performance.now();
    const reg = torsoRegion({ x: box[0], y: box[1], w: box[2], h: box[3] }, W, H);
    const hs = reg ? torsoHist(fctx.getImageData(reg.x, reg.y, reg.w, reg.h).data, reg.w, reg.h) : null;
    tm.hist += performance.now() - ta;
    return hs;
  }

  const tFrames = performance.now();
  let lastFrac = 0, aborted = false, frameStats = null;
  // 剩餘時間：主鏡頭的格（要偵測）和切走的格（略過）花的時間差很多，分開量每一格的牆鐘時間（含等下一格），
  // 前 10% 只回報 null（介面用事前的估計），之後依「目前主鏡頭的比例」估剩下的格，數字不會因為先遇到特寫或回合而大跳。
  const wall = { main: 0, nMain: 0, low: 0, nLow: 0, last: performance.now() };
  const progress = (frac) => {
    lastFrac = Math.max(lastFrac, Math.min(1, frac));
    const el = (performance.now() - tFrames) / 1000;
    onProgress?.({ fraction: lastFrac, elapsedSec: el, etaSec: etaOf(lastFrac), frames: frames.length, t: frames.at(-1)?.t, mainShare: frames.length ? wall.nMain / frames.length : null });
  };
  function etaOf(frac) {
    if (frac < 0.1 || !frames.length) return null;
    const n = wall.nMain + wall.nLow, share = wall.nMain / Math.max(1, n);
    const perMain = wall.nMain ? wall.main / wall.nMain : (wall.low / Math.max(1, wall.nLow)) * 6;
    const perLow = wall.nLow ? wall.low / wall.nLow : 90;
    const left = Math.max(0, (t1 - t0) * fps * (1 - frac));
    return left * (share * perMain + (1 - share) * perLow) / 1000;
  }
  const tickWall = (isMain) => { const now = performance.now(), d = now - wall.last; wall.last = now; if (isMain) { wall.main += d; wall.nMain++; } else { wall.low += d; wall.nLow++; } };
  try {
    frameStats = await forEachFrame(video, { fps, start: t0, end: t1, signal, onProgress: (f) => progress(f) }, async (fr) => {
      // 第一件事：同步把畫面畫下來（順序播放模式靠這點保證畫面和時間是同一格）
      let ta = performance.now();
      fctx.drawImage(video, 0, 0, W, H);
      sctx.drawImage(full, 0, 0, vw, vh);
      tm.draw += performance.now() - ta;
      cnt.frames++;
      ta = performance.now();
      let view = 1;
      if (ref) {
        greyOf(sctx.getImageData(0, 0, vw, vh).data, vw * vh, grey);
        const ex = (prev || []).map(p => [p.box[0] * kv, p.box[1] * kv, p.box[2] * kv, p.box[3] * kv]);
        view = viewScore(grey, ref.grey, ref.mask, vw, vh, ex);
      }
      tm.view += performance.now() - ta;
      const t = Math.round(fr.t * 1000) / 1000;
      if (view < VIEW_MIN) {
        cnt.lowView++; prev = null; sinceDet = 0;
        frames.push({ t, view, persons: [] });
        tickWall(false);
        return;
      }
      if (signal?.aborted) throw abortErr();
      let persons;
      const track = detEvery > 1 && prev && prev.length && sinceDet < detEvery - 1;
      if (!track) {
        ta = performance.now();
        const boxes = detector.detect(full, { roi, tiling });
        tm.det += performance.now() - ta; cnt.detCalls++; cnt.detFrames++;
        sinceDet = 0;
        const raw = boxes.filter(b => b.h >= 16).map(b => {
          const box = [b.x, b.y, b.w, b.h];
          return { box, score: b.score, foot: footOf(box, null), lm: null, hist: b.hist || null };
        });
        persons = selectCandidates(raw, cam);
        // 姿勢：場內（含線外 0.5 m）的人最多做「人數＋1」個；場外的人（裁判、司線）只在還不夠人數時才做
        let posed = 0;
        for (const p of persons) {
          if (posed >= (p.out <= 0.5 ? players + 1 : players)) continue;
          const lm = runPose(p.box);
          if (lm && poseFitsBox(lm, p.box)) { p.lm = lm; p.foot = footOf(p.box, lm); posed++; }
          else if (lm) cnt.poseRejected++;
        }
      } else {
        // 追蹤：在上一格每個人的位置裁切、只跑姿勢，由關鍵點推出新的外框。
        // 姿勢找不到（或跳到別人身上）的人沿用上一格的位置、這一格沒有姿勢（只沿用一格，下一格偵測器會重新找）。
        cnt.trackFrames++; sinceDet++;
        persons = [];
        const carry = (q) => { if (!q.carried) { persons.push({ ...q, score: Math.round(q.score * 0.9 * 1000) / 1000, lm: null, carried: true }); cnt.carried++; } };
        for (const q of prev) {
          if (!q.lm) { carry(q); continue; }
          const lm = runPose(q.box);
          const box = lm && boxFromLandmarks(lm);
          // 姿勢跳到別人身上：新外框和上一格差太多，或和已經追到的人重疊
          if (!box || iouArr(box, q.box) < 0.3 || persons.some(o => iouArr(o.box, box) > 0.5)) { if (lm) cnt.poseRejected++; carry(q); continue; }
          persons.push({ box, score: Math.round(q.score * 0.95 * 1000) / 1000, foot: footOf(box, lm), lm, hist: histOf(box) });
        }
        persons = selectCandidates(persons, cam);
      }
      const out = persons.map(p => ({ box: p.box.map(r1), score: p.score, foot: p.foot, lm: p.lm || null, hist: p.hist || null }));
      cnt.persons += out.length;
      frames.push({ t, view, persons: out });
      tickWall(true);
      prev = persons.map(p => ({ box: p.box, score: p.score, foot: p.foot, lm: p.lm || null, hist: p.hist || null, carried: !!p.carried }));
    });
  } catch (e) {
    if (e?.name !== 'AbortError') { if (own) { try { detector.close(); pose.close(); } catch { /* 已關閉 */ } } throw e; }
    aborted = true;
  }
  if (own) { try { detector.close(); } catch { /* 已關閉 */ } try { pose.close(); } catch { /* 已關閉 */ } }
  const totalMs = performance.now() - tAll, procMs = performance.now() - tFrames;
  const segDone = frames.length ? Math.min(t1, frames.at(-1).t + 1 / fps) - t0 : 0;
  const per = (ms) => Math.round(ms / Math.max(1e-6, segDone));
  return {
    frames, fps, width: W, height: H, aborted,
    meta: {
      segment: { t0, t1, done: Math.round(segDone * 100) / 100 },
      roi, tiling: tiling.mode, detEvery, players,
      detector: detector.info ? { model: detector.info.model, delegate: detector.info.delegate, note: detector.info.note } : null,
      pose: { model: pose.model, delegate: pose.delegate },
      frameStats, counts: cnt,
      timing: {
        totalMs: Math.round(totalMs), loadMs: Math.round(loadMs), processMs: Math.round(procMs),
        drawMs: Math.round(tm.draw), viewMs: Math.round(tm.view), detMs: Math.round(tm.det), poseMs: Math.round(tm.pose), histMs: Math.round(tm.hist),
        // 每 1 秒影片要花幾毫秒（不含載入模型）：總的、偵測、姿勢
        msPerVideoSec: per(procMs), detMsPerVideoSec: per(tm.det), poseMsPerVideoSec: per(tm.pose),
        detMsPerCall: r1(tm.det / Math.max(1, cnt.detCalls)), poseMsPerCall: r1(tm.pose / Math.max(1, cnt.poseCalls)),
      },
    },
  };
}
