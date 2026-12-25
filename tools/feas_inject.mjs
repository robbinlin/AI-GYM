// 可行性研究 E0 材料 C（docs/feasibility/PLAN.md 第 3 節）：做「已知答案」的影片。
// 一張靜止畫面 → 縮放到指定大小 → 整張依已知軌跡做次像素平移（雙線性內插）→ ffmpeg 加感光雜訊、壓成 H.264。
// 用法：node tools/feas_inject.mjs <靜止畫面.png> <輸出.mp4> [選項]
//   --amp 像素（水平振幅，預設 0）  --freq Hz（預設 1）  --dur 秒（預設 8）  --fps（預設 30）
//   --scale 倍率（先把畫面縮放，再置中貼到 --w×--h 的灰底上，預設 1）  --w 1920 --h 1080
//   --noise ffmpeg noise 濾鏡強度（預設 4）  --bitrate（預設 12M，約手機 1080p30 的位元率）
//   --traj 軌跡另存成 JSON（每格的平移量，單位：輸出畫面的像素）
// 平移的方向：畫面內容往 +x 移動 amp·sin(2π·freq·t)。只用 Node 與 ffmpeg，不用第三方套件。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
const [src, out] = args;
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const amp = +opt('amp', 0), freq = +opt('freq', 1), dur = +opt('dur', 8), fps = +opt('fps', 30);
const scale = +opt('scale', 1), W = +opt('w', 1920), H = +opt('h', 1080);
const noise = +opt('noise', 4), bitrate = opt('bitrate', '12M'), trajFile = opt('traj', null);
if (!src || !out) { console.error('用法：node tools/feas_inject.mjs <靜止畫面.png> <輸出.mp4> [--amp px --freq Hz ...]'); process.exit(2); }

// 1. 用 ffmpeg 把靜止畫面縮放、置中貼到灰底，讀成 RGB
const base = execFileSync('ffmpeg', ['-v', 'error', '-i', src, '-vf',
  `scale=iw*${scale}:ih*${scale}:flags=lanczos,crop='min(iw,${W})':'min(ih,${H})',pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x808080`,
  '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: W * H * 3 + 1024 });
if (base.length !== W * H * 3) { console.error('讀畫面失敗', base.length); process.exit(1); }

// 2. 逐格平移後送進 ffmpeg（加雜訊、壓縮）
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-',
  '-vf', `noise=alls=${noise}:allf=t`, '-c:v', 'libx264', '-preset', opt('preset', 'veryfast'), '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', '2M',
  '-g', String(fps), '-pix_fmt', 'yuv420p', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const n = Math.round(dur * fps);
const frame = Buffer.alloc(W * H * 3);
const traj = [];
for (let k = 0; k < n; k++) {
  const t = k / fps;
  const dx = amp * Math.sin(2 * Math.PI * freq * t);
  traj.push(+dx.toFixed(5));
  // 輸出像素 x 取自原圖 x − dx（內容往 +x 移）
  const sx = -dx, i0 = Math.floor(sx), a = sx - i0;
  for (let y = 0; y < H; y++) {
    const row = y * W * 3;
    for (let x = 0; x < W; x++) {
      let xa = x + i0, xb = xa + 1;
      xa = xa < 0 ? 0 : xa >= W ? W - 1 : xa; xb = xb < 0 ? 0 : xb >= W ? W - 1 : xb;
      const o = row + x * 3, pa = row + xa * 3, pb = row + xb * 3;
      frame[o] = base[pa] * (1 - a) + base[pb] * a + 0.5;
      frame[o + 1] = base[pa + 1] * (1 - a) + base[pb + 1] * a + 0.5;
      frame[o + 2] = base[pa + 2] * (1 - a) + base[pb + 2] * a + 0.5;
    }
  }
  if (!ff.stdin.write(frame)) await new Promise(r => ff.stdin.once('drain', r));
}
ff.stdin.end();
await new Promise(r => ff.on('close', r));
if (trajFile) fs.writeFileSync(trajFile, JSON.stringify({ amp, freq, fps, dur, scale, W, H, noise, bitrate, dx: traj }));
console.log(out, `amp=${amp}px freq=${freq}Hz frames=${n}`);
