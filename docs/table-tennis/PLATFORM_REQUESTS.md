# 桌球：對平台的請求

桌球工程師不能改共用檔案與別的運動的檔案（`docs/PLATFORM.md` 第 1、4 節），以下是需要平台工程師處理的事。每一項都已經在桌球自己的資料夾裡先做了替代，不影響現在的功能。

## 1. 網球的姿勢序列與找拍函式搬到 `js/sports/shared/`（規格第 0 節表格第 3 列、8.3）

現況：桌球不能 import `js/sports/tennis/*`，所以把需要的部分以網球為範本寫在 `js/sports/table-tennis/stroke/`：

| 桌球的檔案 | 範本 | 差異 |
|---|---|---|
| `stroke/vec.js` | `tennis/vec.js` | 逐字複製（只改檔頭註解） |
| `stroke/series.js` | `tennis/series.js` 的 `buildSeries`、`J`、`sides` | 預設每秒 60 格、平滑 3 格；多回傳 `srcFps`。單元測試 `table-tennis-stroke.test.mjs` 驗證「每秒 30 格、5 格平滑」時和網球的輸出逐位相同（範本沒有分岔） |
| `stroke/strokes.js` | `tennis/strokes.js` 的 `wristSpeed`、`findStrokes`、`swingLike`、`shoulderHeading`、`hipHeading` | 峰值視窗與最小間隔改成秒（`peakHalfSec`、`minGapSec`），`swingLike` 的門檻由參數傳入，最低速度 1.5 m/s；不含網球的拍型分類 |

請求（diff 概要）：

```diff
# js/sports/tennis/strokes.js（網球不傳參數時行為逐位相同）
-const PEAK_HALF = 10;
-const MIN_GAP = 32;
+const PEAK_HALF = 10;            // 格（每秒 30 格）
+const MIN_GAP = 32;
 ...
-function peaks(v, minSpeed) {
+function peaks(v, minSpeed, half = PEAK_HALF) {
-  for (let k = Math.max(0, i - PEAK_HALF); k <= Math.min(v.length - 1, i + PEAK_HALF); k++)
+  for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++)
 ...
 export function findStrokes(S, opts = {}) {
+  const half = opts.peakHalfSec != null ? Math.round(opts.peakHalfSec * S.fps) : PEAK_HALF;
+  const minGap = opts.minGapSec != null ? Math.round(opts.minGapSec * S.fps) : MIN_GAP;
 ...
-export function swingLike(S, c, hand) {
+export function swingLike(S, c, hand, { disp: dispMin = 0.3, turn: turnMin = 25 } = {}) {

# 新檔 js/sports/shared/pose-series.js
+export { buildSeries, J, sides } from '../tennis/series.js';
+export { wristSpeed, findStrokes, swingLike, shoulderHeading, hipHeading } from '../tennis/strokes.js';
+export { trunkLean, kneeAngles } from '../tennis/metrics.js';
+export * from '../tennis/vec.js';
```

平台處理後，桌球把 `stroke/vec.js`、`stroke/series.js`、`stroke/strokes.js` 改成從 `js/sports/shared/pose-series.js` 重新匯出（`series.js` 的每秒 60 格用 `opts.fps` 傳入），並刪掉複製的內容。

## 2. 羽球的主機位判斷（規格 7.4，可選步驟）

`makeViewRef`、`viewScore`（`js/app/badminton-auto-observe.js`）與 `mainViewSegments`（`js/sports/badminton/auto/index.js`）沒有重新匯出到 shared。規格說「沒有就不做 7.4」，桌球目前沒有做 7.4（而且功能 B 沒有上線，見 TEST_REPORT）。之後要做時請重新匯出：

```diff
# js/app/shared/audio-decode.js
 export { decodeSegmentAudio, monoSlice, hasSignal } from '../badminton-auto-observe.js';
+export { makeViewRef, viewScore } from '../badminton-auto-observe.js';
# js/sports/shared/onsets.js（或新檔 view-segments.js）
+export { mainViewSegments } from '../badminton/auto/index.js';
```

## 3. `tools/e2e_platform.cjs` 寫死「只有四個看得到的運動」（**已處理**：平台 b75d204 改成從登記表讀）

桌球的 manifest 改成 `beta` 之後，`e2e_platform.cjs` 每種尺寸有 4–6 項失敗：「選擇器只有看得到的四個運動」「按更換運動展開」「桌機一律展開」（都拿 `VISIBLE.length === 4` 比）以及「`?sport=table-tennis`：忽略」「規劃中的運動：沒有被載入」（這支測試拿 `table-tennis` 當「規劃中的運動」的例子）。把桌球暫時改回 `planned` 重跑，只剩 1 項和桌球無關的失敗（400 px 時按鈕高 43.99997 px，小數點捨入）。請把 `VISIBLE` 改成從登記表讀 `visibleSports()`，「規劃中的例子」改用另一個還沒上線的運動。桌球沒有改這支檔案。

## 4.（建議）`csvCell` 加公式字元保護

`js/sports/shared/csv.js` 重新匯出的 `csvCell` 不處理 `=`、`+`、`-`、`@` 開頭的儲存格。桌球在自己的 `export.js` 寫了 `csvSafe`（同網球 `session.js` 的做法）。若平台在 shared 提供一份，桌球改用它。

## 5. `tests/unit/platform-registry.test.mjs` 寫死 `table-tennis` 是 `planned`（**已處理**：平台 d5774e0 改成從登記表讀）

桌球可以完整使用（A 上線；B、C 依門檻不上線），所以 manifest 已改成 `status: 'beta'`。平台的登記表測試把 `table-tennis` 列在「規劃中」清單裡，因此 `npm test` 會多一個失敗（`登記表：既有四個運動看得到…`）。桌球不能改這支測試；請整合時套用：

```diff
-  const planned = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'table-tennis', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
+  const planned = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
+  assert.equal(getSport('table-tennis').status, 'beta');
+  assert.ok(vis.includes('table-tennis'));
-  assert.equal(SPORTS.length, 4 + planned.length);
+  assert.equal(SPORTS.length, 5 + planned.length);
```

若整合者決定先不上線，把 `js/sports/table-tennis/manifest.js` 的 `status` 改回 `'planned'` 即可（其他檔案不用動）。
