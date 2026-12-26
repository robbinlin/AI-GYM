// 垂直跳的運科估計值（docs/SPORTS_SCIENCE_SPEC.md B.2）。純函式：不碰 DOM，Node 可測。
// 只讀 computeJumpResults 的結果，不改它；既有的高度、滯空、RSImod 一個位數都不動。
//
//   jumpScience(res, { bodyMassKg }) → { ok, jumps: [{ index, vTo, ppSayers, ppSayersWkg, ppHarman, impulse, fMean, pMeanJump, rsi, eccRatio, downV }], fps }
//   sayers(hCm, bm)、harman(hCm, bm)、samozino({ bm, h, hpo })、hipDownSpeed(series, t0, t1, fps)
//
// 所有 ± 都由 js/sports/shared/estimate.js 的 propagate 算出（1 個標準差）；輸入的不確定度集中在 JUMP_SCI。
import { est, propagate, gated } from '../sports/shared/estimate.js';
import { G } from './jump.js';
import { median, savgol, sgWindowFor, fillGaps } from './signal.js';
import { JUMP_GATES } from './science-gates.js';

export const JUMP_SCI = {
  bmSdKg: 0.5,          // 體重的不確定度（一般體重計）
  sayersSeeW: 355,      // Sayers et al. 1999 的估計標準誤（355.0 W；文獻核對見規格附錄）
  harmanSeeW: 355,      // Harman 只列出供比較；同量級（規格 B.2）
  hpoSdM: 0.04,         // 推蹬距離（用下蹲深度代替）靠身高換算比例尺，約 ±4 cm（規格 B.2）
  scaleRelSd: 0.10,     // 用身高換算的速度，比例尺約 ±10 %（規格 B.2 eccCon）
  rsiMeasureFps: 59,    // 每秒 60 格以上 RSI 算量測；以下是估計 ±（規格 B.2）
  downSmoothSec: 0.12,  // 下蹲速度的平滑視窗
};

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** Sayers et al. 1999：峰值功率（W）＝ 60.7 × 高度（cm）＋ 45.3 × 體重（kg）− 2055。 */
export const sayers = (hCm, bm) => 60.7 * hCm + 45.3 * bm - 2055;
/** Harman et al. 1991：峰值功率（W）＝ 61.9 × 高度（cm）＋ 36.0 × 體重（kg）− 1822。 */
export const harman = (hCm, bm) => 61.9 * hCm + 36.0 * bm - 1822;

/**
 * Samozino et al. 2008：推蹬期平均力、平均速度、平均功率。
 * F̄ = BM·g·(h/h_po + 1)、v̄ = √(g·h/2)、P̄ = F̄·v̄。h：跳躍高度（m）；hpo：推蹬距離（m）；bm：體重（kg）。
 */
export function samozino({ bm, h, hpo }) {
  const F = bm * G * (h / hpo + 1);
  const v = Math.sqrt((G * h) / 2);
  return { F, v, P: F * v };
}

/**
 * 下蹲期髖部的最大下降速度（m/s，正值）與它的雜訊（1 個標準差）。series：{ t, hipM }（hipM：相對站直時的髖高，公尺，往上為正）。
 * 速度用 Savitzky–Golay 一次微分；雜訊由原始序列和平滑值之差的 MAD 估計，再乘上微分濾波器的雜訊增益。
 */
export function hipDownSpeed(series, t0, t1, fps) {
  const t = series.t, y = Array.from(fillGaps(series.hipM.map(v => (fin(v) ? v : NaN))).values);
  if (t.length < 9 || !fin(t0) || !fin(t1) || t1 <= t0) return null;
  const dts = []; for (let i = 1; i < t.length; i++) dts.push(t[i] - t[i - 1]);
  const dt = median(dts) || 1 / fps;
  const w = sgWindowFor(1 / dt, JUMP_SCI.downSmoothSec);
  const v = savgol(y, w, 3, 1, dt), sm = savgol(y, w, 3, 0, dt);
  let best = 0, iBest = -1;
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 - 1e-9 && t[i] <= t1 + 1e-9 && -v[i] > best) { best = -v[i]; iBest = i; }
  if (iBest < 0) return null;
  const r = y.map((x, i) => x - sm[i]);
  const md = median(r), mad = median(r.map(x => Math.abs(x - md)));
  // 微分濾波器的雜訊增益：單位脈衝的響應平方和
  const n = w * 4 + 1, imp = new Array(n).fill(0); imp[n >> 1] = 1;
  const d1 = savgol(imp, w, 3, 1, dt), d0 = savgol(imp, w, 3, 0, dt);
  let g2 = 0; for (let i = w >> 1; i < n - (w >> 1); i++) g2 += d1[i] * d1[i];
  const sigY = (1.4826 * mad) / Math.sqrt(Math.max(1e-6, 1 - d0[n >> 1]));
  return { v: best, t: t[iBest], sd: sigY * Math.sqrt(g2) };
}

/** 線性內插序列在時刻 t 的值（series：{ t, hipM }）。 */
function hipAt(series, t) {
  const ts = series.t, v = series.hipM;
  if (!ts?.length || !fin(t)) return NaN;
  if (t <= ts[0]) return v[0];
  for (let i = 1; i < ts.length; i++) if (ts[i] >= t) { const f = (t - ts[i - 1]) / Math.max(1e-9, ts[i] - ts[i - 1]); return v[i - 1] + f * (v[i] - v[i - 1]); }
  return v[v.length - 1];
}

const REF_SAYERS = ['Sayers et al. 1999（用蹲跳資料推得）'];
const NOTE_SAYERS = 'Sayers 公式是用「蹲跳」（沒有反向動作）的資料推得的；這裡量的是反向跳，原文指出套用在反向跳資料時約高估 2.7 %。原公式的高度是摸高法量的；這裡用滯空時間法，高度通常較低，所以功率可能偏低（每少 1 cm 約少 61 W，沒有算進 ±）。由跳躍高度和體重推估，不是量到的力或功率。';

/** 整段的估計值。res：computeJumpResults 的結果；input：{ bodyMassKg }。 */
export function jumpScience(res, input = {}) {
  if (!res?.ok || !Array.isArray(res.jumps)) return { ok: false, reason: '沒有跳躍的數據' };
  const P = JUMP_SCI;
  const fps = res.quality?.fps;
  const dt = res.quality?.dt ?? (fin(fps) ? 1 / fps : 1 / 30);
  const bm = Number(input.bodyMassKg) > 0 ? Number(input.bodyMassKg) : null;
  const inBm = { value: bm, sd: P.bmSdKg, unit: 'kg', label: '體重', digits: 1 };
  const poorView = res.view?.level === 'poor';
  const jumps = res.jumps.map(j => {
    const hCm = j.heightM * 100, hSdCm = j.heightErrM * 100;
    const inH = { value: hCm, sd: hSdCm, unit: 'cm', label: '跳躍高度', digits: 1 };
    const tfSd = j.flightS > 0 ? (j.heightErrM * 4) / (G * j.flightS) : 0;   // h = g·tf²/8 → δh = g·tf/4 · δtf
    const out = { index: j.index };
    out.vTo = gated(JUMP_GATES, 'vTo', est(j.vTakeoff, 0, { level: 'measure' }));
    // 峰值功率（Sayers），另給 W／kg；Harman 只在公式展開處列出
    const ss = propagate(({ h, b }) => sayers(h, b), { h: inH, b: { ...inBm, value: bm ?? 0 } }, { extra: [P.sayersSeeW] });
    const hm = bm ? harman(hCm, bm) : NaN;
    out.ppHarman = gated(JUMP_GATES, 'ppHarman', est(hm, NaN, { level: 'hidden' }));
    const harmanText = fin(hm) ? `比較：Harman et al. 1991 的公式（61.9·h + 36.0·BM − 1822）得 ${Math.round(hm)} W。` : '';
    out.ppSayers = gated(JUMP_GATES, 'ppSayers', est(bm ? ss.value : NaN, ss.err, {
      inputs: { h: inH, b: inBm }, formula: '60.7 × 高度（cm）＋ 45.3 × 體重（kg）− 2055（W）', refs: [...REF_SAYERS, 'Harman et al. 1991（比較用）'],
      note: `${NOTE_SAYERS} ± 含公式本身的估計標準誤 ${P.sayersSeeW} W 與高度的誤差。${harmanText}`,
    }));
    const sw = propagate(({ h, b }) => sayers(h, b) / b, { h: inH, b: { ...inBm, value: bm ?? 1 } }, { extra: [bm ? P.sayersSeeW / bm : NaN] });
    out.ppSayersWkg = gated(JUMP_GATES, 'ppSayers', est(bm ? sw.value : NaN, sw.err, { inputs: { h: inH, b: inBm }, formula: 'Sayers 峰值功率 ÷ 體重', refs: REF_SAYERS, note: NOTE_SAYERS }));
    // 誤差超過 30 % 多半是公式本身的估計標準誤（355 W）對輕、跳得低的人太大，不是影片的問題：照實說
    for (const e of [out.ppSayers, out.ppSayersWkg]) if (bm && !e.show && e.level === 'estimate' && fin(e.value) && e.rel > 0.3) e.reason = `公式本身的誤差（±${P.sayersSeeW} W）超過這一跳功率的 30 %，不顯示`;
    // 淨衝量 = BM·vTo
    const im = propagate(({ b, tf }) => b * (G * tf) / 2, { b: { ...inBm, value: bm ?? 0 }, tf: { value: j.flightS, sd: tfSd } });
    out.impulse = gated(JUMP_GATES, 'impulse', est(bm ? im.value : NaN, im.err, {
      inputs: { b: inBm, tf: { value: j.flightS, sd: tfSd, unit: 's', label: '滯空時間', digits: 3 } },
      formula: '淨衝量 = 體重 × 起跳速度；起跳速度 = g × 滯空時間 ÷ 2', refs: ['衝量—動量定理'],
      note: '由起跳速度換算，不是量到的力。',
    }));
    // Samozino：推蹬期平均力與平均功率；推蹬距離用下蹲深度
    // 推蹬距離 h_po：最低點 → 離地。下蹲深度只到「站直」，離地時腳跟已經抬起、髖比站直時高，所以加上離地那一刻髖部高出站直的量
    // （審查第 1 輪：只用下蹲深度時，合成模型的 F̄ 偏高約 15 %）
    const rise = j.cm && res.jump?.series ? Math.max(0, hipAt(res.jump.series, j.tTakeoff)) : NaN;
    const hpo = j.cm && fin(j.cm.depthM) ? j.cm.depthM + (fin(rise) ? rise : 0) : NaN;
    const lowConf = j.confidence === 'low' || poorView;
    const whyHidden = !j.cm ? '這一跳沒有明顯的下蹲（反向動作），量不到推蹬距離' : lowConf ? (poorView ? '拍攝角度偏離側面太多，下蹲深度不可靠' : '這一跳的可信度低，下蹲深度不可靠') : '';
    const samIn = { b: inBm, h: { value: j.heightM, sd: j.heightErrM, unit: 'm', label: '跳躍高度', digits: 3 }, hpo: { value: fin(hpo) ? hpo : NaN, sd: P.hpoSdM, unit: 'm', label: `推蹬距離（下蹲深度 ${fin(j.cm?.depthM) ? (j.cm.depthM * 100).toFixed(0) : '?'} cm ＋ 離地時髖部高出站直 ${fin(rise) ? (rise * 100).toFixed(0) : '?'} cm）`, digits: 2 } };
    const samErr = (key) => {
      // 推蹬距離的誤差在 F ∝ 1/h_po 上是不對稱的：取 ±σ 兩側變化較大的一邊（sigma-point），其他輸入用一階誤差傳遞
      if (!bm || !fin(hpo)) return { value: NaN, err: NaN };
      const f = (b, h, p) => samozino({ bm: b, h, hpo: p })[key];
      const base = propagate(({ b, h }) => f(b, h, hpo), { b: inBm, h: samIn.h });
      const v0 = f(bm, j.heightM, hpo);
      const up = Math.abs(f(bm, j.heightM, hpo + P.hpoSdM) - v0), dn = hpo - P.hpoSdM > 0.01 ? Math.abs(f(bm, j.heightM, hpo - P.hpoSdM) - v0) : Infinity;
      return { value: v0, err: Math.hypot(base.err, Math.max(up, dn)) };
    };
    const fF = samErr('F'), fP = samErr('P');
    const samNote = '推蹬期假設為等加速度；推蹬距離＝下蹲深度＋離地那一刻髖部高出站直的量（踮腳那一段），都靠身高換算比例尺，約 ±4 cm。由跳躍高度、體重與推蹬距離推估，不是量到的力。';
    const lvSam = j.cm && !lowConf ? 'estimate' : 'hidden';
    out.fMean = gated(JUMP_GATES, 'fMean', est(fF.value, fF.err, { level: lvSam, hiddenReason: whyHidden, inputs: samIn, formula: 'F̄ = 體重 × g ×（h ÷ h_po ＋ 1）', refs: ['Samozino et al. 2008'], note: samNote }));
    out.pMeanJump = gated(JUMP_GATES, 'pMeanJump', est(fP.value, fP.err, { level: lvSam, hiddenReason: whyHidden, inputs: samIn, formula: 'P̄ = F̄ × v̄；v̄ = √(g × h ÷ 2)', refs: ['Samozino et al. 2008'], note: samNote }));
    out.samozinoHidden = lvSam === 'hidden' ? whyHidden : '';
    // RSI（連續跳）：每秒 60 格以上是量測；以下估計 ±（觸地時間 ±1 格）
    if (j.rsi != null && fin(j.contactS)) {
      const measure = fin(fps) && fps >= P.rsiMeasureFps;
      const rr = propagate(({ h, c }) => h / c, { h: { value: j.heightM, sd: j.heightErrM }, c: { value: j.contactS, sd: dt } });
      out.rsi = gated(JUMP_GATES, 'rsi', measure ? est(j.rsi, 0, { level: 'measure' }) : est(j.rsi, rr.err, {
        level: 'estimate', inputs: { h: { value: j.heightM, sd: j.heightErrM, unit: 'm', label: '跳躍高度', digits: 3 }, c: { value: j.contactS, sd: dt, unit: 's', label: '觸地時間（±1 格）', digits: 3 } },
        formula: 'RSI = 跳躍高度 ÷ 觸地時間', refs: ['Ebben & Petushek 2010'], note: `每秒只有 ${fin(fps) ? fps.toFixed(0) : '不到 60'} 格，觸地時間只準到一格左右，所以標成估計。`,
      }));
    } else out.rsi = null;
    // 離心：向心時間比、下蹲速度峰值
    if (j.cm && fin(j.cm.eccS) && fin(j.cm.conS) && j.cm.conS > 0) {
      const rr = propagate(({ e, c }) => e / c, { e: { value: j.cm.eccS, sd: dt }, c: { value: j.cm.conS, sd: dt } });
      out.eccRatio = gated(JUMP_GATES, 'eccCon', est(rr.value, rr.err, {
        inputs: { e: { value: j.cm.eccS, sd: dt, unit: 's', label: '下蹲時間', digits: 3 }, c: { value: j.cm.conS, sd: dt, unit: 's', label: '推蹬時間', digits: 3 } },
        formula: '下蹲（開始下蹲 → 最低點）÷ 推蹬（最低點 → 離地）', refs: ['反向跳分期的常用描述量'], note: '兩段時間各 ±1 格。',
      }));
      const ds = res.jump?.series ? hipDownSpeed(res.jump.series, j.cm.tOnset, j.cm.tBottom, fps) : null;
      const dv = ds ? propagate(({ v, s }) => v * s, { v: { value: ds.v, sd: ds.sd }, s: { value: 1, sd: P.scaleRelSd } }) : null;
      out.downV = gated(JUMP_GATES, 'eccCon', est(ds ? dv.value : NaN, ds ? dv.err : NaN, {
        noValueReason: '量不到下蹲的速度',
        inputs: ds ? { v: { value: ds.v, sd: ds.sd, unit: 'm/s', label: '髖部下降速度（平滑後）', digits: 2 }, s: { value: 1, sd: P.scaleRelSd, label: '比例尺係數（用身高換算，±10 %）', digits: 2 } } : {},
        formula: '髖部高度的一次微分（Savitzky–Golay）在下蹲期的最大值', refs: ['反向跳分期的常用描述量'],
        note: '用身高換算的比例尺，約 ±10 %；± 另含由這支影片估計的關節點抖動。',
      }));
    } else { out.eccRatio = null; out.downV = null; }
    return out;
  });
  return { ok: true, fps, bodyMassKg: bm, jumps };
}

/** CSV 的運科欄位（每一跳）：閘門不是 hidden、顯示得出來的才填。 */
export function jumpScienceCsv(sci) {
  if (!sci?.ok) return null;
  const header = ['peak_power_sayers_w', 'peak_power_sayers_err_w', 'peak_power_w_per_kg', 'net_impulse_ns', 'net_impulse_err_ns', 'mean_force_n', 'mean_force_err_n', 'mean_power_w', 'mean_power_err_w', 'ecc_con_ratio', 'peak_down_velocity_mps', 'body_mass_kg'];
  const f = (e, d = 0) => (e && e.show && e.level !== 'hidden' && fin(e.value) ? e.value.toFixed(d) : '');
  const fe = (e, d = 0) => (e && e.show && e.level === 'estimate' && fin(e.err) ? e.err.toFixed(d) : '');
  const rows = sci.jumps.map(j => [f(j.ppSayers), fe(j.ppSayers), f(j.ppSayersWkg, 1), f(j.impulse, 1), fe(j.impulse, 1), f(j.fMean), fe(j.fMean), f(j.pMeanJump), fe(j.pMeanJump), f(j.eccRatio, 2), f(j.downV, 2), sci.bodyMassKg != null ? String(sci.bodyMassKg) : '']);
  return { header, rows };
}
