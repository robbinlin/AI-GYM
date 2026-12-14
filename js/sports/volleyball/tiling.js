// 球員偵測的分塊與合併（純函式，Node 可測）。
// 球員在畫面裡很小，整張丟進偵測器會縮到 320／448 px 而漏人；所以只取球場範圍（ROI），切成有重疊的幾塊分別偵測。
// 所有框都是 { x, y, w, h, score }，原始畫面像素、左上角為原點。

export const TILE_OVERLAP = 0.2;   // 相鄰兩塊重疊 20%：被切到的人至少在其中一塊是完整的
export const LETTERBOX_FILL = 114; // 補邊的灰色（評估時用的值）

export function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (a.w * a.h + b.w * b.h - i + 1e-9);
}
/** 交集占較小那個框的比例：小框幾乎整個在大框裡面時接近 1。 */
export function interOverMin(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (Math.min(a.w * a.h, b.w * b.h) + 1e-9);
}
export function nms(boxes, thr = 0.5) {
  const s = [...boxes].sort((a, b) => b.score - a.score), keep = [];
  for (const b of s) if (!keep.some(k => iou(k, b) > thr)) keep.push(b);
  return keep;
}

/**
 * 合併各塊的偵測結果：NMS 0.5，再丟掉大半落在分數更高的框裡面的框
 * （人被塊的邊界切到時，一塊給半身框、另一塊給全身框，兩者 IoU 不高，NMS 去不掉）。
 * 框有 tile（塊的編號）時，「被包含就丟掉」只用在不同塊的兩個框之間：同一塊裡一個框在另一個框裡面，
 * 是偵測器自己分開的兩個人（後排的人被前排的人擋住一部分），不能丟。沒有 tile 的框一律比較。
 */
export function mergeTiles(boxes) {
  const k = nms(boxes, 0.5), out = [];
  const sameTile = (a, b) => a.tile != null && b.tile != null && a.tile === b.tile;
  for (const b of k) if (!out.some(o => !sameTile(o, b) && interOverMin(o, b) > 0.75)) out.push(b);
  return out;
}

/**
 * 決定 ROI 要切成幾塊（只左右切，一列）。
 * - ROI 小（長邊不到模型輸入邊長的 1.3 倍）或接近正方形（寬高比 < 1.5）：1 塊，切了也不會放大多少。
 * - 一般的寬 ROI：2 塊（評估過的設定）。
 * - 非常寬（寬高比 > 3.6）：3 塊，每塊仍接近正方形。最多 3 塊，時間和塊數成正比。
 * roi：[x, y, w, h]。回傳 { cols, rows, mode }。
 */
export function chooseTiling(roi, { inputSize = 448 } = {}) {
  const [, , w, h] = roi;
  const aspect = w / Math.max(1, h);
  let cols;
  if (Math.max(w, h) < inputSize * 1.3 || aspect < 1.5) cols = 1;
  else if (aspect <= 3.6) cols = 2;
  else cols = 3;
  return { cols, rows: 1, mode: `${cols}x1` };
}

/**
 * 把 ROI 切成 cols × rows 塊，相鄰塊重疊 overlap。tiling：{ cols, rows } 或 'CxR' 字串或 'full'。
 * 回傳整數像素的塊 [{ x, y, w, h }]，全部落在 ROI 內、聯集蓋滿 ROI。
 */
export function makeTiles(W, H, roi, tiling, overlap = TILE_OVERLAP) {
  if (tiling === 'full') return [{ x: 0, y: 0, w: W, h: H }];
  const [rx, ry, rw, rh] = roi;
  const [C, R] = typeof tiling === 'string' ? tiling.split('x').map(Number) : [tiling.cols, tiling.rows ?? 1];
  if (C === 1 && R === 1) return [{ x: Math.round(rx), y: Math.round(ry), w: Math.round(rw), h: Math.round(rh) }];
  const tw = rw / (C - (C - 1) * overlap), th = rh / (R - (R - 1) * overlap);
  const t = [];
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    const x = Math.round(rx + c * tw * (1 - overlap)), y = Math.round(ry + r * th * (1 - overlap));
    // 最後一塊對齊 ROI 的右／下緣，避免四捨五入少掉一兩個像素
    const x1 = c === C - 1 ? Math.round(rx + rw) : Math.round(rx + c * tw * (1 - overlap) + tw);
    const y1 = r === R - 1 ? Math.round(ry + rh) : Math.round(ry + r * th * (1 - overlap) + th);
    t.push({ x, y, w: x1 - x, h: y1 - y });
  }
  return t;
}

/**
 * 補邊成正方形：ObjectDetector 會把非正方形的輸入直接拉伸成模型的正方形輸入，人會變胖變矮，所以先補邊。
 * 塊放在正方形的左上角，邊長 side（預設 = 塊的長邊，不縮放）。回傳 { side, scale, ox, oy }：
 * 正方形畫布上的點 (px, py) 對應原畫面 (tile.x + (px - ox) / scale, tile.y + (py - oy) / scale)。
 */
export function letterbox(tile, side = Math.max(tile.w, tile.h)) {
  const scale = side / Math.max(tile.w, tile.h);
  return { side, scale, ox: 0, oy: 0 };
}
/** 正方形畫布上的框 → 原畫面像素。 */
export function fromLetterbox(box, tile, lb) {
  return { ...box, x: tile.x + (box.x - lb.ox) / lb.scale, y: tile.y + (box.y - lb.oy) / lb.scale, w: box.w / lb.scale, h: box.h / lb.scale };
}
/** 原畫面像素的框 → 正方形畫布（測試用的反函式）。 */
export function toLetterbox(box, tile, lb) {
  return { ...box, x: (box.x - tile.x) * lb.scale + lb.ox, y: (box.y - tile.y) * lb.scale + lb.oy, w: box.w * lb.scale, h: box.h * lb.scale };
}
/** 偵測器在補出來的灰邊上給的框（中心不在塊的實際內容裡）不要。 */
export function insideTileContent(box, tile, lb) {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return cx >= lb.ox && cy >= lb.oy && cx <= lb.ox + tile.w * lb.scale && cy <= lb.oy + tile.h * lb.scale;
}

/**
 * 一個人比塊的重疊區還大時，兩塊都只看到他的一部分（左半／右半或上半／下半），合併後變成兩個半身框。
 * 找出這種成對的框並換成聯集：兩個框都要貼著某個「內部」塊邊界（tol 像素內）、在另一個軸向大幅重疊、
 * 在切開的方向上重疊或幾乎相接。最後再跑一次 mergeTiles。
 */
export function fuseTileSplits(boxes, tiles, roi, tol = 4) {
  const [rx, ry, rw, rh] = roi;
  const hEdges = [], vEdges = [];
  for (const t of tiles) {
    if (t.y > ry + 1) hEdges.push(t.y);
    if (t.y + t.h < ry + rh - 1) hEdges.push(t.y + t.h);
    if (t.x > rx + 1) vEdges.push(t.x);
    if (t.x + t.w < rx + rw - 1) vEdges.push(t.x + t.w);
  }
  const nearH = b => hEdges.some(e => Math.abs(b.y - e) <= tol || Math.abs(b.y + b.h - e) <= tol);
  const nearV = b => vEdges.some(e => Math.abs(b.x - e) <= tol || Math.abs(b.x + b.w - e) <= tol);
  const ov1 = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const bs = boxes.map(b => ({ ...b }));
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      const xo = ov1(a.x, a.x + a.w, b.x, b.x + b.w) / Math.min(a.w, b.w);
      const yo = ov1(a.y, a.y + a.h, b.y, b.y + b.h) / Math.min(a.h, b.h);
      const vertSplit = nearH(a) && nearH(b) && xo > 0.6 && (b.y <= a.y + a.h + 0.1 * a.h && a.y <= b.y + b.h + 0.1 * b.h) && yo < 0.8;
      const horSplit = nearV(a) && nearV(b) && yo > 0.6 && (b.x <= a.x + a.w + 0.1 * a.w && a.x <= b.x + b.w + 0.1 * b.w) && xo < 0.8;
      if (vertSplit || horSplit) {
        const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
        bs[i] = { ...a, x: x0, y: y0, w: x1 - x0, h: y1 - y0, score: Math.max(a.score, b.score), tile: undefined };
        bs.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return mergeTiles(bs);
}

/**
 * 球場在畫面上的多邊形（校正後投影出來的場地，或使用者點的角）→ 偵測用的 ROI [x, y, w, h]。
 * margin：外擴比例（相對於多邊形外接框的高度）；往上多擴一倍，因為人站在場上時身體在腳點的上方。
 * 結果夾在畫面內並取整數。
 */
export function roiFromPolygon(points, width, height, margin = 0.15) {
  if (!points || !points.length) return [0, 0, width, height];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    const u = Array.isArray(p) ? p[0] : p.u ?? p.x, v = Array.isArray(p) ? p[1] : p.v ?? p.y;
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
  }
  if (!Number.isFinite(x0)) return [0, 0, width, height];
  const m = margin * Math.max(1, y1 - y0), mx = margin * Math.max(1, x1 - x0) * 0.5;
  const ax = Math.max(0, Math.floor(x0 - mx)), ay = Math.max(0, Math.floor(y0 - 2 * m));
  const bx = Math.min(width, Math.ceil(x1 + mx)), by = Math.min(height, Math.ceil(y1 + m));
  if (bx <= ax || by <= ay) return [0, 0, width, height];
  return [ax, ay, bx - ax, by - ay];
}
