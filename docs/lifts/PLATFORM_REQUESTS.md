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

## 4. `js/app/shared/estimate-view.js`：± 不是 1 個標準差時的說明（運科數據，docs/SPORTS_SCIENCE_SPEC.md B.1）

`estEl` 的展開說明固定寫「± 是誤差傳遞算出來的 1 個標準差（約 x %）」。推估 1RM 的信心帶是 ±1.96σ（95 %），保留次數的百分比要相對於外推下數（RIR 常是 0），兩者現在都在 `js/app/lift-science-view.js` 裡用同樣的 `.est-` 類別自己排（`e1rmBandEl`、`rirEl`）。若平台願意，加一個選項就可以改用 `estEl`：

```diff
-    h('p', {}, `± 是誤差傳遞算出來的 1 個標準差（約 ${Math.round((e.rel || 0) * 100)} %）。`),
+    h('p', {}, o.errText ?? (Number.isFinite(e.rel) ? `± 是誤差傳遞算出來的 1 個標準差（約 ${Math.round(e.rel * 100)} %）。` : '± 是誤差傳遞算出來的 1 個標準差。')),
```

（`e.rel` 是 null 時現在會寫成「約 0 %」，這一行順便修掉。）不急：沒有這個改動，畫面也是對的。

## 5. `js/core/reps.js` 的合併規則（另外驗證，這一包沒有改）

第 1 輪審查（運科數據 D.1）找到：槓鈴停在頂端或底部時，每格位置抖動偶爾讓速度冒過 0.05 m/s，這一小段「核心」符合卡點的合併規則（間隔 ≤ 0.5 秒、下沉 ≤ 1.5 cm、速度沒有低於 −0.05 m/s），一下的起訖就被拉進停留。抖動約 2.3 mm 以上時約三分之一的下數平均速度錯 10 % 以上（`docs/TEST_REPORT.md` 第 2 節、`docs/lifts/TEST_REPORT.md` D.5）。建議另外驗證一個改法，例如「第二段核心要讓行程增加至少 X cm 才合併」：

```diff
-      if (gap <= (opts.mergeGapSec ?? 0.5) && dip <= (opts.mergeDipM ?? 0.015) && vmin > -vThr) { last.e = c.e; continue; }
+      const gain = y[c.e] - y[last.e];
+      if (gap <= (opts.mergeGapSec ?? 0.5) && dip <= (opts.mergeDipM ?? 0.015) && vmin > -vThr && gain >= (opts.mergeGainM ?? 0.02)) { last.e = c.e; continue; }
```

這會改到已上線的平均速度（和舊的負荷–速度紀錄比的時候），所以要跑既有的基準測試、合成影片與真實影片，並決定舊紀錄怎麼處理。這一包只加了偵測與提醒（`js/core/lift-science.js` 的 `holdSuspect`）。
