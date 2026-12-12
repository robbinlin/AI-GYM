import { grayFrames, saveDebug } from './frames.mjs';
import { detectPlates } from '../js/core/plate.js';
import { loadPose, poseAt, hintFrom } from './pose_util.mjs';
const [file, out, tArg, poseFile] = process.argv.slice(2);
const start = Number(tArg ?? 0.5);
for await (const fr of grayFrames(file, { maxSide: 1280, start, duration: 0.2 })) {
  let opts = {}, hint = null;
  if (poseFile) {
    const pose = loadPose(poseFile);
    const pf = poseAt(pose, fr.t);
    hint = hintFrom(pf, fr.w / pose.width);
    opts = { hint: { x: hint.x, y: hint.y }, rMin: hint.bodyH * 0.05, rMax: hint.bodyH * 0.26, hintSigma: hint.bodyH * 0.16, hintReach: hint.bodyH * 0.35 };
  }
  const t0 = performance.now();
  const c = detectPlates(fr.gray, fr.w, fr.h, opts);
  const ms = performance.now() - t0;
  console.log(file.split('/').pop(), `${fr.w}x${fr.h}`, ms.toFixed(0) + 'ms', hint ? `hint=(${hint.x.toFixed(0)},${hint.y.toFixed(0)}) H=${hint.bodyH.toFixed(0)}` : '', c.slice(0, 5).map(p => `(${p.cx.toFixed(1)},${p.cy.toFixed(1)}) r=${p.r.toFixed(1)} rings=${p.rings.length} cov=${p.coverage.toFixed(2)} s=${p.score.toFixed(2)}`).join(' | '));
  const cols = [[255, 60, 60], [60, 255, 60], [60, 160, 255], [255, 220, 60], [255, 60, 255]];
  const marks = c.slice(0, 5).map((p, i) => ({ type: 'circle', cx: p.cx, cy: p.cy, r: p.r, color: cols[i] }));
  if (hint) marks.push({ type: 'dot', x: hint.x, y: hint.y, color: [255, 255, 255] });
  saveDebug(out, fr.gray, fr.w, fr.h, marks);
  break;
}
