// 擊球聲音的尖峰（規格 11.5 第 3 項「聲音」）。純函式，不碰 DOM／Web Audio：瀏覽器端解碼成單聲道 Float32Array 後交給這裡。
// 做法：二階差分當高通（擊球聲是清脆的高頻，講話與觀眾聲多在低頻）→ 每 5 ms 一格的 RMS 包絡（dB）
// → 減掉前後 0.2 秒的中位數 → 高出門檻的局部最大值就是尖峰；相距不到 0.12 秒的尖峰只留最強的一個。
// 一次走過全部樣本（O(n)），之後只在 5 ms 一格的包絡上做事，5 分鐘、48 kHz 的聲音在瀏覽器裡約幾十毫秒。

export const AUDIO_DEFAULTS = {
  hopSec: 0.005,       // 包絡一格的長度
  medianSec: 0.2,      // 中位數視窗（以尖峰為中心）
  thresholdDb: 12,     // 高出中位數至少這麼多分貝
  mergeSec: 0.12,      // 相距更近的尖峰合併（留最強的）
  floorDb: -75,        // 包絡低於這個（幾乎靜音）不算
  stride: 1,           // 算能量時每幾個樣本取一個（>1＝降取樣，省時間；高通仍在原取樣率上做）
};

/**
 * 找擊球聲的尖峰。samples：單聲道 Float32Array（或一般陣列），sampleRate：每秒樣本數。
 * opts：見 AUDIO_DEFAULTS，另有 t0（第一個樣本對應的影片秒數，預設 0）。
 * 回傳 [{ t（秒）, strength（高出中位數的分貝數）}]，依時間排序。
 */
export function audioOnsets(samples, sampleRate, opts = {}) {
  const o = { ...AUDIO_DEFAULTS, ...opts };
  const n = samples ? samples.length : 0;
  if (!n || !(sampleRate > 0)) return [];
  const hop = Math.max(1, Math.round(sampleRate * o.hopSec));
  const stride = Math.max(1, Math.floor(o.stride));
  const m = Math.floor((n - 2) / hop);
  if (m < 3) return [];
  // 1. 高通（二階差分）＋每格 RMS → dB
  const le = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0, c = 0;
    const a = i * hop + 2, b = a + hop;
    for (let k = a; k < b; k += stride) {
      const y = samples[k] - 2 * samples[k - 1] + samples[k - 2];
      s += y * y; c++;
    }
    le[i] = 10 * Math.log10(s / c + 1e-12);
  }
  // 2. 以每一格為中心的移動中位數（視窗內維持一個排好序的陣列，進一格出一格）
  const W = Math.max(3, 2 * Math.round(o.medianSec / o.hopSec / 2) + 1), h = (W - 1) / 2;
  const at = (i) => le[i < 0 ? 0 : i >= m ? m - 1 : i];
  const win = [];
  for (let i = -h; i <= h; i++) win.push(at(i));
  win.sort((a, b) => a - b);
  const pos = (v) => { let lo = 0, hi = win.length; while (lo < hi) { const md = (lo + hi) >> 1; if (win[md] < v) lo = md + 1; else hi = md; } return lo; };
  const on = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    on[i] = le[i] - win[h];
    // 往右移一格：拿掉 at(i − h)，放進 at(i + h + 1)
    win.splice(pos(at(i - h)), 1);
    const v = at(i + h + 1);
    win.splice(pos(v), 0, v);
  }
  // 3. 局部最大值、門檻、合併
  const out = [];
  for (let i = 1; i < m - 1; i++) {
    const v = on[i];
    if (!(v >= o.thresholdDb) || !(v >= on[i - 1] && v > on[i + 1]) || le[i] < o.floorDb) continue;   // le＝10·log10(均方)＝20·log10(RMS)
    const t = (o.t0 || 0) + (i * hop + hop / 2 + 2) / sampleRate;
    const last = out[out.length - 1];
    if (last && t - last.t < o.mergeSec) { if (v > last.strength) { last.t = t; last.strength = v; } }
    else out.push({ t, strength: v });
  }
  return out.map(x => ({ t: +x.t.toFixed(4), strength: +x.strength.toFixed(2) }));
}
