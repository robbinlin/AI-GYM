# 對平台的請求（揮擊類：高爾夫、籃球投籃、棒壘球）

照 `docs/PLATFORM.md` 第 5.2 節與共用規則：共用檔案只用不改，需要改的寫在這裡，由平台工程師處理。下面每一項都附上需要的改法；這個分支沒有改任何共用檔案。

## 1. 平台的測試把「規劃中的運動」寫死：運動改成 beta 時 `npm test` 與 `e2e_platform` 都會失敗

### 1a. `tests/unit/platform-registry.test.mjs` 第 31–33 行

`const planned = [..., 'basketball', 'golf', ...]` 之後 `assert.equal(m.status, 'planned', id)`。高爾夫已經通過出貨門檻（只給數字），但 manifest 一改成 `beta`，這一條就失敗，所以這個分支的 manifest 暫時維持 `planned`（e2e 用攔截把它改成 beta 測試）。

**請求的改法**：只檢查「登記了、而且 planned 的看不到」，不要求清單裡的每一個都還是 planned。

```diff
-  for (const id of planned) { const m = getSport(id); assert.ok(m, id); assert.equal(m.status, 'planned', id); assert.ok(!vis.includes(id), id); assert.equal(isVisible(m), false); }
+  for (const id of planned) { const m = getSport(id); assert.ok(m, id); assert.ok(['planned', 'beta', 'ready'].includes(m.status), id); assert.equal(vis.includes(id), m.status !== 'planned', id); assert.equal(isVisible(m), m.status !== 'planned'); }
```

合併後，把 `js/sports/golf/manifest.js` 的 `status: 'planned'` 改成 `status: 'beta'` 即可上線（只有這一行）。

### 1b. `tests/unit/platform-registry.test.mjs` 第 115–123 行（樁檔測試）

每個 `planned` 的運動，入口檔裡都要有 `homeError('〈名稱〉還在開發中。')`。高爾夫與籃球的入口已經是完整的程式，所以 `golf-main.js`、`basketball-main.js` 開頭多一段：manifest 還是 `planned` 時照樁檔的行為回應（平台本來就不會載入 planned 的運動，所以使用者看不到這段）。1a 改好、manifest 改成 `beta` 之後，這段可以刪掉，也可以留著。

### 1c. `tools/e2e_platform.cjs` 把「看得到的運動」寫死成四個

**現象**：第 12 行 `const VISIBLE = ['lift', 'tennis', 'badminton', 'volleyball'];`、第 110 行的 `planned` 清單也寫死。任何運動把 manifest 改成 `beta`，第 55、56、71、77、112 行的檢查就會失敗（選擇器多了一顆按鈕、「規劃中的運動被載入」）。這不是那個運動壞掉，是測試的假設過時了。每一位運動工程師都會碰到。

**請求的改法**（從登記表讀，不寫死）：

```diff
-const VISIBLE = ['lift', 'tennis', 'badminton', 'volleyball'];
+// 看得到的運動與規劃中的運動都從登記表讀（運動工程師把 manifest 改成 beta 時不必改這支測試）
+let VISIBLE = null, PLANNED = null;
+async function loadRegistry(page) {
+  const r = await page.evaluate(async () => { const m = await import('./js/app/platform/registry.js'); return { visible: m.visibleSports().map(s => s.id), planned: m.SPORTS.filter(s => s.status === 'planned').map(s => s.id) }; });
+  VISIBLE = r.visible; PLANNED = r.planned;
+}
```

並在 `run()` 第一次 `page.goto` 之後呼叫 `await loadRegistry(page)`；第 110 行的 `const planned = [...]` 改成 `const planned = PLANNED;`。

## 2. `runPosePass` 的 `onProgress` 在 `start`／`end` 的細掃時

細掃（只跑一次動作前後幾秒）時進度條是照每一段各自 0→1 算的；`js/app/swing-analyze.js` 已經自己把各段換算成總進度，不需要平台改。只記錄在這裡，不是請求。

## 3. 把 `js/sports/swing/vec.js` 的向量工具收進 `js/sports/shared/`（規格 4.1 的要求）

`js/sports/swing/vec.js` 是照 `js/sports/tennis/vec.js` 另寫的一份（加上 2D 的小工具與關節編號 `J`、`sides(hand)`）。之後如果平台把它收進 `js/sports/shared/vec.js`（`export … from`），三個揮擊運動改從那裡 import 即可，行為不變。不急。
