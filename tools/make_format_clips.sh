#!/bin/sh
# 產生「影片格式耐受測試」用的影片與測試清單。
# 用法：sh tools/make_format_clips.sh <輸出資料夾>
# 之後：node tools/e2e_formats.cjs <輸出資料夾>/cases.json http://localhost:8765/index.html
# 來源是有真值的合成影片（tests/make_video.mjs），再用 ffmpeg 轉成手機上常見的各種格式。需要 ffmpeg（含 libx264、libx265、libvpx-vp9）。
set -e
D=${1:?請給輸出資料夾}
M="$(cd "$(dirname "$0")/.." && pwd)/tests/make_video.mjs"
mkdir -p "$D"; D="$(cd "$D" && pwd)"; cd "$D"
F="ffmpeg -v error -y"
node "$M" "$D/base30.mp4" '{}'
node "$M" "$D/longgop30.mp4" '{"gop":250,"crf":16}'                 # 關鍵格間隔很長、位元率高（像剪輯軟體輸出）
node "$M" "$D/p60.mp4" '{"fps":60}'
node "$M" "$D/fhd60.mp4" '{"w":1920,"h":1080,"fps":60,"rPx":150}'
node "$M" "$D/portrait30.mp4" '{"w":720,"h":1280,"cx0":380,"cy0":420}'
node "$M" "$D/src120.mp4" '{"fps":120}'
node "$M" "$D/long30.mp4" '{"sets":4}'
# 通訊軟體轉傳後的低畫質
$F -i base30.mp4 -vf scale=854:480 -c:v libx264 -g 30 -b:v 350k -maxrate 450k -bufsize 700k -pix_fmt yuv420p lowq480.mp4 && cp base30.json lowq480.json
$F -i base30.mp4 -vf scale=640:360 -c:v libx264 -g 30 -b:v 150k -maxrate 200k -bufsize 300k -pix_fmt yuv420p lowq360.mp4 && cp base30.json lowq360.json
# 不固定幀率：從 60 fps 隨機丟掉約 30% 的格，保留原本的時間戳
$F -i p60.mp4 -vf "select='gt(random(1),0.3)'" -fps_mode vfr -c:v libx264 -g 42 -crf 20 -pix_fmt yuv420p vfr.mp4 && cp p60.json vfr.json
# 慢動作：實際 120 fps，存成 30 fps 播放（4 倍慢）。分析時「慢動作倍率」要填 4
$F -i src120.mp4 -vf "setpts=4*PTS" -r 30 -c:v libx264 -g 30 -crf 20 -pix_fmt yuv420p slow4.mp4 && cp src120.json slow4.json
# 4K（由 1080p 放大，只測解碼與流程）
$F -i fhd60.mp4 -vf "scale=3840:2160,fps=30" -c:v libx264 -g 30 -preset veryfast -crf 22 -pix_fmt yuv420p uhd30.mp4 && cp fhd60.json uhd30.json
# 直式影片存成橫的像素＋旋轉標記（手機常見）
$F -i portrait30.mp4 -vf "transpose=2" -c:v libx264 -g 30 -crf 20 -pix_fmt yuv420p tmp_rot.mp4 && $F -display_rotation -90 -i tmp_rot.mp4 -c copy rotmeta.mp4 && cp portrait30.json rotmeta.json; rm -f tmp_rot.mp4
# 瀏覽器不一定能解碼的格式
$F -i base30.mp4 -t 6 -c:v libx265 -x265-params keyint=30:log-level=error -crf 24 -tag:v hvc1 -pix_fmt yuv420p hevc.mp4
$F -i base30.mp4 -c:v libvpx-vp9 -g 30 -b:v 1500k -deadline realtime -cpu-used 8 vp9.webm && cp base30.json vp9.json
# 壞掉的檔案
head -c 200000 base30.mp4 > truncated.mp4                      # 只剩開頭一點點
SZ=$(wc -c < base30.mp4); head -c $((SZ * 60 / 100)) base30.mp4 > trunc60.mp4   # 後 40% 不見
node -e 'const fs=require("fs");const t=JSON.parse(fs.readFileSync("base30.json"));t.reps=t.reps.slice(0,3);fs.writeFileSync("trunc60.json",JSON.stringify(t))'
printf 'this is not a video' > notvideo.mp4
$F -i base30.mp4 -t 3 -c:v mpeg4 -q:v 5 old.avi                 # 瀏覽器不支援的舊容器格式
$F -i base30.mp4 -t 1.2 -c copy tiny.mp4                        # 很短、沒有完整一下
node -e '
const D=process.argv[1], c=(name,file,expect,extra={})=>({name,file:D+"/"+file,...(extra.noTruth?{}:{truth:D+"/"+(extra.truth||file.replace(/\.\w+$/,".json"))}),expect,...(extra.settings?{settings:extra.settings}:{})});
const cases=[
 c("基準 720p 30fps H.264","base30.mp4","reps"),
 c("關鍵格間隔很長（像剪輯軟體輸出）","longgop30.mp4","reps"),
 c("720p 60fps","p60.mp4","reps"),
 c("1080p 60fps","fhd60.mp4","reps"),
 c("直式 720×1280","portrait30.mp4","reps"),
 c("直式（橫的像素＋旋轉標記）","rotmeta.mp4","reps"),
 c("低畫質 480p 約 350 kbps","lowq480.mp4","reps"),
 c("很低畫質 360p 約 150 kbps","lowq360.mp4","reps"),
 c("不固定幀率（60fps 隨機丟 30%）","vfr.mp4","reps"),
 c("慢動作 4 倍（設定填 4）","slow4.mp4","reps",{settings:{slow:4}}),
 c("VP9 webm","vp9.webm","reps"),
 c("4K 30fps","uhd30.mp4","reps"),
 c("長影片 4 組共 20 下","long30.mp4","reps"),
 c("HEVC（H.265）","hevc.mp4","error",{noTruth:true}),
 c("檔案只剩開頭","truncated.mp4","error",{noTruth:true}),
 c("檔案後 40% 不見","trunc60.mp4","reps"),
 c("不是影片","notvideo.mp4","error",{noTruth:true}),
 c("AVI（舊格式）","old.avi","error",{noTruth:true}),
 c("只有 1.2 秒、沒有完整一下","tiny.mp4","noreps",{truth:"base30.json"}),
];
require("fs").writeFileSync(D+"/cases.json",JSON.stringify(cases,null,1));
console.log(cases.length+" 個測試案例 → "+D+"/cases.json");' "$D"
