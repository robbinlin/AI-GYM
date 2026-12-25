// 一致性（規格 5.5）：同一段影片裡，球與球（揮與揮）之間的平均、標準差或全距，和量測雜訊下限比較。純函式。
const RANK = { low: 0, mid: 1, high: 2 };
/**
 * reps：[{ mq: { [key]: { value, conf } }, skip? }]；keys：要算的指標；noise：{ [key]: 雜訊下限（標準差） }
 * 只算信心「中」以上的次數。n ≥ 5 才給標準差；n = 3–4 只給全距；n < 3 不顯示。
 * 回傳 { [key]: { n, mean, sd, range: [lo, hi], noise, below（sd ≤ 下限）, varied（sd > 2 × 下限）, show } }
 */
export function consistency(reps, keys, noise = {}) {
  const out = {};
  for (const key of keys) {
    const vals = reps.filter(r => !r.skip).map(r => r.mq?.[key]).filter(q => q && q.value != null && Number.isFinite(q.value) && RANK[q.conf] >= RANK.mid).map(q => q.value);
    const n = vals.length;
    const nz = noise[key] ?? null;
    if (n < 3) { out[key] = { n, mean: null, sd: null, range: null, noise: nz, below: null, varied: null, show: false }; continue; }
    const mean = vals.reduce((a, b) => a + b, 0) / n;
    const sd = n >= 5 ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
    const range = [Math.min(...vals), Math.max(...vals)];
    const below = sd != null && nz != null ? sd <= nz : null;
    const varied = sd != null && nz != null ? sd > 2 * nz : null;
    out[key] = { n, mean, sd, range, noise: nz, below, varied, show: true };
  }
  return out;
}
