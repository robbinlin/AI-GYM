// 合成影片（有真值）給 tools/e2e_lifts.cjs 的 video 模式：槓片在雜亂背景前走硬舉或抓舉的已知軌跡（畫面裡沒有人）。
// 用法：node tools/e2e_lifts_make_video.mjs <deadlift|snatch> <輸出.mp4> [fps]
// 另外寫一個同名 .json：真值（每一下的 MV，或試舉的事件時刻、PV、最高點、下落）與第一格的槓片位置（原始像素）。
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { makeScene, renderFrame } from '../tests/synth.mjs';
import { makeDeadliftRaw, makeOlympicRaw } from '../js/core/exercises/synth.js';

const [kind = 'deadlift', out, fpsArg] = process.argv.slice(2);
const fps = Number(fpsArg) || (kind === 'snatch' ? 60 : 30);
const W = 720, H = 960, rPx = 48;
let gen;
if (kind === 'deadlift') gen = makeDeadliftRaw({ fps, width: W, height: H, rPx, noisePx: 0, poseless: true, reps: [
  { up: 1.05, down: 1.3, top: 0.6, floor: 1.0 }, { up: 1.2, down: 1.3, top: 0.6, floor: 1.0 }, { up: 1.5, down: 1.3, top: 0.6, floor: 1.0 }] });
else gen = makeOlympicRaw({ type: 'snatch', fps, width: W, height: H, rPx, noisePx: 0, poseless: true });
const samples = gen.raw.bar.samples;
const scene = makeScene({ w: W, h: H, style: 'dark', clutter: 12, posts: [0.12], seed: 5 });
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '18', '-g', String(fps), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
for (let i = 0; i < samples.length; i++) {
  const q = samples[i], p = samples[Math.max(0, i - 1)];
  const gray = renderFrame(scene, { cx: q.x, cy: q.y, r: rPx, blurY: (q.y - p.y) * 0.5, noise: 3 });
  if (!ff.stdin.write(Buffer.from(gray.buffer, gray.byteOffset, gray.byteLength))) await once(ff.stdin, 'drain');
}
ff.stdin.end();
await once(ff, 'close');
const truth = { exercise: kind, kind: kind === 'deadlift' ? 'rep' : 'olympic', w: W, h: H, fps, frames: samples.length, plate: { cx: samples[0].x, cy: samples[0].y, r: rPx } };
if (kind === 'deadlift') truth.reps = gen.truth.map(t => ({ mv: t.mv, rom: t.rom, tStart: t.tStart, tEnd: t.tEnd }));
else truth.lifts = gen.truth.map(t => ({ ev: t.ev, pv: t.pv, hMax: t.hMax, drop: t.drop }));
fs.writeFileSync(out.replace(/\.mp4$/, '.json'), JSON.stringify(truth, null, 1));
console.log(out, samples.length, 'frames');
