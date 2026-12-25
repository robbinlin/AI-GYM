# 體能檢測對平台的請求

運動工程師不改共用檔案；下面是需要平台工程師（或整合者）處理的事，附上確切的修改。

## 1. `tools/e2e_platform.cjs`：看得到的運動與規劃中的運動不要寫死（已由平台套用）

**現象**：體能檢測的 manifest 改成 `status: 'beta'` 之後，`node tools/e2e_platform.cjs` 有 10 項失敗（400×860 與 1280×900 各 5 項），全部來自寫死的清單：

- `VISIBLE = ['lift', 'tennis', 'badminton', 'volleyball']`（「選擇器只有看得到的四個運動」「桌機一律展開」）
- `planned` 陣列裡有 `'fitness'`（「規劃中的運動沒有被載入」：體能檢測現在看得到，選擇器裡當然有它的按鈕）
- 鍵盤測試假設 `lift` 的下一顆是 `tennis`（現在是 `fitness`，同一群組 `strength`、排序 20）

每個運動工程師把自己的運動改成 `beta` 都會碰到同樣的問題。

**建議的修改**（從登記表讀，不寫死）：

```diff
--- a/tools/e2e_platform.cjs
+++ b/tools/e2e_platform.cjs
@@
-const VISIBLE = ['lift', 'tennis', 'badminton', 'volleyball'];
+let VISIBLE = null, PLANNED = null;   // 從登記表讀（run() 開始前填好）
+async function loadRegistry() {
+  const reg = await import(require('path').join(__dirname, '../js/app/platform/registry.js'));
+  VISIBLE = reg.visibleSports().map(m => m.id);
+  PLANNED = reg.SPORTS.filter(m => m.status === 'planned').map(m => m.id);
+}
@@
-  const planned = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'table-tennis', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
+  const planned = PLANNED;
@@
-    check(`${tag} 鍵盤：Tab 依序到下一個運動、Enter 選擇`, focused === 'tennis' && (await R(() => window.__motionlab.state.sport)) === 'tennis', String(focused));
+    const next = VISIBLE[VISIBLE.indexOf('lift') + 1];
+    check(`${tag} 鍵盤：Tab 依序到下一個運動、Enter 選擇`, focused === next && (await R(() => window.__motionlab.state.sport)) === next, String(focused));
@@
-(async () => {
+(async () => {
+  await loadRegistry();
```

（`registry.js` 只 import manifest，manifest 只有資料，Node 可以直接載入；`tests/unit/platform-registry.test.mjs` 已經這樣做。）

群組順序的檢查（`p.groups.join() === 'strength,racket,team'`）目前不受影響，因為體能檢測也在 `strength`。

## 1b. `tests/unit/platform-registry.test.mjs`：同樣寫死了規劃中的清單（已由平台套用；manifest 已是 beta）

體能檢測已經可以端到端使用，但 manifest 一改成 `status: 'beta'`，`npm test` 就有 1 項失敗（第 28 行的測試斷言 `fitness` 是 `planned`）。共通規則要求 `npm test` 0 失敗，所以工作樹裡的 manifest 暫時維持 `planned`；e2e 是在暫存資料夾的複本（manifest 改成 `beta`）上跑的。

```diff
--- a/tests/unit/platform-registry.test.mjs
+++ b/tests/unit/platform-registry.test.mjs
@@ test('登記表：既有四個運動看得到、id 不改；規劃中的運動都登記了但看不到', () => {
-  const planned = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'table-tennis', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
-  for (const id of planned) { const m = getSport(id); assert.ok(m, id); assert.equal(m.status, 'planned', id); assert.ok(!vis.includes(id), id); assert.equal(isVisible(m), false); }
-  assert.equal(SPORTS.length, 4 + planned.length);
+  const others = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'table-tennis', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
+  for (const id of others) { const m = getSport(id); assert.ok(m, id); assert.equal(isVisible(m), m.status !== 'planned', id); assert.equal(vis.includes(id), m.status !== 'planned', id); }
+  assert.equal(SPORTS.length, 4 + others.length);
```

套用 1 與 1b 之後，把 `js/sports/fitness/manifest.js` 的 `status: 'planned'` 改成 `status: 'beta'`（一行）。

## 2. （建議，不急）`js/core/camera.js` 的 `summarizeCamera` 對離群值太敏感

`rangePx` 用最大減最小。人走過背景區塊時會有幾格離群值：CDC 起身行走示範影片的 5–95 百分位位移只差 1 像素，最大最小卻差 13 像素，於是被判成「鏡頭在動」。體能檢測在自己的 `js/sports/fitness/common.js`（`robustCamera`）改用 5–95 百分位範圍，沒有動共用檔。若其他運動也有同樣的問題，可以考慮在 `summarizeCamera` 多回傳一個百分位範圍。

## 3. （資訊）MediaPipe 從背後拍時，臉的關節點可見度仍接近 1

用「臉的可見度」判斷背面拍不可行（公開影片實測，見 `docs/fitness/TEST_REPORT.md`）。體能檢測改用「鼻子的 z 比兩肩遠」。其他需要分辨正面／背面的運動可以參考。

## 4. （建議）共用的 `csvCell` 沒有擋試算表公式

`js/sports/badminton/export.js` 的 `csvCell`（平台共用）沒有處理以 `=`、`+`、`-`、`@` 開頭的儲存格；用 Excel 打開時這些儲存格會被當成公式。體能檢測目前的儲存格不會以使用者輸入的文字開頭（數字、固定的字、設定欄以 `slow=` 開頭），所以現在沒有可利用的路徑；但只要將來有一欄是使用者打的字（例如備註），就需要在共用的 `csvCell` 前面加一個 `'`。（第一輪審查小問題 19。）
