// 網球的運科估計（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3）：動力鏈順序與間隔、手的峰值速度、擊球密度、同一拍型的一致性。
// 純函式，不碰 DOM。動力鏈的計算在共用的 js/sports/shared/kinseq.js；這裡只決定「用哪些影格、哪個時間窗、哪隻手、比例尺」與閘門。
//
//   tennisScience(raw, res, { heightM }) → { fps, strokes: [{ index, window, kin, seq, handSpeed, segPeakOmega }], strokeRate, consist, gates }
//
// 影格：動力鏈要原始取樣的影格（raw.frames，y 朝下的世界座標也可以；kinseq 只看水平面），不是 res.S（已降到 30 fps、5 格平滑）。
// 網球的逐格偵測目前固定每秒取 30 格（js/app/tennis-analyze.js 的 TARGET_FPS），所以真實影片一律「幀率不足」；
// 只有每秒 ≥ 120 格的資料（測試掛鉤餵進來的高幀率 raw）才會列順序。這是刻意的：不放寬規格 B.3 的條件。
// 時間窗：「前揮開始 → 擊球」。前揮開始＝擊球前 0.6 秒到 3 格之間，持拍手腕速度（res.speed，30 fps）最慢的那一格（引拍到底、開始往前揮）；
// 擊球＝res 的擊球格（手腕速度峰值）再加 1 格（30 fps 的一格），因為 30 fps 的峰值格可能比真正的峰值早不到一格。
import { kinematicSequence, KINSEQ_DEFAULTS } from '../shared/kinseq.js';
import { est, propagate, gateOf } from '../shared/estimate.js';
import { TENNIS_GATES } from './gates.js';
import { METRIC, applies } from './metrics.js';
import { FOCUS_METRICS } from './history.js';
import { TYPE_NAME } from './strokes.js';
import { SIGMA0 } from './compare.js';

/** 手速要每秒幾格以上（低於這個，30 fps 的中央差分把手的峰值壓低 15–30 %；tests/unit/tennis-kinseq.test.mjs 量過）。 */
export const HAND_MIN_FPS = 60;
/** 誤差模型（規格 B.3 handSpeed）：比例尺 ±5 %；深度方向低估與平滑壓低峰值合計，扣掉比例尺之後約 ±10 %；身高輸入 ±1 cm。 */
export const HAND_ERR = { scaleRel: 0.05, modelRel: 0.10, heightSd: 0.01 };
export const SEG_OMEGA_REL = 0.25;   // 規格 B.3 segPeakOmega：朝向靠深度，誤差估 ±25 % 以上（隱藏項）
export const CONSIST_MIN = 5;        // 一致性至少要同一拍型 5 拍
export const FWD_SEARCH_SEC = 0.6;   // 前揮開始：擊球前多久之內找手腕最慢的那一格
export const HAND_TITLE = '手的峰值速度（不是拍頭／桿頭速度）';
export const FPS_TOL = 0.5;                       // 和其他幀率門檻一樣容許 0.5 fps（119.88 當 120）
export const SEQ_MIN_FPS = KINSEQ_DEFAULTS.minFps;
/** 一致性用的指標：和既有的兩次對照同一組（history.js 的 FOCUS_METRICS），不含「只列參考」的。 */
export const CONSIST_METRICS = FOCUS_METRICS.filter(k => METRIC[k] && !METRIC[k].refOnly);

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).sort((x, y) => x - y); if (!b.length) return NaN; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mid3 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/**
 * 世界座標裡的身高（公尺，模型的尺度）：小腿 + 大腿（左右取長的）+ 軀幹 + 肩中點到鼻子 × 1.55，各段取中位數。
 * 和 js/sports/swing/plane.js 的 bodyScale（B 法）同一個加法，只是換成 3D 座標（沒有透視縮短）。
 */
export function worldStature(poses) {
  const seg = { shank: [], thigh: [], trunk: [], neck: [] };
  for (const p of poses) {
    if (!p) continue;
    seg.shank.push(Math.max(dist3(p[25], p[27]), dist3(p[26], p[28])));
    seg.thigh.push(Math.max(dist3(p[23], p[25]), dist3(p[24], p[26])));
    const sh = mid3(p[11], p[12]), hp = mid3(p[23], p[24]);
    seg.trunk.push(dist3(sh, hp)); seg.neck.push(dist3(sh, p[0]));
  }
  const v = median(seg.shank) + median(seg.thigh) + median(seg.trunk) + median(seg.neck) * 1.55;
  return fin(v) && v > 0 ? v : NaN;
}

/** 原始影格的實際幀率（相鄰影格時間差的中位數）。 */
export function rawFps(frames) {
  const d = [];
  let prev = null;
  for (const f of frames || []) { if (prev != null && f.t > prev) d.push(f.t - prev); prev = f.t; }
  const m = median(d);
  return fin(m) && m > 0 ? 1 / m : NaN;
}

/** 一拍的時間窗（真實秒數）：前揮開始 → 擊球（再加 30 fps 的一格）。 */
export function strokeWindow(res, s) {
  const S = res.S, sp = res.speed;
  const hi = Math.max(0, s.c - 3), lo = Math.max(0, s.c - Math.round(FWD_SEARCH_SEC * S.fps));
  let bi = hi;
  for (let i = lo; i <= hi; i++) if (sp[i] < sp[bi]) bi = i;
  const tOf = (i) => (S.t0 ?? 0) + i / S.fps;
  return { t0: tOf(bi), t1: tOf(s.c) + 1 / S.fps, iStart: bi };
}

/**
 * 手的峰值速度（m/s）＝ kinseq 的手腕峰值（模型座標）× 身高 ÷ 模型身高。
 * ± 由誤差傳遞算：峰值本身 ±modelRel、模型身高（比例尺）±scaleRel、身高輸入 ±heightSd。沒填身高 →「填身高後顯示」；幀率不足 → 原因。
 */
export function handSpeedEst(kin, { fps, heightM, stature, level }) {
  const note = '量的是手腕，不是拍頭或桿頭：球拍、球桿都沒有被偵測。速度是相對骨盆中點的（模型的 3D 座標以骨盆為原點；邊跑邊打時不含身體本身的移動）。單一鏡頭的深度方向會被低估、平滑會壓低峰值，真正的手速比較可能偏高。';
  const refs = ['手腕的 3D 速度峰值 × 身高比例尺（規格 B.3）'];
  if (!(fps >= HAND_MIN_FPS - FPS_TOL)) return est(null, null, { level, missing: [], note, refs, noValueReason: `幀率不足（每秒 ${Math.round(fps || 0)} 格；要 ${HAND_MIN_FPS} 格以上，否則手的峰值會被明顯壓低）` });
  const pk = kin?.peaks?.find(p => p.seg === 'hand');
  const v = pk ? pk.value : NaN;
  const inputs = {
    v: { label: '手腕峰值速度（模型座標）', value: fin(v) ? v : NaN, sd: fin(v) ? v * HAND_ERR.modelRel : 0, unit: 'm/s', digits: 1 },
    H: { label: '身高', value: fin(heightM) ? heightM : null, sd: HAND_ERR.heightSd, unit: 'm', digits: 2 },
    U: { label: '模型裡的身高', value: fin(stature) ? stature : NaN, sd: fin(stature) ? stature * HAND_ERR.scaleRel : 0, unit: 'm', digits: 2 },
  };
  if (!fin(heightM)) return est(null, null, { level, inputs, missing: ['身高'], note, refs });
  if (!fin(v) || !fin(stature)) return est(null, null, { level, inputs: {}, missing: [], note, refs, noValueReason: '這一拍量不到手腕的速度' });
  const p = propagate(({ v: a, H, U }) => a * H / U, inputs);
  return est(p.value, p.err, { level, inputs, note, refs, formula: '手腕峰值速度 × 身高 ÷ 模型裡的身高' });
}

/** 骨盆、軀幹的峰值角速度（°/s；隱藏項，只給程式與測試）。 */
export function segOmegaEst(kin, level) {
  const out = {};
  for (const seg of ['pelvis', 'trunk']) {
    const pk = kin?.peaks?.find(p => p.seg === seg);
    out[seg] = est(pk ? pk.value : null, pk ? pk.value * SEG_OMEGA_REL : null, { level, note: '朝向靠模型推估的深度，沒有辦法用手邊的影片檢查', hiddenReason: '要有動作捕捉或慣性感測器的對照資料才打開' });
  }
  return out;
}

/** 擊球密度（拍／分）：(拍數 − 1) ÷ 第一拍到最後一拍的時間 × 60。少於 2 拍不顯示。 */
export function strokeRate(res, level = gateOf(TENNIS_GATES, 'strokeRate')) {
  const S = res.S, ts = (res.strokes || []).map(s => (S.t0 ?? 0) + s.c / S.fps).sort((a, b) => a - b);
  const n = ts.length, span = n >= 2 ? ts[n - 1] - ts[0] : NaN;
  const v = n >= 2 && span > 0 ? (n - 1) / span * 60 : null;
  return { ...est(v, 0, { level, noValueReason: '至少要 2 拍才算擊球密度' }), n, span: fin(span) ? span : null };
}

/**
 * 同一拍型 ≥ 5 拍的一致性：各指標的標準差扣掉單一拍的量測雜訊（compare.js 的 SIGMA0）：√(sd² − σ0²)。
 * ± 是標準差本身的抽樣誤差 sd／√(2(n−1)) 傳過去。sd ≤ σ0 時不給數字（「在量測雜訊以內」）。沒有雜訊下限的指標不列。
 */
export function tennisConsistency(res, level = gateOf(TENNIS_GATES, 'consist')) {
  const out = [];
  const byType = {};
  for (const s of res.strokes || []) (byType[s.type] ||= []).push(s);
  for (const [type, list] of Object.entries(byType)) {
    for (const key of CONSIST_METRICS) {
      const m = METRIC[key];
      if (!applies(m.key, type) || !fin(SIGMA0[m.key])) continue;
      // 和既有的對照（compare.js 的 usable）同樣的篩選：不完整的那幾拍不算；揮拍空間要信心不是低
      const vals = list.filter(s => !s.partial && (key !== 'space' || (s.sp && s.sp.conf !== 'low'))).map(s => s.metrics[m.key]).filter(fin);
      const n = vals.length;
      if (n < 2) continue;
      const mean = vals.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
      const s0 = SIGMA0[m.key];
      const row = { type, typeName: TYPE_NAME[type], key: m.key, name: m.name, unit: m.unit, digits: m.digits ?? 0, n, mean, sd, sigma0: s0, below: sd <= s0 };
      if (n < CONSIST_MIN) row.e = est(null, null, { level: 'hidden', hiddenReason: `同一拍型不到 ${CONSIST_MIN} 拍` });
      else if (row.below) row.e = est(null, null, { level, missing: [], noValueReason: '在量測雜訊以內，分不出每拍的差異' });
      else {
        const p = propagate((x) => Math.sqrt(Math.max(0, x * x - s0 * s0)), [{ value: sd, sd: sd / Math.sqrt(2 * (n - 1)) }]);
        row.e = est(p.value, p.err, { level, inputs: { sd: { label: '標準差', value: sd, digits: 1, unit: m.unit }, s0: { label: '雜訊下限', value: s0, digits: 1, unit: m.unit }, n: { label: '拍數', value: n, digits: 0 } }, formula: '√(標準差² − 雜訊下限²)', note: '拍數少時這個數字本身也不穩；雜訊下限是暫定值' });
      }
      out.push(row);
    }
  }
  return out;
}

/** 見檔頭。opts：{ heightM（公尺，選填）, gates（測試用：換一張閘門表） }。 */
export function tennisScience(raw, res, opts = {}) {
  const gates = opts.gates || TENNIS_GATES;
  const fps = rawFps(raw?.frames);
  const frames = (raw?.frames || []).filter(f => f.world);
  const stature = worldStature(res.S.world.filter((_, i) => !res.S.gap?.[i]));
  const seqLevel = gateOf(gates, 'seqOrder'), gapLevel = gateOf(gates, 'seqGap'), handLevel = gateOf(gates, 'handSpeed'), omegaLevel = gateOf(gates, 'segPeakOmega');
  const strokes = (res.strokes || []).map((s) => {
    const window = strokeWindow(res, s);
    const kin = kinematicSequence(frames, { fps, window, hand: res.hand, minFps: SEQ_MIN_FPS - FPS_TOL });
    // 網球的取樣固定每秒 30 格：拍慢動作也不會變，所以說明裡不叫人改拍慢動作
    if (!kin.resolvable && /^幀率不足/.test(kin.reason)) kin.reason = `幀率不足（每秒 ${Math.round(fps)} 格；要每秒 ${SEQ_MIN_FPS} 格以上），不列順序。`;
    return {
      index: s.index, type: s.type, window, kin,
      seq: seqLevel === 'hidden' ? null : { level: seqLevel, gapsShown: gapLevel !== 'hidden' },
      handSpeed: handSpeedEst(kin, { fps, heightM: opts.heightM, stature, level: handLevel }),
      segPeakOmega: segOmegaEst(kin, omegaLevel),
    };
  });
  return { fps, stature, strokes, strokeRate: strokeRate(res, gateOf(gates, 'strokeRate')), consist: tennisConsistency(res, gateOf(gates, 'consist')), gates };
}
