// 伏地挺身的運科數據（docs/SPORTS_SCIENCE_SPEC.md B.7、A.5）。純計算：不碰 DOM，Node 可測。
// 讀的是已套用手動修改的結果（applyEdits 之後的 view），不改它；既有的嘗試次數、節奏一個位數都不動。
// 伏地挺身目前是「只給數字」：這裡沒有任何有效／無效、好壞或建議，只有時間與角度的描述量。
//
//   pushupScience(view, frames, { fps, bodyMassKg }) → { ok, reps, cadence, bins, fatigue, halfRatio, pause, rom, work }
//   repTimes(view)：在計時窗內、沒有被刪除的每一下 [{ index, tStart, tPeak, tUp, down, up, dur }]
//   rhythmCells(view)：節奏條的每一格（寬度＝這一下花的時間）
//   fatigueIndex(durs)、halfCadenceRatio(reps)、cadenceBins(reps, binSec)、pushupWork({ bm, dropM, reps })
import { est, propagate, gated } from '../shared/estimate.js';
import { savgol, sgWindowFor } from '../../core/signal.js';
import { SIDE_INDEX, series, smoothAngle, angle3raw, median, isNum } from './common.js';
import { PUSHUP_DEFAULTS } from './pushup.js';
import { SCIENCE_GATES } from './science-gates.js';

export const FIT_SCI = {
  fatigueMinReps: 8,   // 疲勞指數至少 8 下（規格 B.7）
  fatigueMaxErrPp: 10, // 疲勞指數是差值、常在 0 附近：用絕對誤差判斷，± 超過 10 個百分點（規格 B.7 寫的量級）才說估不準
  binSec: 15,          // 每 15 秒一段的節奏
  workCoef: 0.7,       // 機械功：支撐體重的比例（Suprak et al. 2011 的方向；0.7 摘要裡沒有，要讀全文確認）
  romSmoothSec: PUSHUP_DEFAULTS.smoothSec,
  yawMax: PUSHUP_DEFAULTS.yawMax,
};
const G = 9.81;
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

/** 在計時窗內、沒被刪除、時間完整的每一下。 */
export function repTimes(view) {
  return (view?.reps || [])
    .filter(r => !r.deleted && r.inWindow !== false && isNum(r.tStart) && isNum(r.tUp))
    .map(r => ({ index: r.index, added: !!r.added, tStart: r.tStart, tPeak: isNum(r.tPeak) ? r.tPeak : r.tStart, tUp: r.tUp, down: (isNum(r.tPeak) ? r.tPeak : r.tStart) - r.tStart, up: r.tUp - (isNum(r.tPeak) ? r.tPeak : r.tStart), dur: r.tUp - r.tStart, bottom: r.values?.bottom ?? null, top: r.values?.top ?? null }))
    .sort((a, b) => a.tStart - b.tStart);
}

/** 節奏條：每一下一格，寬度＝這一下花的時間（下降＋推起），格內分成下降與推起兩段。 */
export function rhythmCells(view) {
  const reps = repTimes(view).filter(r => !r.added);
  const total = reps.reduce((s, r) => s + r.dur, 0);
  return reps.map(r => ({ index: r.index, dur: r.dur, down: r.down, up: r.up, frac: total > 0 ? r.dur / total : 0, downFrac: r.dur > 0 ? r.down / r.dur : 0, tStart: r.tStart }));
}

/** 疲勞指數：（最後 3 下的平均時間 − 最前 3 下的平均時間）÷ 最前 3 下的平均時間。 */
export function fatigueIndex(durs) {
  if (durs.length < 6) return NaN;
  const a = mean(durs.slice(0, 3)), b = mean(durs.slice(-3));
  return (b - a) / a;
}
/** 後半段節奏 ÷ 前半段節奏（下／分）。以這組的時間中點分兩半；每一半用「下數 ÷（最後推起 − 第一次下降）」。 */
export function halfCadenceRatio(reps) {
  if (reps.length < 4) return NaN;
  const h = Math.floor(reps.length / 2);
  const rate = (rs) => (rs.length > 1 ? rs.length / (rs[rs.length - 1].tUp - rs[0].tStart) : NaN);
  return rate(reps.slice(h)) / rate(reps.slice(0, h));
}
/** 每 binSec 秒一段的節奏：從第一次下降起算，依每一下推起的時刻分段。最後一段不滿時用實際長度換算。 */
export function cadenceBins(reps, binSec = FIT_SCI.binSec) {
  if (!reps.length) return [];
  const t0 = reps[0].tStart, tEnd = reps[reps.length - 1].tUp;
  const n = Math.max(1, Math.ceil((tEnd - t0) / binSec - 1e-9));
  const bins = Array.from({ length: n }, (_, k) => ({ from: k * binSec, to: Math.min((k + 1) * binSec, tEnd - t0), count: 0 }));
  for (const r of reps) { const k = Math.min(n - 1, Math.floor((r.tUp - t0) / binSec)); bins[k].count++; }
  for (const b of bins) { const len = b.to - b.from; b.perMin = len > 0.5 ? b.count / len * 60 : null; b.partial = len < binSec - 1e-6; }
  return bins;
}
/** 機械功估計（隱藏項）：約 0.7 × 體重 × g × 肩部垂直位移 × 下數。 */
export function pushupWork({ bm, dropM, reps, coef = FIT_SCI.workCoef }) { return coef * bm * G * dropM * reps; }

/** 手肘角的雜訊（度，1 個標準差）：原始角度和它自己平滑值之差的 MAD，除以 √(1 − c₀)（c₀：平滑視窗的中心權重）。 */
export function elbowNoiseDeg(frames, side, fps) {
  const S = SIDE_INDEX[side || 'L'];
  const raw = series(frames, l => angle3raw(l, S.sh, S.el, S.wr));
  const sm = smoothAngle(raw, fps, FIT_SCI.romSmoothSec);
  const r = []; for (let i = 0; i < raw.length; i++) if (isNum(raw[i]) && isNum(sm[i])) r.push(raw[i] - sm[i]);
  if (r.length < 10) return null;
  const md = median(r), mad = median(r.map(x => Math.abs(x - md)));
  const w = sgWindowFor(fps, FIT_SCI.romSmoothSec), n = w * 2 + 1, imp = new Array(n).fill(0); imp[w] = 1;
  const c0 = savgol(imp, w, 2, 0, 1 / fps)[w];
  return (1.4826 * mad) / Math.sqrt(Math.max(1e-6, 1 - c0));
}

/** 整組的數據。view：applyEdits 之後的結果；frames：影格；o：{ fps, bodyMassKg, shoulderDropM }。 */
export function pushupScience(view, frames, o = {}) {
  if (!view || view.test !== 'pushup') return { ok: false, reason: '不是伏地挺身' };
  const g = SCIENCE_GATES.pushup;
  const fps = o.fps || view.quality?.fps || 30, dt = 1 / fps;
  const reps = repTimes(view);
  const n = reps.length;
  const out = { ok: true, n, reps, conf: view.conf };
  if (!n) return { ...out, ok: false, reason: '沒有偵測到完整的一下' };
  // 節奏（量測，跟著嘗試次數的信心）
  const span = n > 1 ? reps[n - 1].tUp - reps[0].tStart : NaN;
  out.cadence = gated(g, 'cadence', est(isNum(span) && span > 0 ? n / span * 60 : NaN, 0, { level: 'measure', noValueReason: '至少要 2 下才算得出節奏' }));
  out.bins = g.cadence15 === 'hidden' ? [] : cadenceBins(reps);
  out.repDur = g.repDur === 'hidden' ? null : reps.filter(r => !r.added).map(r => ({ index: r.index, down: r.down, up: r.up }));
  // 最長停頓：相鄰兩下之間停在撐直位置的時間（±2 格）
  let pause = NaN, pauseAfter = null;
  for (let k = 1; k < n; k++) { if (reps[k].added || reps[k - 1].added) continue; const p = reps[k].tStart - reps[k - 1].tUp; if (!(p <= pause)) { pause = p; pauseAfter = reps[k - 1].index; } }
  out.pause = gated(g, 'pause', est(isNum(pause) ? Math.max(0, pause) : NaN, 0, { level: 'measure', noValueReason: '只有 1 下，沒有停頓' }));
  out.pauseAfter = pauseAfter;
  // 疲勞指數（≥ 8 下：估計 ±；每一下的時間 ±1 格）。手動新增的那幾下沒有時間長度，不列入
  const timed = reps.filter(r => !r.added && r.dur > 0);
  const nt = timed.length;
  if (nt >= FIT_SCI.fatigueMinReps) {
    const durs = timed.map(r => r.dur);
    // 每一下的起點（開始下降）和終點（推起）各 ±1 格：時間長度的誤差是兩端合起來的
    const idx = [0, 1, 2, nt - 3, nt - 2, nt - 1];
    const inputs = idx.flatMap(i => [{ value: timed[i].tStart, sd: dt }, { value: timed[i].tUp, sd: dt }]);
    const fi = propagate((...v) => fatigueIndex([v[1] - v[0], v[3] - v[2], v[5] - v[4], ...durs.slice(3, nt - 3), v[7] - v[6], v[9] - v[8], v[11] - v[10]]), inputs);
    out.fatigue = gated(g, 'fatigue', est(fi.value * 100, fi.err * 100, {
      inputs: { first: { value: mean(durs.slice(0, 3)), unit: 's', label: '最前 3 下的平均時間', digits: 2 }, last: { value: mean(durs.slice(-3)), unit: 's', label: '最後 3 下的平均時間', digits: 2 }, frame: { value: dt, unit: 's', label: '每一下起訖的時間誤差（各 ±1 格）', digits: 3 } },
      formula: '（最後 3 下的平均時間 − 最前 3 下的平均時間）÷ 最前 3 下的平均時間',
      refs: ['組內速度下降反映疲勞的概念：Sánchez-Medina & González-Badillo 2011；套到徒手動作是這裡的延伸，暫定'],
      note: '正值＝後面幾下花的時間比較長。只描述這一組的節奏變化，不是體能評分。± 把每一下的起訖各當成 1 格的標準差（均勻分布的 ±1 格只有 0.58 格），是保守的算法。',
      maxRel: 1e9,
    }));
    // 差值在 0 附近時相對誤差沒有意義（數值是 0 時是無限大）：改用絕對誤差（百分點）
    if (out.fatigue.level === 'estimate' && Number.isFinite(out.fatigue.err)) {
      const tooWide = out.fatigue.err > FIT_SCI.fatigueMaxErrPp;
      out.fatigue.show = !tooWide;
      out.fatigue.reason = tooWide ? `這支影片估不準：誤差約 ±${Math.round(out.fatigue.err)} 個百分點，超過 ${FIT_SCI.fatigueMaxErrPp} 個百分點` : '';
      out.fatigue.rel = null;     // ± 是百分點，不是相對誤差；畫面（fitness-science-view.js 的 fatigueEl）寫「約 x 個百分點」
    }
    // 後半段 ÷ 前半段節奏：每一下的起訖各 ±1 格
    const tIn = timed.flatMap(r => [{ value: r.tStart, sd: dt }, { value: r.tUp, sd: dt }]);
    const hr = propagate((...ts) => halfCadenceRatio(timed.map((r, i) => ({ tStart: ts[2 * i], tUp: ts[2 * i + 1] }))), tIn);
    out.halfRatio = gated(g, 'fatigue', est(hr.value, hr.err, { formula: '後半段的節奏 ÷ 前半段的節奏（下／分）', refs: ['同疲勞指數'], note: '小於 1＝後半段做得比較慢。每一下的起訖各 ±1 格。' }));
  } else {
    out.fatigue = gated(g, 'fatigue', est(NaN, NaN, { noValueReason: `至少要 ${FIT_SCI.fatigueMinReps} 下才顯示（這一組 ${nt} 下${nt < n ? '有時間長度' : ''}）` }));
    out.halfRatio = null;
  }
  // 手肘角度範圍：側面拍（偏離 ≤ 40°）且是手肘模式才給；斜拍不顯示
  const vw = view.quality?.view;
  const oblique = !vw || vw.yawDeg > FIT_SCI.yawMax || view.mode === 'shoulder';
  const roms = reps.map(r => (isNum(r.top) && isNum(r.bottom) ? r.top - r.bottom : NaN)).filter(isNum);
  if (oblique || !roms.length) {
    out.rom = gated(g, 'rom', est(NaN, NaN, { level: 'hidden', hiddenReason: view.mode === 'shoulder' ? '手肘看不清楚，沒有手肘角' : '拍攝角度不夠側面，手肘角不可靠' }));
    out.romHidden = view.mode === 'shoulder' ? '手肘看不清楚，沒有手肘角，所以不顯示手肘角度範圍。' : '拍攝角度不夠側面（偏離超過 40°），手肘角不可靠，所以不顯示手肘角度範圍。';
  } else {
    const sa = elbowNoiseDeg(frames, vw.side, fps);
    const med = median(roms);
    const rr = propagate(({ top, bottom }) => top - bottom, { top: { value: med, sd: sa ?? NaN }, bottom: { value: 0, sd: sa ?? NaN } });
    out.rom = gated(g, 'rom', est(med, isNum(sa) ? rr.err : NaN, {
      inputs: { sd: { value: sa, unit: '°', label: '手肘角的抖動（由這支影片估計）', digits: 1 } },
      missing: [],   // 抖動量不出來不是使用者要填的東西：改由下面的「算不出誤差範圍」說明
      formula: '每一下最高與最低的手肘角之差，取中位數', refs: ['側面 2D 影像的肩–肘–腕夾角'],
      note: '最低與最高各有一份手肘角的抖動。斜拍時不顯示。',
    }));
    out.romPer = reps.map(r => (isNum(r.top) && isNum(r.bottom) ? { index: r.index, rom: r.top - r.bottom } : null)).filter(Boolean);
  }
  // 機械功（隱藏）：程式與測試保留，介面與 CSV 都不出現
  const bm = Number(o.bodyMassKg) > 0 ? Number(o.bodyMassKg) : null;
  out.work = gated(g, 'work', est(bm && isNum(o.shoulderDropM) ? pushupWork({ bm, dropM: o.shoulderDropM, reps: n }) : NaN, NaN, { level: 'hidden', hiddenReason: '支撐體重的比例因姿勢而異、位移靠比例尺，還沒有驗證' }));
  return out;
}

/** 回放時這一刻已完成的下數（推起的時刻已過）。計時模式時另給 60 秒窗剩下幾秒。 */
export function playbackCount(view, t) {
  const reps = repTimes(view);
  const done = reps.filter(r => t >= r.tUp).length;
  const tm = view?.timing;
  let left = null;
  if (tm && isNum(tm.tStart) && isNum(tm.tStop)) left = t < tm.tStart ? tm.tStop - tm.tStart : Math.max(0, tm.tStop - t);
  return { done, total: reps.length, left };
}
