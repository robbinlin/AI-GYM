// 30 秒椅子坐站（sts30）。規格 docs/fitness/SPEC.md 5.1。純計算。
// u(t) = (hSit − hipY) ÷ (hSit − hStand)：0 坐著、1 站直。看不到臀部有沒有碰到椅面，所以用髖高比例。
import { LM, SIDE_INDEX, isNum, series, smooth, derivative, quantile, robustStd, median, meanOf, idxAt, baseQuality, makeResult, decideConf, hipMid, shMid, torsoLen, dist, angle3raw, smoothAngle, createEma, round } from './common.js';

export const STS_DEFAULTS = {
  window: 30,          // 秒
  uSit: 0.15,          // 坐著
  uStand: 0.90,        // 站直
  uAttempt: 0.60,      // 低於這個不算嘗試
  uExit: 0.45,         // 離開「站」的狀態（遲滯）
  uLast: 0.5,          // 30 秒到的那一刻站起超過一半 → 算一次
  uLeave: 0.05,        // 起身動作起點：離開 0 超過 0.05
  riseCheck: 0.3,      // 之後 0.3 秒內持續上升
  noiseK: 3,           // 速度超過雜訊 3 倍
  noiseKBack: 1,       // 再往前延伸到速度降到雜訊 1 倍以下（實作補充，見 NOTES）
  kneeStand: 160, hipStand: 155,
  yawFront: 55,        // 拍攝角度接近正面：膝角不可靠
  armsDist: 0.6, armsFrac: 0.3,
  stillSec: 0.5, smoothSec: 0.2,
  notSeatedU: 0.5,
  minRange: 0.08,      // 坐與站的髖高差至少 0.08 H，不然沒有看到起身
};

const KEY = [LM.lhip, LM.rhip, LM.lkn, LM.rkn];

function hipY(lm) { return hipMid(lm)[1]; }

/** 把髖高序列切成一段一段的「站起」：u ≥ uAttempt 進入、u ≤ uExit 離開。 */
function bumps(u, d) {
  const out = [];
  let inB = false, s = -1;
  for (let i = 0; i < u.length; i++) {
    if (!inB && u[i] >= d.uAttempt) { inB = true; s = i; }
    else if (inB && u[i] <= d.uExit) { out.push([s, i]); inB = false; }
  }
  if (inB) out.push([s, u.length - 1]);
  return out;
}

/** 由一組 hSit、hStand 算 u。 */
const toU = (y, hSit, hStand) => Array.from(y, v => (hSit - v) / (hSit - hStand));

/**
 * 離線分析。frames：runPosePass 的影格；opts：{ width, height, cam, tStart（手動起點，秒）, d（門檻覆寫） }
 */
export function analyzeSts(frames, opts = {}) {
  const d = { ...STS_DEFAULTS, ...(opts.d || {}) };
  const q = baseQuality(frames, { width: opts.width, height: opts.height, cam: opts.cam, keyIds: KEY, keyPart: 'hip', needFeet: false });
  const res = makeResult('sts30', q);
  res.settings = { window: d.window };
  if (q.refused) return res;
  const fps = q.fps, H = q.H, n = frames.length;
  const t = frames.map(f => f.t);
  const y = smooth(series(frames, hipY), fps, d.smoothSec, 0.01 * H);
  const vy = derivative(series(frames, hipY), fps, d.smoothSec, 0.01 * H);
  const view = q.view, S = SIDE_INDEX[view.side];
  const front = view.yawDeg > d.yawFront;
  const knee = smoothAngle(series(frames, l => angle3raw(l, S.hip, S.kn, S.ank)), fps, d.smoothSec);
  const hip = smoothAngle(series(frames, l => angle3raw(l, S.sh, S.hip, S.kn)), fps, d.smoothSec);
  const trunk = smooth(series(frames, l => { const s = shMid(l), p = hipMid(l); return Math.abs(Math.atan2(s[0] - p[0], p[1] - s[1])) * 180 / Math.PI; }), fps, d.smoothSec, 8);

  // 1. 暫定的坐與站
  const iStill = Math.max(2, idxAt(t, t[0] + d.stillSec));
  const yStart = median(y.slice(0, iStill + 1));
  const hLow = quantile(y, 0.95), hHigh = quantile(y, 0.05);
  if (!(hLow - hHigh > d.minRange * H)) { res.refused = { id: 'no_stand', text: '影片裡沒有看到起身的動作（髖的高度幾乎沒有變）。請確認影片從坐著開始、拍到受測者站起來。' }; return res; }
  const startU = (hLow - yStart) / (hLow - hHigh);
  const manualStart = isNum(opts.tStart);
  let hSit = startU > d.notSeatedU ? hLow : yStart, hStand = hHigh;
  // 2. 用每一次坐下的最低點、站起的最高點修正（兩輪）
  let u = toU(y, hSit, hStand), bs = bumps(u, d);
  for (let iter = 0; iter < 2 && bs.length; iter++) {
    const peaks = bs.map(([a, b]) => { let m = Infinity; for (let i = a; i <= b; i++) m = Math.min(m, y[i]); return m; });
    const troughs = [];
    const segs = [[0, bs[0][0]], ...bs.slice(0, -1).map((b, k) => [b[1], bs[k + 1][0]])];
    for (const [a, b] of segs) { let m = -Infinity; for (let i = a; i <= b; i++) m = Math.max(m, y[i]); if (isNum(m)) troughs.push(m); }
    const lowSits = troughs.filter(v => (hSit - v) / (hSit - hStand) <= d.uSit + 0.1);
    if (lowSits.length && startU <= d.notSeatedU) hSit = median(lowSits);
    hStand = quantile(peaks, 0.1);
    u = toU(y, hSit, hStand); bs = bumps(u, d);
  }
  if (startU > d.notSeatedU && !manualStart) {
    res.refused = { id: 'not_seated', text: '影片一開始不是坐著（髖的位置已經在站起來的一半以上），自動起點不可靠。請在下面的時間軸拖曳「起點」到第一次起身的那一刻。' };
  }

  // 3. 雜訊與起點
  let iOn = -1;
  for (let i = 0; i < n; i++) {
    if (u[i] <= d.uLeave) continue;
    const j = Math.min(n - 1, idxAt(t, t[i] + d.riseCheck));
    let ok = j > i && u[j] > u[i] + 0.05;
    for (let k = i; k <= j && ok; k++) if (u[k] < u[i] - 0.02) ok = false;
    if (ok) { iOn = i; break; }
  }
  const stillEnd = iOn > 0 ? Math.max(2, idxAt(t, t[iOn] - 0.2)) : iStill;
  const noise = Math.max(0.005 * H, robustStd(Array.from(vy.slice(0, stillEnd + 1))));
  let iStart = iOn;
  if (iOn >= 0) {
    let i = iOn;
    while (i > 0 && -vy[i - 1] > d.noiseK * noise) i--;
    while (i > 0 && -vy[i - 1] > d.noiseKBack * noise) i--;
    iStart = i;
  }
  let tStart = manualStart ? opts.tStart : iStart >= 0 ? t[iStart] : NaN;
  if (!isNum(tStart)) { if (!res.refused) res.refused = { id: 'no_start', text: '找不到第一次起身的起點。請在時間軸上拖曳「起點」。' }; tStart = t[0]; }
  const tStop = tStart + d.window;
  const videoEnd = t[n - 1];

  // 4. 每一次站起
  const reps = [];
  bs.forEach(([a, b], k) => {
    let iP = a; for (let i = a; i <= b; i++) if (u[i] > u[iP]) iP = i;
    let iC = -1; for (let i = a; i <= b; i++) if (u[i] >= d.uStand) { iC = i; break; }
    // 起身的起點：往回找到坐著（u ≤ uSit）或兩次之間的最低點
    const prevEnd = k ? bs[k - 1][1] : 0;
    let iS = a; while (iS > prevEnd && u[iS - 1] < u[iS] && u[iS] > d.uSit) iS--;
    const nextA = k + 1 < bs.length ? bs[k + 1][0] : n - 1;
    let iE = b; while (iE < nextA && u[iE + 1] < u[iE] && u[iE] > d.uSit) iE++;
    let dipMin = Infinity; for (let i = b; i <= nextA; i++) dipMin = Math.min(dipMin, u[i]);
    // 最高點附近（u 在最高點 0.03 以內）的最大膝角與髖角
    let kMax = -Infinity, hMax = -Infinity;
    for (let i = a; i <= b; i++) if (u[i] >= u[iP] - 0.03) { kMax = Math.max(kMax, knee[i]); hMax = Math.max(hMax, hip[i]); }
    let trMax = -Infinity; for (let i = iS; i <= iP; i++) trMax = Math.max(trMax, trunk[i]);
    const reasons = [];
    const uPeak = u[iP];
    if (uPeak < d.uStand) reasons.push('not_upright');
    else if (!front && (kMax < d.kneeStand || hMax < d.hipStand)) reasons.push('not_upright');
    if (k + 1 < bs.length && dipMin > d.uSit) reasons.push('no_sit');
    const near = Math.abs(uPeak - d.uStand) < 0.05 || (k + 1 < bs.length && Math.abs(dipMin - d.uSit) < 0.05) || (!front && (Math.abs(kMax - d.kneeStand) < 5 || Math.abs(hMax - d.hipStand) < 5));
    reps.push({
      index: reps.length + 1,
      tStart: t[iS], tPeak: t[iP], tEnd: t[iE], tCount: iC >= 0 ? t[iC] : t[iP],
      valid: !reasons.length, reasons, edited: false, borderline: near,
      values: { uPeak: round(uPeak, 2), knee: front ? null : round(kMax, 0), hip: front ? null : round(hMax, 0), dipAfter: k + 1 < bs.length ? round(dipMin, 2) : null, standSec: round(t[iP] - t[iS], 2), sitSec: round(t[iE] - t[iP], 2), trunkMax: round(trMax, 0) },
    });
  });
  // 5. 30 秒窗：計數記在「站直」的那一刻；30 秒到時正在站起且 u ≥ 0.5 → 算一次
  const uStop = tStop <= videoEnd ? u[idxAt(t, tStop)] : NaN;
  for (const r of reps) {
    r.inWindow = r.tCount >= tStart - 0.05 && r.tCount <= tStop;
    if (r.tStart < tStop && r.tCount > tStop) {
      if (isNum(uStop) && uStop >= d.uLast) { r.inWindow = true; r.valid = true; r.reasons = []; r.rule = 'last_half'; }
      else r.inWindow = false;
    }
    if (r.tCount < tStart - 0.05) r.inWindow = false;
  }
  reps.forEach((r) => { r.auto = { valid: r.valid, reasons: r.reasons.slice() }; });
  res.reps = reps;
  res.timing = { tStart, tStop, seconds: d.window, stopReason: 'window', startAdjusted: manualStart, stopAdjusted: false, autoStart: iStart >= 0 ? t[iStart] : null };

  // 6. 手有沒有幫忙（只當提醒）
  let armsN = 0, armsOut = 0;
  for (let i = 0; i < n; i++) {
    if (t[i] < tStart || t[i] > tStop) continue;
    const l = frames[i].lm; if (!l) continue;
    const tl = torsoLen(l), c = shMid(l);
    const ds = [LM.lwr, LM.rwr].filter(j => l[j][3] >= 0.5).map(j => dist(l[j], c));
    if (!ds.length || !(tl > 0)) continue;
    armsN++; if (Math.max(...ds) > d.armsDist * tl) armsOut++;
  }
  if (armsN && armsOut / armsN > d.armsFrac) res.quality.warnings.push({ id: 'arms', text: `計時期間有 ${(armsOut / armsN * 100).toFixed(0)}% 的畫面手不在胸前，手可能有幫忙撐（只是提醒，不影響次數）。` });
  if (front) res.quality.warnings.push({ id: 'view_front', text: `拍攝角度接近正面（偏離側面約 ${view.yawDeg.toFixed(0)}°），膝角與髖角看不準：只用髖的高度判斷有沒有站直，信心為低。` });
  else if (view.yawDeg > 45) res.quality.warnings.push({ id: 'view_oblique', text: `拍攝角度偏離側面約 ${view.yawDeg.toFixed(0)}°（建議 45° 以內），膝角可能偏小。` });

  // 7. 其他數字：週期、疲勞、前傾
  const win = reps.filter(r => r.inWindow);
  const valid = win.filter(r => r.valid);
  const cyc = [];
  for (let i = 1; i < valid.length; i++) cyc.push(valid[i].tCount - valid[i - 1].tCount);
  res.summary = {
    valid: valid.length, attempts: win.length,
    cycleFirst3: cyc.length >= 4 ? round(meanOf(cyc.slice(0, 3)), 2) : null,
    cycleLast3: cyc.length >= 4 ? round(meanOf(cyc.slice(-3)), 2) : null,
    standSec: round(meanOf(valid.map(r => r.values.standSec)), 2),
    sitSec: round(meanOf(valid.map(r => r.values.sitSec)), 2),
    trunkMax: round(Math.max(...win.map(r => r.values.trunkMax).filter(isNum), -Infinity), 0),
    lastHalf: win.some(r => r.rule === 'last_half'),
  };
  if (!isNum(res.summary.trunkMax)) res.summary.trunkMax = null;
  if (videoEnd < tStop - 1e-6 && !res.refused) {
    const x = Math.max(0, videoEnd - tStart);
    res.refused = { id: 'video_short', text: `影片在開始後 ${x.toFixed(1)} 秒就結束了，不到 ${d.window} 秒。下面列出已完成的 ${reps.filter(r => r.valid && r.tCount >= tStart - 0.05).length} 次，但這不是 ${d.window} 秒測驗的成績。` };
    for (const r of reps) r.inWindow = r.tCount >= tStart - 0.05;
  }
  const borderline = win.some(r => r.borderline);
  res.conf = decideConf({ degraded: front, capMedium: q.capMedium, borderline, viewOk: view.yawDeg <= 45 });
  res.headline = res.refused ? null : { value: valid.length, unit: '次', label: `${d.window} 秒內的有效次數`, attempts: win.length };
  res.explain = `從第一次起身的動作起點算 ${d.window} 秒；每次從坐著站到髖的高度達到站直的 90%（而且膝與髖伸直）再坐回，算一次。`;
  return res;
}

/**
 * 逐格版本（即時模式）：push(frame) → 這一格產生的事件；result() ＝ 把收到的影格交給離線分析（事後修正）。
 * 事件：{ type: 'start', t }、{ type: 'rep', t, valid, reasons, count }、{ type: 'revoke', t, reason, count }（前一下沒坐回去）、{ type: 'end', t, count }。
 * opts：{ d, window, fps }
 */
export function createStsCounter(opts = {}) {
  const d = { ...STS_DEFAULTS, ...(opts.d || {}) };
  const buf = [];
  const ema = createEma(0.08), emaK = createEma(0.1), emaH = createEma(0.1);
  let hSit = NaN, hStand = NaN, thigh = NaN, t0 = NaN, tStart = NaN, ended = false;
  const initY = [], initThigh = [], peaks = [];
  let state = 'sit', peakU = -Infinity, peakY = Infinity, counted = false, kMax = -Infinity, hMax = -Infinity, dip = Infinity, lastRep = null, count = 0;
  const hist = [];
  return {
    push(f) {
      buf.push(f);
      const ev = [];
      if (!f.lm || ended) return ev;
      if (!isNum(t0)) t0 = f.t;
      const S = SIDE_INDEX[opts.side || 'L'];
      const y = ema(hipY(f.lm), f.t);
      const k = emaK(angle3raw(f.lm, S.hip, S.kn, S.ank), f.t), hp = emaH(angle3raw(f.lm, S.sh, S.hip, S.kn), f.t);
      if (f.t - t0 < d.stillSec) { initY.push(y); initThigh.push(dist(f.lm[S.hip], f.lm[S.kn])); return ev; }
      if (!isNum(hSit)) { hSit = median(initY); thigh = median(initThigh); hStand = hSit - 0.85 * thigh; }
      const st = peaks.length >= 2 ? quantile(peaks, 0.1) : hStand;
      const u = (hSit - y) / (hSit - st);
      hist.push({ t: f.t, y });
      if (hist.length > 90) hist.shift();
      if (!isNum(tStart) && u > d.uLeave && hist.length > 3) {
        // 起點：往回找到髖開始往上動的那一格（簡化：髖高離開坐姿 1% H 以內的最後一格）
        let j = hist.length - 1; while (j > 0 && hSit - hist[j - 1].y > 0.01 * thigh * 3) j--;
        tStart = hist[j].t; ev.push({ type: 'start', t: tStart });
      }
      if (isNum(tStart) && f.t > tStart + d.window && !ended) {
        if (state === 'up' && !counted && u >= d.uLast) { count++; ev.push({ type: 'rep', t: f.t, valid: true, reasons: [], count, rule: 'last_half' }); }
        ended = true; ev.push({ type: 'end', t: tStart + d.window, count }); return ev;
      }
      if (state === 'sit') {
        dip = Math.min(dip, u);
        if (u >= d.uAttempt) {
          if (lastRep && dip > d.uSit && lastRep.valid) { lastRep.valid = false; count--; ev.push({ type: 'revoke', t: f.t, reason: 'no_sit', count }); }
          state = 'up'; peakU = u; peakY = y; counted = false; kMax = k; hMax = hp;
        }
      } else {
        if (u > peakU) { peakU = u; peakY = y; }
        kMax = Math.max(kMax, k); hMax = Math.max(hMax, hp);
        if (!counted && u >= d.uStand && (opts.front || (kMax >= d.kneeStand && hMax >= d.hipStand))) {
          counted = true; count++; lastRep = { valid: true }; ev.push({ type: 'rep', t: f.t, valid: true, reasons: [], count });
        }
        if (u <= d.uExit) {
          if (peakU >= d.uStand * 0.97) peaks.push(peakY);
          if (!counted) { lastRep = { valid: false }; ev.push({ type: 'rep', t: f.t, valid: false, reasons: ['not_upright'], count }); }
          state = 'sit'; dip = u;
        }
      }
      return ev;
    },
    result(extra = {}) { return analyzeSts(buf, { ...opts, ...extra }); },
    get frames() { return buf; },
    get count() { return count; },
    get started() { return isNum(tStart); },
    get tStart() { return tStart; },
    get ended() { return ended; },
  };
}
