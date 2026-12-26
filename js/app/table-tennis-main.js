// 桌球的介面入口（規格 docs/table-tennis/SPEC.md；平台介面 docs/PLATFORM.md 5.1）。
// 首頁入口：標記比賽（選影片／不用影片／載入 JSON）、自動找回合（固定機位影片）、分析揮拍（單人練習影片）、示範。
// 下方是這台裝置存過的比賽。畫面都用 h() 建好再交給 ctx.registerView；影片只在本機讀取，不上傳。
import { h } from './shared/dom.js';
import { saveFile } from './shared/share.js';
import { createTagView } from './table-tennis-tag.js';
import { createAnalysisView } from './table-tennis-analysis.js';
import { renderSetup } from './table-tennis-setup.js';
import { createMatchStore, saveMatch, REASON_TEXT } from './table-tennis-storage.js';
import { createAutoFlow, autoLevel } from './table-tennis-auto.js';
import { createStrokeFlow } from './table-tennis-stroke.js';
import { demoMatch } from '../sports/table-tennis/demo.js';
import { parseMatchJson, matchJson } from '../sports/table-tennis/export.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const EXP_KEY = 'experimental-auto';

export function createSport(ctx) {
  const state = { view: 'home', match: null, saveMsg: '', lastSave: null };
  let store = null;
  const getStore = () => (store ||= createMatchStore());
  let videoUrl = null;
  const releaseUrl = () => { if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; } };

  // ---------- 畫面 ----------
  const setupView = h('section', { id: 'view-table-tennis-setup', class: 'view table-tennis-view' });
  const tag = createTagView({
    ctx,
    onChange: (m) => { state.match = m; autosave(m); },
    onAnalysis: (m) => openAnalysis(m),
    onSettings: (m) => openSetup({ match: m }),
    onExport: (m) => openAnalysis(m, true),
  });
  const analysis = createAnalysisView({ ctx, onTag: (m) => openTag(m, { keepUrl: true }) });
  ctx.registerView('table-tennis-setup', setupView);
  ctx.registerView('table-tennis-tag', tag.el);
  ctx.registerView('table-tennis-analysis', analysis.el);
  const auto = createAutoFlow({ ctx, onAccept: (m, file) => { state.match = m; saveNow(m); openTag(m, { file }); } });
  const stroke = createStrokeFlow({ ctx });
  ctx.expose('tableTennisInject', () => (raw, opts) => stroke.inject(raw, opts));
  ctx.expose('tableTennis', () => ({ view: state.view, match: state.match, saveMsg: state.saveMsg, tag: tag.state, tagView: tag, analysis: analysis.state, auto: auto.state, stroke: stroke.state }));

  // ---------- 存檔 ----------
  let timer = 0;
  // 延遲存檔一律存「目前的」比賽；馬上存檔時取消還沒存的延遲存檔（否則舊的版本會在 300 ms 後蓋掉新的，例如剛改完設定）
  function autosave() { clearTimeout(timer); timer = setTimeout(() => saveNow(state.match), 300); }
  function saveNow(m) {
    clearTimeout(timer);
    if (!m) return;
    const r = saveMatch(getStore(), m);
    state.lastSave = r;
    state.saveMsg = r.ok ? (getStore().persistent ? '' : '這個瀏覽器不能把資料存在裝置上，關掉頁面就會消失，請記得匯出 JSON。') : r.message;
    const s = document.getElementById('table-tennis-status');
    if (s && state.saveMsg) s.textContent = state.saveMsg;
  }

  // ---------- 流程 ----------
  function openSetup({ match = null, file = null, mode = 'shot' } = {}) {
    state.view = 'setup';
    tag.close();
    renderSetup(setupView, {
      match, mode, video: file ? { name: file.name, duration: null } : null, title: file ? file.name.replace(/\.[^.]+$/, '') : '',
      onDone: (m, note) => { state.match = m; saveNow(m); openTag(m, { file, keepUrl: !!match }); if (note) { tag.state.msg = note; tag.render(); } },
      onCancel: () => { if (match) openTag(match, { keepUrl: true }); else { releaseUrl(); ctx.show('home'); } },
    });
    ctx.show('table-tennis-setup');
  }
  function openTag(m, { file = null, keepUrl = false } = {}) {
    if (file) { tag.release(); releaseUrl(); videoUrl = URL.createObjectURL(file); }
    else if (!keepUrl) { tag.release(); releaseUrl(); }
    state.match = m; state.view = 'tag';
    tag.open(m, { url: videoUrl });
    ctx.show('table-tennis-tag');
  }
  function openAnalysis(m, toExport = false) {
    tag.close();
    state.match = m; state.view = 'analysis';
    analysis.open(m);
    ctx.show('table-tennis-analysis');
    if (toExport) setTimeout(() => document.getElementById('table-tennis-export')?.scrollIntoView?.({ block: 'start' }), 0);
  }
  async function loadJsonFile(file) {
    let text;
    try { text = await file.text(); } catch { ctx.homeError('讀不到這個檔案。'); return; }
    const r = parseMatchJson(text);
    if (!r.ok) { ctx.homeError(`這個紀錄檔不能開啟：${r.errors.slice(0, 3).join('；')}`); return; }
    saveNow(r.match);
    openTag(r.match);
  }

  // ---------- 首頁 ----------
  let currentHost = null;
  function savedList() {
    const s = getStore();
    const box = h('div', { class: 'card table-tennis-saved', id: 'table-tennis-saved' }, h('h3', { text: '這台裝置存過的比賽' }));
    const items = s.list();
    if (s.readonly) put(box, h('p', { class: 'notice', text: REASON_TEXT.readonly }));
    if (!s.persistent) put(box, h('p', { class: 'notice', text: '這個瀏覽器不能把資料存在裝置上：紀錄只在這次開著的頁面裡，請用匯出 JSON 保存。' }));
    if (!items.length) { put(box, h('p', { class: 'fine', text: '還沒有。開始標記之後會自動存在這裡（只存在這台裝置）。' })); return box; }
    const ul = h('ul', { class: 'table-tennis-savedlist' });
    for (const it of items) {
      const open = () => { const g = s.get(it.id); if (!g.ok) { ctx.homeError(REASON_TEXT[g.reason] || '這筆紀錄打不開。'); return; } openTag(g.record.match); };
      put(ul, h('li', { 'data-id': it.id },
        h('div', { class: 'table-tennis-saved-info' }, h('b', { text: it.title || '（沒有標題）' }), h('span', { class: 'fine', text: `${it.date || ''}　${it.discipline || ''}　${it.games || '尚無比分'}　${it.rallies} 回合${it.demo ? '　模擬資料' : ''}` })),
        h('div', { class: 'table-tennis-ctlrow' },
          h('button', { type: 'button', class: 'btn small', 'data-act': 'open', onclick: open }, '繼續'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'export', onclick: async () => { const g = s.get(it.id); if (g.ok) await saveFile(ctx.getDownloads, `${(it.title || 'table-tennis').slice(0, 40)}.json`, matchJson(g.record.match), 'application/json', (msg) => ctx.homeError(msg)); } }, '匯出'),
          h('button', { type: 'button', class: 'btn small table-tennis-danger', 'data-act': 'delete', onclick: () => {
            if (!confirm(`確定刪掉「${it.title || it.id}」？刪掉就找不回來（除非你匯出過 JSON）。`)) return;
            const r = s.remove(it.id); if (!r.ok) ctx.homeError(REASON_TEXT[r.reason] || '刪不掉。'); renderHome(currentHost);
          } }, '刪除'))));
    }
    put(box, ul);
    return box;
  }
  function renderHome(host) {
    currentHost = host;
    state.view = 'home';
    tag.close();
    host.textContent = '';
    const fileTag = h('input', { type: 'file', accept: 'video/*', id: 'table-tennis-file-tag', hidden: true });
    const fileJson = h('input', { type: 'file', accept: 'application/json,.json', id: 'table-tennis-file-json', hidden: true });
    fileTag.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { ctx.homeError(''); ctx.resetAll(); openSetup({ file: f }); } });
    fileJson.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { ctx.homeError(''); loadJsonFile(f); } });
    let expOn = false;
    try { expOn = localStorage.getItem(ctx.storageKey(EXP_KEY)) === '1'; } catch { /* 不能存 */ }
    const AUTO_LEVEL = autoLevel();
    const autoCard = AUTO_LEVEL === 'off' ? null : h('div', { class: 'table-tennis-entry', id: 'table-tennis-auto-entry' },
      h('h3', { text: '自動找回合（固定機位影片）' + (AUTO_LEVEL === 'experimental' ? '：實驗功能' : '') }),
      h('p', { class: 'fine', text: '從擊球聲（球拍聲、落桌聲）找出每一回合的起訖與大約拍數，再由你一鍵補上得分方。需要固定機位、收音範圍內只有這一張球桌、沒有背景音樂與旁白。影片上限 20 分鐘、檔案 1.5 GB（瀏覽器要整支讀進記憶體才解得出聲音），更長的請先剪成一局一個檔。' }),
      AUTO_LEVEL === 'experimental' ? h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'table-tennis-exp', checked: expOn ? true : null, onchange: (e) => { try { localStorage.setItem(ctx.storageKey(EXP_KEY), e.target.checked ? '1' : '0'); } catch { /* 不能存 */ } renderHome(host); } }), '開啟實驗功能') : null,
      AUTO_LEVEL === 'experimental' && !expOn ? null : auto.homeButton(),
      AUTO_LEVEL === 'experimental' ? h('p', { class: 'fine', text: auto.levelNote() }) : null);
    put(host, fileTag, fileJson,
      h('div', { class: 'table-tennis-home' },
        h('div', { class: 'table-tennis-entry' }, h('h3', { text: '比賽標記' }),
          h('p', { class: 'fine', text: '邊看影片（或不用影片）記每一回合、每一拍；比分、發球輪轉、雙打擊球順序自動推導。旋轉、技術、落點都是標記者的判讀。' }),
          h('div', { class: 'table-tennis-ctlrow' },
            h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-tag-video', onclick: () => fileTag.click() }, '標記比賽（選影片）'),
            h('button', { type: 'button', class: 'btn', id: 'table-tennis-tag-novideo', onclick: () => { ctx.homeError(''); ctx.resetAll(); openSetup({}); } }, '不用影片，直接記錄'),
            h('button', { type: 'button', class: 'btn', id: 'table-tennis-load-json', onclick: () => fileJson.click() }, '載入紀錄檔（JSON）'))),
        autoCard,
        !stroke.enabled() ? null : h('div', { class: 'table-tennis-entry', id: 'table-tennis-stroke-entry' }, h('h3', { text: '分析揮拍（單人練習影片）：開發中' }),
          h('p', { class: 'fine', text: '一個人的正手、反手攻球與拉球。鏡頭固定在持拍側前方約 45°、胸口高度，全身入鏡，每秒 60 格以上。只看身體與手腕（姿勢模型沒有球拍），數值是描述性的，沒有好壞判斷。' }),
          stroke.homeButtons()),
        h('p', { class: 'fine', text: '「先看示範」是一場模擬的比賽（不是真實資料），可以直接看分析頁的樣子。' })),
      savedList());
    if (state.saveMsg) put(host, h('p', { class: 'notice', text: state.saveMsg }));
  }

  return {
    state,
    renderHome,
    startFromFile(file) { openSetup({ file }); },
    startDemo() {
      const m = demoMatch({ seed: 7, discipline: 'MS' });
      state.match = m;
      saveNow(m);
      openAnalysis(m);
    },
    onLeave() {
      clearTimeout(timer);
      if (state.match && state.view === 'tag') saveNow(state.match);
      tag.release(); releaseUrl();
      auto.onLeave(); stroke.onLeave();
      state.view = 'home';
    },
    resetEngine() { stroke.resetEngine(); },
  };
}
