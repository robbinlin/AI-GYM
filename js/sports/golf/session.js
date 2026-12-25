// 高爾夫分析的整合：raw → res（規格第 8 節）。純函式，不碰 DOM。
import { analyzeSwing, swingCsv } from '../swing/session.js';
import { findSwings, swingAt } from './swing.js';
import { METRICS, NOISE_SD, golfMetrics } from './metrics.js';
import { golfDiagnose, golfSummary, JUDGE_MODE } from './diagnose.js';

export const ALGO = 'gf-1';
export const EVENTS = [
  { key: 'AD', name: '準備' }, { key: 'TA', name: '起桿' }, { key: 'TOP', name: '上桿頂點' }, { key: 'IMP', name: '估計擊球' }, { key: 'FIN', name: '收桿' },
];
export const VIEWS = [{ key: 'front', name: '正面（面對胸口）' }, { key: 'side', name: '後方沿目標線' }];
export const GOLF_DEF = {
  sport: 'golf', algo: ALGO, judgeMode: JUDGE_MODE, metrics: METRICS, events: EVENTS, noise: NOISE_SD, mainEvent: 'IMP', defaultAction: 'swing',
  prefer: 'B', minGapSec: 1.0,
  findReps: (S, c) => findSwings(S, c),
  repAt: (S, t, c) => swingAt(S, t, c),
  compute: (S, rep, c) => golfMetrics(S, rep, c),
  addressFrames: (S, rep) => rep.extra?.adFrames?.length ? rep.extra.adFrames : [rep.events.AD?.i ?? 0],
  diagnose: (res) => golfDiagnose(res),
  summary: (res) => golfSummary(res),
  noRepMsg: '找不到揮桿。請確認拍攝角度、影片速度（慢動作倍率）有選對，而且從準備到收桿都在畫面裡。',
};
/** opts：{ view, hand, skip, add, shift } */
export const analyzeGolf = (raw, opts = {}) => analyzeSwing(raw, { action: 'swing', ...opts }, opts.taAuto ? { ...GOLF_DEF, compute: (S, rep, c) => golfMetrics(S, rep, { ...c, taAuto: true }) } : GOLF_DEF);
/** 只能手動確認的事件（結果頁會多一顆「確認這一格」）。 */
export const MANUAL_EVENTS = ['TA'];
export const golfCsv = (res) => swingCsv(res, GOLF_DEF);
export { METRICS };
