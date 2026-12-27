// 羽球「自動分析影片」的流程（規格 11.7）：選影片 → 選片段 → 校正球場 → 比賽設定 → 分析（進度、可停止）→ 檢查 → 接受。
// 觀測在 badminton-auto-observe.js，判斷全部在核心（js/sports/badminton/auto/）；這裡只管畫面的切換與資料的接力。
// 接受之後交給羽球主程式（badminton-main.js）的 openMatch，進入原本的標記畫面。
import { loadVideo, seekFrame } from './frames.js';
import { observeBadminton, makeViewRef, decodeSegmentAudio, DEFAULT_FPS } from './badminton-auto-observe.js';
import { createBadmintonCalibUI } from './badminton-auto-calib.js';
import { createAutoReview } from './badminton-auto-review.js';
import { isDoubles } from '../sports/badminton/vocab.js';
import { $, $$, h, clock } from './badminton-dom.js';

export const MAX_SEGMENT_SEC = 300;           // 一次最多 5 分鐘
export const DEFAULT_MS_PER_SEC = 6000;       // 沒量過這台裝置時的粗估：每 1 秒影片約 6 秒
const RATE_KEY = 'motionlab.badminton.autoRate';
const CALIB_KEY = 'motionlab.badminton.autoCalib.';
export const NO_AUDIO_MSG = '這段影片讀不到聲音，擊球時刻只用動作判斷，準確度會比較低。';

/** 「約 3 分鐘」「約 40 秒」。 */
export function fmtDur(sec) {
  if (!Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 90) return `${s} 秒`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時 ${m % 60} 分鐘`;
}
/** 經過時間 m:ss。 */
const mmss = (sec) => { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function loadRate() { try { const v = +localStorage.getItem(RATE_KEY); return v > 0 ? v : null; } catch { return null; } }
function saveRate(v) { try { if (v > 0) localStorage.setItem(RATE_KEY, String(Math.round(v))); } catch { /* 存不了不影響分析 */ } }

/**
 * app：{ ctx（show, homeError）, renderSetup(opts), openAutoMatch(match, file), status(msg) }
 */
export function createAutoFlow(app) {
  const st = {
    file: null, url: null, video: null, duration: 0, t0: 0, t1: 0, ac: null,
    calibUI: null, calib: null, calibW: 0, calibH: 0, nearTeam: 'Us',
    setup: null, abort: null, stopped: false, obs: null, result: null, audio: null, injected: null,
    sideChanges: null,   // 換邊：null＝自動偵測；陣列＝使用者在檢查畫面確認過的（[{ t, nearTeam, game }]）
    lastInput: null,     // 上一次交給核心的觀測（換邊、精華剪輯改了以後重新分析用，不用重跑影片）
  };
  const review = createAutoReview({
    accept: () => accept(), recalib: () => { review.close(); enterCalib(); }, cancel: () => { cleanup(); app.ctx.show('home'); },
    getDownloads: () => app.ctx.getDownloads?.(),
    reanalyze: (o) => reanalyze(o),
  });

  function stepTo(step) {
    app.ctx.show('bmauto');
    $('#bma-seg-card').hidden = step !== 'segment';
    $('#bma-calib-card').hidden = step !== 'calib';
    $('#bma-run-card').hidden = step !== 'run';
    $('#bma-review').hidden = step !== 'review';
    const order = ['segment', 'calib', 'setup', 'run', 'review'];
    for (const li of $$('#bma-steps li')) { li.classList.toggle('on', li.dataset.step === step); li.classList.toggle('done', order.indexOf(li.dataset.step) < order.indexOf(step)); }
  }
  function fail(msg) { cleanup(); app.ctx.show('home'); app.ctx.homeError(msg); }

  // ---------- 1. 選片段 ----------
  async function start(file) {
    cleanup();
    st.file = file; st.url = URL.createObjectURL(file);
    stepTo('segment');
    $('#bma-seg-msg').textContent = '載入影片…';
    $('#bma-seg-sub').textContent = file.name || '';
    $('#bma-seg-eta').textContent = '';
    const v = $('#bma-seg-video');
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
    st.t0 = 0; st.t1 = Math.min(st.duration, MAX_SEGMENT_SEC);
    $('#bma-seg-stage').style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    const seekEl = $('#bma-seg-seek');
    seekEl.max = st.duration;
    const upd = () => {
      $('#bma-seg-clock').textContent = `${clock(v.currentTime)} / ${clock(st.duration)}`;
      seekEl.value = v.currentTime;
      $('#bma-seg-t0').textContent = clock(st.t0); $('#bma-seg-t1').textContent = clock(st.t1);
      const len = st.t1 - st.t0, bar = $('#bma-seg-bar i');
      bar.style.left = `${st.t0 / st.duration * 100}%`; bar.style.width = `${Math.max(0, len) / st.duration * 100}%`;
      const tooLong = len > MAX_SEGMENT_SEC + 1e-3, bad = !(len >= 1) || tooLong;
      bar.classList.toggle('bad', bad);
      $('#bma-seg-msg').textContent = tooLong ? `目前選了 ${Math.floor(len / 60)} 分 ${Math.round(len % 60)} 秒，一次最多分析 5 分鐘。請把起點往後或終點往前移（較長的比賽請分段分析）。`
        : !(len >= 1) ? '終點要在起點之後至少 1 秒。'
          : st.duration > MAX_SEGMENT_SEC ? `影片全長 ${clock(st.duration)}，超過 5 分鐘，一次只能分析其中一段。目前選了 ${fmtDur(len)}。` : `分析整段影片（${fmtDur(len)}）。要只分析一部分，可以改起點和終點。`;
      const rate = loadRate();
      $('#bma-seg-eta').textContent = bad ? '' : rate
        ? `估計分析時間：約 ${fmtDur(len * rate / 1000)}（依這台裝置上次的速度）。轉播切到特寫或重播的畫面會略過，實際通常會短一些。`
        : `估計分析時間：約 ${fmtDur(len * DEFAULT_MS_PER_SEC / 1000)}（粗估；這台裝置第一次分析，開始後會依實際速度更新剩餘時間）。`;
      $('#bma-seg-next').disabled = bad;
    };
    st.updSeg = upd;
    v.addEventListener('timeupdate', upd, sig);
    v.addEventListener('seeked', upd, sig);
    v.addEventListener('pause', () => { $('#bma-seg-play').textContent = '播放'; }, sig);
    v.addEventListener('play', () => { $('#bma-seg-play').textContent = '暫停'; }, sig);
    seekEl.addEventListener('input', () => { v.currentTime = +seekEl.value; upd(); }, sig);
    $('#bma-seg-play').addEventListener('click', () => (v.paused ? v.play().catch(() => {}) : v.pause()), sig);
    $('#bma-seg-set0').addEventListener('click', () => { st.t0 = Math.min(v.currentTime, st.duration - 1); if (st.t1 <= st.t0) st.t1 = Math.min(st.duration, st.t0 + MAX_SEGMENT_SEC); upd(); }, sig);
    $('#bma-seg-set1').addEventListener('click', () => { st.t1 = Math.max(v.currentTime, 1); if (st.t0 >= st.t1) st.t0 = Math.max(0, st.t1 - MAX_SEGMENT_SEC); upd(); }, sig);
    $('#bma-seg-next').addEventListener('click', () => { v.pause(); enterCalib(); }, sig);
    $('#bma-seg-cancel').addEventListener('click', () => { cleanup(); app.ctx.show('home'); }, sig);
    $('#bma-calib-go').addEventListener('click', () => enterSetup(), sig);
    $('#bma-calib-back').addEventListener('click', () => { stepTo('segment'); upd(); }, sig);
    $('#bma-calib-cancel').addEventListener('click', () => { cleanup(); app.ctx.show('home'); }, sig);
    $('#bma-run-stop').addEventListener('click', () => { st.stopped = true; st.abort?.abort(); $('#bma-run-status').textContent = '停止中，整理已分析的部分…'; }, sig);
    $('#bma-run-cancel').addEventListener('click', () => {
      // 分析中：中止後回到校正；已經出錯停下來了：直接回到校正
      if (st.abort) { st.stopped = false; st.cancelled = true; st.abort.abort(); } else stepTo('calib');
    }, sig);
    upd();
  }
  /** 測試用：直接設定片段。 */
  function setSegment(t0, t1) { st.t0 = t0; st.t1 = t1; st.updSeg?.(); }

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
    $('#bma-calib-sub').textContent = `${clock(st.t0)}–${clock(st.t1)}`;
    const host = $('#bma-calib-host');
    host.textContent = '取出畫面中…';
    $('#bma-calib-go').disabled = true;
    try {
      if (!st.video) st.video = await loadVideo(st.url);
      // 校正用的那一格：預設是目前預覽停的位置（在片段內），否則片段開頭
      const cur = $('#bma-seg-video').currentTime;
      const tStill = st.calib?.frameT ?? (cur >= st.t0 && cur <= st.t1 ? cur : Math.min(st.t1, st.t0 + 0.2));
      const img = await grabFrame(tStill);
      let saved = null;
      try { const o = JSON.parse(localStorage.getItem(calibKey()) || 'null'); if (o && o.w === img.width && o.h === img.height) saved = o; } catch { /* 無法讀取 */ }
      const pts = st.calib?.points || saved?.points || [];
      st.calibUI?.dispose();
      st.calibW = img.width; st.calibH = img.height;
      st.calibUI = createBadmintonCalibUI(host, {
        image: img, width: img.width, height: img.height, points: pts, nearTeam: st.calib?.nearTeam || saved?.nearTeam || 'Us',
        frame: { t0: st.t0, t1: st.t1, t: tStill, load: grabFrame }, onChange: onCalibChange,
      });
      onCalibChange(st.calibUI.getState());
      if (saved && !st.calib) $('#bma-calib-sub').textContent += '・已載入上次的校正點';
    } catch (e) { console.error(e); fail(e?.message || '取出畫面失敗。'); }
  }
  function onCalibChange(s) {
    st.calib = s; st.nearTeam = s.nearTeam;
    const lvl = s.assessment?.level;
    const go = $('#bma-calib-go');
    go.disabled = !(lvl === 'good' || lvl === 'ok' || lvl === 'poor');
    go.textContent = lvl === 'poor' ? '誤差偏大，仍然繼續' : '下一步：比賽設定';
    if (calibKey() && s.points.length) { try { localStorage.setItem(calibKey(), JSON.stringify({ points: s.points, nearTeam: s.nearTeam, w: st.calibW, h: st.calibH })); } catch { /* 無法保存 */ } }
  }

  // ---------- 3. 比賽設定（沿用標記工具的設定畫面）----------
  function enterSetup() {
    if (!st.calib?.assessment?.cam) return;
    for (const li of $$('#bma-steps li')) li.classList.toggle('on', li.dataset.step === 'setup');
    app.ctx.show('bmsetup');
    $('#bm-setup-sub').textContent = `自動分析・${st.file?.name || ''}`;
    app.renderSetup({
      match: st.setup, video: { name: st.file?.name || '', duration: Math.round(st.duration * 100) / 100 }, auto: true,
      onDone: (m) => { st.setup = m; run(); },
      onCancel: () => { stepTo('calib'); },
    });
  }

  // ---------- 4. 分析 ----------
  async function run() {
    const cam = st.calib?.assessment?.cam;
    if (!cam || !st.setup) return;
    stepTo('run');
    st.stopped = false; st.cancelled = false; st.obs = null; st.result = null; st.sideChanges = null;
    const status = $('#bma-run-status'), bar = $('#bma-run-progress i');
    $('#bma-run-title').textContent = '分析中';
    $('#bma-run-sub').textContent = `${clock(st.t0)}–${clock(st.t1)}`;
    bar.style.width = '0%';
    $('#bma-run-elapsed').textContent = '0:00'; $('#bma-run-eta').textContent = '—'; $('#bma-run-at').textContent = clock(st.t0);
    $('#bma-run-stop').disabled = false;
    st.abort = new AbortController();
    const tStart = performance.now();
    const tick = setInterval(() => { $('#bma-run-elapsed').textContent = mmss((performance.now() - tStart) / 1000); }, 500);
    // 進度條：聲音約占 3%，逐格占 95%，最後 2% 是核心的計算
    const setBar = (f) => { bar.style.width = `${(Math.max(0, Math.min(1, f)) * 100).toFixed(1)}%`; };
    try {
      // 聲音
      status.textContent = '讀取聲音…';
      const a = await decodeSegmentAudio(st.file, st.t0, st.t1, { signal: st.abort.signal, duration: st.duration });
      st.audio = a.ok ? a : { ok: false, reason: a.reason };
      setBar(0.03);
      if (!st.video) st.video = await loadVideo(st.url);
      const ref = makeViewRef(st.calib.image, cam);
      const players = isDoubles(st.setup.meta.discipline) ? 4 : 2;
      const len = st.t1 - st.t0;
      const prior = len * (loadRate() || DEFAULT_MS_PER_SEC) / 1000;
      status.textContent = '載入偵測模型…（第一次需要一點時間）';
      const obs = await observeBadminton(st.video, {
        cam, ref, t0: st.t0, t1: st.t1, fps: DEFAULT_FPS, players, signal: st.abort.signal,
        onProgress: (p) => {
          if (p.message) { status.textContent = p.message; return; }
          setBar(0.03 + 0.95 * p.fraction);
          status.textContent = `逐格分析中… ${Math.round(p.fraction * 100)}%`;
          // 前 10% 用事前的估計（這台裝置上次的速度，或粗估）；之後由觀測依主鏡頭的比例估
          const eta = p.etaSec != null ? p.etaSec : Math.max(0, prior - p.elapsedSec);
          $('#bma-run-eta').textContent = `約 ${fmtDur(eta)}${p.etaSec == null ? '（事前估計）' : ''}`;
          if (Number.isFinite(p.t)) $('#bma-run-at').textContent = `${clock(p.t)}（片段 ${clock(st.t0)}–${clock(st.t1)}）`;
        },
      });
      if (st.cancelled) throw new DOMException('已取消', 'AbortError');
      if (obs.meta.timing.msPerVideoSec > 0 && obs.meta.segment.done > 0.3 * len) saveRate(obs.meta.timing.msPerVideoSec);
      st.obs = obs;
      $('#bma-run-stop').disabled = true;
      status.textContent = '判斷回合、擊球與擊球者…';
      setBar(0.98);
      await new Promise(r => setTimeout(r, 30));
      await analyze({ frames: obs.frames, cam, fps: obs.fps, audio: st.audio, observeMeta: obs.meta, aborted: obs.aborted });
    } catch (e) {
      // 取消、或還沒開始逐格就按了停止：回到校正（校正點還在）
      if (e?.name === 'AbortError') { clearInterval(tick); st.cancelled = false; st.stopped = false; stepTo('calib'); return; }
      console.error(e);
      $('#bma-run-title').textContent = '分析沒有完成';
      status.textContent = `${e?.message || '分析失敗。'} 可以按「取消分析」回到校正，或換一段影片再試。`;
      $('#bma-run-stop').disabled = true;
    } finally { clearInterval(tick); st.abort = null; }
  }

  /** 交給核心：觀測（＋聲音）→ { match, report }，然後打開檢查畫面。 */
  async function analyze(input) {
    const { frames, cam, fps, audio, observeMeta = null, aborted = false, simulated = false, calibPoints = null } = input;
    st.lastInput = input;
    const core = await import('../sports/badminton/auto/index.js');
    const base = st.setup;
    let audioIn = null;
    if (audio?.onsets) audioIn = { onsets: audio.onsets };
    else if (audio?.ok) audioIn = { samples: audio.samples, sampleRate: audio.sampleRate, t0: audio.t0 };
    // 精華剪輯（比賽設定勾的）與換邊（檢查畫面確認過的；沒有就讓核心自動偵測）
    // 單打用單打的參數組與球種表（SCIENCE_SPEC A.4；auto/singles.js）；雙打照原樣
    const singles = !isDoubles(base.meta.discipline);
    const analyzeFn = singles ? (await import('../sports/badminton/auto/singles.js')).analyzeSingles : core.analyzeObservations;
    const out = analyzeFn({ frames, cam, fps, audio: audioIn, meta: {
      discipline: base.meta.discipline, nearTeam: st.nearTeam, title: base.meta.title, points: base.meta.scoring.points,
      ...(base.meta.startScore ? { startScore: base.meta.startScore } : {}),
      ...(base.meta.edited === true ? { edited: true } : {}),
      ...(Array.isArray(st.sideChanges) ? { sideChanges: st.sideChanges } : {}),
    } });
    // 保留設定畫面填的名稱、計分制、影片資訊與比賽編號，換上自動分析的局、回合與球員位置
    let match = out.match;
    try { match = core.mergeAutoIntoMatch(base, out.match); } catch (e) { console.error(e); }
    // 每一拍的擊球時刻來源（對到聲音尖峰＝audio、其餘＝pose）：擊球間隔與啟動延遲的精度依它（SCIENCE_SPEC A.3）
    try { const { autoTimeSources } = await import('../sports/badminton/sci-trail.js'); match = autoTimeSources(match, out.analysis.rallies); } catch (e) { console.error(e); }
    // 外部負荷（運科規格 B.5）要用的校正資訊：影片開始時的近端、兩個半場的比例尺誤差（只有數字，不含相機本身）
    // 相機沒有校正的誤差資訊（測試入口給的模擬真實相機）而有校正點時，用校正點校正出來的相機算（實際使用時 cam 就是校正出來的）
    if (match.track && cam?.C) {
      const { trackLoadInfo } = await import('../sports/badminton/load.js');
      let infoCam = cam;
      if (!Number.isFinite(cam.sigmaC) && !Number.isFinite(cam.rmsPx) && calibPoints?.length) {
        const { calibrateBadminton } = await import('../sports/badminton/auto/court.js');
        const c = calibrateBadminton(calibPoints, { width: cam.width || 1280, height: cam.height || 720 });
        if (c?.ok) infoCam = c;
      }
      const info = trackLoadInfo(infoCam, st.nearTeam);
      if (info) match = { ...match, track: { ...match.track, load: info } };
    }
    st.result = { match, report: out.report, cam, frames, observeMeta, aborted, simulated, audioUsed: !!audioIn, audioReason: audio && !audio.ok && !audio.onsets ? audio.reason : null, calibPoints };
    stepTo('review');
    review.open({ result: st.result, file: st.file, url: st.url, segment: { t0: st.t0, t1: st.t1 }, nearTeam: st.nearTeam, noAudioMsg: NO_AUDIO_MSG });
  }

  /**
   * 檢查畫面改了換邊或精華剪輯：用同一份觀測重新交給核心（很快，不用重跑影片）。
   * o：{ sideChanges?:[{ t, nearTeam, game }], edited?: boolean }
   */
  async function reanalyze(o = {}) {
    if (!st.lastInput || !st.setup) return;
    if (Array.isArray(o.sideChanges)) st.sideChanges = o.sideChanges.map(c => ({ t: c.t, nearTeam: c.nearTeam, game: c.game ?? null }));
    if (typeof o.edited === 'boolean') {
      const { updateMeta } = await import('../sports/badminton/model.js');
      st.setup = updateMeta(st.setup, { edited: o.edited }, { touch: false });
    }
    await analyze(st.lastInput);
  }

  /**
   * 測試用：跳過影片觀測，直接把模擬（或事先存好）的觀測交給核心，打開檢查畫面。
   * o：{ frames, cam（相機物件，或用 calibPoints 現場校正）, calibPoints, fps, audio:{onsets}|null, meta:{ discipline, nearTeam }, file? }
   */
  async function inject(o) {
    const { calibrateBadminton } = await import('../sports/badminton/auto/court.js');
    const { createMatch } = await import('../sports/badminton/model.js');
    let cam = o.cam;
    if (!cam?.P && o.calibPoints) { const c = calibrateBadminton(o.calibPoints, { width: o.width || 1280, height: o.height || 720 }); if (c.ok) cam = c; }
    // 模擬資料沒有對應的影片：檢查畫面只畫疊圖，接受後也不帶影片（除非測試另外給了 file）
    st.ac?.abort(); st.ac = null;
    if (st.url) URL.revokeObjectURL(st.url);
    st.file = o.file || null; st.url = o.file ? URL.createObjectURL(o.file) : null;
    st.nearTeam = o.meta?.nearTeam || 'Us';
    st.t0 = o.frames[0]?.t ?? 0; st.t1 = o.frames.at(-1)?.t ?? 0;
    st.duration = Math.max(st.duration, st.t1);
    st.setup = st.setup || createMatch({ discipline: o.meta?.discipline || 'MD', title: '自動分析（模擬資料）', mode: 'shot', edited: o.meta?.edited === true });
    st.sideChanges = Array.isArray(o.meta?.sideChanges) ? o.meta.sideChanges : null;
    await analyze({ frames: o.frames, cam, fps: o.fps || DEFAULT_FPS, audio: o.audio ? { onsets: o.audio.onsets } : { ok: false, reason: 'none' }, simulated: true, calibPoints: o.calibPoints });
  }

  function accept() {
    const r = st.result; if (!r?.match) return;
    const file = st.file;
    const m = r.match;
    const view = r.cam ? { cam: r.cam, nearTeam: st.nearTeam, segment: { t0: st.t0, t1: st.t1 } } : null;   // 標記畫面的標註用（球員在影片上的位置）
    st.url = null; st.file = null;     // 影片交給標記畫面
    cleanup();
    app.openAutoMatch(m, file, view);
  }

  function cleanup() {
    st.ac?.abort(); st.ac = null;
    st.abort?.abort(); st.abort = null;
    st.calibUI?.dispose(); st.calibUI = null;
    review.close();
    const v = $('#bma-seg-video'); v.pause(); v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ }
    if (st.video) { st.video.pause(); st.video.removeAttribute('src'); try { st.video.load(); } catch { /* 忽略 */ } st.video = null; }
    if (st.url) URL.revokeObjectURL(st.url);
    Object.assign(st, { file: null, url: null, duration: 0, calib: null, setup: null, obs: null, result: null, audio: null, nearTeam: 'Us', stopped: false, cancelled: false, sideChanges: null, lastInput: null });
  }

  return { start, setSegment, inject, reanalyze, cleanup, state: st, get review() { return review; }, get calibUI() { return st.calibUI; }, enterSetup, run,
    /** 測試用：把事先準備好的細看 detail（auto/sim-pose.js）經檢查畫面的「運科細看」卡片送進核心。 */
    detailInject: (detail, o) => review.state.detail?.simulate(detail, o) };
}
