// 排球流程：選影片 → 選片段 → 校正球場 → 逐格觀測（observeVideo）→ analyzeVolleyball → 結果頁。
// raw、校正點與 opts 都留在記憶體；之後的修正只重跑核心，不重跑影片。
import { NET_HEIGHT } from '../sports/volleyball/court.js';
import { simulateMatch, simCalibClicks, IDS_8_2, makeRng } from '../sports/volleyball/sim.js';
import { assessCalibration } from '../sports/volleyball/ui-calib.js';
import { roiFromCalibration, ballRadiusRangeFromCalibration } from '../sports/volleyball/roi.js';
import { parseImport } from '../sports/volleyball/ui-replay.js';
import { loadVideo, seekFrame } from './frames.js';
import { createCalibUI } from './volleyball-calib-ui.js';
import { createResults } from './volleyball-results.js';
import { drawSimFrame } from './volleyball-overlay.js';
import { $, $$, fmtTime, fx } from './volleyball-dom.js';

export const MAX_SEGMENT = 60;
const DEMO_SEED = 9;
const CALIB_KEY = 'motionlab.vb.calib.';

export function createVolleyball(ctx) {
  const st = {
    file: null, url: null, video: null, duration: 0, t0: 0, t1: 0, calibUI: null, calibCanvas: null, calibState: null,
    abort: null, netHeight: NET_HEIGHT.men, model: 'lite2', demo: null, practice: null, results: null, phase: 'idle', ac: null,
  };
  const results = createResults({ show: ctx.show, getDownloads: ctx.getDownloads, onPracticeCalib: (s) => startPractice(s), onImportFile: (f) => importFile(f) });
  st.results = results;

  // ---------- 設定 ----------
  const form = $('#vb-settings'), KEY = 'motionlab.volleyball.settings';
  try { const o = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const [k, v] of Object.entries(o)) { const e = form.elements[k]; if (e && v != null) e.value = v; } } catch { /* 無法讀取 */ }
  const syncCustom = () => { $('[data-vb-custom-net]').hidden = form.elements.net.value !== 'custom'; };
  form.addEventListener('change', () => { syncCustom(); try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(new FormData(form).entries()))); } catch { /* 無法保存 */ } });
  form.addEventListener('submit', e => e.preventDefault());
  syncCustom();
  function readSettings() {
    const f = new FormData(form), net = f.get('net');
    let H = net === 'women' ? NET_HEIGHT.women : NET_HEIGHT.men;
    if (net === 'custom') { const v = parseFloat(f.get('netCustom')); H = Number.isFinite(v) ? Math.min(2.6, Math.max(1.5, v)) : NET_HEIGHT.men; }
    return { netHeight: H, model: f.get('quality') === 'lite0' ? 'lite0' : 'lite2' };
  }

  // ---------- 步驟切換 ----------
  function stepTo(step) {
    st.phase = step;
    ctx.show('vbsetup');
    $('#vb-seg-card').hidden = step !== 'segment';
    $('#vb-calib-card').hidden = step !== 'calib';
    $('#vb-run-card').hidden = step !== 'run';
    $$('.vb-steps li').forEach(li => { li.classList.toggle('on', li.dataset.step === step); li.classList.toggle('done', ['segment', 'calib', 'run'].indexOf(li.dataset.step) < ['segment', 'calib', 'run'].indexOf(step)); });
    $('.vb-steps').hidden = step === 'calib' && !!st.practice;
  }
  function fail(msg) { cleanup(); ctx.show('home'); ctx.homeError(msg); }

  // ---------- 1. 選片段 ----------
  async function startFromFile(file) {
    cleanup();
    const s = readSettings();
    st.netHeight = s.netHeight; st.model = s.model; st.file = file;
    st.url = URL.createObjectURL(file);
    stepTo('segment');
    $('#vb-seg-msg').textContent = '載入影片…';
    $('#vb-seg-sub').textContent = file.name || '';
    const v = $('#vb-seg-video');
    st.ac = new AbortController();
    const sig = { signal: st.ac.signal };
    v.src = st.url;
    try {
      await new Promise((res, rej) => {
        const to = setTimeout(() => rej(new Error('影片載入太久沒有回應。請確認檔案完整，或換一支影片再試。')), 25000);
        v.addEventListener('loadedmetadata', () => { clearTimeout(to); v.videoWidth ? res() : rej(new Error('這支影片無法在此瀏覽器解碼。請改用 MP4（H.264）格式。')); }, { once: true, signal: st.ac.signal });
        v.addEventListener('error', () => { clearTimeout(to); rej(new Error('這支影片無法在此瀏覽器解碼。請改用 MP4（H.264）格式。')); }, { once: true, signal: st.ac.signal });
      });
    } catch (e) { fail(e.message); return; }
    st.duration = v.duration;
    st.t0 = 0; st.t1 = Math.min(st.duration, MAX_SEGMENT);
    $('#vb-seg-stage').style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    const seekEl = $('#vb-seg-seek');
    seekEl.max = st.duration; seekEl.step = 0.01;
    const upd = () => {
      $('#vb-seg-clock').textContent = `${fmtTime(v.currentTime)} / ${fmtTime(st.duration)}`;
      seekEl.value = v.currentTime;
      $('#vb-seg-t0').textContent = fmtTime(st.t0); $('#vb-seg-t1').textContent = fmtTime(st.t1);
      const len = st.t1 - st.t0, bar = $('#vb-seg-bar i');
      bar.style.left = `${st.t0 / st.duration * 100}%`; bar.style.width = `${Math.max(0, len) / st.duration * 100}%`;
      const bad = !(len > 0.5) || len > MAX_SEGMENT + 1e-3;
      bar.classList.toggle('bad', bad);
      $('#vb-seg-msg').textContent = len > MAX_SEGMENT + 1e-3 ? `目前選了 ${fx(len, 1)} 秒，超過上限 ${MAX_SEGMENT} 秒。請把起點往後或終點往前移，縮短到 ${MAX_SEGMENT} 秒以內（較長的比賽請分段分析）。`
        : !(len > 0.5) ? '終點要在起點之後至少 0.5 秒。'
          : `片段長 ${fx(len, 1)} 秒${st.duration > MAX_SEGMENT ? `（影片全長 ${fmtTime(st.duration)}，一次最多分析 ${MAX_SEGMENT} 秒）` : ''}。一個回合通常 5–20 秒。`;
      $('#vb-seg-next').disabled = bad;
    };
    v.addEventListener('timeupdate', upd, sig);
    v.addEventListener('seeked', upd, sig);
    v.addEventListener('pause', () => { $('#vb-seg-play').textContent = '播放'; }, sig);
    v.addEventListener('play', () => { $('#vb-seg-play').textContent = '暫停'; }, sig);
    seekEl.addEventListener('input', () => { v.currentTime = +seekEl.value; upd(); }, sig);
    $('#vb-seg-play').addEventListener('click', () => (v.paused ? v.play().catch(() => {}) : v.pause()), sig);
    $('#vb-seg-set0').addEventListener('click', () => { st.t0 = Math.min(v.currentTime, st.duration - 0.5); if (st.t1 <= st.t0) st.t1 = Math.min(st.duration, st.t0 + MAX_SEGMENT); upd(); }, sig);
    $('#vb-seg-set1').addEventListener('click', () => { st.t1 = Math.max(v.currentTime, 0.5); if (st.t0 >= st.t1) st.t0 = Math.max(0, st.t1 - MAX_SEGMENT); upd(); }, sig);
    $('#vb-seg-next').addEventListener('click', () => { v.pause(); enterCalib(); }, sig);
    $('#vb-seg-cancel').addEventListener('click', () => { cleanup(); ctx.show('home'); }, sig);
    upd();
  }
  /** 測試用：直接設定片段。 */
  function setSegment(t0, t1) { st.t0 = t0; st.t1 = t1; $('#vb-seg-video').dispatchEvent(new Event('seeked')); }

  // ---------- 2. 校正 ----------
  const calibKey = () => (st.file ? CALIB_KEY + `${st.file.name}|${st.file.size}` : null);
  async function grabFrame(t) {
    const v = st.video, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    await seekFrame(v, t);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c;
  }
  async function enterCalib() {
    stepTo('calib');
    $('#vb-calib-sub').textContent = `${fmtTime(st.t0)}–${fmtTime(st.t1)}・網高 ${fx(st.netHeight, 2)} m`;
    const host = $('#vb-calib-host');
    host.textContent = '取出畫面中…';
    try {
      if (!st.video) st.video = await loadVideo(st.url);
      const tStill = Math.min(st.t1, st.t0 + 0.2);
      const img = await grabFrame(tStill);
      let saved = null;
      try { const o = JSON.parse(localStorage.getItem(calibKey()) || 'null'); if (o && o.w === img.width && o.h === img.height && o.netHeight === st.netHeight) saved = o; } catch { /* 無法讀取 */ }
      openCalibUI({ image: img, width: img.width, height: img.height, points: saved?.points || [], layout: saved?.layout || 'endline', frame: { t0: st.t0, t1: st.t1, t: tStill, load: grabFrame } });
      if (saved) $('#vb-calib-sub').textContent += '・已載入上次的校正點';
    } catch (e) { console.error(e); fail(e?.message || '取出畫面失敗。'); }
  }
  function openCalibUI(o) {
    st.calibUI?.dispose();
    st.calibUI = createCalibUI($('#vb-calib-host'), { ...o, netHeight: st.netHeight, onChange: onCalibChange });
    st.calibW = o.width; st.calibH = o.height;
    onCalibChange(st.calibUI.getState());
  }
  function onCalibChange(s) {
    st.calibState = s;
    const lvl = s.assessment?.level;
    const go = $('#vb-calib-go');
    go.disabled = !(lvl === 'good' || lvl === 'ok' || lvl === 'poor');
    go.textContent = st.practice ? '用這個校正重新計算示範' : lvl === 'poor' ? '誤差偏大，仍然開始分析' : '開始分析';
    if (!st.practice && calibKey() && s.points.length) { try { localStorage.setItem(calibKey(), JSON.stringify({ points: s.points, layout: s.layout, w: st.calibW, h: st.calibH, netHeight: st.netHeight })); } catch { /* 無法保存 */ } }
  }

  // ---------- 3. 分析 ----------
  async function run() {
    const cs = st.calibState, cam = cs?.assessment?.cam;
    if (!cam) return;
    if (st.practice) { finishPractice(); return; }
    stepTo('run');
    const W = st.video.videoWidth, H = st.video.videoHeight;
    const roi = roiFromCalibration(cam, { width: W, height: H, netHeight: st.netHeight });
    const rr = ballRadiusRangeFromCalibration(cam, { width: W, height: H });
    st.lastObserveOpts = { roi, ballRadiusPx: rr };
    $('#vb-run-title').textContent = '分析中';
    $('#vb-run-sub').textContent = `${fmtTime(st.t0)}–${fmtTime(st.t1)}`;
    const status = $('#vb-run-status'), bar = $('#vb-run-progress i');
    status.textContent = '載入偵測模型…（第一次需要下載，約 10–20 MB）';
    bar.style.width = '0%';
    st.abort = new AbortController();
    try {
      const raw = await (await import('./volleyball-observe.js')).observeVideo(st.video, {
        t0: st.t0, t1: st.t1, roi, ballRadiusPx: rr || undefined, model: st.model, signal: st.abort.signal,
        onProgress: (p) => {
          if (p.stage === 'frames') {
            bar.style.width = `${(p.fraction * 100).toFixed(1)}%`;
            status.textContent = `逐格分析中… ${Math.round(p.fraction * 100)}%${p.etaSec != null ? `，大約還要 ${ctx.fmtEta(p.etaSec)}` : ''}`;
          } else if (p.message) status.textContent = p.message;
        },
      });
      raw.netHeight = st.netHeight;
      status.textContent = '計算追蹤、球的軌跡與事件…';
      bar.style.width = '100%';
      await new Promise(r => setTimeout(r, 30));
      const session = { raw, calibPoints: cs.points, cam: null, netHeight: st.netHeight, opts: {}, videoUrl: st.url, simulated: false, warnings: raw.meta?.warnings || [], source: st.file?.name || '' };
      openResults(session);
    } catch (e) {
      if (e?.name === 'AbortError') { enterCalibAgain(); return; }
      console.error(e);
      $('#vb-run-title').textContent = '分析沒有完成';
      status.textContent = e?.code === 'SEGMENT_TOO_LONG' ? e.message : `${e?.message || '分析失敗。'} 可以按「取消分析」回到校正，或換一段影片再試。`;
      $('#vb-run-cancel').textContent = '回到校正';
    } finally { st.abort = null; }
  }
  function enterCalibAgain() { $('#vb-run-cancel').textContent = '取消分析'; stepTo('calib'); }
  function openResults(session) { results.open(session); }

  // ---------- 示範 ----------
  function demoSession() {
    const { truth, raw } = simulateMatch({ seed: DEMO_SEED, camera: 'endline', rallies: 2 });
    const calibPoints = simCalibClicks(truth.camera, { ids: IDS_8_2, rng: makeRng(DEMO_SEED) });
    return { raw, truth, calibPoints, cam: null, netHeight: truth.netHeight, opts: {}, videoUrl: null, simulated: true, warnings: [], source: `模擬回合（種子 ${DEMO_SEED}，端線後方機位）` };
  }
  function startDemo() {
    cleanup();
    try { st.demo = demoSession(); results.open(st.demo); }
    catch (e) { console.error(e); fail('示範資料產生失敗。'); }
  }
  // 用示範的模擬畫面練習校正：點完之後用你的校正重算示範，並和真實相機比較
  function startPractice(session) {
    const demo = session.truth ? session : st.demo;
    results.close();
    st.practice = { demo };
    stepTo('calib');
    $('#vb-calib-sub').textContent = '練習：模擬資料的示意畫面';
    const cam = demo.truth.camera, c = document.createElement('canvas');
    c.width = cam.width; c.height = cam.height;
    const t = demo.raw.frames[Math.min(demo.raw.frames.length - 1, 30)].t;
    drawSimFrame(c.getContext('2d'), demo.truth, t);
    openCalibUI({ image: c, width: c.width, height: c.height, points: [], layout: 'endline' });
  }
  function finishPractice() {
    const demo = st.practice.demo, cs = st.calibState, cam = cs.assessment.cam, truthCam = demo.truth.camera;
    const dC = Math.hypot(cam.C[0] - truthCam.C[0], cam.C[1] - truthCam.C[1], cam.C[2] - truthCam.C[2]);
    const dF = Math.abs(cam.f - truthCam.f) / truthCam.f * 100;
    const ok = dC < 0.5 && dF < 5;
    const text = `你的校正：誤差 ${fx(cam.rmsPx, 2)} px；鏡頭位置和真實位置差 ${fx(dC, 2)} m，焦距差 ${fx(dF, 1)}%。${ok ? '很接近真實的相機。' : '和真實的相機差比較多，可以回去調整點的位置。'}下面的結果是用你的校正重新計算的。`;
    const session = { ...demo, calibPoints: cs.points, cam: null, opts: {}, practice: { ok, text, dC, dF } };
    st.practice = null;
    results.open(session);
  }

  // ---------- 匯入 ----------
  async function importFile(file) {
    let text;
    try { text = await file.text(); } catch { fail('檔案讀取失敗。'); return; }
    const imp = parseImport(text);
    if (!imp.ok) { fail(imp.error); return; }
    cleanup();
    const d = imp.data;
    const a = assessCalibration(d.calibPoints, { width: d.raw.width, height: d.raw.height, netHeight: d.netHeight });
    if (!a.cam) { fail('檔案裡的校正點無法算出相機。'); return; }
    results.open({ raw: d.raw, calibPoints: d.calibPoints, cam: null, netHeight: d.netHeight, opts: d.opts, videoUrl: null, simulated: d.simulated, warnings: ['這是載入的分析檔，沒有影片；左邊只畫分析結果。', ...(d.raw.meta?.warnings || [])], source: `${file.name}${d.source ? `（${d.source}）` : ''}` });
  }

  // ---------- 清理 ----------
  function cleanup() {
    st.abort?.abort(); st.abort = null;
    st.ac?.abort(); st.ac = null;
    results.close();
    st.calibUI?.dispose(); st.calibUI = null; st.calibState = null;
    const v = $('#vb-seg-video'); v.pause(); v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ }
    if (st.video) { st.video.pause(); st.video.removeAttribute('src'); try { st.video.load(); } catch { /* 忽略 */ } st.video = null; }
    if (st.url) { URL.revokeObjectURL(st.url); st.url = null; }
    st.file = null; st.practice = null; st.phase = 'idle';
    $('#vb-run-cancel').textContent = '取消分析';
  }

  // 固定的按鈕（只綁一次）
  $('#vb-calib-go').addEventListener('click', () => run());
  $('#vb-calib-back').addEventListener('click', () => {
    if (st.practice) { const d = st.practice.demo; st.practice = null; st.calibUI?.dispose(); st.calibUI = null; results.open(d); return; }
    stepTo('segment');
  });
  $('#vb-calib-cancel').addEventListener('click', () => { cleanup(); ctx.show('home'); });
  $('#vb-run-cancel').addEventListener('click', () => { if (st.abort) st.abort.abort(); else enterCalibAgain(); });

  return {
    startFromFile, startDemo, importFile, cleanup, setSegment,
    state: st,
    get results() { return results; },
  };
}
