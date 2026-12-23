// 網球分析的整合：逐格偵測結果 → 揮拍、指標、診斷、矯正版。
import { buildSeries, sides, J } from './series.js';
import { findStrokes, hitDirection, classify, TYPE_NAME } from './strokes.js';
import { strokeMetrics, flagsOf, METRICS, METRIC, applies, fmtNum, forward } from './metrics.js';
import { computeSpacing, trunkLength, depthScaleOf, spaceFlag, SPACING_MODE, CONF_NAME } from './spacing.js';
import { diagnose, summaryLines } from './diagnose.js';
import { makeCorrected, CORRECTABLE } from './correct.js';

/** 指標定義的版本。指標的算法改了就要換版本（舊紀錄不能直接和新紀錄比）。tn-1＝加入揮拍空間以前。 */
export const ALGO = 'tn-2';
export const PRE = 32, POST = 18;   // 每一拍的播放範圍：擊球前 32 格到擊球後 18 格
export const PHASES = [{ key: 'ready', name: '準備' }, { key: 'back', name: '引拍' }, { key: 'hit', name: '擊球' }, { key: 'finish', name: '收拍' }];
export function phaseAt(t) { return t < -25 ? 0 : t < -4 ? 1 : t <= 3 ? 2 : 3; }

/**
 * opts：{ hand:'R'|'L'|''（空＝自動）,
 *         types: { [key]: 拍型 }, shift: { [key]: 擊球格微調 },   key＝這一拍原本的擊球格（stroke.key）
 *         skip: [key…] 不是揮拍、要移除的, add: [格…] 手動加進來的,
 *         spacingMode: 'off'|'number'|'classify'（不給就用 SPACING_MODE） }
 * 回傳 res：{ ok, S, hand, handAuto, strokes, diag, summary, view, quality, algo, T, spacingMode }
 * 每一拍：metrics（各指標值）、mf（各指標的量測格，相對於擊球格 c 的格數）、sp（揮拍空間的細節；off 模式沒有）。
 */
export function analyzeTennis(raw, opts = {}) {
  const S = buildSeries(raw);
  const quality = { total: S.total, detected: S.detected, filled: S.filled, frames: S.n, fps: S.fps, sourceFps: raw.fps, model: raw.timing?.model, delegate: raw.timing?.delegate, msPerFrame: raw.timing?.msPerFrame };
  const spacingMode = opts.spacingMode || SPACING_MODE;
  if (S.n < 20) return { ok: false, reason: 'no_person', S, strokes: [], quality, hand: opts.hand || 'R', diag: { main: [], minor: [], good: [], best: -1, worst: -1 }, summary: ['畫面裡沒有穩定偵測到人。'] };
  const found = findStrokes(S, { hand: opts.hand || undefined });
  const hand = found.hand;
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  const speed = hand === 'R' ? found.speedR : found.speedL;
  const T = trunkLength(S);
  const depth = spacingMode !== 'off' ? depthScaleOf(S) : { k: null, spread: 0 };
  const skip = new Set(opts.skip || []);
  const base = found.strokes.filter(s => !skip.has(s.c)).map(s => ({ ...s, manual: false }));
  for (const f of opts.add || []) {
    const c0 = Math.max(8, Math.min(S.n - 5, Math.round(f)));
    if (base.some(s => Math.abs(s.c - c0) < 10)) continue;
    base.push({ c: c0, peak: speed[c0] || 0, auto: classify(S, c0, hand), manual: true });
  }
  base.sort((a, b) => a.c - b.c);
  const strokes = base.map((s, i) => {
    const c = Math.max(4, Math.min(S.n - 3, s.c + (opts.shift?.[s.c] || 0)));
    const auto = c === s.c ? s.auto : classify(S, c, hand);
    const type = opts.types?.[s.c] || auto.type;
    const { frames: mfAbs, ...metrics } = strokeMetrics(at, c, hand, type);
    const mf = Object.fromEntries(Object.entries(mfAbs).map(([k, f]) => [k, f - c]));
    const partial = c - 25 < 0 || c + 20 > S.n - 1;
    let sp = null;
    if (spacingMode !== 'off') {
      sp = computeSpacing(S, c, { hand, type, T, sourceFps: raw.fps, height: raw.height, partial, mode: spacingMode, kz: depth.k });
      metrics.space = applies('space', type) ? sp.space : null;
    } else delete mf.space;
    const flags = flagsOf(metrics);
    if (sp && spaceFlag(sp, type, spacingMode)) flags.push('space');
    const dir = hitDirection(S, c, hand);
    const fix = new Set(flags.filter(k => (CORRECTABLE[type] || []).includes(k)));
    const cor = makeCorrected(at, c, { hand, type, fix, metrics, dir });
    const { frames: _cf, ...corMetrics } = strokeMetrics(cor, c, hand, type);
    if (sp) corMetrics.space = metrics.space;   // 揮拍空間沒有矯正版（規格 7.8）
    return {
      index: i, key: s.c, manual: s.manual, c, cAuto: s.c, peak: s.peak, type, typeAuto: auto.type, typeName: TYPE_NAME[type],
      a: Math.max(0, c - PRE), b: Math.min(S.n - 1, c + POST), time: S.tv[c],
      metrics, mf, sp, flags, fix: [...fix], dir, cor, corMetrics, partial,
    };
  });
  const diag = diagnose(strokes);
  // 拍攝角度：擊球方向大致朝向或背向鏡頭時，是從正面或背後拍的
  const facing = facingOf(S);
  let view = 'unknown';
  if (strokes.length) {
    const z = strokes.reduce((a, s) => a + Math.abs(s.dir[2]), 0) / strokes.length;
    view = z > 0.8 ? 'frontback' : z < 0.45 ? 'side' : 'diagonal';
  }
  return {
    ok: strokes.length > 0, reason: strokes.length ? null : 'no_stroke',
    S, at, hand, handAuto: found.handAuto, handGuess: found.handGuess, strokes, diag,
    summary: summaryLines(strokes, diag), view, facing, quality, speed, algo: ALGO, T, spacingMode, depthScale: depth.k,
  };
}

/**
 * 球員整段影片大致面向哪裡（相對鏡頭，水平面上的角度，度）：每一格「鼻子減肩中點」的水平方向取單位向量平均。
 * r：平均向量的長度（1＝一直面向同一個方向；越小越分散）。拍攝位置比較用（規格 8.2 的補充）：
 * 實拍同一支影片分析 3 次，差異在 1° 以內；兩個機位（正後方、側後方）差約 70°。擊球方向每拍差很多，比它穩定得多。
 */
export function facingOf(S) {
  let x = 0, z = 0, n = 0;
  for (let i = 0; i < S.n; i++) { if (S.gap && S.gap[i]) continue; const f = forward(S.world[i]); x += f[0]; z += f[2]; n++; }
  if (!n) return null;
  return { deg: Math.round(Math.atan2(x, z) * 180 / Math.PI * 10) / 10, r: Math.round(Math.hypot(x, z) / n * 100) / 100 };
}
/** 這個結果要顯示哪些指標（揮拍空間在 off 模式不顯示）。 */
export const metricsFor = (res) => METRICS.filter(m => !m.spacing || (res && res.spacingMode && res.spacingMode !== 'off'));

/** 揮拍空間在表格與 CSV 裡的文字：有數字就是數字；信心低時寫「量不到」；不適用的拍型寫「不適用」。 */
export function spaceCell(s) {
  if (!applies('space', s.type)) return '不適用';
  if (s.metrics.space == null) return '量不到';
  return s.metrics.space.toFixed(2);
}
export const spaceConfText = (s) => (!s.sp || !applies('space', s.type) ? '不適用' : CONF_NAME[s.sp.conf]);

/**
 * CSV 儲存格的防呆：以 = + - @、Tab、CR 開頭的文字前面加一個單引號，避免試算表把它當公式執行。
 * 單純的數字（例如 −12.3 寫成 -12.3）不改，數值欄才能照常計算。
 */
export const csvSafe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s; };
/** 逐拍數據轉成 CSV 文字。 */
export function tennisCsv(res) {
  const ms = metricsFor(res), hasSpace = ms.some(m => m.spacing);
  const head = ['拍', '時間(秒)', '拍型', ...ms.map(m => `${m.short || m.name}(${m.unit})`), ...(hasSpace ? ['揮拍空間信心'] : []), '超標項目'];
  const rows = res.strokes.map(s => [s.index + 1, s.time.toFixed(2), s.typeName, ...ms.map(m => (m.spacing ? spaceCell(s) : s.metrics[m.key] == null ? '不適用' : s.metrics[m.key].toFixed(1))), ...(hasSpace ? [spaceConfText(s)] : []), s.flags.map(k => METRIC[k].name).join('／')]);
  return [head, ...rows].map(r => r.map(x => `"${csvSafe(x).replace(/"/g, '""')}"`).join(',')).join('\r\n');
}
export { METRICS, applies, TYPE_NAME, sides, J, fmtNum };
