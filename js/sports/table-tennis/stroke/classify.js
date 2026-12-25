// 拍型（規格 8.4）：正手／反手，以及實驗性的攻球／拉球。純函式。
// 正手／反手：引拍時（擊球前 0.30–0.10 秒）持拍手腕在身體中線的哪一側（沿肩線量，持拍側為正），
// 手腕靠近中線（< 2 cm）時才看擊球前肩線轉動的方向（網球 classify 是轉動優先；桌球在公開影片上重調，見 TEST_REPORT）。不用雙手與過頭的判斷。
// 攻球／拉球：揮拍軌跡仰角 swingAngle 與引拍下沉 dropDepth；門檻是暫定值，沒過驗證門檻前介面不顯示名稱（SHOW_DRIVE_LOOP）。
import { J, sides } from './series.js';
import { sub, mid, horiz, norm, dot, wrapDeg, len, DEG } from './vec.js';
import { shoulderHeading } from './strokes.js';

export const CLASSIFY_TT = {
  sideFrom: 0.30, sideTo: 0.10,   // 引拍時段（擊球前幾秒）
  rotFrom: 0.20,                  // 量肩膀轉動：擊球前 0.20 秒到擊球
  sideMin: 0.02,                  // 引拍時手腕離中線超過這個距離（公尺）就以哪一側為準；更靠中線才看肩膀轉動方向
  rotMin: 12,
  loopAngle: 40, driveAngle: 25,  // 拉球：swingAngle ≥ 40° 且 dropDepth ≥ 0；攻球：swingAngle ≤ 25°
  lowFrom: 0.40,                  // 找引拍最低點：擊球前 0.40 秒內
  after: 0.05,                    // swingAngle 量到擊球後 0.05 秒
};
export const TYPE_NAME = { FH: '正手', BH: '反手' };
export const STYLE_NAME = { drive: '攻球', loop: '拉球', none: '未分類' };
/** 攻球／拉球名稱要不要顯示：公開影片驗證沒過門檻（規格 10.4）前是 false，只顯示 swingAngle 數值。 */
export const SHOW_DRIVE_LOOP = false;

const at = (S, i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
const hipMid = (p) => mid(p[J.lHip], p[J.rHip]);
const shMid = (p) => mid(p[J.lSh], p[J.rSh]);
export const trunkLen = (p) => len(sub(shMid(p), hipMid(p)));

/** 正手／反手。回傳 { hand:'FH'|'BH', side, rot }。 */
export function classifyHand(S, c, hand, o = CLASSIFY_TT) {
  const { hit, off } = sides(hand);
  const f = S.fps;
  const rotRaw = wrapDeg(shoulderHeading(at(S, c)) - shoulderHeading(at(S, c - Math.round(o.rotFrom * f))));
  const rot = hand === 'L' ? -rotRaw : rotRaw;
  let side = 0, cnt = 0;
  for (let i = c - Math.round(o.sideFrom * f); i <= c - Math.round(o.sideTo * f); i++) {
    const p = at(S, i);
    const lat = norm(horiz(sub(p[hit.sh], p[off.sh])));
    side += dot(sub(p[hit.wr], mid(p[hit.sh], p[off.sh])), lat); cnt++;
  }
  side /= Math.max(1, cnt);
  // 公開影片（前側方機位）裡，姿勢模型的深度不穩，肩線方位常常轉反；手腕在哪一側比較可靠，所以先看側邊，靠近中線時才看轉動
  const fore = Math.abs(side) >= o.sideMin ? side > 0 : Math.abs(rot) > o.rotMin ? rot > 0 : side > 0;
  return { hand: fore ? 'FH' : 'BH', side, rot };
}

/**
 * 揮拍軌跡仰角與引拍下沉。引拍最低點：擊球前 lowFrom 秒內持拍手腕最低的那一格。
 * swingAngle：最低點到擊球後 0.05 秒，手腕位移的垂直分量與水平分量的夾角（°，往上為正）。
 * dropDepth：最低點時手腕低於髖中點多少（以軀幹長為單位，低於髖為正）。
 */
export function swingShape(S, c, hand, o = CLASSIFY_TT) {
  const { hit } = sides(hand);
  const f = S.fps;
  let lowI = c, lowY = Infinity;
  for (let i = c - Math.round(o.lowFrom * f); i <= c; i++) { const y = at(S, i)[hit.wr][1]; if (y < lowY) { lowY = y; lowI = i; } }
  const a = at(S, lowI)[hit.wr], b = at(S, c + Math.round(o.after * f))[hit.wr];
  const d = sub(b, a);
  const h = Math.hypot(d[0], d[2]);
  const swingAngle = Math.atan2(d[1], h) * DEG;
  const p = at(S, lowI);
  const tl = trunkLen(p) || 0.5;
  const dropDepth = (hipMid(p)[1] - p[hit.wr][1]) / tl;
  return { swingAngle, dropDepth, lowI };
}

/** 攻球／拉球（實驗性）：拉球＝swingAngle ≥ 40° 且 dropDepth ≥ 0；攻球＝swingAngle ≤ 25°；其餘未分類。 */
export function styleOf(shape, o = CLASSIFY_TT) {
  if (!shape || !Number.isFinite(shape.swingAngle)) return 'none';
  if (shape.swingAngle >= o.loopAngle && shape.dropDepth >= 0) return 'loop';
  if (shape.swingAngle <= o.driveAngle) return 'drive';
  return 'none';
}
