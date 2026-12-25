// 即時計次（規格 M5）：開相機、逐格餵給測驗的逐格版本；每一下提示音與報數，無效時說原因；
// 坐站與單腳站立有倒數與結束提示。影像只在這台裝置上處理，不錄影、不上傳。停止後可以看完整的離線分析（事後修正）。
import { h } from './shared/dom.js';
import { createCameraLoop } from './shared/camera-loop.js';
import { createCounter } from '../sports/fitness/index.js';
import { analyzeView } from '../sports/fitness/common.js';
import { REASON_TEXT, TEST_NAME } from '../sports/fitness/records.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
const SAY = { shallow: '不夠低', no_lockout: '沒撐直', sag: '腰塌了', pike: '屁股太高', chin_low: '下巴沒過槓', no_hang: '沒放到底', not_upright: '沒站直', no_sit: '沒坐回去' };

/** deps：{ model(), settings(), onResult({ raw, auto, opts }) } */
export function createLiveView(ctx, deps) {
  const video = h('video', { class: 'fitness-live-video', id: 'fitness-live-video', muted: true, playsinline: true, autoplay: true });
  video.muted = true; video.playsInline = true;
  const overlay = h('canvas', { class: 'fitness-live-overlay' });
  const stage = h('div', { class: 'fitness-live-stage', id: 'fitness-live-stage' }, video, overlay);
  const num = h('p', { class: 'fitness-live-num', id: 'fitness-live-num', 'aria-live': 'polite', text: '—' });
  const sub = h('p', { class: 'fitness-live-sub', id: 'fitness-live-sub' });
  const msg = h('p', { class: 'fitness-live-msg', id: 'fitness-live-msg', role: 'status' });
  const log = h('ol', { class: 'fitness-live-log', id: 'fitness-live-log' });
  const title = h('h2', { id: 'fitness-live-title', text: '即時計次' });
  const btnStart = h('button', { type: 'button', class: 'btn primary', id: 'fitness-live-start' }, '開始');
  const btnStop = h('button', { type: 'button', class: 'btn', id: 'fitness-live-stop', disabled: true }, '停止');
  const btnFlip = h('button', { type: 'button', class: 'btn ghost', id: 'fitness-live-flip' }, '換鏡頭');
  const btnResult = h('button', { type: 'button', class: 'btn', id: 'fitness-live-result', hidden: true }, '看完整的分析結果');
  const el = h('section', { id: 'view-fitness-live' },
    h('div', { class: 'card fitness-card' }, title,
      h('p', { class: 'fine', text: '把手機固定好、照「怎麼拍」的角度擺放，按「開始」之後走到定位。影像只在這台裝置上處理，不錄影、不上傳。' }),
      stage, num, sub, msg,
      h('div', { class: 'actions' }, btnStart, btnStop, btnFlip, btnResult), log,
      h('p', { class: 'fine', text: '即時的次數是邊拍邊算的；停止後按「看完整的分析結果」，會用整段的資料重新判斷一次（可能和即時的次數差一點），也可以手動改判。' })));
  ctx.registerView('fitness-live', el);
  const g = overlay.getContext('2d');
  let test = null, counter = null, pending = [], started = false, countdownTimer = 0, W = 0, H = 0, endAt = NaN, tick = 0, lastSay = 0;
  const loop = createCameraLoop({
    video, model: () => deps.model(), stopOnView: 'fitness-live',
    onFrame: (f) => onFrame(f),
    onError: (e, text) => { msg.textContent = text; sync(); },
    onCamera: (info) => { stage.classList.toggle('mirror', info.facing === 'user'); },
    onStop: () => { sync(); },
  });
  const add = (text, cls = '') => { log.prepend(h('li', { class: cls, text })); while (log.children.length > 40) log.lastChild.remove(); };
  function sync() {
    btnStart.disabled = loop.running || loop.starting;
    btnStop.disabled = !loop.running && !countdownTimer;
    btnResult.hidden = !(counter && counter.frames.length > 10 && !loop.running);
  }

  function open(t) {
    test = t; counter = null; pending = []; started = false; endAt = NaN; tick = 0;
    title.textContent = `即時計次：${TEST_NAME[t]}`;
    num.textContent = '—'; sub.textContent = ''; log.textContent = '';
    msg.textContent = t === 'sts30' ? '按「開始」後倒數 3 秒。坐好、雙手交叉抱胸；第一次起身時開始計時 30 秒。' : t === 'sls' ? '按「開始」後倒數 3 秒。雙腳站好，再抬起一腳；放下時會報秒數。' : '按「開始」，走到定位，從手臂伸直開始。每一下有效會報數，無效會說原因。';
    ctx.show('fitness-live');
    sync();
  }
  btnStart.addEventListener('click', async () => {
    if (loop.running || loop.starting) return;
    log.textContent = ''; counter = null; pending = []; started = false; endAt = NaN; tick = 0;
    try { await loop.start(); } catch { sync(); return; }
    sync();
    if (test === 'sts30' || test === 'sls') {
      let n = 3; num.textContent = String(n); loop.say(String(n)); loop.beep(660, 120);
      countdownTimer = setInterval(() => {
        n--;
        if (n > 0) { num.textContent = String(n); loop.say(String(n)); loop.beep(660, 120); return; }
        clearInterval(countdownTimer); countdownTimer = 0;
        num.textContent = test === 'sls' ? '0.0' : '0'; loop.beep(990, 250); loop.say(test === 'sls' ? '開始，抬起一腳' : '開始');
        started = true; sync();
      }, 1000);
    } else { started = true; num.textContent = '0'; }
  });
  btnStop.addEventListener('click', () => stop());
  btnFlip.addEventListener('click', () => loop.flip());
  btnResult.addEventListener('click', () => {
    if (!counter) return;
    const opts = { width: W, height: H, ...deps.analyzeOpts(test) };
    deps.onResult({ raw: { frames: counter.frames, width: W, height: H, url: null, slow: 1, fps: null, live: true }, auto: counter.result(opts), opts });
  });
  function stop() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    loop.stop(); started = false; sync();
  }

  function makeCounter() {
    const st = deps.settings(test);
    const view = analyzeView(pending.filter(f => f.lm));
    const o = { side: view?.side || 'L', front: view ? view.yawDeg > 55 : false, knees: st.knees === 'yes', limit: Number(st.limit) || 60, handsRule: !!st.handsRule };
    counter = createCounter(test, o);
    const evs = [];
    for (const f of pending) evs.push(...counter.push(f));
    pending = [];
    for (const e of evs) handle(e);
  }
  function onFrame(f) {
    W = f.width; H = f.height;
    drawSkeleton(f.lm);
    if (!started) return;
    const fr = { t: f.t, lm: f.lm, world: f.world };
    if (!counter) { pending.push(fr); if (pending.length >= 12) makeCounter(); return; }
    for (const e of counter.push(fr)) handle(e);
    if (test === 'sls' && counter.lifted) num.textContent = counter.seconds.toFixed(1);
    if (test === 'sts30' && Number.isFinite(endAt)) {
      const left = Math.max(0, endAt - f.t);
      sub.textContent = `還有 ${left.toFixed(0)} 秒`;
      if (left <= 5.5 && Math.ceil(left) !== tick && left > 0) { tick = Math.ceil(left); if (tick <= 5) loop.beep(520, 60); }
    }
  }
  function handle(e) {
    if (e.type === 'start') { endAt = e.t + 30; add('開始計時 30 秒'); }
    if (e.type === 'rep') {
      if (e.valid) { num.textContent = String(e.count); loop.beep(880, 90); loop.say(String(e.count)); add(`第 ${e.count} 下${e.rule === 'last_half' ? '（30 秒到時已站起超過一半）' : ''}`, 'good'); }
      else { const why = e.reasons.map(r => REASON_TEXT[r] || r).join('、'); const now = performance.now(); loop.beep(330, 160); if (now - lastSay > 800) { loop.say(e.reasons.map(r => SAY[r] || REASON_TEXT[r]).join('，')); lastSay = now; } add(`無效：${why}`, 'bad'); }
      sub.textContent = e.attempts != null ? `共嘗試 ${e.attempts} 次` : sub.textContent;
    }
    if (e.type === 'revoke') { num.textContent = String(e.count); loop.say(SAY[e.reason]); add(`前一下不算：${REASON_TEXT[e.reason]}`, 'bad'); }
    if (e.type === 'end') { num.textContent = String(e.count); loop.beep(990, 400); loop.say(`時間到，${e.count} 下`); add(`時間到：${e.count} 下`); sub.textContent = '時間到'; stop(); }
    if (e.type === 'lift') { loop.beep(880, 90); add(`${e.side === 'L' ? '左腳' : '右腳'}抬起，開始計時`); }
    if (e.type === 'tick' && e.seconds % 10 === 0) loop.say(`${e.seconds} 秒`);
    if (e.type === 'stop') { num.textContent = e.seconds.toFixed(1); loop.beep(440, 300); loop.say(`${e.seconds.toFixed(1)} 秒`); add(`放下：${e.seconds.toFixed(1)} 秒${e.reason === 'time_limit' ? '（到達時間上限）' : ''}`); }
  }
  function drawSkeleton(lm) {
    const cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (overlay.width !== Math.round(cw * dpr)) { overlay.width = Math.round(cw * dpr); overlay.height = Math.round(ch * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, cw, ch);
    if (!lm || !W) return;
    const k = Math.min(cw / W, ch / H), ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
    g.strokeStyle = '#FF7A59'; g.lineWidth = 3; g.lineCap = 'round';
    for (const [a, b] of BONES) { if (lm[a][3] < 0.3 || lm[b][3] < 0.3) continue; g.beginPath(); g.moveTo(ox + lm[a][0] * k, oy + lm[a][1] * k); g.lineTo(ox + lm[b][0] * k, oy + lm[b][1] * k); g.stroke(); }
  }
  return {
    open, stop, el,
    resetEngine: () => loop.resetEngine(),
    get running() { return loop.running; },
    get state() { return { test, running: loop.running, hasStream: loop.hasStream, count: counter?.count ?? null, frames: counter?.frames.length ?? pending.length }; },
  };
}
