# 沙灘排球：對平台的請求

## 目前沒有需要平台改的地方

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
