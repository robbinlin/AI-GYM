// 籃球投籃的診斷與摘要（規格第 11 節、9.5）。JUDGE_MODE = 'number'：只陳述量到的事實與一致性。
import { METRIC, MAIN_CONSISTENCY } from './metrics.js';
export const JUDGE_MODE = 'number';
export const ISSUES = [{ key: 'lateRelease', metric: 'relPhase', min: 3, bad: (r) => (r.metrics.relPhase ?? 0) > 0.65, title: '出手時已經在往下掉' }];
export function shotDiagnose(res, mode = JUDGE_MODE) {
  if (mode !== 'classify') return { cards: [] };
  const cards = [];
  for (const is of ISSUES) { const hits = res.reps.filter(r => r.mq[is.metric]?.conf === 'high' && is.bad(r)); if (hits.length >= is.min) cards.push({ key: is.key, title: is.title, reps: hits.map(r => r.index) }); }
  return { cards };
}
const f = (v, d) => v.toFixed(d).replace('-', '−');
export function shotSummary(res) {
  const n = res.reps.length;
  if (!n) return ['這段影片沒有找到投籃。'];
  const jumps = res.reps.filter(r => r.extra.jumped).length;
  const out = [`找到 ${n} 球（${jumps ? `跳投 ${jumps} 球` : ''}${jumps && n - jumps ? '、' : ''}${n - jumps ? `沒有離地 ${n - jumps} 球` : ''}；每秒 ${Math.round(res.quality.fps)} 格）。`];
  const c = res.consistency;
  const parts = [];
  for (const k of MAIN_CONSISTENCY) {
    const x = c[k]; if (!x || !x.show) continue;
    const m = METRIC[k];
    if (x.sd != null) parts.push(`${m.name}的標準差 ${f(x.sd, (m.digits ?? 1) + 1)}${m.unit === '°' ? '°' : m.unit ? ' ' + m.unit : ''}${x.below ? '（在量測雜訊以內）' : x.varied ? '（差得比較多）' : ''}`);
    else parts.push(`${m.name} ${f(x.range[0], m.digits ?? 1)}–${f(x.range[1], m.digits ?? 1)}`);
    if (parts.length >= 3) break;
  }
  if (parts.length) out.push(`${n} 球裡，${parts.join('；')}。`);
  return out;
}
