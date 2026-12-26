// 網球的對照模組（shared-compare 的「和網球逐項相同」檢查用）。不是測試檔。
import * as C from '../../js/sports/tennis/compare.js';
import { bandSide, fmtValue } from '../../js/sports/tennis/metrics.js';
import { analyzeTennis } from '../../js/sports/tennis/session.js';
import { makeTennisRaw } from '../../js/sports/tennis/demo.js';

export const tennisRef = {
  verdict: C.verdict, NOISE_FLOOR: C.NOISE_FLOOR, SIGMA0: C.SIGMA0, gapOf: C.gapOf, bandSide, fmtValue, ANGLE_SENSITIVE: C.ANGLE_SENSITIVE,
  camDiff: C.camDiff, ALGO_DEFS: C.ALGO_DEFS, metricChanged: C.metricChanged, syncRange: C.syncRange, makeClip: C.makeClip, motionFromClip: C.motionFromClip,
  analyzeTennis, makeTennisRaw,
};
