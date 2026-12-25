// 紀錄、手動改判、CSV、摘要文字（規格 2.1、2.3、4、8.1「紀錄」）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSts, synthPushup, synthSls, synthTug, synthPullup } from '../../js/sports/fitness/synth.js';
import { analyze } from '../../js/sports/fitness/index.js';
import { applyEdits, repKey, emptyEdits, hasEdits } from '../../js/sports/fitness/edit.js';
import { buildRecord, historyCsv, resultCsv, summaryText, HISTORY_FIELDS } from '../../js/sports/fitness/records.js';
import { createFitnessHistory, HISTORY_PREFIX, loadSettings, saveSettings } from '../../js/app/fitness-store.js';
import { memoryStorage } from '../../js/app/shared/progress-store.js';

const sts = () => { const s = synthSts({}); return analyze('sts30', s.frames, { width: s.width, height: s.height }); };

test('手動改判：有效 → 無效、刪除、新增一下；大數字跟著更新，保留自動結果', () => {
  const base = analyze('pushup', synthPushup({}).frames, {});
  assert.equal(base.headline.value, 10);
  const e = emptyEdits();
  assert.equal(hasEdits(e), false);
  e.reps[repKey(base.reps[0])] = { valid: false };
  e.reps[repKey(base.reps[1])] = { deleted: true };
  e.added.push({ t: base.reps[9].tEnd + 1 });
  const r = applyEdits(base, e);
  assert.equal(r.edited, true);
  assert.equal(r.headline.value, 10 - 2 + 1);
  assert.equal(r.headline.attempts, 10);
  assert.equal(r.autoHeadline.value, 10);
  assert.equal(r.reps[0].edited, true);
  assert.deepEqual(r.reps[0].reasons, ['manual']);
  assert.ok(r.reps.find(x => x.added));
  assert.equal(base.headline.value, 10, '不改到自動結果');
  // 無效 → 有效
  const shallow = analyze('pushup', synthPushup({ reps: [{ bottom: 112 }, {}, {}] }).frames, {});
  const e2 = emptyEdits(); e2.reps[repKey(shallow.reps[0])] = { valid: true };
  assert.equal(applyEdits(shallow, e2).headline.value, 3);
});

test('手動改判在重新分析（拖曳 30 秒窗）之後還找得回同一下', () => {
  const s = synthSts({ duration: 36, cycles: Array.from({ length: 13 }, () => ({})) });
  const a = analyze('sts30', s.frames, { width: s.width, height: s.height });
  const e = emptyEdits(); e.reps[repKey(a.reps[5])] = { valid: false };
  const b = analyze('sts30', s.frames, { width: s.width, height: s.height, tStart: 2.0 });
  const r = applyEdits(b, e);
  assert.equal(r.reps.find(x => Math.abs(x.tPeak - a.reps[5].tPeak) < 0.1).valid, false);
});

test('計時類：拖曳起訖點 → 秒數重算、標「已手動修改」', () => {
  const t = synthTug({});
  const base = analyze('tug', t.frames, { width: t.width, height: t.height, markers: t.markers });
  const r = applyEdits(base, { ...emptyEdits(), timing: { tStart: base.timing.tStart + 0.1 } });
  assert.equal(r.edited, true);
  assert.ok(Math.abs(r.headline.value - (base.headline.value - 0.1)) < 0.051);
  assert.equal(r.timing.startAdjusted, true);
  const s = synthSls({ attempts: [{ side: 'L', hold: 8, end: 'video_end' }] });
  const sb = analyze('sls', s.frames, { width: s.width, height: s.height });
  assert.equal(sb.headline.atLeast, true);
  const e = emptyEdits(); e.reps[repKey(sb.attempts[0])] = { tStop: sb.attempts[0].tStop - 1 };
  const sr = applyEdits(sb, e);
  assert.ok(Math.abs(sr.headline.value - (sb.headline.value - 1)) < 0.051);
  assert.equal(sr.headline.atLeast, undefined);
  const sw = applyEdits(sb, { ...emptyEdits(), swapSides: true });
  assert.match(sw.headline.label, /右腳/);
});

test('紀錄：存、讀、刪除；只存數字；重新整理（重建紀錄庫）後還在', () => {
  const storage = memoryStorage();
  let t = Date.parse('2026-12-01T10:00:00Z');
  const h = createFitnessHistory({ storage, now: () => (t += 1000) });
  const res = sts();
  const s1 = h.save(res, { model: 'full' });
  assert.ok(s1.ok);
  const p = synthPullup({});
  h.save(analyze('pullup', p.frames, { width: p.width, height: p.height }), {});
  assert.equal(h.count('sts30'), 1);
  assert.equal(h.count(), 2);
  const again = createFitnessHistory({ storage });
  assert.equal(again.count(), 2);
  const rec = again.get(s1.id).record;
  assert.equal(rec.test, 'sts30');
  assert.equal(rec.headline.value, 12);
  assert.ok(!JSON.stringify(rec).includes('frames') && !JSON.stringify(rec).includes('lm'));
  for (const k of Object.keys(Object.fromEntries([...Array(storage.length)].map((_, i) => [storage.key(i), 1])))) assert.ok(k.startsWith(HISTORY_PREFIX));
  assert.ok(again.remove(s1.id).ok);
  assert.equal(createFitnessHistory({ storage }).count('sts30'), 0);
});

test('紀錄：每個測驗上限 200 筆（滿了回 limit）', () => {
  const h = createFitnessHistory({ storage: memoryStorage(), perTest: 3 });
  const res = sts();
  for (let i = 0; i < 3; i++) assert.ok(h.save(res, {}).ok);
  assert.deepEqual(h.save(res, {}), { ok: false, reason: 'limit', what: 'perTest' });
  const p = synthPushup({});
  assert.ok(h.save(analyze('pushup', p.frames, {}), {}).ok, '別的測驗不受影響');
});

test('紀錄：版本較新的資料 → 唯讀', () => {
  const storage = memoryStorage();
  const h = createFitnessHistory({ storage });
  h.save(sts(), {});
  storage.setItem(HISTORY_PREFIX + 'index', JSON.stringify({ v: 9, records: [] }));
  const h2 = createFitnessHistory({ storage });
  assert.equal(h2.readonly, true);
  assert.equal(h2.save(sts(), {}).reason, 'readonly');
});

test('CSV：紀錄列表與每一下的欄位正確（UTF-8 BOM、表頭）', () => {
  const h = createFitnessHistory({ storage: memoryStorage() });
  h.save(applyEdits(sts(), { ...emptyEdits(), added: [{ t: 20 }] }), { model: 'full' });
  const csv = h.csv();
  assert.ok(csv.startsWith('\uFEFF'));
  const lines = csv.slice(1).trim().split('\r\n');
  assert.equal(lines[0], HISTORY_FIELDS.join(','));
  assert.match(lines[1], /30 秒椅子坐站,13,次,30 秒內的有效次數,13,高,是,model=full/);
  const rc = resultCsv(sts()).slice(1).trim().split('\r\n');
  assert.equal(rc[0], '序號,時間（秒）,判定,無效原因,在計時內,關鍵數值,已手動修改');
  assert.equal(rc.length, 13);
  const t = synthTug({});
  const tc = resultCsv(analyze('tug', t.frames, { width: t.width, height: t.height, markers: t.markers }));
  assert.match(tc, /總時間/);
  const s = synthSls({ attempts: [{ side: 'L', hold: 5 }] });
  assert.match(resultCsv(analyze('sls', s.frames, { width: s.width, height: s.height })), /抬起的腳放下/);
  assert.ok(historyCsv([]).startsWith('\uFEFF'));
});

test('摘要文字：數字＋信心＋「不是醫療判讀」，沒有臨床用語', () => {
  const txt = summaryText(sts(), { date: new Date('2026-12-01') });
  assert.match(txt, /30 秒內的有效次數：12 次（共嘗試 12 次）/);
  assert.match(txt, /不是醫療判讀/);
  assert.ok(!/跌倒風險|衰弱|正常|異常|合格/.test(txt));
  const rec = buildRecord(sts(), { settings: { a: 1 }, now: 0 });
  assert.equal(rec.v, 1);
  assert.equal(rec.edited, false);
});

test('首頁設定：讀寫 motionlab.fitness.settings', () => {
  const st = memoryStorage();
  assert.deepEqual(loadSettings(st), {});
  saveSettings({ test: 'pushup' }, st);
  assert.deepEqual(loadSettings(st), { test: 'pushup' });
  st.setItem('motionlab.fitness.settings', '{壞掉');
  assert.deepEqual(loadSettings(st), {});
});

test('上線分級：不上線的測驗不在選單裡（開發用的 all 才列出）；即時模式只給完整上線的測驗', async () => {
  const { GATES, visibleTests, liveAllowed } = await import('../../js/sports/fitness/gates.js');
  const all = ['sts30', 'tug', 'sls', 'pushup', 'pullup'];
  const vis = visibleTests(all);
  assert.deepEqual(vis, all.filter(t => GATES[t].level !== 'hidden'));
  assert.deepEqual(visibleTests(all, true), all);
  for (const t of all) assert.equal(liveAllowed(t), GATES[t].level === 'full' && t !== 'tug');
  for (const t of all) assert.ok(['full', 'numbers', 'hidden'].includes(GATES[t].level));
});
