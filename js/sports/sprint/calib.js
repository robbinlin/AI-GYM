// 短跑 v2：校正（比例尺、地面線、平面誤差、身高換算）。純函式。規格：docs/sprint/SPEC_V2.md 第 4 節。包住 v1 的 ground.js，不改它。
//   buildCalib(o) → calib。o：{ markers, preset, heightM, frames, det, width, D, wide }
//     markers：[{ x, y, m, place: 'a'（預設）| 'b' | 'c',  b：xFar, yFar（遠端）, laneWidthM（1.22）,  c：side: 'near' | 'far', offsetM（0.61） }] 或 null
//     preset：TRACK_PRESETS 的 id 或 null；D：{ value, sd } 公尺 或 null；wide：true＝用了超廣角
//       D 是鏡頭到「標記平面」的垂直距離：全部是同一側的 (c) 時＝到那條分道線；其他情況＝到跑者跑的那條線（道中央）。
//     det：null（還沒找觸地）或 v1 detectContacts 的結果，其中 contacts 換成修正過的觸地。session-v2.js 兩種都會呼叫一次。
//   calib：{ kind: 'markers' | 'preset' | 'height' | 'none', ok, toM(x, y), toMeters(x), groundY(x), span: [公尺, 公尺] | null, scaleRel(x)（σ_scale 的相對誤差）,
//            parts: { marker, plane, persp, height }（在誤差最大的著地點上，各項的相對誤差；沒有這一項是 null）, yawDeg（標記隱含的偏轉；身高換算時是體型梯度的）,
//            bodyYaw: { deg, sd } | null（體型梯度，只當檢查）, D: { value, sd, source: 'user' | 'lines' | 'fov' } | null, warnings: [{ id, text, level }],
//            noLength: null | { id, text }（4.7：不給長度的原因）, marks（點選的標記）, width, v1Ground }
//     ok＝false 或 noLength 有值時沒有任何長度；沒有的函式是 null。
//     公尺數：有標記時照標記填的距離；身高換算時沿跑的方向遞增。
//     v1Ground：要餵給 v1 的地面（和 ground.js 的 buildGround 同形狀），session-v2 用完就拿掉。null＝v1 自己用標記算（放法 a，結果和 v1 逐位相同）。
//   fitGroundLine(points, { H, width }) → { a, b, groundY(x) } | null（y = a + b·x）。points：[{ x, y }]
import { linearFit, median, savgol, sgWindowFor, hampel, fillGaps } from '../../core/signal.js';
import { bodyHeightPx } from '../../core/pose-metrics.js';
import { propagate } from '../shared/estimate.js';
import { buildGround, fitProjective1D } from './ground.js';
import { trackFeet } from './contacts.js';
import { UNCERT_DEFAULTS as U } from './uncert.js';
import { SCALE_MAX } from './gates.js';
import { TRACK_PRESETS } from './presets.js';

const D2R = Math.PI / 180, fin = Number.isFinite;
export const CALIB_DEFAULTS = {
  fovDeg: 65,                                   // 手機 1 倍鏡頭的水平視角（假設）
  placeSd: { a: 0.15, b: 0.10, c: 0.20 },       // σ_Δz，公尺（4.1）
  // 腳尖關節點比真正貼地的位置高（或低）多少，公尺（1σ，暫定；沒有真實影片）。放法 (b) 靠腳在畫面上的高低決定跑者踩在橫線的哪裡，
  // 高 2 公分在鏡頭高 1 m、距離 8 m 時等於側向差 0.16 m，而且每條線往同一邊偏，所以算進平面項，不是標記項。
  toeSdM: 0.02,
  offsetM: 0.61, laneWidthM: 1.22,              // 分道線到道中央、分道寬（世界田徑規則的數值，條號待核對）
  yawSdDeg: 3,                                  // 2 個標記時的 σ_ψ
  userDRel: 0.10, fovDRel: 0.20,                // 使用者步測、由視角假設推 D 的相對誤差
  maxOffsetFrac: 0.15,                          // 放法 (c)：Δz ÷ D 超過 → 不給
  // K＝（大腿＋小腿＋軀幹）÷ 身高。【待核對】0.77 是規劃者記得的 Drillis & Contini（Winter 轉引）加總約 0.77–0.78、de Leva 1996 約 0.75–0.79，
  // 都沒有對過原文；而且 MediaPipe 的髖、肩點不是關節中心，真正的 K 要用真實影片量（11.4 的 H 項）。
  K: 0.77, kPersonRel: 0.05, kJointRel: 0.04, heightSdM: 0.01, fitMinRel: 0.02,
  heightMinRel: 0.07,                           // 11.4 的 H 項通過之前，身高換算的 ± 不得小於這個
  bins: 8, quantile: 0.85, minFrames: 30, minCover: 0.4, minHpx: 160, maxEnds: 0.20, maxSpread: 0.06,
};
const C = CALIB_DEFAULTS;
const PART_NAME = { marker: '標記的點選與距離', plane: '跑者和標記不在同一個平面', persp: '鏡頭沒有正對跑道', height: '身高換算' };

const rss = (...v) => Math.sqrt(v.reduce((s, x) => s + (x ?? 0) ** 2, 0));
const quantile = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * q))]; };

/** 4.6 的穩健地面線：8 次反覆加權最小平方；在線上方的點（腳還沒貼地）權重再降低；水平分布 < 20 % 畫面寬時退回水平線。 */
export function fitGroundLine(points, { H, width } = {}) {
  const P = (points || []).filter(p => fin(p?.x) && fin(p?.y));
  if (P.length < 2) return null;
  const xs = P.map(p => p.x), flat = Math.max(...xs) - Math.min(...xs) < 0.2 * (width ?? 0), thr = H > 0 ? 0.01 * H : 2;
  const w = P.map(() => 1);
  let a = 0, b = 0;
  for (let it = 0; it <= 8; it++) {
    let sw = 0, mx = 0, my = 0; P.forEach((p, i) => { sw += w[i]; mx += w[i] * p.x; my += w[i] * p.y; }); mx /= sw; my /= sw;
    let sxx = 0, sxy = 0; P.forEach((p, i) => { sxx += w[i] * (p.x - mx) ** 2; sxy += w[i] * (p.x - mx) * (p.y - my); });
    b = flat || !(sxx > 1e-9) ? 0 : sxy / sxx; a = my - b * mx;
    P.forEach((p, i) => { const r = p.y - (a + b * p.x), h = Math.min(1, thr / Math.max(Math.abs(r), 1e-9)); w[i] = r < 0 ? h ** 3 : h; });   // 畫面 y 往下：r < 0＝在線的上方
  }
  return { a, b, groundY: (x) => a + b * x };
}

/** 低速的腳點（|腳的水平速度| < 0.25 × 髖速）：每格取腳跟、腳尖較低的一點。 */
function slowFeet(frames, H) {
  if (frames.length < 5) return [];
  const t = frames.map(f => f.t), fps = 1 / median(t.slice(1).map((v, i) => v - t[i]));
  const vel = (arr, span) => { const v = fillGaps(hampel(arr, 3, 4, 0.03 * H)).values; return savgol(Array.from(v), sgWindowFor(fps, span), 2, 1, 1 / fps); };
  const vHip = vel(frames.map(f => (f.lm ? (f.lm[23][0] + f.lm[24][0]) / 2 : NaN)), 0.1);
  const out = [];
  for (const T of trackFeet(frames).tracks) {
    if (T.toeX.filter(fin).length < 5) continue;
    const v = vel(T.toeX, 0.04);
    T.toeX.forEach((x, i) => { if (T.vis[i] >= 0.5 && Math.abs(v[i]) < 0.25 * Math.abs(vHip[i])) out.push(T.toeY[i] >= T.heelY[i] ? { x, y: T.toeY[i] } : { x: T.heelX[i], y: T.heelY[i] }); });
  }
  return out;
}

/** 每次觸地的著地點（腳尖的中位數，像素）。手動加的觸地沒有軌跡，不用。 */
function landings(det) {
  return (det?.contacts ?? []).filter(c => c.track >= 0 && c.iStart >= 0 && fin(c.xPx)).map(c => ({ x: c.xPx, y: median(det.tracks[c.track].toeY.slice(c.iStart, c.iEnd + 1)) })).filter(p => fin(p.y));
}
/** 腳的著地連線與它在 x 處的標準誤（像素）。 */
function landingLine(det, frames, H, width) {
  let pts = landings(det);
  if (pts.length < 2) pts = slowFeet(frames, H);
  const L = fitGroundLine(pts, { H, width });
  if (!L) return null;
  const n = pts.length, mx = pts.reduce((s, p) => s + p.x, 0) / n, sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const s = Math.max(0.5, 1.4826 * median(pts.map(p => Math.abs(p.y - L.groundY(p.x)))));
  return { ...L, sd: (x) => s * Math.sqrt(1 / n + (sxx > 0 ? (x - mx) ** 2 / sxx : 0)) };
}

/** 體型大小對畫面 x 的穩健直線：沿 x 分 8 段、每段取第 q 百分位。rows：[{ x, S }]。回傳 { a, b, at(x), seLevel, seB, x0, lo, hi, n（有資料的段數） } | null。 */
function sizeLine(rows, q) {
  if (rows.length < 8) return null;
  const xs = rows.map(r => r.x), lo = Math.min(...xs), hi = Math.max(...xs), bins = Array.from({ length: C.bins }, () => []);
  if (!(hi > lo)) return null;
  for (const r of rows) bins[Math.min(C.bins - 1, Math.floor((r.x - lo) / (hi - lo) * C.bins))].push(r);
  const pts = bins.filter(b => b.length >= 2).map(b => ({ x: median(b.map(r => r.x)), S: quantile(b.map(r => r.S), q) }));
  const n = pts.length; if (n < 4) return null;
  let w = pts.map(() => 1), a, b, mx, sxx, s;
  for (let it = 0; it < 8; it++) {
    const sw = w.reduce((p, v) => p + v, 0); mx = pts.reduce((p, v, i) => p + w[i] * v.x, 0) / sw; const my = pts.reduce((p, v, i) => p + w[i] * v.S, 0) / sw;
    sxx = pts.reduce((p, v, i) => p + w[i] * (v.x - mx) ** 2, 0);
    b = pts.reduce((p, v, i) => p + w[i] * (v.x - mx) * (v.S - my), 0) / sxx; a = my - b * mx;
    const r = pts.map(v => v.S - a - b * v.x);
    s = Math.sqrt(r.reduce((p, v, i) => p + w[i] * v * v, 0) / (n - 2));
    const thr = Math.max(1.5 * 1.4826 * median(r.map(Math.abs)), 1e-6 * my); w = r.map(v => Math.min(1, thr / Math.max(Math.abs(v), 1e-12)));
  }
  return { a, b, at: (x) => a + b * x, seLevel: s / Math.sqrt(n), seB: s / Math.sqrt(sxx), x0: mx, lo, hi, n: bins.filter(v => v.length).length };
}
/**
 * 每格的節段像素長：腿＝大腿＋小腿（看得到的那幾條腿平均）、all＝腿＋軀幹（髖中點→肩中點）。只用可見度 ≥ 0.5 的點。
 * 鏡頭偏了 ψ 時，直的節段放大率 ∝ 1/深度，但沿跑道方向的分量 ∝ 1/深度²（多縮一次）；先把水平分量乘 cos θ ÷ cos(θ + ψ) 補回來，整個長度才會 ∝ 1/深度。
 */
function bodySizes(frames, W, f, psi) {
  const out = [], rho = (x) => { const th = Math.atan((x - W / 2) / f); return Math.cos(th) / Math.cos(th + psi); };
  for (const { lm } of frames) {
    if (!lm) continue;
    const ok = (...ids) => ids.every(i => lm[i][3] >= 0.5), d = (p, q) => Math.hypot((p[0] - q[0]) * rho((p[0] + q[0]) / 2), p[1] - q[1]), mid = (i, j) => [(lm[i][0] + lm[j][0]) / 2, (lm[i][1] + lm[j][1]) / 2];
    const legs = [[23, 25, 27], [24, 26, 28]].filter(ids => ok(...ids)).map(([h, k, a]) => d(lm[h], lm[k]) + d(lm[k], lm[a]));
    if (!legs.length) continue;
    const leg = legs.reduce((s, v) => s + v, 0) / legs.length, hip = mid(23, 24);
    out.push({ x: hip[0], leg, all: ok(11, 12, 23, 24) ? leg + d(hip, mid(11, 12)) : NaN });
  }
  return out;
}
/**
 * 體型梯度（4.2）：1/深度 對畫面 x 是直線，所以 tan ψ = −斜率 × f ÷ S̄（S̄＝畫面中央的大小）。節段長度的水平分量要先知道 ψ 才能補，所以反覆算到不變。
 * key：'leg'（檢查偏轉）| 'all'（身高換算）。回傳 { line（sizeLine 的結果）, rows, psi, deg, sd } | null。
 */
function bodyGradient(frames, W, f, key, q) {
  let psi = 0, out = null;
  for (let it = 0; it < 12; it++) {
    const rows = bodySizes(frames, W, f, psi).filter(r => fin(r[key])).map(r => ({ x: r.x, S: r[key] })), line = sizeLine(rows, q);
    if (!line) return { line: null, rows };
    const S0 = line.at(W / 2), next = Math.max(-0.6, Math.min(0.6, Math.atan(-line.b * f / S0)));
    out = { line, rows, psi: next, deg: next / D2R, sd: line.seB * f / S0 / D2R };
    if (Math.abs(next - psi) < 1e-4) break;
    psi = next;
  }
  return out;
}
/** 只當檢查與 σ_ψ，不修正任何數字（真實影片驗證前）；涵蓋的範圍太小時是 null。 */
function bodyYawOf({ F, W, f }) {
  const g = bodyGradient(F, W, f, 'leg', 0.5);
  return g.line && g.line.n >= 5 && g.line.hi - g.line.lo >= 0.4 * W ? { deg: g.deg, sd: g.sd } : null;
}

export function buildCalib({ markers, preset, heightM, frames, det, width, D, wide } = {}) {
  const W = width ?? 1280, F = frames ?? [], f = (W / 2) / Math.tan(C.fovDeg / 2 * D2R);
  const marks = markers?.length ? markers.map(p => ({ ...p })) : null;
  const H = bodyHeightPx(F);
  const ctx = { W, F, f, H, det: det ?? null, D: D?.value > 0 ? { value: D.value, sd: D.sd > 0 ? D.sd : C.userDRel * D.value, source: 'user' } : null };
  const c = marks ? fromMarkers(marks, preset, ctx) : heightM > 0 ? fromHeight(heightM, ctx) : fromNothing(ctx);
  if (wide) refuse(c, 'wide', '用了超廣角鏡頭：畫面邊緣的變形沒有修正，不給長度與速度。請用 1 倍鏡頭重拍。');
  // σ_scale > 10 %：看所有著地點裡最大的。還沒找到觸地時不知道位置，留到第二次呼叫再判斷。
  const xs = (det?.contacts ?? []).map(p => p.xPx).filter(fin);
  if (c.partsAt) {
    const at = xs.length ? xs : c.refXs, worst = at.reduce((b, x) => (c.scaleRel(x) > c.scaleRel(b) ? x : b), at[0]), r = c.scaleRel(worst);
    c.parts = c.partsAt(worst);
    if (xs.length && !(r <= SCALE_MAX)) {
      const [k, v] = Object.entries(c.parts).reduce((p, q) => (!((q[1] ?? 0) <= (p[1] ?? 0)) ? q : p));
      refuse(c, 'scale', `比例尺估不準（±${fin(r) ? Math.round(r * 100) : '—'} %）。最大的一項是「${PART_NAME[k]}」（±${fin(v) ? Math.round(v * 100) : '—'} %）。`);
    }
  }
  if (c.noLength) { c.ok = false; c.toM = null; c.toMeters = null; c.span = null; }
  if (c.v1Ground) c.v1Ground = { ...c.v1Ground, warnings: c.warnings };
  const { partsAt, refXs, ...out } = c;
  return { ...out, marks, width: W };
}
/** 記下第一個不給長度的原因。 */
function refuse(c, id, text) { if (c.noLength) return; c.noLength = { id, text }; c.warnings = [...c.warnings, { id, level: 'bad', text }]; }

/** 沿地面線的座標（4.2）：畫面上任一點垂直投影到地面線，取垂足的 x，再用地面的 x → 公尺。點在地面線上時就是 toMeters(x)，逐位相同。 */
function alongLine(toMeters, groundY) {
  const y0 = groundY(0), b = groundY(1) - y0, ex = 1 / Math.hypot(1, b), ey = b * ex;
  return (x, y) => toMeters(ex * (x * ex + (y - y0) * ey));
}

// ---- 有標記（4.1–4.4） ----
function fromMarkers(marks, preset, ctx) {
  const { W, F, f, H, det } = ctx, cx = W / 2;
  const tapeSd = preset ? TRACK_PRESETS.find(p => p.id === preset)?.sdM ?? U.presetM : U.tapeM;
  const pl = marks.map(p => (p.place === 'c' ? 'c' : p.place === 'b' && fin(p.xFar) && fin(p.yFar) ? 'b' : 'a'));
  // Δz：跑者比這個標記靠鏡頭多少（公尺）。標記在靠鏡頭那一側的分道線上時，跑者離鏡頭比較遠 → 負
  const dz = marks.map((p, i) => (pl[i] !== 'c' ? 0 : (p.side === 'far' ? 1 : -1) * (p.offsetM > 0 ? p.offsetM : C.offsetM)));
  const warnings = [];
  let noLength = null;
  const line = pl.some(p => p !== 'a') ? landingLine(det, F, H, W) : null;
  // 1. 每個標記換成跑者那條線上的一點
  const pts = marks.map((p, i) => {
    if (pl[i] !== 'b') return { x: p.x, y: p.y, m: p.m, sx: U.clickPx };
    const mid = { x: (p.x + p.xFar) / 2, y: (p.y + p.yFar) / 2, m: p.m, sx: U.clickPx / Math.SQRT2 };
    if (!det || !line) return mid;                     // 還沒找到觸地：先取中點
    const cross = (v) => { const s = (v.a + line.b * v.xn - v.yn) / (v.yf - v.yn - line.b * (v.xf - v.xn)); return { s, x: v.xn + s * (v.xf - v.xn) }; };
    const at = cross({ a: line.a, xn: p.x, yn: p.y, xf: p.xFar, yf: p.yFar });
    // 交點可以在兩端之外（腳踩在分道線外），但離太遠就是點錯：中點和真正的位置會差很多，不給長度
    if (!(at.s >= -1.5 && at.s <= 2.5)) { noLength ??= { id: 'cross_miss', text: `${p.m} m 那條橫線的兩端和跑者的腳對不起來，請檢查兩端有沒有點對。` }; return mid; }
    if (at.s < -0.25 || at.s > 1.25) warnings.push({ id: 'cross_outside', level: 'warn', text: `跑者的腳踩在 ${p.m} m 那條橫線的兩端之外，請確認點的是跑者那一道。` });
    const sd = U.clickPx, sx = propagate(v => cross(v).x, { a: { value: line.a, sd: line.sd(at.x) }, xn: { value: p.x, sd }, yn: { value: p.y, sd }, xf: { value: p.xFar, sd }, yf: { value: p.yFar, sd } }).err;
    return { x: at.x, y: line.groundY(at.x), m: p.m, sx, dy: Math.abs(p.y - p.yFar - line.b * (p.x - p.xFar)) };
  });
  let G = buildGround(pts, W);
  // 2. 鏡頭距離 D：使用者填的 → 兩條橫線 → 比例尺與視角假設
  const dist = ctx.D ?? distFromLines(marks.filter((_, i) => pl[i] === 'b'), G) ?? (G.mPerPxMid > 0 && fin(f * G.mPerPxMid) ? { value: f * G.mPerPxMid, sd: C.fovDRel * f * G.mPerPxMid, source: 'fov' } : null);
  // 3. 平面修正（4.3）：長度乘 (D − Δz) ÷ D。逐個標記做：把它在自己平面上的位置換成跑者平面上同一個公尺數的位置，和「長度乘 k」同義，放法混用也能算
  const cs = pl.includes('c'), uniform = cs && dz.every(z => z === dz[0]);
  const planeD = dz.map(z => (dist ? (uniform ? dist.value : dist.value + z) : NaN));   // 鏡頭到這個標記的平面
  if (cs && G.ok && !noLength) {
    if (!planeD.every(d => d > 0)) noLength = { id: 'no_distance', text: '標記在分道線上，需要鏡頭到標記的距離才能修正，這次算不出來。請填鏡頭距離。' };
    else if (dz.some((z, i) => Math.abs(z) / planeD[i] > C.maxOffsetFrac)) noLength = { id: 'offset', text: `標記離跑者的線太遠（超過鏡頭距離的 ${Math.round(C.maxOffsetFrac * 100)} %），修正不可靠。請把標記放在跑者腳踩的線上，或把鏡頭退後。` };
    else {
      let yaw = G.impliedYawDeg ?? 0;
      for (let it = 0; it < 4 && G.ok; it++) {
        const psi = yaw * D2R;
        const moved = pts.map((p, i) => {
          const k = (planeD[i] - dz[i]) / planeD[i];
          const x = cx + f * Math.tan(Math.atan(Math.tan(Math.atan((p.x - cx) / f) + psi) / k) - psi);
          return { x, y: line ? line.groundY(x) : p.y, m: p.m, sx: p.sx / k };
        });
        G = buildGround(moved, W);
        pts.forEach((p, i) => { p.x2 = moved[i].x; p.y2 = moved[i].y; p.sx2 = moved[i].sx; });
        const next = G.impliedYawDeg ?? 0; if (Math.abs(next - yaw) < 0.01) break; yaw = next;
      }
      for (const p of pts) { p.x = p.x2; p.y = p.y2; p.sx = p.sx2; }
    }
  }
  warnings.unshift(...G.warnings);
  // 4. 體型梯度：檢查偏轉；2 個標記時給 σ_ψ
  const bodyYaw = bodyYawOf(ctx), yawDeg = G.impliedYawDeg ?? null;
  if (G.ok && fin(yawDeg) && bodyYaw && Math.abs(yawDeg - bodyYaw.deg) > 2 * rss(bodyYaw.sd, C.yawSdDeg)) warnings.push({ id: 'yaw_mismatch', level: 'warn', text: `標記表示鏡頭偏了約 ${yawDeg.toFixed(0)}°，跑者的大小變化卻表示約 ${bodyYaw.deg.toFixed(0)}°，兩者對不起來。請檢查標記的距離與位置。` });
  // 5. 誤差：√(標記² + 平面² + 透視²)
  const n = pts.length, sdPsi = Math.max(C.yawSdDeg, bodyYaw ? Math.abs(bodyYaw.deg) : 0, bodyYaw?.sd ?? 0) * D2R;   // 體型梯度只有合成假人的證據：真實影片驗證（11.4 的 C、H）之前只能把 σ_ψ 變大，不能變小
  const plane = dist ? Math.max(...marks.map((p, i) => {
    const toe = pts[i].dy ? C.toeSdM / G.mPerPxMid / pts[i].dy * (p.laneWidthM > 0 ? p.laneWidthM : C.laneWidthM) : 0;      // 像素高度差 ÷ 橫線在畫面上的高度 × 線長
    return rss(C.placeSd[pl[i]], dz[i] * dist.sd / dist.value, toe) / planeD[i];
  })) : NaN;
  const tan = (x) => (x - cx) / f, tanMid = pts.reduce((s, p) => s + tan(p.x), 0) / n, spanM = G.span ? G.span[1] - G.span[0] : NaN;
  const partsAt = (x) => ({ marker: markerRel(pts, tapeSd, x), plane, persp: n === 2 ? 2 * Math.max(Math.abs(tan(x)), Math.abs(tan(x) - tanMid)) * sdPsi : n > 3 ? G.residualCm / 100 / spanM : 0, height: null });
  const usable = G.ok && !noLength;
  const c = {
    kind: preset ? 'preset' : 'markers', ok: usable, toM: usable ? alongLine(G.toMeters, G.groundY) : null, toMeters: usable ? G.toMeters : null, groundY: G.groundY ?? null, span: G.span ?? null,
    scaleRel: G.ok ? (x) => { const p = partsAt(x); return rss(p.marker, p.plane, p.persp); } : () => NaN,
    parts: { marker: null, plane: null, persp: null, height: null }, partsAt: G.ok ? partsAt : null, refXs: pts.map(p => p.x),
    yawDeg, bodyYaw, D: dist, warnings, noLength: null, v1Ground: null,
  };
  if (!G.ok) c.noLength = { id: G.error, text: G.warnings[G.warnings.length - 1].text };
  else if (noLength) refuse(c, noLength.id, noLength.text);
  if (pl.some(p => p !== 'a') && G.groundY) c.v1Ground = { ...G, warnings: c.warnings };
  return c;
}
/** 標記項：把點選的像素誤差與皮尺誤差傳遞到 x 處的局部比例尺。2 個標記時就是 點選 × √2 ÷ 像素跨距 ⊕ 皮尺 ÷ 距離；3 個以上時兩端與外插處比較大。 */
function markerRel(pts, tapeSd, x) {
  const n = pts.length, h = 2;
  const local = (...v) => {
    const xs = v.slice(0, n), ms = v.slice(n);
    if (n === 2) return (ms[1] - ms[0]) / (xs[1] - xs[0]);
    const fit = fitProjective1D(xs, ms); return fit ? (fit(x + h) - fit(x - h)) / (2 * h) : NaN;
  };
  const first = pts.reduce((b, p) => (p.m < b.m ? p : b)).m;
  const r = propagate(local, [...pts.map(p => ({ value: p.x, sd: p.sx })), ...pts.map(p => ({ value: p.m, sd: p.m === first ? 0 : tapeSd }))]);
  return Math.abs(r.err / r.value);
}
/** 兩條橫線反推 D：每條線兩端的水平差換成公尺 ÷ 線長＝tan θ，D＝兩線距離 ÷ (tan θ₁ − tan θ₂)。誤差超過視角假設的 20 % 時不用。 */
function distFromLines(lines, G) {
  if (lines.length < 2 || !G.ok) return null;
  const s = lines.slice().sort((p, q) => p.m - q.m), ends = [s[0], s[s.length - 1]], toM = alongLine(G.toMeters, G.groundY), sd = U.clickPx;
  const calc = (...v) => { const t = ends.map((p, i) => (toM(v[4 * i], v[4 * i + 1]) - toM(v[4 * i + 2], v[4 * i + 3])) / (p.laneWidthM > 0 ? p.laneWidthM : C.laneWidthM)); return (ends[1].m - ends[0].m) / (t[1] - t[0]); };
  const r = propagate(calc, ends.flatMap(p => [p.x, p.y, p.xFar, p.yFar]).map(value => ({ value, sd })));
  return r.value > 0 && r.err / r.value < C.fovDRel ? { value: r.value, sd: r.err, source: 'lines' } : null;
}

// ---- 沒有標記 ----
/** 4.6 的斜線；沒有夠多的低速腳點時是 null。 */
const footLine = ({ F, H, W }) => (H > 0 ? fitGroundLine(slowFeet(F, H), { H, width: W }) : null);
const blank = (kind, ctx) => ({ kind, ok: false, toM: null, toMeters: null, groundY: null, span: null, scaleRel: () => NaN, parts: { marker: null, plane: null, persp: null, height: null }, partsAt: null, refXs: [], yawDeg: null, bodyYaw: null, D: ctx.D, warnings: [], noLength: null, v1Ground: null });
/** 不給長度、但用斜的地面線找觸地：沒有斜線時交給 v1（它自己用水平線）。 */
const lineOnly = (c, line) => { if (line) { c.groundY = line.groundY; c.v1Ground = { ok: false, groundY: line.groundY, warnings: c.warnings }; } return c; };

function fromNothing(ctx) {
  const c = blank('none', ctx);
  c.noLength = { id: 'no_markers', text: '沒有地面標記：只有時間類的數字，沒有步長、速度、分段與著地位置。' };
  c.warnings = [{ ...c.noLength, level: 'info' }];
  return lineOnly(c, footLine(ctx));
}

/** 身高換算（4.5）。 */
function fromHeight(heightM, ctx) {
  const { W, F, f, H, det } = ctx, cx = W / 2, c = blank('height', ctx), line = footLine(ctx);
  const { line: L, rows, psi: psiFit } = bodyGradient(F, W, f, 'all', C.quantile);
  const hip = F.filter(p => p.lm).map(p => (p.lm[23][0] + p.lm[24][0]) / 2).filter(fin);
  const lo = Math.min(...hip), hi = Math.max(...hip), dir = Math.sign(hip[hip.length - 1] - hip[0]) || 1;
  const no = (id, text) => { refuse(c, id, text); return lineOnly(c, line); };
  if (!(H >= C.minHpx)) return no('height_small', `跑者在畫面裡太小（腳踝到鼻子不到 ${C.minHpx} 像素），不能用身高換算。請靠近一點，或放地面標記。`);
  if (rows.length < C.minFrames) return no('height_frames', `看得清楚全身的影格只有 ${rows.length} 格（至少 ${C.minFrames} 格），不能用身高換算。`);
  const cells = new Set(rows.map(r => Math.min(C.bins - 1, Math.floor((r.x - lo) / (hi - lo) * C.bins)))).size / C.bins;
  if (cells < C.minCover || !L) return no('height_cover', '看得清楚全身的影格只涵蓋一小段路，不能用身高換算。');
  const flat = Math.abs(L.b) <= 2 * L.seB, S = flat ? () => L.at(L.x0) : L.at;
  const b = flat ? 0 : L.b;
  if (Math.abs(S(hi) - S(lo)) / S((lo + hi) / 2) > C.maxEnds) return no('height_ends', `跑者在畫面兩端的大小差超過 ${Math.round(C.maxEnds * 100)} %：鏡頭沒有正對跑道，或跑者斜著跑，不能用身高換算。`);
  const res = rows.map(r => r.S / S(r.x)), mid = median(res), spread = 1.4826 * median(res.map(v => Math.abs(v - mid)));
  if (spread > C.maxSpread) return no('height_spread', `身體各節的長度在畫面上跳動太大（±${Math.round(spread * 100)} %），不能用身高換算。`);
  // 局部比例尺：身體的放大率 ∝ 1/深度，沿地面的公尺每像素 ∝ 深度²（ψ＝0 時就是 K × 身高 ÷ S）：
  //   公尺每像素(x) = K × 身高 ÷ S(x) × S(cx) ÷ (S(x)·cos ψ)，tan ψ = −S′ × f ÷ S(cx)。積分後是一次分式，和標記的投影變換同一族。
  const S0 = S(cx), psi = flat ? 0 : psiFit, q = C.K * heightM * S0 / Math.cos(psi);
  // 原點：影片一開始不動時用前腳的腳尖，否則用第一次著地的位置；都沒有就用跑者進入畫面的位置
  const x0 = staticToe(F, H, dir) ?? landings(det)[0]?.x ?? (dir > 0 ? lo : hi);
  const toMeters = (x) => dir * q * (x - x0) / (S(x) * S(x0));
  const ys = F.filter(p => p.lm).flatMap(p => [27, 28, 29, 30, 31, 32].map(i => p.lm[i][1])).filter(fin), low = quantile(ys, 0.95);
  const groundY = line?.groundY ?? (() => low);
  const rel = (x) => {
    const fit = Math.max(C.fitMinRel, rss(L.seLevel, 2 * L.seB * (x - L.x0)) / S(x));      // 斜率的誤差在比例尺裡是兩倍（S 的平方）
    return Math.max(C.heightMinRel, rss(C.kPersonRel, C.kJointRel, C.heightSdM / heightM, fit));
  };
  const mpp = C.K * heightM / S0, note = { id: 'height', level: 'info', text: '比例尺是用身高換算的（沒有地面標記）。' };
  const ends = [toMeters(lo), toMeters(hi)].sort((p, r) => p - r), slope = groundY(1) - groundY(0);
  Object.assign(c, {
    ok: true, toM: alongLine(toMeters, groundY), toMeters, groundY, span: ends, scaleRel: rel, partsAt: (x) => ({ marker: null, plane: null, persp: null, height: rel(x) }), refXs: [lo, hi],
    yawDeg: psi / D2R, bodyYaw: bodyYawOf(ctx), D: ctx.D ?? { value: f * mpp, sd: C.fovDRel * f * mpp, source: 'fov' }, warnings: [note],
    v1Ground: { ok: true, kind: 'height', toMeters, groundY, mPerPxMid: mpp, angleDeg: Math.atan(slope) / D2R, residualCm: null, consistent: null, warnings: [note], lengthConf: 'low', span: ends },
  });
  return c;
}
/** 影片前 0.15 秒髖幾乎不動（起跑前的預備）時，前腳腳尖的 x；否則 null。 */
function staticToe(F, H, dir) {
  const a = F.filter(p => p.lm && p.t <= F[0].t + 0.15);
  if (a.length < 3) return null;
  const hip = a.map(p => (p.lm[23][0] + p.lm[24][0]) / 2);
  if (Math.max(...hip) - Math.min(...hip) > 0.04 * H) return null;
  const toes = [31, 32].map(i => (a.some(p => p.lm[i][3] >= 0.5) ? median(a.map(p => p.lm[i][0])) : NaN)).filter(fin);
  return toes.length ? toes.reduce((p, x) => (x * dir > p * dir ? x : p)) : null;
}
