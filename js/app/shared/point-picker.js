// 在畫面上點標記（平台共用模組，只用不改）：例如起點與終點、地面標記、框選的對角。
// 點一下放一個點；按住時有放大鏡；點可以拖曳微調；可以復原上一點、全部重點；每個點有編號與標籤；400 px 寬可用。
// 座標一律是「分析解析度」（canvasFrame 的像素）。比例尺用 js/sports/shared/scale.js 的 scaleFromTwoPoints。
import { h } from './dom.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const HIT = 26;            // 手指的容許範圍（螢幕像素）
const LOUPE = 132, ZOOM = 3;

/**
 * host：放這個工具的元素（會清空）；canvasFrame：要點的那一格（canvas、ImageBitmap 或 video，寬高＝分析解析度）
 * o：{ labels: ['起點', '終點'], min: 2, max: 2, hint, initial: [{x,y}], signal, doneLabel }
 * 回傳 Promise<[{ x, y }]>；使用者按「取消」或 signal 中止時 reject(DOMException 'AbortError')。
 */
export function pickPoints(host, canvasFrame, o = {}) {
  const labels = o.labels || ['起點', '終點'];
  const max = Math.max(1, o.max ?? labels.length ?? 2);
  const min = Math.max(1, Math.min(max, o.min ?? max));
  const W = canvasFrame.width || canvasFrame.videoWidth, H = canvasFrame.height || canvasFrame.videoHeight;
  if (!W || !H) return Promise.reject(new TypeError('canvasFrame 沒有寬高'));
  const labelOf = (i) => labels[i] || `第 ${i + 1} 點`;
  const pts = (o.initial || []).slice(0, max).map(p => ({ x: p.x, y: p.y }));
  let active = -1, drag = null, loupeAt = null;

  return new Promise((resolve, reject) => {
    host.textContent = '';
    const canvas = h('canvas', { class: 'ppick-canvas', 'aria-label': '畫面：點一下放標記點，按住可以拖曳微調' });
    const loupe = h('canvas', { class: 'ppick-loupe', width: LOUPE * 2, height: LOUPE * 2, hidden: true, 'aria-hidden': 'true' });
    const stage = h('div', { class: 'ppick-stage' }, canvas, loupe);
    stage.style.aspectRatio = `${W} / ${H}`;
    const status = h('p', { class: 'ppick-status', role: 'status', 'aria-live': 'polite' });
    const list = h('ol', { class: 'ppick-list' });
    const btnUndo = h('button', { type: 'button', class: 'btn small', 'data-ppick': 'undo' }, '復原上一點');
    const btnClear = h('button', { type: 'button', class: 'btn small ghost', 'data-ppick': 'clear' }, '全部重點');
    const btnDone = h('button', { type: 'button', class: 'btn primary', 'data-ppick': 'done' }, o.doneLabel || '完成');
    const btnCancel = h('button', { type: 'button', class: 'btn ghost', 'data-ppick': 'cancel' }, '取消');
    const root = h('div', { class: 'ppick' },
      o.hint ? h('p', { class: 'ppick-hint', text: o.hint }) : null,
      stage, status, list,
      h('div', { class: 'actions ppick-actions' }, btnDone, btnUndo, btnClear, btnCancel));
    host.append(root);
    const g = canvas.getContext('2d'), lg = loupe.getContext('2d');
    const colors = { pt: css('--coral') || '#FF7A59', act: css('--cyan') || '#5FE3F0', text: css('--text') || '#DCE8EE', panel: 'rgba(8,16,23,0.82)' };

    // 螢幕 ↔ 分析解析度
    const scale = () => canvas.clientWidth / W;
    const toImg = (e) => { const r = canvas.getBoundingClientRect(); const k = W / r.width; return { x: Math.max(0, Math.min(W, (e.clientX - r.left) * k)), y: Math.max(0, Math.min(H, (e.clientY - r.top) * k)) }; };
    function resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(canvas.clientWidth * dpr), hh = Math.round(canvas.clientHeight * dpr);
      if (w && hh && (canvas.width !== w || canvas.height !== hh)) { canvas.width = w; canvas.height = hh; }
      draw();
    }
    function marker(ctx, x, y, i, k, big) {
      const on = i === active;
      ctx.lineWidth = 2.5 * k; ctx.strokeStyle = 'rgba(5,9,13,0.85)';
      ctx.beginPath(); ctx.arc(x, y, (big ? 11 : 9) * k, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 2 * k; ctx.strokeStyle = on ? colors.act : colors.pt;
      ctx.beginPath(); ctx.arc(x, y, (big ? 11 : 9) * k, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - 4 * k, y); ctx.lineTo(x + 4 * k, y); ctx.moveTo(x, y - 4 * k); ctx.lineTo(x, y + 4 * k); ctx.stroke();
    }
    function draw() {
      const cw = canvas.width, ch = canvas.height; if (!cw || !ch) return;
      const k = cw / W, dk = cw / Math.max(1, canvas.clientWidth);   // 影像像素→畫布像素；CSS 像素→畫布像素
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(canvasFrame, 0, 0, cw, ch);
      if (pts.length >= 2) {
        g.strokeStyle = colors.act; g.lineWidth = 2 * dk; g.setLineDash([6 * dk, 5 * dk]);
        g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k))); g.stroke(); g.setLineDash([]);
      }
      pts.forEach((p, i) => {
        const x = p.x * k, y = p.y * k;
        marker(g, x, y, i, dk, false);
        const tag = `${i + 1} ${labelOf(i)}`;
        g.font = `600 ${12 * dk}px "Noto Sans TC", system-ui, sans-serif`;
        const tw = g.measureText(tag).width + 10 * dk;
        let bx = x + 12 * dk; if (bx + tw > cw - 2) bx = x - 12 * dk - tw;
        const by = Math.max(2, Math.min(ch - 22 * dk, y - 30 * dk));
        g.fillStyle = colors.panel; g.beginPath(); g.roundRect(bx, by, tw, 20 * dk, 5 * dk); g.fill();
        g.fillStyle = colors.text; g.textBaseline = 'middle'; g.fillText(tag, bx + 5 * dk, by + 10.5 * dk);
      });
      drawLoupe();
      sync();
    }
    function drawLoupe() {
      if (!loupeAt) { loupe.hidden = true; return; }
      loupe.hidden = false;
      const L = loupe.width;
      const half = (LOUPE / ZOOM) / 2 / scale();   // 放大鏡涵蓋的範圍（影像像素的半寬）：螢幕上的 LOUPE／ZOOM 像素
      const sx = loupeAt.x - half, sy = loupeAt.y - half;
      lg.setTransform(1, 0, 0, 1, 0, 0);
      lg.fillStyle = '#000'; lg.fillRect(0, 0, L, L);
      lg.imageSmoothingEnabled = false;
      lg.drawImage(canvasFrame, sx, sy, half * 2, half * 2, 0, 0, L, L);
      const f = L / (half * 2);
      pts.forEach((p, i) => { const x = (p.x - sx) * f, y = (p.y - sy) * f; if (x > -20 && y > -20 && x < L + 20 && y < L + 20) marker(lg, x, y, i, 2, true); });
      lg.strokeStyle = 'rgba(255,255,255,0.75)'; lg.lineWidth = 2;
      lg.beginPath(); lg.moveTo(L / 2 - 14, L / 2); lg.lineTo(L / 2 + 14, L / 2); lg.moveTo(L / 2, L / 2 - 14); lg.lineTo(L / 2, L / 2 + 14); lg.stroke();
      // 放大鏡放在手指的左上方（靠邊時換到另一邊），不要被手指擋住
      const s = scale(), px = loupeAt.x * s, py = loupeAt.y * s, cw = canvas.clientWidth;
      let lx = px - LOUPE - 18, ly = py - LOUPE - 18;
      if (lx < 0) lx = Math.min(cw - LOUPE, px + 18);
      if (ly < 0) ly = py + 18 + LOUPE <= canvas.clientHeight ? py + 18 : 0;
      loupe.style.left = `${lx}px`; loupe.style.top = `${ly}px`;
    }
    function sync() {
      list.textContent = '';
      for (let i = 0; i < Math.max(max, pts.length); i++) {
        const p = pts[i];
        list.append(h('li', { class: p ? 'set' : '' }, h('b', { text: `${i + 1} ${labelOf(i)}` }), p ? `（${p.x.toFixed(0)}, ${p.y.toFixed(0)}）` : (i < min ? '：還沒點' : '：可不點')));
      }
      const left = min - pts.length;
      status.textContent = pts.length < max ? `請點「${labelOf(pts.length)}」${left > 0 ? `（還要 ${left} 個點）` : '，或按「完成」'}。按住可以拖曳微調。` : '點都放好了。可以拖曳微調，對了就按「完成」。';
      btnDone.disabled = pts.length < min;
      btnUndo.disabled = !pts.length;
      btnClear.disabled = !pts.length;
    }
    const nearest = (p) => {
      const s = scale(); let best = -1, bd = Infinity;
      pts.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y) * s; if (d < bd) { bd = d; best = i; } });
      return bd <= HIT ? best : -1;
    };
    canvas.addEventListener('pointerdown', (e) => {
      const p = toImg(e);
      let i = nearest(p);
      if (i < 0) { if (pts.length >= max) { active = -1; draw(); return; } pts.push(p); i = pts.length - 1; }
      active = i; drag = { id: e.pointerId, off: { x: pts[i].x - p.x, y: pts[i].y - p.y } };
      loupeAt = { ...pts[i] };
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 合成事件 */ }
      e.preventDefault(); draw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = toImg(e);
      pts[active] = { x: Math.max(0, Math.min(W, p.x + drag.off.x)), y: Math.max(0, Math.min(H, p.y + drag.off.y)) };
      loupeAt = { ...pts[active] };
      draw();
    });
    const end = () => { drag = null; loupeAt = null; draw(); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    // 鍵盤：方向鍵微調目前選的點（Shift 一次 10 像素）
    canvas.tabIndex = 0;
    canvas.addEventListener('keydown', (e) => {
      if (active < 0 && pts.length) active = pts.length - 1;
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!d || active < 0) return;
      const st = e.shiftKey ? 10 : 1;
      pts[active] = { x: Math.max(0, Math.min(W, pts[active].x + d[0] * st)), y: Math.max(0, Math.min(H, pts[active].y + d[1] * st)) };
      e.preventDefault(); draw();
    });
    btnUndo.addEventListener('click', () => { pts.pop(); active = pts.length - 1; draw(); });
    btnClear.addEventListener('click', () => { pts.length = 0; active = -1; draw(); });
    const ro = new ResizeObserver(resize); ro.observe(stage);
    const finish = (ok) => {
      ro.disconnect(); o.signal?.removeEventListener('abort', onAbort);
      host.textContent = '';
      if (ok) resolve(pts.map(p => ({ x: p.x, y: p.y })));
      else reject(new DOMException('使用者取消了標記', 'AbortError'));
    };
    const onAbort = () => finish(false);
    btnDone.addEventListener('click', () => { if (pts.length >= min) finish(true); });
    btnCancel.addEventListener('click', () => finish(false));
    if (o.signal?.aborted) { finish(false); return; }
    o.signal?.addEventListener('abort', onAbort, { once: true });
    resize();
  });
}
