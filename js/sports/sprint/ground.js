// 短跑：地面標記 → 地面座標（畫面 x → 沿跑道的公尺數）與地面線。純函式。規格：docs/sprint/SPEC.md 5.1、6.1。
import { scaleFromTwoPoints } from '../shared/scale.js';
import { linearFit } from '../../core/signal.js';

export const GROUND_DEFAULTS = {
  segDiffFrac: 0.04,     // 相鄰兩段的 mPerPx 相差 > 4% → 用投影變換並提示
  residualCm: 5,         // 投影變換代回去的最大誤差 > 5 cm → 不給步長
  minSpanFrac: 0.25,     // 兩標記的像素距離 < 畫面寬的 25% → 警告、步長信心低
  maxAngleDeg: 6,        // 標記連線相對水平 > 6° → 警告、步長信心降一級
};

/** 解 3×3 線性方程（高斯消去，部分選主元）。 */
function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < 3; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j < 4; j++) M[r][j] -= k * M[c][j]; }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}
/** 一維投影變換 m = (a·x + b) ÷ (c·x + 1) 的最小平方解（x 先置中、縮放，數值比較穩）。 */
export function fitProjective1D(xs, ms) {
  const n = xs.length; if (n < 3) return null;
  const x0 = xs.reduce((s, v) => s + v, 0) / n, sc = Math.max(1, Math.max(...xs.map(x => Math.abs(x - x0))));
  // m (c u + 1) = a u + b  →  a u + b − c u m = m
  const ATA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], ATb = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const u = (xs[i] - x0) / sc, row = [u, 1, -u * ms[i]];
    for (let r = 0; r < 3; r++) { ATb[r] += row[r] * ms[i]; for (let c = 0; c < 3; c++) ATA[r][c] += row[r] * row[c]; }
  }
  const s = solve3(ATA, ATb); if (!s) return null;
  const [a, b, c] = s;
  return (x) => { const u = (x - x0) / sc; return (a * u + b) / (c * u + 1); };
}

/**
 * markers：[{ x, y, m }]（分析解析度的像素、離起跑線的公尺數），至少 2 個；width：畫面寬（像素）。
 * 回傳 { ok, kind: 'scale2'|'proj3', toMeters(x), groundY(x), mPerPxMid, angleDeg, residualCm, consistent, warnings: [{ id, text, level }], blockLength, lengthConf }
 *   ok=false：標記與距離對不起來（residual 太大）或點錯（重疊、距離相同）——不給步長。
 */
export function buildGround(markers, width, o = {}) {
  const P = { ...GROUND_DEFAULTS, ...o };
  const pts = (markers || []).filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.m)).slice().sort((a, b) => a.m - b.m);
  const warnings = [];
  if (pts.length < 2) return { ok: false, error: 'few', warnings: [{ id: 'few', level: 'bad', text: '至少要兩個標記。' }] };
  if (new Set(pts.map(p => p.m)).size !== pts.length) return { ok: false, error: 'same_m', warnings: [{ id: 'same_m', level: 'bad', text: '兩個標記的距離一樣，請檢查距離有沒有填錯。' }] };
  const first = pts[0], last = pts[pts.length - 1];
  let sc;
  try { sc = scaleFromTwoPoints(first, last, last.m - first.m); } catch (e) { return { ok: false, error: 'overlap', warnings: [{ id: 'overlap', level: 'bad', text: e.message }] }; }
  const sign = Math.sign(last.x - first.x) || 1;   // 距離變大的方向在畫面上的正負
  // 地面線：通過各標記貼地點（最小平方）
  const lf = linearFit(pts.map(p => p.x), pts.map(p => p.y));
  const groundY = Number.isFinite(lf.b) ? (x) => lf.a + lf.b * x : (x) => first.y + (last.y - first.y) * (x - first.x) / ((last.x - first.x) || 1);
  let lengthConf = 'high';
  const down = () => { lengthConf = lengthConf === 'high' ? 'medium' : 'low'; };
  if (Math.abs(last.x - first.x) < P.minSpanFrac * width) { warnings.push({ id: 'close', level: 'warn', text: '兩個標記在畫面上太近，比例尺誤差會很大。請用相距更遠的標記。' }); lengthConf = 'low'; }
  if (Math.abs(sc.angleDeg) > P.maxAngleDeg) { warnings.push({ id: 'tilt', level: 'warn', text: `地面線在畫面上是斜的（${Math.abs(sc.angleDeg).toFixed(1)}°）：鏡頭可能沒放平，或沒有正對跑道。` }); down(); }
  const mPerPxH = (last.m - first.m) / Math.abs(last.x - first.x);
  const lin = (x) => first.m + (x - first.x) * sign * mPerPxH;
  if (pts.length === 2) {
    warnings.push({ id: 'two', level: 'info', text: '只有兩個標記，無法檢查鏡頭有沒有對正；步長可能有 3–5% 的誤差。' });
    return { ok: true, kind: 'scale2', toMeters: lin, groundY, mPerPxMid: mPerPxH, angleDeg: sc.angleDeg, residualCm: null, consistent: null, warnings, lengthConf, span: [first.m, last.m] };
  }
  // 3 點以上：各段的比例尺一致性與投影變換
  const segs = [];
  for (let i = 1; i < pts.length; i++) segs.push((pts[i].m - pts[i - 1].m) / Math.abs(pts[i].x - pts[i - 1].x));
  let maxDiff = 0;
  for (let i = 1; i < segs.length; i++) maxDiff = Math.max(maxDiff, Math.abs(segs[i] - segs[i - 1]) / ((segs[i] + segs[i - 1]) / 2));
  const fit = fitProjective1D(pts.map(p => p.x), pts.map(p => p.m));
  const segOk = maxDiff <= P.segDiffFrac;
  const out = { ok: true, kind: fit ? 'proj3' : 'scale2', toMeters: fit || lin, groundY, mPerPxMid: mPerPxH, angleDeg: sc.angleDeg, residualCm: 0, consistent: segOk, warnings, lengthConf, span: [first.m, last.m], segDiff: maxDiff };
  if (!fit) return implausibleFail(out, Math.max(...pts.map(p => Math.abs(lin(p.x) - p.m))) * 100);
  // 4 點以上：最小平方的投影變換代回各標記的最大誤差
  if (pts.length > 3) out.residualCm = Math.max(...pts.map(p => Math.abs(fit(p.x) - p.m))) * 100;
  // 3 點時投影變換一定剛好通過三點（誤差 0），填錯距離只會變成「不合理的近大遠小」：
  // 比較頭尾兩個標記的局部比例尺（公尺／像素）比值，和 1 倍鏡頭（水平視角約 65°）偏轉 ±15° 以內最多能造成的比值
  const f = (width / 2) / Math.tan(32.5 * Math.PI / 180), cx = width / 2;
  const th = (x) => Math.atan((x - cx) / f);
  let bound = 1;
  for (let d = -15; d <= 15; d += 0.5) { const p = d * Math.PI / 180; const r = (Math.cos(th(first.x) + p) / Math.cos(th(last.x) + p)) ** 2; bound = Math.max(bound, r, 1 / r); }
  const dv = (x) => (fit(x + 0.5) - fit(x - 0.5));
  const a = dv(first.x), b = dv(last.x);
  const monotone = pts.every((p, i) => i === 0 || (fit(p.x) - fit(pts[i - 1].x)) * (p.m - pts[i - 1].m) > 0) && a * b > 0;
  const ratio = monotone ? Math.max(a / b, b / a) : Infinity;
  out.perspectiveRatio = ratio; out.perspectiveBound = bound;
  if (!monotone || ratio > bound * 1.1 || out.residualCm > P.residualCm) {
    // 回報的差距：用第一段的比例尺推到最後一個標記，和填的距離差多少（填錯時大約就是填錯的量）
    const k = (pts[1].m - first.m) / (pts[1].x - first.x);
    return implausibleFail(out, Math.max(out.residualCm, Math.abs(first.m + (last.x - first.x) * k - last.m) * 100));
  }
  if (!segOk) warnings.push({ id: 'proj', level: 'info', text: '鏡頭沒有完全對正，已修正（近大遠小）。' });
  return out;
}
function implausibleFail(out, cm) {
  out.ok = false; out.lengthConf = null; out.error = 'residual'; out.residualCm = cm;
  out.warnings.push({ id: 'residual', level: 'bad', text: `標記的位置和你填的距離對不起來（最大差 ${cm.toFixed(0)} 公分）。請檢查距離有沒有填錯、點的位置對不對。` });
  return out;
}
