// 【樁檔】短跑 v2：合理性檢查（抓設定或偵測的錯誤，不評價跑者）。歸屬：P1（docs/sprint/SPEC_V2.md 第 8 節）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好。
//   sanityCheck(result) → [{ id, metric, step（步序；整段的檢查是 null）, text }]
//     result 是 analyzeSprintV2 已經遮蔽過的結果：隱藏的數字是 null，要跳過（不可以從 result.base 另外找，也不可以寫進文字）。
//     有 step 的項目，session-v2 會把 id 加進那一步的 flags。
//   SANITY_RANGES：{ 指標: [下限, 上限] }，單位和 est 相同（秒、公尺、m/s）。
export const SANITY_RANGES = {};
export function sanityCheck(result) { return []; }
