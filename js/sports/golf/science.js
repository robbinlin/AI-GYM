// 高爾夫的運科估計（docs/SPORTS_SCIENCE_SPEC.md B.3）：動力鏈順序與間隔、引導手的峰值速度、（隱藏）骨盆與軀幹峰值角速度、下桿初期分離再增加量。
// 純函式，不碰 DOM。動力鏈的計算在共用的 js/sports/shared/kinseq.js；這裡決定時間窗、哪隻手、比例尺與閘門。
//
//   golfScience(res, { heightM, gates }) → { reps: [{ index, fps, window, kin, seq, handSpeed, segPeakOmega, xStretch }] }
//
// 影格：這一次揮桿所在那一段的 S.world（原生幀率、y 朝上、已經做過 0.05 秒的 Savitzky–Golay 平滑；js/sports/swing/series.js）。
// 時間窗：「下桿開始 → 擊球」＝上桿頂點（TOP）→ 估計擊球（IMP）再加 0.02 秒（擊球是從手的位置推估的，可能比手最快的那一刻早一點）。
// 手：引導手（右手球員是左手）。畫面上的示意球桿只是圖，這裡的任何數字都不用它。
// 拒絕條件（規格 0.2：既有的拒絕規則一條都不放寬）：用和既有指標同一個 evaluate（swing/confidence.js）判
// 人太小、事件信心低、頭腳超出畫面、手動補的、鏡頭在動而且量不準（當成位移類，比較嚴）；另外整段時間窗（頂點 → 擊球）裡
// 用到的關節（左右肩、左右髖、引導手的肘與腕）任何一格可見度 < 0.5 → 被擋住；有內插補上的格 → 有缺格；
// 量不到影片的幀率（只是用影格間隔估計的）→ 時間類的順序與速度都不列。被拒絕時順序與手速都寫「量不到：原因」，信心低。
// 幀率門檻和其他項目一樣容許 0.5 fps 的量測誤差（119.88 當 120）。
import { kinematicSequence, KINSEQ_DEFAULTS } from '../shared/kinseq.js';
import { evaluate, REASON } from '../swing/confidence.js';
import { est, propagate, gateOf } from '../shared/estimate.js';
import { GOLF_GATES } from './gates.js';
import { NOISE_SD } from './metrics.js';

export const HAND_MIN_FPS = 60;
/** 誤差模型（規格 B.3 handSpeed）：比例尺 ±5 %；深度方向低估與平滑壓低峰值合計，扣掉比例尺之後約 ±10 %；身高輸入 ±1 cm。 */
export const HAND_ERR = { scaleRel: 0.05, modelRel: 0.10, heightSd: 0.01 };
export const SEG_OMEGA_REL = 0.25;
export const IMP_PAD_SEC = 0.02, EDGE_SEC = 0.1, XSTRETCH_FRAC = 0.5;
export const HAND_TITLE = '手的峰值速度（不是拍頭／桿頭速度）';
export const FPS_TOL = 0.5;
export const SEQ_MIN_FPS = KINSEQ_DEFAULTS.minFps;
const FPS_UNKNOWN_TEXT = '量不到影片的幀率（只是用影格間隔估計的），時間類的順序與速度不列';
const SEQ_DEF = { key: 'seq', views: ['front', 'side'], events: ['TOP', 'IMP'], joints: [], kind: 'estimate', space: 'world', disp: true };

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).sort((x, y) => x - y); if (!b.length) return NaN; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mid3 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const wrap = (d) => { let x = ((d + 180) % 360 + 360) % 360 - 180; return x; };

/** 世界座標裡的身高（公尺，模型的尺度）：小腿 + 大腿（左右取長的）+ 軀幹 + 肩中點到鼻子 × 1.55，各段取中位數（同 plane.js bodyScale 的 B 法，換成 3D）。 */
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
/** 引導手：右手球員是左手。 */
export const leadHand = (hand) => (hand === 'L' ? 'R' : 'L');

/** 一次揮桿的時間窗（真實秒數）；沒有頂點或擊球 → null。 */
export function golfWindow(rep) {
  const top = rep.events?.TOP, imp = rep.events?.IMP;
  if (!top || !imp || !(imp.t > top.t)) return null;
  return { t0: top.t, t1: imp.t + IMP_PAD_SEC };
}
/** kinseq 用的影格：時間窗前後各多 EDGE_SEC 秒（邊界的微分才有前後格可用）。 */
function framesFor(S, w) {
  const out = [];
  const a = Math.max(0, Math.floor((w.t0 - EDGE_SEC - S.t0) * S.fps)), b = Math.min(S.n - 1, Math.ceil((w.t1 + EDGE_SEC - S.t0) * S.fps));
  for (let i = a; i <= b; i++) out.push({ t: S.t0 + i / S.fps, world: S.gap?.[i] ? null : S.world[i] });
  return out;
}

/** 引導手的峰值速度（m/s）：kinseq 的手腕峰值（模型座標）× 身高 ÷ 模型身高；± 由誤差傳遞算。 */
export function handSpeedEst(kin, { fps, heightM, stature, level }) {
  const note = '量的是引導手的手腕，不是桿頭：球桿沒有被偵測。速度是相對骨盆中點的（模型的 3D 座標以骨盆為原點；邊跑邊打時不含身體本身的移動）。單一鏡頭的深度方向會被低估、平滑會壓低峰值，真正的手速比較可能偏高。';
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
  if (!fin(v) || !fin(stature)) return est(null, null, { level, inputs: {}, missing: [], note, refs, noValueReason: '這一次量不到手腕的速度' });
  const p = propagate(({ v: a, H, U }) => a * H / U, inputs);
  return est(p.value, p.err, { level, inputs, note, refs, formula: '手腕峰值速度 × 身高 ÷ 模型裡的身高' });
}

/** 水平面上的朝向（度；y 朝上，看 x、z）。 */
const yaw = (p, a, b) => Math.atan2(p[b][2] - p[a][2], p[b][0] - p[a][0]) * 180 / Math.PI;
/**
 * 下桿初期肩髖分離再增加量（xStretch，隱藏）：分離角 sep(i) ＝（肩線朝向 − 準備時）−（髖線朝向 − 準備時），
 * 取頂點之後、下桿前 XSTRETCH_FRAC 的時間內 |sep| 的最大值 − 頂點的 |sep|（度）。
 */
export function xStretchOf(S, rep) {
  const ev = rep.events || {};
  if (!ev.TOP || !ev.IMP || !ev.AD) return null;
  const fi = (e) => Math.max(0, Math.min(S.n - 1, Math.round(e.fi ?? (e.t - S.t0) * S.fps)));
  const iAD = fi(ev.AD), iTOP = fi(ev.TOP), iIMP = fi(ev.IMP);
  const p0 = S.world[iAD];
  const sh0 = yaw(p0, 11, 12), hp0 = yaw(p0, 23, 24);
  const sep = (i) => Math.abs(wrap(wrap(yaw(S.world[i], 11, 12) - sh0) - wrap(yaw(S.world[i], 23, 24) - hp0)));
  const top = sep(iTOP);
  let mx = top;
  const end = Math.min(S.n - 1, Math.round(iTOP + (iIMP - iTOP) * XSTRETCH_FRAC));
  for (let i = iTOP; i <= end; i++) mx = Math.max(mx, sep(i));
  return { value: mx - top, top, max: mx };
}

/** 引導手用到的關節：肩、肘、腕。 */
const leadJoints = (lead) => (lead === 'L' ? [11, 13, 15] : [12, 14, 16]);
/**
 * 這一次揮桿的新數字能不能給（見檔頭的拒絕條件）。回傳 { reasons: [代碼…], caps, conf, text }（text：給人看的原因）。
 */
export function rejectsOf(res, r) {
  const seg = res.segments?.[r.seg], S = seg?.S, base = seg?.base || {};
  if (!S) return { reasons: ['event'], caps: [], conf: 'low', text: REASON.event };
  const fps = Math.min(S.fps, res.quality?.fps ?? S.fps);
  const c = { ...base, S, fps, sizeFrac: (base.U ?? NaN) / (base.H || 720), view: res.view?.measured || res.view?.declared, declared: res.view?.declared,
    viewMismatch: res.view?.ok === false, camera: res.quality?.camera, partial: !!r.partial, events: r.events || {}, added: !!r.added, fpsUnknown: res.quality?.fpsMeasured === false };
  const q = evaluate(SEQ_DEF, c, { v: 1 });
  const reasons = [...q.reasons];
  const top = r.events?.TOP, imp = r.events?.IMP;
  if (top && imp) {
    const iOf = (e) => Math.max(0, Math.min(S.n - 1, Math.round(e.fi ?? (e.t - S.t0) * S.fps)));
    const js = [...new Set([11, 12, 23, 24, ...leadJoints(leadHand(res.hand))])];   // 兩肩、兩髖、引導手的肩肘腕
    let hidden = false, gap = false;
    for (let i = iOf(top); i <= iOf(imp); i++) { const p = S.img[i]; if (js.some(j => !(p[j][3] >= 0.5))) hidden = true; if (S.gap?.[i]) gap = true; }
    if (hidden) reasons.push('hidden');
    if (gap) reasons.push('gap');
  }
  if (c.fpsUnknown) reasons.push('fpsUnknown');
  const uniq = [...new Set(reasons)];
  const text = uniq.map(k => (k === 'fpsUnknown' ? FPS_UNKNOWN_TEXT : REASON[k] || k)).join('；');
  return { reasons: uniq, caps: uniq.length ? [] : q.caps, conf: uniq.length ? 'low' : q.conf, text };
}
/** 動力鏈：幀率容許 0.5 fps；幀率不足的說明用整數的門檻。 */
function sequenceOf(S, window, fps, hand) {
  const k = kinematicSequence(framesFor(S, window), { fps, window, hand, minFps: SEQ_MIN_FPS - FPS_TOL });
  if (!k.resolvable && /^幀率不足/.test(k.reason)) k.reason = `幀率不足（每秒 ${Math.round(fps)} 格；要每秒 ${SEQ_MIN_FPS} 格以上），不列順序。相鄰兩段的峰值常只差 20–50 毫秒，要用慢動作拍。`;
  return k;
}

/** 見檔頭。 */
export function golfScience(res, opts = {}) {
  const gates = opts.gates || GOLF_GATES;
  const seqLevel = gateOf(gates, 'seqOrder'), gapLevel = gateOf(gates, 'seqGap'), handLevel = gateOf(gates, 'handSpeed'), omegaLevel = gateOf(gates, 'segPeakOmega'), xsLevel = gateOf(gates, 'xStretch');
  const statureOf = new Map();
  const reps = (res.reps || []).map((r) => {
    const S = res.segments?.[r.seg]?.S;
    const fps = S ? Math.min(S.fps, res.quality?.fps ?? S.fps) : NaN;
    if (S && !statureOf.has(r.seg)) statureOf.set(r.seg, worldStature(S.world.filter((_, i) => !S.gap?.[i])));
    const stature = S ? statureOf.get(r.seg) : NaN;
    const window = golfWindow(r);
    const rj = rejectsOf(res, r);
    let kin = S && window ? sequenceOf(S, window, fps, leadHand(res.hand))
      : { peaks: [], order: null, proximalToDistal: null, gaps: null, resolvable: false, reason: '找不到上桿頂點或擊球，不列順序', ties: [], fps };
    if (rj.reasons.length) kin = { ...kin, resolvable: false, order: null, gaps: null, proximalToDistal: null, ties: [], reason: `量不到：${rj.text}` };
    const om = {};
    for (const seg of ['pelvis', 'trunk']) { const pk = kin.peaks.find(p => p.seg === seg); om[seg] = est(pk ? pk.value : null, pk ? pk.value * SEG_OMEGA_REL : null, { level: omegaLevel, note: '朝向靠模型推估的深度，沒有辦法用手邊的影片檢查', hiddenReason: '要有動作捕捉或慣性感測器的對照資料才打開' }); }
    const xs = S ? xStretchOf(S, r) : null;
    return {
      index: r.index, fps, stature, window, kin, rejects: rj.reasons, conf: rj.conf, caps: rj.caps,
      seq: seqLevel === 'hidden' ? null : { level: seqLevel, gapsShown: gapLevel !== 'hidden' },
      handSpeed: rj.reasons.length ? est(null, null, { level: handLevel, missing: [], noValueReason: `量不到：${rj.text}` }) : handSpeedEst(kin, { fps, heightM: opts.heightM, stature, level: handLevel }),
      segPeakOmega: om,
      xStretch: est(xs ? xs.value : null, xs ? NOISE_SD.xfactor : null, { level: xsLevel, hiddenReason: `量值常只有幾度，小於量測雜訊（${NOISE_SD.xfactor}°）`, note: '誤差用 X-factor 的雜訊下限（metrics.js 的 NOISE_SD.xfactor）' }),
    };
  });
  return { reps, gates };
}
