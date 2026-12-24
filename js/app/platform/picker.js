// 首頁的運動選擇器（平台檔案）。內容依登記表用 h() 產生，畫在 index.html 的 #sport-picker。
// 收合：一列「目前：〈運動名〉」＋「更換運動」；展開：每個群組一個小標題＋按鈕格。桌機（≥ 900 px）一律展開（css/app.css）。
// 每顆按鈕維持 data-sport-btn 與 aria-pressed（既有測試與樣式都用這兩個屬性）。
import { h } from '../shared/dom.js';

/**
 * container：#sport-picker；sports：要顯示的 manifest（已排好）；groups：[{ id, name }]
 * o：{ current, expanded, onSelect(id) }
 * 回傳 { update(id), setExpanded(open), get expanded }
 */
export function createPicker(container, sports, groups, o = {}) {
  let current = o.current ?? null, open = !!o.expanded;
  container.textContent = '';
  container.classList.add('sport-picker');
  const curName = h('b', { class: 'sp-cur-name' });
  const toggle = h('button', { type: 'button', class: 'btn small ghost', id: 'sport-picker-toggle', 'aria-controls': 'sport-picker-panel', 'aria-expanded': 'false' }, '更換運動');
  toggle.addEventListener('click', () => setExpanded(!open));
  const bar = h('div', { class: 'sp-bar' }, h('span', { class: 'sp-cur' }, '目前：', curName), toggle);
  const panel = h('div', { class: 'sp-panel', id: 'sport-picker-panel', role: 'group', 'aria-label': '選擇運動' });
  for (const g of groups) {
    const list = sports.filter(s => s.group === g.id);
    if (!list.length) continue;   // 沒有可見運動的群組不顯示
    const head = h('div', { class: 'sp-group-name', id: `sport-group-${g.id}`, text: g.name });
    const grid = h('div', { class: 'sp-grid', role: 'group', 'aria-labelledby': head.id });
    grid.style.setProperty('--sp-cols', String(Math.min(6, list.length)));   // 寬螢幕：群組並排，每個群組最多 6 顆一列
    for (const s of list) {
      const b = h('button', { type: 'button', class: 'btn sp-btn', 'data-sport-btn': s.id, 'aria-pressed': 'false' }, h('span', { class: 'sp-name', text: s.name }),
        s.status === 'beta' ? h('span', { class: 'sp-beta', text: '測試中' }) : null);
      b.addEventListener('click', () => o.onSelect?.(s.id));
      grid.append(b);
    }
    panel.append(h('div', { class: 'sp-group', 'data-group': g.id }, head, grid));
  }
  container.append(bar, panel);

  function update(id) {
    current = id;
    const m = sports.find(s => s.id === id);
    curName.textContent = m ? m.name : '';
    for (const b of container.querySelectorAll('[data-sport-btn]')) {
      const on = b.dataset.sportBtn === id;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    }
  }
  function setExpanded(v) {
    open = !!v;
    container.dataset.open = open ? 'true' : 'false';
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  update(current);
  setExpanded(open);
  return { update, setExpanded, get expanded() { return open; }, get current() { return current; } };
}
