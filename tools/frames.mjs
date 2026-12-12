// Node 用：以 ffmpeg 解出灰階影格，供離線測試追蹤演算法。
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';

export function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,nb_frames:stream_side_data=rotation', '-of', 'json', file]).toString();
  const s = JSON.parse(out).streams[0];
  const [a, b] = s.r_frame_rate.split('/').map(Number);
  const rot = Math.abs((s.side_data_list?.[0]?.rotation) ?? 0);
  const swap = rot === 90 || rot === 270;
  return { width: swap ? s.height : s.width, height: swap ? s.width : s.height, fps: a / b };
}

/** 逐格讀取灰階影像。maxSide 限制長邊；回傳 async iterator of {gray,w,h,index,t}。 */
export async function* grayFrames(file, { maxSide = 1280, start = 0, duration = null, fps = null } = {}) {
  const info = probe(file);
  const scale = Math.min(1, maxSide / Math.max(info.width, info.height));
  const w = Math.round(info.width * scale / 2) * 2, h = Math.round(info.height * scale / 2) * 2;
  const args = ['-v', 'error'];
  if (start) args.push('-ss', String(start));
  args.push('-i', file);
  if (duration) args.push('-t', String(duration));
  const vf = [`scale=${w}:${h}`];
  if (fps) vf.unshift(`fps=${fps}`);
  args.push('-vf', vf.join(','), '-f', 'rawvideo', '-pix_fmt', 'gray', '-');
  const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'inherit'] });
  const size = w * h;
  let buf = Buffer.alloc(0), index = 0;
  const outFps = fps ?? info.fps;
  for await (const chunk of ff.stdout) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= size) {
      const gray = new Uint8Array(buf.subarray(0, size));
      buf = buf.subarray(size);
      yield { gray, w, h, index, t: start + index / outFps, scale };
      index++;
    }
  }
}

/** 把灰階影像加上標記後存成 JPEG（除錯用）。marks: [{type:'circle',cx,cy,r,color:[r,g,b]}|{type:'dot',x,y}] */
export function saveDebug(file, gray, w, h, marks = []) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = gray[i]; }
  const put = (x, y, c) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return; const j = (y * w + x) * 3; rgb[j] = c[0]; rgb[j + 1] = c[1]; rgb[j + 2] = c[2]; };
  for (const m of marks) {
    const c = m.color ?? [255, 80, 60];
    if (m.type === 'circle') {
      const steps = Math.max(60, Math.ceil(m.r * 7));
      for (let k = 0; k < steps; k++) { const a = k / steps * Math.PI * 2; for (let t = -1; t <= 1; t++) put(m.cx + (m.r + t) * Math.cos(a), m.cy + (m.r + t) * Math.sin(a), c); }
      for (let d = -4; d <= 4; d++) { put(m.cx + d, m.cy, c); put(m.cx, m.cy + d, c); }
    } else if (m.type === 'dot') {
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) put(m.x + dx, m.y + dy, c);
    }
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', '-', '-frames:v', '1', '-q:v', '4', file], { input: rgb });
}
