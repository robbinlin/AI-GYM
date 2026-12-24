// 小塊畫面比對與追蹤（正規化互相關）。平台共用的純計算模組：實作在 js/core/ncc.js（槓片追蹤用），這裡只重新匯出。
//   extractPatch、makeTemplate(gray, w, h, cx, cy, r, opts)、matchTemplate(gray, w, h, tpl, px, py, search)、createPlateTracker
export { extractPatch, makeTemplate, matchTemplate, createPlateTracker } from '../../core/ncc.js';
