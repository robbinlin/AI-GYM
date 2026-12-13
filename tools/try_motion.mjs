// 測試「雙格動態」找槓片＋整段追蹤。依姿勢資料挑手腕最高與最低的兩格。
import fs from 'node:fs';
import { grayFrames, saveDebug } from './frames.mjs';
import { findPlateByMotion } from '../js/core/plate.js';
import { makeTemplate, matchTemplate, createAppearanceTracker } from '../js/core/ncc.js';
import { loadPose, LM } from './pose_util.mjs';
const [file, poseFile, out, mode] = process.argv.slice(2);
const pose = loadPose(poseFile);
const fr = pose.frames.filter(f => f.lm);
const wrist = f => { const l = f.lm; const wl = l[LM.lwr][3] + 0.05, wr = l[LM.rwr][3] + 0.05; return { x: (l[LM.lwr][0] * wl + l[LM.rwr][0] * wr) / (wl + wr), y: (l[LM.lwr][1] * wl + l[LM.rwr][1] * wr) / (wl + wr) }; };
const heights = fr.map(f => Math.max(f.lm[LM.lank][1], f.lm[LM.rank][1]) - f.lm[LM.nose][1]).sort((a, b) => a - b);
const bodyH0 = heights[Math.floor(heights.length * 0.9)];
let top = fr[0], bot = fr[0];
for (const f of fr) { if (wrist(f).y < wrist(top).y) top = f; if (wrist(f).y > wrist(bot).y) bot = f; }
async function grab(t) { for await (const g of grayFrames(file, { maxSide: 1280, start: Math.max(0, t - 0.001), duration: 0.2 })) return g; }
const A = await grab(top.t), B = await grab(bot.t);
const k = A.w / pose.width;
const ha = wrist(top), hb = wrist(bot);
const t0 = performance.now();
const res = findPlateByMotion({ gray: A.gray, hint: { x: ha.x * k, y: ha.y * k } }, { gray: B.gray, hint: { x: hb.x * k, y: hb.y * k } }, {
  w: A.w, h: A.h, bodyH: bodyH0 * k,
  verify: (fa, fb, c, pred, search) => matchTemplate(fb.gray, A.w, A.h, makeTemplate(fa.gray, A.w, A.h, c.cx, c.cy, c.r), pred.x, pred.y, search),
});
const ms = performance.now() - t0;
const fmt = p => `(${p.cx.toFixed(1)},${p.cy.toFixed(1)}) r=${p.r.toFixed(1)} rings=${p.rings.length} cov=${p.coverage.toFixed(2)} s=${p.score.toFixed(2)}`;
console.log(file.split('/').pop(), `top t=${top.t.toFixed(2)} bot t=${bot.t.toFixed(2)} wristΔ=(${((hb.x - ha.x) * k).toFixed(0)},${((hb.y - ha.y) * k).toFixed(0)})px bodyH=${(bodyH0 * k).toFixed(0)} ${ms.toFixed(0)}ms`);
console.log('  cands:', res.candidates.slice(0, 8).map(c => c.frame + fmt(c)).join(' | '));
console.log('  =>', res.plate ? fmt(res.plate) + ` frame=${res.frame} ncc=${res.ncc.toFixed(2)} moved=(${res.moved.x.toFixed(0)},${res.moved.y.toFixed(0)}) score=${res.score.toFixed(2)} confident=${res.confident}` : 'NOT FOUND');
if (out) {
  const F = res.frame === 'b' ? B : A, G = res.frame === 'b' ? A : B;
  const marks = res.plate ? [{ type: 'circle', cx: res.plate.cx, cy: res.plate.cy, r: res.plate.r, color: [255, 40, 40] }] : [];
  saveDebug(out + '_A.jpg', F.gray, F.w, F.h, marks);
  saveDebug(out + '_B.jpg', G.gray, G.w, G.h, res.plate && res.moved ? [{ type: 'circle', cx: res.plate.cx + res.moved.x, cy: res.plate.cy + res.moved.y, r: res.plate.r, color: [255, 40, 40] }] : []);
}
