// 自動分析用的羽球場模型與校正（規格 11.3）。純函式，不碰 DOM。
// 座標沿用 6.5（replay.js）：原點在球場中心地面，x 橫向、y 縱向、z 向上，公尺。
// 校正時的「球場座標」以影片為準：近端（靠鏡頭）的半場是 y < 0；哪一隊在近端由使用者選（nearTeam）。
// 比賽紀錄與 3D 重播用的「比賽座標」則固定我方在 y < 0。nearTeam＝'Opp' 時兩者差一個 180° 旋轉（toMatchFrame）。
import { COURT, zoneAtPoint } from '../replay.js';
import { calibrate, calibrateAspect, project, imageToGround, POOR_RMS_PX } from '../../volleyball/calib.js';
import { landmarks as vbLandmarks } from '../../volleyball/court.js';

/** 球場尺寸（全部由 replay.js 的 COURT 推出來，不另寫數字）。 */
export const HALF_LEN = COURT.halfLength;                       // 底線 y = ±6.70
export const HALF_W = COURT.widthDoubles / 2;                   // 雙打邊線 x = ±3.05
export const HALF_W_SINGLES = COURT.widthSingles / 2;           // 單打邊線 x = ±2.59
export const SHORT_Y = COURT.shortServiceLine;                  // 前發球線 y = ±1.98
export const LONG_Y = COURT.halfLength - COURT.doublesLongServiceFromBack;   // 雙打後發球線 y = ±5.94
export const NET_POST = COURT.netPost;                          // 網柱頂 1.55
export const NET_DEPTH = 0.76;                                  // 網子上下的寬度（畫線用）

/**
 * 地標（11.3）。id 的 N／F＝近端／遠端半場（y < 0／y > 0），結尾的 +／− 是 x 的正負側。
 * kind：'ground'（地面）或 'net'（空中的網柱頂）。diagram：畫在示意圖上的位置（從鏡頭看過去，x 向右、近端在下）。
 */
export function landmarks() {
  const W = HALF_W, L = HALF_LEN, S = SHORT_Y, G = LONG_Y;
  const mk = (id, name, p, kind = 'ground') => ({ id, name, p, kind, diagram: [p[0], p[1]] });
  return [
    mk('cornerN-', '近端底線角（x− 側）', [-W, -L, 0]), mk('cornerN+', '近端底線角（x+ 側）', [W, -L, 0]),
    mk('cornerF-', '遠端底線角（x− 側）', [-W, L, 0]), mk('cornerF+', '遠端底線角（x+ 側）', [W, L, 0]),
    mk('shortN-', '近端前發球線與邊線交點（x− 側）', [-W, -S, 0]), mk('shortN+', '近端前發球線與邊線交點（x+ 側）', [W, -S, 0]),
    mk('shortF-', '遠端前發球線與邊線交點（x− 側）', [-W, S, 0]), mk('shortF+', '遠端前發球線與邊線交點（x+ 側）', [W, S, 0]),
    mk('longN-', '近端雙打後發球線與邊線交點（x− 側）', [-W, -G, 0]), mk('longN+', '近端雙打後發球線與邊線交點（x+ 側）', [W, -G, 0]),
    mk('longF-', '遠端雙打後發球線與邊線交點（x− 側）', [-W, G, 0]), mk('longF+', '遠端雙打後發球線與邊線交點（x+ 側）', [W, G, 0]),
    mk('centerShortN', '近端中線與前發球線交點', [0, -S, 0]), mk('centerShortF', '遠端中線與前發球線交點', [0, S, 0]),
    mk('centerBackN', '近端中線與底線交點', [0, -L, 0]), mk('centerBackF', '遠端中線與底線交點', [0, L, 0]),
    mk('post-', '網柱底（x− 側）', [-W, 0, 0]), mk('post+', '網柱底（x+ 側）', [W, 0, 0]),
    mk('postTop-', '網柱頂（x− 側）', [-W, 0, NET_POST], 'net'), mk('postTop+', '網柱頂（x+ 側）', [W, 0, NET_POST], 'net'),
  ];
}
export const LANDMARK_IDS = landmarks().map(l => l.id);
export const landmarkById = (id) => landmarks().find(l => l.id === id) || null;

/** 建議的點選順序：近處清楚的地面點先，遠處其次，網柱頂最後。 */
export const CLICK_ORDER = ['cornerN-', 'cornerN+', 'shortN-', 'shortN+', 'centerShortN', 'centerBackN', 'post-', 'post+',
  'shortF-', 'shortF+', 'centerShortF', 'cornerF-', 'cornerF+', 'centerBackF', 'longN-', 'longN+', 'longF-', 'longF+', 'postTop-', 'postTop+'];

/** 球場的對稱換標（點標反時 calibrate 會自己試）：mirrorX＝x 正負對調、mirrorY＝近遠對調、rotate180＝兩者都換。 */
const swapSign = (id) => id.replace(/[+-]$/, (m) => (m === '+' ? '-' : '+'));
const swapEnd = (id) => id.replace(/([NF])([+-]?)$/, (_, e, s) => (e === 'N' ? 'F' : 'N') + s);
export const RELABELINGS = {
  mirrorX: swapSign,
  mirrorY: (id) => (id.startsWith('post') ? id : swapEnd(id)),
  rotate180: (id) => swapSign(id.startsWith('post') ? id : swapEnd(id)),
};
export const RELABEL_NAME = { mirrorX: '左右對調（x 正負對調）', mirrorY: '近端與遠端對調', rotate180: '旋轉 180°（左右與近遠都對調）' };
/** 依換標名稱改點的 id。 */
export function relabelPoints(points, name) {
  const fn = RELABELINGS[name];
  return points.map(p => ({ ...p, id: fn ? fn(p.id) : p.id }));
}

/**
 * 羽球校正：包排球模組的 calibrate（同一套 DLT＋LM 精修，必要時估像素橫向倍數），換成羽球的地標表。
 * points：[{ id, u, v }]；opts：{ width, height, clickSigma }。回傳和排球 calibrate 相同的相機物件（ok、P、C、rmsPx、quality…）。
 */
export function calibrateBadminton(points, opts = {}) {
  const o = { ...opts, landmarks: landmarks(), relabelings: RELABELINGS, relabelNames: RELABEL_NAME, netHeight: NET_POST };
  const cam = calibrate(points, o);
  // 球場旋轉 180° 是對稱的：換標後算出的鏡頭可能落在遠端底線後方。依定義近端（N）是靠鏡頭的半場，
  // 所以鏡頭在 y > 0 時再轉 180°，讓「近端＝y < 0」永遠成立。
  if (cam.ok && cam.C[1] > 0) {
    const COMPOSE = { undefined: 'rotate180', rotate180: undefined, mirrorX: 'mirrorY', mirrorY: 'mirrorX' };
    const name = COMPOSE[cam.relabeled];
    const pts = name ? relabelPoints(points, name) : points;
    const again = calibrate(pts, o);
    if (again.ok && again.C[1] < 0) {
      if (name) { again.relabeled = name; again.warnings = [`地標的標記可能反了，已自動改用「${RELABEL_NAME[name]}」的對應`]; }
      return again;
    }
  }
  return cam;
}
/** 像素橫向倍數未知時（有網柱頂點才估得出來）。 */
export function calibrateBadmintonAspect(points, opts = {}) {
  return calibrateAspect(points, { ...opts, landmarks: landmarks(), relabelings: RELABELINGS, relabelNames: RELABEL_NAME, netHeight: NET_POST });
}

export const countGround = (points) => points.filter(p => landmarkById(p.id)?.kind === 'ground').length;

/**
 * 校正並用白話判定能不能用（給校正畫面）。回傳 { cam|null, level:'none'|'bad'|'poor'|'ok'|'good', title, lines[], relabeled?, fixedPoints? }。
 * 門檻沿用排球的比例（POOR_RMS_PX，依影像寬度等比例）。
 */
export function assessBadmintonCalibration(points, { width = 1280, height = 720 } = {}) {
  const nG = countGround(points);
  if (nG < 4) return { cam: null, level: 'none', title: `還需要 ${4 - nG} 個地面點`, lines: ['至少要 4 個地面點（不能三點在同一條線上）才能算出相機。點越多越準。'] };
  const cam = calibrateBadminton(points, { width, height });
  const scale = width / 1280;
  const out = { cam: cam.ok ? cam : null, level: 'good', title: '', lines: [] };
  if (cam.ok && cam.relabeled) {
    out.relabeled = cam.relabeled; out.fixedPoints = relabelPoints(points, cam.relabeled);
    out.lines.push(`點的標記可能反了，已經自動改成「${RELABEL_NAME[cam.relabeled]}」。請確認示意圖上的點和畫面對得上。`);
  }
  const problems = [];
  if (!cam.ok) problems.push(cam.reason === 'degenerate' ? '這些點幾乎在同一條線上，算不出相機。請補上不在同一條線上的點。' : cam.reason === 'camera_below_floor' ? '算出來的鏡頭在地板下方，請檢查點的位置。' : '算不出相機。');
  else {
    if (!(cam.C[2] > 0.3)) problems.push(`算出來的鏡頭高度是 ${cam.C[2].toFixed(1)} m，這不可能。`);
    if (Math.abs(cam.C[0]) < HALF_W && Math.abs(cam.C[1]) < HALF_LEN) problems.push('算出來的鏡頭在球場裡面，不太可能。');
    if (cam.rmsPx > 15 * scale) problems.push(`點和球場模型平均差了 ${cam.rmsPx.toFixed(1)} px，太大了。`);
  }
  if (problems.length) {
    return { cam: null, level: 'bad', title: '這個校正不能用', lines: [...problems, '最常見的原因是某幾個點放錯位置（照示意圖的位置點），或把前發球線和後發球線點錯。'] };
  }
  const rel = cam.rmsPx / scale;
  if (cam.quality === 'poor' || rel > POOR_RMS_PX) { out.level = 'poor'; out.title = '對得不太準'; }
  else if (rel > 3) { out.level = 'ok'; out.title = '可以用'; }
  else { out.level = 'good'; out.title = '對得很準'; }
  out.lines.push(`點和球場模型平均差 ${cam.rmsPx.toFixed(1)} px（${nG} 個地面點${cam.nNet ? `、${cam.nNet} 個網柱頂點` : ''}）。`);
  if (nG < 6) out.lines.push('點比較少，鏡頭的視角是推估的。多點幾個地面點會更準。');
  return out;
}

// ---------- 座標換算 ----------
/** 球場座標 → 影像（z 預設 0）；在鏡頭後方回傳 null。 */
export function groundToImage(cam, x, y, z = 0) { return project(cam, [x, y, z]); }
/** 影像 → 地面（或高度 z 的水平面）上的 { x, y }；地平線以上回傳 null。 */
export function imageToGroundXY(cam, u, v, z = 0) {
  const g = imageToGround(cam, u, v, z);
  return g ? { x: g[0], y: g[1] } : null;
}
/** 球場座標（近端 y < 0）↔ 比賽座標（我方 y < 0）。nearTeam＝'Opp' 時旋轉 180°；這個換算自己是自己的反函數。 */
export function toMatchFrame(p, nearTeam = 'Us') {
  return nearTeam === 'Opp' ? { x: -p.x, y: -p.y } : { x: p.x, y: p.y };
}
export const fromMatchFrame = toMatchFrame;
/** 球場座標的位置屬於哪一隊的半場。 */
export const teamOfY = (y, nearTeam = 'Us') => ((y < 0) === (nearTeam === 'Us') ? 'Us' : 'Opp');

/** 比賽座標上的位置 → 那個半場主人視角的九宮格區域（replay.js 的 zoneAtPoint；和 zonePoint 互為反向）。 */
export const zoneAt = zoneAtPoint;
/** 比賽座標上的位置 → 排（0 前、1 中、2 後）；不在自己半場回傳 null。 */
export function rowAt(team, x, y, singles = false) {
  const z = zoneAt(team, x, y, singles);
  return z ? Math.floor((z - 1) / 3) : null;
}

/** 場線、球網、網柱的 3D 線段（球場座標）。kind：'line'（雙打外框與發球線）｜'singles'（單打邊線）｜'net'｜'post'。 */
export function courtLines() {
  const W = HALF_W, Ws = HALF_W_SINGLES, L = HALF_LEN, S = SHORT_Y, G = LONG_Y, H = NET_POST;
  const g = (x, y) => [x, y, 0];
  const seg = (kind, a, b) => ({ kind, a, b });
  return [
    seg('line', g(-W, -L), g(W, -L)), seg('line', g(-W, L), g(W, L)),
    seg('line', g(-W, -L), g(-W, L)), seg('line', g(W, -L), g(W, L)),
    seg('singles', g(-Ws, -L), g(-Ws, L)), seg('singles', g(Ws, -L), g(Ws, L)),
    seg('line', g(-W, -S), g(W, -S)), seg('line', g(-W, S), g(W, S)),
    seg('line', g(-W, -G), g(W, -G)), seg('line', g(-W, G), g(W, G)),
    seg('line', g(0, -S), g(0, -L)), seg('line', g(0, S), g(0, L)),
    seg('net', [-W, 0, H], [W, 0, H]), seg('net', [-W, 0, H - NET_DEPTH], [W, 0, H - NET_DEPTH]),
    seg('post', [-W, 0, 0], [-W, 0, H]), seg('post', [W, 0, 0], [W, 0, H]),
  ];
}

/**
 * 把場線投影成影像上的線段（疊圖用）：[{ kind, a:[u,v], b:[u,v] }]。線段跨到鏡頭後方時截到鏡頭前方再投影；
 * 切成 steps 段，鏡頭有畸變時看得出哪裡沒對齊（目前的相機模型沒有畸變，直線仍是直線）。
 */
export function projectCourtLines(cam, steps = 1) {
  const out = [];
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  for (const l of courtLines()) {
    for (let k = 0; k < steps; k++) {
      const p = (u) => l.a.map((v, i) => v + (l.b[i] - v) * u);
      let A = p(k / steps), B = p((k + 1) / steps);
      const da = depth(A), db = depth(B), eps = 0.05;
      if (da < eps && db < eps) continue;
      if (da < eps) { const u = (eps - da) / (db - da); A = A.map((v, i) => v + (B[i] - v) * u); }
      if (db < eps) { const u = (eps - db) / (da - db); B = B.map((v, i) => v + (A[i] - v) * u); }
      const a = project(cam, A), b = project(cam, B);
      if (a && b) out.push({ kind: l.kind, a, b });
    }
  }
  return out;
}

/** 偵測範圍（11.4）：球場投影外框，左右各加 1.5 m、底線外加 2 m、上方加 2.2 m 高。回傳影像上的 { x, y, w, h }（已截在畫面內）。 */
export function detectionRoi(cam, { width = cam.width || 1280, height = cam.height || 720, side = 1.5, back = 2, top = 2.2 } = {}) {
  const xs = [], ys = [];
  for (const x of [-HALF_W - side, HALF_W + side]) for (const y of [-HALF_LEN - back, HALF_LEN + back]) for (const z of [0, top]) {
    const q = project(cam, [x, y, z]);
    if (q) { xs.push(q[0]); ys.push(q[1]); }
  }
  if (!xs.length) return { x: 0, y: 0, w: width, h: height };
  const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(width, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(height, Math.max(...ys));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** 地面位置是否在球場（雙打外框）外 margin 公尺以內。 */
export const nearCourt = (x, y, margin = 2) => Math.abs(x) <= HALF_W + margin && Math.abs(y) <= HALF_LEN + margin;

// ---------- 排球校正的「像羽球場」判斷 ----------
/**
 * 排球地標 → 羽球地標的對應（兩種球場都是長方形、網在中間，取「同樣位置的那條線」）：
 *   排球的 A 隊半場（x < 0）對應羽球的近端（N），B 隊對應遠端（F）。排球座標 (x 沿長邊, y 沿寬邊) 轉 90° 成羽球座標
 *   (x 橫向, y 縱向)：x_羽 = −y_排、y_羽 = x_排（旋轉，不是鏡射，左右不會反）。所以排球的 y− 側＝羽球的 x+ 側。
 *   - 端線角 cornerA±／cornerB± → 底線角 cornerN∓／cornerF∓
 *   - 中線端點 center±（中線和邊線的交點，就在網子正下方）→ 網柱底 post∓
 *   - 進攻線端點 attackA±／attackB±（離網最近、和網平行的線）→ 前發球線與邊線交點 shortN∓／shortF∓
 *   - 網頂端點 net±（標誌桿與網子上緣）→ 網柱頂 postTop∓
 * 每一個排球地標都有羽球的對應點。
 */
export const VOLLEY_TO_BADMINTON = {
  'cornerA-': 'cornerN+', 'cornerA+': 'cornerN-', 'cornerB-': 'cornerF+', 'cornerB+': 'cornerF-',
  'center-': 'post+', 'center+': 'post-',
  'attackA-': 'shortN+', 'attackA+': 'shortN-', 'attackB-': 'shortF+', 'attackB+': 'shortF-',
  'net-': 'postTop+', 'net+': 'postTop-',
};

/**
 * 排球校正的點（排球地標 id）是不是其實是羽球場：用同一組點各算一次排球與羽球的校正，比較重投影誤差。
 * 只有羽球校正合理（品質好）、而且排球校正失敗或誤差大很多時，badmintonFits 才是 true。
 * 4 個地面點時兩種球場都能完全對上（單應矩陣有 8 個自由度），一定判斷不出來，回傳 false。
 * opts：{ width, height, netHeight（排球網高）, ratio（排球誤差至少是羽球的幾倍，預設 3）}。
 * 回傳 { badmintonFits, rmsVolley, rmsBadminton }（算不出來的那一邊是 Infinity）。
 */
export function volleyballLooksLikeBadminton(points, opts = {}) {
  const width = opts.width || 1280, height = opts.height || 720;
  const ratio = opts.ratio ?? 3;
  const vbIds = new Set(vbLandmarks().map(l => l.id));
  const vpts = points.filter(p => vbIds.has(p.id));
  const vb = calibrate(vpts, { width, height, ...(opts.netHeight ? { netHeight: opts.netHeight } : {}) });
  const bpts = vpts.filter(p => VOLLEY_TO_BADMINTON[p.id]).map(p => ({ ...p, id: VOLLEY_TO_BADMINTON[p.id] }));
  const bd = calibrateBadminton(bpts, { width, height });
  const rmsVolley = vb.ok ? vb.rmsPx : Infinity, rmsBadminton = bd.ok ? bd.rmsPx : Infinity;
  const nPts = vpts.length;
  const goodBd = bd.ok && bd.quality === 'good' && bd.C[2] > 0.3;
  const badminton = goodBd && nPts >= 5 && (!vb.ok || rmsVolley > ratio * Math.max(rmsBadminton, 0.5));
  return { badmintonFits: !!badminton, rmsVolley, rmsBadminton };
}
