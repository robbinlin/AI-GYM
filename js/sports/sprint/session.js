// 短跑起跑與加速的總入口：影格＋標記 → 地面座標、觸地、逐步指標、起跑事件、分段時間、摘要；另有手動修正、CSV、摘要文字。純函式。
// 規格：docs/sprint/SPEC.md 第 4、5、6 節。
import { savgol, sgWindowFor, median, hampel, fillGaps } from '../../core/signal.js';
import { analyzeView, bodyHeightPx, LM } from '../../core/pose-metrics.js';
import { toCsv } from '../shared/csv.js';
import { buildGround } from './ground.js';
import { detectContacts } from './contacts.js';
import { buildSteps, fpsTier, lowerConf } from './steps.js';
import { detectStart } from './start.js';

// 3 個標記隱含的偏轉超過這個角度、又沒有身高時，步長信心為低
export const YAW_LOW_DEG = 10;
export const SESSION_DEFAULTS = {
  minPosePct: 0.7,        // 找到人的影格 < 70%（從進入到離開畫面）→ 拒絕
  smallH: 160,            // H < 160 像素 → 警告、信心最高為中
  minH: 100,              // H < 100 → 拒絕
  maxYaw: 35,             // 朝鏡頭或背對鏡頭跑 → 拒絕
  jumpFrac: 0.3,          // 相鄰格髖位移 > 0.3 H → 身分跳動
  maxJumpPct: 0.1,
  footVisMin: 0.5,        // 腳的可見度 < 0.5 的影格 > 40% → 不給觸地／騰空
  footVisBadPct: 0.4,
  minContacts: 3,
  heightRange: [0.85, 1.0],   // 節段長度加總 ÷ 身高（規格 5.3 的範圍；改用不受前傾影響的節段長度，見 SPEC 12）
  freqRange: [2, 6.5],    // 步頻不合理 → 提示影片速度
};

/**
 * 上線分級（docs/sprint/TEST_REPORT.md；規格 9.3 逐項）：沒有合用的公開影片，所以
 *   contactTimes：false —— 觸地／騰空時間不顯示（「找不到高幀率的合用影片 → 這兩欄不顯示，不論使用者的幀率多高」）
 *   startCard：false —— 起跑卡不顯示、模式選單只留「途中的幾步」（「沒有合用影片 → 起跑卡不顯示」）
 *   angles：false —— 著地時的小腿角、軀幹角不顯示（連合成的已知答案測試都只在測試入口；沒有任何真實驗證）
 *   lengthNote：步長、速度、分段固定加註「只用合成資料驗證過」
 * 測試入口（analyzeSprint 的 opts.tier = 'full'）全部打開，給單元測試與 e2e 檢查畫面。
 */
export const RELEASE = { contactTimes: false, startCard: false, angles: false, lengthNote: true };
export const TIER_FULL = { contactTimes: true, startCard: true, angles: true, lengthNote: true };

export const REFUSE = {
  no_frames: '影片裡沒有可以分析的畫面。',
  low_fps: (f) => `有效幀率只有 ${f.toFixed(0)} fps，太低了（至少 24 fps）。`,
  no_person: '從跑者進入到離開畫面之間，有太多影格找不到人。',
  too_small: '跑者在畫面裡太小（腳踝到鼻子不到 100 像素），沒辦法分析。請靠近一點或用比較高的解析度拍。',
  not_side: '這個功能需要從正側面拍：跑者看起來是朝鏡頭或背對鏡頭跑。',
  identity: '畫面裡好像有其他人，姿勢模型在不同的人之間跳來跳去。請拍只有一個人在跑的影片。',
  few_contacts: (n) => `只找到 ${n} 次著地，不夠算步長與步頻。`,
};

const cleanS = (arr, fps, span, minAbs) => { const f = fillGaps(hampel(arr, 3, 4, minAbs)).values; return f.length >= 5 ? savgol(Array.from(f), sgWindowFor(fps, span), 2, 0, 1 / fps) : Float64Array.from(f); };
const derivS = (arr, fps, span) => (arr.length >= 5 ? savgol(Array.from(arr), sgWindowFor(fps, span), 2, 1, 1 / fps) : new Float64Array(arr.length));
const deg = (r) => r * 180 / Math.PI;
const lerpT = (ts, vs, tt) => { const n = ts.length; if (!n || !Number.isFinite(tt)) return NaN; if (tt <= ts[0]) return vs[0]; if (tt >= ts[n - 1]) return vs[n - 1]; let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= tt) lo = m; else hi = m; } const f = (tt - ts[lo]) / (ts[hi] - ts[lo]); return vs[lo] + (vs[hi] - vs[lo]) * f; };

/**
 * frames：pose-pass 影格（t 已是真實秒數）。
 * opts：{ mode: 'start'|'fly', markers: [{ x, y, m }] | null, heightM, fps（有效幀率；不給就從影格量）, width, cam（summarizeCamera 的結果）,
 *         edits: { [contactIndex]: { dTouch, dOff }（格）, remove: [index], add: [{ tTouch, tOff, xPx }] }, tier: 'full' | undefined }
 * 只給 v2 入口（session-v2.js）用的兩個選項，不給時輸出逐位不變：
 *   ground：和 buildGround 回傳值同形狀的物件，給了就不呼叫 buildGround。ok: false 但有 groundY 時，地面線仍用來找觸地，不給任何長度。
 *   keepDet：多回傳 internal：{ det, contacts（修正過、還沒拿掉離地時刻）, start }；呼叫端回傳給介面前要拿掉。
 */
export function analyzeSprint(frames, opts = {}) {
  const P = { ...SESSION_DEFAULTS, ...(opts.params || {}) };
  const show = opts.tier === 'full' ? TIER_FULL : RELEASE;
  const mode = show.startCard ? (opts.mode || 'start') : 'fly';
  const refuse = (id, text, extra = {}) => ({ ok: false, refused: { id, text }, mode, show, steps: [], contacts: [], summary: null, start: null, splits: [], ...extra });
  if (!frames?.length) return refuse('no_frames', REFUSE.no_frames);
  const t = frames.map(f => f.t);
  const dts = []; for (let i = 1; i < t.length; i++) dts.push(t[i] - t[i - 1]);
  const fpsEff = opts.fps ?? (dts.length ? 1 / median(dts) : 30);
  const problems = [];
  const quality = { fpsEff, posePct: 0, camera: opts.cam || null, problems, H: NaN, swaps: 0 };
  const tier = fpsTier(fpsEff);
  if (tier.refuse) return refuse('low_fps', REFUSE.low_fps(fpsEff), { quality });
  // 找到人的比例：只算跑者在畫面裡的那一段（第一個到最後一個有人的影格）
  const iv = frames.map((f, i) => (f.lm ? i : -1)).filter(i => i >= 0);
  if (!iv.length) return refuse('no_person', REFUSE.no_person, { quality });
  const span = iv[iv.length - 1] - iv[0] + 1;
  quality.posePct = iv.length / span;
  if (quality.posePct < P.minPosePct) return refuse('no_person', REFUSE.no_person, { quality });
  const view = analyzeView(frames);
  if (view && view.yawDeg > P.maxYaw) return refuse('not_side', REFUSE.not_side, { quality, view });
  const H = bodyHeightPx(frames);
  quality.H = H;
  if (!(H >= P.minH)) return refuse('too_small', REFUSE.too_small, { quality, view });
  // 身分跳動
  const hipRaw = frames.map(f => (f.lm ? (f.lm[LM.lhip][0] + f.lm[LM.rhip][0]) / 2 : NaN));
  const hipYRaw = frames.map(f => (f.lm ? (f.lm[LM.lhip][1] + f.lm[LM.rhip][1]) / 2 : NaN));
  let jumps = 0, pairs = 0;
  for (let i = 1; i < frames.length; i++) if (Number.isFinite(hipRaw[i]) && Number.isFinite(hipRaw[i - 1])) { pairs++; if (Math.hypot(hipRaw[i] - hipRaw[i - 1], hipYRaw[i] - hipYRaw[i - 1]) > P.jumpFrac * H) jumps++; }
  if (pairs && jumps / pairs > P.maxJumpPct) return refuse('identity', REFUSE.identity, { quality, view });
  if (H < P.smallH) problems.push({ id: 'small', text: '跑者在畫面裡太小，腳的位置誤差大；時間與步長的信心最高為中。' });
  const camMoving = !!(opts.cam?.known && opts.cam.moving);
  if (camMoving) problems.push({ id: 'camera', text: '鏡頭有移動，請固定後重拍：這次不給步長、速度、分段與著地位置；觸地改成只用腳的高度判斷，時間的信心為低。' });
  // 地面
  let ground = null;
  if (opts.ground || opts.markers?.length >= 2) {
    ground = opts.ground || buildGround(opts.markers, opts.width ?? 1280);
    for (const w of ground.warnings || []) problems.push({ id: 'ground_' + w.id, text: w.text, level: w.level });
  } else problems.push({ id: 'no_markers', text: '沒有地面標記：只有時間類的數字，沒有步長、速度、分段與著地位置。' });
  const groundOk = !!ground?.ok && !camMoving;
  // 跑的方向
  const valid = hipRaw.filter(Number.isFinite);
  const dirSign = Math.sign(valid[valid.length - 1] - valid[0]) || 1;
  // 觸地
  const det = detectContacts(frames, { fps: fpsEff, H, groundY: ground?.ok || opts.ground ? ground.groundY ?? null : null, cameraMoving: camMoving });
  quality.swaps = det.swaps;
  // 腳的可見度
  const footVis = frames.filter(f => f.lm && Math.max(f.lm[LM.ltoe][3], f.lm[LM.rtoe][3]) >= P.footVisMin).length / Math.max(1, iv.length);
  const footsOk = 1 - footVis <= P.footVisBadPct;
  if (!footsOk) problems.push({ id: 'feet', text: show.contactTimes ? '腳常常看不清楚：不給觸地與騰空時間，步長的信心為低。' : '腳常常看不清楚：步長的信心為低。' });
  // 平滑的髖、肩
  const hipX = cleanS(hipRaw, fpsEff, 0.1, H * 0.05);
  const shRaw = frames.map(f => (f.lm ? (f.lm[LM.lsh][0] + f.lm[LM.rsh][0]) / 2 : NaN));
  const shX = cleanS(shRaw, fpsEff, 0.1, H * 0.05);
  const vHip = derivS(hipX, fpsEff, 0.1), vSh = derivS(shX, fpsEff, 0.1);
  const toM = groundOk ? ground.toMeters : null;
  const hipM = toM ? Array.from(hipX, x => toM(x)) : null;
  const vM = hipM ? derivS(Float64Array.from(hipM), fpsEff, 0.1).map(v => v * dirSign) : null;
  // 起跑事件
  let start = null;
  if (mode === 'start') {
    const st = detectStart({ t, tracks: det.tracks, H, fps: fpsEff, pos: fillGaps(hampel(hipRaw, 3, 4, H * 0.05)).values }, { mPerPx: groundOk ? ground.mPerPxMid : null, dirSign });
    if (!st) problems.push({ id: 'no_static', text: '影片沒有拍到預備不動的姿勢：起跑事件不給，逐步指標照給。' });
    else start = st;
  }
  // 觸地清單：不含影片開頭就在地上的（起跑架上的腳、途中模式第一格就踩著的腳）與結尾沒有離地的
  const tStartCut = start ? (start.tFrontOff ?? start.tFirstMove) : -Infinity;
  let contacts = det.contacts.filter(c => c.tTouch != null && c.tOff != null && c.partial !== 'start' && c.tTouch > tStartCut - 1e-6);
  // 手動修正
  const ed = opts.edits || {};
  const df = 1 / fpsEff;
  contacts = contacts.map((c, i) => ({ ...c, index: i + 1, edited: false }));
  if (ed.remove?.length) contacts = contacts.filter(c => !ed.remove.includes(c.index));
  for (const a of ed.add || []) contacts.push({ track: -1, tTouch: a.tTouch, tOff: a.tOff, xPx: a.xPx, iStart: -1, iEnd: -1, notes: [], edited: true, added: true });
  for (const c of contacts) { const e = ed.shift?.[c.index]; if (e) { c.tTouch += (e.dTouch || 0) * df; c.tOff += (e.dOff || 0) * df; c.edited = true; } }
  contacts.sort((a, b) => a.tTouch - b.tTouch);
  // swap_or_miss：同一隻「關節點腳」連續兩次觸地
  for (let i = 1; i < contacts.length; i++) if (contacts[i].track >= 0 && contacts[i].track === contacts[i - 1].track) { for (const c of [contacts[i - 1], contacts[i]]) if (!c.notes.includes('swap_or_miss')) c.notes.push('swap_or_miss'); }
  // 位置要沿跑的方向遞增
  for (let i = 1; i < contacts.length; i++) if ((contacts[i].xPx - contacts[i - 1].xPx) * dirSign <= 0) { for (const c of [contacts[i - 1], contacts[i]]) if (!c.notes.includes('order')) c.notes.push('order'); }
  for (const c of contacts) c.xM = toM ? toM(c.xPx) : null;
  const edited = !!(ed.remove?.length || ed.add?.length || (ed.shift && Object.keys(ed.shift).length));
  const nC = contacts.length;
  if (nC < P.minContacts) return refuse('few_contacts', REFUSE.few_contacts(nC), { quality, view, ground, contacts: contacts.map(c => ({ ...c, tOff: show.contactTimes && footsOk && tier.contact ? c.tOff : null })), start: null, dirSign, det: opts.tier === 'full' ? det : null, hip: { t, xPx: Array.from(hipX) } });
  // 信心
  let timeConf = 'high';
  if (camMoving) timeConf = 'low';
  if (H < P.smallH) timeConf = lowerConf(timeConf, 'medium');
  let lengthConf = groundOk ? ground.lengthConf : null;
  if (H < P.smallH && lengthConf) lengthConf = lowerConf(lengthConf, 'medium');
  if (!footsOk && lengthConf) lengthConf = 'low';
  // 3 個標記隱含的鏡頭偏轉 > 10°、又沒有填身高可以交叉檢查：分不出是鏡頭偏了還是距離填錯（填錯 10% 確認之後步長可錯 40%），步長信心為低（第二輪審查）
  const yawImp = ground?.ok ? ground.impliedYawDeg : null;
  if (lengthConf && Number.isFinite(yawImp) && Math.abs(yawImp) > YAW_LOW_DEG && !(opts.heightM > 0)) {
    lengthConf = 'low';
    problems.push({ id: 'yaw_noheight', text: `標記表示鏡頭偏了約 ${Math.abs(yawImp).toFixed(0)}°，又沒有填身高可以交叉檢查：分不出是鏡頭真的偏了還是距離填錯，步長信心為低。` });
  }
  // 身高的合理性檢查
  if (groundOk && opts.heightM > 0) {
    // 身體各節的長度加總（踝–膝＋膝–髖＋髖–肩＋肩–鼻，兩腿平均）：跑步時前傾、膝彎也不會變短（「腳踝到鼻子」的高度會）。
    // 一般人體比例約為身高的 0.89 倍；每格用跑者所在位置的局部比例尺換成公尺，取中位數（第一輪審查第 4b 項：恢復規格的 0.85 下限）
    const hm = [];
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    frames.forEach((f, i) => {
      const l = f.lm; if (!l || !Number.isFinite(hipX[i])) return;
      const leg = (dist(l[LM.lank], l[LM.lkn]) + dist(l[LM.lkn], l[LM.lhip]) + dist(l[LM.rank], l[LM.rkn]) + dist(l[LM.rkn], l[LM.rhip])) / 2;
      const sh = mid(l[LM.lsh], l[LM.rsh]), hp = mid(l[LM.lhip], l[LM.rhip]);
      const px = leg + dist(hp, sh) + dist(sh, l[LM.nose]);
      const mpp = Math.abs(ground.toMeters(hipX[i] + 0.5) - ground.toMeters(hipX[i] - 0.5));
      if (px > 0 && mpp > 0) hm.push(px * mpp);
    });
    const r = (hm.length ? median(hm) : H * ground.mPerPxMid) / opts.heightM;
    quality.heightRatio = r;
    if (r < P.heightRange[0] || r > P.heightRange[1]) { problems.push({ id: 'height', text: '標記的距離或位置可能填錯，或跑者不在標記那條線上（用標記換算的身高和你填的差很多）。步長信心為低。' }); lengthConf = 'low'; }
  }
  // 角度：著地那一格，著地腳（軌跡）的小腿角、軀幹角
  const angleAt = (tt, track) => {
    let i = 0; while (i + 1 < t.length && t[i + 1] <= tt) i++;
    if (Math.abs((t[i + 1] ?? Infinity) - tt) < Math.abs(t[i] - tt)) i++;
    const lm = frames[i]?.lm; if (!lm) return {};
    const T = det.tracks[track]; const src = T?.src?.[i];
    const knee = src === 0 ? lm[LM.lkn] : src === 1 ? lm[LM.rkn] : null, ank = src === 0 ? lm[LM.lank] : src === 1 ? lm[LM.rank] : null;
    const sh = [(lm[11][0] + lm[12][0]) / 2, (lm[11][1] + lm[12][1]) / 2], hp = [(lm[23][0] + lm[24][0]) / 2, (lm[23][1] + lm[24][1]) / 2];
    const shin = knee && ank && knee[3] >= 0.5 && ank[3] >= 0.5 ? deg(Math.atan2((knee[0] - ank[0]) * dirSign, ank[1] - knee[1])) : null;
    return { shin, trunk: deg(Math.atan2((sh[0] - hp[0]) * dirSign, hp[1] - sh[1])) };
  };
  const built = buildSteps(contacts, { fpsEff, ground: groundOk ? ground : null, cameraMoving: camMoving, lengthConf, timeConf, angleAt, hipXM: hipM ? (tt) => lerpT(t, hipM, tt) : null, dirSign });
  let steps = built.steps;
  const internal = opts.keepDet ? { det, contacts: contacts.map(c => ({ ...c, notes: [...c.notes] })), start } : null;
  // 不給的數字在結果裡就拿掉（不只是畫面不畫）：離地時刻、原始的觸地／騰空時間、低幀率時單步的時間（審查第 1 項）
  const giveContact = show.contactTimes && footsOk && !!tier.contact;
  if (!giveContact) {
    for (const s of steps) { s.contactSec = null; s.flightSec = null; s.conf.contact = null; s.contactRaw = null; s.flightRaw = null; }
    for (const c of contacts) c.tOff = null;
  }
  if (!tier.step) for (const s of steps) s.stepRaw = null;
  if (!show.angles) for (const s of steps) { s.shinAtTouch = null; s.trunkAtTouch = null; }
  // 步頻的合理性（影片速度選錯）
  const summary = { ...built.summary };
  if (!giveContact) { summary.contactMean = NaN; summary.flightMean = NaN; summary.contactMeanConf = null; }
  if (Number.isFinite(summary.freqMean) && (summary.freqMean > P.freqRange[1] || summary.freqMean < P.freqRange[0])) problems.push({ id: 'freq', text: `步頻 ${summary.freqMean.toFixed(1)} 步／秒不合理，請確認「影片速度」有沒有選對。` });
  // 文字照實際給不給：觸地／騰空時間在上線分級裡不論幀率都不顯示（審查第 9 項）
  if (!tier.step) problems.push({ id: 'fps_step', text: `有效幀率 ${fpsEff.toFixed(0)} fps：只給平均步頻（由頭尾兩次著地算）與步長；單步的步頻要 50 fps 以上。` });
  if (!show.contactTimes) problems.push({ id: 'contact_hidden', text: '觸地與騰空時間暫時不顯示（還沒有用真實的高幀率影片驗證過）。' });
  else if (!tier.contact) problems.push({ id: 'fps_contact', text: `有效幀率 ${fpsEff.toFixed(0)} fps：單步的觸地與騰空時間要 100 fps 以上，這次不給。` });
  if (contacts.some(c => c.notes.includes('swap_or_miss'))) problems.push({ id: 'swap', text: '有幾步可能左右腳對調或漏了一步（表上標出），請看回放確認。' });
  // 起跑事件的其他數字
  if (start) {
    const iOff = start.tFrontOff != null ? t.findIndex(x => x >= start.tFrontOff) : -1;
    start.vAtClear = vM && iOff >= 0 ? vM[iOff] : null;
    const lm = iOff >= 0 ? frames[iOff]?.lm : null;
    if (lm) { const sh = [(lm[11][0] + lm[12][0]) / 2, (lm[11][1] + lm[12][1]) / 2], hp = [(lm[23][0] + lm[24][0]) / 2, (lm[23][1] + lm[24][1]) / 2]; start.trunkAtClear = deg(Math.atan2(hp[1] - sh[1], Math.abs(sh[0] - hp[0]))); }
    start.firstStepM = toM && contacts.length ? Math.abs(contacts[0].xM - toM(start.frontToeX)) : null;
    start.lineToFirstM = toM && contacts.length && opts.markers?.some(m => m.m === 0) ? (contacts[0].xM - 0) * Math.sign(ground.span[1] - ground.span[0] || 1) : null;
    start.audioLagSec = null;
  }
  // 分段時間：髖通過各標記
  const splits = [];
  if (hipM && opts.markers?.length) {
    const sgn = Math.sign(ground.span[1] - ground.span[0]) || 1;
    let ref = start ? start.tFirstMove : null;
    const cross = (m) => { for (let i = 1; i < hipM.length; i++) { const a = (hipM[i - 1] - m) * sgn, b = (hipM[i] - m) * sgn; if (a < 0 && b >= 0) return t[i - 1] + (t[i] - t[i - 1]) * (-a / (b - a)); } return null; };
    const ms = [...new Set(opts.markers.map(p => p.m))].sort((a, b) => a - b);
    const tc = ms.map(cross);
    if (!start) ref = tc.find(x => x != null) ?? null;
    ms.forEach((m, i) => splits.push({ m, t: tc[i] != null && ref != null ? tc[i] - ref : null, tAbs: tc[i] }));
  }
  summary.clearanceSec = start?.clearanceSec ?? null;
  summary.lastSplit = splits.filter(s => s.t != null).pop() || null;
  return {
    ok: true, refused: null, mode, show, view, ground, dirSign, contacts, steps, start: show.startCard ? start : null, splits,
    hip: { t, xPx: Array.from(hipX), xM: hipM, v: vM ? Array.from(vM) : null },
    summary, edited,
    quality: { ...quality, timeConf, lengthConf, footsOk, tier, cameraMoving: camMoving, groundOk, giveContact },
    det: opts.tier === 'full' ? det : null,
    ...(internal ? { internal } : {}),
  };
}

const f3 = (v, d = 3) => (Number.isFinite(v) ? Number(v.toFixed(d)) : '');
export const CSV_FIELDS = ['列', '種類', '步', '著地_秒', '離地_秒', '觸地_秒', '騰空_秒', '步的時間_秒', '步頻_步每秒', '步長_公尺', '速度_公尺每秒', '著地小腿角', '著地軀幹角', '時間信心', '步長信心', '備註'];
/** 每步一列＋起跑事件＋分段。 */
export function sprintCsv(res) {
  const rows = [];
  let k = 0;
  if (res.start) {
    const s = res.start;
    for (const [name, v] of [['第一個動作', s.tFirstMove], ['後腳離地', s.tRearOff], ['前腳離地（起跑離地）', s.tFrontOff]]) rows.push({ '列': ++k, '種類': name, '著地_秒': f3(v) });
    rows.push({ '列': ++k, '種類': '起跑離地時間', '步的時間_秒': f3(s.clearanceSec), '速度_公尺每秒': f3(s.vAtClear ?? NaN, 2), '步長_公尺': f3(s.firstStepM ?? NaN) });
  }
  for (const st of res.steps) rows.push({ '列': ++k, '種類': '步', '步': st.index, '著地_秒': f3(st.tTouch), '離地_秒': f3(st.tTouch + (st.contactSec ?? NaN)), '觸地_秒': f3(st.contactSec ?? NaN), '騰空_秒': f3(st.flightSec ?? NaN), '步的時間_秒': f3(st.stepSec ?? NaN), '步頻_步每秒': f3(st.freq ?? NaN, 2), '步長_公尺': f3(st.lengthM ?? NaN), '速度_公尺每秒': f3(st.speed ?? NaN, 2), '著地小腿角': f3(st.shinAtTouch ?? NaN, 1), '著地軀幹角': f3(st.trunkAtTouch ?? NaN, 1), '時間信心': confName(st.conf.time), '步長信心': confName(st.conf.length), '備註': st.notes.join(' ') });
  for (const sp of res.splits) rows.push({ '列': ++k, '種類': `通過 ${sp.m} m`, '著地_秒': f3(sp.t ?? NaN) });
  return toCsv(CSV_FIELDS, rows);
}
const confName = (c) => ({ high: '高', medium: '中', low: '低' }[c] || '');
export function summaryText(res, o = {}) {
  if (!res.ok) return `短跑分析：${res.refused?.text || '沒有結果'}`;
  const s = res.summary, fx = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '—');
  const lines = [`短跑分析${o.demo ? '（模擬資料）' : ''}${res.edited ? '（已手動修改）' : ''}：${res.mode === 'start' ? '起跑' : '途中的幾步'}`,
    `分析到 ${s.nSteps} 步｜平均步頻 ${fx(s.freqMean, 2)} 步／秒｜平均步長 ${fx(s.lengthMean, 2)} m`];
  if (res.start) lines.push(`起跑離地時間 ${fx(res.start.clearanceSec, 3)} 秒（從第一個動作算，不是電子計時）`);
  if (s.lastSplit) lines.push(`髖通過 ${s.lastSplit.m} m：${fx(s.lastSplit.t, 2)} 秒`);
  lines.push(`信心：時間 ${confName(res.quality.timeConf) || '—'}；距離 ${confName(res.quality.lengthConf) || '—'}；有效幀率 ${fx(res.quality.fpsEff, 0)} fps`);
  return lines.join('\n');
}
export function historyRecord(res, settings = {}) {
  const s = res.summary;
  return { summary: { nSteps: s.nSteps, freqMean: f3(s.freqMean, 2), lengthMean: f3(s.lengthMean), speedLast: f3(s.speedLast, 2) }, start: res.start ? { clearanceSec: f3(res.start.clearanceSec) } : null, splits: res.splits.map(x => ({ m: x.m, t: f3(x.t ?? NaN) })), conf: { time: res.quality.timeConf, length: res.quality.lengthConf }, mode: res.mode, edited: !!res.edited, settings };
}
