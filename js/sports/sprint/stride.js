// 【樁檔】短跑 v2：逐步的時間、距離、速度與平均。歸屬：P1（docs/sprint/SPEC_V2.md 5.2、6.1、6.2 的 length／stepSpeed／tdDist）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好，不用改。
//   strideMetrics(contacts, o) → 和 contacts 一樣長的陣列，每項有 STRIDE_KEYS 的每一個鍵，都是 est()。
//     第 i 項＝第 i 次觸地；最後一次觸地沒有下一次著地，所以 flight、stepTime、freq、length、stepSpeed 是沒有值的 est。
//     contacts[i] 另有 footSd（uncert.footSigma，像素，可以是 null）。
//     o：{ fps, calib（沒有可用的比例尺時是 null）, bodyX(t)（質心的沿線公尺；估不準時是 null → tdDist 沒有值）, bodySd（σ_com，公尺）, dirSign,
//          levelFor(key, extra) → 等級 }
//     levelFor 是綁好 ctx 的 gates.levelFor；extra 可以給 { scope, n, scaleRel }。session-v2 為了拿未遮蔽的數字算平均與兩腳差，
//     傳的是「一律 estimate」，算完才由它自己用 gateEst 遮蔽；所以這裡只要照 levelFor 給的等級做 est，不要另外擋。
//   strideSummary(contacts, o) → SUMMARY_KEYS 的每一個鍵都是 est()：平均值，meanSpeed＝頭尾著地的距離 ÷ 時間，lastSpeed＝最後一步的速度。o 同上。
//     形狀偏差 bTD、bTO 全片共用，平均不會把它變小：對整串事件時刻做一次 propagate，不要拿逐步的 ± 除以 √n。
//   startMetrics(start, o) → START_KEYS 的每一個鍵都是 est()。start：v1 detectStart 的結果加上 session.js 補的欄位；
//     o：{ fps, calib, bodyV(t) → { value, sd } | null（質心速度） }
import { hiddenEst } from './gates.js';

export const STRIDE_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'tdDist', 'duty', 'fcRatio'];
export const SUMMARY_KEYS = ['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'meanSpeed', 'lastSpeed'];
export const START_KEYS = ['tFirstMove', 'tRearOff', 'tFrontOff', 'clearanceSec', 'vAtClear', 'trunkAtClear', 'firstStepM', 'lineToFirstM'];
const none = (keys) => Object.fromEntries(keys.map(k => [k, hiddenEst()]));

export function strideMetrics(contacts, { fps, calib, bodyX, bodySd, dirSign, levelFor } = {}) { return contacts.map(() => none(STRIDE_KEYS)); }
export function strideSummary(contacts, { fps, calib, bodyX, bodySd, dirSign, levelFor } = {}) { return none(SUMMARY_KEYS); }
export function startMetrics(start, { fps, calib, bodyV } = {}) { return none(START_KEYS); }
