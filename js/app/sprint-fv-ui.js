// 短跑的「由分段時間計算力—速度」卡（docs/sprint/SPEC_V2.md 第 7 節、9.1 第 10 項）。只用使用者輸入的分段時間，和影片的結果分開；影片的數字不會帶進來。
import { h } from './shared/dom.js';
import { gateInfo, gateEst } from '../sports/sprint/gates.js';
import { fvFromSplits, FV_DEFAULTS } from '../sports/sprint/fv.js';
import { NOTES } from '../sports/sprint/export.js';
import { estNode } from './sprint-result.js';

const ROWS = [['F0', '速度為 0 時的水平力（F0）', 'N/kg', 2], ['V0', '力為 0 時的速度（V0）', 'm/s', 2], ['Pmax', '水平功率的峰值（Pmax）', 'W/kg', 1], ['Sfv', '力—速度的斜率（Sfv）', 'N·s/m/kg', 3], ['RFmax', '水平分力比例的最大值（RFmax）', '%', 1], ['DRF', '水平分力比例隨速度的變化（DRF）', '%·s/m', 1]];
/** 時間是怎麼開始算的：選錯的話 F0 會高估 70–100 %，± 看不出來，所以一定要選。 */
export const CLOCKS = {
  move: ['第一個動作', '計時從身體第一個動作開始（例如手機影片、放開按鈕）。時間從這一刻算，距離從起跑線算。'],
  gate: ['第一道光柵', '計時從身體通過第一道光柵開始。時間和距離都從第一道光柵算；起跑位置到光柵的那一段由模型補上。'],
  reaction: ['鳴槍（含反應時間）', '計時從鳴槍開始，時間裡有反應時間，會先扣掉。距離從起跑線算。'],
};
/** 固定寫在 C10 旁邊。 */
export const FV_LIMIT = '兩次的結果相差不到約 15 %，就分不出是真的不同還是誤差：± 裡大部分是模型本身的誤差，再測幾次也不會變小。';
/** 輸入（文字）→ 結果（純函式）。回傳 { hidden } 或 { reason } 或 { ests }。 */
export function fvCompute(inp, ctx) {
  const g = gateInfo('fvSplits', ctx);
  if (g.level === 'hidden') return { hidden: g.reason };
  const n = (v) => (v === '' || v == null ? NaN : Number(v)), pos = (v) => (n(v) > 0 ? n(v) : null);
  // 填了但超出範圍：說範圍，不說「請填」
  const out = (v, [a, b]) => Number.isFinite(n(v)) && (n(v) < a || n(v) > b);
  if (inp.clock === 'gate' && out(inp.setbackM, FV_DEFAULTS.setbackM)) return { reason: `起跑位置到第一道光柵的距離要在 ${FV_DEFAULTS.setbackM.join('–')} 公尺之間` };
  const need = [pos(inp.massKg) ? '' : '體重', pos(inp.heightCm) ? '' : '身高', inp.clock === 'gate' && !(n(inp.setbackM) >= 0) ? '起跑位置到第一道光柵的距離' : '', inp.clock === 'reaction' && !pos(inp.reactionSec) ? '反應時間' : ''].filter(Boolean);
  if (need.length) return { reason: `填${need.join('、')}後顯示` };
  if (inp.clock === '') return { reason: '先選這些時間是怎麼開始算的' };
  const rows = inp.splits.filter(s => n(s.m) > 0 && n(s.t) > 0).map(s => ({ m: n(s.m), t: n(s.t), ...(pos(s.sd) ? { sd: n(s.sd) } : {}) })).sort((a, b) => a.m - b.m);
  if (rows.length < 3) return { reason: '至少要 3 個分段（距離與時間）' };
  if (rows.some((s, i) => i && (s.m === rows[i - 1].m || s.t <= rows[i - 1].t))) return { reason: '距離越遠、時間要越長，請檢查分段' };
  const r = fvFromSplits(rows, { massKg: n(inp.massKg), heightM: n(inp.heightCm) / 100, ...(inp.clock ? { clock: inp.clock, setbackM: n(inp.setbackM), reactionSec: n(inp.reactionSec) } : {}), ...(Number.isFinite(n(inp.tempC)) ? { tempC: n(inp.tempC) } : {}), ...(pos(inp.pressTorr) ? { pressTorr: n(inp.pressTorr) } : {}) });
  if (!r.ok) return { reason: r.reason || '這組分段算不出來' };
  return { ests: Object.fromEntries(ROWS.map(([k]) => [k, gateEst('fvSplits', ctx, r[k])])) };
}
export function renderFv(host, { tier, source, heightM, massKg }) {
  host.textContent = '';
  const ctx = { tier, source }, out = h('div', { id: 'sprint-fv-out', role: 'status' });
  const box = h('details', { class: 'sprint-fv' }, h('summary', {}, h('h2', {}, '由分段時間計算力—速度')), h('p', { class: 'fine', id: 'sprint-c10' }, NOTES.C10));
  host.append(box);
  if (gateInfo('fvSplits', ctx).level === 'hidden') { box.append(h('p', { class: 'fine', id: 'sprint-fv-hidden' }, gateInfo('fvSplits', ctx).reason + '。')); return; }
  const num = (k, label, o = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { 'data-fv': k, type: 'number', inputmode: 'decimal', step: 'any', ...o }));
  const row = (i) => h('div', { class: 'sprint-fv-row' }, num(`m${i}`, `分段 ${i + 1} 距離（m）`, { placeholder: String([10, 20, 30, 40, 50][i]) }), num(`t${i}`, '時間（秒）', { step: '0.001' }), num(`sd${i}`, '± 秒', { value: '0.01', step: '0.001' }));
  const clock = h('select', { 'data-fv': 'clock' }, h('option', { value: '' }, '請選擇'), Object.entries(CLOCKS).map(([v, [t]]) => h('option', { value: v }, t)));
  const clockNote = h('p', { class: 'fine', id: 'sprint-fv-clock' }), setF = num('setbackM', '起跑位置到第一道光柵（m）', { step: '0.05', placeholder: '例如 0.5' }), rtF = num('reactionSec', '反應時間（秒）', { step: '0.001', placeholder: '例如 0.150' });
  box.append(h('p', { class: 'fine', id: 'sprint-fv-limit' }, FV_LIMIT), h('p', { class: 'fine' }, '輸入光柵或其他計時量到的分段，至少 3 個，最後一個要在 25 公尺以後。'),
    h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', {}, '時間從什麼時候開始算'), clock), setF, rtF), clockNote,
    h('div', { class: 'fields' }, num('massKg', '體重（公斤）', { value: massKg ?? null }), num('heightCm', '身高（公分）', { value: heightM ? Math.round(heightM * 100) : null }), num('tempC', '氣溫（°C，選填）', { placeholder: '20' }), num('pressTorr', '氣壓（Torr，選填）', { placeholder: '760' })),
    h('div', { class: 'sprint-fv-rows' }, [0, 1, 2, 3, 4].map(row)), out);
  const calc = () => {
    const v = (k) => box.querySelector(`[data-fv="${k}"]`).value;
    setF.hidden = clock.value !== 'gate'; rtF.hidden = clock.value !== 'reaction'; clockNote.textContent = CLOCKS[clock.value]?.[1] ?? '';
    const r = fvCompute({ clock: clock.value, setbackM: v('setbackM'), reactionSec: v('reactionSec'), massKg: v('massKg'), heightCm: v('heightCm'), tempC: v('tempC'), pressTorr: v('pressTorr'), splits: [0, 1, 2, 3, 4].map(i => ({ m: v('m' + i), t: v('t' + i), sd: v('sd' + i) })) }, ctx);
    out.textContent = '';
    if (!r.ests) { out.append(h('p', { class: 'fine', id: 'sprint-fv-reason' }, (r.reason || r.hidden).replace(/。?$/, '。'))); return; }
    const all = Object.values(r.ests);
    if (all.every(e => !e.show && e.reason === all[0].reason)) { out.append(h('p', { class: 'fine', id: 'sprint-fv-reason' }, all[0].reason + '。')); return; }
    out.append(h('ul', { class: 'sprint-rows' }, ROWS.map(([k, name, unit, digits]) => h('li', { class: 'sprint-row', 'data-fv-out': k }, h('span', { class: 'sprint-row-k' }, name), h('span', { class: 'sprint-row-v' }, estNode(r.ests[k], { name, unit, digits }))))), h('p', { class: 'fine' }, NOTES.C12 + '。'));
  };
  box.addEventListener('input', calc); calc();
}
