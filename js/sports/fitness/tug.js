// 起身行走（tug）。規格 docs/fitness/SPEC.md 5.2。純計算。
// 起點同坐站的起身動作起點；終點＝走回來坐下、髖不再動的第一格。有標記點時另外分段、算步行速度、檢查有沒有走到 L 公尺。
import { LM, isNum, series, smooth, derivative, quantile, robustStd, median, idxAt, baseQuality, makeResult, decideConf, hipMid, round } from './common.js';
import { analyzeView } from '../../core/pose-metrics.js';
import { scaleFromTwoPoints } from '../shared/scale.js';

export const TUG_DEFAULTS = {
  L: 3,                 // 路徑長度（公尺）
  uSit: 0.15, uStand: 0.90, uLeave: 0.05, riseCheck: 0.3, noiseK: 3, noiseKBack: 1,
  speedFrac: 0.30,      // 去程／回程平均速度的 30%：轉身的開始與結束
  sitNearM: 0.8,        // 開始坐下：u < 0.90 且 s < 0.8 m
  reachTol: 0.10,       // 腳尖最遠位置 ≥ L − 0.10 m 算走到
  lineAngleMax: 12,     // 兩標記連線與水平的夾角上限
  walkYawMax: 35,       // 行走段的 yaw 上限
  stillSec: 0.5, smoothSec: 0.2, minRange: 0.08,
};

const hipY = (lm) => hipMid(lm)[1];
const hipX = (lm) => hipMid(lm)[0];

/**
 * frames；opts：{ width, height, cam, markers: [{x,y}, {x,y}] | null（椅子前緣、L 公尺標記；分析解析度）, L, tStart, tStop（手動）, d }
 */
export function analyzeTug(frames, opts = {}) {
  const d = { ...TUG_DEFAULTS, ...(opts.d || {}), ...(opts.L ? { L: opts.L } : {}) };
  const q = baseQuality(frames, { width: opts.width, height: opts.height, cam: opts.cam, keyIds: [LM.lhip, LM.rhip], keyPart: 'hip', refuseCameraMove: true });
  const res = makeResult('tug', q);
  res.settings = { L: d.L, markers: opts.markers || null };
  if (q.refused) return res;
  const fps = q.fps, H = q.H, n = frames.length, t = frames.map(f => f.t);
  const yRaw = series(frames, hipY);
  const y = smooth(yRaw, fps, d.smoothSec, 0.01 * H), vy = derivative(yRaw, fps, d.smoothSec, 0.01 * H);
  const iStill = Math.max(2, idxAt(t, t[0] + d.stillSec));
  const hSit = median(y.slice(0, iStill + 1));
  const hStand = quantile(y, 0.1);
  if (!(hSit - hStand > d.minRange * H)) { res.refused = { id: 'no_stand', text: '影片一開始沒有看到從坐著站起來（髖的高度幾乎沒有變）。請讓影片從坐好不動開始。' }; return res; }
  const u = Array.from(y, v => (hSit - v) / (hSit - hStand));
  // 起點（同 5.1）
  let iOn = -1;
  for (let i = 0; i < n; i++) {
    if (u[i] <= d.uLeave) continue;
    const j = Math.min(n - 1, idxAt(t, t[i] + d.riseCheck));
    let ok = j > i && u[j] > u[i] + 0.05;
    for (let k = i; k <= j && ok; k++) if (u[k] < u[i] - 0.02) ok = false;
    if (ok) { iOn = i; break; }
  }
  if (iOn < 0) { res.refused = { id: 'no_start', text: '找不到起身的起點。請確認影片從坐著開始。' }; return res; }
  const noise = Math.max(0.005 * H, robustStd(Array.from(vy.slice(0, Math.max(2, idxAt(t, t[iOn] - 0.2)) + 1))));
  let iS = iOn;
  while (iS > 0 && -vy[iS - 1] > d.noiseK * noise) iS--;
  while (iS > 0 && -vy[iS - 1] > d.noiseKBack * noise) iS--;
  // 站直的時刻、最後一次站直
  let iUp = -1; for (let i = iS; i < n; i++) if (u[i] >= d.uStand) { iUp = i; break; }
  if (iUp < 0) { res.refused = { id: 'no_stand', text: '沒有看到站直（髖的高度沒有到站姿）。' }; return res; }
  let iLast = iUp; for (let i = iUp; i < n; i++) if (u[i] >= d.uStand) iLast = i;
  // 終點：最後一次站直之後，u ≤ 0.15 且速度回到雜訊範圍的第一格
  let iE = -1;
  for (let i = iLast; i < n; i++) if (u[i] <= d.uSit && Math.abs(vy[i]) <= d.noiseK * noise) { iE = i; break; }
  if (iE < 0) { res.refused = { id: 'no_sit', text: '影片結束時還沒有坐回椅子。請拍到受測者坐回去、不再動為止。' }; return res; }
  // 再往後到速度降到 1 倍雜訊以下（和起點對稱：3 倍雜訊的那一格動作還沒完全停）
  while (iE < n - 1 && Math.abs(vy[iE]) > d.noiseKBack * noise && t[iE + 1] - t[iE] < 1) iE++;
  const manS = isNum(opts.tStart), manE = isNum(opts.tStop);
  const tStart = manS ? opts.tStart : t[iS], tStop = manE ? opts.tStop : t[iE];
  const total = tStop - tStart;
  res.timing = { tStart, tStop, seconds: round(total, 2), stopReason: 'sat_down', startAdjusted: manS, stopAdjusted: manE, autoStart: t[iS], autoStop: t[iE], frameSec: round(1 / fps, 3) };
  res.headline = { value: round(total, 1), unit: '秒', label: '起身行走的總時間', pm: round(1 / fps, 2) };

  // 分段
  const phases = [{ id: 'rise', name: '起身', t0: tStart, t1: t[iUp] }];
  let markersOk = false, sm = null, sOf = null;
  if (opts.markers && opts.markers.length === 2) {
    try { sm = scaleFromTwoPoints(opts.markers[0], opts.markers[1], d.L); markersOk = true; } catch { markersOk = false; }
  }
  const hx = smooth(series(frames, hipX), fps, 0.3, 0.02 * H);
  if (markersOk) {
    const [p0, p1] = opts.markers;
    sOf = (x) => d.L * (x - p0.x) / (p1.x - p0.x);
    const s = Array.from(hx, sOf);
    const vs = derivative(Float64Array.from(s), fps, 0.4);
    let iMax = iUp; for (let i = iUp; i <= iE; i++) if (s[i] > s[iMax]) iMax = i;
    // 回程開始坐下：u < 0.90 且 s < 0.8 m（最後一次站直之後）
    let iSit = iLast; for (let i = iMax; i <= iE; i++) if (u[i] < d.uStand && s[i] < d.sitNearM) { iSit = i; break; }
    const vOut = (s[iMax] - s[iUp]) / Math.max(1e-3, t[iMax] - t[iUp]);
    const vBack = (s[iMax] - s[iSit]) / Math.max(1e-3, t[iSit] - t[iMax]);
    let iT0 = iMax; while (iT0 > iUp && vs[iT0] < d.speedFrac * vOut) iT0--;
    let iT1 = iMax; while (iT1 < iSit && -vs[iT1] < d.speedFrac * vBack) iT1++;
    phases.push({ id: 'out', name: '去程', t0: t[iUp], t1: t[iT0] }, { id: 'turn', name: '轉身', t0: t[iT0], t1: t[iT1] }, { id: 'back', name: '回程', t0: t[iT1], t1: t[iSit] }, { id: 'sit', name: '轉身坐下', t0: t[iSit], t1: tStop });
    // 拍攝角度：兩標記連線與水平、行走段的 yaw
    const walkFrames = frames.filter((f, i) => f.lm && ((i >= iUp && i <= iT0) || (i >= iT1 && i <= iSit)));
    const vw = walkFrames.length ? analyzeView(walkFrames) : null;
    const angleOk = Math.abs(sm.angleDeg) <= d.lineAngleMax, yawOk = !vw || vw.yawDeg <= d.walkYawMax;
    res.quality.view = vw ? { level: vw.level, yawDeg: Math.round(vw.yawDeg), side: vw.side } : res.quality.view;
    res.walk = { lineAngle: round(sm.angleDeg, 1), mPerPx: sm.mPerPx, verified: angleOk && yawOk };
    if (angleOk && yawOk) {
      // 有沒有走到：轉身期間（含去程的後半段）任一腳的腳尖最遠位置
      let toe = -Infinity;
      const iFrom = Math.round((iUp + iT0) / 2);
      for (let i = iFrom; i <= iT1; i++) {
        const l = frames[i].lm; if (!l) continue;
        for (const j of [LM.ltoe, LM.rtoe]) if (l[j][3] >= 0.3) toe = Math.max(toe, sOf(l[j][0]));
      }
      res.walk.toeMaxM = round(toe, 2);
      res.walk.reached = toe >= d.L - d.reachTol;
      res.walk.speedOut = round((s[iT0] - s[iUp]) / Math.max(1e-3, t[iT0] - t[iUp]), 2);
      res.walk.speedBack = round((s[iT1] - s[iSit]) / Math.max(1e-3, t[iSit] - t[iT1]), 2);
      if (!res.walk.reached) res.quality.warnings.push({ id: 'not_reached', text: `最遠只走到約 ${toe.toFixed(1)} 公尺，沒有到 ${d.L} 公尺的標記。總時間照給，但這不是完整的 ${d.L} 公尺測驗。` });
    } else {
      res.quality.warnings.push({ id: 'not_side', text: !angleOk ? `兩個標記的連線斜了 ${Math.abs(sm.angleDeg).toFixed(0)}°（上限 ${d.lineAngleMax}°），鏡頭不是正側面：不給步行速度與「有沒有走到」。` : `行走時偏離正側面約 ${vw.yawDeg.toFixed(0)}°（上限 ${d.walkYawMax}°）：不給步行速度與「有沒有走到」。` });
    }
  } else {
    phases.push({ id: 'rest', name: '行走、轉身與坐下', t0: t[iUp], t1: tStop });
    res.walk = { verified: false, noMarkers: true };
    res.quality.warnings.push({ id: 'no_markers', text: '沒有點標記：距離未驗證，只給總時間與「起身／其餘」兩段。' });
  }
  res.phases = phases;
  res.summary = { total: round(total, 2), rise: round(phases[0].t1 - phases[0].t0, 2), speedOut: res.walk.speedOut ?? null, speedBack: res.walk.speedBack ?? null, reached: res.walk.reached ?? null, markers: markersOk };
  res.conf = decideConf({ capMedium: q.capMedium, degraded: !markersOk, extraMedium: markersOk && !res.walk.verified });
  res.explain = '從起身動作的起點算到走回來坐下、髖不再動為止。起點是從影片裡的動作判斷的，和聽口令按碼表的結果會差零點幾秒。';
  return res;
}
