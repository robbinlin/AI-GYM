# 排球（與羽球）：對平台的請求（運科規格 D.3）

這一輪的程式都放在排球、羽球自己的檔案裡；以下是需要平台工程師處理的共用部分。現在的功能不依賴這些修改。

## 1. 外部負荷的誤差模型搬到 `js/sports/shared/`

`js/sports/volleyball/load-core.js` 與 `js/sports/badminton/load-core.js` 逐字相同（只有檔頭第一行不同；`tests/unit/badminton-load.test.mjs` 檢查），因為運動之間不能互相 import。
內容是 `external-load.js` 之上的「± 怎麼來」：比例尺項、雜訊項（站著不動的模擬）、平滑項、取樣太稀時的雜訊估計（二次差分）、高速移動次數的 ±、加總。
請求：搬成 `js/sports/shared/load-error.js`，兩個運動改成重新匯出；匹克球（C 節）也會用到。

```diff
+// js/sports/shared/load-error.js
+export * from '…（load-core.js 的內容，原封不動）';
-// js/sports/volleyball/load-core.js、js/sports/badminton/load-core.js（整檔）
+export * from '../shared/load-error.js';
```

## 2. `external-load.js` 在取樣很稀時估不到雜訊

`externalLoad` 的 `noise` 用「原始位置減 smoothSec 移動平均」的殘差估；取樣間隔超過 smoothSec 的一半時（羽球的 `match.track` 約每 0.24 秒一筆），窗裡只有自己，殘差是 0，回報的雜訊是 0、`noisy` 永遠不會出現。
這一輪在 load-core.js 自己補了二次差分的估計（`noiseOf`）。請求：共用模組在窗裡少於 3 個樣本時回傳 `noise: null` 並加 `flags: 'sparse'`，避免別的運動誤用 0。

## 3. `match-overlay.js` 的面板欄名寫死「擊球」「最後一拍」

排球的面板顯示的是觸球（發球、接發、舉球…），欄名「擊球」「最後一拍」不太對。請求：`data.panelLabels = { shots, last }`（沒給時照舊）。

```diff
-      h('thead', {}, h('tr', {}, ...['球員', '擊球', ...extraCols, '最後一拍'].map(x => h('th', {}, x)))),
+      h('thead', {}, h('tr', {}, ...['球員', data.panelLabels?.shots || '擊球', ...extraCols, data.panelLabels?.last || '最後一拍'].map(x => h('th', {}, x)))),
```

## 4. `drawNotice` 在畫布很小時圓角半徑變負數

畫布還沒排版或畫面藏起來（寬度幾個像素）時 `w = Math.min(view.w - 8, …)` 會是負的，`roundRect` 的 `arcTo` 丟例外（羽球與桌球的 e2e 都抓到；`drawHeader` 的 `box.w` 也一樣）。這一輪三個運動都先在畫面寬度 < 80 px 時不畫。請求：

```diff
-  const text = short(data.notice, 30), w = Math.min(view.w - 8, g.measureText(text).width + s), hh = s * 1.3;
+  const text = short(data.notice, 30), w = Math.max(0, Math.min(view.w - 8, g.measureText(text).width + s)), hh = s * 1.3;
+  if (w < 2 * s) { g.restore(); return null; }
```
（`roundRect` 本身也可以把 `rr` 夾到 ≥ 0。）
