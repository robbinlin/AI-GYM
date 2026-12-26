// 排球新數字的閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.4、A.3；比照 js/sports/fitness/gates.js）。
// 介面只認這張表：值是這一項「最多」能到的等級（'measure' | 'estimate' | 'hidden'）；實際等級和計算給的等級取比較嚴格的一個（estimate.js 的 gated）。
// 把一項從 hidden 改成 estimate 是一次獨立的提交，提交訊息要指向 docs/volleyball/TEST_REPORT.md 裡對應的證據。
export const GATES = {
  // B.4 移動距離：近端球員估計 ±；遠端／校正誤差大／位置雜訊大的球員一樣是估計，但信心標「低」、不列入全隊加總（load.js 決定）
  dist: 'estimate',
  // B.4 速度區間（時間與距離）
  zones: 'estimate',
  // B.4 高速移動次數：隱藏（第 1 輪審查第 5 項）。兩次低通會削掉速度的峰值，合成軌跡上零雜訊時就少數約 25 %（12 條，門檻 4 m/s），
  // 沒有通過規格的「計數誤差 ≤ 20 %」。程式、誤差模型與測試保留。打開條件：合成測試的計數誤差 ≤ 20 %（不挑種子），而且真值落在 ±2σ 內
  hsr: 'hidden',
  // B.4 遠端球員的高速移動次數：隱藏
  hsrFar: 'hidden',
  // B.4 加減速：隱藏。打開條件：自拍固定機位影片上，人工逐格標的加減速 ≥ 30 次，計數誤差 ≤ 25 %
  accel: 'hidden',
  // B.4 回合工作／休息：回合邊界經人工確認時量測；未確認時估計（load.js 給等級，這裡是上限）
  workRest: 'measure',
  // B.4 跳躍次數與跳躍負荷：隱藏。打開條件：近端球員有姿勢資料，人工標的跳躍 ≥ 40 次，召回與精確都 ≥ 85 %
  jumpCount: 'hidden',
  // A.3 接發球的自動評分：隱藏（需要舉球點相對目標區的位置，球的落點誤差還沒驗證）。教練評分是人評的，不經過這張表
  recvAutoGrade: 'hidden',
};
