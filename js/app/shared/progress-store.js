// 裝置上的紀錄（歷史、進度）。平台共用模組，只用不改。
// 存法：localStorage 裡一個索引＋每筆紀錄一個鍵（列表只讀索引；改一筆只重寫那一筆）。
// 不碰 DOM：storage 由呼叫端給（瀏覽器裡是 localStorage，測試用 memoryStorage()），可以在 Node 裡測。
// 寫入的原則和網球「我的進度」相同：先寫內容、再寫索引；寫索引失敗就把剛寫的內容還原，記憶體裡的資料保留。
// 網球的進度紀錄（tennis-storage.js 的 createProgressStore）有球員、練習重點、對照組等網球專用的結構，
// 沿用自己的實作；兩者共用這裡的 isQuota、memoryStorage。

export const isQuota = (e) => !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014 || /quota/i.test(e.message || ''));

/** 只在記憶體裡的 storage（瀏覽器不讓存的時候用；重新整理後就消失）。 */
export function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

export const STORE_DEFAULT_LIMITS = { records: 200, bytes: 2_000_000, warnFrac: 0.8 };
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
const PREFIX_RE = /^motionlab\.[a-z0-9-]+\.([a-z0-9-]+\.)*$/;

/** 新的紀錄 id（時間＋亂數，只用英數）。 */
export function newRecordId(nowMs = Date.now(), rnd = Math.random) {
  return nowMs.toString(36) + Math.floor(rnd() * 36 ** 6).toString(36).padStart(6, '0');
}

/**
 * 建立一個紀錄庫。
 * opts：
 *   prefix      鍵的前綴，一律 `motionlab.<運動 id>.<名稱>.`（例：'motionlab.rowing.history.'）
 *   storage     預設 localStorage；讀寫都不行時自動改用 memoryStorage（status().persistent = false）
 *   now         () → 毫秒（測試用）
 *   version     這一版紀錄的格式版本（整數，預設 1）。每筆紀錄與索引都帶 `v`
 *   migrations  { [舊版本]: (record) → 新一版的 record }：讀到舊版本時一版一版升上來
 *   limits      { records, bytes, warnFrac }（預設 200 筆、200 萬字元）
 *   validate    (record) → { ok, record?, errors? }：存與讀都會檢查（預設只檢查 id、at）
 *   summarize   (record) → 索引裡的摘要（一定會帶 id、at、v；預設只有這三個）
 * 會改資料的函式都回傳 { ok, reason? }；reason：'blocked'｜'quota'｜'limit'｜'readonly'｜'missing'｜'invalid'｜'newer'。
 * 讀到比自己新的版本（索引或紀錄）時整個紀錄庫變成唯讀，status().readonly = true，由介面說明「這是新版程式存的紀錄」。
 */
export function createStore(opts = {}) {
  const prefix = opts.prefix;
  if (typeof prefix !== 'string' || !PREFIX_RE.test(prefix)) throw new TypeError(`紀錄庫的前綴要是 motionlab.<id>.…. 的形式：${prefix}`);
  const now = opts.now || (() => Date.now());
  const version = Number.isInteger(opts.version) && opts.version > 0 ? opts.version : 1;
  const migrations = opts.migrations || {};
  const limits = { ...STORE_DEFAULT_LIMITS, ...(opts.limits || {}) };
  const userValidate = opts.validate || ((r) => ({ ok: true, record: r }));
  const userSummary = opts.summarize || (() => ({}));
  const INDEX_KEY = prefix + 'index', REC = (id) => `${prefix}r.${id}`, BROKEN = prefix + 'broken.';

  let ls = opts.storage === undefined ? (() => { try { return globalThis.localStorage ?? null; } catch { return null; } })() : opts.storage;
  let persistent = true;
  try {
    if (!ls) throw new Error('no storage');
    ls.getItem(INDEX_KEY);
    try { ls.setItem(prefix + 'probe', '1'); ls.removeItem(prefix + 'probe'); } catch (e) { if (!isQuota(e)) throw e; }
  } catch { ls = memoryStorage(); persistent = false; }

  const st = { index: { v: version, records: [] }, readonly: false, broken: null, bad: new Set(), migrated: false };
  const listeners = new Set();
  const get = (k) => { try { return ls.getItem(k); } catch { return null; } };
  const keys = () => { const out = []; try { for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k != null) out.push(k); } } catch { /* 讀不到就當沒有 */ } return out; };
  const emit = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } } };

  /** 舊版本一版一版升上來；升不上去回傳 null。 */
  function migrate(rec) {
    let r = rec;
    while (Number.isInteger(r?.v) && r.v < version) {
      const fn = migrations[r.v];
      if (typeof fn !== 'function') return null;
      try { r = fn(structuredClone(r)); } catch { return null; }
      if (!r || !Number.isInteger(r.v)) return null;
    }
    return r;
  }
  /** 檢查一筆紀錄：{ ok, record, newer? }。 */
  function check(rec) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, errors: ['不是物件'] };
    if (!ID_RE.test(String(rec.id ?? ''))) return { ok: false, errors: ['id 格式不對'] };
    if (typeof rec.at !== 'string' || !Number.isFinite(Date.parse(rec.at))) return { ok: false, errors: ['at 不是時間'] };
    if (!Number.isInteger(rec.v)) return { ok: false, errors: ['缺少版本 v'] };
    if (rec.v > version) return { ok: false, newer: true, errors: ['較新的版本'] };
    const m = migrate(rec);
    if (!m) return { ok: false, errors: ['無法升級舊版本'] };
    let r;
    try { r = userValidate(m); } catch (e) { r = { ok: false, errors: [e?.message || '檢查失敗'] }; }
    return r?.ok ? { ok: true, record: r.record ?? m, migrated: m !== rec } : { ok: false, errors: r?.errors || ['檢查沒有通過'] };
  }
  const summary = (rec) => ({ ...userSummary(rec), id: rec.id, at: rec.at, v: rec.v });
  const sortNewest = (a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : -1);

  function usage() {
    let bytes = 0;
    for (const k of keys()) if (k.startsWith(prefix)) bytes += k.length + (get(k) || '').length;
    const n = st.index.records.length;
    return { bytes, cap: limits.bytes, records: n, recordCap: limits.records, warn: bytes >= limits.bytes * limits.warnFrac || n >= limits.records * limits.warnFrac };
  }
  function parseIndex(text) {
    if (text == null) return { kind: 'empty' };
    let obj; try { obj = JSON.parse(text); } catch { return { kind: 'broken' }; }
    if (!obj || typeof obj !== 'object' || !Number.isInteger(obj.v) || !Array.isArray(obj.records)) return { kind: 'broken' };
    const recs = obj.records.filter(s => s && ID_RE.test(String(s.id ?? '')) && typeof s.at === 'string');
    if (obj.v > version) return { kind: 'newer', index: { v: obj.v, records: recs } };
    return { kind: obj.v < version ? 'old' : 'ok', index: { v: version, records: recs } };
  }
  function writeIndex(idx) {
    try { ls.setItem(INDEX_KEY, JSON.stringify(idx)); return { ok: true }; } catch (e) { return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; }
  }
  /** 對帳：索引有、內容不見或壞掉的標成損壞；有內容、不在索引裡的，檢查通過就補回索引。舊版本的摘要依升級後的內容重算。 */
  function reconcile() {
    const idx = st.index, have = new Set(idx.records.map(s => s.id));
    let changed = false;
    idx.records = idx.records.map((s) => {
      const t = get(REC(s.id));
      if (t == null) { st.bad.add(s.id); return s; }
      let c; try { c = check(JSON.parse(t)); } catch { c = { ok: false }; }
      if (c.newer) { st.readonly = true; return s; }
      if (!c.ok) { st.bad.add(s.id); return s; }
      if (c.migrated || s.v !== c.record.v) { changed = true; return summary(c.record); }
      return s;
    });
    for (const k of keys()) {
      if (!k.startsWith(prefix + 'r.')) continue;
      const id = k.slice((prefix + 'r.').length);
      if (!ID_RE.test(id) || have.has(id)) continue;
      let c; try { c = check(JSON.parse(get(k))); } catch { c = { ok: false }; }
      if (c.newer) { st.readonly = true; continue; }
      if (!c.ok || c.record.id !== id) continue;
      idx.records.push(summary(c.record)); have.add(id); changed = true;
    }
    if (changed && !st.readonly) writeIndex(idx);
  }
  function load() {
    st.readonly = false; st.bad = new Set(); st.migrated = false;
    const text = get(INDEX_KEY);
    const p = parseIndex(text);
    if (p.kind === 'empty') st.index = { v: version, records: [] };
    else if (p.kind === 'broken') {
      for (const k of keys()) if (k.startsWith(BROKEN)) { try { ls.removeItem(k); } catch { /* 刪不掉就算了 */ } }
      const key = BROKEN + new Date(now()).toISOString().replace(/[:.]/g, '-');
      let saved = true; try { ls.setItem(key, text); } catch { saved = false; }
      st.broken = { key: saved ? key : null, text };
      st.index = { v: version, records: [] };
      writeIndex(st.index);
    } else if (p.kind === 'newer') { st.index = p.index; st.readonly = true; }
    else { st.index = p.index; if (p.kind === 'old') { st.migrated = true; writeIndex(st.index); } }
    reconcile();
    return status();
  }
  function fresh() {
    const p = parseIndex(get(INDEX_KEY));
    return p.kind === 'ok' || p.kind === 'old' ? p.index : p.kind === 'empty' ? { v: version, records: [] } : st.index;
  }
  function commit(next, writes = [], removes = []) {
    const prev = writes.map(([k]) => [k, get(k)]);
    const undo = () => { for (const [k, v] of prev) { try { ls.removeItem(k); if (v != null) ls.setItem(k, v); } catch { /* 盡力還原 */ } } };
    for (const [k, v] of writes) { try { ls.setItem(k, v); } catch (e) { undo(); return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; } }
    const w = writeIndex(next);
    if (!w.ok) { undo(); return w; }
    for (const k of removes) { try { ls.removeItem(k); } catch { /* 刪不掉的內容鍵，下次對帳時會被補回索引 */ } }
    st.index = next;
    for (const k of removes) st.bad.delete(k.slice((prefix + 'r.').length));
    emit();
    return { ok: true };
  }
  const guard = () => (st.readonly ? { ok: false, reason: 'readonly' } : null);
  function bytesAfter(writes, removes = []) {
    let b = usage().bytes;
    for (const [k, v] of writes) { const old = get(k); b += (old == null ? k.length : -old.length) + v.length; }
    for (const k of removes) { const old = get(k); if (old != null) b -= k.length + old.length; }
    return b;
  }

  /** 存一筆（新的或原地更新）。沒有 id、at、v 時自動補上。 */
  function save(record) {
    const g = guard(); if (g) return g;
    const rec = { ...record };
    if (rec.id == null) rec.id = newRecordId(now());
    if (rec.at == null) rec.at = new Date(now()).toISOString();
    if (rec.v == null) rec.v = version;
    const c = check(rec);
    if (!c.ok) return { ok: false, reason: c.newer ? 'newer' : 'invalid', errors: c.errors };
    const r = c.record;
    const idx = structuredClone(fresh());
    const exists = idx.records.some(x => x.id === r.id);
    if (!exists && idx.records.length >= limits.records) return { ok: false, reason: 'limit', what: 'records' };
    const text = JSON.stringify(r);
    idx.records = idx.records.filter(x => x.id !== r.id).concat([summary(r)]);
    if (bytesAfter([[REC(r.id), text], [INDEX_KEY, JSON.stringify(idx)]]) > limits.bytes) return { ok: false, reason: 'limit', what: 'bytes' };
    const res = commit(idx, [[REC(r.id), text]]);
    if (res.ok) st.bad.delete(r.id);
    return res.ok ? { ok: true, id: r.id, created: !exists } : res;
  }
  function getRecord(id) {
    if (!ID_RE.test(String(id ?? ''))) return { ok: false, reason: 'invalid' };
    const t = get(REC(id));
    if (t == null) return { ok: false, reason: 'missing' };
    let c; try { c = check(JSON.parse(t)); } catch { c = { ok: false }; }
    return c.ok ? { ok: true, record: c.record } : { ok: false, reason: c.newer ? 'newer' : 'invalid' };
  }
  function remove(id) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(fresh());
    idx.records = idx.records.filter(x => x.id !== id);
    return commit(idx, [], [REC(id)]);
  }
  /** 刪除這個紀錄庫的所有鍵（前綴底下的全部）。 */
  function removeAll() {
    if (st.readonly) return { ok: false, reason: 'readonly' };
    for (const k of keys()) if (k.startsWith(prefix)) { try { ls.removeItem(k); } catch { /* 盡力 */ } }
    st.index = { v: version, records: [] }; st.bad = new Set(); st.broken = null;
    emit();
    return { ok: true };
  }
  /** 匯出：{ kind, v, exportedAt, records }。kind 由前綴決定（'motionlab.rowing.history'）。 */
  function exportJSON() {
    const records = [];
    for (const s of [...st.index.records].sort(sortNewest)) { const r = getRecord(s.id); if (r.ok) records.push(r.record); }
    return { kind: prefix.replace(/\.$/, ''), v: version, exportedAt: new Date(now()).toISOString(), records };
  }
  /** 匯入 exportJSON 的結果（文字或物件）：同 id 的略過。回傳 { ok, added, skipped, invalid } 或 { ok:false, reason }。 */
  function importJSON(input) {
    const g = guard(); if (g) return g;
    let obj = input;
    if (typeof input === 'string') { try { obj = JSON.parse(input); } catch { return { ok: false, reason: 'invalid', message: '不是 JSON 檔。' }; } }
    if (!obj || obj.kind !== prefix.replace(/\.$/, '') || !Array.isArray(obj.records)) return { ok: false, reason: 'invalid', message: '不是這個功能匯出的檔案。' };
    if (Number.isInteger(obj.v) && obj.v > version) return { ok: false, reason: 'newer', message: '這是較新版本的程式匯出的檔案。' };
    const idx = structuredClone(fresh());
    const have = new Set(idx.records.map(x => x.id));
    const writes = []; let skipped = 0, invalid = 0;
    for (const raw of obj.records) {
      const c = check(raw);
      if (!c.ok) { invalid++; continue; }
      if (have.has(c.record.id)) { skipped++; continue; }
      if (idx.records.length >= limits.records) return { ok: false, reason: 'limit', what: 'records' };
      idx.records.push(summary(c.record)); have.add(c.record.id);
      writes.push([REC(c.record.id), JSON.stringify(c.record)]);
    }
    if (bytesAfter([...writes, [INDEX_KEY, JSON.stringify(idx)]]) > limits.bytes) return { ok: false, reason: 'limit', what: 'bytes' };
    const r = commit(idx, writes);
    return r.ok ? { ok: true, added: writes.length, skipped, invalid } : r;
  }
  function status() {
    return { persistent, readonly: st.readonly, broken: st.broken, migrated: st.migrated, bad: [...st.bad], usage: usage() };
  }
  /** 另一個分頁改了資料：重新讀取。 */
  function handleStorageEvent(e) { if (!e || e.key == null || String(e.key).startsWith(prefix)) { load(); emit(); } }

  load();
  return {
    prefix, version, load, status, usage, handleStorageEvent,
    get persistent() { return persistent; },
    get readonly() { return st.readonly; },
    list: () => [...st.index.records].sort(sortNewest),
    isBad: (id) => st.bad.has(id),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    save, get: getRecord, remove, removeAll, exportJSON, importJSON,
    newId: () => newRecordId(now()),
  };
}
