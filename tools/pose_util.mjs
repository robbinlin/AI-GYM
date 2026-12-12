// 測試用：從 pose JSON 取手腕提示與身高像素
import fs from 'node:fs';
export function loadPose(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
export const LM = { nose: 0, lsh: 11, rsh: 12, lel: 13, rel: 14, lwr: 15, rwr: 16, lhip: 23, rhip: 24, lkn: 25, rkn: 26, lank: 27, rank: 28, lheel: 29, rheel: 30, ltoe: 31, rtoe: 32 };
export function poseAt(pose, t) {
  let best = null, bd = 1e9;
  for (const f of pose.frames) { if (!f.lm) continue; const d = Math.abs(f.t - t); if (d < bd) { bd = d; best = f; } }
  return best;
}
export function hintFrom(frame, scale = 1) {
  const l = frame.lm;
  const wr = [(l[LM.lwr][0] + l[LM.rwr][0]) / 2, (l[LM.lwr][1] + l[LM.rwr][1]) / 2];
  const ankY = Math.max(l[LM.lank][1], l[LM.rank][1]);
  const bodyH = Math.abs(ankY - l[LM.nose][1]);
  return { x: wr[0] * scale, y: wr[1] * scale, bodyH: bodyH * scale };
}
