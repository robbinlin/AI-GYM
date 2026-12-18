// 球場校正：地面點 → 單應矩陣（DLT＋Hartley 正規化）→ 由 H = K[r1 r2 t] 估焦距與姿態 → LM 精修（含網頂點）。
// 相機模型：針孔、主點在影像中心、沒有徑向畸變。像素預設是正方形；影片被橫向拉寬或壓窄（像素不是正方形，
// 例如 4:3 的畫面被存成 16:9）時多一個參數 aspect＝橫向放大倍數，只在正方形像素解不好、而且有網頂點可以驗證時才估。
// 相機座標：X 向右、Y 向下、Z 向前；x_cam = R·X + t，u = aspect·f·X/Z + cx，v = f·Y/Z + cy。
import { landmarks, NET_HEIGHT, RELABELINGS } from './court.js';
import { sub, cross, unit, norm, scale, matMul, matVec, transpose, inverse, nullVector, rodrigues, orthonormalize, lm, eig2 } from './linalg.js';

export const DEFAULT_HFOV = 65;          // 預設水平視角（度），焦距推不出來時用
export const POOR_RMS_PX = 6;            // 重投影 RMS 門檻（@1280 寬，依影像寬度等比例）

/** 由 f、R、t 組出完整的相機物件（project／反投影要用的欄位都在裡面）。 */
export function makeCamera({ f, R, t, width, height, cx, cy, aspect = 1 }) {
  cx = cx ?? width / 2; cy = cy ?? height / 2;
  const K = [[f * aspect, 0, cx], [0, f, cy], [0, 0, 1]];
  const KR = matMul(K, R), Kt = matVec(K, t);
  const P = KR.map((r, i) => [...r, Kt[i]]);
  const C = scale(matVec(transpose(R), t), -1);
  // fr：球這種小圓在影像上的等效半徑用的焦距（拉寬的像素把圓變成橢圓，面積等效半徑是 √aspect 倍）
  return { f, aspect, fr: f * Math.sqrt(aspect), cx, cy, K, R, t, P, C, width, height };
}

/** 由位置、注視點、水平視角建相機（模擬器與測試用）。roll 為繞光軸旋轉（度）。 */
export function cameraFromPose({ position, lookAt, hfovDeg = DEFAULT_HFOV, width = 1280, height = 720, roll = 0 }) {
  const fwd = unit(sub(lookAt, position));
  let right = unit(cross(fwd, [0, 0, 1]));
  let down = cross(fwd, right);
  if (roll) {
    const a = roll * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const r2 = [c * right[0] + s * down[0], c * right[1] + s * down[1], c * right[2] + s * down[2]];
    down = cross(fwd, r2); right = r2;
  }
  const R = [right, down, fwd];
  const t = scale(matVec(R, position), -1);
  const f = (width / 2) / Math.tan(hfovDeg * Math.PI / 360);
  return makeCamera({ f, R, t, width, height });
}

/** 3D 點投影到影像；在相機後方回傳 null。 */
export function project(cam, X) {
  const P = cam.P;
  const w = P[2][0] * X[0] + P[2][1] * X[1] + P[2][2] * X[2] + P[2][3];
  if (!(w > 1e-9)) return null;
  return [(P[0][0] * X[0] + P[0][1] * X[1] + P[0][2] * X[2] + P[0][3]) / w, (P[1][0] * X[0] + P[1][1] * X[1] + P[1][2] * X[2] + P[1][3]) / w];
}

/** 影像點的視線：{ origin（相機位置）, dir（單位向量，球場座標）}。 */
export function imageRay(cam, u, v) {
  const d = [(u - cam.cx) / (cam.f * (cam.aspect || 1)), (v - cam.cy) / cam.f, 1];
  return { origin: cam.C, dir: unit(matVec(transpose(cam.R), d)) };
}

/** 影像點反投影到高度 z 的水平面；視線不往該平面走（地平線以上）時回傳 null。 */
export function imageToGround(cam, u, v, z = 0) {
  const { origin, dir } = imageRay(cam, u, v);
  if (Math.abs(dir[2]) < 1e-9) return null;
  const s = (z - origin[2]) / dir[2];
  if (!(s > 0)) return null;
  return [origin[0] + s * dir[0], origin[1] + s * dir[1]];
}

/**
 * 在地面 (x, y) 上，影像 1 px（等向）誤差對應的地面不確定度。
 * 回傳 { cov:[[sxx,sxy],[sxy,syy]]（m²／px²）, sx, sy, major, minor（m／px）, angle（長軸方向，弧度）}。
 * 長軸通常沿著「相機 → 該點」的方向，遠處比近處大。
 */
export function groundSigmaOf(cam, x, y) {
  const P = cam.P;
  const w = P[2][0] * x + P[2][1] * y + P[2][3];
  const nu = P[0][0] * x + P[0][1] * y + P[0][3], nv = P[1][0] * x + P[1][1] * y + P[1][3];
  // d(u,v)/d(x,y)
  const ju = [(P[0][0] * w - nu * P[2][0]) / (w * w), (P[0][1] * w - nu * P[2][1]) / (w * w)];
  const jv = [(P[1][0] * w - nv * P[2][0]) / (w * w), (P[1][1] * w - nv * P[2][1]) / (w * w)];
  const det = ju[0] * jv[1] - ju[1] * jv[0];
  if (!(w > 0) || Math.abs(det) < 1e-12) return { cov: [[1e4, 0], [0, 1e4]], sx: 100, sy: 100, major: 100, minor: 100, angle: 0 };
  // 反矩陣 Jinv = d(x,y)/d(u,v)
  const a = jv[1] / det, b = -ju[1] / det, c = -jv[0] / det, d = ju[0] / det;
  const sxx = a * a + b * b, sxy = a * c + b * d, syy = c * c + d * d;
  const e = eig2(sxx, sxy, syy);
  return { cov: [[sxx, sxy], [sxy, syy]], sx: Math.sqrt(sxx), sy: Math.sqrt(syy), major: Math.sqrt(e.l1), minor: Math.sqrt(e.l2), angle: e.angle };
}

// ---- 單應矩陣 ----
function normalizer(pts) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= n; my /= n;
  let d = 0;
  for (const p of pts) d += Math.hypot(p[0] - mx, p[1] - my);
  const s = Math.SQRT2 / Math.max(d / n, 1e-12);
  return [[s, 0, -s * mx], [0, s, -s * my], [0, 0, 1]];
}
const apply3 = (H, p) => { const w = H[2][0] * p[0] + H[2][1] * p[1] + H[2][2]; return [(H[0][0] * p[0] + H[0][1] * p[1] + H[0][2]) / w, (H[1][0] * p[0] + H[1][1] * p[1] + H[1][2]) / w]; };

/** DLT＋Hartley 正規化。world：[[x,y]…]（地面），img：[[u,v]…]。回傳 3×3 的 H（img ~ H·world）。 */
export function homographyDLT(world, img) {
  if (world.length < 4) return null;
  const Tw = normalizer(world), Ti = normalizer(img);
  const A = [];
  for (let i = 0; i < world.length; i++) {
    const [X, Y] = apply3(Tw, world[i]), [u, v] = apply3(Ti, img[i]);
    A.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y, -u]);
    A.push([0, 0, 0, X, Y, 1, -v * X, -v * Y, -v]);
  }
  const h = nullVector(A);
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]];
  const TiInv = inverse(Ti);
  if (!TiInv) return null;
  const H = matMul(matMul(TiInv, Hn), Tw);
  const s = H[2][2] || 1;
  return H.map(r => r.map(v => v / s));
}

/** 由 H 用 r1·r2 = 0 與 |r1| = |r2| 各解一個焦距（主點在影像中心）。非有限或為負回傳 NaN。 */
export function focalFromHomography(H, cx, cy) {
  const Hc = [0, 1, 2].map(j => [H[0][j] - cx * H[2][j], H[1][j] - cy * H[2][j], H[2][j]]); // Hc[j] = 第 j 欄
  const [h1, h2] = Hc;
  const f2a = -(h1[0] * h2[0] + h1[1] * h2[1]) / (h1[2] * h2[2]);
  const f2b = -((h1[0] ** 2 + h1[1] ** 2) - (h2[0] ** 2 + h2[1] ** 2)) / (h1[2] ** 2 - h2[2] ** 2);
  const ok = (v) => Number.isFinite(v) && v > 0;
  return { fOrth: ok(f2a) ? Math.sqrt(f2a) : NaN, fNorm: ok(f2b) ? Math.sqrt(f2b) : NaN };
}

/** 已知 f 時由 H 分解出 R、t（R 正交化，選讓地面點在相機前方的符號）。 */
export function poseFromHomography(H, f, cx, cy, groundPts) {
  const Kinv = [[1 / f, 0, -cx / f], [0, 1 / f, -cy / f], [0, 0, 1]];
  const M = matMul(Kinv, H);
  const a1 = [M[0][0], M[1][0], M[2][0]], a2 = [M[0][1], M[1][1], M[2][1]], a3 = [M[0][2], M[1][2], M[2][2]];
  let lam = 2 / (norm(a1) + norm(a2));
  // 地面點在相機前方：深度 = λ·(a1 x + a2 y + a3)_z > 0
  let pos = 0;
  for (const [x, y] of groundPts) pos += Math.sign(a1[2] * x + a2[2] * y + a3[2]);
  if (pos < 0) lam = -lam;
  const r1 = scale(a1, lam), r2 = scale(a2, lam), r3 = cross(r1, r2);
  const R = orthonormalize(transpose([r1, r2, r3]));
  const t = scale(a3, lam);
  return { R, t };
}

/**
 * 校正。points：[{ id, u, v }]（id 見 court.js 的 landmarks）。
 * opts：{ width, height, netHeight, clickSigma（點擊雜訊估計，px，預設 1.5）}。
 * 回傳 { ok, P, K, R, t, C, f, cx, cy, width, height, rmsPx, quality, focalFallback, fInit, cov（7×7 參數共變異數）,
 *        sigmaC（相機位置標準差，m）, sigmaF, nGround, nNet, groundSigma(x, y) }。
 */
export function calibrate(points, opts = {}) {
  const first = calibrateOnce(points, opts);
  if (!first.ok) return first;
  const plausibleCam = (c) => c.ok && c.C[2] > MIN_CAMERA_Z && c.quality === 'good';
  if (plausibleCam(first)) return first;
  // 不合理（相機在地面以下或重投影誤差大）：可能是點標反了（左右鏡射、兩隊對調）。試球場的對稱換標，
  // 換標後合理且誤差最小的就採用，並在結果裡註明用了哪一種換標。
  // 其他球場（羽球）可以用 opts.landmarks／opts.relabelings／opts.relabelNames 換掉排球的地標表；沒給時照舊用排球的。
  const relabelings = opts.relabelings || RELABELINGS;
  const relabelNames = opts.relabelNames || RELABEL_NAME;
  let best = null;
  for (const [name, fn] of Object.entries(relabelings)) {
    const c = calibrateOnce(points.map(p => ({ ...p, id: fn(p.id) })), opts);
    if (plausibleCam(c) && (!best || c.rmsPx < best.rmsPx)) best = { ...c, relabeled: name };
  }
  if (best) {
    best.warnings = [`地標的標記可能反了，已自動改用「${relabelNames[best.relabeled] || best.relabeled}」的對應（原本的重投影誤差 ${first.rmsPx.toFixed(1)} px，相機高度 ${first.C[2].toFixed(2)} m）`];
    best.groundSigma = (x, y) => groundSigmaOf(best, x, y);
    return best;
  }
  // 換標也救不回來：可能是像素不是正方形（影片被橫向拉寬或壓窄）。有網頂點（不在地面上的點）才估得出來，
  // 只有地面點時 7 個參數幾乎一定配得上，看不出來。
  if (opts.aspect == null) {
    const a = calibrateAspect(points, opts);
    if (a && plausibleCam(a) && a.rmsPx < 0.5 * first.rmsPx) {
      a.warnings = [`影片的像素不是正方形：畫面被橫向${a.aspect > 1 ? '拉寬' : '壓窄'}成 ${a.aspect.toFixed(2)} 倍，已自動修正（照正方形像素算的重投影誤差是 ${first.rmsPx.toFixed(1)} px，修正後 ${a.rmsPx.toFixed(1)} px）`];
      a.groundSigma = (x, y) => groundSigmaOf(a, x, y);
      return a;
    }
  }
  if (!(first.C[2] > MIN_CAMERA_Z)) {
    return { ok: false, reason: 'camera_below_floor', message: '算出來的相機在地面以下：地標可能標反（左右或兩隊），換標也救不回來，請檢查點的位置', rmsPx: first.rmsPx, C: first.C, nGround: first.nGround };
  }
  return first;   // 相機位置合理但誤差大：照舊回傳，quality = 'poor'
}

export const MIN_CAMERA_Z = 0.3;   // 相機至少要高於地面這麼多（m）才算合理
export const ASPECT_RANGE = [0.7, 1.45];   // 會去試的像素橫向倍數範圍（4:3 存成 16:9 是 1.33，反過來是 0.75）
export const ASPECT_MIN_DEV = 0.03;        // 和 1 差不到這麼多就當成正方形像素

/**
 * 像素橫向倍數未知時的校正：對 aspect 做一維搜尋（每個 aspect 把影像 u 座標除回去，再照正方形像素解）。
 * 需要至少 1 個不在地面上的點（網頂、標誌竿頂）而且總共至少 6 個點，不然回傳 null。
 */
export function calibrateAspect(points, opts = {}) {
  const base = calibrateOnce(points, opts);
  if (!base.ok || base.nNet < 1 || base.nGround + base.nNet < 6) return null;
  const cost = (a) => { const c = calibrateOnce(points, { ...opts, aspect: a }); return c.ok && c.C[2] > MIN_CAMERA_Z ? c.rmsPx : 1e6; };
  const [lo, hi] = ASPECT_RANGE;
  let best = 1, bc = cost(1);
  const n = 30;
  for (let i = 0; i <= n; i++) { const a = lo * Math.pow(hi / lo, i / n), c = cost(a); if (c < bc) { bc = c; best = a; } }
  // 黃金分割細修（在最佳格點的左右各一格之間）
  const stepR = Math.pow(hi / lo, 1 / n), g = (Math.sqrt(5) - 1) / 2;
  let a0 = best / stepR, a1 = best * stepR, x1 = a1 - g * (a1 - a0), x2 = a0 + g * (a1 - a0), c1 = cost(x1), c2 = cost(x2);
  for (let it = 0; it < 24; it++) {
    if (c1 < c2) { a1 = x2; x2 = x1; c2 = c1; x1 = a1 - g * (a1 - a0); c1 = cost(x1); }
    else { a0 = x1; x1 = x2; c1 = c2; x2 = a0 + g * (a1 - a0); c2 = cost(x2); }
  }
  const aFine = (a0 + a1) / 2;
  if (cost(aFine) < bc) best = aFine;
  if (Math.abs(best - 1) < ASPECT_MIN_DEV) return null;
  const out = calibrateOnce(points, { ...opts, aspect: +best.toFixed(4) });
  return out.ok ? out : null;
}

const RELABEL_NAME = { mirrorY: '左右鏡射（y 正負對調）', mirrorX: '兩隊對調（A／B 對調）', rotate180: '旋轉 180°（A／B 與 y 正負都對調）' };

function calibrateOnce(points, opts = {}) {
  const width = opts.width || 1280, height = opts.height || 720;
  const netHeight = opts.netHeight ?? NET_HEIGHT.men;
  const clickSigma = opts.clickSigma ?? 1.5;
  const cx = width / 2, cy = height / 2;
  // 像素橫向倍數（預設 1＝正方形）：先把 u 除回正方形像素的座標，照正方形像素解，最後再放回相機裡
  const aspect = opts.aspect ?? 1;
  const lmk = new Map((opts.landmarks || landmarks(netHeight)).map(l => [l.id, l]));
  const obs = [];
  for (const p of points) {
    const l = lmk.get(p.id);
    if (l && Number.isFinite(p.u) && Number.isFinite(p.v)) obs.push({ X: l.p, kind: l.kind, uv: [cx + (p.u - cx) / aspect, p.v], uv0: [p.u, p.v] });
  }
  const ground = obs.filter(o => o.kind === 'ground');
  if (ground.length < 4) return { ok: false, reason: 'too_few_points', nGround: ground.length };
  const H = homographyDLT(ground.map(o => [o.X[0], o.X[1]]), ground.map(o => o.uv));
  if (!H) return { ok: false, reason: 'degenerate', nGround: ground.length };

  // 焦距初值：兩個條件各解一個，差太多／無效就用預設視角
  const { fOrth, fNorm } = focalFromHomography(H, cx, cy);
  const fDefault = (width / 2) / Math.tan(DEFAULT_HFOV * Math.PI / 360);
  const bothOk = Number.isFinite(fOrth) && Number.isFinite(fNorm) && Math.abs(fOrth - fNorm) / Math.max(fOrth, fNorm) <= 0.3;
  const focalFallback = !bothOk;
  const fInit = bothOk ? Math.sqrt(fOrth * fNorm) : fDefault;
  // LM 從主初值出發；另外也從單一條件的解與預設值出發，取代價最小者（避免對稱機位時某一條件退化造成局部極小）
  const inits = [fInit];
  for (const f of [fOrth, fNorm, fDefault]) if (Number.isFinite(f) && f > 0.15 * width && f < 6 * width && inits.every(g => Math.abs(g - f) / g > 0.02)) inits.push(f);

  const gpts = ground.map(o => [o.X[0], o.X[1]]);
  let best = null;
  for (const f0 of inits) {
    const { R: R0, t: t0 } = poseFromHomography(H, f0, cx, cy, gpts);
    const fn = (p) => {
      const R = matMul(rodrigues([p[1], p[2], p[3]]), R0);
      const cam = makeCamera({ f: p[0], R, t: [p[4], p[5], p[6]], width, height });
      const r = [];
      for (const o of obs) {
        const q = project(cam, o.X);
        if (!q) { r.push(1e4, 1e4); continue; }
        r.push(q[0] - o.uv[0], q[1] - o.uv[1]);
      }
      return r;
    };
    const p0 = [f0, 0, 0, 0, t0[0], t0[1], t0[2]];
    const sol = lm(fn, p0, { maxIter: 100, step: [1e-3 * f0, 1e-7, 1e-7, 1e-7, 1e-6, 1e-6, 1e-6] });
    if (!best || sol.cost < best.sol.cost) best = { sol, R0 };
  }
  const { sol, R0 } = best;
  const p = sol.p;
  const R = matMul(rodrigues([p[1], p[2], p[3]]), R0);
  const cam = makeCamera({ f: p[0], R, t: [p[4], p[5], p[6]], width, height, aspect });
  const n = obs.length;
  // 重投影誤差用原本影像的像素算（aspect ≠ 1 時，解的時候用的是除回正方形像素的座標）
  const res = obs.map(o => { const q = project(cam, o.X); return q ? [q[0] - o.uv0[0], q[1] - o.uv0[1]] : [1e4, 1e4]; });
  const rmsPx = Math.sqrt(res.reduce((a, r) => a + r[0] * r[0] + r[1] * r[1], 0) / n);
  const dof = 2 * n - 7;
  // 參數共變異數：σ² 取點擊雜訊與殘差估計的較大者（點少時殘差估計不可靠）
  const s2 = Math.max(clickSigma * clickSigma, dof > 0 ? sol.cost / dof : 0);
  const JtJinv = sol.JtJ ? inverse(sol.JtJ) : null;
  const cov = JtJinv ? JtJinv.map(r => r.map(v => v * s2)) : null;
  let sigmaC = NaN, sigmaF = NaN;
  if (cov) {
    sigmaF = Math.sqrt(Math.max(0, cov[0][0]));
    sigmaC = cameraCenterSigma(p, R0, cov, width, height);
  }
  const quality = rmsPx > POOR_RMS_PX * width / 1280 ? 'poor' : 'good';
  const out = {
    ok: true, ...cam, rmsPx, quality, focalFallback, fInit, fOrth, fNorm, cov, sigmaF, sigmaC,
    nGround: ground.length, nNet: obs.length - ground.length, netHeight, dof,
    residuals: obs.map((o, i) => ({ X: o.X, du: res[i][0], dv: res[i][1] })),
  };
  out.groundSigma = (x, y) => groundSigmaOf(out, x, y);
  return out;
}

// 相機位置 C = −Rᵀt 對參數的數值 Jacobian，傳播共變異數 → 位置的均方根標準差（m）
function cameraCenterSigma(p, R0, cov, width, height) {
  const Cof = (q) => {
    const R = matMul(rodrigues([q[1], q[2], q[3]]), R0);
    return scale(matVec(transpose(R), [q[4], q[5], q[6]]), -1);
  };
  const c0 = Cof(p), J = [[], [], []];
  for (let j = 0; j < 7; j++) {
    const q = p.slice(), h = j === 0 ? 1e-3 * p[0] : 1e-6;
    q[j] += h;
    const c = Cof(q);
    for (let i = 0; i < 3; i++) J[i][j] = (c[i] - c0[i]) / h;
  }
  let tr = 0;
  for (let i = 0; i < 3; i++) for (let a = 0; a < 7; a++) for (let b = 0; b < 7; b++) tr += J[i][a] * cov[a][b] * J[i][b];
  return Math.sqrt(Math.max(0, tr));
}

/** 把校正結果（或任何相機物件）補上 groundSigma 方法。 */
export function withGroundSigma(cam) {
  if (typeof cam.groundSigma !== 'function') cam.groundSigma = (x, y) => groundSigmaOf(cam, x, y);
  return cam;
}
