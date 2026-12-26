// 動力鏈時間條（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3）。平台共用模組，只用不改。樣式在 css/app.css 的 .kinseq-。
// 一條橫條：標出骨盆、軀幹、上臂、手各自達到峰值的時刻（相對於時間窗），順序對不對一眼可見；分不出先後的兩段用括號標出。
// 幀率不足（kinematicSequence 回傳 resolvable:false）時整條顯示原因，不列順序、不畫點。
//
//   kinseqBar(r, { t0, t1, names, title }) → 元素。r：js/sports/shared/kinseq.js 的 kinematicSequence 結果；t0、t1：橫條的時間範圍（秒）
import { h } from './dom.js';
import { SEG_NAME } from '../../sports/shared/kinseq.js';

export function kinseqBar(r, o = {}) {
  const names = { ...SEG_NAME, ...(o.names || {}) };
  const el = h('div', { class: 'kinseq', role: 'group', 'aria-label': o.title || '動力鏈順序' });
  if (!r || !r.resolvable) {
    el.classList.add('kinseq-off');
    el.append(h('p', { class: 'kinseq-reason' }, r?.reason || '量不到動力鏈順序'));
    return el;
  }
  const ts = r.peaks.map(p => p.t);
  const t0 = Number.isFinite(o.t0) ? o.t0 : Math.min(...ts) - 0.05, t1 = Number.isFinite(o.t1) ? o.t1 : Math.max(...ts) + 0.05;
  const pct = (t) => `${(Math.max(0, Math.min(1, (t - t0) / Math.max(1e-6, t1 - t0))) * 100).toFixed(2)}%`;
  const track = h('div', { class: 'kinseq-track' });
  r.peaks.forEach((p, k) => {
    track.append(h('span', { class: `kinseq-dot kinseq-${p.seg}`, 'data-seg': p.seg, style: { left: pct(p.t) }, title: `${names[p.seg] || p.seg}：${(p.t * 1000).toFixed(0)} ms` },
      h('span', { class: 'kinseq-dot-label', style: { top: k % 2 ? '14px' : '-20px' } }, names[p.seg] || p.seg)));
  });
  for (const [a, b] of r.ties || []) {
    const pa = r.peaks.find(p => p.seg === a), pb = r.peaks.find(p => p.seg === b);
    if (!pa || !pb) continue;
    const lo = Math.min(pa.t, pb.t), hi = Math.max(pa.t, pb.t);
    track.append(h('span', { class: 'kinseq-tie', style: { left: pct(lo), width: `calc(${pct(hi)} - ${pct(lo)} + 12px)` }, title: `${names[a]}和${names[b]}分不出先後` }));
  }
  const order = r.order.map(s => names[s] || s).join(' → ');
  const verdict = r.proximalToDistal === true ? '由近到遠' : r.proximalToDistal === false ? '不是由近到遠' : '有兩段分不出先後';
  const gaps = (r.gaps || []).map(g => `${names[g.a]}→${names[g.b]} ${g.resolvable ? `${Math.round(g.ms)} ms` : '分不出先後'}`).join('；');
  el.append(track, h('p', { class: 'kinseq-order' }, `順序：${order}（${verdict}，估計）`), h('p', { class: 'kinseq-gaps fine' }, gaps));
  return el;
}
