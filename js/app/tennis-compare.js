// 網球「前後對照」的介面（規格 4.2、4.3、4.4、4.5、9.1、9.2）：
// 結果頁上方的「練習重點」列、「再拍一段來比較」、#view-tn-compare 畫面（結論卡、左右兩格、逐格同步、選拍、3D、疊上矯正版）、
// 存成對照組、動作片段與保留影片（IndexedDB）、重新選原本的影片。
// 影片只在這台裝置上播放；保留影片要使用者明確勾選才存。使用者打的字一律當成文字節點。
import {
  checkCompat, verdict, verdictLabel, representative, usableStrokes, gapOf, VERDICT_NOTE, ANCHORS, ANCHOR_NAME,
  motionFromRes, motionFromClip, makeClip, validateClip, clipKeys, anchorFrame, syncRange, fitWeak, project, correctedMotion, viewerRes,
} from '../sports/tennis/compare.js';
import { sessionFromResult, isBad, FOCUS_METRICS, atMs } from '../sports/tennis/history.js';
import { METRIC, fmtValue, fmtNum, applies, refLines, goalText, issueText, GOAL_VS_ISSUE } from '../sports/tennis/metrics.js';
import { TYPE_NAME } from '../sports/tennis/strokes.js';
import { SPACING_MODE } from '../sports/tennis/spacing.js';
import { sides } from '../sports/tennis/series.js';
import { PHASES, phaseAt } from '../sports/tennis/session.js';
import { MEDIA_LIMITS } from './tennis-storage.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]); }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const svgEl = (tag, attrs = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
const VIEW_FOR = { turn: 'top', knee: 'side', lean: 'side', finish: 'front', offImpact: 'front', offPrep: 'front' };
const COL = { you: '#FF7A59', fix: '#5FE3F0', mark: '#FFC857', text: '#EAF2F7', wash: 'rgba(5,9,13,0.28)', grid: '#16293A', bg: '#05090D' };
const PLAY_RATE = 7.5;   // 同步播放：每秒 7.5 格（0.25 倍速）
const z2 = (n) => String(n).padStart(2, '0');
const shortDate = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '—' : `${d.getMonth() + 1}/${d.getDate()} ${z2(d.getHours())}:${z2(d.getMinutes())}`; };
const mb = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const focusName = (metric, type) => `${METRIC[metric]?.name || metric}（${TYPE_NAME[type] || type}）`;
/**
 * 圖例（結論卡的橫條圖、時間線共用）：目標＝實線、問題門檻＝虛線、建議範圍＝淡色帶；bars：加上橫條的三種顏色。
 * 顏色的規則只看數值和這兩條線的關係，跟「之前／之後」無關。
 */
export function refLegend(key, { bars = false } = {}) {
  const L = refLines(key), it = issueText(key);
  const item = (cls, text) => h('span', {}, h('i', { class: cls, 'aria-hidden': 'true' }), text);
  return h('p', { class: 'tn-legend' },
    bars ? item('sw ok', '達標') : null,
    bars && (L.goal.length || L.band) ? item('sw short', '未達標') : null,
    bars && it ? item('sw bad', '超過問題門檻') : null,
    L.goal.length ? item('ln ln-goal', `目標 ${goalText(key)}`) : null,
    L.band ? item('sw band', `建議範圍 ${goalText(key)}`) : null,
    it ? item('ln ln-issue', `問題門檻 ${it}`) : null);
}
/** 這一拍的數值落在哪一級（橫條的顏色）：'bad' 超過問題門檻、'short' 未達標、'ok' 達標。 */
export const tierOf = (key, v, stroke) => (isBad(key, v, stroke) ? 'bad' : gapOf(key, v) > 0 ? 'short' : 'ok');
const TIER_COL = { ok: '#7BE0A8', short: '#FFC857', bad: '#FF4D6D' };
const TIER_NAME = { ok: '達標', short: '未達標', bad: '超過問題門檻' };
/** 可以當練習重點的指標：揮拍空間要等分類模式上線（規格 4.2.5）。 */
const focusable = (k) => FOCUS_METRICS.includes(k) && (k !== 'space' || SPACING_MODE === 'classify') && !METRIC[k]?.refOnly;
const VIDEO_MSG = {
  unavailable: '這個瀏覽器不能把影片存在裝置上（IndexedDB 不能用），影片沒有存。',
  quota: '裝置的儲存空間不足，影片沒有存。',
  space: '裝置的剩餘空間不夠（要有影片大小的 1.5 倍），影片沒有存。',
  count: `保留的影片最多 ${MEDIA_LIMITS.videos} 支。請先到「我的進度」刪掉一支（不屬於任何紀錄的影片也算在內，在「資料管理」可以刪）。`,
  blocked: '動作片段與影片的資料庫被另一個開著這個網站的分頁佔用，影片沒有存。請關掉其他分頁後再試一次。',
  size: '影片超過 200 MB，沒有存。',
  long: '影片超過 90 秒，沒有存。',
  error: '影片沒有存起來。',
};
const CLIP_FAIL = '這台裝置不能存動作片段（瀏覽器的 IndexedDB 不能用或空間不足）。紀錄的數字照常保存，但之後再回來對照時只有數字，沒有骨架。';

/** 影片檔前 64 KB 的 SHA-256（前 16 個十六進位字），用來確認重新選的是不是同一支影片。算不出來回傳 null。 */
export async function headHash(file) {
  try {
    const buf = await file.slice(0, 65536).arrayBuffer();
    const d = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(d)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
function loadMeta(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    const done = (ok) => { v.onloadedmetadata = null; v.onerror = null; resolve(ok ? v : null); };
    v.onloadedmetadata = () => done(true);
    v.onerror = () => done(false);
    setTimeout(() => done(v.readyState >= 1), 15000);
    v.src = url;
  });
}
/**
 * 重新選的影片是不是原本那支：大小相同、長度差 ≤ 0.1 秒、開頭 64 KB 的雜湊相同（原本有記的話）；檔名不同只提醒。
 * source：紀錄的 source。回傳 { same, why: [不符的地方], nameNote, duration, undecodable }。
 */
export async function checkSameVideo(source, file) {
  const src = source || {}, why = [];
  if (src.size == null || file.size !== src.size) why.push(src.size == null ? '原本的紀錄沒有檔案大小' : `大小 ${mb(file.size)}，原本是 ${mb(src.size)}`);
  const url = URL.createObjectURL(file);
  const v = await loadMeta(url);
  URL.revokeObjectURL(url);
  if (!v) return { same: false, why: ['這支影片無法解碼'], undecodable: true };
  const d = v.duration; try { v.removeAttribute('src'); v.load(); } catch { /* 忽略 */ }
  if (src.duration == null || !Number.isFinite(d) || Math.abs(d - src.duration) > 0.1) why.push(src.duration == null ? '原本的紀錄沒有影片長度' : `長度 ${Number.isFinite(d) ? d.toFixed(1) : '—'} 秒，原本是 ${src.duration.toFixed(1)} 秒`);
  if (src.head && !why.length) { const hh = await headHash(file); if (hh && hh !== src.head) why.push('檔案開頭的內容不同'); }
  const nameNote = !why.length && src.name && file.name !== src.name ? `檔名和原本的不同（原本是「${src.name}」）。大小與長度相同，應該是同一支。` : null;
  return { same: !why.length, why, nameNote, duration: d };
}
let webglOk = null;
function hasWebGL() {
  if (webglOk != null) return webglOk;
  try { const c = document.createElement('canvas'); const g = c.getContext('webgl2') || c.getContext('webgl'); webglOk = !!g; g?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { webglOk = false; }
  return webglOk;
}

let inst = null;
/** 整個頁面共用一個。ctx：{ show, progress, main: { startCompareFile(file), releaseViewer(), showResult(), hasResult() } } */
export function getTennisCompare(ctx) { if (!inst) inst = createTennisCompare(ctx || {}); else if (ctx) { for (const k in ctx) if (ctx[k]) inst.ctx[k] = ctx[k]; } return inst; }

function createTennisCompare(ctx0) {
  const ctx = { ...ctx0 };
  const progress = () => ctx.progress;
  const store = () => ctx.progress.store;
  const media = () => ctx.progress.media;
  const ui = { armed: null, prev: null, msg: null, focusEdit: false, otherEdit: false, again: false, note: null };
  const demoMem = new Map();     // 示範資料：同一次開啟期間的合成分析結果（sessionId → res）
  let cs = null;                 // 對照畫面的狀態

  // ---------- 記憶體裡的分析結果（規格 9.1：同一次開啟期間） ----------
  function memFor(id) {
    if (!id) return null;
    const cur = progress().ui.cur, saved = progress().ui.saved;
    if (cur && saved && saved.id === id) return { res: cur.res, file: cur.info.file || null };
    if (ui.prev && ui.prev.sessionId === id) return { res: ui.prev.res, file: ui.prev.info.file || null };
    if (demoMem.has(id)) return { res: demoMem.get(id), file: null };
    return null;
  }
  /** 目前結果頁的紀錄（存過就讀存檔；沒存過就用分析結果臨時做一筆，不寫入）。 */
  function currentSession() {
    const p = progress(), cur = p.ui.cur;
    if (!cur || cur.info.demo) return null;
    if (p.ui.saved) { const r = store().getSession(p.ui.saved.id); if (r.ok) return r.session; }
    const pid = store().index.activeProfile || 'tmp0';
    return sessionFromResult(cur.res, { id: 'tmp' + Date.now().toString(36), profileId: pid, at: new Date().toISOString(), label: cur.info.fileName || '這次', source: cur.info.source || { name: cur.info.fileName }, edits: cur.info.edits });
  }
  const isTemp = (s) => !s || String(s.id).startsWith('tmp');

  // ---------- 動作片段與保留影片 ----------
  function keepIds() {
    const idx = store().index;
    return [...idx.profiles.map(p => p.focus?.baseline).filter(Boolean), ...idx.pairs.slice(-MEDIA_LIMITS.keepPairs).flatMap(p => [p.a, p.b])];
  }
  /** 為一筆紀錄存動作片段（基準或對照組裡的紀錄才存，規格 5.4）。回傳 { ok }。 */
  async function saveClip(session, res, type, metric, must = []) {
    if (!session || isTemp(session) || !res || store().readonly) return { ok: false };
    const keys = clipKeys(session, type, metric, must);
    if (!keys.length) return { ok: false };
    let W = session.source?.width, H = session.source?.height;
    if (!(W > 0) || !(H > 0)) { W = 0; H = 0; for (const s of res.strokes) for (const p of [res.S.img[s.c]]) for (const q of p) { W = Math.max(W, q[0]); H = Math.max(H, q[1]); } W = Math.ceil(W * 1.1) || 720; H = Math.ceil(H * 1.1) || 1280; }
    const r = await media().putClip(makeClip(session.id, res, keys, { width: W, height: H }), keepIds());
    if (!r.ok) { ui.note = CLIP_FAIL; return r; }
    if (!store().index.sessions.find(s => s.id === session.id)?.hasClip) store().setFlags(session.id, { hasClip: true });
    for (const id of r.removed || []) store().setFlags(id, { hasClip: false });
    return r;
  }
  /** 保留影片（使用者勾選）。回傳 { ok, reason, message }。 */
  async function keepVideo(sessionId, file, duration) {
    const r = await media().putVideo(sessionId, file, { duration });
    if (!r.ok) return { ...r, message: VIDEO_MSG[r.reason] || VIDEO_MSG.error };
    store().setFlags(sessionId, { hasVideo: true });
    return { ok: true };
  }
  async function dropVideo(sessionId) {
    const r = await media().deleteVideo(sessionId);
    if (r.ok) store().setFlags(sessionId, { hasVideo: false });
    return r;
  }

  // ---------- 結果頁：練習重點列 ----------
  /** 分析完成時由 tennis-main 呼叫（在 progress.onResult 之後）。info：{ demo, compare } */
  function onResult(res, info = {}) {
    ui.msg = null; ui.focusEdit = false; ui.otherEdit = false; ui.again = false;
    if (!info.demo) demoMem.clear();
    if (info.compare && ui.armed) {
      const arm = ui.armed; ui.armed = null;
      ui.prev = arm;     // 只保留一段：上一段的分析結果、影片檔的參照、紀錄 id
      const A = store().getSession(arm.sessionId);
      const B = currentSession();
      if (!A.ok || !B) { ui.msg = '找不到上一段的紀錄，沒辦法比較。'; renderFocus(); return; }
      const c = checkCompat(A.session, B, { metric: arm.metric, type: arm.type });
      if (!c.ok) { ui.msg = c.message; renderFocus(); return; }
      renderFocus();
      open({ a: A.session, b: B, metric: arm.metric, type: arm.type, mem: { [A.session.id]: { res: arm.res, file: arm.info.file || null }, [B.id]: { res, file: progress().ui.cur?.info.file || null } }, autoPair: true });
      return;
    }
    ui.armed = null;
    renderFocus();
  }
  /** 「再拍一段」以外的新分析：取消等待中的比較。 */
  function disarm() { ui.armed = null; }
  const armedHand = () => ui.armed?.res?.hand || '';
  function focusOptions(res) {
    const out = [];
    for (const k of FOCUS_METRICS) {
      if (!focusable(k)) continue;
      const types = {};
      for (const s of res.strokes) if (applies(k, s.type) && s.metrics[k] != null && !s.partial) types[s.type] = (types[s.type] || 0) + 1;
      for (const t of Object.keys(types)) out.push({ metric: k, type: t, n: types[t] });
    }
    return out;
  }
  function defaultFocus(res, opts) {
    for (const i of res.diag.main.concat(res.diag.minor)) {
      const k = i.metric || i.key; const tc = {};
      for (const si of i.strokes) { const t = res.strokes[si]?.type; if (t) tc[t] = (tc[t] || 0) + 1; }
      const t = Object.keys(tc).sort((a, b) => tc[b] - tc[a])[0];
      const o = opts.find(x => x.metric === k && x.type === t); if (o) return o;
    }
    return opts[0] || null;
  }
  function statsText(session, metric, type) {
    const ss = usableStrokes(session, type, metric);
    if (!ss.length) return `這次量不到${METRIC[metric].name}。`;
    const v = ss.map(s => s.m[metric]).sort((a, b) => a - b), md = v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    const bad = v.filter(x => gapOf(metric, x) > 0).length;
    return { md, n: v.length, bad };
  }
  /** 設定練習重點（目前的結果當基準）。沒存過就先存。 */
  async function setFocusHere(metric, type) {
    const p = progress();
    if (!p.ui.cur || p.ui.cur.info.demo || store().readonly) return;
    if (!p.ui.saved) { const r = p.saveNow(); if (!r?.ok) { renderFocus(); return; } }
    const sid = p.ui.saved.id, s = store().getSession(sid);
    if (!s.ok) return;
    const r = store().setFocus(s.session.profileId, { metric, type, baseline: sid });
    if (!r.ok) { ui.msg = r.reason === 'quota' ? '儲存空間不足，練習重點沒有存起來。' : '練習重點沒有存起來。'; renderFocus(); return; }
    ui.focusEdit = false; ui.msg = null;
    renderFocus();
    await saveClip(s.session, p.ui.cur.res, type, metric);
    renderFocus();
  }
  function renderFocus() {
    const bar = $('#tn-focus'); if (!bar) return;
    bar.textContent = '';
    const p = progress(), cur = p?.ui.cur;
    if (!cur || cur.info.demo || store().readonly) { bar.hidden = true; return; }
    bar.hidden = false;
    const savedId = p.ui.saved?.id || null;
    const sess = savedId ? store().getSession(savedId).session : null;
    const prof = sess ? store().index.profiles.find(x => x.id === sess.profileId) : store().activeProfile();
    const focus = prof?.focus || null;
    const box = h('div', { class: 'tn-focus-box' });
    if (ui.msg) box.append(h('div', { class: 'notice bad', role: 'alert', id: 'tn-compare-msg' }, h('b', { text: '沒辦法比較' }), ui.msg));
    if (ui.note) { box.append(h('div', { class: 'notice' }, ui.note)); ui.note = null; }
    const opts = focusOptions(cur.res);
    const picker = (label, onOk) => {
      const def = focus && opts.find(o => o.metric === focus.metric && o.type === focus.type) || defaultFocus(cur.res, opts);
      const sel = h('select', { id: 'tn-focus-select', 'aria-label': '練習重點' }, ...opts.map((o, i) => h('option', { value: String(i), selected: o === def }, focusName(o.metric, o.type))));
      return h('div', { class: 'tn-save-row' }, h('label', { class: 'field inline' }, h('span', { text: '練習重點' }), sel),
        h('button', { type: 'button', class: 'btn small primary', id: 'tn-focus-set', onclick: () => { const o = opts[+sel.value]; if (o) onOk(o); } }, label));
    };
    if (!focus || ui.focusEdit) {
      if (!opts.length) { bar.hidden = !ui.msg; if (ui.msg) bar.append(box); return; }
      box.append(h('p', { text: focus ? '換一個練習重點：舊的重點會記在進度裡，基準改成這次。' : '選一個練習重點，下次拍完可以直接比較。' }), picker('設為練習重點', (o) => setFocusHere(o.metric, o.type)));
      if (ui.focusEdit) box.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.focusEdit = false; renderFocus(); } }, '取消')));
    } else {
      const fname = focusName(focus.metric, focus.type);
      const base = focus.baseline ? store().getSession(focus.baseline) : null;
      if (focus.baseline && focus.baseline === savedId) {
        const st = statsText(sess, focus.metric, focus.type);
        box.append(h('p', { id: 'tn-focus-text' }, '練習重點：', h('b', { text: fname }), '。', typeof st === 'string' ? st : `這次是基準：中位數 ${fmtValue(focus.metric, st.md)}（目標 ${goalText(focus.metric)}），${st.n} 拍裡 ${st.bad} 拍未達標。`));
        box.append(h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn small primary', id: 'tn-again-btn', onclick: () => { ui.again = !ui.again; arm(sess, focus); renderFocus(); } }, '再拍一段來比較'),
          h('button', { type: 'button', class: 'btn small ghost', id: 'tn-focus-change', onclick: () => { ui.focusEdit = true; renderFocus(); } }, '改重點')));
        if (ui.again) box.append(againPanel(sess));
      } else if (base?.ok) {
        const B = sess || currentSession();
        const vA = statsText(base.session, focus.metric, focus.type), vB = B ? statsText(B, focus.metric, focus.type) : '';
        const nums = typeof vA !== 'string' && typeof vB !== 'string' ? `${fmtValue(focus.metric, vA.md)} → 這次 ${fmtValue(focus.metric, vB.md)}` : typeof vB === 'string' ? vB : '';
        box.append(h('p', { id: 'tn-focus-text' }, '練習重點：', h('b', { text: fname }), `。基準 ${shortDate(base.session.at).split(' ')[0]}：`, nums, '。'));
        const acts = h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn small primary', id: 'tn-compare-open', onclick: () => compareWith(base.session, focus.metric, focus.type) }, '看前後對照'),
          h('button', { type: 'button', class: 'btn small', id: 'tn-compare-other', onclick: () => { ui.otherEdit = !ui.otherEdit; renderFocus(); } }, '改成和別筆比較'),
          h('button', { type: 'button', class: 'btn small ghost', id: 'tn-focus-change', onclick: () => { ui.focusEdit = true; renderFocus(); } }, '改重點'));
        box.append(acts);
        if (ui.otherEdit) box.append(otherPicker(B, focus));
      } else {
        box.append(h('p', { id: 'tn-focus-text' }, '練習重點：', h('b', { text: fname }), '。還沒有基準（原本的基準被刪掉了）。'));
        box.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', id: 'tn-focus-base', onclick: () => setFocusHere(focus.metric, focus.type) }, '把這次當基準'),
          h('button', { type: 'button', class: 'btn small ghost', id: 'tn-focus-change', onclick: () => { ui.focusEdit = true; renderFocus(); } }, '改重點')));
      }
    }
    bar.append(box);
  }
  function otherPicker(B, focus) {
    const pid = B?.profileId;
    const list = pid ? store().sessionsOf(pid).filter(s => s.id !== B.id && !store().isBad(s.id)) : [];
    if (!list.length) return h('p', { class: 'help', text: '這位球員沒有其他紀錄可以比較。' });
    const sel = h('select', { id: 'tn-other-select', 'aria-label': '要比較的紀錄' }, ...list.map(s => h('option', { value: s.id }, `${shortDate(s.at)}・${s.label}`)));
    return h('div', { class: 'tn-save-row' }, h('label', { class: 'field inline' }, h('span', { text: '和這筆比較' }), sel),
      h('button', { type: 'button', class: 'btn small primary', id: 'tn-other-go', onclick: () => { const r = store().getSession(sel.value); if (r.ok) compareWith(r.session, focus.metric, focus.type); } }, '比較'));
  }
  /** 結果頁的這一筆和另一筆比較（相容檢查不過就留在結果頁說明）。 */
  function compareWith(other, metric, type) {
    const B = currentSession();
    if (!B) return;
    const [a, b] = atMs(other.at) <= atMs(B.at) ? [other, B] : [B, other];
    const c = checkCompat(a, b, { metric, type });
    if (!c.ok) { ui.msg = c.message; renderFocus(); $('#tn-focus')?.scrollIntoView({ block: 'nearest' }); return; }
    const mem = {}; mem[B.id] = { res: progress().ui.cur.res, file: progress().ui.cur.info.file || null };
    open({ a, b, metric, type, mem });
  }
  function arm(sess, focus) {
    const cur = progress().ui.cur;
    ui.armed = ui.again ? { res: cur.res, info: cur.info, sessionId: sess.id, metric: focus.metric, type: focus.type } : null;
  }
  function againPanel(sess) {
    const cur = progress().ui.cur, file = cur.info.file || null;
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    const keep = file && !store().index.sessions.find(s => s.id === sess.id)?.hasVideo ? h('input', { type: 'checkbox', id: 'tn-again-keep' }) : null;
    const input = h('input', { type: 'file', id: 'tn-again-file', accept: 'video/*', class: 'visually-hidden', onchange: async (e) => {
      const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
      if (keep?.checked) { const r = await keepVideo(sess.id, file, sess.source?.duration); if (!r.ok) { err.textContent = r.message; err.hidden = false; } }
      arm(sess, store().activeProfile()?.focus || { metric: ui.armed?.metric, type: ui.armed?.type });
      ctx.main?.startCompareFile?.(f);
    } });
    return h('div', { class: 'tn-again', id: 'tn-again' },
      h('p', { text: '請從和上次一樣的位置拍：鏡頭高度、距離、方向都盡量相同，同一種拍型連續打 3 球以上。' }),
      keep ? h('label', { class: 'check tn-keep' }, keep, ` 把這支影片（${cur.info.fileName || '這次的影片'}，${mb(file.size)}）留在這台裝置上，下次可以直接對照。只存在這台裝置的瀏覽器裡，清除瀏覽器資料就會消失。`) : null,
      h('div', { class: 'actions' }, h('label', { class: 'btn small primary', for: 'tn-again-file' }, '選影片'), input,
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => { ui.again = false; ui.armed = null; renderFocus(); } }, '取消')), err);
  }

  // ---------- 對照畫面 ----------
  /**
   * 開對照畫面。o：{ a, b（存檔格式的紀錄，a＝之前）, metric, type, mem?: { [id]: { res, file } }, pair?（已存的對照組）, autoPair }
   */
  async function open(o) {
    leave();
    ctx.main?.releaseViewer?.();     // 先釋放結果頁的 3D 視窗（同時最多兩個 WebGL）
    const pair = o.pair || store().index.pairs.find(p => p.a === o.a.id && p.b === o.b.id && p.metric === o.metric && p.type === o.type) || null;
    cs = { metric: o.metric, type: o.type, anchor: pair?.anchor && ANCHOR_NAME[pair.anchor] ? pair.anchor : 'metric', k: 0, mode: 'video', overlay: false, playing: false, raf: 0, last: 0, pairId: pair?.id || null, panes: [], token: {}, orbitLock: false };
    cs.compat = checkCompat(o.a, o.b, { metric: o.metric, type: o.type });
    cs.verdict = verdict(o.a, o.b, { metric: o.metric, type: o.type });
    const token = cs.token;
    cs.panes = [makePane('A', o.a, pair?.strokeA), makePane('B', o.b, pair?.strokeB)];
    ctx.show?.('tncompare');
    renderShell();
    await Promise.all(cs.panes.map(p => resolveSource(p, o.mem?.[p.session.id])));
    if (cs?.token !== token) return;
    for (const p of cs.panes) setStroke(p, p.wantKey, true);
    renderPanes(); renderControls(); update();
    if (o.autoPair && store().index.autoSave && !isTemp(o.a) && !isTemp(o.b)) await savePair(true);
    else if (pair && (pair.verdict !== cs.verdict.code || !!pair.maybe !== !!cs.verdict.maybe || pair.stale)) await savePair(false);   // 存起來的結論過時了：用現在的數字更新
    else renderActions();
  }
  function makePane(side, session, wantKey) {
    const rep = representative(session, cs.type, cs.metric);
    return { side, session, wantKey: wantKey ?? rep?.key ?? null, repKey: rep?.key ?? null, src: 'none', res: null, clip: null, file: null, video: null, url: null, mismatch: false, stroke: null, motion: null, cor: null, crop: null, anchorF: 0, viewer: null, el: {} };
  }
  /** 畫面來源（規格 9.2）：記憶體 → 保留影片 → （使用者重新選檔）→ 動作片段 → 都沒有。 */
  async function resolveSource(p, mem) {
    mem = mem || memFor(p.session.id);
    if (mem?.res) { p.src = 'memory'; p.res = mem.res; if (mem.file) attachVideo(p, mem.file); return; }
    const c = await media().getClip(p.session.id);
    p.clip = c.ok ? validateClip(c.value) : null;
    if (!c.ok && (c.reason === 'unavailable' || c.reason === 'blocked')) p.mediaOff = true;
    // 保留的影片要另外查：動作片段可能被清掉（超過 30 筆、瀏覽器清掉），影片還在時不能當成沒有
    const v = p.mediaOff ? { ok: false } : await media().getVideo(p.session.id);
    const blob = v.ok && v.value?.blob ? v.value.blob : null;
    if (!p.clip) {
      if (blob) { attachVideo(p, blob); p.src = 'keptOnly'; p.kept = { size: v.value.size }; return; }
      p.src = 'none'; return;
    }
    p.src = 'clip';
    if (blob) { attachVideo(p, blob); p.src = 'kept'; p.kept = { size: v.value.size }; }
  }
  function attachVideo(p, blob) {
    detachVideo(p);
    p.url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = p.url;
    v.addEventListener('seeked', () => drawPane(p));
    v.addEventListener('loadeddata', () => { seekPane(p); drawPane(p); });
    v.addEventListener('error', () => { p.videoError = true; detachVideo(p); if (p.src === 'file' || p.src === 'kept' || p.src === 'keptOnly') p.src = p.clip ? 'clip' : p.src === 'keptOnly' ? 'none' : p.src; renderPaneStatus(p); drawPane(p); });
    p.video = v; p.file = blob;
  }
  function detachVideo(p) {
    if (p.video) { try { p.video.pause(); p.video.removeAttribute('src'); p.video.load(); } catch { /* 忽略 */ } }
    if (p.url) { try { URL.revokeObjectURL(p.url); } catch { /* 忽略 */ } }
    p.video = null; p.url = null;
  }
  /** 這一格能用哪幾拍（有動作資料的）。 */
  function motionFor(p, key) {
    if (p.res) { const s = p.res.strokes.find(x => x.key === key); return s ? motionFromRes(p.res, s) : null; }
    if (p.clip) { const s = p.clip.strokes.find(x => x.key === key); return s ? motionFromClip(p.clip, s) : null; }
    return null;
  }
  const hasMotion = (p, key) => !!(p.res ? p.res.strokes.some(x => x.key === key) : p.clip?.strokes.some(x => x.key === key));
  function savePairLater() { if (cs?.pairId) savePair(false); }
  function setStroke(p, key, initial) {
    const strokes = p.session.strokes.filter(s => s.type === cs.type);
    let s = strokes.find(x => x.key === key && hasMotion(p, x.key)) || strokes.find(x => x.key === p.repKey && hasMotion(p, x.key)) || strokes.find(x => hasMotion(p, x.key));
    if (!s) s = strokes.find(x => x.key === key) || strokes.find(x => x.key === p.repKey) || strokes[0] || null;
    p.stroke = s;
    p.motion = s ? motionFor(p, s.key) : null;
    p.cor = p.motion ? correctedMotion(p.motion, s) : null;
    p.crop = p.motion ? buildCrop(p.motion) : null;
    if (!initial && cs.pairId) savePair(false);
  }
  function buildCrop(m) {
    // 以髖中點為中心裁切（前後 15 格平滑），邊長＝身體高度 × 2.3（和結果頁的影片小窗一樣，兩段影片的球員大小一致）
    const n = m.n, cx = new Float32Array(n), cy = new Float32Array(n), sz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const q = m.img(i); let y0 = Infinity, y1 = -Infinity;
      for (const j of [0, 11, 12, 23, 24, 25, 26, 27, 28]) { y0 = Math.min(y0, q[j][1]); y1 = Math.max(y1, q[j][1]); }
      cx[i] = (q[23][0] + q[24][0]) / 2; cy[i] = (q[23][1] + q[24][1]) / 2; sz[i] = (y1 - y0) * 1.12 * 2.3;
    }
    const sm = (a) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - 15); k <= Math.min(n - 1, i + 15); k++) { s += a[k]; c++; } o[i] = s / c; } return o; };
    return { cx: sm(cx), cy: sm(cy), sz: sm(sz) };
  }
  const live = () => cs.panes.filter(p => p.motion);
  function anchors() {
    for (const p of live()) p.anchorF = anchorFrame(p.motion, p.stroke, cs.anchor, cs.metric);
    return syncRange(live().map(p => ({ n: p.motion.n, anchor: p.anchorF })));
  }
  const frameOf = (p) => Math.max(0, Math.min(p.motion.n - 1, p.anchorF + cs.k));

  function renderShell() {
    const v = cs.verdict, A = cs.panes[0].session, B = cs.panes[1].session;
    $('#tnc-title').textContent = `前後對照：${focusName(cs.metric, cs.type)}`;
    $('#tnc-sub').textContent = `之前 ${shortDate(A.at)} → 之後 ${shortDate(B.at)}`;
    $('#tnc-back').hidden = !ctx.main?.hasResult?.();
    // 結論卡
    const card = $('#tnc-verdict'); card.textContent = '';
    card.className = 'card tnc-verdict v-' + v.code;
    card.append(h('p', { class: 'tnc-label', id: 'tnc-verdict-label', text: v.label }),
      v.facts ? h('p', { class: 'tnc-facts mono', text: v.facts }) : null,
      h('p', { class: 'tnc-why', text: v.why }),
      h('div', { class: 'tnc-bars' }, bars('之前', A), bars('之後', B)),
      refLegend(cs.metric, { bars: true }),
      h('p', { class: 'fine', text: `${GOAL_VS_ISSUE}橫條的顏色只看每一拍的數值落在哪裡，和之前、之後無關。` }),
      h('p', { class: 'fine', text: VERDICT_NOTE }));
    // 提醒區
    const nb = $('#tnc-notices'); nb.textContent = '';
    for (const w of cs.compat.warnings || []) nb.append(h('div', { class: 'notice' }, h('b', { text: { angle: '拍攝角度不同', few: '拍數太少', fps: '幀率偏低', size: '球員大小不同' }[w.code] || '提醒' }), w.text));
    if (!cs.compat.ok) nb.append(h('div', { class: 'notice bad' }, h('b', { text: '這兩筆不能直接比' }), cs.compat.message));
    $('#tnc-panes').textContent = ''; $('#tnc-controls').textContent = ''; $('#tnc-actions').textContent = '';
    $('#tnc-panes').append(h('p', { class: 'help', text: '載入動作資料…' }));
  }
  function bars(title, session) {
    const key = cs.metric, ss = session.strokes.filter(s => s.type === cs.type);
    const rows = ss.map(s => ({ i: s.i, v: usableStrokes({ strokes: [s] }, cs.type, key).length ? s.m[key] : null, s }));
    const L = refLines(key), lines = [...L.goal, ...L.issue, ...(L.band || [])];
    const vals = rows.filter(r => r.v != null).map(r => r.v);
    const lo = Math.min(0, ...lines, ...vals), hi = Math.max(0, ...lines, ...vals), span = hi - lo || 1;
    const W = 300, H = 96, padL = 4, padR = 4, top = 16, bot = 18, plotH = H - top - bot;
    const y = (v) => top + (hi - v) / span * plotH;
    const slot = (W - padL - padR) / Math.max(1, rows.length), bw = Math.min(24, slot * 0.6);
    const m = METRIC[key], it = issueText(key);
    const cnt = { ok: 0, short: 0, bad: 0 };
    for (const r of rows) if (r.v != null) cnt[tierOf(key, r.v, r.s)]++;
    const desc = `${title}：${m.name}，每一拍的數值。${L.goal.length ? `實線是目標 ${goalText(key)}；` : L.band ? `淡色帶是建議範圍 ${goalText(key)}；` : ''}${it ? `虛線是問題門檻 ${it}。` : ''}達標 ${cnt.ok} 拍、未達標 ${cnt.short + cnt.bad} 拍${it ? `（其中超過問題門檻 ${cnt.bad} 拍）` : ''}。`;
    const svg = svgEl('svg', { class: 'tn-bars', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': desc });
    if (L.band) svg.append(svgEl('rect', { x: padL, y: y(L.band[1]), width: W - padL - padR, height: Math.max(1, y(L.band[0]) - y(L.band[1])), fill: 'rgba(123,224,168,0.16)' }));
    svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: y(0), y2: y(0), stroke: '#2A4A60', 'stroke-width': 1 }));
    rows.forEach((r, k) => {
      const cx = padL + slot * (k + 0.5);
      if (r.v == null) svg.append(svgEl('text', { x: cx, y: top + plotH / 2, 'text-anchor': 'middle' }, '—'));
      else {
        const tier = tierOf(key, r.v, r.s), y0 = y(0), y1 = y(r.v), hh = Math.max(2, Math.abs(y1 - y0));
        const bar = svgEl('rect', { x: cx - bw / 2, y: Math.min(y0, y1), width: bw, height: hh, rx: Math.min(4, hh / 2), fill: TIER_COL[tier], 'data-tier': tier });
        bar.append(svgEl('title', {}, `第 ${r.i + 1} 拍：${fmtValue(key, r.v)}（${TIER_NAME[tier]}）`));
        svg.append(bar);
        if (rows.length <= 10) svg.append(svgEl('text', { class: 'val', x: cx, y: r.v >= 0 ? Math.min(y0, y1) - 3 : Math.max(y0, y1) + 11, 'text-anchor': 'middle' }, fmtNum(key, r.v)));
      }
      svg.append(svgEl('text', { x: cx, y: H - 4, 'text-anchor': 'middle' }, `${r.i + 1}`));
    });
    for (const G of L.goal) svg.append(svgEl('line', { class: 'ref-goal', x1: padL, x2: W - padR, y1: y(G), y2: y(G), stroke: '#7BE0A8', 'stroke-width': 1.4 }));
    for (const I of L.issue) svg.append(svgEl('line', { class: 'ref-issue', x1: padL, x2: W - padR, y1: y(I), y2: y(I), stroke: '#FF4D6D', 'stroke-width': 1.2, 'stroke-dasharray': '5 4' }));
    return h('figure', { class: 'tnc-bar' }, h('figcaption', { text: `${title}（${rows.length} 拍）` }), svg);
  }

  const SRC_TEXT = {
    memory: (p) => (p.video ? '影片＋骨架（這次開啟期間的影片）' : '合成的動作，沒有影片，只顯示骨架'),
    kept: () => '影片＋骨架（保留在這台裝置上的影片）',
    file: (p) => (p.mismatch ? '影片＋骨架（影片可能不是原本那支）' : '影片＋骨架（你重新選的原本影片）'),
    clip: () => '沒有影片，只顯示骨架（來自動作片段）',
    keptOnly: () => '只有保留的影片：這筆的動作片段已經被清掉，所以沒有骨架、也不能和另一邊逐格同步。可以用影片自己的播放列看。',
    none: () => '這筆紀錄沒有保存動作，只能比數字',
  };
  function renderPanes() {
    const box = $('#tnc-panes'); box.textContent = '';
    const anyMotion = cs.panes.some(p => p.motion || p.src === 'keptOnly');
    if (!anyMotion) {
      box.append(h('div', { class: 'notice', id: 'tnc-nomotion' }, h('b', { text: '這筆紀錄沒有保存動作，只能比數字' }), cs.panes.some(p => p.mediaOff) ? '這個瀏覽器不能存動作片段（IndexedDB 不能用），所以沒有骨架可以看。' : '動作片段只為練習重點的基準與對照組保存；匯入的紀錄也沒有動作片段。'));
      return;
    }
    for (const p of cs.panes) {
      const n = p.session.n ?? p.session.strokes.length;
      const el = p.el = {};
      el.stage = h('div', { class: 'stage sq tnc-stage' });
      el.canvas = h('canvas', { width: 480, height: 480, 'aria-label': `${p.side === 'A' ? '之前' : '之後'}的畫面` });
      el.stage.append(el.canvas);
      el.tag = h('span', { class: 'tnc-tag' });
      el.stage.append(el.tag);
      el.phase = h('span', { class: 'tnc-phase', 'data-side': p.side });
      el.value = h('b', { class: 'tnc-value mono' });
      el.idx = h('span', { class: 'tnc-idx' });
      el.chips = h('div', { class: 'chips tnc-chips', role: 'group', 'aria-label': `${p.side === 'A' ? '之前' : '之後'}：選一拍` });
      el.status = h('div', { class: 'tnc-status' });
      const strokes = p.session.strokes.filter(s => s.type === cs.type);
      for (const s of strokes) {
        const ok = hasMotion(p, s.key) || p.src === 'keptOnly', on = p.stroke && s.key === p.stroke.key;
        el.chips.append(h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', 'data-key': String(s.key), disabled: !ok, title: ok ? null : '沒有保存這一拍的動作',
          onclick: () => { if (p.src === 'keptOnly') { p.stroke = s; savePairLater(); p.el.seekKept?.(); renderPanes(); update(); return; } setStroke(p, s.key); anchors(); renderPanes(); renderControls(); update(); } },
        h('b', { text: `第 ${s.i + 1} 拍` }), s.key === p.repKey ? h('span', { class: 'rep', text: '代表' }) : null));
      }
      el.card = h('section', { class: 'card tnc-pane', 'data-side': p.side },
        h('div', { class: 'card-head' }, h('h2', { text: p.side === 'A' ? '之前' : '之後' }), h('span', { class: 'sub mono', text: shortDate(p.session.at) })),
        p.motion ? el.stage : p.src === 'keptOnly' ? keptOnlyVideo(p) : h('p', { class: 'help', text: SRC_TEXT.none() }),
        h('div', { class: 'tnc-readout' }, el.value, el.idx, el.phase),
        el.chips, el.status);
      el.n = n;
      box.append(el.card);
      renderPaneStatus(p);
    }
  }
  /** 只有保留影片、沒有動作片段：用影片原本的播放列，停在這一拍的擊球時間（沒有骨架）。 */
  function keptOnlyVideo(p) {
    const v = p.video; if (!v) return h('p', { class: 'help', text: SRC_TEXT.none() });
    v.controls = true; v.className = 'tnc-keptonly';
    v.setAttribute('aria-label', `${p.side === 'A' ? '之前' : '之後'}的影片（沒有骨架）`);
    const go = () => { const t = p.stroke?.t; if (Number.isFinite(t) && v.readyState >= 1) { try { v.currentTime = t; } catch { /* 忽略 */ } } };
    v.addEventListener('loadedmetadata', go, { once: true }); go();
    p.el.seekKept = go;
    return h('div', { class: 'stage sq tnc-stage' }, v);
  }
  function renderPaneStatus(p) {
    const el = p.el; if (!el?.status) return;
    el.status.textContent = '';
    el.tag.textContent = p.motion && !p.video ? '沒有影片，只顯示骨架' : p.mismatch ? '影片可能不是原本那支' : '';
    el.tag.hidden = !el.tag.textContent;
    el.status.append(h('p', { class: 'fine tnc-src', 'data-src': p.src, text: SRC_TEXT[p.src](p) }));
    if (p.videoError) el.status.append(h('p', { class: 'fine', text: '這支影片無法解碼，改成只顯示骨架。請改用 MP4（H.264）格式的影片。' }));
    const saved = !isTemp(p.session) && store().index.sessions.some(s => s.id === p.session.id);
    // 重新選原本的影片（有動作片段、沒有影片時）
    if (p.motion && !p.video && p.src !== 'memory') {
      const id = `tnc-file-${p.side}`;
      el.status.append(h('div', { class: 'actions' }, h('label', { class: 'btn small', for: id, 'data-pick': p.side }, '選原本的影片就能看到畫面'),
        h('input', { type: 'file', id, accept: 'video/*', class: 'visually-hidden', onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) pickFile(p, f); } })));
    }
    if (p.pending) {
      const pf = p.pending;
      el.status.append(h('div', { class: 'notice bad', role: 'alert' }, h('b', { text: '這不像是原本那支影片（大小或長度不同）。' }), pf.why,
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', 'data-act': 'use-anyway', onclick: () => { p.pending = null; useFile(p, pf.file, true); } }, '還是用它'),
          h('label', { class: 'btn small ghost', for: `tnc-file-${p.side}` }, '重選'))));
    }
    if (p.nameNote) el.status.append(h('p', { class: 'fine', text: p.nameNote }));
    // 保留影片（明確勾選，預設不存）
    if (saved && p.file && p.src !== 'kept' && p.src !== 'keptOnly') {
      const cb = h('input', { type: 'checkbox', 'data-keep': p.side, onchange: async (e) => {
        cb.disabled = true;
        const r = await keepVideo(p.session.id, p.file, p.session.source?.duration);
        if (r.ok) { p.src = 'kept'; p.kept = { size: p.file.size }; } else { p.keepMsg = r.message; e.target.checked = false; }
        renderPaneStatus(p);
      } });
      el.status.append(h('label', { class: 'check tn-keep' }, cb, ` 把這支影片（${mb(p.file.size)}）留在這台裝置上，下次可以直接對照。只存在這台裝置的瀏覽器裡，清除瀏覽器資料就會消失。`));
    }
    if (p.src === 'kept' || p.src === 'keptOnly') el.status.append(h('div', { class: 'tn-save-row' }, h('span', { class: 'fine', text: `這支影片保留在這台裝置上${p.kept?.size ? `（${mb(p.kept.size)}）` : ''}。` }),
      h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'drop-video', onclick: async () => { const wasOnly = p.src === 'keptOnly'; const r = await dropVideo(p.session.id); if (r.ok) { p.kept = null; if (wasOnly) { detachVideo(p); p.src = 'none'; renderPanes(); return; } p.src = p.file ? 'file' : 'clip'; } renderPaneStatus(p); } }, '刪除保留的影片')));
    if (p.keepMsg) { el.status.append(h('p', { class: 'err', role: 'alert', text: p.keepMsg })); p.keepMsg = null; }
  }
  /** 使用者重新選了影片：檢查是不是原本那支（規格 9.2）。 */
  async function pickFile(p, file) {
    const r = await checkSameVideo(p.session.source, file);
    if (r.undecodable) { p.videoError = true; renderPaneStatus(p); return; }
    p.nameNote = r.nameNote;
    if (!r.same) { p.pending = { file, why: r.why.join('；') + '。' }; p.nameNote = null; renderPaneStatus(p); return; }
    useFile(p, file, false);
  }
  function useFile(p, file, mismatch) {
    p.mismatch = mismatch; p.videoError = false;
    attachVideo(p, file); p.src = 'file';
    renderPaneStatus(p); seekPane(p); drawPane(p);
  }

  function renderControls() {
    const box = $('#tnc-controls'); box.textContent = '';
    if (!live().length) { box.hidden = true; return; }
    box.hidden = false;
    const { lo, hi } = anchors();
    cs.k = Math.max(lo, Math.min(hi, cs.k));
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '停在哪裡', id: 'tnc-anchor' },
      ...ANCHORS.map(a => h('button', { type: 'button', class: 'btn small' + (a.key === cs.anchor ? ' on' : ''), 'aria-pressed': a.key === cs.anchor ? 'true' : 'false', 'data-anchor': a.key, onclick: () => { cs.anchor = a.key; cs.k = 0; setPlaying(false); renderControls(); update(); if (cs.pairId) savePair(false); } }, a.name)));
    const step = (d) => { setPlaying(false); const r = anchors(); cs.k = Math.max(r.lo, Math.min(r.hi, cs.k + d)); update(); };
    const hold = (d, label, id) => {
      let t1 = 0, t2 = 0;
      const stop = () => { clearTimeout(t1); clearInterval(t2); };
      const b = h('button', { type: 'button', class: 'btn small', id, 'aria-label': label, onclick: (e) => { if (e.detail === 0) step(d); } }, d < 0 ? '◀ 上一格' : '下一格 ▶');
      b.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; step(d); stop(); t1 = setTimeout(() => { t2 = setInterval(() => step(d), 90); }, 420); });
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
      return b;
    };
    const slider = h('input', { type: 'range', id: 'tnc-k', min: String(lo), max: String(hi), step: '1', value: String(cs.k), 'aria-label': '相對於停格點的格數', oninput: (e) => { setPlaying(false); cs.k = +e.target.value; update(); } });
    cs.el = { slider, read: h('span', { class: 'mono tnc-k', id: 'tnc-k-read', 'aria-live': 'polite' }), play: null };
    cs.el.play = h('button', { type: 'button', class: 'btn small primary', id: 'tnc-play', onclick: () => setPlaying(!cs.playing) }, '同步播放（0.25×）');
    const gl = hasWebGL();
    const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '顯示', id: 'tnc-mode' },
      h('button', { type: 'button', class: 'btn small' + (cs.mode === 'video' ? ' on' : ''), 'aria-pressed': cs.mode === 'video' ? 'true' : 'false', 'data-mode': 'video', onclick: () => setMode('video') }, '影片'),
      h('button', { type: 'button', class: 'btn small' + (cs.mode === '3d' ? ' on' : ''), 'aria-pressed': cs.mode === '3d' ? 'true' : 'false', 'data-mode': '3d', disabled: !gl, title: gl ? null : '這個瀏覽器沒有開啟 WebGL', onclick: () => setMode('3d') }, '3D 骨架'));
    const ov = h('input', { type: 'checkbox', id: 'tnc-overlay', checked: cs.overlay, onchange: (e) => { cs.overlay = e.target.checked; for (const p of cs.panes) p.viewer?.setMode(cs.overlay ? 'overlay' : 'you'); update(); } });
    box.append(
      h('div', { class: 'transport wrap' }, h('span', { class: 'fine', text: '停在' }), seg),
      h('div', { class: 'transport wrap' }, hold(-1, '兩邊同時往前一格', 'tnc-prev'), cs.el.read, hold(1, '兩邊同時往後一格', 'tnc-next')),
      h('div', { class: 'tn-timeline' }, slider),
      h('div', { class: 'transport wrap' }, cs.el.play, h('button', { type: 'button', class: 'btn small', id: 'tnc-home', onclick: () => { setPlaying(false); cs.k = 0; update(); } }, '回到停格點')),
      h('div', { class: 'transport wrap' }, modeSeg, h('label', { class: 'check' }, ov, ' 疊上矯正版'), h('span', { class: 'fine', text: '矯正版是依規則推算的示意，不是真人示範。' })),
      ...(gl ? [] : [h('p', { class: 'fine', text: '這個瀏覽器沒有開啟 WebGL，「3D 骨架」不能用；影片模式不受影響。' })]));
  }
  function renderActions() {
    const box = $('#tnc-actions'); if (!box || !cs) return;
    box.textContent = '';
    const can = cs.compat.ok && !store().readonly;
    if (cs.pairId) box.append(h('span', { class: 'tnc-saved', id: 'tnc-pair-saved', text: '已記在進度裡' }));
    else if (can) box.append(h('button', { type: 'button', class: 'btn primary', id: 'tnc-save-pair', onclick: () => savePair(true) }, '存成對照組'));
    if (ctx.main?.hasResult?.()) box.append(h('button', { type: 'button', class: 'btn', id: 'tnc-back2', onclick: back }, '回到結果'));
    box.append(h('button', { type: 'button', class: 'btn ghost', id: 'tnc-history2', onclick: toHistory }, '看進度'));
    if (cs.pairNote) box.append(h('p', { class: 'err', role: 'alert', text: cs.pairNote }));
  }
  /** 存成對照組（也為兩筆紀錄存動作片段）。explicit：使用者按的（或自動儲存）；false＝只更新已存的對照組。 */
  async function savePair(explicit) {
    if (!cs || !cs.compat.ok || store().readonly) return;
    const token = cs.token;
    const p = progress();
    for (const pane of cs.panes) {
      if (!isTemp(pane.session)) continue;
      if (!explicit) return;
      const r = p.saveNow?.();
      if (!r?.ok || !p.ui.saved) { cs.pairNote = '這次的結果沒有存起來，所以對照組也沒有存。'; renderActions(); return; }
      const s = store().getSession(p.ui.saved.id); if (s.ok) pane.session = s.session;
    }
    const [A, B] = cs.panes;
    const r = store().savePair({ id: cs.pairId || undefined, profileId: A.session.profileId, a: A.session.id, b: B.session.id, metric: cs.metric, type: cs.type, strokeA: A.stroke?.key ?? null, strokeB: B.stroke?.key ?? null, anchor: cs.anchor, verdict: cs.verdict.code, maybe: !!cs.verdict.maybe, medA: cs.verdict.mA, medB: cs.verdict.mB });
    if (!r.ok) { cs.pairNote = r.reason === 'quota' ? '儲存空間不足，對照組沒有存起來。' : '對照組沒有存起來。'; renderActions(); return; }
    cs.pairId = r.id; cs.pairNote = null;
    if (explicit) {
      for (const pane of cs.panes) if (pane.res) { const sr = await saveClip(pane.session, pane.res, cs.type, cs.metric, pane.stroke ? [pane.stroke.key] : []); if (!sr.ok && ui.note) { cs.pairNote = ui.note; ui.note = null; } }
    }
    if (cs?.token === token) renderActions();
  }

  // ---------- 逐格同步與畫面 ----------
  function setPlaying(on) {
    if (!cs) return;
    cs.playing = on;
    if (cs.el?.play) cs.el.play.textContent = on ? '暫停' : '同步播放（0.25×）';
    cancelAnimationFrame(cs.raf);
    if (on) { cs.last = performance.now(); cs.acc = cs.k; cs.raf = requestAnimationFrame(tick); }
  }
  function tick(now) {
    if (!cs || !cs.playing) return;
    if ($('#view-tn-compare').hidden) { setPlaying(false); return; }
    const dt = Math.min(0.2, (now - cs.last) / 1000); cs.last = now;
    const r = anchors();
    cs.acc += dt * PLAY_RATE;
    if (cs.acc > r.hi) cs.acc = r.lo;
    const k = Math.floor(cs.acc);
    if (k !== cs.k) { cs.k = k; update(); }
    cs.raf = requestAnimationFrame(tick);
  }
  function seekPane(p) {
    if (!p.video || !p.motion) return;
    const t = p.motion.tv(frameOf(p));
    if (p.video.readyState >= 1 && Math.abs(p.video.currentTime - t) > 1e-3) { try { p.video.currentTime = t; } catch { /* 忽略 */ } }
  }
  /** 更新兩格（骨架立即更新，影片跳轉之後再補畫）。 */
  function update() {
    if (!cs) return;
    const r = anchors();
    if (cs.el?.slider) { cs.el.slider.min = String(r.lo); cs.el.slider.max = String(r.hi); if (+cs.el.slider.value !== cs.k) cs.el.slider.value = String(cs.k); }
    if (cs.el?.read) cs.el.read.textContent = `停格點 ${cs.k > 0 ? '+' : cs.k < 0 ? '−' : '±'}${Math.abs(cs.k)} 格`;
    for (const p of cs.panes) {
      if (!p.el?.value) continue;
      const v = p.stroke?.m?.[cs.metric];
      p.el.value.textContent = v != null ? fmtValue(cs.metric, v) : '—';
      p.el.idx.textContent = p.stroke ? `第 ${p.stroke.i + 1} 拍／共 ${p.el.n} 拍` : '';
      if (!p.motion) continue;
      const f = frameOf(p);
      p.el.phase.textContent = `${ANCHOR_NAME[cs.anchor]} ${cs.k > 0 ? '+' : cs.k < 0 ? '−' : ''}${cs.k ? Math.abs(cs.k) + ' 格' : ''}`.trim() + `・${PHASES[phaseAt(f - p.motion.c)].name}`;
      p.el.card.dataset.frame = String(f);
      p.el.card.dataset.k = String(cs.k);
      seekPane(p);
      if (cs.mode === '3d' && p.viewer) { p.viewer.setAnnot(Math.abs(cs.k) <= 1); p.viewer.setFrame(f); }
      else drawPane(p);
    }
  }
  function drawPane(p) {
    if (!cs || !p.motion || cs.mode !== 'video' || !p.el?.canvas) return;
    const cv = p.el.canvas, g = cv.getContext('2d'), W = cv.width, m = p.motion, f = frameOf(p);
    const side = Math.max(40, p.crop.sz[f]), x0 = p.crop.cx[f] - side / 2, y0 = p.crop.cy[f] - side / 2, k = W / side;
    g.fillStyle = COL.bg; g.fillRect(0, 0, W, W);
    const v = p.video;
    if (v && v.readyState >= 2) {
      const vw = v.videoWidth, vh = v.videoHeight;
      const sx0 = Math.max(0, x0), sy0 = Math.max(0, y0), sx1 = Math.min(vw, x0 + side), sy1 = Math.min(vh, y0 + side);
      if (sx1 > sx0 && sy1 > sy0) g.drawImage(v, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - x0) * k, (sy0 - y0) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
      g.fillStyle = COL.wash; g.fillRect(0, 0, W, W);
    } else {
      g.strokeStyle = COL.grid; g.lineWidth = 1; g.beginPath();
      for (let q = 0; q <= W; q += W / 12) { g.moveTo(q, 0); g.lineTo(q, W); g.moveTo(0, q); g.lineTo(W, q); }
      g.stroke();
    }
    const img = m.img(f), pt = (q) => [(q[0] - x0) * k, (q[1] - y0) * k];
    // 疊上矯正版：用這一格「3D → 畫面」的弱透視參數把矯正版投上去
    if (cs.overlay && p.cor && p.cor.fix.size) {
      const fit = fitWeak(m.at(f), img), cp = p.cor.at(f).map(q => pt(project(fit, q)));
      skeleton(g, cp, COL.fix, 'rgba(95,227,240,0.20)');
    }
    skeleton(g, img.map(pt), COL.you, 'rgba(255,122,89,0.22)');
    if (Math.abs(cs.k) <= 1 && cs.anchor === 'metric') annotate(g, p, img.map(pt), f);
    if (v && v.seeking) { g.fillStyle = COL.mark; g.beginPath(); g.arc(W - 14, 14, 5, 0, Math.PI * 2); g.fill(); }
    const fps = p.session.source?.fps;
    if (v && Number.isFinite(fps) && fps < 30) { g.font = '500 13px "IBM Plex Mono", monospace'; g.fillStyle = COL.text; g.textAlign = 'left'; g.fillText(`影片每秒只有 ${Math.round(fps)} 格`, 10, W - 12); }
  }
  function skeleton(g, P, col, glow) {
    g.lineCap = 'round';
    for (const [lw, c] of [[10, glow], [3.5, col]]) { g.lineWidth = lw; g.strokeStyle = c; g.beginPath(); for (const [a, b] of BONES) { g.moveTo(P[a][0], P[a][1]); g.lineTo(P[b][0], P[b][1]); } g.stroke(); }
    g.fillStyle = '#fff';
    for (const j of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { g.beginPath(); g.arc(P[j][0], P[j][1], 4, 0, Math.PI * 2); g.fill(); }
  }
  /** 停在停格點時，用 2D 線段在骨架上標出這個指標＋數值。 */
  function annotate(g, p, P, f) {
    const key = cs.metric, sd = sides(p.motion.hand), v = p.stroke?.m?.[key];
    const c2 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const line = (a, b, dash) => { g.setLineDash(dash ? [7, 6] : []); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
    g.save(); g.strokeStyle = COL.mark; g.lineWidth = 3;
    let at = c2(P[11], P[12]);
    if (key === 'turn' || key === 'xfactor') { line(P[11], P[12]); line(P[23], P[24], true); at = c2(P[11], P[12]); }
    else if (key === 'knee') { const w = p.motion.at(f); const ang = (h0, k0, a0) => { const u = [w[h0][0] - w[k0][0], w[h0][1] - w[k0][1], w[h0][2] - w[k0][2]], q = [w[a0][0] - w[k0][0], w[a0][1] - w[k0][1], w[a0][2] - w[k0][2]]; return Math.acos(Math.max(-1, Math.min(1, (u[0] * q[0] + u[1] * q[1] + u[2] * q[2]) / (Math.hypot(...u) * Math.hypot(...q) || 1)))); }; const [hh, kk, aa] = ang(23, 25, 27) <= ang(24, 26, 28) ? [23, 25, 27] : [24, 26, 28]; line(P[hh], P[kk]); line(P[kk], P[aa]); at = P[kk]; }
    else if (key === 'lean') { const hp = c2(P[23], P[24]), sh = c2(P[11], P[12]); line(hp, [hp[0], hp[1] - 160], true); line(hp, sh); at = sh; }
    else if (key === 'finish') { const sh = c2(P[11], P[12]); line([sh[0] - 120, sh[1]], [sh[0] + 120, sh[1]], true); g.beginPath(); g.arc(P[sd.hit.wr][0], P[sd.hit.wr][1], 12, 0, Math.PI * 2); g.stroke(); at = P[sd.hit.wr]; }
    else if (key === 'offImpact' || key === 'offPrep') { line(P[sd.off.sh], P[sd.off.wr]); g.beginPath(); g.arc(P[sd.off.wr][0], P[sd.off.wr][1], 12, 0, Math.PI * 2); g.stroke(); at = P[sd.off.wr]; }
    else if (key === 'space') { const sh = c2(P[11], P[12]), hp = c2(P[23], P[24]), cc = c2(sh, hp), w = P[sd.hit.wr]; line([cc[0], sh[1] - 20], [cc[0], hp[1] + 20], true); line([cc[0], w[1]], w); at = [(cc[0] + w[0]) / 2, w[1]]; }
    else if (key === 'elbow') { line(P[sd.hit.sh], P[sd.hit.el]); line(P[sd.hit.el], P[sd.hit.wr]); at = P[sd.hit.el]; }
    g.setLineDash([]);
    if (v != null) {
      const txt = `${METRIC[key].short || METRIC[key].name} ${fmtValue(key, v)}`;
      g.font = '600 17px "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.lineWidth = 5; g.strokeStyle = 'rgba(5,9,13,0.92)'; g.fillStyle = COL.text;
      const W = g.canvas.width, tx = Math.max(80, Math.min(W - 80, at[0])), ty = Math.max(22, Math.min(W - 10, at[1] - 22));
      g.strokeText(txt, tx, ty); g.fillText(txt, tx, ty);
    }
    g.restore();
  }

  async function setMode(mode) {
    if (!cs || mode === cs.mode) return;
    setPlaying(false);
    cs.mode = mode;
    renderControls();
    if (mode === '3d') {
      const token = cs.token;
      let mod;
      try { mod = await import('./tennis-viewer3d.js'); } catch (e) { console.error(e); cs.mode = 'video'; renderControls(); update(); return; }
      if (cs?.token !== token) return;
      for (const p of cs.panes) {
        if (!p.motion || !p.el.stage) continue;
        p.el.canvas.hidden = true;
        const host = h('div', { class: 'tnc-3d' }); p.el.stage.append(host); p.el.host = host;
        const vr = viewerRes(p.motion, p.stroke, p.session.T);
        p.viewer = mod.createTennisViewer(host, vr, { onlyKey: cs.metric, onOrbit: (o) => { for (const q of cs.panes) if (q !== p) q.viewer?.setOrbit(o); } });
        if (!p.viewer) { host.remove(); p.el.canvas.hidden = false; continue; }
        p.viewer.setStroke(vr.strokes[0]); p.viewer.setMode(cs.overlay ? 'overlay' : 'you'); p.viewer.setView(VIEW_FOR[cs.metric] || 'cam');
      }
    } else releaseViewers();
    update();
  }
  function releaseViewers() {
    if (!cs) return;
    for (const p of cs.panes) { p.viewer?.dispose(); p.viewer = null; p.el?.host?.remove(); if (p.el) { p.el.host = null; if (p.el.canvas) p.el.canvas.hidden = false; } }
  }
  /** 離開對照畫面：釋放 3D 視窗與影片（移除 src、撤銷物件網址）。 */
  function leave() {
    if (!cs) return;
    setPlaying(false);
    releaseViewers();
    for (const p of cs.panes) detachVideo(p);
    cs = null;
  }
  function back() { leave(); ctx.main?.showResult?.(); }
  function toHistory() { leave(); progress().open(); }
  $('#tnc-back')?.addEventListener('click', back);
  $('#tnc-history')?.addEventListener('click', toHistory);
  window.addEventListener('motionlab:view', (e) => { if (e.detail !== 'tncompare') leave(); });
  window.addEventListener('keydown', (e) => {
    if (!cs || $('#view-tn-compare').hidden) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    e.preventDefault(); setPlaying(false);
    const r = anchors(); cs.k = Math.max(r.lo, Math.min(r.hi, cs.k + (e.key === 'ArrowLeft' ? -1 : 1))); update();
  });

  /** 從「我的進度」打開一個對照組或兩筆紀錄。 */
  function openPair(pairId) {
    const pr = store().index.pairs.find(p => p.id === pairId); if (!pr) return false;
    const a = store().getSession(pr.a), b = store().getSession(pr.b);
    if (!a.ok || !b.ok) return false;
    open({ a: a.session, b: b.session, metric: pr.metric, type: pr.type, pair: pr });
    return true;
  }
  /** 兩筆紀錄（id）：相容檢查不過回傳 { ok:false, message }。 */
  function openSessions(idA, idB, metric, type) {
    const a = store().getSession(idA), b = store().getSession(idB);
    if (!a.ok || !b.ok) return { ok: false, message: '找不到這筆紀錄。' };
    const [x, y] = atMs(a.session.at) <= atMs(b.session.at) ? [a.session, b.session] : [b.session, a.session];
    const c = checkCompat(x, y, { metric, type });
    if (!c.ok) return { ok: false, message: c.message };
    open({ a: x, b: y, metric, type });
    return { ok: true };
  }
  if (ctx.progress?.store) ctx.progress.store.onChange(() => { if ($('#tn-focus') && !$('#view-tennis')?.hidden) renderFocus(); });

  return { ctx, onResult, disarm, armedHand, renderFocus, setFocusHere, open, openPair, openSessions, leave, saveClip, keepVideo, dropVideo, demoMem, get state() { return cs; }, get ui() { return ui; } };
}
