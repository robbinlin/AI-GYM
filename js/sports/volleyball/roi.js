// 由球場校正算出觀測層要用的兩個設定（純函式，Node 可測）：
//   roiFromCalibration：球員偵測的範圍（只偵測這一塊，切塊才放得大）
//   ballRadiusRangeFromCalibration：球在畫面上可能的半徑範圍（像素），給三格差分的大小過濾
// cam：calib.js 的 calibrate() 或 makeCamera() 的結果（要有 P、C、f）。
import { project } from './calib.js';
import { HALF_LEN, HALF_WID, NET_HEIGHT, ANTENNA_ABOVE, BALL_R } from './court.js';

export const FREE_ZONE = 3;        // 場外的自由區（m）：救球、發球都在這裡
export const PERSON_HEIGHT = 2.2;  // 人站在地面點上時頭頂的高度（m），舉手、起跳不算（框底在腳）
export const POST_OUT = 1.0;       // 網柱在邊線外約 0.5–1 m
export const BALL_MAX_Z = 8;       // 球的最高高度（m）：高球、發球的拋球都在這以下

/** 地面上 [x0,x1]×[y0,y1] 的格點（間距 step），含邊界。 */
function grid(x0, x1, y0, y1, step) {
  const pts = [], nx = Math.max(1, Math.ceil((x1 - x0) / step)), ny = Math.max(1, Math.ceil((y1 - y0) / step));
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) pts.push([x0 + (x1 - x0) * i / nx, y0 + (y1 - y0) * j / ny]);
  return pts;
}

/**
 * 球員偵測的 ROI [x, y, w, h]（像素）＝ 下列 3D 點投影後的外接框，外擴 margin（畫面短邊的比例），夾在畫面內：
 *   - 場地加四周 3 m 自由區的地面（每 0.5 m 一點）
 *   - 同一批地面點往上 2.2 m（人的頭頂）
 *   - 兩根網柱（邊線外 1 m，地面到網頂）與兩根標誌桿頂端
 * 在相機後方的點投影不出來：代表那一側超出畫面，往該方向延伸到畫面邊緣
 * （端線機位常見：相機就架在端線後方的自由區裡，近端的自由區在畫面下緣以外）。
 * opts：{ width, height, margin = 0.02, netHeight }。
 */
export function roiFromCalibration(cam, { width, height, margin = 0.02, netHeight } = {}) {
  width = width ?? cam.width; height = height ?? cam.height;
  const nh = netHeight ?? cam.netHeight ?? NET_HEIGHT.men;
  const X = [];
  for (const [x, y] of grid(-HALF_LEN - FREE_ZONE, HALF_LEN + FREE_ZONE, -HALF_WID - FREE_ZONE, HALF_WID + FREE_ZONE, 0.5)) X.push([x, y, 0], [x, y, PERSON_HEIGHT]);
  for (const s of [-1, 1]) {
    X.push([0, s * (HALF_WID + POST_OUT), 0], [0, s * (HALF_WID + POST_OUT), nh], [0, s * HALF_WID, nh + ANTENNA_ABOVE]);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = 0;
  for (const p of X) {
    const uv = project(cam, p);
    if (!uv) { behind++; continue; }
    // 很遠的投影（點在相機旁邊、幾乎平行於成像面）只表示「超出畫面」，先夾住避免數值爆掉
    const u = Math.max(-1e6, Math.min(1e6, uv[0])), v = Math.max(-1e6, Math.min(1e6, uv[1]));
    if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
  }
  if (!Number.isFinite(x0)) return [0, 0, width, height];
  if (behind) y1 = Math.max(y1, height);   // 相機後方的地面在畫面下緣以外
  const m = margin * Math.min(width, height);
  const ax = Math.max(0, Math.floor(x0 - m)), ay = Math.max(0, Math.floor(y0 - m));
  const bx = Math.min(width, Math.ceil(x1 + m)), by = Math.min(height, Math.ceil(y1 + m));
  if (bx <= ax || by <= ay) return [0, 0, width, height];
  return [ax, ay, bx - ax, by - ay];
}

/**
 * 球（半徑 0.105 m）在畫面上的半徑範圍 [最小, 最大]（像素）：在場地範圍內、高度從球半徑到 8 m 的點裡，
 * 離相機最遠的給最小值、最近的給最大值（針孔近似：r ≈ f·R / 距離）。只取投影落在畫面內的點，
 * 畫面外的球看不到，不必涵蓋。
 */
export function ballRadiusRangeFromCalibration(cam, { width, height } = {}) {
  width = width ?? cam.width; height = height ?? cam.height;
  let dMin = Infinity, dMax = 0;
  for (const [x, y] of grid(-HALF_LEN, HALF_LEN, -HALF_WID, HALF_WID, 0.5)) for (const z of [BALL_R, 1, 2, 3, 4, 6, BALL_MAX_Z]) {
    const uv = project(cam, [x, y, z]);
    if (!uv || uv[0] < 0 || uv[0] > width || uv[1] < 0 || uv[1] > height) continue;
    const d = Math.hypot(x - cam.C[0], y - cam.C[1], z - cam.C[2]);
    if (d < dMin) dMin = d; if (d > dMax) dMax = d;
  }
  if (!(dMax > 0)) return null;
  return [+((cam.fr || cam.f) * BALL_R / dMax).toFixed(2), +((cam.fr || cam.f) * BALL_R / dMin).toFixed(2)];
}
