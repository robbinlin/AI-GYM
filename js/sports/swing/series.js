// 逐格偵測 → 等間隔序列（原生幀率，規格 4.4）。純函式，不碰 DOM。
// 和網球的 buildSeries 不同的地方：不降到 30 fps；平滑視窗以秒計；畫面座標也平滑；回傳每個關節的可見度。
// raw.frames：[{ t（真實秒數，已除以慢動作倍率）, tv（影片時間）, lm: [[x,y,z,v]×33]|null, world: [[x,y,z]×33]|null }]
// MediaPipe 的世界座標以髖中點為原點、y 朝下、z 越小越靠近鏡頭；這裡把 y、z 反號（x 向右、y 向上、z 朝鏡頭）。
import { savgol, sgWindowFor, hampel, fillGaps, median } from '../../core/signal.js';

export const FPS_MAX = 240;              // 實際幀率上限（規格 4.4）
export const SMOOTH_SEC = 0.05;          // 位置平滑視窗（秒）
export const SMOOTH_MIN_FPS = 50;        // 低於這個幀率不做平滑，只去尖峰（30 fps 時一格就是 33 毫秒）
const SPIKE_K = 6;                       // 去尖峰：和前後中位數差超過 6 倍 MAD……
const SPIKE_IMG = 0.08;                  // ……而且超過身高像素的 8%（畫面）
const SPIKE_WORLD = 0.15;                // ……或 0.15 公尺（世界座標）

/** 秒 → 格（最少 1 格）。 */
export const secToFrames = (sec, fps) => Math.max(1, Math.round(sec * fps));

/** 粗估身高像素（腳踝到鼻子的高分位數）。只給去尖峰的門檻用。 */
function roughBodyPx(frames) {
  const hs = [];
  for (const f of frames) if (f.lm) hs.push(Math.max(f.lm[27][1], f.lm[28][1]) - f.lm[0][1]);
  hs.sort((a, b) => a - b);
  return hs.length ? hs[Math.floor(hs.length * 0.9)] : 300;
}

function lerpPose(a, b, u, dims) {
  const out = new Array(33);
  for (let j = 0; j < 33; j++) { const p = a[j], q = b[j], o = new Array(dims); for (let k = 0; k < dims; k++) o[k] = p[k] + (q[k] - p[k]) * u; out[j] = o; }
  return out;
}

/** 一個座標分量的整段序列：去尖峰 → 補洞 → 平滑。 */
function cleanChannel(v, fps, minAbs, win) {
  const half = Math.max(2, Math.round(fps * 0.025));
  const hv = hampel(v, half, SPIKE_K, minAbs);
  const filled = fillGaps(hv).values;
  return win ? savgol(filled, win, 2) : filled;
}

/**
 * 回傳 S = { fps, n, t0, t: Float64Array, tv: Float64Array, world: [[x,y,z]×33]×n, img: [[x,y,z,v]×33]×n,
 *            gap: Uint8Array（1＝這一格前後沒有偵測，是內插補上的）, filled, detected, total, win（平滑視窗格數，0＝沒有平滑）, spikes }
 * opts：{ fps（實際幀率；不給用 raw.fps）, a, b（只取這段時間，秒）, smooth（false＝不平滑） }
 */
export function buildSwingSeries(raw, opts = {}) {
  const a = opts.a ?? -Infinity, b = opts.b ?? Infinity;
  const all = raw.frames.filter(f => f.t >= a - 1e-9 && f.t <= b + 1e-9);
  const src = all.filter(f => f.world && f.lm);
  const total = all.length;
  const fps = Math.min(FPS_MAX, opts.fps || raw.fps || 30);
  const empty = { fps, n: 0, t0: 0, t: new Float64Array(0), tv: new Float64Array(0), world: [], img: [], gap: new Uint8Array(0), filled: 0, detected: src.length, total, win: 0, spikes: 0 };
  if (src.length < 8) return empty;
  const t0 = src[0].t, t1 = src[src.length - 1].t;
  const n = Math.max(1, Math.floor((t1 - t0) * fps + 1e-6) + 1);
  const world = new Array(n), img = new Array(n), tv = new Float64Array(n), tt = new Float64Array(n), gap = new Uint8Array(n);
  const srcDt = total > 1 ? (all[total - 1].t - all[0].t) / (total - 1) : 1 / fps;
  let k = 0, filled = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / fps;
    while (k < src.length - 2 && src[k + 1].t <= t) k++;
    const pa = src[k], pb = src[Math.min(k + 1, src.length - 1)];
    const span = pb.t - pa.t;
    const u = span > 1e-9 ? Math.max(0, Math.min(1, (t - pa.t) / span)) : 0;
    if (span > Math.max(srcDt, 1 / fps) * 1.6) { filled++; gap[i] = 1; }
    const w = lerpPose(pa.world, pb.world, u, 3);
    for (let j = 0; j < 33; j++) { w[j][1] = -w[j][1]; w[j][2] = -w[j][2]; }
    world[i] = w;
    img[i] = lerpPose(pa.lm, pb.lm, u, 4);
    tt[i] = t;
    tv[i] = (pa.tv ?? pa.t) + ((pb.tv ?? pb.t) - (pa.tv ?? pa.t)) * u;
  }
  // 沒有平滑過的畫面座標（只去尖峰、補洞）：事件的峰值細修用（平滑會把不對稱的峰值往前拉）
  const imgRaw = img.map(p => p.map(q => q.slice()));
  const smooth = opts.smooth !== false && fps >= SMOOTH_MIN_FPS;
  const win = smooth ? sgWindowFor(fps, SMOOTH_SEC) : 0;
  const bodyPx = roughBodyPx(src);
  let spikes = 0;
  const ch = new Float64Array(n);
  for (let j = 0; j < 33; j++) {
    for (let d = 0; d < 2; d++) {
      for (let i = 0; i < n; i++) ch[i] = img[i][j][d];
      const before = ch.slice();
      const out = cleanChannel(ch, fps, bodyPx * SPIKE_IMG, win);
      for (let i = 0; i < n; i++) { img[i][j][d] = out[i]; if (Math.abs(out[i] - before[i]) > bodyPx * SPIKE_IMG) spikes++; }
    }
    for (let d = 0; d < 3; d++) {
      for (let i = 0; i < n; i++) ch[i] = world[i][j][d];
      const out = cleanChannel(ch, fps, SPIKE_WORLD, win);
      for (let i = 0; i < n; i++) world[i][j][d] = out[i];
    }
  }
  return { fps, n, t0, t: tt, tv, world, img, imgRaw, gap, filled, detected: src.length, total, win, spikes };
}

/** 時間（秒）→ 最近的格。 */
export const frameAt = (S, t) => Math.max(0, Math.min(S.n - 1, Math.round((t - S.t0) * S.fps)));
/** 格（可以有小數）→ 時間。 */
export const timeAt = (S, i) => S.t0 + i / S.fps;
export { median };
