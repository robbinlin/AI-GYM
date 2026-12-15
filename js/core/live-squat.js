// 即時深蹲偵測：逐格餵姿勢關節點，吐出「站好了／開始下蹲／夠深了／到最低點／完成一下」等事件。純函式（沒有 DOM、沒有相機）。
// 每一下完成時，用和離線分析同一套函式（poseSeries、repPoseMetrics、scoreRep）算指標與評語，兩邊的結論才會一致。
// 影格格式和離線相同：{ t（秒）, lm: [[x_px, y_px, z, visibility] × 33] | null, world: [[x, y, z] × 33] | null }
import { analyzeView, poseSeries, repPoseMetrics, angleAt, SIDE_INDEX } from './pose-metrics.js';
import { scoreRep } from './rep-score.js';
import { THRESHOLDS } from './diagnose.js';

export const LIVE_DEFAULTS = {
  standKnee: 155,   // 膝角大於這個值＝站直
  downKnee: 140,    // 從站直彎到小於這個值＝開始下蹲
  minRepKnee: 125,  // 最低點膝角小於這個值才算一下（比這淺的只是晃一下）
  riseDeg: 15,      // 從最低點回升這麼多＝開始起身
  redropDeg: 20,    // 起身途中又往下這麼多＝還在同一下（底部彈一下）
  minVis: 0.5,      // 靠鏡頭那一側的髖、膝、踝可見度至少這麼高
  lostSec: 1.0,     // 這麼久沒有可用的姿勢＝追丟，回到「找人」
  standSec: 0.25,   // 站直維持這麼久才算站好
  viewFrames: 10,   // 用最近幾格判斷哪一側面對鏡頭、偏離側面多少
  tau: 0.07,        // 角度平滑的時間常數（秒）
  maxRepSec: 15,    // 一下最長這麼久，超過就放棄這一下
  hipAssist: true,  // 另外看「髖部離腳踝的垂直高度」比站直時掉了多少，換算成等效膝角，和 2D 膝角取較彎的那個。
                    // 斜側面、正面時 2D 膝角看不太出彎曲，髖部高度仍然會掉，計次才不會漏
  hipGain: 250,     // 等效膝角 = 180 − hipGain ×（1 − 高度比）：掉 10% ≈ 155°，掉 22% ≈ 125°
  use3dKnee: false, // 預設用畫面上（2D）靠鏡頭那一側的膝角計次。實拍比對：3D 膝角在站直時常只有 120–160°，會數不到；2D 在側面與斜側面都穩，正面則數不準（介面會請使用者轉成側面）
};

const deg = r => r * 180 / Math.PI;
function angle3(a, b, c) {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const d = Math.hypot(...u) * Math.hypot(...v);
  if (d < 1e-9) return NaN;
  return deg(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / d))));
}

/**
 * 建立一個偵測器。push(frame) 回傳這一格產生的事件陣列：
 *   { type: 'ready', view }                 第一次站好、可以開始
 *   { type: 'view', view }                  拍攝角度的等級變了（good / ok / poor）
 *   { type: 'down', t }                     開始下蹲
 *   { type: 'depth', t, thigh }             這一下第一次蹲到平行（大腿角 ≤ 門檻）；角度偏離側面太多時不發
 *   { type: 'bottom', t, knee }             過了最低點、開始起身
 *   { type: 'rep', index, t, metrics, score, eccSec, conSec }   完成一下
 *   { type: 'lost' }                        追丟
 */
export function createLiveSquat(options = {}) {
  const P = { ...LIVE_DEFAULTS, ...options };
  const T = { ...THRESHOLDS, ...(options.thresholds || {}) };
  let phase = 'search';      // search → stand → down → up → stand …
  let view = null, lastGood = -Infinity, standSince = null;
  let knee = NaN, thigh = NaN, lastT = null;
  let k2 = NaN, hNow = NaN, h0 = NaN;   // 2D 膝角、目前的髖高、站直時的髖高
  let buf = [];               // 這一下的影格（從站直開始）
  let recent = [];            // 最近幾格可用的影格，判斷視角用
  let tDown = null, tBottom = null, kneeMin = Infinity, kneeMaxUp = -Infinity, depthSent = false, tStandLast = null;
  const reps = [];

  function sideOf(lm) {
    let l = 0, r = 0;
    for (const k of ['hip', 'kn', 'ank']) { l += lm[SIDE_INDEX.L[k]][3]; r += lm[SIDE_INDEX.R[k]][3]; }
    return { l: l / 3, r: r / 3 };
  }
  function usable(lm) {
    if (!lm) return false;
    const v = sideOf(lm);
    return Math.max(v.l, v.r) >= P.minVis;
  }
  function rawAngles(f) {
    const S = SIDE_INDEX[view ? view.side : (sideOf(f.lm).l >= sideOf(f.lm).r ? 'L' : 'R')];
    const hp = f.lm[S.hip], kn = f.lm[S.kn], an = f.lm[S.ank];
    let k = angleAt(hp, kn, an);
    if (P.use3dKnee && f.world) {
      // 3D：兩腿取可見度加權平均（深蹲兩腿同時彎）
      const w = sideOf(f.lm);
      const kl = angle3(f.world[23], f.world[25], f.world[27]), kr = angle3(f.world[24], f.world[26], f.world[28]);
      const k3 = (kl * (w.l + 0.05) + kr * (w.r + 0.05)) / (w.l + w.r + 0.1);
      if (Number.isFinite(k3)) k = k3;
    }
    // 髖部離腳踝的垂直高度（兩側依可見度加權）
    const w = sideOf(f.lm), wl = w.l + 0.05, wr = w.r + 0.05;
    const hipY = (f.lm[23][1] * wl + f.lm[24][1] * wr) / (wl + wr), ankY = (f.lm[27][1] * wl + f.lm[28][1] * wr) / (wl + wr);
    return { knee: k, thigh: deg(Math.atan2(kn[1] - hp[1], Math.abs(kn[0] - hp[0]) + 1e-6)), h: ankY - hipY };
  }
  function resetRep() { tDown = null; tBottom = null; kneeMin = Infinity; kneeMaxUp = -Infinity; depthSent = false; }
  function updateView(ev) {
    if (recent.length < Math.min(P.viewFrames, 6)) return;
    const v = analyzeView(recent);
    if (!v) return;
    const changed = !view || v.level !== view.level || v.side !== view.side;
    view = v;
    if (changed && ev) ev.push({ type: 'view', view });
  }

  function finishRep(t, ev) {
    const index = reps.length + 1;
    const rep = { index, tStart: tBottom, tEnd: t, ecc: { tStart: tDown } };
    let metrics = null;
    const frames = buf.filter(f => f.lm);
    if (view && frames.length >= 6) {
      try { metrics = repPoseMetrics(poseSeries(frames, view), [rep])[0]; } catch { metrics = null; }
    }
    const score = scoreRep(rep, metrics, { hasBar: false, view });
    const out = { type: 'rep', index, t, tDown, tBottom, metrics, score, eccSec: tBottom - tDown, conSec: t - tBottom, kneeMin };
    reps.push(out);
    ev.push(out);
  }

  function push(f) {
    const ev = [];
    const t = f.t;
    if (!usable(f.lm)) {
      if (phase !== 'search' && t - lastGood > P.lostSec) { phase = 'search'; standSince = null; buf = []; resetRep(); h0 = NaN; ev.push({ type: 'lost' }); }
      lastT = t;
      return ev;
    }
    lastGood = t;
    recent.push(f); if (recent.length > P.viewFrames) recent.shift();
    if (!view) updateView(ev);
    const a = rawAngles(f);
    const dt = lastT == null ? 0 : Math.max(0, t - lastT);
    const al = Number.isFinite(knee) && dt < 0.5 ? 1 - Math.exp(-dt / P.tau) : 1;
    k2 = Number.isFinite(a.knee) ? (Number.isFinite(k2) ? k2 + al * (a.knee - k2) : a.knee) : k2;
    hNow = Number.isFinite(a.h) ? (Number.isFinite(hNow) ? hNow + al * (a.h - hNow) : a.h) : hNow;
    // 站直時的髖高：只在 2D 膝角明顯伸直、而且還沒開始下蹲時慢慢更新
    if ((phase === 'search' || phase === 'stand') && k2 > P.standKnee && hNow > 0) {
      if (!Number.isFinite(h0)) h0 = hNow;
      else if (phase === 'search' || hNow > h0 * 0.95) h0 += (1 - Math.exp(-dt / 1.0)) * (hNow - h0);
    }
    const kHip = P.hipAssist && Number.isFinite(h0) && h0 > 0 ? 180 - P.hipGain * (1 - hNow / h0) : Infinity;
    knee = Number.isFinite(k2) ? Math.min(k2, kHip) : knee;
    thigh = Number.isFinite(a.thigh) ? (Number.isFinite(thigh) ? thigh + al * (a.thigh - thigh) : a.thigh) : thigh;
    lastT = t;
    if (!Number.isFinite(knee)) return ev;

    if (phase === 'search') {
      if (knee > P.standKnee) {
        standSince = standSince ?? t;
        if (t - standSince >= P.standSec && view) { phase = 'stand'; buf = [f]; tStandLast = t; ev.push({ type: 'ready', view }); }
      } else standSince = null;
      return ev;
    }
    buf.push(f);
    if (phase === 'stand') {
      // 站著的時候只留最近 0.6 秒，當作下一下的開頭；順便更新視角
      while (buf.length > 2 && t - buf[0].t > 0.6) buf.shift();
      if (knee < P.downKnee) {
        phase = 'down'; resetRep();
        // 下蹲的起點：最後一格還接近站直的時間
        tDown = tStandLast ?? buf[0].t; kneeMin = knee; tBottom = t;
        ev.push({ type: 'down', t });
      } else {
        if (knee > P.standKnee - 5) tStandLast = t;
        if (recent.length >= P.viewFrames && buf.length % 8 === 0) updateView(ev);
      }
      return ev;
    }
    if (t - tDown > P.maxRepSec) { phase = 'search'; standSince = null; buf = []; resetRep(); h0 = NaN; return ev; }
    if (phase === 'down') {
      if (knee < kneeMin) { kneeMin = knee; tBottom = t; }
      if (!depthSent && view && view.level !== 'poor' && thigh <= T.depthNearDeg) { depthSent = true; ev.push({ type: 'depth', t, thigh }); }
      if (knee > kneeMin + P.riseDeg) {
        if (kneeMin < P.minRepKnee) { phase = 'up'; kneeMaxUp = knee; ev.push({ type: 'bottom', t: tBottom, knee: kneeMin }); }
        else if (knee > P.standKnee) { phase = 'stand'; resetRep(); }   // 只是晃一下，不算
      }
      return ev;
    }
    // phase === 'up'
    if (knee > kneeMaxUp) kneeMaxUp = knee;
    if (knee > P.standKnee) { finishRep(t, ev); phase = 'stand'; buf = buf.slice(-3); resetRep(); updateView(ev); return ev; }
    if (knee < kneeMaxUp - P.redropDeg) { phase = 'down'; if (knee < kneeMin) { kneeMin = knee; tBottom = t; } }
    return ev;
  }

  return {
    push,
    get phase() { return phase; },
    get view() { return view; },
    get knee() { return knee; },
    get thigh() { return thigh; },
    get count() { return reps.length; },
    get depthReached() { return depthSent; },
    get reps() { return reps.slice(); },
  };
}

/** 測試與比對用：把整段影格重播一次，回傳所有事件。 */
export function replayLive(frames, options = {}) {
  const d = createLiveSquat(options);
  const events = [];
  for (const f of frames) for (const e of d.push(f)) events.push(e);
  return { events, reps: d.reps, view: d.view };
}
