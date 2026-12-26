// 估計值的顯示（docs/SPORTS_SCIENCE_SPEC.md 0.3）。平台共用模組，只用不改。樣式在 css/app.css 的 .est-。
// 數字旁固定有「估計」標籤與「± 誤差」，點開看得到公式、輸入與限制；不顯示時（誤差太大、缺輸入）改成原因的文字。
//
//   estEl(e, { unit, digits, name, open })：e 是 js/sports/shared/estimate.js 的 est() 結果 → 一個 <span class="est …">
//     level 'measure'：只有數字與單位；'estimate'：數字、± 誤差、單位、「估計」標籤，後面接一個可展開的說明；
//     不顯示（show:false）：<span class="est est-na">原因</span>；level 'hidden'：回傳 null（介面不出現）
import { h } from './dom.js';
import { fmtNum, LEVEL_NAME } from '../../sports/shared/estimate.js';

const inputText = (k, x) => {
  if (x != null && typeof x === 'object') {
    const v = Number.isFinite(x.value) ? fmtNum(x.value, x.digits ?? 1) : '—';
    return `${x.label || k}：${v}${x.unit ? ` ${x.unit}` : ''}${Number.isFinite(x.sd) && x.sd > 0 ? `（± ${fmtNum(x.sd, x.digits ?? 1)}）` : ''}`;
  }
  return `${k}：${Number.isFinite(x) ? fmtNum(x, 1) : '—'}`;
};

export function estEl(e, o = {}) {
  if (!e || e.level === 'hidden') return null;
  if (!e.show) return h('span', { class: 'est est-na', 'data-level': e.level }, e.reason || '—');
  const d = o.digits ?? 0, ed = o.errDigits ?? d;
  const unit = o.unit ? h('span', { class: 'est-unit' }, o.unit) : null;
  if (e.level === 'measure') return h('span', { class: 'est est-measure', 'data-level': 'measure' }, h('span', { class: 'est-v' }, fmtNum(e.value, d)), unit);
  const lines = [
    e.formula ? h('p', { class: 'est-formula' }, '公式：', e.formula) : null,
    Object.keys(e.inputs || {}).length ? h('p', {}, '輸入：', Object.entries(e.inputs).map(([k, x]) => inputText(k, x)).join('；')) : null,
    h('p', {}, `± 是誤差傳遞算出來的 1 個標準差（約 ${Math.round((e.rel || 0) * 100)} %）。`),
    e.note ? h('p', { class: 'est-note' }, e.note) : null,
    e.refs?.length ? h('p', { class: 'est-refs' }, '依據：', e.refs.join('；')) : null,
  ];
  return h('span', { class: 'est est-estimate', 'data-level': 'estimate' },
    h('span', { class: 'est-v' }, fmtNum(e.value, d)),
    h('span', { class: 'est-pm' }, `± ${fmtNum(e.err, ed)}`),
    unit,
    h('span', { class: 'est-tag' }, LEVEL_NAME.estimate),
    h('details', { class: 'est-detail', ...(o.open ? { open: true } : {}) }, h('summary', { 'aria-label': `${o.name || '這個估計值'}的公式與限制` }, '公式'), ...lines));
}
