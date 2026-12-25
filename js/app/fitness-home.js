// 體能檢測的首頁區塊（規格 2.1）：測驗選擇、設定、選影片／示範／即時計次、怎麼拍、最近的紀錄。
// 畫在平台給的 host（#sport-home）；DOM 一律用 h()。
import { h } from './shared/dom.js';
import { TEST_ORDER, TEST_LABEL, TEST_TITLE, TEST_WHAT, TEST_WHAT_NUMBERS, GUIDE, GUIDE_COMMON, SETTINGS, NOTES, NOTES_NUMBERS, NO_MODEL } from '../sports/fitness/text.js';
import { visibleTests, liveAllowed, GATES } from '../sports/fitness/gates.js';
import { CONF_TEXT } from '../sports/fitness/common.js';
import { TEST_NAME } from '../sports/fitness/records.js';

/**
 * c：{ state, history, poseModel(), onTest(id), onSetting(name, value), onFile(file), onDemo(), onLive(), onExportCsv(test), onDelete(id), liveReady }
 */
export function renderHome(host, c) {
  host.textContent = '';
  const st = c.state, test = st.test;
  const tests = c.tests || visibleTests(TEST_ORDER);
  const pm = c.poseModel();
  const noModel = pm.known && !pm.ready;

  // 1. 測驗選擇
  const picker = h('div', { class: 'fitness-tests', role: 'group', 'aria-label': '選擇測驗' },
    tests.map(id => h('button', { type: 'button', class: 'btn fitness-test-btn', 'data-fitness-test': id, 'aria-pressed': id === test ? 'true' : 'false', onclick: () => c.onTest(id) }, TEST_LABEL[id], GATES[id]?.level === 'hidden' ? h('small', { class: 'fitness-unverified', text: '未驗證' }) : null)));
  host.append(h('div', { class: 'card fitness-card', id: 'fitness-picker' }, h('h2', { text: '選擇測驗' }), picker,
    h('p', { class: 'fitness-what', id: 'fitness-what' }, h('b', { text: TEST_TITLE[test] + '：' }), GATES[test]?.level === 'numbers' && TEST_WHAT_NUMBERS[test] ? TEST_WHAT_NUMBERS[test] : TEST_WHAT[test])));

  // 2. 設定
  const form = h('form', { class: 'fields', id: 'fitness-settings', autocomplete: 'off', onsubmit: (e) => e.preventDefault() });
  for (const s of [...(SETTINGS[test] || []), ...SETTINGS.common]) form.append(field(s, st.settings[s.name], (v) => c.onSetting(s.name, v)));
  if (!(SETTINGS[test] || []).length) form.prepend(h('p', { class: 'fine fitness-nosettings', text: '這個測驗沒有額外的設定。' }));
  host.append(h('div', { class: 'card fitness-card' }, h('h2', { text: `${TEST_TITLE[test]}的設定` }), form));

  // 3. 選影片、示範、即時計次
  const input = h('input', { type: 'file', id: 'fitness-file', accept: 'video/*', class: 'visually-hidden', disabled: noModel ? true : null });
  input.addEventListener('change', (ev) => { const f = ev.target.files?.[0]; ev.target.value = ''; if (f) c.onFile(f); });
  const fileBtn = h('label', { class: `btn primary${noModel ? ' fitness-disabled' : ''}`, for: 'fitness-file', id: 'fitness-file-label', 'aria-disabled': noModel ? 'true' : null }, '選擇或拍攝影片');
  const demoBtn = h('button', { type: 'button', class: 'btn', id: 'fitness-demo', onclick: () => c.onDemo() }, '先看示範（模擬資料）');
  const liveBtn = (liveAllowed(test) || (c.showAll && test !== 'tug')) && c.liveReady ? h('button', { type: 'button', class: 'btn', id: 'fitness-live', disabled: noModel ? true : null, onclick: () => c.onLive() }, '開相機即時計次') : null;
  host.append(h('div', { class: 'card fitness-card' },
    h('div', { class: 'actions fitness-start' }, fileBtn, input, demoBtn, liveBtn),
    noModel ? h('p', { class: 'notice bad fitness-nomodel', id: 'fitness-nomodel', role: 'status', text: NO_MODEL }) : null,
    GATES[test]?.note ? h('p', { class: 'notice info', text: GATES[test].note }) : null,
    GATES[test]?.level === 'hidden' ? h('p', { class: 'notice bad', id: 'fitness-hidden-note', text: '這個測驗還沒有通過真實影片的驗證，一般使用者看不到（只有開發用的網址會顯示）。結果只供開發檢查。' }) : null,
    h('p', { class: 'fine', text: '影片只在這台裝置上分析，不會上傳。' })));

  // 4. 怎麼拍
  const g = GUIDE[test];
  host.append(h('div', { class: 'card fitness-card', id: 'fitness-guide' }, h('h2', { text: '怎麼拍' }),
    h('dl', { class: 'fitness-guide-dl' }, h('dt', { text: '角度' }), h('dd', { text: g.angle }), h('dt', { text: '距離與高度' }), h('dd', { text: g.where })),
    h('ul', { class: 'fitness-guide-list' }, [...g.more, ...GUIDE_COMMON].map(x => h('li', { text: x })))));

  // 5. 最近的紀錄
  host.append(historyCard(c, test));
  host.append(h('p', { class: 'fine fitness-disclaimer', text: GATES[test]?.level === 'numbers' ? NOTES_NUMBERS : NOTES.all }));
}

function field(s, value, onChange) {
  const id = `fitness-set-${s.name}`;
  let ctl;
  if (s.type === 'select') {
    ctl = h('select', { name: s.name, id }, s.options.map(([v, label]) => h('option', { value: v, selected: String(value) === v ? true : null }, label)));
    ctl.addEventListener('change', () => onChange(ctl.value));
  } else if (s.type === 'check') {
    ctl = h('input', { type: 'checkbox', name: s.name, id, checked: value ? true : null });
    ctl.addEventListener('change', () => onChange(ctl.checked));
    return h('label', { class: 'field fitness-check', for: id }, h('span', { text: s.label }), h('span', { class: 'fitness-check-row' }, ctl, h('span', { text: '開啟' })), s.help ? h('small', { text: s.help }) : null);
  } else {
    ctl = h('input', { type: 'number', name: s.name, id, inputmode: 'decimal', min: String(s.min), max: String(s.max), step: String(s.step), value: String(value) });
    ctl.addEventListener('change', () => { let v = Number(ctl.value); if (!Number.isFinite(v)) v = Number(s.def); v = Math.max(s.min, Math.min(s.max, v)); ctl.value = String(v); onChange(String(v)); });
  }
  return h('label', { class: 'field', for: id }, h('span', { text: s.label }), ctl, s.help ? h('small', { text: s.help }) : null);
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function historyCard(c, test) {
  const card = h('div', { class: 'card fitness-card', id: 'fitness-history' }, h('h2', { text: `最近的紀錄：${TEST_NAME[test]}` }));
  const hist = c.history;
  const list = hist.list(test);
  const status = hist.status();
  if (hist.readonly) card.append(h('p', { class: 'notice info', text: '這些紀錄是較新版本的程式存的，這一版只能看、不能改。' }));
  if (!hist.persistent) card.append(h('p', { class: 'notice info', text: '這個瀏覽器不讓網站存資料，紀錄只保留到關掉頁面為止。' }));
  if (!list.length) { card.append(h('p', { class: 'fine fitness-empty', text: '還沒有紀錄。分析完按「存到紀錄」就會出現在這裡（只存數字，不存影片）。' })); return card; }
  const ul = h('ul', { class: 'fitness-hist-list' });
  for (const s of list.slice(0, 10)) {
    const val = s.value == null ? '—' : `${s.atLeast ? '≥ ' : ''}${s.value} ${s.unit}`;
    ul.append(h('li', { class: 'fitness-hist-row', 'data-id': s.id },
      h('span', { class: 'fitness-hist-date mono', text: fmtDate(s.at) }),
      h('span', { class: 'fitness-hist-val', text: val }),
      h('span', { class: 'fitness-hist-meta', text: `${s.label ? s.label + '・' : ''}信心${CONF_TEXT[s.conf] || '—'}${s.edited ? '・已手動修改' : ''}${s.demo ? '・模擬資料' : ''}` }),
      c.pendingDelete === s.id
        ? h('span', { class: 'fitness-hist-confirm' },
          h('button', { type: 'button', class: 'btn small danger', id: 'fitness-del-confirm', 'data-fitness-del-confirm': s.id, onclick: () => c.onDeleteConfirm(s.id) }, '確定刪除'),
          h('button', { type: 'button', class: 'btn small ghost', id: 'fitness-del-cancel', onclick: () => c.onDeleteCancel() }, '取消'))
        : h('button', { type: 'button', class: 'btn small ghost', 'data-fitness-del': s.id, 'aria-label': `刪除 ${fmtDate(s.at)} 的紀錄`, disabled: hist.readonly ? true : null, onclick: () => c.onDelete(s.id) }, '刪除')));
  }
  card.append(ul);
  if (list.length > 10) card.append(h('p', { class: 'fine', text: `只列出最近 10 筆（共 ${list.length} 筆）；全部的紀錄在 CSV 裡。` }));
  if (list.length >= 180) card.append(h('p', { class: 'notice info', text: `這個測驗已經存了 ${list.length} 筆（上限 200）。請先匯出 CSV，再刪掉舊的紀錄。` }));
  if (status.usage?.warn) card.append(h('p', { class: 'notice info', text: '裝置上的紀錄空間快滿了，請匯出 CSV 後刪掉舊的紀錄。' }));
  card.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'fitness-hist-csv', onclick: () => c.onExportCsv(test) }, '匯出 CSV')));
  return card;
}
