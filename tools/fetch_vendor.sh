#!/bin/sh
# 下載沒有放進版本庫的大型檔案（MediaPipe 的 wasm、姿勢模型、排球用的偵測模型與 onnxruntime-web）。
# 在專案根目錄執行：sh tools/fetch_vendor.sh
# 小型的 JS（vision_bundle.mjs、wasm 的載入器、three.js、onnxruntime-web 的兩個 .mjs）已經在版本庫裡；
# 不在的話也會一併下載。已經存在的檔案不會重抓。
set -e
cd "$(dirname "$0")/.."
MP=https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21
MODELS=https://storage.googleapis.com/mediapipe-models/pose_landmarker
DET=https://storage.googleapis.com/mediapipe-models/object_detector
ORT=https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist
# 球偵測模型固定在上游的某一次提交，不跟著上游變動
VBALL=https://raw.githubusercontent.com/asigatchov/fast-volleyball-tracking-inference/c3864156a4dfbd5af3f00f427ab0fc4bfe7af5b5
mkdir -p vendor/mediapipe/wasm vendor/models/vballnet vendor/three vendor/ort
# 先下載到 .part 再改名：中斷的下載不會留下「已存在」的半個檔案
get() { [ -s "$2" ] && { echo "已存在 $2"; return; }; echo "下載 $2"; curl -fL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"; }
# 固定版本的檔案核對雜湊值，不符就停下（來源檔案被換掉或下載不完整）
check() {
  got=$(sha256sum "$2" | cut -d' ' -f1)
  [ "$got" = "$1" ] || { echo "雜湊值不符：$2（$got）。請刪掉這個檔案再執行一次；仍然不符代表來源檔案變了，要先確認。" >&2; exit 1; }
}
get "$MP/vision_bundle.mjs" vendor/mediapipe/vision_bundle.mjs
for f in vision_wasm_internal.js vision_wasm_internal.wasm vision_wasm_nosimd_internal.js vision_wasm_nosimd_internal.wasm; do get "$MP/wasm/$f" "vendor/mediapipe/wasm/$f"; done
for m in lite full heavy; do get "$MODELS/pose_landmarker_$m/float16/latest/pose_landmarker_$m.task" "vendor/models/pose_landmarker_$m.task"; done
get https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js vendor/three/three.module.min.js
# 排球：球員偵測（EfficientDet-Lite0／Lite2，MediaPipe 官方的 float16 版）
for m in lite0 lite2; do get "$DET/efficientdet_$m/float16/latest/efficientdet_$m.tflite" "vendor/models/efficientdet_$m.tflite"; done
# 排球：學習式球偵測的執行環境（只用 wasm 版本，單執行緒，不需要跨來源隔離）
for f in ort.wasm.min.mjs ort-wasm-simd-threaded.mjs ort-wasm-simd-threaded.wasm; do get "$ORT/$f" "vendor/ort/$f"; done
check c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234 vendor/ort/ort.wasm.min.mjs
check 30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3 vendor/ort/ort-wasm-simd-threaded.mjs
check 4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d vendor/ort/ort-wasm-simd-threaded.wasm
# 排球：學習式球偵測模型（VballNetFastV1，MIT；授權檔一起放）
get "$VBALL/models/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx" vendor/models/vballnet/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx
get "$VBALL/LICENSE" vendor/models/vballnet/LICENSE
check a37d2f082c1821c31da10b4d3356788ed8ec0e1ba1c7d4fcbaf69f76925b0ff8 vendor/models/vballnet/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx
check 8c188537a618b77a4fd3fe7fa5025225ffb589e08e1fb2df001bbed14d51d256 vendor/models/vballnet/LICENSE
echo "完成"
