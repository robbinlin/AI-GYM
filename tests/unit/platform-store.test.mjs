// 平台：裝置上的紀錄庫（js/app/shared/progress-store.js 的 createStore）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage, isQuota, newRecordId } from '../../js/app/shared/progress-store.js';
import { memoryStorage as tennisMemory, isQuota as tennisQuota } from '../../js/app/tennis-storage.js';

const P = 'motionlab.rowing.history.';
let clock = Date.parse('2026-01-01T00:00:00Z');
const now = () => (clock += 1000);
const mk = (o = {}) => createStore({ prefix: P, storage: o.storage ?? memoryStorage(), now, ...o });

test('網球照舊匯出同樣的 memoryStorage、isQuota（共用同一份實作）', () => {
  assert.equal(tennisMemory, memoryStorage);
  assert.equal(tennisQuota, isQuota);
  assert.ok(isQuota({ name: 'QuotaExceededError' }) && isQuota({ code: 22 }) && !isQuota(new Error('x')));
});

test('前綴一律 motionlab.<id>.…', () => {
  assert.throws(() => createStore({ prefix: 'rowing.history.', storage: memoryStorage() }), TypeError);
  assert.throws(() => createStore({ prefix: 'motionlab.rowing.history', storage: memoryStorage() }), TypeError);
  assert.ok(createStore({ prefix: 'motionlab.beach-volleyball.matches.', storage: memoryStorage() }));
});

test('存、讀、列表（新到舊）、改、刪；鍵名是 前綴 + index／r.<id>', () => {
  const ls = memoryStorage();
  const s = mk({ storage: ls, summarize: (r) => ({ spm: r.spm }) });
  const a = s.save({ spm: 24 });
  assert.ok(a.ok && a.created);
  const b = s.save({ spm: 26 });
  assert.equal(s.list().length, 2);
  assert.deepEqual(s.list().map(x => x.spm), [26, 24]);
  assert.ok(ls.getItem(P + 'index') && ls.getItem(P + 'r.' + a.id));
  const g = s.get(a.id);
  assert.ok(g.ok); assert.equal(g.record.spm, 24); assert.equal(g.record.v, 1);
  const u = s.save({ ...g.record, spm: 25 });
  assert.ok(u.ok && !u.created);
  assert.equal(s.list().find(x => x.id === a.id).spm, 25);
  assert.ok(s.remove(b.id).ok);
  assert.equal(s.list().length, 1);
  assert.equal(s.get(b.id).reason, 'missing');
  assert.equal(ls.getItem(P + 'r.' + b.id), null);
  // 重新開啟（另一個分頁或重新整理）讀得到同樣的資料
  const s2 = mk({ storage: ls });
  assert.deepEqual(s2.list().map(x => x.id), [a.id]);
});

test('檢查：validate 不過、id 格式不對都不存', () => {
  const s = mk({ validate: (r) => (r.spm > 0 ? { ok: true, record: r } : { ok: false, errors: ['spm'] }) });
  assert.equal(s.save({ spm: -1 }).reason, 'invalid');
  assert.equal(s.save({ id: 'a b', spm: 1 }).reason, 'invalid');
  assert.equal(s.save({ id: 'ok-id-1', at: 'not a date', spm: 1 }).reason, 'invalid');
  assert.equal(s.list().length, 0);
});

test('上限：筆數與字元數，超過回報 limit', () => {
  const s = mk({ limits: { records: 3, bytes: 1_000_000 } });
  for (let i = 0; i < 3; i++) assert.ok(s.save({ n: i }).ok);
  const r = s.save({ n: 9 });
  assert.equal(r.reason, 'limit'); assert.equal(r.what, 'records');
  const t = mk({ limits: { records: 100, bytes: 400 } });
  assert.equal(t.save({ big: 'x'.repeat(600) }).reason, 'limit');
  assert.ok(t.status().usage.bytes <= 400);
});

test('空間不足：回報 quota，已存的資料不會只寫一半（索引寫不進去就把內容還原）', () => {
  const ls = memoryStorage();
  const s = mk({ storage: ls });
  const a = s.save({ n: 1 });
  const realSet = ls.setItem.bind(ls);
  let failIndex = true;
  ls.setItem = (k, v) => { if (k === P + 'index' && failIndex) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); realSet(k, v); };
  const r = s.save({ id: 'zzzz9999', n: 2 });
  assert.equal(r.reason, 'quota');
  assert.equal(ls.getItem(P + 'r.zzzz9999'), null, '內容已還原');
  assert.deepEqual(s.list().map(x => x.id), [a.id]);
  failIndex = false;
  assert.ok(s.save({ id: 'zzzz9999', n: 2 }).ok);
});

test('瀏覽器不讓存：改用記憶體，persistent = false，照樣能用', () => {
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() {}, key() { return null; }, length: 0 };
  const s = mk({ storage: blocked });
  assert.equal(s.persistent, false);
  assert.ok(s.save({ n: 1 }).ok);
  assert.equal(s.list().length, 1);
  const none = createStore({ prefix: P, storage: null });
  assert.equal(none.persistent, false);
});

test('版本：舊版本一版一版升級；比自己新的唯讀並說明', () => {
  const ls = memoryStorage();
  const v1 = createStore({ prefix: P, storage: ls, now, version: 1 });
  const a = v1.save({ strokes: 10 });
  const v2 = createStore({ prefix: P, storage: ls, now, version: 2, migrations: { 1: (r) => ({ ...r, v: 2, spm: r.strokes * 2 }) }, summarize: (r) => ({ spm: r.spm }) });
  assert.equal(v2.status().migrated, true);
  const g = v2.get(a.id);
  assert.ok(g.ok); assert.equal(g.record.v, 2); assert.equal(g.record.spm, 20);
  assert.equal(v2.list()[0].spm, 20, '索引摘要依升級後的內容重算');
  // 新版存過之後，舊版程式打開：唯讀
  v2.save({ spm: 30 });
  const old = createStore({ prefix: P, storage: ls, now, version: 1 });
  assert.equal(old.readonly, true);
  assert.equal(old.save({ x: 1 }).reason, 'readonly');
  assert.equal(old.remove(a.id).reason, 'readonly');
  // 升不上去（沒有遷移函式）的紀錄標成損壞，不會讓整個紀錄庫壞掉
  const ls2 = memoryStorage();
  createStore({ prefix: P, storage: ls2, now, version: 1 }).save({ id: 'aaaa1111', n: 1 });
  const v3 = createStore({ prefix: P, storage: ls2, now, version: 3, migrations: {} });
  assert.equal(v3.get('aaaa1111').reason, 'invalid');
  assert.ok(v3.isBad('aaaa1111'));
});

test('索引壞掉：保留一份原文、重建；內容鍵還在的紀錄補回索引', () => {
  const ls = memoryStorage();
  const s = mk({ storage: ls });
  const a = s.save({ n: 1 }), b = s.save({ n: 2 });
  ls.setItem(P + 'index', '{not json');
  const s2 = mk({ storage: ls });
  assert.ok(s2.status().broken && s2.status().broken.text === '{not json');
  assert.deepEqual(s2.list().map(x => x.id).sort(), [a.id, b.id].sort());
  // 索引有、內容不見：標成損壞
  ls.removeItem(P + 'r.' + a.id);
  const s3 = mk({ storage: ls });
  assert.ok(s3.isBad(a.id));
});

test('匯出、匯入：同 id 略過，壞的不收，別的功能的檔不收', () => {
  const s = mk();
  s.save({ n: 1 }); s.save({ n: 2 });
  const out = s.exportJSON();
  assert.equal(out.kind, 'motionlab.rowing.history');
  assert.equal(out.records.length, 2);
  const t = mk();
  const r = t.importJSON(JSON.stringify(out));
  assert.deepEqual([r.ok, r.added, r.skipped], [true, 2, 0]);
  const again = t.importJSON(out);
  assert.deepEqual([again.added, again.skipped], [0, 2]);
  const broken = { ...out, records: [...out.records, { id: 'x' }] };
  assert.equal(mk().importJSON(broken).invalid, 1);
  assert.equal(t.importJSON('nope').reason, 'invalid');
  assert.equal(t.importJSON({ ...out, kind: 'motionlab.sprint.history' }).reason, 'invalid');
  assert.equal(t.importJSON({ ...out, v: 9 }).reason, 'newer');
});

test('刪除全部只刪自己前綴的鍵；onChange 會通知', () => {
  const ls = memoryStorage();
  ls.setItem('motionlab.tennis.progress.index', 'keep');
  ls.setItem('motionlab.rowing.historyX', 'keep');
  const s = mk({ storage: ls });
  let n = 0; s.onChange(() => n++);
  s.save({ n: 1 });
  assert.ok(s.removeAll().ok);
  assert.equal(n, 2);
  assert.equal(s.list().length, 0);
  assert.equal(ls.getItem('motionlab.tennis.progress.index'), 'keep');
  assert.equal(ls.getItem('motionlab.rowing.historyX'), 'keep');
});

test('newRecordId：只有英數，長度合理', () => {
  const id = newRecordId(Date.parse('2026-01-01T00:00:00Z'), () => 0.5);
  assert.match(id, /^[a-z0-9]{8,20}$/);
});
