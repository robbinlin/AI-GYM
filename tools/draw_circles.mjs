// 在影片某一格畫上數個圓，用來目視比較半徑：node tools/draw_circles.mjs <影片> <t> <輸出> cx,cy,r [cx,cy,r…]（座標以長邊 1280 計）
import { grayFrames, saveDebug } from './frames.mjs';
const [file, t, out, ...cs] = process.argv.slice(2);
for await (const g of grayFrames(file, { maxSide: 1280, start: Math.max(0, Number(t) - 0.001), duration: 0.2 })) {
  const cols = [[255, 40, 40], [60, 255, 90], [80, 160, 255]];
  saveDebug(out, g.gray, g.w, g.h, cs.map((c, i) => { const [cx, cy, r] = c.split(',').map(Number); return { type: 'circle', cx, cy, r, color: cols[i % 3] }; }));
  break;
}
