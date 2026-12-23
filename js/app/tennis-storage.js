// 網球「我的進度」的儲存（規格 5.1、5.5、5.6、第 6 節）：localStorage 裡一個索引＋每筆紀錄一個鍵。
// 為什麼分開存：列表只讀索引；改一筆只重寫那一筆。
// 不碰 DOM：storage 由呼叫端給（瀏覽器裡是 localStorage，測試用假的），所以可以在 node 裡測。
// 原則：寫入失敗時記憶體裡的資料保留、儲存的資料不會只寫一半（先寫內容、再寫索引；寫索引失敗就把剛寫的內容還原）。
import {
  PROGRESS_V, LIMITS, emptyIndex, validateIndex, validateSession, migrateIndex, MIGRATIONS, summarize, newId, cleanName,
  removeSessionFrom, removeProfileFrom, oldestDeletable, exportObject, progressCsv, planImport, applyImport, isId, validatePair, FOCUS_METRICS, TYPES, byAt, atMs,
} from '../sports/tennis/history.js';
import { verdict } from '../sports/tennis/compare.js';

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
  /**
   * 對照組的結論跟著紀錄更新（使用者改了拍型、擊球格、移除或補拍之後，存起來的結論就過時了）。
   * idx：草稿索引；changed：剛改過的那一筆（完整紀錄）。重算不了（另一筆讀不出來）就標成過時（stale）。
   */
  function refreshPairs(idx, changed) {
    for (const p of idx.pairs) {
      if (p.a !== changed.id && p.b !== changed.id) continue;
      const other = p.a === changed.id ? p.b : p.a;
      const o = getSession(other);
      if (!o.ok) { p.stale = true; continue; }
      const [A, B] = p.a === changed.id ? [changed, o.session] : [o.session, changed];
      const v = verdict(A, B, { metric: p.metric, type: p.type });
      Object.assign(p, { verdict: v.code, maybe: !!v.maybe, medA: v.mA, medB: v.mB, stale: false, uA: A.updatedAt || A.at, uB: B.updatedAt || B.at });
    }
  }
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
    const old = idx.sessions.find(x => x.id === s.id);
    const sum = summarize(s, { hasClip: extra.hasClip ?? old?.hasClip, hasVideo: extra.hasVideo ?? old?.hasVideo });
    idx.sessions = idx.sessions.filter(x => x.id !== s.id).concat([sum]);
    // 練習重點的基準被刪掉之後，下一筆「新的」、有這個拍型的紀錄自動成為基準（規格 4.6）。改舊紀錄的名稱或備註不算。
    const prof = idx.profiles.find(p => p.id === s.profileId);
    if (!exists && prof?.focus && !prof.focus.baseline && !s.demo && (s.types?.[prof.focus.type] || 0) > 0) prof.focus = { ...prof.focus, baseline: s.id };
    if (exists) refreshPairs(idx, s);
    // 用量要算進索引變大的部分
    if (bytesAfter([[SESSION_KEY(s.id), text], [INDEX_KEY, JSON.stringify(idx)]]) > LIMITS.bytes) return { ok: false, reason: 'limit', what: 'bytes' };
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
    return r.ok ? { ok: true, deleted: ids.length, ids } : r;
  }
  /** 刪除這台裝置上所有網球進度紀錄（localStorage 的相關鍵）。IndexedDB 的動作片段與影片由 media.deleteAll() 刪（要等結果）。 */
  function deleteAll() {
    if (st.readonly) return { ok: false, reason: 'readonly' };
    for (const k of keys()) if (k.startsWith(PREFIX)) { try { ls.removeItem(k); } catch { /* 盡力 */ } }
    st.index = emptyIndex(); st.bad = new Set(); st.broken = null;
    emit();
    return { ok: true };
  }

  // ---------- 練習重點與對照組（規格 4.2、5.2） ----------
  /** 設定（或改）練習重點：舊的重點寫進 focusLog（起訖時間），基準換成指定的那筆。 */
  function setFocus(pid, { metric, type, baseline, setAt }) {
    const g = guard(); if (g) return g;
    if (!FOCUS_METRICS.includes(metric) || !TYPES.includes(type)) return { ok: false, reason: 'invalid' };
    const idx = structuredClone(freshIndex());
    const p = idx.profiles.find(x => x.id === pid); if (!p) return { ok: false, reason: 'missing' };
    if (baseline != null && !idx.sessions.some(x => x.id === baseline && x.profileId === pid)) return { ok: false, reason: 'missing' };
    if (p.focus) p.focusLog = [...(p.focusLog || []), { metric: p.focus.metric, type: p.focus.type, from: p.focus.setAt || iso(), to: iso() }].slice(-LIMITS.focusLog);
    // 期間從基準那筆的時間算起（基準本身在練習重點的期間裡）
    const from = setAt || idx.sessions.find(x => x.id === baseline)?.at || iso();
    p.focus = { metric, type, setAt: from, baseline: baseline ?? null };
    p.updatedAt = iso();
    return commit(idx);
  }
  /** 結束目前的練習重點（寫進 focusLog）。 */
  function endFocus(pid) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    const p = idx.profiles.find(x => x.id === pid); if (!p) return { ok: false, reason: 'missing' };
    if (p.focus) p.focusLog = [...(p.focusLog || []), { metric: p.focus.metric, type: p.focus.type, from: p.focus.setAt || iso(), to: iso() }].slice(-LIMITS.focusLog);
    p.focus = null; p.updatedAt = iso();
    return commit(idx);
  }
  /** 存一個對照組（同樣兩筆、同樣指標與拍型的對照組只留一個，新的蓋過舊的）。 */
  function savePair(pair) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    const r = validatePair({ ...pair, id: pair.id || newId(now(), rnd), at: iso() });
    if (!r.ok) return { ok: false, reason: 'invalid' };
    const p = r.pair;
    const sa = idx.sessions.find(x => x.id === p.a), sb = idx.sessions.find(x => x.id === p.b);
    if (!sa || !sb || sa.profileId !== p.profileId || sb.profileId !== p.profileId) return { ok: false, reason: 'missing' };
    const old = idx.pairs.find(x => x.id === p.id || (x.a === p.a && x.b === p.b && x.metric === p.metric && x.type === p.type));
    if (old) p.id = old.id;
    // 記下兩筆紀錄當時的版本：之後紀錄改過，就知道這個結論是舊的
    p.uA = sa.updatedAt || sa.at; p.uB = sb.updatedAt || sb.at; p.stale = false;
    idx.pairs = idx.pairs.filter(x => x.id !== p.id).concat([p]);
    const c = commit(idx);
    return c.ok ? { ok: true, id: p.id, created: !old } : c;
  }
  function deletePair(id) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    idx.pairs = idx.pairs.filter(x => x.id !== id);
    return commit(idx);
  }
  /**
   * 用 IndexedDB 實際的內容校正索引上的標記（有動作片段、有保留影片）：索引壞掉重建、刪除影片失敗之後，標記會和實際不符。
   * clipIds、videoIds：IndexedDB 裡有的 sessionId。回傳 { ok, changed, orphanClips, orphanVideos }（不屬於任何紀錄的片段與影片）。
   */
  function syncMediaFlags(clipIds, videoIds) {
    const cs = new Set(clipIds), vs = new Set(videoIds);
    const have = new Set(st.index.sessions.map(x => x.id));
    const orphanClips = [...cs].filter(id => !have.has(id)), orphanVideos = [...vs].filter(id => !have.has(id));
    const diff = st.index.sessions.some(x => x.hasClip !== cs.has(x.id) || x.hasVideo !== vs.has(x.id));
    if (!diff || st.readonly) return { ok: true, changed: false, orphanClips, orphanVideos };
    const idx = structuredClone(freshIndex());
    for (const x of idx.sessions) { x.hasClip = cs.has(x.id); x.hasVideo = vs.has(x.id); }
    const r = commit(idx);
    return { ...r, changed: r.ok, orphanClips, orphanVideos };
  }
  /** 改索引摘要上的標記（有動作片段、有保留影片）。 */
  function setFlags(id, flags) {
    const g = guard(); if (g) return g;
    const idx = structuredClone(freshIndex());
    const s = idx.sessions.find(x => x.id === id); if (!s) return { ok: false, reason: 'missing' };
    if (flags.hasClip != null) s.hasClip = !!flags.hasClip;
    if (flags.hasVideo != null) s.hasVideo = !!flags.hasVideo;
    return commit(idx);
  }

  // ---------- 匯出入 ----------
  function allSessions(filter = () => true) {
    const out = [];
    for (const s of st.index.sessions) { if (!filter(s)) continue; const r = getSession(s.id); if (r.ok) out.push(r.session); }
    return out.sort(byAt);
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
    const after = bytesAfter([...writes, [INDEX_KEY, JSON.stringify(r.index)]]);   // 索引變大的部分也算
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
    sessionsOf: (pid) => st.index.sessions.filter(s => s.profileId === pid).sort((a, b) => atMs(b.at) - atMs(a.at)),
    addProfile, renameProfile, deleteProfile, setActive, setAutoSave, updateProfile,
    saveSession, getSession, updateSessionMeta, deleteSession, deleteOldest, deleteAll, setFocus, endFocus, savePair, deletePair, setFlags, syncMediaFlags,
    exportJSON, exportCSV, previewImport, importPlan, newId: () => newId(now(), rnd),
    brokenText: () => st.broken?.text ?? null,
  };
}

// ---------- 動作片段與保留影片（IndexedDB，規格 5.1、5.4、5.5、第 6 節） ----------
// 資料庫 motionlab-tennis（版本 1）：物件庫 clips、videos，主鍵都是 sessionId。
// IndexedDB 不能用、被擋、空間不足時：紀錄照存，只是動作片段與影片不存；每個函式都回傳 { ok, reason }，不丟例外。
export const DB_VERSION = 1;
export const MEDIA_LIMITS = { clips: 30, keepPairs: 10, videos: 4, videoBytes: 200 * 1024 * 1024, videoSec: 90, freeFactor: 1.5 };
const idbQuota = (e) => !!e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''));

/** opts：{ indexedDB（預設 globalThis.indexedDB；給 null 模擬不能用）, storage（navigator.storage，給 estimate 用） } */
export function createMediaStore(opts = {}) {
  const idb = opts.indexedDB === undefined ? globalThis.indexedDB : opts.indexedDB;
  const storageApi = opts.storage === undefined ? globalThis.navigator?.storage : opts.storage;
  let dbp = null, lastError = null;
  const BLOCK_MS = opts.blockedMs ?? 3000, OPEN_MS = opts.openMs ?? 15000;
  function open() {
    if (!idb) return Promise.resolve(null);
    if (dbp) return dbp;
    dbp = new Promise((resolve) => {
      let req, settled = false;
      const finish = (db) => { if (settled) { try { db?.close(); } catch { /* 晚到的連線直接關掉 */ } return; } settled = true; clearTimeout(t1); clearTimeout(t2); resolve(db); };
      // 被另一個分頁的舊版本連線擋住、或一直沒有回應：不要讓呼叫端一直等
      let t1 = 0;
      const t2 = setTimeout(() => { lastError = new Error('timeout'); finish(null); }, OPEN_MS);
      try { req = idb.open(DB_NAME, DB_VERSION); } catch (e) { lastError = e; finish(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of ['clips', 'videos']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'sessionId' });
      };
      req.onsuccess = () => {
        const db = req.result;
        // 「刪除所有資料」會刪整個資料庫：先關掉自己的連線，刪除才不會被擋住
        db.onversionchange = () => { try { db.close(); } catch { /* 已關閉 */ } dbp = null; };
        finish(db);
      };
      req.onerror = () => { lastError = req.error; finish(null); };
      req.onblocked = () => { lastError = new Error('blocked'); clearTimeout(t1); t1 = setTimeout(() => finish(null), BLOCK_MS); };
    }).then((db) => { if (!db) dbp = null; return db; });
    return dbp;
  }
  /** 跑一個交易。fn(store) 回傳 request（或不回傳）。結果：{ ok, value } 或 { ok:false, reason }。 */
  async function run(name, mode, fn) {
    const db = await open();
    if (!db) return { ok: false, reason: lastError?.message === 'blocked' ? 'blocked' : 'unavailable' };
    return new Promise((resolve) => {
      let t, req, value;
      try {
        t = db.transaction(name, mode);
        req = fn(t.objectStore(name));
        if (req) req.onsuccess = () => { value = req.result; };
      } catch (e) { resolve({ ok: false, reason: idbQuota(e) ? 'quota' : 'error', error: e }); return; }
      t.oncomplete = () => resolve({ ok: true, value });
      t.onerror = () => { const e = t.error || req?.error; resolve({ ok: false, reason: idbQuota(e) ? 'quota' : 'error', error: e }); };
      t.onabort = () => { const e = t.error || req?.error; resolve({ ok: false, reason: idbQuota(e) ? 'quota' : 'error', error: e }); };
    });
  }
  // version：每次寫入或刪除都加一（呼叫端用來確認「讀清單的期間沒有人改過」，避免拿舊清單去校正標記）
  let version = 0;
  const put = (name, rec) => { version++; return run(name, 'readwrite', (s) => s.put(rec)).finally(() => { version++; }); };
  const get = (name, id) => run(name, 'readonly', (s) => s.get(id));
  const del = (name, id) => { version++; return run(name, 'readwrite', (s) => s.delete(id)).finally(() => { version++; }); };
  const all = (name) => run(name, 'readonly', (s) => s.getAll());

  /** 各片段的 { sessionId, savedAt, strokes }（不含座標）。 */
  async function clipList() {
    const r = await all('clips');
    return r.ok ? { ok: true, list: (r.value || []).map(c => ({ sessionId: c.sessionId, savedAt: c.savedAt, strokes: c.strokes?.length || 0 })) } : r;
  }
  /**
   * 存片段，然後把超過上限的舊片段刪掉（不刪 keep 裡的：目前的基準與最近 10 個對照組的紀錄）。
   * 回傳 { ok, removed: [被刪掉片段的 sessionId] }。
   */
  async function putClip(clip, keep = []) {
    const r = await put('clips', clip);
    if (!r.ok) return r;
    const l = await clipList();
    const removed = [];
    if (l.ok && l.list.length > MEDIA_LIMITS.clips) {
      const keepSet = new Set([...keep, clip.sessionId]);
      const old = l.list.filter(c => !keepSet.has(c.sessionId)).sort((a, b) => String(a.savedAt).localeCompare(String(b.savedAt)));
      for (const c of old.slice(0, l.list.length - MEDIA_LIMITS.clips)) { const d = await del('clips', c.sessionId); if (d.ok) removed.push(c.sessionId); }
    }
    return { ok: true, removed };
  }
  /** 影片的清單（含檔案大小，不讀影片內容到記憶體以外的地方）。 */
  async function videoList() {
    const r = await all('videos');
    return r.ok ? { ok: true, list: (r.value || []).map(v => ({ sessionId: v.sessionId, name: v.name, type: v.type, size: v.size, savedAt: v.savedAt })) } : r;
  }
  /**
   * 保留影片（使用者明確勾選才呼叫）。檢查：最多 4 支、每支 ≤ 200 MB、≤ 90 秒、剩餘空間 > 檔案大小 × 1.5。
   * 回傳 { ok } 或 { ok:false, reason: 'unavailable'｜'quota'｜'count'｜'size'｜'long'｜'space'｜'error' }。
   */
  async function putVideo(sessionId, file, { duration } = {}) {
    const size = file?.size ?? 0;
    if (size > MEDIA_LIMITS.videoBytes) return { ok: false, reason: 'size' };
    if (Number.isFinite(duration) && duration > MEDIA_LIMITS.videoSec) return { ok: false, reason: 'long' };
    const l = await videoList();
    if (!l.ok) return l;
    if (!l.list.some(v => v.sessionId === sessionId) && l.list.length >= MEDIA_LIMITS.videos) return { ok: false, reason: 'count' };
    try {
      const est = await storageApi?.estimate?.();
      if (est && Number.isFinite(est.quota) && Number.isFinite(est.usage) && est.quota - est.usage < size * MEDIA_LIMITS.freeFactor) return { ok: false, reason: 'space' };
    } catch { /* 量不到就照存，失敗時再說明 */ }
    return put('videos', { sessionId, blob: file, name: String(file.name || '').slice(0, 200), type: String(file.type || '').slice(0, 60), size, savedAt: new Date().toISOString() });
  }
  async function deleteFor(sessionId) {
    const a = await del('clips', sessionId), b = await del('videos', sessionId);
    return { ok: a.ok && b.ok, reason: a.reason || b.reason };
  }
  /**
   * 刪掉整個 motionlab-tennis 資料庫（「刪除所有資料」用）。先關掉自己的連線。
   * 回傳 { ok } 或 { ok:false, reason: 'blocked'（另一個分頁還開著）｜'error'｜'unavailable' }；被擋住時等 blockedMs 毫秒就回報。
   */
  async function deleteAll() {
    if (!idb) return { ok: false, reason: 'unavailable' };
    try { const db = await dbp; db?.close(); } catch { /* 已關閉 */ }
    dbp = null;
    return new Promise((resolve) => {
      let done = false, t = 0, t2 = 0;
      const finish = (r) => { if (done) return; done = true; clearTimeout(t); clearTimeout(t2); resolve(r); };
      let req;
      try { req = idb.deleteDatabase(DB_NAME); } catch (e) { finish({ ok: false, reason: 'error', error: e }); return; }
      req.onsuccess = () => finish({ ok: true });
      req.onerror = () => finish({ ok: false, reason: 'error', error: req.error });
      req.onblocked = () => { t = setTimeout(() => finish({ ok: false, reason: 'blocked' }), BLOCK_MS); };
      t2 = setTimeout(() => finish({ ok: false, reason: 'error', error: new Error('timeout') }), OPEN_MS);
    });
  }
  return {
    open, available: async () => !!(await open()), get lastError() { return lastError; }, get version() { return version; }, deleteAll,
    putClip, getClip: (id) => get('clips', id), deleteClip: (id) => del('clips', id), clipList,
    putVideo, getVideo: (id) => get('videos', id), deleteVideo: (id) => del('videos', id), videoList,
    deleteFor,
    close: async () => { const db = await dbp; try { db?.close(); } catch { /* 已關閉 */ } dbp = null; },
  };
}
