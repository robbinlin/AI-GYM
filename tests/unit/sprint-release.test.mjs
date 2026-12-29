// 短跑 v2 的上線分級（docs/sprint/SPEC_V2.md 5.3、11.5）：沒有真實影片的證據就沒有任何數字——包括說明文字；候選表只是紀錄。第一輪審查的第 1、2、3、12 項。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { GATES, GATES_VALIDATED, MEAN_KEY, CANDIDATES, anyOpen, levelFor } from '../../js/sports/sprint/gates.js';
import { sprintCsvV2, summaryTextV2, historyRecordV2, hasNumbers, stepNotes } from '../../js/sports/sprint/export.js';
import { problemText } from '../../js/sports/sprint/texts.js';
import { cardSpec } from '../../js/app/sprint-card.js';
import { freezeStops } from '../../js/app/sprint-freeze.js';
import { limits } from '../../js/app/sprint-result.js';
import { readSettings, givesNumbers } from '../../js/app/sprint-calib-ui.js';
import manifest from '../../js/sports/sprint/manifest.js';
import { ests, okCtx } from './sprint-mutation-p0.mjs';

const clip = (k = 1, o = {}, a = {}) => { const d = synthSprint({ mode: 'fly', fps: 240, steps: 6, seed: 21, ...o }); const r = analyzeSprintV2(d.frames.map(f => ({ ...f, t: f.t * k })), { mode: 'pass', markers: d.markers, width: d.width, heightM: STATURE_M, ...a }); assert.ok(r.ok, r.refused?.text); return { r, d }; };
/** 結果裡（含 base）的每一段文字：[路徑, 文字]。 */
function strings(v, p = '', out = [], seen = new Set()) {
  if (typeof v === 'string') out.push([p, v]);
  else if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !seen.has(v)) { seen.add(v); for (const k of Object.keys(v)) strings(v[k], `${p}.${k}`, out, seen); }
  return out;
}
/** v1 算的指標會被寫成的樣子：1–3 位小數。整數（步數、序號）與只剩一位有效數字的（0.1，太容易剛好相同）不算。 */
function tokens(base) {
  const out = new Set(), nums = (v, k) => { if (typeof v === 'number') { if (Number.isFinite(v) && !Number.isInteger(v)) for (const d of [1, 2, 3]) { const t = v.toFixed(d); if (t.replace(/\D/g, '').replace(/^0+/, '').length >= 2) out.add(t); } } else if (v && typeof v === 'object') for (const q of Object.keys(v)) nums(v[q], q); };
  nums(base.summary); nums(base.steps); return out;
}
const inText = (t) => t.replace(/±?[\d.]+ ?%/g, '').match(/\d+\.\d+/g) || [];            // 比例尺的誤差（%）不是指標

test('sprint 上線分級：結果物件的任何一段文字都沒有 v1 算的指標（正常速度、影片速度選錯 2、4、8 倍、30 fps、沒有標記）', () => {
  for (const [k, o, a] of [[1], [2], [4], [8], [4, { fps: 120 }], [1, { fps: 30 }], [2, { fps: 60 }], [4, {}, { markers: null }]]) {
    const { r } = clip(k, o, a), T = tokens(r.base), S = strings(r); assert.ok(T.size > 20 && S.length > 50, '有東西可以比');
    for (const [p, t] of S) for (const n of inText(t)) assert.ok(!T.has(n), `${k} 倍 ${JSON.stringify(o)} ${p}：${t}`);
    for (const t of [sprintCsvV2(r).replace(/通過 [\d.]+ m/g, ''), summaryTextV2(r), JSON.stringify(historyRecordV2(r).metrics), JSON.stringify(historyRecordV2(r).steps)]) for (const n of inText(t)) assert.ok(!T.has(n), `${n}：${t}`);
  }
});
test('sprint 上線分級：掃描真的抓得到——把 v1 原本的說明放回去就會失敗', () => {
  const { r } = clip(4), T = tokens(r.base), v1 = `步頻 ${r.base.summary.freqMean.toFixed(1)} 步／秒不合理，請確認「影片速度」有沒有選對。`;
  assert.ok(inText(v1).some(n => T.has(n))); assert.ok(!inText(problemText({ id: 'freq', text: v1 }, false).text).length && !inText(problemText({ id: 'freq', text: v1 }, true).text).length);
});
test('sprint 上線分級：沒有任何一個 est 有數字；磚、總結卡、定格、紀錄、CSV 都是空的，著地時刻也不寫', () => {
  for (const mode of ['pass', 'start', 'flyzone']) {
    const d = synthSprint(mode === 'flyzone' ? { mode: 'fly', fps: 240, steps: 8, seed: 22, vFly: 9, xFly0: -2.6, camDist: 12, camX: 5, contact0: 0.108, contact1: 0.105, flight0: 0.12, flight1: 0.12, markers: [0, 10], width: 1920, height: 1080 } : { mode: mode === 'start' ? 'start' : 'fly', steps: 7 }), r = analyzeSprintV2(d.frames, { mode, markers: d.markers, width: d.width }); assert.ok(r.ok, `${mode}：${r.refused?.text}`);
    for (const [p, e] of ests(r)) assert.ok(!e.show && e.value === null, `${mode} ${p}`); assert.equal(hasNumbers(r), false);
    assert.equal(cardSpec(r), null); assert.deepEqual(freezeStops(r, d.frames), []); assert.deepEqual([historyRecordV2(r).metrics, historyRecordV2(r).steps], [{}, {}]);
    const L = sprintCsvV2(r).replace(/^\uFEFF/, '').trim().split('\r\n'), rows = L.filter(x => x[0] !== '#').map(x => x.split(',')), head = rows[0], ok = new Set(['列', '種類', '步', '時間信心', '腳', '備註', '合理性記號']);
    assert.ok(L.some(x => /沒有可以顯示的數字/.test(x))); for (const q of rows.slice(1)) q.forEach((c, i) => assert.ok(c === '' || ok.has(head[i]), `${mode} ${head[i]} ${c}`));
  }
  const { r } = clip(1, {}, { tier: 'full' }), s = r.steps[1]; assert.ok(hasNumbers(r) && s.td.show && Math.abs(s.td.err - Math.hypot(s.m.stepTime.inputs.td.sd, s.m.stepTime.inputs.bTD.sd)) < 1e-12, '測試入口：著地時刻的 ± ＝ √(σ_td² ＋ b_TD²)');
});
test('sprint 閘門：在真實影片的證據登記之前，mediapipe 的每一項都是 hidden；候選表不影響任何等級', () => {
  assert.deepEqual([...new Set(Object.values(GATES.mediapipe))], ['hidden']); assert.equal(anyOpen(), false); assert.equal(manifest.status, 'planned');
  assert.deepEqual(new Set(Object.keys(GATES.mediapipe)), new Set([...Object.keys(GATES_VALIDATED), ...Object.values(MEAN_KEY)]));
  const step = Object.fromEntries(Object.entries(MEAN_KEY).map(([k, v]) => [v, k]));
  assert.ok(Object.keys(CANDIDATES).length > 3);
  for (const [k, c] of Object.entries(CANDIDATES)) {
    assert.ok(k in GATES.mediapipe, k); assert.match(c.needs, /^[A-Z]$/, k); assert.ok(c.worst >= 90, `${k}：最差的一格 ${c.worst}`);
    assert.equal(levelFor(step[k] ?? k, okCtx(step[k] ?? k, { tier: undefined, scope: step[k] ? 'mean' : 'step' })), 'hidden', k);
  }
  // 已知的限制要寫在候選旁邊（第二輪審查第 1、2 項）
  for (const k of ['stepTimeMean', 'freqMean']) assert.match(CANDIDATES[k].limit, /一路在變/, k); for (const k of ['stepTime', 'freq', 'stepSpeed']) assert.match(CANDIDATES[k].limit, /抵消/, k);
  // 量過、不合格的不可以在候選表裡
  for (const k of ['toTime', 'contact', 'flight', 'duty', 'fcRatio', 'contactMean', 'flightMean', 'tdDist', 'asymTime', 'angKnee', 'angHip', 'angThigh', 'angShank', 'angAnkle', 'heightScale', 'fvSplits', 'fvVideo']) assert.ok(!(k in CANDIDATES), k);
});
test('sprint 上線分級的文字：首頁標題、限制、標記畫面、設定都不承諾不給的數字', () => {
  const home = [manifest.home.title.map(x => (typeof x === 'string' ? x : x.em)).join(''), manifest.home.lead].join(); assert.ok(!/步頻|步長|速度|誤差/.test(home), home);
  const rel = limits({ numbers: givesNumbers(), start: false }).join(), full = limits({ numbers: true, start: true }).join(); assert.equal(limits({}).length, 6); assert.ok(!/第一個動作|不給單步|步長/.test(rel), rel); assert.ok(/第一個動作/.test(full) && /100 fps/.test(full));
  const s = { preset: 'relay-4x100' }; assert.equal(readSettings(s).preset, null, '跑道畫線還沒核對，只在測試入口'); assert.equal(readSettings(s, 'full').preset, 'relay-4x100'); assert.ok(!readSettings(s).numbers && readSettings(s, 'full').numbers);
});
test('sprint 說明文字：兩個標記的說明不寫和算出來的 ± 對不上的「3–5%」', () => {
  const d = synthSprint({ mode: 'fly' }), two = [d.markers[0], d.markers[2]];
  for (const tier of ['full', undefined]) { const r = analyzeSprintV2(d.frames, { mode: 'pass', markers: two, width: d.width, tier }), p = r.quality.problems.find(x => x.id === 'ground_two'); assert.match(p.text, /無法檢查鏡頭有沒有對正/); assert.ok(!/3–5/.test(p.text) && !r.calib.warnings.some(w => /3–5/.test(w.text))); }
});
test('sprint 備註：說到隱藏數字的備註不寫（畫面與 CSV 都是）', () => {
  for (const [tier, n] of [[undefined, 0], ['full', 1]]) { const { r } = clip(1, {}, { tier }); r.steps[1].flags.push('double_support', 'swap_or_miss'); assert.equal(stepNotes(r, 1).length, 1 + n, String(tier)); assert.ok(!/swap_or_miss|double_support|extrapolated/.test(sprintCsvV2(r))); }
});
