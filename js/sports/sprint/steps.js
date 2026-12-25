// 短跑：逐步指標（觸地、騰空、步頻、步長、速度、著地時的角度）。純函式。規格：docs/sprint/SPEC.md 5.3、6.2。
import { median } from '../../core/signal.js';

export const STEP_DEFAULTS = {
  fpsContactHigh: 200,   // ≥ 200：單步觸地／騰空信心高
  fpsContact: 100,       // 100–199：給，信心中；< 100 不給單步觸地／騰空
  fpsStep: 50,           // ≥ 50 才給單步的步頻
  fpsMin: 24,            // < 24 拒絕
  extrapFrac: 0.3,       // 著地點在標記範圍之外超過範圍長度的 30% → 步長信心低
};

const lower = (a, b) => { const r = { high: 3, medium: 2, low: 1 }; if (a == null) return b; if (b == null) return a; return r[a] <= r[b] ? a : b; };
export { lower as lowerConf };

/** 時間類指標的幀率分級（6.2）。 */
export function fpsTier(fpsEff, P = STEP_DEFAULTS) {
  if (fpsEff < P.fpsMin) return { refuse: true };
  return {
    contact: fpsEff >= P.fpsContactHigh ? 'high' : fpsEff >= P.fpsContact ? 'medium' : null,
    step: fpsEff >= P.fpsStep ? (fpsEff >= P.fpsContact ? 'high' : 'medium') : null,
  };
}

/**
 * contacts：[{ tTouch, tOff, xPx, xM, track, notes }]（依時間排序、不含起跑架上的部分）。
 * ctx：{ fpsEff, ground（buildGround）, cameraMoving, lengthConf, timeConf, angleAt(t, track) → { shin, trunk }, hipXM(t), dirSign, span }
 * 回傳 steps（第 i 步＝第 i 次觸地到第 i+1 次觸地）與每次觸地的單步數字。
 */
export function buildSteps(contacts, ctx) {
  const P = { ...STEP_DEFAULTS, ...(ctx.params || {}) };
  const tier = fpsTier(ctx.fpsEff, P);
  const hasLen = !!ctx.ground?.ok && !ctx.cameraMoving;
  const steps = [];
  const span = ctx.ground?.span, spanLen = span ? span[1] - span[0] : null;
  for (let i = 0; i + 1 < contacts.length; i++) {
    const a = contacts[i], b = contacts[i + 1];
    const notes = [...(a.notes || [])];
    const stepSec = b.tTouch - a.tTouch;
    const contactSec = a.tOff != null ? a.tOff - a.tTouch : NaN;
    const flightSec = a.tOff != null ? b.tTouch - a.tOff : NaN;
    if (Number.isFinite(flightSec) && flightSec < 0) notes.push('double_support');
    let timeConf = ctx.timeConf ?? 'high';
    if ((a.notes || []).includes('swap_or_miss') || (b.notes || []).includes('swap_or_miss')) { timeConf = 'low'; if (!notes.includes('swap_or_miss')) notes.push('swap_or_miss'); }
    const lengthM = hasLen ? Math.abs(b.xM - a.xM) : NaN;
    let lenConf = hasLen ? (ctx.lengthConf ?? 'high') : null;
    if (hasLen && spanLen) {
      const out = (x) => Math.max(0, span[0] - x, x - span[1]);
      if (Math.max(out(a.xM), out(b.xM)) > P.extrapFrac * spanLen) { lenConf = 'low'; notes.push('extrapolated'); }
    }
    if (notes.includes('swap_or_miss')) lenConf = lenConf && 'low';
    // 這一步的著地點沒有沿跑的方向前進（例如姿勢模型跳到旁邊的人）：|Δx| 沒有意義，步長與速度不給、時間信心低（審查第 10 項）
    const backwards = Number.isFinite(a.xPx) && Number.isFinite(b.xPx) && (b.xPx - a.xPx) * (ctx.dirSign || 1) <= 0;
    if (backwards) { timeConf = 'low'; if (!notes.includes('order')) notes.push('order'); }
    const ang = ctx.angleAt ? ctx.angleAt(a.tTouch, a.track) : {};
    steps.push({
      index: i + 1, tTouch: a.tTouch, track: a.track,
      contactSec: tier.contact ? contactSec : null, flightSec: tier.contact ? flightSec : null,
      contactRaw: contactSec, flightRaw: flightSec,
      stepSec: tier.step ? stepSec : null, stepRaw: stepSec, freq: tier.step ? 1 / stepSec : null,
      lengthM: hasLen && !backwards ? lengthM : null, speed: hasLen && !backwards && tier.step ? lengthM / stepSec : null,
      shinAtTouch: ang.shin ?? null, trunkAtTouch: ang.trunk ?? null,
      touchAheadOfHipM: hasLen && ctx.hipXM ? (a.xM - ctx.hipXM(a.tTouch)) * (ctx.dirSign || 1) : null,
      conf: { time: lower(timeConf, tier.contact ? tier.contact : tier.step ? tier.step : 'low'), contact: tier.contact ? lower(timeConf, tier.contact) : null, length: backwards ? null : lenConf },
      notes,
    });
  }
  const tt = contacts.map(c => c.tTouch);
  const n = contacts.length;
  const freqMean = n >= 2 ? (n - 1) / (tt[n - 1] - tt[0]) : NaN;
  const lens = steps.map(s => s.lengthM).filter(Number.isFinite);
  const cts = steps.map(s => s.contactRaw).filter(Number.isFinite), fts = steps.map(s => s.flightRaw).filter(Number.isFinite);
  const summary = {
    nSteps: steps.length, nContacts: n, freqMean,
    lengthMean: lens.length ? lens.reduce((x, y) => x + y, 0) / lens.length : NaN,
    contactMean: cts.length ? cts.reduce((x, y) => x + y, 0) / cts.length : NaN,
    flightMean: fts.length ? fts.reduce((x, y) => x + y, 0) / fts.length : NaN,
    contactMeanConf: tier.contact ?? (cts.length ? 'low' : null),
    speedLast: steps.length && Number.isFinite(steps[steps.length - 1].speed) ? steps[steps.length - 1].speed : NaN,
    medianStepSec: median(steps.map(s => s.stepRaw)),
  };
  return { steps, summary, tier };
}
