// 短跑 v2 的結果頁（docs/sprint/SPEC_V2.md 9.1）：標頭、摘要磚、速度圖、逐步表、分段／飛行區／起跑、兩腳差、3D 人形、合理性檢查與資料品質、手動修正卡。
// 規則：
//   1. 每個數字都經過 estNode（共用的 estEl＋量測也附 ±）；est 的 show 是 false 時只有「—」與原因。
//   2. C12（只用合成資料驗證過）每個區塊寫一次，不在每個數字的說明裡重複（estNode 會拿掉）。
//   3. 固定的說明文字只從 export.js 的 NOTES 拿。
import { h, svg } from './shared/dom.js';
import { estEl } from './shared/estimate-view.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { MODES } from '../sports/sprint/modes.js';
import { NOTES, METRICS, STEP_KEYS, ANGLES, POINTS, SCALE_NAME, FOOT_NAME, errDigits, estText, withoutC12, readableInputs, scalePct, whyHidden, summaryTiles, stepConf, stepNotes, confName } from '../sports/sprint/export.js';

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fin = Number.isFinite;
/** 六個限制。o.numbers：這個分級會不會顯示數字；o.start：起跑模式有沒有開放（沒開放就不提起跑）。 */
export const limits = ({ numbers, start } = {}) => [
  `鏡頭不能動：不能跟拍、不能平移。${numbers ? '偵測到鏡頭移動就不給步長與速度。' : '鏡頭一動，著地就容易判斷錯。'}`,
  '看得到的範圍很短：只能分析畫面裡的幾步，也不是 30 m／60 m 的成績。',
  !numbers ? '這一版沒有距離與速度：標記可以不放，放了只用來找地面線。' : '標記最好放在跑者跑的那條線上：跑者每偏 0.5 公尺，距離就差約「0.5 ÷ 鏡頭距離」（鏡頭 8 公尺時約 6%）。',
  numbers ? '觸地時間需要高幀率：有效幀率 100 fps 以下不給單步的觸地與騰空時間。' : '腳著地的時間很短：請用慢動作（120 或 240 fps）拍，一般 30 fps 看不清楚是哪一格著地。',
  '左右腳不分：側面看時常把左右腳對調，所以只稱「奇數步的腳」「偶數步的腳」。',
  start ? '不是電子計時：起點是影片裡的第一個動作，不是鳴槍；時間不能和電子計時成績直接比較。' : '不是電子計時：影片裡的時間不能和電子計時的成績直接比較。',
];
/** 一個 est 的元素：可以顯示 → estEl（量測也附 ±）；不顯示 → 「—」按鈕，點了說明原因（data-why）。 */
export function estNode(e, m = {}, why = '') {
  const x = readableInputs(withoutC12(e));
  if (!x?.show) { const t = why || x?.reason || '這支影片量不到這一項'; return h('button', { type: 'button', class: 'sprint-dash', 'data-why': t, 'aria-label': `${m.name || '這一項'}沒有數字：${t}` }, '—'); }
  const ed = errDigits(x.err, m.digits ?? 0);
  const el = estEl(x, { unit: m.unit, digits: m.digits, errDigits: ed, name: m.name });
  if (x.level === 'measure' && x.err != null) el.querySelector('.est-v').after(h('span', { class: 'est-pm' }, `± ${fmtNum(x.err, ed)}`));
  return el;
}
const head = (title, sub) => h('div', { class: 'card-head' }, h('h2', {}, title), sub ? h('span', { class: 'sub' }, sub) : null);
const fine = (id, ...t) => h('p', { class: 'fine', id }, ...t);
/** 一組數字裡只要有一個有顯示，就在區塊寫一次 C12。 */
const c12 = (ests, id) => (ests.some(e => e?.show) ? fine(id, NOTES.C12 + '。') : null);
const c3 = (r) => (r.calib.kind === 'height' && r.quality.lengthOk ? h('p', { class: 'fine sprint-c3' }, NOTES.C3(scalePct(r) ?? '—')) : null);
/** 只放有的節點（append 會把 null 變成文字）。 */
const put = (el, ...k) => { el.append(...k.flat(Infinity).filter(x => x != null && x !== false)); return el; };
export const footName = (f, first) => `${FOOT_NAME[f]}${first === 'L' || first === 'R' ? `（${(f === 'A') === (first === 'L') ? '左' : '右'}）` : ''}`;

// ---------- 圖：± 帶、帶誤差棒的點、直線（共用的 lineChart 沒有這三樣） ----------
/**
 * cfg：{ height, label, xLabel, yLabel, xFmt(v), yDigits, integerX, vlines: [{ x, label }],
 *        line: { x, y, err, color } | null, points: [{ x, y, err, color, hollow, tip }], xRange }
 * 回傳 { setCursor(x) }。
 */
export function errChart(host, cfg) {
  host.textContent = ''; host.classList.add('chart');
  const W = Math.max(260, Math.round(host.clientWidth || 320)), H = cfg.height ?? 190, P = { x0: 40, x1: W - 12, y0: 26, y1: H - 32 };
  const ln = cfg.line, pts = (cfg.points || []).filter(p => fin(p.x) && fin(p.y));
  const xs = [...(ln ? ln.x.filter((x, i) => fin(x) && fin(ln.y[i])) : []), ...pts.map(p => p.x), ...(cfg.vlines || []).map(v => v.x)];
  const ys = [...(ln ? ln.y.flatMap((y, i) => (fin(y) ? [y - (ln.err?.[i] || 0), y + (ln.err?.[i] || 0)] : [])) : []), ...pts.flatMap(p => [p.y - (p.err || 0), p.y + (p.err || 0)])];
  if (!ys.length) return { setCursor() {} };
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const px = (x1 - x0) * 0.05 || 0.5, py = (y1 - y0) * 0.1 || Math.abs(y1) * 0.1 || 0.1; x0 -= px; x1 += px; y0 -= py; y1 += py;
  const sx = (v) => P.x0 + (v - x0) / (x1 - x0) * (P.x1 - P.x0), sy = (v) => P.y1 - (v - y0) / (y1 - y0) * (P.y1 - P.y0);
  const ticks = (a, b, n) => { const raw = (b - a) / n, k = 10 ** Math.floor(Math.log10(raw)), f = raw / k, st = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * k; const out = []; for (let v = Math.ceil(a / st - 1e-9) * st; v <= b + 1e-9; v += st) out.push(v); return { out, d: Math.max(0, -Math.floor(Math.log10(st) + 1e-9)) }; };
  const g = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': cfg.label });
  const add = (t, a, text) => { const e = svg(t, a, text); g.append(e); return e; };
  const ty = ticks(y0, y1, 4);
  for (const v of ty.out) { add('line', { x1: P.x0, x2: P.x1, y1: sy(v), y2: sy(v), class: 'grid' }); add('text', { x: P.x0 - 6, y: sy(v) + 3.5, 'text-anchor': 'end', class: 'tick' }, fmtNum(v, ty.d)); }
  const tx = cfg.xTicks ? { out: cfg.xTicks, d: 0 } : ticks(x0, x1, Math.max(3, Math.floor((P.x1 - P.x0) / 70)));
  let lastX = -1e9;
  for (const v of tx.out) { const X = sx(v), t = cfg.xFmt ? cfg.xFmt(v) : fmtNum(v, tx.d); if (X - lastX < (cfg.xGap ?? 30)) continue; lastX = X; add('text', { x: X, y: P.y1 + 15, 'text-anchor': 'middle', class: 'tick' }, t); }
  add('text', { x: 4, y: 11, class: 'axis-label' }, cfg.yLabel || ''); add('text', { x: P.x1, y: H - 3, 'text-anchor': 'end', class: 'axis-label' }, cfg.xLabel || '');
  let vx = -1e9;
  for (const v of (cfg.vlines || []).slice().sort((a, b) => a.x - b.x)) { const X = sx(v.x); add('line', { x1: X, x2: X, y1: P.y0, y2: P.y1, class: 'ref-line' }); if (X - vx > 34) { vx = X; add('text', { x: X, y: P.y0 - 4, 'text-anchor': 'middle', class: 'ref-label' }, v.label); } }
  if (ln) {
    const runs = []; let cur = null;
    ln.x.forEach((x, i) => { if (fin(x) && fin(ln.y[i])) { cur ||= (runs.push([]), runs[runs.length - 1]); cur.push(i); } else cur = null; });
    for (const run of runs) {
      const p = (f) => run.map((i, k) => `${k ? 'L' : 'M'}${sx(ln.x[i]).toFixed(1)} ${sy(f(i)).toFixed(1)}`).join('');
      if (ln.err) add('path', { class: 'sprint-errband', d: p(i => ln.y[i] + (ln.err[i] || 0)) + run.slice().reverse().map(i => `L${sx(ln.x[i]).toFixed(1)} ${sy(ln.y[i] - (ln.err[i] || 0)).toFixed(1)}`).join('') + 'Z', fill: ln.color, opacity: 0.22 });
      add('path', { d: p(i => ln.y[i]), fill: 'none', stroke: ln.color, 'stroke-width': 2, 'stroke-linejoin': 'round' });
    }
  }
  for (const p of pts) {
    const X = sx(p.x), q = svg('g', { class: 'sprint-pt' });
    if (p.err) { const a = sy(p.y - p.err), b = sy(p.y + p.err); q.append(svg('path', { class: 'sprint-errbar', d: `M${X} ${a}V${b}M${X - 4} ${a}h8M${X - 4} ${b}h8`, stroke: p.color, 'stroke-width': 1.5, fill: 'none' })); }
    q.append(svg('circle', { cx: X, cy: sy(p.y), r: 4, fill: p.hollow ? css('--panel') : p.color, stroke: p.color, 'stroke-width': 1.5 }), svg('title', {}, p.tip || ''));
    g.append(q);
  }
  const cur = add('line', { y1: P.y0, y2: P.y1, class: 'cursor', visibility: 'hidden' });
  host.append(g);
  return { setCursor(x) { const on = fin(x) && x >= x0 && x <= x1; cur.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) { cur.setAttribute('x1', sx(x)); cur.setAttribute('x2', sx(x)); } } };
}
export const legend = (items) => h('div', { class: 'chart-legend' }, items.map(([name, color]) => h('span', { class: 'key' }, h('i', { style: { background: color } }), name)));

// ---------- 1. 標頭 ----------
/** bare：這個分級一個數字都不顯示 → 不寫信心，也不寫 C1（「這些數字」）。 */
export function renderHead(host, r, meta, bare) {
  host.textContent = '';
  const q = r.quality, d = meta.at || new Date();
  const b = (id, t) => h('span', { class: 'sprint-badge', 'data-badge': id }, t);
  const pct = scalePct(r);
  put(host,
    h('p', { class: 'sprint-sub' }, h('b', { id: 'sprint-mode-name' }, MODES[r.mode].name), ` ${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`),
    h('div', { class: 'sprint-badges' },
      b('fps', `有效幀率 ${fin(q.fpsEff) ? q.fpsEff.toFixed(0) : '—'} fps`),
      b('scale', `比例尺 ${q.lengthOk ? `${SCALE_NAME[r.calib.kind]}${pct != null ? ` ±${pct} %` : ''}` : r.calib?.kind && r.calib.kind !== 'none' ? '不採用' : '沒有'}`),
      bare ? null : b('conf', `信心：時間 ${confName(q.timeConf)}／距離 ${confName(q.lengthOk ? q.lengthConf : null)}`)),
    bare ? null : h('p', { class: 'fine', id: 'sprint-c1' }, NOTES.C1));
}

// ---------- 上線分級還沒有任何數字時的說明 ----------
export function renderEmpty(host, r) {
  host.textContent = '';
  put(host, head('這一版還不顯示任何數字'),
    h('p', { id: 'sprint-tier-note' }, '每一項數字都要先用真實影片驗證過才會顯示。短跑還在驗證中，目前沒有任何一項通過。'),
    h('p', {}, '現在可以做的：'),
    h('ul', { class: 'sprint-list' },
      h('li', {}, '放慢回放，或一格一格看。'),
      h('li', {}, '直接跳到每一次著地。著地是程式判斷的，可能漏掉或多出一次，可以在「手動修正」改。'),
      r.pose.hasWorld ? h('li', {}, '從不同的角度看 3D 人形。') : null));
}
export function renderJumps(host, r) {
  host.textContent = '';
  put(host, r.steps.map(s => h('button', { type: 'button', class: 'btn small', 'data-goto': String(s.tTouch) }, `第 ${s.index} 次著地`)));
}

// ---------- 2. 摘要磚 ----------
export function renderTiles(host, r) {
  host.textContent = '';
  const T = summaryTiles(r);
  put(host, T.map(t => h('div', { class: 'tile sprint-tile', 'data-tile': t.key },
    h('div', { class: 'k' }, t.name),
    h('div', { class: 'v' }, t.est.show ? estNode(t.est, t) : '—'),
    h('div', { class: 'n' }, t.est.show ? NOTES.C12 : whyHidden(t.est, t.gate, r)))),
  h('div', { class: 'tile sprint-tile-wide', 'data-tile': 'steps' }, h('div', { class: 'k' }, '分析到'), h('div', { class: 'v' }, `${r.summary.nSteps} 步`), h('div', { class: 'n' }, `${r.summary.nContacts} 次著地`)));
}
export const heightNote = c3;

// ---------- 5. 圖 ----------
/** 回傳 { setTime(t) }：回放時移動速度圖上的線。 */
export function renderCharts(host, r) {
  host.textContent = '';
  put(host, head('圖表', '± 是 1 個標準差'));
  const add = (id, title, fn, ...notes) => { const el = h('div', { class: 'sprint-chart', 'data-chart': id }); put(host, h('h3', { class: 'sprint-chart-title' }, title), el); const c = fn(el); put(host, notes); return c; };
  const s1 = css('--s1') || '#EE6C4D', s2 = css('--s2') || '#2FAFC0';
  const C = r.base?.contacts || [], toM = r.quality.lengthOk ? r.calib.toMeters : null;
  const mid = (i) => (toM && C[i + 1] ? (toM(C[i].xPx) + toM(C[i + 1].xPx)) / 2 : NaN);
  let speed = null;
  const sp = toM ? r.steps.map((s, i) => ({ s, i })).filter(({ s, i }) => s.m.stepSpeed.show && fin(mid(i))).map(({ s, i }) => ({ x: mid(i), y: s.m.stepSpeed.value, err: s.m.stepSpeed.err, color: s1, tip: `第 ${s.index} 步 ${estText(s.m.stepSpeed, METRICS.stepSpeed)}` })) : [];
  const hasLine = toM && r.com?.v && r.com.level !== 'hidden';
  if (hasLine || sp.length) {
    const k = Math.max(1, Math.round((r.quality.fpsEff || 60) / 40)), pick = (a) => (a ? Array.from(a).filter((_, i) => i % k === 0) : null);
    speed = add('speed', `速度對位置（比例尺：${SCALE_NAME[r.calib.kind]}${r.calib.kind === 'height' ? '，身高換算' : ''}；${NOTES.C12}）`.replace('身高換算，身高換算', '身高換算'), (el) => errChart(el, {
      height: 210, label: '速度對位置', xLabel: '位置（m）', yLabel: 'm/s',
      line: hasLine ? { x: pick(r.com.xM), y: pick(r.com.v), err: pick(r.com.vErr), color: s2 } : null, points: sp,
      vlines: r.splits.map(s => ({ x: s.m, label: `${s.m} m` })),
    }),
    legend([...(hasLine ? [[r.com.source === 'com' ? '質心速度（帶＝±）' : '髖的速度（帶＝±）', s2]] : []), ...(sp.length ? [['每一步的速度', s1]] : []), ['標記', css('--muted')]]),
    hasLine ? h('p', { class: 'fine sprint-c14' }, r.com.source === 'com' ? NOTES.C14 : '質心估不準，改用髖。') : null, c3(r));
  }
  const perStep = (key, color) => { const m = METRICS[key], ss = r.steps.filter(s => s.m[key].show); if (!ss.length) return; add(key, `每一步的${m.name}（${m.unit}）`, (el) => errChart(el, { height: 170, label: `每一步的${m.name}`, xLabel: '步', xTicks: ss.map(s => s.index), xGap: 14, points: ss.map(s => ({ x: s.index, y: s.m[key].value, err: s.m[key].err, color, tip: `第 ${s.index} 步 ${estText(s.m[key], m)}` })) }), m.kind === 'len' ? c3(r) : null); };
  perStep('length', s2); perStep('freq', s1); perStep('contact', css('--s3') || '#9F84EC');
  if (!host.querySelector('.sprint-chart')) put(host, h('p', { class: 'fine' }, '這次沒有可以畫的數字。'));
  return { setTime(t) { if (!speed || !hasLine) return; const T = r.com.t; let lo = 0, hi = T.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] < t) lo = m + 1; else hi = m; } speed.setCursor(r.com.xM[lo]); } };
}

// ---------- 6. 逐步表（< 1280 px 時每一步一張卡，同一份表格用樣式排） ----------
export function renderSteps(host, r, { firstFoot = null, bare = false } = {}) {
  host.textContent = '';
  const HEADS = { contact: '觸地（秒）', flight: '騰空（秒）', length: '步長（m）', freq: '步頻（步／秒）', stepSpeed: '速度（m/s）', tdDist: '著地距離（m）', duty: '支撐比例', fcRatio: '騰空÷觸地' };
  const td = (label, cls, ...k) => put(h('td', { role: 'cell', class: cls || null, 'data-label': label }), k);
  const angleCell = (s, p) => {
    const A = s.angles[p], ks = Object.keys(ANGLES), label = `角度：${POINTS[p]}`, gk = (k) => 'ang' + k[0].toUpperCase() + k.slice(1);
    if (ks.every(k => !A[k].show)) { const w = ks.map(k => whyHidden(A[k], gk(k), r)); if (new Set(w).size === 1) return td(label, 'sprint-ang', estNode(A.trunk, { name: label }, w[0])); }
    return td(label, 'sprint-ang', put(h('details', {}), h('summary', {}, `${POINTS[p]}的角度`), ks.map(k => h('div', { class: 'sprint-ang-row' }, h('span', {}, ANGLES[k]), estNode(A[k], { name: ANGLES[k], digits: 0, unit: '°' }, whyHidden(A[k], gk(k), r))))));
  };
  const row = (s, i, last) => {
    const flagged = r.sanity.some(x => x.step === s.index);
    const notes = stepNotes(r, i);
    if (flagged) notes.push('合理性檢查有標出這一步');
    const conf = stepConf(r, i);
    return put(h('tr', { role: 'row', 'data-step': String(s.index), class: conf && !bare ? 'sprint-c-' + conf : null }),
      h('th', { scope: 'row', role: 'rowheader' }, `${last ? '最後一次著地' : `第 ${s.index} 步`}`, h('small', {}, footName(s.foot, firstFoot))),
      td('著地（秒）', '', s.td.show ? estNode(s.td, { name: '著地時刻', digits: 3 }) : null, h('button', { type: 'button', class: 'btn small ghost', 'data-goto': String(s.tTouch), 'aria-label': `回放跳到第 ${s.index} 次著地` }, s.td.show ? '看這一格' : `第 ${s.index} 次著地`)),
      STEP_KEYS.map(k => td(HEADS[k], '', last && ['flight', 'length', 'freq', 'stepSpeed'].includes(k) && !s.m[k].show ? h('span', { class: 'sprint-none' }, '沒有下一步') : estNode(s.m[k], { ...METRICS[k], unit: '' }, whyHidden(s.m[k], METRICS[k].gate, r)))),
      Object.keys(POINTS).map(p => angleCell(s, p)),
      td('備註', 'sprint-notes' + (notes.length ? '' : ' sprint-empty'), notes.join('；')));
  };
  const n = r.summary.nSteps;
  const any = (f) => r.steps.some(s => f(s));
  const toggle = h('button', { type: 'button', class: 'btn small', id: 'sprint-open-angles', 'aria-pressed': 'false' }, '展開全部角度');
  toggle.addEventListener('click', () => { const on = toggle.getAttribute('aria-pressed') !== 'true'; toggle.setAttribute('aria-pressed', String(on)); toggle.textContent = on ? '收起角度' : '展開全部角度'; for (const d of host.querySelectorAll('.sprint-ang > details')) d.open = on; });
  put(host, head('每一步', '第 i 步＝第 i 次著地到下一次著地'),
    r.steps.some(s => Object.values(s.angles).some(a => Object.values(a).some(e => e.show))) ? h('div', { class: 'sprint-steps-bar' }, toggle) : null,
    h('div', { class: 'table-wrap sprint-scroll' }, h('table', { class: 'sprint-table', role: 'table' },
      h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ['步', '著地（秒）', ...STEP_KEYS.map(k => HEADS[k]), ...Object.values(POINTS).map(p => `角度：${p}`), '備註'].map(t => h('th', { scope: 'col', role: 'columnheader' }, t)))),
      h('tbody', { role: 'rowgroup' }, r.steps.slice(0, n).map((s, i) => row(s, i, false))),
      h('tfoot', { role: 'rowgroup' }, r.steps.slice(n).map((s, i) => row(s, n + i, true))))),
    h('p', { class: 'fine sprint-why', id: 'sprint-why', role: 'status', hidden: true }),
    fine('sprint-length-note', `${bare ? '' : '底色表示時間的信心（深＝低）。步長是腳尖到腳尖；著地距離是著地那一刻腳尖在質心前方多遠（用腳尖）。'}${NOTES.C12}。`),
    any(s => s.m.fcRatio.level !== 'hidden') ? fine('sprint-c13', '騰空÷觸地：', NOTES.C13) : null,
    any(s => s.m.tdDist.show) ? h('p', { class: 'fine sprint-c14' }, NOTES.C14) : null,
    any(s => Object.values(s.angles).some(a => Object.values(a).some(e => e.level !== 'hidden'))) ? fine('sprint-c6', '觸地中點是時間的一半，不是質心在腳正上方的時刻。', NOTES.C6) : null, c3(r));
}
/** 點「—」：把原因放在被點的那一格裡（手機上才看得到），整頁只有一則。 */
export function showWhy(view, btn) {
  const p = view.querySelector('#sprint-why'); if (!p) return;
  p.textContent = btn.dataset.why; p.hidden = false;
  (btn.closest('.sprint-ang-row, td, .sprint-row-v') || btn.parentElement).append(p);
}

// ---------- 7. 起跑、分段、飛行區 ----------
const kvRow = (name, ...k) => put(h('li', { class: 'sprint-row' }), h('span', { class: 'sprint-row-k' }, name), put(h('span', { class: 'sprint-row-v' }), k));
/** 分段的時刻看的是哪一點通過標記：質心估不準時整支改用髖。 */
const byCom = (r) => (r.com?.source === 'hip' ? '以兩髖中點通過標記為準（質心估不準）' : '以質心通過標記為準');
const T3 = { unit: '秒', digits: 3 };
export function renderStart(host, r, seek) {
  host.hidden = !r.start; host.textContent = '';
  if (!r.start) return;
  const s = r.start;
  const rows = [['第一個動作', s.tFirstMove, T3, 1], ['後腳離地', s.tRearOff, T3, 1], ['前腳離地（起跑離地）', s.tFrontOff, T3, 1], ['起跑離地時間', s.clearanceSec, T3], ['離地時的速度', s.vAtClear, { unit: 'm/s', digits: 2 }], ['離地時的軀幹前傾', s.trunkAtClear, { unit: '°', digits: 0 }], ['第一步步長', s.firstStepM, { unit: 'm', digits: 2 }], ['起跑線到第一次著地', s.lineToFirstM, { unit: 'm', digits: 2 }]];
  put(host, head('起跑', '時刻是影片裡的秒數'), h('ul', { class: 'sprint-rows' }, rows.map(([n, e, m, go]) => kvRow(n, estNode(e, { ...m, name: n }), go && e?.show ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => seek(e.value) }, '看這一格') : null))), c12(rows.map(x => x[1]), 'sprint-start-note'));
}
export function renderSplits(host, r) {
  host.textContent = '';
  if (r.mode === 'flyzone' && r.fly) {
    const f = r.fly, m2 = { unit: 'm/s', digits: 2 };
    put(host, head('飛行區', byCom(r)),
      h('ul', { class: 'sprint-rows', id: 'sprint-fly' },
        kvRow('區長（你填的）', `${f.lengthM} m`),
        kvRow('飛行區時間', estNode(f.time, METRICS.flyTime)), kvRow('飛行區平均速度', estNode(f.speed, METRICS.flySpeed)),
        kvRow('區頭的速度', estNode(f.vEntry, { ...m2, name: '區頭的速度' })), kvRow('區尾的速度', estNode(f.vExit, { ...m2, name: '區尾的速度' }))),
      f.accelerating === true ? fine('sprint-accelerating', '跑者在區內還在加速，這個數字會比他能跑到的速度低。') : null,
      fine('sprint-c5', NOTES.C5), c12([f.time, f.speed, f.vEntry, f.vExit], 'sprint-splits-note'));
    return;
  }
  const start = r.mode === 'start';
  put(host, head('分段時間', byCom(r)));
  if (!r.splits.length) { put(host, h('p', { class: 'fine' }, r.quality.cameraMoving ? '鏡頭有移動，不給分段。' : r.calib.kind === 'height' ? '身高換算沒有實體的標記，不給分段。' : '沒有可用的地面標記，不給分段。')); return; }
  put(host, h('div', { class: 'table-wrap' }, h('table', { class: 'sprint-split-table' },
    h('thead', {}, h('tr', {}, ['標記', ...(start ? ['從第一個動作起算'] : []), '和前一個標記之間'].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, r.splits.map((s, i) => put(h('tr', { 'data-split': String(s.m) }), h('th', { scope: 'row' }, `${s.m} m`),
      start ? h('td', {}, estNode(s.fromStart, { ...T3, name: `到 ${s.m} m` }, whyHidden(s.fromStart, 'splitStart', r))) : null,
      h('td', {}, i ? estNode(s.segment, { ...T3, name: `${r.splits[i - 1].m}–${s.m} m` }, whyHidden(s.segment, 'splitSeg', r)) : h('span', { class: 'sprint-none' }, '第一個標記'))))))),
  start ? fine('sprint-c4', NOTES.C4) : null, fine('sprint-splits-note', NOTES.C12 + '。'));
}

// ---------- 8. 兩腳差 ----------
const ASYM_ROWS = { contact: '觸地時間', flight: '騰空時間', stepTime: '步的時間', length: '步長' };
export function renderAsym(host, r, firstFoot) {
  host.textContent = '';
  put(host, head('兩腳差', '奇數步的腳／偶數步的腳'));
  if (!r.asym) put(host, h('p', { class: 'fine', id: 'sprint-asym-none' }, '起跑與加速時每一步都在變、步數也少，不給兩腳差。'));
  else {
    const ks = Object.keys(ASYM_ROWS), rows = ks.map((k) => {
      const { est: e, verdict } = r.asym[k];
      if (verdict === 'few') return [k, ['資料不足（每隻腳至少 3 次著地）']];
      if (!e.show) return [k, [e.reason]];
      if (verdict !== 'A' && verdict !== 'B') return [k, ['分不出差異']];
      const o = verdict === 'A' ? 'B' : 'A';
      return [k, [`${footName(verdict, firstFoot)}比${footName(o, firstFoot)}多 `, estNode({ ...e, value: Math.abs(e.value) }, { name: ASYM_ROWS[k] + '的兩腳差', unit: '%', digits: 1 })]];
    });
    const same = rows.every(([, v]) => v.length === 1 && v[0] === rows[0][1][0] && v[0] !== '分不出差異');
    put(host, h('ul', { class: 'sprint-rows' }, same ? kvRow(Object.values(ASYM_ROWS).join('、'), rows[0][1]) : rows.map(([k, v]) => { const li = kvRow(ASYM_ROWS[k], v); li.dataset.asym = k; return li; })), c12(ks.map(k => r.asym[k].est), 'sprint-asym-note'));
  }
  put(host, fine('sprint-c8', NOTES.C8));
}

// ---------- 9. 3D 人形 ----------
/** 有 world 才顯示；three.js 用到才載入。回傳 { setFrame(i), destroy(), ready }。 */
export function renderFigure(host, r, { frames, fps, stops, current }) {
  host.textContent = ''; host.hidden = !r.pose.hasWorld;
  if (!r.pose.hasWorld) return { setFrame() {}, destroy() {}, ready: Promise.resolve(false) };
  let viewer = null, gone = false, follow = true, last = current ?? 0;
  const box = h('div', { class: 'viewer3d sprint-figure' });
  const idx = (t) => { let k = 0; for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - t) < Math.abs(frames[k].t - t)) k = i; return k; };
  const sel = h('select', { id: 'sprint-figure-stop', 'aria-label': '人形停在哪一格' }, h('option', { value: '' }, '跟著回放'), stops.map((s, i) => h('option', { value: String(i) }, s.name)));
  const views = h('div', { class: 'sprint-figure-views' });
  put(host, head('3D 人形', '拖曳可以旋轉'), box, h('div', { class: 'sprint-figure-bar' }, h('label', { class: 'field' }, h('span', {}, '停在'), sel), views), fine('sprint-c7', NOTES.C7));
  const show = (i) => { last = i; if (follow) viewer?.setFrame(i); };
  sel.addEventListener('change', () => { follow = sel.value === ''; viewer?.setFrame(follow ? last : idx(stops[Number(sel.value)].t)); });
  const ready = import('./shared/figure3d.js').then(({ createFigureViewer, viewButtons }) => {
    if (gone) return false;
    // 沒有抓到人的格沿用前一格，人形不會消失又出現
    let keep = null; const fr = frames.map(f => { if (f.world) keep = f.world; return { world: f.world || keep }; }); const first = fr.find(f => f.world); for (const f of fr) f.world ||= first?.world;
    // MediaPipe 的 world：x 往畫面右、y 往下、z 往遠離鏡頭。y、z 都反過來才不會左右相反；az = 0 就是鏡頭看到的方向（跑者的側面）
    const up = fr.map(f => ({ world: f.world && f.world.map(q => [q[0], -q[1], -q[2]]) })), d = r.base?.dirSign || 1, V = (id, name, az, elv = 0.12) => ({ id, name, az, elv, dist: 5 });
    viewer = createFigureViewer(box, { frames: up, views: [V('cam', '側面（鏡頭）', 0), V('front', '正面', d * Math.PI / 2), V('back', '後方', -d * Math.PI / 2), V('top', '上方', 0, 1.38)], label: '跑者的 3D 人形' });
    if (!viewer) { box.replaceWith(h('p', { class: 'fine' }, '這個瀏覽器不能顯示 3D。')); return false; }
    views.append(viewButtons(viewer)); viewer.setFrame(last);
    return true;
  }).catch((e) => { console.warn('3D 人形載入失敗', e); box.replaceWith(h('p', { class: 'fine' }, '3D 人形載入失敗。')); return false; });
  return { setFrame: show, ready, get info() { return viewer?.info(); }, destroy() { gone = true; viewer?.dispose(); viewer = null; } };
}

// ---------- 11. 合理性檢查、資料品質、比例尺的誤差 ----------
export function renderSanity(host, r) {
  host.textContent = '';
  put(host, head('合理性檢查', '設定或偵測的錯誤'),
    r.sanity.length ? h('ul', { class: 'sprint-list' }, r.sanity.map(s => h('li', { 'data-sanity': s.id }, s.text))) : h('p', { class: 'fine', id: 'sprint-sanity-none' }, '沒有標出任何項目。'),
    fine('sprint-c9', NOTES.C9));
}
export function renderQuality(host, r, meta, lim) {
  const q = r.quality || {}, c = r.calib || {}, G = r.base?.ground, kv = h('dl', { class: 'kv' });
  const add = (k, v) => kv.append(h('dt', {}, k), h('dd', {}, v)), pc = (x) => `±${(x * 100).toFixed(1)} %`;
  host.textContent = '';
  add('有效幀率', fin(q.fpsEff) ? `${q.fpsEff.toFixed(0)} fps${meta.slow > 1 ? `（慢動作 ${meta.slow} 倍換算後）` : ''}` : '—');
  add('找到人的影格', fin(q.posePct) ? `${(q.posePct * 100).toFixed(0)}%` : '—');
  add('跑者高度', fin(q.H) ? `${q.H.toFixed(0)} 像素（腳踝到鼻子）` : '—');
  add('鏡頭', q.camera?.known ? (q.camera.moving ? '有移動' : '固定') : meta.demo ? '（模擬資料）' : '量不到');
  add('姿勢來源', `${r.pose.source === 'mediapipe' ? 'MediaPipe' : r.pose.source}${r.pose.model ? `（${{ lite: '快速', full: '標準', heavy: '精準' }[r.pose.model] || r.pose.model}）` : ''}`);
  add('比例尺', `${SCALE_NAME[c.kind] || '沒有'}${c.kind !== 'none' && !q.lengthOk ? '：不採用' : ''}`);
  if (fin(q.scaleRel)) add('比例尺的誤差（合計）', pc(q.scaleRel));
  for (const [k, n] of [['marker', '　標記（點選與皮尺）'], ['plane', '　平面（跑者不在標記那條線上）'], ['persp', '　透視（鏡頭左右偏）'], ['height', '　身高換算']]) if (fin(c.parts?.[k])) add(n, pc(c.parts[k]));
  if (c.D && fin(c.D.value)) add('鏡頭距離', `${c.D.value.toFixed(1)}${fin(c.D.sd) ? ` ± ${c.D.sd.toFixed(1)}` : ''} m（${{ user: '你填的', lines: '由標記的兩端估計', fov: '估計：假設 1 倍鏡頭' }[c.D.source] ?? '估計'}）`);
  if (G?.ok && fin(G.impliedYawDeg)) add('標記隱含的鏡頭偏轉', `約 ${Math.abs(G.impliedYawDeg).toFixed(0)}°${G.needsConfirm ? '（你在標記時確認過）' : ''}`);
  if (q.heightRatio) add('身高檢查', `用標記換算的腳踝到鼻子 ÷ 身高 ＝ ${q.heightRatio.toFixed(2)}（估計）`);
  if (fin(q.swaps)) add('左右腳標籤對調', `${q.swaps} 格（已依位置重新配對）`);
  // 比例尺的說明會同時出現在 v1 的 problems 與 calib.warnings：同一句只寫一次
  const seen = new Set(), list = [];
  for (const p of [...(q.problems || []), ...(c.noLength ? [{ id: 'calib_' + c.noLength.id, text: c.noLength.text, level: 'bad' }] : []), ...(c.warnings || []).map(w => ({ ...w, id: 'calib_' + w.id }))]) if (p.text && !seen.has(p.text)) { seen.add(p.text); list.push(p); }
  // 沒有標記時，說明可能來自 v1（no_markers）或校正（ground_no_markers）：同一件事，用同一個代號
  put(host, head('資料品質'), kv, list.map(p => h('p', { class: 'notice' + (p.level === 'bad' ? ' bad' : p.level === 'info' ? ' info' : ''), 'data-problem': p.id === 'ground_no_markers' ? 'no_markers' : p.id }, p.text)),
    h('details', { class: 'sprint-limits-mini' }, h('summary', {}, '六個限制'), h('ol', { class: 'sprint-list' }, lim.map(t => h('li', {}, t)))));
}

// ---------- 13. 手動修正（v1 的卡） ----------
export function renderEdit(host, r, sel) {
  host.textContent = '';
  const c = r.base?.contacts?.[sel], s = r.steps[sel], b = (k, t, ghost) => h('button', { type: 'button', class: 'btn small' + (ghost ? ' ghost' : ''), 'data-edit': k }, t);
  put(host, head('手動修正', c ? `第 ${sel + 1} 次著地（點時間軸的區段可以換）` : ''),
    // 觸地時間不給的時候，離地時刻也不顯示、不能調（不然相減就得到被隱藏的觸地時間，v1 審查第 1 項）
    s?.td.show ? h('p', { class: 'sprint-edit-times', id: 'sprint-edit-times' }, '著地 ', estNode(s.td, { ...T3, name: '著地時刻' }), s.to.show ? ['　離地 ', estNode(s.to, { ...T3, name: '離地時刻' })] : null) : null,
    c?.edited ? fine('sprint-edit-mark', c.added ? `這是手動新增的著地。${c.tOff != null && !s.to.show ? '要給觸地、騰空時間，請先把回放停在腳離開地面的那一格，再按「離地＝目前這一格」。' : ''}` : '這次著地手動改過。') : null,
    put(h('div', { class: 'sprint-edit-row' }), b('touch-', '著地 −1 格'), b('touch+', '著地 +1 格'), s?.to.show ? [b('off-', '離地 −1 格'), b('off+', '離地 +1 格')] : null, c?.added && c.tOff != null ? b('off-set', '離地＝目前這一格') : null, b('remove', '刪除這次著地', true), b('add', '在目前時間新增一次著地', true)));
}
