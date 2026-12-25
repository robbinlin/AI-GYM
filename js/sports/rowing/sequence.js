// 划船機：拉槳「腿 → 背 → 手」與回槳「手 → 背 → 腿」的順序。純函式。
// 規格：docs/rowing/SPEC.md 5.5。
import { idxAt, valueAt } from './metrics.js';

export const SEQ_DEFAULTS = {
  minKneeDeg: 30,     // 膝角總變化 < 30° 不評腿
  minTrunkDeg: 10,    // 軀幹角總變化 < 10° 不評背
  minElbowDeg: 30,    // 肘角總變化 < 30° 不評手
  minFps: 20,         // 有效幀率 < 20 不做順序分析
  earlyFrac: 0.3,     // seatLead：拉槳前 30% 的時間
};

/** 進度序列第一次到 q 的時刻（線性內插），回傳占該階段時間的比例。 */
function crossFrac(ts, ps, q, t0, t1) {
  for (let i = 0; i < ps.length; i++) {
    if (!Number.isFinite(ps[i])) continue;
    if (ps[i] >= q) {
      if (i === 0 || !Number.isFinite(ps[i - 1])) return (ts[i] - t0) / (t1 - t0);
      const f = (q - ps[i - 1]) / Math.max(1e-9, ps[i] - ps[i - 1]);
      return (ts[i - 1] + f * (ts[i] - ts[i - 1]) - t0) / (t1 - t0);
    }
  }
  return NaN;
}
const at = (ts, ps, frac, t0, t1) => {
  const tt = t0 + frac * (t1 - t0);
  for (let i = 1; i < ts.length; i++) if (ts[i] >= tt) { const f = (tt - ts[i - 1]) / Math.max(1e-9, ts[i] - ts[i - 1]); return ps[i - 1] + f * (ps[i] - ps[i - 1]); }
  return ps[ps.length - 1];
};

/**
 * 一槳的順序指標。series：buildSeries；st：{ tCatch, tFinish, tNextCatch }。
 * 回傳 { seq: { legs, back, arms: [t10, t90] | null, backAtLegs50, armsAtLegs50, seatLead, skipped: { legs?, back?, arms? } },
 *        rec: { arms, back, legs, kneeAtHandsPass, skipped } } —— 不評的量是 null，skipped 寫原因。
 */
export function strokeSequence(series, st, o = {}) {
  const P = { ...SEQ_DEFAULTS, ...o };
  const t = series.t;
  const i0 = idxAt(t, st.tCatch), i1 = idxAt(t, st.tFinish), i2 = idxAt(t, st.tNextCatch);
  const v = (arr, tt) => valueAt(series, arr, tt);
  const kC = v(series.knee, st.tCatch), kF = v(series.knee, st.tFinish);
  const trC = v(series.trunk, st.tCatch), trF = v(series.trunk, st.tFinish);
  const eC = v(series.elbow, st.tCatch), eF = v(series.elbow, st.tFinish);
  const kN = v(series.knee, st.tNextCatch), trN = v(series.trunk, st.tNextCatch), eN = v(series.elbow, st.tNextCatch);
  const skipped = {}, rskipped = {};
  const okKnee = series.ankleOk && Math.abs(kF - kC) >= P.minKneeDeg;
  const okTrunk = Math.abs(trC - trF) >= P.minTrunkDeg;
  const okElbow = series.wristOk && Math.abs(eC - eF) >= P.minElbowDeg;
  if (!series.ankleOk) skipped.legs = 'ankle'; else if (!okKnee) skipped.legs = 'small';
  if (!okTrunk) skipped.back = 'small';
  if (!series.wristOk) skipped.arms = 'wrist'; else if (!okElbow) skipped.arms = 'small';
  const ts = t.slice(i0, i1 + 1);
  const prog = (arr, a, b, sign) => arr.slice(i0, i1 + 1).map(x => sign * (x - a) / (sign * (b - a)));
  const pL = okKnee ? prog(series.knee, kC, kF, 1) : null;
  const pB = okTrunk ? series.trunk.slice(i0, i1 + 1).map(x => (trC - x) / (trC - trF)) : null;
  const pA = okElbow ? series.elbow.slice(i0, i1 + 1).map(x => (eC - x) / (eC - eF)) : null;
  const win = (p) => (p ? [crossFrac(ts, p, 0.1, st.tCatch, st.tFinish), crossFrac(ts, p, 0.9, st.tCatch, st.tFinish)] : null);
  const seq = { legs: win(pL), back: win(pB), arms: win(pA), backAtLegs50: null, armsAtLegs50: null, seatLead: null, skipped };
  if (pL) {
    const f50 = crossFrac(ts, pL, 0.5, st.tCatch, st.tFinish);
    if (Number.isFinite(f50)) {
      if (pB) seq.backAtLegs50 = at(ts, pB, f50, st.tCatch, st.tFinish);
      if (pA) seq.armsAtLegs50 = at(ts, pA, f50, st.tCatch, st.tFinish);
    }
  }
  // seatLead：拉槳前 30% 時間內，（座椅位移 − 把手位移）÷ 座椅全程（規格 5.5，修訂見 SPEC 的說明）
  if (series.wristOk) {
    const sS = v(series.seat, st.tCatch), sSF = v(series.seat, st.tFinish), s0 = v(series.s, st.tCatch);
    const te = st.tCatch + P.earlyFrac * (st.tFinish - st.tCatch);
    const seatE = v(series.seat, te), sE = v(series.s, te);
    const seatTot = sSF - sS;
    if (Math.abs(seatTot) > 0.05) seq.seatLead = ((seatE - sS) - (sE - s0)) / seatTot;
  }
  // 回槳：手伸直、背前傾、腿彎曲
  const rts = t.slice(i1, i2 + 1);
  const okKneeR = series.ankleOk && Math.abs(kF - kN) >= P.minKneeDeg;
  const okTrunkR = Math.abs(trN - trF) >= P.minTrunkDeg;
  const okElbowR = series.wristOk && Math.abs(eN - eF) >= P.minElbowDeg;
  if (!series.ankleOk) rskipped.legs = 'ankle'; else if (!okKneeR) rskipped.legs = 'small';
  if (!okTrunkR) rskipped.back = 'small';
  if (!series.wristOk) rskipped.arms = 'wrist'; else if (!okElbowR) rskipped.arms = 'small';
  const rwin = (arr, a, b) => { const p = arr.slice(i1, i2 + 1).map(x => (x - a) / (b - a)); return [crossFrac(rts, p, 0.1, st.tFinish, st.tNextCatch), crossFrac(rts, p, 0.9, st.tFinish, st.tNextCatch)]; };
  const rec = {
    arms: okElbowR ? rwin(series.elbow, eF, eN) : null,
    back: okTrunkR ? rwin(series.trunk, trF, trN) : null,
    legs: okKneeR ? rwin(series.knee, kF, kN) : null,
    kneeAtHandsPass: null, skipped: rskipped,
  };
  // 手腕 x 通過膝 x 的那一刻的膝角
  if (series.wristOk && series.ankleOk) {
    const d = (i) => (series.px.Wx[i] - series.px.Kx[i]) * series.dir;
    for (let i = i1 + 1; i <= i2; i++) {
      const a = d(i - 1), b = d(i);
      if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b <= 0) {
        const f = a / (a - b);
        rec.kneeAtHandsPass = series.knee[i - 1] + f * (series.knee[i] - series.knee[i - 1]);
        break;
      }
    }
  }
  return { seq, rec };
}
