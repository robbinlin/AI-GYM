// 本機儲存：設定與每組紀錄。localStorage 不能用時（例如被瀏覽器或嵌入環境擋掉）退回記憶體，重新整理後就會消失。
const KEY_HISTORY = 'motionlab.history.v1';
const KEY_SETTINGS = 'motionlab.settings.v1';
const mem = new Map();
let persistent = true;

function read(key, fallback) {
  try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : fallback; }
  catch { persistent = false; return mem.has(key) ? mem.get(key) : fallback; }
}
function write(key, value) {
  mem.set(key, value);
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { persistent = false; }
}

export const isPersistent = () => { read(KEY_SETTINGS, null); return persistent; };
export const loadSettings = () => read(KEY_SETTINGS, {});
export const saveSettings = (s) => write(KEY_SETTINGS, s);
export const loadHistory = () => read(KEY_HISTORY, []);
export function addHistory(entry) {
  const h = loadHistory();
  h.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), ...entry });
  write(KEY_HISTORY, h.slice(-200));
  return h;
}
export function removeHistory(id) {
  write(KEY_HISTORY, loadHistory().filter(e => e.id !== id));
}

// 運科數據的進階選項（docs/SPORTS_SCIENCE_SPEC.md B.8：v1RM 的不確定度）。和首頁表單分開存：表單一改就會整份重寫設定。
const KEY_PREFS = 'motionlab.lift.prefs.v1';
export const loadPrefs = () => { const p = read(KEY_PREFS, {}); return p && typeof p === 'object' ? p : {}; };
export const savePrefs = (p) => write(KEY_PREFS, p);
