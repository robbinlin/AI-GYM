// 重量訓練與垂直跳的運科估計值閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.1、B.2；比照 js/sports/fitness/gates.js）。
// 鍵是指標代碼，值是 'measure' | 'estimate' | 'hidden'。介面只認這張表（經 js/sports/shared/estimate.js 的 gated）。
// 把一項從 'hidden' 改成 'estimate' 要是一次獨立的提交，提交訊息指向 docs/lifts/TEST_REPORT.md 裡對應的證據。
// 表裡的等級是「最寬」的等級；程式另外依條件降級（例如 pPeak 在每秒 60 格以下、rir 的四個條件缺一，一律不顯示）。
export const LIFT_GATES = {
  pMean: 'estimate',      // 槓鈴平均功率（向心期）
  // 槓鈴峰值功率：隱藏（審查第 1 輪）。加速度峰值短於約 0.25 秒時低估 10–30 %，± 涵蓋不到；平滑的剖面才準。
  // 打開條件：同時有線性位置感測器的實拍 ≥ 30 下，誤差中位數 ≤ 10 % 且 ± 涵蓋 ≥ 68 %（docs/lifts/TEST_REPORT.md D.5）。程式與測試保留；每秒不到 60 格本來就不給。
  pPeak: 'hidden',
  pSys: 'estimate',       // 系統平均功率（只有深蹲；含體重，係數暫定）
  e1rm: 'estimate',       // 推估 1RM 與信心帶：只有兩個重量時只給點估計
  vl: 'measure',          // 速度流失（已上線）
  vlMarks: 'measure',     // 到第幾下超過 10／20／30 %
  rir: 'estimate',        // 保留次數：四個條件缺一就不顯示
  tut: 'measure',         // 離心、底部停頓、向心時間與整組受力時間
  lvQuality: 'measure',   // 負荷–速度直線的品質（點數、R²、跨距）
};

export const JUMP_GATES = {
  vTo: 'measure',         // 起跳速度（由滯空時間恆等換算）
  ppSayers: 'estimate',   // 峰值功率（Sayers 公式）
  ppHarman: 'hidden',     // Harman 公式：只在 Sayers 的「公式」展開處列出供比較，不單獨顯示
  impulse: 'estimate',    // 淨衝量（由起跳速度換算）
  fMean: 'estimate',      // 推蹬期平均力（Samozino）
  pMeanJump: 'estimate',  // 推蹬期平均功率（Samozino）
  rsiMod: 'measure',      // 已上線
  rsi: 'measure',         // 每秒 60 格以上是量測；以下程式降成估計 ±
  eccCon: 'estimate',     // 離心：向心時間比、下蹲速度峰值
};

// 每個動作的差別也查表（不在程式裡寫 exercise === …；tests/unit/lifts-registry.test.mjs 檢查）：
/** 系統功率（槓鈴＋0.9 × 體重）只有深蹲提供：身體大部分的質量和槓鈴一起移動。硬舉不提供（規格 B.1）。 */
export const SYSTEM_POWER = { squat: true };
/** 兩次對照裡可以用網球五種結論的項目（有暫定門檻的動作）；其他動作一律用中性的結論。 */
export const COMPARE_GOALS = { squat: true };
/** 推估 1RM 的附註（規格 B.1：Banyard et al. 2017 指出負荷–速度直線可能高估深蹲 1RM）。 */
export const E1RM_NOTE = { squat: '用負荷–速度直線推估深蹲 1RM 可能偏高（Banyard et al. 2017）。' };
