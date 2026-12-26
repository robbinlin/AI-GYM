// 場地型運動的球場模型與校正（共用；由 js/sports/badminton/auto/court.js 複製並把球場尺寸與地標表改成參數，見 docs/PLATFORM.md「D.0 實作紀錄」）。
// 純函式，不碰 DOM。座標：原點在球場中心地面，x 橫向、y 縱向、z 向上，公尺。近端（靠鏡頭）的半場是 y < 0。
//
// 球場規格 spec（各運動自己寫，羽球的見測試 tests/unit/shared-court-auto.test.mjs 的 BADMINTON_SPEC）：
//   { id, halfW, halfLen, netHeight（網柱頂的高度：校正用）, landmarks: [{ id, name, p:[x,y,z], kind:'ground'|'net' }],
//     lines: [{ kind, a:[x,y,z], b:[x,y,z] }]（疊圖用的線段）, clickOrder?, relabelings?, relabelNames?, mistakeHint?, roi? }
// 地標 id 的慣例沿用羽球：結尾的 N／F＝近端／遠端半場，最後的 +／−＝x 的正負側；照這個慣例取名就能用預設的換標（mirrorX、mirrorY、rotate180）。
import { calibrate, calibrateAspect, project, imageToGround, POOR_RMS_PX } from '../../volleyball/calib.js';

/** 球場的對稱換標（點標反時 calibrate 會自己試）。 */
const swapSign = (id) => id.replace(/[+-]$/, (m) => (m === '+' ? '-' : '+'));
const swapEnd = (id) => id.replace(/([NF])([+-]?)$/, (_, e, s) => (e === 'N' ? 'F' : 'N') + s);
export const DEFAULT_RELABELINGS = {
  mirrorX: swapSign,
  mirrorY: (id) => (id.startsWith('post') ? id : swapEnd(id)),
  rotate180: (id) => swapSign(id.startsWith('post') ? id : swapEnd(id)),
};
export const DEFAULT_RELABEL_NAME = { mirrorX: '左右對調（x 正負對調）', mirrorY: '近端與遠端對調', rotate180: '旋轉 180°（左右與近遠都對調）' };

/** 檢查並補齊球場規格。 */
export function courtSpec(spec) {
  if (!spec || !(spec.halfW > 0) || !(spec.halfLen > 0) || !Array.isArray(spec.landmarks) || !spec.landmarks.length) throw new Error('球場規格要有 halfW、halfLen、landmarks');
  return {
    netHeight: 0, lines: [], relabelings: DEFAULT_RELABELINGS, relabelNames: DEFAULT_RELABEL_NAME,
    roi: { side: 1.5, back: 2, top: 2.2 }, mistakeHint: '最常見的原因是某幾個點放錯位置（照示意圖的位置點）。',
    clickOrder: spec.landmarks.map(l => l.id), ...spec,
  };
}
export const landmarkOf = (spec, id) => spec.landmarks.find(l => l.id === id) || null;
/** 依換標名稱改點的 id。 */
export function relabelPoints(points, name, spec) {
  const fn = (spec?.relabelings || DEFAULT_RELABELINGS)[name];
  return points.map(p => ({ ...p, id: fn ? fn(p.id) : p.id }));
}
const calibOpts = (S, opts) => ({ ...opts, landmarks: S.landmarks, relabelings: S.relabelings, relabelNames: S.relabelNames, netHeight: S.netHeight });

/**
 * 校正：排球模組的 calibrate（DLT＋LM 精修），換成這個球場的地標表。points：[{ id, u, v }]；opts：{ width, height, clickSigma }。
 * 球場旋轉 180° 是對稱的：算出的鏡頭在 y > 0 時再轉 180°，讓「近端＝y < 0」永遠成立（和羽球相同）。
 */
export function calibrateCourt(points, spec, opts = {}) {
  const S = courtSpec(spec);
  const o = calibOpts(S, opts);
  const cam = calibrate(points, o);
  if (cam.ok && cam.C[1] > 0) {
    const COMPOSE = { undefined: 'rotate180', rotate180: undefined, mirrorX: 'mirrorY', mirrorY: 'mirrorX' };
    const name = COMPOSE[cam.relabeled];
    const pts = name ? relabelPoints(points, name, S) : points;
    const again = calibrate(pts, o);
    if (again.ok && again.C[1] < 0) {
      if (name) { again.relabeled = name; again.warnings = [`地標的標記可能反了，已自動改用「${S.relabelNames[name]}」的對應`]; }
      return again;
    }
  }
  return cam;
}
/** 像素橫向倍數未知時（有網柱頂點才估得出來）。 */
export function calibrateCourtAspect(points, spec, opts = {}) {
  const S = courtSpec(spec);
  return calibrateAspect(points, calibOpts(S, opts));
}
export const countGround = (points, spec) => points.filter(p => landmarkOf(spec, p.id)?.kind === 'ground').length;

/**
 * 校正並用白話判定能不能用。回傳 { cam|null, level:'none'|'bad'|'poor'|'ok'|'good', title, lines[], relabeled?, fixedPoints? }。
 * 門檻沿用排球的比例（POOR_RMS_PX，依影像寬度等比例）。文字和羽球相同，只有「最常見的原因」換成 spec.mistakeHint。
 */
export function assessCalibration(points, spec, { width = 1280, height = 720 } = {}) {
  const S = courtSpec(spec);
  const nG = countGround(points, S);
  if (nG < 4) return { cam: null, level: 'none', title: `還需要 ${4 - nG} 個地面點`, lines: ['至少要 4 個地面點（不能三點在同一條線上）才能算出相機。點越多越準。'] };
  const cam = calibrateCourt(points, S, { width, height });
  const scale = width / 1280;
  const out = { cam: cam.ok ? cam : null, level: 'good', title: '', lines: [] };
  if (cam.ok && cam.relabeled) {
    out.relabeled = cam.relabeled; out.fixedPoints = relabelPoints(points, cam.relabeled, S);
    out.lines.push(`點的標記可能反了，已經自動改成「${S.relabelNames[cam.relabeled]}」。請確認示意圖上的點和畫面對得上。`);
  }
  const problems = [];
  if (!cam.ok) problems.push(cam.reason === 'degenerate' ? '這些點幾乎在同一條線上，算不出相機。請補上不在同一條線上的點。' : cam.reason === 'camera_below_floor' ? '算出來的鏡頭在地板下方，請檢查點的位置。' : '算不出相機。');
  else {
    if (!(cam.C[2] > 0.3)) problems.push(`算出來的鏡頭高度是 ${cam.C[2].toFixed(1)} m，這不可能。`);
    if (Math.abs(cam.C[0]) < S.halfW && Math.abs(cam.C[1]) < S.halfLen) problems.push('算出來的鏡頭在球場裡面，不太可能。');
    if (cam.rmsPx > 15 * scale) problems.push(`點和球場模型平均差了 ${cam.rmsPx.toFixed(1)} px，太大了。`);
  }
  if (problems.length) return { cam: null, level: 'bad', title: '這個校正不能用', lines: [...problems, S.mistakeHint] };
  const rel = cam.rmsPx / scale;
  if (cam.quality === 'poor' || rel > POOR_RMS_PX) { out.level = 'poor'; out.title = '對得不太準'; }
  else if (rel > 3) { out.level = 'ok'; out.title = '可以用'; }
  else { out.level = 'good'; out.title = '對得很準'; }
  out.lines.push(`點和球場模型平均差 ${cam.rmsPx.toFixed(1)} px（${nG} 個地面點${cam.nNet ? `、${cam.nNet} 個網柱頂點` : ''}）。`);
  if (nG < 6) out.lines.push('點比較少，鏡頭的視角是推估的。多點幾個地面點會更準。');
  return out;
}

// ---------- 座標換算（和羽球相同） ----------
export function groundToImage(cam, x, y, z = 0) { return project(cam, [x, y, z]); }
export function imageToGroundXY(cam, u, v, z = 0) {
  const g = imageToGround(cam, u, v, z);
  return g ? { x: g[0], y: g[1] } : null;
}
/** 球場座標（近端 y < 0）↔ 比賽座標（我方 y < 0）。nearTeam＝'Opp' 時旋轉 180°；自己是自己的反函數。 */
export function toMatchFrame(p, nearTeam = 'Us') { return nearTeam === 'Opp' ? { x: -p.x, y: -p.y } : { x: p.x, y: p.y }; }
export const fromMatchFrame = toMatchFrame;
export const teamOfY = (y, nearTeam = 'Us') => ((y < 0) === (nearTeam === 'Us') ? 'Us' : 'Opp');
/** 地面位置是否在球場外框外 margin 公尺以內。 */
export const nearCourt = (x, y, spec, margin = 2) => Math.abs(x) <= spec.halfW + margin && Math.abs(y) <= spec.halfLen + margin;

/** 場線投影成影像上的線段（疊圖用）：[{ kind, a:[u,v], b:[u,v] }]；跨到鏡頭後方的線段截到鏡頭前方再投影。 */
export function projectCourtLines(cam, spec, steps = 1) {
  const out = [];
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  for (const l of spec.lines || []) {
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

/** 偵測範圍：球場投影外框，左右加 side、底線外加 back、往上 top（預設 spec.roi）。回傳影像上的 { x, y, w, h }（截在畫面內）。 */
export function detectionRoi(cam, spec, o = {}) {
  const S = courtSpec(spec);
  const { width = cam.width || 1280, height = cam.height || 720, side = S.roi.side, back = S.roi.back, top = S.roi.top } = o;
  const xs = [], ys = [];
  for (const x of [-S.halfW - side, S.halfW + side]) for (const y of [-S.halfLen - back, S.halfLen + back]) for (const z of [0, top]) {
    const q = project(cam, [x, y, z]);
    if (q) { xs.push(q[0]); ys.push(q[1]); }
  }
  if (!xs.length) return { x: 0, y: 0, w: width, h: height };
  const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(width, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(height, Math.max(...ys));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
