# 排球實拍測試資料（衍生資料，不含影像）

這個資料夾只有從一段實拍影片**算出來的偵測結果**與人工標註，沒有任何影片或影格。

| 檔案 | 內容 |
|---|---|
| `tekma_lite2.json.gz` | 每格的球候選點（`balls`：u, v, r, score, src）與每 0.1 s 的人框（`persons`：x, y, w, h, score, hist），偵測器 lite2；`analyzeVolleyball` 的 `raw` 格式 |
| `tekma_lite2_v2.json.gz` | 同上，上游已先去掉大部分靜止的假候選點（仍有一個緩慢漂移的點在 (1192, 336) 附近，核心的靜止點過濾要能處理） |
| `tekma_points.json` | 人工點的場地標點（近端 = A，影像左側 = +y） |
| `tekma_truth.json` | 目視標註（第 2 版，逐格看全畫面）的觸球時間（±0.25 s）、隊伍、類型與把握程度；開頭 1.5 s 是 B 隊發球，之後同一個回合到影片結束，球沒有落地；19.9–24.6 s 看不清楚，標為不計分。第 1 版只看球的特寫，發球與好幾個隊伍標錯，已作廢 |
| `tekma_r2.json.gz`、`tekma_r5.json.gz` | 同一場比賽、同一機位的另外兩個短片段（11 s、8.4 s，各從發球前 2–5 s 開始），格式同上；開發集 |
| `tekma_dev_truth.json` | 上面兩個片段的目視標註（第 2 版：發球時間是擊球的時刻，另記拋球時間；隊伍、接發球、回合結束）；場地標點同 `tekma_points.json` |

## 來源與授權

- 原始影片：“Tekma za 3. mesto 2016-17 OK Hoče 0-3 OK Triglav Kranj”，作者 **Žan Beravs**，
  Wikimedia Commons：<https://commons.wikimedia.org/wiki/File:Tekma_za_3._mesto_2016-17_OK_Ho%C4%8De_0-3_OK_Triglav_Kranj.webm>
- 授權：Creative Commons 姓名標示 3.0 未本地化版本（CC BY 3.0）<https://creativecommons.org/licenses/by/3.0/>
- 變更：擷取原片 345.5 s–377.5 s（`tekma_lite2*`），以及同一影片的另外兩個短片段（`tekma_r2`、`tekma_r5`），重新編碼後跑偵測器；這裡只保留偵測輸出（座標、半徑、分數、顏色直方圖）與標註，不含影像。
- 這些衍生資料同樣以 CC BY 3.0 釋出。

用途：`tests/unit/volleyball.test.mjs` 的實拍回歸測試與 `tests/vb_report.mjs` 的實拍表格（評分見 `tests/vb_real.mjs`）。
