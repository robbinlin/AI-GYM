// 划船機的介面入口（docs/rowing/SPEC.md 第 2 節；平台介面見 docs/PLATFORM.md 5.1、13.3）。
// 首頁設定與紀錄、分析流程（共用 pose-pass）、結果頁（摘要、回放＋入水／結束標記、角度表、逐槳圖表、逐槳表與手動刪槳、資料品質）。
// 上線分級（RELEASE_TIER）是「只給數字」：順序圖與觀察卡片只有測試入口（loadFrames 的 tier: 'full'）會畫，使用者看不到。
import { h, svg } from './shared/dom.js';
import { runPosePass, resetPoseEngine } from './shared/pose-pass.js';
import { createPosePlayer } from './shared/pose-player.js';
import { createStore } from './shared/progress-store.js';
import { saveFile } from './shared/share.js';
import { lineChart } from './charts.js';
import { summarizeCamera } from '../core/camera.js';
import { SIDE_INDEX } from '../core/pose-metrics.js';
import { analyzeRowing, toggleStroke, strokesCsv, summaryText, historyRecord, RELEASE_TIER } from '../sports/rowing/session.js';
import { demoRowing } from '../sports/rowing/synth.js';
import { REF_NOTE } from '../sports/rowing/diagnose.js';

const MAX_SEC = 180;
const CONF = { high: '高', medium: '中', low: '低' };
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fx = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '—');
const sg = (v, d = 0) => { if (!Number.isFinite(v)) return '—'; const r = Number(v.toFixed(d)); return r === 0 ? (0).toFixed(d) : (r > 0 ? '+' : '') + fx(r, d); };
const ms = (o, d = 0) => (o && Number.isFinite(o.mean) ? `${sg(o.mean, d)}° ± ${fx(o.sd, d)}` : '—');
const REF = {   // 介面上的參考範圍（暫定）：和 diagnose.js 的 THRESHOLDS 一致
  catchShin: '−15° 到 +10°', catchTrunk: '+10° 到 +40°', finishTrunk: '−30° 到 −5°', finishKnee: '≥ 160°', catchKnee: '—', catchHip: '—', finishElbow: '—',
};

export function createSport(ctx) {
  // manifest 是 planned 時（上線分級：沒有合用的真實影片，見 docs/rowing/TEST_REPORT.md），平台不會載入這個模組；
  // 只有 e2e 用 page.route 把 manifest 改成 beta 時才會走到下面的完整流程。planned 時維持樁檔的行為與文字。
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('划船機還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() {} };
  }
  const store = createStore({ prefix: 'motionlab.rowing.history.', summarize: (r) => ({ count: r.summary?.count, spm: r.summary?.spmMean, ratio: r.summary?.ratioMean, len: r.summary?.lengthCmMean ?? r.summary?.lengthMean, conf: r.conf, demo: !!r.settings?.demo }) });
  const SETTINGS_KEY = ctx.storageKey('settings');
  let form = null, abort = null, player = null, unsub = null;
  const st = { res: null, frames: null, opts: null, meta: null, saved: null, busy: false, jumpKind: 'catch', cursor: -1 };

  // ---------- 結果頁 ----------
  const els = {};
  const view = h('section', { id: 'view-rowing-result', class: 'view', 'aria-labelledby': 'rowing-title' },
    h('header', { class: 'rowing-head' }, h('h1', { id: 'rowing-title', tabindex: '-1' }, '划船機分析'), els.badge = h('span', { class: 'rowing-badge', hidden: true }, '模擬資料')),
    els.notices = h('div', { id: 'rowing-notices', class: 'rowing-notices' }),
    els.tiles = h('div', { class: 'tiles', id: 'rowing-tiles' }),
    els.playerCard = h('div', { class: 'card', id: 'rowing-player-card' },
      h('div', { class: 'card-head' }, h('h2', {}, '回放'), els.playerSub = h('span', { class: 'sub' })),
      els.playerHost = h('div', { id: 'rowing-player' }),
      els.marks = h('div', { class: 'rowing-marks', id: 'rowing-marks', role: 'group', 'aria-label': '時間軸上的入水點與結束點' }),
      h('div', { class: 'rowing-jump' },
        els.seg = h('div', { class: 'seg', role: 'group', 'aria-label': '逐槳跳到' },
          h('button', { type: 'button', class: 'btn small on', 'data-jump-kind': 'catch', 'aria-pressed': 'true' }, '只看入水點'),
          h('button', { type: 'button', class: 'btn small', 'data-jump-kind': 'finish', 'aria-pressed': 'false' }, '只看結束點')),
        h('div', { class: 'seg' },
          h('button', { type: 'button', class: 'btn small', id: 'rowing-prev' }, '◀ 上一槳'),
          h('button', { type: 'button', class: 'btn small', id: 'rowing-next' }, '下一槳 ▶')),
        els.jumpInfo = h('span', { class: 'sub rowing-jump-info', 'aria-live': 'polite' })),
      h('p', { class: 'fine' }, '▲ 入水點（catch，最前面、準備拉的位置）　▼ 結束點（finish，拉到最後）。疊圖：小腿線、軀幹線和鉛直線的夾角。')),
    els.angles = h('div', { class: 'card', id: 'rowing-angles' }),
    els.charts = h('div', { class: 'card', id: 'rowing-charts' }),
    els.seq = h('div', { class: 'card', id: 'rowing-seq', hidden: true }),
    els.obs = h('div', { class: 'card', id: 'rowing-obs', hidden: true }),
    els.table = h('div', { class: 'card', id: 'rowing-strokes' }),
    els.quality = h('div', { class: 'card', id: 'rowing-quality' }),
    h('div', { class: 'card' },
      h('div', { class: 'actions rowing-actions' },
        els.btnSave = h('button', { type: 'button', class: 'btn primary', id: 'rowing-save' }, '存到紀錄'),
        h('button', { type: 'button', class: 'btn', id: 'rowing-csv' }, '下載 CSV（每槳一列）'),
        h('button', { type: 'button', class: 'btn', id: 'rowing-copy' }, '複製摘要')),
      els.actMsg = h('p', { class: 'fine', id: 'rowing-act-msg', role: 'status' }),
      els.text = h('textarea', { id: 'rowing-text', rows: 6, readonly: true, hidden: true, 'aria-label': '摘要文字' })));
  ctx.registerView('rowing-result', view);

  els.seg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-jump-kind]'); if (!b) return;
    st.jumpKind = b.dataset.jumpKind;
    for (const x of els.seg.querySelectorAll('[data-jump-kind]')) { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    jump(0);
  });
  view.querySelector('#rowing-prev').addEventListener('click', () => jump(-1));
  view.querySelector('#rowing-next').addEventListener('click', () => jump(1));
  els.marks.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mark]'); if (!b || !st.res) return;
    const ss = st.res.strokes.filter(x => !x.excluded);
    const s = ss.find(x => x.index === Number(b.dataset.stroke));
    if (!s) return;
    st.cursor = ss.indexOf(s);
    seekTo(b.dataset.mark === 'catch' ? s.tCatch : s.tFinish);
  });
  view.querySelector('#rowing-save').addEventListener('click', saveRecord);
  view.querySelector('#rowing-csv').addEventListener('click', async () => {
    if (!st.res?.ok) return;
    const text = strokesCsv(st.res);
    const r = await saveFile(ctx.getDownloads, `rowing-${stamp()}.csv`, text, 'text/csv', (msg) => showText(msg, text));
    if (r === 'saved' || r === 'downloaded') els.actMsg.textContent = '已下載 CSV。';
    else if (r === 'declined') els.actMsg.textContent = '沒有存檔。';
  });
  view.querySelector('#rowing-copy').addEventListener('click', async () => {
    if (!st.res) return;
    const text = summaryText(st.res, { demo: st.meta?.demo });
    try { await navigator.clipboard.writeText(text); els.actMsg.textContent = '已複製摘要。'; } catch { showText('瀏覽器不讓直接複製，請自己選取下面的文字。', text); }
  });
  els.table.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]'); if (!b || !st.frames) return;
    const { res, opts } = toggleStroke(st.frames, st.opts, Number(b.dataset.del));
    if (res.ok) { st.opts = opts; st.saved = null; st.res = res; renderResult(false); }
    else els.actMsg.textContent = `不能再刪：${res.refused.text}`;
  });
  function showText(msg, text) { els.actMsg.textContent = msg; els.text.hidden = false; els.text.value = text; els.text.focus(); els.text.select(); }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

  function seekTo(t) { if (player) player.seek(t); }
  function jump(d) {
    const ss = st.res?.strokes?.filter(s => !s.excluded) || [];
    if (!ss.length || !player) return;
    let i = st.cursor;
    if (d === 0) i = Math.max(0, i);
    else if (i < 0) i = d > 0 ? 0 : ss.length - 1;
    else i = Math.max(0, Math.min(ss.length - 1, i + d));
    st.cursor = i;
    const s = ss[i], tt = st.jumpKind === 'catch' ? s.tCatch : s.tFinish;
    seekTo(tt);
    els.jumpInfo.textContent = `第 ${s.index} 槳的${st.jumpKind === 'catch' ? '入水點' : '結束點'}（${fx(tt, 2)} 秒）`;
  }

  // ---------- 首頁 ----------
  function loadSettings() { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; } }
  function saveSettings() { if (!form) return; try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(Object.fromEntries(new FormData(form).entries()))); } catch { /* 無法保存 */ } }
  function settings() {
    const s = form ? Object.fromEntries(new FormData(form).entries()) : loadSettings();
    const cm = Number(s.height), spm = Number(s.screenSpm);
    return { slow: Number(s.slow) || 1, model: ['lite', 'full', 'heavy'].includes(s.model) ? s.model : 'full', heightM: cm >= 100 && cm <= 230 ? cm / 100 : null, screenSpm: spm >= 10 && spm <= 60 ? spm : null };
  }
  function renderHome(host) {
    host.textContent = '';
    const saved = loadSettings();
    const opt = (v, label, cur) => h('option', { value: v, selected: String(cur) === v ? true : null }, label);
    form = h('form', { id: 'rowing-settings', class: 'card rowing-settings', autocomplete: 'off' },
      h('h2', {}, '這段影片的設定'),
      h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', {}, '影片速度'),
          h('select', { name: 'slow' }, opt('1', '正常速度', saved.slow ?? '1'), opt('2', '慢動作 2 倍', saved.slow), opt('4', '慢動作 4 倍', saved.slow), opt('8', '慢動作 8 倍', saved.slow)),
          h('small', {}, '用手機慢動作模式拍的請選對倍率，槳頻與時間都靠它換算。')),
        h('label', { class: 'field' }, h('span', {}, '姿勢模型'),
          h('select', { name: 'model' }, opt('lite', '快速', saved.model ?? 'full'), opt('full', '標準', saved.model ?? 'full'), opt('heavy', '精準', saved.model ?? 'full'))),
        h('label', { class: 'field' }, h('span', {}, '身高（公分，可不填）'),
          h('input', { name: 'height', type: 'number', inputmode: 'decimal', min: '100', max: '230', step: '1', placeholder: '例如 175', value: saved.height || null }),
          h('small', {}, '填了才會把行程換成公分（估計值）。')),
        h('label', { class: 'field' }, h('span', {}, '划船機螢幕上的槳頻（選填）'),
          h('input', { name: 'screenSpm', type: 'number', inputmode: 'decimal', min: '10', max: '60', step: '1', placeholder: '例如 24', value: saved.screenSpm || null }),
          h('small', {}, '拿來和量到的平均槳頻比對；差很多通常是影片速度選錯。'))));
    form.addEventListener('change', saveSettings);
    form.addEventListener('submit', (e) => e.preventDefault());
    const pm = ctx.poseModel();
    host.append(
      h('div', { class: 'notice info rowing-beta', id: 'rowing-beta' }, h('b', {}, '測試版：只給數字'),
        '槳數、槳頻、拉回比、行程與一致性用合成資料驗證過；還沒有用足夠的真實影片驗證角度與動作順序，所以角度標「參考值」，也不給技術判讀。'),
      pm.known && !pm.ready ? h('p', { class: 'notice bad', id: 'rowing-nomodel' }, '這個頁面沒有內建姿勢模型，划船機分析需要它。請先在下方「姿勢模型」卡片載入模型檔，再選影片；示範不需要模型。') : null,
      form,
      h('details', { class: 'card guide rowing-guide', id: 'rowing-guide' },
        h('summary', {}, h('h2', {}, '怎麼拍，結果才準')),
        h('ol', { class: 'rowing-tips' },
          h('li', {}, h('b', {}, '正側面：'), '鏡頭垂直於划船機的滑軌，對準滑軌中段。斜拍或正面拍時只給槳頻與拉回比。'),
          h('li', {}, h('b', {}, '高度：'), '鏡頭約在座椅到髖的高度（離地 40–70 公分）。'),
          h('li', {}, h('b', {}, '距離：'), '2.5–4 公尺，橫拍；整台機器和人在最前、最後位置的全身都在畫面裡，頭頂留一點空間。'),
          h('li', {}, h('b', {}, '固定：'), '用腳架或靠穩，不要手持、不要跟拍。'),
          h('li', {}, h('b', {}, '畫面裡只有一個人在動。')),
          h('li', {}, h('b', {}, '至少連續划 10 槳'), '，前幾槳起步不算也沒關係。'),
          h('li', {}, h('b', {}, '幀率：'), '30 fps 就夠；低於 20 fps 不做動作順序分析。'),
          h('li', {}, h('b', {}, '腳踝不要被腳踏板完全擋住'), '（擋住時小腿角不給）。')),
        h('p', { class: 'fine' }, '不做：功率、配速、距離、阻力（這些只有划船機的螢幕量得到）；水上划船；兩個人同時划。')),
      historyCard());
  }
  function historyCard() {
    const card = h('section', { class: 'card', id: 'rowing-history' }, h('div', { class: 'card-head' }, h('h2', {}, '最近的紀錄'), h('span', { class: 'sub' }, '只存在這台裝置')));
    const list = store.list();
    if (!list.length) card.append(h('p', { class: 'fine' }, '還沒有紀錄。分析完按「存到紀錄」，摘要會存在這台裝置上（不存影片）。'));
    else {
      const ul = h('ul', { class: 'rowing-hist' });
      for (const r of list.slice(0, 20)) {
        const d = new Date(r.at);
        ul.append(h('li', { 'data-id': r.id },
          h('span', { class: 'rowing-hist-date' }, `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`),
          h('span', {}, `${r.count ?? '—'} 槳｜${fx(r.spm)} 次／分｜1 : ${fx(r.ratio, 2)}${r.demo ? '｜模擬資料' : ''}`),
          h('button', { type: 'button', class: 'btn small ghost', 'data-hist-del': r.id, 'aria-label': '刪除這筆紀錄' }, '刪除')));
      }
      card.append(ul);
      ul.addEventListener('click', (e) => { const b = e.target.closest('[data-hist-del]'); if (!b) return; store.remove(b.dataset.histDel); card.replaceWith(historyCard()); });
    }
    if (!store.persistent) card.append(h('p', { class: 'fine' }, '這個瀏覽器不讓網頁存資料：紀錄只會留到關閉頁面。'));
    return card;
  }
  function saveRecord() {
    if (!st.res?.ok) return;
    const rec = { ...historyRecord(st.res, { ...settings(), demo: !!st.meta?.demo }), ...(st.saved ? { id: st.saved } : {}) };
    const r = store.save(rec);
    if (r.ok) { st.saved = r.id; els.actMsg.textContent = r.created ? '已存到紀錄（只存摘要，不存影片）。' : '已更新這筆紀錄。'; }
    else els.actMsg.textContent = { quota: '裝置的儲存空間不夠，沒有存起來。', limit: '紀錄已經到上限（200 筆），請先刪掉幾筆舊的。', readonly: '這是新版程式存的紀錄，這一版只能讀。', blocked: '這個瀏覽器不讓網頁存資料。' }[r.reason] || '沒有存起來。';
  }

  // ---------- 分析流程 ----------
  async function videoDuration(file) {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve) => {
        const v = document.createElement('video');
        v.preload = 'metadata'; v.muted = true;
        let done = false;
        const fin = (d) => { if (done) return; done = true; v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ } resolve(d); };
        v.onloadedmetadata = () => fin(v.duration);
        v.onerror = () => fin(NaN);
        setTimeout(() => fin(NaN), 8000);
        v.src = url;
      });
    } finally { URL.revokeObjectURL(url); }
  }
  async function startFromFile(file) {
    const pm = ctx.poseModel();
    if (pm.known && !pm.ready) { ctx.show('home'); ctx.homeError('划船機分析需要姿勢模型：請先在「姿勢模型」卡片載入模型檔，再選影片。'); return; }
    const s = settings();
    const dur = await videoDuration(file);
    let end = null;
    if (Number.isFinite(dur) && dur / s.slow > MAX_SEC) {
      if (!window.confirm(`影片長約 ${Math.round(dur / s.slow / 60)} 分鐘。只分析前 3 分鐘？`)) { ctx.show('home'); return; }
      end = MAX_SEC * s.slow;
    }
    abort = new AbortController();
    st.busy = true;
    ctx.show('work'); ctx.setStatus('準備分析…'); ctx.setProgress(0);
    const t0 = performance.now();
    let pass;
    try {
      pass = await runPosePass(file, {
        model: s.model, slow: s.slow, fpsCap: 60, end, signal: abort.signal,
        onStatus: (t) => ctx.setStatus(t),
        onProgress: (p) => { ctx.setProgress(p); const el = (performance.now() - t0) / 1000; if (p > 0.05) ctx.setStatus(`逐格分析姿勢… 約剩 ${ctx.fmtEta(el / p * (1 - p))}`); },
      });
    } catch (e) {
      st.busy = false;
      if (e?.name === 'AbortError') return;
      console.error(e); ctx.show('home'); ctx.homeError(e?.message || '影片讀取失敗。'); return;
    }
    st.busy = false;
    if (pass.poseUnavailable) { URL.revokeObjectURL(pass.url); ctx.show('home'); ctx.homeError(pass.poseUnavailable === 'missing' ? '沒有姿勢模型，無法分析划船動作。請先在「姿勢模型」卡片載入模型檔。' : '姿勢模型啟動失敗，請重新整理頁面再試一次。'); return; }
    const cam = pass.cam ? summarizeCamera(pass.cam) : null;
    load(pass.frames, { width: pass.width, height: pass.height, videoUrl: pass.url, slow: pass.slow, demo: false, fpsNative: pass.fpsNative, fpsMeasured: pass.fpsMeasured, truncated: end != null }, { heightM: s.heightM, screenSpm: s.screenSpm, cam });
  }
  function startDemo() {
    const d = demoRowing();
    const s = settings();
    load(d.frames, { width: d.width, height: d.height, videoUrl: null, slow: 1, demo: true }, { heightM: s.heightM ?? 1.78, screenSpm: null });
  }
  /** 測試入口：直接把影格餵給結果頁（e2e 用）。meta：{ width, height, tier, demo, heightM, screenSpm } */
  function loadFrames(frames, meta = {}) {
    load(frames, { width: meta.width ?? 960, height: meta.height ?? 540, videoUrl: null, slow: 1, demo: meta.demo ?? true }, { heightM: meta.heightM ?? null, screenSpm: meta.screenSpm ?? null, tier: meta.tier });
    return { ok: st.res.ok, count: st.res.summary?.count ?? 0, spm: st.res.summary?.spmMean ?? null, tier: st.res.tier };
  }
  function load(frames, meta, opts) {
    cleanupPlayer();
    st.frames = frames; st.meta = meta; st.opts = { ...opts, excluded: [] }; st.saved = null; st.cursor = -1;
    st.res = analyzeRowing(frames, st.opts);
    renderResult(true);
    ctx.show('rowing-result');
    view.querySelector('#rowing-title').focus({ preventScroll: true });
  }

  // ---------- 畫結果 ----------
  function tile(k, v, unit, n, extra = {}) { return h('div', { class: 'tile' + (extra.accent ? ' accent' : ''), 'data-tile': extra.id || null }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, unit ? h('small', {}, unit) : null), n ? h('div', { class: 'n' }, n) : null); }
  function renderResult(first) {
    const r = st.res, full = r.tier === 'full';
    els.badge.hidden = !st.meta.demo;
    els.notices.textContent = ''; els.text.hidden = true; if (first) els.actMsg.textContent = '';
    if (st.meta.demo) els.notices.append(h('p', { class: 'notice info' }, h('b', {}, '模擬資料'), '這是程式產生的划船骨架（20 槳、後段略為疲勞），不是真實影片；示範的身高用 178 公分。'));
    if (!full) els.notices.append(h('p', { class: 'notice info', id: 'rowing-tier-note' }, h('b', {}, '只給數字（測試版）'), '角度是參考值，誤差可能超過 8°；動作順序與技術判讀要等真實影片驗證過才會顯示。'));
    if (r.edited) els.notices.append(h('p', { class: 'notice', id: 'rowing-edited' }, h('b', {}, '已手動修改'), `你刪掉了 ${r.quality.excludedCount} 槳；所有統計都已重算。`));
    if (!r.ok) {
      els.notices.append(h('p', { class: 'notice bad', id: 'rowing-refused' }, h('b', {}, '沒辦法分析'), r.refused.text));
      for (const e of [els.tiles, els.angles, els.charts, els.seq, els.obs, els.table]) e.hidden = true;
      renderQuality(r);
      els.btnSave.disabled = true;
      setupPlayer(r);
      els.playerCard.hidden = !st.meta.videoUrl;
      return;
    }
    for (const e of [els.tiles, els.playerCard, els.angles, els.charts, els.table]) e.hidden = false;
    els.btnSave.disabled = false;
    for (const w of r.diag.warnings) els.notices.append(h('p', { class: 'notice', 'data-warn': w.id }, h('b', {}, w.title), w.text));
    const s = r.summary;
    els.tiles.textContent = '';
    els.tiles.append(
      tile('槳數', String(s.count), '槳', s.countAll !== s.count ? `另有 ${s.countAll - s.count} 槳槳頻不合理，沒算進統計` : null, { id: 'count' }),
      tile('平均槳頻', fx(s.spmMean), '次／分', Number.isFinite(s.spmCv) ? `變異係數 ${fx(s.spmCv)}%` : null, { id: 'spm', accent: true }),
      tile('拉回比（拉槳 : 回槳）', Number.isFinite(s.ratioMean) ? `1 : ${fx(s.ratioMean, 2)}` : '—', '', Number.isFinite(s.ratioMean) ? `拉槳 ${fx(s.driveMean, 2)} 秒、回槳 ${fx(s.recoveryMean, 2)} 秒` : '這次量不準，不給', { id: 'ratio' }),
      tile('平均行程', Number.isFinite(s.lengthCmMean) ? fx(s.lengthCmMean, 0) : fx(s.lengthMean, 2), Number.isFinite(s.lengthCmMean) ? '公分' : Number.isFinite(s.lengthMean) ? '倍腿長' : '', Number.isFinite(s.lengthCmMean) ? `估計值（用身高換算）；${fx(s.lengthMean, 2)} 倍腿長` : Number.isFinite(s.lengthMean) ? '把手的水平行程 ÷ 腿長；填身高可換成公分' : '這次不給', { id: 'length' }),
      tile('信心', CONF[r.quality.conf], '', r.quality.conf === 'high' ? '關節清楚、角度正' : '見下方「資料品質」', { id: 'conf' }));
    setupPlayer(r);
    renderAngles(r);
    renderCharts(r);
    renderTable(r);
    els.seq.hidden = !full || !r.quality.seqAllowed;
    els.obs.hidden = !full;
    if (full) { renderSeq(r); renderObs(r); }
    renderQuality(r);
  }
  function renderAngles(r) {
    const s = r.summary;
    els.angles.textContent = '';
    els.angles.append(h('div', { class: 'card-head' }, h('h2', {}, '角度'), h('span', { class: 'sub' }, '參考值')));
    if (!r.quality.anglesAllowed) { els.angles.append(h('p', { class: 'fine' }, '拍攝角度偏離正側面太多，這次不給角度。')); return; }
    const row = (when, name, o, ref) => h('tr', {}, h('td', {}, when), h('th', { scope: 'row' }, name), h('td', { class: 'mono' }, ms(o)), h('td', { class: 'rowing-ref' }, ref));
    els.angles.append(h('div', { class: 'table-wrap' }, h('table', { class: 'rowing-angle-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '時刻'), h('th', { scope: 'col' }, '角度'), h('th', { scope: 'col' }, '平均 ± 標準差'), h('th', { scope: 'col' }, '參考範圍（暫定）'))),
      h('tbody', {},
        row('入水點', '小腿角（膝在踝前方為正）', s.catchShin, REF.catchShin),
        row('入水點', '軀幹角（往前傾為正）', s.catchTrunk, REF.catchTrunk),
        row('入水點', '膝角', s.catchKnee, REF.catchKnee),
        row('入水點', '髖角', s.catchHip, REF.catchHip),
        row('結束點', '軀幹角（往後仰為負）', s.finishTrunk, REF.finishTrunk),
        row('結束點', '膝角', s.finishKnee, REF.finishKnee),
        row('結束點', '肘角', s.finishElbow, REF.finishElbow)))),
    h('p', { class: 'fine' }, `參考範圍是${REF_NOTE}。角度是從 2D 畫面量的參考值，還沒有和人工量測比對過，誤差可能超過 8°。${r.view.level === 'ok' ? '拍攝角度略偏，可能有幾度偏差。' : ''}`));
  }
  function renderCharts(r) {
    els.charts.textContent = '';
    els.charts.append(h('div', { class: 'card-head' }, h('h2', {}, '逐槳變化'), h('span', { class: 'sub' }, '橫軸：第幾槳')));
    const ss = r.strokes.filter(s => !s.excluded && s.conf !== 'low');
    const x = ss.map(s => s.index);
    const cm = Number.isFinite(ss[0]?.lengthCm);
    const add = (id, title, series, yLabel, fmt) => {
      if (!series.some(se => se.y.some(Number.isFinite))) return;
      const host = h('div', { class: 'rowing-chart', 'data-chart': id });
      els.charts.append(h('h3', { class: 'rowing-chart-title' }, title), host);
      lineChart(host, { height: 170, series, yLabel, xLabel: '槳', fmt: fmt || ((v) => v.toFixed(1)), xFmt: (v) => String(Math.round(v)) });
    };
    add('spm', '槳頻', [{ name: '槳頻', color: css('--s1'), x, y: ss.map(s => s.spm) }], '次／分');
    add('time', '拉槳與回槳時間', [{ name: '拉槳', color: css('--s1'), x, y: ss.map(s => s.driveSec) }, { name: '回槳', color: css('--s2'), x, y: ss.map(s => s.recoverySec) }], '秒', (v) => v.toFixed(2));
    add('length', '行程', [{ name: '行程', color: css('--s2'), x, y: ss.map(s => (cm ? s.lengthCm : s.length)) }], cm ? '公分' : '倍腿長', (v) => v.toFixed(cm ? 0 : 2));
    if (r.quality.anglesAllowed) add('trunk', '入水與結束的軀幹角（參考值）', [{ name: '入水', color: css('--s1'), x, y: ss.map(s => s.catch.trunk) }, { name: '結束', color: css('--s3'), x, y: ss.map(s => s.finish.trunk) }], '°');
    const d = r.summary.drift;
    els.charts.append(h('p', { class: 'fine' }, d ? `後段（最後三分之一）比前段：槳頻 ${sg(d.spm, 1)}、行程 ${sg(d.lengthPct, 1)}%${Number.isFinite(d.finishTrunk) ? `、結束點軀幹角 ${sg(d.finishTrunk, 1)}°` : ''}。` : '至少 9 槳才算前後段的漂移。'));
  }
  function renderTable(r) {
    els.table.textContent = '';
    els.table.append(h('div', { class: 'card-head' }, h('h2', {}, '每一槳'), h('span', { class: 'sub' }, '上機、調腳帶的動作被算進去時，可以刪掉那一槳')));
    const tb = h('tbody', {});
    for (const s of r.strokes) {
      tb.append(h('tr', { class: s.excluded ? 'rowing-excluded' : null, 'data-row': String(s.index) },
        h('th', { scope: 'row' }, String(s.index)),
        h('td', { class: 'mono' }, fx(s.tCatch, 2)),
        h('td', { class: 'mono' }, fx(s.spm)),
        h('td', { class: 'mono' }, Number.isFinite(s.ratio) ? `1 : ${fx(s.ratio, 2)}` : '—'),
        h('td', { class: 'mono' }, Number.isFinite(s.lengthCm) ? fx(s.lengthCm, 0) + ' cm' : fx(s.length, 2)),
        h('td', { class: 'mono' }, r.quality.anglesAllowed ? sg(s.catch.trunk) : '—'),
        h('td', { class: 'mono' }, r.quality.anglesAllowed ? sg(s.finish.trunk) : '—'),
        h('td', {}, s.excluded ? '已刪除' : CONF[s.conf] + (s.flags.includes('spm_range') ? '（槳頻不合理）' : '')),
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', 'data-del': String(s.index), 'aria-label': s.excluded ? `復原第 ${s.index} 槳` : `刪除第 ${s.index} 槳` }, s.excluded ? '復原' : '刪除'))));
    }
    els.table.append(h('div', { class: 'table-wrap rowing-scroll' }, h('table', { class: 'rowing-stroke-table' },
      h('thead', {}, h('tr', {}, ...['槳', '入水點（秒）', '槳頻', '拉回比', '行程', '入水軀幹（參考值）', '結束軀幹（參考值）', '信心', ''].map(t => h('th', { scope: 'col' }, t)))), tb)));
  }
  function renderSeq(r) {
    els.seq.textContent = '';
    els.seq.append(h('div', { class: 'card-head' }, h('h2', {}, '動作順序（測試入口，未驗證）'), h('span', { class: 'sub' }, '平均')));
    const ss = r.strokes.filter(s => !s.excluded && s.seq);
    const avg = (get) => { const v = ss.map(get).filter(a => a && a.every(Number.isFinite)); return v.length ? [v.reduce((a, b) => a + b[0], 0) / v.length, v.reduce((a, b) => a + b[1], 0) / v.length] : null; };
    const chart = (title, rows) => {
      const W = 320, rowH = 26, H = rows.length * rowH + 26;
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rowing-seq-svg', role: 'img', 'aria-label': title });
      const x0 = 46, x1 = W - 8, sx = (u) => x0 + (x1 - x0) * Math.max(0, Math.min(1, u));
      for (const u of [0, 0.25, 0.5, 0.75, 1]) { g.append(svg('line', { x1: sx(u), x2: sx(u), y1: 4, y2: H - 18, class: 'rowing-grid' })); g.append(svg('text', { x: sx(u), y: H - 4, 'text-anchor': 'middle', class: 'rowing-tick' }, `${u * 100}%`)); }
      rows.forEach(([name, win, color], i) => {
        const y = 8 + i * rowH;
        g.append(svg('text', { x: 4, y: y + 13, class: 'rowing-tick' }, name));
        if (win) g.append(svg('rect', { x: sx(win[0]), y, width: Math.max(2, sx(win[1]) - sx(win[0])), height: rowH - 10, rx: 4, fill: color, 'data-seq': name }));
        else g.append(svg('text', { x: sx(0.02), y: y + 13, class: 'rowing-tick' }, '不評'));
      });
      return h('figure', { class: 'rowing-seq-fig' }, h('figcaption', {}, title), g);
    };
    els.seq.append(
      chart('拉槳（腿 → 背 → 手）', [['腿', avg(s => s.seq.legs), css('--s1')], ['背', avg(s => s.seq.back), css('--s2')], ['手', avg(s => s.seq.arms), css('--s3')]]),
      chart('回槳（手 → 背 → 腿）', [['手', avg(s => s.rec.arms), css('--s3')], ['背', avg(s => s.rec.back), css('--s2')], ['腿', avg(s => s.rec.legs), css('--s1')]]),
      h('p', { class: 'fine' }, '每條橫條是該部位「做了 10% 到 90%」的區間，橫軸是拉槳（或回槳）時間的比例；理想是由左到右依序錯開。'));
  }
  function renderObs(r) {
    els.obs.textContent = '';
    els.obs.append(h('div', { class: 'card-head' }, h('h2', {}, '觀察（測試入口，未驗證）'), h('span', { class: 'sub' }, '暫定門檻')));
    const item = (it, cls) => h('div', { class: `issue ${cls}`, 'data-obs': it.id }, h('h3', {}, it.title, it.reps?.length ? h('span', { class: 'reps' }, `第 ${it.reps.join('、')} 槳`) : null),
      h('dl', {}, h('dt', {}, '數字'), h('dd', {}, it.data), h('dt', {}, '為什麼'), h('dd', {}, it.why), h('dt', {}, '怎麼練'), h('dd', {}, it.fix, it.drills?.length ? h('ul', {}, it.drills.map(d => h('li', {}, d))) : null)));
    const { main, notes, good } = r.diag;
    if (main.length) { els.obs.append(h('p', { class: 'group-label' }, '主要觀察')); for (const it of main) els.obs.append(item(it, 'high')); }
    if (notes.length) { els.obs.append(h('p', { class: 'group-label' }, '次要觀察')); for (const it of notes) els.obs.append(item(it, 'mid')); }
    if (good.length) els.obs.append(h('p', { class: 'group-label' }, '做得好的地方'), h('ul', { class: 'good-list' }, good.map(g => h('li', { 'data-good': g.id }, h('span', {}, h('b', {}, g.title), '：', g.text)))));
    if (!main.length && !notes.length && !good.length) els.obs.append(h('p', { class: 'fine' }, '槳數不夠（至少 5 槳）或拍攝條件不足，這次沒有觀察。'));
  }
  function renderQuality(r) {
    const q = r.quality || {};
    els.quality.textContent = '';
    const kv = h('dl', { class: 'kv' });
    const add = (k, v) => kv.append(h('dt', {}, k), h('dd', {}, v));
    add('有效幀率', Number.isFinite(q.fps) ? `${fx(q.fps, 0)} fps${st.meta.slow > 1 ? `（慢動作 ${st.meta.slow} 倍換算後）` : ''}${st.meta.fpsMeasured === false ? '（量不到檔案的幀率，假設 30）' : ''}` : '—');
    add('找到人的影格', Number.isFinite(q.posePct) ? `${fx(q.posePct * 100, 0)}%` : '—');
    add('拍攝角度', r.view ? `${{ good: '正側面', ok: '略偏', poor: '偏離太多' }[r.view.level]}（估計偏離 ${fx(r.view.yawDeg, 0)}°）` : '—');
    add('拉槳方向', r.dir ? (r.dir > 0 ? '往畫面右邊拉' : '往畫面左邊拉') : '—');
    add('鏡頭', q.camera?.known ? (q.camera.moving ? `有移動（約 ${fx(q.camera.rangePx, 0)} 像素）` : '固定') : st.meta.demo ? '（模擬資料）' : '量不到');
    if (r.series) add('原點／切槳依據', `${{ ankle: '腳踝', ankle_fixed: '腳踝（固定位置）', knee: '膝' }[r.series.origin]}／${r.series.handle === 'wrist' ? '手腕（把手）' : '座椅'}`);
    if (q.strokesDropped) add('沒列出的槳', `${q.strokesDropped} 槳（畫面裡有超過 20% 的影格找不到人）`);
    if (st.meta.truncated) add('分析範圍', '只分析前 3 分鐘');
    els.quality.append(h('div', { class: 'card-head' }, h('h2', {}, '資料品質')), kv);
    for (const p of (q.problems || [])) els.quality.append(h('p', { class: 'notice', 'data-problem': p.id }, p.text));
    els.quality.append(h('p', { class: 'fine' }, '限制：功率、配速、距離量不到；把手位置用手腕代替；角度從 2D 畫面量，鏡頭沒有正對側面時會偏。'));
  }

  // ---------- 回放 ----------
  function setupPlayer(r) {
    cleanupPlayer(true);
    els.marks.textContent = '';
    if (!st.frames?.length) return;
    const side = r.view ? SIDE_INDEX[r.view.side] : SIDE_INDEX.L;
    const fwd = -(r.dir || 1);
    const angOk = r.ok && r.quality.anglesAllowed;
    const colors = { line: css('--cyan') || '#5FE3F0', ref: 'rgba(220,232,238,0.45)', text: css('--text') || '#DCE8EE', panel: 'rgba(8,16,23,0.78)' };
    player = createPosePlayer(els.playerHost, {
      videoUrl: st.meta.videoUrl, width: st.meta.width, height: st.meta.height, frames: st.frames, slow: st.meta.slow || 1, label: '划船回放', rate: 0.5,
      draw(g, fi, t, k) {
        const f = st.frames[fi]; if (!f?.lm || !angOk) return;
        const lm = f.lm, A = lm[side.ank], K = lm[side.kn], P = lm[side.hip], S = lm[side.sh];
        const seg = (a, b, vis) => { if (a[3] < vis || b[3] < vis) return false; g.strokeStyle = colors.line; g.lineWidth = 3; g.beginPath(); g.moveTo(a[0] * k, a[1] * k); g.lineTo(b[0] * k, b[1] * k); g.stroke(); return true; };
        const vert = (a, len) => { g.strokeStyle = colors.ref; g.setLineDash([5, 5]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(a[0] * k, a[1] * k); g.lineTo(a[0] * k, (a[1] - len) * k); g.stroke(); g.setLineDash([]); };
        const label = (a, text) => { g.font = '600 12px system-ui, sans-serif'; const w = g.measureText(text).width + 10; g.fillStyle = colors.panel; g.fillRect(a[0] * k + 8, a[1] * k - 20, w, 18); g.fillStyle = colors.text; g.fillText(text, a[0] * k + 13, a[1] * k - 7); };
        const deg = (a, b) => Math.atan2((b[0] - a[0]) * fwd, a[1] - b[1]) * 180 / Math.PI;
        if (r.series.ankleOk && seg(A, K, 0.3)) { vert(A, Math.hypot(K[0] - A[0], K[1] - A[1])); label(K, `小腿 ${sg(deg(A, K))}°（參考值）`); }
        if (seg(P, S, 0.3)) { vert(P, Math.hypot(S[0] - P[0], S[1] - P[1])); label(S, `軀幹 ${sg(deg(P, S))}°（參考值）`); }
      },
    });
    els.playerSub.textContent = st.meta.videoUrl ? `${fx(st.meta.width, 0)}×${fx(st.meta.height, 0)}` : '模擬資料（沒有影片）';
    const t0 = st.frames[0]?.t ?? 0, t1 = st.frames[st.frames.length - 1]?.t ?? 1;
    const pos = (t) => `${((t - t0) / Math.max(1e-6, t1 - t0) * 100).toFixed(3)}%`;
    els.cursor = h('i', { class: 'rowing-mark-cursor', 'aria-hidden': 'true' });
    els.marks.append(els.cursor);
    if (r.ok) for (const s of r.strokes) {
      if (s.excluded) continue;
      els.marks.append(
        h('button', { type: 'button', class: 'rowing-mark rowing-mark-catch', 'data-mark': 'catch', 'data-stroke': String(s.index), style: { left: pos(s.tCatch) }, 'aria-label': `第 ${s.index} 槳入水點（${fx(s.tCatch, 2)} 秒）`, title: `第 ${s.index} 槳入水點` }, '▲'),
        h('button', { type: 'button', class: 'rowing-mark rowing-mark-finish', 'data-mark': 'finish', 'data-stroke': String(s.index), style: { left: pos(s.tFinish) }, 'aria-label': `第 ${s.index} 槳結束點（${fx(s.tFinish, 2)} 秒）`, title: `第 ${s.index} 槳結束點` }, '▼'));
    }
    unsub = player.onTime((t) => { if (els.cursor) els.cursor.style.left = pos(t); });
    els.cursor.style.left = pos(t0);
  }
  function cleanupPlayer(keepUrl = false) {
    if (unsub) { unsub(); unsub = null; }
    if (player) { player.destroy(); player = null; }
    if (!keepUrl && st.meta?.videoUrl) { URL.revokeObjectURL(st.meta.videoUrl); st.meta.videoUrl = null; }
  }

  // e2e 讀的狀態（window.__motionlab.state.rowing）
  const state = {
    get res() { return st.res; },
    get busy() { return st.busy; },
    get player() { return player ? { time: player.time, frameIndex: player.frameIndex, playing: player.playing } : null; },
    get hasPlayer() { return !!player; },
    get tier() { return st.res?.tier ?? RELEASE_TIER; },
    get frameTimes() { return st.frames ? st.frames.map(f => f.t) : null; },
    loadFrames,
  };
  return {
    state,
    renderHome,
    startFromFile,
    startDemo,
    onLeave() {
      if (abort) { abort.abort(); abort = null; }
      st.busy = false;
      cleanupPlayer();
    },
    resetEngine() { resetPoseEngine(); },
  };
}
