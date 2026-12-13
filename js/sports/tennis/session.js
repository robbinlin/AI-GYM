// 網球分析的整合：逐格偵測結果 → 揮拍、指標、診斷、矯正版。
import { buildSeries, sides, J } from './series.js';
import { findStrokes, hitDirection, classify, TYPE_NAME } from './strokes.js';
import { strokeMetrics, flagsOf, METRICS, applies } from './metrics.js';
import { diagnose, summaryLines } from './diagnose.js';
import { makeCorrected, CORRECTABLE } from './correct.js';

export const PRE = 32, POST = 18;   // 每一拍的播放範圍：擊球前 32 格到擊球後 18 格
export const PHASES = [{ key: 'ready', name: '準備' }, { key: 'back', name: '引拍' }, { key: 'hit', name: '擊球' }, { key: 'finish', name: '收拍' }];
export function phaseAt(t) { return t < -25 ? 0 : t < -4 ? 1 : t <= 3 ? 2 : 3; }

/**
 * opts：{ hand:'R'|'L'|''（空＝自動）,
 *         types: { [key]: 拍型 }, shift: { [key]: 擊球格微調 },   key＝這一拍原本的擊球格（stroke.key）
 *         skip: [key…] 不是揮拍、要移除的, add: [格…] 手動加進來的 }
 * 回傳 res：{ ok, S, hand, handAuto, strokes, diag, summary, view, quality }
 */
export function analyzeTennis(raw, opts = {}) {
  const S = buildSeries(raw);
  const quality = { total: S.total, detected: S.detected, filled: S.filled, frames: S.n, fps: S.fps, sourceFps: raw.fps, model: raw.timing?.model, delegate: raw.timing?.delegate, msPerFrame: raw.timing?.msPerFrame };
  if (S.n < 20) return { ok: false, reason: 'no_person', S, strokes: [], quality, hand: opts.hand || 'R', diag: { main: [], minor: [], good: [], best: -1, worst: -1 }, summary: ['畫面裡沒有穩定偵測到人。'] };
  const found = findStrokes(S, { hand: opts.hand || undefined });
  const hand = found.hand;
  const at = (i) => S.world[Math.max(0, Math.min(S.n - 1, i))];
  const speed = hand === 'R' ? found.speedR : found.speedL;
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
    const metrics = strokeMetrics(at, c, hand, type);
    const flags = flagsOf(metrics);
    const dir = hitDirection(S, c, hand);
    const fix = new Set(flags.filter(k => (CORRECTABLE[type] || []).includes(k)));
    const cor = makeCorrected(at, c, { hand, type, fix, metrics, dir });
    const corMetrics = strokeMetrics(cor, c, hand, type);
    return {
      index: i, key: s.c, manual: s.manual, c, cAuto: s.c, peak: s.peak, type, typeAuto: auto.type, typeName: TYPE_NAME[type],
      a: Math.max(0, c - PRE), b: Math.min(S.n - 1, c + POST), time: S.tv[c],
      metrics, flags, fix: [...fix], dir, cor, corMetrics,
      partial: c - 25 < 0 || c + 20 > S.n - 1,
    };
  });
  const diag = diagnose(strokes);
  // 拍攝角度：擊球方向大致朝向或背向鏡頭時，是從正面或背後拍的
  let view = 'unknown';
  if (strokes.length) {
    const z = strokes.reduce((a, s) => a + Math.abs(s.dir[2]), 0) / strokes.length;
    view = z > 0.8 ? 'frontback' : z < 0.45 ? 'side' : 'diagonal';
  }
  return {
    ok: strokes.length > 0, reason: strokes.length ? null : 'no_stroke',
    S, at, hand, handAuto: found.handAuto, handGuess: found.handGuess, strokes, diag,
    summary: summaryLines(strokes, diag), view, quality, speed,
  };
}

/** 逐拍數據轉成 CSV 文字。 */
export function tennisCsv(res) {
  const head = ['拍', '時間(秒)', '拍型', ...METRICS.map(m => `${m.name}(${m.unit})`), '超標項目'];
  const rows = res.strokes.map(s => [s.index + 1, s.time.toFixed(2), s.typeName, ...METRICS.map(m => (s.metrics[m.key] == null ? '不適用' : s.metrics[m.key].toFixed(1))), s.flags.map(k => METRICS.find(m => m.key === k).name).join('／')]);
  return [head, ...rows].map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\r\n');
}
export { METRICS, applies, TYPE_NAME, sides, J };
