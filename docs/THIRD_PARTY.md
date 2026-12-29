# 網站隨附的第三方元件

網站在瀏覽器裡執行以下第三方程式與模型，全部放在 `vendor/` 底下、由自己的網站提供，不在執行時連到外部。
大型檔案不在版本庫裡，由 `tools/fetch_vendor.sh` 從下表的來源下載，`tools/build_dist.sh` 複製進發布的網站。
只使用寬鬆授權（Apache-2.0、MIT、BSD 類）的元件。

| 元件 | 版本 | 授權 | 版權 | 來源 | 用途 | 網站裡的檔案 |
|---|---|---|---|---|---|---|
| MediaPipe Tasks Vision | 0.10.21 | Apache-2.0 | Copyright The MediaPipe Authors | https://www.npmjs.com/package/@mediapipe/tasks-vision（下載自 https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/） | 姿勢偵測、排球的球員偵測 | `vendor/mediapipe/vision_bundle.mjs`、`vendor/mediapipe/wasm/*` |
| MediaPipe Pose Landmarker 模型（lite／full／heavy，float16） | 下載當時的 latest | Apache-2.0 | Copyright Google LLC | https://storage.googleapis.com/mediapipe-models/pose_landmarker/ | 人體姿勢 | `vendor/models/pose_landmarker_{lite,full,heavy}.task` |
| MediaPipe 物件偵測模型 EfficientDet-Lite0、EfficientDet-Lite2（float16，COCO 類別，只用「person」） | 下載當時的 latest | Apache-2.0 | Copyright Google LLC | https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite 、 https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/latest/efficientdet_lite2.tflite （模型說明：https://ai.google.dev/edge/mediapipe/solutions/vision/object_detector ；授權標示見同一模型的官方鏡像 https://huggingface.co/litert-community/MediaPipe-ObjectDetector-EfficientDet-Lite2 與 -Lite0） | 排球的球員偵測 | `vendor/models/efficientdet_lite{0,2}.tflite` |
| ONNX Runtime Web（只用 wasm 版本） | 1.31.1 | MIT | Copyright (c) Microsoft Corporation | https://www.npmjs.com/package/onnxruntime-web（下載自 https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/） | 執行排球的學習式球偵測模型 | `vendor/ort/ort.wasm.min.mjs`、`vendor/ort/ort-wasm-simd-threaded.mjs`、`vendor/ort/ort-wasm-simd-threaded.wasm` |
| VballNetFastV1（`VballNetFastV1_seq9_grayscale_233_h288_w512.onnx`） | 上游提交 c3864156a4dfbd5af3f00f427ab0fc4bfe7af5b5 | MIT（上游的 LICENSE 明文涵蓋 `models/` 裡的 ONNX 權重） | Copyright (c) 2025 Alexander Sigatchov | https://github.com/asigatchov/fast-volleyball-tracking-inference （下載自 https://raw.githubusercontent.com/asigatchov/fast-volleyball-tracking-inference/c3864156a4dfbd5af3f00f427ab0fc4bfe7af5b5/models/） | 排球的學習式球偵測（可選；載不到時只用傳統方法） | `vendor/models/vballnet/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx`、授權全文 `vendor/models/vballnet/LICENSE` |
| three.js | r160（0.160.0） | MIT | Copyright 2010-2023 Three.js Authors | https://www.npmjs.com/package/three（下載自 https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js） | 3D 檢視 | `vendor/three/three.module.min.js` |

## 參考的開源專案（沒有隨網站發布它的程式碼）

| 專案 | 授權 | 版權 | 來源 | 參考了什麼 |
|---|---|---|---|---|
| SprintLab | MIT | Copyright (c) 2025 Hadid | https://github.com/mvch1ne/sprintlab | 短跑 v2 的功能範圍與數個做法：橫線標記取它和腳的路徑的交點、體型梯度、位移積分的一致性檢查、沒有標記時的地面線用反覆加權最小平方、線上方的點權重降低（8 次；`calib.js` 的 `fitGroundLine`，權重、置中與退回水平線的做法不同）。程式依 `docs/sprint/SPEC_V2.md` 重新推導、自己寫，沒有移植任何一段 |

## 測試資料的出處（不隨網站發布）

`tests/fixtures/volleyball/` 裡的排球實拍測試資料是**衍生資料**：只有從影片算出來的偵測結果（座標、半徑、分數、顏色直方圖）與人工標註，沒有任何影片或影格。

- 原始影片：“Tekma za 3. mesto 2016-17 OK Hoče 0-3 OK Triglav Kranj”，作者 Žan Beravs，Wikimedia Commons：
  <https://commons.wikimedia.org/wiki/File:Tekma_za_3._mesto_2016-17_OK_Ho%C4%8De_0-3_OK_Triglav_Kranj.webm>
- 授權：Creative Commons 姓名標示 3.0（CC BY 3.0）<https://creativecommons.org/licenses/by/3.0/>
- 變更：擷取五個片段、重新編碼後跑偵測器，只保留偵測輸出與標註。這些衍生資料同樣以 CC BY 3.0 釋出。細節見該資料夾的 `README.md`。

這些檔案只用在測試，`tools/build_dist.sh` 不會把 `tests/` 複製進發布的網站。

說明：

- 固定版本的檔案（onnxruntime-web、VballNetFastV1 與其授權檔）由 `tools/fetch_vendor.sh` 核對 SHA-256，不符就停止。
  MediaPipe 模型用官方的「latest」網址，檔案日後可能更新；正式發布前應改為固定版本並記錄雜湊值。
- VballNetFastV1 的訓練資料來源上游沒有說明；它偶爾會把非球的東西（計分板數字、觀眾）當成球，所以只當候選點來源之一，
  由球軌跡擬合決定要不要用。
- MIT 授權要求在散布時附上授權全文：VballNetFastV1 的全文放在 `vendor/models/vballnet/LICENSE` 並隨網站發布；
  onnxruntime-web 與 three.js 的版權聲明保留在其檔案開頭。
