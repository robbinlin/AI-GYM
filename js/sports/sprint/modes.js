// 短跑 v2：三種模式的需求與拒絕。純函式。規格：docs/sprint/SPEC_V2.md 第 2 節、4.7 的 flyzone 一列。
//   MODES[id]：{ id, name, measures, footage, longSide（分析解析度的長邊）, needsMarkers（一定要兩個實體標記）, heightOk（可不可以用身高換算）, marks（預設的標記距離）, zones（可選的區長）}
//   幀率、樣本數的門檻不寫在這裡，一律問 gates.js。
//   cameraDistance(zoneM) → 拍 zoneM 公尺的區、兩端各留 1 m 時，鏡頭至少要離跑道幾公尺（1 倍鏡頭水平視角約 65°）
//   modeRefusal(mode, calib, frames) → null 或 { id, text, suggest: 'pass' | undefined }。calib 是 buildCalib 的回傳值，frames 是正規化後的影格。
import { hampel, fillGaps } from '../../core/signal.js';

export const MODES = {
  start: { id: 'start', name: '起跑與加速', measures: '起跑事件、前 3–6 步、標記之間的分段', footage: '從預備不動開始，到跑出畫面。鏡頭固定、正側面、高約 1 m，離跑道 6–10 m。', longSide: 1280, needsMarkers: false, heightOk: true, marks: [0, 2.5, 5], zones: null },
  flyzone: { id: 'flyzone', name: '飛行區計時', measures: '通過兩個標記的時間與平均速度、區內的步', footage: '助跑後等速通過；兩個標記都在畫面內、外側各留 1 m 以上。鏡頭固定、正側面。', longSide: 1920, needsMarkers: true, heightOk: false, marks: [0, 10], zones: [5, 10, 20] },
  pass: { id: 'pass', name: '途中跑', measures: '畫面內的 3–6 步與平均速度', footage: '用任何速度跑過畫面。鏡頭固定、正側面、高約 1 m，離跑道 6–10 m。', longSide: 1280, needsMarkers: false, heightOk: true, marks: [0, 2.5, 5], zones: null },
};
export const FLY_EDGE_FRAC = 0.05;      // 標記離畫面邊緣 < 5 % 畫面寬 → 拒絕飛行區（4.7）
export const cameraDistance = (zoneM) => (zoneM + 2) / 1.27;

export function modeRefusal(mode, calib, frames) {
  if (!MODES[mode]?.needsMarkers) return null;
  const no = (id, text) => ({ id, text: `${text}可以改用「${MODES.pass.name}」。`, suggest: 'pass' });
  const marks = calib?.marks ?? [];
  if (marks.length < 2) return no('fly_markers', '飛行區計時一定要有兩個實體標記（區的兩端），身高換算不能代替。');
  if (!calib.ok || calib.noLength) return no('fly_scale', `飛行區計時需要可用的比例尺。${calib.noLength?.text ?? ''}`);
  const edge = FLY_EDGE_FRAC * calib.width;
  if (marks.some(p => [p.x, p.xFar].some(x => Number.isFinite(x) && (x < edge || x > calib.width - edge)))) return no('fly_edge', '有標記太靠近畫面邊緣：跑者通過時身體已經有一部分在畫面外。');
  // 質心用兩髖中點代替（只判斷有沒有通過，不算時間）
  const hip = (k) => fillGaps(hampel(frames.map(f => (f.lm ? (f.lm[23][k] + f.lm[24][k]) / 2 : NaN)), 3, 4, 0)).values;
  const xs = hip(0), ys = hip(1), ms = Array.from(xs, (x, i) => calib.toM(x, ys[i])).filter(Number.isFinite);
  const lo = Math.min(...marks.map(p => p.m)), hi = Math.max(...marks.map(p => p.m));
  if (!ms.length || !(ms.reduce((a, b) => Math.min(a, b), Infinity) < lo && ms.reduce((a, b) => Math.max(a, b), -Infinity) > hi)) return no('fly_cross', '跑者的身體沒有在影片裡通過兩個標記，量不到飛行區的時間。');
  return null;
}
