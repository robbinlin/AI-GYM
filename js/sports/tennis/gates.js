// 網球的閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.3）：鍵是指標代碼，值是 'measure' | 'estimate' | 'hidden'。
// 介面只認這張表（js/sports/shared/estimate.js 的 gateOf：表裡沒有的鍵一律 hidden）。
// 把一項從 hidden 改成 estimate 是一次獨立的提交，提交訊息要指向 docs/tennis/TEST_REPORT.md 裡對應的證據。
export const TENNIS_GATES = Object.freeze({
  seqOrder: 'estimate',      // 動力鏈順序：每秒 ≥ 120 格才列（science.js 另外檢查）；其餘「幀率不足」
  seqGap: 'estimate',        // 相鄰段峰值間隔（ms）：同 seqOrder
  handSpeed: 'estimate',     // 手的峰值速度（不是拍頭速度）：每秒 ≥ 60 格、填了身高
  strokeRate: 'measure',     // 擊球密度（拍／分）
  consist: 'estimate',       // 同一拍型 ≥ 5 拍的一致性（扣掉雜訊下限）
  segPeakOmega: 'hidden',    // 骨盆、軀幹峰值角速度：要有動作捕捉或慣性感測器對照 ≥ 10 次、誤差中位數 ≤ 15 % 才打開
});
