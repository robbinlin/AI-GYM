// 網球「我的進度」的儲存（規格 5.1、5.5、5.6、第 6 節）：localStorage 裡一個索引＋每筆紀錄一個鍵。
// 為什麼分開存：列表只讀索引；改一筆只重寫那一筆。
// 不碰 DOM：storage 由呼叫端給（瀏覽器裡是 localStorage，測試用假的），所以可以在 node 裡測。
// 原則：寫入失敗時記憶體裡的資料保留、儲存的資料不會只寫一半（先寫內容、再寫索引；寫索引失敗就把剛寫的內容還原）。
import {
  PROGRESS_V, LIMITS, emptyIndex, validateIndex, validateSession, migrateIndex, MIGRATIONS, summarize, newId, cleanName,
  removeSessionFrom, removeProfileFrom, oldestDeletable, exportObject, progressCsv, planImport, applyImport, isId,
} from '../sports/tennis/history.js';

export const PREFIX = 'motionlab.tennis.progress.';
export const INDEX_KEY = PREFIX + 'index';
export const SESSION_KEY = (id) => `${PREFIX}s.${id}`;
const BROKEN_PREFIX = PREFIX + 'broken.';
export const DB_NAME = 'motionlab-tennis';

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
function defaultStorage() {
  try { const s = globalThis.localStorage; s.getItem(INDEX_KEY); return s; } catch { return null; }
}

/**
 * opts：{ storage（預設 localStorage）, now（毫秒）, migrations, random }
 * 回傳 store。所有會改資料的函式都回傳 { ok, reason? }；reason：'blocked'｜'quota'｜'limit'｜'readonly'｜'missing'｜'invalid'。
 */
export function createProgressStore(opts = {}) {
  const now = opts.now || (() => Date.now());
  const rnd = opts.random || Math.random;
  const migrations = opts.migrations || MIGRATIONS;
  let ls = opts.storage === undefined ? defaultStorage() : opts.storage;
  let persistent = true;
  // 能不能用：讀得到、也寫得進去（空間不足不算不能用）
  try {
    if (!ls) throw new Error('no storage');
    ls.getItem(INDEX_KEY);
    try { ls.setItem(PREFIX + 'probe', '1'); ls.removeItem(PREFIX + 'probe'); } catch (e) { if (!isQuota(e)) throw e; }
  } catch { ls = memoryStorage(); persistent = false; }

  const st = { index: emptyIndex(), readonly: false, broken: null, bad: new Set(), migrated: false, writeBackFailed: false };
  const listeners = new Set();
  const iso = () => new Date(now()).toISOString();
  const get = (k) => { try { return ls.getItem(k); } catch { return null; } };
  const keys = () => { const out = []; try { for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k != null) out.push(k); } } catch { /* 讀不到就當沒有 */ } return out; };
  const emit = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } } };

  /** 本功能所有鍵的字元數合計。 */
  function usage() {
    let bytes = 0;
    for (const k of keys()) if (k.startsWith(PREFIX)) bytes += k.length + (get(k) || '').length;
    return { bytes, cap: LIMITS.bytes, sessions: st.index.sessions.length, sessionCap: LIMITS.sessions, profiles: st.index.profiles.length, profileCap: LIMITS.profiles, warn: bytes >= LIMITS.bytes * LIMITS.warnFrac || st.index.sessions.length >= LIMITS.sessions * LIMITS.warnFrac };
  }

  /** 讀索引（第一次使用、遷移、壞掉、版本較新都在這裡處理），然後對帳。 */
  function parseIndex(text) {
    if (text == null) return { kind: 'empty' };
    let obj;
    try { obj = JSON.parse(text); } catch { return { kind: 'broken' }; }
    if (obj && typeof obj === 'object' && !Array.isArray(obj) && Number.isInteger(obj.v) && obj.v > PROGRESS_V) {
      const r = validateIndex(obj, { allowNewer: true });
      return { kind: 'newer', index: r.ok ? r.index : emptyIndex() };
    }
    if (obj && typeof obj === 'object' && !Array.isArray(obj) && Number.isInteger(obj.v) && obj.v < PROGRESS_V) {
      const m = migrateIndex(obj, migrations);
      if (!m.ok) return { kind: 'broken' };
      const r = validateIndex(m.obj);
      return r.ok ? { kind: 'migrated', index: r.index } : { kind: 'broken' };
    }
    const r = validateIndex(obj);
    return r.ok ? { kind: 'ok', index: r.index, errors: r.errors } : { kind: 'broken' };
  }
  function keepBroken(text) {
    for (const k of keys()) if (k.startsWith(BROKEN_PREFIX)) { try { ls.removeItem(k); } catch { /* 刪不掉就算了 */ } }
    const key = BROKEN_PREFIX + new Date(now()).toISOString().replace(/[:.]/g, '-');
    let saved = true;
    try { ls.setItem(key, text); } catch { saved = false; }
    st.broken = { key: saved ? key : null, text };
  }
  function load() {
    st.readonly = false; st.bad = new Set(); st.migrated = false; st.writeBackFailed = false;
    const text = get(INDEX_KEY);
    const p = parseIndex(text);
    if (p.kind === 'empty') st.index = emptyIndex();
    else if (p.kind === 'broken') { keepBroken(text); st.index = emptyIndex(); writeIndex(st.index); }
    else if (p.kind === 'newer') { st.index = p.index; st.readonly = true; }
    else if (p.kind === 'migrated') { st.index = p.index; st.migrated = true; if (!writeIndex(st.index).ok) st.writeBackFailed = true; }
    else st.index = p.index;
    reconcile();
    return status();
  }
  function writeIndex(idx) {
    try { ls.setItem(INDEX_KEY, JSON.stringify(idx)); return { ok: true }; } catch (e) { return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; }
  }
  /** 對帳：索引有、內容不見的標成損壞；有內容、不在索引裡的，驗證通過就補回索引。 */
  function reconcile() {
    const idx = st.index, have = new Set(idx.sessions.map(s => s.id));
    let changed = false;
    for (const s of idx.sessions) {
      const t = get(SESSION_KEY(s.id));
      if (t == null) { st.bad.add(s.id); continue; }
      let ok = false; try { ok = validateSession(JSON.parse(t)).ok; } catch { ok = false; }
      if (!ok) st.bad.add(s.id);
    }
    for (const k of keys()) {
      if (!k.startsWith(PREFIX + 's.')) continue;
      const id = k.slice((PREFIX + 's.').length);
      if (!isId(id) || have.has(id)) continue;
      let r; try { r = validateSession(JSON.parse(get(k))); } catch { r = { ok: false }; }
      if (!r.ok) continue;
      if (!idx.profiles.some(p => p.id === r.session.profileId)) {
        if (idx.profiles.length >= LIMITS.profiles) continue;
        idx.profiles.push({ id: r.session.profileId, name: '找回的紀錄', hand: r.session.hand, createdAt: iso(), updatedAt: iso(), demo: !!r.session.demo, focus: null, focusLog: [] });
      }
      idx.sessions.push(summarize(r.session));
      have.add(id); changed = true;
    }
    if (!idx.activeProfile && idx.profiles.length) { idx.activeProfile = idx.profiles[0].id; changed = true; }
    if (changed && !st.readonly) writeIndex(idx);
  }

  /** 寫入前重新讀一次索引（另一個分頁可能改過），套用變更，再寫回。fn(draft) 回傳 { ok:false } 可以中止。 */
  function freshIndex() {
    const p = parseIndex(get(INDEX_KEY));
    return p.kind === 'ok' ? p.index : p.kind === 'empty' ? emptyIndex() : st.index;
  }
  function commit(next, writes = [], removes = []) {
    // writes：[[鍵, 內容]]，先寫；全部成功才寫索引；索引寫不進去就把剛寫的還原
    const prev = writes.map(([k]) => [k, get(k)]);
    const undo = () => { for (const [k, v] of prev) { try { ls.removeItem(k); if (v != null) ls.setItem(k, v); } catch { /* 盡力還原 */ } } };
    for (const [k, v] of writes) { try { ls.setItem(k, v); } catch (e) { undo(); return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; } }
    const w = writeIndex(next);
    if (!w.ok) { undo(); return w; }
    for (const k of removes) { try { ls.removeItem(k); } catch { /* 刪不掉的內容鍵，下次對帳時會被補回索引 */ } }
    st.index = next;
    for (const k of removes) if (k.startsWith(PREFIX + 's.')) st.bad.delete(k.slice((PREFIX + 's.').length));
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

  // ---------- 球員 ----------
  function addProfile(name, extra = {}) {
    const g = guard(); if (g) return g;
    const nm = cleanName(name);
    if (!nm) return { ok: false, reason: 'invalid', message: '球員名稱不能是空的。' };
    const idx = structuredClone(freshIndex());
    if (idx.profiles.length >= LIMITS.profiles) return { ok: false, reason: 'limit', what: 'profiles' };
    const dupName = idx.profiles.some(p => p.name === nm);
    const p = { id: newId(now(), rnd), name: nm, hand: extra.hand === 'L' || extra.hand === 'R' ? extra.hand : '', createdAt: iso(), updatedAt: iso(), demo: !!extra.demo, focus: null, focusLog: [] };
    idx.profiles.push(p);
    if (!idx.activeProfile || extra.activate !== false) idx.activeProfile = p.id;
    const r = commit(idx);
    return r.ok ? { ok: true, profile: p, dupName } : r;
  }
  function renameProfile(id, name) {
    const g = guard(); if (g) return g;
    const nm = cleanName(name);
    if (!nm) return { ok: false, reason: 'invalid', message: '球員名稱不能是空的。' };
    const idx = structuredClone(freshIndex());
    const p = idx.profiles.find(x => x.id === id); if (!p) return { ok: false, reason: 'missing' };
    const dupName = idx.profiles.some(x => x.id !== id && x.name === nm);
    p.name = nm; p.updatedAt = iso();
    const r = commit(idx);
    return r.ok ? { ok: true, dupName } : r;
  }
  function deleteProfile(id) {
    const g = guard(); if (g) return g;
    const { index, removed } = removeProfileFrom(structuredClone(freshIndex()), id);
    return commit(index, [], removed.map(SESSION_KEY));
  }
  function setActive(id) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    if (!idx.profiles.some(p => p.id === id)) return { ok: false, reason: 'missing' };
    idx.activeProfile = id;
    return commit(idx);
  }
  function setAutoSave(on) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex()); idx.autoSave = !!on;
    return commit(idx);
  }
  /** 給 M3 以後的功能改球員的其他欄位（練習重點等）。 */
  function updateProfile(id, fn) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    const p = idx.profiles.find(x => x.id === id); if (!p) return { ok: false, reason: 'missing' };
    fn(p); p.updatedAt = iso();
    return commit(idx);
  }

  // ---------- 紀錄 ----------
  /** 存一筆（新的或原地更新）。session 是完整紀錄（history.sessionFromResult 產生）。 */
  function saveSession(session, extra = {}) {
    const g = guard(); if (g) return g;
    const r = validateSession(session);
    if (!r.ok) return { ok: false, reason: 'invalid', errors: r.errors };
    const s = r.session;
    const idx = structuredClone(freshIndex());
    if (!idx.profiles.some(p => p.id === s.profileId)) return { ok: false, reason: 'missing' };
    const exists = idx.sessions.some(x => x.id === s.id);
    if (!exists && idx.sessions.length >= LIMITS.sessions) return { ok: false, reason: 'limit', what: 'sessions' };
    const text = JSON.stringify(s);
    if (bytesAfter([[SESSION_KEY(s.id), text]]) + 400 > LIMITS.bytes) return { ok: false, reason: 'limit', what: 'bytes' };
    const old = idx.sessions.find(x => x.id === s.id);
    const sum = summarize(s, { hasClip: extra.hasClip ?? old?.hasClip, hasVideo: extra.hasVideo ?? old?.hasVideo });
    idx.sessions = idx.sessions.filter(x => x.id !== s.id).concat([sum]);
    const res = commit(idx, [[SESSION_KEY(s.id), text]]);
    if (res.ok) st.bad.delete(s.id);
    return res.ok ? { ok: true, id: s.id, created: !exists } : res;
  }
  function getSession(id) {
    if (!isId(id)) return { ok: false, reason: 'invalid' };
    const t = get(SESSION_KEY(id));
    if (t == null) return { ok: false, reason: 'missing' };
    let r; try { r = validateSession(JSON.parse(t)); } catch { r = { ok: false }; }
    return r.ok ? { ok: true, session: r.session } : { ok: false, reason: 'invalid' };
  }
  /** 改名稱或備註（只改那一筆與索引的摘要）。 */
  function updateSessionMeta(id, patch) {
    const g = guard(); if (g) return g;
    const cur = getSession(id); if (!cur.ok) return cur;
    const s = { ...cur.session, updatedAt: iso() };
    if (patch.label != null) { const l = cleanName(patch.label, LIMITS.label); if (!l) return { ok: false, reason: 'invalid', message: '名稱不能是空的。' }; s.label = l; }
    if (patch.note != null) s.note = String(patch.note).slice(0, LIMITS.note);
    return saveSession(s);
  }
  function deleteSession(id) {
    const g = guard(); if (g) return g;
    return commit(removeSessionFrom(structuredClone(freshIndex()), id), [], [SESSION_KEY(id)]);
  }
  /** 刪除最舊的 n 筆（不含基準與對照組）。 */
  function deleteOldest(n = 20) {
    const g = guard(); if (g) return g;
    let idx = structuredClone(freshIndex());
    const ids = oldestDeletable(idx, n);
    for (const id of ids) idx = removeSessionFrom(idx, id);
    const r = commit(idx, [], ids.map(SESSION_KEY));
    return r.ok ? { ok: true, deleted: ids.length } : r;
  }
  /** 刪除這台裝置上所有網球進度資料（localStorage 的相關鍵＋整個 IndexedDB 資料庫）。 */
  function deleteAll() {
    if (st.readonly) return { ok: false, reason: 'readonly' };
    for (const k of keys()) if (k.startsWith(PREFIX)) { try { ls.removeItem(k); } catch { /* 盡力 */ } }
    try { globalThis.indexedDB?.deleteDatabase(DB_NAME); } catch { /* 沒有資料庫也沒關係 */ }
    st.index = emptyIndex(); st.bad = new Set(); st.broken = null;
    emit();
    return { ok: true };
  }

  // ---------- 匯出入 ----------
  function allSessions(filter = () => true) {
    const out = [];
    for (const s of st.index.sessions) { if (!filter(s)) continue; const r = getSession(s.id); if (r.ok) out.push(r.session); }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }
  function exportJSON(o = {}) {
    return exportObject(st.index, allSessions(s => o.profileId == null || s.profileId === o.profileId), { ...o, now: now() });
  }
  function exportCSV(o = {}) {
    const ss = allSessions(s => (o.profileId == null || s.profileId === o.profileId) && (o.includeDemo || !s.demo));
    return progressCsv(st.index, ss, o);
  }
  const previewImport = (text, size) => planImport(text, freshIndex(), size);
  function importPlan(plan, choices) {
    const g = guard(); if (g) return g;
    const r = applyImport(structuredClone(freshIndex()), plan, choices);
    if (!r.ok) return r;
    const writes = r.sessions.map(s => [SESSION_KEY(s.id), JSON.stringify(s)]);
    const after = bytesAfter(writes) + 2000;
    if (after > LIMITS.bytes) return { ok: false, reason: 'limit', what: 'bytes', over: { bytes: after - LIMITS.bytes } };
    const c = commit(r.index, writes);
    return c.ok ? { ok: true, added: r.added } : c;
  }

  function status() {
    return { persistent, readonly: st.readonly, broken: st.broken, migrated: st.migrated, writeBackFailed: st.writeBackFailed, bad: [...st.bad], usage: usage() };
  }
  /** 另一個分頁改了資料：重新讀取。 */
  function handleStorageEvent(e) { if (!e || e.key == null || String(e.key).startsWith(PREFIX)) { load(); emit(); } }

  load();
  return {
    load, status, usage, reconcile, handleStorageEvent,
    get index() { return st.index; },
    get persistent() { return persistent; },
    get readonly() { return st.readonly; },
    isBad: (id) => st.bad.has(id),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    activeProfile: () => st.index.profiles.find(p => p.id === st.index.activeProfile) || null,
    sessionsOf: (pid) => st.index.sessions.filter(s => s.profileId === pid).sort((a, b) => String(b.at).localeCompare(String(a.at))),
    addProfile, renameProfile, deleteProfile, setActive, setAutoSave, updateProfile,
    saveSession, getSession, updateSessionMeta, deleteSession, deleteOldest, deleteAll,
    exportJSON, exportCSV, previewImport, importPlan, newId: () => newId(now(), rnd),
    brokenText: () => st.broken?.text ?? null,
  };
}
