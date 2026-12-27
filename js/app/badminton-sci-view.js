// 羽球分析頁的運科區塊（docs/badminton/SCIENCE_SPEC.md B.1–B.5、D.2）：「爆發力代理指標（不是力）」「跳躍」（含事件清單）、
// 「移動（每局／每回合）」「負荷摘要」。數字全部來自核心（sci-*.js），每個估計值都用 estEl（「估計」與 ±，可展開公式、輸入、依據）。
// 隱藏的指標（第一步加速度、分腿墊步、手腕速度、膝角）不出現任何數字或欄名。遠端球員的姿勢類指標不顯示。
// 體重、RPE 是選填、只存在這台裝置（localStorage，不寫進比賽紀錄，所以匯出 JSON 也不會帶出去）。
import { jumpSummary, jumpHeightOf, flightHeightEst, counted } from '../sports/badminton/sci-jump.js';
import { startDelaySummary, firstStepSummary, lungeSummary, baseDistSummary, backToBaseSummary } from '../sports/badminton/sci-footwork.js';
import { distGames, loadSummary, nearCodes } from '../sports/badminton/sci-load.js';
import { setEventOk, nudgeEvent } from '../sports/badminton/sci-events.js';
import { playerName } from '../sports/badminton/sci-facts.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { estEl } from './shared/estimate-view.js';
import { h, clock, PLAYER_COLOR } from './badminton-dom.js';

export const FORCE_TITLE = '爆發力代理指標（不是力）';
export const FORCE_STATEMENT = '單一手機鏡頭量不到地面反作用力、發力率、關節力矩與肌肉發力；那需要測力板或動作捕捉。以下是由時間與位置換算的代理量。';
export const FPS_NOTE = '25 fps 的影片能給的是「起跳 2 次、約 30 ± 7 cm」這種粗的數字；要到公分等級得用 60 fps 以上。';
/** B.5：單一手機鏡頭給不了的（說明文字，不是欄位）。 */
export const CANNOT = [
  ['地面反作用力、發力率、左右腳不對稱、關節力矩', '影片裡沒有力', '測力板、逆動力學'],
  ['球速、拍頭速度', '沒有追蹤球與球拍；即使追到球也只有 2D 投影', '雷達測速，或多機位＋高幀率'],
  ['球的真實 3D 軌跡、落點公分級位置', '單鏡頭缺深度', '多機位'],
  ['遠端球員的關節角、跳躍、跨步', '畫面太小', '第二台機位放在另一端'],
  ['端線視角下的關節角度、軀幹前傾、手部速度', '動作沿著視線方向', '側面機位、≥ 120 fps'],
  ['心率、能量消耗、乳酸', '沒有感測器', '心率帶等'],
  ['傷害風險、疲勞判定', '這個工具不做', '—'],
];

const KEY = (id) => `motionlab.badminton.sci.${id}`;
/** 這場比賽的選填輸入（只在這台裝置）：{ bodyMass:{ 代碼: kg }, rpe, minutes }。 */
export function loadInputs(matchId) { try { const o = JSON.parse(localStorage.getItem(KEY(matchId)) || 'null'); return o && typeof o === 'object' ? { bodyMass: o.bodyMass || {}, rpe: o.rpe ?? null, minutes: o.minutes ?? null } : { bodyMass: {}, rpe: null, minutes: null }; } catch { return { bodyMass: {}, rpe: null, minutes: null }; } }
export function saveInputs(matchId, o) { try { localStorage.setItem(KEY(matchId), JSON.stringify(o)); } catch { /* 存不了：只影響這一次 */ } }

const sec = (id, title, sub, ...kids) => h('section', { class: 'card bm-sec', id: `bm-sec-${id}` }, h('div', { class: 'card-head' }, h('h2', {}, title), sub ? h('span', { class: 'sub' }, sub) : null), ...kids);
const ev = (e, unit, digits = 0, name = '', scale = 1) => {
  if (!e || e.level === 'hidden') return h('span', { class: 'est est-na' }, e?.reason || '—');
  if (scale !== 1 && e.show) return estEl({ ...e, value: e.value * scale, err: e.err * scale }, { unit, digits, name });
  return estEl(e, { unit, digits, name }) || h('span', { class: 'dim' }, '—');
};
const naOf = (e) => !e || e.level === 'hidden' || !e.show;
const reasonText = (e) => e?.reason || '—';
/**
 * 一格裡有幾個子數字（整合審查：同一句「自動找到 n 次…」在一格裡重複）。parts：[{ label, e, unit, digits, name, scale }]。
 * 全部不顯示而且原因相同 → 只寫一次原因（不加子標題）；否則一個子數字一行，原因和同一格前面重複的不再寫。
 */
/** 不顯示的子數字裡，原因和同一格另一個相同（前面的）或被另一個包含（「確認後才計入」⊂「自動找到 2 次跨步，確認後才計入」）的那幾個的索引。 */
export function redundantNa(es) {
  const skip = new Set();
  es.forEach((e, i) => {
    if (!naOf(e)) return;
    const r = reasonText(e);
    es.forEach((o, j) => { if (j === i || !naOf(o)) return; const q = reasonText(o); if ((q === r && j < i) || (q !== r && q.includes(r))) skip.add(i); });
  });
  return skip;
}
export function subList(parts) {
  const skip = redundantNa(parts.map(p => p.e));
  const kept = parts.filter((_, i) => !skip.has(i));
  if (kept.length === 1 && naOf(kept[0].e)) return [ev(kept[0].e)];
  const out = [];
  for (const p of kept) {
    out.push(h('div', { class: 'bm-sub' }, p.label ? h('span', { class: 'bm-sub-k', style: 'color:var(--muted);font-family:var(--font-body)' }, `${p.label} `) : null, ev(p.e, p.unit, p.digits, p.name || p.label, p.scale)));
  }
  return out;
}
/** 跨步次數：「3 次（前場 2 次）」一行；沒有確認過的 → 只寫一次原因，不寫前場。 */
function countWithFront(count, front) {
  if (naOf(count)) return [ev(count, '次')];
  // 有確認過的跨步、但前場一次也沒有：前場的原因（「自動找到 n 次…」）是全部跨步的，不搬過來
  const tail = naOf(front)
    ? h('small', { class: 'fine' }, '（前場：已確認的裡沒有）')
    : h('span', { class: 'bm-front' }, front.level === 'measure' ? `（前場 ${fmtNum(front.value, 0)} 次）` : `（前場 ${fmtNum(front.value, 0)} ± ${fmtNum(front.err, 0)} 次，估計）`);
  return [h('span', { class: 'bm-line', style: 'display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:0 2px' }, ev(count, '次'), tail)];
}
const numIn = (o) => h('input', { type: 'number', inputmode: 'decimal', min: o.min, max: o.max, step: o.step || 'any', value: o.value ?? '', id: o.id, 'aria-label': o.label, style: 'width:6.5em', onchange: (e) => { const v = e.target.value === '' ? null : Number(e.target.value); o.onChange(Number.isFinite(v) && v >= o.min && v <= o.max ? v : null); } });

/**
 * 分析頁的運科區塊。app：{ match, commit(m), seek(t)?, isDemo() }。onChange：輸入（體重、RPE）改了以後要重畫。回傳 [section…]。
 */
export function sciSections(app, onChange) {
  const m = app.match;
  const inputs = loadInputs(m.id);
  const setIn = (patch) => { const o = { ...loadInputs(m.id), ...patch }; saveInputs(m.id, o); onChange?.(); };
  const codes = nearCodes(m);
  const sciCodes = codes.filter(c => (m.sci?.meta?.coverage?.[c] || []).length || (m.sci?.jumps || []).some(e => e.player === c));
  const name = (c) => playerName(m, c);
  const out = [];

  // ---------- 爆發力代理指標（不是力） ----------
  const fk = [h('p', { class: 'bm-force-statement', id: 'bm-force-statement' }, FORCE_STATEMENT)];
  if (!m.sci) fk.push(h('p', { class: 'fine' }, '這場沒有「運科細看」的資料：起跳功率、啟動延遲、第一步、跨步要在自動分析的檢查畫面做「運科細看（近端球員）」之後才有。'));
  for (const c of sciCodes) {
    const J = jumpSummary(m, c, { bodyMassKg: inputs.bodyMass[c] });
    const S = startDelaySummary(m, c), F = firstStepSummary(m, c), L = lungeSummary(m, c);
    const bmField = h('label', { class: 'field', style: 'display:inline-flex;gap:6px;align-items:center' }, h('span', {}, '體重（kg，選填）'),
      numIn({ id: `bm-bm-${c}`, min: 20, max: 250, step: 0.5, value: inputs.bodyMass[c], label: `${name(c)}的體重（kg）`, onChange: (v) => { const bm = { ...loadInputs(m.id).bodyMass }; if (v == null) delete bm[c]; else bm[c] = v; setIn({ bodyMass: bm }); } }),
      h('small', { class: 'fine' }, '只存在這台裝置，不寫進比賽紀錄。'));
    fk.push(h('h3', { style: `color:${PLAYER_COLOR[c] || 'inherit'}` }, name(c)),
      h('dl', { class: 'kv bm-force-kv' },
        h('dt', {}, '起跳功率（等效垂直跳，代理量）'), h('dd', { 'data-k': 'jumpPower' }, ev(J.power, 'W', 0, '起跳功率'), J.powerKg?.show ? h('span', { class: 'fine' }, `　每公斤 ${fmtNum(J.powerKg.value, 1)} ± ${fmtNum(J.powerKg.err, 1)} W／kg（估計）`) : null,
          h('br'), h('small', { class: 'fine' }, '最高一跳的高度由站立垂直跳的公式（Sayers et al. 1999）換算；套用在殺球起跳是外推，不是量到的力或功率。')),
        h('dt', {}, '啟動延遲（中位數，不是反應時間）'), h('dd', { 'data-k': 'startDelay' }, ev(S.value, '秒', 2, '啟動延遲'), S.iqr && S.value.show ? h('span', { class: 'fine' }, `　四分位距 ${fmtNum(S.iqr[0], 2)}–${fmtNum(S.iqr[1], 2)} 秒（${S.n} 次）`) : null),
        h('dt', {}, '第一步位移（啟動後 0.5 秒）'), h('dd', { 'data-k': 'firstStep' }, ...subList([{ label: '位移', e: F.value, unit: 'm', digits: 2, name: '第一步位移' }, { label: '平均速度', e: F.speed, unit: 'm/s', digits: 1, name: '第一步平均速度' }])),
        h('dt', {}, '跨步次數（已確認，下限；前場）'), h('dd', { 'data-k': 'lungeCount' }, ...countWithFront(L.count, L.front)),
        h('dt', {}, '跨步深度（中位數）'), h('dd', { 'data-k': 'lungeDepth' }, ...subList([{ label: '步幅', e: L.stride, unit: 'm', digits: 2 }, { label: '髖下降', e: L.hipDrop, unit: 'cm', digits: 0 }, { label: '髖下降比例', e: L.hipDropPct, unit: '%', digits: 0 }]))),
      !(inputs.bodyMass[c] > 0) ? bmField : h('p', { class: 'fine' }, `體重 ${inputs.bodyMass[c]} kg（只在這台裝置）`, h('button', { type: 'button', class: 'btn small ghost', onclick: () => { const bm = { ...loadInputs(m.id).bodyMass }; delete bm[c]; setIn({ bodyMass: bm }); } }, '清除')));
  }
  for (const c of codes.filter(x => !sciCodes.includes(x))) fk.push(h('p', { class: 'fine' }, `${name(c)}：${m.sci ? '遠端球員（畫面太小）或沒有細看，姿勢類的代理量不顯示。' : '沒有細看。'}`));
  fk.push(h('details', { class: 'bm-cannot' }, h('summary', {}, '單一手機鏡頭給不了的'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table' }, h('thead', {}, h('tr', {}, h('th', {}, '量不到'), h('th', {}, '原因'), h('th', {}, '需要什麼'))), h('tbody', {}, ...CANNOT.map(r => h('tr', {}, ...r.map(x => h('td', {}, x)))))))));
  out.push(sec('force', FORCE_TITLE, '近端球員；遠端不算', ...fk));

  // ---------- 跳躍（含事件清單） ----------
  if (m.sci) {
    const jk = [h('p', { class: 'fine', id: 'bm-jump-fps-note' }, FPS_NOTE, `這場細看的幀率是 ${m.sci.fps} fps。高度假設起跳與落地姿勢相同；殺球落地多半不同，可能高估。沒有對照跳墊或測力板。`)];
    for (const c of sciCodes) {
      const J = jumpSummary(m, c, { bodyMassKg: inputs.bodyMass[c] });
      jk.push(h('h3', { style: `color:${PLAYER_COLOR[c] || 'inherit'}` }, name(c)),
        h('dl', { class: 'kv' }, h('dt', {}, '起跳次數（已確認，下限）'), h('dd', { 'data-k': 'jumpCount' }, ev(J.count, '次')), h('dt', {}, '其中起跳殺球'), h('dd', {}, ev(J.smash, '次')),
          h('dt', {}, '高度（中位數）'), h('dd', { 'data-k': 'jumpHeight' }, ev(J.median, 'cm', 0, '跳躍高度中位數', 100)), h('dt', {}, '高度（最高）'), h('dd', {}, ev(J.max, 'cm', 0, '最高的跳躍', 100))));
    }
    const rows = (m.sci.jumps || []).map((e, i) => ({ e, i })).filter(x => sciCodes.includes(x.e.player));
    const methodName = { flight: '滯空法', hip: '髖部上升' };
    const tb = rows.map(({ e, i }) => {
      const H = jumpHeightOf(e, e.fps || m.sci.fps);
      const status = e.ok === true ? '已確認' : e.ok === false ? '已否決' : '自動，未確認';
      const btn = (label, fn, extra = {}) => h('button', { type: 'button', class: 'btn small', ...extra, onclick: () => app.commit(fn()) }, label);
      return h('tr', { 'data-jumpev': String(i), class: e.ok === false ? 'dim' : '' },
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', onclick: () => app.seek?.(e.tTo) }, clock(e.tTo))),
        h('td', {}, name(e.player)), h('td', { class: 'mono' }, `${fmtNum(e.tf, 2)} ± ${fmtNum(e.sdTf, 2)} 秒`),
        h('td', {}, H.main.show ? estEl({ ...H.main, value: H.main.value * 100, err: H.main.err * 100 }, { unit: 'cm', digits: 0, name: '這一跳的高度' }) : h('span', { class: 'est est-na' }, H.main.reason),
          H.main.show ? h('small', { class: 'fine' }, ` ${methodName[H.method]}`) : null,
          // 幾何法只當對照（不一致時也只列出來，不進中位數、最高與功率）
          H.main.show && H.method === 'flight' && H.hip.show && !H.inconsistent ? h('small', { class: 'fine' }, `（對照：髖部上升 ${fmtNum(H.hip.value * 100, 0)} ± ${fmtNum(H.hip.err * 100, 0)} cm）`) : null,
          H.inconsistent ? h('small', { class: 'bm-small' }, `兩種方法不一致（滯空法 ${fmtNum(H.flight.value * 100, 0)}、髖部 ${fmtNum(H.hip.value * 100, 0)} cm）：不列入統計`) : null, e.nudged ? h('small', { class: 'fine' }, ' 邊界人工修正過：只用滯空法') : null, H.bent ? h('small', { class: 'fine' }, ' 落地屈膝：可能高估') : null),
        h('td', {}, e.smash ? '是' : '—'), h('td', {}, e.shotNo ? `第 ${e.shotNo} 拍` : '—'), h('td', { 'data-status': status }, status),
        h('td', { class: 'bm-ev-actions' },
          btn('確認', () => setEventOk(m, 'jumps', i, true), { 'data-act': 'ok' }), btn('否決', () => setEventOk(m, 'jumps', i, false), { 'data-act': 'reject' }), btn('復原', () => setEventOk(m, 'jumps', i, null), { 'data-act': 'reset' }),
          btn('起跳 −1 格', () => nudgeEvent(m, 'jumps', i, 'to', -1), { 'data-act': 'to-' }), btn('起跳 +1 格', () => nudgeEvent(m, 'jumps', i, 'to', 1), { 'data-act': 'to+' }),
          btn('落地 −1 格', () => nudgeEvent(m, 'jumps', i, 'land', -1), { 'data-act': 'land-' }), btn('落地 +1 格', () => nudgeEvent(m, 'jumps', i, 'land', 1), { 'data-act': 'land+' })));
    });
    jk.push(h('h3', {}, '每一跳'), rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-jump-table' }, h('thead', {}, h('tr', {}, ...['時刻', '球員', '滯空', '高度', '起跳殺球', '對應', '狀態', ''].map(x => h('th', {}, x)))), h('tbody', {}, ...tb)))
      : h('p', { class: 'fine' }, '細看的回合裡沒有找到起跳。'),
    h('p', { class: 'fine' }, '否決的不列入任何統計；確認過的那一筆算量測。修改可以在標記畫面用「復原」撤回。'));
    // 跨步清單（確認／否決）
    const lrows = (m.sci.lunges || []).map((e, i) => ({ e, i })).filter(x => sciCodes.includes(x.e.player));
    if (lrows.length) jk.push(h('h3', {}, '每一次跨步'), h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-lunge-table' },
      h('thead', {}, h('tr', {}, ...['時刻', '球員', '步幅', '髖下降', '前場', '狀態', ''].map(x => h('th', {}, x)))),
      h('tbody', {}, ...lrows.map(({ e, i }) => h('tr', { 'data-lunge': String(i), class: e.ok === false ? 'dim' : '' },
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', onclick: () => app.seek?.(e.t) }, clock(e.t))), h('td', {}, name(e.player)),
        h('td', { class: 'mono' }, `${fmtNum(e.stride, 2)} ± ${fmtNum(e.sdStride, 2)} m`), h('td', { class: 'mono' }, `${fmtNum(e.hipDrop * 100, 0)} ± ${fmtNum((e.sdHipDrop || 0) * 100, 0)} cm`), h('td', {}, e.netDist <= 3 ? '是' : '—'),
        h('td', {}, e.ok === true ? '已確認' : e.ok === false ? '已否決' : '自動，未確認'),
        h('td', {}, h('button', { type: 'button', class: 'btn small', onclick: () => app.commit(setEventOk(m, 'lunges', i, true)) }, '確認'), h('button', { type: 'button', class: 'btn small', onclick: () => app.commit(setEventOk(m, 'lunges', i, false)) }, '否決'), h('button', { type: 'button', class: 'btn small', onclick: () => app.commit(setEventOk(m, 'lunges', i, null)) }, '復原'))))))));
    out.push(sec('jumps', '跳躍', '近端球員；兩腳同時離地 ≥ 0.12 秒', ...jk));
  }

  // ---------- 移動（每局／每回合） ----------
  if (codes.length) {
    const mk = [h('p', { class: 'fine' }, '只算近端時段（遠端信心低，不加總）。有細看的回合用原始幀率的腳點，其餘用自動分析的位置（約每 0.24 秒一筆，± 比較大）。')];
    for (const c of codes) {
      const D = distGames(m, c);
      const B = baseDistSummary(m, c), BB = backToBaseSummary(m, c);
      mk.push(h('h3', { style: `color:${PLAYER_COLOR[c] || 'inherit'}` }, name(c)),
        h('dl', { class: 'kv' },
          h('dt', {}, '整場（近端時段）'), h('dd', { 'data-k': 'distMatch' }, ev(D.match, 'm')),
          ...D.games.flatMap(g => [h('dt', {}, `第 ${g.game} 局`), h('dd', { 'data-k': 'distGame' }, ev(g.dist, 'm'))]),
          h('dt', {}, '每回合（中位數）'), h('dd', { 'data-k': 'distRally' }, ev(D.perRallyMedian, 'm', 1)),
          h('dt', {}, '對方擊球時離半場中心（中位數）'), h('dd', { 'data-k': 'baseDist' }, ev(B.value, 'm', 1, '離中心距離'), B.suggested && B.value.show ? h('span', { class: 'bm-small' }, '建議') : null),
          h('dt', {}, '離個人基準點（中位數）'), h('dd', {}, ev(B.personal, 'm', 1, '離個人基準點')),
          h('dt', {}, '回位比例（≤ 1.0 m）'), h('dd', { 'data-k': 'backToBase' }, ev(BB.ratio, '', 2, '回位比例')),
          h('dt', {}, '回位時間（中位數）'), h('dd', {}, ev(BB.time, '秒', 2, '回位時間'), BB.notBack ? h('span', { class: 'fine' }, `　未回位 ${BB.notBack} 次`) : null)),
        h('details', {}, h('summary', {}, '每回合的距離'), h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table' }, h('thead', {}, h('tr', {}, h('th', {}, '回合'), h('th', {}, '局'), h('th', {}, '近端距離'), h('th', {}, '來源'))),
          h('tbody', {}, ...D.perRally.map(x => h('tr', {}, h('td', {}, x.id), h('td', {}, String(x.game)), h('td', {}, x.far && !x.near.show && x.near.value == null ? h('span', { class: 'est est-na' }, '遠端（信心低，不加總）') : ev(x.near, 'm', 1)), h('td', { class: 'fine' }, x.src === 'hi' ? '細看' : x.src === 'track' ? '自動分析的位置' : '—'))))))));
    }
    out.push(sec('movepr', '移動（每局／每回合）', '近端時段', ...mk));
  }

  // ---------- 負荷摘要（只有分析頁這一張表；B.4 的「總結卡一頁」這一輪沒有做，見規格的實作紀錄） ----------
  const S = loadSummary(m, { rpe: inputs.rpe, minutes: inputs.minutes, bodyMass: inputs.bodyMass });
  const cellEl = (c) => (c.scale ? ev(c.value, c.unit, c.digits, '', c.scale) : ev(c.value, c.unit, c.digits));
  // 一列有幾格時，不顯示的原因和同一列前面重複的不再寫
  const cellsEl = (cells) => { const skip = redundantNa(cells.map(c => c.value)); const out = []; cells.forEach((c, i) => { if (skip.has(i)) return; if (out.length) out.push('　'); out.push(cellEl(c)); }); return out; };
  const tbody = S.rows.map(r => h('tr', { 'data-row': r.key }, h('th', { scope: 'row' }, r.code ? `${name(r.code)}：${r.label.trim()}` : r.label), h('td', {}, ...cellsEl(r.cells)), h('td', { class: 'fine' }, r.cells.map(c => (c.suggested ? '自動，未確認' : { measure: '量測', estimate: '估計', hidden: '隱藏' }[c.value.level])).join('／'))));
  out.push(sec('loadsum', '負荷摘要', '每一格都標了等級', h('p', { class: 'fine' }, S.note),
    h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-loadsum' }, h('thead', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '數值'), h('th', {}, '等級'))), h('tbody', {}, ...tbody))),
    h('div', { class: 'bm-rpe', style: 'display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:8px' },
      h('label', {}, '自覺強度 RPE（0–10，選填） ', numIn({ id: 'bm-rpe', min: 0, max: 10, step: 0.5, value: inputs.rpe, label: '自覺強度 RPE', onChange: (v) => setIn({ rpe: v }) })),
      h('label', {}, '時間（分鐘） ', numIn({ id: 'bm-rpe-min', min: 1, max: 600, step: 1, value: inputs.minutes, label: '時間（分鐘）', onChange: (v) => setIn({ minutes: v }) })),
      h('small', { class: 'fine' }, '主觀量表（Foster et al. 2001），不是影片算的；只存在這台裝置。'))));
  return out;
}
export { counted, flightHeightEst };
