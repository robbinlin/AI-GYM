// 體能檢測的運科數據閘門表（docs/SPORTS_SCIENCE_SPEC.md 0.3、B.7；比照 gates.js）。
// 鍵是指標代碼，值是 'measure' | 'estimate' | 'hidden'。介面只認這張表。伏地挺身是「只給數字」（gates.js），所以這裡沒有任何判讀。
// 把一項從 'hidden' 改成 'estimate' 要是一次獨立的提交，提交訊息指向 docs/fitness/TEST_REPORT.md 裡對應的證據。
export const SCIENCE_GATES = {
  pushup: {
    cadence: 'measure',    // 節奏（下／分），跟著嘗試次數的信心
    cadence15: 'measure',  // 每 15 秒一段的節奏
    repDur: 'measure',     // 每一下的下降、推起時間
    fatigue: 'estimate',   // 疲勞指數與後半段÷前半段節奏：≥ 8 下才顯示
    pause: 'measure',      // 最長停頓
    rom: 'estimate',       // 手肘角度範圍：側面拍才給
    work: 'hidden',        // 機械功：打開條件見 docs/fitness/TEST_REPORT.md 第 D.5 節
  },
};
