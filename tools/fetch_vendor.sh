#!/bin/sh
# 下載沒有放進版本庫的大型檔案（MediaPipe 的 wasm 與姿勢模型）。在 motionlab/ 目錄下執行：sh tools/fetch_vendor.sh
# 小型的 JS（vision_bundle.mjs、wasm 的載入器、three.js）已經在版本庫裡。
set -e
cd "$(dirname "$0")/.."
MP=https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21
MODELS=https://storage.googleapis.com/mediapipe-models/pose_landmarker
mkdir -p vendor/mediapipe/wasm vendor/models vendor/three
get() { [ -s "$2" ] && { echo "已存在 $2"; return; }; echo "下載 $2"; curl -fL --retry 3 -o "$2" "$1"; }
get "$MP/vision_bundle.mjs" vendor/mediapipe/vision_bundle.mjs
for f in vision_wasm_internal.js vision_wasm_internal.wasm vision_wasm_nosimd_internal.js vision_wasm_nosimd_internal.wasm; do get "$MP/wasm/$f" "vendor/mediapipe/wasm/$f"; done
for m in lite full heavy; do get "$MODELS/pose_landmarker_$m/float16/latest/pose_landmarker_$m.task" "vendor/models/pose_landmarker_$m.task"; done
get https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js vendor/three/three.module.min.js
echo "完成"
