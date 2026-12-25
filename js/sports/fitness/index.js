// 體能檢測純計算的入口：依測驗代號分派（規格第 4 節）。
import { analyzeSts, createStsCounter, STS_DEFAULTS } from './sts.js';
import { analyzeTug, TUG_DEFAULTS } from './tug.js';
import { analyzeSls, createSlsCounter, SLS_DEFAULTS } from './sls.js';
import { analyzePushup, createPushupCounter, PUSHUP_DEFAULTS } from './pushup.js';
import { analyzePullup, createPullupCounter, estimateBar, PULLUP_DEFAULTS } from './pullup.js';

export { analyzeSts, createStsCounter, analyzeTug, analyzeSls, createSlsCounter, analyzePushup, createPushupCounter, analyzePullup, createPullupCounter, estimateBar };
export const DEFAULTS = { sts30: STS_DEFAULTS, tug: TUG_DEFAULTS, sls: SLS_DEFAULTS, pushup: PUSHUP_DEFAULTS, pullup: PULLUP_DEFAULTS };

/** analyze(test, frames, opts) → result（規格第 4 節的格式）。 */
export function analyze(test, frames, opts = {}) {
  switch (test) {
    case 'sts30': return analyzeSts(frames, opts);
    case 'tug': return analyzeTug(frames, opts);
    case 'sls': return analyzeSls(frames, opts);
    case 'pushup': return analyzePushup(frames, opts);
    case 'pullup': return analyzePullup(frames, opts);
    default: throw new RangeError(`不認得的測驗：${test}`);
  }
}
/** 逐格版本（即時模式）；起身行走沒有即時模式。 */
export function createCounter(test, opts = {}) {
  switch (test) {
    case 'sts30': return createStsCounter(opts);
    case 'sls': return createSlsCounter(opts);
    case 'pushup': return createPushupCounter(opts);
    case 'pullup': return createPullupCounter(opts);
    default: throw new RangeError(`${test} 沒有即時模式`);
  }
}
