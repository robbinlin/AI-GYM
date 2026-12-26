// 匹克球自動分析的閘門（docs/SPORTS_SCIENCE_SPEC.md 0.3、C.3）。介面只認這張表；把一項打開是一次獨立的提交，
// 提交訊息要指向 docs/pickleball/TEST_REPORT.md 裡對應的證據。
//
// AUTO_ENTRY：自動分析的入口（C.3 第 3 點）。C.3 第 2 點（自己拍的固定機位雙打影片、60 個時間點的人工位置、回合切分召回與精確 ≥ 85 %、
//   進入非截擊區次數差 ≤ 15 %）還沒有達成，所以就算整個運動改成 beta，自動分析的入口也不顯示（只開標記）。
//   端對端測試在瀏覽器裡用 page.route 暫時把它改成 true 才走得到（不改這個檔）。
//   打開之前另外要做（第二輪審查）：auto-metrics.js 的 DIST_MODEL、KITCHEN_MODEL、ZONE_MODEL 是模擬器校正的常數，要換成在 C.3 的
//   實拍影片上量到的值（做不到就把距離與速度區間只顯示成「信心低」）；非截擊區次數 ± 的涵蓋率測試（目前 todo）要通過；
//   身分（甲乙）要在實拍上驗證過才能把 IDENTITY_VALIDATED 改成 true（在那之前只顯示兩人合計）。
// AUTO_GATES：入口打開之後每一項數字的顯示等級（'measure'｜'estimate'｜'hidden'）；表裡沒有的鍵一律 'hidden'（estimate.js 的 gateOf）。
export const AUTO_ENTRY = false;

export const AUTO_GATES = {
  position: 'estimate',        // 四位球員的位置（C.2；同 B.5）
  kitchenEntries: 'estimate',  // 進入非截擊區的次數（只描述位置，不判定違規）
  kitchenDwell: 'estimate',    // 每次停留時間
  toNet: 'estimate',           // 回合內第一次到非截擊區線前 0.5 m 內的時間
  partnerLateral: 'estimate',  // 搭檔橫向間距
  partnerDepth: 'estimate',    // 搭檔縱向落差
  partnerWide: 'estimate',     // 間距 > 3.5 m（暫定）的時間比例
  partnerTogether: 'estimate', // 兩人都在非截擊區線後 1 m 內的時間比例
  dist: 'estimate',            // 移動距離（B.5）
  zones: 'estimate',           // 各速度區間的時間（B.5）
  workRestAuto: 'estimate',    // 回合工作／休息：自動切分、未經人工確認
  workRestTagged: 'measure',   // 回合工作／休息：人工標記的回合時間
  accel: 'hidden',             // 加減速：B.4 的打開條件（人工逐格標的加減速 ≥ 30 次）沒有達成
  hsr: 'hidden',               // 高速移動：C.2 沒有列，匹克球的速度門檻沒有依據
  ball: 'hidden',              // 球的高度、落點：球沒有被偵測（C.2「不做」）；3D 只畫人工標記落點的示意弧線
};
