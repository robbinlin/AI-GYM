// 短跑起跑與加速的介面入口（docs/sprint/SPEC.md 第 2 節；平台介面見 docs/PLATFORM.md 5.1、13.3）。
// 首頁（設定、限制、拍攝指引、紀錄）→ 標記地面（共用 pickPoints）→ 準備中（共用 pose-pass）→ 結果頁（摘要、回放＋著地刻度、逐步表、圖表、分段、手動修正、資料品質）。
// 上線分級（session.js 的 RELEASE）：觸地／騰空時間與起跑卡不顯示、模式只有「途中的幾步」；測試入口 loadFrames(…, { tier: 'full' }) 全部打開。
import { h } from './shared/dom.js';
import { runPosePass, resetPoseEngine } from './shared/pose-pass.js';
import { createPosePlayer } from './shared/pose-player.js';
import { pickPoints } from './shared/point-picker.js';
import { createStore } from './shared/progress-store.js';
import { saveFile } from './shared/share.js';
import { lineChart, barChart } from './charts.js';
import { loadVideo, seekFrame } from './frames.js';
import { summarizeCamera } from '../core/camera.js';
import { analyzeSprint, sprintCsv, summaryText, historyRecord, RELEASE } from '../sports/sprint/session.js';
import { buildGround } from '../sports/sprint/ground.js';
import { demoSprint, STATURE_M } from '../sports/sprint/synth.js';

const MAX_SIDE = 1280;
const MAX_REAL_SEC = 12;
const DEF_DISTS = { 2: [0, 5], 3: [0, 2.5, 5], 4: [0, 2.5, 5, 7.5] };
const CONF = { high: '高', medium: '中', low: '低' };
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '—');
const LIMITS = [
  '鏡頭不能動：不能跟拍、不能平移。偵測到鏡頭移動就不給步長與速度。',
  '看得到的範圍很短：只能分析畫面裡的 3–6 步，量不到最高速度，也不是 30 m／60 m 的成績。',
  '標記要放在跑者跑的那條線上：跑者每偏 0.5 公尺，距離就差約「0.5 ÷ 鏡頭距離」（鏡頭 8 公尺時約 6%）。',
  '觸地時間需要高幀率：有效幀率 100 fps 以下不給單步的觸地與騰空時間（目前不論幀率都還不顯示，等真實影片驗證）。',
  '左右腳不分：側面看時常把左右腳對調，所以只報「第幾步」。',
  '不是電子計時：起點是影片裡的第一個動作，不是鳴槍；時間不能和電子計時成績直接比較。',
];
const NOTE_TEXT = { swap_or_miss: '可能左右腳對調或漏了一步，請看回放確認', extrapolated: '著地點在標記範圍外很遠（外插），步長信心低', double_support: '騰空時間是負的：兩腳同時在地上', order: '著地位置沒有沿跑的方向前進' };

export function createSport(ctx) {
  // manifest 是 planned 時（上線分級：沒有合用的真實影片，見 docs/sprint/TEST_REPORT.md），平台不會載入這個模組；
  // 只有 e2e 用 page.route 把 manifest 改成 beta 時才會走到下面的完整流程。planned 時維持樁檔的行為與文字。
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('短跑起跑還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() {} };
  }
  const store = createStore({ prefix: 'motionlab.sprint.history.', summarize: (r) => ({ n: r.summary?.nSteps, freq: r.summary?.freqMean, len: r.summary?.lengthMean, mode: r.mode, demo: !!r.settings?.demo }) });
  const SETTINGS_KEY = ctx.storageKey('settings');
  let form = null, abort = null, player = null, unsub = null;
  const st = { res: null, frames: null, opts: null, meta: null, saved: null, busy: false, sel: 0 };
  const els = {};

  // ---------- 標記地面 ----------
  const calibView = h('section', { id: 'view-sprint-calib', class: 'view', 'aria-labelledby': 'sprint-calib-title' },
    h('h1', { id: 'sprint-calib-title', tabindex: '-1' }, '標記地面'),
    els.calibHint = h('p', { class: 'fine' }),
    els.calibHost = h('div', { class: 'card', id: 'sprint-calib-host' }),
    els.calibInfo = h('div', { class: 'card', id: 'sprint-calib-info', hidden: true }));
  ctx.registerView('sprint-calib', calibView);

  // ---------- 結果頁 ----------
  const view = h('section', { id: 'view-sprint-result', class: 'view', 'aria-labelledby': 'sprint-title' },
    h('header', { class: 'sprint-head' }, h('h1', { id: 'sprint-title', tabindex: '-1' }, '短跑分析'), els.badge = h('span', { class: 'sprint-badge', hidden: true }, '模擬資料')),
    els.notices = h('div', { id: 'sprint-notices', class: 'sprint-notices' }),
    els.tiles = h('div', { class: 'tiles', id: 'sprint-tiles' }),
    els.playerCard = h('div', { class: 'card', id: 'sprint-player-card' },
      h('div', { class: 'card-head' }, h('h2', {}, '回放'), els.playerSub = h('span', { class: 'sub' })),
      els.playerHost = h('div', { id: 'sprint-player' }),
      els.bands = h('div', { class: 'sprint-bands', id: 'sprint-bands', role: 'group', 'aria-label': '時間軸上的觸地區段' }),
      h('p', { class: 'fine' }, '綠色刻度＝每一步的著地點與序號，刻度之間標步長；時間軸上塗色的區段＝腳在地上。')),
    els.start = h('div', { class: 'card', id: 'sprint-start', hidden: true }),
    els.table = h('div', { class: 'card', id: 'sprint-steps' }),
    els.edit = h('div', { class: 'card', id: 'sprint-edit' }),
    els.charts = h('div', { class: 'card', id: 'sprint-charts' }),
    els.splits = h('div', { class: 'card', id: 'sprint-splits' }),
    els.quality = h('div', { class: 'card', id: 'sprint-quality' }),
    h('div', { class: 'card' },
      h('div', { class: 'actions sprint-actions' },
        els.btnSave = h('button', { type: 'button', class: 'btn primary', id: 'sprint-save' }, '存到紀錄'),
        h('button', { type: 'button', class: 'btn', id: 'sprint-csv' }, '下載 CSV'),
        h('button', { type: 'button', class: 'btn', id: 'sprint-copy' }, '複製摘要')),
      els.actMsg = h('p', { class: 'fine', id: 'sprint-act-msg', role: 'status' }),
      els.text = h('textarea', { id: 'sprint-text', rows: 6, readonly: true, hidden: true, 'aria-label': '摘要文字' })));
  ctx.registerView('sprint-result', view);

  view.querySelector('#sprint-save').addEventListener('click', saveRecord);
  view.querySelector('#sprint-csv').addEventListener('click', async () => {
    if (!st.res?.ok) return;
    const text = sprintCsv(st.res);
    const r = await saveFile(ctx.getDownloads, `sprint-${stamp()}.csv`, text, 'text/csv', (msg) => showText(msg, text));
    if (r === 'saved' || r === 'downloaded') els.actMsg.textContent = '已下載 CSV。';
  });
  view.querySelector('#sprint-copy').addEventListener('click', async () => {
    if (!st.res) return;
    const text = summaryText(st.res, { demo: st.meta?.demo });
    try { await navigator.clipboard.writeText(text); els.actMsg.textContent = '已複製摘要。'; } catch { showText('瀏覽器不讓直接複製，請自己選取下面的文字。', text); }
  });
  els.bands.addEventListener('click', (e) => { const b = e.target.closest('[data-contact]'); if (!b || !st.res) return; const c = st.res.contacts[Number(b.dataset.contact)]; if (c && player) { st.sel = Number(b.dataset.contact); player.seek(c.tTouch); renderEdit(st.res); } });
  els.table.addEventListener('click', (e) => { const b = e.target.closest('[data-why]'); if (b) { const p = els.table.querySelector('#sprint-why'); p.textContent = b.dataset.why; p.hidden = false; } const j = e.target.closest('[data-goto]'); if (j && player) player.seek(Number(j.dataset.goto)); });
  els.edit.addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]'); if (!b || !st.res?.ok) return;
    const ed = structuredClone(st.opts.edits || {});
    const c = st.res.contacts[st.sel]; if (!c && b.dataset.edit !== 'add') return;
    const idx = c?.index;
    ed.shift ||= {}; ed.remove ||= []; ed.add ||= [];
    const sh = (k, d) => { if (idx == null) return; ed.shift[idx] ||= { dTouch: 0, dOff: 0 }; ed.shift[idx][k] += d; };
    switch (b.dataset.edit) {
      case 'touch-': sh('dTouch', -1); break; case 'touch+': sh('dTouch', 1); break;
      case 'off-': sh('dOff', -1); break; case 'off+': sh('dOff', 1); break;
      case 'remove': if (idx != null) ed.remove.push(idx); else ed.add = ed.add.filter(a => Math.abs(a.tTouch - c.tTouch) > 1e-6); break;
      case 'add': {
        const t = player?.time ?? 0, fi = player?.frameIndex ?? 0, lm = st.frames[fi]?.lm;
        const toe = lm ? (lm[31][1] > lm[32][1] ? lm[31] : lm[32]) : null;
        if (toe) ed.add.push({ tTouch: t, tOff: t + 0.12, xPx: toe[0] });
        break;
      }
      default: return;
    }
    st.opts = { ...st.opts, edits: ed };
    const res = analyzeSprint(st.frames, st.opts);
    if (res.ok) { st.res = res; st.saved = null; st.sel = Math.min(st.sel, res.contacts.length - 1); renderResult(false); }
    else els.actMsg.textContent = `不能這樣改：${res.refused.text}`;
  });
  function showText(msg, text) { els.actMsg.textContent = msg; els.text.hidden = false; els.text.value = text; els.text.focus(); els.text.select(); }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

  // ---------- 首頁 ----------
  function loadSettings() { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; } }
  function saveSettings() { if (!form) return; try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(Object.fromEntries(new FormData(form).entries()))); } catch { /* 無法保存 */ } }
  function settings() {
    const s = form ? Object.fromEntries(new FormData(form).entries()) : loadSettings();
    const cm = Number(s.height);
    const n = Math.max(2, Math.min(4, Number(s.nMarkers) || 2));
    const dists = [0, 1, 2, 3].slice(0, n).map(i => (s['m' + i] === '' || s['m' + i] == null ? NaN : Number(s['m' + i]))).map((v, i) => (Number.isFinite(v) ? v : DEF_DISTS[n][i]));
    return { mode: RELEASE.startCard && s.mode === 'start' ? 'start' : 'fly', slow: Number(s.slow) || 1, model: ['lite', 'full', 'heavy'].includes(s.model) ? s.model : 'heavy', heightM: cm >= 100 && cm <= 230 ? cm / 100 : null, nMarkers: n, dists };
  }
  function renderHome(host) {
    host.textContent = '';
    const sv = loadSettings();
    const opt = (v, label, cur) => h('option', { value: v, selected: String(cur) === v ? true : null }, label);
    const distFields = h('div', { class: 'sprint-dists', id: 'sprint-dists' });
    const drawDists = () => {
      const n = Number(form?.elements.nMarkers.value || sv.nMarkers || 2);
      const cur = form ? Object.fromEntries(new FormData(form).entries()) : sv;
      distFields.textContent = '';
      for (let i = 0; i < n; i++) distFields.append(h('label', { class: 'field' }, h('span', {}, `第 ${i + 1} 個標記離起跑線（公尺）`), h('input', { name: 'm' + i, type: 'number', inputmode: 'decimal', step: '0.1', min: '-5', max: '60', value: cur['m' + i] ?? String(DEF_DISTS[n][i]) })));
    };
    form = h('form', { id: 'sprint-settings', class: 'card sprint-settings', autocomplete: 'off' },
      h('h2', {}, '這段影片的設定'),
      h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', {}, '模式'),
          h('select', { name: 'mode' }, RELEASE.startCard ? opt('start', '起跑（從靜止開始）', sv.mode ?? 'start') : null, opt('fly', '途中的幾步', sv.mode ?? 'fly')),
          RELEASE.startCard ? null : h('small', {}, '「起跑（從靜止開始）」還沒有用真實影片驗證，暫時不開放。')),
        h('label', { class: 'field' }, h('span', {}, '影片速度'),
          h('select', { name: 'slow' }, opt('1', '正常速度', sv.slow ?? '1'), opt('2', '慢動作 2 倍', sv.slow), opt('4', '慢動作 4 倍', sv.slow), opt('8', '慢動作 8 倍', sv.slow)),
          h('small', {}, '慢動作模式拍的請選對倍率，所有時間都靠它換算。')),
        h('label', { class: 'field' }, h('span', {}, '姿勢模型'),
          h('select', { name: 'model' }, opt('lite', '快速', sv.model ?? 'heavy'), opt('full', '標準', sv.model ?? 'heavy'), opt('heavy', '精準（建議：人在畫面裡小）', sv.model ?? 'heavy'))),
        h('label', { class: 'field' }, h('span', {}, '身高（公分，做合理性檢查用，可不填）'),
          h('input', { name: 'height', type: 'number', inputmode: 'decimal', min: '100', max: '230', step: '1', placeholder: '例如 175', value: sv.height || null })),
        h('label', { class: 'field' }, h('span', {}, '地上的標記數'),
          h('select', { name: 'nMarkers' }, opt('2', '2 個', sv.nMarkers ?? '2'), opt('3', '3 個（建議）', sv.nMarkers), opt('4', '4 個以上（用前 4 個）', sv.nMarkers)))),
      distFields);
    drawDists();
    form.elements.nMarkers.addEventListener('change', () => { drawDists(); saveSettings(); });
    form.addEventListener('change', saveSettings);
    form.addEventListener('submit', (e) => e.preventDefault());
    const pm = ctx.poseModel();
    host.append(
      h('div', { class: 'notice info', id: 'sprint-beta' }, h('b', {}, '測試版'), '步數、步頻、步長與速度只用合成資料驗證過（找不到合用的公開影片）；觸地與騰空時間、起跑卡暫時不顯示。'),
      pm.known && !pm.ready ? h('p', { class: 'notice bad', id: 'sprint-nomodel' }, '這個頁面沒有內建姿勢模型，短跑分析需要它。請先在下方「姿勢模型」卡片載入模型檔，再選影片；示範不需要模型。') : null,
      form,
      h('section', { class: 'card', id: 'sprint-limits' }, h('h2', {}, '先知道這六個限制'), h('ol', { class: 'sprint-list' }, LIMITS.map(t => h('li', {}, t)))),
      h('details', { class: 'card guide', id: 'sprint-guide' },
        h('summary', {}, h('h2', {}, '怎麼拍，結果才準')),
        h('ol', { class: 'sprint-list' },
          h('li', {}, h('b', {}, '正側面、固定：'), '手機放腳架，鏡頭垂直於跑道、對準要分析那一段的中點，橫拍。'),
          h('li', {}, h('b', {}, '距離與高度：'), '離跑者的跑道 6–10 公尺，鏡頭約 1 公尺高；不要用超廣角（0.5×）。'),
          h('li', {}, h('b', {}, '標記：'), '在跑者要跑的那條線上放 2 個以上量過距離的標記（膠帶、角錐），建議 0、2.5、5 公尺；貼地點要看得清楚。'),
          h('li', {}, h('b', {}, '幀率：'), '用慢動作模式（120 或 240 fps）；30／60 fps 也能分析，但沒有觸地時間。'),
          h('li', {}, h('b', {}, '光線：'), '戶外白天最好；光線不足時腳會糊掉，著地時刻不準。'),
          h('li', {}, h('b', {}, '只有一個人在跑'), '；教練站在鏡頭後面。'))),
      historyCard());
  }
  function historyCard() {
    const card = h('section', { class: 'card', id: 'sprint-history' }, h('div', { class: 'card-head' }, h('h2', {}, '最近的紀錄'), h('span', { class: 'sub' }, '只存在這台裝置')));
    const list = store.list();
    if (!list.length) card.append(h('p', { class: 'fine' }, '還沒有紀錄。分析完按「存到紀錄」，摘要會存在這台裝置上（不存影片）。'));
    else {
      const ul = h('ul', { class: 'sprint-hist' });
      for (const r of list.slice(0, 20)) {
        const d = new Date(r.at);
        ul.append(h('li', { 'data-id': r.id }, h('span', { class: 'sprint-hist-date' }, `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`),
          h('span', {}, `${r.n ?? '—'} 步｜${fx(r.freq)} 步／秒｜步長 ${fx(r.len)} m${r.demo ? '｜模擬資料' : ''}`),
          h('button', { type: 'button', class: 'btn small ghost', 'data-hist-del': r.id, 'aria-label': '刪除這筆紀錄' }, '刪除')));
      }
      card.append(ul);
      ul.addEventListener('click', (e) => { const b = e.target.closest('[data-hist-del]'); if (!b) return; store.remove(b.dataset.histDel); card.replaceWith(historyCard()); });
    }
    return card;
  }
  function saveRecord() {
    if (!st.res?.ok) return;
    const r = store.save({ ...historyRecord(st.res, { ...settings(), demo: !!st.meta?.demo }), ...(st.saved ? { id: st.saved } : {}) });
    if (r.ok) { st.saved = r.id; els.actMsg.textContent = r.created ? '已存到紀錄（只存摘要，不存影片）。' : '已更新這筆紀錄。'; }
    else els.actMsg.textContent = { quota: '裝置的儲存空間不夠，沒有存起來。', limit: '紀錄已經到上限（200 筆）。', readonly: '這是新版程式存的紀錄，這一版只能讀。' }[r.reason] || '沒有存起來。';
  }

  // ---------- 分析流程 ----------
  async function firstFrameCanvas(file, slow) {
    const url = URL.createObjectURL(file);
    try {
      const v = await loadVideo(url);
      const k = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
      const W = Math.round(v.videoWidth * k / 2) * 2, H = Math.round(v.videoHeight * k / 2) * 2;
      await seekFrame(v, Math.min(0.1 * slow, (v.duration || 1) / 2), { settle: 300 });
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      c.getContext('2d').drawImage(v, 0, 0, W, H);
      c.duration = v.duration;
      v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ }
      return c;
    } finally { URL.revokeObjectURL(url); }
  }
  async function calibrate(canvas, s, initial) {
    ctx.show('sprint-calib');
    calibView.querySelector('#sprint-calib-title').focus({ preventScroll: true });
    els.calibInfo.hidden = true;
    const labels = s.dists.map((m, i) => `第 ${i + 1} 個（${m} m）`);
    els.calibHint.textContent = `依序點出各標記「貼地的那一點」（${labels.join('、')}）。按住可以放大、拖曳微調。`;
    const skip = h('button', { type: 'button', class: 'btn ghost', id: 'sprint-skip' }, '跳過，只看時間');
    let skipped = false;
    const ac = new AbortController();
    skip.addEventListener('click', () => { skipped = true; ac.abort(); });
    els.calibInfo.hidden = false; els.calibInfo.textContent = ''; els.calibInfo.append(h('p', { class: 'fine' }, '沒有標記時沒有步長、速度與分段，只有時間類的數字。'), skip);
    try {
      const pts = await pickPoints(els.calibHost, canvas, { labels, min: s.nMarkers, max: s.nMarkers, hint: '點標記貼地的那一點', doneLabel: '完成標記', signal: ac.signal, initial });
      return pts.map((p, i) => ({ ...p, m: s.dists[i] }));
    } catch (e) { if (skipped) return null; throw e; }
  }
  /** 標記完的檢查：顯示比例尺、角度、一致性；不合格時回傳 false（讓使用者重點或跳過）。 */
  function showGround(markers, width) {
    const G = buildGround(markers, width);
    els.calibInfo.hidden = false; els.calibInfo.textContent = '';
    const kv = h('dl', { class: 'kv' });
    const add = (k, v) => kv.append(h('dt', {}, k), h('dd', {}, v));
    for (let i = 1; i < markers.length; i++) { const a = markers[i - 1], b = markers[i]; const px = Math.hypot(b.x - a.x, b.y - a.y); add(`第 ${i}→${i + 1} 段`, `${px.toFixed(0)} 像素 ＝ ${(b.m - a.m).toFixed(2)} m（每像素 ${((b.m - a.m) / px * 100).toFixed(2)} 公分）`); }
    if (Number.isFinite(G.angleDeg)) add('連線相對水平', `${G.angleDeg.toFixed(1)}°`);
    if (G.kind === 'proj3') add('各段比例尺', G.consistent ? '一致' : `相差 ${(G.segDiff * 100).toFixed(0)}%（已用近大遠小修正）`);
    els.calibInfo.append(h('h2', {}, '比例尺'), kv, ...G.warnings.map(w => h('p', { class: 'notice' + (w.level === 'bad' ? ' bad' : w.level === 'info' ? ' info' : ''), 'data-ground': w.id }, w.text)));
    return G;
  }
  async function startFromFile(file) {
    const pm = ctx.poseModel();
    if (pm.known && !pm.ready) { ctx.show('home'); ctx.homeError('短跑分析需要姿勢模型：請先在「姿勢模型」卡片載入模型檔，再選影片。'); return; }
    const s = settings();
    let canvas;
    try { canvas = await firstFrameCanvas(file, s.slow); } catch (e) { ctx.show('home'); ctx.homeError(e?.message || '影片讀取失敗。'); return; }
    // 片長上限：畫面裡只有幾步，12 秒（真實時間）足夠；240 fps 的慢動作檔每格都要跑一次姿勢模型（第一輪審查第 12 項）
    let end = null;
    if (Number.isFinite(canvas.duration) && canvas.duration / s.slow > MAX_REAL_SEC) {
      if (!window.confirm(`影片換算成真實時間約 ${Math.round(canvas.duration / s.slow)} 秒。只分析前 ${MAX_REAL_SEC} 秒？`)) { ctx.show('home'); return; }
      end = MAX_REAL_SEC * s.slow;
    }
    let markers = null, initial;
    for (;;) {
      try { markers = await calibrate(canvas, s, initial); } catch { ctx.show('home'); return; }
      if (!markers) break;
      const G = showGround(markers, canvas.width);
      if (G.ok && !G.needsConfirm) break;
      if (G.ok && G.needsConfirm) {
        // 3 個標記、隱含鏡頭偏轉：分不出是鏡頭真的偏了還是距離填錯，要使用者確認（第一輪審查第 4 項）
        const go = await new Promise((res) => {
          const b0 = h('button', { type: 'button', class: 'btn primary', id: 'sprint-confirm' }, '鏡頭確實偏了，繼續');
          const b1 = h('button', { type: 'button', class: 'btn', id: 'sprint-redo' }, '重新點標記');
          b0.addEventListener('click', () => res(true)); b1.addEventListener('click', () => res(false));
          els.calibInfo.append(h('div', { class: 'actions' }, b0, b1));
        });
        if (go) break;
        initial = markers;
        continue;
      }
      // 不合格：重點或跳過
      const again = await new Promise((res) => {
        const b1 = h('button', { type: 'button', class: 'btn primary', id: 'sprint-redo' }, '重新點標記');
        const b2 = h('button', { type: 'button', class: 'btn ghost', id: 'sprint-skip2' }, '跳過，只看時間');
        b1.addEventListener('click', () => res(true)); b2.addEventListener('click', () => res(false));
        els.calibInfo.append(h('div', { class: 'actions' }, b1, b2));
      });
      if (!again) { markers = null; break; }
      initial = markers;
    }
    abort = new AbortController(); st.busy = true;
    ctx.show('work'); ctx.setStatus('準備分析…'); ctx.setProgress(0);
    const t0 = performance.now();
    let pass;
    try {
      pass = await runPosePass(file, { model: s.model, slow: s.slow, maxSide: MAX_SIDE, end, signal: abort.signal, onStatus: (x) => ctx.setStatus(x),
        onProgress: (p) => { ctx.setProgress(p); const el = (performance.now() - t0) / 1000; if (p > 0.05) ctx.setStatus(`逐格分析姿勢… 約剩 ${ctx.fmtEta(el / p * (1 - p))}`); } });
    } catch (e) { st.busy = false; if (e?.name === 'AbortError') return; console.error(e); ctx.show('home'); ctx.homeError(e?.message || '影片讀取失敗。'); return; }
    st.busy = false;
    if (pass.poseUnavailable) { URL.revokeObjectURL(pass.url); ctx.show('home'); ctx.homeError('沒有姿勢模型，無法分析。請先在「姿勢模型」卡片載入模型檔。'); return; }
    // 標記點在 maxSide 的解析度上點的；pose-pass 的分析解析度相同（MAX_SIDE），比例一致
    const kx = pass.width / canvas.width;
    const mk = markers ? markers.map(p => ({ x: p.x * kx, y: p.y * kx, m: p.m })) : null;
    load(pass.frames, { width: pass.width, height: pass.height, videoUrl: pass.url, slow: pass.slow, demo: false, fpsMeasured: pass.fpsMeasured }, { mode: s.mode, markers: mk, heightM: s.heightM, width: pass.width, cam: pass.cam ? summarizeCamera(pass.cam) : null });
  }
  function startDemo() {
    const d = demoSprint();
    load(d.frames, { width: d.width, height: d.height, videoUrl: null, slow: 1, demo: true }, { mode: settings().mode, markers: d.markers, heightM: STATURE_M, width: d.width });
  }
  /** 測試入口（e2e）：直接把影格與標記餵給結果頁。meta：{ width, height, markers, mode, tier, heightM, demo, cam } */
  function loadFrames(frames, meta = {}) {
    load(frames, { width: meta.width ?? 1280, height: meta.height ?? 720, videoUrl: null, slow: 1, demo: meta.demo ?? true }, { mode: meta.mode ?? 'start', markers: meta.markers ?? null, heightM: meta.heightM ?? null, width: meta.width ?? 1280, tier: meta.tier, cam: meta.cam ?? null });
    const r = st.res;
    return { ok: r.ok, refused: r.refused, steps: r.steps.length, contacts: r.contacts.length, freq: r.summary?.freqMean ?? null, mode: r.mode, start: !!r.start };
  }
  function load(frames, meta, opts) {
    cleanupPlayer();
    st.frames = frames; st.meta = meta; st.opts = { ...opts, edits: {} }; st.saved = null; st.sel = 0;
    st.res = analyzeSprint(frames, st.opts);
    renderResult(true);
    ctx.show('sprint-result');
    view.querySelector('#sprint-title').focus({ preventScroll: true });
  }

  // ---------- 畫結果 ----------
  const tile = (k, v, unit, n, id) => h('div', { class: 'tile', 'data-tile': id }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, unit ? h('small', {}, unit) : null), n ? h('div', { class: 'n' }, n) : null);
  function renderResult(first) {
    const r = st.res;
    els.badge.hidden = !st.meta.demo;
    els.notices.textContent = ''; els.text.hidden = true; if (first) els.actMsg.textContent = '';
    if (st.meta.demo) els.notices.append(h('p', { class: 'notice info' }, h('b', {}, '模擬資料'), '這是程式產生的跑者（240 fps、6 步、標記 0／2.5／5 公尺），不是真實影片。'));
    if (!r.show.contactTimes || !r.show.startCard) els.notices.append(h('p', { class: 'notice info', id: 'sprint-tier-note' }, h('b', {}, '測試版'), '觸地與騰空時間、起跑卡要等真實高幀率影片驗證過才會顯示（見資料品質）。'));
    if (r.edited) els.notices.append(h('p', { class: 'notice', id: 'sprint-edited' }, h('b', {}, '已手動修改'), '所有衍生數字都已重算。'));
    if (!r.ok) {
      els.notices.append(h('p', { class: 'notice bad', id: 'sprint-refused' }, h('b', {}, '沒辦法分析'), r.refused.text));
      for (const e of [els.tiles, els.start, els.table, els.edit, els.charts, els.splits]) e.hidden = true;
      els.btnSave.disabled = true;
      renderQuality(r); setupPlayer(r); els.playerCard.hidden = !st.meta.videoUrl;
      return;
    }
    for (const e of [els.tiles, els.playerCard, els.table, els.edit, els.charts, els.splits]) e.hidden = false;
    els.btnSave.disabled = false;
    const s = r.summary;
    els.tiles.textContent = '';
    els.tiles.append(
      tile('分析到', String(s.nSteps), '步', `${s.nContacts} 次著地`, 'steps'),
      tile('平均步頻', fx(s.freqMean), '步／秒', '由頭尾兩次著地算', 'freq'),
      tile('平均步長', fx(s.lengthMean), 'm', Number.isFinite(s.lengthMean) ? '只用合成資料驗證過' : '沒有地面標記，不給', 'length'),
      r.start ? tile('起跑離地時間', fx(r.start.clearanceSec, 3), '秒', '從第一個動作算', 'clearance') : null,
      tile(`通過 ${s.lastSplit ? s.lastSplit.m + ' m' : '最後一個標記'}`, s.lastSplit ? fx(s.lastSplit.t) : '—', s.lastSplit ? '秒' : '', s.lastSplit ? (r.mode === 'start' ? '從第一個動作算（髖通過）' : '從通過第一個標記算') : '沒有地面標記', 'split'),
      tile('信心', `時間 ${CONF[r.quality.timeConf] || '—'}`, '', `距離 ${CONF[r.quality.lengthConf] || '—'}`, 'conf'));
    setupPlayer(r);
    renderStart(r); renderTable(r); renderEdit(r); renderCharts(r); renderSplits(r); renderQuality(r);
  }
  function renderStart(r) {
    els.start.hidden = !r.start;
    els.start.textContent = '';
    if (!r.start) return;
    const s = r.start;
    const row = (k, t, extra) => h('li', {}, h('span', {}, k), ' ', t != null ? h('button', { type: 'button', class: 'btn small ghost', 'data-goto-start': String(t) }, `${fx(t, 3)} 秒`) : '—', extra ? ' ' + extra : '');
    els.start.append(h('div', { class: 'card-head' }, h('h2', {}, '起跑'), h('span', { class: 'sub' }, '不是電子計時')),
      h('ul', { class: 'sprint-start-list' },
        row('第一個動作', s.tFirstMove), row('後腳離地', s.tRearOff), row('前腳離地（起跑離地）', s.tFrontOff),
        h('li', {}, `起跑離地時間 ${fx(s.clearanceSec, 3)} 秒；離地時的水平速度 ${fx(s.vAtClear)} m/s；離地時軀幹角（相對水平）${fx(s.trunkAtClear, 0)}°；第一步步長 ${fx(s.firstStepM)} m`)));
    els.start.querySelectorAll('[data-goto-start]').forEach(b => b.addEventListener('click', () => player?.seek(Number(b.dataset.gotoStart))));
  }
  function renderTable(r) {
    els.table.textContent = '';
    els.table.append(h('div', { class: 'card-head' }, h('h2', {}, '每一步'), h('span', { class: 'sub' }, '第 i 步＝第 i 次著地到下一次著地')));
    const why = (k, s) => {
      if (k === 'contact') return !r.show.contactTimes ? '觸地與騰空時間還沒有用真實高幀率影片驗證，暫時不顯示。' : !r.quality.footsOk ? '腳常常看不清楚。' : `有效幀率 ${fx(r.quality.fpsEff, 0)} fps：要 100 fps 以上才給單步的觸地與騰空時間。`;
      if (k === 'freq') return `有效幀率 ${fx(r.quality.fpsEff, 0)} fps：要 50 fps 以上才給單步的步頻。`;
      if (k === 'length') return r.quality.cameraMoving ? '鏡頭有移動，不給步長。' : !r.ground ? '沒有地面標記。' : '標記的位置和距離對不起來。';
      if (k === 'shin') return '著地腳的膝或踝看不清楚。';
      return '';
    };
    const cell = (v, d, k, s, unit = '') => (v != null && Number.isFinite(v) ? h('td', { class: 'mono' }, fx(v, d) + unit) : h('td', {}, h('button', { type: 'button', class: 'sprint-dash', 'data-why': why(k, s), 'aria-label': `為什麼沒有：${why(k, s)}` }, '—')));
    const tb = h('tbody', {});
    const confCls = (c) => (c ? 'sprint-c-' + c : '');
    for (const s of r.steps) {
      tb.append(h('tr', { 'data-step': String(s.index), class: confCls(s.conf.time) },
        h('th', { scope: 'row' }, String(s.index)),
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', 'data-goto': String(s.tTouch) }, fx(s.tTouch, 3))),
        cell(s.contactSec, 3, 'contact', s), cell(s.flightSec, 3, 'contact', s),
        h('td', { class: confCls(s.conf.length) + ' mono' }, s.lengthM != null ? fx(s.lengthM) : '—'),
        cell(s.freq, 2, 'freq', s), s.speed != null ? h('td', { class: 'mono' }, fx(s.speed)) : cell(null, 0, s.lengthM == null ? 'length' : 'freq', s),
        r.show.angles ? cell(s.shinAtTouch, 0, 'shin', s, '°') : null, r.show.angles ? cell(s.trunkAtTouch, 0, 'shin', s, '°') : null,
        h('td', { class: 'sprint-notes' }, s.notes.map(n => NOTE_TEXT[n]).filter(Boolean).join('；'))));
    }
    els.table.append(h('div', { class: 'table-wrap sprint-scroll' }, h('table', { class: 'sprint-table' },
      h('thead', {}, h('tr', {}, ...['步', '著地（秒）', '觸地（秒）', '騰空（秒）', '步長（m）', '步頻', '速度（m/s）', ...(r.show.angles ? ['著地小腿角（參考值）', '著地軀幹角（參考值）'] : []), '備註'].map(t => h('th', { scope: 'col' }, t)))), tb)),
    h('p', { class: 'fine', id: 'sprint-why', role: 'status', hidden: true }),
    h('p', { class: 'fine' }, '底色表示時間的信心（深＝低）。加速過程中，觸地時間通常一步比一步短、步長一步比一步長。步長是腳尖到腳尖；', r.show.lengthNote ? h('span', { id: 'sprint-length-note' }, '步長與速度只用合成資料驗證過，準確度取決於你的標記有沒有放在跑的那條線上。') : ''));
  }
  function renderEdit(r) {
    els.edit.textContent = '';
    const c = r.contacts[st.sel];
    els.edit.append(h('div', { class: 'card-head' }, h('h2', {}, '手動修正'), h('span', { class: 'sub' }, c ? `第 ${st.sel + 1} 次著地（點時間軸的區段可以換）` : '')),
      // 觸地時間不給的時候（上線分級、幀率不夠、腳看不清楚），離地時刻也不顯示、不能調（不然相減就得到被隱藏的觸地時間，審查第 1 項）
      c ? h('p', { class: 'fine', id: 'sprint-edit-times' }, `著地 ${fx(c.tTouch, 3)} 秒${c.tOff != null ? `、離地 ${fx(c.tOff, 3)} 秒` : ''}${c.edited ? '（已修改）' : ''}`) : null,
      h('div', { class: 'sprint-edit-row' },
        h('button', { type: 'button', class: 'btn small', 'data-edit': 'touch-' }, '著地 −1 格'), h('button', { type: 'button', class: 'btn small', 'data-edit': 'touch+' }, '著地 +1 格'),
        c?.tOff != null ? h('button', { type: 'button', class: 'btn small', 'data-edit': 'off-' }, '離地 −1 格') : null, c?.tOff != null ? h('button', { type: 'button', class: 'btn small', 'data-edit': 'off+' }, '離地 +1 格') : null,
        h('button', { type: 'button', class: 'btn small ghost', 'data-edit': 'remove' }, '刪除這次著地'),
        h('button', { type: 'button', class: 'btn small ghost', 'data-edit': 'add' }, '在目前時間新增一次著地')));
  }
  function renderCharts(r) {
    els.charts.textContent = '';
    els.charts.append(h('div', { class: 'card-head' }, h('h2', {}, '圖表'), h('span', { class: 'sub' }, '逐步')));
    const add = (id, title, fn) => { const host = h('div', { class: 'sprint-chart', 'data-chart': id }); els.charts.append(h('h3', { class: 'sprint-chart-title' }, title), host); fn(host); };
    const ss = r.steps;
    if (ss.some(s => s.lengthM != null)) add('length', '步長（m）', (host) => barChart(host, { height: 170, items: ss.map(s => ({ label: String(s.index), value: s.lengthM ?? 0 })), fmt: (v) => v.toFixed(2), unit: 'm' }));
    if (ss.some(s => s.freq != null)) add('freq', '步頻（步／秒）', (host) => barChart(host, { height: 170, items: ss.map(s => ({ label: String(s.index), value: s.freq ?? 0 })), fmt: (v) => v.toFixed(2), color: css('--s1') }));
    if (ss.some(s => s.contactSec != null)) add('contact', '觸地與騰空時間（秒）', (host) => lineChart(host, { height: 170, series: [{ name: '觸地', color: css('--s1'), x: ss.map(s => s.index), y: ss.map(s => s.contactSec ?? NaN) }, { name: '騰空', color: css('--s2'), x: ss.map(s => s.index), y: ss.map(s => s.flightSec ?? NaN) }], xLabel: '步', fmt: (v) => v.toFixed(3), xFmt: (v) => String(Math.round(v)) }));
    if (r.hip.xM && r.hip.v) {
      const xs = [], ys = [];
      for (let i = 0; i < r.hip.t.length; i += Math.max(1, Math.round(r.quality.fpsEff / 30))) if (Number.isFinite(r.hip.xM[i]) && Number.isFinite(r.hip.v[i])) { xs.push(r.hip.xM[i]); ys.push(r.hip.v[i]); }
      add('speed', r.show.lengthNote ? '髖的水平速度對位置（只用合成資料驗證過）' : '髖的水平速度對位置', (host) => lineChart(host, { height: 170, series: [{ name: '速度', color: css('--s2'), x: xs, y: ys }], yLabel: 'm/s', xLabel: '位置（m）', fmt: (v) => v.toFixed(2) }));
    }
    if (!els.charts.querySelector('.sprint-chart')) els.charts.append(h('p', { class: 'fine' }, '這次沒有可以畫的逐步數字。'));
  }
  function renderSplits(r) {
    els.splits.textContent = '';
    els.splits.append(h('div', { class: 'card-head' }, h('h2', {}, '分段時間'), h('span', { class: 'sub' }, '以髖通過標記為準')));
    if (!r.splits.length) { els.splits.append(h('p', { class: 'fine' }, r.quality.cameraMoving ? '鏡頭有移動，不給分段。' : '沒有地面標記，不給分段。')); return; }
    els.splits.append(h('ul', { class: 'sprint-split-list' }, r.splits.map(s => h('li', { 'data-split': String(s.m) }, `${s.m} m：${s.t != null ? fx(s.t) + ' 秒' : '沒有通過'}`))),
      h('p', { class: 'fine', id: 'sprint-splits-note' }, (r.mode === 'start' ? '起點是第一個動作，不等於電子計時。' : '從髖通過第一個標記開始算。') + (r.show.lengthNote ? '分段時間只用合成資料驗證過。' : '')));
  }
  function renderQuality(r) {
    const q = r.quality || {};
    els.quality.textContent = '';
    const kv = h('dl', { class: 'kv' });
    const add = (k, v) => kv.append(h('dt', {}, k), h('dd', {}, v));
    add('有效幀率', Number.isFinite(q.fpsEff) ? `${fx(q.fpsEff, 0)} fps${st.meta.slow > 1 ? `（慢動作 ${st.meta.slow} 倍換算後）` : ''}` : '—');
    add('找到人的影格', Number.isFinite(q.posePct) ? `${fx(q.posePct * 100, 0)}%` : '—');
    add('跑者高度', Number.isFinite(q.H) ? `${fx(q.H, 0)} 像素（腳踝到鼻子）` : '—');
    add('鏡頭', q.camera?.known ? (q.camera.moving ? '有移動' : '固定') : st.meta.demo ? '（模擬資料）' : '量不到');
    add('比例尺', r.ground ? `${r.ground.kind === 'proj3' ? '3 個以上標記（投影變換）' : '2 個標記'}${r.ground.ok ? '' : '：對不起來，不採用'}` : '沒有標記');
    if (r.ground?.ok && Number.isFinite(r.ground.impliedYawDeg)) add('標記隱含的鏡頭偏轉', `約 ${Math.abs(r.ground.impliedYawDeg).toFixed(0)}°${r.ground.needsConfirm ? '（你在標記時確認過）' : ''}`);
    if (r.quality?.heightRatio) add('身高檢查', `用標記換算的腳踝到鼻子 ÷ 身高 ＝ ${fx(r.quality.heightRatio)}`);
    if (Number.isFinite(q.swaps)) add('左右腳標籤對調', `${q.swaps} 格（已依位置重新配對）`);
    els.quality.append(h('div', { class: 'card-head' }, h('h2', {}, '資料品質')), kv);
    for (const p of (q.problems || [])) els.quality.append(h('p', { class: 'notice' + (p.level === 'bad' ? ' bad' : ''), 'data-problem': p.id }, p.text));
    els.quality.append(h('details', { class: 'sprint-limits-mini' }, h('summary', {}, '六個限制'), h('ol', { class: 'sprint-list' }, LIMITS.map(t => h('li', {}, t)))));
  }

  // ---------- 回放 ----------
  function setupPlayer(r) {
    cleanupPlayer(true);
    els.bands.textContent = '';
    if (!st.frames?.length) return;
    const colors = { tick: css('--good') || '#7BE0A8', ground: 'rgba(220,232,238,0.55)', text: css('--text') || '#DCE8EE', panel: 'rgba(8,16,23,0.78)' };
    const G = r.ground?.ok ? r.ground : null;
    player = createPosePlayer(els.playerHost, {
      videoUrl: st.meta.videoUrl, width: st.meta.width, height: st.meta.height, frames: st.frames, slow: st.meta.slow || 1, label: '短跑回放', rates: [0.1, 0.25, 0.5, 1], rate: 0.25,
      draw(g, fi, t, k) {
        if (G) { g.strokeStyle = colors.ground; g.lineWidth = 1.5; g.setLineDash([6, 5]); g.beginPath(); g.moveTo(0, G.groundY(0) * k); g.lineTo(st.meta.width * k, G.groundY(st.meta.width) * k); g.stroke(); g.setLineDash([]); }
        if (!r.ok) return;
        g.font = '600 12px system-ui, sans-serif';
        r.contacts.forEach((c, i) => {
          if (c.tTouch > t + 1e-6) return;
          const x = c.xPx * k, y = (G ? G.groundY(c.xPx) : st.meta.height * 0.8) * k;
          g.strokeStyle = colors.tick; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x, y - 10); g.lineTo(x, y + 10); g.stroke();
          g.fillStyle = colors.tick; g.fillText(String(i + 1), x - 3, y + 24);
          const s = r.steps[i - 1];
          if (s?.lengthM != null) { const p = r.contacts[i - 1]; const mx = (p.xPx * k + x) / 2; const txt = `${s.lengthM.toFixed(2)} m`; const w = g.measureText(txt).width + 8; g.fillStyle = colors.panel; g.fillRect(mx - w / 2, y - 30, w, 17); g.fillStyle = colors.text; g.fillText(txt, mx - w / 2 + 4, y - 17); }
        });
      },
    });
    els.playerSub.textContent = st.meta.videoUrl ? `${st.meta.width}×${st.meta.height}` : '模擬資料（沒有影片）';
    const t0 = st.frames[0].t, t1 = st.frames[st.frames.length - 1].t, pos = (tt) => (tt - t0) / Math.max(1e-6, t1 - t0) * 100;
    els.cursor = h('i', { class: 'sprint-cursor', 'aria-hidden': 'true' });
    els.bands.append(els.cursor);
    // 沒有離地時刻（觸地時間不給）時，區段畫成固定寬度的刻度，不洩漏觸地時間（審查第 1 項）
    if (r.ok) r.contacts.forEach((c, i) => els.bands.append(h('button', { type: 'button', class: 'sprint-band' + (i === st.sel ? ' on' : ''), 'data-contact': String(i), style: { left: pos(c.tTouch).toFixed(3) + '%', width: (c.tOff != null ? Math.max(0.6, pos(c.tOff) - pos(c.tTouch)) : 1).toFixed(3) + '%' }, 'aria-label': `第 ${i + 1} 次著地（${fx(c.tTouch, 3)} 秒）` })));
    unsub = player.onTime((tt) => { if (els.cursor) els.cursor.style.left = pos(tt).toFixed(3) + '%'; });
  }
  function cleanupPlayer(keepUrl = false) {
    if (unsub) { unsub(); unsub = null; }
    if (player) { player.destroy(); player = null; }
    if (!keepUrl && st.meta?.videoUrl) { URL.revokeObjectURL(st.meta.videoUrl); st.meta.videoUrl = null; }
  }

  const state = {
    get res() { return st.res; },
    get busy() { return st.busy; },
    get hasPlayer() { return !!player; },
    get player() { return player ? { time: player.time, frameIndex: player.frameIndex } : null; },
    loadFrames,
  };
  return {
    state, renderHome, startFromFile, startDemo,
    onLeave() { if (abort) { abort.abort(); abort = null; } st.busy = false; cleanupPlayer(); },
    resetEngine() { resetPoseEngine(); },
  };
}
