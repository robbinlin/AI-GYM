// 結果回放：影片（或示範用的空白舞台）加上骨架、槓片、槓鈴軌跡與角度標註。
// 時間一律用「真實秒數」；慢動作影片在這裡換算成影片時間。
import { SIDE_INDEX } from '../core/pose-metrics.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function createPlayer(root, { raw, res, videoUrl, onTime }) {
  const stage = root.querySelector('[data-stage]');
  const canvas = root.querySelector('canvas[data-overlay]');
  const btn = root.querySelector('[data-play]');
  const seek = root.querySelector('[data-seek]');
  const clock = root.querySelector('[data-clock]');
  const speedSel = root.querySelector('[data-speed]');
  const ctx = canvas.getContext('2d');
  const slow = raw.slow || 1;
  const frames = raw.frames;
  const t0 = frames[0]?.t ?? 0, t1 = frames[frames.length - 1]?.t ?? 1;
  const W = raw.width, H = raw.height;
  const colors = { near: css('--coral'), far: 'rgba(255,122,89,0.38)', bar: css('--cyan'), text: css('--text'), panel: 'rgba(8,16,23,0.78)', line: css('--line') };
  const nearSide = res.view ? SIDE_INDEX[res.view.side] : null;
  const nearSet = new Set(nearSide ? Object.values(nearSide) : []);
  let video = null, playing = false, t = t0, rate = 1, raf = 0, lastWall = 0, disposed = false;
  let show = { skeleton: true, path: true, angles: true, score: true };
  const scores = res.repScores || null;
  const gradeColor = { perfect: css('--good'), good: css('--warn'), fix: css('--bad') };

  stage.style.aspectRatio = `${W} / ${H}`;
  if (videoUrl) {
    video = document.createElement('video');
    video.src = videoUrl; video.muted = true; video.playsInline = true; video.preload = 'auto';
    video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    video.className = 'stage-video';
    stage.insertBefore(video, canvas);
    video.addEventListener('ended', () => { playing = false; sync(); });
  }
  seek.min = t0; seek.max = t1; seek.step = 0.01; seek.value = t0;

  function frameIndex(time) {
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t < time) lo = m + 1; else hi = m; }
    if (lo > 0 && Math.abs(frames[lo - 1].t - time) <= Math.abs(frames[lo].t - time)) lo--;
    return lo;
  }
  function kinIndex(time) {
    const kt = res.kin.t; let lo = 0, hi = kt.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (kt[m] < time) lo = m + 1; else hi = m; }
    return lo;
  }
  function repAt(time) {
    for (const r of res.reps) { const a = r.ecc ? r.ecc.tStart : r.tStart; if (time >= a - 0.05 && time <= r.tEnd + 0.05) return r; }
    return null;
  }

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    draw();
  }

  function label(x, y, text, align = 'left') {
    ctx.font = '600 12px "IBM Plex Mono", monospace';
    const w = ctx.measureText(text).width + 10;
    let bx = align === 'right' ? x - w : x;
    bx = Math.max(2, Math.min(canvas.width / (canvas.width / stage.clientWidth) - w - 2, bx));
    ctx.fillStyle = colors.panel;
    ctx.beginPath(); ctx.roundRect(bx, y - 10, w, 20, 5); ctx.fill();
    ctx.fillStyle = colors.text; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillText(text, bx + 5, y + 0.5);
  }

  function draw() {
    const cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch) return;
    const k = canvas.width / cw;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const s = cw / W;
    const P = p => [p[0] * s, p[1] * s];
    if (!video) {
      // 示範模式：畫出地板與格線
      ctx.fillStyle = '#0B151D'; ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(29,50,67,0.7)'; ctx.lineWidth = 1;
      for (let x = 0; x < cw; x += 36) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, ch); ctx.stroke(); }
      for (let y = 0; y < ch; y += 36) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(cw, y + 0.5); ctx.stroke(); }
      if (raw.demo) { const fy = raw.demo.floorY * s; ctx.fillStyle = '#132331'; ctx.fillRect(0, fy, cw, ch - fy); ctx.strokeStyle = '#2A4A60'; ctx.beginPath(); ctx.moveTo(0, fy); ctx.lineTo(cw, fy); ctx.stroke(); }
    }
    const fi = frameIndex(t), fr = frames[fi];
    const rep = repAt(t);
    // 槓鈴軌跡：目前這一下（沒有在做的時候顯示最近一下）
    if (show.path && res.barPx) {
      const kt = res.kin.t, ki = kinIndex(t);
      let from = 0;
      const cur = rep ?? [...res.reps].reverse().find(r => r.tEnd <= t);
      if (cur) from = kinIndex(cur.ecc ? cur.ecc.tStart : cur.tStart);
      const to = cur && !rep ? kinIndex(cur.tEnd) : ki;
      ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.strokeStyle = colors.bar; ctx.globalAlpha = 0.95;
      ctx.beginPath();
      for (let i = from; i <= to && i < kt.length; i++) { const x = res.barPx.x[i] * s, y = res.barPx.y[i] * s; if (i === from) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
      ctx.stroke(); ctx.globalAlpha = 1;
      if (res.hasBar && raw.bar) {
        const x = res.barPx.x[Math.min(ki, kt.length - 1)] * s, y = res.barPx.y[Math.min(ki, kt.length - 1)] * s;
        ctx.strokeStyle = colors.bar; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, raw.bar.r * s, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = colors.bar; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (fr?.lm && show.skeleton) {
      const lm = fr.lm;
      ctx.lineCap = 'round';
      for (const pass of [0, 1]) {
        for (const [a, b] of BONES) {
          const near = nearSet.has(a) && nearSet.has(b);
          if ((pass === 1) !== near) continue;
          if (lm[a][3] < 0.2 || lm[b][3] < 0.2) continue;
          const A = P(lm[a]), B = P(lm[b]);
          ctx.strokeStyle = near ? colors.near : colors.far; ctx.lineWidth = near ? 4 : 2.5;
          ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
        }
      }
      // 頭：以耳朵中點為圓心
      if (lm[7][3] > 0.2 || lm[8][3] > 0.2) {
        const e = P([(lm[7][0] + lm[8][0]) / 2, (lm[7][1] + lm[8][1]) / 2]);
        const shd = P(lm[nearSide ? nearSide.sh : 11]), hpd = P(lm[nearSide ? nearSide.hip : 23]);
        const rr = Math.max(6, Math.hypot(shd[0] - hpd[0], shd[1] - hpd[1]) * 0.2);
        ctx.strokeStyle = colors.near; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(e[0], e[1], rr, 0, Math.PI * 2); ctx.stroke();
      }
      if (nearSide) {
        for (const j of [nearSide.sh, nearSide.hip, nearSide.kn, nearSide.ank]) {
          const q = P(lm[j]);
          ctx.fillStyle = '#081017'; ctx.beginPath(); ctx.arc(q[0], q[1], 5.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = colors.near; ctx.beginPath(); ctx.arc(q[0], q[1], 3.5, 0, Math.PI * 2); ctx.fill();
        }
        if (show.angles && res.series) {
          const i = Math.min(fi, res.series.knee.length - 1);
          const kn = P(lm[nearSide.kn]), hp = P(lm[nearSide.hip]);
          const fc = res.view.facing;
          label(kn[0] + fc * 12, kn[1], `膝 ${res.series.knee[i].toFixed(0)}°`, fc > 0 ? 'left' : 'right');
          label(hp[0] - fc * 12, hp[1], `髖 ${res.series.hip[i].toFixed(0)}°`, fc > 0 ? 'right' : 'left');
        }
      }
    }
    // 左上角：第幾下、目前速度
    const ki = Math.min(kinIndex(t), res.kin.t.length - 1);
    const v = res.kin.vy[ki];
    const lines = [];
    if (res.reps.length) lines.push(rep ? `第 ${rep.index}／${res.reps.length} 下` : `共 ${res.reps.length} 下`);
    if (Number.isFinite(v)) lines.push(`${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} m/s`);
    lines.forEach((tx, i) => label(8, 18 + i * 24, tx));
    if (show.score && scores && res.setScore) drawScore(cw, ch, rep);
  }

  // 逐下評語：右上角是「完成幾下」的圓環和累計點數；每一下站直後，上方跳出這一下的評語約 1.6 秒
  function drawScore(cw, ch, cur) {
    const done = res.reps.filter(r => t >= r.tEnd).length, total = res.reps.length;
    let pts = 0; for (let i = 0; i < done; i++) pts += scores[i]?.points || 0;
    const R = 19, cx = cw - R - 10, cy = R + 10;
    ctx.fillStyle = colors.panel; ctx.beginPath(); ctx.arc(cx, cy, R + 5, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    if (done) { ctx.strokeStyle = colors.bar; ctx.lineCap = 'round'; ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * done / total); ctx.stroke(); ctx.lineCap = 'butt'; }
    ctx.fillStyle = colors.text; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 12px "IBM Plex Mono", monospace'; ctx.fillText(`${done}/${total}`, cx, cy + 0.5);
    label(cw - 8, cy + R + 20, `${pts} 點`, 'right');
    // 剛完成的那一下
    const last = done ? res.reps[done - 1] : null, sc = last ? scores[done - 1] : null;
    if (!last || !sc || sc.grade == null || t - last.tEnd > 1.6 || (cur && cur !== last)) return;   // 下一下開始下蹲就收起來
    const a = Math.min(1, (t - last.tEnd) / 0.12), col = gradeColor[sc.grade];
    const title = `${sc.word}  +${sc.points}`;
    ctx.font = '700 19px "Noto Sans TC", system-ui, sans-serif';
    const w1 = ctx.measureText(title).width;
    ctx.font = '500 13px "Noto Sans TC", system-ui, sans-serif';
    const w2 = sc.cue ? ctx.measureText(sc.cue).width : 0;
    const bw = Math.min(cw - 16, Math.max(w1, w2) + 28), bh = sc.cue ? 58 : 38, bx = (cw - bw) / 2, by = 54 - 6 * (1 - a);
    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(8,16,23,0.9)'; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 10); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 10); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col; ctx.font = '700 19px "Noto Sans TC", system-ui, sans-serif'; ctx.fillText(title, cw / 2, by + 20);
    if (sc.cue) { ctx.fillStyle = colors.text; ctx.font = '500 13px "Noto Sans TC", system-ui, sans-serif'; ctx.fillText(sc.cue, cw / 2, by + 43, bw - 16); }
    ctx.globalAlpha = 1;
  }

  function setTime(time, fromVideo = false) {
    t = Math.max(t0, Math.min(t1, time));
    seek.value = t;
    clock.textContent = `${t.toFixed(2)} / ${t1.toFixed(2)} s`;
    if (video && !fromVideo) { try { video.currentTime = t * slow; } catch { /* 尚未可 seek */ } }
    draw();
    onTime?.(t);
  }

  function loop(now) {
    if (disposed) return;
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
  function sync() { btn.textContent = playing ? '暫停' : '播放'; btn.setAttribute('aria-pressed', playing ? 'true' : 'false'); }
  async function play() {
    if (t >= t1 - 0.05) setTime(t0);
    playing = true; lastWall = performance.now();
    if (video) { video.playbackRate = rate; try { await video.play(); } catch { playing = false; } }
    sync();
  }
  function pause() { playing = false; if (video) video.pause(); sync(); }

  btn.addEventListener('click', () => (playing ? pause() : play()));
  seek.addEventListener('input', () => { pause(); setTime(Number(seek.value)); });
  speedSel.addEventListener('change', () => { rate = Number(speedSel.value); if (video) video.playbackRate = rate; });
  root.querySelectorAll('[data-toggle]').forEach((c) => c.addEventListener('change', () => { show[c.dataset.toggle] = c.checked; draw(); }));
  const ro = new ResizeObserver(resize); ro.observe(stage);
  if (video) video.addEventListener('seeked', () => { if (!playing) draw(); });
  rate = Number(speedSel.value) || 1;
  raf = requestAnimationFrame(loop);
  setTime(res.reps[0] ? (res.reps[0].ecc ? res.reps[0].ecc.tStart : res.reps[0].tStart) : t0);
  sync();

  return {
    seek(time, autoplay = false) { pause(); setTime(time); if (autoplay) play(); },
    get time() { return t; },
    pause,
    dispose() { disposed = true; cancelAnimationFrame(raf); ro.disconnect(); pause(); if (video) { video.removeAttribute('src'); video.load(); video.remove(); } },
  };
}
