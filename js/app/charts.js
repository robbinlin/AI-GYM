// 輕量 SVG 圖表：折線、長條、路徑、散佈＋迴歸線。每張圖都有滑過／點按的提示。
const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}, parent) => {
  const e = document.createElementNS(NS, name);
  for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
};
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function niceTicks(min, max, count = 5) {
  if (!(max > min)) { max = min + 1; }
  const span = max - min, raw = span / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
  const a = Math.ceil(min / step - 1e-9) * step;
  const out = [];
  for (let v = a; v <= max + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  return { ticks: out, step };
}
const fmtTick = (v, step) => { const d = step >= 1 ? 0 : step >= 0.1 ? 1 : 2; return v.toFixed(d); };

function frame(host, height, pad) {
  host.textContent = '';
  host.classList.add('chart');
  const width = Math.max(260, Math.round(host.clientWidth || 320));
  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' }, host);
  const tip = document.createElement('div');
  tip.className = 'chart-tip'; tip.hidden = true;
  host.appendChild(tip);
  const plot = { x0: pad.l, x1: width - pad.r, y0: pad.t, y1: height - pad.b, w: width - pad.l - pad.r, h: height - pad.t - pad.b };
  const showTip = (html, px, py) => {
    tip.innerHTML = html; tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = px + 12; if (x + tw > width - 4) x = px - tw - 12; if (x < 4) x = 4;
    let y = py - th - 10; if (y < 2) y = py + 14;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };
  const hideTip = () => { tip.hidden = true; };
  return { svg, plot, width, height, showTip, hideTip };
}

function axes(f, sx, sy, xT, yT, cfg) {
  const { svg, plot } = f;
  const g = el('g', { class: 'axis' }, svg);
  for (const v of yT.ticks) {
    const y = sy(v);
    el('line', { x1: plot.x0, x2: plot.x1, y1: y, y2: y, class: v === 0 && cfg.zeroLine ? 'grid zero' : 'grid' }, g);
    const t = el('text', { x: plot.x0 - 6, y: y + 3.5, 'text-anchor': 'end', class: 'tick' }, g);
    t.textContent = fmtTick(v, yT.step);
  }
  for (const v of xT.ticks) {
    const x = sx(v);
    const t = el('text', { x, y: plot.y1 + 15, 'text-anchor': 'middle', class: 'tick' }, g);
    t.textContent = cfg.xFmt ? cfg.xFmt(v) : fmtTick(v, xT.step);
  }
  if (cfg.yLabel) { const t = el('text', { x: 4, y: 11, class: 'axis-label' }, g); t.textContent = cfg.yLabel; }
  if (cfg.xLabel) { const t = el('text', { x: plot.x1, y: f.height - 3, 'text-anchor': 'end', class: 'axis-label' }, g); t.textContent = cfg.xLabel; }
}

function legend(host, items) {
  const d = document.createElement('div');
  d.className = 'chart-legend';
  for (const it of items) {
    const s = document.createElement('span');
    s.className = 'key';
    const sw = document.createElement('i');
    sw.style.background = it.color;
    if (it.dash) sw.classList.add('dash');
    s.append(sw, document.createTextNode(it.name));
    d.appendChild(s);
  }
  host.appendChild(d);
}

/**
 * 折線圖。cfg: { height, series:[{ name, color, x:[], y:[], width }], bands:[{ x0, x1, label }], yLabel, xLabel,
 *   yMin, yMax, zeroLine, fmt(v), unit, onPick(x), endLabels }
 * 回傳 { setCursor(x) }。
 */
export function lineChart(host, cfg) {
  const f = frame(host, cfg.height ?? 200, { l: 38, r: cfg.endLabels ? 44 : 10, t: 18, b: 30 });
  const { svg, plot } = f;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const s of cfg.series) for (let i = 0; i < s.x.length; i++) {
    const x = s.x[i], y = s.y[i];
    if (!Number.isFinite(y)) continue;
    if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y;
  }
  if (!Number.isFinite(xmin)) { xmin = 0; xmax = 1; ymin = 0; ymax = 1; }
  if (cfg.yMin != null) ymin = Math.min(ymin, cfg.yMin);
  if (cfg.yMax != null) ymax = Math.max(ymax, cfg.yMax);
  const padY = (ymax - ymin) * 0.08 || 0.1;
  ymin -= padY; ymax += padY;
  const yT = niceTicks(ymin, ymax, 4), xT = niceTicks(xmin, xmax, Math.max(3, Math.floor(plot.w / 70)));
  const sx = v => plot.x0 + (v - xmin) / (xmax - xmin || 1) * plot.w;
  const sy = v => plot.y1 - (v - ymin) / (ymax - ymin || 1) * plot.h;
  // 每一下的區段
  if (cfg.bands) {
    const g = el('g', {}, svg);
    for (const b of cfg.bands) {
      const x0 = Math.max(plot.x0, sx(b.x0)), x1 = Math.min(plot.x1, sx(b.x1));
      if (x1 <= x0) continue;
      el('rect', { x: x0, y: plot.y0, width: x1 - x0, height: plot.h, class: 'band' }, g);
      if (b.label && x1 - x0 > 12) { const t = el('text', { x: (x0 + x1) / 2, y: plot.y0 + 12, 'text-anchor': 'middle', class: 'band-label' }, g); t.textContent = b.label; }
    }
  }
  axes(f, sx, sy, xT, yT, cfg);
  for (const s of cfg.series) {
    let d = '', pen = false;
    for (let i = 0; i < s.x.length; i++) {
      if (!Number.isFinite(s.y[i])) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + sx(s.x[i]).toFixed(1) + ' ' + sy(s.y[i]).toFixed(1);
      pen = true;
    }
    el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    if (cfg.endLabels) {
      let j = s.y.length - 1; while (j > 0 && !Number.isFinite(s.y[j])) j--;
      const t = el('text', { x: plot.x1 + 5, y: sy(s.y[j]) + 3.5, class: 'end-label' }, svg);
      t.textContent = s.name;
    }
  }
  if (cfg.series.length > 1) legend(host, cfg.series);
  // 游標（與影片同步）與滑過提示
  const cur = el('line', { y1: plot.y0, y2: plot.y1, class: 'cursor', visibility: 'hidden' }, svg);
  const hov = el('line', { y1: plot.y0, y2: plot.y1, class: 'hover-line', visibility: 'hidden' }, svg);
  const dots = cfg.series.map(s => el('circle', { r: 4, fill: s.color, class: 'hover-dot', visibility: 'hidden' }, svg));
  const hit = el('rect', { x: plot.x0, y: plot.y0, width: plot.w, height: plot.h, fill: 'transparent', style: 'cursor:crosshair' }, svg);
  const base = cfg.series[0];
  const nearest = (xv) => { let lo = 0, hi = base.x.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (base.x[m] < xv) lo = m + 1; else hi = m; } if (lo > 0 && Math.abs(base.x[lo - 1] - xv) < Math.abs(base.x[lo] - xv)) lo--; return lo; };
  const fmt = cfg.fmt ?? (v => v.toFixed(2));
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) * (f.width / r.width);
    const xv = xmin + (px - plot.x0) / plot.w * (xmax - xmin);
    const i = nearest(xv);
    const x = sx(base.x[i]);
    hov.setAttribute('x1', x); hov.setAttribute('x2', x); hov.setAttribute('visibility', 'visible');
    let html = `<b>${(cfg.xFmt ?? (v => v.toFixed(2) + ' s'))(base.x[i])}</b>`;
    cfg.series.forEach((s, k) => {
      const j = s === base ? i : Math.min(s.x.length - 1, i);
      const v = s.y[j];
      if (Number.isFinite(v)) { dots[k].setAttribute('cx', x); dots[k].setAttribute('cy', sy(v)); dots[k].setAttribute('visibility', 'visible'); }
      else dots[k].setAttribute('visibility', 'hidden');
      html += `<div><i style="background:${s.color}"></i>${cfg.series.length > 1 ? s.name + ' ' : ''}${Number.isFinite(v) ? fmt(v) : '–'}${cfg.unit ? ' ' + cfg.unit : ''}</div>`;
    });
    f.showTip(html, x, plot.y0 + 10);
    return base.x[i];
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', () => { hov.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); f.hideTip(); });
  hit.addEventListener('click', (ev) => { const x = move(ev); cfg.onPick?.(x); });
  return {
    setCursor(xv) {
      if (!Number.isFinite(xv) || xv < xmin || xv > xmax) { cur.setAttribute('visibility', 'hidden'); return; }
      const x = sx(xv); cur.setAttribute('x1', x); cur.setAttribute('x2', x); cur.setAttribute('visibility', 'visible');
    },
  };
}

/**
 * 長條圖。cfg: { height, items:[{ label, value, note, tone:'bad'|'warn'|undefined }], yLabel, fmt, unit, color,
 *   refLines:[{ value, label }], onPick(i) }
 */
export function barChart(host, cfg) {
  const f = frame(host, cfg.height ?? 190, { l: 38, r: 10, t: 22, b: 30 });
  const { svg, plot } = f;
  const vals = cfg.items.map(i => i.value);
  const ymax = Math.max(...vals, ...(cfg.refLines || []).map(r => r.value), 0.1) * 1.15;
  const yT = niceTicks(0, ymax, 4);
  const sy = v => plot.y1 - v / ymax * plot.h;
  const n = cfg.items.length;
  const slot = plot.w / Math.max(1, n);
  const bw = Math.min(46, Math.max(6, slot - 2 - Math.min(12, slot * 0.3)));
  const g0 = el('g', { class: 'axis' }, svg);
  for (const v of yT.ticks) {
    el('line', { x1: plot.x0, x2: plot.x1, y1: sy(v), y2: sy(v), class: 'grid' }, g0);
    const t = el('text', { x: plot.x0 - 6, y: sy(v) + 3.5, 'text-anchor': 'end', class: 'tick' }, g0); t.textContent = fmtTick(v, yT.step);
  }
  if (cfg.yLabel) { const t = el('text', { x: 4, y: 11, class: 'axis-label' }, g0); t.textContent = cfg.yLabel; }
  const fmt = cfg.fmt ?? (v => v.toFixed(2));
  const color = cfg.color ?? css('--s2');
  cfg.items.forEach((it, i) => {
    const cx = plot.x0 + slot * (i + 0.5);
    const y = sy(it.value), h = Math.max(1, plot.y1 - y), r = Math.min(4, bw / 2, h);
    const x = cx - bw / 2;
    const d = `M${x} ${plot.y1}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bw - r}Q${x + bw} ${y} ${x + bw} ${y + r}V${plot.y1}Z`;
    const bar = el('path', { d, fill: color, class: 'bar' + (it.tone ? ' tone-' + it.tone : '') }, svg);
    if (it.tone === 'bad') bar.setAttribute('fill', css('--bad'));
    else if (it.tone === 'warn') bar.setAttribute('fill', css('--warn'));
    const tl = el('text', { x: cx, y: plot.y1 + 15, 'text-anchor': 'middle', class: 'tick' }, svg); tl.textContent = it.label;
    if (n <= 8) { const tv = el('text', { x: cx, y: y - 5, 'text-anchor': 'middle', class: 'bar-value' }, svg); tv.textContent = fmt(it.value); }
    const hit = el('rect', { x: cx - slot / 2, y: plot.y0, width: slot, height: plot.h + 20, fill: 'transparent', style: cfg.onPick ? 'cursor:pointer' : '' }, svg);
    hit.addEventListener('pointerenter', () => { bar.classList.add('on'); f.showTip(`<b>${it.tipTitle ?? it.label}</b><div>${fmt(it.value)}${cfg.unit ? ' ' + cfg.unit : ''}</div>${it.note ? `<div class="dim">${it.note}</div>` : ''}`, cx, y); });
    hit.addEventListener('pointerleave', () => { bar.classList.remove('on'); f.hideTip(); });
    hit.addEventListener('click', () => cfg.onPick?.(i));
  });
  for (const r of cfg.refLines || []) {
    const y = sy(r.value);
    el('line', { x1: plot.x0, x2: plot.x1, y1: y, y2: y, class: 'ref-line' }, svg);
    const t = el('text', { x: plot.x1, y: y - 4, 'text-anchor': 'end', class: 'ref-label' }, svg); t.textContent = r.label;
  }
}

/**
 * 槓鈴路徑圖（等比例）。cfg: { height, reps:[{ index, down:[[x,y]…], up:[[x,y]…] }], colors:{ down, up }, unit:'cm' }
 * x 為前後（公分，往前為正），y 為高度（公分）。
 */
export function pathChart(host, cfg) {
  const f = frame(host, cfg.height ?? 300, { l: 38, r: 12, t: 12, b: 30 });
  const { svg, plot } = f;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const r of cfg.reps) for (const seg of [r.down, r.up]) for (const [x, y] of seg) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
  if (!Number.isFinite(xmin)) { xmin = -5; xmax = 5; ymin = 0; ymax = 50; }
  // 等比例：先以高度定比例，再把水平範圍置中補齊
  const yPad = (ymax - ymin) * 0.06 + 1; ymin -= yPad; ymax += yPad;
  const scale = plot.h / (ymax - ymin);
  const needW = plot.w / scale, mid = (xmin + xmax) / 2;
  const xa = Math.min(xmin - 2, mid - needW / 2), xb = Math.max(xmax + 2, mid + needW / 2);
  const s2 = Math.min(scale, plot.w / (xb - xa));
  const sx = v => plot.x0 + plot.w / 2 + (v - mid) * s2;
  const sy = v => plot.y1 - (v - ymin) * s2;
  const yT = niceTicks(ymin, ymax, 5), xT = niceTicks(mid - plot.w / 2 / s2, mid + plot.w / 2 / s2, Math.max(2, Math.floor(plot.w / 80)));
  axes(f, sx, sy, xT, yT, { yLabel: '高度（cm）', xLabel: '← 後　前後位置（cm）　前 →' });
  el('line', { x1: sx(0), x2: sx(0), y1: plot.y0, y2: plot.y1, class: 'grid zero' }, svg);
  const mk = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + sx(p[0]).toFixed(1) + ' ' + sy(p[1]).toFixed(1)).join('');
  const paths = [];
  cfg.reps.forEach((r) => {
    const g = el('g', { class: 'rep-path' }, svg);
    el('path', { d: mk(r.down), fill: 'none', stroke: cfg.colors.down, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
    el('path', { d: mk(r.up), fill: 'none', stroke: cfg.colors.up, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
    const hit = el('path', { d: mk([...r.down, ...r.up]), fill: 'none', stroke: 'transparent', 'stroke-width': 16, style: 'cursor:pointer' }, g);
    hit.addEventListener('pointerenter', (ev) => { paths.forEach(p => p.classList.toggle('dim', p !== g)); const b = svg.getBoundingClientRect(); f.showTip(`<b>第 ${r.index} 下</b><div>前後擺幅 ${r.range.toFixed(1)} cm</div>`, (ev.clientX - b.left), (ev.clientY - b.top)); });
    hit.addEventListener('pointerleave', () => { paths.forEach(p => p.classList.remove('dim')); f.hideTip(); });
    hit.addEventListener('click', () => cfg.onPick?.(r.index));
    paths.push(g);
  });
  legend(host, [{ name: '下降', color: cfg.colors.down }, { name: '起身', color: cfg.colors.up }]);
}

/**
 * 散佈＋迴歸線（負荷–速度）。cfg: { height, points:[{ x, y, label, current }], fit:{ a, b } | null,
 *   xLabel, yLabel, hline:{ y, label }, vline:{ x, label }, xMax }
 */
export function scatterFit(host, cfg) {
  const f = frame(host, cfg.height ?? 230, { l: 38, r: 14, t: 18, b: 32 });
  const { svg, plot } = f;
  const xs = cfg.points.map(p => p.x), ys = cfg.points.map(p => p.y);
  const xmax = Math.max(...xs, cfg.vline?.x ?? 0, cfg.xMax ?? 0) * 1.08 || 100;
  const xmin = 0;
  const ymax = Math.max(...ys, cfg.fit ? cfg.fit.a : 0, 0.5) * 1.1, ymin = 0;
  const sx = v => plot.x0 + (v - xmin) / (xmax - xmin) * plot.w;
  const sy = v => plot.y1 - (v - ymin) / (ymax - ymin) * plot.h;
  axes(f, sx, sy, niceTicks(xmin, xmax, Math.max(3, Math.floor(plot.w / 70))), niceTicks(ymin, ymax, 4), { xLabel: cfg.xLabel, yLabel: cfg.yLabel });
  if (cfg.fit) {
    const xEnd = Math.min(xmax, cfg.fit.b < 0 ? -cfg.fit.a / cfg.fit.b : xmax);
    el('line', { x1: sx(0), y1: sy(cfg.fit.a), x2: sx(xEnd), y2: sy(cfg.fit.a + cfg.fit.b * xEnd), class: 'fit-line' }, svg);
  }
  if (cfg.hline) {
    el('line', { x1: plot.x0, x2: plot.x1, y1: sy(cfg.hline.y), y2: sy(cfg.hline.y), class: 'ref-line' }, svg);
    const t = el('text', { x: plot.x0 + 4, y: sy(cfg.hline.y) - 4, class: 'ref-label' }, svg); t.textContent = cfg.hline.label;
  }
  if (cfg.vline && Number.isFinite(cfg.vline.x)) {
    el('line', { x1: sx(cfg.vline.x), x2: sx(cfg.vline.x), y1: plot.y0, y2: plot.y1, class: 'ref-line' }, svg);
    const t = el('text', { x: sx(cfg.vline.x) - 4, y: plot.y0 + 10, 'text-anchor': 'end', class: 'ref-label' }, svg); t.textContent = cfg.vline.label;
  }
  for (const p of cfg.points) {
    const c = el('circle', { cx: sx(p.x), cy: sy(p.y), r: p.current ? 6 : 5, fill: p.current ? css('--s1') : css('--s2'), stroke: css('--panel'), 'stroke-width': 2 }, svg);
    const hit = el('circle', { cx: sx(p.x), cy: sy(p.y), r: 16, fill: 'transparent' }, svg);
    hit.addEventListener('pointerenter', () => { c.setAttribute('r', 7); f.showTip(`<b>${p.x} kg</b><div>${p.y.toFixed(2)} m/s</div>${p.label ? `<div class="dim">${p.label}</div>` : ''}`, sx(p.x), sy(p.y)); });
    hit.addEventListener('pointerleave', () => { c.setAttribute('r', p.current ? 6 : 5); f.hideTip(); });
  }
  legend(host, [{ name: '這一組', color: css('--s1') }, { name: '先前紀錄', color: css('--s2') }]);
}
