// 審查第一輪的修正（docs/fitness/TEST_REPORT.md「第一輪審查的修正」）：上線分級寫死、只給數字時不外流有效性、
// 手動補數字、模擬資料不進紀錄、重複新增、背面拍的提醒，以及四個邊界規則（各有一個會被改壞就失敗的測試）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthPushup, synthPullup, synthSts } from '../../js/sports/fitness/synth.js';
import { analyze } from '../../js/sports/fitness/index.js';
import { applyEdits, emptyEdits, addRepAt } from '../../js/sports/fitness/edit.js';
import { buildRecord, historyCsv, resultCsv, summaryText, keyValuesText, summarizeRecord } from '../../js/sports/fitness/records.js';
import { GATES, visibleTests, liveAllowed } from '../../js/sports/fitness/gates.js';
import { TEST_ORDER, TEST_LABEL, TEST_WHAT_NUMBERS, NOTES_NUMBERS } from '../../js/sports/fitness/text.js';
import manifest from '../../js/sports/fitness/manifest.js';

const pushup = (o = {}) => { const s = synthPushup(o); return { s, res: analyze('pushup', s.frames, { width: s.width, height: s.height }) }; };
const pullup = (o = {}, opts = {}) => { const s = synthPullup(o); return { s, res: analyze('pullup', s.frames, { width: s.width, height: s.height, barY: s.barY, ...opts }) }; };
const VALIDITY = /判定|無效|有效|下巴|過槓|塌腰|撐直|身體線/;

test('上線分級寫死：只有伏地挺身上線（只給數字），其他四項不上線、沒有即時模式', () => {
  assert.deepEqual(Object.fromEntries(TEST_ORDER.map(t => [t, GATES[t].level])), { sts30: 'hidden', tug: 'hidden', sls: 'hidden', pushup: 'numbers', pullup: 'hidden' });
  assert.deepEqual(visibleTests(TEST_ORDER), ['pushup']);
  assert.deepEqual(visibleTests(TEST_ORDER, true), TEST_ORDER);
  for (const t of TEST_ORDER) assert.equal(liveAllowed(t), false, t);
  assert.equal(GATES.sts30.window30, false);
});

test('首頁標題與說明不提不上線的測驗、不說有效性', () => {
  const title = manifest.home.title.map(x => (typeof x === 'string' ? x : x.em)).join('');
  for (const t of TEST_ORDER) {
    const hidden = GATES[t].level === 'hidden';
    assert.equal(title.includes(TEST_LABEL[t]), !hidden, `${t} 在標題裡的有無要跟分級一致`);
  }
  assert.ok(!/量秒數|秒數/.test(title), '沒有計時類上線，標題不說量秒數');
  assert.ok(!VALIDITY.test(title + manifest.home.lead));
  for (const t of TEST_ORDER) if (GATES[t].level === 'numbers') {
    assert.ok(TEST_WHAT_NUMBERS[t], t);
    assert.ok(!/有效次數|無效原因/.test(TEST_WHAT_NUMBERS[t]));
    assert.ok(!/其餘差 1 次/.test(GATES[t].note), '不要把「其餘差 1 次」寫得像上限');
  }
  assert.match(NOTES_NUMBERS, /不是測驗成績/);
  assert.match(NOTES_NUMBERS, /不要拿去和常模表比較/);
});

test('只給數字的 CSV：沒有判定、無效原因、下巴與身體線的數值', () => {
  const { s } = pullup({ reps: [{}, { chin: 0.05 }, {}] });
  const res = analyze('pullup', s.frames, { width: s.width, height: s.height, barY: s.barY });
  assert.ok(res.reps.some(r => !r.valid), '這支模擬裡要有一下是無效的，測試才有意義');
  const full = resultCsv(res);
  assert.match(full, /判定/);
  const num = resultCsv(res, { numbersOnly: true });
  const lines = num.slice(1).trim().split('\r\n');
  assert.equal(lines[0], '序號,時間（秒）,在計時內,已手動修改');
  assert.equal(lines.length, 1 + res.reps.length);
  assert.ok(!VALIDITY.test(num), num);
  const { res: pu } = pushup({ reps: [{}, { bottom: 115 }, { sag: 0.15 }] });
  const pnum = resultCsv(pu, { numbersOnly: true });
  assert.ok(!VALIDITY.test(pnum), pnum);
  assert.ok(!/手肘|°/.test(pnum), '只給數字＝只有次數與時間，連角度都不給');
  for (const r of pu.reps) assert.equal(keyValuesText('pushup', r, { numbersOnly: true }), '');
});

test('分析被拒絕＋手動補上幾下 → 「手動計數」大數字（信心低、只算補的），可以存；全部刪掉又回到沒有數字', () => {
  const s = synthPushup({ reps: [{}, {}] });
  const refused = analyze('pushup', s.frames.map(f => ({ ...f, lm: null })), { width: s.width, height: s.height });
  assert.equal(refused.headline, null);
  const e = emptyEdits();
  assert.equal(addRepAt(e, 1.0), true);
  assert.equal(addRepAt(e, 2.5), true);
  const v = applyEdits(refused, e);
  assert.equal(v.headline.value, 2);
  assert.equal(v.headline.attemptsOnly, true);
  assert.equal(v.headline.manual, true);
  assert.equal(v.conf, 'low');
  assert.ok(v.refused, '拒絕的原因留著');
  const rec = buildRecord(v, {});
  assert.equal(rec.headline.value, 2);
  assert.equal(applyEdits(refused, { ...e, added: [] }).headline, null);
  // 被拒絕的分析自己偵測到的那幾下不算進手動計數
  const withAuto = structuredClone(refused);
  withAuto.reps = [{ index: 1, tStart: 3, tPeak: 3, tEnd: 3, valid: true, reasons: [], flags: [], inWindow: true, values: {} }];
  assert.equal(applyEdits(withAuto, e).headline.value, 2);
});

test('同一格重複按「新增一下」只加一次；刪掉第二個新增的不會連第一個一起刪', () => {
  const e = emptyEdits();
  assert.equal(addRepAt(e, 4.0, 1 / 30), true);
  assert.equal(addRepAt(e, 4.0, 1 / 30), false);
  assert.equal(addRepAt(e, 4.01, 1 / 30), false, '同一格內');
  assert.equal(addRepAt(e, 4.0 + 1 / 30, 1 / 30), true, '下一格可以');
  assert.equal(e.added.length, 2);
  const { res } = pushup({ reps: [{}] });
  const v = applyEdits(res, e);
  const added = v.reps.filter(r => r.added);
  assert.deepEqual(added.map(r => r.addedIndex), [0, 1]);
});

test('模擬資料：紀錄帶 demo、摘要標「模擬資料」；紀錄 CSV 有「結果的意思」欄', () => {
  const s = synthSts({});
  const res = { ...analyze('sts30', s.frames, { width: s.width, height: s.height }), demo: true };
  const rec = buildRecord(res, {});
  assert.equal(rec.demo, true);
  assert.equal(summarizeRecord(rec).demo, true);
  assert.match(summaryText(res), /模擬資料/);
  const csv = historyCsv([rec]);
  assert.match(csv, /結果的意思/);
  assert.match(csv, /30 秒內的有效次數/);
});

test('只給嘗試次數時的摘要：說不是測驗成績、不和常模比較', () => {
  const { res } = pushup({ reps: [{}, {}] });
  const v = structuredClone(res);
  v.headline = { ...v.headline, value: v.headline.attempts, label: '嘗試次數', attemptsOnly: true };
  const txt = summaryText(v);
  assert.match(txt, /不是測驗成績/);
  assert.ok(!/請對照你使用的手冊/.test(txt));
  assert.match(summaryText(res), /請對照你使用的手冊/);
});

test('背面拍的提醒：使用者選的就說是選的，偵測到時不會出現「0% 的畫面看不到臉」', () => {
  const user = pullup({}, { view: 'back' }).res.quality.warnings.find(w => w.id === 'back_view');
  assert.ok(user);
  assert.match(user.text, /你選了「背面」/);
  assert.ok(!/ 0% /.test(user.text));
  const auto = pullup({ back: true }).res.quality.warnings.find(w => w.id === 'back_view');
  assert.ok(auto, '模擬的背面（看不到臉）要被偵測到');
  assert.ok(!/(^|[^0-9])0%/.test(auto.text), auto.text);
  assert.equal(pullup({}).res.quality.warnings.find(w => w.id === 'back_view'), undefined, '正面不提醒');
});

// ---------- 四個邊界規則（審查第一輪：改壞了要有測試失敗） ----------
test('伏地挺身：影片結束時還在下面（沒推回來）的那一下不算', () => {
  const s = synthPushup({ reps: [{}, {}, {}, {}] });
  const cut = s.truth.reps[3].tBottom + 0.15;
  const res = analyze('pushup', s.frames.filter(f => f.t <= cut), { width: s.width, height: s.height });
  assert.equal(res.headline.attempts, 3);
  assert.equal(analyze('pushup', s.frames, { width: s.width, height: s.height }).headline.attempts, 4);
});

test('引體向上：影片結束時還在上面（沒降回）的那一下不算', () => {
  const s = synthPullup({ reps: [{}, {}, {}] });
  const cut = s.truth.reps[2].tTop + 0.1;
  const res = analyze('pullup', s.frames.filter(f => f.t <= cut), { width: s.width, height: s.height, barY: s.barY });
  assert.equal(res.headline.attempts, 2);
  assert.equal(analyze('pullup', s.frames, { width: s.width, height: s.height, barY: s.barY }).headline.attempts, 3);
});

test('伏地挺身：關節點在最低點跳回撐直幾格（短於 0.08 秒的去抖動）不會多算；不去抖動就會多算', () => {
  // 60 fps、最低點有 5 格（0.083 秒）的關節點突然變成撐直的樣子：平滑後高於 140° 的時間短於 0.08 秒
  const s = synthPushup({ reps: Array.from({ length: 3 }, () => ({ hold: 0.4, down: 1.2, up: 1.0 })), noise: 0, fps: 60 });
  const topFrame = s.frames.find(f => f.t >= s.truth.reps[0].tTop - 1e-6);
  const frames = s.frames.map(f => ({ ...f }));
  for (const tr of s.truth.reps) {
    const i = frames.findIndex(f => f.t >= tr.tBottom - 1e-6);
    for (let j = 0; j < 5; j++) frames[i + j] = { ...frames[i + j], lm: topFrame.lm };
  }
  const o = { width: s.width, height: s.height };
  assert.equal(analyze('pushup', frames, o).headline.attempts, 3);
  assert.equal(analyze('pushup', frames, { ...o, d: { debounceSec: 0 } }).headline.attempts, 6, '對照：這組資料確實會讓沒有去抖動的版本多算');
});

test('伏地挺身：影片開頭手臂沒撐直（< 155°）就開始下降的那一下不算', () => {
  const s = synthPushup({ reps: [{}, {}, {}], top0: 125, lead: 0.6 });
  const res = analyze('pushup', s.frames, { width: s.width, height: s.height });
  assert.equal(res.headline.attempts, 2);
  const ok = synthPushup({ reps: [{}, {}, {}], lead: 0.6 });
  assert.equal(analyze('pushup', ok.frames, { width: ok.width, height: ok.height }).headline.attempts, 3);
});
