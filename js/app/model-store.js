// 姿勢模型從哪裡來：
//  1. 內建檔（vendor/models/…）。自己架站或在本機執行時會有。
//  2. 使用者自己選取的模型檔，記在這台裝置的 IndexedDB，之後不用再選。
// 有些發布環境不能放模型檔，這時沒有 1；沒有 2 的話就只做槓鈴分析。
const BASE = new URL('../../vendor/models/', import.meta.url).href;

export const MODEL_FILES = {
  lite: 'pose_landmarker_lite.task',
  full: 'pose_landmarker_full.task',
  heavy: 'pose_landmarker_heavy.task',
};
/** 官方公開的模型檔（標準版，約 9 MB）。頁面不會自己去抓，只給使用者一個下載連結。 */
export const OFFICIAL_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task';

const DB_NAME = 'motionlab-models', STORE = 'files', KEY = 'pose';
const MAX_BYTES = 64 * 1024 * 1024;

/** .task 是 zip 封裝：開頭 16 位元組內會有 PK\x03\x04，而且至少有幾 MB。 */
export function looksLikeModel(u8) {
  if (!u8 || u8.length < 1e6) return false;
  return hasZipMagic(u8);
}
function hasZipMagic(u8) {
  for (let i = 0; i + 3 < Math.min(u8.length, 16); i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4B && u8[i + 2] === 0x03 && u8[i + 3] === 0x04) return true;
  }
  return false;
}

const probeCache = new Map();
/** 內建模型檔在不在。只讀開頭一小段就中止，不會把整個檔案抓下來。 */
export function builtinAvailable(model = 'full') {
  const file = MODEL_FILES[model];
  if (!file) return Promise.resolve(false);
  if (!probeCache.has(model)) probeCache.set(model, probe(BASE + file));
  return probeCache.get(model);
}
async function probe(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'force-cache' });
    if (!r.ok || !r.body) return false;
    const reader = r.body.getReader();
    let head = new Uint8Array(0);
    while (head.length < 16) {
      const { value, done } = await reader.read();
      if (done) break;
      const next = new Uint8Array(head.length + value.length);
      next.set(head); next.set(value, head.length);
      head = next;
    }
    try { await reader.cancel(); } catch { /* 已結束 */ }
    return hasZipMagic(head);
  } catch { return false; } finally { clearTimeout(timer); ctl.abort(); }
}
export function builtinUrl(model) { return BASE + MODEL_FILES[model]; }

let mem = null; // { name, size, bytes: Uint8Array }
let memLoaded = false;
let persisted = false;

function openDb() {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}
async function idb(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const rq = fn(tx.objectStore(STORE));
      let out;
      if (rq) rq.onsuccess = () => { out = rq.result; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    });
  } finally { db.close(); }
}

/** 之前選過的模型檔（沒有就回傳 null）。 */
export async function loadUserModel() {
  if (mem || memLoaded) return mem;
  memLoaded = true;
  try {
    const rec = await idb('readonly', s => s.get(KEY));
    if (rec && rec.bytes) {
      const bytes = new Uint8Array(rec.bytes);
      if (looksLikeModel(bytes)) { mem = { name: rec.name || '模型檔', size: bytes.length, bytes }; persisted = true; }
    }
  } catch { /* 這個環境不能用 IndexedDB：只在這次開啟期間有效 */ }
  return mem;
}

/** 使用者選了一個模型檔。回傳 { name, size, persisted }；檔案不對就丟出說明。 */
export async function saveUserModel(file) {
  if (!file) throw new Error('沒有選到檔案。');
  if (file.size > MAX_BYTES) throw new Error('這個檔案太大，不像是姿勢模型檔（應該在 5–31 MB 之間）。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLikeModel(bytes)) throw new Error('這不是姿勢模型檔。請選取下載回來的 pose_landmarker_….task 檔案。');
  mem = { name: file.name || '模型檔', size: bytes.length, bytes };
  memLoaded = true;
  persisted = false;
  try {
    await idb('readwrite', s => s.put({ name: mem.name, bytes: bytes.buffer.slice(0) }, KEY));
    persisted = true;
  } catch { /* 存不進去：這次開啟期間仍可使用 */ }
  return { name: mem.name, size: mem.size, persisted };
}

export async function clearUserModel() {
  mem = null; memLoaded = true; persisted = false;
  try { await idb('readwrite', s => s.delete(KEY)); } catch { /* 沒有可刪的 */ }
}

/** 目前可以用哪個模型。{ builtin, user: { name, size, persisted } | null } */
export async function modelStatus(model = 'full') {
  const [builtin, user] = await Promise.all([builtinAvailable(model), loadUserModel()]);
  return { builtin, user: user ? { name: user.name, size: user.size, persisted } : null };
}

/** 給姿勢引擎用：{ path } 或 { buffer, name }；都沒有回傳 null。 */
export async function resolveModelSource(model = 'full') {
  if (await builtinAvailable(model)) return { path: builtinUrl(model) };
  const user = await loadUserModel();
  if (user) return { buffer: user.bytes, name: user.name };
  return null;
}
