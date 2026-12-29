// 【樁檔】短跑 v2：姿勢來源的轉接。歸屬：P2（docs/sprint/SPEC_V2.md 第 3 節）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好。
//   normalizePose(frames, meta) → { frames, meta: { source, model, hasFeet, hasWorld } }
//     進：meta { source: 'mediapipe'（預設）| 'halpe26' | 'coco17', model }；frames 是該來源的影格
//     出：frames 一律是 v1 的影格 { t, tv, lm: 33×[x, y, z, vis] | null, world }；mediapipe 要原樣傳回同一個陣列。
//   樁檔只認得 mediapipe；其他來源沒有轉接，直接丟錯，不假裝看得懂。
export function normalizePose(frames, meta = {}) {
  const source = meta.source ?? 'mediapipe';
  if (source !== 'mediapipe') throw new Error(`還沒有「${source}」的姿勢轉接`);
  return { frames, meta: { source, model: meta.model ?? null, hasFeet: true, hasWorld: frames.some(f => f.world != null) } };
}
