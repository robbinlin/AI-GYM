# 羽球：對平台的請求（運科規格 D.3）

和排球共用一份：`docs/volleyball/PLATFORM_REQUESTS.md`（外部負荷的誤差模型搬到 shared、取樣太稀時的雜訊估計、面板欄名、`drawNotice` 的負半徑）。

羽球自己另外一項：

## `match.track` 的取樣率

`auto/shots.js` 的 `buildTrack` 每秒最多 5 筆；觀測每 0.08 秒一格，所以實際約每 0.24 秒一筆。外部負荷的 0.4 秒低通在這種取樣下沒有作用（規格 B.5 的 σ = 0.15／0.30 m 門檻做不到，見 `docs/badminton/TEST_REPORT.md`）。
這一輪 `auto/` 只能加檔、不能改既有檔，所以沒有動。之後若要加高（例如每 0.08 秒一筆），要重跑 `tools/e2e_badminton_auto.cjs` 與模擬評估，並確認存檔大小。

## 回合面板與運科數據（`docs/badminton/SCIENCE_SPEC.md` D.0；這一輪沒有改任何共用檔）

1. **高速移動改一次低通**（規格 D.0 第 1 項、B.2 `hsr` 的條件 2）：`js/sports/shared/external-load.js` 的速度目前是「平滑後的位置再做一次 smoothSec 的窗差」，兩次低通會削峰。建議加一個選項 `speedMode: 'single'`：速度直接用平滑後位置的相鄰差分（窗 smoothSec），預設維持原狀（排球、羽球既有數字不變）。羽球 `hsr` 繼續隱藏，不擋這一輪。
2. **距離的誤差模型少了靜止門檻那一項**：`load-core.js`（羽球、排球兩份逐字相同、不能改）的 ± 沒有涵蓋「0.3 m/s 以下的慢速移動被去掉」的那一部分。模擬真值（12.5 筆／秒、σ = 0.05 m）的每回合距離偏低約 7 %，±2σ 只涵蓋 65 %（規格要 90 %）。建議在共用模組加一項「門檻項」：門檻改成 0.15 m/s 再算一次，兩者的差當成 1 個標準差併進去。改了以後要重跑排球、羽球的外部負荷測試（數字會變寬、不會變）。
3. **羽球的樣式檔**：羽球 `manifest.js` 的 `css` 是 `null`、樣式在 `css/app.css`。這一輪新畫面（回合面板、細看卡片、分析頁的運科區塊）只用行內樣式＋設計變數。若要整理，請平台把 `.bm-` 的規則搬到 `css/badminton.css` 並設定 manifest（前綴照 `check_sport_css.mjs` 的規則）。
4. `tools/badminton_shuttle_eval/`（S3）與 `vendor/` 的事由另一個工作包處理；這裡沒有動。
