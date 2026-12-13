#!/bin/sh
# 把要發布的檔案複製到一個資料夾（不含姿勢模型檔；頁面沒有模型時會改成只分析槓鈴，並讓使用者自己載入模型）。
# 用法：sh tools/build_dist.sh <輸出資料夾> [--with-models | --with-all-models]
#   --with-models      加上「快速」「標準」兩個模型（約 15 MB）
#   --with-all-models  再加上「精準」模型（多 31 MB），選單三個選項都能用
set -e
cd "$(dirname "$0")/.."
OUT=${1:?請指定輸出資料夾}
rm -rf "$OUT"
mkdir -p "$OUT/vendor/mediapipe/wasm" "$OUT/vendor/three" "$OUT/css" "$OUT/js"
cp index.html "$OUT/"
cp css/*.css "$OUT/css/"
cp -r js/app js/core js/sports "$OUT/js/"
cp vendor/mediapipe/vision_bundle.mjs "$OUT/vendor/mediapipe/"
cp vendor/mediapipe/wasm/* "$OUT/vendor/mediapipe/wasm/"
cp vendor/three/three.module.min.js "$OUT/vendor/three/"
if [ "$2" = "--with-models" ] || [ "$2" = "--with-all-models" ]; then mkdir -p "$OUT/vendor/models"; cp vendor/models/pose_landmarker_lite.task vendor/models/pose_landmarker_full.task "$OUT/vendor/models/"; fi
if [ "$2" = "--with-all-models" ]; then cp vendor/models/pose_landmarker_heavy.task "$OUT/vendor/models/"; fi
find "$OUT" -type f | sort
du -sh "$OUT"
