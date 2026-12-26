// 兩次訓練並排對照（docs/SPORTS_SCIENCE_SPEC.md A.1）：同一動作、同一重量的兩組，停在同一個動作階段（最低點、卡點、鎖定）逐格同步，數字表並列。
// 畫面用平台的 compare-view（兩邊都是骨架，不存也不播影片）；結論用 js/sports/shared/compare.js 的 verdict。
// 深蹲有暫定門檻的兩項（最低點大腿角、槓鈴擺幅）用網球的五種結論；速度、行程、時間與只給數字的動作（硬舉等）一律用中性的「數字變大／變小／差不多／無法判定」。
// 拍攝角度差超過 20° 時，和角度有關的項目不下結論。
import { h } from './shared/dom.js';
import { createCompareView } from './shared/compare-view.js';
import { verdict, camDiff } from '../sports/shared/compare.js';
import { THRESHOLDS } from '../core/diagnose.js';
import { COMPARE_GOALS } from '../core/science-gates.js';
import { makeRepClip, clipFrames, repValues } from './lift-history.js';

const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '–');
const med = (a) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); if (!b.length) return NaN; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

/** 數字表的每一列：{ key, name, unit, digits, scale, floor（雜訊下限，同單位）, sensitive, goal?（深蹲才用） }。 */
export const COMPARE_ROWS = [
  { key: 'mv', name: '平均速度', unit: 'm/s', digits: 2, floor: 0.03 },
  { key: 'pv', name: '峰值速度', unit: 'm/s', digits: 2, floor: 0.05 },
  { key: 'rom', name: '行程', unit: 'cm', digits: 0, scale: 100, floor: 2 },
  { key: 'dur', name: '起身時間', unit: 's', digits: 2, floor: 0.07 },
  { key: 'ecc', name: '下降時間', unit: 's', digits: 2, floor: 0.07 },
  { key: 'xRange', name: '槓鈴前後擺幅', unit: 'cm', digits: 1, scale: 100, floor: 1.5, sensitive: true, goal: (v) => Math.max(0, v - THRESHOLDS.barRangeCm) },
  { key: 'thigh', name: '最低點大腿角', unit: '°', digits: 0, floor: 5, sensitive: true, goal: (v) => Math.max(0, v - THRESHOLDS.depthNearDeg) },
  { key: 'trunk', name: '最低點軀幹前傾', unit: '°', digits: 0, floor: 5, sensitive: true },
];

/** 兩組的數字表（純計算，可在 Node 測）。prev、cur：repValues 的結果；o：{ exercise, yawA, yawB }。 */
export function compareRows(prev, cur, o = {}) {
  const goalOk = !!COMPARE_GOALS[o.exercise];
  const cam = Number.isFinite(o.yawA) && Number.isFinite(o.yawB) ? camDiff({ angle: o.yawA }, { angle: o.yawB }) : { differs: false, known: false };
  const out = [];
  for (const d of COMPARE_ROWS) {
    const k = d.scale || 1;
    const A = prev.map(r => r?.[d.key]).filter(Number.isFinite).map(v => v * k), B = cur.map(r => r?.[d.key]).filter(Number.isFinite).map(v => v * k);
    if (!A.length && !B.length) continue;
    const vd = verdict(A, B, { noiseFloor: d.floor, sensitive: !!d.sensitive, cam, fmt: (v) => fx(v, d.digits), ...(goalOk && d.goal ? { gap: d.goal } : {}) });
    out.push({ key: d.key, name: `${d.name}（${d.unit}）`, a: A.length ? fx(med(A), d.digits) : '—', b: B.length ? fx(med(B), d.digits) : '—', verdict: vd.label, note: vd.why, code: vd.code, mode: vd.mode });
  }
  return out;
}

/**
 * 對照卡。host：卡片的內容區；ctx：{ res, raw, loadKg, history }。
 * 找同一動作、同一重量、存了骨架片段的紀錄；這一組用最快的一下。
 */
export function renderLiftCompare(host, { res, raw, loadKg, history }) {
  host.textContent = '';
  let view = null;
  const say = (t) => host.append(h('p', { class: 'fine', text: t }));
  if (!res.hasPose) { say('兩次對照要有姿勢（骨架）資料；這次沒有。'); return null; }
  if (!(Number(loadKg) > 0)) { say('填這組重量後，才找得到同一個重量的紀錄來對照。'); return null; }
  const cands = history.list(res.exercise).filter(e => e.rich?.hasClip && Math.abs(e.loadKg - loadKg) < 0.26).reverse();
  if (!cands.length) { say(`還沒有 ${loadKg} kg、存了骨架的紀錄。按「存下這一組」之後，下次同一個重量就能並排對照（裝置上只留最近 20 組的骨架，不存影片）。`); return null; }
  const best = res.reps[(res.summary?.bestRep ?? 1) - 1];
  const curClip = makeRepClip(raw, res, best);
  if (!curClip) { say('這一組最快的那一下沒有抓到骨架，無法對照。'); return null; }
  const pick = h('select', { class: 'lift-cmp-pick', 'aria-label': '和哪一次比' }, cands.map((e, i) => h('option', { value: e.id, ...(i === 0 ? { selected: true } : {}) }, `${new Date(e.ts).toLocaleDateString('zh-TW')} · ${e.loadKg} kg · 最快 ${fx(e.bestMv)} m/s`)));
  const body = h('div', { class: 'lift-cmp-body' });
  host.append(h('label', { class: 'field inline lift-cmp-field' }, h('span', { text: '和這一次比' }), pick), body);
  const draw = () => {
    view?.destroy(); view = null; body.textContent = '';
    const rec = history.get(pick.value);
    if (!rec?.clip) { body.append(h('p', { class: 'fine', text: '這筆紀錄的骨架讀不到了（可能已經被較新的紀錄擠掉），只剩數字。' })); return; }
    const a = rec.clip, b = curClip;
    const anchors = [{ key: 'bottom', name: '最低點' }, ...(a.anchors.sticking != null && b.anchors.sticking != null ? [{ key: 'sticking', name: '卡點' }] : []), { key: 'lock', name: '鎖定' }];
    const rows = compareRows(rec.repVals || [], repValues(res), { exercise: res.exercise, yawA: rec.view?.yawDeg, yawB: res.view?.yawDeg });
    view = createCompareView(body, {
      panes: [
        { label: `之前（${new Date(rec.at).toLocaleDateString('zh-TW')}，第 ${a.rep} 下）`, width: a.width, height: a.height, frames: clipFrames(a), anchors: a.anchors },
        { label: `這次（第 ${b.rep} 下）`, width: b.width, height: b.height, frames: clipFrames(b), anchors: b.anchors },
      ],
      anchors, rows, columns: ['項目', '之前', '這次', '結論'],
      note: '兩邊都是各自最快的一下，停在同一個動作階段再一起逐格前後看。數字表是兩組每一下的中位數；結論只看兩次的差有沒有超過量測雜訊，拍攝角度差超過 20° 時和角度有關的項目不下結論。骨架只存在這台裝置上。',
    });
  };
  pick.addEventListener('change', draw);
  draw();
  return { destroy() { view?.destroy(); } };
}
