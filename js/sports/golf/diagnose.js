// 高爾夫的診斷與摘要（規格第 11 節）。JUDGE_MODE = 'number'：只陳述量到的事實與一致性，不出問題卡、不變紅。
// 問題卡（headSway、earlyExt）先寫好條件，'classify' 模式才會用；文字上線前要有教練看過（規格第 15 節）。
import { METRIC } from './metrics.js';

export const JUDGE_MODE = 'number';
export const ISSUES = [
  { key: 'headSway', metric: 'headSwayTop', min: 2, bad: (r) => Math.abs(r.metrics.headSwayTop ?? 0) > 0.06, title: '上桿時頭部左右移動比較多' },
  { key: 'earlyExt', metric: 'hipToBall', min: 2, bad: (r) => (r.metrics.hipToBall ?? 0) > 0.04 && (r.metrics.spineImp ?? 0) < -8, title: '擊球時骨盆往球靠近、上身起來' },
];
/** 'number' 模式回傳空的問題卡；'classify' 才判定（至少 min 次）。 */
export function golfDiagnose(res, mode = JUDGE_MODE) {
  if (mode !== 'classify') return { cards: [] };
  const cards = [];
  for (const is of ISSUES) {
    const hits = res.reps.filter(r => r.mq[is.metric]?.conf === 'high' && is.bad(r));
    if (hits.length >= is.min) cards.push({ key: is.key, title: is.title, reps: hits.map(r => r.index) });
  }
  return { cards };
}
const fmt = (v, d) => v.toFixed(d).replace('-', '−');
/** 摘要的 2–3 句描述（只陳述事實）。 */
export function golfSummary(res) {
  const n = res.reps.length;
  if (!n) return ['這段影片沒有找到揮桿。'];
  const out = [`找到 ${n} 次揮桿（${res.view.declared === 'side' ? '後方沿目標線' : '正面'}，每秒 ${Math.round(res.quality.fps)} 格）。`];
  const tempos = res.reps.map(r => r.metrics.tempo).filter(v => v != null);
  if (tempos.length >= 2) out.push(`${tempos.length} 次揮桿的節奏是 ${fmt(Math.min(...tempos), 1)}–${fmt(Math.max(...tempos), 1)} : 1（估計值）。`);
  else if (tempos.length === 1) out.push(`節奏約 ${fmt(tempos[0], 1)} : 1（估計值）。`);
  else out.push('節奏要先在逐格檢視確認每一次的起桿才會算出來；下桿時間不用確認。');
  const tds = res.reps.map(r => r.metrics.tDown).filter(v => v != null);
  if (tds.length >= 2) out.push(`下桿時間 ${fmt(Math.min(...tds), 2)}–${fmt(Math.max(...tds), 2)} 秒（估計值）。`);
  const c = res.consistency;
  const varied = Object.entries(c).filter(([, v]) => v.varied).map(([k]) => METRIC[k]?.name).filter(Boolean);
  if (varied.length) out.push(`每次差得比較多的項目：${varied.slice(0, 3).join('、')}。`);
  return out;
}
