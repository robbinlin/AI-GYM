// 網球「我的進度」的介面（規格 4.1、4.2 的 1–3、4.6 的 1、4、5、6、第 6 節、第 13 節）：
// 首頁的卡片、結果頁的儲存提示與自動儲存、#view-tn-history 畫面（球員、紀錄列表、資料管理）。
// 時間線（M4）、練習重點與前後對照（M3）、保留影片（M5）不在這裡。
// 使用者打的字（球員名稱、紀錄名稱、備註、匯入檔的內容）一律當成文字節點。
import { createProgressStore } from './tennis-storage.js';
import { sessionFromResult, labelFromName, exportFilename, LIMITS, IMPORT_MSG, cleanName } from '../sports/tennis/history.js';
import { TYPE_NAME } from '../sports/tennis/strokes.js';
import { ISSUE } from '../sports/tennis/diagnose.js';
import { METRIC } from '../sports/tennis/metrics.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]); }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const UNDO_MS = 10000, EDIT_DELAY = 1000;
const MSG = {
  blocked: '這個瀏覽器不允許網頁存資料，重新整理後進度會消失。請用「匯出 JSON」存成檔案。',
  quota: '儲存空間不足，剛才的變更沒有存起來。',
  readonly: '這些資料是較新版本建立的，為了避免弄壞，這個版本只能看。請重新整理頁面取得新版。',
  broken: '進度資料讀不出來，已另外保留一份。',
  sessions: `紀錄已達 ${LIMITS.sessions} 筆上限。`,
  bytes: '進度資料的儲存空間已達 2.5 MB 上限。',
  profiles: `球員最多 ${LIMITS.profiles} 位。要新增請先刪除一位。`,
};
const fmtDate = (iso) => { const d = new Date(iso); if (Number.isNaN(+d)) return '—'; const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
const kb = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const typesText = (t) => Object.entries(t || {}).map(([k, n]) => `${TYPE_NAME[k] || k} ${n}`).join('、');

let inst = null;
/** 整個頁面共用一個（首頁卡片、結果頁、進度畫面都用它）。ctx：{ show, getDownloads } */
export function getTennisProgress(ctx) { if (!inst) inst = createTennisProgress(ctx); else if (ctx) Object.assign(inst.ctx, ctx); return inst; }

function createTennisProgress(ctx0) {
  const ctx = { ...ctx0 };
  const store = createProgressStore();
  const ui = { cur: null, saved: null, dismissed: false, undoTimer: 0, editTimer: 0, pendingEdit: null, fail: null, flash: null, importPlan: null, edit: null, confirm: null, hooks: null };
  if (typeof window !== 'undefined') window.addEventListener('storage', (e) => store.handleStorageEvent(e));
  store.onChange(() => { renderHome(); if (visible()) renderView(); });
  const visible = () => { const v = $('#view-tn-history'); return v && !v.hidden; };
  const st = () => store.status();

  // ---------- 下載（宿主的下載介面 → 一般下載連結 → 顯示文字讓使用者複製） ----------
  async function download(filename, text, mime, box) {
    const showText = () => {
      const ta = h('textarea', { class: 'mono', rows: 6, readonly: true, 'aria-label': `${filename} 的內容` }); ta.value = text;
      box.textContent = ''; box.append(h('p', { class: 'fine', text: '這個環境不能直接下載，請把下面的文字全選複製，存成檔案。' }), ta); ta.focus(); ta.select();
    };
    try {
      const host = ctx.getDownloads?.();
      if (host) { await host.save({ filename, data: text }); return 'saved'; }
      if (window.claude?.use) { showText(); return 'shown'; }
      const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: mime })), download: filename });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return 'downloaded';
    } catch (e) { if (e?.code !== 'declined') showText(); return 'shown'; }
  }

  // ---------- 結果頁：第一次儲存、自動儲存、復原、原地更新 ----------
  /** 分析完成時由 tennis-main 呼叫。info：{ demo, fileName, source, edits } */
  function onResult(res, info) {
    flushEdit();
    clearTimeout(ui.undoTimer);
    ui.cur = { res, info }; ui.saved = null; ui.fail = null;
    if (!info.demo && !store.readonly && store.index.profiles.length && store.index.autoSave && store.activeProfile()) {
      const r = saveCurrent(); if (r.ok) armUndo();
    }
    renderSaveBar();
  }
  function buildSession(id, at, keepMeta) {
    const { res, info } = ui.cur;
    const old = keepMeta ? store.getSession(id) : null;
    return sessionFromResult(res, {
      id, profileId: old?.ok ? old.session.profileId : store.index.activeProfile, at, updatedAt: new Date().toISOString(),
      label: old?.ok ? old.session.label : labelFromName(info.fileName), note: old?.ok ? old.session.note : '', demo: false,
      source: info.source || { name: info.fileName }, edits: info.edits,
    });
  }
  function saveCurrent() {
    if (!ui.cur || ui.cur.info.demo) return { ok: false };
    const r = store.saveSession(buildSession(store.newId(), new Date().toISOString(), false));
    if (r.ok) { ui.saved = { id: r.id }; ui.fail = null; } else ui.fail = r;
    return r;
  }
  function armUndo() {
    clearTimeout(ui.undoTimer);
    ui.saved.undoUntil = Date.now() + UNDO_MS;
    ui.undoTimer = setTimeout(() => { if (ui.saved) ui.saved.undoUntil = 0; renderSaveBar(); }, UNDO_MS);
  }
  /** 使用者改了拍型、擊球格、移除或補拍：同一筆原地更新（延遲 1 秒寫入）。 */
  function onEdit(res, edits) {
    if (!ui.cur) return;
    ui.cur = { res, info: { ...ui.cur.info, edits } };
    if (!ui.saved) return;
    clearTimeout(ui.editTimer);
    ui.pendingEdit = true;
    ui.editTimer = setTimeout(flushEdit, EDIT_DELAY);
  }
  function flushEdit() {
    clearTimeout(ui.editTimer);
    if (!ui.pendingEdit || !ui.saved || !ui.cur) { ui.pendingEdit = null; return; }
    ui.pendingEdit = null;
    const cur = store.getSession(ui.saved.id);
    if (!cur.ok) return;
    const r = store.saveSession(buildSession(ui.saved.id, cur.session.at, true));
    ui.fail = r.ok ? null : r;
    renderSaveBar();
  }
  /** 離開結果頁（分析另一支影片等）：還沒寫入的修改先寫入。 */
  function onLeave() { flushEdit(); clearTimeout(ui.undoTimer); ui.cur = null; ui.saved = null; ui.fail = null; renderSaveBar(); }
  function failBox(r, box) {
    const text = r.reason === 'quota' ? MSG.quota : r.reason === 'limit' ? (MSG[r.what] || MSG.sessions) : r.reason === 'readonly' ? MSG.readonly : r.reason === 'blocked' ? MSG.blocked : '剛才的變更沒有存起來。';
    const msg = h('div', { class: 'notice bad' }, h('b', { text }), r.reason === 'quota' || (r.reason === 'limit' && r.what !== 'profiles') ? '可以先把全部紀錄匯出成檔案，再刪掉舊的紀錄。' : '');
    if (r.reason === 'quota' || (r.reason === 'limit' && r.what !== 'profiles')) {
      const out = h('div');
      msg.append(h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn small', onclick: () => download(exportFilename(), JSON.stringify(store.exportJSON({ includeDemo: true }), null, 1), 'application/json', out) }, '匯出全部（JSON）'),
        h('button', { type: 'button', class: 'btn small', onclick: () => { const d = store.deleteOldest(20); flashMsg(d.ok ? `已刪除最舊的 ${d.deleted} 筆（基準與對照組沒有刪）。` : '刪除失敗。'); if (ui.cur && !ui.saved && ui.fail) { const again = saveCurrent(); if (again.ok) armUndo(); } renderSaveBar(); } }, '刪除最舊的 20 筆')), out);
    }
    box.append(msg);
  }
  function renderSaveBar() {
    const bar = $('#tn-save'), btn = $('#tn-save-btn');
    if (!bar) return;
    bar.textContent = '';
    const cur = ui.cur;
    if (!cur || cur.info.demo) { bar.hidden = true; if (btn) btn.hidden = true; return; }
    const s = st();
    if (!s.persistent) bar.append(h('div', { class: 'notice' }, h('b', { text: '進度只存在記憶體裡' }), MSG.blocked));
    if (s.readonly) bar.append(h('div', { class: 'notice' }, h('b', { text: '進度目前只能看' }), MSG.readonly));
    if (ui.fail) failBox(ui.fail, bar);
    const first = !store.index.profiles.length && !s.readonly;
    if (ui.saved) {
      const p = store.index.profiles.find(x => x.id === store.getSession(ui.saved.id).session?.profileId) || store.activeProfile();
      const row = h('div', { class: 'tn-save-row' }, h('span', {}, '已存到「', h('b', { text: p ? p.name : '' }), '」的進度。'));
      if (ui.saved.undoUntil && ui.saved.undoUntil > Date.now()) row.append(h('button', { type: 'button', class: 'btn small', id: 'tn-save-undo', onclick: undoSave }, '復原'));
      row.append(h('button', { type: 'button', class: 'btn small ghost', onclick: open }, '看進度'));
      bar.append(row);
    } else if (first && !ui.dismissed && !ui.fail) {
      const input = h('input', { type: 'text', id: 'tn-save-name', value: '我', maxlength: String(LIMITS.name), 'aria-label': '球員名稱', autocomplete: 'off' });
      const err = h('p', { class: 'err', role: 'alert', hidden: true });
      bar.append(h('div', { class: 'tn-save-first' },
        h('p', { text: '要把這次的結果記到「我的進度」嗎？只存數字，不存影片。' }),
        h('div', { class: 'tn-save-row' }, h('label', { class: 'field inline' }, h('span', { text: '球員名稱' }), input),
          h('button', { type: 'button', class: 'btn small primary', id: 'tn-save-yes', onclick: () => {
            const name = cleanName(input.value);
            if (!name) { err.textContent = '請輸入球員名稱（可以不用真名）。'; err.hidden = false; input.focus(); return; }
            const p = store.addProfile(name);
            if (!p.ok) { ui.fail = p; renderSaveBar(); return; }
            const r = saveCurrent(); if (r.ok) armUndo();
            renderSaveBar();
          } }, '存起來'),
          h('button', { type: 'button', class: 'btn small ghost', id: 'tn-save-no', onclick: () => { ui.dismissed = true; renderSaveBar(); } }, '這次不要')), err));
    }
    bar.hidden = !bar.childNodes.length;
    if (btn) { btn.hidden = !!ui.saved || s.readonly || (first && !ui.dismissed); btn.onclick = manualSave; }
  }
  function manualSave() {
    if (!ui.cur) return;
    if (!store.index.profiles.length) { const p = store.addProfile('我'); if (!p.ok) { ui.fail = p; renderSaveBar(); return; } }
    saveCurrent();
    renderSaveBar();
  }
  function undoSave() {
    if (!ui.saved) return;
    const r = store.deleteSession(ui.saved.id);
    if (r.ok) { ui.saved = null; flashMsg('已復原，這次的結果沒有存。'); } else ui.fail = r;
    clearTimeout(ui.undoTimer);
    renderSaveBar();
  }
  function flashMsg(t) { ui.flash = t; if (visible()) renderView(); }

  // ---------- 首頁的卡片 ----------
  function renderHome() {
    const body = $('#tn-progress-body'), sub = $('#tn-progress-sub');
    if (!body) return;
    body.textContent = '';
    const p = store.activeProfile(), n = store.index.sessions.length;
    if (!n) {
      sub.textContent = '';
      body.append(h('p', { text: '分析完的結果可以存在這台裝置上，下次比較有沒有進步。' }),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'tn-progress-demo', onclick: () => { makeDemo(); open(); } }, '用示範資料試試看'), h('button', { type: 'button', class: 'btn small ghost', onclick: open }, '看進度')));
      return;
    }
    const mine = p ? store.sessionsOf(p.id).length : 0;
    sub.textContent = p ? `目前的球員：${p.name}` : '';
    body.append(h('p', {}, p ? `「${p.name}」有 ${mine} 筆紀錄` : `共 ${n} 筆紀錄`, p?.focus ? `；練習重點：${METRIC[p.focus.metric]?.name || ''}（${TYPE_NAME[p.focus.type] || ''}）` : '', '。'));
    body.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', id: 'tn-progress-open', onclick: open }, '看進度')));
  }

  // ---------- 示範資料 ----------
  async function makeDemo() {
    const [{ makeTennisRaw, GOOD }, { analyzeTennis }] = await Promise.all([import('../sports/tennis/demo.js'), import('../sports/tennis/session.js')]);
    if (store.readonly) return;
    let p = store.index.profiles.find(x => x.demo);
    if (!p) { const r = store.addProfile('示範球員', { demo: true }); if (!r.ok) { flashFail(r); return; } p = r.profile; }
    else store.setActive(p.id);
    if (store.sessionsOf(p.id).length) { renderView(); return; }
    const before = analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: [24, 28, 31, 26].map(turn => ({ kind: 'forehand', ...GOOD, turn })) }));
    const after = analyzeTennis(makeTennisRaw({ headingDeg: 30, seed: 3, strokes: [52, 58, 47, 61, 55].map(turn => ({ kind: 'forehand', ...GOOD, turn })) }));
    const t0 = Date.now() - 3 * 86400000;
    for (const [res, at, label] of [[before, t0, '示範：之前'], [after, Date.now() - 60000, '示範：之後']]) {
      const r = store.saveSession(sessionFromResult(res, { id: store.newId(), profileId: p.id, at: new Date(at).toISOString(), label, demo: true, source: { name: '示範資料' } }));
      if (!r.ok) { flashFail(r); return; }
    }
    flashMsg('已建立「示範球員」和兩筆合成的紀錄（之前、之後）。這些資料標記為示範，匯出時預設不含，可以整個刪掉。');
  }
  function flashFail(r) { ui.failView = r; if (visible()) renderView(); }

  // ---------- 我的進度畫面 ----------
  function open() {
    ui.edit = null; ui.confirm = null;
    ctx.show?.('tnhistory');
    renderView();
  }
  function setHooks(hooks) { ui.hooks = hooks; }
  const ro = () => store.readonly;
  function renderView() {
    const s = st();
    const back = $('#tnh-back');
    if (back) { back.hidden = !ui.hooks?.hasResult?.(); back.onclick = () => ui.hooks?.showResult?.(); }
    // 提醒
    const nb = $('#tnh-notices'); nb.textContent = '';
    const note = (cls, title, text, ...extra) => nb.append(h('div', { class: 'notice ' + cls }, h('b', { text: title }), text || '', ...extra));
    if (ui.flash) { note('info', ui.flash, ''); ui.flash = null; }
    if (ui.failView) { failBox(ui.failView, nb); ui.failView = null; }
    if (!s.persistent) note('', '進度只存在記憶體裡', MSG.blocked);
    if (s.readonly) note('', '只能看，不能改', MSG.readonly);
    if (s.broken) {
      const out = h('div');
      note('bad', MSG.broken, '新的紀錄可以照常儲存；還能讀的紀錄已經找回來。', h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'tnh-broken-dl', onclick: () => download(exportFilename(Date.now(), 'broken.txt'), store.brokenText() || '', 'text/plain', out) }, '下載那份資料')), out);
    }
    if (s.writeBackFailed) note('', '進度資料已經更新成新的格式，但存不回去', '這次開啟期間照常使用；原本的資料沒有被改動。');
    if (s.usage.warn) note('', '儲存空間快滿了', `已用 ${kb(s.usage.bytes)}／上限 2.5 MB，紀錄 ${s.usage.sessions}／${LIMITS.sessions} 筆。建議先匯出 JSON，再刪掉舊的紀錄。`);
    renderProfiles(); renderList(); renderData();
  }

  function renderProfiles() {
    const box = $('#tnh-profile'); box.textContent = '';
    const idx = store.index, p = store.activeProfile();
    $('#tnh-profile-sub').textContent = `${idx.profiles.length}／${LIMITS.profiles} 位`;
    if (!idx.profiles.length) {
      box.append(h('p', { class: 'help', text: '還沒有球員。分析完一段影片、按「存起來」就會建立；也可以先新增。' }));
    } else {
      const sel = h('select', { id: 'tnh-profile-select', 'aria-label': '目前的球員', disabled: ro(), onchange: (e) => { store.setActive(e.target.value); ui.edit = null; renderView(); renderHome(); } },
        ...idx.profiles.map(x => h('option', { value: x.id, selected: p && x.id === p.id }, `${x.name}${x.demo ? '（示範）' : ''}`)));
      box.append(h('div', { class: 'tn-save-row' }, h('label', { class: 'field inline' }, h('span', { text: '球員' }), sel)));
    }
    const full = idx.profiles.length >= LIMITS.profiles;
    const row = h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small', id: 'tnh-add', disabled: ro() || full, title: full ? MSG.profiles : null, onclick: () => { ui.edit = { kind: 'addProfile' }; renderProfiles(); } }, '新增球員'),
      p ? h('button', { type: 'button', class: 'btn small', id: 'tnh-rename', disabled: ro(), onclick: () => { ui.edit = { kind: 'renameProfile', id: p.id }; renderProfiles(); } }, '改名') : null,
      p ? h('button', { type: 'button', class: 'btn small ghost', id: 'tnh-del-profile', disabled: ro(), onclick: () => { ui.confirm = { kind: 'profile', id: p.id }; renderProfiles(); } }, '刪除球員') : null);
    box.append(row);
    if (full) box.append(h('p', { class: 'fine', text: MSG.profiles }));
    const auto = h('input', { type: 'checkbox', id: 'tnh-autosave', checked: idx.autoSave, disabled: ro(), onchange: (e) => store.setAutoSave(e.target.checked) });
    box.append(h('label', { class: 'check' }, auto, ' 分析完自動存到進度'));
    // 新增／改名
    if (ui.edit?.kind === 'addProfile' || ui.edit?.kind === 'renameProfile') {
      const isAdd = ui.edit.kind === 'addProfile';
      const input = h('input', { type: 'text', id: 'tnh-name-input', maxlength: String(LIMITS.name), value: isAdd ? '' : p?.name || '', 'aria-label': '球員名稱', autocomplete: 'off' });
      const err = h('p', { class: 'err', role: 'alert', hidden: true });
      const ok = () => {
        const r = isAdd ? store.addProfile(input.value) : store.renameProfile(ui.edit.id, input.value);
        if (!r.ok) { err.textContent = r.message || (r.reason === 'limit' ? MSG.profiles : r.reason === 'readonly' ? MSG.readonly : r.reason === 'quota' ? MSG.quota : '沒有存起來。'); err.hidden = false; return; }
        ui.edit = null; ui.flash = r.dupName ? '已經有同名的球員；兩位會分開記錄。' : null; renderView(); renderHome();
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') { ui.edit = null; renderProfiles(); } });
      box.append(h('div', { class: 'tn-inline-edit' }, h('label', { class: 'field inline' }, h('span', { text: isAdd ? '新球員的名稱' : '新的名稱' }), input),
        h('button', { type: 'button', class: 'btn small primary', id: 'tnh-name-ok', onclick: ok }, isAdd ? '新增' : '儲存'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.edit = null; renderProfiles(); } }, '取消'), err));
      setTimeout(() => input.focus(), 0);
    }
    if (ui.confirm?.kind === 'profile') {
      const pp = idx.profiles.find(x => x.id === ui.confirm.id);
      if (pp) {
        const n = store.sessionsOf(pp.id).length;
        box.append(confirmBox(`要刪除球員「${pp.name}」嗎？會一併刪掉他的 ${n} 筆紀錄、練習重點與對照組，刪了不能復原。`, '確定刪除球員', () => { store.deleteProfile(pp.id); ui.confirm = null; ui.flash = `已刪除「${pp.name}」和他的 ${n} 筆紀錄。`; renderView(); renderHome(); }, () => { ui.confirm = null; renderProfiles(); }));
      }
    }
  }
  function confirmBox(text, okLabel, onOk, onCancel) {
    const okBtn = h('button', { type: 'button', class: 'btn small danger', 'data-confirm': 'ok', onclick: onOk }, okLabel);
    setTimeout(() => okBtn.focus(), 0);
    return h('div', { class: 'tn-confirm', role: 'alertdialog', 'aria-label': text }, h('p', { text }), h('div', { class: 'actions' }, okBtn, h('button', { type: 'button', class: 'btn small ghost', onclick: onCancel }, '取消')));
  }

  function renderList() {
    const box = $('#tnh-list'); box.textContent = '';
    const p = store.activeProfile(), idx = store.index;
    const rows = p ? store.sessionsOf(p.id) : [];
    $('#tnh-list-sub').textContent = p ? `${rows.length} 筆（新到舊）` : '';
    if (!rows.length) {
      box.append(h('p', { class: 'help', id: 'tnh-empty', text: idx.sessions.length ? '這位球員還沒有紀錄。' : '還沒有任何紀錄。分析完的結果可以存在這台裝置上，下次比較有沒有進步。' }),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'tnh-demo', disabled: ro(), onclick: makeDemo }, '用示範資料試試看')));
      return;
    }
    const baselines = new Set(idx.profiles.map(x => x.focus?.baseline).filter(Boolean));
    const inPair = new Set(idx.pairs.flatMap(x => [x.a, x.b]));
    const ul = h('ul', { class: 'tnh-list' });
    for (const s of rows) {
      const bad = store.isBad(s.id);
      const tags = [];
      if (bad) tags.push(['bad', '這筆資料損壞']);
      if (baselines.has(s.id)) tags.push(['', '基準']);
      if (inPair.has(s.id)) tags.push(['', '對照組']);
      if (s.hasClip) tags.push(['', '有動作片段']);
      if (s.hasVideo) tags.push(['', '有保留影片']);
      if (s.demo) tags.push(['ref', '示範']);
      const li = h('li', { class: 'tnh-row' + (bad ? ' bad' : ''), 'data-id': s.id },
        h('div', { class: 'tnh-main' },
          h('b', { class: 'tnh-label', text: s.label || '未命名' }),
          h('span', { class: 'mono tnh-date', text: fmtDate(s.at) }),
          h('span', { class: 'tnh-meta', text: `${s.n} 拍${typesText(s.types) ? '・' + typesText(s.types) : ''}${s.main ? `・主要問題：${ISSUE[s.main]?.title || s.main}` : ''}` }),
          tags.length ? h('span', { class: 'tn-tags' }, ...tags.map(([c, t]) => h('span', { class: 'tn-tag ' + c, text: t }))) : null));
      if (!bad) { const full = store.getSession(s.id); if (full.ok && full.session.note) li.append(h('p', { class: 'tnh-note', text: full.session.note })); }
      const acts = h('div', { class: 'actions' });
      if (!bad) {
        acts.append(h('button', { type: 'button', class: 'btn small', 'data-act': 'rename', disabled: ro(), 'aria-label': `改名：${s.label}`, onclick: () => { ui.edit = { kind: 'label', id: s.id }; renderList(); } }, '改名'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'note', disabled: ro(), 'aria-label': `備註：${s.label}`, onclick: () => { ui.edit = { kind: 'note', id: s.id }; renderList(); } }, '加備註'));
      }
      acts.append(h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'delete', disabled: ro(), 'aria-label': `刪除：${s.label}`, onclick: () => { ui.confirm = { kind: 'session', id: s.id }; renderList(); } }, '刪除'));
      li.append(acts);
      if (ui.edit && ui.edit.id === s.id && (ui.edit.kind === 'label' || ui.edit.kind === 'note')) li.append(sessionEditor(s));
      if (ui.confirm?.kind === 'session' && ui.confirm.id === s.id) {
        const extra = [baselines.has(s.id) ? '它是練習重點的基準，刪掉後基準會清空' : '', inPair.has(s.id) ? '它所在的對照組也會一併刪除' : ''].filter(Boolean).join('；');
        li.append(confirmBox(`要刪除「${s.label}」（${fmtDate(s.at)}）這筆紀錄嗎？${extra ? extra + '。' : ''}刪了不能復原。`, '確定刪除', () => {
          const r = store.deleteSession(s.id); ui.confirm = null;
          if (ui.saved && ui.saved.id === s.id) { ui.saved = null; renderSaveBar(); }
          ui.flash = r.ok ? `已刪除「${s.label}」。` : MSG.quota; renderView(); renderHome();
        }, () => { ui.confirm = null; renderList(); }));
      }
      ul.append(li);
    }
    box.append(ul);
  }
  function sessionEditor(s) {
    const isNote = ui.edit.kind === 'note';
    const full = store.getSession(s.id);
    const input = isNote ? h('textarea', { id: 'tnh-edit-input', rows: 3, maxlength: String(LIMITS.note), 'aria-label': '備註' }) : h('input', { type: 'text', id: 'tnh-edit-input', maxlength: String(LIMITS.label), 'aria-label': '紀錄名稱', autocomplete: 'off' });
    input.value = isNote ? (full.ok ? full.session.note : '') : s.label;
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    const ok = () => {
      const r = store.updateSessionMeta(s.id, isNote ? { note: input.value } : { label: input.value });
      if (!r.ok) { err.textContent = r.message || (r.reason === 'quota' ? MSG.quota : r.reason === 'readonly' ? MSG.readonly : '沒有存起來。'); err.hidden = false; return; }
      ui.edit = null; renderList();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isNote) ok(); if (e.key === 'Escape') { ui.edit = null; renderList(); } });
    setTimeout(() => input.focus(), 0);
    return h('div', { class: 'tn-inline-edit' }, h('label', { class: 'field' }, h('span', { text: isNote ? `備註（${LIMITS.note} 字以內）` : `紀錄名稱（${LIMITS.label} 字以內）` }), input),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', id: 'tnh-edit-ok', onclick: ok }, '儲存'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.edit = null; renderList(); } }, '取消')), err);
  }

  function renderData() {
    const box = $('#tnh-data'); box.textContent = '';
    const s = st(), u = s.usage, p = store.activeProfile();
    $('#tnh-usage').textContent = `已用 ${kb(u.bytes)}／上限 2.5 MB；紀錄 ${u.sessions}／${LIMITS.sessions} 筆`;
    const scope = h('select', { id: 'tnh-scope', 'aria-label': '匯出範圍' }, h('option', { value: 'one', selected: !!p }, '這位球員'), h('option', { value: 'all', selected: !p }, '全部球員'));
    const demo = h('input', { type: 'checkbox', id: 'tnh-include-demo' });
    const out = h('div', { id: 'tnh-out' });
    const opts = () => ({ profileId: scope.value === 'one' && p ? p.id : null, includeDemo: demo.checked });
    box.append(
      h('div', { class: 'tn-save-row' }, h('label', { class: 'field inline' }, h('span', { text: '匯出範圍' }), scope), h('label', { class: 'check' }, demo, ' 包含示範資料')),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn small', id: 'tnh-export-json', onclick: () => download(exportFilename(), JSON.stringify(store.exportJSON(opts()), null, 1), 'application/json', out) }, '匯出 JSON（可以再匯入）'),
        h('button', { type: 'button', class: 'btn small', id: 'tnh-export-csv', onclick: () => download(exportFilename(Date.now(), 'csv'), store.exportCSV(opts()), 'text/csv;charset=utf-8', out) }, '匯出 CSV（每拍一列）'),
        h('label', { class: 'btn small' + (ro() ? ' disabled' : ''), for: 'tnh-import', 'aria-disabled': ro() ? 'true' : null }, '匯入 JSON'),
        h('input', { type: 'file', id: 'tnh-import', accept: '.json,application/json', class: 'visually-hidden', disabled: ro(), onchange: onImportFile })),
      h('p', { class: 'fine', text: '匯出的檔案包含球員名稱與備註，傳給別人前請留意。匯出檔不含動作片段與影片。' }),
      out);
    if (ui.importPlan) box.append(importPreview());
    box.append(
      h('p', { class: 'fine', text: '紀錄只存在這台裝置的瀏覽器裡，沒有密碼保護，同一個瀏覽器的任何人都看得到。瀏覽器可能在空間不足時自動清掉網站資料（尤其是 iOS Safari 長時間沒開的網站），請定期匯出 JSON 備份。' }));
    // 全部刪除
    const word = h('input', { type: 'text', id: 'tnh-wipe-word', 'aria-label': '輸入「刪除」兩個字確認', autocomplete: 'off', disabled: ro() });
    const wipe = h('button', { type: 'button', class: 'btn small danger', id: 'tnh-wipe', disabled: true, onclick: () => { if (word.value.trim() !== '刪除') return; const r = store.deleteAll(); ui.saved = null; renderSaveBar(); ui.flash = r.ok ? '已刪除這台裝置上所有網球進度資料。' : MSG.readonly; renderView(); renderHome(); } }, '刪除這台裝置上所有網球進度資料');
    word.addEventListener('input', () => { wipe.disabled = ro() || word.value.trim() !== '刪除'; });
    box.append(h('details', { class: 'tnh-wipe' }, h('summary', { text: '刪除全部資料' }),
      h('p', { class: 'help', text: '會刪掉所有球員、紀錄、練習重點與對照組，刪了不能復原。要繼續，請在下面輸入「刪除」兩個字。' }),
      h('div', { class: 'tn-save-row' }, word, wipe)));
  }
  async function onImportFile(ev) {
    const file = ev.target.files?.[0]; ev.target.value = '';
    if (!file) return;
    if (file.size > LIMITS.importBytes) { ui.flash = IMPORT_MSG.size; ui.importPlan = null; renderView(); return; }
    let text = '';
    try { text = await file.text(); } catch { ui.flash = '讀不到這個檔案。'; renderView(); return; }
    const r = store.previewImport(text, file.size);
    if (!r.ok) { ui.importPlan = null; ui.flash = IMPORT_MSG[r.reason] || IMPORT_MSG.format; renderView(); return; }
    ui.importPlan = { plan: r.plan, choices: Object.fromEntries(r.plan.conflicts.map(c => [c.id, 'merge'])) };
    renderView();
  }
  function importPreview() {
    const { plan, choices } = ui.importPlan, c = plan.counts;
    const box = h('div', { class: 'tn-confirm', id: 'tnh-import-preview' },
      h('p', { id: 'tnh-import-summary', text: `這個檔案有 ${c.profiles} 位球員、${c.sessions} 筆紀錄。其中 ${c.dup} 筆已經在這台裝置上（會略過），${c.bad} 筆資料有問題（會略過）。` }));
    for (const cf of plan.conflicts) {
      const name = `conf-${cf.id}`;
      const opt = (v, label) => h('label', { class: 'check' }, h('input', { type: 'radio', name, value: v, checked: choices[cf.id] === v, onchange: () => { choices[cf.id] = v; } }), ' ', label);
      box.append(h('fieldset', { class: 'tnh-conflict' }, h('legend', {}, '匯入的球員「', h('b', { text: cf.name }), '」和這台裝置上的球員同名'),
        opt('merge', `合併到現有的「${cf.existingName}」`), opt('new', '另存為新的球員')));
    }
    box.append(h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small primary', id: 'tnh-import-ok', disabled: !plan.sessions.length && !plan.profiles.length, onclick: () => {
        const r = store.importPlan(plan, choices);
        ui.importPlan = null;
        if (r.ok) ui.flash = `已匯入 ${r.added} 筆紀錄。`;
        else if (r.reason === 'limit') ui.flash = r.over?.bytes ? `匯入後會超過 2.5 MB 的儲存上限（多約 ${kb(r.over.bytes)}），整批都沒有匯入。` : `匯入後會超過上限${r.over?.sessions ? `（紀錄多 ${r.over.sessions} 筆）` : ''}${r.over?.profiles ? `（球員多 ${r.over.profiles} 位）` : ''}，整批都沒有匯入。請先刪掉一些再匯入。`;
        else ui.flash = r.reason === 'quota' ? MSG.quota : r.reason === 'readonly' ? MSG.readonly : '沒有匯入。';
        renderView(); renderHome();
      } }, '匯入'),
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.importPlan = null; renderView(); } }, '取消')));
    return box;
  }

  renderHome();
  return { ctx, store, onResult, onEdit, onLeave, open, renderHome, renderView, setHooks, makeDemo, get ui() { return ui; } };
}
