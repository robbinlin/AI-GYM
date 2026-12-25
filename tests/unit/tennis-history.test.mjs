// 「我的進度」的儲存與管理（規格第 5、6 節、11.1 的 H1–H16）。儲存用記憶體裡的假 localStorage 測。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTennisRaw, BAD } from '../../js/sports/tennis/demo.js';
import { analyzeTennis } from '../../js/sports/tennis/session.js';
import { METRIC } from '../../js/sports/tennis/metrics.js';
import {
  sessionFromResult, summarize, trendOf, badCount, validateIndex, validateSession, migrateIndex, PROGRESS_V, LIMITS, FORMAT,
  planImport, safeText, emptyIndex, oldestDeletable, removeSessionFrom,
} from '../../js/sports/tennis/history.js';
import { createProgressStore, memoryStorage, INDEX_KEY, SESSION_KEY, PREFIX } from '../../js/app/tennis-storage.js';

const fh = (o = {}) => ({ kind: 'forehand', ...o });
/** 假的 localStorage：可以指定第 N 次 setItem 丟空間不足（只有那一次）、或整個不能用。 */
function fakeStorage({ failAt = Infinity, blocked = false } = {}) {
  const m = memoryStorage();
  let writes = 0;
  return {
    get length() { if (blocked) throw new Error('SecurityError'); return m.length; },
    key: (i) => m.key(i),
    getItem: (k) => { if (blocked) throw new Error('SecurityError'); return m.getItem(k); },
    setItem: (k, v) => { if (blocked) throw new Error('SecurityError'); writes++; if (writes === failAt) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } m.setItem(k, v); },
    removeItem: (k) => m.removeItem(k),
    raw: m, get writes() { return writes; }, set failAt(v) { failAt = v; writes = 0; },
  };
}
let clock = Date.UTC(2026, 11, 20, 9, 0, 0);
const now = () => (clock += 1000);
const RES = analyzeTennis(makeTennisRaw({ headingDeg: 90, strokes: [fh(BAD), fh(), fh({ turn: 30 })] }));
function rec(store, pid, extra = {}) {
  return sessionFromResult(RES, { id: store.newId(), profileId: pid, at: new Date(now()).toISOString(), label: 'clip_01', source: { name: 'clip_01.mp4', size: 12345, duration: 9.1, width: 720, height: 1280, fps: 30, slow: 1 }, edits: {}, ...extra });
}
const consistent = (fs) => {
  // 索引與內容鍵一致：索引裡的每一筆都有內容，內容鍵都在索引裡
  const idx = JSON.parse(fs.raw.getItem(INDEX_KEY) || '{"sessions":[]}');
  const ids = new Set(idx.sessions.map(s => s.id));
  const keys = []; for (let i = 0; i < fs.raw.length; i++) { const k = fs.raw.key(i); if (k.startsWith(PREFIX + 's.')) keys.push(k.slice((PREFIX + 's.').length)); }
  return keys.length === ids.size && keys.every(k => ids.has(k));
};

test('H1 從無到有：沒有任何鍵時讀取得到空的 v:1 索引，不丟例外', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  assert.deepEqual(s.index, emptyIndex());
  assert.equal(s.index.v, 1);
  assert.equal(s.status().persistent, true);
  assert.equal(s.status().readonly, false);
});

test('H2 存、讀、列表、改名、加備註、刪除：來回一致；刪除後索引與內容鍵都不見', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  const r = rec(s, p.id);
  assert.equal(s.saveSession(r).ok, true);
  assert.deepEqual(s.getSession(r.id).session, validateSession(r).session);
  assert.equal(s.sessionsOf(p.id).length, 1);
  assert.equal(s.updateSessionMeta(r.id, { label: '正拍練習', note: '第二組' }).ok, true);
  assert.equal(s.getSession(r.id).session.label, '正拍練習');
  assert.equal(s.getSession(r.id).session.note, '第二組');
  assert.equal(s.index.sessions[0].label, '正拍練習');
  // 原地更新：同一個 id 再存一次不會多一筆
  assert.equal(s.saveSession({ ...s.getSession(r.id).session, note: '改過' }).created, false);
  assert.equal(s.index.sessions.length, 1);
  // 換一個 store 物件讀同一份儲存：資料一樣
  const s2 = createProgressStore({ storage: fs, now });
  assert.deepEqual(s2.index, s.index);
  assert.equal(s.deleteSession(r.id).ok, true);
  assert.equal(s.index.sessions.length, 0);
  assert.equal(fs.raw.getItem(SESSION_KEY(r.id)), null);
  assert.ok(consistent(fs));
});

test('H3 紀錄摘要：trend 與直接算的中位數、百分位一致；不含影片內容；每筆 < 25 KB', () => {
  const r = sessionFromResult(RES, { id: 'abc123', profileId: 'p1', at: '2026-12-20T09:00:00.000Z', label: 'x', source: { name: 'x.mp4' } });
  const turns = RES.strokes.filter(s => s.type === 'forehand').map(s => s.metrics.turn).sort((a, b) => a - b);
  const t = r.trend.forehand.turn;
  assert.ok(Math.abs(t[0] - turns[1]) < 0.06, `中位數 ${t[0]} vs ${turns[1]}`);
  assert.ok(Math.abs(t[1] - (turns[0] + turns[1]) / 2) < 0.06, '第 25 百分位（線性內插）');
  assert.ok(Math.abs(t[2] - (turns[1] + turns[2]) / 2) < 0.06, '第 75 百分位');
  assert.equal(t[3], 3);
  assert.equal(t[4], RES.strokes.filter(s => s.flags.includes('turn')).length);
  const text = JSON.stringify(r);
  assert.ok(text.length < 25 * 1024, `${text.length} 字元`);
  assert.ok(!/blob:|data:|"lm"|"world"/.test(text), '不含影片或關節點');
  const sum = summarize(r);
  assert.deepEqual(sum.trend, r.trend); assert.equal(sum.n, 3); assert.equal(sum.bytes, text.length);
  // 60 拍以上只存前 60 拍，trend 用全部
  const many = { ...RES, strokes: Array.from({ length: 70 }, (_, i) => ({ ...RES.strokes[i % 3], index: i })) };
  const big = sessionFromResult(many, { id: 'big1', profileId: 'p1', at: '2026-12-20T09:00:00.000Z', label: 'x' });
  assert.equal(big.strokes.length, 60); assert.equal(big.truncated, true); assert.equal(big.n, 70);
  assert.equal(big.trend.forehand.turn[3], 70);
});

test('H4 匯出 JSON 再匯入到空裝置：內容完全相同', () => {
  const a = createProgressStore({ storage: fakeStorage(), now });
  const p = a.addProfile('小明').profile, q = a.addProfile('阿華').profile;
  for (const pid of [p.id, p.id, q.id]) a.saveSession(rec(a, pid));
  a.updateSessionMeta(a.index.sessions[0].id, { note: '有備註' });
  const out = a.exportJSON({});
  assert.equal(out.format, FORMAT); assert.equal(out.v, 1); assert.ok(out.note.includes('不含動作片段'));
  const b = createProgressStore({ storage: fakeStorage(), now });
  const plan = b.previewImport(JSON.stringify(out));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.plan.counts, { profiles: 2, sessions: 3, dup: 0, bad: 0 });
  assert.equal(b.importPlan(plan.plan, {}).ok, true);
  const back = b.exportJSON({});
  assert.deepEqual({ ...back, exportedAt: 0 }, { ...out, exportedAt: 0 });
  // 只匯出一位球員
  assert.equal(a.exportJSON({ profileId: q.id }).sessions.length, 1);
});

test('H5 匯入：重複、壞掉的一筆、較新版本、不是本格式、超過 5 MB；都不丟例外、不改動現有資料', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  s.saveSession(rec(s, p.id));
  const out = s.exportJSON({});
  const before = JSON.stringify([...Array(fs.raw.length)].map((_, i) => [fs.raw.key(i), fs.raw.getItem(fs.raw.key(i))]));
  // 重複：略過
  const dup = s.previewImport(JSON.stringify(out));
  assert.equal(dup.plan.counts.dup, 1); assert.equal(dup.plan.sessions.length, 0);
  // 壞掉的一筆：略過並計數（其他照常）
  const r2 = rec(s, p.id);
  const broken = { ...out, sessions: [...out.sessions, { ...r2, strokes: 'oops' }, { ...rec(s, p.id), id: '../../evil' }, rec(s, p.id)] };
  const b = s.previewImport(JSON.stringify(broken));
  assert.equal(b.ok, true); assert.equal(b.plan.counts.bad, 2); assert.equal(b.plan.sessions.length, 1);
  for (const [txt, why] of [[JSON.stringify({ ...out, v: 2 }), 'newer'], [JSON.stringify({ hello: 1 }), 'format'], ['{not json', 'json'], [JSON.stringify([1, 2]), 'format'], ['x'.repeat(LIMITS.importBytes + 1), 'size'], [JSON.stringify({ format: FORMAT, v: 1, profiles: {}, sessions: [] }), 'shape']]) {
    const r = s.previewImport(txt);
    assert.equal(r.ok, false); assert.equal(r.reason, why);
  }
  assert.equal(s.previewImport('{}', 6 * 1024 * 1024).reason, 'size');
  // 惡意的鍵不會汙染物件原型
  const evil = JSON.parse(JSON.stringify(out));
  evil.sessions[0] = { ...evil.sessions[0], id: 'zz9', types: JSON.parse('{"__proto__":{"polluted":1},"forehand":2}'), edits: { types: JSON.parse('{"__proto__":{"x":1}}') } };
  const e = s.previewImport(JSON.stringify(evil));
  assert.equal(e.ok, true); assert.equal({}.polluted, undefined); assert.equal(e.plan.sessions[0].types.forehand, 2);
  assert.equal(Object.getPrototypeOf(e.plan.sessions[0].types), Object.prototype);
  const after = JSON.stringify([...Array(fs.raw.length)].map((_, i) => [fs.raw.key(i), fs.raw.getItem(fs.raw.key(i))]));
  assert.equal(after, before, '預覽不改動任何資料');
});

test('H6 同名不同 id 的球員：回報衝突，「合併」與「另存新球員」兩種選擇都正確', () => {
  const a = createProgressStore({ storage: fakeStorage(), now });
  const pa = a.addProfile('小明').profile; a.saveSession(rec(a, pa.id)); a.saveSession(rec(a, pa.id));
  const file = JSON.stringify(a.exportJSON({}));
  for (const choice of ['merge', 'new']) {
    const b = createProgressStore({ storage: fakeStorage(), now });
    const pb = b.addProfile('小明').profile; b.saveSession(rec(b, pb.id));
    const plan = b.previewImport(file).plan;
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].existingId, pb.id);
    assert.equal(b.importPlan(plan, { [pa.id]: choice }).ok, true);
    if (choice === 'merge') { assert.equal(b.index.profiles.length, 1); assert.equal(b.sessionsOf(pb.id).length, 3); }
    else { assert.equal(b.index.profiles.length, 2); assert.equal(b.sessionsOf(pb.id).length, 1); assert.equal(b.sessionsOf(pa.id).length, 2); }
    for (const sm of b.index.sessions) assert.equal(b.getSession(sm.id).session.profileId, sm.profileId);
  }
});

test('H7 CSV：列數＝拍數＋1、有 BOM、以 = 開頭的名稱加單引號、含逗號引號換行仍合法', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('=HYPERLINK("x")').profile;
  const r = rec(s, p.id, { label: '+正拍, "第一組"' });
  s.saveSession(r); s.updateSessionMeta(r.id, { note: '多行\n備註, 有"引號"' });
  const csv = s.exportCSV({});
  assert.equal(csv.charCodeAt(0), 0xfeff);
  // 簡單的 CSV 解析（雙引號欄位、CRLF 分列）
  const rows = []; let row = [], cell = '', inq = false;
  const body = csv.slice(1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inq) { if (ch === '"') { if (body[i + 1] === '"') { cell += '"'; i++; } else inq = false; } else cell += ch; }
    else if (ch === '"') inq = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r' && body[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += ch;
  }
  row.push(cell); rows.push(row);
  assert.equal(rows.length, RES.strokes.length + 1);
  assert.ok(rows.every(x => x.length === rows[0].length), '每列欄位數相同');
  assert.equal(rows[1][0], `'=HYPERLINK("x")`);
  assert.equal(rows[1][2], `'+正拍, "第一組"`);
  assert.equal(rows[1][3], '多行\n備註, 有"引號"');
  assert.equal(safeText('-3+A1'), "'-3+A1"); assert.equal(safeText('@x'), "'@x"); assert.equal(safeText('ok'), 'ok');
  assert.equal(safeText('-3'), '-3', '單純的數字不加單引號（數值欄照常可以計算）');
  assert.ok(rows[0].includes('算法版本') && rows[1].includes('tn-2'));
});

test('H8 空間不足：第 N 次寫入丟 QuotaExceededError → { ok:false, reason:"quota" }，沒有只寫一半的狀態', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  s.saveSession(rec(s, p.id));
  const idxBefore = fs.raw.getItem(INDEX_KEY);
  for (const n of [1, 2]) {   // 1：寫內容時就滿了；2：內容寫進去了、寫索引時滿了
    fs.failAt = n;
    const r = s.saveSession(rec(s, p.id));
    assert.deepEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'quota' });
    assert.equal(fs.raw.getItem(INDEX_KEY), idxBefore);
    assert.ok(consistent(fs), `第 ${n} 次寫入失敗後索引與內容一致`);
    assert.equal(s.index.sessions.length, 1, '記憶體裡的資料保留原狀');
  }
  // 原地更新時索引寫不進去：內容還原成舊的
  const id = s.index.sessions[0].id, old = fs.raw.getItem(SESSION_KEY(id));
  fs.failAt = 2;
  assert.equal(s.updateSessionMeta(id, { note: '新的' }).reason, 'quota');
  assert.equal(fs.raw.getItem(SESSION_KEY(id)), old);
  fs.failAt = Infinity;
  assert.equal(s.saveSession(rec(s, p.id)).ok, true);
});

test('H9 localStorage 完全不能用：回報 blocked，記憶體模式下功能照常', () => {
  for (const storage of [fakeStorage({ blocked: true }), null]) {
    const s = createProgressStore({ storage, now });
    assert.equal(s.status().persistent, false);
    const p = s.addProfile('我').profile;
    assert.equal(s.saveSession(rec(s, p.id)).ok, true);
    assert.equal(s.index.sessions.length, 1);
    assert.equal(s.exportJSON({}).sessions.length, 1);
  }
});

test('H10 壞掉的索引（不是 JSON、是陣列、缺欄位）：原字串另存一份，新的空索引可以用', () => {
  for (const bad of ['{oops', '[1,2,3]', '{"v":1,"profiles":[]}', '"just a string"', '{"v":"1","profiles":[],"sessions":[],"pairs":[]}']) {
    const fs = fakeStorage(); fs.raw.setItem(INDEX_KEY, bad);
    const s = createProgressStore({ storage: fs, now });
    const st = s.status();
    assert.ok(st.broken && st.broken.text === bad, bad);
    assert.equal(fs.raw.getItem(st.broken.key), bad);
    assert.deepEqual(s.index.profiles, []);
    assert.equal(s.addProfile('我').ok, true);
    // 只留最近一份
    const s2 = createProgressStore({ storage: (fs.raw.setItem(INDEX_KEY, '{again'), fs), now });
    let n = 0; for (let i = 0; i < fs.raw.length; i++) if (fs.raw.key(i).startsWith(PREFIX + 'broken.')) n++;
    assert.equal(n, 1); assert.equal(s2.status().broken.text, '{again');
  }
});

test('H11 遷移：測試用的假舊版 v:0 跑過遷移函式得到合法的 v:1；v:2 的資料進入唯讀', () => {
  const v0 = { v: 0, players: [{ id: 'p1', name: '舊的我' }], records: [] };
  const migrations = { 0: (o) => ({ v: 1, activeProfile: o.players[0]?.id ?? null, autoSave: true, profiles: o.players.map(p => ({ ...p, hand: '', focus: null, focusLog: [] })), sessions: [], pairs: [] }) };
  const m = migrateIndex(v0, migrations);
  assert.equal(m.ok, true); assert.equal(m.obj.v, 1); assert.equal(validateIndex(m.obj).ok, true);
  assert.equal(migrateIndex(v0).ok, false, '缺少遷移函式時不硬讀');
  const fs = fakeStorage(); fs.raw.setItem(INDEX_KEY, JSON.stringify(v0));
  const s = createProgressStore({ storage: fs, now, migrations });
  assert.equal(s.status().migrated, true); assert.equal(s.index.profiles[0].name, '舊的我');
  assert.equal(JSON.parse(fs.raw.getItem(INDEX_KEY)).v, 1, '遷移成功後寫回');
  // 寫回失敗：繼續用記憶體裡的新物件，原本的資料不動
  const fs2 = fakeStorage({ failAt: 2 }); fs2.raw.setItem(INDEX_KEY, JSON.stringify(v0));
  const s2 = createProgressStore({ storage: fs2, now, migrations });
  assert.equal(s2.index.v, 1); assert.equal(JSON.parse(fs2.raw.getItem(INDEX_KEY)).v, 0);
  // 較新版本：唯讀
  const fs3 = fakeStorage(); fs3.raw.setItem(INDEX_KEY, JSON.stringify({ v: 2, activeProfile: null, profiles: [{ id: 'p9', name: '未來' }], sessions: [], pairs: [], future: true }));
  const s3 = createProgressStore({ storage: fs3, now });
  assert.equal(s3.status().readonly, true);
  assert.equal(s3.index.profiles[0].name, '未來');
  assert.equal(s3.addProfile('我').reason, 'readonly');
  assert.equal(s3.deleteAll().reason, 'readonly');
  assert.equal(JSON.parse(fs3.raw.getItem(INDEX_KEY)).future, true, '不改動較新的資料');
  assert.equal(s3.exportJSON({}).profiles.length, 1, '唯讀時仍可匯出');
});

test('H12 上限：第 301 筆、超過 2.5 MB、第 13 位球員；「刪除最舊的 20 筆」不刪基準與對照組', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  for (let i = 0; i < 12; i++) assert.equal(s.addProfile(`球員${i}`).ok, true);
  assert.deepEqual(s.addProfile('第13位'), { ok: false, reason: 'limit', what: 'profiles' });
  const pid = s.index.profiles[0].id;
  // 300 筆：用很小的紀錄填滿（只有 1 拍）
  const small = { ...RES, strokes: RES.strokes.slice(0, 1) };
  const ids = [];
  for (let i = 0; i < 300; i++) { const r = sessionFromResult(small, { id: s.newId(), profileId: pid, at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), label: `s${i}` }); assert.equal(s.saveSession(r).ok, true, `第 ${i + 1} 筆`); ids.push(r.id); }
  const r301 = s.saveSession(sessionFromResult(small, { id: s.newId(), profileId: pid, at: new Date().toISOString(), label: 'x' }));
  assert.deepEqual({ ok: r301.ok, reason: r301.reason, what: r301.what }, { ok: false, reason: 'limit', what: 'sessions' });
  // 最舊的兩筆設成基準與對照組
  s.updateProfile(pid, (p) => { p.focus = { metric: 'turn', type: 'forehand', setAt: null, baseline: ids[0] }; });
  const idx = JSON.parse(JSON.stringify(s.index));
  idx.pairs.push({ id: 'pr1', profileId: pid, a: ids[1], b: ids[2], metric: 'turn', type: 'forehand' });
  const del = oldestDeletable(idx, 20);
  assert.equal(del.length, 20);
  assert.ok(!del.includes(ids[0]) && !del.includes(ids[1]) && !del.includes(ids[2]));
  assert.equal(del[0], ids[3]);
  const r = s.deleteOldest(20);
  assert.equal(r.ok, true); assert.equal(s.index.sessions.length, 280);
  assert.ok(s.index.sessions.some(x => x.id === ids[0]));
  // 用量上限：大紀錄塞到 2.5 MB
  const s2 = createProgressStore({ storage: fakeStorage(), now });
  const p2 = s2.addProfile('我').profile;
  const big = { ...RES, strokes: Array.from({ length: 60 }, (_, i) => ({ ...RES.strokes[i % 3], index: i })) };
  let res2;
  for (let i = 0; i < 300; i++) { res2 = s2.saveSession(sessionFromResult(big, { id: s2.newId(), profileId: p2.id, at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), label: `big${i}`, note: 'x'.repeat(200) })); if (!res2.ok) break; }
  assert.deepEqual({ ok: res2.ok, reason: res2.reason, what: res2.what }, { ok: false, reason: 'limit', what: 'bytes' });
  assert.ok(s2.usage().bytes <= LIMITS.bytes);
  assert.ok(s2.usage().warn, '用量達 80% 要提醒');
});

test('H13 刪除基準、刪除對照組裡的一筆、刪除球員：索引沒有懸空的參照', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile, q = s.addProfile('你').profile;
  const [a, b, c] = [rec(s, p.id), rec(s, p.id), rec(s, q.id)];
  for (const r of [a, b, c]) s.saveSession(r);
  s.updateProfile(p.id, (x) => { x.focus = { metric: 'turn', type: 'forehand', setAt: a.at, baseline: a.id }; });
  // 直接把對照組寫進索引（M3 才有建立對照組的介面）
  const idx = JSON.parse(JSON.stringify(s.index)); idx.pairs.push({ id: 'pr1', profileId: p.id, a: a.id, b: b.id, metric: 'turn', type: 'forehand', verdict: 'better' });
  const fs = fakeStorage(); const s2 = createProgressStore({ storage: fs, now });
  fs.raw.setItem(INDEX_KEY, JSON.stringify(idx)); for (const r of [a, b, c]) fs.raw.setItem(SESSION_KEY(r.id), JSON.stringify(validateSession(r).session));
  s2.load();
  assert.equal(s2.index.pairs.length, 1);
  assert.equal(s2.deleteSession(a.id).ok, true);
  const pp = s2.index.profiles.find(x => x.id === p.id);
  assert.equal(pp.focus.metric, 'turn', '練習重點保留'); assert.equal(pp.focus.baseline, null, '基準清空');
  assert.equal(s2.index.pairs.length, 0, '對照組一併刪除');
  assert.equal(s2.deleteProfile(q.id).ok, true);
  assert.equal(s2.index.sessions.length, 1); assert.equal(fs.raw.getItem(SESSION_KEY(c.id)), null);
  assert.equal(validateIndex(s2.index).errors.length, 0, '沒有懸空的參照');
  // 純函式版本也一樣
  const after = removeSessionFrom(idx, b.id);
  assert.equal(after.pairs.length, 0);
});

test('H14 對帳：索引有而內容不見 → 標成損壞；內容在而索引沒有 → 補回', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  const a = rec(s, p.id), b = rec(s, p.id); s.saveSession(a); s.saveSession(b);
  fs.raw.removeItem(SESSION_KEY(a.id));                       // 內容不見
  const idx = JSON.parse(fs.raw.getItem(INDEX_KEY)); idx.sessions = idx.sessions.filter(x => x.id !== b.id);
  fs.raw.setItem(INDEX_KEY, JSON.stringify(idx));              // 索引裡少了 b
  fs.raw.setItem(SESSION_KEY('junk1'), '{bad');               // 壞掉的內容不補回
  const s2 = createProgressStore({ storage: fs, now });
  assert.equal(s2.isBad(a.id), true);
  assert.ok(s2.index.sessions.some(x => x.id === b.id), 'b 補回索引');
  assert.ok(!s2.index.sessions.some(x => x.id === 'junk1'));
  assert.equal(s2.getSession(a.id).ok, false);
  // 損壞的那一筆可以刪掉
  assert.equal(s2.deleteSession(a.id).ok, true); assert.equal(s2.isBad(a.id), false);
  // 索引整個壞掉：內容還在的紀錄經由對帳找回來
  fs.raw.setItem(INDEX_KEY, '{broken');
  const s3 = createProgressStore({ storage: fs, now });
  assert.ok(s3.status().broken); assert.ok(s3.index.sessions.some(x => x.id === b.id));
  assert.equal(s3.index.profiles[0].name, '找回的紀錄');
});

test('H15 驗證：名稱超長被截斷、id 含奇怪字元被拒絕、不認得的欄位被保留', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('一二三四五六七八九十一二三四五六七八九十一二三四五六').profile;
  assert.equal([...p.name].length, 24);
  assert.equal(s.addProfile('   ').ok, false);
  const r = rec(s, p.id);
  assert.equal(validateSession({ ...r, id: 'a/b' }).ok, false);
  assert.equal(validateSession({ ...r, id: '<script>' }).ok, false);
  assert.equal(validateSession({ ...r, profileId: '' }).ok, false);
  assert.equal(validateSession({ ...r, strokes: [{ ...r.strokes[0], m: { turn: 'NaN' } }] }).session.strokes[0].m.turn, undefined);
  assert.equal(validateSession({ ...r, label: 'x'.repeat(100) }).session.label.length, 40);
  assert.equal(validateSession({ ...r, note: 'y'.repeat(500) }).session.note.length, 200);
  const extra = validateSession({ ...r, futureField: { a: 1 } }).session;
  assert.deepEqual(extra.futureField, { a: 1 });
  const vi = validateIndex({ ...emptyIndex(), profiles: [{ id: 'p1', name: 'x', color: 'red' }, { id: 'bad id', name: 'y' }], somethingNew: 5 });
  assert.equal(vi.ok, true); assert.equal(vi.index.somethingNew, 5); assert.equal(vi.index.profiles.length, 1); assert.equal(vi.index.profiles[0].color, 'red');
  assert.equal(vi.errors.length, 1);
});

test('H16 門檻改變：從舊紀錄重算的超標拍數跟著變（flags 不是事實）', () => {
  const r = sessionFromResult(RES, { id: 'h16', profileId: 'p1', at: '2026-12-20T09:00:00.000Z', label: 'x' });
  const before = badCount(r, 'forehand', 'turn');
  const saved = METRIC.turn.bad;
  try {
    METRIC.turn.bad = () => true;
    assert.equal(badCount(r, 'forehand', 'turn'), 3);
    assert.equal(trendOf(r.strokes).forehand.turn[4], 3);
    assert.notEqual(before, 3);
    assert.deepEqual(r.strokes.map(s => s.flags.includes('turn')), RES.strokes.map(s => s.flags.includes('turn')), '存起來的 flags 是當時的快照，不變');
  } finally { METRIC.turn.bad = saved; }
  assert.equal(badCount(r, 'forehand', 'turn'), before);
});

test('另一個分頁改了資料：storage 事件後重新讀取；寫入前重新讀一次索引再合併', () => {
  const fs = fakeStorage();
  const a = createProgressStore({ storage: fs, now }), b = createProgressStore({ storage: fs, now });
  const p = a.addProfile('我').profile;
  let fired = 0; b.onChange(() => fired++);
  b.handleStorageEvent({ key: INDEX_KEY });
  assert.equal(fired >= 1, true); assert.equal(b.index.profiles.length, 1);
  // a 在 b 不知道的時候又加了一位；b 再加一位不會蓋掉 a 的
  a.addProfile('他');
  b.addProfile('她');
  assert.deepEqual(createProgressStore({ storage: fs, now }).index.profiles.map(x => x.name).sort(), ['他', '她', '我'].sort());
  void p;
});

test('效能：300 筆時存一筆（含更新索引）< 30 毫秒、匯出 JSON < 1 秒', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const pid = s.addProfile('我').profile.id;
  const small = { ...RES, strokes: RES.strokes.slice(0, 2) };
  for (let i = 0; i < 295; i++) s.saveSession(sessionFromResult(small, { id: s.newId(), profileId: pid, at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), label: `s${i}` }));
  // 存到第 296～300 筆，取 5 次裡最快的一次
  let dt = Infinity;
  // 量的是這支程式用掉的 CPU 時間（process.cpuUsage），不是牆上時間：別的程式搶 CPU 時，牆上時間會變長，CPU 時間不會
  const cpuMs = (u) => (u.user + u.system) / 1000;
  for (let k = 0; k < 5; k++) { const r = rec(s, pid); const c0 = process.cpuUsage(); assert.equal(s.saveSession(r).ok, true); dt = Math.min(dt, cpuMs(process.cpuUsage(c0))); }
  assert.ok(dt < 30, `${dt.toFixed(1)} 毫秒`);
  const t1 = performance.now(); const out = JSON.stringify(s.exportJSON({})); const dt2 = performance.now() - t1;
  assert.ok(dt2 < 1000 && out.length > 0, `${dt2.toFixed(0)} 毫秒`);
  void PROGRESS_V; void planImport;
});

// ---------- M3：練習重點與對照組的欄位；M4：時間線；M5：動作片段與保留影片（IndexedDB） ----------
import { timeline, timelineTypes, timelineMetrics } from '../../js/sports/tennis/history.js';
import { createMediaStore, MEDIA_LIMITS } from '../../js/app/tennis-storage.js';

test('練習重點：設定、改重點寫進 focusLog、刪掉基準後下一筆自動成為基準', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile;
  const a = rec(s, p.id); s.saveSession(a);
  assert.equal(s.setFocus(p.id, { metric: 'turn', type: 'forehand', baseline: a.id }).ok, true);
  let pf = s.index.profiles[0].focus;
  assert.equal(pf.baseline, a.id); assert.equal(pf.setAt, a.at, '期間從基準那筆算起');
  assert.equal(s.setFocus(p.id, { metric: 'xx', type: 'forehand' }).reason, 'invalid');
  assert.equal(s.setFocus(p.id, { metric: 'knee', type: 'forehand', baseline: a.id }).ok, true);
  assert.equal(s.index.profiles[0].focusLog.length, 1);
  assert.equal(s.index.profiles[0].focusLog[0].metric, 'turn');
  // 刪掉基準：重點保留、基準清空；下一筆有這個拍型的紀錄自動成為基準
  s.deleteSession(a.id);
  assert.equal(s.index.profiles[0].focus.metric, 'knee');
  assert.equal(s.index.profiles[0].focus.baseline, null);
  const b = rec(s, p.id); s.saveSession(b);
  assert.equal(s.index.profiles[0].focus.baseline, b.id);
  assert.equal(s.endFocus(p.id).ok, true);
  assert.equal(s.index.profiles[0].focus, null);
  assert.equal(s.index.profiles[0].focusLog.length, 2);
});

test('對照組：存、同樣兩筆同指標只留一個、更新選拍、刪紀錄時一併刪；標記 hasClip／hasVideo', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile;
  const a = rec(s, p.id), b = rec(s, p.id); s.saveSession(a); s.saveSession(b);
  const base = { profileId: p.id, a: a.id, b: b.id, metric: 'turn', type: 'forehand', strokeA: a.strokes[0].key, strokeB: b.strokes[1].key, anchor: 'metric', verdict: 'better', medA: 30, medB: 50 };
  const r1 = s.savePair({ ...base, id: undefined });
  assert.equal(r1.ok, true); assert.equal(r1.created, true);
  const r2 = s.savePair({ ...base, strokeA: a.strokes[2].key });
  assert.equal(r2.id, r1.id); assert.equal(r2.created, false);
  assert.equal(s.index.pairs.length, 1); assert.equal(s.index.pairs[0].strokeA, a.strokes[2].key);
  assert.equal(s.savePair({ ...base, b: 'nosuch' }).ok, false);
  assert.equal(s.savePair({ ...base, metric: 'zzz' }).reason, 'invalid');
  s.setFlags(a.id, { hasClip: true, hasVideo: true });
  assert.ok(s.index.sessions.find(x => x.id === a.id).hasClip && s.index.sessions.find(x => x.id === a.id).hasVideo);
  s.saveSession({ ...s.getSession(a.id).session, note: '改備註' });
  assert.ok(s.index.sessions.find(x => x.id === a.id).hasClip, '原地更新不會清掉標記');
  s.deleteSession(b.id);
  assert.equal(s.index.pairs.length, 0);
});

test('M4 時間線：點＝trend 的中位數與百分位（和表格同一份數字）、空心點、練習重點期間、對照組括線、算法改版斷線、只畫最近 60 筆', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile;
  const ids = [];
  for (let i = 0; i < 5; i++) { const r = rec(s, p.id, i === 1 ? { algo: 'tn-1' } : {}); if (i === 1) { r.algo = 'tn-1'; } if (i === 3) r.strokes = r.strokes.slice(0, 2); s.saveSession(r); ids.push(r.id); }
  s.setFocus(p.id, { metric: 'turn', type: 'forehand', baseline: ids[2] });
  s.savePair({ profileId: p.id, a: ids[2], b: ids[4], metric: 'turn', type: 'forehand', strokeA: null, strokeB: null, anchor: 'metric', verdict: 'same', medA: 1, medB: 1 });
  const tt = timelineTypes(s.index, p.id);
  assert.equal(tt.def, 'forehand');
  const tm = timelineMetrics(s.index, p.id, 'forehand');
  assert.ok(tm.main.includes('turn'));
  const tl = timeline(s.index, p.id, 'forehand', 'turn');
  assert.equal(tl.points.length, 5);
  tl.points.forEach((q, i) => { const t = s.index.sessions.find(x => x.id === ids[i]).trend.forehand.turn; assert.deepEqual([q.med, q.q1, q.q3, q.n, q.nBad, q.nGoal], t); });
  assert.equal(tl.points.filter(q => q.hollow).length, s.index.sessions.filter(x => x.trend.forehand.turn[3] < 3).length);
  assert.equal(tl.points[2].baseline, true);
  assert.deepEqual(tl.pairs.map(x => [x.ia, x.ib, x.verdict]), [[2, 4, 'same']]);
  assert.deepEqual(tl.breaks, [1, 2]);
  assert.equal(tl.focus.length, 1); assert.equal(tl.focus[0].i0, 2); assert.equal(tl.focus[0].i1, 4);
  const lim = timeline(s.index, p.id, 'forehand', 'turn', { limit: 3 });
  assert.equal(lim.points.length, 3); assert.equal(lim.earlier, 2); assert.equal(lim.points[0].id, ids[2]);
  const older = timeline(s.index, p.id, 'forehand', 'turn', { limit: 3, offset: 3 });
  assert.deepEqual(older.points.map(q => q.id), ids.slice(0, 2));
});

/** 最小的假 IndexedDB（只有這裡用到的部分）。quota：put 時丟空間不足。 */
function fakeIDB(opts = {}) {
  const dbs = new Map();
  return {
    open(name) {
      const req = {};
      queueMicrotask(() => {
        let db = dbs.get(name), fresh = false;
        if (!db) {
          fresh = true;
          const stores = new Map();
          db = {
            stores, objectStoreNames: { contains: (n) => stores.has(n) }, close() {},
            createObjectStore(n, o) { stores.set(n, { key: o.keyPath, m: new Map() }); },
            transaction(n) {
              const st = stores.get(n), t = {};
              const op = (fn) => { const r = {}; queueMicrotask(() => { try { r.result = fn(); r.onsuccess?.(); t.oncomplete?.(); } catch (e) { t.error = e; t.onabort?.(); } }); return r; };
              t.objectStore = () => ({
                put: (rec) => op(() => { if (opts.quota) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; } st.m.set(rec[st.key], rec); return rec[st.key]; }),
                get: (id) => op(() => st.m.get(id)), delete: (id) => op(() => { st.m.delete(id); }), getAll: () => op(() => [...st.m.values()]),
              });
              return t;
            },
          };
          dbs.set(name, db);
        }
        req.result = db;
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test('M5 IndexedDB 不能用：每個函式回傳 unavailable，不丟例外', async () => {
  const m = createMediaStore({ indexedDB: null });
  assert.equal(await m.available(), false);
  for (const r of [await m.putClip({ sessionId: 'a' }), await m.getClip('a'), await m.putVideo('a', { size: 10 }), await m.videoList(), await m.clipList()]) assert.equal(r.reason, 'unavailable');
  const bad = createMediaStore({ indexedDB: { open() { throw new Error('SecurityError'); } } });
  assert.equal((await bad.getClip('x')).reason, 'unavailable');
});

test('M5 動作片段：存、讀、超過 30 筆刪最舊的（不刪基準與最近的對照組）；空間不足回傳 quota', async () => {
  const m = createMediaStore({ indexedDB: fakeIDB(), storage: null });
  for (let i = 0; i < MEDIA_LIMITS.clips; i++) assert.equal((await m.putClip({ sessionId: 'c' + i, savedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), strokes: [] })).ok, true);
  assert.equal((await m.getClip('c3')).value.sessionId, 'c3');
  const r = await m.putClip({ sessionId: 'new', savedAt: '2026-02-01T00:00:00.000Z', strokes: [] }, ['c0']);
  assert.deepEqual(r.removed, ['c1']);
  assert.equal((await m.clipList()).list.length, MEDIA_LIMITS.clips);
  assert.ok((await m.getClip('c0')).value);
  await m.deleteFor('c0');
  assert.equal((await m.getClip('c0')).value, undefined);
  const q = createMediaStore({ indexedDB: fakeIDB({ quota: true }), storage: null });
  assert.equal((await q.putClip({ sessionId: 'x', strokes: [] })).reason, 'quota');
});

test('M5 保留影片：上限（4 支、200 MB、90 秒、剩餘空間 1.5 倍）', async () => {
  const m = createMediaStore({ indexedDB: fakeIDB(), storage: { estimate: async () => ({ quota: 1000, usage: 100 }) } });
  const f = (size) => ({ size, name: 'v.mp4', type: 'video/mp4' });
  assert.equal((await m.putVideo('a', f(MEDIA_LIMITS.videoBytes + 1))).reason, 'size');
  assert.equal((await m.putVideo('a', f(10), { duration: 91 })).reason, 'long');
  assert.equal((await m.putVideo('a', f(700))).reason, 'space');
  for (const id of ['a', 'b', 'c', 'd']) assert.equal((await m.putVideo(id, f(100), { duration: 30 })).ok, true);
  assert.equal((await m.putVideo('e', f(100))).reason, 'count');
  assert.equal((await m.putVideo('a', f(120))).ok, true, '同一筆換一支不算新的一支');
  const l = await m.videoList();
  assert.equal(l.list.length, 4); assert.equal(l.list.find(v => v.sessionId === 'a').size, 120);
  await m.deleteVideo('b');
  assert.equal((await m.putVideo('e', f(100))).ok, true);
});

// ---------- 審查後補的 ----------
import { isoOk, applyImport, progressCsv, validatePair } from '../../js/sports/tennis/history.js';
import { createMediaStore as mediaStore } from '../../js/app/tennis-storage.js';

test('基準被刪掉之後，只有「新的」紀錄會自動成為基準；改舊紀錄的備註或名稱不會', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile;
  const old = rec(s, p.id), base = rec(s, p.id); s.saveSession(old); s.saveSession(base);
  s.setFocus(p.id, { metric: 'turn', type: 'forehand', baseline: base.id });
  s.deleteSession(base.id);
  assert.equal(s.index.profiles[0].focus.baseline, null);
  assert.equal(s.updateSessionMeta(old.id, { note: '補一句備註' }).ok, true);
  assert.equal(s.updateSessionMeta(old.id, { label: '改個名' }).ok, true);
  assert.equal(s.saveSession({ ...s.getSession(old.id).session }).ok, true, '原地更新（例如改拍型）');
  assert.equal(s.index.profiles[0].focus.baseline, null, '舊紀錄不會悄悄變成基準');
  const fresh = rec(s, p.id); s.saveSession(fresh);
  assert.equal(s.index.profiles[0].focus.baseline, fresh.id);
});

test('對照組存下「可能」；紀錄的拍子改過之後，存起來的結論跟著重算；另一筆讀不出來時標成過時', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  const fhs = (turns) => analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: turns.map(turn => fh({ turn })) }));
  const mk = (res) => sessionFromResult(res, { id: s.newId(), profileId: p.id, at: new Date(now()).toISOString(), label: 'x', source: { name: 'x.mp4', fps: 30 } });
  const A = mk(fhs([24, 28, 31, 26])), B = mk(fhs([58, 63]));
  s.saveSession(A); s.saveSession(B);
  const pr = s.savePair({ profileId: p.id, a: A.id, b: B.id, metric: 'turn', type: 'forehand', strokeA: null, strokeB: null, anchor: 'metric', verdict: 'better', maybe: true, medA: 27, medB: 60 });
  assert.equal(pr.ok, true);
  assert.equal(s.index.pairs[0].maybe, true, '「可能」要存下來');
  assert.equal(validatePair({ ...s.index.pairs[0] }).pair.maybe, true);
  // 把之後那筆的兩拍改成別的拍型（像使用者在逐拍數據表改拍型）：轉肩量不到 → 重算成「無法判定」
  const edited = s.getSession(B.id).session;
  edited.strokes = edited.strokes.map(x => ({ ...x, type: 'backhand1' })); edited.updatedAt = new Date(now()).toISOString();
  assert.equal(s.saveSession(edited).ok, true);
  assert.equal(s.index.pairs[0].verdict, 'unknown');
  assert.equal(s.index.pairs[0].maybe, false);
  assert.equal(s.index.pairs[0].stale, false);
  // 改之前那筆、但之後那筆的內容讀不出來：不能重算，標成過時
  fs.raw.setItem(SESSION_KEY(B.id), '{broken');
  assert.equal(s.updateSessionMeta(A.id, { note: 'x' }).ok, true);
  assert.equal(s.index.pairs[0].stale, true);
});

test('IndexedDB 的標記和實際內容對帳：索引壞掉重建後，保留的影片找得回來；不屬於任何紀錄的影片另外列出', () => {
  const fs = fakeStorage(), s = createProgressStore({ storage: fs, now });
  const p = s.addProfile('我').profile;
  const a = rec(s, p.id), b = rec(s, p.id); s.saveSession(a); s.saveSession(b);
  s.setFlags(a.id, { hasClip: true, hasVideo: true });
  fs.raw.setItem(INDEX_KEY, '{broken');
  const s2 = createProgressStore({ storage: fs, now });
  assert.equal(s2.index.sessions.length, 2, '內容還在的紀錄被找回來');
  assert.ok(s2.index.sessions.every(x => !x.hasVideo && !x.hasClip), '重建的索引不知道 IndexedDB 裡有什麼');
  const r = s2.syncMediaFlags([a.id, 'gone1'], [a.id, 'gone2']);
  assert.equal(r.ok, true); assert.equal(r.changed, true);
  const sa = s2.index.sessions.find(x => x.id === a.id);
  assert.ok(sa.hasClip && sa.hasVideo, '有保留影片的那一列又有刪除按鈕');
  assert.deepEqual(r.orphanVideos, ['gone2']); assert.deepEqual(r.orphanClips, ['gone1']);
  // 反過來：索引說有、實際沒有（刪影片失敗、瀏覽器清掉了）→ 改成沒有
  const r2 = s2.syncMediaFlags([], []);
  assert.equal(r2.changed, true); assert.ok(!s2.index.sessions.find(x => x.id === a.id).hasVideo);
  assert.equal(s2.syncMediaFlags([], []).changed, false, '一致時不寫入');
});

test('時間必須是嚴格的 ISO-8601；算法版本要是 tn-<數字>；拍次不能是負的', () => {
  assert.equal(isoOk('=HYPERLINK("a") 2020'), false, 'Date.parse 會接受這個，嚴格格式不收');
  assert.equal(isoOk('2020'), false); assert.equal(isoOk('Mon, 01 Jan 2020 00:00:00 GMT'), false);
  assert.equal(isoOk('2026-12-01T10:00:00.000Z'), true); assert.equal(isoOk('2026-12-01T10:00+08:00'), true);
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile, r = rec(s, p.id);
  assert.equal(validateSession({ ...r, at: '=HYPERLINK("a") 2020' }).ok, false);
  assert.equal(validateSession({ ...r, algo: '=cmd|"/c calc"!A0' }).ok, false);
  assert.equal(validateSession({ ...r, algo: 'tn-3' }).ok, true);
  assert.equal(validateSession({ ...r, strokes: r.strokes.map((x, k) => (k ? x : { ...x, i: -1 })) }).ok, false);
  assert.equal(validateSession({ ...r, strokes: r.strokes.map((x, k) => (k ? x : { ...x, i: 1.5 })) }).ok, false);
});

test('CSV：每一格都防公式（名稱、備註、時間、算法版本、拍型…），單純的數字不改', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('@SUM(A1)').profile;
  const r = rec(s, p.id, { label: '\tTAB', note: '\rCR' });
  s.saveSession(r);
  const sess = s.getSession(r.id).session;
  // 直接給一筆繞過驗證的紀錄（模擬未來的欄位或程式錯誤），所有文字格都要被擋
  const evil = { ...sess, at: '=HYPERLINK("http://x")', algo: '+cmd', strokes: sess.strokes.map(x => ({ ...x, type: 'forehand', flags: [] })) };
  const csv = progressCsv(s.index, [evil], {});
  const cells = csv.slice(1).split('\r\n').slice(1).flatMap(line => line.split('","').map(c => c.replace(/^"|"$/g, '')));
  for (const c of cells) assert.ok(!/^[=+\-@\t\r]/.test(c) || /^-?\d+(\.\d+)?$/.test(c), `沒被擋：${JSON.stringify(c)}`);
  assert.ok(cells.includes(`'@SUM(A1)`) && cells.includes(`'=HYPERLINK(""http://x"")`) && cells.includes(`'+cmd`) && cells.includes(`'\rCR`));
  assert.ok(cells.some(c => /^-\d/.test(c)) || cells.some(c => /^\d/.test(c)), '數值欄照常');
});

test('匯入：trend 一律從逐拍數字重算；中位數是 null 的 trend 不收', () => {
  const a = createProgressStore({ storage: fakeStorage(), now });
  const p = a.addProfile('我').profile; a.saveSession(rec(a, p.id));
  const out = a.exportJSON({});
  const real = out.sessions[0].trend;
  out.sessions[0].trend = { forehand: { turn: [999, 999, 999, 3, 0] } };
  const b = createProgressStore({ storage: fakeStorage(), now });
  const plan = b.previewImport(JSON.stringify(out));
  assert.equal(b.importPlan(plan.plan, {}).ok, true);
  assert.deepEqual(b.index.sessions[0].trend, real, '時間線用的是重算的數字，不是檔案裡寫的');
  // 索引裡的 trend：中位數 null、拍數 0、超標數比拍數多 → 那一格丟掉
  const idx = JSON.parse(JSON.stringify(b.index));
  idx.sessions[0].trend = { forehand: { turn: [null, 1, 2, 3, 0], knee: [130, 120, 140, 0, 0], lean: [5, 4, 6, 2, 3], finish: [5, 4, 6, 3, 1, 1] } };
  const v = validateIndex(idx);
  assert.deepEqual(Object.keys(v.index.sessions[0].trend.forehand), ['finish']);
});

test('驗證只收認得的鍵：不認得的指標、拍型、__proto__ 都丟掉', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile, r = rec(s, p.id);
  const st0 = JSON.parse(JSON.stringify(r.strokes[0]));
  const evil = JSON.parse(JSON.stringify(r));
  evil.strokes[0] = { ...st0, m: JSON.parse('{"__proto__":{"polluted":1},"turn":30,"bogus":5}'), f: JSON.parse('{"turn":-3,"zzz":1}') };
  evil.cam = JSON.parse('{"forehand":{"angle":30,"toward":false,"right":true},"martian":{"angle":1}}');
  evil.trend = JSON.parse('{"forehand":{"turn":[30,28,32,3,0],"bogus":[1,1,1,1,0]},"martian":{"turn":[1,1,1,1,0]}}');
  const v = validateSession(evil);
  assert.equal(v.ok, true);
  const m = v.session.strokes[0].m;
  assert.deepEqual(Object.keys(m), ['turn']); assert.equal(Object.getPrototypeOf(m), Object.prototype); assert.equal({}.polluted, undefined);
  assert.deepEqual(Object.keys(v.session.strokes[0].f), ['turn']);
  assert.deepEqual(Object.keys(v.session.cam), ['forehand']);
  assert.deepEqual(Object.keys(v.session.trend), ['forehand']); assert.deepEqual(Object.keys(v.session.trend.forehand), ['turn']);
});

test('每筆紀錄的逐拍資料最多 60 拍：多的設 truncated，trend 仍用全部的拍子算；超過 60 拍的存檔不收', () => {
  const many = { ...RES, strokes: Array.from({ length: 70 }, (_, i) => ({ ...RES.strokes[i % 3], index: i, key: 1000 + i })) };
  const r = sessionFromResult(many, { id: 'big1', profileId: 'P1', at: '2026-12-01T10:00:00.000Z', label: 'x' });
  assert.equal(r.strokes.length, LIMITS.strokes); assert.equal(r.truncated, true); assert.equal(r.n, 70);
  const nFh = many.strokes.filter(x => x.type === 'forehand').length;
  assert.equal(r.trend.forehand.turn[3], nFh, 'trend 的拍數是全部 70 拍裡的正拍');
  assert.equal(validateSession(r).ok, true);
  assert.equal(validateSession({ ...r, strokes: [...r.strokes, r.strokes[0]] }).ok, false);
});

test('匯入後會超過上限：整批不匯入、回報差多少、不改動現有資料；用量檢查算進索引變大的部分', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const pid = s.addProfile('我').profile.id;
  const idx = JSON.parse(JSON.stringify(s.index));
  idx.sessions = Array.from({ length: 299 }, (_, i) => ({ id: 'x' + i, profileId: pid, at: '2026-01-01T00:00:00.000Z', n: 1, types: {}, trend: {} }));
  const plan = { profiles: [], sessions: [rec(s, pid), rec(s, pid)], pairs: [], conflicts: [] };
  const r = applyImport(idx, plan, {});
  assert.equal(r.ok, false); assert.equal(r.reason, 'limit'); assert.deepEqual(r.over, { profiles: 0, sessions: 1 });
  // 用量：剩下的空間放得下內容、但放不下索引變大的部分 → 拒絕
  const fs = fakeStorage(), t = createProgressStore({ storage: fs, now });
  const p2 = t.addProfile('我').profile.id;
  const src = createProgressStore({ storage: fakeStorage(), now });
  const sp = src.addProfile('我').profile;
  for (let i = 0; i < 15; i++) src.saveSession(rec(src, sp.id));
  const text = JSON.stringify(src.exportJSON({}));
  const pl = t.previewImport(text).plan;
  const content = pl.sessions.reduce((a, x) => a + JSON.stringify(x).length + SESSION_KEY(x.id).length, 0);
  const grow = JSON.stringify(applyImport(t.index, pl, {}).index).length - JSON.stringify(t.index).length;
  assert.ok(grow > 3000, `索引會變大 ${grow}`);
  fs.raw.setItem(PREFIX + 'pad', 'x'.repeat(LIMITS.bytes - t.usage().bytes - content - Math.round(grow / 2) - (PREFIX + 'pad').length));
  const before = fs.raw.getItem(INDEX_KEY);
  const res = t.importPlan(pl, {});
  assert.equal(res.ok, false); assert.equal(res.reason, 'limit'); assert.equal(res.what, 'bytes');
  assert.equal(fs.raw.getItem(INDEX_KEY), before);
  assert.ok(p2);
});

test('先後順序比的是實際時間，不是字串（時區寫法不同時）', () => {
  const s = createProgressStore({ storage: fakeStorage(), now });
  const p = s.addProfile('我').profile;
  const early = rec(s, p.id, { at: '2026-12-01T10:00:00+08:00' });   // = 02:00Z
  const late = rec(s, p.id, { at: '2026-12-01T05:00:00.000Z' });
  s.saveSession(late); s.saveSession(early);
  assert.deepEqual(s.sessionsOf(p.id).map(x => x.id), [late.id, early.id], '新到舊');
  assert.deepEqual(oldestDeletable(s.index, 1), [early.id]);
  const tl = timeline(s.index, p.id, 'forehand', 'turn');
  assert.deepEqual(tl.points.map(q => q.id), [early.id, late.id]);
});

/** 會被擋住的假 IndexedDB：open 只發 onblocked；deleteDatabase 也只發 onblocked。 */
const blockedIDB = () => ({
  open() { const req = {}; queueMicrotask(() => req.onblocked?.()); return req; },
  deleteDatabase() { const req = {}; queueMicrotask(() => req.onblocked?.()); return req; },
});
test('IndexedDB 被另一個分頁擋住：open 與刪除資料庫都會在時間內回報 blocked，不會一直等', async () => {
  const m = mediaStore({ indexedDB: blockedIDB(), storage: null, blockedMs: 20, openMs: 2000 });
  const t0 = Date.now();
  const r = await m.getClip('x');
  assert.deepEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'blocked' });
  const d = await m.deleteAll();
  assert.deepEqual(d, { ok: false, reason: 'blocked' });
  assert.ok(Date.now() - t0 < 1500);
  // 正常的資料庫：刪除成功
  const okIDB = { ...fakeIDB(), deleteDatabase() { const req = {}; queueMicrotask(() => req.onsuccess?.()); return req; } };
  assert.deepEqual(await mediaStore({ indexedDB: okIDB, storage: null }).deleteAll(), { ok: true });
});
