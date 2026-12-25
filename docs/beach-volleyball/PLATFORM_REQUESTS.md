# 沙灘排球：對平台的請求

## 請求 1：共用 CSV 加公式注入防護（第 1 輪審查 B5）

`js/sports/shared/csv.js` 重新匯出的 `csvCell`（實作在 `badminton/export.js`）只處理引號與換行。使用者打的文字若以 `=`、`+`、`-`、`@`、Tab、CR 開頭，Excel／Numbers 打開時會當成公式。沙灘排球先在自己的 `export.js` 用 `safeText()` 處理名稱與備註（前面加 `'`），測試釘住（`tests/unit/beach-volleyball-stats.test.mjs` 的「CSV：公式注入防護」）。建議平台在共用層提供同樣的函式，讓每個運動都用：

```diff
 // js/sports/badminton/export.js（或搬到 js/sports/shared/csv.js 自己實作）
+/** 使用者輸入的文字：以 = + - @ Tab CR 開頭時前面加 '，試算表就當成文字。 */
+export function csvText(v) {
+  const s = v == null ? '' : String(v);
+  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
+}
```

```diff
 // js/sports/shared/csv.js
-export { csvCell, toCsv, BOM } from '../badminton/export.js';
+export { csvCell, csvText, toCsv, BOM } from '../badminton/export.js';
```

只改加一個匯出，既有的輸出不變。平台提供之後，沙灘排球改用 `csvText`、刪掉自己的 `safeText`。羽球自己的匯出要不要用，由羽球決定。

## 其他：已經由平台提供的

功能 A 用到的共用能力平台都已經提供，直接 import，沒有複製別的運動的程式：

| 用途 | 共用模組 |
|---|---|
| CSV（BOM、跳脫） | `js/sports/shared/csv.js`（`toCsv`） |
| 固定種子的亂數（示範資料、性質測試） | `js/sports/shared/rng.js`（`rng`） |
| 比率（分子分母、樣本少） | `js/sports/shared/ratio.js`（`ratio`） |
| DOM | `js/app/shared/dom.js`（`h`） |
| 存檔 | `js/app/shared/share.js`（`saveFile`） |

## 之後才會提的請求（M0 通過才提）

規格 0 節表格的第 2、3 列（排球核心與應用層接受可選的 `court` 設定、從 shared 匯出）只在功能 B 要做時才需要。M0 沒過（`TEST_REPORT.md` 第 2 節），所以**現在不提**。要提的時候，條件是「不傳 `court` 時排球的輸出逐字不變」（排球既有的單元測試、`tests/vb_report.mjs`、`tests/vb_robust.mjs`）。
