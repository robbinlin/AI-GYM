# 排球實拍測試資料（衍生資料，不含影像）

這個資料夾只有從一段實拍影片**算出來的偵測結果**與人工標註，沒有任何影片或影格。

| 檔案 | 內容 |
|---|---|
| `tekma_lite2.json.gz` | 每格的球候選點（`balls`：u, v, r, score, src）與每 0.1 s 的人框（`persons`：x, y, w, h, score, hist），偵測器 lite2；`analyzeVolleyball` 的 `raw` 格式 |
| `tekma_lite2_v2.json.gz` | 同上，上游已先去掉大部分靜止的假候選點（仍有一個緩慢漂移的點在 (1192, 336) 附近，核心的靜止點過濾要能處理） |
| `tekma_points.json` | 人工點的場地標點（近端 = A，影像左側 = +y） |
| `tekma_truth.json` | 目視標註的觸球時間（±0.2 s）、隊伍與把握程度；整段是一個進行中的回合，沒有發球、球沒有落地 |

## 來源與授權

- 原始影片：“Tekma za 3. mesto 2016-17 OK Hoče 0-3 OK Triglav Kranj”，作者 **Žan Beravs**，
  Wikimedia Commons：<https://commons.wikimedia.org/wiki/File:Tekma_za_3._mesto_2016-17_OK_Ho%C4%8De_0-3_OK_Triglav_Kranj.webm>
- 授權：Creative Commons 姓名標示 3.0 未本地化版本（CC BY 3.0）<https://creativecommons.org/licenses/by/3.0/>
- 變更：擷取原片 345.5 s–377.5 s，重新編碼後跑偵測器；這裡只保留偵測輸出（座標、半徑、分數、顏色直方圖）與標註，不含影像。
- 這些衍生資料同樣以 CC BY 3.0 釋出。

用途：`tests/unit/volleyball.test.mjs` 的實拍回歸測試與 `tests/vb_report.mjs` 的實拍表格（評分見 `tests/vb_real.mjs`）。
