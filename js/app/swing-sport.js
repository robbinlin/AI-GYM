// 三個揮擊運動共用的 createSport 骨架（docs/PLATFORM.md 5.1）：首頁設定、選影片的流程、示範、結果頁、離開時釋放。
// 各運動的 <id>-main.js 只提供設定（cfg），流程都在這裡。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { analyzeVideo, resetPoseEngine } from './swing-analyze.js';
import { renderResult, commonFields, shootingTips, ensureSwingCss } from './swing-result.js';
import { fpsGrade } from '../sports/swing/confidence.js';

/**
 * cfg：{ id, title（「高爾夫揮桿」）, label（「揮桿」）, actions?: [{ key, name, views: [視角鍵] }], views: [{ key, name }], def（結果頁用的定義）,
 *        analyze(raw, opts, settings) → res, demoRaw(settings) → raw, detect(raw30, settings) → [t…], window(settings) → { pre, post },
 *        tips: [文字…], homeNote(settings) → 文字|null, notesFor(preview, settings) → [文字…], extraRep, extraConsistency, extraFields(saved) → [元素],
 *        attach({ id, view, page, res, raw, demo, heightM, state, videoUrl }) → { select(i), destroy() }（選填：結果頁畫好之後掛上的額外區塊，例如高爾夫的 3D 人形與定格） }
 */
export function createSwingSport(ctx, cfg) {
  const { id } = cfg;
  ensureSwingCss();
  const state = { view: 'home', settings: loadSettings(), raw: null, res: null, opts: {}, sel: null, info: null, demo: false, error: null, lastCopy: null };
  const confirmView = ctx.registerView(`${id}-confirm`, h('section', { id: `view-${id}-confirm`, class: `view swing-view ${id}-view` }));
  const resultView = ctx.registerView(`${id}-result`, h('section', { id: `view-${id}-result`, class: `view swing-view ${id}-view` }));
  let ac = null, page = null, videoUrl = null, extra = null;

  function loadSettings() {
    try { const s = JSON.parse(localStorage.getItem(ctx.storageKey('settings')) || 'null'); if (s && s.v === 1) return s; } catch { /* 讀不到就用預設 */ }
    return { v: 1, action: cfg.actions?.[0]?.key ?? null, view: viewsFor(cfg.actions?.[0]?.key)[0].key, hand: '', slow: 1, heightCm: '', model: 'full' };
  }
  function viewsFor(action) {
    const a = cfg.actions?.find(x => x.key === action);
    return a ? cfg.views.filter(v => a.views.includes(v.key)) : cfg.views;
  }
  function saveSettings() { try { localStorage.setItem(ctx.storageKey('settings'), JSON.stringify(state.settings)); } catch { /* 無法保存 */ } }

  function renderHome(host) {
    host.textContent = '';
    const s = state.settings;
    const form = h('form', { class: `card ${id}-settings swing-settings`, id: `${id}-settings`, autocomplete: 'off' });
    form.addEventListener('submit', (e) => e.preventDefault());
    const fields = h('div', { class: 'fields' });
    if (cfg.actions) {
      fields.append(h('label', { class: 'field' }, h('span', {}, '動作'),
        h('select', { name: 'action', 'data-swing-field': 'action' }, cfg.actions.map(a => h('option', { value: a.key, selected: a.key === s.action ? true : null }, a.name)))));
    }
    const views = viewsFor(s.action);
    if (!views.some(v => v.key === s.view)) s.view = views[0].key;
    fields.append(h('label', { class: 'field' }, h('span', {}, '拍攝角度'),
      h('select', { name: 'view', 'data-swing-field': 'view' }, views.map(v => h('option', { value: v.key, selected: v.key === s.view ? true : null }, v.name)))));
    fields.append(...commonFields(id, s));
    if (cfg.extraFields) fields.append(...cfg.extraFields(s));
    const note = cfg.homeNote ? cfg.homeNote(s) : null;
    form.append(h('h2', {}, '這段影片的設定'), fields, note ? h('p', { class: 'fine swing-homenote' }, note) : null);
    form.addEventListener('change', (e) => {
      const el = e.target;
      if (!el.name) return;
      s[el.name] = el.type === 'checkbox' ? el.checked : el.name === 'slow' ? Number(el.value) : el.value;
      saveSettings();
      if (el.name === 'action') renderHome(host);
    });
    host.append(form, shootingTips(cfg.tips || []));
  }

  function settingsNow() { const hc = Number(state.settings.heightCm); return { ...state.settings, slow: Number(state.settings.slow) || 1, heightM: hc >= 100 && hc <= 230 ? hc / 100 : null }; }   // 身高只收 100–230 公分，其餘當沒填
  function optsBase(st) { return { hand: st.hand || undefined, view: st.view, action: st.action || undefined }; }

  function destroyPage() { try { extra?.destroy(); } catch (e) { console.error(e); } extra = null; page?.destroy(); page = null; }
  function showResult() {
    destroyPage();
    page = renderResult(resultView, {
      id, def: cfg.def, res: state.res, raw: state.raw, videoUrl, demo: state.demo, opts: state.opts, sel: state.sel, info: state.info, state, heightM: settingsNow().heightM,
      onChange: (opts, sel) => { state.opts = opts; state.sel = sel; state.res = cfg.analyze(state.raw, opts, settingsNow()); showResult(); },
      extraRep: cfg.extraRep ? (r, sel) => cfg.extraRep(r, { state, rerun: (opts) => { state.opts = opts; state.sel = { ...sel }; state.res = cfg.analyze(state.raw, opts, settingsNow()); showResult(); } }) : null,
      extraConsistency: cfg.extraConsistency || null,
      onSelect: (i) => extra?.select(i),
    });
    if (cfg.attach && state.res.reps.length) {
      extra = cfg.attach({ id, view: resultView, page, res: state.res, raw: state.raw, demo: state.demo, heightM: settingsNow().heightM, state, videoUrl });
      extra?.select(state.sel?.rep ?? 0);
    }
    state.view = 'result';
    ctx.show(`${id}-result`);
  }

  async function startFromFile(file) {
    const pm = ctx.poseModel();
    if (pm.known && !pm.ready) { ctx.homeError('還沒有姿勢模型，沒辦法分析影片。請先在上方「姿勢模型」載入模型檔（只需一次），或先看示範。'); return; }
    onLeave();
    const st = settingsNow();
    ac = new AbortController();
    const signal = ac.signal;
    state.error = null;
    try {
      const w = cfg.window(st);
      const { raw, videoUrl: url, info } = await analyzeVideo(ctx, file, {
        sport: id, label: cfg.label, slow: st.slow, model: st.model, pre: w.pre, post: w.post, signal,
        confirmView, repsView: confirmView, onShow: () => ctx.show(`${id}-confirm`),
        notesFor: (pv) => [...fpsNotes(pv, st), ...(cfg.notesFor ? cfg.notesFor(pv, st) : [])],
        detect: (raw30) => cfg.detect(raw30, st),
        meta: { action: st.action, view: st.view, settings: { hand: st.hand, slow: st.slow, heightM: st.heightM } },
      });
      if (signal.aborted) { URL.revokeObjectURL(url); return; }
      videoUrl = url;
      state.raw = raw; state.info = info; state.demo = false; state.opts = optsBase(st); state.sel = null;
      state.res = cfg.analyze(raw, state.opts, st);
      if (!state.res.ok) { const msg = state.res.reason === 'no_person' ? noPersonMsg() : state.res.msg; cleanupVideo(); ctx.show('home'); ctx.homeError(msg); state.error = state.res.reason; return; }
      showResult();
    } catch (e) {
      cleanupVideo();
      if (e?.name === 'AbortError') { if (ctx.currentSport() === id) ctx.show('home'); return; }
      if (!['no_rep', 'no_person', 'TOO_LONG', 'POSE_MODEL_MISSING'].includes(e?.code)) console.error(e);
      ctx.show('home');
      state.error = e?.code || 'error';
      if (e?.raw) state.raw = e.raw;   // 找不到動作時留下粗掃的結果（測試與檢查用；不顯示）
      ctx.homeError(e?.code === 'POSE_MODEL_MISSING' ? '還沒有姿勢模型，沒辦法分析影片。請先在上方「姿勢模型」載入模型檔（只需一次）。'
        : e?.code === 'POSE_FAILED' ? '姿勢模型啟動失敗。請重新整理頁面再試一次；還是不行時換「快速」模型。'
          : e?.code === 'no_person' ? noPersonMsg()
            : e?.code === 'no_rep' ? cfg.def.noRepMsg
              : (e?.message || '分析失敗。'));
    } finally { ac = null; }
  }
  /** 確認畫面的幀率提醒（規格第 7 節步驟 2）：照幀率需求表列出這支影片量不到、或信心最多「中」的項目。 */
  function fpsNotes(pv, st) {
    const fps = Math.min(240, pv.fpsNative * (st.slow || 1));
    const ms = cfg.def.metrics.filter(m => (!m.actions || m.actions.includes(st.action)) && (!m.views || m.views.includes(st.view)));
    const rej = ms.filter(m => fpsGrade(m.group, fps) === 'reject').map(m => m.name);
    const mid = ms.filter(m => fpsGrade(m.group, fps) === 'mid').map(m => m.name);
    const out = [];
    if (rej.length) out.push(`這支影片實際每秒 ${Math.round(fps)} 格，${rej.slice(0, 5).join('、')}${rej.length > 5 ? `等 ${rej.length} 項` : ''}量不到（要用慢動作拍）。`);
    else if (mid.length) out.push(`這支影片實際每秒 ${Math.round(fps)} 格：${mid.slice(0, 4).join('、')}${mid.length > 4 ? '等' : ''}信心最多「中」（用 120 fps 以上的慢動作拍會比較準）。`);
    return out;
  }
  const noPersonMsg = () => '影片裡沒有偵測到人。請確認整個人從頭到腳都在畫面裡、光線夠亮。';

  function startDemo() {
    onLeave();
    const st = settingsNow();
    const raw = cfg.demoRaw(st);
    state.raw = raw; state.info = null; state.demo = true; state.opts = optsBase({ ...st, hand: '' }); state.sel = null;
    state.res = cfg.analyze(raw, state.opts, st);
    showResult();
  }
  function cleanupVideo() { if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; } }
  function onLeave() {
    if (ac) { ac.abort(); ac = null; }
    destroyPage();
    cleanupVideo();
    confirmView.textContent = '';
    state.view = 'home';
  }
  return { state, renderHome, startFromFile, startDemo, onLeave, resetEngine() { resetPoseEngine(); } };
}
