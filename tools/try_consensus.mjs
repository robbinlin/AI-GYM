// 探索用：每一格抽樣畫面各自找圓（用位移最大的另一格當「會動的邊緣」參考），列出相對手腕的位置，看跨格是否一致。
// node tools/try_consensus.mjs <影片> <pose.json> [N]
import { grayFrames } from './frames.mjs';
import { detectPlates } from '../js/core/plate.js';
import { bodyHeightPx, wristCenter, analyzeView, SIDE_INDEX } from '../js/core/pose-metrics.js';
import { loadPose, poseAt } from './pose_util.mjs';
const [file, poseFile, nArg] = process.argv.slice(2);
const N = Number(nArg || 12), HI = Number(process.env.HI || 1280);
const pose = loadPose(poseFile);
const dur = pose.frames[pose.frames.length - 1].t;
const S = [];
let W, H;
for (let i = 0; i < N; i++) {
  const t = (i / (N - 1)) * Math.max(0, dur - 0.05);
  for await (const g of grayFrames(file, { maxSide: HI, start: Math.max(0, t - 0.001), duration: 0.2 })) {
    W = g.w; H = g.h;
    const pf = poseAt(pose, t), k = g.w / pose.width;
    S.push({ t, gray: g.gray, lm: pf ? pf.lm.map(p => [p[0] * k, p[1] * k, p[2], p[3]]) : null });
    break;
  }
}
const bodyH = bodyHeightPx(S.filter(s => s.lm));
const view = analyzeView(S); const SH = SIDE_INDEX[view.side].sh;
console.log(file.split('/').pop(), `${W}x${H} bodyH=${bodyH.toFixed(0)} side=${view.side}`);
for (let i = 0; i < S.length; i++) {
  if (!S[i].lm) continue;
  const wi = wristCenter(S[i].lm);
  let j = -1, bd = 0;
  for (let q = 0; q < S.length; q++) { if (!S[q].lm) continue; const wq = wristCenter(S[q].lm); const d = Math.hypot(wq.x - wi.x, wq.y - wi.y); if (d > bd) { bd = d; j = q; } }
  const t0 = performance.now();
  const c = detectPlates(S[i].gray, W, H, { rMin: bodyH * 0.08, rMax: bodyH * 0.36, hint: wi, hintReach: bodyH * 0.5, hintSigma: bodyH * 0.25, ref: bd > bodyH * 0.08 ? S[j].gray : undefined, minCover: 0.5, fill: 0.4, maxCandidates: 6, peakCount: 30 });
  console.log(` s${i} t=${S[i].t.toFixed(2)} ref=${bd > bodyH * 0.08 ? j : '-'} Δ=${bd.toFixed(0)} ${(performance.now() - t0).toFixed(0)}ms |`, c.map(q => `(${(q.cx - S[i].lm[SH][0]).toFixed(0)},${(q.cy - S[i].lm[SH][1]).toFixed(0)})r${q.r.toFixed(0)}c${q.coverage.toFixed(2)}`).join(' '), ' sh=', S[i].lm[SH][0].toFixed(0), S[i].lm[SH][1].toFixed(0));
}
