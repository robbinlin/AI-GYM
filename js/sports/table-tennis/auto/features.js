// 每個聲音尖峰的特徵（規格 7.3 第 2 步）：尖峰之後 20 ms 的樣本 → 三個頻帶（0.5–2、2–5、5–10 kHz）的能量比、
// 頻譜重心、能量掉 20 dB 的時間。純函式（Node 可測）。取樣率低於 16 kHz 時只算得到的頻帶，kindsUsable 交給呼叫端設成 false。

export const FEAT_DEFAULTS = {
  winSec: 0.02,        // 特徵視窗：尖峰之後 20 ms
  preSec: 0.002,       // 從尖峰前 2 ms 開始（尖峰時刻是包絡格的中心，起音可能更早一點）
  decayWinSec: 0.06,   // 量衰減的最長時間
  bands: [[500, 2000], [2000, 5000], [5000, 10000]],
  minRate: 16000,
};

/** 原地 radix-2 FFT（re、im 長度是 2 的次方）。 */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/**
 * 一個尖峰的特徵。samples：單聲道；t：尖峰的秒數（和 t0 同一個時間軸）。
 * 回傳 { bands: [比例…]（只含取樣率允許的頻帶）, centroid（Hz）, decayMs, vec（給分群的數值向量）} 或 null（樣本不夠）。
 */
export function onsetFeatures(samples, sampleRate, t, t0 = 0, opts = {}) {
  const o = { ...FEAT_DEFAULTS, ...opts };
  const i0 = Math.round((t - t0 - o.preSec) * sampleRate);
  const nWin = Math.round(o.winSec * sampleRate);
  if (i0 < 1 || i0 + nWin + 1 >= samples.length) return null;
  let N = 1; while (N < nWin) N <<= 1;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let k = 0; k < nWin; k++) {
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * k / (nWin - 1));   // Hann
    re[k] = samples[i0 + k] * w;
  }
  fft(re, im);
  const df = sampleRate / N, nyq = sampleRate / 2;
  let tot = 0, cen = 0;
  const pw = new Float64Array(N / 2);
  for (let k = 1; k < N / 2; k++) { const p = re[k] * re[k] + im[k] * im[k]; pw[k] = p; const f = k * df; if (f >= o.bands[0][0] && f <= Math.min(nyq, o.bands[o.bands.length - 1][1])) { tot += p; cen += p * f; } }
  const bands = [];
  for (const [lo, hi] of o.bands) {
    if (lo >= nyq) break;
    let s = 0;
    for (let k = Math.ceil(lo / df); k <= Math.min(N / 2 - 1, Math.floor(Math.min(hi, nyq) / df)); k++) s += pw[k];
    bands.push(tot > 0 ? s / tot : 0);
  }
  const centroid = tot > 0 ? cen / tot : 0;
  // 衰減：1 ms 一格的 RMS，從最大值往後找掉 20 dB 的時間
  const hop = Math.max(1, Math.round(sampleRate * 0.001));
  const nD = Math.min(Math.round(o.decayWinSec * sampleRate), samples.length - i0 - 1);
  let peak = 0, peakAt = 0;
  const env = [];
  for (let a = 0; a + hop <= nD; a += hop) {
    let s = 0; for (let k = 0; k < hop; k++) { const y = samples[i0 + a + k]; s += y * y; }
    const v = s / hop; env.push(v);
    if (v > peak) { peak = v; peakAt = env.length - 1; }
  }
  let decayMs = env.length;
  for (let k = peakAt; k < env.length; k++) if (env[k] <= peak / 100) { decayMs = k - peakAt; break; }   // 能量掉 20 dB＝1/100
  const lg = (x) => Math.log10(Math.max(1e-6, x));
  const vec = [...bands.map(lg), centroid / 1000, Math.log10(1 + decayMs)];
  return { bands, centroid, decayMs, vec };
}

/** 一串尖峰的特徵（就地加上 feat 欄位，回傳同一個陣列）。kindsUsable 是取樣率允不允許分類。 */
export function addFeatures(onsets, samples, sampleRate, t0 = 0, opts = {}) {
  for (const on of onsets) on.feat = onsetFeatures(samples, sampleRate, on.t, t0, opts)?.vec ?? null;
  return { onsets, kindsUsable: sampleRate >= (opts.minRate ?? FEAT_DEFAULTS.minRate) };
}
