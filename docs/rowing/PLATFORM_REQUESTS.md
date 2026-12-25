# 划船機（與短跑起跑）：對平台的請求

目前沒有擋住這兩個運動的請求（`resolveSportId` 的測試已經改用 aerial 當規劃中的例子）。

可有可無（第一輪審查第 18 項，不是這個分支的檔案）：`js/sports/shared/csv.js` 轉接的 `badminton/export.js` 的 `csvCell` 沒有擋「公式注入」（儲存格以 `=`、`+`、`-`、`@` 開頭時 Excel 會當公式）。划船機與短跑起跑的 CSV 只有數字與固定字串，不受影響；其他運動若會把使用者打的字寫進 CSV，建議在 `csvCell` 前面加一個 `'`。
