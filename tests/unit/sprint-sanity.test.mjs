// 短跑 v2 合理性檢查（docs/sprint/SPEC_V2.md 第 8 節、T-SAN；P1）：文字的用語、隱藏的數字不外流、設定錯誤抓得到。每一條的觸發與不觸發在 sprint-mutation-p1.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanityCheck, SANITY_RANGES } from '../../js/sports/sprint/sanity.js';
import { analyzeSprintV2 } from '../../js/sports/sprint/session-v2.js';
import { synthSprint } from '../../js/sports/sprint/synth.js';
import { saneResult, BANNED } from './sprint-mutation-p1.mjs';

const ALL = [
  ...[['contact', 0.5], ['contact', 0.01], ['flight', 0.4], ['flight', -0.1], ['freq', 9], ['freq', 1], ['length', 4], ['length', 0.1], ['tdDist', 1], ['tdDist', -1], ['stepSpeed', 14]].map(([k, v]) => saneResult({ 2: { [k]: v } })),
  saneResult({ 1: { stepSpeed: 4 } }), saneResult({}, { vCom: 7 }), saneResult({}, { mode: 'flyzone', vCom: 11 }),
];
test('sprint T-SAN：每一種訊息都照固定的句型、沒有評價字眼、有步序與原因', () => {
  const seen = new Set();
  for (const r of [...ALL, saneResult({ 2: { length: 2.8 } })]) for (const x of sanityCheck(r, { heightM: 1.7 })) {
    seen.add(x.id.slice(7)); assert.match(x.text, /多半是.+，請檢查。$/); assert.ok(x.id && x.metric && (x.step === null || x.text.startsWith(`第 `)));
    for (const w of BANNED) assert.ok(!x.text.includes(w), `${w}：${x.text}`); assert.ok(!/NaN|undefined|null|Infinity/.test(x.text), x.text);
  }
  assert.deepEqual([...seen].sort(), Object.keys(SANITY_RANGES).sort());
});
test('sprint T-SAN：正常的合成短跑不會被標出來；影片速度選錯（慢動作當成一般速度）會', () => {
  const go = (o, a = {}, k = 1) => { const d = synthSprint(o); return analyzeSprintV2(d.frames.map(f => ({ ...f, t: f.t * k })), { mode: o.mode === 'start' ? 'start' : 'pass', markers: d.markers, width: d.width, tier: 'full', ...a }); };
  for (const o of [{ mode: 'start', fps: 240 }, { mode: 'fly', fps: 240, steps: 5 }, { mode: 'fly', fps: 60, steps: 5 }]) assert.deepEqual(go(o).sanity, [], JSON.stringify(o));
  const slow = go({ mode: 'fly', fps: 240, steps: 5 }, {}, 4);     // 差 4 倍：每一步都被當成可疑的步，沒有任何數字，只剩著地的間隔
  assert.deepEqual(slow.sanity.map(x => [x.metric, x.step]), [['freq', null]]); assert.match(slow.sanity[0].text, /影片速度/); assert.ok(!/\d/.test(slow.sanity[0].text));
  const half = go({ mode: 'fly', fps: 240, steps: 5 }, {}, 2), hit = half.sanity.filter(x => x.metric === 'contact' && x.step); assert.ok(hit.length && hit.every(x => half.steps[x.step - 1].flags.includes('sanity_contact')));
});
test('sprint T-SAN：標成不顯示、但還留著數字的 est 不檢查（遮蔽漏掉時的第二道防線）', () => {
  const r = saneResult({ 2: { contact: 0.5, length: 9 } }); assert.ok(sanityCheck(r).length >= 2);
  for (const k of ['contact', 'length']) Object.assign(r.steps[1].m[k], { show: false, level: 'hidden' });
  assert.deepEqual(sanityCheck(r), []);
});
test('sprint T-SAN：上線分級——隱藏的觸地時間不檢查、不出現在文字裡', () => {
  const d = synthSprint({ mode: 'fly', fps: 240, steps: 5 }), r = analyzeSprintV2(d.frames.map(f => ({ ...f, t: f.t * 4 })), { mode: 'pass', markers: d.markers, width: d.width });
  assert.ok(r.sanity.length > 0 && r.sanity.every(x => !['contact', 'flight', 'tdDist'].includes(x.metric) && !/\d/.test(x.text)));
});
