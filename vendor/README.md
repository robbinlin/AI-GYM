# 第三方元件

| 元件 | 版本 | 授權 | 檔案 |
|---|---|---|---|
| MediaPipe Tasks Vision（Google） | 0.10.21 | Apache-2.0 | `mediapipe/vision_bundle.mjs`、`mediapipe/wasm/*` |
| MediaPipe Pose Landmarker 模型（lite／full／heavy，float16） | latest（下載當時） | Apache-2.0 | `models/*.task` |
| three.js | r160 | MIT | `three/three.module.min.js` |

`.wasm` 與 `.task` 檔案很大（合計約 65 MB），沒有放進版本庫。第一次使用前在 `motionlab/` 目錄下執行：

```sh
sh tools/fetch_vendor.sh
```

模型的「latest」網址指向的檔案日後可能更新；正式發布前應改為固定版本並記錄檔案雜湊值。
