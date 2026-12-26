// 桌球新數字的閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.6；比照 js/sports/fitness/gates.js）。介面只認這張表。
// 把一項從 hidden 改成 estimate 是一次獨立的提交，提交訊息要指向 docs/table-tennis/TEST_REPORT.md 裡對應的證據。
export const GATES = {
  // B.6 時間結構：影片模式有時間時估計 ±（人工按鍵 ±0.3–0.5 秒）；沒有時間時不顯示（load.js 寫原因）
  rallyDur: 'estimate',
  restDur: 'estimate',
  workRest: 'estimate',
  effective: 'estimate',
  density: 'estimate',
  // B.6 拍數、擊球頻率、發球輪／接發輪與拍數區間的分段：量測
  shotsPerRally: 'measure',
  shotRate: 'measure',
  phaseLoad: 'measure',
  // B.6 發球前準備時間
  serveGap: 'estimate',
  // B.6 移動距離、速度、加減速：不做（桌球沒有球員位置與球的軌跡；分析頁寫明原因）。這裡列出只是讓閘門表完整，程式裡沒有實作
  dist: 'hidden',
  speed: 'hidden',
  accel: 'hidden',
};
