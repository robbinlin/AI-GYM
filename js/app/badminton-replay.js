// 回合重播畫面：3D（或沒有 WebGL 時的 2D 俯視）＋時間軸、速度、上一拍／下一拍、整個回合的球路、視角、跟著影片。
// 資料一律來自 replay.js 的 buildReplay；這裡只管播放時鐘與按鈕。
// 「跟著影片」：重播的時間＝影片時間 − 第 1 拍的擊球時刻（只有每一拍都有時刻時才能用）。
import { buildReplay } from '../sports/badminton/replay.js';
import { scoreTimeline, setScoreStr, serverInfoStr } from '../sports/badminton/rules.js';
import { createBmViewer, createBm2d, PRESETS } from './badminton-viewer3d.js';
import { $, $$, h, clock, num, playerShort, teamName } from './badminton-dom.js';

const RATES = [0.25, 0.5, 1, 2];

/** app：{ match, videoUrl()（目前影片的 blob 網址｜null）, isDemo(), back(), forceNoGL } */
export function createReplayView(app) {
  const R = { i: null, rp: null, viewer: null, t: 0, playing: false, rate: 0.5, raf: 0, last: 0, follow: false, showAll: false, preset: 'us', ac: null };
  const host = $('#bm-3d');
  const video = $('#bm-replay-video');

  function names(m) {
    const o = {};
    for (const team of ['Us', 'Opp']) for (const p of (team === 'Us' ? m.meta.us : m.meta.opp).players) o[`${team}_${p.id}`] = `${team === 'Us' ? '我' : '對'}${p.id}${p.name ? ' ' + p.name : ''}`;
    return o;
  }

  function open(i) {
    close();
    const m = app.match;
    R.i = i; R.t = 0; R.playing = false;
    R.ac = new AbortController();
    const rp = buildReplay(m, i);
    R.rp = rp;
    const tl = scoreTimeline(m)[i], r = m.rallies[i];
    $('#bm-rp-title').textContent = `${r.id} 回合重播`;
    // 自動分析的紀錄有量到的球員位置（match.track）：3D 重播用量到的位置，說明文字跟著改
    const cap = $('#bm-rp-caption'); cap.dataset.base ??= cap.textContent;
    cap.textContent = m.track ? '球員位置是從影片量到的（量不到的時段依區域補上）；球的弧線依球種推估，不是量測到的軌跡。' : cap.dataset.base;
    $('#bm-rp-eyebrow').textContent = '';
    $('#bm-rp-eyebrow').append(...[
      h('span', {}, setScoreStr(tl)), h('span', {}, `發球 ${serverInfoStr(tl) || '未知'}`), h('span', {}, `${rp.shots.length} 拍`),
      r.winner ? h('b', {}, `${teamName(m, r.winner)}得分`) : null,
      app.isDemo() ? h('b', { class: 'bm-sim' }, '模擬資料') : null].filter(Boolean));
    $('#bm-rp-msg').hidden = true;
    if (!rp.ok) { const msg = $('#bm-rp-msg'); msg.hidden = false; msg.textContent = rp.reason || '這個回合無法重播。'; }
    const gl = !app.forceNoGL && createBmViewer(host, { names: names(m), onPreset: (p) => markPreset(p) });
    R.viewer = gl || createBm2d(host, { onPreset: (p) => markPreset(p) });
    $('#bm-rp-2d-note').hidden = !!gl;
    $('#bm-rp-presets').hidden = !gl;
    $('#bm-rp-drag-note').hidden = !gl;
    R.viewer.setReplay(rp);
    R.viewer.setShowAll(R.showAll);
    if (gl) R.viewer.setPreset(R.preset);
    // 影片同步：有影片、而且每一拍都有擊球時刻
    const url = app.videoUrl();
    const canFollow = !!url && rp.ok && rp.timed && Number.isFinite(r.shots[0]?.t);
    $('#bm-rp-follow-wrap').hidden = !canFollow;
    $('#bm-rp-video-card').hidden = !canFollow;
    $('#bm-rp-follow').checked = R.follow = canFollow && R.follow;
    if (canFollow) { if (video.src !== url) video.src = url; video.playbackRate = R.rate; video.currentTime = r.shots[0].t; }
    else { video.pause(); video.removeAttribute('src'); }
    const seek = $('#bm-rp-seek'); seek.max = rp.duration || 1; seek.step = 0.01;
    renderShots(); renderNotes(); markRate(); markPreset(R.viewer.preset);
    setT(0);
  }

  const t0Video = () => app.match.rallies[R.i]?.shots[0]?.t ?? 0;
  function setT(t, fromVideo = false) {
    if (!R.rp) return;
    R.t = Math.max(0, Math.min(R.rp.duration || 0, t));
    R.viewer?.setTime(R.t);
    if (R.follow && !fromVideo && Math.abs(video.currentTime - (t0Video() + R.t)) > 0.06) video.currentTime = t0Video() + R.t;
    $('#bm-rp-seek').value = R.t;
    $('#bm-rp-clock').textContent = `${num(R.t, 2)} / ${num(R.rp.duration || 0, 2)} 秒`;
    const cur = R.rp.shots?.filter(s => s.t0 <= R.t + 1e-6).at(-1);
    $('#bm-rp-label').textContent = cur ? `${cur.label}・${hitterName(cur.hitter)}` : '發球前';
    for (const b of $$('#bm-rp-shots .chip')) b.classList.toggle('on', cur && +b.dataset.no === cur.no);
  }
  function hitterName(code) { const [t, p] = code.split('_'); return `${t === 'Us' ? '我方' : '對方'} ${playerShort(app.match, t, p)}`; }

  function tick(ts) {
    if (!R.playing) return;
    const dt = R.last ? (ts - R.last) / 1000 : 0; R.last = ts;
    if (R.follow) setT(video.currentTime - t0Video(), true);
    else setT(R.t + dt * R.rate);
    if (R.t >= (R.rp?.duration || 0) - 1e-6 && (!R.follow || video.paused || video.ended)) { pause(); return; }
    R.raf = requestAnimationFrame(tick);
  }
  function play() {
    if (!R.rp?.ok) return;
    if (R.t >= R.rp.duration - 1e-6) setT(0);
    R.playing = true; R.last = 0;
    if (R.follow) { video.playbackRate = R.rate; video.play().catch(() => {}); }
    $('#bm-rp-play').textContent = '暫停';
    R.raf = requestAnimationFrame(tick);
  }
  function pause() { R.playing = false; cancelAnimationFrame(R.raf); if (R.follow) video.pause(); $('#bm-rp-play').textContent = '播放'; }
  function stepShot(dir) {
    const shots = R.rp?.shots || []; if (!shots.length) return;
    pause();
    const curIdx = shots.findIndex((s, k) => R.t >= s.t0 - 1e-6 && (k === shots.length - 1 || R.t < shots[k + 1].t0 - 1e-6));
    const k = Math.max(0, Math.min(shots.length - 1, (curIdx < 0 ? -1 : curIdx) + dir));
    setT(shots[k].t0);
  }
  function jumpShot(no) { const s = R.rp?.shots.find(x => x.no === no); if (!s) return; pause(); setT(s.t0); if (R.follow) video.currentTime = t0Video() + s.t0; }

  function renderShots() {
    const box = $('#bm-rp-shots'); box.textContent = '';
    for (const s of R.rp?.shots || []) box.append(h('button', { type: 'button', class: `chip team-${s.team}`, 'data-no': String(s.no), onclick: () => jumpShot(s.no) }, h('b', {}, String(s.no)), s.type || '未填'));
  }
  function renderNotes() {
    const box = $('#bm-rp-notes'); box.textContent = '';
    const n = R.rp?.notes || [];
    if (!R.rp?.timed && R.rp?.ok) n.unshift('這個回合的擊球時刻不完整，時間是依球種的預設飛行時間推估的。');
    if (n.length) box.append(h('ul', {}, ...n.map(x => h('li', {}, x))));
  }
  function markRate() { for (const b of $$('#bm-rp-speed [data-rate]')) b.classList.toggle('on', +b.dataset.rate === R.rate); }
  function markPreset(p) { if (p && p !== 'orbit') R.preset = p; for (const b of $$('#bm-rp-presets [data-preset]')) b.classList.toggle('on', b.dataset.preset === p); $('#bm-rp-orbit').hidden = p !== 'orbit'; }

  // ---------- 固定按鈕（只綁一次） ----------
  $('#bm-rp-play').addEventListener('click', () => (R.playing ? pause() : play()));
  $('#bm-rp-seek').addEventListener('input', (e) => { pause(); setT(+e.target.value); });
  $('#bm-rp-prev').addEventListener('click', () => stepShot(-1));
  $('#bm-rp-next').addEventListener('click', () => stepShot(1));
  $('#bm-rp-all').addEventListener('change', (e) => { R.showAll = e.target.checked; R.viewer?.setShowAll(R.showAll); });
  $('#bm-rp-follow').addEventListener('change', (e) => { R.follow = e.target.checked; pause(); if (R.follow) video.currentTime = t0Video() + R.t; });
  for (const b of $$('#bm-rp-speed [data-rate]')) b.addEventListener('click', () => { R.rate = +b.dataset.rate; video.playbackRate = R.rate; markRate(); });
  for (const b of $$('#bm-rp-presets [data-preset]')) b.addEventListener('click', () => R.viewer?.setPreset(b.dataset.preset));
  $('#bm-rp-back').addEventListener('click', () => { close(); app.back(); });
  // 影片自己被拖動時（跟著影片），3D 跟上
  video.addEventListener('seeked', () => { if (R.follow && !R.playing) setT(video.currentTime - t0Video(), true); });

  function close() {
    pause();
    R.ac?.abort(); R.ac = null;
    R.viewer?.dispose(); R.viewer = null; R.rp = null; R.i = null;
    video.pause();
  }
  function releaseVideo() { video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ } }

  return {
    open, close, releaseVideo, play, pause, setT, stepShot, jumpShot,
    get state() { return R; },
    keys(e) {
      if (e.code === 'Space') { R.playing ? pause() : play(); return true; }
      if (e.key === 'ArrowLeft') { stepShot(-1); return true; }
      if (e.key === 'ArrowRight') { stepShot(1); return true; }
      return false;
    },
  };
}
export { PRESETS, RATES };
