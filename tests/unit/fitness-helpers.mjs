// 體能檢測單元測試的小工具（不是測試檔本身）。
export const frameErr = (a, b, fps) => Math.abs(a - b) * fps;
export const reasonsOf = (res) => res.reps.filter(r => r.inWindow !== false).map(r => (r.valid ? 'V' : r.reasons.join('+')));
/** 把一段影格的關節點設成看不到（vis）或整格沒有人（null）。 */
export function hide(frames, ids, vis = 0.1, from = 0, to = Infinity) {
  return frames.map(f => (f.t >= from && f.t <= to && f.lm ? { ...f, lm: f.lm.map((p, i) => (ids.includes(i) ? [p[0], p[1], p[2], vis] : p)) } : f));
}
export function dropPose(frames, every) { return frames.map((f, i) => (i % every === 0 ? f : { ...f, lm: null })); }
/** 鏡頭在動：cam 序列從 0 漂到 px 像素。 */
export function movingCam(frames, px = 12) { const t1 = frames[frames.length - 1].t; return frames.map(f => ({ t: f.t, dx: px * f.t / t1, dy: 0, n: 6, spread: 0.3 })); }
export function stillCam(frames) { return frames.map(f => ({ t: f.t, dx: 0.2 * Math.sin(f.t), dy: 0.1, n: 6, spread: 0.3 })); }
