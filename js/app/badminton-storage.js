// 羽球紀錄存在這台裝置的 localStorage：一個索引（比賽列表要顯示的摘要）＋每場比賽一個鍵。
// 為什麼分開存：列表只要讀小小的索引；改一場比賽只重寫那一場，不會每次都重寫全部。
// 存不了（空間不足、瀏覽器擋掉、無痕模式）時回傳原因，由介面明確告訴使用者並建議匯出 JSON。
import { validateMatch, cleanTrackLoad } from '../sports/badminton/model.js';
import { gameScores } from '../sports/badminton/rules.js';

const P = 'motionlab.badminton.';
const INDEX = P + 'index';
const MATCH = (id) => `${P}match.${id}`;
const PREFS = P + 'prefs';

function ls() {
  // 有些嵌入環境一碰 localStorage 就丟例外
  try { const s = window.localStorage; s.getItem(INDEX); return s; } catch { return null; }
}
const isQuota = (e) => e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014 || /quota/i.test(e.message || ''));

/** 能不能存：{ ok, reason } */
export function storageStatus() {
  const s = ls();
  if (!s) return { ok: false, reason: 'blocked' };
  try { s.setItem(P + 'probe', '1'); s.removeItem(P + 'probe'); return { ok: true }; } catch (e) { return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; }
}
export const STORAGE_MSG = {
  quota: '這台裝置的瀏覽器儲存空間不足，剛才的變更沒有存起來。請先用「匯出 JSON」把紀錄存成檔案，再刪掉不需要的舊比賽。',
  blocked: '這個瀏覽器不允許網頁存資料（可能是無痕模式或隱私設定），重新整理後紀錄會消失。請記得用「匯出 JSON」存成檔案。',
};

/** 列表用的摘要。 */
export function summarize(match) {
  const g = gameScores(match);
  return {
    id: match.id, title: match.meta.title || '', date: match.meta.date || '', discipline: match.meta.discipline,
    score: match.meta.edited === true ? (g.length ? `精華剪輯（比分未記錄）` : '') : g.map(x => `${x.us}-${x.opp}`).join('、'), rallies: match.rallies.length, updatedAt: match.updatedAt,
    video: match.meta.video?.name || null, mode: match.meta.mode,
  };
}

export function listMatches() {
  const s = ls(); if (!s) return [];
  try { const a = JSON.parse(s.getItem(INDEX) || '[]'); return Array.isArray(a) ? a.sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))) : []; } catch { return []; }
}

/** 存一場。回傳 { ok, reason? }。 */
export function saveMatch(match0) {
  const s = ls(); if (!s) return { ok: false, reason: 'blocked' };
  // 外部負荷的校正資訊（選填）不合格時不存（讀檔時也會略過），免得存進去之後整場打不開
  const match = cleanTrackLoad(match0);
  try {
    s.setItem(MATCH(match.id), JSON.stringify(match));
    const idx = listMatches().filter(x => x.id !== match.id);
    idx.push(summarize(match));
    s.setItem(INDEX, JSON.stringify(idx));
    return { ok: true };
  } catch (e) { return { ok: false, reason: isQuota(e) ? 'quota' : 'blocked' }; }
}

/** 讀一場（經過 validateMatch，壞掉的資料回傳 null 與原因）。 */
export function loadMatch(id) {
  const s = ls(); if (!s) return { match: null, errors: [STORAGE_MSG.blocked] };
  let obj;
  try { obj = JSON.parse(s.getItem(MATCH(id)) || 'null'); } catch { obj = null; }
  if (!obj) return { match: null, errors: ['找不到這場比賽的資料'] };
  const r = validateMatch(obj);
  return r.ok ? { match: r.match, errors: [] } : { match: null, errors: r.errors };
}

export function deleteMatch(id) {
  const s = ls(); if (!s) return;
  try { s.removeItem(MATCH(id)); s.setItem(INDEX, JSON.stringify(listMatches().filter(x => x.id !== id))); } catch { /* 刪不掉就算了，下次再試 */ }
}
export const hasMatch = (id) => listMatches().some(x => x.id === id);

export function loadPrefs() { const s = ls(); try { return JSON.parse(s?.getItem(PREFS) || '{}') || {}; } catch { return {}; } }
export function savePrefs(p) { const s = ls(); try { s?.setItem(PREFS, JSON.stringify(p)); } catch { /* 偏好存不了不影響紀錄 */ } }
