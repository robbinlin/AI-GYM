// 短跑的兩支影片對照（docs/sprint/SPEC_V2.md 9.3）。只能比同一種模式；結論只有四種中性用語（數字變大／變小／差不多／無法判定）。
import { h } from './shared/dom.js';
import { createCompareView } from './shared/compare-view.js';
import { verdict, neutralLabel } from '../sports/shared/compare.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { MODES } from '../sports/sprint/modes.js';
import { METRICS, SCALE_NAME, NOTES, estText, errDigits } from '../sports/sprint/export.js';
import { asEst, clipPane, getClip, fmtDate } from './sprint-history.js';

const med = (a) => { const b = a.slice().sort((x, y) => x - y), k = b.length >> 1; return b.length ? (b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2) : NaN; };
const KEYS = { start: ['clearanceSec', 'freq', 'length', 'stepSpeed', 'contact', 'flight', 'tdDist'], flyzone: ['flyTime', 'flySpeed', 'freq', 'length', 'stepSpeed', 'contact', 'flight', 'tdDist', 'duty', 'fcRatio'], pass: ['freq', 'length', 'stepSpeed', 'contact', 'flight', 'tdDist', 'duty', 'fcRatio'] };

/** 數字表（純函式）。A、B：兩筆 v2 紀錄（之前、這次）。回傳 [{ key, name, a, b, code, verdict, note }]。 */
export function compareRows(A, B) {
  const read = (R, k) => { const s = R.steps[k], m = R.metrics[k]; return s?.v.length ? { v: s.v, err: med(s.e) } : m ? { v: [m.value], err: m.err ?? 0 } : null; };
  return KEYS[B.mode].map((k) => {
    const M = METRICS[k], a = read(A, k), b = read(B, k);
    const text = (x, R) => (!x ? '—' : x.v.length > 1 ? estText(asEst({ value: med(x.v), err: x.err, level: levelOf(R, k) }), M) : estText(asEst(R.metrics[k] || { value: x.v[0], err: x.err, level: 'estimate' }), M));
    const row = { key: k, name: M.name, a: nb(text(a, A)), b: nb(text(b, B)) };
    const no = (note) => ({ ...row, code: 'unknown', verdict: neutralLabel('unknown'), note });
    if (!a || !b) return no(!a && !b ? '兩支都沒有這個數字' : `${a ? '這次' : '之前'}沒有這個數字`);
    if (A.source !== B.source) return no('姿勢來源不同');
    if (M.kind === 'len' && A.scale.kind !== B.scale.kind) return no(`比例尺來源不同（${SCALE_NAME[A.scale.kind]}／${SCALE_NAME[B.scale.kind]}）`);
    if (M.kind === 'time' && A.fpsBand !== B.fpsBand) return no('幀率分級不同');
    const v = verdict(a.v, b.v, { mode: 'neutral', noiseFloor: Math.hypot(a.err, b.err), fewN: 1 }), d = errDigits(v.M, M.digits);
    return { ...row, code: v.code, verdict: neutralLabel(v.code), note: `相差 ${fmtNum(Math.abs(v.delta), d)}${M.unit ? ' ' + M.unit : ''}，分得出來的界線是 ${fmtNum(v.M, d)}` };
  });
}
/** 「±」和誤差不斷開（手機的欄位很窄，只能在「±」前面換行）。 */
const nb = (t) => String(t).replace('± ', '±\u00a0');
const levelOf = (R, k) => R.metrics[k]?.level || 'estimate';

export function createCompareView2(ctx, store) {
  const body = h('div', { id: 'sprint-compare-body' }), sel = h('select', { id: 'sprint-compare-pick' }), note = h('p', { class: 'fine', id: 'sprint-compare-note', role: 'status' });
  const back = h('button', { type: 'button', class: 'btn', id: 'sprint-compare-back' }, '回到結果');
  const view = h('section', { id: 'view-sprint-compare', class: 'view', 'aria-labelledby': 'sprint-compare-title' }, h('h1', { id: 'sprint-compare-title', tabindex: '-1' }, '兩支影片對照'),
    h('div', { class: 'card' }, h('label', { class: 'field' }, h('span', {}, '和哪一次比（只能比同一種模式）'), sel), note), h('div', { class: 'card' }, body), h('div', { class: 'actions' }, back));
  ctx.registerView('sprint-compare', view);
  let cv = null, cur = null, gen = 0;
  back.addEventListener('click', () => { close(); ctx.show('sprint-result'); });
  sel.addEventListener('change', () => draw());
  async function draw() {
    const my = ++gen; cv?.destroy(); cv = null; body.textContent = '';
    const g = sel.value ? store.get(sel.value) : null;
    if (!g?.ok) return;
    const A = g.record, B = cur.rec, raw = A.clip ? await getClip(A.id) : null;
    if (my !== gen) return;
    const rows = compareRows(A, B);
    const pa = raw && clipPane(raw, `之前（${fmtDate(A.at)}）`), pb = cur.clip && clipPane(cur.clip, '這次');
    const keys = pa && pb ? Object.keys(pa.anchors).filter(k => k in pb.anchors) : [];
    if (keys.length) cv = createCompareView(body, { panes: [pa, pb], anchors: keys.map(k => ({ key: k, name: pa.names[k] })), rows, columns: ['項目', '之前', '這次', '結論'] });
    else body.append(h('p', { class: 'fine', id: 'sprint-compare-noclip' }, '那一次的動作片段沒有留下來（裝置上只留最近 20 次），只比數字。'), h('div', { class: 'table-wrap' }, h('table', { class: 'cmpv-table' }, h('thead', {}, h('tr', {}, ['項目', '之前', '這次', '結論'].map(t => h('th', {}, t)))), h('tbody', {}, rows.map(r => h('tr', {}, h('td', {}, r.name), h('td', {}, r.a), h('td', {}, r.b), h('td', {}, r.verdict, h('div', { class: 'fine' }, r.note))))))));
    body.append(h('p', { class: 'fine' }, `兩邊停在同一次著地或離地，再一起逐格前後看。結論只看兩次的差有沒有超過誤差。數字是各步的中位數（整段只有一個數字的除外）。片段只有關節點，沒有影片。${NOTES.C12}。`));
  }
  function close() { gen++; cv?.destroy(); cv = null; body.textContent = ''; }
  return {
    /** now：{ rec（這次的紀錄格式，不用先存）, clip, id（已經存過的話） }。 */
    async open(now) {
      cur = now; sel.textContent = ''; close();
      const list = store.list().filter(s => s.id !== now.id);
      for (const s of list) { const ok = s.mode === now.rec.mode; sel.append(h('option', { value: s.id, disabled: ok ? null : true }, `${fmtDate(s.at)} ${MODES[s.mode]?.name || ''}${s.demo ? `（${NOTES.C11}）` : ''}${ok ? '' : '：模式不同，不能比'}`)); }
      const first = list.find(s => s.mode === now.rec.mode);
      sel.value = first?.id ?? ''; sel.disabled = !first;
      note.textContent = first ? '' : `還沒有其他「${MODES[now.rec.mode].name}」的紀錄。先把另一支影片分析完、存到紀錄，再回來對照。`;
      ctx.show('sprint-compare'); view.querySelector('h1').focus({ preventScroll: true });
      await draw();
    },
    close, get state() { return cv?.state ?? null; },
  };
}
