# 重量訓練（lift）對平台的請求

都已經在 `js/app/lift-main.js` 裡繞過，不急；整合者有空時可以考慮。

## 1. `index.html` 的「動作」選單改成空的，由模組產生

現在 `lift-main.js` 在建立時把 `#settings [name="exercise"]` 的 `<option>` 清掉、依 `menuOptions()` 重建。`index.html` 裡寫死的文字（「臥推（只有速度）」等）已經過時，只在 JS 執行前的一瞬間看得到。建議的 diff：

```diff
-          <select name="exercise">
-            <option value="squat">背蹲舉（速度＋姿勢診斷）</option>
-            <option value="bench">臥推（只有速度）</option>
-            <option value="deadlift">硬舉（只有速度）</option>
-            <option value="other">其他槓鈴動作（只有速度）</option>
-            <option value="cmj">垂直跳（跳躍高度，不用槓鈴）</option>
-          </select>
+          <select name="exercise">
+            <option value="squat">背蹲舉（速度＋姿勢診斷）</option>
+          </select>
```

## 2. R7 預留的 `<div id="lift-extra">`

規格（docs/lifts/SPEC.md 2.2）說 R7 會在 `#view-result` 裡預留 `<div id="lift-extra">`，實際沒有。現在由 `lift-main.js` 插在 `#card-player` 後面。建議在 `index.html` 的 sport:lift 區塊裡、`#card-player` 之後加：

```diff
     </div>
+    <div id="lift-extra" class="lift-extra"></div>

     <div class="card" id="card-diag">
```

## 3. `preload` 的運動也套用 manifest 的 `css`

`shell.js` 的 `start()` 直接 `createSport()`，沒有經過 `ensureCss`，所以 `lift` manifest 的 `css: 'css/lift.css'` 不會被載入。現在由 `lift-main.js` 自己插入 `<link data-sport-css="lift">`。建議在 `start()` 的迴圈裡先 `ensureCss(m)`（不必等它載完）。
