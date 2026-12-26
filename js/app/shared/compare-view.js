// 兩次對照的畫面（docs/SPORTS_SCIENCE_SPEC.md A.1、A.7；D.0）。平台共用模組，只用不改。
// 兩段影片（或沒有影片時只有骨架）左右並排、依錨點同步（兩邊都停在同一個動作階段，再一起往前後逐格）、逐格鈕、同步慢速播放、數字表。
// 由網球的 js/app/tennis-compare.js 抽出與運動無關的部分重新寫成（停格點、syncRange 的同步、逐格與播放）；網球維持用自己的檔案。
// 結論的文字由呼叫端用 js/sports/shared/compare.js 的 verdict 算好再放進數字表。樣式是行內樣式＋共用的 .btn／.seg／.table-wrap。
//
//   createCompareView(host, { panes, anchors, anchor, rows, columns, note, rate })
//     panes：兩格 [{ label, videoUrl?, width, height, frames: [{ t, tv?, lm: 33×[x,y,…] | null }], anchors: { 錨點鍵: 影格索引 }, draw?(g, i, scale) }]
//     anchors：[{ key, name }]（例如 最低點、卡點、鎖定；AD、TOP、IMP）；anchor：一開始用哪一個
//     rows：數字表 [{ name, a, b, verdict, note? }]（a、b、verdict 都是已經排好的文字）；columns：表頭（預設 ['項目', '之前', '這次', '結論']）
//     rate：同步播放每秒幾格（預設 7.5）
//   回傳 { setAnchor(key), step(d), setK(k), play(), pause(), redraw(), destroy(), get state, el }
//   framesAt(panes, anchorKey, k)：純函式，k（相對於錨點的格數）→ 兩格各自的影格索引；範圍外會截在共同範圍內
import { h } from './dom.js';
import { syncRange } from '../../sports/shared/compare.js';

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
const css = (name, fb) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;

/** 兩格在「錨點 + k 格」時各自的影格索引，以及共同的 k 範圍。 */
export function framesAt(panes, key, k) {
  const ps = panes.map(p => ({ n: p.frames.length, anchor: Math.max(0, Math.min(p.frames.length - 1, p.anchors?.[key] ?? 0)) }));
  const { lo, hi } = syncRange(ps);
  const kk = Math.max(lo, Math.min(hi, Math.round(k)));
  return { k: kk, lo, hi, idx: ps.map(p => p.anchor + kk) };
}

export function createCompareView(host, o = {}) {
  const panes = (o.panes || []).slice(0, 2);
  if (panes.length !== 2) throw new Error('createCompareView 需要兩格');
  const anchors = o.anchors?.length ? o.anchors : [{ key: 'start', name: '開頭' }];
  let key = anchors.some(a => a.key === o.anchor) ? o.anchor : anchors[0].key, k = 0, playing = false, raf = 0, lastWall = 0, acc = 0;
  const rate = o.rate || 7.5;
  host.textContent = '';
  const cells = panes.map((p, side) => {
    const canvas = h('canvas', { class: 'cmpv-canvas', style: { position: 'absolute', inset: '0', width: '100%', height: '100%' } });
    const stage = h('div', { class: 'cmpv-stage', style: { position: 'relative', width: '100%', aspectRatio: `${p.width || 16} / ${p.height || 9}`, maxHeight: '60vh', background: '#05090D', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--line, #1D3243)' } });
    let video = null;
    if (p.videoUrl) {
      video = h('video', { muted: true, playsinline: true, preload: 'auto', style: { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'fill' } });
      video.muted = true; video.playsInline = true; video.src = p.videoUrl;
      video.addEventListener('seeked', () => drawPane(side));
      stage.append(video);
    }
    stage.append(canvas);
    const cap = h('div', { class: 'cmpv-cap', style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px', color: 'var(--muted, #8FA6B3)', marginTop: '4px', flexWrap: 'wrap' } }, h('b', { style: { color: 'var(--text, #DCE8EE)' } }, p.label || (side ? '這次' : '之前')), h('span', { class: 'cmpv-where', style: { fontFamily: 'var(--font-mono, monospace)' } }));
    const el = h('div', { class: 'cmpv-pane', 'data-side': side ? 'b' : 'a', style: { minWidth: '0' } }, stage, cap);
    return { p, el, stage, canvas, video, where: cap.lastChild, g: canvas.getContext('2d') };
  });
  const segBtns = anchors.map(a => h('button', { type: 'button', class: 'btn small', 'data-anchor': a.key, 'aria-pressed': a.key === key ? 'true' : 'false', onclick: () => setAnchor(a.key) }, a.name));
  const btnPrev = h('button', { type: 'button', class: 'btn small', 'data-cmpv': 'prev', 'aria-label': '兩邊一起往前一格' }, '◀ 1 格');
  const btnNext = h('button', { type: 'button', class: 'btn small', 'data-cmpv': 'next', 'aria-label': '兩邊一起往後一格' }, '1 格 ▶');
  const btnPlay = h('button', { type: 'button', class: 'btn small', 'data-cmpv': 'play', 'aria-pressed': 'false' }, '同步慢放');
  const kLabel = h('span', { class: 'cmpv-k', 'aria-live': 'polite', style: { fontSize: '12px', color: 'var(--muted, #8FA6B3)', fontFamily: 'var(--font-mono, monospace)', whiteSpace: 'nowrap' } });
  btnPrev.addEventListener('click', () => { pause(); step(-1); });
  btnNext.addEventListener('click', () => { pause(); step(1); });
  btnPlay.addEventListener('click', () => (playing ? pause() : play()));
  const grid = h('div', { class: 'cmpv-grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: '10px' } }, ...cells.map(c => c.el));
  const cols = o.columns || ['項目', '之前', '這次', '結論'];
  const table = o.rows?.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'cmpv-table' },
    h('thead', {}, h('tr', {}, ...cols.map(c => h('th', {}, c)))),
    h('tbody', {}, ...o.rows.map(r => h('tr', {}, h('td', {}, r.name), h('td', { class: 'num' }, r.a ?? '—'), h('td', { class: 'num' }, r.b ?? '—'), h('td', {}, r.verdict ?? '', r.note ? h('div', { class: 'fine' }, r.note) : null)))))) : null;
  const el = h('div', { class: 'cmpv' }, grid,
    h('div', { class: 'transport wrap', style: { marginTop: '8px' } }, h('div', { class: 'seg', role: 'group', 'aria-label': '停在哪裡' }, ...segBtns)),
    h('div', { class: 'transport', style: { marginTop: '6px' } }, btnPrev, btnPlay, btnNext, kLabel),
    table, o.note ? h('p', { class: 'fine' }, o.note) : null);
  host.append(el);

  function drawPane(side) {
    const c = cells[side], p = c.p;
    const r = c.stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (c.canvas.width !== W || c.canvas.height !== H) { c.canvas.width = W; c.canvas.height = H; }
    const g = c.g;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    const { idx } = framesAt(panes, key, k);
    const i = idx[side], f = p.frames[i];
    const scale = (r.width || 1) / (p.width || 1);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (f?.lm) {
      const pt = (j) => [f.lm[j][0] * scale, f.lm[j][1] * scale];
      g.lineWidth = 2.5; g.strokeStyle = side ? css('--cyan', '#5FE3F0') : css('--coral', '#FF7A59'); g.lineCap = 'round';
      for (const [a, b] of BONES) { const A = pt(a), B = pt(b); g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); }
      g.fillStyle = '#fff';
      for (const j of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const A = pt(j); g.beginPath(); g.arc(A[0], A[1], 2.5, 0, Math.PI * 2); g.fill(); }
    }
    p.draw?.(g, i, scale);
  }
  function update() {
    const r = framesAt(panes, key, k);
    k = r.k;
    const name = anchors.find(a => a.key === key)?.name || key;
    kLabel.textContent = `${name}${k ? ` ${k > 0 ? '+' : '−'}${Math.abs(k)} 格` : ''}`;
    cells.forEach((c, side) => {
      const f = c.p.frames[r.idx[side]];
      c.where.textContent = f ? `第 ${r.idx[side] + 1} 格・${(f.t ?? 0).toFixed(2)} 秒` : '—';
      if (c.video && f) { const tv = f.tv ?? f.t; if (Number.isFinite(tv) && Math.abs(c.video.currentTime - tv) > 1e-3) { try { c.video.currentTime = tv; } catch { /* 還沒載入 */ } } }
      drawPane(side);
    });
    btnPrev.disabled = k <= r.lo; btnNext.disabled = k >= r.hi;
  }
  function setAnchor(kk) { if (!anchors.some(a => a.key === kk)) return; key = kk; k = 0; pause(); for (const b of segBtns) b.setAttribute('aria-pressed', b.dataset.anchor === key ? 'true' : 'false'); update(); }
  function step(d) { k += d; update(); }
  function tick(now) {
    if (!playing) return;
    acc += (now - lastWall) / 1000 * rate; lastWall = now;
    if (acc >= 1) {
      const n = Math.floor(acc); acc -= n;
      const r = framesAt(panes, key, k);
      k = k + n > r.hi ? r.lo : k + n;
      update();
    }
    raf = requestAnimationFrame(tick);
  }
  function play() { if (playing) return; playing = true; acc = 0; lastWall = performance.now(); btnPlay.setAttribute('aria-pressed', 'true'); btnPlay.textContent = '暫停'; raf = requestAnimationFrame(tick); }
  function pause() { playing = false; cancelAnimationFrame(raf); btnPlay.setAttribute('aria-pressed', 'false'); btnPlay.textContent = '同步慢放'; }
  const ro = new ResizeObserver(() => { for (let s = 0; s < 2; s++) drawPane(s); });
  for (const c of cells) ro.observe(c.stage);
  update();
  return {
    el, setAnchor, step, setK(x) { k = x; update(); }, play, pause, redraw: update,
    get state() { const r = framesAt(panes, key, k); return { anchor: key, k: r.k, lo: r.lo, hi: r.hi, idx: r.idx, playing }; },
    destroy() { pause(); ro.disconnect(); for (const c of cells) { if (c.video) { c.video.removeAttribute('src'); c.video.load?.(); } } el.remove(); },
  };
}
