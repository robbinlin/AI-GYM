// 【樁檔】短跑 v2：身體質心與質心速度。歸屬：P3（docs/sprint/SPEC_V2.md 6.4、6.2 的 comSpeed）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好，等級也由它遮蔽。
//   SEGMENTS：節段表（de Leva 1996 表 4，「待核對」：要對全文，不可以照抄別的程式）
//   comSeries(frames, { fps }) → { t, x, y（像素，和 frames 一樣長的陣列；沒有值是 NaN）, source: 'com' | 'hip', filledPct }
//     source 是 'hip' 時 session-v2 不給 tdDist。
//   comSpeed(com, calib, { stepSec, fps, dirSign }) → { xM, v, vErr（和 com.t 一樣長的陣列）, sdM（σ_com，公尺） } | null
//     xM 是沿線的公尺（calib.toM(x, y)）；v 往跑的方向為正。calib 在這裡一定是可用的。
// 樁檔：質心先用兩髖中點代替（source: 'hip'），沒有速度。
export const SEGMENTS = [];
export function comSeries(frames, { fps } = {}) {
  const mid = (f, k) => (f.lm ? (f.lm[23][k] + f.lm[24][k]) / 2 : NaN);
  return { t: frames.map(f => f.t), x: frames.map(f => mid(f, 0)), y: frames.map(f => mid(f, 1)), source: 'hip', filledPct: 0 };
}
export function comSpeed(com, calib, { stepSec, fps, dirSign } = {}) { return null; }
