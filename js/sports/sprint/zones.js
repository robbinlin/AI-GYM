// 短跑 v2：通過標記的時刻、分段、飛行區。純函式。歸屬：P3（docs/sprint/SPEC_V2.md 6.2 的 splitSeg／splitStart／flyTime／flySpeed）。
//   com：comSeries 的結果加上 comSpeed 的 { xM, v, vErr, sdM }（comSpeed 是 null 時這幾項是 null）
//   crossings(com, calib, markers) → [{ m, t, sdX（公尺：這個標記位置與質心位置的誤差）, v（通過時的速度） }]，依 m 由小到大；沒有通過 → t: null
//   splits(cross, o) → [{ m, fromStart: est, segment: est }]，和 cross 一樣長；第一個標記的 segment 沒有值。o：{ tStart（第一個動作的時刻 | null）, fps, calib }
//   flyZone(cross, com, o) → null（不是兩個標記都通過）或 { lengthM, time: est, speed: est, vEntry: est, vExit: est, accelerating: true | false | null }。o：{ fps, calib }
import { est, propagate } from '../shared/estimate.js';
import { UNCERT_DEFAULTS } from './uncert.js';

export const ZONE_DEFAULTS = {     // 全部「暫定」
  crossFrames: 0.3,                // 一次通過的時刻誤差 ＝ 0.3 ÷ fps（6.2 的式子；兩格之間線性內插，所以比 0.5 格小）
  firstMoveSd: 0.043,              // 秒；第一個動作的時刻：慢慢起動時偏晚 0.02–0.06 秒（TEST_REPORT 第 6 節；均勻分布的均方根 0.042）⊕ 其餘情況的 0.01
  accelMin: 0.3,                   // m/s；區尾 − 區頭超過這個值、而且超過兩者合併的 ± 才說「還在加速」（第 2 節）
};
const fin = Number.isFinite;
const err = (sd) => ({ value: 0, sd });
const NO_CROSS = '質心沒有通過這個標記，或通過時看不清楚';
const none = (reason) => est(null, null, { noValueReason: reason });

export function crossings(com, calib, markers) {
  const ms = [...new Set((markers || []).map(p => p.m).filter(fin))].sort((a, b) => a - b);
  const { t, xM, v } = com ?? {};
  const xs = xM ? xM.filter(fin) : [];
  const sgn = Math.sign(xs[xs.length - 1] - xs[0]) || 1;                      // 公尺變大或變小的方向
  return ms.map(m => {
    const miss = { m, t: null, sdX: null, v: null };
    if (!xs.length || !calib?.toM) return miss;
    // 最後一次從這一側到另一側（起跑前靜止時，質心可能在標記附近因為雜訊來回）；只看相鄰兩格都有值的地方
    let i = xM.length - 1;
    for (; i > 0; i--) { const a = (xM[i - 1] - m) * sgn, b = (xM[i] - m) * sgn; if (a < 0 && b >= 0) break; }
    if (i <= 0) return miss;
    const u = (m - xM[i - 1]) / (xM[i] - xM[i - 1]);
    const vc = v ? v[i - 1] + (v[i] - v[i - 1]) * u : NaN;
    // 點選誤差換成這個標記位置的公尺；和質心位置的系統誤差合併
    const p = markers.find(q => q.m === m);
    const mPerPx = Math.abs(calib.toM(p.x + 0.5, p.y) - calib.toM(p.x - 0.5, p.y));
    const sdX = com.sdM != null ? propagate((a, b) => a + b, [err(UNCERT_DEFAULTS.clickPx * mPerPx), err(com.sdM)]).err : NaN;
    return { m, t: t[i - 1] + (t[i] - t[i - 1]) * u, sdX: fin(sdX) ? sdX : null, v: vc > 0 ? vc : null };
  });
}

/** 平面誤差（跑者不在標記那個平面上）的相對值，σ_plane。校正沒有給這一項 → NaN：± 算不出來，數字就不顯示，不默默當成 0。 */
const planeRel = (calib) => (fin(calib?.parts?.plane) ? calib.parts.plane : NaN);
/**
 * 兩個標記之間的時間（秒，一定是正的）與 ±：
 *   σ_t² ＝ (σ_x1 ÷ v1)² ＋ (σ_x2 ÷ v2)² ＋ (σ_plane·距離 ÷ v)² ＋ 2(0.3 ÷ fps)²，σ_plane ＝ σ_Δz ÷ D
 */
function between(a, b, { fps, calib }) {
  const L = Math.abs(b.m - a.m), plane = planeRel(calib);
  const s = b.t >= a.t ? 1 : -1, vm = (a.v + b.v) / 2;
  const known = [a.sdX, b.sdX, a.v, b.v, plane, fps].every(q => fin(q) && q !== null);
  const inputs = {
    t1: { value: a.t, sd: ZONE_DEFAULTS.crossFrames / fps, label: `通過 ${a.m} m`, unit: '秒' }, t2: { value: b.t, sd: ZONE_DEFAULTS.crossFrames / fps, label: `通過 ${b.m} m`, unit: '秒' },
    x1: { ...err(a.sdX), label: '第一個標記與質心的位置誤差', unit: 'm' }, x2: { ...err(b.sdX), label: '第二個標記與質心的位置誤差', unit: 'm' },
    plane: { ...err(plane), label: '跑者不在標記平面上（相對誤差）' },
  };
  const time = (o) => s * (o.t2 - o.t1) + o.x2 / b.v - o.x1 / a.v + o.plane * L / vm;
  return { L, inputs, time, known };
}

export function splits(cross, { tStart, fps, calib } = {}) {
  const P = ZONE_DEFAULTS;
  return cross.map((c, i) => {
    let segment = none('第一個標記沒有前一段'), fromStart = none(c.t == null ? NO_CROSS : '影片裡找不到第一個動作');
    const prev = cross[i - 1];
    if (prev) {
      if (c.t == null || prev.t == null) segment = none(NO_CROSS);
      else {
        const b = between(prev, c, { fps, calib }), r = propagate(b.time, b.inputs);
        segment = est(r.value, b.known ? r.err : NaN, { inputs: b.inputs, formula: '質心通過相鄰兩個標記的時間差' });
      }
    }
    if (c.t != null && fin(tStart)) {
      // 平面誤差讓「看起來通過」的位置往外或往內移：移動量 ＝ σ_plane × 標記離鏡頭正對處的距離，用離標記範圍中點的距離代替
      const plane = planeRel(calib), far = Math.abs(c.m - (cross[0].m + cross[cross.length - 1].m) / 2);
      const inputs = {
        t: { value: c.t, sd: P.crossFrames / fps, label: `通過 ${c.m} m`, unit: '秒' }, t0: { value: tStart, sd: P.firstMoveSd, label: '第一個動作', unit: '秒' },
        x: { ...err(c.sdX), label: '標記與質心的位置誤差', unit: 'm' }, plane: { ...err(plane), label: '跑者不在標記平面上（相對誤差）' },
      };
      const r = propagate((o) => o.t - o.t0 + o.x / c.v + o.plane * far / c.v, inputs);
      const known = [c.sdX, c.v, plane, fps].every(q => q !== null && fin(q));
      fromStart = r.value > 0 ? est(r.value, known ? r.err : NaN, { inputs, formula: '質心通過標記的時刻 − 第一個動作的時刻' }) : none('質心在第一個動作之前就已經過了這個標記');
    }
    return { m: c.m, fromStart, segment };
  });
}

export function flyZone(cross, com, { fps, calib } = {}) {
  if (cross.length < 2) return null;
  const a = cross[0], b = cross[cross.length - 1];
  if (a.t == null || b.t == null || a.t === b.t) return null;
  const z = between(a, b, { fps, calib }), r = propagate(z.time, z.inputs);
  const time = est(r.value, z.known ? r.err : NaN, { inputs: z.inputs, formula: '質心通過兩個標記的時間差' });
  const lengthSd = calib?.kind === 'preset' ? UNCERT_DEFAULTS.presetM : UNCERT_DEFAULTS.tapeM;
  const si = { ...z.inputs, L: { value: z.L, sd: lengthSd, label: '區長', unit: 'm' } };
  const q = propagate((o) => o.L / z.time(o), si);
  const speed = est(q.value, z.known ? q.err : NaN, { inputs: si, formula: '區長 ÷ 飛行區時間' });
  // 區頭、區尾的質心速度：先通過的是區頭
  const at = (c) => {
    const { t, v, vErr } = com; if (!v || !vErr) return none();
    let i = 1; while (i < t.length - 1 && t[i] < c.t) i++;
    const u = (c.t - t[i - 1]) / (t[i] - t[i - 1]), mix = (w) => w[i - 1] + (w[i] - w[i - 1]) * u;
    return est(mix(v), mix(vErr), { formula: '質心速度曲線在這個時刻的值' });
  };
  const [vEntry, vExit] = a.t < b.t ? [at(a), at(b)] : [at(b), at(a)];
  let accelerating = null;
  if (vEntry.err != null && vExit.err != null && vEntry.value != null && vExit.value != null) {
    const d = propagate((x, y) => y - x, [{ value: vEntry.value, sd: vEntry.err }, { value: vExit.value, sd: vExit.err }]);
    accelerating = d.value > ZONE_DEFAULTS.accelMin && d.value > d.err;
  }
  return { lengthM: z.L, time, speed, vEntry, vExit, accelerating };
}
