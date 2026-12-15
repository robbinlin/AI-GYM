// 即時深蹲回饋：開相機，逐格跑姿勢模型，把關節點餵給 core/live-squat.js，邊做邊顯示次數、評語與提示。
// 影像只在這台裝置上處理，不錄影、不上傳。結束時把這段時間的關節點交給呼叫端做完整分析（只有姿勢，沒有槓鈴速度）。
import { createPoseEngine } from './pose-engine.js';
import { createLiveSquat } from '../core/live-squat.js';
import { SIDE_INDEX } from '../core/pose-metrics.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const POOR = '角度不夠側面：次數可能不準，也不會評分';
const MAX_FRAMES = 36000;   // 約 20 分鐘（每秒 30 格）；超過就停止保留新的影格，計次照常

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
 * root：#view-live；opts：{ model, onEnd(raw, info), onError(msg) }
 * 回傳 { start(), stop(), running }
 */
export function createLiveView(root, opts = {}) {
  const $ = s => root.querySelector(s);
  const video = $('[data-live-video]'), canvas = $('[data-live-canvas]'), stage = $('[data-live-stage]');
  const elCount = $('[data-live-count]'), elPoints = $('[data-live-points]'), elMsg = $('[data-live-msg]'), elBadge = $('[data-live-badge]');
  const elLog = $('[data-live-log]'), elFps = $('[data-live-fps]'), elErr = $('[data-live-error]');
  const btnStart = $('[data-live-start]'), btnEnd = $('[data-live-end]'), btnFlip = $('[data-live-flip]');
  const chkVoice = $('[data-live-voice]'), chkMirror = $('[data-live-mirror]');
  const elIntro = $('[data-live-intro]'), elDepth = $('[data-live-depth]');
  const ctx = canvas.getContext('2d');
  const colors = { near: css('--coral'), far: 'rgba(255,122,89,0.4)', good: css('--good'), warn: css('--warn'), bad: css('--bad') };

  let stream = null, engine = null, det = null, running = false, starting = false, facing = 'user';
  let frames = [], t0 = 0, lastVideoTime = -1, raf = 0, vfc = 0, lastPose = null, points = 0, badgeTimer = 0, msgKey = '';
  let fpsN = 0, fpsT = 0, fpsShown = 0, detectMs = 0, wakeLock = null, audio = null, dropped = 0, capped = false;

  const setMsg = (key, text, tone = '') => { if (key === msgKey) return; msgKey = key; elMsg.textContent = text; elMsg.dataset.tone = tone; elMsg.hidden = !text; };
  const setErr = (text) => { elErr.textContent = text || ''; elErr.hidden = !text; };

  // ---------- 聲音 ----------
  function beep(freq = 880, ms = 90) {
    if (!audio || !chkVoice.checked) return;
    try {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
      const t = audio.currentTime; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.start(t); o.stop(t + ms / 1000 + 0.02);
    } catch { /* 沒有聲音也能用 */ }
  }
  function say(text) {
    if (!chkVoice.checked || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-TW'; u.rate = 1.15;
      window.speechSynthesis.speak(u);
    } catch { /* 沒有語音也能用 */ }
  }

  // ---------- 畫面 ----------
  function layout() {
    const W = video.videoWidth, H = video.videoHeight;
    if (!W || !H) return;
    stage.style.aspectRatio = `${W} / ${H}`;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(stage.clientWidth * dpr), h = Math.round(stage.clientHeight * dpr);
    if (w && h && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; }
  }
  function drawPose() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const lm = lastPose; if (!lm) return;
    const sx = canvas.width / video.videoWidth, sy = canvas.height / video.videoHeight;
    const side = det?.view ? SIDE_INDEX[det.view.side] : null;
    const near = new Set(side ? Object.values(side) : []);
    const k = canvas.width / Math.max(1, stage.clientWidth);
    ctx.lineCap = 'round';
    for (const [a, b] of BONES) {
      const p = lm[a], q = lm[b];
      if (p[3] < 0.35 || q[3] < 0.35) continue;
      const isNear = !side || (near.has(a) && near.has(b));
      ctx.strokeStyle = isNear ? colors.near : colors.far; ctx.lineWidth = (isNear ? 4 : 2.5) * k;
      ctx.beginPath(); ctx.moveTo(p[0] * sx, p[1] * sy); ctx.lineTo(q[0] * sx, q[1] * sy); ctx.stroke();
    }
    if (side) {
      for (const j of [side.hip, side.kn, side.ank, side.sh]) {
        const p = lm[j]; if (!p || p[3] < 0.35) continue;
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p[0] * sx, p[1] * sy, 4.5 * k, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  function flashBadge(score, index) {
    clearTimeout(badgeTimer);
    elBadge.textContent = '';
    const tone = score.grade ? ({ perfect: 'good', good: 'warn', fix: 'bad' })[score.grade] : '';
    elBadge.dataset.tone = tone;
    const b = document.createElement('b'); b.textContent = score.grade ? `${score.word}  +${score.points}` : `第 ${index} 下`;
    elBadge.append(b);
    if (score.cue) { const s = document.createElement('span'); s.textContent = score.cue; elBadge.append(s); }
    elBadge.hidden = false;
    badgeTimer = setTimeout(() => { elBadge.hidden = true; }, 2200);
  }
  function logRep(e) {
    const li = document.createElement('li');
    const tone = e.score.grade ? ({ perfect: 'good', good: 'warn', fix: 'bad' })[e.score.grade] : '';
    const head = document.createElement('span'); head.className = 'flag ' + tone;
    head.textContent = `第 ${e.index} 下　${e.score.grade ? `${e.score.word} ${e.score.score} 分` : '只計次（角度不夠側面，沒有評分）'}`;
    li.append(head);
    if (e.score.cue) { const c = document.createElement('small'); c.textContent = e.score.cue; li.append(c); }
    elLog.prepend(li);
  }

  // ---------- 事件 ----------
  function handle(ev) {
    for (const e of ev) {
      if (e.type === 'ready') { if (e.view?.level === 'poor') setMsg('ready', '可以開始了。' + POOR, 'warn'); else setMsg('ready', '可以開始了', 'good'); say('可以開始'); }
      else if (e.type === 'view') { if (det.phase !== 'search') { if (e.view.level === 'poor') setMsg('view', POOR, 'warn'); else if (msgKey === 'view') setMsg('', '', ''); } }
      else if (e.type === 'down') { elDepth.hidden = true; if (det.view?.level === 'poor') setMsg('view', POOR, 'warn'); else setMsg('down', '', ''); }
      else if (e.type === 'depth') { elDepth.hidden = false; beep(990, 110); }
      else if (e.type === 'rep') {
        points += e.score.points || 0;
        elCount.textContent = String(e.index); elPoints.textContent = String(points);
        elDepth.hidden = true;
        flashBadge(e.score, e.index); logRep(e);
        say(e.score.cue ? `${e.index}，${e.score.cue}` : String(e.index));
        if (det.view?.level === 'poor') setMsg('view', POOR, 'warn');
      } else if (e.type === 'lost') { setMsg('lost', '看不到全身，請退後一點，讓頭到腳都入鏡', 'warn'); elDepth.hidden = true; }
    }
  }

  function onFrame() {
    if (!running) return;
    schedule();
    if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    layout();
    const now = performance.now(), t = (now - t0) / 1000;
    let r = null;
    try { r = engine.detect(video, now - t0); } catch { dropped++; }
    detectMs += performance.now() - now;
    const W = video.videoWidth, H = video.videoHeight;
    const lm = r ? r.lm.map(p => [p.x * W, p.y * H, p.z, p.v]) : null;
    const world = r?.world ? r.world.map(p => [p.x, p.y, p.z]) : null;
    lastPose = lm;
    const f = { t, lm, world };
    if (frames.length < MAX_FRAMES) frames.push(f); else capped = true;
    const ev = det.push(f);
    if (ev.length) handle(ev);
    if (det.phase === 'search') {
      if (!lm) setMsg('nopose', '請退後，讓頭到腳都入鏡', '');
      else if (msgKey !== 'lost') setMsg('stand', '側身站直，準備開始', '');
    }
    drawPose();
    fpsN++;
    if (now - fpsT > 1000) { fpsShown = fpsN * 1000 / (now - fpsT); elFps.textContent = `${fpsShown.toFixed(0)} 格／秒・${(detectMs / fpsN).toFixed(0)} ms／格`; fpsN = 0; fpsT = now; detectMs = 0; }
  }
  function schedule() {
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onFrame);
  }

  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { code: 'NO_CAMERA_API' });
    if (stream) for (const tr of stream.getTracks()) tr.stop();
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    video.srcObject = stream;
    await video.play();
    const set = stream.getVideoTracks()[0]?.getSettings?.() || {};
    if (set.facingMode) facing = set.facingMode;
    chkMirror.checked = facing !== 'environment';
    applyMirror();
    layout();
  }
  function applyMirror() { stage.classList.toggle('mirror', chkMirror.checked); }

  async function start() {
    if (running || starting) return;
    starting = true; setErr('');
    btnStart.disabled = true; btnStart.textContent = '啟動中…';
    // 聲音和語音要在點按的當下先啟動一次，之後才播得出來（iOS）
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); } catch { audio = null; }
    try { if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch { /* 沒有語音 */ }
    try {
      await openCamera();
      engine = engine || await createPoseEngine({ model: opts.model?.() || 'lite', mode: 'VIDEO' });
      det = createLiveSquat();
      frames = []; points = 0; dropped = 0; capped = false; lastPose = null; lastVideoTime = -1; msgKey = '';
      elCount.textContent = '0'; elPoints.textContent = '0'; elLog.textContent = ''; elBadge.hidden = true; elDepth.hidden = true;
      t0 = performance.now(); fpsT = t0; fpsN = 0; detectMs = 0;
      running = true;
      elIntro.hidden = true; btnEnd.hidden = false; btnFlip.hidden = false;
      root.classList.add('running');
      setMsg('nopose', '請退後，讓頭到腳都入鏡', '');
      try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
      schedule();
    } catch (e) {
      console.error(e);
      release();
      setErr(cameraErrorMessage(e));
    } finally {
      starting = false; btnStart.disabled = false; btnStart.textContent = '開始';
    }
  }

  function release() {
    running = false;
    cancelAnimationFrame(raf);
    if (vfc && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(vfc);
    clearTimeout(badgeTimer);
    if (stream) { for (const tr of stream.getTracks()) tr.stop(); stream = null; }
    video.srcObject = null;
    try { wakeLock?.release(); } catch { /* 已釋放 */ } wakeLock = null;
    try { window.speechSynthesis?.cancel(); } catch { /* 沒有語音 */ }
    root.classList.remove('running');
    elIntro.hidden = false; btnEnd.hidden = true; btnFlip.hidden = true; elBadge.hidden = true; elDepth.hidden = true;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
    elMsg.hidden = true; msgKey = '';
  }

  /** 停止相機。withResult：把這段的資料交給 onEnd。 */
  function stop(withResult = false) {
    if (!running && !stream) return;
    const W = video.videoWidth, H = video.videoHeight;
    const dur = frames.length ? frames[frames.length - 1].t - frames[0].t : 0;
    const info = { reps: det ? det.reps : [], points, fps: dur > 0 ? (frames.length - 1) / dur : 0, dropped, capped, delegate: engine?.delegate, model: engine?.model, view: det?.view || null };
    const raw = { source: 'live', width: W, height: H, fps: info.fps || 30, frames, bar: null, settings: {}, live: info };
    release();
    frames = [];
    if (withResult) opts.onEnd?.(raw, info);
  }

  btnStart.addEventListener('click', start);
  btnEnd.addEventListener('click', () => stop(true));
  btnFlip.addEventListener('click', async () => {
    if (!running) return;
    facing = facing === 'environment' ? 'user' : 'environment';
    try { await openCamera(); } catch (e) { setErr(cameraErrorMessage(e)); }
  });
  chkMirror.addEventListener('change', applyMirror);
  chkVoice.addEventListener('change', () => { if (!chkVoice.checked) { try { window.speechSynthesis?.cancel(); } catch { /* 沒有語音 */ } } });
  window.addEventListener('resize', () => { if (running) { layout(); drawPose(); } });
  // 回到這個分頁時重新要求螢幕恆亮
  document.addEventListener('visibilitychange', async () => { if (running && document.visibilityState === 'visible' && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; } } });

  return {
    start, stop,
    resetEngine() { try { engine?.close(); } catch { /* 已關閉 */ } engine = null; },
    get running() { return running; },
    // 測試用
    get debug() { return { frames: frames.length, count: det?.count ?? 0, phase: det?.phase, fps: fpsShown, view: det?.view }; },
  };
}
