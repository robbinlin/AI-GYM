// 羽球新數字的閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.5；比照 js/sports/fitness/gates.js）。
// 介面只認這張表：值是這一項「最多」能到的等級；實際等級和計算給的等級取比較嚴格的一個（estimate.js 的 gated）。
// 把一項從 hidden 改成 estimate 是一次獨立的提交，提交訊息要指向 docs/badminton/TEST_REPORT.md 裡對應的證據。
export const GATES = {
  // B.5 移動距離、速度區間、高速移動：估計 ±（取代原本「移動」表裡沒有誤差標示的距離；movementStats 本身不改）。遠端的時段信心低、不列入全隊加總
  dist: 'estimate',
  zones: 'estimate',
  // B.5 高速移動次數：隱藏（第 1 輪審查第 5 項；理由與打開條件同排球的閘門表）
  hsr: 'hidden',
  hsrFar: 'hidden',
  // B.5 每回合、每拍的移動距離
  distPerRally: 'estimate',
  distPerShot: 'estimate',
  // B.5 工作／休息、有效比賽時間、回合密度：人工標記＝量測；自動未確認＝估計（load.js 給等級，這裡是上限）
  workRest: 'measure',
  // B.5 擊球頻率：人工標記＝量測；自動＝估計並標「建議」
  shotRate: 'measure',
  // B.5 雙打兩人間距、前後／左右站位比例
  partnerGap: 'estimate',
  // B.5 涵蓋面積（95 % 橢圓）
  coverArea: 'estimate',
  // B.4／B.5 加減速：隱藏（打開條件同排球：人工逐格標的加減速 ≥ 30 次，計數誤差 ≤ 25 %）
  accel: 'hidden',
  // ---------- 回合面板與運科數據（docs/badminton/SCIENCE_SPEC.md D.1 的初始值；只加不改） ----------
  // B.3 跳躍（近端球員；遠端一律不算）
  jumpCount: 'estimate',
  // 事件清單上每一筆都經人確認的次數＝量測（B.3「確認後該筆＝量測」）；跨步同
  jumpCountConfirmed: 'measure',
  lungeCountConfirmed: 'measure',
  flightTime: 'estimate',
  jumpHeight: 'estimate',
  hipRise: 'estimate',
  // B.1 爆發力代理指標（不是力）
  jumpPower: 'estimate',
  startDelay: 'estimate',
  firstStep: 'estimate',
  lungeCount: 'estimate',
  lungeDepth: 'estimate',
  // B.2 移動距離（每回合、每局、整場）、離中心距離、回位
  distRally: 'estimate',
  distGame: 'estimate',
  distMatch: 'estimate',
  baseDist: 'estimate',
  backToBase: 'estimate',
  // A.3 擊球間隔：上限是估計；人工逐格標的（shot.tSrc＝'frame'）照 A.3 的表是量測，另一個鍵
  interval: 'estimate',
  intervalFrame: 'measure',
  // B.4 自覺強度負荷（使用者自填的 RPE × 分鐘；主觀量表，不是影片算的）
  rpeLoad: 'measure',
  // 隱藏（程式與合成測試保留；打開條件見 SCIENCE_SPEC.md B.1）
  firstAccel: 'hidden',
  splitStep: 'hidden',
  handSpeed: 'hidden',
  kneeAngle: 'hidden',
};
