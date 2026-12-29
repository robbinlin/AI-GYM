// 短跑的紀錄（docs/sprint/SPEC_V2.md 9.4）：摘要數字存 localStorage（motionlab.sprint.history.），給對照用的動作片段（只有關節點）存 IndexedDB（motionlab-sprint，只留最近 20 筆）。
// 歷史頁：依模式分頁、每個指標一條時間線（點帶誤差棒，不連線、不畫趨勢線）；長度與速度依比例尺來源篩選，標記和身高換算不會畫在同一張圖上。
import { h } from './shared/dom.js';
import { createStore } from './shared/progress-store.js';
import { makeClip, validateClip, motionFromClip } from '../sports/shared/compare.js';
import { MODES } from '../sports/sprint/modes.js';
import { METRICS, SCALE_NAME, NOTES, RECORD_V, migrateRecordV1, validateRecord, estText } from '../sports/sprint/export.js';
import { errChart, estNode } from './sprint-result.js';

export const CLIP_KEEP = 20;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
export const createHistory = (o = {}) => createStore({ prefix: 'motionlab.sprint.history.', version: RECORD_V, migrations: { 1: migrateRecordV1 }, validate: validateRecord, summarize: (r) => ({ mode: r.mode, demo: r.demo, n: r.nSteps, fps: r.fps, scale: r.scale.kind, clip: !!r.clip }), ...o });
/** 紀錄裡的 { value, err, level } → 可以交給 estNode、estText 的 est。 */
export const asEst = (m) => (m ? { value: m.value, err: m.err, rel: m.value ? m.err / Math.abs(m.value) : 0, level: m.level, show: true, reason: '', inputs: {}, note: '', refs: [] } : null);
export const fmtDate = (at) => { const d = new Date(at); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** 比例尺來源分成兩類：實體標記（含跑道畫線）、身高換算。 */
export const scaleClass = (kind) => (kind === 'height' ? 'height' : kind === 'none' ? 'none' : 'markers');

// ---------- 動作片段 ----------
/** 從結果做片段：第一個動作（或第一次著地前 0.3 秒）到最後一次著地後 0.3 秒；錨點＝每一步的著地、離地（有給才有）、起跑事件。 */
export function clipOf(r, frames, meta) {
  if (!r?.ok || !r.steps.length) return null;
  const near = (t) => { let k = 0; for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - t) < Math.abs(frames[k].t - t)) k = i; return k; };
  const first = r.start?.tFirstMove?.show ? r.start.tFirstMove.value : r.steps[0].tTouch, last = r.steps[r.steps.length - 1];
  const a = near(first - 0.3), b = near((last.tOff ?? last.tTouch) + 0.3), at = {};
  if (r.start?.tFirstMove?.show) at.move = { i: near(r.start.tFirstMove.value) - a, name: '第一個動作' };
  if (r.start?.tFrontOff?.show) at.front = { i: near(r.start.tFrontOff.value) - a, name: '前腳離地' };
  for (const s of r.steps) { at[`td${s.index}`] = { i: near(s.tTouch) - a, name: `第 ${s.index} 次著地` }; if (s.tOff != null) at[`to${s.index}`] = { i: near(s.tOff) - a, name: `第 ${s.index} 次離地` }; }
  const c = near(r.steps[0].tTouch);
  return makeClip(frames, [{ key: 'run', a, b, c }], { width: meta.width, height: meta.height, fps: r.quality.fpsEff, meta: { anchors: at } });
}
/** 片段 → 對照畫面的一格。片段不合格 → null。 */
export function clipPane(raw, label) {
  const c = validateClip(raw), s = c?.segs[0]; if (!s) return null;
  // makeClip 在沒有 3D（world）時也會標成缺，所以看畫面座標是不是整格都是 0
  const m = motionFromClip(c, s), seen = (i) => s.img.subarray(i * 66, i * 66 + 66).some(v => v !== 0), A = Object.entries(c.meta?.anchors || {}).filter(([, v]) => Number.isInteger(v?.i) && v.i >= 0 && v.i < m.n);
  return { label, width: c.width, height: c.height, frames: Array.from({ length: m.n }, (_, i) => ({ t: m.tv(i), lm: seen(i) ? m.img(i) : null })), anchors: Object.fromEntries(A.map(([k, v]) => [k, v.i])), names: Object.fromEntries(A.map(([k, v]) => [k, String(v.name)])) };
}
let dbP = null; const mem = new Map();
const db = () => (dbP ||= new Promise((res) => { try { const q = indexedDB.open('motionlab-sprint', 1); q.onupgradeneeded = () => q.result.createObjectStore('clips'); q.onsuccess = () => res(q.result); q.onerror = q.onblocked = () => res(null); } catch { res(null); } }));
async function idb(mode, fn) { const d = await db(); if (!d) return { none: true }; return new Promise((res) => { try { const tx = d.transaction('clips', mode), q = fn(tx.objectStore('clips')); tx.oncomplete = () => res({ value: q?.result }); tx.onerror = tx.onabort = () => res({ failed: true }); } catch { res({ failed: true }); } }); }
export async function putClip(id, clip) { const r = await idb('readwrite', (s) => s.put(clip, id)); if (r.none || r.failed) mem.set(id, clip); return !r.none && !r.failed; }
export async function getClip(id) { return mem.get(id) ?? (await idb('readonly', (s) => s.get(id))).value ?? null; }
export async function deleteClip(id) { mem.delete(id); await idb('readwrite', (s) => s.delete(id)); }
/** 存一筆紀錄與片段；片段只留最近 CLIP_KEEP 筆。 */
export async function saveRecord(store, rec, clip) {
  const r = store.save({ ...rec, clip: !!clip });
  if (!r.ok) return r;
  if (clip) {
    const kept = await putClip(r.id, clip);
    for (const s of store.list().filter(x => x.clip).slice(CLIP_KEEP)) { await deleteClip(s.id); const g = store.get(s.id); if (g.ok) store.save({ ...g.record, clip: false }); }
    return { ...r, clipKept: kept };
  }
  return r;
}

// ---------- 首頁的卡 ----------
const headline = (rec) => { const M = rec.metrics, ks = { start: ['clearanceSec', 'freq', 'lastSpeed'], flyzone: ['flyTime', 'flySpeed'], pass: ['meanSpeed', 'freq', 'length'] }[rec.mode]; return ks.filter(k => M[k]).map(k => `${METRICS[k].name} ${estText(asEst(M[k]), METRICS[k])}`); };
export function historyCard(store, { onOpen, numbers = true }) {
  const card = h('section', { class: 'card', id: 'sprint-history' });
  const draw = () => {
    card.textContent = '';
    card.append(h('div', { class: 'card-head' }, h('h2', {}, '最近的紀錄'), h('span', { class: 'sub' }, '只存在這台裝置')));
    const list = store.list();
    if (store.readonly) card.append(h('p', { class: 'notice' }, '這是新版程式存的紀錄，這一版只能讀。'));
    if (!list.length) { card.append(h('p', { class: 'fine' }, numbers ? '還沒有紀錄。分析完按「存到紀錄」，數字會存在這台裝置上（不存影片）。' : '還沒有紀錄。要等有數字可以顯示之後才能存。')); return; }
    card.append(h('ul', { class: 'sprint-hist' }, list.slice(0, 10).map((s) => {
      const g = store.get(s.id), rec = g.ok ? g.record : null;
      return h('li', { 'data-id': s.id }, h('span', { class: 'sprint-hist-date' }, fmtDate(s.at)), h('span', { class: 'sprint-hist-text' }, rec ? [`${MODES[rec.mode].name}・${rec.nSteps ?? '—'} 步`, ...headline(rec), ...(rec.demo ? [NOTES.C11] : [])].join('｜') : '這筆紀錄讀不到'),
        h('button', { type: 'button', class: 'btn small ghost', 'data-hist-del': s.id, 'aria-label': `刪除 ${fmtDate(s.at)} 的紀錄` }, '刪除'));
    })), h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'sprint-open-history', onclick: onOpen }, '看時間線')));
  };
  card.addEventListener('click', async (e) => { const b = e.target.closest('[data-hist-del]'); if (!b) return; store.remove(b.dataset.histDel); await deleteClip(b.dataset.histDel); draw(); });
  draw();
  return card;
}

// ---------- 歷史頁 ----------
export function createHistoryView(ctx, store) {
  const host = h('div', { id: 'sprint-timeline' });
  const view = h('section', { id: 'view-sprint-history', class: 'view', 'aria-labelledby': 'sprint-history-title' }, h('h1', { id: 'sprint-history-title', tabindex: '-1' }, '短跑紀錄'), host);
  ctx.registerView('sprint-history', view);
  let mode = null, scale = null;
  function draw() {
    const recs = store.list().map(s => store.get(s.id)).filter(g => g.ok).map(g => g.record).reverse();
    host.textContent = '';
    if (!recs.length) { host.append(h('p', { class: 'card fine' }, '還沒有紀錄。')); return; }
    mode ??= recs[recs.length - 1].mode;
    const mine = recs.filter(r => r.mode === mode);
    const classes = new Set(mine.map(r => scaleClass(r.scale.kind)));
    const sc = scale ?? (classes.has('markers') || !classes.has('height') ? 'markers' : 'height');
    const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': '模式' }, Object.values(MODES).map(m => h('button', { type: 'button', class: 'btn small', 'data-hist-mode': m.id, 'aria-pressed': String(m.id === mode), onclick: () => { mode = m.id; scale = null; draw(); } }, m.name)));
    const pick = h('select', { id: 'sprint-hist-scale' }, [['markers', '標記'], ['height', '身高換算']].map(([v, t]) => h('option', { value: v, selected: v === sc ? true : null }, t)));
    pick.addEventListener('change', () => { scale = pick.value; draw(); });
    host.append(h('div', { class: 'card' }, tabs, h('label', { class: 'field sprint-hist-filter' }, h('span', {}, '長度與速度只看這種比例尺的紀錄'), pick), h('p', { class: 'fine' }, '每個點是一次分析，直線是 ± 誤差。拍法、幀率不同的紀錄不一定能直接比；空心的點是模擬資料。')));
    if (!mine.length) { host.append(h('p', { class: 'card fine' }, '這個模式還沒有紀錄。')); return; }
    const charts = [];
    for (const [k, m] of Object.entries(METRICS)) {
      const rows = mine.filter(r => r.metrics[k] && (m.kind !== 'len' || scaleClass(r.scale.kind) === sc));
      if (!rows.length) continue;
      const el = h('div', { class: 'sprint-chart' });
      host.append(h('section', { class: 'card', 'data-timeline': k, 'data-n': String(rows.length) }, h('div', { class: 'card-head' }, h('h2', {}, `${m.name}${m.unit ? `（${m.unit}）` : ''}`), m.kind === 'len' ? h('span', { class: 'sub' }, `比例尺：${sc === 'height' ? '身高換算' : '標記'}`) : null), el,
        h('p', { class: 'fine sprint-latest' }, '最近一次：', estNode(asEst(rows[rows.length - 1].metrics[k]), m))));
      charts.push(() => errChart(el, { height: 160, label: `${m.name}的時間線`, xLabel: '紀錄（舊 → 新）', xTicks: rows.map((_, i) => i + 1), xGap: 44, xFmt: (v) => { const d = new Date(rows[v - 1].at); return `${d.getMonth() + 1}/${d.getDate()}`; },
        points: rows.map((r, i) => ({ x: i + 1, y: r.metrics[k].value, err: r.metrics[k].err, color: css('--s2') || '#2FAFC0', hollow: r.demo, tip: `${fmtDate(r.at)} ${estText(asEst(r.metrics[k]), m)}（${SCALE_NAME[r.scale.kind]}、${r.fps ? r.fps.toFixed(0) : '—'} fps）` })) }));
    }
    if (!charts.length) host.append(h('p', { class: 'card fine' }, '這個模式的紀錄裡沒有可以畫的數字。'));
    else host.append(h('p', { class: 'fine' }, NOTES.C12 + '。', NOTES.C1));
    for (const f of charts) f();
  }
  return { open() { mode = null; scale = null; ctx.show('sprint-history'); draw(); view.querySelector('h1').focus({ preventScroll: true }); }, draw };
}
