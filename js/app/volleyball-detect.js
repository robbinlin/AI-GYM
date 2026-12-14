// 排球的球員偵測：MediaPipe ObjectDetector（EfficientDet-Lite2／Lite0），只取「人」。
// 只偵測球場範圍（ROI），切成有重疊的幾塊，每塊補邊成正方形再偵測（ObjectDetector 會把非正方形輸入拉伸），
// 最後合併去重。wasm 與模型都放在專案自己的 vendor/ 底下，不連外。
// MediaPipe 的模組在建立偵測器時才載入，所以這個檔案在 Node 也能 import（測 torsoHist 用）。
import { makeTiles, chooseTiling, letterbox, fromLetterbox, insideTileContent, mergeTiles, fuseTileSplits, nms, LETTERBOX_FILL } from '../sports/volleyball/tiling.js';

const BASE = new URL('../../vendor/', import.meta.url).href;
export const DETECT_MODELS = {
  lite2: { file: 'models/efficientdet_lite2.tflite', inputSize: 448, label: '標準' },
  lite0: { file: 'models/efficientdet_lite0.tflite', inputSize: 320, label: '快速' },
};
export const PERSON_MIN_SCORE = 0.3; // 評估：0.3 時 Lite2 兩塊的召回率 0.95；0.5 掉到 0.80

let fileset = null;

/**
 * 建立偵測器。先試 GPU，失敗改用 CPU（和 pose-engine.js 相同的作法），實際用的記在 info.delegate。
 * 回傳 { detect(source, { roi, tiling }) → persons[], info, close() }。
 * source：canvas 或 video（原始解析度）；roi：[x,y,w,h]（原始畫面像素，預設整個畫面）；
 * tiling：{ cols, rows } 或 'CxR'，預設由 chooseTiling(roi) 決定。
 */
export async function createPersonDetector({ model = 'lite2', delegate = 'GPU', onStatus, withHist = true } = {}) {
  const spec = DETECT_MODELS[model];
  if (!spec) throw new Error(`沒有這個偵測模型：${model}`);
  onStatus?.('載入球員偵測模型…');
  const { FilesetResolver, ObjectDetector } = await import('../../vendor/mediapipe/vision_bundle.mjs');
  fileset = fileset ?? await FilesetResolver.forVisionTasks(BASE + 'mediapipe/wasm');
  const make = (dg) => ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: BASE + spec.file, delegate: dg },
    runningMode: 'IMAGE', scoreThreshold: PERSON_MIN_SCORE, maxResults: 100, categoryAllowlist: ['person'],
  });
  let det, used = delegate, note = '';
  // 沒有真的 GPU 時瀏覽器會用軟體模擬的 GL（SwiftShader、llvmpipe），GPU 模式反而比 CPU 慢約 3 倍（實測 2.2 秒 vs 0.69 秒／格）
  if (delegate === 'GPU' && softwareGL()) { used = 'CPU'; note = '軟體模擬的 GL，改用 CPU'; }
  const t0 = performance.now();
  try { det = await make(used); }
  catch (e) {
    if (used === 'CPU') throw e;
    used = 'CPU'; note = 'GPU 載入失敗，改用 CPU';
    det = await make('CPU');
  }
  const info = { model, delegate: used, requested: delegate, note, inputSize: spec.inputSize, loadMs: Math.round(performance.now() - t0), calls: 0, tiles: 0 };
  const tileCv = document.createElement('canvas');
  const tctx = tileCv.getContext('2d', { willReadFrequently: withHist });
  const histCv = document.createElement('canvas');
  const hctx = histCv.getContext('2d', { willReadFrequently: true });
  return {
    info,
    detect(source, { roi, tiling } = {}) {
      const W = source.videoWidth || source.width, H = source.videoHeight || source.height;
      const r = roi || [0, 0, W, H];
      const tl = tiling || chooseTiling(r, { inputSize: spec.inputSize });
      const tiles = makeTiles(W, H, r, tl);
      const all = [];
      for (let ti = 0; ti < tiles.length; ti++) {
        const t = tiles[ti], lb = letterbox(t);
        if (tileCv.width !== lb.side || tileCv.height !== lb.side) { tileCv.width = lb.side; tileCv.height = lb.side; }
        tctx.fillStyle = `rgb(${LETTERBOX_FILL},${LETTERBOX_FILL},${LETTERBOX_FILL})`;
        tctx.fillRect(0, 0, lb.side, lb.side);
        tctx.drawImage(source, t.x, t.y, t.w, t.h, lb.ox, lb.oy, t.w * lb.scale, t.h * lb.scale);
        const res = det.detect(tileCv);
        info.tiles++;
        for (const d of res.detections || []) {
          const c = d.categories?.[0];
          if (!c || c.score < PERSON_MIN_SCORE) continue;
          const b = { x: d.boundingBox.originX, y: d.boundingBox.originY, w: d.boundingBox.width, h: d.boundingBox.height, score: c.score };
          if (!insideTileContent(b, t, lb)) continue;
          all.push({ ...fromLetterbox(b, t, lb), tile: ti });
        }
      }
      info.calls++;
      let boxes = tiles.length > 1 ? fuseTileSplits(mergeTiles(all), tiles, r) : nms(all, 0.5);
      boxes = boxes.map(b => ({ x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.w.toFixed(1), h: +b.h.toFixed(1), score: +b.score.toFixed(3) }));
      if (withHist) for (const b of boxes) {
        const reg = torsoRegion(b, W, H); if (!reg) continue;
        if (histCv.width < reg.w || histCv.height < reg.h) { histCv.width = Math.max(histCv.width, reg.w); histCv.height = Math.max(histCv.height, reg.h); }
        hctx.drawImage(source, reg.x, reg.y, reg.w, reg.h, 0, 0, reg.w, reg.h);
        const h = torsoHist(hctx.getImageData(0, 0, reg.w, reg.h).data, reg.w, reg.h);
        if (h) b.hist = h;
      }
      return boxes;
    },
    close() { try { det.close(); } catch { /* 已關閉 */ } },
  };
}

/** 瀏覽器的 WebGL 是不是軟體模擬的（讀不到就當成不是）。 */
export function softwareGL() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software/i.test(name);
  } catch { return false; }
}

/** 軀幹區域：框寬中間 50%、框高 20–55%（避開頭和腿，球衣的顏色最穩定）。超出畫面的部分裁掉。 */
export function torsoRegion(b, W, H) {
  const x0 = Math.max(0, Math.round(b.x + 0.25 * b.w)), x1 = Math.min(W, Math.round(b.x + 0.75 * b.w));
  const y0 = Math.max(0, Math.round(b.y + 0.2 * b.h)), y1 = Math.min(H, Math.round(b.y + 0.55 * b.h));
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * 球衣顏色直方圖（給追蹤器在遮擋後重新接回用，tracker.js 用 Bhattacharyya 係數比較，長度不限、會自己正規化）。
 * 固定 24 格：8 個色相區間 × 3 個「飽和度×亮度」等級（s·v < 0.15 低：白、灰、黑、暗處；< 0.4 中；其餘高）。
 * 低等級的色相不可靠，但仍照色相分格，白和黑主要靠等級區分。總和正規化為 1（小數 4 位）。
 * rgba：區域的 RGBA 像素（純函式，Node 可測）。
 */
export function torsoHist(rgba, w, h) {
  const bins = new Float64Array(24);
  let n = 0;
  for (let i = 0; i < w * h * 4; i += 4) {
    const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const s = mx > 0 ? d / mx : 0, v = mx;
    let hue = 0;
    if (d > 1e-6) {
      if (mx === r) hue = ((g - b) / d + 6) % 6; else if (mx === g) hue = (b - r) / d + 2; else hue = (r - g) / d + 4;
    }
    const hb = Math.min(7, Math.floor(hue / 6 * 8));
    const sv = s * v, lvl = sv < 0.15 ? 0 : sv < 0.4 ? 1 : 2;
    bins[lvl * 8 + hb]++; n++;
  }
  if (!n) return null;
  return Array.from(bins, x => +(x / n).toFixed(4));
}
