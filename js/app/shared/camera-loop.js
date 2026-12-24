// 相機迴圈（平台共用模組，只用不改）：開相機、逐格跑姿勢模型、螢幕恆亮、提示音與語音（zh-TW）。
// 從 live.js（即時深蹲回饋）抽出來；影像只在這台裝置上處理，不錄影、不上傳。
import { createPoseEngine } from '../pose-engine.js';

/** 相機打不開時給使用者看的說明。 */
export function cameraErrorMessage(e) {
  const n = e?.name || '';
  if (e?.code === 'POSE_MODEL_MISSING') return '即時模式需要姿勢模型。請先在首頁下方載入模型檔，再回來開始。';
  if (e?.code === 'NO_CAMERA_API') return '這個瀏覽器或檢視環境不能開相機。請用手機的 Safari 或 Chrome 直接開啟網站（網址要是 https）。';
  if (n === 'NotAllowedError' || n === 'SecurityError') return '沒有取得相機權限。請在瀏覽器的網站設定裡允許使用相機，再按一次「開始」。';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return '找不到可用的相機。';
  if (n === 'NotReadableError' || n === 'AbortError') return '相機正被其他 App 使用，或暫時無法啟動。請關掉其他使用相機的 App 再試一次。';
  return '相機或姿勢模型啟動失敗：' + (e?.message || '未知的原因');
}

/**
 * o：{
 *   video：<video> 元素（相機畫面接到這裡）
 *   model = 'lite'：字串或回傳字串的函式（每次 start 時讀）
 *   facing = 'environment'：'environment'（後鏡頭）｜'user'（前鏡頭）
 *   onFrame({ t, lm, world, width, height })：每一格（t：從 start 起算的秒數；lm：33 個 [x_px, y_px, z, vis] 或 null）
 *   onError(e, message)：開相機或模型失敗（message 是 cameraErrorMessage 的白話說明）；start 也會丟出同一個錯誤
 *   onCamera(info)：相機畫面接上之後（開始與換鏡頭時；info：{ facing, width, height }）
 *   onStart(info)、onStop()：開始（相機與模型都好了）與停止時；onStats(stats)：每秒一次
 *   stopOnView：畫面名稱；平台切到別的畫面（motionlab:view 事件）時自動停止。不給就由呼叫端自己停
 *   constraints：getUserMedia 的 video 設定（預設 1280×720、30 fps）
 * }
 * 回傳 { start(), stop(), flip(), resetEngine(), beep(freq, ms), say(text), get running, get facing, fps(), stats(), engineInfo() }
 */
export function createCameraLoop(o = {}) {
  const video = o.video;
  let facing = o.facing || 'environment';
  let stream = null, engine = null, running = false, starting = false, t0 = 0, lastVideoTime = -1, raf = 0, vfc = 0;
  let fpsN = 0, fpsT = 0, fpsShown = 0, detectMs = 0, msShown = 0, wakeLock = null, audio = null, dropped = 0;

  // ---------- 聲音 ----------
  function beep(freq = 880, ms = 90) {
    if (!audio) return;
    try {
      const osc = audio.createOscillator(), gain = audio.createGain();
      osc.frequency.value = freq; osc.connect(gain); gain.connect(audio.destination);
      const t = audio.currentTime; gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01); gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      osc.start(t); osc.stop(t + ms / 1000 + 0.02);
    } catch { /* 沒有聲音也能用 */ }
  }
  function say(text) {
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-TW'; u.rate = 1.15;
      window.speechSynthesis.speak(u);
    } catch { /* 沒有語音也能用 */ }
  }
  function hush() { try { window.speechSynthesis?.cancel(); } catch { /* 沒有語音 */ } }

  // ---------- 迴圈 ----------
  function onVideoFrame() {
    if (!running) return;
    schedule();
    if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    const now = performance.now(), t = (now - t0) / 1000;
    let r = null;
    try { r = engine.detect(video, now - t0); } catch { dropped++; }
    detectMs += performance.now() - now;
    const W = video.videoWidth, H = video.videoHeight;
    const lm = r ? r.lm.map(p => [p.x * W, p.y * H, p.z, p.v]) : null;
    const world = r?.world ? r.world.map(p => [p.x, p.y, p.z]) : null;
    try { o.onFrame?.({ t, lm, world, width: W, height: H, now }); } catch (e) { console.error(e); }
    fpsN++;
    if (now - fpsT > 1000) { fpsShown = fpsN * 1000 / (now - fpsT); msShown = detectMs / fpsN; fpsN = 0; fpsT = now; detectMs = 0; o.onStats?.(stats()); }
  }
  function schedule() {
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVideoFrame);
    else raf = requestAnimationFrame(onVideoFrame);
  }

  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { code: 'NO_CAMERA_API' });
    if (stream) for (const tr of stream.getTracks()) tr.stop();
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(o.constraints || {}) } });
    video.srcObject = stream;
    await video.play();
    const set = stream.getVideoTracks()[0]?.getSettings?.() || {};
    if (set.facingMode) facing = set.facingMode;
    try { o.onCamera?.({ facing, width: video.videoWidth, height: video.videoHeight }); } catch (e) { console.error(e); }
  }

  /** 開始（要在使用者點按的當下呼叫：聲音和語音要先啟動一次才播得出來，iOS）。失敗時釋放相機並丟出錯誤。 */
  async function start() {
    if (running || starting) return false;
    starting = true;
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); } catch { audio = null; }
    try { if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch { /* 沒有語音 */ }
    try {
      await openCamera();
      const model = typeof o.model === 'function' ? o.model() : o.model;
      engine = engine || await createPoseEngine({ model: model || 'lite', mode: 'VIDEO' });
      dropped = 0; lastVideoTime = -1;
      t0 = performance.now(); fpsT = t0; fpsN = 0; detectMs = 0; fpsShown = 0; msShown = 0;
      running = true;
      try { o.onStart?.({ facing, width: video.videoWidth, height: video.videoHeight }); } catch (e) { console.error(e); }
      try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
      if (running) schedule();
      return true;
    } catch (e) {
      release();
      try { o.onError?.(e, cameraErrorMessage(e)); } catch (err) { console.error(err); }
      throw e;
    } finally {
      starting = false;
    }
  }
  function release() {
    const was = running || !!stream;
    running = false;
    cancelAnimationFrame(raf);
    if (vfc && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(vfc);
    if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
    video.srcObject = null;
    try { wakeLock?.release(); } catch { /* 已釋放 */ } wakeLock = null;
    hush();
    return was;
  }
  /** 停止相機（可以重複呼叫）。 */
  function stop() { if (release()) { try { o.onStop?.(); } catch (e) { console.error(e); } } }
  /** 換前後鏡頭（執行中才有作用）。 */
  async function flip() {
    if (!running) return;
    facing = facing === 'environment' ? 'user' : 'environment';
    await openCamera();
  }

  // 回到這個分頁時重新要求螢幕恆亮
  document.addEventListener('visibilitychange', async () => { if (running && document.visibilityState === 'visible' && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; } } });
  // 離開畫面自動關相機
  if (o.stopOnView) window.addEventListener('motionlab:view', (e) => { if (e.detail !== o.stopOnView) stop(); });

  function stats() { return { fps: fpsShown, msPerFrame: msShown, dropped, delegate: engine?.delegate, model: engine?.model }; }
  return {
    start, stop, flip, beep, say, hush,
    resetEngine() { try { engine?.close(); } catch { /* 已關閉 */ } engine = null; },
    get running() { return running; },
    get starting() { return starting; },
    get facing() { return facing; },
    get hasStream() { return !!stream; },
    fps: () => fpsShown,
    stats,
    engineInfo: () => ({ delegate: engine?.delegate, model: engine?.model }),
  };
}
