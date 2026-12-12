// 產生有真值的合成影片（給瀏覽器端對端測試用）。
// 用法：node tests/make_video.mjs <輸出.mp4> ['{"fps":60,"w":720,"h":1280,...}']
// 另外寫一個同名 .json：每一下的真值（平均速度、峰值速度）、第一格的槓片位置（原始像素與分析解析度）。
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { synthFrames, makeTrajectory } from './synth.mjs';

const REPS = [
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 },
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 },
  { depth: 0.54, down: 1.4, pause: 0.15, up: 1.00 },
  { depth: 0.53, down: 1.4, pause: 0.20, up: 1.25 },
  { depth: 0.52, down: 1.5, pause: 0.25, up: 1.60 },
];
const [out, json = '{}'] = process.argv.slice(2);
const over = JSON.parse(json);
const sets = over.sets ?? 1; delete over.sets;
const cfg = { w: 1280, h: 720, fps: 30, rPx: 100, plateM: 0.45, style: 'dark', noise: 3, shutter: 0.5, rotate: 0.15, seed: 7, ...over };
cfg.reps = Array.from({ length: sets }, () => REPS).flat();
const traj = makeTrajectory({ reps: cfg.reps, driftX: 0.02 });
cfg.traj = traj;
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${cfg.w}x${cfg.h}`, '-r', String(cfg.fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', String(over.crf ?? 20), '-g', String(over.gop ?? cfg.fps), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
let first = null, n = 0;
for (const fr of synthFrames(cfg)) {
  first ??= fr.truth;
  const buf = Buffer.from(fr.gray.buffer, fr.gray.byteOffset, fr.gray.byteLength);
  if (!ff.stdin.write(Buffer.from(buf))) await once(ff.stdin, 'drain');
  n++;
}
ff.stdin.end();
await once(ff, 'close');
const k = 960 / Math.max(cfg.w, cfg.h);
fs.writeFileSync(out.replace(/\.mp4$/, '.json'), JSON.stringify({ w: cfg.w, h: cfg.h, fps: cfg.fps, frames: n, duration: n / cfg.fps, plate: { cx: first.cx, cy: first.cy, r: cfg.rPx }, tap: { x: +(first.cx * k).toFixed(1), y: +(first.cy * k).toFixed(1), r: +(cfg.rPx * k).toFixed(1) }, reps: traj.truth.map(t => ({ mv: +t.mv.toFixed(4), pv: +t.pv.toFixed(4), rom: t.rom, tStart: +t.tStart.toFixed(3), tEnd: +t.tEnd.toFixed(3) })) }, null, 1));
console.log(out, `${cfg.w}x${cfg.h}@${cfg.fps}`, n, 'frames');
