// 短跑 v2 的閘門：每一項指標能不能給、給成「量測」還是「估計 ±」。純函式。規格：docs/sprint/SPEC_V2.md 5.2 第 4 條、5.3、第 6 節的等級欄。
// 歸屬：P0 建立，之後只有整合者改。各包不要在自己的模組裡寫死幀率或樣本數的門檻，一律問 levelFor。
//
//   levelFor(key, ctx)      → 'measure' | 'estimate' | 'hidden'：證據（閘門表）、幀率、比例尺、樣本數四者取最嚴格的
//   gateInfo(key, ctx)      → { level, reason }：同上，另外說明為什麼不給
//   gateEst(key, ctx, e)    → est：把模組算好的 est 套上等級與 ± 上限；不顯示的數字（value、err、rel、inputs）在這裡就拿掉
//   hiddenEst(reason)       → 沒有數字的 est
//   anyOpen(source)         → 上線分級有沒有任何一項打開
//   CANDIDATES              → 合成資料的涵蓋率合格、等真實影片驗證的項目（只是紀錄，閘門不讀它）
//
//   ctx：{ source（姿勢來源，預設 mediapipe）, tier（'full'＝測試入口）, fps（有效幀率）, mode（'start'|'flyzone'|'pass'）,
//          scope（'step' 單步，預設；'mean' 全段平均）, n（平均用了幾步）, nPerFoot（兩隻腳裡次數較少的）, durSec（連續有效質心的秒數）,
//          scaleKind（calib.kind；沒有比例尺＝'none'）, scaleRel（σ_scale，相對誤差）, point（角度的時刻：'td'|'mid'|'to'）, feetOk（腳看不看得清楚） }
//   缺了該有的 ctx（例如需要比例尺而沒給 scaleRel）一律 hidden，不猜。
import { est, LEVELS } from '../shared/estimate.js';

/** 幀率分級的下限（有效幀率，容許 0.5 fps：119.88 算 120）。低於最後一級 → 拒絕。 */
export const FPS_BANDS = [200, 100, 50, 24];
export const FPS_TOL = 0.5;
export const SCALE_MAX = 0.10;      // 比例尺的相對誤差 > 10 % → 不給任何長度與速度（4.7）
export const MIN_MEAN = 3;          // 平均值至少 3 步
export const MIN_PER_FOOT = 3;      // 兩腳差：每隻腳至少 3 次著地
export const MIN_COM_SEC = 0.5;     // 速度曲線：至少 0.5 秒連續的有效質心
export const C12 = '只用合成資料驗證過';

/** 差值類的指標（值可以接近 0）用絕對上限，不用「誤差 ÷ 數值」：秒、公尺、度、百分點。 */
export const ABS_CAP = { tdTime: 0.06, toTime: 0.06, tdDist: 0.08, angTrunk: 8, angShank: 8, angThigh: 8, angKnee: 8, angHip: 8, asymTime: 5, asymLength: 5 };

/**
 * 第 6 節的等級（通過 11.4 的真實影片門檻之後）；只給測試入口 tier: 'full' 用。
 * fps：≥ 200｜100–199｜50–99｜24–49 四級；'mean'＝單步不給、全段平均是估計。
 * needs：'scale'＝要比例尺；'markers'＝要實體標記（身高換算不行）。modes：只在這些模式給。feet：腳看不清楚時不給。midOnly：這幾級只給觸地中點。
 */
export const GATES_VALIDATED = {
  contact: { fps: ['measure', 'estimate', 'mean', 'hidden'], feet: true },
  flight: { fps: ['measure', 'estimate', 'mean', 'hidden'], feet: true },
  stepTime: { fps: ['measure', 'measure', 'estimate', 'mean'] },
  freq: { fps: ['measure', 'measure', 'estimate', 'mean'] },
  duty: { fps: ['estimate', 'estimate', 'hidden', 'hidden'], feet: true },
  fcRatio: { fps: ['estimate', 'estimate', 'hidden', 'hidden'], feet: true },
  asymTime: { fps: ['estimate', 'estimate', 'hidden', 'hidden'], feet: true, perFoot: true, modes: ['flyzone', 'pass'] },
  asymLength: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'scale', perFoot: true, modes: ['flyzone', 'pass'] },
  startClear: { fps: ['estimate', 'estimate', 'hidden', 'hidden'], modes: ['start'] },
  length: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'scale' },
  stepSpeed: { fps: ['estimate', 'estimate', 'estimate', 'mean'], needs: 'scale' },
  tdDist: { fps: ['estimate', 'estimate', 'hidden', 'hidden'], needs: 'scale' },
  comSpeed: { fps: ['estimate', 'estimate', 'estimate', 'hidden'], needs: 'scale', com: true },
  splitSeg: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'markers' },
  splitStart: { fps: ['estimate', 'estimate', 'estimate', 'hidden'], needs: 'markers', modes: ['start'] },
  flyTime: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'markers', modes: ['flyzone'] },
  flySpeed: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], needs: 'markers', modes: ['flyzone'] },
  tdTime: { fps: ['estimate', 'estimate', 'estimate', 'estimate'] },                      // 影片裡的著地時刻
  toTime: { fps: ['estimate', 'estimate', 'estimate', 'estimate'] },                      // 離地時刻；另外還要給觸地時間（session-v2）
  angTrunk: { fps: ['estimate', 'estimate', 'estimate', 'hidden'], midOnly: [2] },
  angShank: { fps: ['estimate', 'estimate', 'hidden', 'hidden'] },
  angThigh: { fps: ['estimate', 'estimate', 'hidden', 'hidden'] },
  angKnee: { fps: ['estimate', 'estimate', 'hidden', 'hidden'] },
  angHip: { fps: ['estimate', 'estimate', 'hidden', 'hidden'] },
  angAnkle: { fps: ['hidden', 'hidden', 'hidden', 'hidden'] },
  heightScale: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], anyFps: true },   // 身高換算這個比例尺來源本身（11.4 的 H 項）
  fvSplits: { fps: ['estimate', 'estimate', 'estimate', 'estimate'], anyFps: true },      // 使用者輸入的分段時間，和影片的幀率無關
  fvVideo: { fps: ['hidden', 'hidden', 'hidden', 'hidden'] },                             // v2 不打算打開（第 7 節）
};

/**
 * 上線分級：每個姿勢來源各自的證據（11.4）。目前沒有任何真實影片，所以全部是 hidden（規則只寫在 SPEC_V2 5.3：合成資料不能讓任何一項離開 hidden）。
 * 合成資料的涵蓋率只決定哪些項目「有資格」去做真實影片的驗證，見下面的 CANDIDATES。
 * 把一項從 hidden 打開是一次獨立的提交，訊息指向 docs/sprint/TEST_REPORT.md 的真實影片證據。沒有列在這裡的來源、沒有列出的項目一律 hidden。
 * 單步與全段平均的誤差不一樣（平均只剩頭尾兩個事件），所以各有自己的鍵：scope: 'mean' 看 MEAN_KEY 對應的那一個。
 */
export const GATES = {
  mediapipe: {
    contact: 'hidden',
    flight: 'hidden',
    stepTime: 'hidden',
    freq: 'hidden',
    duty: 'hidden',
    fcRatio: 'hidden',
    asymTime: 'hidden',
    asymLength: 'hidden',
    startClear: 'hidden',
    length: 'hidden',
    stepSpeed: 'hidden',
    tdDist: 'hidden',
    comSpeed: 'hidden',
    splitSeg: 'hidden',
    splitStart: 'hidden',
    flyTime: 'hidden',
    flySpeed: 'hidden',
    tdTime: 'hidden',
    toTime: 'hidden',
    angTrunk: 'hidden',
    angShank: 'hidden',
    angThigh: 'hidden',
    angKnee: 'hidden',
    angHip: 'hidden',
    angAnkle: 'hidden',
    heightScale: 'hidden',
    fvSplits: 'hidden',
    fvVideo: 'hidden',
    contactMean: 'hidden',
    flightMean: 'hidden',
    stepTimeMean: 'hidden',
    freqMean: 'hidden',
    lengthMean: 'hidden',
    stepSpeedMean: 'hidden',
  },
};
/** 全段平均在上線分級看的鍵。 */
export const MEAN_KEY = { contact: 'contactMean', flight: 'flightMean', stepTime: 'stepTimeMean', freq: 'freqMean', length: 'lengthMean', stepSpeed: 'stepSpeedMean' };

/**
 * 候選：± 的 2σ 涵蓋率在合成資料的每一格（三種模式 × 四種幀率）都 ≥ 90 % 的項目，和它還要通過 11.4 的哪一項。每一格要在五種情況下各自合格：
 * 所有非理想形狀一起開、最極端的著地減速、兩隻腳的著地形狀相反（全部與一半的強度）、每次著地的形狀各自隨機。
 * 只是紀錄：沒有任何程式用它決定等級，列在這裡不代表可以顯示。needs：11.4 的項目代號；worst：五種情況裡最差的一格的涵蓋率（%，捨去小數，TEST_REPORT.md 10.6、10.8，步數很少的格子不算）；
 * limit：已知不成立、而這支影片自己看不出來的情況（真實影片驗證時要另外看）。沒有列的都不合格或沒辦法用這個方法檢查，理由也在 10.6、10.8。
 *   離地時刻（toTime）量過、不合格：所有形狀一起開時起跑 240 fps 87 %、120 fps 88 %（腳尖先抬起來，離地偏早約 16 毫秒）。
 *   平均值（…Mean）在起跑模式很少顯示：240、120 fps 只有 7–8 % 的影片有（有一步可疑就不給），所以合格的證據主要來自途中跑與飛行區。
 */
const DRIFT = '著地的形狀從第一次到最後一次一路在變時涵蓋率只有 93 %（起跑 240、120 fps 與飛行區 240 fps 只有 80–88 %）：每一步都差同樣的量，步與步之間看不出來。起跑時著地方式本來就會變，不能靠這個 ±';
const EVEN = '真正的兩腳差剛好和兩腳著地方式的差抵消時，步的時間沒有奇偶差，± 就會太小';
export const CANDIDATES = {
  tdTime: { needs: 'A', worst: 90 },                       // 只有著地時刻
  stepTime: { needs: 'A', worst: 99, limit: EVEN },
  freq: { needs: 'A', worst: 99, limit: EVEN },
  stepTimeMean: { needs: 'A', worst: 94, limit: DRIFT },
  freqMean: { needs: 'A', worst: 94, limit: DRIFT },
  length: { needs: 'C', worst: 95 },
  lengthMean: { needs: 'C', worst: 96 },
  stepSpeed: { needs: 'C', worst: 98, limit: EVEN },
  stepSpeedMean: { needs: 'C', worst: 97 },
  splitSeg: { needs: 'C', worst: 91 },
  flyTime: { needs: 'F', worst: 91 },
  flySpeed: { needs: 'F', worst: 90 },
  splitStart: { needs: 'S', worst: 98 },
  startClear: { needs: 'S', worst: 96 },
  comSpeed: { needs: 'M', worst: 91 },
  angTrunk: { needs: 'G', worst: 99 },
};
const RANK = { measure: 0, estimate: 1, hidden: 2 };
const own = (o, k) => (o != null && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** 幀率落在哪一級（0–3）；太低或不是數字 → null。 */
export function fpsBand(fps) {
  if (!Number.isFinite(fps)) return null;
  const i = FPS_BANDS.findIndex(b => fps >= b - FPS_TOL - 1e-9);
  return i < 0 ? null : i;
}

export function gateInfo(key, ctx = {}) {
  const row = own(GATES_VALIDATED, key);
  if (!row) return { level: 'hidden', reason: '沒有這一項' };
  const lim = [];                                    // 每一條限制：[等級, 原因]
  const mean = ctx.scope === 'mean';
  // 1. 證據
  if (ctx.tier !== 'full') {
    const g = own(own(GATES, ctx.source ?? 'mediapipe'), mean ? own(MEAN_KEY, key) ?? key : key);
    lim.push([LEVELS.includes(g) ? g : 'hidden', '這一項還沒有用真實影片驗證過，不顯示']);
  }
  // 2. 幀率
  const band = row.anyFps ? 0 : fpsBand(ctx.fps);
  if (band == null) lim.push(['hidden', '有效幀率太低']);
  else {
    const cell = row.fps[band];
    if (cell === 'mean') lim.push(mean ? ['estimate', ''] : ['hidden', '這個幀率只給全段平均，不給單步的數字']);
    else lim.push([cell, '這個幀率量不到這一項']);
    if (row.midOnly?.includes(band) && ctx.point !== 'mid') lim.push(['hidden', '這個幀率只給觸地中點的角度']);
  }
  // 3. 模式、腳看不看得清楚
  if (row.modes && !row.modes.includes(ctx.mode)) lim.push(['hidden', '這個模式不給這一項']);
  if (row.feet && ctx.feetOk === false) lim.push(['hidden', '腳常常看不清楚，不給這一項']);
  // 4. 比例尺
  if (row.needs) {
    const kind = ctx.scaleKind;
    if (kind !== 'markers' && kind !== 'preset' && kind !== 'height') lim.push(['hidden', '沒有可用的比例尺']);
    else if (row.needs === 'markers' && kind === 'height') lim.push(['hidden', '這一項要有實體的標記，身高換算不能用']);
    else if (!(ctx.scaleRel >= 0)) lim.push(['hidden', '算不出比例尺的誤差']);
    else if (ctx.scaleRel > SCALE_MAX) lim.push(['hidden', `比例尺估不準（±${Math.round(ctx.scaleRel * 100)} %）`]);
    if (kind === 'height') { const h = gateInfo('heightScale', { source: ctx.source, tier: ctx.tier }); lim.push([h.level, h.reason]); }
  }
  // 5. 樣本數
  if (mean && !(ctx.n >= MIN_MEAN)) lim.push(['hidden', `資料不足（至少 ${MIN_MEAN} 步）`]);
  if (row.perFoot && !(ctx.nPerFoot >= MIN_PER_FOOT)) lim.push(['hidden', `資料不足（每隻腳至少 ${MIN_PER_FOOT} 次著地）`]);
  if (row.com && !mean && !(ctx.durSec >= MIN_COM_SEC - 1e-9)) lim.push(['hidden', `質心連續看得到的時間不到 ${MIN_COM_SEC} 秒`]);
  let out = lim[0];
  for (const l of lim) if (RANK[l[0]] > RANK[out[0]]) out = l;
  return { level: out[0], reason: out[0] === 'hidden' ? out[1] : '' };
}
export const anyOpen = (source = 'mediapipe') => Object.values(own(GATES, source) ?? {}).some(g => g !== 'hidden');
export function levelFor(key, ctx) { return gateInfo(key, ctx).level; }

export const hiddenEst = (reason) => est(null, null, { level: 'hidden', hiddenReason: reason || undefined });

/**
 * 模組算好的 est 套上閘門。等級由閘門決定（模組自己回傳 hidden 時保持 hidden）；有 ABS_CAP 的項目用絕對上限。
 * 註：est() 的 maxRel 不接受 Infinity（會退回 30 %），值剛好是 0 時相對誤差是無限大，所以絕對上限的 show 在這裡自己算。
 */
export function gateEst(key, ctx, e) {
  const g = gateInfo(key, ctx);
  if (g.level === 'hidden') return hiddenEst(g.reason);
  if (!e || e.level === 'hidden') return hiddenEst(e?.reason);
  const note = ctx.tier !== 'full' && !e.note.includes(C12) ? [e.note, C12].filter(Boolean).join('；') : e.note;
  const cap = own(ABS_CAP, key);
  const out = est(e.value, e.err, { level: g.level, inputs: e.inputs, missing: e.missing, note, formula: e.formula, refs: e.refs, noValueReason: e.value == null ? e.reason : undefined, ...(cap ? { maxRel: Number.MAX_VALUE } : {}) });
  if (cap && !out.missing.length && out.value != null && out.err != null) {
    out.show = out.err <= cap;
    out.reason = out.show ? '' : '這支影片估不準：誤差超過這一項的上限';
  }
  if (!out.show) { out.value = null; out.err = null; out.rel = null; out.inputs = {}; }
  return out;
}
