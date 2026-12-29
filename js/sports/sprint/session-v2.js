// 短跑 v2 的總入口：正規化姿勢 → 校正 → v1 分析（找觸地）→ 用觸地重新校正 → 逐步、角度、兩腳差、質心、分段、飛行區 → 閘門 → 合理性檢查。純函式。
// 規格：docs/sprint/SPEC_V2.md 第 10 節（資料契約）。歸屬：P0；P1–P3 只換自己的模組，不改這個檔。
//
// 三條規則：
//   1. 模組回傳的是還沒遮蔽的 est；這裡是唯一遮蔽的地方（gateEst）。不顯示的數字在回傳的物件裡就沒有，不只是畫面不畫。
//   2. v1 的偵測細節（internal、det）與 calib.v1Ground 只在這個函式裡用，不回傳。
//   3. 文字也算：v1 的說明裡有它自己算的步頻，也會提到這一版不給的數字，一律經過 texts.js 才放進結果（base 裡的步頻那一則也是）。拒絕的原因也算；base.refused 是 v1 的原文，介面與輸出都不讀。
import { median } from '../../core/signal.js';
import { analyzeSprint } from './session.js';
import { gateInfo, gateEst, hiddenEst, fpsBand, MIN_PER_FOOT } from './gates.js';
import { normalizePose } from './pose-source.js';
import { buildCalib } from './calib.js';
import { MODES, modeRefusal } from './modes.js';
import { footSigma, keypointSigma, eventEdge, eventInputs, startEdges } from './uncert.js';
import { strideMetrics, strideSummary, startMetrics, NO_OFF_TEXT } from './stride.js';
import { anglesAt, ANGLE_KEYS } from './angles.js';
import { asymmetry } from './asym.js';
import { comSeries, comSpeed } from './com.js';
import { crossings, splits as splitTimes, flyZone } from './zones.js';
import { sanityCheck } from './sanity.js';
import { problemText, problemTexts, refusalText } from './texts.js';
import { est } from '../shared/estimate.js';

export const ALGO = 'sprint-2';
const ANGLE_GATE = { trunk: 'angTrunk', thigh: 'angThigh', shank: 'angShank', knee: 'angKnee', hip: 'angHip' };
const ASYM_GATE = { contact: 'asymTime', flight: 'asymTime', stepTime: 'asymTime', length: 'asymLength' };
const START_GATE = { tFirstMove: 'startClear', tRearOff: 'startClear', tFrontOff: 'startClear', clearanceSec: 'startClear', vAtClear: 'comSpeed', trunkAtClear: 'angTrunk', firstStepM: 'length', lineToFirstM: 'length' };
const fin = Number.isFinite;

/** 模式代碼；v1 的 'fly' 讀成 'pass'。 */
export function modeOf(m) {
  const id = m == null ? 'start' : m === 'fly' ? 'pass' : m;
  if (!Object.prototype.hasOwnProperty.call(MODES, id)) throw new Error(`沒有「${m}」這個模式`);
  return id;
}
/** 線性內插；範圍外或旁邊沒有值 → NaN。 */
const at = (ts, vs, tt) => {
  if (!(tt >= ts[0] && tt <= ts[ts.length - 1])) return NaN;
  let i = 0; while (i + 2 < ts.length && ts[i + 1] < tt) i++;
  if (ts.length < 2) return vs[0];
  return vs[i] + (vs[i + 1] - vs[i]) * (tt - ts[i]) / (ts[i + 1] - ts[i]);
};
/** 最長的一段連續有值的時間（秒）。 */
const longestRun = (ts, vs) => { let best = 0, a = -1; for (let i = 0; i < ts.length; i++) { if (!fin(vs[i])) { a = -1; continue; } if (a < 0) a = i; best = Math.max(best, ts[i] - ts[a]); } return best; };

/**
 * frames：姿勢來源的影格。opts：v1 的 { mode, markers, heightM, fps, width, cam, edits, tier, params }，加上
 *   { pose: { source, model }, preset, D: { value, sd } | null（鏡頭距離，公尺）, wide（用了超廣角） }；markers 的放法欄位見 calib.js。
 *   edits.add 的每一項可以有 offSet: true（使用者標過離地時刻）；沒有的話 tOff 只是 v1 需要的佔位，v2 不給觸地、騰空、支撐比例、騰空÷觸地。
 */
export function analyzeSprintV2(frames, opts = {}) {
  const mode = modeOf(opts.mode);
  const width = opts.width ?? 1280, markers = opts.markers?.length ? opts.markers : null;
  const src = normalizePose(frames || [], opts.pose || {});
  const F = src.frames;
  const calibArgs = { markers, preset: opts.preset ?? null, heightM: opts.heightM, frames: F, width, D: opts.D ?? null, wide: !!opts.wide };
  const gate0 = { source: src.meta.source, tier: opts.tier };

  const calibrate = (det) => {
    const c = buildCalib({ ...calibArgs, det });
    // 身高換算還沒有通過真實影片的門檻：連 v1 那份結果也不給長度
    const h = c.kind === 'height' ? gateInfo('heightScale', gate0) : null;
    return h?.level === 'hidden' && !c.noLength ? { ...c, ok: false, noLength: { id: 'height_hidden', text: h.reason } } : c;
  };
  const runV1 = (c) => {
    let ground = c.v1Ground || undefined;
    if (c.noLength && (ground || markers?.length >= 2)) ground = { warnings: c.warnings, ...ground, ok: false, groundY: ground ? ground.groundY : c.groundY };
    return analyzeSprint(F, {
      mode: mode === 'start' ? 'start' : 'fly', markers, heightM: c.kind === 'height' ? undefined : opts.heightM, fps: opts.fps, width: opts.width, cam: opts.cam,
      edits: opts.edits, tier: opts.tier, params: opts.params, ground, keepDet: true,
    });
  };

  const full = opts.tier === 'full';
  const pose = { ...src.meta, sigmaKpPx: null };
  const publicQuality = (q) => (q ? { ...q, problems: problemTexts(q.problems, full) } : {});
  const publicCalib = ({ v1Ground, ...c }) => ({ ...c, warnings: problemTexts(c.warnings, full), noLength: c.noLength && (problemText(c.noLength, full) ?? c.noLength) });
  const refusedResult = (refused, calib, base) => ({ v: 2, ok: false, refused: refusalText(refused, full), mode, base, pose, calib: publicCalib(calib), steps: [], asym: null, com: null, splits: [], fly: null, start: null, sanity: [], summary: null, quality: { algo: ALGO, ...publicQuality(base?.quality) } });

  let calib = calibrate(null);
  let v1 = null;
  if (src.meta.hasFeet) {
    v1 = runV1(calib);
    if (v1.ok) {
      calib = calibrate({ ...v1.internal.det, contacts: v1.internal.contacts });
      if (calib.v1Ground || calib.noLength) v1 = runV1(calib);
    }
  }
  const { internal = null, det: _det, ...base0 } = v1 || {};
  const base = v1 ? base0 : null;                       // 沒有腳點的姿勢來源：沒有 v1 的結果，也沒有步
  // base 和 v1 相同，只有一個例外：說明文字裡的步頻（v1 的數字，沒有經過閘門）
  if (base?.quality) base.quality = { ...base.quality, problems: base.quality.problems.map(p => (p.id === 'freq' ? problemText(p, full) : p)) };
  if (base && !base.ok) return refusedResult(base.refused, calib, base);
  const no = modeRefusal(mode, calib, F);
  if (no) return refusedResult(no, calib, base);

  const ts = F.map(f => f.t);
  const fps = base?.quality.fpsEff ?? opts.fps ?? 1 / median(ts.slice(1).map((t, i) => t - ts[i]));
  const det = internal?.det ?? null;
  // 使用者自己定的時刻：手動新增的、往前往後挪過的
  const byHand = (c) => {
    if (c.added) { const a = opts.edits?.add?.find(x => x.tTouch === c.tTouch); return { manual: { td: true, to: true }, noOff: !a?.offSet }; }
    const s = opts.edits?.shift?.[c.index]; return s ? { manual: { td: !!s.dTouch, to: !!s.dOff } } : {};
  };
  const contacts = (internal?.contacts ?? []).map(c => ({ ...c, ...byHand(c), footSd: footSigma(c, det), edge: eventEdge(c, det, fps) }));
  const E = eventInputs(contacts, fps);
  pose.sigmaKpPx = contacts.length ? keypointSigma(contacts, det) : null;
  const lengthOk = calib.ok && !calib.noLength && !(base ? base.quality.cameraMoving : opts.cam?.known && opts.cam.moving);
  const useCalib = lengthOk ? calib : null;
  const relAt = (...xs) => { const r = xs.filter(fin).map(x => calib.scaleRel(x)); return r.length ? Math.max(...r) : NaN; };   // 有一個 NaN 就是 NaN
  const ctx = { ...gate0, fps, mode, feetOk: base?.quality.footsOk, scaleKind: lengthOk ? calib.kind : 'none', scaleRel: lengthOk ? relAt(...contacts.map(c => c.xPx)) : NaN };
  const gate = (key, e, extra) => gateEst(key, { ...ctx, ...extra }, e);

  // 質心
  const px = comSeries(F, { fps });
  const fx = px.x.filter(fin);
  const dirSign = base?.dirSign ?? (Math.sign(fx[fx.length - 1] - fx[0]) || 1);
  const stepSec = contacts.length > 1 ? median(contacts.slice(1).map((c, i) => c.tTouch - contacts[i].tTouch)) : null;
  const sp = useCalib ? comSpeed(px, useCalib, { stepSec, fps, dirSign }) : null;
  const com1 = { ...px, xM: sp?.xM ?? null, v: sp?.v ?? null, vErr: sp?.vErr ?? null, sdM: sp?.sdM ?? null };
  const comCtx = { durSec: sp ? longestRun(px.t, sp.v) : 0 };
  const comGate = gateInfo('comSpeed', { ...ctx, ...comCtx });
  const comShown = comGate.level !== 'hidden' && !!sp;
  const com = { ...px, xM: comShown ? sp.xM : null, v: comShown ? sp.v : null, vErr: comShown ? sp.vErr : null, level: comShown ? comGate.level : 'hidden', reason: comShown ? '' : comGate.reason || '這支影片量不到這一項' };

  // 逐步：先拿未遮蔽的，算平均與兩腳差，最後才遮蔽
  const strideArgs = { fps, calib: useCalib, bodyX: sp && px.source === 'com' ? (t) => at(px.t, sp.xM, t) : null, bodySd: sp?.sdM ?? null, dirSign, mode, levelFor: () => 'estimate' };
  const rawM = strideMetrics(contacts, strideArgs);
  const foot = (i) => (i % 2 === 0 ? 'A' : 'B');
  const contactGate = gateInfo('contact', ctx);
  const steps = contacts.map((c, i) => {
    const next = contacts[i + 1];
    const here = { scaleRel: lengthOk ? relAt(c.xPx, next?.xPx) : NaN };
    const m = Object.fromEntries(Object.entries(rawM[i]).map(([k, e]) => [k, gate(k, e, here)]));
    const angles = {};
    const sTd = Math.hypot(E.td[i].sd, E.bTD.sd), sTo = Math.hypot(E.to[i].sd, E.bTO.sd);
    for (const [point, t, sigmaT] of [['td', c.tTouch, sTd], ['mid', (c.tTouch + c.tOff) / 2, Math.hypot(sTd, sTo) / 2], ['to', c.tOff, sTo]]) {
      const a = anglesAt(F, det.tracks, t, { calib: useCalib, sigmaKpPx: pose.sigmaKpPx, width, track: c.track >= 0 ? c.track : null, dirSign, fps, point, sigmaT });
      angles[point] = Object.fromEntries(ANGLE_KEYS.map(k => [k, c.noOff && point !== 'td' ? hiddenEst(NO_OFF_TEXT) : gate(ANGLE_GATE[k], a[k], { point })]));
    }
    // 著地、離地時刻本身也是估計值：± 含整支影片共用的形狀偏差。tTouch 只給回放跳轉用，介面與 CSV 的數字一律用 td、to
    const when = (key, value, sd, formula) => gate(key, est(value, sd, { formula }));
    const noOff = c.noOff ? NO_OFF_TEXT : contactGate.level === 'hidden' ? contactGate.reason : null;
    return {
      index: i + 1, contactIndex: c.index ?? null, foot: foot(i), added: !!c.added, tTouch: c.tTouch, tOff: noOff ? null : c.tOff,
      td: when('tdTime', c.tTouch, sTd, '影片裡腳碰到地面的時刻'), to: noOff ? hiddenEst(noOff) : when('toTime', c.tOff, sTo, '影片裡腳離開地面的時刻'), m, angles, flags: [...c.notes],
    };
  });

  // 兩腳差（start 模式一律不給）
  const rawSteps = rawM.map((m, i) => ({ foot: foot(i), m }));
  const rawAsym = mode === 'start' ? null : asymmetry(rawSteps, { mode, minPerFoot: MIN_PER_FOOT, D: calib.D });
  const asym = rawAsym && Object.fromEntries(Object.entries(rawAsym).map(([k, a]) => {
    const n = (f) => rawSteps.filter(s => s.foot === f && fin(s.m[k]?.value)).length;
    const e = gate(ASYM_GATE[k], a.est, { nPerFoot: Math.min(n('A'), n('B')) });
    return [k, { est: e, verdict: e.show || a.verdict === 'few' ? a.verdict : null }];
  }));

  // 起跑、分段、飛行區
  const st = mode === 'start' ? internal?.start ?? null : null;
  const bodyV = sp ? (t) => { const value = at(px.t, sp.v, t); return fin(value) ? { value, sd: at(px.t, sp.vErr, t) } : null; } : null;
  const startArgs = () => {
    const edges = startEdges(st, det, { fps, H: base?.quality.H }), sigmaT = Math.hypot(0.5 / fps, E.bTO.sd, Math.min(edges.front?.tau ?? 0, 0.06));
    const trunk = fin(st.tFrontOff) ? anglesAt(F, det.tracks, st.tFrontOff, { calib: useCalib, sigmaKpPx: pose.sigmaKpPx, width, track: null, dirSign, fps, point: 'to', sigmaT }).trunk : null;
    return { fps, calib: useCalib, bodyV, edges, trunk, landing: contacts[0] ?? null };
  };
  const start = st && Object.fromEntries(Object.entries(startMetrics(st, startArgs())).map(([k, e]) => [k, gate(START_GATE[k], e, { ...comCtx, point: 'to' })]));
  const cross = useCalib && markers ? crossings(com1, useCalib, markers) : [];
  const splits = splitTimes(cross, { tStart: st?.tFirstMove ?? null, fps, calib: useCalib }).map(s => ({ m: s.m, fromStart: gate('splitStart', s.fromStart), segment: gate('splitSeg', s.segment) }));
  const fz = mode === 'flyzone' && useCalib ? flyZone(cross, com1, { fps, calib: useCalib }) : null;
  let fly = null;
  if (fz) {
    const vEntry = gate('comSpeed', fz.vEntry, comCtx), vExit = gate('comSpeed', fz.vExit, comCtx);
    fly = { lengthM: fz.lengthM, time: gate('flyTime', fz.time), speed: gate('flySpeed', fz.speed), vEntry, vExit, accelerating: vEntry.show && vExit.show ? fz.accelerating : null };
  }

  // 摘要
  const nSteps = Math.max(0, contacts.length - 1);
  const S = strideSummary(contacts, strideArgs);
  const mean = (key, k = key, n = nSteps) => gate(key, S[k], { scope: 'mean', n });
  const summary = {
    nContacts: contacts.length, nSteps,
    contact: mean('contact', 'contact', contacts.length), flight: mean('flight'), stepTime: mean('stepTime'), freq: mean('freq'), length: mean('length'), stepSpeed: mean('stepSpeed'), meanSpeed: mean('stepSpeed', 'meanSpeed'),
    lastSpeed: gate('stepSpeed', S.lastSpeed),
    lastSplit: [...splits].reverse().find(s => s.fromStart.show) ?? null,
  };

  const result = { v: 2, ok: true, refused: null, mode, base, pose, calib: publicCalib(calib), steps, asym, com, splits, fly, start, sanity: [], summary, quality: { algo: ALGO, ...publicQuality(base?.quality), fpsEff: fps, fpsBand: fpsBand(fps), scaleRel: fin(ctx.scaleRel) ? ctx.scaleRel : null, lengthOk } };
  result.sanity = sanityCheck(result, { heightM: opts.heightM });
  // 著地間隔不合理：合理性檢查已經說了，資料品質不再說一次
  if (result.sanity.some(s => s.metric === 'freq')) result.quality.problems = result.quality.problems.filter(p => p.id !== 'freq');
  for (const s of result.sanity) if (s.step != null) steps[s.step - 1]?.flags.push(s.id);
  return result;
}
