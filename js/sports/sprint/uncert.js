// 【樁檔】短跑 v2：輸入的不確定度。歸屬：P1（docs/sprint/SPEC_V2.md 5.1、5.2、第 3 節）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好，不用改。UNCERT_DEFAULTS 已經是規格 5.1 的值，P2、P3 可以直接讀。
//   eventInputs(contacts, fps) → { td: [{ value, sd }…], to: [{ value, sd }…], bTD: { value: 0, sd }, bTO: { value: 0, sd } }
//     bTD、bTO 是整支影片共用的一個輸入，不是每步獨立；propagate 時把用到的 td、to 與這兩個放進同一次呼叫。
//   footSigma(contact, det) → 觸地期間腳尖水平位置的離散 ÷ √格數，單位是像素（換成公尺與 0.01 m 的下限由 strideMetrics 用 calib 做）；沒有資料 → null
//   keypointSigma(contacts, det) → σ_kp，像素：所有觸地期間支撐腳的水平與垂直殘差；沒有資料 → null
// contacts：session-v2 傳的是 v1 修正過的觸地 { index, track, tTouch, tOff, xPx, xM, iStart, iEnd, notes }；手動加的觸地 track、iStart、iEnd 是 −1。
// det：v1 detectContacts 的回傳值（tracks、per、noise、groundY…）。
export const UNCERT_DEFAULTS = {          // 全部「暫定」（5.1）
  eventFrames: 0.5,                       // σ_q = 0.5 ÷ fps
  bTD: 0.005, bTO: 0.004,                 // 秒；形狀偏差的標準差，全片共用
  footMinM: 0.01,                         // 公尺
  clickPx: 2, tapeM: 0.01, presetM: 0.02, // 點選標記（像素）、皮尺、跑道預設距離（公尺）
  comSysM: 0.03,                          // 公尺；質心水平位置的系統誤差（再加男女兩組係數的差）
  v0: 0.25,                               // m/s；瞬時質心速度的下限（Needham et al. 2021 的量級）
  segDeg: 3, jointDeg: 5,                 // 度；節段角、關節角的模型偏差下限（Van Hooren et al. 2023 的量級）
};
export function eventInputs(contacts, fps) { return null; }
export function footSigma(contact, det) { return null; }
export function keypointSigma(contacts, det) { return null; }
