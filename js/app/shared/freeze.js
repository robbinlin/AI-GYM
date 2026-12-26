// 自動定格（docs/SPORTS_SCIENCE_SPEC.md A.1 垂直跳、A.7 高爾夫；D.0）。平台共用模組，只用不改。
// 播到指定時刻自動暫停，在畫面上排出互相不重疊的標註框（每個框一到兩個數字，有指向的引線），停 holdSec 秒後繼續播。
// 由網球的定格（js/app/tennis-main.js 的 startFreeze／endFreeze、tennis-viewer3d.js 的 layoutLabels）抽出通用的部分重新寫成；網球維持原狀。
// 樣式是行內樣式（顏色用設計變數），不另外加 CSS。
//
//   createFreeze({ player, stops, holdSec, host, width, height, enabled })
//     player：js/app/shared/pose-player.js 的 createPosePlayer 回傳的物件（要有 onTime、pause、play、seek、playing、el）
//     stops：[{ t（真實秒數）, labels: [{ title, value, note, anchor: [x, y]（影格座標）| null, tone: 'ok'|'warn'|null }] , name? }]
//     holdSec：停多久（預設 2.5 秒）；host：放標註的元素（預設 player 的 .pplayer-stage）；width、height：影格座標的解析度（anchor 用）
//   回傳 { show(i), hide(), setEnabled(on), destroy(), get frozen, get last }（last：上一次排版的結果，測試用）
//   layoutCallouts(items, { width, height, gap, pad, lead })：純函式，給定框的大小與錨點，回傳不重疊的位置（Node 可測）
import { h, svg } from './dom.js';

const BOX = { position: 'absolute', left: '0', top: '0', maxWidth: '46%', padding: '4px 8px', borderRadius: '8px', background: 'rgba(8,16,23,0.88)', border: '1px solid var(--line-2, #2A4A60)', color: 'var(--text, #DCE8EE)', fontSize: '12px', lineHeight: '1.35', pointerEvents: 'none', boxSizing: 'border-box' };
const TONE = { ok: 'var(--good, #7BE0A8)', warn: 'var(--warn, #FFC857)', null: 'var(--cyan, #5FE3F0)' };
const overlap = (a, b, g = 0) => a.x < b.x + b.w + g && b.x < a.x + a.w + g && a.y < b.y + b.h + g && b.y < a.y + a.h + g;

/**
 * 不重疊的排版。items：[{ ax, ay（錨點，舞台像素；沒有錨點時給 null）, w, h }]；o：{ width, height, gap = 6, pad = 6, lead = 14 }。
 * 做法：依錨點在中線的哪一邊分成左右兩欄（沒有錨點的放比較空的那一欄），一欄太擠就把離中線最近的移到另一欄；
 * 每一欄依錨點的高度由上往下排、再由下往上推回畫面內；左欄的框放在錨點左邊、右欄在右邊。最後如果兩欄的框還是互相重疊
 * （畫面太窄、框太寬），改成一欄由上往下排。回傳 [{ x, y, w, h, side, ax, ay }]（同順序）。
 */
export function layoutCallouts(items, o = {}) {
  const W = o.width, H = o.height, gap = o.gap ?? 6, pad = o.pad ?? 6, lead = o.lead ?? 14;
  const its = items.map((it, i) => ({ i, ...it, w: Math.min(it.w, W - 2 * pad), side: null }));
  const anchored = its.filter(it => Number.isFinite(it.ax) && Number.isFinite(it.ay));
  const cx = anchored.length ? anchored.reduce((s, it) => s + it.ax, 0) / anchored.length : W / 2;
  for (const it of anchored) it.side = it.ax < cx ? 'L' : 'R';
  const colH = (sd) => its.filter(it => it.side === sd).reduce((s, it) => s + it.h + gap, 0);
  for (const it of its.filter(x => !x.side)) it.side = colH('L') <= colH('R') ? 'L' : 'R';
  const limit = H - 2 * pad;
  for (let guard = 0; guard < its.length; guard++) {
    const over = ['L', 'R'].find(sd => colH(sd) > limit);
    if (!over) break;
    const other = over === 'L' ? 'R' : 'L';
    if (colH(other) >= colH(over)) break;
    const cand = its.filter(it => it.side === over).sort((p, q) => Math.abs((p.ax ?? cx) - cx) - Math.abs((q.ax ?? cx) - cx))[0];
    cand.side = other;
  }
  const place = (col, xOf) => {
    col.sort((p, q) => (p.ay ?? 0) - (q.ay ?? 0));
    let y = pad;
    for (const it of col) { it.y = Math.max(y, Number.isFinite(it.ay) ? it.ay - it.h / 2 : y); y = it.y + it.h + gap; }
    let bottom = H - pad;
    for (let k = col.length - 1; k >= 0; k--) { const it = col[k]; if (it.y + it.h > bottom) it.y = bottom - it.h; bottom = it.y - gap; }
    for (const it of col) { it.y = Math.max(pad, it.y); it.x = xOf(it); }
  };
  place(its.filter(it => it.side === 'L'), (it) => Math.max(pad, Math.min(W - pad - it.w, (Number.isFinite(it.ax) ? it.ax - lead : cx) - it.w)));
  place(its.filter(it => it.side === 'R'), (it) => Math.min(W - pad - it.w, Math.max(pad, Number.isFinite(it.ax) ? it.ax + lead : cx)));
  let clash = false;
  for (let a = 0; a < its.length && !clash; a++) for (let b = a + 1; b < its.length; b++) if (overlap(its[a], its[b])) { clash = true; break; }
  if (clash) {
    let y = pad;
    for (const it of its.slice().sort((p, q) => (p.ay ?? 0) - (q.ay ?? 0))) { it.side = 'L'; it.x = pad; it.y = y; y += it.h + gap; }
  }
  return its.sort((p, q) => p.i - q.i).map(({ x, y, w, h: hh, side, ax, ay }) => ({ x, y, w, h: hh, side, ax, ay }));
}

export function createFreeze(o = {}) {
  const player = o.player;
  if (!player || typeof player.onTime !== 'function') throw new Error('createFreeze 需要 pose-player');
  const stops = (o.stops || []).filter(s => Number.isFinite(s.t)).slice().sort((a, b) => a.t - b.t);
  const holdMs = Math.max(0.3, o.holdSec ?? 2.5) * 1000;
  const host = o.host || player.el?.querySelector?.('.pplayer-stage') || player.el;
  const FW = o.width || 1, FH = o.height || 1;
  let enabled = o.enabled !== false, frozen = null, timer = 0, lastT = player.time ?? 0, last = null;
  const fired = new Set();
  const layer = h('div', { class: 'freeze-layer', 'aria-live': 'polite', style: { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '3' } });
  const lines = svg('svg', { class: 'freeze-leaders', style: 'position:absolute;inset:0;width:100%;height:100%;overflow:visible' });
  const flag = h('div', { class: 'freeze-flag', style: { position: 'absolute', right: '8px', bottom: '8px', padding: '2px 8px', borderRadius: '99px', background: 'rgba(8,16,23,0.85)', color: 'var(--warn, #FFC857)', fontSize: '12px', border: '1px solid rgba(255,200,87,0.5)' } });
  layer.append(lines);
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

  function hide() {
    clearTimeout(timer); timer = 0;
    frozen = null; layer.remove(); lines.textContent = '';
    for (const e of [...layer.children]) if (e !== lines) e.remove();
  }
  function show(i) {
    const s = stops[i]; if (!s) return null;
    hide();
    frozen = { i, t: s.t };
    host.append(layer);
    const r = host.getBoundingClientRect();
    const W = r.width || host.clientWidth || 1, H = r.height || host.clientHeight || 1;
    const kx = W / FW, ky = H / FH;
    const boxes = (s.labels || []).map(L => {
      const col = TONE[L.tone ?? null] || TONE.null;
      const el = h('div', { class: 'freeze-box', style: { ...BOX, borderLeft: `3px solid ${col}` } },
        L.title ? h('div', { style: { color: 'var(--muted, #8FA6B3)' } }, L.title) : null,
        L.value != null ? h('div', { style: { fontFamily: 'var(--font-mono, monospace)', fontWeight: '600', fontSize: '14px' } }, String(L.value)) : null,
        L.note ? h('div', { style: { color: 'var(--warn, #FFC857)', fontSize: '11px' } }, L.note) : null);
      layer.append(el);
      return { L, el, col };
    });
    if (s.name) { flag.textContent = `定格：${s.name}`; layer.append(flag); }
    const items = boxes.map(b => ({ ax: b.L.anchor ? b.L.anchor[0] * kx : null, ay: b.L.anchor ? b.L.anchor[1] * ky : null, w: b.el.offsetWidth || 120, h: b.el.offsetHeight || 40 }));
    const pos = layoutCallouts(items, { width: W, height: H - (s.name ? 30 : 0) });
    lines.setAttribute('viewBox', `0 0 ${W} ${H}`);
    pos.forEach((p, k) => {
      const b = boxes[k];
      b.el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
      b.el.style.width = `${Math.round(p.w)}px`;
      if (Number.isFinite(p.ax)) {
        const ex = p.side === 'L' ? p.x + p.w : p.x, ey = p.y + p.h / 2;
        lines.append(svg('polyline', { points: `${ex},${ey} ${p.ax},${p.ay}`, fill: 'none', stroke: b.col, 'stroke-width': 1.2, opacity: 0.85 }));
        lines.append(svg('circle', { cx: p.ax, cy: p.ay, r: 3, fill: b.col }));
      }
    });
    last = { i, t: s.t, boxes: pos, width: W, height: H };
    return last;
  }
  function freezeAt(i) {
    fired.add(i);
    player.pause();
    player.seek(stops[i].t);
    show(i);
    timer = setTimeout(() => { hide(); if (enabled) player.play(); }, holdMs);
  }
  const off = player.onTime((t) => {
    const prev = lastT; lastT = t;
    if (frozen && Math.abs(t - frozen.t) > 1e-3) hide();   // 使用者自己拖了時間軸或按了播放
    if (t < prev - 1e-3) for (let i = 0; i < stops.length; i++) if (stops[i].t > t + 1e-3) fired.delete(i);   // 往回拖：之後的定格重新生效
    if (!enabled || frozen || !player.playing) return;
    for (let i = 0; i < stops.length; i++) {
      if (fired.has(i)) continue;
      if (prev < stops[i].t - 1e-6 && t >= stops[i].t - 1e-6) { freezeAt(i); break; }
    }
  });
  return {
    show, hide,
    setEnabled(on) { enabled = !!on; if (!enabled && frozen) hide(); },
    destroy() { hide(); off?.(); },
    get frozen() { return frozen; },
    get last() { return last; },
  };
}
