// 標記畫面的逐格（第 2 輪審查第 3 項）：純函式，Node 可測。
// 量到的幀率先對齊常見的幀率（差 5% 以內），逐格時跳到「格的中間」：WebM 的時間戳是整數毫秒，
// 跳到格的邊界時可能落在前一格的最後一毫秒，畫面不動、下一下又跳兩格。

export const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, 240];

/** 量到的幀率 → 最接近的常見幀率（差 5% 以內），否則原值；不合理的值回傳 null。 */
export function snapFps(f) {
  if (!Number.isFinite(f) || f < 5 || f > 1000) return null;
  let best = null, bd = Infinity;
  for (const c of COMMON_FPS) { const d = Math.abs(f - c) / c; if (d < bd) { bd = d; best = c; } }
  return bd <= 0.05 ? best : f;
}
/** 現在在 t 秒，往前或往後 n 格：回傳目標格的中間（秒，不小於 0）。fd：一格的秒數。 */
export function frameStepTarget(t, n, fd) {
  const k = Math.floor((t + 1e-6) / fd) + n;
  return Math.max(0, (k + 0.5) * fd);
}
/** 按鈕上的字：「1 格（1/60 秒）」；29.97、23.976 這類寫成 1/29.97。 */
export function frameLabel(fps) {
  if (!fps) return '1/30 秒';
  const s = Number.isInteger(fps) ? String(fps) : String(+fps.toFixed(3));
  return `1 格（1/${s} 秒）`;
}
