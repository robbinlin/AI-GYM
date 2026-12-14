// 校正介面用的純函式（不碰 DOM）：示意圖上的地標位置與點選順序、校正結果的白話判定、左右對調、
// 由校正推出球員偵測範圍（roi）與球的像素半徑範圍、把球場模型投影成影像上的線段。
import { landmarks, courtLines, HALF_LEN, HALF_WID, BALL_R, NET_HEIGHT } from './court.js';
import { calibrate, project } from './calib.js';

/**
 * 示意圖的擺法。示意圖的「下方」永遠是靠近鏡頭的一側，左右和畫面上的左右一致（從鏡頭看過去）。
 * endline：鏡頭在 A 隊端線後方 → 圖的下方是 A 隊半場，圖的右邊是 y < 0。
 * side：鏡頭在 y < 0 的邊線外 → 圖的下方是這條邊線，A 隊在左邊。
 * 兩種擺法都是旋轉（不是鏡射），所以照圖上的位置點，左右不會反。
 */
export const DIAGRAM_LAYOUTS = {
  endline: { name: '鏡頭在端線後方', near: '圖的下方是靠近鏡頭的半場（A 隊）', toDiagram: (x, y) => [-y, x], span: [2 * HALF_WID, 2 * HALF_LEN] },
  side: { name: '鏡頭在邊線外側', near: '圖的下方是靠近鏡頭的邊線，A 隊在左半邊', toDiagram: (x, y) => [x, y], span: [2 * HALF_LEN, 2 * HALF_WID] },
};

/** 每種擺法建議的點選順序：先點近處、清楚的地面點，再點遠處，最後是網頂。 */
export const CLICK_ORDER = {
  endline: ['cornerA+', 'cornerA-', 'attackA+', 'attackA-', 'center+', 'center-', 'attackB+', 'attackB-', 'cornerB+', 'cornerB-', 'net+', 'net-'],
  side: ['cornerA-', 'center-', 'cornerB-', 'attackA-', 'attackB-', 'cornerA+', 'center+', 'cornerB+', 'attackA+', 'attackB+', 'net-', 'net+'],
};

/** 地標在示意圖上的位置（以公尺為單位、原點在圖中心、往右 dx、往上 dy）。網頂點畫在中線端點旁邊。 */
export function diagramPoints(layout = 'endline', netHeight = NET_HEIGHT.men) {
  const L = DIAGRAM_LAYOUTS[layout] || DIAGRAM_LAYOUTS.endline;
  return landmarks(netHeight).map(l => {
    const [dx, dy] = L.toDiagram(l.p[0], l.p[1]);
    return { id: l.id, kind: l.kind, dx, dy, p: l.p };
  });
}

/** 下一個要點的地標：照建議順序，第一個還沒放的。全部放完回傳 null。 */
export function nextLandmark(points, layout = 'endline', skip = []) {
  const have = new Set(points.map(p => p.id));
  for (const id of CLICK_ORDER[layout] || CLICK_ORDER.endline) if (!have.has(id) && !skip.includes(id)) return id;
  return null;
}

/** 把 ± 對調（左右鏡射）。 */
export function swapSides(points) {
  const sw = (id) => (id.endsWith('+') ? id.slice(0, -1) + '-' : id.endsWith('-') ? id.slice(0, -1) + '+' : id);
  return points.map(p => ({ ...p, id: sw(p.id) }));
}

export const countGround = (points) => points.filter(p => !p.id.startsWith('net')).length;

/**
 * 校正並判定結果能不能用（白話）。回傳 { cam|null, level: 'none'|'bad'|'poor'|'ok'|'good', title, lines[], mirrored? }。
 * - bad：算不出來、相機在地板下、相機在球場裡、焦距不合理 → 不能用。
 * - mirrored：左右對調後明顯比較好（相機回到地板上、或誤差小很多）→ 建議按「左右對調」。
 */
export function assessCalibration(points, { width, height, netHeight = NET_HEIGHT.men } = {}) {
  const nG = countGround(points);
  if (nG < 4) return { cam: null, level: 'none', title: `還需要 ${4 - nG} 個地面點`, lines: ['至少要 4 個地面點（不能三點在同一條線上）才能算出相機。點越多越準。'] };
  const cam = calibrate(points, { width, height, netHeight });
  const scale = width / 1280;
  const out = { cam: cam.ok ? cam : null, level: 'good', title: '', lines: [] };
  const problems = [];
  if (!cam.ok) problems.push(cam.reason === 'degenerate' ? '這些點幾乎在同一條線上，算不出相機。請補上不在同一條線上的點（例如對面的角）。' : '算不出相機。');
  else {
    if (!(cam.C[2] > 0.3)) problems.push(`算出來的鏡頭在地板${cam.C[2] < 0 ? '下方' : '高度'}（${cam.C[2].toFixed(1)} m），這不可能。`);
    if (Math.abs(cam.C[0]) < HALF_LEN - 0.5 && Math.abs(cam.C[1]) < HALF_WID - 0.5) problems.push('算出來的鏡頭在球場裡面，不太可能。');
    const hfov = 2 * Math.atan(width / 2 / cam.f) * 180 / Math.PI;
    if (!(hfov > 15 && hfov < 125)) problems.push(`算出來的視角是 ${hfov.toFixed(0)}°，不合理。`);
    if (cam.rmsPx > 15 * scale) problems.push(`點和球場模型差了平均 ${cam.rmsPx.toFixed(1)} px，太大了。`);
  }
  // 對調後是否明顯較好
  const alt = calibrate(swapSides(points), { width, height, netHeight });
  const plausible = (c) => c && c.ok && c.C[2] > 0.3;
  const better = plausible(alt) && (!plausible(cam) || alt.rmsPx < 0.5 * cam.rmsPx - 0.5 * scale);
  if (better) out.mirrored = { rmsPx: alt.rmsPx };
  if (problems.length) {
    out.level = 'bad';
    out.title = '這個校正不能用';
    out.lines = problems;
    out.lines.push(better ? `把左右對調後誤差是 ${alt.rmsPx.toFixed(1)} px，看起來是點的左右放反了：按「左右對調」試試。` : '最常見的原因是左右放反了（照示意圖的位置點，不要照名稱），或把進攻線和中線點錯。');
    return out;
  }
  const rel = cam.rmsPx / scale;
  if (cam.quality === 'poor' || rel > 6) {
    out.level = 'poor';
    out.title = '對得不太準';
  } else if (rel > 3) {
    out.level = 'ok';
    out.title = '可以用';
  } else {
    out.level = 'good';
    out.title = '對得很準';
  }
  out.lines.push(`點和球場模型平均差 ${cam.rmsPx.toFixed(1)} px（${nG} 個地面點${cam.nNet ? `、${cam.nNet} 個網頂點` : ''}）。`);
  if (out.level === 'poor') out.lines.push('可能是某個點點錯，或是超廣角（0.5×）鏡頭造成的變形。看疊上去的線哪裡沒對齊，把附近的點拖到正確位置。');
  if (better) out.lines.push(`把左右對調後誤差是 ${alt.rmsPx.toFixed(1)} px，比現在小很多，可能是左右放反了。`);
  if (cam.focalFallback && nG < 6) out.lines.push('點比較少，鏡頭的視角是推估的。多點幾個地面點會更準。');
  if (!cam.nNet) out.lines.push('還沒有點網頂（標誌桿與網子上緣的交點）。補上後球的高度會比較準。');
  return out;
}

/** 校正好的相機在球場的哪一側：回傳 { team（較近的半場）, side（'endline'|'side'|'corner'）, text }。 */
export function cameraSide(cam) {
  const [x, y] = cam.C;
  const team = x < 0 ? 'A' : 'B';
  const ax = Math.abs(x) - HALF_LEN, ay = Math.abs(y) - HALF_WID;
  const side = ax > 0 && ay > 0 ? 'corner' : ax > ay ? 'endline' : 'side';
  const where = side === 'endline' ? `${team} 隊端線後方` : side === 'side' ? `邊線外側（偏 ${team} 隊）` : `${team} 隊那一側的角落`;
  return { team, side, text: `鏡頭在${where}，離地 ${cam.C[2].toFixed(1)} m；靠近鏡頭的是 ${team} 隊半場。` };
}

/** 3D 線段裁到相機前方（深度 > near）後投影。回傳 [[u,v],[u,v]] 或 null。 */
export function projectSegment(cam, a, b, near = 0.05) {
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  let da = depth(a), db = depth(b);
  if (da < near && db < near) return null;
  if (da < near || db < near) {
    const s = (near - da) / (db - da);
    const m = [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])];
    if (da < near) { a = m; da = near; } else { b = m; db = near; }
  }
  const pa = project(cam, a), pb = project(cam, b);
  return pa && pb ? [pa, pb] : null;
}

/** 整個球場模型（場線、進攻線、網頂、網底、標誌桿）投影到影像：[{ kind, a:[u,v], b:[u,v] }]。 */
export function projectCourt(cam, netHeight = NET_HEIGHT.men) {
  const out = [];
  for (const s of courtLines(netHeight)) {
    const q = projectSegment(cam, s.a, s.b);
    if (q) out.push({ kind: s.kind, a: q[0], b: q[1] });
  }
  // 網柱（球網兩端外 1 m，柱高到網頂）
  for (const y of [-HALF_WID - 1, HALF_WID + 1]) {
    const q = projectSegment(cam, [0, y, 0], [0, y, netHeight]);
    if (q) out.push({ kind: 'post', a: q[0], b: q[1] });
  }
  return out;
}

/**
 * 球員偵測範圍：球場外擴 margin 公尺的地面、加上人高（頭頂 2.4 m）與標誌桿頂，投影後的外接框，再外擴 4% 寬。
 * 有點在相機後方（看不到整個範圍）時回傳整個畫面。回傳 [x, y, w, h]（整數像素）。
 */
export function playAreaRoi(cam, { width, height, netHeight = NET_HEIGHT.men, margin = 1.5, head = 2.4 } = {}) {
  const L = HALF_LEN + margin, W = HALF_WID + margin;
  const pts = [];
  for (const x of [-L, 0, L]) for (const y of [-W, W]) for (const z of [0, head]) pts.push([x, y, z]);
  pts.push([0, -HALF_WID, netHeight + 0.8], [0, HALF_WID, netHeight + 0.8]);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const X of pts) {
    const q = project(cam, X);
    if (!q) return [0, 0, width, height];
    u0 = Math.min(u0, q[0]); v0 = Math.min(v0, q[1]); u1 = Math.max(u1, q[0]); v1 = Math.max(v1, q[1]);
  }
  const pad = 0.04 * width;
  const x0 = Math.max(0, Math.floor(u0 - pad)), y0 = Math.max(0, Math.floor(v0 - pad));
  const x1 = Math.min(width, Math.ceil(u1 + pad)), y1 = Math.min(height, Math.ceil(v1 + pad));
  if (!(x1 - x0 > 32 && y1 - y0 > 32)) return [0, 0, width, height];
  return [x0, y0, x1 - x0, y1 - y0];
}

/**
 * 球在影像上的半徑範圍（px）：球場（外擴 margin）在 0–4 m 高度內，離相機最遠與最近處的球半徑，
 * 再各放寬（遠處 ×0.6、近處 ×1.6，涵蓋動態模糊與偵測誤差）。回傳 { min, max, near, far }。
 */
export function ballRadiusRange(cam, { margin = 1.5 } = {}) {
  const L = HALF_LEN + margin, W = HALF_WID + margin;
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  let dmin = Infinity, dmax = 0;
  for (const x of [-L, -L / 2, 0, L / 2, L]) for (const y of [-W, 0, W]) for (const z of [0, 4]) {
    const d = depth([x, y, z]);
    if (d > 0.5) { dmin = Math.min(dmin, d); dmax = Math.max(dmax, d); }
  }
  if (!Number.isFinite(dmin)) return null;
  const near = cam.f * BALL_R / dmin, far = cam.f * BALL_R / dmax;
  return { min: Math.round(far * 0.6 * 10) / 10, max: Math.round(near * 1.6 * 10) / 10, near, far };
}

/** 還沒放的地標各自在畫面裡嗎（有相機時）：[{ id, inImage, useful, why }]。 */
export function remainingLandmarks(points, cam, { width, height, netHeight = NET_HEIGHT.men } = {}) {
  const have = new Set(points.map(p => p.id));
  return landmarks(netHeight).filter(l => !have.has(l.id)).map(l => {
    if (!cam) return { id: l.id, inImage: null, useful: true, why: l.kind === 'net' ? '網頂點：讓球的高度更準' : '地面點' };
    const q = project(cam, l.p);
    const inImage = !!q && q[0] >= 0 && q[0] <= width && q[1] >= 0 && q[1] <= height;
    return { id: l.id, inImage, useful: inImage, why: !inImage ? '不在畫面裡，可以略過' : l.kind === 'net' ? '在畫面裡：補上可讓球的高度更準' : '在畫面裡：補上會更準' };
  });
}
