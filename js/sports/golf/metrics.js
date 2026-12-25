// 高爾夫的指標（規格 9.7）：定義與計算。純函式，不碰 DOM。所有數值都是「只顯示」（JUDGE_MODE = 'number'）。
// 種類：measure＝量測（畫面）、estimate＝估計（投影轉角、事件推估的時間）、ref＝參考（3D）。
import { J } from '../swing/vec.js';
import { ang2, tiltSigned, P, shMid2, hipMid2, head2, foreshort, segRef, turnRef, turnP, turnGrade, TURN_SMALL } from '../swing/plane.js';
import { median } from '../../core/signal.js';
import { clampI } from '../swing/events.js';
import { secToFrames } from '../swing/series.js';

const TRUNK = (p) => [shMid2(p), hipMid2(p)];
const CORE = [J.lSh, J.rSh, J.lHip, J.rHip];
const HEAD = [J.nose];
const both = ['front', 'side'];
/**
 * 指標定義。group：幀率需求表的鍵；views：適用的視角（front＝正面、side＝後方沿目標線）；events：依賴的事件；
 * range：合理範圍（超出＝range 否決）；band：常見範圍（暫定，只顯示）；disp：位移類（受比例尺與鏡頭影響）。
 */
// 公開影片驗證之後的處理（docs/swing-sports/TEST_REPORT.md，規格 13.4）：
//   maxConf 'mid'＋noCons：重跑（R4）或事件移 1 格（R6）的變化太大 → 信心最多「中」、一致性不列；
//   unverified：可用的實拍片段不到 5 次 → 介面加註「這一項還沒有用實拍影片檢查過」。
export const METRICS = [
  { key: 'tBack', name: '上桿時間', unit: '秒', digits: 2, kind: 'estimate', group: 'gfTempo', views: both, events: ['TA', 'TOP'], joints: [J.lWr, J.rWr], range: [0.3, 2.5], maxConf: 'mid', noCons: true },
  { key: 'tDown', name: '下桿時間', unit: '秒', digits: 2, kind: 'estimate', group: 'gfTempo', views: both, events: ['TOP', 'IMP'], joints: [J.lWr, J.rWr], range: [0.10, 0.70], maxConf: 'mid', noCons: true },
  { key: 'tempo', name: '節奏（上桿：下桿）', short: '節奏', unit: ': 1', digits: 1, kind: 'estimate', group: 'gfTempo', views: both, events: ['TA', 'TOP', 'IMP'], joints: [J.lWr, J.rWr], range: [1.0, 7.0], band: [2.5, 3.5], fmt: 'ratio', maxConf: 'mid', noCons: true },
  { key: 'headUp', name: '頭部往上移動', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: both, events: ['AD', 'IMP'], joints: HEAD, range: [0, 0.3], disp: true, maxConf: 'mid', noCons: true },
  { key: 'headDown', name: '頭部往下移動', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: both, events: ['AD', 'IMP'], joints: HEAD, range: [0, 0.3], disp: true },
  // 正面
  { key: 'headSwayTop', name: '頭部左右移動（頂點）', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfStatic', views: ['front'], events: ['AD', 'TOP'], joints: HEAD, range: [-0.3, 0.3], disp: true, line: 0.06, unverified: true },
  { key: 'headSwayImp', name: '頭部左右移動（擊球）', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: ['front'], events: ['AD', 'IMP'], joints: HEAD, range: [-0.3, 0.3], disp: true, line: 0.06, unverified: true },
  { key: 'hipSwayTop', name: '骨盆左右移動（頂點）', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfStatic', views: ['front'], events: ['AD', 'TOP'], joints: [J.lHip, J.rHip], range: [-0.3, 0.3], disp: true, unverified: true },
  { key: 'hipSwayImp', name: '骨盆左右移動（擊球）', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: ['front'], events: ['AD', 'IMP'], joints: [J.lHip, J.rHip], range: [-0.3, 0.3], disp: true, unverified: true },
  { key: 'shTurn', name: '上桿頂點轉肩', unit: '°', digits: 0, kind: 'estimate', group: 'gfStatic', views: ['front'], events: ['AD', 'TOP'], joints: [J.lSh, J.rSh], range: [0, 160], band: [80, 100], unverified: true },
  { key: 'hipTurn', name: '上桿頂點轉髖', unit: '°', digits: 0, kind: 'estimate', group: 'gfStatic', views: ['front'], events: ['AD', 'TOP'], joints: [J.lHip, J.rHip], range: [0, 120], band: [35, 55], unverified: true },
  { key: 'xfactor', name: 'X-factor 估計', unit: '°', digits: 0, kind: 'estimate', group: 'gfStatic', views: ['front'], events: ['AD', 'TOP'], joints: CORE, range: [-30, 100], unverified: true },
  { key: 'sideTiltImp', name: '擊球時軀幹側傾', unit: '°', digits: 0, kind: 'measure', group: 'gfImpact', views: ['front'], events: ['IMP'], joints: CORE, range: [-30, 60], unverified: true },
  // 後方沿目標線
  { key: 'spineAD', name: '準備時軀幹前傾', unit: '°', digits: 0, kind: 'measure', group: 'gfStatic', views: ['side'], events: ['AD'], joints: CORE, range: [5, 70] },
  { key: 'kneeAD', name: '準備時膝蓋彎曲', unit: '°', digits: 0, kind: 'measure', group: 'gfStatic', views: ['side'], events: ['AD'], joints: [], range: [0, 70] },   // 用哪一隻腳依可見度決定；被擋住的檢查在 golfMetrics 裡
  { key: 'spineTop', name: '軀幹前傾的變化（頂點）', unit: '°', digits: 0, kind: 'measure', group: 'gfStatic', views: ['side'], events: ['AD', 'TOP'], joints: CORE, range: [-40, 40] },
  { key: 'spineImp', name: '軀幹前傾的變化（擊球）', unit: '°', digits: 0, kind: 'measure', group: 'gfImpact', views: ['side'], events: ['AD', 'IMP'], joints: CORE, range: [-40, 40], maxConf: 'mid', noCons: true },
  { key: 'hipToBall', name: '骨盆往球的方向移動', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: ['side'], events: ['AD', 'IMP'], joints: [J.lHip, J.rHip], range: [-0.3, 0.3], disp: true, unverified: true },
  { key: 'headFwd', name: '頭部前後移動', unit: '倍身高', digits: 3, kind: 'measure', group: 'gfImpact', views: ['side'], events: ['AD', 'IMP'], joints: HEAD, range: [-0.3, 0.3], disp: true, unverified: true },
  { key: 'shTurn3D', name: '轉肩（3D）', unit: '°', digits: 0, kind: 'ref', space: 'world', group: 'gfStatic', views: ['side'], events: ['AD', 'TOP'], joints: [J.lSh, J.rSh], range: [0, 160], maxConf: 'mid' },
  { key: 'hipTurn3D', name: '轉髖（3D）', unit: '°', digits: 0, kind: 'ref', space: 'world', group: 'gfStatic', views: ['side'], events: ['AD', 'TOP'], joints: [J.lHip, J.rHip], range: [0, 120], maxConf: 'mid' },
];
export const METRIC = Object.fromEntries(METRICS.map(m => [m.key, m]));
/** 一致性的雜訊下限（暫定）。13.3 R4：同一支影片重跑 3 次的最大差（u_IMG_0018 等 3 支）一半以上的才調大（hipSwayTop 0.006 → 0.01）；其餘維持。單位同指標。 */
export const NOISE_SD = { tBack: 0.03, tDown: 0.012, tempo: 0.15, headUp: 0.006, headDown: 0.006, headSwayTop: 0.006, headSwayImp: 0.006, hipSwayTop: 0.01, hipSwayImp: 0.006, shTurn: 4, hipTurn: 4, xfactor: 5, sideTiltImp: 1.5, spineAD: 1.5, kneeAD: 2, spineTop: 1.5, spineImp: 1.5, hipToBall: 0.006, headFwd: 0.006, shTurn3D: 6, hipTurn3D: 6 };

/** 這一次揮桿的各指標（compute 的輸出，交給 confidence.evaluate 評分）。 */
export function golfMetrics(S, rep, c) {
  const ev = rep.events, ex = rep.extra, U = c.U;
  const out = {};
  const fi = (e) => (e ? Math.round(e.fi) : null);
  const iAD = fi(ev.AD), iTOP = fi(ev.TOP), iIMP = fi(ev.IMP);
  const adFrames = ex.adFrames?.length ? ex.adFrames : iAD != null ? [iAD] : [];
  const medAt = (frames, f) => median(frames.map(i => f(P(S, i))));
  const tgt = ex.tgtSign || 1, ball = ex.ballSign || 1;
  // 時間
  // 起桿在實拍影片上自動找的誤差太大（docs/swing-sports/TEST_REPORT.md R2：中位數 > 2 格），照出貨門檻改成「只能手動指定」：
  // 使用者在逐格檢視確認或移動過起桿（事件標「手動」）才算上桿時間與節奏。c.taAuto 只有單元測試會給（測演算法本身），介面走不到。
  const taOk = ev.TA && (ev.TA.manual || c.taAuto);
  if (ev.TA && ev.TOP) { const v = ev.TOP.t - ev.TA.t; out.tBack = taOk ? { v, frame: iTOP, pm: Math.hypot(ev.TA.pm, ev.TOP.pm) } : { v: null, frame: iTOP, reasons: ['manualTA'], raw: v }; }
  if (ev.TOP && ev.IMP) { const v = ev.IMP.t - ev.TOP.t; out.tDown = { v, frame: iIMP, pm: Math.hypot(ev.TOP.pm, ev.IMP.pm) }; }
  if (out.tBack && !taOk && out.tDown) out.tempo = { v: null, frame: iIMP, reasons: ['manualTA'] };
  else if (out.tBack && out.tDown && out.tDown.v > 0) {
    const tb = out.tBack.v, td = out.tDown.v, v = tb / td;
    const pm = v * Math.sqrt((ev.TA.pm ** 2 + ev.TOP.pm ** 2) / tb ** 2 + (ev.TOP.pm ** 2 + ev.IMP.pm ** 2) / td ** 2);
    out.tempo = { v, frame: iIMP, pm };
  }
  // 位移（倍身高）
  // 位移類：鏡頭在動而且量得準時，session.js 已經把整段序列的畫面座標扣掉背景位移（規格 6.3）；量不準的由 evaluate 否決
  const at = (i, f) => f(P(S, i));
  const medAtC = (frames, f, k) => median(frames.map(i => at(i, f)[k]));
  const hx0 = adFrames.length ? medAtC(adFrames, head2, 0) : NaN, hy0 = adFrames.length ? medAtC(adFrames, head2, 1) : NaN;
  const px0 = adFrames.length ? medAtC(adFrames, hipMid2, 0) : NaN;
  if (iAD != null && iIMP != null) {
    let up = 0, down = 0, fu = iAD, fd = iAD;
    for (let i = iAD; i <= iIMP; i++) { const d = (hy0 - at(i, head2)[1]) / U; if (d > up) { up = d; fu = i; } if (-d > down) { down = -d; fd = i; } }
    out.headUp = { v: up, frame: fu }; out.headDown = { v: down, frame: fd };
  }
  const sway = (i, f, x0, sign) => ({ v: (at(i, f)[0] - x0) / U * sign, frame: i });
  if (iAD != null && iTOP != null) { out.headSwayTop = sway(iTOP, head2, hx0, -tgt); out.hipSwayTop = sway(iTOP, hipMid2, px0, -tgt); }
  if (iAD != null && iIMP != null) { out.headSwayImp = sway(iIMP, head2, hx0, -tgt); out.hipSwayImp = sway(iIMP, hipMid2, px0, -tgt); }
  // 投影轉角（正面）：上桿頂點前後 0.05 秒的中位數
  if (iAD != null && iTOP != null && adFrames.length) {
    const k = secToFrames(0.05, S.fps);
    const around = []; for (let i = iTOP - k; i <= iTOP + k; i++) around.push(clampI(S, i));
    const side = median(around.map(i => tiltSigned(hipMid2(P(S, i)), shMid2(P(S, i)), -tgt)));
    const one = (line) => {
      const ref = turnRef(S, line, adFrames);
      const ts = around.map(i => turnP(S, ref, i));
      const deg = median(ts.map(t => t.deg)), d3 = median(ts.map(t => t.turn3D));
      const g = turnGrade(ref, { deg, turn3D: d3 }, side);
      const small = deg < TURN_SMALL;
      return { v: small ? null : deg, frame: iTOP, reasons: [...g.reasons, ...(small ? ['turnSmall'] : [])], caps: g.caps, display: small ? `小於 ${TURN_SMALL}°` : null, deg, d3 };
    };
    const sh = one('sh'), hp = one('hip');
    out.shTurn = sh; out.hipTurn = hp;
    if (sh.v != null && hp.v != null && !sh.reasons.length && !hp.reasons.length) out.xfactor = { v: sh.v - hp.v, frame: iTOP, caps: [...sh.caps, ...hp.caps] };
    else out.xfactor = { v: null, frame: iTOP, reasons: [...new Set([...sh.reasons, ...hp.reasons])] };
    out.shTurn3D = { v: sh.d3, frame: iTOP }; out.hipTurn3D = { v: hp.d3, frame: iTOP };
  }
  // 角度
  const trunkRefLen = segRef(S, TRUNK);
  const tiltAt = (i, sign) => tiltSigned(hipMid2(P(S, i)), shMid2(P(S, i)), sign);
  if (iIMP != null) out.sideTiltImp = { v: tiltAt(iIMP, -tgt), frame: iIMP, fs: foreshort(S, TRUNK, iIMP, trunkRefLen) };
  if (iAD != null) {
    const sp = medAt(adFrames, p => tiltSigned(hipMid2(p), shMid2(p), ball));
    out.spineAD = { v: sp, frame: iAD, fs: foreshort(S, TRUNK, iAD, trunkRefLen) };
    // 膝蓋：後方視角兩腳重疊，取可見度較高的那隻（差不多時取平均）
    const visOf = (p, js) => js.reduce((a, j) => a + p[j][3], 0) / js.length;
    const L = [J.lHip, J.lKnee, J.lAnk], R = [J.rHip, J.rKnee, J.rAnk];
    const pa = P(S, iAD), vl = visOf(pa, L), vr = visOf(pa, R);
    const kneeOf = (js) => medAt(adFrames, p => 180 - ang2(p[js[0]], p[js[1]], p[js[2]]));
    const use = Math.abs(vl - vr) < 0.05 ? 'both' : vl > vr ? 'L' : 'R';
    const kv = use === 'both' ? (kneeOf(L) + kneeOf(R)) / 2 : kneeOf(use === 'L' ? L : R);
    const segs = use === 'R' ? [[J.rHip, J.rKnee], [J.rKnee, J.rAnk]] : [[J.lHip, J.lKnee], [J.lKnee, J.lAnk]];
    const fs = Math.min(...segs.map(sg => foreshort(S, sg, iAD)));
    const legJ = use === 'R' ? R : use === 'L' ? L : [...L, ...R];
    let hidden = false; for (let i = iAD - 1; i <= iAD + 1; i++) { const p = P(S, i); if (use === 'both' ? !(L.every(j => p[j][3] >= 0.5) || R.every(j => p[j][3] >= 0.5)) : legJ.some(j => !(p[j][3] >= 0.5))) hidden = true; }
    out.kneeAD = { v: kv, frame: iAD, fs, reasons: hidden ? ['hidden'] : [] };
    if (iTOP != null) out.spineTop = { v: tiltAt(iTOP, ball) - sp, frame: iTOP, fs: foreshort(S, TRUNK, iTOP, trunkRefLen) };
    if (iIMP != null) {
      out.spineImp = { v: tiltAt(iIMP, ball) - sp, frame: iIMP, fs: foreshort(S, TRUNK, iIMP, trunkRefLen) };
      out.hipToBall = sway(iIMP, hipMid2, px0, ball);
      out.headFwd = sway(iIMP, head2, hx0, ball);
    }
  }
  return out;
}
