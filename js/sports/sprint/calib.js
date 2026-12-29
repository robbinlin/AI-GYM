// 【樁檔】短跑 v2：校正（比例尺、地面線、平面誤差、身高換算）。歸屬：P2（docs/sprint/SPEC_V2.md 第 4 節）。包住 v1 的 ground.js，不改它。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好（找到觸地之前呼叫一次、det 是 null；找到之後帶 det 再呼叫一次）。
//   buildCalib(o) → calib。o：{ markers, preset, heightM, frames, det, width, D, wide }
//     markers：[{ x, y, m, place: 'a'（預設）| 'b' | 'c',  b：xFar, yFar（遠端）, laneWidthM（1.22）,  c：side: 'near' | 'far', offsetM（0.61） }] 或 null
//     preset：TRACK_PRESETS 的 id 或 null；D：{ value, sd } 公尺 或 null；wide：true＝用了超廣角
//     det：null 或 v1 detectContacts 的結果，其中 contacts 換成修正過的觸地
//   calib：{ kind: 'markers' | 'preset' | 'height' | 'none', ok, toM(x, y), toMeters(x), groundY(x), span: [公尺, 公尺] | null, scaleRel(x)（σ_scale 的相對誤差）,
//            parts: { marker, plane, persp, height }（各項的相對誤差，沒有這一項是 null）, yawDeg, D, warnings: [{ id, text, level }],
//            noLength: null | { id, text }（4.7：不給長度的原因）, v1Ground }
//     ok＝false 或 noLength 有值時沒有任何長度；沒有的函式是 null。
//     v1Ground：要餵給 v1 的地面（和 ground.js 的 buildGround 同形狀），session-v2 用完就拿掉。null＝v1 自己用標記算（放法 a，結果和 v1 逐位相同）。
//       kind 是 height 或 none 時可以給 { ok, groundY, … }，讓 v1 用 4.6 的斜線找觸地；ok: false 時 v1 不給長度。
//   fitGroundLine(points) → { a, b, groundY(x) } | null（y = a + b·x）。points：[{ x, y }]
// 樁檔：直接用 v1 的 buildGround；scaleRel 是 NaN（誤差還算不出來），所以閘門會擋下 v2 的所有長度與速度。
import { buildGround } from './ground.js';

export function buildCalib({ markers, preset, heightM, frames, det, width, D, wide } = {}) {
  const base = { scaleRel: () => NaN, parts: { marker: null, plane: null, persp: null, height: null }, D: D ?? null };
  if (!(markers?.length >= 2)) return { ...base, kind: 'none', ok: false, toM: null, toMeters: null, groundY: null, span: null, yawDeg: null, warnings: [], noLength: { id: 'no_scale', text: '沒有比例尺：只有時間類的數字。' }, v1Ground: null };
  const cross = markers.some(m => m.place === 'b');
  const G = buildGround(cross ? markers.map(m => (m.place === 'b' && Number.isFinite(m.xFar) ? { ...m, x: (m.x + m.xFar) / 2, y: (m.y + m.yFar) / 2 } : m)) : markers, width ?? 1280);
  return {
    ...base, kind: preset ? 'preset' : 'markers', ok: G.ok, toM: G.ok ? (x, y) => G.toMeters(x) : null, toMeters: G.ok ? G.toMeters : null, groundY: G.ok ? G.groundY : null,
    span: G.span ?? null, yawDeg: G.impliedYawDeg ?? null, warnings: G.warnings,
    noLength: G.ok ? null : { id: G.error, text: G.warnings[G.warnings.length - 1].text }, v1Ground: cross && G.ok ? G : null,
  };
}
export function fitGroundLine(points) { return null; }
