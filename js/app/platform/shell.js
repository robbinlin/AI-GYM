// 平台外殼（平台檔案）：畫面切換、運動選擇器、首頁共用的按鈕、運動模組的動態載入與 CSS 載入、?sport=、姿勢模型卡片。
// 運動模組只透過 ctx（docs/PLATFORM.md 5.1）用到這裡的東西，不直接 import。
import { $, $$, h } from '../shared/dom.js';
import { SPORTS, GROUPS, getSport, visibleSports, resolveSportId, isVisible, showsModelBox } from './registry.js';
import { createPicker } from './picker.js';
import { modelStatus, saveUserModel, clearUserModel, OFFICIAL_MODEL_URL } from '../model-store.js';

export const SPORT_KEY = 'motionlab.sport';
export const DEFAULT_SPORT = 'lift';
const DEFAULT_BACK = '分析另一支影片';
const LEAD = '不需要感測器或專用鏡頭。影片只在這台裝置的瀏覽器裡運算，不會上傳。';
export const loadFailMessage = (m) => `${m?.name || '這個運動'}模組載入失敗，請重新整理頁面再試一次。`;

// index.html 裡既有的畫面（名稱沿用原本 main.js 的 views）；新運動的畫面用 ctx.registerView 加進來。
const STATIC_VIEWS = {
  home: 'view-home', work: 'view-work', live: 'view-live', jumprec: 'view-jumprec', result: 'view-result', jump: 'view-jump',
  tennis: 'view-tennis', tnhistory: 'view-tn-history', tncompare: 'view-tn-compare',
  vbsetup: 'view-vb-setup', volleyball: 'view-vb',
  bmsetup: 'view-bm-setup', bmtag: 'view-bm-tag', bmanalysis: 'view-bm-analysis', bmreplay: 'view-bm-replay', bmauto: 'view-bm-auto',
};

/** 把 manifest.home.title（字串、{ em }、{ wbr } 交錯）變成節點。 */
export function titleNodes(parts) {
  return parts.map(p => (typeof p === 'string' ? document.createTextNode(p) : p.em != null ? h('em', { text: p.em }) : p.wbr ? h('wbr') : null));
}

/**
 * o.preloaded：{ [id]: 已經靜態 import 的模組 }（manifest.preload 為 true 的運動，啟動時就建立）
 * 回傳 { state, setSport, loadSport, loaded(id), show, ctxFor(id) }
 */
export function createShell(o = {}) {
  const preloaded = o.preloaded || {};
  const own = { sport: DEFAULT_SPORT, poseReady: null, poseBuiltin: null };
  const loaded = new Map(), loading = new Map(), exposed = new Map(), cssDone = new Map();
  const views = {};
  for (const [k, id] of Object.entries(STATIC_VIEWS)) { const el = document.getElementById(id); if (el) views[k] = el; }
  const mainEl = $('main');
  const btnHome = $('#btn-home'), homeErr = $('#home-error'), sportHome = $('#sport-home');
  const fileInput = $('#file-input'), fileLabel = $('label[for="file-input"]'), demoBtn = $('#btn-demo');
  const workCanvas = $('#work-canvas');
  const modelBox = $('#model-box');
  let hostDownloads = null, lastView = 'home', switchGen = 0;
  try { window.claude?.use?.('downloads').then((d) => { hostDownloads = d; }, () => {}); } catch { /* 不在平台內 */ }

  // ---------- 給 e2e 讀的狀態：外殼自己的欄位、各運動的 state（state.<id>）、ctx.expose 的欄位，其餘轉給重量訓練（state.prep、state.circle…） ----------
  const liftState = () => loaded.get(DEFAULT_SPORT)?.state;
  const state = new Proxy(own, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== 'string') return undefined;
      if (exposed.has(k)) return exposed.get(k)();
      if (getSport(k)) return loaded.get(k)?.state;
      const ls = liftState();
      return ls ? ls[k] : undefined;
    },
    set(t, k, v) {
      const ls = liftState();
      if (!(k in t) && ls && typeof k === 'string' && !getSport(k) && !exposed.has(k)) ls[k] = v; else t[k] = v;
      return true;
    },
    has(t, k) { return k in t || exposed.has(k) || (typeof k === 'string' && !!getSport(k)) || !!(liftState() && k in liftState()); },
  });

  // ---------- 畫面 ----------
  function show(name) {
    for (const k in views) views[k].hidden = k !== name;
    window.dispatchEvent(new CustomEvent('motionlab:view', { detail: name }));   // 例如即時模式、前後對照離開時要釋放相機、影片與 3D 視窗
    btnHome.hidden = name === 'home';
    window.scrollTo({ top: 0 });
    const back = name === 'home' && lastView !== 'home';
    lastView = name;
    if (back) { try { loaded.get(own.sport)?.renderHome?.(sportHome, 'home'); } catch (e) { console.error(e); } }
  }
  function registerView(m, name, el) {
    if (!name.startsWith(m.id + '-')) console.warn(`畫面名稱要以「${m.id}-」開頭：${name}`);
    if (el.id && el.id !== `view-${name}`) console.warn(`畫面的 id 要是 view-${name}：${el.id}`);
    if (views[name] && views[name] !== el) throw new Error(`畫面 ${name} 已經登記過`);
    el.id ||= `view-${name}`;
    el.classList.add('view');
    el.hidden = true;
    if (el.parentNode !== mainEl) mainEl.append(el);
    views[name] = el;
    return el;
  }
  function homeError(msg) { homeErr.textContent = msg || ''; homeErr.hidden = !msg; }
  function setStatus(t) { $('#work-status').textContent = t; }
  function fmtEta(sec) { const s = Math.ceil(sec); return s < 90 ? `${s} 秒` : `${Math.round(s / 60)} 分鐘`; }
  function setProgress(p) { const bar = $('#work-progress'); bar.hidden = p == null; if (p != null) bar.firstElementChild.style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%'; }

  /** 清掉所有已載入運動的狀態（停相機、停播放、釋放影片與 3D）。等同重構前 main.js 的 cleanup()。 */
  function resetAll() { for (const api of loaded.values()) { try { api.onLeave?.(); } catch (e) { console.error(e); } } }

  function ctxFor(m) {
    return {
      id: m.id, manifest: m,
      show, registerView: (name, el) => registerView(m, name, el),
      homeError, setStatus, setProgress, workCanvas, fmtEta,
      getDownloads: () => hostDownloads,
      poseModel: () => ({ ready: own.poseReady === true, builtin: own.poseBuiltin === true, known: own.poseReady != null }),
      storageKey: (suffix) => `motionlab.${m.id}.${suffix}`,
      currentSport: () => own.sport,
      resetAll,
      expose: (name, getter) => { exposed.set(name, getter); },
    };
  }

  // ---------- 載入 ----------
  function ensureCss(m) {
    if (!m.css) return Promise.resolve();
    if (!cssDone.has(m.id)) {
      cssDone.set(m.id, new Promise((resolve) => {
        const link = h('link', { rel: 'stylesheet', href: m.css, 'data-sport-css': m.id });
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => { console.warn(`${m.id} 的樣式載入失敗：${m.css}`); resolve(); }, { once: true });
        document.head.append(link);
      }));
    }
    return cssDone.get(m.id);
  }
  function ensureSport(id) {
    if (loaded.has(id)) return Promise.resolve(loaded.get(id));
    const m = getSport(id);
    if (!isVisible(m)) return Promise.reject(new Error(`運動 ${id} 沒有開放`));
    if (!loading.has(id)) {
      loading.set(id, (async () => {
        await ensureCss(m);
        const mod = preloaded[id] ?? await m.load();
        if (typeof mod?.createSport !== 'function') throw new Error(`${id} 的模組沒有匯出 createSport`);
        const api = mod.createSport(ctxFor(m));
        loaded.set(id, api);
        return api;
      })().catch((e) => { loading.delete(id); throw e; }));
    }
    return loading.get(id);
  }
  /** 取得目前運動的模組（失敗時回首頁並顯示統一的訊息，回傳 null）。 */
  async function current() {
    const m = getSport(own.sport);
    try { return await ensureSport(m.id); } catch (e) { console.error(e); show('home'); homeError(loadFailMessage(m)); return null; }
  }

  // ---------- 首頁 ----------
  const sports = visibleSports();
  // 主標題：每個看得到的運動一個 h1（data-sport 切換顯示）；說明句後面接各運動自己的一句
  const lead = $('#view-home .hero .lead');
  lead.textContent = LEAD;
  for (const m of sports) {
    lead.before(h('h1', { 'data-sport': m.id, tabindex: '-1', hidden: true }, titleNodes(m.home.title)));
    if (m.home.lead) lead.append(h('span', { 'data-sport': m.id, hidden: true, text: m.home.lead }));
  }

  function applySport(id) {
    const m = getSport(id);
    own.sport = id;
    for (const e of $$('[data-sport]')) if (e !== sportHome) e.hidden = e.dataset.sport !== id;
    picker.update(id);
    if (!showsModelBox(m)) modelBox.hidden = true; else if (own.poseReady != null) refreshModelBox('');
    for (const e of $$('[data-sport-hide]')) e.hidden = e.dataset.sportHide.split(' ').includes(id);
    fileLabel.hidden = !m.home.file;
    if (m.home.file) fileLabel.textContent = m.home.file.label;
    demoBtn.hidden = !m.home.demo;
    btnHome.textContent = m.home.backLabel || DEFAULT_BACK;
    sportHome.dataset.sport = id;
    sportHome.textContent = '';
    const gen = ++switchGen;
    const done = ensureSport(id).then((api) => { if (gen === switchGen) api.renderHome?.(sportHome, 'switch'); return api; },
      (e) => { console.error(e); if (gen === switchGen) homeError(loadFailMessage(m)); return null; });
    window.dispatchEvent(new CustomEvent('motionlab:sport', { detail: id }));
    homeError('');
    return done;
  }
  function replaceUrl(id) {
    try { const u = new URL(location.href); if (u.searchParams.get('sport') === id) return; u.searchParams.set('sport', id); history.replaceState(history.state, '', u); } catch { /* 不能改網址就算了 */ }
  }
  /** 使用者選了運動：套用、記住、收合、焦點移到主標題。 */
  function select(id) {
    const m = getSport(resolveSportId(id) || '');
    if (!isVisible(m)) return Promise.resolve(null);
    try { localStorage.setItem(SPORT_KEY, m.id); } catch { /* 無法保存 */ }
    const done = applySport(m.id);
    replaceUrl(m.id);
    picker.setExpanded(false);
    $(`#view-home h1[data-sport="${m.id}"]`)?.focus({ preventScroll: true });
    return done;
  }

  // 一開始的運動：?sport= 優先，其次上次選的，再不行就重量訓練。不認得的值與還沒開放的運動一律忽略。
  let stored = null, fromUrl = null;
  try { const v = resolveSportId(localStorage.getItem(SPORT_KEY)); if (isVisible(getSport(v))) stored = v; } catch { /* 無法讀取 */ }
  { const v = resolveSportId(new URLSearchParams(location.search).get('sport')); if (isVisible(getSport(v))) fromUrl = v; }
  own.sport = fromUrl || stored || DEFAULT_SPORT;
  const picker = createPicker($('#sport-picker'), sports, GROUPS, { current: own.sport, expanded: !(fromUrl || stored), onSelect: select });

  // 共用的選檔與示範
  fileInput.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    homeError('');
    resetAll();
    const api = await current();
    if (api) await api.startFromFile?.(file);
  });
  demoBtn.addEventListener('click', async () => {
    homeError('');
    resetAll();
    const api = await current();
    if (api) await api.startDemo?.();
  });
  btnHome.addEventListener('click', () => { resetAll(); show('home'); });
  // 共用「準備中」畫面的取消（重構前在 main.js：中止分析、清掉、回首頁；中止由各運動的 onLeave 處理）
  $('#btn-cancel').addEventListener('click', () => { resetAll(); show('home'); });

  // ---------- 姿勢模型（沒有內建檔時，讓使用者自己載入一次） ----------
  const modelChoice = () => $('#settings')?.elements.model?.value || 'full';
  async function refreshModelBox(msg) {
    const st = await modelStatus(modelChoice());
    own.poseReady = st.builtin || !!st.user;
    own.poseBuiltin = !!st.builtin;
    modelBox.hidden = st.builtin || !showsModelBox(getSport(own.sport));
    if (st.builtin) return;
    const mb = st.user ? (st.user.size / 1048576).toFixed(1) : null;
    $('#model-state').textContent = st.user
      ? `已載入姿勢模型（${st.user.name}，${mb} MB）。${st.user.persisted ? '已記在這台裝置上，下次不用再選。' : '這個環境無法保存檔案，重新開啟頁面後要再選一次。'}`
      : '這個頁面沒有內建姿勢模型。槓鈴速度分析和示範可以直接使用；要看關節角度與姿勢診斷，請先載入模型檔（只需一次）。';
    $('#model-steps').hidden = !!st.user;
    $('#btn-model-clear').hidden = !st.user;
    const mm = $('#model-msg'); mm.textContent = msg || ''; mm.hidden = !msg;
  }
  const resetEngines = () => { for (const api of loaded.values()) { try { api.resetEngine?.(); } catch (e) { console.error(e); } } };
  $('#model-link').href = OFFICIAL_MODEL_URL;
  $('#model-url').textContent = OFFICIAL_MODEL_URL;
  $('#model-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try { await saveUserModel(file); resetEngines(); await refreshModelBox(''); } catch (e) { await refreshModelBox(e?.message || '模型檔讀取失敗。'); }
  });
  $('#btn-model-clear').addEventListener('click', async () => { await clearUserModel(); resetEngines(); await refreshModelBox(''); });

  /** 啟動：先建立 preload 的運動（重量訓練：它的設定表單要先還原），再套用一開始的運動。 */
  function start() {
    for (const m of SPORTS) if (m.preload && isVisible(m) && preloaded[m.id]) {
      const api = preloaded[m.id].createSport(ctxFor(m));
      loaded.set(m.id, api);
    }
    $('#settings')?.elements.model?.addEventListener('change', () => { refreshModelBox(''); });
    applySport(own.sport);
    refreshModelBox('');
  }

  return {
    state, start, show,
    setSport: (id) => select(id),
    loadSport: (id) => ensureSport(resolveSportId(id) || id),
    loaded: (id) => loaded.get(id) || null,
    get current() { return own.sport; },
    get picker() { return picker; },
    getDownloads: () => hostDownloads,
  };
}
