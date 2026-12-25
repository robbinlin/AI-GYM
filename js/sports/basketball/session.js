// 籃球投籃分析的整合：raw → res（規格第 8 節）。純函式，不碰 DOM。
import { analyzeSwing, swingCsv } from '../swing/session.js';
import { findShots, shotAt } from './shot.js';
import { METRICS, NOISE_SD, shotMetrics } from './metrics.js';
import { shotDiagnose, shotSummary, JUDGE_MODE } from './diagnose.js';
import { secToFrames } from '../swing/series.js';

export const ALGO = 'bk-1';
export const EVENTS = [{ key: 'DIP', name: '下沉最低' }, { key: 'SP', name: '定點' }, { key: 'TO', name: '離地' }, { key: 'AP', name: '最高點' }, { key: 'REL', name: '估計出手' }, { key: 'LD', name: '落地' }];
export const VIEWS = [{ key: 'side', name: '側面（投籃手那一側）' }, { key: 'front', name: '正面' }];
export const BASKETBALL_DEF = {
  sport: 'basketball', algo: ALGO, judgeMode: JUDGE_MODE, metrics: METRICS, events: EVENTS, noise: NOISE_SD, mainEvent: 'REL', defaultAction: 'shot',
  prefer: 'A', minGapSec: 1.0, views: VIEWS,
  findReps: (S, c) => findShots(S, c),
  repAt: (S, t, c) => shotAt(S, t, c),
  compute: (S, rep, c) => shotMetrics(S, rep, c),
  // 視角檢查與身高像素用的「準備姿勢」：下沉之前 0.5–0.2 秒（站著拿球）
  addressFrames: (S, rep) => { const i = rep.events.DIP?.i ?? rep.events.REL.i; const a = Math.max(0, i - secToFrames(0.5, S.fps)), b = Math.max(0, i - secToFrames(0.2, S.fps)); const out = []; for (let k = a; k <= b; k++) out.push(k); return out.length ? out : [i]; },
  diagnose: (res) => shotDiagnose(res), summary: (res) => shotSummary(res),
  noRepMsg: '找不到投籃。請確認影片速度（慢動作倍率）有選對、從頭到腳都在畫面裡，而且出手時手有舉過肩膀。',
};
/** opts：{ view, hand, skip, add, shift, made } */
export function analyzeBasketball(raw, opts = {}) {
  const res = analyzeSwing(raw, { action: 'shot', ...opts }, BASKETBALL_DEF);
  res.madeGroups = madeGroups(res);
  return res;
}
/** 進球與沒進的平均（規格 9.5）：任一邊 < 5 球時不列。不做統計檢定。 */
export function madeGroups(res) {
  const made = res.reps.filter(r => r.tag.made === true), miss = res.reps.filter(r => r.tag.made === false);
  const out = { made: made.length, miss: miss.length, unknown: res.reps.length - made.length - miss.length, show: made.length >= 5 && miss.length >= 5, rows: {} };
  for (const m of METRICS) {
    const avg = (rs) => { const v = rs.map(r => r.mq[m.key]).filter(q => q && q.value != null && q.conf !== 'low').map(q => q.value); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    out.rows[m.key] = { made: avg(made), miss: avg(miss) };
  }
  return out;
}
export const basketballCsv = (res) => swingCsv(res, BASKETBALL_DEF, { madeCol: true });
export { METRICS };
