// 測試「點一下槓片就找到圓」：在已知槓片位置的畫面上，模擬點在槓片上不同位置。
// 用法：node tools/try_tap.mjs <影片> <秒> <cx> <cy> <r> [debug]
// 座標是長邊 960 的分析解析度；r 是真正的外緣半徑（橢圓時給垂直半徑）。和 App 一樣另外抽 11 格當對照畫面。
import { grayFrames, probe } from './frames.mjs';
import { execFileSync } from 'node:child_process';
import { findAtTap } from '../js/core/plate-init.js';
const [file, tArg, cx, cy, r, dbg] = process.argv.slice(2);
const T = { cx: +cx, cy: +cy, r: +r };
const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
async function grab(maxSide, t) { for await (const g of grayFrames(file, { maxSide, start: Math.max(0, t - 0.001), duration: 0.2 })) return g; }
const times = [+tArg];
for (let i = 0; i < 11; i++) times.push(Math.min(dur - 0.1, (i / 10) * Math.max(0, dur - 0.15)));
const lo = [], hi = [];
for (const t of times) { lo.push(await grab(960, t)); hi.push(await grab(1280, t)); }
const prep = { W: lo[0].w, H: lo[0].h, samples: lo.map(g => ({ gray: g.gray })) };
if (hi[0].w > lo[0].w * 1.05) prep.hi = { W: hi[0].w, H: hi[0].h, k: hi[0].w / lo[0].w, grays: hi.map(g => g.gray) };
const rings = [[0, 1], [0.3, 8], [0.6, 8], [0.85, 8]];
const summary = [];
let ms = 0, count = 0;
for (const [f, n] of rings) {
  let ok = 0; const bad = [];
  for (let a = 0; a < n; a++) {
    const dx = f * Math.cos(a * Math.PI * 2 / n), dy = f * Math.sin(a * Math.PI * 2 / n);
    const t0 = performance.now();
    const c = findAtTap(prep, 0, { x: T.cx + dx * T.r, y: T.cy + dy * T.r }, { debug: !!dbg });
    ms += performance.now() - t0; count++;
    if (!c) { bad.push('沒找到'); continue; }
    const rr = c.ellipse ? c.ellipse.b : c.r, ccx = c.ellipse ? c.ellipse.cx : c.cx, ccy = c.ellipse ? c.ellipse.cy : c.cy;
    const dc = Math.hypot(ccx - T.cx, ccy - T.cy) / T.r, dr = rr / T.r - 1;
    if (dc < 0.1 && Math.abs(dr) < 0.06) ok++; else bad.push(`偏${(dc * 100).toFixed(0)}%/半徑${(dr * 100).toFixed(0)}%`);
  }
  summary.push(`離中心 ${f}r：${ok}/${n}${bad.length ? '（' + bad.join('、') + '）' : ''}`);
}
console.log(file.split('/').pop(), `${lo[0].w}x${lo[0].h}`, `平均 ${(ms / count).toFixed(0)} ms\n   ` + summary.join('\n   '));
