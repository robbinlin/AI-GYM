// 短跑的介面入口（docs/sprint/SPEC_V2.md 第 2、9 節；平台介面見 docs/PLATFORM.md 5.1、13.3）。
// 首頁（設定、限制、拍攝指引、紀錄）→ 標記地面 → 準備中（逐格姿勢）→ 結果頁（9.1 的 13 個區塊）→ 對照、紀錄、總結卡。
// 這個檔只負責流程與接線：設定與標記在 sprint-calib-ui.js、姿勢在 sprint-pose.js、結果頁的區塊在 sprint-result.js。
// 分級由 gates.js 決定；測試入口：state.setTier('full')（首頁打開三種模式與身高換算）、state.loadFrames(…, { tier: 'full' })。
import { h } from './shared/dom.js';
import { resetPoseEngine } from './shared/pose-pass.js';
import { createPosePlayer } from './shared/pose-player.js';
import { saveFile } from './shared/share.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { analyzeSprintV2, modeOf } from '../sports/sprint/session-v2.js';
import { demoSprint, synthSprint, STATURE_M } from '../sports/sprint/synth.js';
import { anyOpen } from '../sports/sprint/gates.js';
import { actionsWhy, NOTES, sprintCsvV2, summaryTextV2, historyRecordV2, notShownText, errDigits, estText } from '../sports/sprint/export.js';
import { limits, heightNote, renderHead, renderEmpty, renderJumps, renderTiles, renderCharts, renderSteps, showWhy, renderStart, renderSplits, renderAsym, renderFigure, renderSanity, renderQuality, renderEdit } from './sprint-result.js';
import { MAX_REAL_SEC, maxSideOf, firstFrameCanvas, scaleMarkers, posePass, demoWorld } from './sprint-pose.js';
import { createCalibView, settingsForm, readSettings, settingsProblem, openModes, givesNumbers } from './sprint-calib-ui.js';
import { freezeStops, attachFreeze } from './sprint-freeze.js';
import { createHistory, historyCard, createHistoryView, clipOf, saveRecord } from './sprint-history.js';
import { createCompareView2 } from './sprint-compare.js';
import { cardPanel } from './sprint-card.js';
import { renderFv } from './sprint-fv-ui.js';

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/** 三種模式的示範（合成的跑者）。途中跑與飛行區是等速通過。 */
const DEMOS = {
  start: { text: '240 fps、從預備開始、標記 0／2.5／5 公尺', make: () => demoSprint(), camD: 8 },
  pass: { text: '240 fps、等速通過、標記 0／2.5／5 公尺', make: () => synthSprint({ mode: 'fly', fps: 240, steps: 6, seed: 21, vFly: 7, xFly0: -3.2, contact0: 0.135, contact1: 0.125, flight0: 0.105, flight1: 0.11, markers: [0, 2.5, 5] }), camD: 8 },
  flyzone: { text: '240 fps、等速通過、區長 10 公尺', make: () => synthSprint({ mode: 'fly', fps: 240, steps: 8, seed: 22, vFly: 9, xFly0: -2.6, camDist: 12, camX: 5, contact0: 0.108, contact1: 0.105, flight0: 0.12, flight1: 0.12, markers: [0, 10], width: 1920, height: 1080 }), camD: 12 },
};

export function createSport(ctx) {
  // manifest 是 planned 時（沒有合用的真實影片，見 docs/sprint/TEST_REPORT.md），平台不會載入這個模組；只有 e2e 用 page.route 把 manifest 改成 beta 時才會走到下面。
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('短跑還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() {} };
  }
  const store = createHistory();
  const SETTINGS_KEY = ctx.storageKey('settings');
  const st = { res: null, frames: null, opts: null, meta: null, saved: null, busy: false, sel: 0, tier: undefined, S: loadSettings() };
  let abort = null, player = null, freeze = null, unsub = null, charts = null, figure = null, homeHost = null, stops = [];
  const els = {};
  const calib = createCalibView(ctx);
  const historyView = createHistoryView(ctx, store);
  const compare = createCompareView2(ctx, store);

  // ---------- 結果頁 ----------
  const card = (id, block, extra) => h('div', { class: 'card', id, 'data-block': String(block), ...extra });
  const btn = (id, text, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, id }, text);
  const view = h('section', { id: 'view-sprint-result', class: 'view', 'aria-labelledby': 'sprint-title' },
    h('header', { class: 'sprint-head', 'data-block': '1' }, h('div', { class: 'sprint-title-row' }, h('h1', { id: 'sprint-title', tabindex: '-1' }, '短跑分析'), els.badge = h('span', { class: 'sprint-badge', id: 'sprint-demo-badge', hidden: true }, NOTES.C11)), els.head = h('div', { id: 'sprint-head' })),
    els.notices = h('div', { id: 'sprint-notices', class: 'sprint-notices' }), els.empty = h('div', { class: 'card', id: 'sprint-empty', hidden: true }),
    els.tiles = h('div', { class: 'tiles', id: 'sprint-tiles', 'data-block': '2' }), els.c3 = h('div', { id: 'sprint-c3-host' }),
    els.playerCard = card('sprint-player-card', 3),
    els.start = card('sprint-start', 7, { hidden: true }),
    els.charts = card('sprint-charts', 5), els.table = card('sprint-steps', 6), els.splits = card('sprint-splits', 7), els.asym = card('sprint-asym', 8),
    els.figure = card('sprint-figure', 9, { hidden: true }), els.fv = card('sprint-fv', 10), els.sanity = card('sprint-sanity', 11), els.quality = card('sprint-quality', 11), els.edit = card('sprint-edit', 13),
    els.hiddenBox = h('details', { class: 'card', id: 'sprint-hidden', hidden: true }, h('summary', {}, '還不顯示的項目'), els.hiddenHost = h('div', { class: 'sprint-hidden-host' })),
    h('div', { class: 'card', id: 'sprint-actions', 'data-block': '12' },
      h('div', { class: 'actions sprint-actions' }, els.btnSave = btn('sprint-save', '存到紀錄', 'primary'), els.btnCompare = btn('sprint-compare', '和另一次對照'), els.btnCard = btn('sprint-card', '總結卡'), els.btnCsv = btn('sprint-csv', '下載 CSV'), els.btnCopy = btn('sprint-copy', '複製摘要')),
      els.cardWhy = h('p', { class: 'fine', id: 'sprint-card-why', hidden: true }),
      els.actMsg = h('p', { class: 'fine', id: 'sprint-act-msg', role: 'status' }),
      els.cardHost = h('div', { id: 'sprint-card-host', hidden: true }),
      els.text = h('textarea', { id: 'sprint-text', rows: 8, readonly: true, hidden: true, 'aria-label': '摘要文字' })));
  els.playerCard.append(
    h('div', { class: 'card-head' }, h('h2', {}, '回放'), els.playerSub = h('span', { class: 'sub' })),
    els.playerHost = h('div', { id: 'sprint-player' }),
    els.bands = h('div', { class: 'sprint-bands', id: 'sprint-bands', role: 'group', 'aria-label': '時間軸上的觸地區段' }),
    els.jumps = h('div', { class: 'sprint-jumps', id: 'sprint-jumps', role: 'group', 'aria-label': '跳到每一次著地', hidden: true }),
    els.playerKey = h('p', { class: 'fine', id: 'sprint-player-key' }), els.comNote = h('p', { class: 'fine', hidden: true }),
    els.freezeBox = h('div', { id: 'sprint-freeze', 'data-block': '4' }, h('label', { class: 'sprint-check' }, els.freezeOn = h('input', { type: 'checkbox', id: 'sprint-freeze-on', checked: true }), h('span', {}, '自動定格：播到每次著地、離地時停一下，標出角度')), els.freezeNote = h('p', { class: 'fine', id: 'sprint-freeze-note' })));
  ctx.registerView('sprint-result', view);
  // 上線分級一個數字都沒有打開時：摘要磚、逐步表、分段收進「還不顯示的項目」，其餘每個數字都隱藏的卡不畫。有數字時放回原位
  const HOME_OF = [[els.tiles, els.c3], [els.table, els.splits], [els.splits, els.asym]];
  const isBare = (r) => st.opts?.tier !== 'full' && !anyOpen(r.pose.source);
  function arrange(bare) {
    els.empty.hidden = els.hiddenBox.hidden = !bare; els.hiddenBox.open = false;
    if (bare) els.hiddenHost.append(...HOME_OF.map(([e]) => e)); else for (const [e, before] of HOME_OF.slice().reverse()) view.insertBefore(e, before);
  }
  const msg = (t) => { els.actMsg.textContent = t; };
  const cards = cardPanel(ctx, els.btnCard, els.cardHost, msg);
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  view.addEventListener('click', (e) => {
    const why = e.target.closest('[data-why]'); if (why) { showWhy(view, why); return; }
    const go = e.target.closest('[data-goto]'); if (go) player?.seek(Number(go.dataset.goto));
  });
  els.btnSave.addEventListener('click', async () => {
    if (!st.res?.ok) return;
    els.btnSave.disabled = true;
    const r = await saveRecord(store, { ...record(), ...(st.saved ? { id: st.saved, at: store.get(st.saved).record?.at } : {}) }, clipOf(st.res, st.frames, st.meta)).finally(() => { els.btnSave.disabled = false; });
    if (r.ok) { st.saved = r.id; msg(r.created ? '已存到紀錄（只存數字與關節點，不存影片）。' : '已更新這筆紀錄。'); }
    else msg({ quota: '裝置的儲存空間不夠，沒有存起來。', limit: '紀錄已經到上限（200 筆）。', readonly: '這是新版程式存的紀錄，這一版只能讀。' }[r.reason] || '沒有存起來。');
  });
  els.btnCompare.addEventListener('click', () => { if (!st.res?.ok) return; player?.pause(); compare.open({ rec: record(), clip: clipOf(st.res, st.frames, st.meta), id: st.saved }); });
  els.btnCsv.addEventListener('click', async () => {
    if (!st.res?.ok) return;
    const text = sprintCsvV2(st.res, { demo: st.meta.demo });
    const r = await saveFile(ctx.getDownloads, `sprint-${stamp()}.csv`, text, 'text/csv', (m) => showText(m, text));
    if (r === 'saved' || r === 'downloaded') msg('已下載 CSV。');
  });
  els.btnCopy.addEventListener('click', async () => {
    if (!st.res) return;
    const text = summaryTextV2(st.res, { demo: st.meta?.demo });
    try { await navigator.clipboard.writeText(text); msg('已複製摘要。'); } catch { showText('瀏覽器不讓直接複製，請自己選取下面的文字。', text); }
  });
  els.bands.addEventListener('click', (e) => { const b = e.target.closest('[data-contact]'); if (!b || !st.res?.ok) return; const i = Number(b.dataset.contact), s = st.res.steps[i]; if (!s) return; st.sel = i; for (const x of els.bands.querySelectorAll('.sprint-band')) x.classList.toggle('on', x === b); player?.seek(s.tTouch); renderEdit(els.edit, st.res, i); });
  els.edit.addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]'), C = st.res?.base?.contacts; if (!b || !st.res?.ok || !C) return;
    const ed = structuredClone(st.opts.edits || {}), c = C[st.sel]; if (!c && b.dataset.edit !== 'add') return;
    const idx = c?.index; ed.shift ||= {}; ed.remove ||= []; ed.add ||= [];
    const mine = c?.added ? ed.add.find(a => a.tTouch === c.tTouch) : null, frame = 1 / st.res.quality.fpsEff;      // 手動新增的那一筆：直接改它的時刻
    const sh = (k, d) => {
      if (mine) { if (k === 'dTouch') { mine.tTouch += d * frame; if (!mine.offSet) mine.tOff += d * frame; } else mine.tOff += d * frame; return; }
      if (idx == null) return; ed.shift[idx] ||= { dTouch: 0, dOff: 0 }; ed.shift[idx][k] += d;
    };
    switch (b.dataset.edit) {
      case 'touch-': sh('dTouch', -1); break; case 'touch+': sh('dTouch', 1); break;
      case 'off-': sh('dOff', -1); break; case 'off+': sh('dOff', 1); break;
      case 'off-set': { const t = player?.time; if (!mine || !(t > mine.tTouch)) { msg('離地要在著地之後：請先把回放停在腳離開地面的那一格。'); return; } mine.tOff = t; mine.offSet = true; break; }
      case 'remove': if (idx != null) ed.remove.push(idx); else ed.add = ed.add.filter(a => Math.abs(a.tTouch - c.tTouch) > 1e-6); break;
      case 'add': {
        const t = player?.time ?? 0, lm = st.frames[player?.frameIndex ?? 0]?.lm, toe = lm ? (lm[31][1] > lm[32][1] ? lm[31] : lm[32]) : null;
        if (toe) ed.add.push({ tTouch: t, tOff: t + 0.12, xPx: toe[0], offSet: false });      // tOff 只是佔位：使用者標過離地（offSet）之前不給觸地時間
        break;
      }
      default: return;
    }
    const opts = { ...st.opts, edits: ed }, res = analyzeSprintV2(st.frames, opts);
    if (res.ok) { const t = player?.time; st.opts = opts; st.res = res; st.saved = null; st.sel = Math.min(st.sel, res.steps.length - 1); renderResult(false); if (t != null) player?.seek(t); msg('已重算。'); }
    else msg(`不能這樣改：${res.refused.text}`);
  });
  els.freezeOn.addEventListener('change', () => freeze?.setEnabled(els.freezeOn.checked));
  function showText(m, text) { msg(m); els.text.hidden = false; els.text.value = text; els.text.focus(); els.text.select(); }
  const record = () => historyRecordV2(st.res, { demo: !!st.meta?.demo, settings: st.opts.record });

  const limitsOf = (tier) => limits({ numbers: givesNumbers(tier), start: openModes(tier).includes('start') });

  // ---------- 首頁 ----------
  function loadSettings() { try { return JSON.parse(localStorage.getItem(ctx.storageKey('settings')) || '{}') || {}; } catch { return {}; } }
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(st.S)); } catch { /* 無法保存 */ } };
  const settings = () => readSettings(st.S, st.tier);
  function renderHome(host) {
    homeHost = host; host.textContent = '';
    const numbers = givesNumbers(st.tier), pm = ctx.poseModel(), li = (b, t) => h('li', {}, h('b', {}, b), t);
    host.append(...[
      h('div', { class: 'notice info', id: 'sprint-beta' }, h('b', {}, '測試版'), numbers ? `所有數字都只用合成資料驗證過（還沒有合用的真實影片）${st.tier === 'full' ? '' : `；${notShownText()}暫時不顯示`}。` : '還沒有用真實影片驗證過，所以這一版不顯示任何數字。可以用的是慢速回放、逐格和著地跳轉。'),
      pm.known && !pm.ready ? h('p', { class: 'notice bad', id: 'sprint-nomodel' }, '這個頁面沒有內建姿勢模型，短跑分析需要它。請先在下方「姿勢模型」卡片載入模型檔，再選影片；示範不需要模型。') : null,
      settingsForm(st.S, { tier: st.tier, onSave: saveSettings }),
      h('section', { class: 'card', id: 'sprint-limits' }, h('h2', {}, '先知道這六個限制'), h('ol', { class: 'sprint-list' }, limitsOf(st.tier).map(t => h('li', {}, t)))),
      h('details', { class: 'card guide', id: 'sprint-guide' },
        h('summary', {}, h('h2', {}, '怎麼拍，結果才準')),
        h('ol', { class: 'sprint-list' },
          li('正側面、固定：', '手機放腳架，鏡頭垂直於跑道、對準要分析那一段的中點，橫拍。'),
          li('距離與高度：', `離跑道 6–10 公尺，鏡頭約 1 公尺高；不要用超廣角（0.5×）。${openModes(st.tier).includes('flyzone') ? '飛行區計時要更遠：5 公尺區 5.5 公尺、10 公尺區 9.5 公尺、20 公尺區 17.5 公尺。' : ''}`),
          li('標記：', numbers ? '放 2 個以上量過距離的標記，建議 3 個。最準的是貼在跑者腳踩的線上；也可以用橫跨跑道的線，或分道線上的角錐（要填鏡頭距離）。' : '可以不放：在標記的畫面按「跳過，只看回放」。放 2 個以上，地面線會比較準；用標記算的距離與速度，這一版還不顯示。'),
          li('幀率：', numbers ? '用慢動作模式（120 或 240 fps）；30／60 fps 也能分析，但沒有單步的觸地時間。' : '用慢動作模式（120 或 240 fps）；30／60 fps 也能用，但著地的那一格比較粗。'),
          li('光線：', '戶外白天最好；光線不足時腳會糊掉，著地時刻不準。'),
          li('只有一個人在跑', '；教練站在鏡頭後面。'))),
      historyCard(store, { onOpen: () => historyView.open(), numbers }),
    ].filter(Boolean));
  }

  // ---------- 分析流程 ----------
  const fail = (m) => { ctx.show('home'); ctx.homeError(m); };
  async function startFromFile(file) {
    const pm = ctx.poseModel(), s = settings(), bad = settingsProblem(s);
    if (pm.known && !pm.ready) { fail('短跑分析需要姿勢模型：請先在「姿勢模型」卡片載入模型檔，再選影片。'); return; }
    if (bad) { fail(bad); return; }
    let canvas;
    try { canvas = await firstFrameCanvas(file, { slow: s.slow, maxSide: maxSideOf(s.mode) }); } catch (e) { fail(e?.message || '影片讀取失敗。'); return; }
    // 片長上限：畫面裡只有幾步，12 秒（真實時間）足夠；240 fps 的慢動作檔每格都要跑一次姿勢模型（v1 第一輪審查第 12 項）
    let end = null;
    if (Number.isFinite(canvas.duration) && canvas.duration / s.slow > MAX_REAL_SEC) {
      if (!window.confirm(`影片換算成真實時間約 ${Math.round(canvas.duration / s.slow)} 秒。只分析前 ${MAX_REAL_SEC} 秒？`)) { ctx.show('home'); return; }
      end = MAX_REAL_SEC * s.slow;
    }
    let markers = null, mode = s.mode;
    if (s.scale !== 'height') {
      try { markers = await calib.run(canvas, s); } catch (e) { if (e?.name !== 'AbortError') console.error(e); ctx.show('home'); return; }
      if (!markers && mode === 'flyzone') mode = 'pass';       // 沒有標記就不能計時，先說清楚再分析，不要跑完才拒絕
    }
    abort = new AbortController(); st.busy = true;
    ctx.show('work'); ctx.setStatus('準備分析…'); ctx.setProgress(0);
    let pass;
    // 解析度照原本的模式：標記是在那個大小的畫面上點的
    try { pass = await posePass(file, { model: s.model, slow: s.slow, mode: s.mode, end, signal: abort.signal }, ctx); }
    catch (e) { st.busy = false; if (e?.name === 'AbortError') return; console.error(e); fail(e?.message || '影片讀取失敗。'); return; }
    st.busy = false;
    if (pass.poseUnavailable) { URL.revokeObjectURL(pass.url); fail('沒有姿勢模型，無法分析。請先在「姿勢模型」卡片載入模型檔。'); return; }
    load(pass.frames, { width: pass.width, height: pass.height, videoUrl: pass.url, slow: pass.slow, demo: false },
      { mode, markers: scaleMarkers(markers, pass.width / canvas.width), heightM: markers || s.scale === 'height' ? s.heightM : null, width: pass.width, cam: pass.camSummary, tier: st.tier, pose: pass.pose, preset: markers ? s.preset : null, D: s.D, wide: s.wide, foot: s.foot, record: recordSettings(s) });
  }
  /** 存進紀錄的設定：不含身高與體重。 */
  const recordSettings = (s) => ({ slow: s.slow, scale: s.scale, preset: s.preset, camD: s.D?.value ?? null, wide: s.wide, zone: s.mode === 'flyzone' ? s.zone : null, markers: s.markers.map(m => ({ m: m.m, place: m.place })) });
  function startDemo() {
    const mode = settings().mode, D = DEMOS[mode], d = D.make(), mPerPx = 1.66 / d.truth.H;
    load(demoWorld(d.frames, mPerPx), { width: d.width, height: d.height, videoUrl: null, slow: 1, demo: true, demoText: D.text }, { mode, markers: d.markers, heightM: STATURE_M, width: d.width, tier: st.tier, D: { value: D.camD, sd: D.camD * 0.1 }, foot: settings().foot, record: { slow: 1 } });
  }
  /** 測試入口（e2e）：直接把影格與標記餵給結果頁。meta：{ width, height, markers, mode, tier, heightM, scale: 'height'（用身高換算）, demo, cam, D, preset, wide, pose, foot } */
  function loadFrames(frames, meta = {}) {
    const markers = meta.markers ?? null;
    load(frames, { width: meta.width ?? 1280, height: meta.height ?? 720, videoUrl: null, slow: 1, demo: meta.demo ?? true, demoText: '測試入口' },
      { mode: modeOf(meta.mode), markers, heightM: markers || meta.scale === 'height' ? meta.heightM ?? null : null, width: meta.width ?? 1280, tier: meta.tier, cam: meta.cam ?? null, D: meta.D ?? null, preset: meta.preset ?? null, wide: !!meta.wide, pose: meta.pose, foot: meta.foot ?? null, record: { slow: 1 } });
    const r = st.res, b = r.base || {};
    return { ok: r.ok, refused: r.refused, steps: b.steps?.length ?? 0, contacts: r.ok ? r.steps.length : b.contacts?.length ?? 0, freq: b.summary?.freqMean ?? null, mode: r.mode, start: !!b.start };
  }
  function load(frames, meta, opts) {
    cleanup();
    st.frames = frames; st.meta = { at: new Date(), ...meta }; st.opts = { ...opts, edits: {} }; st.saved = null; st.sel = 0;
    st.res = analyzeSprintV2(frames, st.opts);
    ctx.show('sprint-result');                      // 先顯示再畫：圖表要知道容器有多寬
    renderResult(true);
    view.querySelector('#sprint-title').focus({ preventScroll: true });
  }

  // ---------- 畫結果 ----------
  const CARDS = () => [els.tiles, els.c3, els.playerCard, els.start, els.charts, els.table, els.splits, els.asym, els.figure, els.fv, els.sanity, els.edit, els.hiddenBox, els.empty];
  function renderResult(first) {
    const r = st.res, bare = isBare(r), note = (id, b, t, cls = '') => h('div', { class: 'notice ' + cls, id }, h('b', {}, b), t);
    els.badge.hidden = !st.meta.demo; els.notices.textContent = ''; els.text.hidden = true; if (first) msg('');
    renderHead(els.head, r, st.meta, bare); arrange(bare && r.ok);
    if (st.meta.demo && st.meta.demoText) els.notices.append(note('sprint-demo-note', '示範', `程式產生的跑者（${st.meta.demoText}），不是真實影片。`, 'info'));
    if (st.opts.tier !== 'full' && !bare) els.notices.append(note('sprint-tier-note', '測試版', `${notShownText(r.pose.source)}要等誤差範圍驗證過才會顯示。`, 'info'));
    if (r.base?.edited) els.notices.append(note('sprint-edited', '已手動修改', bare ? '著地的時刻已經換成你改的。' : '所有數字與誤差都已重算。'));
    els.btnCsv.disabled = !r.ok; for (const b of [els.btnSave, els.btnCompare, els.btnCopy]) b.disabled = !r.ok || bare;
    const hasCard = cards.sync(r, { demo: st.meta.demo, at: st.meta.at, name: `sprint-${stamp()}` }); els.cardWhy.textContent = actionsWhy(r, { bare, card: hasCard }); els.cardWhy.hidden = !els.cardWhy.textContent;
    if (!r.ok) {
      els.notices.append(note('sprint-refused', '沒辦法分析', r.refused.text, 'bad'));
      if (r.refused.suggest === 'pass') els.notices.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', id: 'sprint-use-pass', onclick: () => { const { frames, meta, opts } = st; const url = meta.videoUrl; meta.videoUrl = null; load(frames, { ...meta, videoUrl: url }, { ...opts, mode: 'pass' }); } }, '改用途中跑')));
      for (const e of CARDS()) { e.hidden = true; if (e !== els.playerCard && e !== els.hiddenBox) e.textContent = ''; }      // 清掉上一支影片的數字，不只是藏起來
      figure?.destroy(); figure = null; charts = null; stops = [];
      renderQuality(els.quality, r, st.meta, limitsOf(st.opts.tier));
      els.jumps.textContent = els.bands.textContent = ''; els.jumps.hidden = true;      // 跳轉鈕與時間軸在回放卡裡，回放卡不清空：上一支影片的著地時刻要自己清
      if (st.meta.videoUrl) { els.playerCard.hidden = false; setupPlayer(r); } else cleanupPlayer();
      return;
    }
    for (const e of CARDS()) e.hidden = false;
    els.empty.hidden = els.hiddenBox.hidden = els.jumps.hidden = !bare; els.freezeBox.hidden = bare;
    if (bare) { renderEmpty(els.empty, r); renderJumps(els.jumps, r); }
    renderTiles(els.tiles, r); els.c3.textContent = ''; const c3 = heightNote(r); if (c3) els.c3.append(c3); els.c3.hidden = !c3;
    renderStart(els.start, r, (t) => player?.seek(t));
    // 每個數字都隱藏的卡：清空、不留空盒子
    const off = (...es) => { for (const e of es) { e.hidden = true; e.textContent = ''; } };
    if (bare) { off(els.charts, els.asym, els.fv); charts = null; } else charts = renderCharts(els.charts, r);
    renderSteps(els.table, r, { firstFoot: st.opts.foot, bare }); renderSplits(els.splits, r); if (!bare) renderAsym(els.asym, r, st.opts.foot);
    if (bare && !r.sanity.length) off(els.sanity); else renderSanity(els.sanity, r); renderQuality(els.quality, r, st.meta, limitsOf(st.opts.tier)); renderEdit(els.edit, r, st.sel);
    if (first && !bare) renderFv(els.fv, { tier: st.opts.tier, source: r.pose.source, heightM: st.meta.demo ? null : settings().heightM, massKg: st.meta.demo ? null : settings().massKg });
    stops = freezeStops(r, st.frames);
    setupPlayer(r);
    figure?.destroy(); figure = renderFigure(els.figure, r, { frames: st.frames, stops: r.steps.flatMap(s => [{ t: s.tTouch, name: `第 ${s.index} 次著地` }, ...(s.tOff != null ? [{ t: s.tOff, name: `第 ${s.index} 次離地` }] : [])]), current: player?.frameIndex });
  }

  // ---------- 回放 ----------
  function setupPlayer(r) {
    cleanupPlayer(); els.bands.textContent = '';
    if (!st.frames?.length) return;
    const C = { tick: css('--good') || '#7BE0A8', ground: 'rgba(220,232,238,0.55)', text: css('--text') || '#DCE8EE', panel: 'rgba(8,16,23,0.78)', com: css('--violet') || '#B79CFF', zone: css('--warn') || '#FFC857' };
    const W = st.meta.width, H = st.meta.height, gy = r.calib?.ok ? r.calib.groundY : null, contacts = r.ok ? r.base?.contacts || [] : [];
    const com = r.ok && r.com?.level !== 'hidden' ? r.com : null, zone = r.mode === 'flyzone' ? st.opts.markers || [] : [];
    els.comNote.hidden = !com; els.comNote.textContent = com ? `紫色的點與線＝${com.source === 'com' ? '質心與它走過的路。' + NOTES.C14 : '兩髖中點（質心估不準，改用髖）。'}` : '';
    player = createPosePlayer(els.playerHost, {
      videoUrl: st.meta.videoUrl, width: W, height: H, frames: st.frames, slow: st.meta.slow || 1, label: '短跑回放', rates: [0.1, 0.25, 0.5, 1], rate: 0.25,
      draw(g, fi, t, k) {
        if (gy) { g.strokeStyle = C.ground; g.lineWidth = 1.5; g.setLineDash([6, 5]); g.beginPath(); g.moveTo(0, gy(0) * k); g.lineTo(W * k, gy(W) * k); g.stroke(); g.setLineDash([]); }
        g.font = '600 11px system-ui, sans-serif';
        for (const m of zone) { g.strokeStyle = C.zone; g.lineWidth = 2; g.beginPath(); g.moveTo(m.x * k, m.y * k); g.lineTo((m.xFar ?? m.x) * k, m.xFar != null ? m.yFar * k : H * 0.12 * k); g.stroke(); g.fillStyle = C.zone; g.fillText(`${m.m} m`, m.x * k + 4, H * 0.12 * k + 4); }
        if (com) {
          g.strokeStyle = C.com; g.lineWidth = 1.5; g.beginPath(); let pen = false;
          for (let i = 0; i <= fi; i++) { if (!Number.isFinite(com.x[i])) { pen = false; continue; } if (pen) g.lineTo(com.x[i] * k, com.y[i] * k); else g.moveTo(com.x[i] * k, com.y[i] * k); pen = true; }
          g.stroke();
          if (Number.isFinite(com.x[fi])) { g.fillStyle = C.com; g.beginPath(); g.arc(com.x[fi] * k, com.y[fi] * k, 5, 0, Math.PI * 2); g.fill(); }
        }
        contacts.forEach((c, i) => {
          if (c.tTouch > t + 1e-6) return;
          const x = c.xPx * k, y = Math.min((gy ? gy(c.xPx) : H * 0.8) * k, H * k - 30);
          g.strokeStyle = C.tick; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x, y - 8); g.lineTo(x, y + 8); g.stroke();
          g.fillStyle = C.tick; g.fillText(String(i + 1), x - 3, y + 20);
          const e = r.steps[i - 1]?.m.length;
          if (e?.show) { const mx = (contacts[i - 1].xPx * k + x) / 2, d = errDigits(e.err, 2), txt = `${fmtNum(e.value, 2)}±${fmtNum(e.err ?? 0, d)}`, w = g.measureText(txt).width + 6, ty = y + (i % 2 ? 24 : 9); g.fillStyle = C.panel; g.fillRect(mx - w / 2, ty - 11, w, 15); g.fillStyle = C.text; g.fillText(txt, mx - w / 2 + 3, ty); }
        });
      },
    });
    // 不給觸地時間或步長時，說明也不提它們
    els.playerKey.textContent = !r.ok ? '' : `綠色刻度＝每一次的著地點與序號；時間軸上塗色的區段＝${r.steps.some(s => s.tOff != null) ? '腳在地上' : '著地的時刻（寬度沒有意義）'}。${r.steps.some(s => s.m.length.show) ? '刻度之間的數字是步長（公尺，估計 ± 誤差）。' : ''}`;
    els.playerSub.textContent = st.meta.videoUrl ? `${W}×${H}` : '沒有影片，只有骨架';
    freeze = attachFreeze(player, stops, { width: W, height: H, enabled: els.freezeOn.checked });
    els.freezeOn.disabled = !freeze; els.freezeNote.textContent = freeze ? NOTES.C6 : '這次沒有可以標的角度，不會停格。';
    const t0 = st.frames[0].t, t1 = st.frames[st.frames.length - 1].t, pos = (tt) => (tt - t0) / Math.max(1e-6, t1 - t0) * 100;
    els.cursor = h('i', { class: 'sprint-cursor', 'aria-hidden': 'true' });
    els.bands.append(els.cursor);
    // 沒有離地時刻（觸地時間不給）時，區段畫成固定寬度的刻度，不洩漏觸地時間（v1 審查第 1 項）
    if (r.ok) r.steps.forEach((s, i) => els.bands.append(h('button', { type: 'button', class: 'sprint-band' + (i === st.sel ? ' on' : ''), 'data-contact': String(i), style: { left: pos(s.tTouch).toFixed(3) + '%', width: (s.tOff != null ? Math.max(0.6, pos(s.tOff) - pos(s.tTouch)) : 1).toFixed(3) + '%' }, 'aria-label': `第 ${i + 1} 次著地${s.td.show ? `（${estText(s.td, { digits: 3, unit: '秒' }).replace('（估計）', '，估計')}）` : ''}` })));
    unsub = player.onTime((tt, fi) => { if (els.cursor) els.cursor.style.left = pos(tt).toFixed(3) + '%'; charts?.setTime(tt); figure?.setFrame(fi); });
  }
  function cleanupPlayer() { unsub?.(); unsub = null; freeze?.destroy(); freeze = null; player?.destroy(); player = null; }
  function cleanup() {
    cleanupPlayer(); figure?.destroy(); figure = null; charts = null; compare.close();
    if (st.meta?.videoUrl) { URL.revokeObjectURL(st.meta.videoUrl); st.meta.videoUrl = null; }
  }

  const state = {
    get res() { return st.res && (st.res.base || st.res); },       // v1 的結果（既有的 e2e 讀這個）
    get v2() { return st.res; },
    get busy() { return st.busy; }, get hasPlayer() { return !!player; }, get tier() { return st.tier; },
    get player() { return player ? { time: player.time, frameIndex: player.frameIndex, playing: player.playing } : null; },
    get freeze() { return freeze && { frozen: freeze.frozen, last: freeze.last }; }, get stops() { return stops; },
    showStop: (i) => { player?.seek(stops[i].t); return freeze?.show(i); }, hideStop: () => freeze?.hide(),
    get figure() { return figure; }, get compare() { return compare.state; }, get card() { return cards.spec; },
    loadFrames, summaryText: () => summaryTextV2(st.res, { demo: st.meta?.demo }), csv: () => sprintCsvV2(st.res, { demo: st.meta?.demo }),
    setTier(t) { st.tier = t; if (homeHost && !document.querySelector('#view-home').hidden) renderHome(homeHost); },
    settings, pickMarkers: (canvas) => calib.run(canvas, settings()),
  };
  return {
    state, renderHome, startFromFile, startDemo,
    onLeave() { if (abort) { abort.abort(); abort = null; } st.busy = false; cleanup(); },
    resetEngine() { resetPoseEngine(); },
  };
}
