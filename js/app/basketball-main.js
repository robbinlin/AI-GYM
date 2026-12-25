// 籃球投籃的介面入口（規格 docs/swing-sports/SPEC.md 9.4–9.6）。流程與結果頁共用 swing-sport.js／swing-result.js。
// 進球與否：手動標記（每一球「進」「沒進」「不確定」）。自動建議（框選籃框）是規格的選用項目（M6），這一版沒有做。
import { h } from './shared/dom.js';
import { createSwingSport } from './swing-sport.js';
import { fmtMetric } from './swing-result.js';
import { analyzeBasketball, basketballCsv, EVENTS, VIEWS, ALGO } from '../sports/basketball/session.js';
import { METRICS, METRIC } from '../sports/basketball/metrics.js';
import { demoShotRaw } from '../sports/basketball/demo.js';
import { findShots } from '../sports/basketball/shot.js';
import { buildSwingSeries } from '../sports/swing/series.js';
import { bodyScale } from '../sports/swing/plane.js';
import { handFn, speed2 } from '../sports/swing/events.js';
import { JUDGE_MODE } from '../sports/basketball/diagnose.js';

const def = {
  title: '籃球投籃', label: '投籃', metrics: METRICS, events: EVENTS, views: VIEWS, mainEvent: 'REL', maxReps: 10,
  csv: basketballCsv, noRepMsg: '找不到投籃。請確認影片速度（慢動作倍率）有選對、從頭到腳都在畫面裡，而且出手時手有舉過肩膀。',
  noteText: { oneMotion: '一段式出手，沒有明顯的停頓點', apexMid: '最高點用離地與落地的中間' },
  chartTitle: '投籃手手速與事件',
  chartSeries: (S, r) => {
    const U = bodyScale(S, { prefer: 'A' }).U, v = speed2(S, handFn(S, 'one', r.extra.hand), U);
    const a = Math.max(0, r.a), b = Math.min(S.n - 1, r.b), x = [], y = [];
    for (let i = a; i <= b; i++) { x.push(S.t0 + i / S.fps); y.push(v[i]); }
    return { series: [{ name: '手速', color: getComputedStyle(document.documentElement).getPropertyValue('--coral').trim() || '#FF7A59', x, y }], unit: '身高／秒' };
  },
  methodText: (res) => [
    `版本 ${ALGO}，判定模式「${JUDGE_MODE === 'number' ? '只顯示數字' : '判定'}」。沒有偵測球：出手時刻是投籃手（食指根部，看不到時用手腕）速度最快的那一刻，標「估計」。每一球＝一個手速峰值，而且那時手腕高於肩膀（排除運球、傳球）。`,
    '下沉最低：出手前 1.5 秒內兩腳較彎的那隻膝蓋角最小的那一格（正面看改用髖部最低）。定點：下沉到出手之間、手腕高過肩膀時手肘彎最多的那一刻；沒有停頓點時（一段式）改用手腕越過眼睛高度的那一刻。',
    '離地、落地沿用垂直跳的做法（腳的最低點高出地面），跳躍高度用滯空時間換算；最高點是滯空中髖部高度配拋物線的頂點。出手相對最高點、出手在滯空的位置都和慢動作倍率無關以外的部分一樣受幀率影響。',
    '出手時手肘伸得很快，出手時刻差 1 格手肘角就差十幾度，所以「出手時手肘」信心最多「中」。',
    '這一版的重點是每一球是不是一樣（一致性），不是和標準值比。進球與否請在每一球手動標記；標了 5 球以上進、5 球以上沒進，一致性區塊才會分開列平均（不做統計檢定，不推論原因）。',
    '量不到的：球的出手角度、出手速度、旋轉、拋物線；手腕下壓與手指的動作；非投籃手扶球的位置。',
    `這一段影片：視角 ${res.view.declared === 'front' ? '正面' : '側面'}，身高像素 ${Math.round(res.U || 0)} px，人約佔畫面高度的 ${Math.round((res.quality.sizeFrac || 0) * 100)}%。`,
  ],
};

function madeButtons(r, { state, rerun }) {
  const cur = r.tag.made;
  const mk = (val, text) => {
    const b = h('button', { type: 'button', class: 'btn small', 'aria-pressed': cur === val ? 'true' : 'false', 'data-swing-made': String(val) }, text);
    b.addEventListener('click', () => { const made = { ...(state.opts.made || {}) }; if (val == null) delete made[r.key]; else made[r.key] = val; rerun({ ...state.opts, made }); });
    return b;
  };
  return h('div', { class: 'swing-made', role: 'group', 'aria-label': '這一球有沒有進' }, h('span', { class: 'fine' }, `第 ${r.index + 1} 球：`), mk(true, '進'), mk(false, '沒進'), mk(null, '不確定'));
}
function madeTable(res) {
  const g = res.madeGroups;
  if (!g) return null;
  if (!g.show) return h('p', { class: 'fine', 'data-swing': 'made-note' }, `進球標記：進 ${g.made} 球、沒進 ${g.miss} 球、未標 ${g.unknown} 球。兩邊都有 5 球以上才分開列平均。`);
  const tb = h('tbody');
  for (const m of METRICS) { if (!res.metricKeys.includes(m.key)) continue; const row = g.rows[m.key]; if (row.made == null && row.miss == null) continue; tb.append(h('tr', {}, h('th', { scope: 'row' }, m.name), h('td', { class: 'mono' }, fmtMetric(m, row.made)), h('td', { class: 'mono' }, fmtMetric(m, row.miss)))); }
  return h('div', { 'data-swing': 'made-groups' }, h('h3', {}, `進球（${g.made} 球）與沒進（${g.miss} 球）的平均`),
    h('div', { class: 'table-wrap' }, h('table', { class: 'swing-table' }, h('thead', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '進'), h('th', {}, '沒進'))), tb)),
    h('p', { class: 'fine' }, '只列平均，不做統計檢定，也不推論「因為什麼所以沒進」。'));
}

export function createSport(ctx) {
  // manifest 還是 planned 時（平台不會載入；只有測試把它改成 beta 時才會走到下面），維持樁檔的行為與文字。
  // 見 docs/swing-sports/PLATFORM_REQUESTS.md 第 1 項：平台的測試改好之後，manifest 改成 beta 就會用完整的流程。
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('籃球投籃還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() {} };
  }
  return createSwingSport(ctx, {
    id: 'basketball', title: '籃球投籃', label: '投籃', views: VIEWS, def,
    analyze: (raw, opts, st) => analyzeBasketball(raw, { ...opts, heightM: st?.heightM }),
    demoRaw: (st) => demoShotRaw(st.view === 'front' ? 'front' : 'side'),
    detect: (raw30, st) => {
      const S = buildSwingSeries(raw30);
      if (!S.n) return [];
      const U = bodyScale(S, { prefer: 'A' }).U;
      return findShots(S, { U, declared: st.view, hand: st.hand || null }).reps.map(r => r.events.REL?.t).filter(Number.isFinite);
    },
    window: () => ({ pre: 1.8, post: 1.2 }),
    tips: ['側面：站在投籃手那一側，鏡頭垂直於投籃方向，拍到全身（跳起來時頭也在畫面裡）。正面（籃框下方或後方對著投籃的人）只多量手肘外張。', '同一個位置連續投 5–10 球，比較每一球是不是一樣。'],
    homeNote: (st) => (st.view === 'front' ? '正面量：出手高度、定點高度、出手相對最高點、手肘外張。膝蓋與手臂角度要從側面拍。' : '側面量：下沉、定點、出手時的手肘與膝蓋、手臂仰角、出手相對最高點、跳躍高度。'),
    extraRep: (r, x) => madeButtons(r, x),
    extraConsistency: (res) => madeTable(res),
  });
}
export { METRIC };
