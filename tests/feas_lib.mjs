// 可行性研究（docs/feasibility/PLAN.md）共用的計算：頻帶濾波、抖動、已知軌跡的回收。純函式，Node 直接跑。
// 只處理數字；公開影片的關節點與結果檔都放版本庫以外的暫存資料夾。

export const J = { nose: 0, lear: 7, rear: 8, lsho: 11, rsho: 12, lelb: 13, relb: 14, lwri: 15, rwri: 16, lhip: 23, rhip: 24, lkne: 25, rkne: 26, lank: 27, rank: 28 };
export const JOINTS = Object.keys(J);

export function mean(a) { let s = 0; for (const v of a) s += v; return s / a.length; }
export function sd(a) { const m = mean(a); let s = 0; for (const v of a) s += (v - m) ** 2; return Math.sqrt(s / Math.max(1, a.length - 1)); }
export function median(a) { const b = [...a].sort((x, y) => x - y); const n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : NaN; }
export function pct(a, p) { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : NaN; }

/** 去掉線性趨勢 */
export function detrend(v) {
  const n = v.length; if (n < 2) return v.slice();
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += v[i]; sxx += i * i; sxy += i * v[i]; }
  const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n;
  return v.map((y, i) => y - a - b * i);
}

/** 頻帶濾波（先去趨勢，DFT 後只留 [lo, hi] Hz，再反轉換）。N 到幾千格都夠快。 */
export function bandpass(v, fps, lo = 0.3, hi = 8) {
  const x = detrend(v), n = x.length;
  const out = new Float64Array(n);
  const kmax = Math.floor(n / 2);
  for (let k = 1; k <= kmax; k++) {
    const f = k * fps / n;
    if (f < lo || f > hi) continue;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const a = 2 * Math.PI * k * i / n; re += x[i] * Math.cos(a); im -= x[i] * Math.sin(a); }
    const w = (k === n / 2) ? 1 : 2;
    for (let i = 0; i < n; i++) { const a = 2 * Math.PI * k * i / n; out[i] += w * (re * Math.cos(a) - im * Math.sin(a)) / n; }
  }
  return Array.from(out);
}

/** 量到的序列對已知軌跡：增益（迴歸斜率）、相關係數。兩者都先去趨勢。 */
export function recover(meas, truth) {
  const m = detrend(meas), t = detrend(truth);
  const mm = mean(m), mt = mean(t);
  let c = 0, vt = 0, vm = 0;
  for (let i = 0; i < m.length; i++) { c += (m[i] - mm) * (t[i] - mt); vt += (t[i] - mt) ** 2; vm += (m[i] - mm) ** 2; }
  return { gain: c / vt, r: c / Math.sqrt(vt * vm) };
}

/** 把關節點序列（可能有 null）補齊：缺的格用前後線性內插；缺太多（>20%）回 null。 */
export function series(frames, j, axis = 0, minVis = 0) {
  const raw = frames.map(f => (f.lm && f.lm[j] && f.lm[j][3] >= minVis) ? f.lm[j][axis] : null);
  const ok = raw.filter(v => v != null).length;
  if (ok < 0.8 * raw.length || ok < 4) return null;
  const v = raw.slice();
  let last = -1;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    if (last < 0) for (let k = 0; k < i; k++) v[k] = v[i];
    else for (let k = last + 1; k < i; k++) v[k] = v[last] + (v[i] - v[last]) * (k - last) / (i - last);
    last = i;
  }
  for (let k = last + 1; k < v.length; k++) v[k] = v[last];
  return v;
}

/** 身高（像素）：腳踝最低點到鼻子 ×1.1（頭頂到鼻子約身高的一成）；取 90 百分位。 */
export function statureOf(frames) {
  const hs = [];
  for (const f of frames) if (f.lm) hs.push(Math.max(f.lm[J.lank][1], f.lm[J.rank][1]) - f.lm[J.nose][1]);
  return hs.length ? pct(hs, 0.9) * 1.1 : NaN;
}

/** 白雜訊檢查：每 n 格平均後標準差縮小幾倍（白雜訊約 √n）。 */
export function averagingGain(v, n) {
  const x = detrend(v); const avg = [];
  for (let i = 0; i + n <= x.length; i += n) avg.push(mean(x.slice(i, i + n)));
  return sd(x) / sd(avg);
}

export function fmt(v, d = 2) { return Number.isFinite(v) ? v.toFixed(d) : '—'; }
