// 短跑 v2：姿勢來源的轉接。純函式。規格：docs/sprint/SPEC_V2.md 第 3 節。
//   normalizePose(frames, meta) → { frames, meta: { source, model, hasFeet, hasWorld } }
//     進：meta { source: 'mediapipe'（預設）| 'halpe26' | 'coco17', model }
//         frames：[{ t, tv, lm: N×[x, y, 分數] | null, … }]，x、y 是分析解析度的像素；mediapipe 是 v1 的影格（33×[x, y, z, vis]）
//     出：frames 一律是 v1 的影格 { t, tv, lm: 33×[x, y, z, vis] | null, world }；mediapipe 原樣傳回同一個陣列。
//   來源沒有的點：可見度 0；座標放在最近的已知點上（避免 NaN 流進不看可見度的 v1 計算），不可以拿來量任何東西。
//   目前只有 mediapipe 會用到；RTMPose 的可行性研究結論是不採用（docs/sprint/POSE_FEASIBILITY.md），轉接留著是為了來源可以抽換。
const COCO = { 0: 0, 2: 1, 5: 2, 7: 3, 8: 4, 11: 5, 12: 6, 13: 7, 14: 8, 15: 9, 16: 10, 23: 11, 24: 12, 25: 13, 26: 14, 27: 15, 28: 16 };   // 33 點編號 → 來源編號
// 33 點裡來源沒有的點 → 座標借用哪一點（33 點編號）
const NEAR = { 1: 2, 3: 2, 4: 5, 6: 5, 9: 0, 10: 0, 17: 15, 19: 15, 21: 15, 18: 16, 20: 16, 22: 16, 29: 27, 31: 27, 30: 28, 32: 28 };

export const POSE_SOURCES = {
  mediapipe: { n: 33, hasFeet: true, map: null },
  // Halpe-26：0–16 同 COCO；20／21 左右腳大腳趾、24／25 左右腳跟（17 頭頂、18 頸、19 髖中點、22／23 小腳趾用不到）
  halpe26: { n: 26, hasFeet: true, map: { ...COCO, 29: 24, 30: 25, 31: 20, 32: 21 } },
  coco17: { n: 17, hasFeet: false, map: COCO },
};

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

function convert(lm, src, name) {
  if (lm.length !== src.n) throw new Error(`「${name}」的影格應該有 ${src.n} 個關節點，收到 ${lm.length} 個`);
  const out = new Array(33);
  for (const [to, from] of Object.entries(src.map)) { const p = lm[from]; out[to] = [p[0], p[1], 0, clamp01(p[2])]; }
  for (let i = 0; i < 33; i++) if (!out[i]) { const p = out[NEAR[i]]; out[i] = [p[0], p[1], 0, 0]; }
  return out;
}

export function normalizePose(frames, meta = {}) {
  const source = meta.source ?? 'mediapipe', model = meta.model ?? null;
  const src = Object.prototype.hasOwnProperty.call(POSE_SOURCES, source) ? POSE_SOURCES[source] : null;
  if (!src) throw new Error(`沒有「${source}」的姿勢轉接`);
  if (!src.map) return { frames, meta: { source, model, hasFeet: src.hasFeet, hasWorld: frames.some(f => f.world != null) } };
  return {
    frames: frames.map(f => ({ ...f, lm: f.lm ? convert(f.lm, src, source) : null, world: null })),
    meta: { source, model, hasFeet: src.hasFeet, hasWorld: false },
  };
}
