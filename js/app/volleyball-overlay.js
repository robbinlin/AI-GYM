// 疊在影片上的分析結果：用校正出來的相機（同一個 project()）把場線、球員腳點與名稱、球與軌跡畫回原影片的像素座標。
// 畫布的解析度＝影片原始解析度，CSS 拉伸到和影片同樣大小，所以和影片逐像素對齊。
// 另外提供「模擬資料」的示意畫面：用模擬器的真實相機把真值的球員與球畫成色塊（示範沒有影片時代替影片）。
import { project } from '../sports/volleyball/calib.js';
import { projectCourt, projectSegment } from '../sports/volleyball/ui-calib.js';
import { indexAt } from '../sports/volleyball/ui-replay.js';
import { HALF_LEN, HALF_WID, BALL_R } from '../sports/volleyball/court.js';
import { TEAM_COLOR } from './volleyball-dom.js';

const RING_N = 20, FOOT_R = 0.35, TRAIL_SEC = 1.2;

/** 每次分析後算一次：場線與球軌跡的影像座標（播放時只查表）。 */
export function prepareOverlay(cam, replay, netHeight) {
  const n = replay.times.length, bu = new Float32Array(n).fill(NaN), bv = new Float32Array(n).fill(NaN), br = new Float32Array(n).fill(NaN);
  const b = replay.ball;
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  for (let i = 0; i < n; i++) {
    if (b.seg[i] < 0) continue;
    const X = [b.x[i], b.y[i], b.z[i]], q = project(cam, X);
    if (q) { bu[i] = q[0]; bv[i] = q[1]; br[i] = (cam.fr || cam.f) * BALL_R / depth(X); }
  }
  return { cam, lines: projectCourt(cam, netHeight), bu, bv, br };
}

/** 一個地面圓（腳點範圍）的投影多邊形。 */
function groundRing(cam, x, y, r) {
  const out = [];
  for (let k = 0; k < RING_N; k++) { const a = k / RING_N * Math.PI * 2, q = project(cam, [x + r * Math.cos(a), y + r * Math.sin(a), 0]); if (!q) return null; out.push(q); }
  return out;
}

/**
 * 畫一格。g：2D context（座標＝影片像素）。state：{ t, selected, showBall, tool, candidates（這一格的球候選點，可選）, ballPoints }。
 * 回傳這一格畫出的球員位置 [{ id, foot:[u,v], head:[u,v] }]（點選球員用）。
 */
export function drawOverlay(g, O, replay, state) {
  const { cam } = O, W = cam.width, H = cam.height, s = Math.max(W / 1280, (state.pxPerCss || 0) * 0.85);
  g.clearRect(0, 0, W, H);
  // 場線
  g.lineCap = 'round';
  for (const L of O.lines) {
    g.beginPath(); g.moveTo(L.a[0], L.a[1]); g.lineTo(L.b[0], L.b[1]);
    g.lineWidth = 4 * s; g.strokeStyle = 'rgba(5,9,13,0.45)'; g.stroke();
    g.lineWidth = (L.kind === 'net' ? 2.4 : 1.6) * s;
    g.strokeStyle = L.kind === 'net' ? 'rgba(255,200,87,0.95)' : L.kind === 'antenna' ? 'rgba(255,77,109,0.95)' : L.kind === 'post' ? 'rgba(220,232,238,0.8)' : 'rgba(95,227,240,0.85)';
    g.stroke();
  }
  const hits = [];
  if (!replay || !replay.times.length) return hits;
  const times = replay.times, i = indexAt(times, state.t), j = Math.min(times.length - 1, i + 1);
  const a = times[j] > times[i] ? Math.max(0, Math.min(1, (state.t - times[i]) / (times[j] - times[i]))) : 0;
  // 球員：腳下的圓、到頭頂的細線、名稱
  g.font = `600 ${Math.round(15 * s)}px "Noto Sans TC", system-ui, sans-serif`;
  g.textBaseline = 'bottom';
  const labelBoxes = [];
  const players = [];
  for (const p of replay.players) {
    let x = p.x[i], y = p.y[i];
    if (!Number.isFinite(x)) continue;
    if (Number.isFinite(p.x[j])) { x += (p.x[j] - x) * a; y += (p.y[j] - y) * a; }
    const foot = project(cam, [x, y, 0]), head = project(cam, [x, y, 1.85]);
    if (!foot || !head) continue;
    players.push({ p, x, y, foot, head });
  }
  players.sort((u, v) => v.foot[1] - u.foot[1]);   // 近的（畫面下方）先放標籤
  for (const { p, x, y, foot, head } of players) {
    const sel = p.id === state.selected, col = TEAM_COLOR[p.team] || '#DCE8EE';
    const ring = groundRing(cam, x, y, sel ? FOOT_R * 1.3 : FOOT_R);
    if (ring) {
      g.beginPath(); ring.forEach((q, k) => (k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.closePath();
      g.lineWidth = 5 * s; g.strokeStyle = 'rgba(5,9,13,0.55)'; g.stroke();
      g.lineWidth = (sel ? 3.2 : 2.2) * s; g.strokeStyle = sel ? '#FFFFFF' : col; g.stroke();
    }
    g.beginPath(); g.moveTo(foot[0], foot[1]); g.lineTo(head[0], head[1]);
    g.lineWidth = 1.2 * s; g.strokeStyle = sel ? '#FFFFFF' : col; g.globalAlpha = 0.6; g.stroke(); g.globalAlpha = 1;
    g.beginPath(); g.arc(foot[0], foot[1], 2.6 * s, 0, Math.PI * 2); g.fillStyle = col; g.fill();
    // 名稱（避開已放好的標籤）
    const text = p.label, tw = g.measureText(text).width + 10 * s, th = 20 * s;
    let lx = head[0] - tw / 2, ly = head[1] - 4 * s - th;
    for (let k = 0; k < 5; k++) { const c = labelBoxes.find(r => lx < r.x + r.w && lx + tw > r.x && ly < r.y + r.h && ly + th > r.y); if (!c) break; ly = c.y - th - 2 * s; }
    labelBoxes.push({ x: lx, y: ly, w: tw, h: th });
    g.fillStyle = sel ? 'rgba(255,255,255,0.95)' : 'rgba(8,16,23,0.82)'; g.fillRect(lx, ly, tw, th);
    g.fillStyle = col; g.fillRect(lx, ly, 3 * s, th);
    g.fillStyle = sel ? '#081017' : '#DCE8EE'; g.fillText(text, lx + 6 * s, ly + th - 3 * s);
    hits.push({ id: p.id, foot, head });
  }
  // 球：尾跡（信心低的段畫虛線）與目前位置
  if (state.showBall !== false) {
    const b = replay.ball, lo = indexAt(times, state.t - TRAIL_SEC);
    for (let k = lo + 1; k <= i; k++) {
      if (b.seg[k] < 0 || b.seg[k] !== b.seg[k - 1] || !Number.isFinite(O.bu[k]) || !Number.isFinite(O.bu[k - 1])) continue;
      g.beginPath(); g.moveTo(O.bu[k - 1], O.bv[k - 1]); g.lineTo(O.bu[k], O.bv[k]);
      g.setLineDash(b.conf[k] === 0 ? [6 * s, 5 * s] : []);
      g.lineWidth = 2 * s; g.strokeStyle = `rgba(255,243,196,${0.25 + 0.65 * (k - lo) / Math.max(1, i - lo)})`; g.stroke();
    }
    g.setLineDash([]);
    if (b.seg[i] >= 0 && Number.isFinite(O.bu[i])) {
      let u = O.bu[i], v = O.bv[i];
      if (b.seg[j] === b.seg[i] && Number.isFinite(O.bu[j])) { u += (O.bu[j] - u) * a; v += (O.bv[j] - v) * a; }
      const r = Math.max(4 * s, (O.br[i] || 5) + 3 * s);
      g.beginPath(); g.arc(u, v, r, 0, Math.PI * 2);
      g.lineWidth = 4 * s; g.strokeStyle = 'rgba(5,9,13,0.6)'; g.stroke();
      g.lineWidth = 2 * s; g.strokeStyle = b.conf[i] === 0 ? 'rgba(255,243,196,0.6)' : '#FFF3C4';
      g.setLineDash(b.conf[i] === 0 ? [4 * s, 3 * s] : []); g.stroke(); g.setLineDash([]);
    }
  }
  // 點球位置的工具：顯示這一格的球候選點與使用者點過的位置
  if (state.tool === 'ball') {
    for (const c of state.candidates || []) { g.beginPath(); g.arc(c.u, c.v, Math.max(3 * s, c.r), 0, Math.PI * 2); g.lineWidth = 1.2 * s; g.strokeStyle = 'rgba(183,156,255,0.9)'; g.stroke(); }
  }
  for (const bp of state.ballPoints || []) {
    if (Math.abs(bp.t - state.t) > 0.6 / (state.fps || 30)) continue;
    g.lineWidth = 2 * s; g.strokeStyle = '#FF7A59';
    g.beginPath(); g.moveTo(bp.u - 8 * s, bp.v); g.lineTo(bp.u + 8 * s, bp.v); g.moveTo(bp.u, bp.v - 8 * s); g.lineTo(bp.u, bp.v + 8 * s); g.stroke();
  }
  return hits;
}

/** 在畫面上點了 (u, v)：找最近的球員（腳點到頭頂的線段距離）。 */
export function pickPlayer(hits, u, v, tol) {
  let best = null;
  for (const hh of hits) {
    const [ax, ay] = hh.head, [bx, by] = hh.foot, dx = bx - ax, dy = by - ay;
    const s = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(u - (ax + s * dx), v - (ay + s * dy));
    const w = Math.max(tol, Math.hypot(dx, dy) * 0.25);
    if (d < w && (!best || d < best.d)) best = { id: hh.id, d };
  }
  return best ? best.id : null;
}

/**
 * 模擬資料的示意畫面（代替影片）：真實相機看到的地板、場線、球網、球員（依真值、畫成色塊）與球。
 * 只用在「先看示範」與練習校正，畫面上一律標示「模擬資料」。
 */
export function drawSimFrame(g, truth, t) {
  const cam = truth.camera, W = cam.width, H = cam.height, s = W / 1280;
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#1b2430'); grad.addColorStop(0.45, '#202c38'); grad.addColorStop(1, '#2a3440');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  const poly = (pts, fill) => { const q = pts.map(X => project(cam, X)); if (q.some(p => !p)) return; g.beginPath(); q.forEach((p, k) => (k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.fillStyle = fill; g.fill(); };
  const L = HALF_LEN, Wd = HALF_WID;
  poly([[-L - 4, -Wd - 3, 0], [L + 4, -Wd - 3, 0], [L + 4, Wd + 3, 0], [-L - 4, Wd + 3, 0]], '#3b5566');
  poly([[-L, -Wd, 0], [0, -Wd, 0], [0, Wd, 0], [-L, Wd, 0]], '#9a6a44');
  poly([[0, -Wd, 0], [L, -Wd, 0], [L, Wd, 0], [0, Wd, 0]], '#94653f');
  for (const ln of projectCourt(cam, truth.netHeight)) {
    if (ln.kind !== 'line') continue;
    g.beginPath(); g.moveTo(ln.a[0], ln.a[1]); g.lineTo(ln.b[0], ln.b[1]); g.lineWidth = 3 * s; g.strokeStyle = '#f2f2ee'; g.stroke();
  }
  const H0 = truth.netHeight;
  poly([[0, -Wd - 0.5, H0 - 1], [0, Wd + 0.5, H0 - 1], [0, Wd + 0.5, H0], [0, -Wd - 0.5, H0]], 'rgba(20,20,24,0.35)');
  const seg = (a, b, w, c) => { const q = projectSegment(cam, a, b); if (!q) return; g.beginPath(); g.moveTo(q[0][0], q[0][1]); g.lineTo(q[1][0], q[1][1]); g.lineWidth = w * s; g.strokeStyle = c; g.stroke(); };
  seg([0, -Wd - 0.5, H0], [0, Wd + 0.5, H0], 4, '#f5f5f5');
  for (const y of [-Wd - 1, Wd + 1]) seg([0, y, 0], [0, y, H0], 5, '#8a96a0');
  for (const y of [-Wd, Wd]) seg([0, y, H0 - 1], [0, y, H0 + 0.8], 3, '#e84a5f');
  // 球員：由遠到近畫（近的蓋住遠的）
  const depth = (X) => cam.R[2][0] * X[0] + cam.R[2][1] * X[1] + cam.R[2][2] * X[2] + cam.t[2];
  const people = truth.players.map(pl => { const p = truth.playerAt(pl.id, t); return { pl, p, d: depth(p) }; }).sort((a, b) => b.d - a.d);
  const JERSEY = { A: '#c4553a', B: '#2a8a98' };
  for (const { pl, p } of people) {
    const foot = project(cam, [p[0], p[1], p[2]]), head = project(cam, [p[0], p[1], p[2] + pl.height]);
    if (!foot || !head) continue;
    const hgt = foot[1] - head[1], w = hgt * 0.3;
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.ellipse(foot[0], project(cam, [p[0], p[1], 0])?.[1] ?? foot[1], w * 0.7, w * 0.18, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2b2f36'; g.fillRect(foot[0] - w * 0.38, foot[1] - hgt * 0.47, w * 0.76, hgt * 0.47);
    g.fillStyle = JERSEY[pl.team]; g.fillRect(foot[0] - w / 2, foot[1] - hgt * 0.82, w, hgt * 0.38);
    g.fillStyle = '#d8c3ae'; g.beginPath(); g.arc(head[0], head[1] + hgt * 0.08, hgt * 0.08, 0, Math.PI * 2); g.fill();
  }
  const b = truth.ballAt(t);
  if (b && b.p[2] > -0.05) {
    const q = project(cam, b.p);
    if (q) { g.beginPath(); g.arc(q[0], q[1], Math.max(2.5 * s, (cam.fr || cam.f) * BALL_R / depth(b.p)), 0, Math.PI * 2); g.fillStyle = '#fbf6e0'; g.fill(); }
  }
}
