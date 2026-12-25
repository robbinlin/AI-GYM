// 功能 B：從擊球聲自動找回合（規格第 7 節）。純函式，Node 可測。
//   analyzeAudio({ samples, sampleRate, t0 }, opts) → { ok, reason, message, onsets, rallies, quality }
//   analyzeOnsets(onsets, info, opts)：尖峰已經有了（含 feat）時直接從這裡開始（模擬與測試用）
//   buildAutoMatch(analysis, meta) → match（mode 'rally'，winner 一律 null）
// 門檻都是暫定值，依據寫在 docs/table-tennis/TEST_REPORT.md；不放寬以求通過。
import { audioOnsets } from '../../shared/onsets.js';
import { addFeatures } from './features.js';
import { classifyKinds, rallyAlternation, KIND_DEFAULTS } from './kinds.js';
import { segmentRallies, adaptiveGap, roughSegments, median } from './rally.js';
import { createMatch, newRally, syncMatch } from '../model.js';

/** 桌球用的尖峰參數（羽球的 audio.js 預設值與行為不變）。 */
export const AUDIO_TT = { hopSec: 0.0025, mergeSec: 0.04, medianSec: 0.3, thresholdDb: 12 };

/** 拒絕與降級的門檻（規格 7.5；暫定，由模擬與實拍決定）。 */
export const QUALITY_TT = {
  silentRms: 1e-4,          // 整段 RMS 低於這個＝幾乎靜音
  snrMinDb: 16,             // 回合裡尖峰強度的中位數（高出背景中位數的 dB）
  bgRateMax: 30,            // 回合以外的背景尖峰率（每分鐘；模擬的假尖峰是每秒 0.2 個＝每分鐘 12 個，不該觸發）
  weakRallyDb: 6,           // 比強的回合中位數小這麼多 dB 的回合算「另一張桌」
  weakRallyFrac: 0.2,       // 這種回合超過這個比例 → 背景規則觸發
  strayMaxDp: 0.055,        // 回合裡夾雜的聲音比例上限（能分類：沒被拍、桌交替序列用到的尖峰比例；鄰桌的聲音會插進回合）
  strayMaxIv: 0.07,         // 同上（不能分類：回合內間隔 < 0.1 秒的比例）
  rallyDurMin: 0.6, rallyDurMax: 30, ralliesPerMinMax: 25,
  maxSec: 20 * 60,          // 7.6：影片上限 20 分鐘
  maxBytes: 1.5e9,          // 7.6：檔案上限 1.5 GB
  minRate: 16000,
};

export const REASONS = {
  noAudio: '這支影片沒有可用的聲音，請改用手動標記。',
  silent: '這支影片沒有可用的聲音，請改用手動標記。',
  tooLong: '影片超過 20 分鐘或檔案超過 1.5 GB：瀏覽器要把整個檔案讀進記憶體才能解出聲音，請先剪成較短的片段（例如一局一個檔）。',
  lowSnr: '擊球聲太小或環境太吵。',
  background: '聽起來不只一張球桌在打。',
  notMatch: '切出來的回合不像比賽。',
  kinds: '分不出球拍聲和落桌聲，拍數只是估計。',
  noRallies: '找不到像回合的聲音。',
};

/** 影片長度與檔案大小的上限檢查（7.6）。回傳 null 或拒絕原因代碼。 */
export function sizeCheck({ duration, bytes }, Q = QUALITY_TT) {
  if ((Number.isFinite(duration) && duration > Q.maxSec) || (Number.isFinite(bytes) && bytes > Q.maxBytes)) return 'tooLong';
  return null;
}

/** 從聲音開始：尖峰 → 特徵 → analyzeOnsets。 */
export function analyzeAudio({ samples, sampleRate, t0 = 0 } = {}, opts = {}) {
  const Q = { ...QUALITY_TT, ...(opts.quality || {}) };
  if (!samples || !samples.length || !(sampleRate > 0)) return refuse('noAudio');
  let s2 = 0; const step = Math.max(1, Math.floor(samples.length / 200000));
  let cnt = 0; for (let i = 0; i < samples.length; i += step) { s2 += samples[i] * samples[i]; cnt++; }
  if (Math.sqrt(s2 / cnt) < Q.silentRms) return refuse('silent');
  const onsets = audioOnsets(samples, sampleRate, { ...AUDIO_TT, ...(opts.audio || {}), t0 });
  const { kindsUsable } = addFeatures(onsets, samples, sampleRate, t0);
  return analyzeOnsets(onsets, { duration: samples.length / sampleRate, t0, sampleRate, kindsUsable }, opts);
}

function refuse(code, extra = {}) {
  return { ok: false, reason: code, message: REASONS[code], onsets: [], rallies: [], quality: { level: 'refuse', reasons: [code] }, ...extra };
}

/**
 * 尖峰清單 → 分類、回合、品質。info：{ duration, sampleRate, kindsUsable, t0 }；opts：{ force（「仍然試試」）, quality, rally, kinds }。
 */
export function analyzeOnsets(onsetsIn, info = {}, opts = {}) {
  const Q = { ...QUALITY_TT, ...(opts.quality || {}) };
  const onsets = onsetsIn.map(o => ({ ...o }));
  const duration = info.duration ?? (onsets.length ? onsets[onsets.length - 1].t - (info.t0 || 0) : 0);
  const rateOk = info.sampleRate == null || info.sampleRate >= Q.minRate;
  const gap = adaptiveGap(onsets, opts.rally);
  const groups = roughSegments(onsets, gap).filter(g => g.length >= 3);
  const KO = { ...KIND_DEFAULTS, ...(opts.kinds || {}) };
  const kc = classifyKinds(onsets, groups, { ...KO, kindsUsable: info.kindsUsable !== false && rateOk });
  let seg;
  if (kc.usable) {
    // 哪一群是球拍：兩種對應各用拍、桌交替的動態規劃切一次，取總分高的（比只看每段第一聲穩）
    const swap = kc.kinds.map(k => (k === 'racket' ? 'table' : k === 'table' ? 'racket' : null));
    const sa = segmentRallies(onsets, kc.kinds, true, { ...(opts.rally || {}), gap });
    const sb = segmentRallies(onsets, swap, true, { ...(opts.rally || {}), gap });
    const tot = (x) => x.rallies.reduce((t, r) => t + (r.alignScore || 0), 0);
    if (tot(sb) > tot(sa)) { kc.kinds = swap; seg = sb; } else seg = sa;
    // 再用切好的回合算交替程度；不夠就當成不能分類重切
    kc.alternation = rallyAlternation(seg.rallies, kc.kinds);
    if (kc.alternation < KO.altMin) {
      kc.usable = false; kc.reason = 'noAlternation';
      kc.kinds = kc.kinds.map(() => null);
      seg = segmentRallies(onsets, kc.kinds, false, { ...(opts.rally || {}), gap });
    }
  } else seg = segmentRallies(onsets, kc.kinds, false, { ...(opts.rally || {}), gap });
  let rallies = seg.rallies;
  onsets.forEach((o, i) => { o.kind = kc.kinds[i]; });
  // ---------- 品質 ----------
  const inR = new Set();
  for (const r of rallies) for (const i of r.idx) inR.add(i);
  const inRallyStr = [...inR].map(i => onsets[i].strength);
  const snrDb = median(inRallyStr) ?? 0;
  // 回合以外：離任何回合（含發球前 3 秒、結束後 3 秒）都遠的尖峰，除以不在這些時段的分鐘數
  const wins = rallies.map(r => [r.tStart - 3, r.tEnd + 3]);
  const near = (t) => wins.some(([a, b]) => t >= a && t <= b);
  const bg = onsets.filter((o, i) => !inR.has(i) && !near(o.t)).length;
  let covered = 0, cEnd = -Infinity;
  for (const [a, b] of wins) { const a2 = Math.max(a, cEnd); if (b > a2) covered += b - a2; cEnd = Math.max(cEnd, b); }
  const freeMin = Math.max(0.25, (duration - covered) / 60);
  // 回合裡夾雜的聲音：能分類時＝回合時段內沒有被交替序列用到的尖峰比例；不能分類時＝回合內間隔 < 0.1 秒的比例
  let stray = 0, strayN = 0;
  for (const r of rallies) {
    if (r.included != null) { stray += r.idx.length - r.included; strayN += r.idx.length; }
    else { for (let k = 1; k < r.idx.length; k++) { strayN++; if (onsets[r.idx[k]].t - onsets[r.idx[k - 1]].t < 0.1) stray++; } }
  }
  const strayFrac = strayN ? stray / strayN : 0;
  // 另一張桌：明顯比較小聲的回合（每回合尖峰強度的中位數比強的那一群小 weakRallyDb 以上）
  const rStr = rallies.map(r => median(r.idx.map(i => onsets[i].strength)));
  const top = rStr.length ? [...rStr].sort((a, b) => b - a)[Math.floor(rStr.length * 0.25)] : 0;
  const weak = rStr.filter(v => v < top - Q.weakRallyDb).length;
  const weakFrac = rallies.length ? weak / rallies.length : 0;
  const backgroundRate = bg / freeMin;
  const durs = rallies.map(r => r.tEnd - r.tStart);
  const medDur = median(durs);
  const perMin = duration > 0 ? rallies.length / (duration / 60) : 0;
  const reasons = [];
  let level = 'ok';
  if (!rallies.length) { reasons.push('noRallies'); level = 'refuse'; }
  else {
    if (snrDb < Q.snrMinDb) { reasons.push('lowSnr'); level = 'refuse'; }
    if (backgroundRate > Q.bgRateMax || weakFrac > Q.weakRallyFrac || strayFrac > (kc.usable ? Q.strayMaxDp : Q.strayMaxIv)) { reasons.push('background'); level = 'refuse'; }
    if (medDur < Q.rallyDurMin || medDur > Q.rallyDurMax || perMin > Q.ralliesPerMinMax) { reasons.push('notMatch'); level = 'refuse'; }
  }
  if (!kc.usable && level !== 'refuse') { reasons.push('kinds'); level = 'low'; }
  else if (!kc.usable) reasons.push('kinds');
  const quality = {
    snrDb: +snrDb.toFixed(1), backgroundRate: +backgroundRate.toFixed(2), weakFrac: +weakFrac.toFixed(3), strayFrac: +strayFrac.toFixed(3),
    clusterSep: +kc.silhouette.toFixed(3), alternation: +kc.alternation.toFixed(3), kindsUsable: kc.usable, kindsReason: kc.reason,
    medianDur: medDur == null ? null : +medDur.toFixed(2), perMin: +perMin.toFixed(2), gap: +gap.toFixed(3), level, reasons,
  };
  // 「仍然試試」：只有背景規則可以這樣降級（全部低信心）
  const forced = opts.force === true && level === 'refuse' && reasons.every(r => r === 'background' || r === 'kinds');
  if (forced) {
    quality.level = 'low'; quality.forced = true;
    rallies = rallies.map(r => ({ ...r, conf: Math.min(r.conf, 0.3), level: 'low', issues: [...r.issues, '仍然試試：全部低信心'] }));
  }
  const ok = quality.level !== 'refuse';
  const main = reasons.find(r => r !== 'kinds') || reasons[0] || null;
  return {
    ok, reason: ok ? (reasons.includes('kinds') ? 'kinds' : null) : main, message: main ? REASONS[ok ? 'kinds' : main] : null,
    onsets: onsets.map(o => ({ t: o.t, strength: o.strength, kind: o.kind ?? null, feat: o.feat ?? null })),
    rallies: rallies.map(r => ({ tStart: r.tStart, tEnd: r.tEnd, onsetIdx: r.onsetIdx, shots: r.shots, shotsApprox: r.shotsApprox, conf: r.conf, level: r.level, issues: r.issues })),
    quality,
  };
}

/**
 * 分析結果 → 比賽紀錄（mode 'rally'，winner 一律 null）。meta：createMatch 的選項（賽別、計分、隊名、video…）。
 * 每個回合帶 auto：{ conf, onsets:[[t, kind]], shotsFrom:'audio', issues, shotsApprox, autoFields:['tStart','tEnd','totalShots'] }。
 */
export function buildAutoMatch(analysis, meta = {}) {
  const m = createMatch({ ...meta, mode: 'rally' });
  m.rallies = (analysis.rallies || []).map((r) => {
    const ons = (analysis.onsets || []).slice(r.onsetIdx[0], r.onsetIdx[1] + 1).map(o => [Math.round(o.t * 1000) / 1000, o.kind ?? null]);
    return newRally({
      tStart: Math.round(r.tStart * 1000) / 1000, tEnd: Math.round(r.tEnd * 1000) / 1000, totalShots: r.shots ?? null,
      auto: { conf: r.conf, onsets: ons, shotsFrom: 'audio', issues: [...r.issues], ...(r.shotsApprox ? { shotsApprox: true } : {}), autoFields: ['tStart', 'tEnd', 'totalShots'] },
    });
  });
  return syncMatch(m);
}
