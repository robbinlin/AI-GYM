// 桌球：球桌圖（規格 2.3）。固定「我方在下、對方在上」，不隨換邊改變。每個半桌 3×3（1–9），由「站在那個半桌後面、面向球網」的視角編號；
// 對方面向我方，所以對方半桌的格子在畫面上左右、上下都相反（對應寫在 zones.js 的 zoneToScreen）。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { zoneToScreen, ROW_NAME } from '../sports/table-tennis/zones.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const COL = ['左', '中', '右'];
/**
 * host：放球桌圖的元素（會清空）。o：{ target: 'Opp'|'Us'（可以點的半桌＝接球方）, selected（1–9｜'OUT'｜'NET'｜null）, onPick(zone), counts（{Us:{1:n…}, Opp:{…}} 熱度，可省略）, small }
 */
export function renderTable(host, o = {}) {
  host.textContent = '';
  const grid = h('div', { class: 'table-tennis-tbl' + (o.small ? ' table-tennis-tbl-small' : ''), role: 'group', 'aria-label': '球桌落點：我方在下、對方在上' });
  const cells = [];
  for (const team of ['Opp', 'Us']) for (let z = 1; z <= 9; z++) {
    const { r, c } = zoneToScreen(team, z);
    cells.push({ team, z, r, c });
  }
  cells.sort((a, b) => a.r - b.r || a.c - b.c);
  for (const cell of cells) {
    const clickable = !!o.onPick && cell.team === o.target;
    const sel = clickable && o.selected === cell.z;
    const row = ROW_NAME[Math.floor((cell.z - 1) / 3)], col = COL[(cell.z - 1) % 3];
    const n = o.counts?.[cell.team]?.[cell.z];
    const label = `${cell.team === 'Us' ? '我方' : '對方'}半桌 ${cell.z}（${row}${col}）`;
    const el = h(clickable ? 'button' : 'div', {
      class: `table-tennis-cell ${cell.team === 'Us' ? 'table-tennis-us' : 'table-tennis-opp'}${clickable ? ' table-tennis-pick' : ''}${sel ? ' table-tennis-sel' : ''}${cell.r === 2 ? ' table-tennis-netline' : ''}`,
      ...(clickable ? { type: 'button', 'data-zone': cell.z, 'aria-pressed': sel ? 'true' : 'false', 'aria-label': label, onclick: () => o.onPick(cell.z) } : { 'aria-hidden': o.counts ? null : 'true', title: label }),
    }, h('span', { class: 'table-tennis-zn', text: String(cell.z) }), n != null ? h('span', { class: 'table-tennis-cnt', text: String(n) }) : null);
    put(grid, el);
  }
  put(host, h('div', { class: 'table-tennis-tbl-wrap' },
    h('div', { class: 'table-tennis-tbl-cap', text: '對方' }), grid, h('div', { class: 'table-tennis-tbl-cap', text: '我方' })));
  if (o.onPick) {
    put(host, h('div', { class: 'table-tennis-special' },
      h('button', { type: 'button', class: 'btn small' + (o.selected === 'NET' ? ' on' : ''), 'data-zone': 'NET', 'aria-pressed': o.selected === 'NET' ? 'true' : 'false', onclick: () => o.onPick('NET') }, '下網（N）'),
      h('button', { type: 'button', class: 'btn small' + (o.selected === 'OUT' ? ' on' : ''), 'data-zone': 'OUT', 'aria-pressed': o.selected === 'OUT' ? 'true' : 'false', onclick: () => o.onPick('OUT') }, '出界（O）')));
  }
}
