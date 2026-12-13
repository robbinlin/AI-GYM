// 整段追蹤測試：自動（雙格動態）或手動指定初始槓片，輸出軌跡 JSON 與疊圖聯絡表。
// 用法：node tools/try_track.mjs <影片> <pose.json> <輸出前綴> [cx,cy,r,t]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { grayFrames, saveDebug } from './frames.mjs';
import { findPlateByMotion, detectPlates } from '../js/core/plate.js';
import { makeTemplate, matchTemplate, createPlateTracker } from '../js/core/ncc.js';
import { loadPose, LM } from './pose_util.mjs';
const [file, poseFile, out, manual] = process.argv.slice(2);
const pose = loadPose(poseFile);
const fr = pose.frames.filter(f => f.lm);
const wrist = f => { const l = f.lm; const wl = l[LM.lwr][3] + 0.05, wr = l[LM.rwr][3] + 0.05; return { x: (l[LM.lwr][0] * wl + l[LM.rwr][0] * wr) / (wl + wr), y: (l[LM.lwr][1] * wl + l[LM.rwr][1] * wr) / (wl + wr) }; };
const heights = fr.map(f => Math.max(f.lm[LM.lank][1], f.lm[LM.rank][1]) - f.lm[LM.nose][1]).sort((a, b) => a - b);
const bodyH0 = heights[Math.floor(heights.length * 0.9)];
async function grab(t) { for await (const g of grayFrames(file, { maxSide: 1280, start: Math.max(0, t - 0.001), duration: 0.2 })) return g; }
let init, tInit;
if (manual) {
  const [cx, cy, r, t] = manual.split(',').map(Number);
  const F = await grab(t);
  const c = detectPlates(F.gray, F.w, F.h, { hint: { x: cx, y: cy }, hintReach: r * 0.5, hintSigma: r * 0.3, rMin: r * 0.8, rMax: r * 1.25, minCover: 0.4, fill: 0.35 });
  init = c[0] ?? { cx, cy, r, rings: [r], coverage: 0 };
  console.log('manual init → refined', c[0] ? `(${c[0].cx.toFixed(1)},${c[0].cy.toFixed(1)}) r=${c[0].r.toFixed(1)} cov=${c[0].coverage.toFixed(2)}` : 'no circle; using given');
  tInit = t;
} else {
  let top = fr[0], bot = fr[0];
  for (const f of fr) { if (wrist(f).y < wrist(top).y) top = f; if (wrist(f).y > wrist(bot).y) bot = f; }
  const A = await grab(top.t), B = await grab(bot.t);
  const k = A.w / pose.width;
  const ha = wrist(top), hb = wrist(bot);
  const res = findPlateByMotion({ gray: A.gray, hint: { x: ha.x * k, y: ha.y * k } }, { gray: B.gray, hint: { x: hb.x * k, y: hb.y * k } }, { w: A.w, h: A.h, bodyH: bodyH0 * k, verify: (fa, fb, c, pred, search) => matchTemplate(fb.gray, A.w, A.h, makeTemplate(fa.gray, A.w, A.h, c.cx, c.cy, c.r), pred.x, pred.y, search) });
  if (!res.plate || !res.confident) { console.log('auto init failed'); process.exit(2); }
  init = res.plate; tInit = res.frame === 'b' ? bot.t : top.t;
}
// 從初始影格往後追，再從初始影格往前追（倒著處理），兩段接起來
const all = [];
for await (const g of grayFrames(file, { maxSide: 1280 })) all.push(g);
let i0 = 0, bd = 1e9;
all.forEach((g, i) => { const d = Math.abs(g.t - tInit); if (d < bd) { bd = d; i0 = i; } });
const W = all[0].w, H = all[0].h;
const samples = new Array(all.length);
const t0 = performance.now();
for (const dir of [1, -1]) {
  const trk = createPlateTracker(all[i0].gray, W, H, init);
  if (dir === 1) samples[i0] = { t: all[i0].t, x: init.cx, y: init.cy, conf: 1, found: true };
  for (let i = i0 + dir; i >= 0 && i < all.length; i += dir) {
    const r = trk.track(all[i].gray, W, H);
    samples[i] = { t: all[i].t, x: r.cx, y: r.cy, conf: r.conf, found: r.found, mode: r.mode };
  }
}
const ms = (performance.now() - t0) / all.length;
const found = samples.filter(s => s.found).length;
console.log(`${file.split('/').pop()}: frames=${all.length} found=${found} (${(found / all.length * 100).toFixed(0)}%) modes=${['rim','anchor','flow','lost'].map(m => m + ':' + samples.filter(s => s.mode === m).length).join(' ')} meanConf=${(samples.reduce((a, s) => a + s.conf, 0) / all.length).toFixed(2)} ${ms.toFixed(1)}ms/frame r=${init.r.toFixed(1)}`);
fs.writeFileSync(out + '.track.json', JSON.stringify({ file, w: W, h: H, r: init.r, init, tInit, fps: pose.fps, samples }));
// 聯絡表：每隔幾格一張，畫出追蹤到的圓與到目前為止的軌跡
const step = Math.max(1, Math.floor(all.length / 12));
const tiles = [];
for (let i = 0, k = 0; i < all.length && k < 12; i += step, k++) {
  const s = samples[i];
  const marks = [];
  for (let j = 0; j <= i; j++) if (samples[j].found) marks.push({ type: 'dot', x: samples[j].x, y: samples[j].y, color: [80, 220, 255] });
  if (s.found) marks.push({ type: 'circle', cx: s.x, cy: s.y, r: init.r, color: [255, 60, 60] });
  const f = `${out}_t${k}.jpg`;
  saveDebug(f, all[i].gray, W, H, marks);
  tiles.push(f);
}
const inputs = tiles.flatMap(f => ['-i', f]);
const lay = tiles.map((_, i) => `[${i}:v]scale=426:-1[v${i}]`).join(';') + ';' + tiles.map((_, i) => `[v${i}]`).join('') + `xstack=inputs=${tiles.length}:layout=${tiles.map((_, i) => `${(i % 4) * 426}_${Math.floor(i / 4) * Math.round(426 * H / W)}`).join('|')}`;
execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', lay, '-q:v', '5', out + '_sheet.jpg']);
for (const f of tiles) fs.unlinkSync(f);
