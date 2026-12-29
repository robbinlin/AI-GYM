// 【樁檔】短跑 v2：三種模式的需求與拒絕。歸屬：P2（docs/sprint/SPEC_V2.md 第 2 節、4.7 的 flyzone 一列）。
// 怎麼接：補上每個模式的需求（分析解析度、預設標記、拍攝說明…）與真的拒絕條件；id、name 與簽名不變；session-v2.js 已經接好。
//   modeRefusal(mode, calib, frames) → null 或 { id, text, suggest: 'pass' | undefined }。calib 是 buildCalib 的回傳值，frames 是正規化後的影格。
export const MODES = {
  start: { id: 'start', name: '起跑與加速' },
  flyzone: { id: 'flyzone', name: '飛行區計時' },
  pass: { id: 'pass', name: '途中跑' },
};
export function modeRefusal(mode, calib, frames) { return null; }
