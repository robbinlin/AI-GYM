// 其他槓鈴動作：只有速度（重構前 session.js 給深蹲以外動作的那一段，搬到這裡，文字不變）。
import { detectReps } from '../reps.js';
import { repPoseMetrics, wristCenter } from '../pose-metrics.js';
import { speedOnlyDiagnose, GUIDE_COMMON } from './common.js';

export default {
  id: 'other',
  name: '槓鈴動作',
  label: '其他槓鈴動作（只有速度）',
  kind: 'rep',
  release: 'full',
  minRomM: 0.10,
  v1rm: 0.30,
  smoothSec: undefined,
  capabilities: { poseDiag: false, repScore: false, poseOnly: false, live: false, lvp: true, footRef: false, poseTable: null },
  barAnchor: (lm) => wristCenter(lm),
  tracker: { searchR: null },
  guide: [...GUIDE_COMMON, '槓片從動作開始到結束都要看得到。'],
  thresholds: {},
  segment: (k, opts = {}) => detectReps(k, { minRomM: opts.minRomM ?? 0.10 }),
  poseMetrics: (series, reps, opts = {}) => repPoseMetrics(series, reps, opts.bar && opts.pxPerM ? { bar: opts.bar, pxPerM: opts.pxPerM } : {}),
  diagnose: (reps, pose, ctx) => speedOnlyDiagnose(reps, pose, ctx),
  score: null,
  csv: null,
  summary: null,
  demo: null,
};
