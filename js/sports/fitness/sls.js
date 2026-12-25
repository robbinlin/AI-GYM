// 單腳站立（sls）。規格 docs/fitness/SPEC.md 5.3。純計算。正面拍。
// 地面高度 g＝開頭雙腳站立時兩腳最低點的中位數；抬起的那一腳離地超過 0.02 H 開始計時。
import { LM, isNum, series, smooth, median, std, idxAt, baseQuality, makeResult, decideConf, shMid, torsoLen, dist, round, createEma } from './common.js';
import { footLowY } from '../../core/jump.js';

export const SLS_DEFAULTS = {
  liftDiff: 0.05,       // 兩腳踝高度差 > 0.05 H
  liftSec: 0.2,         // 持續 ≥ 0.2 秒
  offGround: 0.02,      // 抬起腳的最低點離地 > 0.02 H
  downSec: 0.1,         // 放下要持續 0.1 秒才算（去雜訊；實作補充）
  supportMove: 0.04,    // 支撐腳腳踝離開中位位置 > 0.04 H
  moveSec: 0.1,
  handsDist: 0.35,      // 手腕離同側髖 > 0.35 × 軀幹長
  handsSec: 0.3,
  minHold: 1.0,         // 不到 1 秒不算一次嘗試
  limit: 60,            // 時間上限（秒）
  stillSec: 0.5, smoothSec: 0.15,
};

const SIDES = {
  L: { ank: LM.lank, heel: LM.lheel, toe: LM.ltoe, wr: LM.lwr, hip: LM.lhip },
  R: { ank: LM.rank, heel: LM.rheel, toe: LM.rtoe, wr: LM.rwr, hip: LM.rhip },
};
const lowOf = (S) => (l) => Math.max(l[S.heel][1], l[S.toe][1], l[S.ank][1]);
export const SIDE_NAME = { L: '左腳', R: '右腳' };
export const STOP_NAME = { foot_down: '抬起的腳放下了', support_moved: '支撐腳移動了（跳或挪動）', hands_off: '手離開腰', time_limit: '到達時間上限', video_end: '影片結束時還沒放下' };

/**
 * frames；opts：{ width, height, cam, limit（秒）, handsRule（雙手叉腰規則）, eyes: 'open'|'closed', swapSides（鏡像：左右對調）, d }
 */
export function analyzeSls(frames, opts = {}) {
  const d = { ...SLS_DEFAULTS, ...(opts.d || {}), ...(opts.limit ? { limit: opts.limit } : {}) };
  const q = baseQuality(frames, { width: opts.width, height: opts.height, cam: opts.cam, keyIds: [LM.lank, LM.rank], keyPart: 'ankle', needFeet: true, refuseCameraMove: true });
  const res = makeResult('sls', q);
  res.settings = { limit: d.limit, handsRule: !!opts.handsRule, eyes: opts.eyes || 'open' };
  if (q.refused) return res;
  const fps = q.fps, H = q.H, n = frames.length, t = frames.map(f => f.t);
  const sm = (fn, min = 0.004) => smooth(series(frames, fn), fps, d.smoothSec, min * H);
  const low = { L: sm(lowOf(SIDES.L)), R: sm(lowOf(SIDES.R)) };
  const ank = { L: sm(l => l[LM.lank][1]), R: sm(l => l[LM.rank][1]) };
  const ankX = { L: sm(l => l[LM.lank][0]), R: sm(l => l[LM.rank][0]) };
  const shX = sm(l => shMid(l)[0]);
  const iStill = Math.max(2, idxAt(t, t[0] + d.stillSec));
  // 開頭要雙腳站立
  const diff0 = median(Array.from({ length: iStill + 1 }, (_, i) => Math.abs(ank.L[i] - ank.R[i])));
  if (diff0 > d.liftDiff * H) { res.refused = { id: 'not_double', text: '影片一開始不是雙腳站立（兩腳的高度不一樣）。請讓影片從雙腳站好開始，再抬腳。' }; return res; }
  const g = median(Array.from({ length: iStill + 1 }, (_, i) => footLowY(frames[i].lm)).filter(isNum));
  const off = (side, i) => g - low[side][i];          // 抬起腳的最低點離地多少（像素，往上為正）
  const handsOK = opts.handsRule ? (side, i) => {
    const l = frames[i].lm; if (!l) return true;
    const tl = torsoLen(l) || 1;
    return dist(l[SIDES[side].wr], l[SIDES[side].hip]) <= d.handsDist * tl;
  } : null;

  const attempts = [];
  let i = iStill;
  const minRun = (sec) => Math.max(1, Math.round(sec * fps));
  while (i < n) {
    // 找下一次抬腳：兩腳踝高度差 > 0.05 H 持續 0.2 秒
    let iLift = -1, side = null;
    for (let j = i, run = 0, sd = null; j < n; j++) {
      const dl = ank.R[j] - ank.L[j];  // 正：左腳較高（y 較小）
      const s = dl > d.liftDiff * H ? 'L' : dl < -d.liftDiff * H ? 'R' : null;
      if (s && s === sd) { run++; } else { run = s ? 1 : 0; sd = s; }
      if (s && t[j] - t[j - run + 1] >= d.liftSec - 1e-9) { iLift = j - run + 1; side = s; break; }
    }
    if (iLift < 0) break;
    // 起點：往回找到離地 > 0.02 H 的第一格（往回內插）
    let iS = iLift;
    while (iS > i && off(side, iS - 1) > d.offGround * H) iS--;
    let tStart = t[iS];
    if (iS > 0) { const a = off(side, iS - 1), b = off(side, iS), thr = d.offGround * H; if (b > thr && a <= thr && b > a) tStart = t[iS - 1] + (t[iS] - t[iS - 1]) * (thr - a) / (b - a); }
    const other = side === 'L' ? 'R' : 'L';
    // 先找「放下」的時間（暫定終點），用來算支撐腳的中位位置
    const downAt = (from) => { const k = Math.max(1, minRun(d.downSec)); let run = 0; for (let j = from; j < n; j++) { if (off(side, j) <= d.offGround * H) { run++; if (run >= k) return j - run + 1; } else run = 0; } return -1; };
    const iDown = downAt(iS + 1);
    const iEndProv = iDown >= 0 ? iDown : n - 1;
    // 支撐腳的原位：站立開始後 1 秒內（或站立期間的前半）的中位位置；整段的中位數在早早就挪動時會落在挪動後的位置
    const iRef = Math.min(iEndProv, Math.max(iS + 2, Math.min(idxAt(t, t[iS] + 1), Math.round((iS + iEndProv) / 2))));
    const sup = { x: median(ankX[other].slice(iS, iRef + 1)), y: median(ank[other].slice(iS, iRef + 1)) };
    const cands = [];
    if (iDown >= 0) cands.push({ i: iDown, reason: 'foot_down' });
    const kMove = minRun(d.moveSec);
    for (let j = iS, run = 0; j <= iEndProv; j++) {
      const m = Math.hypot(ankX[other][j] - sup.x, ank[other][j] - sup.y) > d.supportMove * H;
      run = m ? run + 1 : 0;
      if (run >= kMove) { cands.push({ i: j - run + 1, reason: 'support_moved' }); break; }
    }
    if (handsOK) {
      const kH = minRun(d.handsSec);
      for (let j = iS, run = 0; j <= iEndProv; j++) {
        const bad = !handsOK('L', j) || !handsOK('R', j);
        run = bad ? run + 1 : 0;
        if (run >= kH) { cands.push({ i: j - run + 1, reason: 'hands_off' }); break; }
      }
    }
    const iLimit = idxAt(t, tStart + d.limit);
    if (t[n - 1] >= tStart + d.limit) cands.push({ i: iLimit, reason: 'time_limit', tExact: tStart + d.limit });
    cands.sort((a, b) => a.i - b.i);
    let end = cands[0] || { i: n - 1, reason: 'video_end' };
    if (!cands.length || (end.reason !== 'time_limit' && end.i >= n - 1)) end = { i: n - 1, reason: 'video_end' };
    let tStop = end.tExact ?? t[end.i];
    if (end.reason === 'foot_down' && end.i > 0) { const a = off(side, end.i - 1), b = off(side, end.i), thr = d.offGround * H; if (a > thr && b <= thr && a > b) tStop = t[end.i - 1] + (t[end.i] - t[end.i - 1]) * (a - thr) / (a - b); }
    const hold = tStop - tStart;
    // 晃動（參考）：站立期間兩肩中點水平位置的標準差 ÷ H × 100
    const sway = std(shX.slice(iS, end.i + 1)) / H * 100;
    if (hold >= d.minHold) {
      attempts.push({
        index: attempts.length + 1, key: Math.round(tStart * 20) / 20, side, tStart, tStop, hold: round(hold, 2), stopReason: end.reason, sway: round(sway, 2),
        valid: true, reasons: [], edited: false, startAdjusted: false, stopAdjusted: false,
        values: { hold: round(hold, 2), sway: round(sway, 2), liftH: round(Math.max(...Array.from({ length: Math.max(1, end.i - iS) }, (_, k) => off(side, iS + k))) / H, 3) },
      });
    }
    // 下一次：要等兩腳都回到地面
    let j = Math.max(end.i, iDown >= 0 ? iDown : end.i) + 1;
    while (j < n && Math.abs(ank.L[j] - ank.R[j]) > d.liftDiff * H) j++;
    if (end.reason === 'time_limit' || end.reason === 'video_end') break;
    i = Math.max(j, i + 1);
  }
  if (opts.swapSides) for (const a of attempts) a.side = a.side === 'L' ? 'R' : 'L';
  let best = null;
  for (const a of attempts) if (!best || a.hold > best.hold) best = a;
  if (best) best.best = true;
  res.attempts = attempts;
  res.reps = attempts;
  res.timing = best ? { tStart: best.tStart, tStop: best.tStop, seconds: best.hold, stopReason: best.stopReason, startAdjusted: false, stopAdjusted: false } : null;
  if (!best) {
    res.refused = { id: 'no_lift', text: '沒有找到抬腳站立超過 1 秒的動作。請確認影片拍到抬起一腳、而且腳完整入鏡。' };
    return res;
  }
  res.headline = best.stopReason === 'video_end'
    ? { value: round(best.hold, 1), unit: '秒', label: `單腳站立（${SIDE_NAME[best.side]}）`, atLeast: true, note: `≥ ${best.hold.toFixed(1)} 秒（影片結束時還沒放下）` }
    : { value: round(best.hold, 1), unit: '秒', label: `單腳站立（${SIDE_NAME[best.side]}）` };
  res.summary = { best: round(best.hold, 2), side: best.side, stopReason: best.stopReason, attempts: attempts.length, sway: best.sway, eyes: res.settings.eyes };
  res.quality.warnings.push({ id: 'cant_see', text: '看不出來的事：抬起的腳有沒有勾在支撐腳上、眼睛有沒有閉上（「睜眼／閉眼」只是你選的標籤）。' });
  res.conf = decideConf({ capMedium: q.capMedium, viewOk: q.view ? q.view.yawDeg >= 50 : true });
  if (q.view && q.view.yawDeg < 50) res.quality.warnings.push({ id: 'view_side', text: '看起來不是正面拍（兩肩在畫面上重疊），左右腳的高度差可能看不準。單腳站立請從正面拍。' });
  res.explain = `抬起的腳離地超過身高的 2% 開始計時，到${best.stopReason === 'video_end' ? '影片結束' : STOP_NAME[best.stopReason]}為止。`;
  return res;
}

/**
 * 逐格版本（即時模式）：push(frame) → 事件；result() ＝ 離線分析（事後修正）。
 * 事件：{ type: 'lift', t, side }、{ type: 'tick', t, seconds }（每整秒）、{ type: 'stop', t, seconds, reason }。
 */
export function createSlsCounter(opts = {}) {
  const d = { ...SLS_DEFAULTS, ...(opts.d || {}), ...(opts.limit ? { limit: opts.limit } : {}) };
  const buf = [], init = [];
  const eL = createEma(0.06), eR = createEma(0.06), eLowL = createEma(0.06), eLowR = createEma(0.06);
  let g = NaN, H = NaN, t0 = NaN, state = 'both', side = null, liftRun = 0, liftSide = null, tStart = NaN, lastTick = 0, downRun = 0;
  return {
    push(f) {
      buf.push(f);
      const ev = [];
      const l = f.lm; if (!l) return ev;
      if (!isNum(t0)) t0 = f.t;
      const aL = eL(l[LM.lank][1], f.t), aR = eR(l[LM.rank][1], f.t);
      const lowL = eLowL(lowOf(SIDES.L)(l), f.t), lowR = eLowR(lowOf(SIDES.R)(l), f.t);
      if (f.t - t0 < d.stillSec) { init.push({ g: footLowY(l), h: Math.max(l[LM.lank][1], l[LM.rank][1]) - l[LM.nose][1] }); return ev; }
      if (!isNum(g)) { g = median(init.map(x => x.g)); H = median(init.map(x => x.h)); }
      if (state === 'both') {
        const dl = aR - aL, s = dl > d.liftDiff * H ? 'L' : dl < -d.liftDiff * H ? 'R' : null;
        if (s && s === liftSide) liftRun++; else { liftSide = s; liftRun = s ? 1 : 0; }
        if (s && liftRun >= Math.max(1, Math.round(d.liftSec * 30))) { state = 'one'; side = s; tStart = f.t - d.liftSec; lastTick = 0; downRun = 0; ev.push({ type: 'lift', t: tStart, side }); }
      } else {
        const offG = g - (side === 'L' ? lowL : lowR);
        const sec = f.t - tStart;
        while (sec >= lastTick + 1) { lastTick++; ev.push({ type: 'tick', t: f.t, seconds: lastTick }); }
        downRun = offG <= d.offGround * H ? downRun + 1 : 0;
        if (downRun >= 3 || sec >= d.limit) {
          ev.push({ type: 'stop', t: f.t, seconds: Math.min(sec, d.limit), reason: sec >= d.limit ? 'time_limit' : 'foot_down' });
          state = 'both'; side = null; liftRun = 0; liftSide = null;
        }
      }
      return ev;
    },
    result(extra = {}) { return analyzeSls(buf, { ...opts, ...extra }); },
    get frames() { return buf; },
    get lifted() { return state === 'one'; },
    get seconds() { return state === 'one' ? buf[buf.length - 1].t - tStart : 0; },
  };
}
