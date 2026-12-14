# 第三方元件

完整清單（授權、來源網址、版權聲明）見 [`docs/THIRD_PARTY.md`](../docs/THIRD_PARTY.md)。

| 元件 | 版本 | 授權 | 檔案 |
|---|---|---|---|
| MediaPipe Tasks Vision（Google） | 0.10.21 | Apache-2.0 | `mediapipe/vision_bundle.mjs`、`mediapipe/wasm/*` |
| MediaPipe Pose Landmarker 模型（lite／full／heavy，float16） | latest（下載當時） | Apache-2.0 | `models/*.task` |
| MediaPipe 物件偵測模型 EfficientDet-Lite0／Lite2（float16） | latest（下載當時） | Apache-2.0 | `models/efficientdet_lite{0,2}.tflite` |
| onnxruntime-web（Microsoft，只用 wasm 版本） | 1.31.1 | MIT | `ort/ort.wasm.min.mjs`、`ort/ort-wasm-simd-threaded.{mjs,wasm}` |
| VballNetFastV1 球偵測模型 | 上游提交 c3864156 | MIT | `models/vballnet/*.onnx`、`models/vballnet/LICENSE` |
| three.js | r160 | MIT | `three/three.module.min.js` |

`.wasm`、`.task`、`.tflite`、`.onnx` 檔案很大或是二進位模型，沒有放進版本庫。第一次使用前在專案根目錄執行：

```sh
sh tools/fetch_vendor.sh
```

固定版本的檔案（onnxruntime-web、球偵測模型）下載後會核對雜湊值。MediaPipe 模型的「latest」網址指向的檔案日後可能更新；正式發布前應改為固定版本並記錄檔案雜湊值。
