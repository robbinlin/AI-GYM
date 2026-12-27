// 羽球「觀看與分享」：播放時疊在影片上的標註（回合、拍數、回合時間、比分；擊球的球種標籤；球員代號；得分橫幅），
// 影片下方的即時數據（每位球員的擊球、殺球、最後一拍；兩隊的球種分布），以及匯出影片時在 canvas 上畫同一套內容。
// 「某一刻要顯示什麼」全部來自核心（js/sports/badminton/share.js 的 overlayAt、stats.js 的 statsUpTo）；這裡只負責畫。
import { overlayAt, winnerText, inMainView } from '../sports/badminton/share.js';
import { SHOT_GROUPS } from '../sports/badminton/stats.js';
import { scoreTimeline, sideChangesOf, nearTeamAt } from '../sports/badminton/rules.js';
import { playersOf } from '../sports/badminton/vocab.js';
import { trackAt } from '../sports/badminton/replay.js';
import { fromMatchFrame } from '../sports/badminton/auto/court.js';
import { project } from '../sports/volleyball/calib.js';
import { h, num, playerShort, teamName, TEAM_COLOR, PLAYER_COLOR } from './badminton-dom.js';
import { badmintonLoad } from '../sports/badminton/load.js';
import { drawNotice } from './shared/match-overlay.js';

/** 影片角落常駐的一行（規格 A.4：有自動分析的結果時；匯出影片時一起燒進去）。 */
export const AUTO_NOTICE = '自動結果為估計，可能有誤';
const hasAutoData = (match) => !!match?.track || (match?.rallies || []).some(r => r.auto || (r.shots || []).some(x => x.auto));

// ---------- 外部負荷（規格 A.4、B.5）：即時面板與匯出面板的一欄「移動」 ----------
// 只有自動分析的比賽、而且紀錄裡有校正資訊（track.load）時才有這一欄；播放時算到目前這一秒為止（每秒算一次，快取）。
const loadCache = new WeakMap();
/** 播放到 t 時，每位球員近端時段的移動距離（估計值）。回傳 { [代碼]: est } 或 null（沒有這一欄）。 */
export function loadUpTo(match, t) {
  if (!match?.track?.load || !match.track.players) return null;
  const sec = Math.floor(Math.max(0, t));
  let c = loadCache.get(match);
  if (!c) { c = new Map(); loadCache.set(match, c); }
  if (!c.has(sec)) {
    if (c.size > 600) c.clear();
    const L = badmintonLoad(match, { upTo: sec + 0.999, light: true });   // 只算四個人的距離（不算工作休息、站位、速度區間）
    c.set(sec, Object.fromEntries(L.players.map(p => [p.code, p.dist])));
  }
  return c.get(sec);
}
/** 短的估計值字串（面板用）：「123±4」；真的是 0 時只寫「0」（不寫 ±）；不顯示時「—」。 */
export const shortEst = (e) => (e && e.show && Number.isFinite(e.value) ? (e.value === 0 ? '0' : `${Math.round(e.value)}±${Math.max(1, Math.round(e.err))}`) : '—');

export const FONT_BODY = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Heiti TC", system-ui, sans-serif';
export const FONT_NUM = '"Chakra Petch", "IBM Plex Mono", ui-monospace, "Noto Sans TC", monospace';
const INK = '#DCE8EE', MUTED = '#8FA6B3', PANEL = 'rgba(8,16,23,0.78)', WARN = '#FFC857';
const ORDER = ['Us_A', 'Us_B', 'Opp_1', 'Opp_2'];
/** 即時數據與匯出用的群組（「其他」與未填另外合成一列，有的時候才顯示）。 */
const MIX_GROUPS = SHOT_GROUPS.filter(g => g.id !== 'other');

// 同一場比賽的 scoreTimeline 只算一次（播放時每一格都要用）
const tlCache = new WeakMap();
export function timelineOf(match) { let tl = tlCache.get(match); if (!tl) { tl = scoreTimeline(match); tlCache.set(match, tl); } return tl; }
/** 疊圖要顯示的內容（核心的 overlayAt，加上快取的 timeline）。 */
export const overlayStateAt = (match, t) => overlayAt(match, t, { tl: timelineOf(match) });

/** 名字太長時截短（畫在影片上用）。 */
const short = (s, n) => ([...String(s)].length > n ? [...String(s)].slice(0, n).join('') + '…' : String(s));
const codeLabel = (code) => code.split('_')[1];

function roundRect(g, x, y, w, hh, r) {
  const rr = Math.min(r, w / 2, hh / 2);
  g.beginPath(); g.moveTo(x + rr, y); g.arcTo(x + w, y, x + w, y + hh, rr); g.arcTo(x + w, y + hh, x, y + hh, rr); g.arcTo(x, y + hh, x, y, rr); g.arcTo(x, y, x + w, y, rr); g.closePath();
}

/** 時刻 t 靠近鏡頭的隊：view.nearTeam 是影片開始時的近端，之後依紀錄裡的換邊（match.meta.sideChanges）。 */
export const nearAtView = (match, view, t) => nearTeamAt(sideChangesOf(match), t, view.nearTeam || 'Us');

/**
 * 量到的位置 → 畫面座標。view：{ x, y, w, h（影片在畫布上的範圍）, cam, nearTeam（影片開始時的近端）}。回傳 { foot:[u,v], head:[u,v] } 或 null。
 * 位置來自 match.track（自動分析量到的、比賽座標），經校正的相機投影回影片畫面。
 */
export function playerImagePos(match, code, t, view) {
  const cam = view.cam; if (!cam?.P) return null;
  const p = trackAt(match.track?.players?.[code], t, 0.5); if (!p) return null;
  const c = fromMatchFrame(p, nearAtView(match, view, t));
  const W = cam.width || 1280, H = cam.height || 720;
  const f = project(cam, [c.x, c.y, 0]), hd = project(cam, [c.x, c.y, 1.85]);
  if (!f || !hd) return null;
  const sx = view.w / W, sy = view.h / H;
  return { foot: [view.x + f[0] * sx, view.y + f[1] * sy], head: [view.x + hd[0] * sx, view.y + hd[1] * sy] };
}

/**
 * 每位球員腳下的橢圓與代號（量到位置時才有）；目前的擊球者放大並標「擊球」。和自動分析檢查畫面用同一個畫法。
 * o：{ match, t, view, hit（擊球者代碼）, scale（字的大小，預設 13）}
 */
export function drawPlayerMarkers(g, o) {
  const { match, t, view } = o;
  const s = o.scale || 13;
  if (!inMainView(match, t)) return 0;   // 切到特寫、重播的畫面不畫（位置對不到畫面上的人）
  let n = 0;
  for (const code of Object.keys(match.track?.players || {})) {
    const q = playerImagePos(match, code, t, view); if (!q) continue;
    n++;
    const [u, v] = q.foot;
    const on = o.hit === code, col = PLAYER_COLOR[code] || '#fff', rr = (on ? 13 : 9) * s / 13;
    g.beginPath(); g.ellipse(u, v, rr * 1.4, rr * 0.6, 0, 0, Math.PI * 2);
    g.lineWidth = (on ? 3.5 : 2.2) * s / 13; g.strokeStyle = 'rgba(5,9,13,0.8)'; g.stroke();
    g.lineWidth = (on ? 2.5 : 1.6) * s / 13; g.strokeStyle = col; g.stroke();
    const label = codeLabel(code) + (on ? ' 擊球' : '');
    g.font = `600 ${s}px ${FONT_NUM}`;
    const tw = g.measureText(label).width + 8 * s / 13;
    g.fillStyle = 'rgba(8,16,23,0.85)'; g.fillRect(u - tw / 2, v + 6 * s / 13, tw, 17 * s / 13);
    g.fillStyle = col; g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillText(label, u - tw / 2 + 4 * s / 13, v + 19 * s / 13);
  }
  return n;
}

/** 標頭的文字（回合、拍數、回合時間；比分）。 */
export function headerParts(match, st) {
  const r = st.rally;
  const left = r ? [`第 ${r.no} 回合`, `${r.shots} 拍`, `${num(r.elapsed, 1)} 秒`] : ['尚未開始'];
  // 精華剪輯：比分沒有記錄，標頭寫「比分未記錄」而不是一個推不出來的比分
  return { left, game: `第 ${st.score.game} 局`, us: short(teamName(match, 'Us'), 4), opp: short(teamName(match, 'Opp'), 4), score: [st.score.us, st.score.opp], known: st.score.known !== false, ended: !!r?.ended };
}

/** 標頭：左上一塊（回合｜拍數｜回合時間），右上一塊（局、比分）。box：{ x, y, w }；s：字的大小。回傳標頭的高度。 */
export function drawHeader(g, match, st, box, s) {
  const P = headerParts(match, st);
  const pad = s * 0.55, hh = s * 1.9, gap = s * 0.5;
  g.textBaseline = 'middle'; g.textAlign = 'left';
  // 右邊：比分
  g.font = P.known ? `700 ${s * 1.15}px ${FONT_NUM}` : `600 ${s * 0.78}px ${FONT_BODY}`;
  const sc = P.known ? `${P.score[0]} : ${P.score[1]}` : '比分未記錄';
  const scW = g.measureText(sc).width;
  g.font = `600 ${s * 0.78}px ${FONT_BODY}`;
  const gW = g.measureText(P.game).width, uW = g.measureText(P.us).width, oW = g.measureText(P.opp).width;
  const rW = pad * 2 + gW + gap * 1.4 + uW + gap + scW + gap + oW;
  // 左邊：回合資訊
  g.font = `600 ${s * 0.9}px ${FONT_BODY}`;
  const parts = P.left.map(x => ({ x, w: g.measureText(x).width }));
  const sep = s * 0.9;
  const lW = pad * 2 + parts.reduce((a, b) => a + b.w, 0) + sep * (parts.length - 1);
  const y = box.y, cy = y + hh / 2;
  // 太窄放不下兩塊時，比分放到第二行
  const twoRows = lW + rW + gap > box.w;
  // 左塊
  g.fillStyle = PANEL; roundRect(g, box.x, y, lW, hh, s * 0.45); g.fill();
  g.fillStyle = P.ended ? MUTED : INK;
  let x = box.x + pad;
  parts.forEach((p, i) => {
    g.font = `600 ${s * 0.9}px ${FONT_BODY}`;
    g.fillText(p.x, x, cy); x += p.w;
    if (i < parts.length - 1) { g.fillStyle = 'rgba(143,166,179,0.6)'; g.fillRect(x + sep / 2 - 0.5, cy - s * 0.42, 1, s * 0.84); g.fillStyle = P.ended ? MUTED : INK; x += sep; }
  });
  // 右塊
  const rx = twoRows ? box.x : box.x + box.w - rW, ry = twoRows ? y + hh + gap * 0.6 : y, rcy = ry + hh / 2;
  g.fillStyle = PANEL; roundRect(g, rx, ry, rW, hh, s * 0.45); g.fill();
  let xx = rx + pad;
  g.font = `600 ${s * 0.78}px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText(P.game, xx, rcy); xx += gW + gap * 1.4;
  g.fillStyle = TEAM_COLOR.Us; g.fillText(P.us, xx, rcy); xx += uW + gap;
  if (P.known) { g.font = `700 ${s * 1.15}px ${FONT_NUM}`; g.fillStyle = INK; } else { g.font = `600 ${s * 0.78}px ${FONT_BODY}`; g.fillStyle = MUTED; }
  g.fillText(sc, xx, rcy + s * 0.04); xx += scW + gap;
  g.font = `600 ${s * 0.78}px ${FONT_BODY}`; g.fillStyle = TEAM_COLOR.Opp; g.fillText(P.opp, xx, rcy);
  return twoRows ? hh * 2 + gap * 0.6 : hh;
}

/**
 * 擊球的球種標籤：量到位置時放在擊球者頭上；量不到時放在擊球者那一半場的固定位置（近端在畫面下方、遠端在上方）。
 * 回傳標籤的外框 { x, y, w, h, measured }（測試與避開用）。
 */
export function drawShotLabel(g, match, ov, view, s) {
  const L = ov.label; if (!L) return null;
  const team = L.team;
  const near = nearAtView(match, view, L.t);
  let ax, ay, measured = false;
  const pos = L.code ? playerImagePos(match, L.code, L.t, view) : null;
  if (pos) { ax = pos.head[0]; ay = pos.head[1] - s * 0.5; measured = true; }
  else { ax = view.x + view.w * 0.5; ay = view.y + view.h * (team === near ? 0.7 : 0.3); }
  const who = L.player ? playerShort(match, team, L.player) : teamName(match, team);
  g.save(); g.globalAlpha = L.alpha;
  g.textBaseline = 'middle'; g.textAlign = 'left';
  g.font = `700 ${s * 1.05}px ${FONT_BODY}`; const tW = g.measureText(L.text).width;
  g.font = `600 ${s * 0.72}px ${FONT_BODY}`; const wW = g.measureText(short(who, 5)).width; const sgW = L.suggested ? g.measureText('建議').width + s * 0.6 : 0;
  const pad = s * 0.5, bar = s * 0.28, hh = s * 1.75;
  const w = bar + pad + wW + s * 0.45 + tW + (L.suggested ? s * 0.45 + sgW : 0) + pad;
  let x = ax - w / 2, y = ay - hh - (measured ? s * 0.45 : 0);
  x = Math.max(view.x + 4, Math.min(view.x + view.w - w - 4, x));
  y = Math.max(view.y + 4, Math.min(view.y + view.h - hh - 4, y));
  const col = (L.code && PLAYER_COLOR[L.code]) || TEAM_COLOR[team] || INK;
  g.fillStyle = 'rgba(8,16,23,0.86)'; roundRect(g, x, y, w, hh, s * 0.4); g.fill();
  g.fillStyle = col; roundRect(g, x, y, bar, hh, s * 0.2); g.fill();
  if (measured) { g.beginPath(); const px = Math.max(x + s * 0.6, Math.min(x + w - s * 0.6, ax)); g.moveTo(px - s * 0.35, y + hh); g.lineTo(px + s * 0.35, y + hh); g.lineTo(px, y + hh + s * 0.4); g.closePath(); g.fillStyle = 'rgba(8,16,23,0.86)'; g.fill(); }
  let cx = x + bar + pad; const cy = y + hh / 2;
  g.font = `600 ${s * 0.72}px ${FONT_BODY}`; g.fillStyle = col; g.fillText(short(who, 5), cx, cy); cx += wW + s * 0.45;
  g.font = `700 ${s * 1.05}px ${FONT_BODY}`; g.fillStyle = '#fff'; g.fillText(L.text, cx, cy); cx += tW + s * 0.45;
  if (L.suggested) {
    g.font = `600 ${s * 0.72}px ${FONT_BODY}`;
    g.strokeStyle = WARN; g.lineWidth = Math.max(1, s * 0.07); g.setLineDash([s * 0.18, s * 0.14]);
    roundRect(g, cx - s * 0.05, cy - s * 0.5, sgW, s * 1.0, s * 0.5); g.stroke(); g.setLineDash([]);
    g.fillStyle = WARN; g.fillText('建議', cx + s * 0.25, cy + s * 0.02);
  }
  g.restore();
  return { x, y, w, h: hh, measured };
}

/** 回合結束的得分橫幅（得分方未知時不畫）。 */
export function drawBanner(g, match, ov, view, s) {
  const B = ov.banner; if (!B) return null;
  const st = ov.stats;
  const text = winnerText(match, B.winner);
  const sc = st.score && st.score.known !== false ? `${st.score.us} : ${st.score.opp}` : '';
  g.save(); g.globalAlpha = B.alpha;
  g.textBaseline = 'middle'; g.textAlign = 'left';
  const big = s * 1.6;
  g.font = `800 ${big}px ${FONT_BODY}`; const tW = g.measureText(text).width;
  g.font = `700 ${s * 1.05}px ${FONT_NUM}`; const sW = sc ? g.measureText(sc).width : 0;
  const pad = s * 0.9, hh = big * 1.75;
  const w = Math.min(view.w - 8, pad * 2 + tW + (sc ? s * 0.9 + sW : 0));
  const x = view.x + (view.w - w) / 2, y = view.y + view.h * 0.5 - hh / 2;
  const col = TEAM_COLOR[B.winner];
  g.fillStyle = 'rgba(8,16,23,0.88)'; roundRect(g, x, y, w, hh, s * 0.5); g.fill();
  g.strokeStyle = col; g.lineWidth = Math.max(2, s * 0.16); roundRect(g, x, y, w, hh, s * 0.5); g.stroke();
  g.font = `800 ${big}px ${FONT_BODY}`; g.fillStyle = col; g.fillText(text, x + pad, y + hh / 2);
  if (sc) { g.font = `700 ${s * 1.05}px ${FONT_NUM}`; g.fillStyle = INK; g.fillText(sc, x + pad + tW + s * 0.9, y + hh / 2 + s * 0.05); }
  g.restore();
  return { x, y, w, h: hh };
}

/**
 * 整個疊圖。view：{ x, y, w, h, cam, nearTeam }；opts：{ header（預設 true）, markers（預設 true，需要 cam 與 track）, scale }。
 * 回傳 { ov, label（外框）, banner（外框）, markers（畫了幾位球員）, inView（是不是主鏡頭）}。
 */
export function drawOverlay(g, match, t, view, opts = {}) {
  const ov = overlayStateAt(match, t);
  const s = opts.scale || Math.max(12.5, Math.min(26, view.w * 0.032));
  // 主鏡頭以外（特寫、重播）只畫標頭與得分橫幅：球員代號與球種標籤放在那種畫面上會指到不相干的東西
  const inView = inMainView(match, t);
  let markers = 0;
  if (inView && opts.markers !== false && view.cam && match.track) markers = drawPlayerMarkers(g, { match, t, view, hit: ov.hitter, scale: Math.max(11, s * 0.95) });
  if (opts.header !== false) drawHeader(g, match, ov.stats, { x: view.x + s * 0.45, y: view.y + s * 0.45, w: view.w - s * 0.9 }, s);
  const label = inView ? drawShotLabel(g, match, ov, view, s) : null;
  const banner = drawBanner(g, match, ov, view, s);
  // 畫布還沒排版（寬度只有幾個像素）時不畫：共用的 drawNotice 在寬度小於 8 px 時圓角半徑會變負數（docs/badminton/PLATFORM_REQUESTS.md）
  const notice = hasAutoData(match) && view.w > 80 ? drawNotice(g, { notice: AUTO_NOTICE }, view, s) : null;
  return { ov, label, banner, markers, inView, notice };
}

// ---------- 即時數據（DOM） ----------
/** 每位球員一列：擊球、殺球、最後一拍。 */
export function panelRows(match, st, t = null) {
  const disc = match.meta.discipline;
  const L = t != null ? loadUpTo(match, t) : null;
  return ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => {
    const code = `${team}_${p}`, v = st.players[code] || { shots: 0, smashes: 0, last: null };
    return { code, team, player: p, name: playerShort(match, team, p), shots: v.shots, smashes: v.smashes, last: v.shots ? (v.last || '擊球') : '—', lastSuggested: !!v.lastSuggested && !!v.last, ...(L ? { dist: shortEst(L[code]) } : {}) };
  }));
}
/** 兩隊的球種分布（每個群組一列；「其他／未填」有的時候才有）。 */
export function mixRows(st) {
  const rows = MIX_GROUPS.map(g => ({ id: g.id, name: g.name, us: st.teams.Us.groups[g.id], opp: st.teams.Opp.groups[g.id] }));
  const ou = st.teams.Us.groups.other + st.teams.Us.untyped, oo = st.teams.Opp.groups.other + st.teams.Opp.untyped;
  if (ou || oo) rows.push({ id: 'rest', name: '其他／未填', us: ou, opp: oo });
  return rows;
}

/** 影片下方的即時數據。host：容器。回傳 { update(match, t), clear() }。只有數字變了才重畫。 */
export function createLivePanel(host) {
  let key = '';
  function update(match, t) {
    if (!match) { clear(); return; }
    const st = overlayStateAt(match, t).stats;
    const rows = panelRows(match, st, t), mix = mixRows(st);
    const k = JSON.stringify([rows, mix, st.rally?.no]);
    if (k === key) return;
    key = k;
    host.textContent = '';
    const withDist = rows.some(r => r.dist != null);
    const tb = h('table', { class: 'bm-table bm-live-players' },
      h('thead', {}, h('tr', {}, ...['球員', '擊球', '殺球', ...(withDist ? ['移動 m（估計）'] : []), '最後一拍'].map(x => h('th', {}, x)))),
      h('tbody', {}, ...rows.map(r => h('tr', { 'data-code': r.code },
        h('td', {}, h('i', { class: 'bm-live-dot', style: { background: PLAYER_COLOR[r.code] } }), r.name !== r.player ? `${r.player}・${r.name}` : `${r.team === 'Us' ? '我方' : '對方'} ${r.player}`),
        h('td', { class: 'num', 'data-k': 'shots' }, String(r.shots)),
        h('td', { class: 'num', 'data-k': 'smashes' }, String(r.smashes)),
        withDist ? h('td', { class: 'num', 'data-k': 'dist' }, r.dist) : null,
        h('td', { 'data-k': 'last' }, r.last, r.lastSuggested ? h('span', { class: 'bm-src suggest' }, '建議') : null)))));
    const max = Math.max(1, ...mix.flatMap(r => [r.us, r.opp]));
    const bars = h('div', { class: 'bm-mix', role: 'table', 'aria-label': '兩隊的球種分布' },
      h('div', { class: 'bm-mix-head', role: 'row' }, h('span', { class: 'us' }, teamName(match, 'Us')), h('span', {}, '球種'), h('span', { class: 'opp' }, teamName(match, 'Opp'))),
      ...mix.map(r => h('div', { class: 'bm-mix-row', role: 'row', 'data-g': r.id },
        h('span', { class: 'bm-mix-n us', 'data-k': 'us' }, String(r.us)),
        h('span', { class: 'bm-mix-bar us' }, h('i', { style: { width: `${(r.us / max * 100).toFixed(1)}%` } })),
        h('span', { class: 'bm-mix-name' }, r.name),
        h('span', { class: 'bm-mix-bar opp' }, h('i', { style: { width: `${(r.opp / max * 100).toFixed(1)}%` } })),
        h('span', { class: 'bm-mix-n opp', 'data-k': 'opp' }, String(r.opp)))));
    host.append(h('div', { class: 'bm-live-grid' }, h('div', { class: 'table-wrap' }, tb), bars),
      h('p', { class: 'fine' }, '只算影片播放到目前為止、有擊球時刻的拍子。', rows.some(r => r.lastSuggested) ? '標「建議」的是自動分析建議的球種。' : null,
        withDist ? '「移動」是自動分析的位置算的估計值（± 1 個標準差），只算回合中、在近端半場的時段；遠端或還沒到近端的寫「—」。' : null));
  }
  function clear() { key = ''; host.textContent = ''; }
  return { update, clear };
}

// ---------- 匯出影片時畫在 canvas 上的即時數據 ----------
/** 在 canvas 的 box（{x,y,w,h}）裡畫即時數據：球員表＋兩隊球種分布。s：基本字級。 */
export function drawPanel(g, match, st, box, s, t = null) {
  const rows = panelRows(match, st, t), mix = mixRows(st);
  const withDist = rows.some(r => r.dist != null);
  g.save();
  g.textBaseline = 'middle';
  let y = box.y;
  // 球員表（有外部負荷時多一欄「移動」：最後一拍往右移）
  const cols = (withDist ? [0, 0.40, 0.52, 0.80, 0.64] : [0, 0.48, 0.64, 0.80]).map(f => box.x + f * box.w);
  g.font = `600 ${s * 0.8}px ${FONT_BODY}`; g.fillStyle = MUTED; g.textAlign = 'left';
  ['球員', '擊球', '殺球', '最後一拍'].forEach((x, i) => { g.textAlign = i === 0 || i === 3 ? 'left' : 'right'; g.fillText(x, i === 1 || i === 2 ? cols[i] + s * 2.4 : cols[i], y + s * 0.6); });
  if (withDist) { g.textAlign = 'right'; g.fillText('移動 m（估計）', cols[4] + s * 3.6, y + s * 0.6); }
  y += s * 1.5;
  const rh = s * 1.9;
  for (const r of rows) {
    g.fillStyle = 'rgba(19,35,49,0.9)'; roundRect(g, box.x, y, box.w, rh - s * 0.25, s * 0.35); g.fill();
    const cy = y + (rh - s * 0.25) / 2;
    g.fillStyle = PLAYER_COLOR[r.code]; g.beginPath(); g.arc(box.x + s * 0.7, cy, s * 0.3, 0, Math.PI * 2); g.fill();
    g.textAlign = 'left'; g.font = `600 ${s}px ${FONT_BODY}`; g.fillStyle = INK;
    g.fillText(short(r.name !== r.player ? `${r.player}・${r.name}` : `${r.team === 'Us' ? '我方' : '對方'} ${r.player}`, 9), box.x + s * 1.3, cy);
    g.textAlign = 'right'; g.font = `700 ${s * 1.1}px ${FONT_NUM}`;
    g.fillText(String(r.shots), cols[1] + s * 2.4, cy); g.fillText(String(r.smashes), cols[2] + s * 2.4, cy);
    if (withDist) { g.font = `600 ${s * 0.9}px ${FONT_NUM}`; g.fillText(r.dist, cols[4] + s * 3.6, cy); g.font = `700 ${s * 1.1}px ${FONT_NUM}`; }
    g.textAlign = 'left'; g.font = `600 ${s * 0.95}px ${FONT_BODY}`; g.fillStyle = r.last === '—' ? MUTED : INK;
    g.fillText(r.last, cols[3], cy);
    if (r.lastSuggested) { const w = g.measureText(r.last).width; g.font = `600 ${s * 0.65}px ${FONT_BODY}`; g.fillStyle = WARN; g.fillText('建議', cols[3] + w + s * 0.35, cy); }
    y += rh;
  }
  drawMixBars(g, match, mix, { x: box.x, y: y + s * 0.8, w: box.w, h: box.y + box.h - y - s * 0.8 }, s);
  g.restore();
}

/** 兩隊的球種分布：中間是群組名稱，我方的長條往左、對方往右，兩端是次數。box：{x,y,w,h}。 */
export function drawMixBars(g, match, mix, box, s) {
  g.save();
  g.textBaseline = 'middle';
  let y = box.y;
  g.textAlign = 'left'; g.font = `600 ${s * 0.8}px ${FONT_BODY}`; g.fillStyle = TEAM_COLOR.Us; g.fillText(short(teamName(match, 'Us'), 6), box.x, y);
  g.textAlign = 'center'; g.fillStyle = MUTED; g.fillText('球種分布', box.x + box.w / 2, y);
  g.textAlign = 'right'; g.fillStyle = TEAM_COLOR.Opp; g.fillText(short(teamName(match, 'Opp'), 6), box.x + box.w, y);
  y += s * 1.1;
  const max = Math.max(1, ...mix.flatMap(r => [r.us, r.opp]));
  // 每一列都要畫得下：空間不夠時把列距與字一起縮小，不丟掉任何一列
  const step = Math.min(s * 1.6, Math.max(1, box.y + box.h - y) / Math.max(1, mix.length));
  const k = Math.min(1, step / (s * 1.6)), fs = s * Math.max(0.6, k);
  const bh = step * 0.78;
  const nameW = fs * 4.8, numW = fs * 1.9, half = (box.w - nameW) / 2, barMax = half - numW;
  for (const r of mix) {
    const cy = y + bh / 2, mid = box.x + box.w / 2;
    g.fillStyle = 'rgba(42,74,96,0.45)';
    g.fillRect(mid - nameW / 2 - barMax, y + bh * 0.18, barMax, bh * 0.64); g.fillRect(mid + nameW / 2, y + bh * 0.18, barMax, bh * 0.64);
    g.fillStyle = TEAM_COLOR.Us; const wu = barMax * r.us / max; g.fillRect(mid - nameW / 2 - wu, y + bh * 0.18, wu, bh * 0.64);
    g.fillStyle = TEAM_COLOR.Opp; const wo = barMax * r.opp / max; g.fillRect(mid + nameW / 2, y + bh * 0.18, wo, bh * 0.64);
    g.font = `600 ${fs * 0.85}px ${FONT_BODY}`; g.fillStyle = INK; g.textAlign = 'center'; g.fillText(r.name, mid, cy);
    g.font = `700 ${fs * 0.9}px ${FONT_NUM}`; g.textAlign = 'left'; g.fillText(String(r.us), box.x, cy); g.textAlign = 'right'; g.fillText(String(r.opp), box.x + box.w, cy);
    y += step;
  }
  g.restore();
}

// ---------- 播放時的疊圖（標記畫面與自動分析的檢查畫面共用） ----------
/**
 * 在 stage（影片的外框）裡加一層 canvas，跟著影片時間畫標註；panelHost 放即時數據。
 * o：{ stage, video, getMatch(), getView()（{ cam, nearTeam }）, toggle（checkbox，勾選才畫）, panelHost, details（即時數據的 <details>）,
 *      markers()（要不要畫球員代號：檢查畫面自己已經畫了就回 false）, timeOf()（沒有影片時用的時間）}
 * 回傳 { draw(), refresh(), destroy(), get last }（last：上一次畫的內容，測試用）。
 */
export function createPlaybackOverlay(o) {
  const canvas = h('canvas', { class: 'bm-share-overlay', 'aria-hidden': 'true' });
  o.stage.append(canvas);
  const g = canvas.getContext('2d');
  const panel = o.panelHost ? createLivePanel(o.panelHost) : null;
  let raf = 0, last = null, dpr = 1;
  const ac = new AbortController(), sig = { signal: ac.signal };
  const on = () => !o.toggle || o.toggle.checked;
  const timeNow = () => (o.video.readyState >= 1 ? o.video.currentTime : o.timeOf?.() ?? 0);
  function fit() {
    const r = o.stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    draw();
  }
  function draw() {
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
    const m = o.getMatch();
    const has = !!m && (o.video.readyState >= 1 || !!o.timeOf);
    canvas.hidden = !on();
    if (o.details) o.details.hidden = !has;
    if (!has) { last = null; panel?.clear(); return; }
    const t = timeNow();
    if (!o.details || o.details.open) panel?.update(m, t);
    if (!on()) { last = { t, drawn: false }; return; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = canvas.width / dpr, hh = canvas.height / dpr;
    const v = o.getView?.() || {};
    const view = { x: 0, y: 0, w, h: hh, cam: v.cam || null, nearTeam: v.nearTeam || 'Us' };
    const r = drawOverlay(g, m, t, view, { markers: o.markers ? o.markers() : true });
    last = { t, drawn: true, label: r.label, banner: r.banner, markers: r.markers, inView: r.inView, notice: r.notice, header: headerParts(m, r.ov.stats), ov: r.ov };
    rally?.update();
  }
  function loop() { cancelAnimationFrame(raf); const f = () => { draw(); if (!o.video.paused) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); }
  o.video.addEventListener('play', loop, sig);
  for (const ev of ['pause', 'seeked', 'timeupdate', 'loadedmetadata']) o.video.addEventListener(ev, () => { if (o.video.paused) draw(); }, sig);
  o.toggle?.addEventListener('change', draw, sig);
  o.details?.addEventListener('toggle', draw, sig);
  const ro = new ResizeObserver(() => fit()); ro.observe(o.stage);
  requestAnimationFrame(fit);
  // 回合面板（SCIENCE_SPEC A.2、A.3、A.5、A.8）：同一張卡片裡有 [data-bm-rally] 的地方就掛上（標記畫面與檢查畫面都有）
  const card = o.stage.closest('.card');
  const rallyHost = o.rallyHost || card?.querySelector('[data-bm-rally]');
  let rally = null;
  if (rallyHost) {
    import('./badminton-rally-panel.js').then(({ createRallyPanel }) => {
      if (ac.signal.aborted) return;
      rally = createRallyPanel({ host: rallyHost, video: o.video, getMatch: o.getMatch, timeOf: o.timeOf, linksToggle: card?.querySelector('[data-bm-rally-links]'), onSeek: o.seekTo || ((t) => { o.video.pause(); o.video.currentTime = Math.max(0, t); }) });
    });
  }
  return {
    draw, refresh: () => { panel?.clear(); rally?.refresh(); fit(); },
    destroy() { cancelAnimationFrame(raf); ac.abort(); ro.disconnect(); canvas.remove(); panel?.clear(); rally?.destroy(); },
    get last() { return last; }, get rally() { return rally; }, canvas,
  };
}
