// 抓舉、挺舉的結果畫面：分期卡片（時間帶＋指標表＋多次試舉切換）、依分期上色的槓鈴路徑、速度圖、紀錄。
// 卡片掛在 #view-result 裡的 lift-extra 容器（docs/lifts/SPEC.md 2.2）；樣式在 css/lift.css（.lift- 開頭）。
import { h, svg } from './shared/dom.js';
import { lineChart } from './charts.js';

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fin = Number.isFinite;
const fx = (v, d = 2) => (fin(v) ? v.toFixed(d).replace('-', '−') : '—');
const PHASE_COLOR = { pull1: '--s1', trans: '--warn', pull2: '--s2', pull: '--s1', turnover: '--good', recover: '--s3', dip: '--warn', drive: '--s2', jerkCatch: '--good', jerkRecover: '--s3' };
const colorOf = id => css(PHASE_COLOR[id] || '--muted') || '#888';
const CONF = { high: ['good', '信心高'], medium: ['warn', '信心中'], low: ['bad', '信心低（數字僅供參考）'] };

/**
 * 畫奧舉的卡片。host：lift-extra 容器；opts：{ res, seek(t), release, onSaveHistory(entry), history: [] , demo }
 * 回傳 { setTime(t), redraw() }。
 */
export function renderOlympic(host, opts) {
  const { res } = opts;
  const lifts = res.lifts || [];
  const isClean = res.exercise === 'cnj';
  let cur = 0;
  const charts = {};
  const card = h('div', { class: 'card lift-phase-card', id: 'lift-phases' });
  const velCard = h('div', { class: 'card lift-oly-vel', id: 'lift-oly-velocity' });
  const pathCard = h('div', { class: 'card lift-oly-path', id: 'lift-oly-path' });
  host.append(card, velCard, pathCard);

  function draw() {
    card.textContent = ''; velCard.textContent = ''; pathCard.textContent = '';
    const L = lifts[cur];
    card.append(h('div', { class: 'card-head' }, h('h2', { text: '分期' }), h('span', { class: 'sub', text: isClean ? '上膊＋上挺' : '抓舉' })));
    if (!L) { card.append(h('p', { class: 'fine', text: '沒有偵測到完整的試舉，所以沒有分期。' })); return; }
    if (lifts.length > 1) {
      card.append(h('div', { class: 'seg lift-attempts', role: 'group', 'aria-label': '選擇第幾次試舉' }, lifts.map((x, i) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(i === cur), 'data-attempt': x.index, text: `第 ${x.index} 次`, onclick: () => { cur = i; draw(); opts.seek?.(lifts[cur].events.tLiftoff - 0.3); } }))));
    }
    const conf = CONF[L.conf] || CONF.low;
    card.append(h('p', { class: 'fine' }, h('span', { class: 'flag ' + conf[0], text: conf[1] }), ' ', notesText(L)));
    // 時間帶
    const t0 = L.phases[0]?.t0 ?? L.events.tLiftoff, t1 = L.phases[L.phases.length - 1]?.t1 ?? t0 + 1;
    const span = Math.max(1e-3, t1 - t0);
    const band = h('div', { class: 'lift-phase-band', role: 'list', 'aria-label': '分期時間帶，點一段可以跳到那一期的開頭' });
    for (const p of L.phases) {
      const w = (p.t1 - p.t0) / span * 100;
      band.append(h('button', { type: 'button', role: 'listitem', class: 'lift-phase-seg', 'data-phase': p.id, style: { flexGrow: String(Math.max(0.0001, p.t1 - p.t0)), flexBasis: '0', background: colorOf(p.id) }, title: `${p.name} ${fx(p.t1 - p.t0)} 秒`, 'aria-label': `${p.name} ${fx(p.t1 - p.t0)} 秒，跳到這一期`, onclick: () => opts.seek?.(p.t0) }, w > 9 ? h('span', { text: p.name }) : null));
    }
    card.append(band);
    card.append(h('ul', { class: 'lift-phase-legend' }, L.phases.map(p => h('li', {}, h('i', { style: { background: colorOf(p.id) } }), `${p.name} `, h('b', { text: fx(p.t1 - p.t0) }), ' s'))));
    if (res.quality.fps < 50) card.append(h('p', { class: 'fine', text: `各期時間顯示到 0.01 秒，但這支影片約 ${fx(res.quality.fps, 0)} fps，誤差約 ±1 格（±${fx(1 / res.quality.fps)} 秒）。` }));
    // 指標表
    const m = L.metrics;
    const ref = L.conf === 'low' ? '（參考）' : '';
    const pvNote = res.quality.fps < 50 ? '（可能偏低）' : '';
    const rows = [
      ['峰值速度', fx(m.PV), 'm/s' + pvNote],
      isClean && fin(m.PV2) ? ['上挺峰值速度', fx(m.PV2), 'm/s' + pvNote] : null,
      ['最高點離地（槓鈴中心）', `${fx(m.hMaxAbs)}`, `m，身高的 ${fx(m.hMaxPct, 0)}%`],
      ['槓鈴下落（最高點→接槓）', fx(m.dropCm, 0), 'cm'],
      ['接槓時槓鈴離地', fx(m.yCatchAbs), 'm'],
      ['第一拉平均速度', fx(m.pull1Mv), 'm/s'],
      ['第一拉結束時速度', fx(m.vKnee1), 'm/s'],
      ['過渡期速度下降', fx(m.transDipPct, 0), '%'],
      ['接槓深度：大腿角', fx(m.thighCatch, 0), '°（0° = 髖膝同高）'],
      ['接槓深度：髖高', fx(m.hipCatchPct, 0), '%（相對站直）'],
      ['起槓：髖／膝／軀幹', `${fx(m.hipStart, 0)}／${fx(m.kneeStart, 0)}／${fx(m.trunkStart, 0)}`, '°'],
      ['起槓：槓鈴相對足中', fx(m.barVsFootStartCm, 1), 'cm（正＝前方）'],
      ['第二拉結束：髖／膝最大', `${fx(m.hipExt, 0)}／${fx(m.kneeExt, 0)}`, '°'],
      ['路徑：最靠身體', fx(m.dxBackCm, 1), 'cm' + ref],
      ['路徑：往前擺幅', fx(m.dxFwdCm, 1), 'cm' + ref],
      ['路徑：接槓位置', fx(m.dxCatchCm, 1), 'cm（正＝往前）' + ref],
      ['路徑：回勾量', fx(m.dxLoopCm, 1), 'cm' + ref],
      L.pathDir ? null : ['路徑：左右擺幅（不分前後）', fx(m.xRangeCm, 1), 'cm' + ref],
      ['腳的移動', fx(m.footMoveCm, 1), 'cm（正＝往前跳）'],
      isClean && fin(m.dipCm) ? ['上挺：預蹲深度', fx(m.dipCm, 0), 'cm'] : null,
      isClean && fin(m.jerkHeightAboveRackCm) ? ['上挺：鎖定比架槓高', fx(m.jerkHeightAboveRackCm, 0), 'cm'] : null,
    ].filter(Boolean);
    card.append(h('table', { class: 'lift-metric-table' }, h('tbody', {}, rows.map(r => h('tr', {}, h('th', { scope: 'row', text: r[0] }), h('td', {}, h('b', { class: 'mono', text: r[1] }), ' ', h('small', { text: r[2] })))))));
    card.append(h('p', { class: 'fine', text: '「—」表示這次算不出來（例如膝蓋看不清楚、沒有姿勢資料、或判斷不出選手面向哪一邊）。路徑的「前」是選手面對的方向，以離地點的鉛直線為 0。' }));
    // 紀錄
    if (opts.onSaveHistory) card.append(historyBox(L));
    drawVelocity(L);
    drawPath(L);
  }

  function notesText(L) {
    const t = [];
    if (L.notes.includes('knee_hidden') || L.notes.includes('knee_events_missing')) t.push('沒有切出第一拉／過渡（膝蓋看不清楚或找不到二次屈膝），只給整段提拉');
    if (L.notes.includes('no_jerk')) t.push('沒有偵測到上挺');
    if (L.notes.includes('track_low') || L.notes.includes('track_gap_fast')) t.push('最快的一段槓片追蹤不完整，路徑的公分數字只是參考');
    if (L.notes.includes('fps_low')) t.push('幀率低於 50 fps');
    if (L.notes.includes('peak_inconsistent')) t.push('找到的接槓點比最高點還高，事件時刻不可信');
    return t.join('；') + (t.length ? '。' : '');
  }

  function drawVelocity(L) {
    velCard.append(h('div', { class: 'card-head' }, h('h2', { text: '槓鈴速度' }), h('span', { class: 'sub', text: 'm/s，依分期' })));
    const k = res.kin;
    const host2 = h('div', {});
    velCard.append(host2);
    const pad = 0.6;
    const a = L.events.tLiftoff - pad, b = (L.phases[L.phases.length - 1]?.t1 ?? L.events.tCatch) + pad;
    // 顯示用：再平均 0.04 秒（和峰值速度的算法相同），雜訊比較不會蓋過形狀
    const wv = Math.max(1, Math.round(0.04 * (k.fps || 30)) | 1), hv = wv >> 1;
    const xs = [], ys = [];
    for (let i = 0; i < k.t.length; i++) if (k.t[i] >= a && k.t[i] <= b) { let sum = 0, c = 0; for (let j = Math.max(0, i - hv); j <= Math.min(k.t.length - 1, i + hv); j++) { sum += k.vy[j]; c++; } xs.push(k.t[i]); ys.push(sum / c); }
    const pvT = L.events.tPV;
    const series = [{ name: '垂直速度', color: css('--s2'), x: xs, y: ys }, { name: `峰值 ${fx(L.metrics.PV)} m/s`, color: css('--coral'), x: [pvT, pvT], y: [0, L.metrics.PV], width: 2.5 }];
    if (fin(L.events.tPV2)) series.push({ name: `上挺峰值 ${fx(L.metrics.PV2)} m/s`, color: css('--violet') || css('--coral'), x: [L.events.tPV2, L.events.tPV2], y: [0, L.metrics.PV2], width: 2.5 });
    charts.vel = lineChart(host2, {
      height: 210, yLabel: '速度（m/s）', xLabel: '時間（秒）', unit: 'm/s', zeroLine: true,
      series, bands: L.phases.map(p => ({ x0: p.t0, x1: p.t1, label: p.name.slice(0, 2) })), onPick: (x) => opts.seek?.(x),
    });
    velCard.append(h('p', { class: 'fine', text: '往上為正。底色是各期的範圍，直線是峰值速度的時刻。點一下圖表可以跳到那個時間。' }));
  }

  function drawPath(L) {
    pathCard.append(h('div', { class: 'card-head' }, h('h2', { text: '槓鈴路徑' }), h('span', { class: 'sub', text: '側面，等比例，依分期上色' })));
    const host2 = h('div', { class: 'chart lift-oly-pathchart' });
    pathCard.append(host2);
    const k = res.kin;
    const facing = L.pathDir ? (res.view?.facing ?? 1) : 1;
    const i0 = idx(k.t, L.events.tLiftoff);
    const x0 = k.x[i0], y0 = k.y[i0];
    const segs = L.phases.map(p => { const pts = []; for (let i = idx(k.t, p.t0); i <= idx(k.t, p.t1); i++) pts.push([(k.x[i] - x0) * 100 * facing, (k.y[i] - y0) * 100]); return { id: p.id, name: p.name, pts }; });
    drawPathSvg(host2, segs, L);
    pathCard.append(h('ul', { class: 'lift-phase-legend' }, L.phases.map(p => h('li', {}, h('i', { style: { background: colorOf(p.id) } }), p.name))));
    pathCard.append(h('p', { class: 'fine', text: L.pathDir ? '橫軸往右是選手面對的方向（遠離選手），0 是離地點的鉛直線（虛線）。標記：◀ 最靠身體、▶ 最往前、▲ 最高點、● 接槓。' : '這次判斷不出選手面向哪一邊（沒有姿勢資料，或拍攝角度偏離側面太多），橫軸只是畫面的左右，不分前後。' }));
  }

  function drawPathSvg(host2, segs, L) {
    const W = Math.max(240, Math.min(420, host2.clientWidth || 300)), H = 320;
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const s of segs) for (const [x, y] of s.pts) { xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
    if (!fin(xmin)) { xmin = -10; xmax = 10; ymin = 0; ymax = 100; }
    const pad = { l: 36, r: 10, t: 10, b: 28 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    ymin = Math.min(ymin, 0) - 4; ymax += 6;
    const scale = Math.min(ph / (ymax - ymin), pw / Math.max(20, xmax - xmin + 10));
    const mid = (xmin + xmax) / 2;
    const sx = v => pad.l + pw / 2 + (v - mid) * scale, sy = v => pad.t + ph - (v - ymin) * scale;
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '槓鈴路徑，依分期上色' });
    const g = svg('g', { class: 'axis' });
    const step = (ymax - ymin) > 120 ? 50 : 20;
    for (let v = Math.ceil(ymin / step) * step; v <= ymax; v += step) { g.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: sy(v), y2: sy(v), class: 'grid' }), svg('text', { x: pad.l - 5, y: sy(v) + 3.5, 'text-anchor': 'end', class: 'tick' }, String(v))); }
    const raw = 42 / scale, pow = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / pow;
    const xStep = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
    for (let v = Math.ceil((mid - pw / 2 / scale) / xStep) * xStep; v <= mid + pw / 2 / scale; v += xStep) g.append(svg('text', { x: sx(v), y: H - pad.b + 15, 'text-anchor': 'middle', class: 'tick' }, String(v)));
    g.append(svg('text', { x: 4, y: 10, class: 'axis-label' }, '高度（cm）'), svg('text', { x: W - pad.r, y: H - 3, 'text-anchor': 'end', class: 'axis-label' }, L.pathDir ? '← 選手　前後（cm）　前 →' : '左右（cm）'));
    root.append(g);
    root.append(svg('line', { x1: sx(0), x2: sx(0), y1: pad.t, y2: H - pad.b, class: 'grid zero', 'stroke-dasharray': '4 3' }));
    for (const s of segs) {
      if (s.pts.length < 2) continue;
      root.append(svg('path', { d: s.pts.map((p, i) => (i ? 'L' : 'M') + sx(p[0]).toFixed(1) + ' ' + sy(p[1]).toFixed(1)).join(''), fill: 'none', stroke: colorOf(s.id), 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'data-phase': s.id }));
    }
    // 標記
    const m = L.metrics, k = res.kin, facing = L.pathDir ? (res.view?.facing ?? 1) : 1;
    const i0 = idx(k.t, L.events.tLiftoff), x0 = k.x[i0], y0 = k.y[i0];
    const at = (tt) => { const i = idx(k.t, tt); return [(k.x[i] - x0) * 100 * facing, (k.y[i] - y0) * 100]; };
    const mark = (p, text) => root.append(svg('text', { x: sx(p[0]), y: sy(p[1]) + 4, 'text-anchor': 'middle', class: 'lift-mark', fill: css('--text') }, text));
    mark(at(L.events.tPeak), '▲');
    mark(at(L.events.tCatch), '●');
    if (L.pathDir && fin(m.dxBackCm)) {
      const findX = (t0, t1, fn) => { let best = null; for (let i = idx(k.t, t0); i <= idx(k.t, t1); i++) { const p = [(k.x[i] - x0) * 100 * facing, (k.y[i] - y0) * 100]; if (!best || fn(p[0], best[0])) best = p; } return best; };
      mark(findX(L.events.tLiftoff, L.events.tPV, (a, b) => a < b), '◀');
      mark(findX(L.events.tKnee2 ?? L.events.tLiftoff, L.events.tPeak, (a, b) => a > b), '▶');
    }
    host2.textContent = '';
    host2.append(root);
  }

  function historyBox(L) {
    const box = h('div', { class: 'lift-oly-history' });
    const load = opts.loadKg || 0;
    const btn = h('button', { type: 'button', class: 'btn small', text: '存下這次試舉', disabled: opts.demo || !(load > 0) });
    btn.addEventListener('click', () => { opts.onSaveHistory({ exercise: res.exercise, loadKg: load, pv: +L.metrics.PV.toFixed(3), hMaxPct: +L.metrics.hMaxPct.toFixed(1), drop: +L.metrics.dropCm.toFixed(1), date: new Date().toISOString().slice(0, 10) }); btn.disabled = true; btn.textContent = '已存下'; listUpdate(); });
    const list = h('ul', { class: 'history' });
    const listUpdate = () => {
      list.textContent = '';
      for (const e of (opts.history?.() || []).filter(e => e.exercise === res.exercise).slice(-8).reverse()) list.append(h('li', {}, h('span', { text: `${e.date ?? ''} · ${e.loadKg} kg · 峰值 ${fx(e.pv)} m/s · 最高點 ${fx(e.hMaxPct, 0)}% · 下落 ${fx(e.drop, 0)} cm` })));
    };
    listUpdate();
    box.append(h('h3', { text: '紀錄' }), h('p', { class: 'fine', text: opts.demo ? '示範模式不會儲存紀錄。' : load > 0 ? '只存峰值速度、最高點與下落距離（不進負荷–速度曲線）。紀錄只存在這台裝置的瀏覽器裡。' : '要存紀錄，請先在首頁填這次的重量。' }), btn, list);
    return box;
  }

  draw();
  return {
    setTime(t) { charts.vel?.setCursor(t); },
    redraw: draw,
    get current() { return cur; },
  };
}

function idx(t, time) {
  let lo = 0, hi = t.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < time) lo = m + 1; else hi = m; }
  return lo;
}
