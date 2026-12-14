#!/bin/sh
# 把要發布的檔案複製到一個資料夾（不含模型檔；頁面沒有姿勢模型時會改成只分析槓鈴，並讓使用者自己載入模型）。
# 用法：sh tools/build_dist.sh <輸出資料夾> [--with-models | --with-all-models]
#   --with-models      加上姿勢模型「快速」「標準」（約 15 MB）與排球的偵測模型（EfficientDet-Lite0／Lite2、球偵測，約 19 MB）
#   --with-all-models  再加上「精準」姿勢模型（多 31 MB），選單三個選項都能用
# onnxruntime-web（排球的學習式球偵測用，約 15 MB）是執行環境，和 MediaPipe 的 wasm 一樣一律複製。
# 最後檢查該有的檔案都在而且不是空的，少了就以錯誤結束（避免發布出缺檔的網站）。
set -e
cd "$(dirname "$0")/.."
OUT=${1:?請指定輸出資料夾}
rm -rf "$OUT"
mkdir -p "$OUT/vendor/mediapipe/wasm" "$OUT/vendor/three" "$OUT/vendor/ort" "$OUT/css" "$OUT/js"
cp index.html "$OUT/"
cp css/*.css "$OUT/css/"
cp -r js/app js/core js/sports "$OUT/js/"
cp vendor/mediapipe/vision_bundle.mjs "$OUT/vendor/mediapipe/"
cp vendor/mediapipe/wasm/* "$OUT/vendor/mediapipe/wasm/"
cp vendor/three/three.module.min.js "$OUT/vendor/three/"
ORT_FILES="vendor/ort/ort.wasm.min.mjs vendor/ort/ort-wasm-simd-threaded.mjs vendor/ort/ort-wasm-simd-threaded.wasm"
cp $ORT_FILES "$OUT/vendor/ort/"
NEED="index.html vendor/mediapipe/vision_bundle.mjs vendor/mediapipe/wasm/vision_wasm_internal.wasm vendor/three/three.module.min.js $ORT_FILES"
if [ "$2" = "--with-models" ] || [ "$2" = "--with-all-models" ]; then
  mkdir -p "$OUT/vendor/models/vballnet"
  MODEL_FILES="vendor/models/pose_landmarker_lite.task vendor/models/pose_landmarker_full.task vendor/models/efficientdet_lite0.tflite vendor/models/efficientdet_lite2.tflite"
  VB_FILES="vendor/models/vballnet/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx vendor/models/vballnet/LICENSE"
  cp $MODEL_FILES "$OUT/vendor/models/"
  cp $VB_FILES "$OUT/vendor/models/vballnet/"
  NEED="$NEED $MODEL_FILES $VB_FILES"
fi
if [ "$2" = "--with-all-models" ]; then cp vendor/models/pose_landmarker_heavy.task "$OUT/vendor/models/"; NEED="$NEED vendor/models/pose_landmarker_heavy.task"; fi
for f in $NEED; do [ -s "$OUT/$f" ] || { echo "建置結果缺少 $f（先執行 sh tools/fetch_vendor.sh）" >&2; exit 1; }; done
find "$OUT" -type f | sort
du -sh "$OUT"
