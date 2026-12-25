// 伏地挺身（pushup）。規格 docs/fitness/SPEC.md 5.4。純計算。正側面拍。
// elbow＝靠鏡頭側 ∠肩–肘–腕；sag＝髖到「肩–踝」（膝蓋著地式：肩–膝）直線的垂直距離 ÷ 線長（髖在線下方為正＝塌腰）。
import { LM, SIDE_INDEX, isNum, series, smooth, quantile, idxAt, baseQuality, makeResult, decideConf, keyVisFrac, angle3raw, smoothAngle, round, createEma, dist, median } from './common.js';

export const PUSHUP_DEFAULTS = {
  armTop: 155,       // 第一次撐直
  downEnter: 130,    // 彎到 < 130 算開始一次
  upExit: 140,       // 回到 ≥ 140 算推起
  bottomMax: 95,     // 有效：最低點 ≤ 95°
  lockout: 160,      // 有效：回到 ≥ 160°
  sagMax: 0.08,      // |sag| ≤ 0.08
  sagSec: 0.2,
  restSec: 2,        // 撐直停留 > 2 秒算休息
  windowSec: 60,
  yawMax: 40,        // 偏離側面 > 40° → 只給嘗試次數
  elbowVisMin: 0.7,  // 肩肘腕可見度 ≥ 0.5 的影格 < 70% → 改用肩的高度
  smoothSec: 0.15,
  shDown: 0.35, shUp: 0.15,  // 肩高比例的遲滯（降級模式；不夠低的那幾下也要抓得到）
};
export const PUSHUP_REASON = { shallow: '不夠低', no_lockout: '沒撐直', sag: '塌腰', pike: '翹臀' };

/** 帶正負號的髖偏移（髖在「肩–端點」直線下方為正）。 */
export function sagOf(S, P, E) {
  const dx = E[0] - S[0], dy = E[1] - S[1], L = Math.hypot(dx, dy);
  if (L < 1e-6) return NaN;
  // 直線的法向量（取 y 往下的那一個）；髖在法向量那一側為正
  let nx = -dy / L, ny = dx / L; if (ny < 0) { nx = -nx; ny = -ny; }
  return ((P[0] - S[0]) * nx + (P[1] - S[1]) * ny) / L;
}

/**
 * 狀態機（離線與即時共用）：一格一格吃手肘角，回傳每一下 { iStart, iBottom, iUp, iTop, bottom, top }。
 * 第一次要先撐直（≥ armTop）；之後每次回到 ≥ upExit 就重新準備。
 */
export function createPushupMachine(d) {
  // 去抖動：「彎到 < 130°」與「回到 ≥ 140°」都要持續 debounceSec 才算（低解析度影片的關節點偶爾會跳一格）
  const deb = d.debounceSec ?? 0.08;
  let armed = false, state = 'up', cur = null, upMax = -Infinity, upMaxI = -1, prevTopI = -1;
  let candI = -1, candT = NaN, candMin = Infinity, candMinI = -1;
  const done = [], cands = [];
  return {
    step(i, e, t = i / 30) {
      const ev = [];
      if (!isNum(e)) return ev;
      if (state === 'up') {
        if (e > upMax && candI < 0) { upMax = e; upMaxI = i; }
        if (!armed && e >= d.armTop) armed = true;
        if (armed && e < d.downEnter) {
          if (candI < 0) { candI = i; candT = t; candMin = e; candMinI = i; }
          if (e < candMin) { candMin = e; candMinI = i; }
          if (t - candT >= deb - 1e-9) {
            if (cur) { cur.top = upMax; cur.iTop = upMaxI; done.push(cur); ev.push({ type: 'rep', rep: cur }); }
            cur = { iStart: upMaxI >= 0 ? upMaxI : candI, iBottom: candMinI, bottom: candMin, prevTop: upMax, prevTopI };
            prevTopI = upMaxI; state = 'down'; candI = -1;
          }
        } else if (candI >= 0) { candI = -1; if (e > upMax) { upMax = e; upMaxI = i; } }
      } else {
        if (e < cur.bottom) { cur.bottom = e; cur.iBottom = i; }
        if (e >= d.upExit) {
          if (candI < 0) { candI = i; candT = t; }
          cands.push([i, e]);
          if (t - candT >= deb - 1e-9) { cur.iUp = candI; state = 'up'; upMax = -Infinity; upMaxI = -1; for (const [k, v] of cands) if (v > upMax) { upMax = v; upMaxI = k; } candI = -1; cands.length = 0; ev.push({ type: 'up', rep: cur }); }
        } else { candI = -1; cands.length = 0; }
      }
      return ev;
    },
    finish(lastI) {
      if (cur && state === 'up') { cur.top = upMax; cur.iTop = upMaxI; done.push(cur); }
      else if (cur && state === 'down') { cur.top = -Infinity; cur.iTop = lastI; cur.iUp = lastI; cur.incomplete = true; done.push(cur); }
      cur = null;
      return done;
    },
    get reps() { return done; },
    get state() { return state; },
    get armed() { return armed; },
  };
}
/**
 * frames；opts：{ width, height, cam, knees（膝蓋著地式）, timed（60 秒計時）, d }
 */
export function analyzePushup(frames, opts = {}) {
  const d = { ...PUSHUP_DEFAULTS, ...(opts.d || {}) };
  const withPose = frames.filter(f => f.lm);
  // 伏地挺身身體是橫的：H 用鼻子到腳踝的直線距離（中位數），不用垂直高度
  const bodyLen = median(withPose.map(f => dist(f.lm[LM.nose], f.lm[LM.lank]) * 0.5 + dist(f.lm[LM.nose], f.lm[LM.rank]) * 0.5));
  const q = baseQuality(frames, { width: opts.width, height: opts.height, cam: opts.cam, H: bodyLen, jumpH: bodyLen });
  const res = makeResult('pushup', q);
  res.settings = { knees: !!opts.knees, timed: !!opts.timed };
  if (q.refused) return res;
  const fps = q.fps, n = frames.length, t = frames.map(f => f.t);
  const view = q.view, S = SIDE_INDEX[view.side];
  const elbowVis = keyVisFrac(frames, [S.sh, S.el, S.wr], 0.5);
  const lowVis = elbowVis < d.elbowVisMin;
  const oblique = view.yawDeg > d.yawMax;
  const elbow = smoothAngle(series(frames, l => angle3raw(l, S.sh, S.el, S.wr)), fps, d.smoothSec);
  const endJ = opts.knees ? S.kn : S.ank;
  const sag = smooth(series(frames, l => sagOf(l[S.sh], l[S.hip], l[endJ])), fps, d.smoothSec, 0.03);

  let raw = [];
  let mode = 'elbow';
  if (!lowVis) {
    const m = createPushupMachine(d);
    for (let i = 0; i < n; i++) m.step(i, elbow[i], t[i]);
    raw = m.finish(n - 1);
  } else {
    // 降級：肩的高度比例（0 撐直、1 最低）；夠低＝肩降到一開始量到的肘高
    mode = 'shoulder';
    const shY = smooth(series(frames, l => l[S.sh][1]), fps, d.smoothSec, 0.01 * bodyLen);
    const top = quantile(shY, 0.05), bot = quantile(shY, 0.95);
    // 一開始（撐直）的手肘高度與上臂長；夠低＝肩降到手肘高度上方 sin(10°) × 上臂長以內（前臂垂直時約等於手肘 95°）
    const first = frames.slice(0, Math.max(3, Math.round(fps))).filter(f => f.lm);
    const ua0 = median(first.map(f => dist(f.lm[S.sh], f.lm[S.el])));
    const elY0 = median(first.map(f => f.lm[S.el][1])) - Math.sin(10 * Math.PI / 180) * ua0;
    const span = bot - top;
    if (!(span > 0.05 * bodyLen)) { res.refused = { id: 'no_motion', text: '沒有看到撐起與下降的動作。請從正側面拍，讓手臂與身體都在畫面裡。' }; return res; }
    let state = 'up', cur = null;
    for (let i = 0; i < n; i++) {
      const r = (shY[i] - top) / span;
      if (state === 'up' && r >= d.shDown) { cur = { iStart: i, iBottom: i, bottomY: shY[i] }; state = 'down'; }
      else if (state === 'down') {
        if (shY[i] > cur.bottomY) { cur.bottomY = shY[i]; cur.iBottom = i; }
        if (r <= d.shUp) { cur.iUp = i; cur.iTop = i; state = 'up'; raw.push(cur); cur = null; }
      }
    }
    for (const r of raw) { r.deepEnough = isNum(elY0) ? r.bottomY >= elY0 : null; r.bottom = NaN; r.top = NaN; }
    res.quality.warnings.push({ id: 'elbow_hidden', text: `手肘看得清楚的畫面只有 ${(elbowVis * 100).toFixed(0)}%（至少要 70%），改用「肩的高度」計次：只判斷有沒有降到一開始的手肘高度，信心為低。` });
  }
  // 影片結束時還沒推回來（沒有回到 ≥ 140°）：依定義不算一次嘗試
  raw = raw.filter(r => !r.incomplete);
  if (!raw.length) { res.refused = { id: 'no_reps', text: '沒有偵測到完整的一下。請確認影片從手臂伸直的撐體姿勢開始，而且是正側面拍。' }; return res; }

  // 下降的起點：從最低點往回，找到手肘角還在「最低點到前一次撐直」的 90% 以上的最後一格
  // （撐著停很久時，不要把整段停留都算進這一下；身體線的判定只看這一下的動作）
  if (mode === 'elbow') for (const r of raw) {
    const ref = isNum(r.prevTop) && r.prevTop > 0 ? r.prevTop : elbow[r.iStart];
    const lvl = r.bottom + 0.9 * (ref - r.bottom);
    let i = r.iBottom; const lo = Math.max(0, r.iStart);
    while (i > lo && elbow[i] < lvl) i--;
    r.iStart = Math.max(i, lo);
  }
  // 每一下的判定
  const reps = raw.map((r, k) => {
    const iEnd = r.iTop ?? r.iUp;
    const reasons = [];
    let sagMax = -Infinity, sagMin = Infinity, sagRun = 0, pikeRun = 0, sagFlag = false, pikeFlag = false;
    for (let i = r.iStart; i <= iEnd; i++) {
      sagMax = Math.max(sagMax, sag[i]); sagMin = Math.min(sagMin, sag[i]);
      sagRun = sag[i] > d.sagMax ? sagRun + 1 : 0; pikeRun = sag[i] < -d.sagMax ? pikeRun + 1 : 0;
      if (sagRun > 0 && t[i] - t[i - sagRun + 1] >= d.sagSec - 1e-9) sagFlag = true;
      if (pikeRun > 0 && t[i] - t[i - pikeRun + 1] >= d.sagSec - 1e-9) pikeFlag = true;
    }
    if (mode === 'elbow') {
      if (r.bottom > d.bottomMax) reasons.push('shallow');
      if (!(r.top >= d.lockout)) reasons.push('no_lockout');
    } else if (r.deepEnough === false) reasons.push('shallow');
    if (sagFlag) reasons.push('sag');
    if (pikeFlag) reasons.push('pike');
    const near = mode === 'elbow' && (Math.abs(r.bottom - d.bottomMax) < 5 || Math.abs(r.top - d.lockout) < 5 || Math.abs(sagMax - d.sagMax) < 0.015 || Math.abs(sagMin + d.sagMax) < 0.015);
    return {
      index: k + 1, tStart: t[r.iStart], tPeak: t[r.iBottom], tUp: t[r.iUp ?? r.iBottom], tEnd: t[iEnd],
      valid: !reasons.length, reasons, edited: false, borderline: near, incomplete: !!r.incomplete,
      values: { bottom: round(r.bottom, 0), top: isNum(r.top) ? round(r.top, 0) : null, sagMax: round(sagMax, 3), sagMin: round(sagMin, 3), downSec: round(t[r.iBottom] - t[r.iStart], 2), upSec: round(t[r.iUp ?? r.iBottom] - t[r.iBottom], 2) },
    };
  });
  // 60 秒窗：第一次下降的起點起算；推起（回到 ≥ 140°）在 60.00 秒內的才算
  const tW0 = reps[0].tStart, tW1 = opts.timed ? tW0 + d.windowSec : Infinity;
  for (const r of reps) r.inWindow = !opts.timed || r.tUp <= tW1 + 1e-9;
  if (oblique) { for (const r of reps) { r.valid = null; r.reasons = []; } res.quality.warnings.push({ id: 'view_oblique', text: `拍攝角度偏離側面約 ${view.yawDeg.toFixed(0)}°（上限 40°）：手肘角與身體線看不準，只給嘗試次數，不判定有效與否。` }); }
  for (const r of reps) r.auto = { valid: r.valid, reasons: r.reasons.slice() };
  res.reps = reps;
  res.mode = mode;
  if (opts.timed) {
    res.timing = { tStart: tW0, tStop: tW1, seconds: d.windowSec, stopReason: 'window', startAdjusted: false, stopAdjusted: false };
    if (t[n - 1] < tW1 - 1e-6) res.quality.warnings.push({ id: 'video_short', text: `影片在計時開始後 ${(t[n - 1] - tW0).toFixed(1)} 秒就結束了，不到 60 秒。` });
  }
  // 休息：撐直停留 > 2 秒
  let rests = 0;
  for (let k = 1; k < reps.length; k++) if (reps[k].tStart - reps[k - 1].tUp > d.restSec) rests++;
  const win = reps.filter(r => r.inWindow);
  const valid = win.filter(r => r.valid);
  const span = win.length > 1 ? win[win.length - 1].tUp - win[0].tStart : NaN;
  res.summary = { valid: oblique ? null : valid.length, attempts: win.length, tempo: isNum(span) && span > 0 ? round(win.length / span * 60, 1) : null, rests, mode, bottomMedian: mode === 'elbow' ? round(median(win.map(r => r.values.bottom)), 0) : null };
  const borderline = win.some(r => r.borderline);
  res.conf = decideConf({ degraded: lowVis, capMedium: q.capMedium, borderline, viewOk: view.yawDeg <= 25 && !oblique });
  if (oblique && res.conf === 'high') res.conf = 'medium';
  res.headline = oblique
    ? { value: win.length, unit: '次', label: '嘗試次數（拍攝角度不夠側面，不判定有效）', attempts: win.length, attemptsOnly: true }
    : { value: valid.length, unit: '次', label: opts.timed ? '60 秒內的有效次數' : '有效次數', attempts: win.length };
  res.explain = mode === 'elbow'
    ? '手肘彎到 95° 以下、再推回 160° 以上，而且身體保持一直線（髖偏離肩到腳踝的直線不超過 8%），算一次有效。'
    : '手肘看不清楚，改用肩的高度：肩降到一開始的手肘高度再撐起，算一次。';
  return res;
}

/** 逐格版本（即時模式）：事件 { type: 'rep', t, valid, reasons, count, attempts }；result() ＝ 離線分析。 */
export function createPushupCounter(opts = {}) {
  const d = { ...PUSHUP_DEFAULTS, ...(opts.d || {}) };
  const buf = [];
  const S = SIDE_INDEX[opts.side || 'L'];
  const eE = createEma(0.06), eS = createEma(0.08);
  const m = createPushupMachine(d);
  let count = 0, attempts = 0, sagRun = 0, pikeRun = 0, curSag = false, curPike = false, last = null, lastT = NaN;
  const finish = (rep, tt) => {
    const reasons = [];
    if (rep.bottom > d.bottomMax) reasons.push('shallow');
    if (!(rep.top >= d.lockout)) reasons.push('no_lockout');
    if (rep.sag) reasons.push('sag');
    if (rep.pike) reasons.push('pike');
    attempts++; if (!reasons.length) count++;
    return { type: 'rep', t: tt, valid: !reasons.length, reasons, count, attempts };
  };
  return {
    push(f) {
      buf.push(f);
      const out = [];
      if (!f.lm) return out;
      const i = buf.length - 1;
      const e = eE(angle3raw(f.lm, S.sh, S.el, S.wr), f.t);
      const sg = eS(sagOf(f.lm[S.sh], f.lm[S.hip], f.lm[opts.knees ? S.kn : S.ank]), f.t);
      const dt = isNum(lastT) ? f.t - lastT : 1 / 30; lastT = f.t;
      sagRun = sg > d.sagMax ? sagRun + dt : 0; pikeRun = sg < -d.sagMax ? pikeRun + dt : 0;
      if (sagRun >= d.sagSec) curSag = true;
      if (pikeRun >= d.sagSec) curPike = true;
      const before = m.state;
      for (const ev of m.step(i, e, f.t)) {
        if (ev.type === 'rep') { if (!ev.rep.reported) { ev.rep.reported = true; ev.rep.sag = ev.rep.sag || curSag; ev.rep.pike = ev.rep.pike || curPike; out.push(finish(ev.rep, f.t)); } last = null; }
        if (ev.type === 'up') { ev.rep.sag = curSag; ev.rep.pike = curPike; last = ev.rep; }
      }
      // 新的一下開始下降：身體線的紀錄從這裡重新算（和離線的範圍相同）
      if (before === 'up' && m.state === 'down') { curSag = sg > d.sagMax && sagRun > 0; curPike = false; sagRun = 0; pikeRun = 0; curSag = false; }
      if (last && !last.reported) { last.sag = last.sag || curSag; last.pike = last.pike || curPike; }
      // 推起後已經撐直（≥ 160°）就不必等下一次下降，先報數
      if (last && !last.reported && e >= d.lockout) { last.reported = true; last.top = e; out.push(finish(last, f.t)); }
      return out;
    },
    result(extra = {}) { return analyzePushup(buf, { ...opts, ...extra }); },
    get frames() { return buf; },
    get count() { return count; },
    get attempts() { return attempts; },
  };
}
