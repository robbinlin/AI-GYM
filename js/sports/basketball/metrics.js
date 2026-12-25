// 籃球投籃的指標（規格 9.4）：定義與計算。純函式，不碰 DOM。只顯示數字（JUDGE_MODE = 'number'）。
import { J, sides, mid2 } from '../swing/vec.js';
import { ang2, tiltSigned, elevation, P, shMid2, hipMid2, foreshort, segRef } from '../swing/plane.js';
import { handFn, speed2, clampI } from '../swing/events.js';

const both = ['side', 'front'];
const TRUNK = (p) => [shMid2(p), hipMid2(p)];
/** 用到的關節依慣用手而定，定義裡先放右手；compute 會依手換成正確的關節（hidden 檢查在 compute 裡）。 */
export const METRICS = [
  { key: 'kneeDip', name: '下沉時膝蓋', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['DIP'], range: [40, 180] },
  { key: 'spH', name: '定點高度', unit: '倍身高', digits: 3, kind: 'measure', group: 'bkAngle', views: both, events: ['SP'], range: [-0.2, 0.4], disp: true },
  { key: 'spElbow', name: '定點時手肘', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['SP'], range: [20, 180] },
  { key: 'spHold', name: '定點停留', unit: '秒', digits: 2, kind: 'estimate', group: 'bkTime', views: both, events: ['SP', 'REL'], range: [0, 1.5] },
  { key: 'relH', name: '出手高度', unit: '倍身高', digits: 3, kind: 'measure', group: 'bkAngle', views: both, events: ['REL'], range: [0.8, 1.8], disp: true },
  // 出手時手肘：出手瞬間手肘伸得很快（合成資料上約 2000°／秒），出手時刻差 1 格就差十幾度（規格 13.3 R6）→ 信心最多「中」
  { key: 'relElbow', name: '出手時手肘', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['REL'], range: [60, 180], band: [150, 180], maxConf: 'mid' },
  { key: 'relKnee', name: '出手時膝蓋', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['REL'], range: [60, 180] },
  { key: 'armElev', name: '出手時手臂仰角', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['REL'], range: [0, 100] },
  { key: 'trunkREL', name: '出手時軀幹傾斜', unit: '°', digits: 0, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['REL'], range: [-40, 40] },
  { key: 'dtApex', name: '出手相對最高點', unit: '秒', digits: 3, kind: 'estimate', group: 'bkTime', views: both, events: ['REL', 'AP'], range: [-0.4, 0.4] },
  { key: 'relPhase', name: '出手在滯空的位置', unit: '', digits: 2, kind: 'estimate', group: 'bkTime', views: both, events: ['REL', 'TO', 'LD'], range: [-0.3, 1.2], band: [0.3, 0.55] },
  { key: 'jumpH', name: '跳躍高度', unit: '公分', digits: 0, kind: 'measure', group: 'bkTime', views: both, events: ['TO', 'LD'], range: [1, 100] },
  { key: 'drift', name: '落地位置偏移', unit: '倍身高', digits: 3, kind: 'measure', group: 'bkAngle', views: ['side'], events: ['TO', 'LD'], range: [-0.5, 0.5], disp: true },
  { key: 'elbowFlare', name: '手肘外張（正面）', unit: '倍軀幹長', digits: 2, kind: 'measure', group: 'bkAngle', views: ['front'], events: ['SP'], range: [0, 1] },
];
export const METRIC = Object.fromEntries(METRICS.map(m => [m.key, m]));
export const NOISE_SD = { kneeDip: 2, spH: 0.006, spElbow: 3, spHold: 0.03, relH: 0.006, relElbow: 3, relKnee: 2, armElev: 2, trunkREL: 1.5, dtApex: 0.012, relPhase: 0.04, jumpH: 1.5, drift: 0.006, elbowFlare: 0.04 };
/** 一致性主要顯示的項目（規格 9.5）。 */
export const MAIN_CONSISTENCY = ['relH', 'relElbow', 'spH', 'kneeDip', 'relPhase', 'armElev'];

export function shotMetrics(S, rep, c) {
  const ev = rep.events, ex = rep.extra, U = c.U, { hit, off } = sides(ex.hand || c.hand);
  const out = {};
  const fi = (e) => (e ? Math.round(e.fi) : null);
  const iDip = fi(ev.DIP), iSP = fi(ev.SP), iREL = fi(ev.REL);
  const hid = (i, js) => { for (let k = i - 1; k <= i + 1; k++) { const p = P(S, k); for (const j of js) if (!(p[j][3] >= 0.5)) return ['hidden']; } return []; };
  const legOf = (p) => (ang2(p[hit.hip], p[hit.knee], p[hit.ank]) <= ang2(p[off.hip], p[off.knee], p[off.ank]) ? hit : off);
  const legFs = (i, s) => Math.min(foreshort(S, [s.hip, s.knee], i), foreshort(S, [s.knee, s.ank], i));
  const armFs = (i) => Math.min(foreshort(S, [hit.sh, hit.el], i), foreshort(S, [hit.el, hit.wr], i));
  if (iDip != null) { const p = P(S, iDip), s = legOf(p); out.kneeDip = { v: ang2(p[s.hip], p[s.knee], p[s.ank]), frame: iDip, fs: legFs(iDip, s), reasons: hid(iDip, [s.hip, s.knee, s.ank]) }; }
  if (iSP != null) {
    const p = P(S, iSP);
    out.spH = { v: (p[J.nose][1] - p[hit.wr][1]) / U, frame: iSP, reasons: hid(iSP, [hit.wr, J.nose]) };
    out.spElbow = { v: ang2(p[hit.sh], p[hit.el], p[hit.wr]), frame: iSP, fs: armFs(iSP), reasons: hid(iSP, [hit.sh, hit.el, hit.wr]) };
    // 手肘外張（只有正面）：手肘到「肩→腕連線」的橫向距離 ÷ 軀幹長
    const a = p[hit.sh], b = p[hit.wr], e = p[hit.el];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const T2 = segRef(S, TRUNK);
    out.elbowFlare = { v: L > 1e-6 ? Math.abs((b[0] - a[0]) * (a[1] - e[1]) - (a[0] - e[0]) * (b[1] - a[1])) / L / T2 : null, frame: iSP, reasons: hid(iSP, [hit.sh, hit.el, hit.wr]) };
  }
  // 定點停留：SP 前後「手相對肩中點」的速度 < 峰值 15% 的連續時間（跳投時身體還在往上，用相對肩膀的速度才看得出停頓）
  if (iSP != null && iREL != null) {
    const hf = handFn(S, 'one', ex.hand || c.hand);
    const rel = (i) => { const h = hf(i), s = shMid2(P(S, i)); return [h[0] - s[0], h[1] - s[1]]; };
    const v = speed2(S, rel, U), thr = 0.15 * Math.max(...Array.from(v.slice(Math.max(0, iREL - 3), Math.min(S.n, iREL + 4))));
    let a = iSP, b = iSP;
    if (v[iSP] < thr) { while (a > 0 && v[a - 1] < thr) a--; while (b < iREL && v[b + 1] < thr) b++; }
    out.spHold = { v: v[iSP] < thr ? (b - a + 1) / S.fps : 0, frame: iSP, pm: 1 / S.fps };
  }
  if (iREL != null) {
    const p = P(S, iREL), s = legOf(p);
    // 鏡頭的背景位移已經在 session.js 從整段序列扣掉（量得準時）
    if (Number.isFinite(ex.groundY)) out.relH = { v: (ex.groundY - p[hit.wr][1]) / U, frame: iREL, reasons: hid(iREL, [hit.wr]) };
    out.relElbow = { v: ang2(p[hit.sh], p[hit.el], p[hit.wr]), frame: iREL, fs: armFs(iREL), reasons: hid(iREL, [hit.sh, hit.el, hit.wr]) };
    out.relKnee = { v: ang2(p[hit.hip], p[hit.knee], p[hit.ank]), frame: iREL, fs: legFs(iREL, hit), reasons: hid(iREL, [hit.hip, hit.knee, hit.ank]) };
    out.armElev = { v: elevation(p[hit.sh], p[hit.wr]), frame: iREL, fs: armFs(iREL), reasons: hid(iREL, [hit.sh, hit.wr]) };
    out.trunkREL = { v: tiltSigned(hipMid2(p), shMid2(p), ex.hoopSign || 1), frame: iREL, fs: foreshort(S, TRUNK, iREL), reasons: hid(iREL, [J.lSh, J.rSh, J.lHip, J.rHip]) };
  }
  const noJump = { v: null, reasons: ['noJump'], display: '沒有離地' };
  if (!ex.jumped) { out.dtApex = noJump; out.relPhase = noJump; out.jumpH = noJump; out.drift = noJump; return out; }
  if (ev.REL && ev.AP) out.dtApex = { v: ev.REL.t - ev.AP.t, frame: iREL, pm: Math.hypot(ev.REL.pm, ev.AP.pm) };
  if (ev.REL && ev.TO && ev.LD) out.relPhase = { v: (ev.REL.t - ev.TO.t) / (ev.LD.t - ev.TO.t), frame: iREL, pm: Math.hypot(ev.REL.pm, ev.TO.pm) / Math.max(0.05, ev.LD.t - ev.TO.t) };
  if (ex.jump) out.jumpH = { v: ex.jump.heightM * 100, frame: fi(ev.TO), pm: null };
  if (ev.TO && ev.LD) { const a = hipMid2(P(S, fi(ev.TO))), b = hipMid2(P(S, fi(ev.LD))); out.drift = { v: (b[0] - a[0]) / U * (ex.hoopSign || 1), frame: fi(ev.LD) }; }
  return out;
}
export { mid2, clampI };
