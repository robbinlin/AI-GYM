// 排球結果頁的新呈現與運科估計（docs/SPORTS_SCIENCE_SPEC.md A.3、B.4）：
//   回合事件軸（3D 重播下方；目前事件高亮、點了跳過去、信心低虛線、未確認標「建議」、上方固定一行草稿說明、確認回合）、
//   播放時的即時標註與面板（平台的 match-overlay）、接發球評分（教練評 0–3；練習模式先自評再揭曉）、外部負荷（估計 ±）、
//   總結卡（只放確認過的回合）與匯出標註影片。
// 數字全部來自 js/sports/volleyball/{load,rating,overlay-data}.js；這裡只負責排版。評分與回合確認是修正紀錄的一步（api.edit），可以復原。
// 練習模式在按「揭曉」之前，DOM 裡不會出現教練的分數或原因（列表、平均表、修正紀錄、總結卡都不帶）。
import { GATES as VB_GATES } from '../sports/volleyball/gates.js';
import { volleyballLoad, rallyKey, rallyFingerprint, confirmState, VB_LOAD } from '../sports/volleyball/load.js';
import { RECV_REASONS, REASON_NAME, ratingRows, receptions, ratingsCsv } from '../sports/volleyball/rating.js';
import { overlayData, summarySpec, confirmedSet } from '../sports/volleyball/overlay-data.js';
import { touches } from '../sports/volleyball/ui-values.js';
import { indexAt, playerLabel } from '../sports/volleyball/ui-replay.js';
import { EVENT_NAME } from '../sports/volleyball/events.js';
import { project } from '../sports/volleyball/calib.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { createPlaybackOverlay, drawOverlay as drawMatchOverlay } from './shared/match-overlay.js';
import { renderCard, cardBlob } from './shared/summary-card.js';
import { estEl } from './shared/estimate-view.js';
import { saveBlob, exportSupport, recordRange } from './shared/share.js';
import { drawOverlay as drawVbOverlay } from './volleyball-overlay.js';
import { $, h, fmtTime, TEAM_COLOR, EVENT_GLYPH, CONF_NAME, downloadText, scrollCues } from './volleyball-dom.js';

const ZONES_KEY = 'motionlab.volleyball.loadZones';
const SIDE_NAME = { near: '近端', far: '遠端', mid: '中間' };
const DRAFT_LINE = '自動結果是草稿，請先修正';

/**
 * api：{ res, session, replay, opts（history 的 opts，含評分與確認）, t, seek(t), pause(), edit(e), nameOf(id), getDownloads(), base(), prepared()（疊圖的投影表） }
 * 回傳 { open(), close(), afterCompute(), onFrame(t), state }
 */
export function createScience(api) {
  const st = { mode: 'coach', self: {}, revealed: new Set(), overlay: null, axisRally: -2, axisEvent: null, loadCache: null, card: null, rec: null, zones: loadZones() };

  // ---------- 開與關 ----------
  function open() {
    st.mode = 'coach'; st.self = {}; st.revealed = new Set(); st.axisRally = -2; st.axisEvent = null; st.loadCache = null; st.card = null;
    st.overlay?.destroy();
    st.overlay = createPlaybackOverlay({
      // 畫面藏起來或還沒排版（寬度只有幾個像素）時不畫：共用的 match-overlay 在那種寬度下圓角半徑會變負數（PLATFORM_REQUESTS 第 4 項）
      stage: $('#vb-video-stage'), video: null, getData: () => (api.res?.ok && $('#vb-video-stage').clientWidth >= 80 ? matchData() : null), timeOf: () => api.t,
      toggle: $('#vb-live-ov'), panelHost: $('#vb-live-host'), details: $('#vb-live'), markers: () => false,
    });
  }
  function close() {
    st.overlay?.destroy(); st.overlay = null;
    st.rec?.abort?.(); st.rec = null;
    if (st.card?.url) URL.revokeObjectURL(st.card.url);
    st.card = null;
    for (const id of ['vb-axis', 'vb-rate', 'vb-load', 'vb-card', 'vb-live-host']) $('#' + id)?.replaceChildren();
  }
  const conf = () => confirmedSet(api.res, api.opts);
  const changedSet = () => confirmState(api.res, api.opts?.confirmed).changed;
  const ratings = () => api.opts?.recvRatings || {};
  const label = (tr) => playerLabel(tr);

  // ---------- 給 match-overlay 的資料 ----------
  let dataCache = null;
  function matchData() {
    const key = [api.res, JSON.stringify(api.opts?.confirmed || [])];
    if (dataCache && dataCache.k[0] === key[0] && dataCache.k[1] === key[1]) return dataCache.d;
    const d = overlayData(api.res, { confirmed: conf(), label, colors: TEAM_COLOR });
    d.pos = (code, t, view) => posOf(+code, t, view);
    dataCache = { k: key, d };
    return d;
  }
  /** 球員在畫布（CSS 像素）上的位置：用校正的相機把地面位置投影回影片。頭的位置往上留空間給原本的名字。 */
  function posOf(id, t, view) {
    const R = api.replay, cam = api.res?.calib;
    if (!R || !cam) return null;
    const p = R.players.find(q => q.id === id); if (!p) return null;
    const i = indexAt(R.times, t), j = Math.min(R.times.length - 1, i + 1);
    let x = p.x[i], y = p.y[i];
    if (!Number.isFinite(x)) return null;
    if (Number.isFinite(p.x[j]) && R.times[j] > R.times[i]) { const a = Math.max(0, Math.min(1, (t - R.times[i]) / (R.times[j] - R.times[i]))); x += (p.x[j] - x) * a; y += (p.y[j] - y) * a; }
    const f = project(cam, [x, y, 0]), hd = project(cam, [x, y, 1.85]);
    if (!f || !hd) return null;
    const sx = view.w / (cam.width || api.session.raw.width), sy = view.h / (cam.height || api.session.raw.height);
    return { foot: [view.x + f[0] * sx, view.y + f[1] * sy], head: [view.x + hd[0] * sx, view.y + hd[1] * sy - 26] };
  }

  // ---------- 每次重算之後 ----------
  function afterCompute() {
    if (!api.res?.ok) return;
    dataCache = null;
    st.axisRally = -2;
    renderAxis(); renderRate(); renderLoad(); renderCardSec();
    st.overlay?.refresh();
  }
  function onFrame(t) {
    if (!api.res?.ok) return;
    const { ri, ei } = currentAt(t);
    if (ri !== st.axisRally || ei !== st.axisEvent) renderAxis();
    try { st.overlay?.draw(); } catch (e) { console.warn(e); }
  }

  // ---------- 回合事件軸 ----------
  function currentAt(t) {
    const rs = api.res.rallies;
    let ri = -1;
    rs.forEach((r, i) => { if (r.start <= t + 1e-6) ri = i; });
    const ev = ri >= 0 ? touches(api.res).filter(e => e.rally === ri) : [];
    let ei = null;
    for (const e of ev) if (e.t <= t + 1e-6) ei = e.key;
    return { ri, ei, ev };
  }
  function renderAxis() {
    const host = $('#vb-axis'); if (!host) return;
    const rs = api.res.rallies;
    const { ri, ei, ev } = currentAt(api.t);
    st.axisRally = ri; st.axisEvent = ei;
    const draft = h('p', { class: 'fine', id: 'vb-axis-draft', style: { color: 'var(--warn)', margin: '0 0 6px' } }, DRAFT_LINE, '：事件類型實測只有約一半正確；虛線框是信心低的事件，標「建議」的是還沒有人工確認的回合。');
    if (!rs.length) { host.replaceChildren(draft, h('p', { class: 'fine', text: '沒有找到回合。' })); return; }
    const i = Math.max(0, ri);
    const r = rs[i], key = rallyKey(r), sure = conf().has(key), changed = !sure && changedSet().has(key);
    const go = (k) => { const x = rs[k]; if (x) { api.pause(); api.seek(x.start); } };
    const head = h('div', { class: 'transport wrap', style: { alignItems: 'center' } },
      h('button', { type: 'button', class: 'btn small', id: 'vb-axis-prev', 'aria-label': '上一個回合', disabled: i <= 0 ? true : null, onclick: () => go(i - 1) }, '◀'),
      h('b', { id: 'vb-axis-title', text: `第 ${i + 1} 回合（共 ${rs.length}）${ri < 0 ? '・還沒開始' : ''}` }),
      h('button', { type: 'button', class: 'btn small', id: 'vb-axis-next', 'aria-label': '下一個回合', disabled: i >= rs.length - 1 ? true : null, onclick: () => go(i + 1) }, '▶'),
      h('button', { type: 'button', class: `btn small${sure ? ' on' : ''}`, id: 'vb-axis-confirm', 'aria-pressed': String(sure), 'data-key': key, 'data-state': sure ? 'sure' : changed ? 'changed' : 'none',
        onclick: () => api.edit(sure ? { type: 'rallyUnconfirm', key } : { type: 'rallyConfirm', key, fp: rallyFingerprint(api.res, r) }) }, sure ? '已確認（按這裡取消）' : changed ? '重新確認這個回合' : '確認這個回合'));
    const list = ri >= 0 ? ev : touches(api.res).filter(e => e.rally === i);
    const chips = h('div', { class: 'chips', id: 'vb-axis-chips', role: 'list', 'aria-label': `第 ${i + 1} 回合的事件` });
    list.forEach((e, k) => {
      if (k) chips.append(h('span', { 'aria-hidden': 'true', style: { color: 'var(--muted)', alignSelf: 'center' } }, '→'));
      const on = e.key === ei, low = e.confidence === 'low';
      chips.append(h('button', {
        type: 'button', role: 'listitem', class: `chip${on ? ' on' : ''}`, 'data-key': e.key, 'data-conf': e.confidence, ...(on ? { 'aria-current': 'true' } : {}),
        title: `${fmtTime(e.t)}・${e.team || '?'} 隊・${api.nameOf(e.player)}・信心${CONF_NAME[e.confidence] || ''}`,
        style: { borderLeft: `4px solid ${TEAM_COLOR[e.team] || 'var(--muted)'}`, borderStyle: low ? 'dashed' : 'solid', opacity: low ? '0.8' : '1' },
        onclick: () => { api.pause(); api.seek(e.t); },
      }, h('b', { text: EVENT_GLYPH[e.type] || '?' }), EVENT_NAME[e.type] || '觸球', sure ? null : h('span', { class: 'matchov-suggest', text: '建議' })));
    });
    if (!list.length) chips.append(h('span', { class: 'fine', text: '這個回合沒有找到觸球。' }));
    host.replaceChildren(draft, head,
      changed ? h('p', { class: 'notice', id: 'vb-axis-changed', style: { margin: '6px 0' } }, '內容已變，請重新確認：確認之後這個回合的事件、觸球者、得分方或開始結束時刻被重新判斷過，已經回到「建議」。') : null,
      chips,
      h('p', { class: 'fine', style: { marginTop: '6px' } }, sure ? '這個回合已經人工確認：事件類型、觸球者、得分方與回合的開始結束時刻會用在總結卡與工作休息（之後有修正讓內容變了，會自動回到未確認）。' : '對照影片檢查事件（類型錯了在下方「事件」表改）、觸球者、得分方以及回合的開始與結束時刻，沒問題之後按「確認這個回合」；只有確認過的回合會放進總結卡。'));
  }

  // ---------- 接發球評分 ----------
  function setMode(m) { st.mode = m; renderRate(); renderCardSec(); }
  function scoreButtons(name, cur, onPick, idp) {
    return h('div', { class: 'seg', role: 'group', 'aria-label': name, style: { flexWrap: 'nowrap' } },
      ...[0, 1, 2, 3].map(s => h('button', { type: 'button', class: `btn small${cur === s ? ' on' : ''}`, 'data-score': String(s), 'aria-pressed': String(cur === s), id: idp ? `${idp}${s}` : null, onclick: () => onPick(s) }, String(s))));
  }
  function renderRate() {
    const host = $('#vb-rate'); if (!host) return;
    const recv = receptions(api.res);
    const modeRow = h('div', { class: 'seg', role: 'group', 'aria-label': '評分模式', id: 'vb-rate-mode' },
      h('button', { type: 'button', class: `btn small${st.mode === 'coach' ? ' on' : ''}`, 'data-mode': 'coach', 'aria-pressed': String(st.mode === 'coach'), onclick: () => setMode('coach') }, '教練評分'),
      h('button', { type: 'button', class: `btn small${st.mode === 'practice' ? ' on' : ''}`, 'data-mode': 'practice', 'aria-pressed': String(st.mode === 'practice'), onclick: () => setMode('practice') }, '練習：先自評再揭曉'));
    const intro = h('p', { class: 'fine' }, '分數是人評的（0＝失誤、3＝最好），程式不自動評分。掛在「接發球」事件上；類型判錯的請先在「事件」表改成接發球。');
    if (!recv.length) { host.replaceChildren(modeRow, intro, h('p', { class: 'fine', text: '這段沒有接發球事件。' })); return; }
    host.replaceChildren(modeRow, intro, st.mode === 'coach' ? coachView(recv) : practiceView(recv));
    scrollCues(host);
  }
  function coachView(recv) {
    const R = ratings();
    const rows = recv.map(e => {
      const k = String(e.key), c = R[k];
      const reason = h('select', { 'aria-label': '原因', 'data-key': k, disabled: c ? null : true },
        h('option', { value: '' }, '（原因）'), ...RECV_REASONS.map(x => h('option', { value: x.id, selected: c?.r === x.id ? true : null }, x.name)));
      reason.addEventListener('change', () => { if (c) api.edit({ type: 'recvRate', key: k, score: c.s, reason: reason.value }); });
      return h('tr', { 'data-key': k },
        h('td', {}, h('button', { type: 'button', class: 'linkish mono', onclick: () => { api.pause(); api.seek(e.t); } }, fmtTime(e.t))),
        h('td', { text: String(e.rally + 1) }), h('td', { class: 'name', text: `${e.team || '?'}・${api.nameOf(e.player)}` }),
        h('td', {}, scoreButtons('教練分數', c?.s, (s) => api.edit({ type: 'recvRate', key: k, score: s, reason: c?.r || '' }))),
        h('td', {}, reason),
        h('td', {}, c ? h('button', { type: 'button', class: 'btn small ghost', 'aria-label': `清除 ${fmtTime(e.t)} 的評分`, onclick: () => api.edit({ type: 'recvRateClear', key: k }) }, '清除') : null));
    });
    const T = ratingRows(api.res, R);
    return h('div', {},
      h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-rate-table' },
        h('thead', {}, h('tr', {}, ...['時間', '回合', '接發者', '分數', '原因', ''].map(t => h('th', { text: t })))), h('tbody', {}, ...rows))),
      avgTable(T, false),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'vb-rate-csv', onclick: () => downloadText(`${api.base()}-reception-ratings.csv`, '﻿' + ratingsCsv(api.res, R, (id) => (id == null ? '' : api.nameOf(id))), 'text/csv') }, '評分 CSV')),
      T.orphan ? h('p', { class: 'fine', text: `有 ${T.orphan} 個評分的事件已經不是接發球（類型改了或刪了），沒有列入平均；改回接發球就會再出現。` }) : null);
  }
  function practiceView(recv) {
    const R = ratings();
    const rows = recv.map(e => {
      const k = String(e.key), mine = st.self[k], shown = st.revealed.has(k);
      // 揭曉前只畫自評的按鈕：教練的分數與原因一個字都不放進 DOM
      const coachCell = shown ? (R[k] ? h('span', { 'data-coach': String(R[k].s) }, h('b', { text: `${R[k].s} 分` }), R[k].r ? `・${REASON_NAME[R[k].r]}` : '', mine != null ? h('span', { class: 'fine', text: `（差 ${Math.abs(mine - R[k].s)}）` }) : null) : h('span', { class: 'fine', text: '教練還沒評這一球' })) : null;
      return h('tr', { 'data-key': k },
        h('td', {}, h('button', { type: 'button', class: 'linkish mono', onclick: () => { api.pause(); api.seek(e.t); } }, fmtTime(e.t))),
        h('td', { class: 'name', text: `${e.team || '?'}・${api.nameOf(e.player)}` }),
        h('td', {}, shown ? h('b', { text: mine != null ? `${mine} 分` : '—' }) : scoreButtons('自己評', mine, (s) => { st.self[k] = s; renderRate(); })),
        h('td', {}, shown ? coachCell : h('button', { type: 'button', class: 'btn small primary', 'data-reveal': k, disabled: mine == null ? true : null, onclick: () => { st.revealed.add(k); renderRate(); } }, '揭曉')));
    });
    const T = ratingRows(api.res, R, { only: st.revealed, self: st.self });
    return h('div', {},
      h('p', { class: 'fine' }, '先看影片自己評一次，按「揭曉」才會看到教練的分數與原因。下面的平均只算已經揭曉的球，一球一球累計。這不是保密機制（切回「教練評分」或下載分析檔都看得到分數）：請教練先評完，再把裝置交給球員。'),
      h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-practice-table' },
        h('thead', {}, h('tr', {}, ...['時間', '接發者', '自己評', '教練'].map(t => h('th', { text: t })))), h('tbody', {}, ...rows))),
      st.revealed.size ? avgTable(T, true) : h('p', { class: 'fine', id: 'vb-practice-empty', text: '還沒有揭曉任何一球。' }),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small ghost', id: 'vb-practice-reset', onclick: () => { st.self = {}; st.revealed = new Set(); renderRate(); } }, '重新開始練習')));
  }
  function avgTable(T, practice) {
    const nm = (r) => (r.player == null ? `${r.team || '?'}・不確定是誰` : `${r.team || '?'}・${api.nameOf(r.player)}`);
    const f = (v) => (v == null ? '—' : fmtNum(v, 2));
    const head = practice ? ['球員', '已揭曉', '自己評平均', '教練平均', '平均差距'] : ['球員', '評了幾球', '平均', '0 分', '1 分', '2 分', '3 分'];
    const line = (r) => (practice ? [nm(r), String(r.selfN), f(r.selfMean), f(r.mean), f(r.diffMean)] : [nm(r), String(r.n), f(r.mean), ...r.counts.map(String)]);
    const rows = T.rows.filter(r => (practice ? r.selfN || r.n : r.n));
    return h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: practice ? 'vb-practice-avg' : 'vb-rate-avg' },
      h('thead', {}, h('tr', {}, ...head.map(t => h('th', { text: t })))),
      h('tbody', {}, ...rows.map(r => h('tr', { 'data-player': String(r.player) }, ...line(r).map(v => h('td', { text: v })))),
        T.total.n || T.total.selfN ? h('tr', { 'data-player': 'all', style: { fontWeight: '700' } }, ...line({ ...T.total, team: '全部', player: 'all' }).map((v, k) => h('td', { text: k === 0 ? '全部' : v }))) : null)));
  }

  // ---------- 外部負荷 ----------
  function loadZones() {
    try { const o = JSON.parse(localStorage.getItem(ZONES_KEY) || 'null'); if (o && Array.isArray(o.zones) && o.zones.length === 3 && o.zones.every(Number.isFinite) && Number.isFinite(o.hsr)) return o; } catch { /* 讀不到 */ }
    return { zones: VB_LOAD.zones.slice(), hsr: VB_LOAD.hsr };
  }
  function loadOf() {
    const key = JSON.stringify([api.opts?.confirmed || [], st.zones]);
    if (st.loadCache && st.loadCache.res === api.res && st.loadCache.key === key) return st.loadCache.L;
    const L = volleyballLoad(api.res, { zones: st.zones.zones, hsr: st.zones.hsr, confirmed: conf() });
    st.loadCache = { res: api.res, key, L };
    return L;
  }
  function renderLoad() {
    const host = $('#vb-load'); if (!host) return;
    const L = loadOf();
    // 真的是 0 的估計值（沒有落在這一區、幾乎沒有移動）不寫「0 ± 0（估計）」：± 0 讀起來像很確定
    const zero = (e, unit, txt) => (e?.show && e.level === 'estimate' && e.value === 0 ? h('span', { class: 'est est-zero', 'data-zero': '1' }, `0${unit ? ` ${unit}` : ''}`, h('span', { class: 'fine', text: `（${txt}）` })) : null);
    const el = (e, unit, digits = 0, name = '', errDigits = digits, zeroTxt = '幾乎沒有移動') => zero(e, unit, zeroTxt) || estEl(e, { unit, digits, errDigits, name }) || h('span', { class: 'fine', text: '—' });
    // 高速移動次數的閘門是隱藏時（第 1 輪審查第 5 項），整欄不出現
    const withHsr = L.players.some(p => p.hsr.level !== 'hidden');
    const rows = L.players.map(p => {
      const tr = (api.res.tracks || []).find(t => t.id === p.id);
      return h('tr', { 'data-id': String(p.id), 'data-side': p.side, 'data-low': String(p.low), 'data-total': String(p.inTotal), class: p.low ? 'low' : '' },
        h('td', { class: 'name' }, h('i', { class: 'sw', style: { background: TEAM_COLOR[p.team] } }), h('span', { text: tr ? playerLabel(tr) : `#${p.id}` })),
        h('td', { text: SIDE_NAME[p.side] }),
        h('td', { 'data-k': 'dist' }, el(p.dist, 'm', 0, '移動距離', 1)),
        withHsr ? h('td', { 'data-k': 'hsr' }, p.hsr.level === 'hidden' ? h('span', { class: 'fine', text: p.side === 'far' ? '不顯示（遠端）' : '不顯示（信心低）' }) : el(p.hsr, '次', 0, '高速移動', 1)) : null,
        h('td', { 'data-k': 'conf' }, p.low ? h('span', { class: 'conf conf-low', title: p.lowWhy.join('；'), text: '信心低' }) : h('span', { class: 'conf conf-medium', text: '一般' })),
        h('td', { 'data-k': 'why', class: 'reason', text: p.lowWhy.join('；') || '—' }));
    });
    const teamRow = (team) => { const T = L.teams[team]; return h('tr', { 'data-team': team, style: { fontWeight: '700' } }, h('td', { class: 'name', text: `${team} 隊加總` }), h('td', { text: `${T.n} 人` }), h('td', { 'data-k': 'dist' }, el(T.dist, 'm', 0, `${team} 隊移動距離`, 1)), withHsr ? h('td', { text: '' }) : null, h('td', { text: T.excluded ? `未列入 ${T.excluded} 人` : '' }), h('td', { text: '' })); };
    const W = L.workRest;
    const tile = (k, e, unit, d, sub) => h('div', { class: 'tile', 'data-k': k }, h('div', { class: 'k', text: sub }), h('div', { class: e?.show ? 'v' : 'n' }, el(e, unit, d, sub)));
    const zoneHead = ['球員', ...L.players[0]?.zones.map(z => `${fmtNum(z.from, 1)}${Number.isFinite(z.to) ? `–${fmtNum(z.to, 1)}` : ' 以上'} m/s`) || []];
    const zoneRows = L.players.filter(p => p.dist.show).map(p => { const tr = (api.res.tracks || []).find(t => t.id === p.id); return h('tr', {}, h('td', { class: 'name', text: tr ? playerLabel(tr) : `#${p.id}` }), ...p.zones.map(z => h('td', {}, el(z.time, '秒', 1, '區間時間', 1, '沒有落在這一區'), ' ', z.time.value === 0 ? null : el(z.distance, 'm', 0, '區間距離')))); });
    const inp = (k, v, lbl) => h('label', { class: 'field' }, h('span', { text: lbl }), h('input', { type: 'number', step: '0.1', min: '0.2', max: '10', value: String(v), 'data-k': k, inputmode: 'decimal' }));
    const form = h('form', { class: 'fields', id: 'vb-load-zones' }, inp('z0', st.zones.zones[0], '第 1 區上限'), inp('z1', st.zones.zones[1], '第 2 區上限'), inp('z2', st.zones.zones[2], '第 3 區上限'), VB_GATES.hsr === 'hidden' ? null : inp('hsr', st.zones.hsr, '高速門檻'),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn small' }, '套用'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { st.zones = { zones: VB_LOAD.zones.slice(), hsr: VB_LOAD.hsr }; try { localStorage.removeItem(ZONES_KEY); } catch { /* 不能存 */ } renderLoad(); } }, '回到預設')));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = (k) => parseFloat(form.querySelector(`[data-k="${k}"]`).value);
      const z = [v('z0'), v('z1'), v('z2')], hs = form.querySelector('[data-k="hsr"]') ? v('hsr') : st.zones.hsr;
      if (!z.every(x => x > 0) || !(z[0] < z[1] && z[1] < z[2]) || !(hs > 0)) { $('#vb-load-zmsg').textContent = '門檻要是正數，而且由小到大。'; return; }
      st.zones = { zones: z, hsr: hs };
      try { localStorage.setItem(ZONES_KEY, JSON.stringify(st.zones)); } catch { /* 不能存 */ }
      renderLoad();
    });
    host.replaceChildren(
      h('p', { class: 'fine' }, '這些都是由單一鏡頭的地面追蹤算的估計值；追蹤與回合是自動結果（草稿），沒有和穿戴式裝置或其他設備比對過。「估計」旁的 ± 是 1 個標準差，點「公式」看算法與輸入。'),
      h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-load-table' },
        h('thead', {}, h('tr', {}, ...['球員', '位置', '移動距離', ...(withHsr ? [`高速移動（≥ ${fmtNum(L.opts.hsr, 1)} m/s）`] : []), '信心', '原因'].map(t => h('th', { text: t })))),
        h('tbody', {}, ...rows, teamRow('A'), teamRow('B')))),
      h('p', { class: 'fine' }, '遠端（離鏡頭遠的半場）、位置雜訊大或雜訊在相鄰格之間相關的球員：位置誤差可到 1 m 以上、站著也會累積距離，所以標信心低、不列入全隊加總。距離只給整段片段（每回合的距離只有幾公尺、± 太大，這一版不給）。'),
      h('h3', { text: '回合工作與休息' }),
      h('div', { class: 'tiles', id: 'vb-load-wr' },
        tile('work', W.work, '秒', 1, '回合時間合計'), tile('rest', W.rest, '秒', 1, '回合間休息合計'), tile('ratio', W.ratio, '', 2, '工作：休息（比值）'),
        tile('eff', W.effectiveShare, '', 2, '有效比賽時間比例'), tile('dens', W.density, '回合／分', 1, '回合密度')),
      h('p', { class: 'fine', id: 'vb-load-wr-note' }, `${W.n} 個回合有完整的開始與結束時間${W.untimed ? `，${W.untimed} 個沒有（片段開始時已在進行或結束時還在進行，不當成 0 秒）` : ''}；${W.level === 'measure' ? '回合邊界都已人工確認（量測）。' : `已確認 ${W.confirmed}／${W.total} 個回合，沒確認的邊界每個 ±0.5 秒（估計）。`}`),
      h('details', { class: 'vb-hist' }, h('summary', { text: '速度區間（暫定門檻，可改）' }),
        h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-load-zones-table' }, h('thead', {}, h('tr', {}, ...zoneHead.map(t => h('th', { text: t })))), h('tbody', {}, ...zoneRows))),
        h('p', { class: 'fine', text: '排球沒有速度區間的共識切法，預設 1.0、2.5、4.0 m/s 是暫定值；運科團隊有慣用的切法時在這裡改（只存在這台裝置）。' }),
        form, h('p', { class: 'fine', id: 'vb-load-zmsg', role: 'status' })),
      h('p', { class: 'fine' }, '高速移動次數、加減速次數與跳躍次數還沒有通過驗證，這一版不顯示。'));
    scrollCues(host);
  }

  // ---------- 總結卡與匯出影片 ----------
  function renderCardSec() {
    const host = $('#vb-card'); if (!host) return;
    const S = summarySpec(api.res, { confirmed: conf(), label, colors: TEAM_COLOR, ratings: ratings(), showRatings: st.mode !== 'practice', source: api.session.simulated ? '' : api.session.source, simulated: !!api.session.simulated });
    const msg = h('p', { class: 'fine', role: 'status', id: 'vb-card-msg', hidden: true });
    const out = h('div', { id: 'vb-card-out' });
    const make = async () => {
      msg.hidden = true; out.replaceChildren();
      const S2 = summarySpec(api.res, { confirmed: conf(), label, colors: TEAM_COLOR, ratings: ratings(), showRatings: st.mode !== 'practice', source: api.session.simulated ? '' : api.session.source, simulated: !!api.session.simulated });
      if (!S2.ok) { msg.textContent = S2.reason; msg.hidden = false; return; }
      const canvas = renderCard(S2.spec);
      const blob = await cardBlob(canvas);
      if (st.card?.url) URL.revokeObjectURL(st.card.url);
      const url = URL.createObjectURL(blob), filename = `${api.base()}-summary.png`;
      st.card = { url, filename, width: canvas.width, height: canvas.height, size: blob.size, rallies: S2.rallies.length };
      out.append(h('img', { src: url, alt: '總結卡預覽', id: 'vb-card-img', width: String(canvas.width), height: String(canvas.height), style: { width: '100%', maxWidth: '420px', height: 'auto', borderRadius: '12px', display: 'block', marginTop: '8px' } }),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'vb-card-download', onclick: async () => { const r = await saveBlob(api.getDownloads, filename, blob); msg.textContent = r === 'saved' ? `已存成 ${filename}` : r === 'declined' ? '沒有存檔。' : `已下載 ${filename}（1080×1350）`; msg.hidden = false; } }, '下載 PNG')));
    };
    const sup = exportSupport();
    const vidReason = !api.session.videoUrl ? '這段分析沒有影片（示範或載入的分析檔），不能匯出標註影片。' : !sup.ok ? sup.reason : '';
    host.replaceChildren(
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn', id: 'vb-card-make', disabled: S.ok ? null : true, onclick: () => make().catch((e) => { console.error(e); msg.textContent = '總結卡產生失敗。'; msg.hidden = false; }) }, '產生總結卡'),
        h('button', { type: 'button', class: 'btn', id: 'vb-xp-start', disabled: vidReason ? true : null, onclick: () => exportVideo(host) }, '匯出標註影片')),
      h('p', { class: 'fine', id: 'vb-card-reason' }, S.ok ? `卡上只放人工確認過的 ${S.rallies.length} 個回合；位置與球速等估計值不放在卡上。${st.mode === 'practice' ? '練習模式中，卡上不放教練的接發評分。' : ''}` : S.reason),
      vidReason ? h('p', { class: 'fine', id: 'vb-xp-reason', text: vidReason }) : h('p', { class: 'fine', text: '標註影片把事件標籤、比分、角落的草稿說明和球員位置疊在影片上，錄成影片檔（錄製時影片會即時播放一次）。' }),
      h('div', { id: 'vb-xp-box' }), msg, out);
  }
  async function exportVideo(host) {
    const box = host.querySelector('#vb-xp-box');
    const sup = exportSupport(); if (!sup.ok || !api.session.videoUrl) return;
    const raw = api.session.raw, W = Math.min(1280, raw.width), H = Math.round(raw.height * W / raw.width);
    const canvas = h('canvas', { width: W, height: H, style: { width: '100%', maxWidth: '480px', display: 'block' }, 'aria-label': '錄製中的畫面' });
    const vbLayer = h('canvas', { width: raw.width, height: raw.height });
    const video = h('video', { playsinline: true, preload: 'auto', 'aria-hidden': 'true', style: { display: 'none' } });
    video.muted = true; video.playsInline = true; video.src = api.session.videoUrl;
    const g = canvas.getContext('2d'), vg = vbLayer.getContext('2d');
    const data = matchData(), R = api.replay;
    const draw = (t) => {
      g.drawImage(video, 0, 0, W, H);
      drawVbOverlay(vg, api.prepared(), R, { t, selected: null, tool: null, fps: raw.fps || 30, pxPerCss: 1 });
      g.drawImage(vbLayer, 0, 0, W, H);
      drawMatchOverlay(g, data, t, { x: 0, y: 0, w: W, h: H }, { markers: false });
    };
    const prog = h('p', { class: 'fine', role: 'status', id: 'vb-xp-status', text: '準備錄製…' });
    const ac = new AbortController();
    st.rec = ac;
    const cancel = h('button', { type: 'button', class: 'btn small', id: 'vb-xp-cancel', onclick: () => ac.abort() }, '取消');
    box.replaceChildren(canvas, prog, cancel, video);
    api.pause();
    try {
      const r = await recordRange({ video, canvas, draw, t0: R.t0, t1: R.t1, mime: sup.mime, audioContext: null, signal: ac.signal, onProgress: (f) => { prog.textContent = `錄製中… ${Math.round(f * 100)}%`; } });
      const filename = `${api.base()}-annotated.${sup.ext}`;
      const res = await saveBlob(api.getDownloads, filename, r.blob);
      prog.textContent = res === 'declined' ? '沒有存檔。' : `已${res === 'saved' ? '存成' : '下載'} ${filename}`;
    } catch (e) {
      prog.textContent = e?.name === 'AbortError' ? '已取消。' : `錄製失敗：${e?.message || e}`;
    } finally { cancel.remove(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ } st.rec = null; }
  }

  return { open, close, afterCompute, onFrame, get state() { return st; }, matchData };
}
