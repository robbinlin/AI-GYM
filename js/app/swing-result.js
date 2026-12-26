// 三個揮擊運動共用的結果頁（規格第 7 節）：摘要、動作清單、逐格檢視（平台的 createPosePlayer）、事件時間軸與手動修正、
// 指標表、主圖、一致性、匯出、「這些數字怎麼算的」。DOM 一律用 h()，不用 innerHTML。
import { h, downloadText } from './shared/dom.js';
import { createPosePlayer } from './shared/pose-player.js';
import { lineChart } from './charts.js';
import { CONF_NAME, KIND_NAME, REASON, CAP, reasonText, fpsMin } from '../sports/swing/confidence.js';

const cssVar = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;
const minus = (s) => String(s).replace(/-/g, '−');

/** 指標數值的顯示文字（含單位）。 */
export function fmtMetric(m, v) {
  if (v == null || !Number.isFinite(v)) return '—';
  const d = m.digits ?? 1;
  if (m.fmt === 'ratio') return `${v.toFixed(d)} : 1`;
  const num = minus(v.toFixed(d));
  return m.unit === '°' ? `${num}°` : `${num} ${m.unit}`;
}
const fmtPm = (m, q) => {
  if (q.pm == null || !Number.isFinite(q.pm) || q.pm <= 0) return '';
  if (m.unit === '秒') return `（±${q.pm.toFixed(3)}）`;
  if (m.fmt === 'ratio') return `（±${q.pm.toFixed(1)}）`;
  return `（±${q.pm.toFixed(m.digits ?? 1)}）`;
};
const bandText = (m) => (m.band ? `${m.fmt === 'ratio' ? `${m.band[0]}–${m.band[1]} : 1` : `${minus(m.band[0])}–${minus(m.band[1])}${m.unit === '°' ? '°' : ' ' + m.unit}`}（暫定）` : m.line != null ? `提醒線 ±${m.line}（暫定）` : '—');

/**
 * 畫結果頁。o：{ id, def（METRICS、EVENTS、VIEWS、ACTIONS、label、methodText(res)、chartSeries(S, rep, res)、heightCm）, res, raw, videoUrl, demo,
 *   opts（目前的手動修正）, onChange(newOpts)（要重新分析）, extraRep(rep)（每一次額外的控制，例如籃球的進球按鈕）, extraSections(res),
 *   onSelect(i, rep)（選了另一次之後呼叫；高爾夫的額外區塊用） }
 * 回傳 { destroy(), select(i) }
 */
export function renderResult(view, o) {
  const { id, def, res, raw } = o;
  const sel = { rep: Math.min(o.sel?.rep ?? 0, Math.max(0, res.reps.length - 1)), ev: o.sel?.ev ?? null };
  const destroyers = [];
  view.textContent = '';
  const metricsShown = def.metrics.filter(m => res.metricKeys.includes(m.key));
  const viewName = (def.views.find(v => v.key === res.view.declared) || {}).name || res.view.declared;
  // ---------- 1. 摘要 ----------
  const nOk = (r) => metricsShown.filter(m => r.mq[m.key] && r.mq[m.key].value != null).length;
  const rep0 = res.reps[sel.rep];
  const summary = h('section', { class: 'card swing-summary', id: `${id}-summary` },
    h('div', { class: 'card-head' }, h('h2', {}, `${def.title}的結果`), o.demo ? h('span', { class: 'swing-badge' }, '模擬資料') : null),
    h('dl', { class: 'kv' },
      h('dt', {}, '次數'), h('dd', { 'data-swing-count': String(res.reps.length) }, `${res.reps.length} 次`),
      def.actions ? h('dt', {}, '動作') : null, def.actions ? h('dd', {}, (def.actions.find(a => a.key === res.action) || {}).name || res.action) : null,
      h('dt', {}, '拍攝角度'), h('dd', {}, viewName),
      h('dt', {}, '實際幀率'), h('dd', { 'data-swing-fps': String(Math.round(res.quality.fps)) }, `每秒 ${Math.round(res.quality.fps)} 格${res.quality.slow > 1 ? `（檔案 ${Math.round(res.quality.fileFps)} 格 × 慢動作 ${res.quality.slow} 倍）` : ''}`),
      h('dt', {}, '慣用手'), h('dd', {}, handSelect()),
      rep0 ? h('dt', {}, '量得到') : null, rep0 ? h('dd', {}, `第 ${sel.rep + 1} 次：${nOk(rep0)} 項；量不到 ${metricsShown.length - nOk(rep0)} 項`) : null),
    ...(res.summary || []).map(t => h('p', { class: 'swing-sumline' }, t)),
    ...warnings().map(t => h('p', { class: 'notice' }, t)));
  view.append(summary);
  function handSelect() {
    const s = h('select', { 'aria-label': '慣用手', 'data-swing': 'hand' },
      h('option', { value: 'R', selected: res.hand === 'R' ? true : null }, '右'), h('option', { value: 'L', selected: res.hand === 'L' ? true : null }, '左'));
    s.addEventListener('change', () => o.onChange({ ...o.opts, hand: s.value }, sel));
    return h('span', {}, s, res.handAuto ? h('span', { class: 'fine swing-inline' }, '（自動判斷，可改）') : null);
  }
  function warnings() {
    const out = [];
    if (res.view.ok === false && res.view.measured) out.push(`看起來不是從「${viewName}」拍的（從準備姿勢的肩寬判斷）。需要這個角度的項目會標「這個拍攝角度量不到」。`);
    if (res.view.measured === 'oblique') out.push('看起來是斜角拍的：需要正面或側面的項目信心最多「中」。');
    if (o.info?.reduced) out.push(`這段影片的格數太多，細部分析降到每秒 ${o.info.fineFps} 格；信心照降了以後的幀率算。`);
    if (o.info?.dropped) out.push(`一次最多分析 ${def.maxReps || 10} 次（或格數上限），少分析了 ${o.info.dropped} 次。`);
    const groups = [...new Set(metricsShown.map(m => m.group))].filter(g => fpsMin(g) > res.quality.fps + 0.5);
    if (groups.length) { const names = metricsShown.filter(m => groups.includes(m.group)).map(m => m.name); out.push(`這支影片每秒 ${Math.round(res.quality.fps)} 格，${names.slice(0, 4).join('、')}${names.length > 4 ? '等' : ''}量不到（需要慢動作）。`); }
    const cam = res.quality.camera;
    if (cam?.moving) out.push(cam.reliable ? `鏡頭有在動（背景最多移動約 ${Math.round(cam.rangePx)} 像素）：位移類的數字已扣掉背景位移，信心最多「中」。` : `鏡頭有在動（背景最多移動約 ${Math.round(cam.rangePx)} 像素），而且背景位移量不準：位移類的數字不顯示。`);
    if (res.quality.fpsMeasured === false) out.push(`量不到影片的幀率，用影格的間隔估計是每秒 ${Math.round(res.quality.fps)} 格；信心最多「中」。`);
    if (res.addFailed?.length) out.push(`在 ${res.addFailed.map(t => t.toFixed(2)).join('、')} 秒附近找不到${def.label}（要有完整的動作，例如揮桿要回到擊球），沒有補上。`);
    return out;
  }
  if (!res.reps.length) {
    view.append(h('p', { class: 'notice bad' }, res.msg || '找不到動作。'));
    // 把唯一的一次也移除了：留一顆還原的按鈕，不用重新分析
    if (hasManual(o.opts)) {
      const back = h('button', { type: 'button', class: 'btn', 'data-swing': 'reset-all' }, '還原全部手動修正');
      back.addEventListener('click', () => o.onChange({ hand: o.opts.hand, view: o.opts.view, action: o.opts.action, made: o.opts.made }, { rep: 0 }));
      view.append(h('div', { class: 'actions' }, back));
    }
    return { destroy() {}, select() {} };
  }
  // ---------- 2. 動作清單 ----------
  const list = h('div', { class: 'chips swing-reps', role: 'group', 'aria-label': `每一次${def.label}` });
  const repBtns = res.reps.map((r, i) => {
    const b = h('button', { type: 'button', class: 'chip', 'data-swing-rep': String(i), 'aria-pressed': 'false' }, h('b', {}, `第 ${i + 1} 次`), `信心${CONF_NAME[r.conf]}${r.manual ? '・手動' : ''}`);
    b.addEventListener('click', () => select(i));
    list.append(b);
    return b;
  });
  const btnRemove = h('button', { type: 'button', class: 'btn small', 'data-swing': 'remove' }, '移除這一次');
  const btnAdd = h('button', { type: 'button', class: 'btn small', 'data-swing': 'add' }, `在目前時間補一次`);
  const btnReset = h('button', { type: 'button', class: 'btn small ghost', 'data-swing': 'reset-all', hidden: hasManual(o.opts) ? null : true }, '還原全部手動修正');
  btnRemove.addEventListener('click', () => { const r = res.reps[sel.rep]; o.onChange({ ...o.opts, skip: [...(o.opts.skip || []), r.key] }, { rep: Math.max(0, sel.rep - 1) }); });
  btnAdd.addEventListener('click', () => { o.onChange({ ...o.opts, add: [...(o.opts.add || []), Math.round(player.time * 100) / 100] }, sel); });
  btnReset.addEventListener('click', () => o.onChange({ hand: o.opts.hand, view: o.opts.view, action: o.opts.action, made: o.opts.made }, { rep: 0 }));
  view.append(h('section', { class: 'card', id: `${id}-reps` }, h('h2', {}, `每一次${def.label}`), list, h('div', { class: 'actions' }, btnRemove, btnAdd, btnReset)));
  // ---------- 3. 逐格檢視 ----------
  const playerHost = h('div', { class: 'swing-player' });
  const evBar = h('div', { class: 'swing-events', role: 'group', 'aria-label': '事件時間軸' });
  const evCtl = h('div', { class: 'actions swing-evctl', hidden: true });
  view.append(h('section', { class: 'card', id: `${id}-viewer` }, h('h2', {}, '逐格檢視'), playerHost, evBar, evCtl,
    h('p', { class: 'fine' }, '點事件可以跳到那一格；選了事件之後可以往前、往後移一格（指標會重算，標「手動」）。擊球、出手時刻都是從身體動作估計的。')));
  let markKey = null;
  const player = createPosePlayer(playerHost, {
    videoUrl: o.videoUrl || null, width: raw.width, height: raw.height, frames: raw.frames, slow: raw.slow || 1, label: '逐格檢視',
    draw: (g, fi, t, s) => drawOverlay(g, t, s),
  });
  destroyers.push(() => player.destroy());
  function drawOverlay(g, t, s) {
    const r = res.reps[sel.rep];
    if (!r) return;
    const seg = res.segments[r.seg];
    const S = seg.S;
    const near = Object.entries(r.events).filter(([, e]) => e && Math.abs(e.t - t) <= 0.5 / S.fps + 1e-6).map(([k]) => k);
    const fi = Math.round((t - S.t0) * S.fps);
    if (fi < 0 || fi >= S.n) return;
    const p = (S.imgScreen || S.img)[fi];   // 疊圖用畫面上的位置（鏡頭位移沒有扣掉的）
    // 量測線：選中的指標用到的關節
    if (markKey) {
      const m = def.metrics.find(x => x.key === markKey);
      g.strokeStyle = cssVar('--cyan', '#5FE3F0'); g.fillStyle = cssVar('--cyan', '#5FE3F0'); g.lineWidth = 3;
      for (const j of m?.joints || []) { const q = p[j]; g.beginPath(); g.arc(q[0] * s, q[1] * s, 5, 0, Math.PI * 2); g.fill(); }
    }
    if (near.length) {
      const names = near.map(k => (def.events.find(e => e.key === k) || {}).name || k).join('・');
      g.font = '600 14px system-ui, sans-serif';
      const w = g.measureText(names).width + 16;
      g.fillStyle = 'rgba(8,16,23,0.8)'; g.fillRect(8, 8, w, 26);
      g.fillStyle = cssVar('--warn', '#FFC857'); g.fillText(names, 16, 26);
    }
  }
  function renderEvents() {
    const r = res.reps[sel.rep];
    evBar.textContent = '';
    for (const e of def.events) {
      if (e.actions && !e.actions.includes(res.action)) continue;
      const ev = r.events[e.key];
      const b = h('button', { type: 'button', class: 'chip', 'data-swing-ev': e.key, disabled: ev ? null : true, 'aria-pressed': sel.ev === e.key ? 'true' : 'false' },
        h('b', {}, e.name), ev ? `${ev.t.toFixed(2)} 秒${ev.manual ? '・手動' : ''}${ev.note ? '・' + (def.noteText?.[ev.note] || ev.note) : ''}` : '找不到');
      if (sel.ev === e.key) b.classList.add('on');
      b.addEventListener('click', () => { sel.ev = e.key; player.seek(ev.t); renderEvents(); });
      evBar.append(b);
    }
    evCtl.textContent = '';
    const ev = sel.ev ? r.events[sel.ev] : null;
    evCtl.hidden = !ev;
    if (!ev) return;
    const shift = (d) => { const cur = o.opts.shift?.[r.key]?.[sel.ev] || 0; const sh = { ...(o.opts.shift || {}) }; sh[r.key] = { ...(sh[r.key] || {}), [sel.ev]: cur + d }; if (!sh[r.key][sel.ev]) delete sh[r.key][sel.ev]; o.onChange({ ...o.opts, shift: sh }, sel); };
    const b1 = h('button', { type: 'button', class: 'btn small', 'data-swing': 'ev-prev' }, '往前一格');
    const b2 = h('button', { type: 'button', class: 'btn small', 'data-swing': 'ev-next' }, '往後一格');
    const b3 = h('button', { type: 'button', class: 'btn small ghost', 'data-swing': 'ev-reset', disabled: o.opts.shift?.[r.key]?.[sel.ev] ? null : true }, '還原自動結果');
    b1.addEventListener('click', () => shift(-1)); b2.addEventListener('click', () => shift(1));
    // 只能手動確認的事件（高爾夫的起桿）：確認目前這一格
    let b4 = null;
    const timingOff = def.manualMinFps && res.quality.fps + 0.5 < def.manualMinFps;
    if (def.manualEvents?.includes(sel.ev) && timingOff) evCtl.append(h('p', { class: 'fine swing-wide' }, `這支影片每秒 ${Math.round(res.quality.fps)} 格，上桿時間與節奏要每秒 ${def.manualMinFps} 格以上才量得到，不用確認這一格。`));
    if (def.manualEvents?.includes(sel.ev) && !timingOff) {
      const done = (o.opts.confirm?.[r.key] || []).includes(sel.ev) || !!o.opts.shift?.[r.key]?.[sel.ev];
      b4 = h('button', { type: 'button', class: 'btn small primary', 'data-swing': 'ev-confirm', disabled: done ? true : null }, done ? '已確認' : '確認是這一格');
      b4.addEventListener('click', () => { const cf = { ...(o.opts.confirm || {}) }; cf[r.key] = [...new Set([...(cf[r.key] || []), sel.ev])]; o.onChange({ ...o.opts, confirm: cf }, sel); });
    }
    b3.addEventListener('click', () => { const sh = { ...(o.opts.shift || {}) }; if (sh[r.key]) { sh[r.key] = { ...sh[r.key] }; delete sh[r.key][sel.ev]; } o.onChange({ ...o.opts, shift: sh }, sel); });
    evCtl.append(h('span', { class: 'fine' }, `${(def.events.find(e => e.key === sel.ev) || {}).name}（±${(ev.pm * 1000).toFixed(0)} 毫秒）`), b4, b1, b2, b3);
    if (b4) evCtl.append(h('p', { class: 'fine swing-wide' }, def.manualNote || '這個時刻要人看過才算：用上一格／下一格找到正確的那一格，再按確認。'));
  }
  // ---------- 4. 指標表 ----------
  const tbody = h('tbody');
  const extraHost = h('div', { class: 'swing-extra' });
  view.append(h('section', { class: 'card', id: `${id}-metrics` },
    h('div', { class: 'card-head' }, h('h2', {}, '指標'), h('span', { class: 'sub' }, '只顯示數字（不判定好壞）')),
    extraHost,
    h('div', { class: 'table-wrap' }, h('table', { class: 'swing-table' },
      h('thead', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '數值'), h('th', {}, '常見範圍'), h('th', {}, '種類'), h('th', {}, '信心'))), tbody)),
    h('p', { class: 'fine' }, '「量測」是畫面上直接量的；「估計」是從身體動作推估的（轉角、時刻）；「參考」用到模型猜的深度。常見範圍是一般教學的說法，沒有和儀器比對過，只供參考。點一列可以跳到量測的那一格。')));
  function renderTable() {
    const r = res.reps[sel.rep];
    const seg = res.segments[r.seg];
    tbody.textContent = '';
    for (const m of metricsShown) {
      const q = r.mq[m.key];
      if (!q) continue;
      const ok = q.value != null;
      const cm = ok && o.heightM && m.unit === '倍身高' ? `（約 ${Math.round(q.value * o.heightM * 100)} 公分）` : '';
      const val = ok ? `${fmtMetric(m, q.value)}${fmtPm(m, q)}${cm}` : q.display && !q.reasons.filter(x => !['turnSmall', 'noJump', 'noStride'].includes(x)).length ? q.display : `量不到：${reasonText(q)}`;
      const tr = h('tr', { 'data-swing-metric': m.key, class: ok ? 'swing-ok' : 'swing-na', tabindex: '0' },
        h('th', { scope: 'row' }, m.name, m.unverified ? h('small', { class: 'swing-unv' }, '這一項還沒有用實拍影片檢查過') : null, m.noCons ? h('small', { class: 'swing-unv' }, '重跑或事件差 1 格時變化大') : null), h('td', { class: 'mono' }, val), h('td', {}, bandText(m)), h('td', {}, KIND_NAME[m.kind] || m.kind),
        h('td', { title: q.caps.map(c => CAP[c] || c).join('；') || null }, ok || q.display ? CONF_NAME[q.conf] + (q.caps.length ? '＊' : '') : '—'));
      const go = () => { markKey = m.key; if (q.frame != null) player.seek(seg.S.t0 + q.frame / seg.S.fps); else player.redraw(); for (const x of tbody.children) x.classList.toggle('on', x === tr); };
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      tbody.append(tr);
    }
    extraHost.textContent = '';
    if (o.extraRep) { const x = o.extraRep(r, sel); if (x) extraHost.append(x); }
  }
  // ---------- 5. 圖 ----------
  const chartHost = h('div', { class: 'chart swing-chart' });
  view.append(h('section', { class: 'card', id: `${id}-chart` }, h('h2', {}, def.chartTitle || '手速與事件'), chartHost, h('p', { class: 'fine' }, def.chartNote || '手速是畫面上的速度除以身高（身高／秒）。直條是每個事件的時刻。')));
  let chart = null, unsub = null;
  function renderChart() {
    chartHost.textContent = '';
    const r = res.reps[sel.rep];
    const seg = res.segments[r.seg];
    const cfg = def.chartSeries(seg.S, r, res);
    const bands = def.events.filter(e => r.events[e.key]).map(e => ({ x0: r.events[e.key].t - 0.004, x1: r.events[e.key].t + 0.004, label: e.short || e.name.slice(0, 2) }));
    chart = lineChart(chartHost, { height: 190, series: cfg.series, bands, unit: cfg.unit, fmt: (v) => v.toFixed(2), onPick: (x) => player.seek(x) });
  }
  unsub = player.onTime((t) => chart?.setCursor(t));
  destroyers.push(() => unsub && unsub());
  // ---------- 6. 一致性 ----------
  const consHost = h('section', { class: 'card', id: `${id}-consistency` });
  view.append(consHost);
  function renderConsistency() {
    consHost.textContent = '';
    const rows = metricsShown.map(m => [m, res.consistency[m.key]]).filter(([, c]) => c && c.show);
    consHost.hidden = res.reps.length < 3;
    if (consHost.hidden) return;
    consHost.append(h('h2', {}, '一致性（每一次之間）'));
    if (!rows.length) { consHost.append(h('p', { class: 'fine' }, '信心「中」以上的次數不到 3 次，不算一致性。')); return; }
    const tb = h('tbody');
    for (const [m, c] of rows) {
      const spread = c.sd != null ? `標準差 ${fmtMetric({ ...m, fmt: null, unit: m.fmt === 'ratio' ? '' : m.unit, digits: (m.digits ?? 1) + 1 }, c.sd).trim()}` : `全距 ${fmtMetric(m, c.range[0])}–${fmtMetric(m, c.range[1])}`;
      const note = c.below ? '在量測雜訊以內，分不出差異' : c.varied ? `這一項每次差得比較多` : c.sd == null ? '次數不到 5 次，只列全距' : '';
      tb.append(h('tr', { 'data-swing-cons': m.key }, h('th', { scope: 'row' }, m.name), h('td', { class: 'mono' }, `${c.n}`), h('td', { class: 'mono' }, fmtMetric(m, c.mean)), h('td', { class: 'mono' }, spread), h('td', {}, note)));
    }
    consHost.append(h('div', { class: 'table-wrap' }, h('table', { class: 'swing-table' }, h('thead', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '次數'), h('th', {}, '平均'), h('th', {}, '差異'), h('th', {}, '說明'))), tb)),
      h('p', { class: 'fine' }, '只算信心「中」以上的次數；5 次以上才給標準差，3–4 次只列全距。雜訊下限是暫定值。'));
    if (o.extraConsistency) { const x = o.extraConsistency(res); if (x) consHost.append(x); }
  }
  // ---------- 7. 匯出 ----------
  const btnCsv = h('button', { type: 'button', class: 'btn', 'data-swing': 'csv' }, '下載 CSV');
  const btnCopy = h('button', { type: 'button', class: 'btn', 'data-swing': 'copy' }, '複製文字摘要');
  const copyMsg = h('span', { class: 'fine', role: 'status' });
  btnCsv.addEventListener('click', () => downloadText(`${id}-${new Date().toISOString().slice(0, 10)}.csv`, def.csv(res), 'text/csv;charset=utf-8'));
  btnCopy.addEventListener('click', async () => {
    const text = textSummary();
    o.state && (o.state.lastCopy = text);
    try { await navigator.clipboard.writeText(text); copyMsg.textContent = '已複製。'; } catch { copyMsg.textContent = '這個瀏覽器不允許複製，請改用下載 CSV。'; }
  });
  view.append(h('section', { class: 'card', id: `${id}-export` }, h('h2', {}, '匯出'), h('div', { class: 'actions' }, btnCsv, btnCopy, copyMsg),
    h('p', { class: 'fine' }, '結果只存在這次開啟的頁面裡；要留下來請下載 CSV。影片與關節點都不會存下來，也不會上傳。')));
  function textSummary() {
    const lines = [`${def.title}（${viewName}，每秒 ${Math.round(res.quality.fps)} 格，${res.reps.length} 次）`, ...(res.summary || [])];
    for (const r of res.reps) {
      const vals = metricsShown.filter(m => r.mq[m.key]?.value != null).map(m => `${m.short || m.name} ${fmtMetric(m, r.mq[m.key].value)}`);
      lines.push(`第 ${r.index + 1} 次：${vals.join('、') || '量不到'}`);
    }
    lines.push('（數字只供參考，沒有和儀器比對過）');
    return lines.join('\n');
  }
  // ---------- 8. 這些數字怎麼算的 ----------
  view.append(h('details', { class: 'card', id: `${id}-method` }, h('summary', {}, h('h2', {}, '這些數字怎麼算的')),
    ...(def.methodText(res) || []).map(t => (typeof t === 'string' ? h('p', { class: 'fine' }, t) : t)),
    h('h3', {}, '量不到的原因'), h('ul', { class: 'fine' }, Object.values(REASON).map(t => h('li', {}, t)))));
  if (o.extraSections) for (const x of o.extraSections(res)) if (x) view.append(x);

  function select(i) {
    sel.rep = i; sel.ev = null; markKey = null;
    repBtns.forEach((b, k) => { b.setAttribute('aria-pressed', k === i ? 'true' : 'false'); b.classList.toggle('on', k === i); });
    const r = res.reps[i];
    renderEvents(); renderTable(); renderChart();
    const main = r.events[def.mainEvent];
    if (main) player.seek(main.t);
    if (o.state) o.state.sel = { ...sel };
    o.onSelect?.(i, r);   // 各運動額外的區塊（高爾夫的 3D 人形、定格…）跟著換一次
  }
  renderConsistency();
  select(sel.rep);
  if (o.sel?.ev) { sel.ev = o.sel.ev; renderEvents(); const e = res.reps[sel.rep].events[sel.ev]; if (e) player.seek(e.t); }
  return { destroy() { for (const d of destroyers) { try { d(); } catch { /* 忽略 */ } } view.textContent = ''; }, select, player };
}
export const hasManual = (opts) => !!(opts && ((opts.skip && opts.skip.length) || (opts.add && opts.add.length) || (opts.confirm && Object.values(opts.confirm).some(v => v.length)) || (opts.shift && Object.values(opts.shift).some(v => Object.keys(v).length))));

/** 首頁設定的共用欄位（影片速度、慣用手、身高、姿勢模型）。回傳 { el, read(), fields }。 */
export function commonFields(id, saved = {}) {
  const sel = (name, label, options, value, help) => h('label', { class: 'field' }, h('span', {}, label),
    h('select', { name, 'data-swing-field': name }, options.map(([v, t]) => h('option', { value: v, selected: String(value ?? '') === v ? true : null }, t))), help ? h('small', {}, help) : null);
  return [
    sel('hand', '慣用手', [['', '自動判斷'], ['R', '右'], ['L', '左']], saved.hand ?? ''),
    sel('slow', '影片速度', [['1', '正常速度'], ['2', '慢動作 2 倍'], ['4', '慢動作 4 倍'], ['8', '慢動作 8 倍']], String(saved.slow ?? 1), '用手機「慢動作」模式拍的請選對倍率（120 fps 用 4 倍播放就選 4 倍）。選錯時找不到動作，時間也會錯。'),
    h('label', { class: 'field' }, h('span', {}, '身高（公分，選填）'), h('input', { name: 'heightCm', type: 'number', inputmode: 'decimal', min: '100', max: '230', step: '1', value: saved.heightCm ?? '', placeholder: '例如 170', 'data-swing-field': 'heightCm' }), h('small', {}, '填了才會在位移旁邊另外顯示約略的公分數。')),
    sel('model', '姿勢模型', [['lite', '快速（舊手機）'], ['full', '標準'], ['heavy', '精準（較慢）']], saved.model ?? 'full'),
  ];
}
/** 共用的「怎麼拍」（規格 6.5）。 */
export function shootingTips(extra = []) {
  return h('details', { class: 'card swing-tips' }, h('summary', {}, h('h2', {}, '怎麼拍')),
    h('ol', { class: 'fine' },
      h('li', {}, '手機固定（腳架或靠著東西），橫拿或直拿都可以，整個人從頭到腳都在畫面裡，約佔畫面高度的一半以上。'),
      h('li', {}, '鏡頭高度大約在腰到胸口。不要用超廣角。'),
      h('li', {}, '光線要夠（白天戶外最好）。光線不足時快速動作會糊掉。'),
      h('li', {}, '用手機相機的慢動作模式（120 或 240 fps）。選完影片後在「影片速度」選對應的倍率。'),
      h('li', {}, '一段影片 1–10 次動作，每次之間停一下。'),
      h('li', {}, '畫面裡只有一個人最好；有別人時在確認畫面點選要分析的人。'),
      h('li', {}, '上傳原始檔，或整段都是慢動作的檔。手機匯出的「頭尾正常速度、中間慢放」的片段時間軸不均勻，不能用。'),
      ...extra.map(t => h('li', {}, t))));
}
/** 第一次進入時載入 css/swing.css（三個運動共用的樣式）。 */
export function ensureSwingCss() {
  if (document.querySelector('link[data-swing-css]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: 'css/swing.css', 'data-swing-css': '1' }));
}
