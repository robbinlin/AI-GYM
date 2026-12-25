// 桌球：裝置上的比賽紀錄（規格 3.2 第 9 點）。用平台的 createStore（索引＋每筆一鍵，鍵名 motionlab.table-tennis.matches.*）。
// 每筆紀錄：{ id（＝比賽 id）, at, v, match }。存與讀都經過 validateMatch。存不了時回傳原因，介面明說並建議匯出 JSON。
import { createStore } from './shared/progress-store.js';
import { validateMatch } from '../sports/table-tennis/model.js';
import { gameScores } from '../sports/table-tennis/rules.js';
import { DISCIPLINES } from '../sports/table-tennis/vocab.js';

export const STORE_PREFIX = 'motionlab.table-tennis.matches.';
export const REASON_TEXT = {
  blocked: '這個瀏覽器不讓網頁存資料（可能是私密瀏覽或關閉了網站資料）。',
  quota: '裝置上的空間不夠了。',
  limit: '存的比賽太多了（上限 200 場或約 2 MB），請先匯出再刪掉舊的。',
  readonly: '這台裝置上的紀錄是較新版本的程式存的，這一版只能讀、不能改。',
  invalid: '這份紀錄的格式不正確。',
  newer: '這份紀錄是較新版本的程式存的。',
};

export function createMatchStore(storage) {
  return createStore({
    prefix: STORE_PREFIX, version: 1, ...(storage !== undefined ? { storage } : {}),
    validate: (rec) => {
      const v = validateMatch(rec.match);
      return v.ok ? { ok: true, record: { ...rec, match: v.match } } : { ok: false, errors: v.errors };
    },
    summarize: (rec) => {
      const m = rec.match;
      const scores = m.meta.edited ? [] : gameScores(m);
      return {
        title: m.meta.title || '', date: m.meta.date || '', discipline: DISCIPLINES.find(d => d.id === m.meta.discipline)?.name || m.meta.discipline,
        games: scores.map(g => `${g.us}-${g.opp}`).join('、'), rallies: m.rallies.length, demo: !!m.meta.demo, mode: m.meta.mode,
      };
    },
  });
}
/** 存一場比賽。回傳 { ok, reason?, message? }。 */
export function saveMatch(store, match) {
  const r = store.save({ id: match.id, at: new Date().toISOString(), v: 1, match });
  return r.ok ? r : { ...r, message: `${REASON_TEXT[r.reason] || '存不起來。'}請改用「匯出 JSON」保存這場比賽。` };
}
