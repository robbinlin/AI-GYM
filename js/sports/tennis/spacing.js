// 揮拍空間（規格第 7 節）：擊球格附近，持拍手腕在水平面上離軀幹中心多遠，除以軀幹長。
// 量的是手腕，不是擊球點：球拍與球都沒有偵測。單一鏡頭只有從正後方或正前方拍時，橫向距離才在畫面平面內。
// 這個檔案不碰 DOM，可以在 node 裡測。
import { J, sides } from './series.js';
import { sub, mid, horiz, dot, dist, norm, len } from './vec.js';

/** 'off'：不計算、不顯示；'number'：只顯示數字、信心與建議範圍；'classify'：加上太擠／太遠的分類與超標。 */
export const SPACING_MODE = 'number';
export const SPACE_GOAL = [0.65, 1.25];     // 建議範圍（暫定，幾何推導）
export const SPACE_BUFFER = 0.08;            // 門檻 ±0.08 內標「接近門檻」，不算超標
export const SPACE_TYPES = ['forehand', 'backhand1'];
export const SPACE_CLASSIFY_TYPES = ['forehand'];

/** 否決條件的代碼與顯示文字（規格 7.6；順序就是顯示的順序）。 */
export const SPACE_REASON = {
  type: '這種拍型不看這一項',
  angle: '這個拍攝角度量不到（請從正後方拍）',
  fps: '影片幀率太低',
  small: '球員在畫面裡太小',
  hidden: '擊球時手臂或身體被擋住',
  gap: '擊球前後有畫面沒偵測到人',
  partial: '動作沒有完整拍到',
  unstable: '擊球前後手腕位置變化太大',
  range: '數值不合理',
  plane: '3D 估計和畫面對不起來',
};
export const CONF_NAME = { high: '高', mid: '中', low: '低' };
export const CLS_NAME = { tight: '太擠', ok: '適中', far: '太遠' };

const median = (a) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); if (!b.length) return NaN; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const shMidOf = (p) => mid(p[J.lSh], p[J.rSh]);
const hipMidOf = (p) => mid(p[J.lHip], p[J.rHip]);
const center = (p) => mid(shMidOf(p), hipMidOf(p));
const mid2 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** 軀幹長 T：所有偵測到的格（不含內插補上的）的「肩中點到髖中點的 3D 距離」中位數（公尺）。 */
export function trunkLength(S) {
  const out = [];
  for (let i = 0; i < S.n; i++) if (!S.gap || !S.gap[i]) { const p = S.world[i]; out.push(dist(shMidOf(p), hipMidOf(p))); }
  if (!out.length) for (let i = 0; i < S.n; i++) { const p = S.world[i]; out.push(dist(shMidOf(p), hipMidOf(p))); }
  return median(out);
}

/** 擊球方向 f（水平單位向量）：W(c+2) − W(c−3) 的水平分量。和 strokes.js 的 hitDirection 相同。 */
function swingDir(S, c, wr) {
  const a = S.world[Math.max(0, c - 3)][wr], b = S.world[Math.min(S.n - 1, c + 2)][wr];
  const d = horiz(sub(b, a));
  return len(d) > 1e-4 ? norm(d) : [0, 0, -1];
}

/**
 * 算一拍的揮拍空間。
 * ctx：{ hand, type, T（軀幹長）, sourceFps, height（畫面高度，像素）, partial, mode }
 * 回傳 sp：{ side, spread, front, frontLo, frontHi, q, ex, conf, reasons, cls, near, space }
 *   side＝原始值（就算信心低也算，給檢查工具用）；space＝要顯示的值（信心低時是 null）。
 */
export function computeSpacing(S, c, ctx) {
  const { hit } = sides(ctx.hand);
  const T = ctx.T;
  const clampI = (i) => Math.max(0, Math.min(S.n - 1, i));
  const W = (i) => S.world[clampI(i)][hit.wr];
  const f = swingDir(S, c, hit.wr);
  const l = [f[2], 0, -f[0]];
  const d = (i) => horiz(sub(W(i), center(S.world[clampI(i)])));
  const sideAt = (i) => Math.abs(dot(d(i), l)) / T;
  const frontAt = (i) => dot(d(i), f) / T;
  const side = median([sideAt(c - 1), sideAt(c), sideAt(c + 1)]);
  const sides5 = [-2, -1, 0, 1, 2].map(k => sideAt(c + k));
  const spread = Math.max(...sides5) - Math.min(...sides5);
  const fr3 = [-1, 0, 1].map(k => frontAt(c + k));
  const front = frontAt(c), frontLo = Math.min(...fr3), frontHi = Math.max(...fr3);
  const q = Math.abs(f[2]);
  // 畫面一致性：不靠深度的畫面量測 vs 3D 估計在畫面左右方向的分量
  const im = S.img[clampI(c)];
  const ts = [];
  for (let i = c - 5; i <= c + 5; i++) { const p = S.img[clampI(i)]; const a = mid2(p[J.lSh], p[J.rSh]), b = mid2(p[J.lHip], p[J.rHip]); ts.push(Math.hypot(a[0] - b[0], a[1] - b[1])); }
  const Timg = median(ts);
  const imgC = mid2(mid2(im[J.lSh], im[J.rSh]), mid2(im[J.lHip], im[J.rHip]));
  const wc = S.world[clampI(c)];
  const ex = Timg > 1e-6 ? Math.abs((wc[hit.wr][0] - center(wc)[0]) / T - (im[hit.wr][0] - imgC[0]) / Timg) : Infinity;

  const reasons = [];
  if (!SPACE_TYPES.includes(ctx.type)) reasons.push('type');
  if (q < 0.5) reasons.push('angle');
  if (ctx.sourceFps != null && ctx.sourceFps < 24) reasons.push('fps');
  if (ctx.height) {
    const ank = Math.max(im[J.lAnk][1], im[J.rAnk][1]);
    if ((ank - im[J.nose][1]) / ctx.height < 0.12) reasons.push('small');
  }
  let hidden = false;
  for (let i = c - 1; i <= c + 1; i++) { const p = S.img[clampI(i)]; for (const j of [hit.wr, hit.el, J.lSh, J.rSh, J.lHip, J.rHip]) if (!(p[j][3] >= 0.5)) hidden = true; }
  if (hidden) reasons.push('hidden');
  let gap = false;
  if (S.gap) for (let i = c - 2; i <= c + 2; i++) if (S.gap[clampI(i)]) gap = true;
  if (gap) reasons.push('gap');
  if (ctx.partial) reasons.push('partial');
  if (spread > 0.35) reasons.push('unstable');
  if (!Number.isFinite(side) || side < 0.2 || side > 1.7) reasons.push('range');
  if (!(ex <= 0.30)) reasons.push('plane');

  const conf = reasons.length ? 'low' : q >= 0.8 && spread <= 0.20 && ex <= 0.15 ? 'high' : 'mid';
  const mode = ctx.mode || SPACING_MODE;
  let cls = null, near = false;
  if (conf !== 'low') {
    near = Math.abs(side - SPACE_GOAL[0]) <= SPACE_BUFFER || Math.abs(side - SPACE_GOAL[1]) <= SPACE_BUFFER;
    if (mode === 'classify' && SPACE_CLASSIFY_TYPES.includes(ctx.type)) cls = side < SPACE_GOAL[0] ? 'tight' : side > SPACE_GOAL[1] ? 'far' : 'ok';
  }
  return { side, spread, front, frontLo, frontHi, q, ex, conf, reasons, cls, near, space: conf === 'low' ? null : side, dir: f };
}

/** 這一拍的揮拍空間算不算超標（只有分類模式、正拍、信心高、超出緩衝帶才算）。 */
export function spaceFlag(sp, type, mode = SPACING_MODE) {
  return mode === 'classify' && SPACE_CLASSIFY_TYPES.includes(type) && sp && sp.conf === 'high' && sp.space != null && (sp.space < SPACE_GOAL[0] - SPACE_BUFFER || sp.space > SPACE_GOAL[1] + SPACE_BUFFER);
}

/** 約略公分數（只供顯示）。 */
export const spaceCm = (space, T) => (space == null || !Number.isFinite(T) ? null : space * T * 100);
