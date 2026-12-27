// 回合面板（docs/badminton/SCIENCE_SPEC.md A.2、A.3、A.5、A.8）：俯視跑位軌跡＋距離、回合計時、逐拍表的擊球間隔、「本回合量到的」，
// 以及選用的「擊球位置連線（示意）」。標記畫面的「看影片」、自動分析的檢查畫面用 createRallyPanel（DOM），匯出影片用 drawRallyPanel（canvas）。
// 所有數字都來自核心（sci-trail.js、sci-facts.js、sci-load.js）；這裡只負責畫。
//
// 誠實的畫法（硬性）：近端時段實線；遠端時段虛線、淡一階，圖例寫「遠端：信心低」；觀測中斷超過 0.5 秒的地方斷開不連；
// 沒有 track.load（舊紀錄）時只畫軌跡、不給距離。示意連線一律虛線、半透明、直線，兩端空心圓，下一拍發生後才畫上一拍的線，
// 回合最後一拍沒有線（標了落點區才畫到該區中心，端點「×」並標「標記的落點區」），圖例常駐一行；兩端任一擊球是自動未確認的 → 再淡一階。
import { rallyTrail, rallyClock, shotIntervals, hitLinks, LINK_LEGEND } from '../sports/badminton/sci-trail.js';
import { rallyFacts, FACTS_TITLE, playerName, pmStr } from '../sports/badminton/sci-facts.js';
import { fmtEst, fmtNum } from '../sports/shared/estimate.js';
import { nearTeamAt, sideChangesOf } from '../sports/badminton/rules.js';
import { isDoubles } from '../sports/badminton/vocab.js';
import { COURT } from '../sports/badminton/replay.js';
import { estEl } from './shared/estimate-view.js';
import { h, clock, PLAYER_COLOR, TEAM_COLOR } from './badminton-dom.js';
import { FONT_BODY, FONT_NUM } from './badminton-share.js';

export const FAR_LEGEND = '實線＝近端；虛線＝遠端：信心低';
export const LINK_LEGEND_TEXT = LINK_LEGEND;
const INK = '#DCE8EE', MUTED = '#8FA6B3', LINE = 'rgba(220,232,238,0.55)', LINE_DIM = 'rgba(220,232,238,0.2)';
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const SRC_TAG = { frame: '逐格', key: '邊播', audio: '建議', pose: '建議' };

/** 時刻 t 的回合：開始（第一拍或 tStart）≤ t 的最後一個回合；都還沒開始時 −1。 */
export function rallyIndexAt(match, t) {
  let k = -1;
  (match?.rallies || []).forEach((r, i) => { const a = fin(r.shots?.[0]?.t) ? Math.min(r.shots[0].t, fin(r.tStart) ? r.tStart : Infinity) : r.tStart; if (fin(a) && a <= t + 1e-9) k = i; });
  return k;
}

// 回合面板的資料（距離每 0.5 秒算一次，快取）
const cache = new WeakMap();
export function panelData(match, t, o = {}) {
  const i = rallyIndexAt(match, t);
  if (i < 0) return { i, rally: null };
  const r = match.rallies[i];
  // 計時、軌跡、示意連線照播放時刻算（便宜）；距離與事實句每 0.5 秒算一次（快取）
  const trail = rallyTrail(match, r.id, t, { dist: false });
  const clk = rallyClock(match, i, t);
  const links = o.links ? hitLinks(match, r.id, t) : [];
  const key = `${i}|${Math.floor(t * 2)}`;
  let c = cache.get(match); if (!c) { c = new Map(); cache.set(match, c); }
  if (c.size > 400) c.clear();
  if (!c.has(key)) {
    const full = rallyTrail(match, r.id, Math.floor(t * 2) / 2);   // 這 0.5 秒的開頭（不畫還沒發生的移動）
    c.set(key, { dist: full.dist, facts: fin(r.tEnd) && t >= r.tEnd ? rallyFacts(match, r.id) : null });   // 回合結束後才陳述
  }
  const cached = c.get(key);
  trail.dist = cached.dist;
  const facts = fin(r.tEnd) && t >= r.tEnd ? (cached.facts || rallyFacts(match, r.id)) : null;
  return { i, rally: r, trail, clock: clk, links, facts, hasFar: trail.players.some(p => p.far.length > 0) };
}

/** 俯視球場的座標換算：近端（此刻靠近鏡頭的隊）在下方。box：{x,y,w,h}。 */
function courtMap(match, t, box) {
  const L = COURT.halfLength + 0.9, W = COURT.widthDoubles / 2 + 0.6;
  const k = Math.min(box.w / (2 * W), box.h / (2 * L));
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const near = match.track?.load ? nearTeamAt(sideChangesOf(match), t, match.track.load.nearTeam) : 'Us';
  const flip = near === 'Opp';   // 比賽座標我方 y < 0；近端畫在下方
  return { k, map: (x, y) => [cx + (flip ? -x : x) * k, cy - (flip ? -y : y) * k] };
}

/**
 * 在 canvas 的 box 裡畫回合面板（俯視軌跡、距離、計時、示意連線、圖例、事實句）。s：基本字級。o：{ links, facts（要不要畫事實句，預設 true）}。
 * 回傳畫了什麼（測試用）：{ rally, segments:{ near, far }, farLegend, linkLegend, links, dashed（示意連線全部是虛線）, facts }。
 */
export function drawRallyPanel(g, match, t, box, s, o = {}) {
  const D = panelData(match, t, o);
  const out = { rally: D.rally?.id || null, segments: { near: 0, far: 0 }, farLegend: false, linkLegend: false, links: 0, facts: [] };
  g.save();
  g.textBaseline = 'middle'; g.textAlign = 'left';
  // 標題列：回合計時（courtOnly：只畫球場，文字由 DOM 顯示）
  const courtOnly = !!o.courtOnly;
  if (!courtOnly) {
    g.font = `700 ${s}px ${FONT_BODY}`; g.fillStyle = INK;
    const head = D.rally ? `回合 ${D.clock.no}｜拍數 ${D.clock.shots}｜用時 ${fmtNum(D.clock.sec, 1)} 秒` : '回合還沒開始';
    g.fillText(head, box.x, box.y + s * 0.6);
  }
  const courtBox = courtOnly ? { ...box } : { x: box.x, y: box.y + s * 1.4, w: Math.min(box.w * 0.42, (box.h - s * 1.6) * 0.47), h: box.h - s * 1.6 };
  const C = courtMap(match, t, courtBox);
  // 球場（單打亮單打線）
  const singles = !isDoubles(match.meta.discipline);
  const HL = COURT.halfLength, HW = COURT.widthDoubles / 2, SW = COURT.widthSingles / 2, SS = COURT.shortServiceLine, LS = HL - COURT.doublesLongServiceFromBack;
  const seg = (a, b, bright) => { g.strokeStyle = bright ? LINE : LINE_DIM; g.lineWidth = 1; g.beginPath(); g.moveTo(...C.map(...a)); g.lineTo(...C.map(...b)); g.stroke(); };
  g.setLineDash([]);
  for (const x of [-HW, HW]) seg([x, -HL], [x, HL], !singles);
  for (const x of [-SW, SW]) seg([x, -HL], [x, HL], singles);
  for (const y of [-HL, HL]) seg([-HW, y], [HW, y], true);
  for (const y of [-SS, SS]) seg([-HW, y], [HW, y], true);
  if (!singles) for (const y of [-LS, LS]) seg([-HW, y], [HW, y], true);
  seg([0, SS], [0, HL], true); seg([0, -HL], [0, -SS], true);
  g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 2; g.beginPath(); g.moveTo(...C.map(-HW - 0.3, 0)); g.lineTo(...C.map(HW + 0.3, 0)); g.stroke();
  if (D.rally) {
    // 軌跡：近端實線、遠端虛線淡一階；斷開的地方不連
    for (const p of D.trail.players) {
      const col = PLAYER_COLOR[p.code] || INK;
      const draw = (pts, far) => { if (pts.length < 2) return; g.setLineDash(far ? [4, 4] : []); g.globalAlpha = far ? 0.45 : 0.95; g.strokeStyle = col; g.lineWidth = far ? 1.2 : 2; g.beginPath(); pts.forEach((q, j) => { const [u, v] = C.map(q[0], q[1]); if (j) g.lineTo(u, v); else g.moveTo(u, v); }); g.stroke(); };
      for (const pts of p.near) { draw(pts, false); out.segments.near++; }
      for (const pts of p.far) { draw(pts, true); out.segments.far++; }
      g.setLineDash([]); g.globalAlpha = 1;
      if (p.now) { const [u, v] = C.map(p.now[0], p.now[1]); g.fillStyle = col; g.globalAlpha = p.far.length && !p.near.length ? 0.5 : 1; g.beginPath(); g.arc(u, v, s * 0.28, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; }
    }
    // 示意連線：虛線、半透明、直線；兩端空心圓；落點區端點「×」
    for (const l of D.links) {
      const a = C.map(l.from.x, l.from.y), b = C.map(l.to.x, l.to.y);
      g.setLineDash([6, 5]); g.globalAlpha = l.faded ? 0.3 : 0.55; g.strokeStyle = INK; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke();
      g.setLineDash([]); g.strokeStyle = TEAM_COLOR[l.team] || INK; g.lineWidth = 1.5;
      g.beginPath(); g.arc(a[0], a[1], s * 0.25, 0, Math.PI * 2); g.stroke();
      if (l.end === 'zone') { const r0 = s * 0.25; g.beginPath(); g.moveTo(b[0] - r0, b[1] - r0); g.lineTo(b[0] + r0, b[1] + r0); g.moveTo(b[0] + r0, b[1] - r0); g.lineTo(b[0] - r0, b[1] + r0); g.stroke(); g.font = `500 ${s * 0.6}px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText('標記的落點區', b[0] + r0 * 1.6, b[1]); }
      else { g.strokeStyle = TEAM_COLOR[l.team === 'Us' ? 'Opp' : 'Us'] || INK; g.beginPath(); g.arc(b[0], b[1], s * 0.25, 0, Math.PI * 2); g.stroke(); }
      g.globalAlpha = 1;
      out.links++;
    }
  }
  if (courtOnly) { out.farLegend = D.hasFar; out.linkLegend = !!o.links; g.restore(); return out; }
  // 右側：距離、起跳、圖例、事實句
  const tx = courtBox.x + courtBox.w + s * 0.8, tw = box.x + box.w - tx;
  let y = courtBox.y + s * 0.5;
  const line = (txt, font, col) => { g.font = font; g.fillStyle = col; for (const part of wrap(g, txt, tw)) { g.fillText(part, tx, y); y += s * 1.15; } };
  if (D.rally) {
    for (const p of D.trail.players) {
      const e = D.trail.dist[p.code];
      if (!e) continue;
      const j = D.trail.jumps[p.code];
      line(`${playerName(match, p.code)}：移動 ${fmtEst(e, { unit: 'm', digits: 1 })}${fin(j) && j > 0 ? `；起跳 ${j} 次（已確認）` : ''}`, `600 ${s * 0.78}px ${FONT_BODY}`, PLAYER_COLOR[p.code] || INK);
    }
    if (!D.trail.hasLoad) line('沒有校正資訊（舊紀錄）：只畫軌跡、不算距離', `500 ${s * 0.7}px ${FONT_BODY}`, MUTED);
    if (D.hasFar) { line(FAR_LEGEND, `500 ${s * 0.7}px ${FONT_BODY}`, MUTED); out.farLegend = true; }
  }
  if (o.links) { line(LINK_LEGEND, `500 ${s * 0.7}px ${FONT_BODY}`, MUTED); out.linkLegend = true; }
  if (D.facts && o.facts !== false) {
    y += s * 0.3;
    line(FACTS_TITLE, `700 ${s * 0.75}px ${FONT_BODY}`, INK);
    for (const f of D.facts) { line(f.text, `500 ${s * 0.72}px ${FONT_BODY}`, INK); out.facts.push(f.text); }
  }
  g.restore();
  return out;
}
/** 依寬度斷行（中文逐字）。 */
function wrap(g, text, w) {
  const out = []; let cur = '';
  for (const ch of [...text]) { if (g.measureText(cur + ch).width > w && cur) { out.push(cur); cur = ch; } else cur += ch; }
  if (cur) out.push(cur);
  return out;
}

/**
 * DOM 的回合面板。o：{ host, video, getMatch(), onSeek(t), linksToggle（checkbox，預設不勾）}。
 * 回傳 { update(t), destroy(), get last }（last：上一次畫的內容，測試用）。
 */
export function createRallyPanel(o) {
  const host = o.host;
  host.textContent = '';
  // 樣式寫在行內（羽球沒有自己的樣式檔；顏色只用設計變數）
  const head = h('p', { class: 'bm-rp-head mono', 'aria-live': 'off', style: 'margin:6px 0;font-weight:600' });
  const canvas = h('canvas', { class: 'bm-rp-canvas', 'aria-label': '這一回合的俯視跑位軌跡', style: 'display:block;width:min(100%,260px);aspect-ratio:7/13;margin:0 auto;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius)' });
  const dist = h('div', { class: 'bm-rp-dist', style: 'margin-top:6px' });
  const facts = h('div', { class: 'bm-rp-facts', style: 'margin-top:6px' });
  const table = h('div', { class: 'bm-rp-shots table-wrap', style: 'margin-top:6px;max-height:280px;overflow:auto' });
  host.append(head, canvas, dist, facts, table);
  const g = canvas.getContext('2d');
  let last = null, raf = 0, keyShots = '', keyFacts = '';
  const ac = new AbortController(), sig = { signal: ac.signal };
  const links = () => !!o.linksToggle?.checked;
  let lastKey = '';
  function update(force = false) {
    const m = o.getMatch();
    if (!m) { host.hidden = true; lastKey = ''; return; }
    host.hidden = false;
    const t = o.video.readyState >= 1 ? o.video.currentTime : (o.timeOf?.() ?? 0);
    const r0 = canvas.getBoundingClientRect();
    const key = `${Math.round(t * 20)}|${links()}|${m.updatedAt}|${Math.round(r0.width)}x${Math.round(r0.height)}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    const D = panelData(m, t, { links: links() });
    head.textContent = D.rally ? `回合 ${D.clock.no}｜拍數 ${D.clock.shots}｜用時 ${fmtNum(D.clock.sec, 1)} 秒${D.clock.live ? '' : '（已結束）'}` : '回合還沒開始';
    // 畫布
    const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    last = drawRallyPanel(g, m, t, { x: 8, y: 6, w: r.width - 16, h: r.height - 12 }, Math.max(12, Math.min(16, r.width / 32)), { links: links(), facts: false, courtOnly: true });
    // 距離（估計值的標準樣子）
    dist.textContent = '';
    if (D.rally) for (const p of D.trail.players) {
      const e = D.trail.dist[p.code];
      if (!e) continue;
      const j = D.trail.jumps[p.code];
      const pend = D.trail.pending?.[p.code] || 0;
      dist.append(h('p', { class: 'bm-rp-row' }, h('b', { style: `color:${PLAYER_COLOR[p.code]}` }, playerName(m, p.code)), '　移動 ', estEl(e, { unit: 'm', digits: 1, name: '這一回合的移動距離' }) || '—',
        Number.isFinite(j) && j > 0 ? `　起跳 ${j} 次（已確認）` : '', pend > 0 ? h('span', { class: 'fine' }, `　待確認的起跳 ${pend} 次`) : null));
    }
    if (D.rally && !D.trail.hasLoad) dist.append(h('p', { class: 'fine' }, '這份紀錄沒有校正資訊（舊紀錄）：只畫軌跡、不算距離。'));
    if (D.hasFar) dist.append(h('p', { class: 'fine bm-rp-far' }, FAR_LEGEND));
    if (links()) dist.append(h('p', { class: 'fine bm-rp-link-legend' }, LINK_LEGEND));
    // 本回合量到的（回合結束後）
    const fk = D.rally ? `${D.rally.id}|${D.facts ? 1 : 0}|${m.updatedAt}` : '';
    if (fk !== keyFacts) {
      keyFacts = fk; facts.textContent = '';
      if (D.facts) facts.append(h('h3', {}, FACTS_TITLE), h('ul', {}, ...D.facts.map(f => h('li', { 'data-fact': f.id }, f.text))));
    }
    // 逐拍表（含間隔欄）：點一列跳到那一拍
    const sk = D.rally ? `${D.rally.id}|${m.updatedAt}|${D.clock.shots}` : '';
    if (sk !== keyShots) {
      keyShots = sk; table.textContent = '';
      if (D.rally) {
        const iv = shotIntervals(m, D.i);
        const rows = D.rally.shots.map((s, k) => {
          const x = iv[k];
          const ivText = x?.interval ? (x.interval.show ? (x.interval.level === 'measure' ? fmtNum(x.interval.value, x.digits) : `${pmStr(x.interval.value, x.interval.err, x.digits)}（估計）`) : x.interval.reason) : '';
          return h('tr', { class: `bm-rp-shot${Number.isFinite(s.t) && s.t <= (o.video.currentTime ?? 0) + 1e-6 ? ' done' : ''}`, tabindex: '0', 'data-t': Number.isFinite(s.t) ? String(s.t) : '', onclick: () => Number.isFinite(s.t) && o.onSeek(s.t), onkeydown: (ev) => { if (ev.key === 'Enter' && Number.isFinite(s.t)) o.onSeek(s.t); } },
            h('td', {}, String(s.no)), h('td', {}, s.player ? `${s.team === 'Us' ? '我方' : '對方'} ${s.player}` : s.team === 'Us' ? '我方' : '對方'), h('td', { class: 'mono' }, clock(s.t)),
            h('td', { class: 'mono bm-rp-iv' }, ivText, x?.suggested && x.interval ? h('span', { class: 'bm-small' }, '建議') : null), h('td', {}, s.type || '—'), h('td', { class: 'fine' }, SRC_TAG[x?.src] || ''));
        });
        table.append(h('table', { class: 'bm-table bm-rp-table' }, h('thead', {}, h('tr', {}, ...['拍', '擊球者', '時刻', '間隔（秒）', '球種', '時刻來源'].map(x => h('th', {}, x)))), h('tbody', {}, ...rows)));
      }
    }
  }
  const loop = () => { cancelAnimationFrame(raf); const f = () => { update(); if (!o.video.paused) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); };
  o.video.addEventListener('play', loop, sig);
  for (const ev of ['pause', 'seeked', 'timeupdate', 'loadedmetadata']) o.video.addEventListener(ev, () => { if (o.video.paused) update(); }, sig);
  o.linksToggle?.addEventListener('change', () => { keyShots = ''; update(true); }, sig);
  const ro = new ResizeObserver(() => update()); ro.observe(canvas);
  requestAnimationFrame(update);
  return { update, refresh: () => { keyShots = ''; keyFacts = ''; update(true); }, destroy() { cancelAnimationFrame(raf); ac.abort(); ro.disconnect(); host.textContent = ''; }, get last() { return last; } };
}
