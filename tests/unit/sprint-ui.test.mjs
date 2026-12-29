// 短跑 v2 的輸出與介面的純函式（docs/sprint/SPEC_V2.md 9.2–9.5；P4）。結果物件是手寫的，不依賴 P1–P3 的模組。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { est } from '../../js/sports/shared/estimate.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { C12, hiddenEst } from '../../js/sports/sprint/gates.js';
import { demoSprint, synthSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { NOTES, CSV_V2_EXTRA, METRICS, estText, errDigits, withoutC12, summaryTiles, readableInputs, stepConf, sprintCsvV2, summaryTextV2, historyRecordV2, migrateRecordV1, validateRecord, whyHidden } from '../../js/sports/sprint/export.js';
import { compareRows } from '../../js/app/sprint-compare.js';
import { createHistory, scaleClass, clipOf, clipPane } from '../../js/app/sprint-history.js';
import { memoryStorage } from '../../js/app/shared/progress-store.js';
import { cardSpec } from '../../js/app/sprint-card.js';
import { freezeStops } from '../../js/app/sprint-freeze.js';
import { readSettings, settingsProblem, openModes, zoneDistance, defaultDists } from '../../js/app/sprint-calib-ui.js';
import { fvCompute } from '../../js/app/sprint-fv-ui.js';

const E = (v, e, o) => est(v, e, o);
/** 真的分析結果，把要看的幾項換成已知的數字。 */
function result(o = {}) {
  const d = synthSprint({ mode: 'fly', steps: 6 });
  const r = analyzeSprintV2(d.frames, { mode: 'pass', markers: d.markers, width: d.width, heightM: STATURE_M, tier: 'full', ...o });
  assert.ok(r.ok);
  r.quality.lengthOk = true; r.quality.scaleRel = 0.021; r.calib.kind = o.kind || 'markers'; r.asym = null; r.sanity = [];
  r.steps.forEach((s, i) => {
    for (const k in s.m) s.m[k] = hiddenEst();
    for (const p in s.angles) for (const k in s.angles[p]) s.angles[p][k] = hiddenEst();
    if (i < r.steps.length - 1) { s.m.freq = E(4.2, 0.05, { level: 'measure' }); s.m.length = E(2 + i / 100, 0.04); s.m.stepSpeed = E(8.4, 0.2, { note: C12 }); }
  });
  for (const k in r.summary) if (r.summary[k] && typeof r.summary[k] === 'object') r.summary[k] = hiddenEst();
  r.summary.freq = E(4.2, 0.02, { level: 'measure' }); r.summary.length = E(2.02, 0.04); r.summary.meanSpeed = E(8.4, 0.15);
  return { r, d };
}
const parse = (csv) => { const L = csv.replace(/^\uFEFF/, '').trim().split('\r\n'); const rows = L.filter(l => l[0] !== '#').map(l => l.split(',')); return { notes: L.filter(l => l[0] === '#'), head: rows[0], rows: rows.slice(1), at: (row, n) => row[rows[0].indexOf(n)] }; };

test('sprint UI：固定說明和規格 9.2 的表逐字相同', () => {
  const spec = fs.readFileSync(new URL('../../docs/sprint/SPEC_V2.md', import.meta.url), 'utf8');
  const rows = [...spec.matchAll(/^\| (C\d+) \| [^|]+ \| ([^|]+) \|$/gm)].map(m => [m[1], m[2].trim()]).filter(([k]) => k !== 'C2');
  assert.equal(rows.length, 13);
  for (const [k, t] of rows) assert.equal(k === 'C3' ? NOTES.C3('{N}') : NOTES[k], t, k);
});
test('sprint UI：± 不會顯示成 0；量測也附 ±；不顯示的沒有文字；C12 不重複', () => {
  assert.equal(errDigits(0.004, 2), 3); assert.equal(errDigits(0.05, 2), 2); assert.equal(errDigits(0, 2), 2);
  assert.equal(estText(E(2.014, 0.0449), METRICS.length), '2.01 ± 0.04 m（估計）');
  assert.equal(estText(E(0.1234, 0.0071, { level: 'measure' }), METRICS.contact), '0.123 ± 0.007 秒');
  assert.equal(estText(hiddenEst(), METRICS.length), null); assert.equal(estText(E(1, 0.9), METRICS.length), null);
  assert.equal(withoutC12(E(1, 0.1, { note: '別的；' + C12 })).note, '別的');
});
test('sprint UI：CSV 的 v1 欄位在前、順序不變；不顯示的是空格不是 0；誤差與等級', () => {
  const { r } = result(), c = parse(sprintCsvV2(r, { demo: true }));
  assert.equal(c.head.slice(0, 16).join(), '列,種類,步,著地_秒,離地_秒,觸地_秒,騰空_秒,步的時間_秒,步頻_步每秒,步長_公尺,速度_公尺每秒,著地小腿角,著地軀幹角,時間信心,步長信心,備註');
  assert.deepEqual(c.head.slice(16), CSV_V2_EXTRA);
  assert.ok(c.notes[0].includes(NOTES.C1) && c.notes.some(n => n.includes('sprint-2')) && c.rows.every(x => x.length === c.head.length));
  const s = c.rows.filter(x => x[1] === '步'); assert.equal(s.length, r.summary.nSteps);
  assert.deepEqual(['步長_公尺', '步長_公尺_誤差', '步長_公尺_等級', '步頻_步每秒_等級', '觸地_秒', '離地_秒', '著地小腿角', '著地距離_公尺', '腳'].map(n => c.at(s[0], n)), ['2', '0.04', '估計', '量測', '', '', '', '', '奇']);
  // v1 有數字、v2 估不準：v1 那一欄也要是空的
  r.steps[0].m.length = E(2, 1.5); assert.equal(c.at(parse(sprintCsvV2(r)).rows[0], '步長_公尺'), '');
});
test('sprint UI：摘要文字、總結卡只放有顯示的數字，一定有 C1；沒有數字時沒有總結卡', () => {
  const { r } = result(), t = summaryTextV2(r);
  assert.ok(t.includes(NOTES.C1) && t.includes('平均步長：2.02 ± 0.04 m（估計）') && !t.includes('觸地'));
  const c = cardSpec(r); assert.equal(c.footer[0][0], NOTES.C1); assert.equal(c.tiles.length, 3); assert.ok(c.tiles.every(x => x.u.startsWith('±')));
  assert.equal(cardSpec({ ...r, summary: { ...r.summary, contact: E(0.1234, 0.007) } }).tiles[3].v, '123');
  for (const s of r.steps) for (const k in s.m) s.m[k] = hiddenEst();
  for (const k of ['freq', 'length', 'meanSpeed']) r.summary[k] = hiddenEst();
  assert.equal(cardSpec(r), null); assert.ok(summaryTiles(r).every(x => !x.est.show)); assert.ok(summaryTextV2(r).includes('沒有可以顯示的數字'));
});
test('sprint UI：紀錄沒有身高體重、沒有隱藏的指標；v1 → v2 的遷移；壞的紀錄擋下', () => {
  const { r } = result(), rec = historyRecordV2(r, { settings: { slow: 4, heightM: 1.8, massKg: 70 } });
  assert.deepEqual(rec.settings, { slow: 4 }); assert.ok(!('contact' in rec.metrics) && !('contact' in rec.steps) && rec.metrics.length.err === 0.04);
  const ls = memoryStorage(), v1 = { id: 'abcd1234', at: '2026-12-20T01:02:03.000Z', v: 1, mode: 'fly', summary: { nSteps: 5, freqMean: 4.1, lengthMean: 1.9 }, settings: { heightM: 1.8, slow: 8 } };
  ls.setItem('motionlab.sprint.history.r.abcd1234', JSON.stringify(v1)); ls.setItem('motionlab.sprint.history.index', JSON.stringify({ v: 1, records: [{ id: v1.id, at: v1.at, v: 1 }] }));
  const store = createHistory({ storage: ls }), m = store.get('abcd1234').record;
  assert.ok(m.v === 2 && m.mode === 'pass' && m.nSteps === 5 && !('heightM' in m.settings)); assert.deepEqual(m.metrics, {}); assert.equal(migrateRecordV1({ ...v1, mode: 'start' }).mode, 'start');
  const s = store.save(rec); assert.ok(s.ok); assert.equal(store.list().length, 2);
  assert.ok(!validateRecord({ ...rec, metrics: { x: { value: 1 } } }).ok && !validateRecord({ ...rec, mode: 'toString' }).ok);
  assert.equal(scaleClass('preset'), 'markers'); assert.equal(scaleClass('height'), 'height');
});
test('sprint UI：對照只有四種中性結論；比例尺、幀率分級、姿勢來源不同或缺數字 → 無法判定', () => {
  const { r } = result(), A = historyRecordV2(r), B = structuredClone(A), row = (x, y, k) => compareRows(x, y).find(q => q.key === k);
  B.steps.length.v = B.steps.length.v.map(v => v + 0.3); B.steps.freq.v = B.steps.freq.v.map(v => v - 0.5);
  assert.equal(row(A, A, 'length').verdict, '差不多'); assert.equal(row(A, B, 'length').verdict, '數字變大'); assert.equal(row(A, B, 'freq').verdict, '數字變小'); assert.equal(row(A, B, 'contact').verdict, '無法判定');
  B.scale = { kind: 'height', rel: 0.08 }; assert.equal(row(A, B, 'length').verdict, '無法判定'); assert.equal(row(A, B, 'freq').verdict, '數字變小');
  assert.equal(row(A, { ...B, fpsBand: 2 }, 'freq').verdict, '無法判定'); assert.equal(row(A, { ...A, source: 'halpe26' }, 'freq').verdict, '無法判定');
  // 雜訊下限＝兩邊 ± 的平方和開根號：0.04、0.04 → 0.057
  const C = structuredClone(A); C.steps.length.v = C.steps.length.v.map(v => v + 0.05); assert.equal(row(A, C, 'length').verdict, '差不多'); C.steps.length.v = C.steps.length.v.map(v => v + 0.01); assert.equal(row(A, C, 'length').verdict, '數字變大');
});
test('sprint UI：動作片段存取後還畫得出來（沒有 3D 的影格也是）；錨點沒有離地', () => {
  const { r, d } = result(); for (const s of r.steps) s.tOff = null;
  const p = clipPane(structuredClone(clipOf(r, d.frames, d)), 'x');
  assert.ok(p.frames.every(f => f.lm) && 'td1' in p.anchors && !('to1' in p.anchors)); const f = d.frames.find(x => Math.abs(x.t - r.steps[2].tTouch) < 1 / 480 + 1e-9);
  assert.ok(Math.abs(p.frames[p.anchors.td3].lm[31][0] - f.lm[31][0]) < 0.2); assert.equal(clipPane({ v: 1 }, 'x'), null);
});
test('sprint UI：定格不標隱藏的、估不準的不寫數字、沒有離地時刻就沒有離地停格', () => {
  const { r, d } = result(); assert.equal(freezeStops(r, d.frames).length, 0);
  r.steps[0].angles.td.trunk = E(12, 4, { maxRel: 9 }); r.steps[0].angles.td.shank = { ...E(10, 9), level: 'estimate' }; r.steps[0].m.tdDist = E(0.31, 0.05); r.steps[0].tOff = null; r.steps[1].angles.to.trunk = E(9, 4, { maxRel: 9 }); r.steps[1].tOff = null; r.steps[2].angles.td.trunk = E(9, 4, { maxRel: 9 }); r.steps[2].angles.td.shank = E(null, null, { noValueReason: '這個時刻的關節點看不清楚' });
  const s = freezeStops(r, d.frames); assert.equal(s.length, 2); assert.equal(s[0].labels.length, 3); assert.equal(s[0].labels[1].value, '估不準'); assert.equal(s[1].labels[1].value, '看不清楚', '看不清楚不是估不準'); assert.match(s[0].labels[0].value, /^12\u00a0±\u00a04°$/);
});
test('sprint UI：設定：開放的模式照閘門、放法 b／c 的欄位、飛行區、距離要遞增', () => {
  assert.deepEqual(openModes(), ['fly']); assert.deepEqual(openModes('full'), ['start', 'flyzone', 'fly']);
  assert.equal(readSettings({ mode: 'start', scale: 'height' }).mode, 'pass'); assert.equal(readSettings({ scale: 'height' }).scale, 'markers'); assert.equal(readSettings({ scale: 'height' }, 'full').scale, 'height');
  const s = readSettings({ mode: 'fly', nMarkers: '2', p0: 'b', p1: 'c', s1: 'far', camD: '8', wide: 'on' }, 'full');
  assert.deepEqual(s.markers, [{ m: 0, place: 'b', laneWidthM: 1.22 }, { m: 5, place: 'c', side: 'far', offsetM: 0.61 }]); assert.deepEqual(s.D, { value: 8, sd: 0.8 }); assert.ok(s.wide);
  assert.deepEqual([5, 10, 20].map(zoneDistance), [5.5, 9.5, 17.5]); assert.deepEqual(defaultDists({ mode: 'flyzone', zone: '20', nMarkers: '3' }), [0, 10, 20]);
  assert.equal(settingsProblem(s), null); assert.ok(settingsProblem(readSettings({ m0: '3', m1: '3' }))); assert.ok(settingsProblem(readSettings({ scale: 'height' }, 'full')));
});
test('sprint UI：力—速度：上線分級不給；缺體重身高、分段不足的提示', () => {
  const S = [{ m: '10', t: '2' }, { m: '20', t: '3.1' }, { m: '30', t: '4.2' }];
  assert.ok(fvCompute({ massKg: '75', heightCm: '180', splits: S }, {}).hidden);
  assert.equal(fvCompute({ massKg: '', heightCm: '', splits: S }, { tier: 'full' }).reason, '填體重、身高後顯示'); assert.equal(fvCompute({ massKg: '0', heightCm: '180', splits: S }, { tier: 'full' }).reason, '填體重後顯示');
  assert.match(fvCompute({ massKg: '75', heightCm: '180', splits: S.slice(1) }, { tier: 'full' }).reason, /至少要 3 個/);
});
test('sprint UI：力—速度：± 超過 30 % 的不給數字（只剩原因）；要先選時間怎麼開始算；光柵起跑要填距離', () => {
  const S = (sd) => [['10', '2.03'], ['20', '3.17'], ['30', '4.25']].map(([m, t]) => ({ m, t, sd })), base = { massKg: '75', heightCm: '180' };
  const w = fvCompute({ ...base, splits: S('0.15') }, { tier: 'full' }).ests; assert.ok(!w.F0.show && w.F0.value === null && w.F0.err === null && /估不準/.test(w.F0.reason)); assert.ok(fvCompute({ ...base, splits: S('0.01') }, { tier: 'full' }).ests.F0.value > 5);
  const go = (o) => fvCompute({ ...base, splits: S('0.01'), ...o }, { tier: 'full' });
  assert.match(go({ clock: '' }).reason, /怎麼開始算/); assert.equal(go({ clock: 'gate' }).reason, '填起跑位置到第一道光柵的距離後顯示'); assert.equal(go({ clock: 'reaction' }).reason, '填反應時間後顯示');
  assert.ok(go({ clock: 'gate', setbackM: '0.5' }).ests.F0.value < 0.75 * go({ clock: 'move' }).ests.F0.value); assert.ok(go({ clock: 'reaction', reactionSec: '0.15' }).ests.F0.value > go({ clock: 'move' }).ests.F0.value);
});
test('sprint UI：合理性檢查標出第 2 步 → 只有第 2 步的信心降為低（表與 CSV）', () => {
  const { r } = result(); r.sanity = [{ id: 'sanity_length', metric: 'length', step: 2, text: 'x' }];
  const want = r.steps.map((_, i) => r.base.steps[i]?.conf.time ?? r.base.quality.timeConf); assert.ok(want.every(c => c !== 'low')); want[1] = 'low';
  assert.deepEqual(r.steps.map((_, i) => stepConf(r, i)), want);
  const c = parse(sprintCsvV2(r)), rows = c.rows.filter(x => x[1] === '步'); assert.deepEqual(rows.map(x => c.at(x, '時間信心') === '低'), rows.map((_, i) => i === 1)); assert.deepEqual(rows.map(x => c.at(x, '合理性記號')), rows.map((_, i) => (i === 1 ? 'sanity_length' : '')));
});
test('sprint UI：為什麼不顯示：幀率不夠時寫出要幾 fps（由閘門表查）', () => {
  const d = demoSprint({ fps: 30 }), r = analyzeSprintV2(d.frames, { mode: 'start', markers: d.markers, width: d.width, tier: 'full' });
  assert.match(whyHidden(r.steps[0].m.contact, 'contact', r), /30 fps.*100 fps/);
});
test('sprint UI：公式的輸入換成看得懂的名稱、位數夠；很多個同類的寫成一句', () => {
  const S = (value, sd) => ({ value, sd }), a = readableInputs(E(1, 0.1, { inputs: { td: S(1.2, 0.002), td1: S(1.4, 0.002), bTD: S(0, 0.005), 區長: { value: 10, sd: 0.02, label: '區長', unit: 'm' } } }));
  assert.deepEqual(Object.values(a.inputs).map(x => [x.label, x.unit, x.digits]), [['著地時刻', '秒', 3], ['下一次著地時刻', '秒', 3], ['著地判定的偏差', '秒', 3], ['區長', 'm', 2]]);
  const b = readableInputs(E(1, 0.1, { inputs: { td0: S(1, 0.002), td1: S(2, 0.002), td2: S(3, 0.002), x4: S(1, 0.01), x5: S(2, 0.01) } }));
  assert.deepEqual(Object.values(b.inputs).map(x => x.label), ['第 5 次著地位置', '第 6 次著地位置']); assert.equal(b.note, '另外用到 3 個著地時刻（各 ± 0.002 秒）');
});
test('sprint UI：力—速度的 RFmax、DRF 是百分比，單位要跟著寫（fv.js 回傳 %、%·s/m）', () => {
  const src = fs.readFileSync(new URL('../../js/app/sprint-fv-ui.js', import.meta.url), 'utf8');
  assert.match(src, /\['RFmax', '[^']+', '%', 1\]/); assert.match(src, /\['DRF', '[^']+', '%·s\/m', 1\]/);
  const r = fvCompute({ massKg: '75', heightCm: '180', splits: [{ m: '10', t: '2.03' }, { m: '20', t: '3.17' }, { m: '30', t: '4.25' }] }, { tier: 'full' });
  assert.ok(r.ests.RFmax.value > 30 && r.ests.RFmax.value < 70 && r.ests.DRF.value < -3 && r.ests.DRF.value > -12);
});
