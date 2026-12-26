// 伏地挺身結果頁的計數環、60 秒倒數、節奏條與運科數據（docs/SPORTS_SCIENCE_SPEC.md A.5、B.7）。DOM 一律用 h()。
// 伏地挺身目前「只給數字」（js/sports/fitness/gates.js）：環的中央只有嘗試次數，沒有有效／無效、沒有評語；數據只描述時間與角度。
import { h } from './shared/dom.js';
import { createRing } from './shared/ring.js';
import { estEl } from './shared/estimate-view.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { pushupScience, rhythmCells, playbackCount } from '../sports/fitness/science.js';

const fx = (v, d = 1) => (Number.isFinite(v) ? fmtNum(v, d) : '—');
const ev = (e, unit, digits = 0, name) => estEl(e, { unit, digits, name }) ?? h('span', { class: 'est est-na', text: '—' });

/** host：放在回放卡片裡的容器；ctx：{ view, frames, fps, seek(t) }。回傳 { setTime(t), update(view), destroy() }。 */
export function createPushupExtras(host, ctx) {
  host.textContent = '';
  let view = ctx.view;
  const ringBox = h('div', { class: 'fitness-ring', id: 'fitness-ring' });
  const ring = createRing(ringBox, { target: null, size: 140, title: '嘗試次數' });
  const rhythm = h('div', { class: 'fitness-rhythm', id: 'fitness-rhythm', role: 'group', 'aria-label': '節奏條：每一下一格，寬度是這一下花的時間' });
  const legend = h('p', { class: 'fine fitness-rhythm-note' });
  host.append(h('div', { class: 'fitness-ring-row' }, ringBox, h('div', { class: 'fitness-rhythm-box' }, h('h3', { text: '節奏條' }), rhythm, legend)));
  let lastKey = '';
  function setTime(t) {
    const c = playbackCount(view, t);
    const key = `${c.done}|${c.left == null ? '' : Math.ceil(c.left)}`;
    if (key !== lastKey) { lastKey = key; ring.set(c.done, { sub: c.left == null ? `共 ${c.total} 下` : c.left > 0 ? `60 秒倒數 剩 ${Math.ceil(c.left)} 秒` : '60 秒到' }); }
    for (const b of rhythm.querySelectorAll('[data-cell]')) b.classList.toggle('on', t >= Number(b.dataset.t0) && t <= Number(b.dataset.t1));
  }
  function drawRhythm() {
    rhythm.textContent = '';
    const cells = rhythmCells(view);
    if (!cells.length) { legend.textContent = '沒有完整的一下，畫不出節奏條。'; return; }
    for (const c of cells) {
      const cell = h('button', { type: 'button', class: 'fitness-rhythm-cell', 'data-cell': String(c.index), 'data-t0': String(c.tStart), 'data-t1': String(c.tStart + c.dur), title: `第 ${c.index} 下：下降 ${fx(c.down, 2)} 秒、推起 ${fx(c.up, 2)} 秒`, 'aria-label': `第 ${c.index} 下，共 ${fx(c.dur, 2)} 秒`, onclick: () => ctx.seek?.(c.tStart) },
        h('span', { class: 'fitness-rhythm-down', style: { width: `${(c.downFrac * 100).toFixed(1)}%` } }), h('span', { class: 'fitness-rhythm-up' }));
      cell.style.flexGrow = String(Math.max(0.001, c.frac));
      rhythm.append(cell);
    }
    legend.textContent = '每一格是一下，寬度是那一下花的時間（開始下降到推起）；深色是下降、淺色是推起。點一格跳到那一下。';
  }
  drawRhythm();
  setTime(-Infinity);
  return {
    setTime,
    update(v) { view = v; lastKey = ''; drawRhythm(); },
    destroy() { ring.destroy(); host.textContent = ''; },
  };
}

/** 疲勞指數：數值本身是百分比，± 是百分點（不能用相對誤差說「約 x %」）。 */
function fatigueEl(e) {
  return h('span', { class: 'est est-estimate', 'data-level': 'estimate' },
    h('span', { class: 'est-v', text: fmtNum(e.value, 0) }), h('span', { class: 'est-pm', text: `± ${fmtNum(e.err, 0)}` }), h('span', { class: 'est-unit', text: '%' }), h('span', { class: 'est-tag', text: '估計' }),
    h('details', { class: 'est-detail' }, h('summary', { 'aria-label': '疲勞指數的公式與限制' }, '公式'),
      h('p', { class: 'est-formula', text: `公式：${e.formula}` }),
      h('p', { text: `輸入：最前 3 下平均 ${fmtNum(e.inputs.first.value, 2)} 秒、最後 3 下平均 ${fmtNum(e.inputs.last.value, 2)} 秒；每一下起訖的時間誤差各 ±1 格（${fmtNum(e.inputs.frame.value, 3)} 秒）` }),
      h('p', { text: `± 是誤差傳遞算出來的 1 個標準差，約 ${fmtNum(e.err, 0)} 個百分點；超過 10 個百分點就不顯示。` }),
      h('p', { class: 'est-note', text: e.note }),
      h('p', { class: 'est-refs', text: `依據：${e.refs.join('；')}` })));
}

/** 運科數據卡（B.7）。回傳 pushupScience 的結果。 */
export function renderPushupScience(card, { view, frames, fps }) {
  card.textContent = '';
  card.append(h('h2', { text: '節奏與時間' }));
  const sci = pushupScience(view, frames, { fps });
  if (!sci.ok) { card.append(h('p', { class: 'fine', text: sci.reason || '沒有數據。' })); return sci; }
  const rows = [];
  const row = (k, v, note) => rows.push(h('div', { class: 'fitness-sci-item' }, h('div', { class: 'fitness-sci-k', text: k }), h('div', { class: 'fitness-sci-v' }, v), note ? h('div', { class: 'fine', text: note }) : null));
  row('節奏', ev(sci.cadence, '下／分', 1, '節奏'), `嘗試次數 ÷ 第一次下降到最後一次推起的時間；信心跟著嘗試次數（${({ high: '高', medium: '中', low: '低' })[sci.conf] || '—'}）。`);
  if (sci.bins.length) row('每 15 秒一段', h('span', { class: 'fitness-sci-bins', text: sci.bins.map((b, i) => `${i * 15}–${Math.round(b.to)} 秒：${b.count} 下${b.perMin != null ? `（${fx(b.perMin, 0)} 下／分${b.partial ? '，不滿 15 秒' : ''}）` : ''}`).join('；') }));
  row('疲勞指數', sci.fatigue.show ? fatigueEl(sci.fatigue) : h('span', { class: 'est est-na', text: sci.fatigue.reason }), '（最後 3 下的平均時間 − 最前 3 下）÷ 最前 3 下；正值＝後面花的時間比較長。暫定的描述量，不是體能評分。');
  if (sci.halfRatio) row('後半段節奏 ÷ 前半段', sci.halfRatio.show ? ev(sci.halfRatio, '', 2, '後半段節奏比') : h('span', { class: 'est est-na', text: sci.halfRatio.reason }), '小於 1＝後半段做得比較慢。');
  row('最長停頓', ev(sci.pause, '秒', 1, '最長停頓'), sci.pauseAfter ? `第 ${sci.pauseAfter} 下之後，停在撐直位置的時間（±2 格）。` : '');
  if (sci.rom.level !== 'hidden') row('手肘角度範圍（中位數）', ev(sci.rom, '°', 0, '手肘角度範圍'), '每一下最高與最低手肘角的差。');
  card.append(h('div', { class: 'fitness-sci-grid' }, rows));
  if (sci.romHidden) card.append(h('p', { class: 'fine', text: sci.romHidden }));
  if (sci.repDur?.length) {
    card.append(h('div', { class: 'table-wrap' }, h('table', { class: 'fitness-sci-table', id: 'fitness-sci-table' },
      h('thead', {}, h('tr', {}, ['下', '下降 秒', '推起 秒', ...(sci.romPer ? ['手肘角度範圍 °'] : [])].map(c => h('th', { scope: 'col', text: c })))),
      h('tbody', {}, sci.repDur.map(r => h('tr', {}, h('td', { text: String(r.index) }), h('td', { text: fx(r.down, 2) }), h('td', { text: fx(r.up, 2) }), sci.romPer ? h('td', { text: fx(sci.romPer.find(x => x.index === r.index)?.rom, 0) }) : null))))));
  }
  card.append(h('p', { class: 'fine', text: '時間都由影格算出（每一格約 ±1 格）；「±」是誤差傳遞算出的 1 個標準差，點「公式」看算法。這些是描述量：這個測驗目前只顯示嘗試次數，不判定每一下有沒有做到位。' }));
  return sci;
}
