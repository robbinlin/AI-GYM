// 背蹲舉：既有的速度＋姿勢診斷＋逐下評語。規則本身在 diagnose.js、rep-score.js（不搬），這裡只把它們掛到動作模組上。
import { detectReps } from '../reps.js';
import { repPoseMetrics, wristCenter, SIDE_INDEX } from '../pose-metrics.js';
import { diagnoseSquat, THRESHOLDS } from '../diagnose.js';
import { scoreRep } from '../rep-score.js';
import { makeDemoRaw } from '../demo.js';
import { GUIDE_COMMON } from './common.js';

export default {
  id: 'squat',
  name: '背蹲舉',
  label: '背蹲舉（速度＋姿勢診斷）',
  kind: 'rep',
  release: 'full',
  minRomM: 0.15,
  v1rm: 0.30,
  smoothSec: undefined,           // buildKinematics 的預設（0.25 秒）
  capabilities: { poseDiag: true, repScore: true, poseOnly: true, live: true, lvp: true, footRef: true, poseTable: 'depth' },
  /** 背蹲舉時槓鈴架在肩上，而且手常被槓片擋住、手腕關節點會亂飄，所以用靠近鏡頭那一側的肩膀。 */
  barAnchor(lm, side) {
    if (side) { const p = lm[SIDE_INDEX[side].sh]; return { x: p[0], y: p[1] }; }
    return wristCenter(lm);
  },
  tracker: { searchR: null },
  guide: [...GUIDE_COMMON, '鏡頭約在髖部高度、距離 3–4 公尺，全身和槓片都要入鏡。', '建議 60 fps；30 fps 也可以。'],
  thresholds: THRESHOLDS,
  segment: (k, opts = {}) => detectReps(k, { minRomM: opts.minRomM ?? 0.15 }),
  poseMetrics: (series, reps, opts = {}) => repPoseMetrics(series, reps, opts.bar && opts.pxPerM ? { bar: opts.bar, pxPerM: opts.pxPerM } : {}),
  diagnose: (reps, pose, ctx) => diagnoseSquat(reps, pose, ctx),
  score: (rep, pose, ctx) => scoreRep(rep, pose, ctx),
  csv: null,
  summary: null,
  demo: () => makeDemoRaw(),
};
