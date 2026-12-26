// 高爾夫的閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、A.7、B.3）：鍵是指標或呈現的代碼，值是 'measure' | 'estimate' | 'hidden'。
// 介面只認這張表（js/sports/shared/estimate.js 的 gateOf：表裡沒有的鍵一律 hidden）。高爾夫是「只給數字」：
// 參考骨架（青色）與總評一句話寫好了，但要等高爾夫升到「完整上線」（實拍 ≥ 20 桿、暫定範圍經教練確認）才打開。
// 把一項從 hidden 改成 estimate 是一次獨立的提交，提交訊息要指向 docs/swing-sports/TEST_REPORT.md 裡對應的證據。
export const GOLF_GATES = Object.freeze({
  seqOrder: 'estimate',      // 動力鏈順序（上桿頂點 → 擊球）：每秒 ≥ 120 格才列；其餘「幀率不足」
  seqGap: 'estimate',        // 相鄰段峰值間隔（ms）
  handSpeed: 'estimate',     // 引導手（右手球員的左手）的峰值速度，不是桿頭速度：每秒 ≥ 60 格、填了身高
  headCm: 'estimate',        // 頭部位移的約略公分數（倍身高 × 身高）
  segPeakOmega: 'hidden',    // 骨盆、軀幹峰值角速度：要有動作捕捉或慣性感測器對照 ≥ 10 次、誤差中位數 ≤ 15 % 才打開
  xStretch: 'hidden',        // 下桿初期肩髖分離再增加量：量值常只有幾度，小於量測雜訊
  refSkeleton: 'hidden',     // 參考骨架（依暫定範圍修改過的自己的動作）：要高爾夫完整上線才打開
  verdict: 'hidden',         // 總評一句話：同上
});
