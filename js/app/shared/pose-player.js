// 影片＋骨架回放（平台共用模組，只用不改）。參考 player.js（重量訓練的回放），去掉槓鈴與評分。
// 影片、覆蓋的 canvas、時間軸、播放／暫停、逐格（±1 格）、速度（0.25／0.5／1）。預設畫骨架；draw 可以再疊自己的線與標籤。
// 沒有影片（示範資料）時畫空白舞台。時間一律是「真實秒數」，慢動作影片在這裡換算成影片時間（× slow）。
import { h } from './dom.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * host：放回放的元素（會清空）
 * o：{ videoUrl（可以是 null）, width, height（影格座標的解析度）, frames: [{ t, lm }], slow = 1,
 *      draw(g, frameIndex, t, scale)：疊自己的圖（g 已經換成 CSS 像素座標；影格座標 × scale ＝ 畫面座標）,
 *      skeleton = true：要不要畫預設的骨架（false＝只有影片，給「比賽影片播放器」用）, rates = [0.25, 0.5, 1], rate = 1, label }
 * 回傳 { seek(t), play(), pause(), setRate(r), onTime(fn) → 取消函式, destroy(), get time, get frameIndex, get playing, el }
 */
export function createPosePlayer(host, o = {}) {
  const frames = o.frames || [];
  const W = o.width || 16, H = o.height || 9, slow = o.slow || 1;
  const rates = o.rates || [0.25, 0.5, 1];
  const t0 = frames[0]?.t ?? 0, t1 = Math.max(t0 + 1e-3, frames[frames.length - 1]?.t ?? 1);
  const colors = { bone: css('--coral') || '#FF7A59', joint: '#fff', text: css('--text') || '#DCE8EE' };
  let t = t0, playing = false, rate = rates.includes(o.rate) ? o.rate : (rates.includes(1) ? 1 : rates[rates.length - 1]);
  let raf = 0, lastWall = 0, destroyed = false, video = null;
  const listeners = new Set();

  host.textContent = '';
  const canvas = h('canvas', { class: 'pplayer-overlay' });
  const stage = h('div', { class: 'pplayer-stage' }, canvas);
  stage.style.aspectRatio = `${W} / ${H}`;
  if (o.videoUrl) {
    video = h('video', { class: 'pplayer-video', muted: true, playsinline: true, 'webkit-playsinline': true, preload: 'auto' });
    video.muted = true; video.playsInline = true;
    video.src = o.videoUrl;
    stage.insertBefore(video, canvas);
    video.addEventListener('ended', () => { playing = false; sync(); });
    video.addEventListener('seeked', () => { if (!playing) draw(); });
  }
  const btnPlay = h('button', { type: 'button', class: 'btn small', 'data-pp': 'play', 'aria-pressed': 'false' }, '播放');
  const btnPrev = h('button', { type: 'button', class: 'btn small', 'data-pp': 'prev', 'aria-label': '上一格' }, '◀ 1 格');
  const btnNext = h('button', { type: 'button', class: 'btn small', 'data-pp': 'next', 'aria-label': '下一格' }, '1 格 ▶');
  const seek = h('input', { type: 'range', class: 'pplayer-seek', min: String(t0), max: String(t1), step: '0.001', value: String(t0), 'aria-label': o.label ? `${o.label}的時間` : '時間' });
  const clock = h('span', { class: 'pplayer-clock' });
  const speed = h('select', { class: 'pplayer-speed', 'aria-label': '播放速度' }, rates.map(r => h('option', { value: String(r), selected: r === rate ? true : null }, `${r}×`)));
  const el = h('div', { class: 'pplayer' }, stage,
    h('div', { class: 'transport pplayer-transport' }, btnPlay, btnPrev, btnNext, seek),
    h('div', { class: 'transport wrap pplayer-transport' }, clock, h('label', { class: 'pplayer-rate' }, '速度 ', speed)));
  host.append(el);
  const g = canvas.getContext('2d');

  function frameIndex(time) {
    if (!frames.length) return -1;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t < time) lo = m + 1; else hi = m; }
    if (lo > 0 && Math.abs(frames[lo - 1].t - time) <= Math.abs(frames[lo].t - time)) lo--;
    return lo;
  }
  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = stage.clientWidth, hh = stage.clientHeight;
    if (!w || !hh) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
    draw();
  }
  function draw() {
    const cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch || destroyed) return;
    const k = canvas.width / cw;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, cw, ch);
    const s = cw / W;
    if (!video) {
      // 示範資料：空白舞台（和 player.js 相同的底色與格線）
      g.fillStyle = '#0B151D'; g.fillRect(0, 0, cw, ch);
      g.strokeStyle = 'rgba(29,50,67,0.7)'; g.lineWidth = 1;
      for (let x = 0; x < cw; x += 36) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, ch); g.stroke(); }
      for (let y = 0; y < ch; y += 36) { g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(cw, y + 0.5); g.stroke(); }
    }
    const fi = frameIndex(t), fr = fi >= 0 ? frames[fi] : null;
    if (o.skeleton !== false && fr?.lm) {
      const lm = fr.lm;
      g.lineCap = 'round'; g.strokeStyle = colors.bone; g.lineWidth = 3;
      for (const [a, b] of BONES) {
        if (!lm[a] || !lm[b] || lm[a][3] < 0.2 || lm[b][3] < 0.2) continue;
        g.beginPath(); g.moveTo(lm[a][0] * s, lm[a][1] * s); g.lineTo(lm[b][0] * s, lm[b][1] * s); g.stroke();
      }
      g.fillStyle = colors.joint;
      for (const j of [11, 12, 23, 24, 25, 26, 27, 28, 15, 16]) { const p = lm[j]; if (!p || p[3] < 0.2) continue; g.beginPath(); g.arc(p[0] * s, p[1] * s, 3, 0, Math.PI * 2); g.fill(); }
    }
    if (o.draw) { g.save(); try { o.draw(g, fi, t, s); } catch (e) { console.error(e); } g.restore(); }
  }
  function setTime(time, fromVideo = false) {
    t = Math.max(t0, Math.min(t1, time));
    seek.value = String(t);
    clock.textContent = `${t.toFixed(2)} / ${t1.toFixed(2)} 秒`;
    if (video && !fromVideo) { try { video.currentTime = t * slow; } catch { /* 還不能 seek */ } }
    draw();
    for (const fn of listeners) { try { fn(t, frameIndex(t)); } catch (e) { console.error(e); } }
  }
  function loop(now) {
    if (destroyed) return;
    if (playing) {
      if (video) setTime(video.currentTime / slow, true);
      else {
        const dt = (now - lastWall) / 1000; lastWall = now;
        let nt = t + dt * rate;
        if (nt >= t1) { nt = t1; playing = false; sync(); }
        setTime(nt, true);
      }
    }
    raf = requestAnimationFrame(loop);
  }
  function sync() { btnPlay.textContent = playing ? '暫停' : '播放'; btnPlay.setAttribute('aria-pressed', playing ? 'true' : 'false'); }
  async function play() {
    if (destroyed) return;
    if (t >= t1 - 0.02) setTime(t0);
    playing = true; lastWall = performance.now();
    if (video) { video.playbackRate = rate; try { await video.play(); } catch { playing = false; } }
    sync();
  }
  function pause() { playing = false; if (video) { try { video.pause(); } catch { /* 忽略 */ } } sync(); }
  function step(d) {
    pause();
    const i = frameIndex(t);
    if (i < 0) return;
    const j = Math.max(0, Math.min(frames.length - 1, i + d));
    setTime(frames[j].t);
  }
  function setRate(r) {
    const v = Number(r);
    if (!(v > 0)) return;
    rate = v; speed.value = String(v);
    if (video) video.playbackRate = v;
  }
  btnPlay.addEventListener('click', () => (playing ? pause() : play()));
  btnPrev.addEventListener('click', () => step(-1));
  btnNext.addEventListener('click', () => step(1));
  seek.addEventListener('input', () => { pause(); setTime(Number(seek.value)); });
  speed.addEventListener('change', () => setRate(speed.value));
  const ro = new ResizeObserver(resize); ro.observe(stage);
  raf = requestAnimationFrame(loop);
  setTime(t0);
  sync();

  return {
    el,
    seek(time) { pause(); setTime(time); },
    play, pause, setRate,
    step,
    onTime(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    redraw: draw,
    get time() { return t; },
    get frameIndex() { return frameIndex(t); },
    get playing() { return playing; },
    get rate() { return rate; },
    destroy() {
      if (destroyed) return;
      destroyed = true; cancelAnimationFrame(raf); ro.disconnect(); pause(); listeners.clear();
      if (video) { video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ } video.remove(); }
      el.remove();
    },
  };
}
