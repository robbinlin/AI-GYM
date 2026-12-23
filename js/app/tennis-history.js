// 網球「我的進度」的介面（規格 4.1、4.2 的 1–3、4.6 的 1、4、5、6、第 6 節、第 13 節）：
// 首頁的卡片、結果頁的儲存提示與自動儲存、#view-tn-history 畫面（球員、紀錄列表、資料管理）。
// 也包含：練習重點卡與對照組列表（M3）、時間線圖（M4）、動作片段與保留影片的管理（M5）。前後對照畫面在 tennis-compare.js。
// 使用者打的字（球員名稱、紀錄名稱、備註、匯入檔的內容）一律當成文字節點。
import { createProgressStore, createMediaStore, MEDIA_LIMITS } from './tennis-storage.js';
import { sessionFromResult, labelFromName, exportFilename, LIMITS, IMPORT_MSG, cleanName, timeline, timelineTypes, timelineMetrics, FOCUS_METRICS, atMs } from '../sports/tennis/history.js';
import { TYPE_NAME } from '../sports/tennis/strokes.js';
import { ISSUE } from '../sports/tennis/diagnose.js';
import { METRIC, fmtValue, fmtNum, refLines, goalText, issueText, GOAL_VS_ISSUE } from '../sports/tennis/metrics.js';
import { SPACING_MODE } from '../sports/tennis/spacing.js';
import { verdictLabel } from '../sports/tennis/compare.js';
import { refLegend } from './tennis-compare.js';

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
const svgEl = (tag, attrs = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
const focusName = (metric, type) => `${METRIC[metric]?.name || metric}（${TYPE_NAME[type] || type}）`;
const md = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '—' : `${d.getMonth() + 1}/${d.getDate()}`; };
const focusable = (k) => FOCUS_METRICS.includes(k) && (k !== 'space' || SPACING_MODE === 'classify') && !METRIC[k]?.refOnly;

let inst = null;
/** 整個頁面共用一個（首頁卡片、結果頁、進度畫面都用它）。ctx：{ show, getDownloads } */
export function getTennisProgress(ctx) { if (!inst) inst = createTennisProgress(ctx); else if (ctx) Object.assign(inst.ctx, ctx); return inst; }

function createTennisProgress(ctx0) {
  const ctx = { ...ctx0 };
  const store = createProgressStore();
  const media = createMediaStore();
  let api = null;
  const getCompare = async () => (await import('./tennis-compare.js')).getTennisCompare({ show: ctx.show, progress: api });
  const ui = { cur: null, saved: null, dismissed: false, undoTimer: 0, editTimer: 0, pendingEdit: null, fail: null, flash: null, importPlan: null, edit: null, confirm: null, hooks: null, tlType: null, tlOffset: {}, tlTable: {}, tlSel: null, mediaStat: null };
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
        h('button', { type: 'button', class: 'btn small', onclick: () => { const d = store.deleteOldest(20); for (const id of d.ids || []) media.deleteFor(id); flashMsg(d.ok ? `已刪除最舊的 ${d.deleted} 筆（基準與對照組沒有刪）。` : '刪除失敗。'); if (ui.cur && !ui.saved && ui.fail) { const again = saveCurrent(); if (again.ok) armUndo(); } renderSaveBar(); } }, '刪除最舊的 20 筆')), out);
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
  /** 前後對照要用的：目前的結果還沒存就存起來（沒有球員就建立「我」）。 */
  function saveNow() {
    if (!ui.cur || ui.cur.info.demo) return { ok: false };
    if (ui.saved) return { ok: true };
    if (!store.index.profiles.length) { const p = store.addProfile('我'); if (!p.ok) { ui.fail = p; renderSaveBar(); return p; } }
    const r = saveCurrent(); if (r.ok) armUndo();
    renderSaveBar();
    return r;
  }
  function manualSave() {
    if (!ui.cur) return;
    if (!store.index.profiles.length) { const p = store.addProfile('我'); if (!p.ok) { ui.fail = p; renderSaveBar(); return; } }
    saveCurrent();
    renderSaveBar();
  }
  function undoSave() {
    if (!ui.saved) return;
    const id = ui.saved.id, r = store.deleteSession(id);
    if (r.ok) { media.deleteFor(id); ui.saved = null; flashMsg('已復原，這次的結果沒有存。'); } else ui.fail = r;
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
    const made = [];
    for (const [res, at, label] of [[before, t0, '示範：之前'], [after, Date.now() - 60000, '示範：之後']]) {
      const sess = sessionFromResult(res, { id: store.newId(), profileId: p.id, at: new Date(at).toISOString(), label, demo: true, source: { name: '示範資料', width: 720, height: 1280, fps: 30 } });
      const r = store.saveSession(sess);
      if (!r.ok) { flashFail(r); return; }
      made.push({ res, session: store.getSession(r.id).session });
    }
    // 練習重點（之前那筆當基準）＋一個對照組；動作片段存進 IndexedDB（之後重新整理再打開時只有骨架）
    const [{ verdict }, cmp] = await Promise.all([import('../sports/tennis/compare.js'), getCompare()]);
    const F = { metric: 'turn', type: 'forehand' };
    store.setFocus(p.id, { ...F, baseline: made[0].session.id });
    const v = verdict(made[0].session, made[1].session, F);
    const { representative } = await import('../sports/tennis/compare.js');
    store.savePair({ profileId: p.id, a: made[0].session.id, b: made[1].session.id, ...F, strokeA: representative(made[0].session, F.type, F.metric)?.key ?? null, strokeB: representative(made[1].session, F.type, F.metric)?.key ?? null, anchor: 'metric', verdict: v.code, medA: v.mA, medB: v.mB });
    for (const m of made) { cmp.demoMem.set(m.session.id, m.res); await cmp.saveClip(m.session, m.res, F.type, F.metric); }
    refreshMedia();
    flashMsg('已建立「示範球員」、兩筆合成的紀錄（之前、之後）、練習重點「引拍轉肩（正拍）」和一個對照組。這些資料標記為示範，匯出時預設不含，可以整個刪掉。');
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
    renderProfiles(); renderFocusCard(); renderTimeline(); renderList(); renderData();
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
        box.append(confirmBox(`要刪除球員「${pp.name}」嗎？會一併刪掉他的 ${n} 筆紀錄、練習重點、對照組、動作片段與保留的影片，刪了不能復原。`, '確定刪除球員', () => { const ids = store.sessionsOf(pp.id).map(x => x.id); if (store.deleteProfile(pp.id).ok) for (const id of ids) media.deleteFor(id); ui.confirm = null; ui.flash = `已刪除「${pp.name}」和他的 ${n} 筆紀錄。`; renderView(); renderHome(); }, () => { ui.confirm = null; renderProfiles(); }));
      }
    }
  }
  function confirmBox(text, okLabel, onOk, onCancel) {
    const okBtn = h('button', { type: 'button', class: 'btn small danger', 'data-confirm': 'ok', onclick: onOk }, okLabel);
    setTimeout(() => okBtn.focus(), 0);
    return h('div', { class: 'tn-confirm', role: 'alertdialog', 'aria-label': text }, h('p', { text }), h('div', { class: 'actions' }, okBtn, h('button', { type: 'button', class: 'btn small ghost', onclick: onCancel }, '取消')));
  }

  // ---------- 練習重點卡與對照組（規格 4.6.2） ----------
  function latestWithType(pid, type) { return store.sessionsOf(pid).find(x => (x.types?.[type] || 0) > 0 && !store.isBad(x.id)) || null; }
  function renderFocusCard() {
    const box = $('#tnh-focus'); if (!box) return;
    box.textContent = '';
    const p = store.activeProfile();
    $('#tnh-focus-card').hidden = !p;
    if (!p) return;
    const f = p.focus, idx = store.index;
    const pairs = idx.pairs.filter(x => x.profileId === p.id).sort((a, b) => atMs(b.at) - atMs(a.at));
    if (f) {
      const base = f.baseline ? idx.sessions.find(x => x.id === f.baseline) : null;
      const last = pairs.find(x => x.metric === f.metric && x.type === f.type);
      box.append(h('p', { id: 'tnh-focus-text' }, '目前的練習重點：', h('b', { text: focusName(f.metric, f.type) }), '。',
        base ? `基準：${fmtDate(base.at)}「${base.label}」。` : '還沒有基準（下一筆有這個拍型的紀錄會自動成為基準）。',
        last ? `最近一次的結論：${verdictLabel(last.verdict, last.maybe, last.stale)}（${fmtDate(last.at)}）。` : ''));
    } else box.append(h('p', { class: 'help', text: '還沒有練習重點。可以在結果頁的問題卡按「設為練習重點」，或在這裡選一個（最近一筆有這個拍型的紀錄會當基準）。' }));
    // 改重點：指標＋拍型，基準＝最近一筆有這個拍型的紀錄
    const types = timelineTypes(idx, p.id).types;
    const opts = [];
    for (const t of types) for (const k of FOCUS_METRICS) if (focusable(k) && METRIC[k].types.includes(t) && idx.sessions.some(x => x.profileId === p.id && x.trend?.[t]?.[k])) opts.push({ metric: k, type: t });
    if (ui.edit?.kind === 'focus' && opts.length) {
      const sel = h('select', { id: 'tnh-focus-select', 'aria-label': '練習重點' }, ...opts.map((o, i) => h('option', { value: String(i), selected: f && o.metric === f.metric && o.type === f.type }, focusName(o.metric, o.type))));
      box.append(h('div', { class: 'tn-inline-edit' }, h('label', { class: 'field inline' }, h('span', { text: '新的練習重點' }), sel),
        h('p', { class: 'fine', text: '舊的重點會記在進度裡（時間線上看得到期間）；基準改成最近一筆有這個拍型的紀錄。' }),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', id: 'tnh-focus-ok', onclick: () => { const o = opts[+sel.value]; const b = latestWithType(p.id, o.type); const r = store.setFocus(p.id, { ...o, baseline: b?.id ?? null }); ui.edit = null; ui.flash = r.ok ? `練習重點改成「${focusName(o.metric, o.type)}」。` : MSG.quota; renderView(); renderHome(); } }, '設為練習重點'),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.edit = null; renderFocusCard(); } }, '取消'))));
    } else {
      box.append(h('div', { class: 'actions' },
        opts.length ? h('button', { type: 'button', class: 'btn small', id: 'tnh-focus-change', disabled: ro(), onclick: () => { ui.edit = { kind: 'focus' }; renderFocusCard(); } }, f ? '改重點' : '選練習重點') : null,
        f ? h('button', { type: 'button', class: 'btn small ghost', id: 'tnh-focus-end', disabled: ro(), onclick: () => { const r = store.endFocus(p.id); ui.flash = r.ok ? '已結束這個練習重點（期間記在進度裡）。' : MSG.quota; renderView(); renderHome(); } }, '結束這個重點') : null));
    }
    if (pairs.length) {
      const ul = h('ul', { class: 'tnh-pairs', id: 'tnh-pairs' });
      for (const pr of pairs) {
        const a = idx.sessions.find(x => x.id === pr.a), b = idx.sessions.find(x => x.id === pr.b);
        ul.append(h('li', {}, h('span', {}, h('b', { text: verdictLabel(pr.verdict, pr.maybe, pr.stale) }), `・${focusName(pr.metric, pr.type)}・${a ? md(a.at) : '?'} → ${b ? md(b.at) : '?'}`, pr.medA != null && pr.medB != null ? `（${fmtValue(pr.metric, pr.medA)} → ${fmtValue(pr.metric, pr.medB)}）` : ''),
          h('button', { type: 'button', class: 'btn small', 'data-pair': pr.id, 'aria-label': `打開對照組：${focusName(pr.metric, pr.type)}，${a ? fmtDate(a.at) : ''} 到 ${b ? fmtDate(b.at) : ''}，${verdictLabel(pr.verdict, pr.maybe, pr.stale)}`, onclick: () => openPair(pr.id) }, '打開')));
      }
      box.append(h('h3', { text: '對照組' }), ul);
    }
  }
  async function openPair(id) { const c = await getCompare(); if (!c.openPair(id)) { ui.flash = '這個對照組的紀錄讀不出來。'; renderView(); } }
  async function openSessions(a, b, metric, type) { const c = await getCompare(); return c.openSessions(a, b, metric, type); }

  // ---------- 時間線（規格 4.6.3） ----------
  function renderTimeline() {
    const card = $('#tnh-timeline-card'), box = $('#tnh-timeline'); if (!box) return;
    box.textContent = '';
    const p = store.activeProfile();
    const tt = p ? timelineTypes(store.index, p.id) : { types: [] };
    card.hidden = !tt.types.length;
    if (!tt.types.length) return;
    if (!tt.types.includes(ui.tlType)) ui.tlType = tt.def;
    const type = ui.tlType;
    box.append(h('div', { class: 'seg', role: 'group', 'aria-label': '拍型', id: 'tnh-tl-types' }, ...tt.types.map(t => h('button', { type: 'button', class: 'btn small' + (t === type ? ' on' : ''), 'aria-pressed': t === type ? 'true' : 'false', 'data-type': t, onclick: () => { ui.tlType = t; ui.tlSel = null; renderTimeline(); } }, `${TYPE_NAME[t] || t}（${tt.counts[t]} 拍）`))));
    const { main, other } = timelineMetrics(store.index, p.id, type);
    const first = main.length ? main : other.slice(0, 1);
    const rest = main.length ? other : other.slice(1);
    for (const k of first) box.append(chartCard(p, type, k));
    if (rest.length) {
      const det = h('details', { class: 'tnh-more', id: 'tnh-tl-more' }, h('summary', { text: `顯示其他指標（${rest.length}）` }));
      det.addEventListener('toggle', () => { if (det.open && !det.dataset.done) { det.dataset.done = '1'; for (const k of rest) det.append(chartCard(p, type, k)); } });
      box.append(det);
    }
    box.append(h('p', { class: 'fine', text: `每一點是那次紀錄裡這個拍型的中位數，上下短線是第 25 到第 75 百分位；空心點是有效拍數少於 3 拍。菱形是練習重點的基準，底色是練習重點的期間，上方的括線連起一個對照組（「可能」＝拍數少）。橫軸是紀錄的先後（等距），不是實際的日期間隔。${GOAL_VS_ISSUE}` }));
  }
  function chartCard(p, type, metric) {
    const key = `${type}.${metric}`, offset = ui.tlOffset[key] || 0;
    const tl = timeline(store.index, p.id, type, metric, { offset });
    const m = METRIC[metric];
    const wrap = h('figure', { class: 'tl-chart', 'data-metric': metric });
    const unit = m.unit === '°' ? '度' : m.unit;
    const it = issueText(metric);
    wrap.append(h('figcaption', {}, h('b', { text: m.name }), h('span', { class: 'sub', text: `${unit}・目標 ${goalText(metric)}${it ? `・問題門檻 ${it}` : ''}` })));
    wrap.append(refLegend(metric));
    const plot = h('div', { class: 'tl-plot' });
    wrap.append(plot);
    // 滑過時的提示只給看得到的人（不是即時朗讀區，不然每移一下滑鼠就念一次）；鍵盤與螢幕閱讀器用每一點自己的說明和下方的選取區
    const tip = h('div', { class: 'tl-tip', 'aria-hidden': 'true', hidden: true });
    plot.append(tip);
    const sel = h('div', { class: 'tl-sel', id: `tl-sel-${metric}`, 'aria-live': 'polite' });
    const tableOn = !!ui.tlTable[key];
    const table = tableOn ? tlTable(tl, metric) : null;
    const nav = h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'table', 'aria-expanded': tableOn ? 'true' : 'false', onclick: () => { ui.tlTable[key] = !tableOn; renderTimeline(); } }, tableOn ? '收起表格' : '改用表格看'),
      tl.earlier > 0 ? h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'earlier', onclick: () => { ui.tlOffset[key] = offset + 60; renderTimeline(); } }, `看更早的（還有 ${tl.earlier} 筆）`) : null,
      offset ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.tlOffset[key] = 0; renderTimeline(); } }, '看最近的') : null);
    wrap.append(sel, nav);
    if (table) wrap.append(table);
    // 版面寬度量得到之後才畫（座標就是螢幕像素，字才不會被縮小）
    requestAnimationFrame(() => drawChart(plot, tip, sel, tl, p));
    return wrap;
  }
  function drawChart(plot, tip, sel, tl, prof) {
    const { points: P, metric } = tl, n = P.length, m = METRIC[metric];
    plot.querySelector('svg')?.remove();
    const W = Math.max(280, Math.round(plot.clientWidth || 600)), H = 200, L = 42, R = 14, T = 30, B = 26, pw = W - L - R, ph = H - T - B;
    const slot = pw / Math.max(1, n), x = (i) => L + slot * (i + 0.5);
    const RL = refLines(metric), band = RL.band;
    const vals = P.flatMap(q => [q.med, q.q1, q.q3]).filter(Number.isFinite), lines = [...RL.goal, ...RL.issue];
    let lo = Math.min(...vals, ...lines, ...(band || [])), hi = Math.max(...vals, ...lines, ...(band || []));
    if (!(hi > lo)) { lo -= 1; hi += 1; }
    const span0 = hi - lo; lo -= span0 * 0.08; hi += span0 * 0.08;
    const stepRaw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(stepRaw))), step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s2 => s2 >= stepRaw) || stepRaw;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const y = (v) => T + (hi - v) / (hi - lo) * ph;
    const it = issueText(metric);
    // 整張圖是一個群組：裝飾的線與字對螢幕閱讀器隱藏；每一點、每一個對照組是可以用 Tab 走到、有說明的按鈕。數字也可以用「改用表格看」查看。
    const svg = svgEl('svg', { class: 'tl-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'group',
      'aria-label': `${m.name}的時間線：${n} 筆紀錄${n ? `，最近一次中位數 ${fmtValue(metric, P[n - 1].med)}` : ''}；目標 ${goalText(metric)}${it ? `，問題門檻 ${it}` : ''}。可以用 Tab 走過每一筆，數字也可以用「改用表格看」查看。` });
    const deco = svgEl('g', { 'aria-hidden': 'true' });
    svg.append(deco);
    // 練習重點的期間（底色＋名稱）
    for (const f of tl.focus) {
      const x0 = x(f.i0) - slot / 2, x1 = x(f.i1) + slot / 2;
      deco.append(svgEl('rect', { class: 'tl-focus' + (f.metric === metric ? ' same' : ''), x: x0, y: T, width: x1 - x0, height: ph }));
      deco.append(svgEl('text', { class: 'tl-focus-label', x: x0 + 4, y: T + 12 }, `重點：${METRIC[f.metric]?.short || METRIC[f.metric]?.name || f.metric}${f.current ? '（目前）' : ''}`));
    }
    if (band) deco.append(svgEl('rect', { class: 'tl-band', x: L, y: y(band[1]), width: pw, height: Math.max(1, y(band[0]) - y(band[1])) }));
    for (let v = lo; v <= hi + step * 1e-6; v += step) {
      deco.append(svgEl('line', { class: 'tl-grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      deco.append(svgEl('text', { class: 'tl-axis', x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end' }, fmtNum(metric, +v.toFixed(6))));
    }
    // 目標（實線）與問題門檻（虛線），各自標上名稱；兩條線重疊時只寫一次
    const same = RL.goal.length === 1 && RL.issue.length === 1 && RL.goal[0] === RL.issue[0];
    for (const G of RL.goal) {
      deco.append(svgEl('line', { class: 'tl-goal', x1: L, x2: W - R, y1: y(G), y2: y(G) }));
      deco.append(svgEl('text', { class: 'tl-goal-label', x: L + 4, y: y(G) - 4 }, same ? `目標＝問題門檻 ${fmtValue(metric, G)}` : `目標 ${fmtValue(metric, G)}`));
    }
    for (const Iv of RL.issue) {
      deco.append(svgEl('line', { class: 'tl-ref tl-issue', x1: L, x2: W - R, y1: y(Iv), y2: y(Iv) }));
      if (!same) deco.append(svgEl('text', { class: 'tl-issue-label', x: W - R, y: y(Iv) - 4, 'text-anchor': 'end' }, `問題門檻 ${fmtValue(metric, Iv)}`));
    }
    // 算法改版：斷線並標示
    for (const i of tl.breaks) {
      const bx = x(i) - slot / 2;
      deco.append(svgEl('line', { class: 'tl-break', x1: bx, x2: bx, y1: T, y2: T + ph }));
      deco.append(svgEl('text', { class: 'tl-focus-label', x: bx + 3, y: T + ph - 4 }, '算法改版'));
    }
    const segs = []; let cur = [];
    P.forEach((q, i) => { if (tl.breaks.includes(i) && cur.length) { segs.push(cur); cur = []; } cur.push(i); });
    if (cur.length) segs.push(cur);
    for (const sg of segs) if (sg.length > 1) deco.append(svgEl('path', { class: 'tl-line', d: sg.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)} ${y(P[i].med).toFixed(1)}`).join('') }));
    // 每筆：上下短線（第 25–75 百分位）＋點（中位數）
    P.forEach((q, i) => {
      if (Number.isFinite(q.q1) && Number.isFinite(q.q3) && q.q3 > q.q1) deco.append(svgEl('line', { class: 'tl-iqr', x1: x(i), x2: x(i), y1: y(q.q3), y2: y(q.q1) }));
      const cls = 'tl-pt' + (q.hollow ? ' hollow' : '') + (q.baseline ? ' base' : '');
      if (q.baseline) { const r = 6.5, cx = x(i), cy = y(q.med); deco.append(svgEl('path', { class: cls, d: `M${cx} ${cy - r}L${cx + r} ${cy}L${cx} ${cy + r}L${cx - r} ${cy}Z`, 'data-id': q.id })); }
      else deco.append(svgEl('circle', { class: cls, cx: x(i), cy: y(q.med), r: 4.5, 'data-id': q.id }));
    });
    // 日期刻度（放不下就隔幾個標一個）
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 52))));
    P.forEach((q, i) => { if (i % every === 0 || i === n - 1) deco.append(svgEl('text', { class: 'tl-axis', x: x(i), y: H - 8, 'text-anchor': 'middle' }, md(q.at))); });
    const cross = svgEl('line', { class: 'tl-cross', x1: 0, x2: 0, y1: T, y2: T + ph, opacity: 0 });
    deco.append(cross);
    // 互動：滑鼠十字線找最近的一筆（只有畫面上的提示）；點一下或 Enter 選取（下方的選取區會朗讀）
    const show = (i) => {
      const q = P[i]; if (!q) return;
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('opacity', 1);
      tip.textContent = '';
      tip.append(h('b', { text: fmtValue(metric, q.med) }), h('span', { text: ` 中位數・${fmtDate(q.at)}` }), h('br'), h('span', { text: q.label }), h('br'),
        h('span', { class: 'fine', text: pointText(q, metric) }));
      tip.hidden = false;
      const px = x(i) / W * plot.clientWidth;
      tip.style.left = `${Math.max(4, Math.min(plot.clientWidth - tip.offsetWidth - 4, px - tip.offsetWidth / 2))}px`;
      tip.style.top = `${Math.max(0, y(q.med) / H * plot.clientHeight - tip.offsetHeight - 12)}px`;
    };
    const hide = () => { cross.setAttribute('opacity', 0); tip.hidden = true; };
    const nearest = (ev) => { const r = svg.getBoundingClientRect(); const fx = (ev.clientX - r.left) / r.width * W; return Math.max(0, Math.min(n - 1, Math.round((fx - L) / slot - 0.5))); };
    const hit = svgEl('rect', { class: 'tl-hit', x: L, y: T, width: pw, height: ph, 'aria-hidden': 'true' });
    hit.addEventListener('pointermove', (ev) => show(nearest(ev)));
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('click', (ev) => select(nearest(ev)));
    svg.append(hit);
    P.forEach((q, i) => {
      const g = svgEl('circle', { class: 'tl-key', cx: x(i), cy: y(q.med), r: 12, tabindex: '0', role: 'button', 'aria-label': `${fmtDate(q.at)}「${q.label}」：中位數 ${fmtValue(metric, q.med)}；${pointText(q, metric)}。按 Enter 看這筆的摘要` });
      g.addEventListener('focus', () => show(i)); g.addEventListener('blur', hide);
      g.addEventListener('pointermove', () => show(i));
      g.addEventListener('click', () => select(i));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i); } });
      svg.append(g);
    });
    // 對照組：兩個點之間的括線＋結論（可以用 Tab 走到）
    tl.pairs.forEach((pr) => {
      const x0 = x(Math.min(pr.ia, pr.ib)), x1 = x(Math.max(pr.ia, pr.ib)), yy = T - 10;
      const label = verdictLabel(pr.verdict, pr.maybe, pr.stale);
      const g = svgEl('g', { class: 'tl-pair', tabindex: '0', role: 'button', 'aria-label': `對照組：${label}，按 Enter 打開`, 'data-pair': pr.id });
      g.append(svgEl('path', { class: 'tl-bracket', d: `M${x0} ${yy + 7}V${yy}H${x1}V${yy + 7}`, 'aria-hidden': 'true' }));
      g.append(svgEl('text', { class: 'tl-pair-label', x: (x0 + x1) / 2, y: yy - 4, 'text-anchor': 'middle', 'aria-hidden': 'true' }, pr.stale ? `${verdictLabel(pr.verdict, pr.maybe)}？` : label));
      g.append(svgEl('rect', { class: 'tl-hit', x: x0 - 4, y: yy - 18, width: x1 - x0 + 8, height: 26 }));
      g.addEventListener('click', () => openPair(pr.id));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPair(pr.id); } });
      svg.append(g);
    });
    function select(i) {
      const q = P[i]; if (!q) return;
      sel.textContent = '';
      const base = prof.focus?.baseline;
      sel.append(h('p', {}, h('b', { text: q.label }), `（${fmtDate(q.at)}）：中位數 ${fmtValue(metric, q.med)}；${pointText(q, metric)}。`),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn small', 'data-act': 'goto', onclick: () => { const row = document.querySelector(`.tnh-row[data-id="${q.id}"]`); if (row) { row.classList.add('hl'); row.scrollIntoView({ block: 'center' }); row.querySelector('button')?.focus(); setTimeout(() => row.classList.remove('hl'), 2000); } } }, '看這筆'),
          base && base !== q.id ? h('button', { type: 'button', class: 'btn small', 'data-act': 'vsbase', onclick: async () => { const r = await openSessions(base, q.id, metric, tl.type); if (!r.ok) { sel.append(h('p', { class: 'err', role: 'alert', text: r.message })); } } }, '和基準比較') : null));
    }
    plot.prepend(svg);
  }
  /** 一筆的說明：有效拍數、未達標（離目標）、超過問題門檻（和結論卡、表格同一個定義）。 */
  function pointText(q, metric) {
    const it = issueText(metric);
    return [`第 25–75 百分位 ${fmtNum(metric, q.q1)}–${fmtNum(metric, q.q3)}`, `有效 ${q.n} 拍`, q.nGoal != null ? `未達標 ${q.nGoal} 拍` : '', it ? `超過問題門檻 ${q.nBad} 拍` : '', q.baseline ? '基準' : '', q.hollow ? '拍數少' : ''].filter(Boolean).join('，');
  }
  function tlTable(tl, metric) {
    const t = h('table', { class: 'tl-table' });
    t.append(h('caption', { class: 'visually-hidden', text: `${METRIC[metric].name}的時間線（表格）` }),
      h('thead', {}, h('tr', {}, ...['日期', '名稱', '中位數', '第 25–75 百分位', '有效拍數', `未達標（目標 ${goalText(metric)}）`, ...(issueText(metric) ? [`超過問題門檻（${issueText(metric)}）`] : []), '標記'].map(x => h('th', { scope: 'col', text: x })))));
    const pairIds = new Set(tl.pairs.flatMap(p => [tl.points[p.ia]?.id, tl.points[p.ib]?.id]));
    const tb = h('tbody');
    tl.points.forEach((q, i) => tb.append(h('tr', {}, h('td', { class: 'mono', text: fmtDate(q.at) }), h('td', { text: q.label }), h('td', { class: 'mono', text: fmtValue(metric, q.med) }), h('td', { class: 'mono', text: `${fmtNum(metric, q.q1)}–${fmtNum(metric, q.q3)}` }), h('td', { text: String(q.n) }), h('td', { text: q.nGoal != null ? String(q.nGoal) : '—' }), ...(issueText(metric) ? [h('td', { text: String(q.nBad) })] : []),
      h('td', { text: [q.baseline ? '基準' : '', pairIds.has(q.id) ? '對照組' : '', q.hollow ? '拍數少' : '', tl.breaks.includes(i) ? `算法改版（${q.algo}）` : '', q.demo ? '示範' : ''].filter(Boolean).join('、') }))));
    t.append(tb);
    return h('div', { class: 'table-wrap' }, t);
  }

  // ---------- 動作片段與保留影片的儲存空間 ----------
  /**
   * 讀 IndexedDB 的清單，校正索引上的標記（有動作片段／有保留影片），並找出不屬於任何紀錄的影片與片段
   * （例如進度資料壞掉重建之後、或刪除紀錄時影片沒刪掉）。打開「我的進度」與頁面載入時各做一次。
   */
  async function refreshMedia(retry = 0) {
    const ver = media.version;
    const [v, c] = await Promise.all([media.videoList(), media.clipList()]);
    // 讀清單的期間有人在存或刪（例如剛存動作片段）：清單可能是舊的，等一下再對帳
    if (media.version !== ver) { if (retry < 5) setTimeout(() => refreshMedia(retry + 1), 300); return; }
    if (v.ok && c.ok) {
      const sync = store.syncMediaFlags(c.list.map(x => x.sessionId), v.list.map(x => x.sessionId));
      const ov = new Set(sync.orphanVideos || []);
      ui.mediaStat = { videos: v.list.length, vbytes: v.list.reduce((a, x) => a + (x.size || 0), 0), clips: c.list.length, orphanVideos: v.list.filter(x => ov.has(x.sessionId)), orphanClips: sync.orphanClips || [] };
    } else ui.mediaStat = { off: true, blocked: v.reason === 'blocked' || c.reason === 'blocked' };
    const el = $('#tnh-media'); if (el) { el.textContent = mediaText(); }
    renderOrphans();
  }
  const mediaText = () => { const m = ui.mediaStat; if (!m) return ''; if (m.off) return m.blocked ? '動作片段與影片的資料庫被另一個開著這個網站的分頁佔用，暫時讀不到；請關掉其他分頁後重新整理。' : '這個瀏覽器不能存動作片段與影片（IndexedDB 不能用）；紀錄的數字照常保存，之後對照時只有數字。'; return `保留影片 ${m.videos}／${MEDIA_LIMITS.videos} 支${m.videos ? `（${kb(m.vbytes)}）` : ''}；動作片段 ${m.clips}／${MEDIA_LIMITS.clips} 筆。`; };
  /** 不屬於任何紀錄的影片：一支一列，可以各自刪除（它們也算在 4 支的上限裡）。 */
  function renderOrphans() {
    const box = $('#tnh-orphans'); if (!box) return;
    box.textContent = '';
    const m = ui.mediaStat;
    if (!m || m.off || (!m.orphanVideos.length && !m.orphanClips.length)) { box.hidden = true; return; }
    box.hidden = false;
    if (m.orphanVideos.length) {
      box.append(h('p', { class: 'fine', text: `這台裝置上有 ${m.orphanVideos.length} 支保留的影片不屬於任何紀錄（例如進度資料壞掉重建、或刪除紀錄時影片沒有刪掉）。它們也算在 ${MEDIA_LIMITS.videos} 支的上限裡。` }));
      const ul = h('ul', { class: 'tnh-orphans' });
      for (const o of m.orphanVideos) {
        const err = h('span', { class: 'err', role: 'alert', hidden: true });
        ul.append(h('li', {}, h('span', { text: `${o.name || '影片'}（${kb(o.size || 0)}${o.savedAt ? `，${fmtDate(o.savedAt)} 存的` : ''}）` }),
          h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'drop-orphan', 'aria-label': `刪除不屬於任何紀錄的影片：${o.name || ''}`, onclick: async () => { const r = await media.deleteVideo(o.sessionId); if (!r.ok) { err.textContent = '影片沒有刪掉。'; err.hidden = false; return; } ui.flash = '已刪除那支影片。'; await refreshMedia(); renderView(); } }, '刪除這支影片'), err));
      }
      box.append(ul);
    }
    if (m.orphanClips.length) box.append(h('div', { class: 'tn-save-row' }, h('span', { class: 'fine', text: `另有 ${m.orphanClips.length} 筆動作片段不屬於任何紀錄。` }),
      h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'drop-orphan-clips', onclick: async () => { for (const id of m.orphanClips) await media.deleteClip(id); ui.flash = '已刪除不屬於任何紀錄的動作片段。'; await refreshMedia(); renderView(); } }, '刪除這些動作片段')));
  }
  function sessionCompare(s) {
    const p = store.activeProfile();
    const others = store.sessionsOf(p.id).filter(x => x.id !== s.id && !store.isBad(x.id));
    if (!others.length) return h('div', { class: 'tn-inline-edit' }, h('p', { class: 'help', text: '這位球員沒有其他紀錄可以比較。' }));
    const combos = [];
    for (const t of Object.keys(s.types || {})) for (const k of FOCUS_METRICS) if (focusable(k) && s.trend?.[t]?.[k]) combos.push({ metric: k, type: t });
    const f = p.focus, def = combos.findIndex(o => f && o.metric === f.metric && o.type === f.type);
    const so = h('select', { id: 'tnh-cmp-other', 'aria-label': '和哪一筆比較' }, ...others.map(x => h('option', { value: x.id, selected: x.id === f?.baseline }, `${fmtDate(x.at)}・${x.label}`)));
    const sm = h('select', { id: 'tnh-cmp-metric', 'aria-label': '比較哪一項' }, ...combos.map((o, i) => h('option', { value: String(i), selected: i === Math.max(0, def) }, focusName(o.metric, o.type))));
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    return h('div', { class: 'tn-inline-edit' }, h('label', { class: 'field inline' }, h('span', { text: '和這筆比較' }), so), h('label', { class: 'field inline' }, h('span', { text: '比較哪一項' }), sm),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', id: 'tnh-cmp-go', disabled: !combos.length, onclick: async () => { const o = combos[+sm.value]; const r = await openSessions(s.id, so.value, o.metric, o.type); if (!r.ok) { err.textContent = r.message; err.hidden = false; } } }, '比較'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.edit = null; renderList(); } }, '取消')), err);
  }
  function videoKeeper(s) {
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    const input = h('input', { type: 'file', id: 'tnh-keep-file', accept: 'video/*', class: 'visually-hidden', onchange: async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      const full = store.getSession(s.id); if (!full.ok) return;
      const { checkSameVideo } = await import('./tennis-compare.js');
      const chk = await checkSameVideo(full.session.source, file);
      if (!chk.same) { err.textContent = `這不像是原本那支影片（${chk.why.join('；')}），沒有存。`; err.hidden = false; return; }
      const c = await getCompare();
      const r = await c.keepVideo(s.id, file, full.session.source?.duration);
      if (!r.ok) { err.textContent = r.message; err.hidden = false; return; }
      ui.edit = null; ui.flash = `已把影片留在這台裝置上（${kb(file.size)}）。`; refreshMedia(); renderView();
    } });
    return h('div', { class: 'tn-inline-edit' },
      h('p', { text: '把這筆紀錄原本的影片留在這台裝置上，之後打開它的對照組時可以直接看到影片畫面。影片只存在這台裝置的瀏覽器裡，清除瀏覽器資料就會消失；不會上傳。' }),
      h('p', { class: 'fine', text: `最多 ${MEDIA_LIMITS.videos} 支，每支 200 MB、90 秒以內。請選原本分析的那支影片（會檢查大小與長度）。` }),
      h('div', { class: 'actions' }, h('label', { class: 'btn small primary', for: 'tnh-keep-file' }, '選原本的影片'), input, h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.edit = null; renderList(); } }, '取消')), err);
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
          h('button', { type: 'button', class: 'btn small', 'data-act': 'note', disabled: ro(), 'aria-label': `備註：${s.label}`, onclick: () => { ui.edit = { kind: 'note', id: s.id }; renderList(); } }, '加備註'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'compare', 'aria-label': `和別筆比較：${s.label}`, onclick: () => { ui.edit = { kind: 'compare', id: s.id }; renderList(); } }, '和別筆比較'));
        if (s.hasClip && !s.hasVideo && !s.demo) acts.append(h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'keep', disabled: ro(), 'aria-label': `保留影片：${s.label}`, onclick: () => { ui.edit = { kind: 'keep', id: s.id }; renderList(); } }, '保留影片…'));
        if (s.hasVideo) acts.append(h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'drop-video', disabled: ro(), 'aria-label': `刪除保留的影片：${s.label}`, onclick: () => { ui.confirm = { kind: 'video', id: s.id }; renderList(); } }, '刪除保留的影片'));
      }
      acts.append(h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'delete', disabled: ro(), 'aria-label': `刪除：${s.label}`, onclick: () => { ui.confirm = { kind: 'session', id: s.id }; renderList(); } }, '刪除'));
      li.append(acts);
      if (ui.edit && ui.edit.id === s.id && (ui.edit.kind === 'label' || ui.edit.kind === 'note')) li.append(sessionEditor(s));
      if (ui.edit && ui.edit.id === s.id && ui.edit.kind === 'compare') li.append(sessionCompare(s));
      if (ui.edit && ui.edit.id === s.id && ui.edit.kind === 'keep') li.append(videoKeeper(s));
      if (ui.confirm?.kind === 'video' && ui.confirm.id === s.id) li.append(confirmBox(`要刪除「${s.label}」保留在這台裝置上的影片嗎？紀錄與動作片段會留著，之後對照時只有骨架。`, '確定刪除影片', async () => { ui.confirm = null; const c = await getCompare(); const r = await c.dropVideo(s.id); ui.flash = r.ok ? '已刪除保留的影片。' : '影片沒有刪掉。'; refreshMedia(); renderView(); }, () => { ui.confirm = null; renderList(); }));
      if (ui.confirm?.kind === 'session' && ui.confirm.id === s.id) {
        const extra = [baselines.has(s.id) ? '它是練習重點的基準，刪掉後基準會清空' : '', inPair.has(s.id) ? '它所在的對照組也會一併刪除' : '', s.hasClip ? '它的動作片段也會刪除' : '', s.hasVideo ? '保留在這台裝置上的影片也會刪除' : ''].filter(Boolean).join('；');
        li.append(confirmBox(`要刪除「${s.label}」（${fmtDate(s.at)}）這筆紀錄嗎？${extra ? extra + '。' : ''}刪了不能復原。`, '確定刪除', () => {
          const r = store.deleteSession(s.id); ui.confirm = null;
          if (r.ok) media.deleteFor(s.id).then(() => refreshMedia());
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
    box.append(h('p', { class: 'fine', id: 'tnh-media', text: mediaText() }), h('div', { id: 'tnh-orphans', hidden: true }));
    renderOrphans();
    refreshMedia();
    // 畫面重畫時保留使用者選的匯出範圍（示範資料在背景建立時會重畫好幾次）
    const scopeV = ui.exportScope || (p ? 'one' : 'all');
    const scope = h('select', { id: 'tnh-scope', 'aria-label': '匯出範圍', onchange: (e) => { ui.exportScope = e.target.value; } }, h('option', { value: 'one', selected: scopeV === 'one' }, '這位球員'), h('option', { value: 'all', selected: scopeV === 'all' }, '全部球員'));
    const demo = h('input', { type: 'checkbox', id: 'tnh-include-demo', checked: !!ui.includeDemo, onchange: (e) => { ui.includeDemo = e.target.checked; } });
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
    const wipe = h('button', { type: 'button', class: 'btn small danger', id: 'tnh-wipe', disabled: true, onclick: async () => {
      if (word.value.trim() !== '刪除') return;
      wipe.disabled = true;
      const r = store.deleteAll(); ui.saved = null; renderSaveBar();
      // IndexedDB（動作片段與影片）要等刪除的結果：被另一個分頁擋住時不能說「已刪除」
      const d = r.ok ? await media.deleteAll() : { ok: false };
      ui.flash = !r.ok ? MSG.readonly : d.ok || d.reason === 'unavailable' ? '已刪除這台裝置上所有網球進度資料。'
        : d.reason === 'blocked' ? '進度紀錄已刪除；但動作片段與保留影片的資料庫被另一個開著這個網站的分頁佔用，還沒有刪掉。請關掉其他分頁，再按一次「刪除這台裝置上所有網球進度資料」。'
          : '進度紀錄已刪除；但動作片段與保留影片沒有刪掉（瀏覽器回報錯誤）。可以在瀏覽器的網站設定裡清除這個網站的資料。';
      await refreshMedia(); renderView(); renderHome();
    } }, '刪除這台裝置上所有網球進度資料');
    word.addEventListener('input', () => { wipe.disabled = ro() || word.value.trim() !== '刪除'; });
    box.append(h('details', { class: 'tnh-wipe' }, h('summary', { text: '刪除全部資料' }),
      h('p', { class: 'help', text: '會刪掉所有球員、紀錄、練習重點、對照組、動作片段與保留在這台裝置上的影片，刪了不能復原。要繼續，請在下面輸入「刪除」兩個字。' }),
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
  refreshMedia();   // 頁面載入時對一次帳（索引上的標記 ↔ IndexedDB 實際的內容）
  api = { ctx, store, media, onResult, onEdit, onLeave, open, renderHome, renderView, setHooks, makeDemo, saveNow, openPair, get ui() { return ui; } };
  return api;
}
