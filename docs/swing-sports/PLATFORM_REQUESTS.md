# 對平台的請求（揮擊類：高爾夫、籃球投籃、棒壘球）

照 `docs/PLATFORM.md` 第 5.2 節與共用規則：共用檔案只用不改，需要改的寫在這裡，由平台工程師處理。下面每一項都附上需要的改法；這個分支沒有改任何共用檔案。

## 1. 平台的測試把「規劃中的運動」寫死（**已處理**）

平台分支已經改成從登記表讀（`tests/unit/platform-registry.test.mjs`、`tools/e2e_platform.cjs`），併進 `feature/swing` 之後高爾夫的 manifest 改成 `beta`。籃球投籃還是 `planned`，它的入口 `basketball-main.js` 在 planned 時照樁檔回應（平台的樁檔測試要求）；高爾夫入口的這一段已經刪掉。

## 2. `runPosePass` 的 `onProgress` 在 `start`／`end` 的細掃時

細掃（只跑一次動作前後幾秒）時進度條是照每一段各自 0→1 算的；`js/app/swing-analyze.js` 已經自己把各段換算成總進度，不需要平台改。只記錄在這裡，不是請求。

## 3. 把 `js/sports/swing/vec.js` 的向量工具收進 `js/sports/shared/`（規格 4.1 的要求）

`js/sports/swing/vec.js` 是照 `js/sports/tennis/vec.js` 另寫的一份（加上 2D 的小工具與關節編號 `J`、`sides(hand)`）。之後如果平台把它收進 `js/sports/shared/vec.js`（`export … from`），三個揮擊運動改從那裡 import 即可，行為不變。不急。

## 4. 運科共用模組的兩個小顯示問題（D.2 第一輪審查 nit 12；不急）

兩個都是共用檔案，這個分支沒有改。

1. `js/app/shared/kinseq-bar.js`：負的間隔用 ASCII 減號（「骨盆→軀幹 -19 ms」），其他地方都用「−」。
   ```diff
   -import { SEG_NAME } from '../../sports/shared/kinseq.js';
   +import { SEG_NAME } from '../../sports/shared/kinseq.js';
   +import { fmtNum } from '../../sports/shared/estimate.js';
   …
   -  const gaps = (r.gaps || []).map(g => `${names[g.a]}→${names[g.b]} ${g.resolvable ? `${Math.round(g.ms)} ms` : '分不出先後'}`).join('；');
   +  const gaps = (r.gaps || []).map(g => `${names[g.a]}→${names[g.b]} ${g.resolvable ? `${fmtNum(g.ms, 0)} ms` : '分不出先後'}`).join('；');
   ```
2. `js/sports/shared/estimate.js` 的 `est`：誤差 30.4 % 時寫「誤差約 ±30 %，超過 30 %」。四捨五入剛好等於上限時多給一位小數：
   ```diff
   -  else if (level === 'estimate' && rel > maxRel) { show = false; reason = `這支影片估不準：誤差約 ±${Math.round(rel * 100)} %，超過 ${Math.round(maxRel * 100)} %`; }
   +  else if (level === 'estimate' && rel > maxRel) { const pct = Math.round(rel * 100) <= Math.round(maxRel * 100) ? (rel * 100).toFixed(1) : Math.round(rel * 100); show = false; reason = `這支影片估不準：誤差約 ±${pct} %，超過 ${Math.round(maxRel * 100)} %`; }
   ```
