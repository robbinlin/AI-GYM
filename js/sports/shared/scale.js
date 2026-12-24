// 比例尺：畫面上兩點＋實際距離 → 每像素幾公尺。平台共用的純計算模組（Node 可測、不碰 DOM）。

/**
 * p1、p2：{ x, y }（分析解析度的像素）；meters：兩點的實際距離（公尺，> 0）。
 * 回傳 { mPerPx, angleDeg, px }；angleDeg 是兩點連線相對水平的角度（−90°～90°，畫面向下為正 y，所以往右下為正）。
 * 兩點重合、距離不是正數時丟出 RangeError。
 */
export function scaleFromTwoPoints(p1, p2, meters) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const px = Math.hypot(dx, dy);
  if (!Number.isFinite(px) || px < 1e-6) throw new RangeError('兩個點重疊，量不出比例尺。');
  if (!Number.isFinite(meters) || meters <= 0) throw new RangeError('實際距離要是大於 0 的數字。');
  let angleDeg = Math.atan2(dy, dx) * 180 / Math.PI;
  if (angleDeg > 90) angleDeg -= 180;
  else if (angleDeg <= -90) angleDeg += 180;
  return { mPerPx: meters / px, angleDeg, px };
}
