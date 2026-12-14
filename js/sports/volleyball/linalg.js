// 小型線性代數：向量、n×n 解、對稱矩陣特徵分解（Jacobi，取代 SVD）、Rodrigues、正交化、LM、匈牙利法。
// 純函式，瀏覽器與 Node 共用。矩陣一律是「列的陣列」：A[i][j]。

// ---- 3 維向量 ----
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => { const n = norm(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const hdist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---- 一般矩陣 ----
export function zeros(n, m) { return Array.from({ length: n }, () => new Array(m).fill(0)); }
export function eye(n) { const I = zeros(n, n); for (let i = 0; i < n; i++) I[i][i] = 1; return I; }
export function transpose(A) { return A[0].map((_, j) => A.map(r => r[j])); }
export function matMul(A, B) {
  const n = A.length, m = B[0].length, k = B.length, C = zeros(n, m);
  for (let i = 0; i < n; i++) for (let l = 0; l < k; l++) { const a = A[i][l]; if (a) for (let j = 0; j < m; j++) C[i][j] += a * B[l][j]; }
  return C;
}
export function matVec(A, x) { return A.map(r => { let s = 0; for (let j = 0; j < r.length; j++) s += r[j] * x[j]; return s; }); }

/** 高斯消去（部分樞軸）解 A x = b；奇異時回傳 null。不改動輸入。 */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  let scaleMax = 0;
  for (const r of A) for (const v of r) scaleMax = Math.max(scaleMax, Math.abs(v));
  const tiny = (scaleMax || 1) * 1e-14;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) <= tiny) return null;
    if (p !== c) { const tmp = M[c]; M[c] = M[p]; M[p] = tmp; }
    const d = M[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / d;
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k];
    x[i] = s / M[i][i];
  }
  return x.every(Number.isFinite) ? x : null;
}

/** 反矩陣（逐欄解）；奇異時回傳 null。 */
export function inverse(A) {
  const n = A.length, cols = [];
  for (let j = 0; j < n; j++) {
    const e = new Array(n).fill(0); e[j] = 1;
    const c = solve(A, e);
    if (!c) return null;
    cols.push(c);
  }
  return transpose(cols);
}

export function det3(M) {
  return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
}

/** 2×2 對稱矩陣 [[a,b],[b,c]] 的特徵值（大到小）與主軸角度。 */
export function eig2(a, b, c) {
  const tr = (a + c) / 2, d = Math.sqrt(Math.max(0, ((a - c) / 2) ** 2 + b * b));
  return { l1: tr + d, l2: Math.max(0, tr - d), angle: 0.5 * Math.atan2(2 * b, a - c) };
}

/**
 * 對稱矩陣的特徵分解（循環 Jacobi）。回傳 { values, vectors }，vectors[k] 是第 k 個特徵向量，
 * 依特徵值由小到大排序。n ≤ 12 時夠快也夠準，用來取代 SVD（AᵀA 的特徵向量＝A 的右奇異向量）。
 */
export function symEig(S) {
  const n = S.length;
  const A = S.map(r => r.slice());
  const V = eye(n);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = A[p][q];
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (A[q][q] - A[p][p]) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = A[k][p], akq = A[k][q];
        A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = A[p][k], aqk = A[q][k];
        A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => A[a][a] - A[b][b]);
  return { values: idx.map(i => A[i][i]), vectors: idx.map(i => V.map(r => r[i])) };
}

/** 齊次最小平方：min |A x|，|x| = 1。回傳 AᵀA 最小特徵值對應的向量。 */
export function nullVector(A) {
  const m = A[0].length, AtA = zeros(m, m);
  for (const r of A) for (let i = 0; i < m; i++) { const ri = r[i]; if (ri) for (let j = 0; j < m; j++) AtA[i][j] += ri * r[j]; }
  return symEig(AtA).vectors[0];
}

// ---- 旋轉 ----
/** Rodrigues：旋轉向量 → 3×3 旋轉矩陣。 */
export function rodrigues(w) {
  const th = norm(w);
  if (th < 1e-12) return [[1, -w[2], w[1]], [w[2], 1, -w[0]], [-w[1], w[0], 1]];
  const k = scale(w, 1 / th), c = Math.cos(th), s = Math.sin(th), v = 1 - c;
  return [
    [c + k[0] * k[0] * v, k[0] * k[1] * v - k[2] * s, k[0] * k[2] * v + k[1] * s],
    [k[1] * k[0] * v + k[2] * s, c + k[1] * k[1] * v, k[1] * k[2] * v - k[0] * s],
    [k[2] * k[0] * v - k[1] * s, k[2] * k[1] * v + k[0] * s, c + k[2] * k[2] * v],
  ];
}

/** 把接近旋轉的矩陣投影成最近的旋轉矩陣（極分解 R = M (MᵀM)^(-1/2)，並保證 det = +1）。 */
export function orthonormalize(M) {
  const { values, vectors } = symEig(matMul(transpose(M), M));
  const inv = zeros(3, 3);
  for (let k = 0; k < 3; k++) {
    const s = 1 / Math.sqrt(Math.max(values[k], 1e-300)), v = vectors[k];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) inv[i][j] += s * v[i] * v[j];
  }
  let R = matMul(M, inv);
  if (det3(R) < 0) R = R.map(r => r.map(x => -x));
  return R;
}

// ---- Levenberg–Marquardt ----
/**
 * 最小化 Σ r_i(p)²。fn(p) 回傳殘差陣列（長度固定）。Jacobian 用前向差分，或由 opts.jac(p, r) 提供。
 * 回傳 { p, cost（Σr²）, r, JtJ（收斂點的 JᵀJ，給共變異數用）, iters, ok }。
 */
export function lm(fn, p0, opts = {}) {
  const maxIter = opts.maxIter ?? 50, tol = opts.tol ?? 1e-10;
  const steps = opts.step || p0.map(v => 1e-6 * Math.max(1, Math.abs(v)));
  let p = p0.slice(), r = fn(p);
  if (!r || !r.every(Number.isFinite)) return { p, cost: Infinity, r, JtJ: null, iters: 0, ok: false };
  let cost = sumSq(r), lambda = opts.lambda ?? 1e-3, iters = 0;
  const n = p.length;
  const jacobian = opts.jac || ((pp, rr) => {
    const J = rr.map(() => new Array(n).fill(0));
    for (let j = 0; j < n; j++) {
      const q = pp.slice(); q[j] += steps[j];
      const r2 = fn(q);
      for (let i = 0; i < rr.length; i++) J[i][j] = (r2[i] - rr[i]) / steps[j];
    }
    return J;
  });
  let J = jacobian(p, r), JtJ = normalMatrix(J), g = gradient(J, r);
  for (iters = 0; iters < maxIter; iters++) {
    let improved = false;
    for (let tries = 0; tries < 10; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => (i === j ? v + lambda * (v || 1e-9) : v)));
      const d = solve(A, g.map(x => -x));
      if (!d) { lambda *= 10; continue; }
      const q = p.map((v, i) => v + d[i]);
      const r2 = fn(q);
      const c2 = r2 && r2.every(Number.isFinite) ? sumSq(r2) : Infinity;
      if (c2 < cost) {
        const rel = (cost - c2) / Math.max(cost, 1e-300);
        p = q; r = r2; cost = c2; lambda = Math.max(lambda / 10, 1e-12);
        improved = true;
        J = jacobian(p, r); JtJ = normalMatrix(J); g = gradient(J, r);
        if (rel < tol || d.every((di, i) => Math.abs(di) < 1e-12 * Math.max(1, Math.abs(p[i])))) return { p, cost, r, JtJ, J, iters: iters + 1, ok: true };
        break;
      }
      lambda *= 10;
      if (lambda > 1e12) break;
    }
    if (!improved) break;
  }
  return { p, cost, r, JtJ, J, iters, ok: true };
}
function sumSq(r) { let s = 0; for (const v of r) s += v * v; return s; }
function normalMatrix(J) {
  const n = J[0]?.length || 0, A = zeros(n, n);
  for (const row of J) for (let i = 0; i < n; i++) { const a = row[i]; if (a) for (let j = i; j < n; j++) A[i][j] += a * row[j]; }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[i][j] = A[j][i];
  return A;
}
function gradient(J, r) {
  const n = J[0]?.length || 0, g = new Array(n).fill(0);
  for (let k = 0; k < J.length; k++) { const row = J[k], rk = r[k]; for (let i = 0; i < n; i++) g[i] += row[i] * rk; }
  return g;
}

// ---- 匈牙利法 ----
/**
 * 最小成本指派（Kuhn–Munkres，O(n³)）。cost 是 n×m（可不等），值為 Infinity 表示不允許。
 * 回傳長度 n 的陣列：第 i 列配到第幾欄，沒配到為 -1。
 */
export function hungarian(cost) {
  const n = cost.length, m = n ? cost[0].length : 0;
  if (!n || !m) return new Array(n).fill(-1);
  const N = Math.max(n, m);
  let big = 1;
  for (const r of cost) for (const v of r) if (Number.isFinite(v)) big = Math.max(big, Math.abs(v));
  const BIG = big * 10 + 1e6;
  const a = (i, j) => (i < n && j < m && Number.isFinite(cost[i][j]) ? cost[i][j] : BIG);
  const u = new Float64Array(N + 1), v = new Float64Array(N + 1), p = new Int32Array(N + 1), way = new Int32Array(N + 1);
  for (let i = 1; i <= N; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(N + 1).fill(Infinity), used = new Uint8Array(N + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= N; j++) if (!used[j]) {
        const cur = a(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= N; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const res = new Array(n).fill(-1);
  for (let j = 1; j <= N; j++) {
    const i = p[j] - 1;
    if (i >= 0 && i < n && j - 1 < m && Number.isFinite(cost[i][j - 1])) res[i] = j - 1;
  }
  return res;
}
