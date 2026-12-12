// 訊號處理工具：純函式，瀏覽器與 Node 共用。

export function median(arr) {
  const a = Array.from(arr).filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function mean(arr) {
  let s = 0, n = 0;
  for (const v of arr) if (Number.isFinite(v)) { s += v; n++; }
  return n ? s / n : NaN;
}

export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** 線性內插補洞（NaN），頭尾用最近值填滿。回傳新陣列與補了幾格。 */
export function fillGaps(values) {
  const n = values.length;
  const out = Float64Array.from(values);
  let filled = 0, last = -1;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(out[i])) {
      if (last >= 0 && i - last > 1) {
        for (let k = last + 1; k < i; k++) {
          out[k] = out[last] + (out[i] - out[last]) * (k - last) / (i - last);
          filled++;
        }
      } else if (last < 0 && i > 0) {
        for (let k = 0; k < i; k++) { out[k] = out[i]; filled++; }
      }
      last = i;
    }
  }
  if (last >= 0 && last < n - 1) for (let k = last + 1; k < n; k++) { out[k] = out[last]; filled++; }
  return { values: out, filled };
}

/** 把不等間隔的 (t, v) 重新取樣到固定間隔 dt。 */
export function resampleUniform(t, v, dt) {
  const n = t.length;
  if (n < 2) return { t: Float64Array.from(t), v: Float64Array.from(v) };
  const t0 = t[0], t1 = t[n - 1];
  const m = Math.max(2, Math.floor((t1 - t0) / dt + 1e-9) + 1);
  const ot = new Float64Array(m), ov = new Float64Array(m);
  let j = 0;
  for (let i = 0; i < m; i++) {
    const tt = t0 + i * dt;
    while (j < n - 2 && t[j + 1] < tt) j++;
    const span = t[j + 1] - t[j];
    const a = span > 0 ? clamp((tt - t[j]) / span, 0, 1) : 0;
    ot[i] = tt;
    ov[i] = v[j] + (v[j + 1] - v[j]) * a;
  }
  return { t: ot, v: ov };
}

// ---- Savitzky–Golay ----
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let k = c; k <= n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map(r => r[n]);
}

/** 在位置 x0 的區域多項式擬合，回傳 deriv 階導數的係數（對應 offsets）。 */
function sgWeights(offsets, order, deriv, x0 = 0) {
  const m = order + 1;
  const ATA = Array.from({ length: m }, () => new Array(m).fill(0));
  for (const x of offsets) {
    const p = [1];
    for (let k = 1; k < 2 * m; k++) p.push(p[k - 1] * (x - x0));
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) ATA[i][j] += p[i + j];
  }
  const e = new Array(m).fill(0);
  e[deriv] = 1;
  const c = solve(ATA, e); // (A^T A)^-1 的第 deriv 列
  let fact = 1;
  for (let k = 2; k <= deriv; k++) fact *= k;
  return offsets.map(x => {
    let s = 0, p = 1;
    for (let i = 0; i < m; i++) { s += c[i] * p; p *= (x - x0); }
    return s * fact;
  });
}

/**
 * Savitzky–Golay 平滑或求導。window 為奇數；邊界用同一個多項式在端點求值（不補零）。
 * deriv=0 平滑、1 一階導數、2 二階導數；dt 是取樣間隔（秒）。
 */
export function savgol(v, window, order, deriv = 0, dt = 1) {
  const n = v.length;
  let w = Math.min(window | 1, n % 2 ? n : n - 1);
  if (w < order + 2) w = Math.min(n, (order + 2) | 1);
  if (n < 3 || w < 3) return Float64Array.from(v);
  const h = w >> 1;
  const out = new Float64Array(n);
  const scale = Math.pow(dt, -deriv);
  const center = sgWeights(Array.from({ length: w }, (_, i) => i - h), order, deriv, 0);
  for (let i = h; i < n - h; i++) {
    let s = 0;
    for (let k = 0; k < w; k++) s += center[k] * v[i - h + k];
    out[i] = s * scale;
  }
  for (let i = 0; i < h && i < n; i++) {
    const offs = Array.from({ length: w }, (_, k) => k);
    const wl = sgWeights(offs, order, deriv, i);
    let s = 0, s2 = 0;
    for (let k = 0; k < w; k++) { s += wl[k] * v[k]; }
    out[i] = s * scale;
    const wr = sgWeights(offs, order, deriv, w - 1 - i);
    for (let k = 0; k < w; k++) { s2 += wr[k] * v[n - w + k]; }
    out[n - 1 - i] = s2 * scale;
  }
  return out;
}

/** 依取樣率決定 SG 視窗：約 spanSec 秒，至少 5、必為奇數。 */
export function sgWindowFor(fps, spanSec = 0.25) {
  let w = Math.round(fps * spanSec);
  if (w % 2 === 0) w += 1;
  return Math.max(5, w);
}

export function movingAverage(v, win) {
  const n = v.length, h = win >> 1, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) { s += v[k]; c++; }
    out[i] = s / c;
  }
  return out;
}

/** 最小平方直線 y = a + b x，回傳 {a, b, r2, n}。 */
export function linearFit(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; syy += ys[i] * ys[i]; }
  const den = n * sxx - sx * sx;
  if (n < 2 || Math.abs(den) < 1e-12) return { a: NaN, b: NaN, r2: NaN, n };
  const b = (n * sxy - sx * sy) / den;
  const a = (sy - b * sx) / n;
  const sst = syy - sy * sy / n;
  let sse = 0;
  for (let i = 0; i < n; i++) { const e = ys[i] - (a + b * xs[i]); sse += e * e; }
  return { a, b, r2: sst > 0 ? 1 - sse / sst : NaN, n };
}

/**
 * Hampel 去突波：某一點與鄰近中位數差太多（超過 k 倍的中位數絕對偏差，且超過 minAbs）就視為無效。
 * 回傳新陣列，突波處為 NaN（之後由 fillGaps 內插）。
 */
export function hampel(v, half = 3, k = 4, minAbs = 0) {
  const n = v.length, out = Array.from(v);
  const buf = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(v[i])) continue;
    buf.length = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (j !== i && Number.isFinite(v[j])) buf.push(v[j]);
    if (buf.length < 3) continue;
    const m = median(buf);
    const mad = median(buf.map(x => Math.abs(x - m))) * 1.4826;
    if (Math.abs(v[i] - m) > Math.max(minAbs, k * mad)) out[i] = NaN;
  }
  return out;
}
