# 排球實拍測試資料（衍生資料，不含影像）

這個資料夾只有從一段實拍影片**算出來的偵測結果**與人工標註，沒有任何影片或影格。

| 檔案 | 內容 |
|---|---|
| `tekma_lite2.json.gz` | 每格的球候選點（`balls`：u, v, r, score, src）與每 0.1 s 的人框（`persons`：x, y, w, h, score, hist），偵測器 lite2；`analyzeVolleyball` 的 `raw` 格式 |
| `tekma_lite2_v2.json.gz` | 同上，上游已先去掉大部分靜止的假候選點（仍有一個緩慢漂移的點在 (1192, 336) 附近，核心的靜止點過濾要能處理） |
| `tekma_points.json` | 人工點的場地標點（近端 = A，影像左側 = +y） |
| `tekma_truth.json` | 目視標註（第 2 版，逐格看全畫面）的觸球時間（±0.25 s）、隊伍、類型與把握程度；開頭 1.5 s 是 B 隊發球，之後同一個回合到影片結束，球沒有落地；19.9–24.6 s 看不清楚，標為不計分。第 1 版只看球的特寫，發球與好幾個隊伍標錯，已作廢 |
| `tekma_r2.json.gz`、`tekma_r3.json.gz`、`tekma_r4.json.gz`、`tekma_r5.json.gz` | 同一場比賽、同一機位的另外四個短片段（各從發球前 2–5 s 開始），格式同上，偵測用較早版本的觀測程式 |
| `tekma_r2_v2.json.gz`、`tekma_r3_v2.json.gz`、`tekma_r4_v2.json.gz`、`tekma_r5_v2.json.gz` | 同樣四個片段，用最終版的觀測程式重新偵測（和 `tekma_lite2_v2` 同一版） |
| `tekma_dev_truth.json` | 上面四個片段的目視標註（第 2 版：發球時間是擊球的時刻，另記拋球時間；隊伍、接發球、回合結束）；場地標點同 `tekma_points.json` |

## 來源與授權

- 原始影片：“Tekma za 3. mesto 2016-17 OK Hoče 0-3 OK Triglav Kranj”，作者 **Žan Beravs**，
  Wikimedia Commons：<https://commons.wikimedia.org/wiki/File:Tekma_za_3._mesto_2016-17_OK_Ho%C4%8De_0-3_OK_Triglav_Kranj.webm>
- 授權：Creative Commons 姓名標示 3.0 未本地化版本（CC BY 3.0）<https://creativecommons.org/licenses/by/3.0/>
- 變更：擷取原片 345.5 s–377.5 s（`tekma_lite2*`），以及同一影片的另外四個短片段（`tekma_r2`–`tekma_r5`），重新編碼後跑偵測器；這裡只保留偵測輸出（座標、半徑、分數、顏色直方圖）與標註，不含影像。
- 這些衍生資料同樣以 CC BY 3.0 釋出。

用途：`tests/unit/volleyball.test.mjs` 的實拍回歸測試與 `tests/vb_report.mjs` 的實拍表格（評分見 `tests/vb_real.mjs`）。

## 這些資料能證明什麼、不能證明什麼

- 全部來自**同一場比賽、同一個機位**（端線後方、約 2.7 m 高）。換場地、換機位、換球衣顏色的表現沒有資料。
- 標註是一個人**目視**逐格看的，時間只準到 ±0.25 s，有幾段看不清楚（長片段的 19.9–24.6 s 不計分；`tekma_r3` 的觸球清單不完整）。
- 四個短片段在調整演算法時反覆看過，**不是盲測**：它們的分數只能說明「沒有退步」，不能當成對新影片的預期表現。
- 第 1 版標註（只看球的特寫）把發球和好幾個隊伍標錯，依它算出的數字全部作廢。
- **單一份偵測結果的分數偏樂觀。** 分析結果對偵測的小差異很敏感：把長回合的球候選點隨機拿掉 3%、位置加 0.3 px 雜訊重跑 20 次，
  找到的觸球從「23 次裡 18–19 次」變成平均約 17 次（13–21 次），類型正確從 12–15 次掉到平均約 9 次。瀏覽器每次實跑的偵測結果本來就有這種程度的差異。
  重現：`node tests/vb_robust.mjs`。
