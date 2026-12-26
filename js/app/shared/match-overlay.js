// 播放時的即時標註與面板（docs/SPORTS_SCIENCE_SPEC.md A.3 排球、A.4 羽球、A.6 桌球；D.0）。平台共用模組，只用不改。樣式在 css/app.css 的 .matchov-。
// 由羽球的 js/app/badminton-share.js 抽出通用的畫法重新寫成（標頭、球種／事件標籤、得分橫幅、球員標記、即時面板、匯出用的面板）；
// 「某一刻要顯示什麼」來自 js/sports/shared/overlay-state.js。不認識羽球的資料結構；羽球維持用自己的檔案。
//
// 比賽資料 data：見 overlay-state.js 的檔頭；另外畫圖用：
//   pos(code, t, view) → { foot:[u,v], head:[u,v] } | null（球員在畫布上的位置；沒有就不畫標記，標籤改放在半場的固定位置）
//   edgeOf(team, t) → 'top'|'bottom'（沒有球員位置時，這一隊的標籤放畫面上方或下方；預設第一隊在下）
//   notice：畫面角落常駐的一行字（例如「自動結果為估計，可能有誤」，匯出影片時一起燒進去）
//   winnerText(team) → 得分橫幅的字（預設「〈隊名〉得分」）；suggestText：未確認的標籤旁的小字（預設「建議」）
//   panelColumns：面板每位球員的額外欄位 [{ name, value(playerStats, code) }]（例如外部負荷的移動距離）
//
//   drawHeader(g, data, st, box, s)、drawLabel(g, data, st, view, s)、drawBanner(g, data, st, view, s)、drawMarkers(g, data, st, view, s)、
//   drawNotice(g, data, view, s)、drawOverlay(g, data, t, view, opts) → { st, label, banner, markers, inView }
//   createLivePanel(host) → { update(data, t), clear() }（DOM；數字變了才重畫）
//   drawPanel(g, data, st, box, s)（匯出影片時畫在 canvas 上的同一份面板）
//   createPlaybackOverlay({ stage, video, getData, getView, toggle, panelHost, details, timeOf }) → { draw, refresh, destroy, last, canvas }
import { h } from './dom.js';
import { overlayState } from '../../sports/shared/overlay-state.js';

export const FONT_BODY = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Heiti TC", system-ui, sans-serif';
export const FONT_NUM = '"Chakra Petch", "IBM Plex Mono", ui-monospace, "Noto Sans TC", monospace';
const INK = '#DCE8EE', MUTED = '#8FA6B3', PANEL = 'rgba(8,16,23,0.78)', WARN = '#FFC857';

const short = (s, n) => ([...String(s ?? '')].length > n ? [...String(s)].slice(0, n).join('') + '…' : String(s ?? ''));
export function roundRect(g, x, y, w, hh, r) {
  // 畫面很窄或還沒顯示時，寬高可能是 0 或負的：圓角半徑不能是負數（arcTo 會丟錯）
  w = Math.max(0, w); hh = Math.max(0, hh);
  const rr = Math.max(0, Math.min(r, w / 2, hh / 2));
  g.beginPath(); g.moveTo(x + rr, y); g.arcTo(x + w, y, x + w, y + hh, rr); g.arcTo(x + w, y + hh, x, y + hh, rr); g.arcTo(x, y + hh, x, y, rr); g.arcTo(x, y, x + w, y, rr); g.closePath();
}
const teamOf = (data, id) => (data.teams || []).find(t => t.id === id) || null;
const playerOf = (data, code) => (data.players || []).find(p => p.code === code) || null;
const colorOf = (data, team, code) => playerOf(data, code)?.color || teamOf(data, team)?.color || INK;
const inView = (data, t) => (typeof data.inView === 'function' ? data.inView(t) !== false : true);

/** 標頭的文字。 */
export function headerParts(data, st) {
  const r = st.rally;
  const fmt1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const left = r ? [`第 ${r.no} 回合`, `${r.shots} 拍`, `${fmt1(r.elapsed)} 秒`] : ['尚未開始'];
  const [A, B] = data.teams || [];
  const sc = st.score;
  return { left, game: sc?.game ? `第 ${sc.game} 局` : '', a: short(A?.name || '甲方', 4), b: short(B?.name || '乙方', 4), values: sc?.values || null, known: !!sc && sc.known !== false && !!sc.values, hasScore: !!sc, ended: !!r?.ended };
}

/** 標頭：左上（回合｜拍數｜回合時間），右上（局、比分；data.score 沒有時不畫）。回傳高度。 */
export function drawHeader(g, data, st, box, s) {
  const P = headerParts(data, st);
  const pad = s * 0.55, hh = s * 1.9, gap = s * 0.5;
  g.save(); g.textBaseline = 'middle'; g.textAlign = 'left';
  g.font = `600 ${s * 0.9}px ${FONT_BODY}`;
  const parts = P.left.map(x => ({ x, w: g.measureText(x).width }));
  const sep = s * 0.9;
  const lW = pad * 2 + parts.reduce((a, b) => a + b.w, 0) + sep * (parts.length - 1);
  const y = box.y, cy = y + hh / 2;
  g.fillStyle = PANEL; roundRect(g, box.x, y, Math.min(lW, box.w), hh, s * 0.45); g.fill();
  g.fillStyle = P.ended ? MUTED : INK;
  let x = box.x + pad;
  parts.forEach((p, i) => { g.fillText(p.x, x, cy); x += p.w; if (i < parts.length - 1) { g.fillStyle = 'rgba(143,166,179,0.6)'; g.fillRect(x + sep / 2 - 0.5, cy - s * 0.42, 1, s * 0.84); g.fillStyle = P.ended ? MUTED : INK; x += sep; } });
  if (!P.hasScore) { g.restore(); return hh; }
  const [A, B] = data.teams || [];
  const sc = P.known ? `${P.values[0]} : ${P.values[1]}` : '比分未記錄';
  g.font = P.known ? `700 ${s * 1.15}px ${FONT_NUM}` : `600 ${s * 0.78}px ${FONT_BODY}`;
  const scW = g.measureText(sc).width;
  g.font = `600 ${s * 0.78}px ${FONT_BODY}`;
  const gW = P.game ? g.measureText(P.game).width + gap * 1.4 : 0, aW = g.measureText(P.a).width, bW = g.measureText(P.b).width;
  const rW = pad * 2 + gW + aW + gap + scW + gap + bW;
  const twoRows = lW + rW + gap > box.w;
  const rx = twoRows ? box.x : box.x + box.w - rW, ry = twoRows ? y + hh + gap * 0.6 : y, rcy = ry + hh / 2;
  g.fillStyle = PANEL; roundRect(g, rx, ry, rW, hh, s * 0.45); g.fill();
  let xx = rx + pad;
  if (P.game) { g.fillStyle = MUTED; g.fillText(P.game, xx, rcy); xx += gW; }
  g.fillStyle = A?.color || INK; g.fillText(P.a, xx, rcy); xx += aW + gap;
  if (P.known) { g.font = `700 ${s * 1.15}px ${FONT_NUM}`; g.fillStyle = INK; } else { g.fillStyle = MUTED; }
  g.fillText(sc, xx, rcy + s * 0.04); xx += scW + gap;
  g.font = `600 ${s * 0.78}px ${FONT_BODY}`; g.fillStyle = B?.color || INK; g.fillText(P.b, xx, rcy);
  g.restore();
  return twoRows ? hh * 2 + gap * 0.6 : hh;
}

/** 球員標記（有 data.pos 時）：腳下的橢圓與名字；目前的擊球者放大並標「擊球」。回傳畫了幾位。 */
export function drawMarkers(g, data, st, view, s) {
  if (typeof data.pos !== 'function') return 0;
  let n = 0;
  g.save();
  for (const p of data.players || []) {
    const q = data.pos(p.code, st.t, view); if (!q) continue;
    n++;
    const [u, v] = q.foot;
    const on = st.hitter === p.code, col = p.color || INK, rr = (on ? 13 : 9) * s / 13;
    g.beginPath(); g.ellipse(u, v, rr * 1.4, rr * 0.6, 0, 0, Math.PI * 2);
    g.lineWidth = (on ? 3.5 : 2.2) * s / 13; g.strokeStyle = 'rgba(5,9,13,0.8)'; g.stroke();
    g.lineWidth = (on ? 2.5 : 1.6) * s / 13; g.strokeStyle = col; g.stroke();
    const label = short(p.short || p.name || p.code, 4) + (on ? ' 擊球' : '');
    g.font = `600 ${s}px ${FONT_NUM}`;
    const tw = g.measureText(label).width + 8 * s / 13;
    g.fillStyle = 'rgba(8,16,23,0.85)'; g.fillRect(u - tw / 2, v + 6 * s / 13, tw, 17 * s / 13);
    g.fillStyle = col; g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillText(label, u - tw / 2 + 4 * s / 13, v + 19 * s / 13);
  }
  g.restore();
  return n;
}

/** 球種／事件標籤：有球員位置時放在擊球者頭上，沒有時放在那一隊的固定位置（edgeOf：上方或下方）。回傳外框。 */
export function drawLabel(g, data, st, view, s) {
  const L = st.label; if (!L) return null;
  let ax, ay, measured = false;
  const pos = L.player && typeof data.pos === 'function' ? data.pos(L.player, L.t, view) : null;
  if (pos) { ax = pos.head[0]; ay = pos.head[1] - s * 0.5; measured = true; }
  else {
    const first = (data.teams || [])[0]?.id;
    const edge = typeof data.edgeOf === 'function' ? data.edgeOf(L.team, L.t) : (L.team === first ? 'bottom' : 'top');
    ax = view.x + view.w * 0.5; ay = view.y + view.h * (edge === 'bottom' ? 0.86 : 0.24);
  }
  const who = L.player ? (playerOf(data, L.player)?.short || playerOf(data, L.player)?.name || L.player) : teamOf(data, L.team)?.name || '';
  const sug = data.suggestText || '建議';
  g.save(); g.globalAlpha = L.alpha;
  g.textBaseline = 'middle'; g.textAlign = 'left';
  g.font = `700 ${s * 1.05}px ${FONT_BODY}`; const tW = g.measureText(L.text).width;
  g.font = `600 ${s * 0.72}px ${FONT_BODY}`; const wW = who ? g.measureText(short(who, 5)).width : 0; const sgW = L.suggested ? g.measureText(sug).width + s * 0.6 : 0;
  const pad = s * 0.5, bar = s * 0.28, hh = s * 1.75;
  const w = Math.min(view.w - 8, bar + pad + (who ? wW + s * 0.45 : 0) + tW + (L.suggested ? s * 0.45 + sgW : 0) + pad);
  let x = ax - w / 2, y = ay - hh - (measured ? s * 0.45 : 0);
  x = Math.max(view.x + 4, Math.min(view.x + view.w - w - 4, x));
  y = Math.max(view.y + 4, Math.min(view.y + view.h - hh - 4, y));
  const col = colorOf(data, L.team, L.player);
  g.fillStyle = 'rgba(8,16,23,0.86)'; roundRect(g, x, y, w, hh, s * 0.4); g.fill();
  g.fillStyle = col; roundRect(g, x, y, bar, hh, s * 0.2); g.fill();
  let cx = x + bar + pad; const cy = y + hh / 2;
  if (who) { g.font = `600 ${s * 0.72}px ${FONT_BODY}`; g.fillStyle = col; g.fillText(short(who, 5), cx, cy); cx += wW + s * 0.45; }
  g.font = `700 ${s * 1.05}px ${FONT_BODY}`; g.fillStyle = '#fff'; g.fillText(L.text, cx, cy); cx += tW + s * 0.45;
  if (L.suggested) {
    g.font = `600 ${s * 0.72}px ${FONT_BODY}`;
    g.strokeStyle = WARN; g.lineWidth = Math.max(1, s * 0.07); g.setLineDash([s * 0.18, s * 0.14]);
    roundRect(g, cx - s * 0.05, cy - s * 0.5, sgW, s * 1.0, s * 0.5); g.stroke(); g.setLineDash([]);
    g.fillStyle = WARN; g.fillText(sug, cx + s * 0.25, cy + s * 0.02);
  }
  g.restore();
  return { x, y, w, h: hh, measured };
}

/** 回合結束的得分橫幅（得分方未知時不畫）。 */
export function drawBanner(g, data, st, view, s) {
  const B = st.banner; if (!B) return null;
  const tm = teamOf(data, B.winner);
  const text = typeof data.winnerText === 'function' ? data.winnerText(B.winner) : `${tm?.name || ''}得分`;
  const sc = st.score && st.score.known !== false && st.score.values ? `${st.score.values[0]} : ${st.score.values[1]}` : '';
  g.save(); g.globalAlpha = B.alpha;
  g.textBaseline = 'middle'; g.textAlign = 'left';
  const big = s * 1.6;
  g.font = `800 ${big}px ${FONT_BODY}`; const tW = g.measureText(text).width;
  g.font = `700 ${s * 1.05}px ${FONT_NUM}`; const sW = sc ? g.measureText(sc).width : 0;
  const pad = s * 0.9, hh = big * 1.75;
  const w = Math.min(view.w - 8, pad * 2 + tW + (sc ? s * 0.9 + sW : 0));
  const x = view.x + (view.w - w) / 2, y = view.y + view.h * 0.5 - hh / 2;
  const col = tm?.color || INK;
  g.fillStyle = 'rgba(8,16,23,0.88)'; roundRect(g, x, y, w, hh, s * 0.5); g.fill();
  g.strokeStyle = col; g.lineWidth = Math.max(2, s * 0.16); roundRect(g, x, y, w, hh, s * 0.5); g.stroke();
  g.font = `800 ${big}px ${FONT_BODY}`; g.fillStyle = col; g.fillText(text, x + pad, y + hh / 2);
  if (sc) { g.font = `700 ${s * 1.05}px ${FONT_NUM}`; g.fillStyle = INK; g.fillText(sc, x + pad + tW + s * 0.9, y + hh / 2 + s * 0.05); }
  g.restore();
  return { x, y, w, h: hh };
}

/** 角落常駐的一行字（data.notice）。回傳外框。 */
export function drawNotice(g, data, view, s) {
  if (!data.notice) return null;
  g.save();
  g.font = `600 ${s * 0.68}px ${FONT_BODY}`; g.textBaseline = 'middle'; g.textAlign = 'left';
  const text = short(data.notice, 30), w = Math.min(view.w - 8, g.measureText(text).width + s), hh = s * 1.3;
  const x = view.x + view.w - w - s * 0.4, y = view.y + view.h - hh - s * 0.4;
  g.fillStyle = 'rgba(8,16,23,0.8)'; roundRect(g, x, y, w, hh, s * 0.3); g.fill();
  g.fillStyle = WARN; g.fillText(text, x + s * 0.5, y + hh / 2);
  g.restore();
  return { x, y, w, h: hh };
}

/** 整個疊圖。view：{ x, y, w, h, … }（給 data.pos 用的其他欄位照傳）；opts：{ header, markers, scale }。 */
export function drawOverlay(g, data, t, view, opts = {}) {
  const st = overlayState(data, t, opts);
  const s = opts.scale || Math.max(12.5, Math.min(26, view.w * 0.032));
  const iv = inView(data, t);
  const markers = iv && opts.markers !== false ? drawMarkers(g, data, st, view, Math.max(11, s * 0.95)) : 0;
  if (opts.header !== false) drawHeader(g, data, st, { x: view.x + s * 0.45, y: view.y + s * 0.45, w: view.w - s * 0.9 }, s);
  const label = iv ? drawLabel(g, data, st, view, s) : null;
  const banner = drawBanner(g, data, st, view, s);
  const notice = drawNotice(g, data, view, s);
  return { st, label, banner, markers, inView: iv, notice };
}

// ---------- 即時面板（DOM） ----------
/** 每位球員一列的資料（球員、擊球數、額外欄位、最後一拍）。 */
export function panelRows(data, st) {
  return (data.players || []).map(p => {
    const v = st.players[p.code] || { shots: 0, last: null, lastSuggested: false };
    return { code: p.code, team: p.team, name: p.name || p.code, color: p.color, shots: v.shots, extra: (data.panelColumns || []).map(c => c.value(v, p.code)), last: v.shots ? (v.last || '擊球') : '—', lastSuggested: !!v.lastSuggested && !!v.last };
  });
}
/** 兩隊的分布（每個群組一列；未分類的有的時候才有）。 */
export function mixRows(data, st) {
  const [A, B] = data.teams || [];
  const ta = st.teams[A?.id] || { groups: {}, untyped: 0 }, tb = st.teams[B?.id] || { groups: {}, untyped: 0 };
  const rows = (data.groups || []).map(g => ({ id: g.id, name: g.name, a: ta.groups[g.id] || 0, b: tb.groups[g.id] || 0 }));
  if (ta.untyped || tb.untyped) rows.push({ id: 'rest', name: '其他／未填', a: ta.untyped, b: tb.untyped });
  return rows;
}

export function createLivePanel(host) {
  let key = '';
  function update(data, t) {
    if (!data) { clear(); return; }
    const st = overlayState(data, t);
    const rows = panelRows(data, st), mix = mixRows(data, st);
    const k = JSON.stringify([rows, mix, st.rally?.no]);
    if (k === key) return;
    key = k;
    host.textContent = '';
    const [A, B] = data.teams || [];
    const extraCols = (data.panelColumns || []).map(c => c.name);
    const tb = h('table', { class: 'matchov-table' },
      h('thead', {}, h('tr', {}, ...['球員', '擊球', ...extraCols, '最後一拍'].map(x => h('th', {}, x)))),
      h('tbody', {}, ...rows.map(r => h('tr', { 'data-code': r.code },
        h('td', {}, h('i', { class: 'matchov-dot', style: { background: r.color || 'var(--muted)' } }), r.name),
        h('td', { class: 'num', 'data-k': 'shots' }, String(r.shots)),
        ...r.extra.map((v, i) => h('td', { class: 'num', 'data-k': `x${i}` }, v ?? '—')),
        h('td', { 'data-k': 'last' }, r.last, r.lastSuggested ? h('span', { class: 'matchov-suggest' }, data.suggestText || '建議') : null)))));
    const max = Math.max(1, ...mix.flatMap(r => [r.a, r.b]));
    const bars = mix.length ? h('div', { class: 'matchov-mix', role: 'table', 'aria-label': '兩隊的分布' },
      h('div', { class: 'matchov-mix-head', role: 'row' }, h('span', { class: 'a', style: { color: A?.color } }, A?.name || ''), h('span', {}, data.groupTitle || '分布'), h('span', { class: 'b', style: { color: B?.color } }, B?.name || '')),
      ...mix.map(r => h('div', { class: 'matchov-mix-row', role: 'row', 'data-g': r.id },
        h('span', { class: 'matchov-n', 'data-k': 'a' }, String(r.a)),
        h('span', { class: 'matchov-bar a' }, h('i', { style: { width: `${(r.a / max * 100).toFixed(1)}%`, background: A?.color } })),
        h('span', { class: 'matchov-name' }, r.name),
        h('span', { class: 'matchov-bar b' }, h('i', { style: { width: `${(r.b / max * 100).toFixed(1)}%`, background: B?.color } })),
        h('span', { class: 'matchov-n', 'data-k': 'b' }, String(r.b))))) : null;
    host.append(h('div', { class: 'matchov-grid' }, h('div', { class: 'table-wrap' }, tb), bars),
      h('p', { class: 'fine' }, '只算影片播放到目前為止、有時刻的拍子。', rows.some(r => r.lastSuggested) ? `標「${data.suggestText || '建議'}」的是自動分析、還沒有人工確認的。` : null));
  }
  function clear() { key = ''; host.textContent = ''; }
  return { update, clear };
}

/** 匯出影片時在 canvas 的 box 裡畫同一份面板：球員表＋兩隊分布。 */
export function drawPanel(g, data, st, box, s) {
  const rows = panelRows(data, st), mix = mixRows(data, st);
  g.save(); g.textBaseline = 'middle';
  let y = box.y;
  const extra = (data.panelColumns || []).map(c => c.name);
  const heads = ['球員', '擊球', ...extra, '最後一拍'];
  const colX = heads.map((_, i) => box.x + (i === 0 ? 0 : 0.42 + (i - 1) * (0.58 / (heads.length - 1))) * box.w);
  g.font = `600 ${s * 0.8}px ${FONT_BODY}`; g.fillStyle = MUTED; g.textAlign = 'left';
  heads.forEach((x, i) => g.fillText(x, colX[i], y + s * 0.6));
  y += s * 1.5;
  const rh = s * 1.9;
  for (const r of rows) {
    g.fillStyle = 'rgba(19,35,49,0.9)'; roundRect(g, box.x, y, box.w, rh - s * 0.25, s * 0.35); g.fill();
    const cy = y + (rh - s * 0.25) / 2;
    g.fillStyle = r.color || MUTED; g.beginPath(); g.arc(box.x + s * 0.7, cy, s * 0.3, 0, Math.PI * 2); g.fill();
    g.font = `600 ${s}px ${FONT_BODY}`; g.fillStyle = INK; g.fillText(short(r.name, 8), box.x + s * 1.3, cy);
    g.font = `700 ${s * 1.05}px ${FONT_NUM}`;
    [String(r.shots), ...r.extra.map(v => v ?? '—')].forEach((v, i) => g.fillText(String(v), colX[i + 1], cy));
    g.font = `600 ${s * 0.95}px ${FONT_BODY}`; g.fillStyle = r.last === '—' ? MUTED : INK; g.fillText(short(r.last, 5), colX[heads.length - 1], cy);
    y += rh;
  }
  if (mix.length) drawMixBars(g, data, mix, { x: box.x, y: y + s * 0.8, w: box.w, h: box.y + box.h - y - s * 0.8 }, s);
  g.restore();
}

/** 兩隊的分布：中間是群組名稱，第一隊往左、第二隊往右，兩端是次數。 */
export function drawMixBars(g, data, mix, box, s) {
  const [A, B] = data.teams || [];
  g.save(); g.textBaseline = 'middle';
  let y = box.y;
  g.textAlign = 'left'; g.font = `600 ${s * 0.8}px ${FONT_BODY}`; g.fillStyle = A?.color || INK; g.fillText(short(A?.name, 6), box.x, y);
  g.textAlign = 'center'; g.fillStyle = MUTED; g.fillText(data.groupTitle || '分布', box.x + box.w / 2, y);
  g.textAlign = 'right'; g.fillStyle = B?.color || INK; g.fillText(short(B?.name, 6), box.x + box.w, y);
  y += s * 1.1;
  const max = Math.max(1, ...mix.flatMap(r => [r.a, r.b]));
  const step = Math.min(s * 1.6, Math.max(1, box.y + box.h - y) / Math.max(1, mix.length));
  const k = Math.min(1, step / (s * 1.6)), fs = s * Math.max(0.6, k), bh = step * 0.78;
  const nameW = fs * 4.8, numW = fs * 1.9, half = (box.w - nameW) / 2, barMax = Math.max(0, half - numW);
  for (const r of mix) {
    const cy = y + bh / 2, mid = box.x + box.w / 2;
    g.fillStyle = 'rgba(42,74,96,0.45)';
    g.fillRect(mid - nameW / 2 - barMax, y + bh * 0.18, barMax, bh * 0.64); g.fillRect(mid + nameW / 2, y + bh * 0.18, barMax, bh * 0.64);
    g.fillStyle = A?.color || INK; const wa = barMax * r.a / max; g.fillRect(mid - nameW / 2 - wa, y + bh * 0.18, wa, bh * 0.64);
    g.fillStyle = B?.color || INK; const wb = barMax * r.b / max; g.fillRect(mid + nameW / 2, y + bh * 0.18, wb, bh * 0.64);
    g.font = `600 ${fs * 0.85}px ${FONT_BODY}`; g.fillStyle = INK; g.textAlign = 'center'; g.fillText(r.name, mid, cy);
    g.font = `700 ${fs * 0.9}px ${FONT_NUM}`; g.textAlign = 'left'; g.fillText(String(r.a), box.x, cy); g.textAlign = 'right'; g.fillText(String(r.b), box.x + box.w, cy);
    y += step;
  }
  g.restore();
}

/**
 * 在 stage（影片的外框）裡加一層 canvas，跟著影片時間畫標註；panelHost 放即時面板。
 * o：{ stage, video, getData(), getView()（傳給 data.pos 的額外欄位）, toggle（checkbox）, panelHost, details（面板的 <details>）, timeOf()（沒有影片時的時間）, markers() }
 */
export function createPlaybackOverlay(o) {
  const canvas = h('canvas', { class: 'matchov-canvas', 'aria-hidden': 'true' });
  o.stage.append(canvas);
  const g = canvas.getContext('2d');
  const panel = o.panelHost ? createLivePanel(o.panelHost) : null;
  let raf = 0, last = null, dpr = 1;
  const ac = new AbortController(), sig = { signal: ac.signal };
  const on = () => !o.toggle || o.toggle.checked;
  const hasVideo = () => !!o.video && o.video.readyState >= 1;
  const timeNow = () => (hasVideo() ? o.video.currentTime : o.timeOf?.() ?? 0);
  function fit() {
    const r = o.stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    draw();
  }
  function draw() {
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
    const data = o.getData();
    const has = !!data && (hasVideo() || !!o.timeOf);
    canvas.hidden = !on();
    if (o.details) o.details.hidden = !has;
    if (!has) { last = null; panel?.clear(); return; }
    const t = timeNow();
    if (!o.details || o.details.open) panel?.update(data, t);
    if (!on()) { last = { t, drawn: false }; return; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const view = { ...(o.getView?.() || {}), x: 0, y: 0, w: canvas.width / dpr, h: canvas.height / dpr };
    const r = drawOverlay(g, data, t, view, { markers: o.markers ? o.markers() : true });
    last = { t, drawn: true, label: r.label, banner: r.banner, markers: r.markers, inView: r.inView, notice: r.notice, header: headerParts(data, r.st), st: r.st };
  }
  function loop() { cancelAnimationFrame(raf); const f = () => { draw(); if (o.video && !o.video.paused) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); }
  if (o.video) {
    o.video.addEventListener('play', loop, sig);
    for (const ev of ['pause', 'seeked', 'timeupdate', 'loadedmetadata']) o.video.addEventListener(ev, () => { if (o.video.paused) draw(); }, sig);
  }
  o.toggle?.addEventListener('change', draw, sig);
  o.details?.addEventListener('toggle', draw, sig);
  const ro = new ResizeObserver(() => fit()); ro.observe(o.stage);
  requestAnimationFrame(fit);
  return {
    draw, refresh: () => { panel?.clear(); fit(); },
    destroy() { cancelAnimationFrame(raf); ac.abort(); ro.disconnect(); canvas.remove(); panel?.clear(); },
    get last() { return last; }, canvas,
  };
}
