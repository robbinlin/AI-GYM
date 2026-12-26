// 計數環（docs/SPORTS_SCIENCE_SPEC.md A.1、A.5；D.0）。平台共用模組，只用不改。樣式在 css/app.css 的 .ring-。
// SVG 的環：環上是「已完成／目標下數」（沒有目標時只顯示下數，環轉一圈＝10 下的刻度只當裝飾），
// 中間是這一下的評語與累計分數——都由呼叫端給；這個模組不判斷好壞（只給數字的運動就不要傳 label、points）。
//
//   createRing(host, { target, size, title }) → { set(count, { label, points, tone, sub }), setTarget(n), el, get state, destroy() }
//     target：目標下數（null＝沒有目標）；tone：'good'｜'warn'｜'bad'｜null（評語的顏色）；sub：中間第三行的小字（例如這一下的平均速度）
//   ringFraction(count, target)：環要填滿的比例（純函式，0–1）
import { h, svg } from './dom.js';

const R = 44, CIRC = 2 * Math.PI * R;
/** 環要填滿的比例：有目標時 count／target（最多 1）；沒有目標時 0（只顯示數字）。 */
export function ringFraction(count, target) {
  const c = Number.isFinite(count) ? Math.max(0, count) : 0;
  if (!(target > 0)) return 0;
  return Math.min(1, c / target);
}

export function createRing(host, o = {}) {
  let target = o.target > 0 ? Math.round(o.target) : null;
  const st = { count: 0, label: '', points: null, tone: null, sub: '' };
  const track = svg('circle', { class: 'ring-track', cx: 50, cy: 50, r: R });
  const arc = svg('circle', { class: 'ring-arc', cx: 50, cy: 50, r: R, 'stroke-dasharray': `${CIRC} ${CIRC}`, 'stroke-dashoffset': String(CIRC), transform: 'rotate(-90 50 50)' });
  const ticks = svg('g', { class: 'ring-ticks' });
  const pic = svg('svg', { class: 'ring-svg', viewBox: '0 0 100 100', 'aria-hidden': 'true' }, null);
  pic.append(track, ticks, arc);
  const count = h('span', { class: 'ring-count' }, '0');
  const of = h('span', { class: 'ring-of' });
  const label = h('span', { class: 'ring-label' });
  const pts = h('span', { class: 'ring-points' });
  const sub = h('span', { class: 'ring-sub' });
  const live = h('span', { class: 'visually-hidden', 'aria-live': 'polite' });
  const center = h('div', { class: 'ring-center' }, h('span', { class: 'ring-num' }, count, of), label, pts, sub);
  const el = h('div', { class: 'ring', role: 'group', 'aria-label': o.title || '計數' }, pic, center, live);
  if (o.size) el.style.setProperty('--ring-size', `${o.size}px`);
  host.append(el);

  function drawTicks() {
    ticks.textContent = '';
    if (!target || target > 30) return;
    for (let i = 0; i < target; i++) {
      const a = (i / target) * 2 * Math.PI - Math.PI / 2;
      ticks.append(svg('line', { x1: 50 + Math.cos(a) * (R - 6), y1: 50 + Math.sin(a) * (R - 6), x2: 50 + Math.cos(a) * (R - 2), y2: 50 + Math.sin(a) * (R - 2) }));
    }
  }
  function render() {
    const f = ringFraction(st.count, target);
    arc.setAttribute('stroke-dashoffset', String(CIRC * (1 - f)));
    el.classList.toggle('ring-done', !!target && st.count >= target);
    count.textContent = String(st.count);
    of.textContent = target ? `／${target}` : '';
    label.textContent = st.label || '';
    label.hidden = !st.label;
    label.className = 'ring-label' + (st.tone ? ` ring-${st.tone}` : '');
    pts.textContent = Number.isFinite(st.points) ? `累計 ${st.points} 分` : '';
    pts.hidden = !Number.isFinite(st.points);
    sub.textContent = st.sub || '';
    sub.hidden = !st.sub;
    live.textContent = `${st.count}${target ? `／${target}` : ''} 下${st.label ? `，${st.label}` : ''}`;
  }
  drawTicks(); render();
  return {
    el,
    set(n, x = {}) {
      st.count = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
      st.label = x.label || ''; st.points = Number.isFinite(x.points) ? x.points : null; st.tone = x.tone || null; st.sub = x.sub || '';
      render();
    },
    setTarget(n) { target = n > 0 ? Math.round(n) : null; drawTicks(); render(); },
    get state() { return { ...st, target, fraction: ringFraction(st.count, target) }; },
    destroy() { el.remove(); },
  };
}
