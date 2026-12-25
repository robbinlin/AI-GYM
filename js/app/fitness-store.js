// 體能檢測的紀錄（裝置上；規格 2.1、4）：用共用的 createStore，前綴 motionlab.fitness.history.。只存數字，不存影片。
// 不碰 DOM（storage 由呼叫端給），Node 單元測試可以直接用。
import { createStore } from './shared/progress-store.js';
import { validateRecord, summarizeRecord, historyCsv, buildRecord, PER_TEST_LIMIT, RECORD_VERSION } from '../sports/fitness/records.js';

export const HISTORY_PREFIX = 'motionlab.fitness.history.';
export const SETTINGS_KEY = 'motionlab.fitness.settings';

export function createFitnessHistory({ storage, now, perTest = PER_TEST_LIMIT } = {}) {
  const store = createStore({ prefix: HISTORY_PREFIX, storage, now, version: RECORD_VERSION, limits: { records: perTest * 5 + 5, bytes: 2_000_000 }, validate: validateRecord, summarize: summarizeRecord });
  const list = (test) => store.list().filter(s => !test || s.test === test);
  return {
    store,
    list,
    count: (test) => list(test).length,
    /** 存一筆；每個測驗最多 perTest 筆，滿了回 { ok:false, reason:'limit' }。 */
    save(res, settings) {
      if (list(res.test).length >= perTest) return { ok: false, reason: 'limit', what: 'perTest' };
      return store.save(buildRecord(res, { settings, now: now ? now() : Date.now() }));
    },
    remove: (id) => store.remove(id),
    get: (id) => store.get(id),
    records(test) { return list(test).map(s => store.get(s.id)).filter(r => r.ok).map(r => r.record); },
    csv(test) { return historyCsv(this.records(test)); },
    status: () => store.status(),
    get readonly() { return store.readonly; },
    get persistent() { return store.persistent; },
    onChange: (fn) => store.onChange(fn),
  };
}

/** 首頁設定（上次選的測驗與各測驗的設定）。 */
export function loadSettings(storage = globalThis.localStorage) {
  try { const v = JSON.parse(storage?.getItem(SETTINGS_KEY) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
export function saveSettings(obj, storage = globalThis.localStorage) {
  try { storage?.setItem(SETTINGS_KEY, JSON.stringify(obj)); return true; } catch { return false; }
}
