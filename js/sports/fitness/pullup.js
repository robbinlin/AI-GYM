// 引體向上（pullup）。規格 docs/fitness/SPEC.md 5.5。純計算。正面／背面或側面拍。
// barY＝兩手腕高度的中位數再往上 0.02 H；chinY＝mouthY + 1.5 × (mouthY − noseY)；有效＝下巴高過槓，而且開始前與結束後手臂伸直。
import { LM, SIDE_INDEX, MOUTH_L, MOUTH_R, isNum, series, smooth, median, std, idxAt, baseQuality, makeResult, decideConf, faceVisibleFrac, angle3raw, smoothAngle, round, createEma, hipMid, shMid } from './common.js';

export const PULLUP_DEFAULTS = {
  hang: 150,          // 懸垂：兩肘角平均 ≥ 150°
  lockout: 155,       // 開始前與結束後手臂伸直
  riseStart: 0.10,    // 肩上升 > 0.10 H 算一次嘗試
  riseRearm: 0.06,    // 下一次要比兩次之間的最低點再高 0.06 H（去雜訊）
  descendFrac: 0.5,   // 降回：肩上升量掉到這一下最高時的一半以下
  barAbove: 0.02,     // 槓在手腕上方 0.02 H
  chinK: 1.5,         // 下巴＝嘴 + 1.5 ×（嘴 − 鼻）
  border: 0.02,       // ±0.02 H 的邊界帶
  wristStd: 0.03,     // 懸垂期間手腕高度標準差 > 0.03 H → 請手動指定槓高
  kipHip: 0.15, kipKnee: 40,
  backFaceFrac: 0.5,  // 臉看不到的影格 > 50% → 背面拍
  backNoseZ: 0.04,    // 鼻子比兩肩遠（z 差的中位數）> 0.04 → 背面拍（實作補充）
  backElbowTop: 70,   // 背面：最高點肘角 ≤ 70° 才算一次
  smoothSec: 0.15,
};
export const PULLUP_REASON = { chin_low: '下巴沒過槓', no_hang: '沒放到底', chin_unverified: '下巴過槓未驗證' };

const mouthY = (l) => (l[MOUTH_L][1] + l[MOUTH_R][1]) / 2;
export const chinYOf = (l, k = PULLUP_DEFAULTS.chinK) => mouthY(l) + k * (mouthY(l) - l[LM.nose][1]);

/** 單槓高度的自動估計（給確認畫面）：{ barY, wristStd, ok }。 */
export function estimateBar(frames, opts = {}) {
  const d = { ...PULLUP_DEFAULTS, ...(opts.d || {}) };
  const withPose = frames.filter(f => f.lm);
  const H = opts.H ?? median(withPose.map(f => Math.max(f.lm[LM.lank][1], f.lm[LM.rank][1]) - f.lm[LM.nose][1]));
  const side = opts.side;
  const wy = (l) => (side ? l[SIDE_INDEX[side].wr][1] : (l[LM.lwr][1] + l[LM.rwr][1]) / 2);
  // 手在槓上：手腕高過鼻子的影格
  const onBar = withPose.filter(f => wy(f.lm) < f.lm[LM.nose][1]);
  const ys = (onBar.length >= 5 ? onBar : withPose).map(f => wy(f.lm));
  const barY = median(ys) - d.barAbove * H;
  const s = std(ys);
  return { barY, wristStd: s / H, ok: s <= d.wristStd * H, H };
}

/**
 * frames；opts：{ width, height, cam, barY（手動槓高，分析解析度 y）, view: 'auto'|'front'|'side', d }
 */
export function analyzePullup(frames, opts = {}) {
  const d = { ...PULLUP_DEFAULTS, ...(opts.d || {}) };
  const q = baseQuality(frames, { width: opts.width, height: opts.height, cam: opts.cam, keyIds: [LM.lsh, LM.rsh, LM.lwr, LM.rwr], keyPart: 'shoulder' });
  const res = makeResult('pullup', q);
  if (q.refused) return res;
  const fps = q.fps, H = q.H, n = frames.length, t = frames.map(f => f.t);
  const autoSide = q.view.yawDeg < 35;
  const sideView = opts.view === 'side' || (opts.view !== 'front' && opts.view !== 'back' && autoSide);
  const S = SIDE_INDEX[q.view.side];
  res.settings = { view: sideView ? 'side' : opts.view === 'back' ? 'back' : 'front', viewAuto: opts.view == null || opts.view === 'auto' };
  const faceFrac = faceVisibleFrac(frames);
  // 背面拍：規格寫的是「臉的關節點可見度 < 0.5 的影格 > 50%」，但 MediaPipe 從背後拍時仍會給臉的點高可見度（猜的位置）。
  // 實測（公開影片，docs/fitness/TEST_REPORT.md）：鼻子的深度 z 比兩肩平均「更遠」（正值）就是背面。兩條規則任一成立都算背面。
  const noseBehind = median(frames.filter(f => f.lm).map(f => f.lm[LM.nose][2] - (f.lm[LM.lsh][2] + f.lm[LM.rsh][2]) / 2));
  const back = opts.view === 'back' || (!sideView && opts.view !== 'front' && (1 - faceFrac > d.backFaceFrac || noseBehind > d.backNoseZ));
  const headCut = q.cropped.head > 0.08;
  const sm = (fn, minAbs = 0) => smooth(series(frames, fn), fps, d.smoothSec, minAbs);
  const elbow = sideView
    ? smoothAngle(series(frames, l => angle3raw(l, S.sh, S.el, S.wr)), fps, d.smoothSec)
    : smoothAngle(series(frames, l => (angle3raw(l, LM.lsh, LM.lel, LM.lwr) + angle3raw(l, LM.rsh, LM.rel, LM.rwr)) / 2), fps, d.smoothSec);
  const shY = sideView ? sm(l => l[S.sh][1], 0.01 * H) : sm(l => shMid(l)[1], 0.01 * H);
  const chin = sm(l => chinYOf(l, d.chinK), 0.01 * H);
  const hipX = sm(l => hipMid(l)[0], 0.01 * H);
  const knee = smoothAngle(series(frames, l => (angle3raw(l, LM.lhip, LM.lkn, LM.lank) + angle3raw(l, LM.rhip, LM.rkn, LM.rank)) / 2), fps, d.smoothSec);
  const bar = estimateBar(frames, { d, H, side: sideView ? q.view.side : null });
  const manualBar = isNum(opts.barY);
  const barY = manualBar ? opts.barY : bar.barY;
  res.bar = { barY, auto: bar.barY, wristStd: round(bar.wristStd, 3), manual: manualBar, needManual: !bar.ok && !manualBar };
  if (res.bar.needManual) res.quality.warnings.push({ id: 'bar_manual', text: '懸垂時手腕的位置一直在動，自動估的單槓高度可能不準。請在確認畫面拖曳單槓的線修正。' });

  // 懸垂的肩高（基準）：手臂伸直（≥ hang）的影格的肩高中位數
  const hangIdx = []; for (let i = 0; i < n; i++) if (elbow[i] >= d.hang) hangIdx.push(i);
  if (hangIdx.length < 3) { res.refused = { id: 'no_hang', text: '影片裡沒有看到手臂伸直的懸垂。請讓影片從手臂伸直的懸垂開始。' }; return res; }
  const base = median(hangIdx.map(i => shY[i]));
  const rise = Array.from(shY, v => (base - v) / H);
  // 計次：第一次要先懸垂；肩上升 > 0.10 H 開始一次，降到這一下最高的一半以下算降回
  const raw = [];
  let armed = false, cur = null, trough = Infinity;
  for (let i = 0; i < n; i++) {
    if (!armed) { if (elbow[i] >= d.hang) { armed = true; trough = rise[i]; } continue; }
    if (!cur) {
      trough = Math.min(trough, rise[i]);
      if (rise[i] > d.riseStart && rise[i] > trough + d.riseRearm) {
        // 起點：往回找到上升開始（離兩次之間的最低點 0.01 H 以內）
        let s = i; while (s > 0 && rise[s - 1] < rise[s] && rise[s - 1] > trough + 0.01) s--;
        cur = { iStart: s, iTop: i, top: rise[i] };
      }
    } else {
      if (rise[i] > cur.top) { cur.top = rise[i]; cur.iTop = i; }
      if (rise[i] < cur.top * d.descendFrac) {
        let e = i; while (e < n - 1 && rise[e + 1] < rise[e]) e++;
        cur.iEnd = e; raw.push(cur); cur = null; trough = rise[i];
      }
    }
  }
  // 影片結束時還在上面（沒有降回）：依定義不算一次嘗試
  void cur;
  if (!raw.length) { res.refused = { id: 'no_reps', text: '沒有偵測到拉上去的動作（肩沒有上升到身高的 10% 以上）。' }; return res; }

  const reps = raw.map((r, k) => {
    const nextStart = k + 1 < raw.length ? raw[k + 1].iStart : n - 1;
    let maxAfter = -Infinity; for (let i = r.iTop; i <= nextStart; i++) maxAfter = Math.max(maxAfter, elbow[i]);
    let maxBefore = -Infinity;
    if (k === 0) for (let i = 0; i <= r.iStart; i++) maxBefore = Math.max(maxBefore, elbow[i]);
    let chinMin = Infinity, iChin = r.iTop, eMin = Infinity;
    for (let i = r.iStart; i <= r.iEnd; i++) { if (chin[i] < chinMin) { chinMin = chin[i]; iChin = i; } eMin = Math.min(eMin, elbow[i]); }
    let hx0 = Infinity, hx1 = -Infinity, k0 = Infinity, k1 = -Infinity;
    for (let i = r.iStart; i <= r.iEnd; i++) { hx0 = Math.min(hx0, hipX[i]); hx1 = Math.max(hx1, hipX[i]); k0 = Math.min(k0, knee[i]); k1 = Math.max(k1, knee[i]); }
    const reasons = [], flags = [];
    const chinRel = (chinMin - barY) / H;        // 正：下巴在槓下方
    let valid;
    if (back) {
      valid = eMin <= d.backElbowTop;
      if (valid) flags.push('chin_unverified'); else reasons.push('not_high');
    } else if (headCut) {
      valid = true; flags.push('chin_unverified');
    } else {
      if (chinRel > d.border) reasons.push('chin_low');
      else if (Math.abs(chinRel) <= d.border) flags.push('borderline');
    }
    if (!(maxAfter >= d.lockout)) reasons.push('no_hang');
    if (k === 0 && !(maxBefore >= d.lockout)) { if (!reasons.includes('no_hang')) reasons.push('no_hang'); }
    if (!back) valid = !reasons.length; else valid = valid && !reasons.includes('no_hang');
    if (hx1 - hx0 > d.kipHip * H || k1 - k0 > d.kipKnee) flags.push('kip');
    const near = flags.includes('borderline') || Math.abs(maxAfter - d.lockout) < 5;
    return {
      index: k + 1, tStart: t[r.iStart], tPeak: t[r.iTop], tEnd: t[r.iEnd],
      valid, reasons: valid ? [] : reasons, flags, edited: false, borderline: near, incomplete: !!r.incomplete,
      values: { chinRel: back || headCut ? null : round(chinRel, 3), elbowTop: round(eMin, 0), elbowAfter: round(maxAfter, 0), rise: round(r.top, 3), tChin: t[iChin] },
    };
  });
  for (const r of reps) { r.inWindow = true; r.auto = { valid: r.valid, reasons: r.reasons.slice() }; }
  res.reps = reps;
  if (back) {
    // 為什麼當成背面：使用者選的／看不到臉／鼻子在肩膀後面（審查第一輪 11：不要出現「0% 的畫面看不到臉」）
    const noFace = 1 - faceFrac > d.backFaceFrac;
    const why = opts.view === 'back' ? '你選了「背面」' : noFace ? `有 ${((1 - faceFrac) * 100).toFixed(0)}% 的畫面看不到臉` : '從關節點看起來是背對鏡頭';
    res.quality.warnings.push({ id: 'back_view', backBy: opts.view === 'back' ? 'user' : noFace ? 'face' : 'nose', text: `${why}，當成背面拍：看不到下巴，所以大數字改成「最高點手肘彎到 70° 以下」的次數（嘗試次數照樣是肩上升超過身高 10% 的次數），每一下都標「下巴過槓未驗證」。不是背面的話，請在設定把拍攝方向改成「正面」或「側面」再分析一次。` });
  }
  if (headCut) res.quality.warnings.push({ id: 'head_cropped', text: '頭常常超出畫面，下巴過槓的判定不做。' });
  if (reps.some(r => r.flags.includes('kip'))) res.quality.warnings.push({ id: 'kip', text: '有幾下身體擺盪或屈膝的幅度比較大（擺盪借力），只是提醒，不影響判定。' });
  res.quality.warnings.push({ id: 'chin_limit', text: '用關節點判斷「下巴過槓」時，抬頭硬把下巴伸過槓也會算有效，這是這個方法的限制。' });
  const valid = reps.filter(r => r.valid);
  res.summary = { valid: valid.length, attempts: reps.length, back, view: res.settings.view, borderline: reps.filter(r => r.flags.includes('borderline')).length, kip: reps.filter(r => r.flags.includes('kip')).length };
  res.conf = decideConf({ capMedium: q.capMedium || back || headCut || res.bar.needManual, borderline: reps.some(r => r.borderline) });
  res.headline = { value: valid.length, unit: '次', label: back ? '次數（下巴過槓未驗證）' : '有效次數', attempts: reps.length };
  res.explain = back
    ? '看不到臉：從手臂伸直的懸垂拉到手肘彎到 70° 以下再放下，算一次；下巴有沒有過槓沒有驗證。'
    : '從手臂伸直的懸垂拉起，下巴（由鼻子與嘴角推估）高過單槓的線，再放回手臂伸直，算一次有效。';
  return res;
}

/** 逐格版本（即時模式）：事件 { type: 'rep', t, valid, reasons, count, attempts }；result() ＝ 離線分析。 */
export function createPullupCounter(opts = {}) {
  const d = { ...PULLUP_DEFAULTS, ...(opts.d || {}) };
  const buf = [];
  const eE = createEma(0.06), eS = createEma(0.06), eC = createEma(0.06);
  const hangSh = [], wrists = [];
  let armed = false, cur = null, trough = Infinity, H = NaN, count = 0, attempts = 0, pending = null;
  return {
    push(f) {
      buf.push(f);
      const out = [];
      const l = f.lm; if (!l) return out;
      const e = eE((angle3raw(l, LM.lsh, LM.lel, LM.lwr) + angle3raw(l, LM.rsh, LM.rel, LM.rwr)) / 2, f.t);
      const sy = eS(shMid(l)[1], f.t), cy = eC(chinYOf(l, d.chinK), f.t);
      if (!isNum(H)) H = Math.max(l[LM.lank][1], l[LM.rank][1]) - l[LM.nose][1];
      if (e >= d.hang) { hangSh.push(sy); if (hangSh.length > 120) hangSh.shift(); }
      if ((l[LM.lwr][1] + l[LM.rwr][1]) / 2 < l[LM.nose][1]) { wrists.push((l[LM.lwr][1] + l[LM.rwr][1]) / 2); if (wrists.length > 300) wrists.shift(); }
      if (!hangSh.length) return out;
      const base = median(hangSh), barY = isNum(opts.barY) ? opts.barY : median(wrists) - d.barAbove * H;
      const rise = (base - sy) / H;
      if (pending && e >= d.lockout) {
        const r = pending; pending = null; attempts++;
        if (r.chinOk) { count++; out.push({ type: 'rep', t: f.t, valid: true, reasons: [], count, attempts }); }
        else out.push({ type: 'rep', t: f.t, valid: false, reasons: ['chin_low'], count, attempts });
      }
      if (!armed) { if (e >= d.hang) armed = true; trough = rise; return out; }
      if (!cur) {
        trough = Math.min(trough, rise);
        if (rise > d.riseStart && rise > trough + d.riseRearm) {
          if (pending) { attempts++; out.push({ type: 'rep', t: f.t, valid: false, reasons: ['no_hang'], count, attempts }); pending = null; }
          cur = { top: rise, chin: cy };
        }
      } else {
        cur.top = Math.max(cur.top, rise); cur.chin = Math.min(cur.chin, cy);
        if (rise < cur.top * d.descendFrac) { pending = { chinOk: cur.chin - barY <= d.border * H }; cur = null; trough = rise; }
      }
      return out;
    },
    result(extra = {}) { return analyzePullup(buf, { ...opts, ...extra }); },
    get frames() { return buf; },
    get count() { return count; },
    get attempts() { return attempts; },
  };
}
