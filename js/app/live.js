// 即時深蹲回饋：開相機，逐格跑姿勢模型，把關節點餵給 core/live-squat.js，邊做邊顯示次數、評語與提示。
// 影像只在這台裝置上處理，不錄影、不上傳。結束時把這段時間的關節點交給呼叫端做完整分析（只有姿勢，沒有槓鈴速度）。
import { createCameraLoop, cameraErrorMessage } from './shared/camera-loop.js';
import { createLiveSquat } from '../core/live-squat.js';
import { SIDE_INDEX } from '../core/pose-metrics.js';
import { createRing } from './shared/ring.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const POOR = '角度不夠側面：次數可能不準，也不會評分';
const MAX_FRAMES = 36000;   // 約 20 分鐘（每秒 30 格）；超過就停止保留新的影格，計次照常

// 相機打不開時的說明：收進平台共用的 shared/camera-loop.js（錄垂直跳的 jump-record.js 也從這裡 import）。
export { cameraErrorMessage };

/**
 * root：#view-live；opts：{ model, onEnd(raw, info), onError(msg), target()（目標下數，沒有就 null） }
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
  // 計數環（docs/SPORTS_SCIENCE_SPEC.md A.1）：「已完成／目標下數」，中間是這一下的評語與累計分數（和離線同一套 scoreRep，門檻暫定）
  const ringHost = document.createElement('div'); ringHost.className = 'lift-live-ring'; ringHost.setAttribute('data-live-ring', '');
  stage.after(ringHost);
  const ring = createRing(ringHost, { target: opts.target?.() ?? null, size: 132, title: '完成的下數' });
  const TONE = { perfect: 'good', good: 'warn', fix: 'bad' };
  const colors = { near: css('--coral'), far: 'rgba(255,122,89,0.4)', good: css('--good'), warn: css('--warn'), bad: css('--bad') };

  let det = null, running = false;
  let frames = [], lastPose = null, points = 0, badgeTimer = 0, msgKey = '', fpsShown = 0, capped = false;
  // 開相機、逐格跑模型、螢幕恆亮、提示音與語音：平台共用的相機迴圈（R8 從這個檔案抽出去，行為不變）
  const loop = createCameraLoop({
    video, facing: 'user', model: () => opts.model?.() || 'lite',
    onCamera: (info) => { chkMirror.checked = info.facing !== 'environment'; applyMirror(); layout(); },
    onFrame, onStart: () => started(),
    onStats: (st) => { fpsShown = st.fps; elFps.textContent = `${st.fps.toFixed(0)} 格／秒・${st.msPerFrame.toFixed(0)} ms／格`; },
  });

  const setMsg = (key, text, tone = '') => { if (key === msgKey) return; msgKey = key; elMsg.textContent = text; elMsg.dataset.tone = tone; elMsg.hidden = !text; };
  const setErr = (text) => { elErr.textContent = text || ''; elErr.hidden = !text; };

  // ---------- 聲音 ----------
  function beep(freq = 880, ms = 90) { if (chkVoice.checked) loop.beep(freq, ms); }
  function say(text) { if (chkVoice.checked) loop.say(text); }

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
        ring.set(e.index, e.score.grade ? { label: e.score.word, tone: TONE[e.score.grade], points } : { sub: '只計次（角度不夠側面）' });
        elDepth.hidden = true;
        flashBadge(e.score, e.index); logRep(e);
        say(e.score.cue ? `${e.index}，${e.score.cue}` : String(e.index));
        if (det.view?.level === 'poor') setMsg('view', POOR, 'warn');
      } else if (e.type === 'lost') { setMsg('lost', '看不到全身，請退後一點，讓頭到腳都入鏡', 'warn'); elDepth.hidden = true; }
    }
  }

  function onFrame({ t, lm, world }) {
    if (!running) return;
    layout();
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
  }
  function applyMirror() { stage.classList.toggle('mirror', chkMirror.checked); }
  /** 相機與模型都好了（相機迴圈的 onStart）：清掉上一次的紀錄，開始數。 */
  function started() {
    det = createLiveSquat();
    frames = []; points = 0; capped = false; lastPose = null; msgKey = '';
    elCount.textContent = '0'; elPoints.textContent = '0'; elLog.textContent = ''; elBadge.hidden = true; elDepth.hidden = true;
    ring.setTarget(opts.target?.() ?? null); ring.set(0);
    running = true;
    elIntro.hidden = true; btnEnd.hidden = false; btnFlip.hidden = false;
    root.classList.add('running');
    setMsg('nopose', '請退後，讓頭到腳都入鏡', '');
  }

  async function start() {
    if (running || loop.starting) return;
    setErr('');
    btnStart.disabled = true; btnStart.textContent = '啟動中…';
    // 相機迴圈在點按的當下先啟動聲音和語音（iOS），再開相機、載入模型；都好了才呼叫 started() 開始數
    try {
      await loop.start();
    } catch (e) {
      console.error(e);
      release();
      setErr(cameraErrorMessage(e));
    } finally {
      btnStart.disabled = false; btnStart.textContent = '開始';
    }
  }

  function release() {
    running = false;
    loop.stop();
    clearTimeout(badgeTimer);
    root.classList.remove('running');
    elIntro.hidden = false; btnEnd.hidden = true; btnFlip.hidden = true; elBadge.hidden = true; elDepth.hidden = true;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
    elMsg.hidden = true; msgKey = '';
  }

  /** 停止相機。withResult：把這段的資料交給 onEnd。 */
  function stop(withResult = false) {
    if (!running && !loop.hasStream) return;
    const W = video.videoWidth, H = video.videoHeight;
    const dur = frames.length ? frames[frames.length - 1].t - frames[0].t : 0;
    const eng = loop.engineInfo();
    const info = { reps: det ? det.reps : [], points, fps: dur > 0 ? (frames.length - 1) / dur : 0, dropped: loop.stats().dropped, capped, delegate: eng.delegate, model: eng.model, view: det?.view || null };
    const raw = { source: 'live', width: W, height: H, fps: info.fps || 30, frames, bar: null, settings: {}, live: info };
    release();
    frames = [];
    if (withResult) opts.onEnd?.(raw, info);
  }

  btnStart.addEventListener('click', start);
  btnEnd.addEventListener('click', () => stop(true));
  btnFlip.addEventListener('click', async () => {
    if (!running) return;
    try { await loop.flip(); } catch (e) { setErr(cameraErrorMessage(e)); }
  });
  chkMirror.addEventListener('change', applyMirror);
  chkVoice.addEventListener('change', () => { if (!chkVoice.checked) loop.hush(); });
  window.addEventListener('resize', () => { if (running) { layout(); drawPose(); } });

  return {
    start, stop,
    resetEngine() { loop.resetEngine(); },
    get running() { return running; },
    // 測試用
    get debug() { return { frames: frames.length, count: det?.count ?? 0, phase: det?.phase, fps: fpsShown, view: det?.view }; },
  };
}
