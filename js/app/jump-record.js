// 垂直跳：開相機，用相機給得出的最高幀率錄一段，錄完交給同一套逐格分析。
// 跳躍高度由滯空時間換算，時間解析度就是準確度；這裡不即時跑姿勢模型（會拖慢取格），只管把每一格錄下來。
// 影片只留在這台裝置的記憶體裡，不上傳。
import { cameraErrorMessage } from './live.js';
import { heightErrorPerFrame } from '../core/jump.js';

export const MAX_RECORD_SEC = 20;
const TARGET_FPS = 120;   // 向相機要的幀率；給不到時瀏覽器會給它能給的最高值
// 錄影格式的優先順序：H.264 多半有硬體編碼，高幀率時比較不會掉格
const MIME_ORDER = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=h264', 'video/webm;codecs=vp8', 'video/webm'];

/** 挑第一個這個瀏覽器錄得出來的格式；都不行回傳 ''（讓瀏覽器自己決定）。 */
export function pickMime(isSupported, order = MIME_ORDER) {
  for (const m of order) { try { if (isSupported(m)) return m; } catch { /* 繼續試下一個 */ } }
  return '';
}

/**
 * root：#view-jumprec；opts：{ onDone(file, info), onError(msg), mime }
 * 回傳 { open(), stop(), close(), active, debug }
 */
export function createJumpRecorder(root, opts = {}) {
  const $ = s => root.querySelector(s);
  const video = $('[data-jr-video]'), stage = $('[data-jr-stage]');
  const btnOpen = $('[data-jr-open]'), btnRec = $('[data-jr-rec]'), btnStop = $('[data-jr-stop]'), btnFlip = $('[data-jr-flip]');
  const elErr = $('[data-jr-error]'), elInfo = $('[data-jr-info]'), elClock = $('[data-jr-clock]'), elMsg = $('[data-jr-msg]'), elHud = $('[data-jr-hud]');

  let stream = null, rec = null, chunks = [], facing = 'environment', opening = false, wakeLock = null;
  let vfc = 0, raf = 0, tick = 0, autoStop = 0;
  let cam = { width: 0, height: 0, fps: 0, maxFps: 0 }, measured = 0, fpsN = 0, fpsT = 0;
  let recT0 = 0, recFrames = 0, mime = '', discard = false;

  const setErr = (t) => { elErr.textContent = t || ''; elErr.hidden = !t; };
  const setMsg = (t, tone = '') => { elMsg.textContent = t || ''; elMsg.dataset.tone = tone; elMsg.hidden = !t; };

  function showInfo() {
    if (!cam.width) { elInfo.textContent = ''; return; }
    const got = measured || cam.fps;
    const parts = [`${cam.width}×${cam.height}`, `相機 ${cam.fps ? cam.fps.toFixed(0) : '?'} 格／秒`];
    if (measured) parts.push(`實際約 ${measured.toFixed(0)}`);
    if (got) parts.push(`差一格 ≈ ${(heightErrorPerFrame(0.35, got) * 100).toFixed(1)} cm`);
    elInfo.textContent = parts.join('・');
  }

  // 數相機實際送來幾格（設定值不一定是真的；光線不足時相機會自己降幀率）
  function onFrame() {
    const now = performance.now();
    fpsN++; if (rec?.state === 'recording') recFrames++;
    if (now - fpsT >= 1000) { measured = fpsN * 1000 / (now - fpsT); fpsN = 0; fpsT = now; showInfo(); }
    schedule();
  }
  function schedule() {
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onFrame);
  }
  function unschedule() {
    cancelAnimationFrame(raf);
    if (vfc && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(vfc);
    vfc = 0; raf = 0;
  }

  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { code: 'NO_CAMERA_API' });
    if (typeof MediaRecorder === 'undefined') throw Object.assign(new Error('no recorder'), { code: 'NO_RECORDER' });
    if (stream) for (const tr of stream.getTracks()) tr.stop();
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: TARGET_FPS } } });
    const track = stream.getVideoTracks()[0];
    let set = track.getSettings?.() || {};
    const cap = track.getCapabilities?.() || {};
    const maxFps = cap.frameRate?.max || 0;
    // 相機其實給得出更高的幀率（常見：1280×720 只有 30，但低一點的解析度有 60）：寧可解析度低一點，也要幀率
    if (maxFps && set.frameRate && maxFps > set.frameRate + 5) {
      try {
        await track.applyConstraints({ frameRate: { min: Math.min(maxFps, 50), ideal: maxFps }, width: { ideal: 1280 }, height: { ideal: 720 } });
        set = track.getSettings?.() || set;
      } catch { /* 給不出來就用原本的 */ }
    }
    if (set.facingMode) facing = set.facingMode;
    video.srcObject = stream;
    await video.play();
    cam = { width: video.videoWidth || set.width || 0, height: video.videoHeight || set.height || 0, fps: set.frameRate || 0, maxFps };
    stage.style.aspectRatio = cam.width && cam.height ? `${cam.width} / ${cam.height}` : '';
    stage.classList.toggle('mirror', facing === 'user'); // 前鏡頭的預覽左右相反比較直覺；錄下來的影片不受影響
    measured = 0; fpsN = 0; fpsT = performance.now();
    unschedule(); schedule();
    showInfo();
  }

  async function open() {
    if (opening || stream) return;
    opening = true; setErr('');
    btnOpen.disabled = true; btnOpen.textContent = '啟動中…';
    try {
      await openCamera();
      root.classList.add('running');
      btnRec.hidden = false; btnStop.hidden = true; btnFlip.hidden = false; elHud.hidden = true;
      setMsg('確認頭頂上方留有空間、腳下看得到地面，再按「開始錄影」');
      try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
    } catch (e) {
      console.error(e);
      release();
      setErr(e?.code === 'NO_RECORDER' ? '這個瀏覽器不能錄影。請改用手機內建相機錄好，再回首頁按「選擇或拍攝影片」。' : cameraErrorMessage(e).replace('相機或姿勢模型啟動失敗', '相機啟動失敗'));
    } finally {
      opening = false; btnOpen.disabled = false; btnOpen.textContent = '開啟相機';
    }
  }

  function startRecording() {
    if (!stream || rec) return;
    setErr('');
    mime = opts.mime || pickMime(t => MediaRecorder.isTypeSupported(t));
    chunks = []; discard = false; recFrames = 0;
    try {
      rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 10_000_000 });
    } catch (e) {
      console.error(e); rec = null;
      setErr('這個瀏覽器不能用這顆相機錄影。請改用手機內建相機錄好，再回首頁按「選擇或拍攝影片」。');
      return;
    }
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    rec.onerror = (ev) => { console.error(ev.error || ev); discard = true; setErr('錄影中斷了，請再錄一次。'); stopRecording(); };
    rec.onstop = finish;
    rec.start(500);
    recT0 = performance.now();
    btnRec.hidden = true; btnStop.hidden = false; btnFlip.hidden = true; elHud.hidden = false;
    root.classList.add('recording');
    setMsg('錄影中：走到定位，站好不動 1 秒再跳；跳完回來按「停止並分析」', 'warn');
    clearInterval(tick);
    tick = setInterval(() => { elClock.textContent = ((performance.now() - recT0) / 1000).toFixed(1); }, 100);
    clearTimeout(autoStop);
    autoStop = setTimeout(stopRecording, MAX_RECORD_SEC * 1000);
  }

  function stopRecording() {
    clearInterval(tick); clearTimeout(autoStop);
    if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch { finish(); } }
  }

  function finish() {
    const r = rec; rec = null;
    if (!r) return;
    const seconds = (performance.now() - recT0) / 1000;
    const type = (r.mimeType || mime || chunks[0]?.type || 'video/webm').split(';')[0];
    const info = { recorded: true, seconds, camFps: cam.fps, camMaxFps: cam.maxFps, measuredFps: measured, frames: recFrames, width: cam.width, height: cam.height, mime: r.mimeType || mime || type, facing };
    const parts = chunks; chunks = [];
    const bad = discard;
    release();
    if (bad) return;
    const size = parts.reduce((s, b) => s + b.size, 0);
    if (!size || seconds < 1.5) { setErr('錄到的影片太短。請再錄一次：站好不動 1 秒再跳，落地站穩後再停止。'); return; }
    const file = new File(parts, `jump-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${type.includes('mp4') ? 'mp4' : 'webm'}`, { type });
    info.bytes = size;
    opts.onDone?.(file, info);
  }

  function release() {
    clearInterval(tick); clearTimeout(autoStop);
    unschedule();
    if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
    video.srcObject = null;
    try { wakeLock?.release(); } catch { /* 已釋放 */ } wakeLock = null;
    root.classList.remove('running', 'recording');
    btnRec.hidden = true; btnStop.hidden = true; btnFlip.hidden = true; elHud.hidden = true;
    elClock.textContent = '0.0';
    setMsg('');
    cam = { width: 0, height: 0, fps: 0, maxFps: 0 }; showInfo();
  }

  /** 離開這個畫面：關相機，正在錄的那段不要了。 */
  function close() {
    discard = true;
    if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch { /* 已停止 */ } }
    rec = null; chunks = [];
    release();
  }

  btnOpen.addEventListener('click', open);
  btnRec.addEventListener('click', startRecording);
  btnStop.addEventListener('click', stopRecording);
  btnFlip.addEventListener('click', async () => {
    if (!stream || rec) return;
    facing = facing === 'environment' ? 'user' : 'environment';
    try { await openCamera(); } catch (e) { console.error(e); release(); setErr(cameraErrorMessage(e).replace('相機或姿勢模型啟動失敗', '相機啟動失敗')); }
  });
  // 切到別的 App 或鎖定螢幕時相機會被系統停掉：正在錄就先收尾，回來時重新要求螢幕恆亮
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { if (rec) stopRecording(); return; }
    if (stream && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; } }
  });

  return {
    open, close, stop: stopRecording,
    get active() { return !!stream; },
    // 測試用
    get debug() { return { open: !!stream, recording: rec?.state === 'recording', cam, measured, mime, recFrames }; },
  };
}
