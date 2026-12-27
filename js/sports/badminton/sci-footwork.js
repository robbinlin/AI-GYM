// 步法（docs/badminton/SCIENCE_SPEC.md B.1、B.2）：啟動延遲、第一步位移、第一步加速度（隱藏）、分腿墊步（隱藏）、跨步、離中心距離、回位。
// 純計算，不碰 DOM，Node 可測。姿勢類（啟動、墊步、跨步）只算近端球員；位置類（離中心、回位）用 track.hi，沒有就退回 match.track，也只算近端時段。
//
// 偵測（細看的 series → 事件；sci-events.js 呼叫）：
//   detectStarts(series, cam, oppHits, o)：對方擊球 → 近端球員開始移動。開始移動＝髖中點地面速度連續 3 格超過靜止雜訊的 4 倍，
//     往回推到越過 2 倍的那一格（兩格之間線性內插）。可為負（預判）。擊球前後都沒有站定過（一直在動）的不算。
//     靜止雜訊＝這一回合速度的第 20 百分位（至少 0.05 m/s）。雜訊大於 NOISE_MAX（m/s）時事件標 noisy，統計不用。
//   detectSplits(series, cam, oppHits, o)：對方擊球前 0.4 s 到後 0.3 s，兩腳同時離地再落地（腳的最高點 < 0.10 m，否則是起跳）。
//   detectLunges(series, cam, ownHits, o)：自己擊球前後 0.4 s，兩腳地面距離 ≥ 0.6 × 腿長、髖高比站立時降 ≥ 12 %。
// 統計（match.sci → est）：startDelaySummary、firstStepSummary、firstAccelSummary（隱藏）、splitSummary（隱藏）、lungeSummary、baseDistSummary、backToBaseSummary。
import { est, gated, propagate } from '../shared/estimate.js';
import { GATES } from './gates.js';
import { heightOnVertical, median, quantile } from './auto/track-hi.js';
import { imageToGroundXY } from './auto/court.js';
import { detectFlights, JUMP_DEFAULTS, counted, confirmedOrAll, rallyWindows, MEDIAN_K } from './sci-jump.js';
import { nearTeamAt, sideChangesOf } from './rules.js';
import { noiseOf } from './load-core.js';

export const FOOT_DEFAULTS = {
  smoothSec: 0.2,       // 髖中點地面位置的平滑與速度的擬合視窗（秒）
  noiseQ: 0.2,          // 靜止雜訊＝這一回合速度的這個百分位
  noiseFloor: 0.05,     // m/s
  noiseMax: 0.2,        // m/s：靜止雜訊大於這個時，啟動時刻量不準（事件標 noisy；合成：4 px 雜訊時約 0.24–0.33、2 px 約 0.12–0.18）
  onK: 4, backK: 2, onRun: 3, rampMax: 0.15,
  win: [-0.3, 0.8],     // 啟動要在對方擊球前 0.3 秒到後 0.8 秒之間
  lungeWin: 0.4, lungeStride: 0.6, lungeDrop: 0.12,
  splitWin: [-0.4, 0.3],
  baseR: 1.0, baseHyst: 0.1, holdSec: 0.2,
  baseY: 3.35,          // 半場幾何中心離網的距離（單打、雙打都一樣：x = 0, |y| = 3.35）
  frontCourt: 3.0,      // 前場＝離網 ≤ 3 m
  onsetJitter: 0.015,   // 門檻穿越的時刻抖動（秒，和一格的誤差平方和）
  onsetBias: 0.08,      // 起動偵測不會平均掉的偏差（秒）：隨機化的合成資料裡偏早 20–75 ms、換一種動作曲線又會偏晚，方向不固定，只能涵蓋（第 2 輪審查）
  posFloor: 0.05,       // 近端位置雜訊的下限（m，規格 B.1 的 σp ≈ 0.05–0.10）
  peakSmoothSec: 0.12,  // 跨步峰值的移動平均窗寬（秒）
};
/** 擊球時刻的 1 個標準差（秒，SCIENCE_SPEC A.3 的表）。 */
export const HIT_SD = { frame: 0.04, key: 0.15, audio: 0.015, pose: 0.08 };
export const HIT_SRC_NAME = { frame: '人工逐格', key: '人工邊播邊按', audio: '自動（有聲音）', pose: '自動（只用姿勢）' };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const vis = (p) => p && p[2] >= 0.3 && fin(p[0]) && fin(p[1]);

/** 一拍擊球時刻的來源：shot.tSrc；沒有時，自動（auto.fields 含 't'）當成只用姿勢、人工當成邊播邊按（保守）。 */
export function hitSrcOf(shot) {
  if (shot?.tSrc && HIT_SD[shot.tSrc] != null) {
    // 自動的時刻被人改過（fields 沒有 't'）而 tSrc 還是自動的，當成邊播邊按
    if ((shot.tSrc === 'audio' || shot.tSrc === 'pose') && !(shot.auto?.fields || []).includes('t')) return 'key';
    return shot.tSrc;
  }
  return (shot?.auto?.fields || []).includes('t') ? 'pose' : 'key';
}

// ---------- 細看的 series → 髖中點的地面軌跡 ----------
/**
 * 髖中點的地面位置：深度用兩腳中點的地面位置（腳踝反投影；頭部高度的機位下，髖部反投影到髖高的平面，深度誤差會放大好幾倍），
 * 左右用髖中點和兩腳中點在影像上的水平差 × 那個深度每像素的公尺數（跨步時髖在兩腳之間，橫移時髖先動）。回傳 { hipZ, pts:[{ t, x, y }|null] }。
 */
export function hipGround(series, cam) {
  const zs = [];
  for (const s of series) if (s.ok && vis(s.lm[23]) && vis(s.lm[24])) zs.push(heightOnVertical(cam, s.mid.x, s.mid.y, (s.lm[23][1] + s.lm[24][1]) / 2));
  const hipZ = median(zs) ?? 0.9;
  const pts = series.map(s => {
    if (!s.ok || !vis(s.lm[23]) || !vis(s.lm[24])) return null;
    const uHip = (s.lm[23][0] + s.lm[24][0]) / 2, uFeet = (s.lm[27][0] + s.lm[28][0]) / 2, vFeet = (s.lm[27][1] + s.lm[28][1]) / 2;
    const a = imageToGroundXY(cam, uFeet - 5, vFeet, 0.08), b = imageToGroundXY(cam, uFeet + 5, vFeet, 0.08);
    if (!a || !b) return { t: s.t, x: s.mid.x, y: s.mid.y };
    const k = (uHip - uFeet) / 10;
    return { t: s.t, x: s.mid.x + (b.x - a.x) * k, y: s.mid.y + (b.y - a.y) * k };
  });
  return { hipZ, pts };
}
/**
 * 平滑與速度：位置做置中移動平均（win 秒），速度用前後 win 秒內原始位置的最小平方直線斜率（雜訊比兩點差分小很多）。
 */
export function smoothSpeed(pts, win) {
  const n = pts.length;
  const around = (k) => { const p = pts[k]; const out = []; for (let q = k; q >= 0 && p.t - (pts[q]?.t ?? -Infinity) <= win / 2 + 1e-9; q--) if (pts[q]) out.push(pts[q]); for (let q = k + 1; q < n && (pts[q]?.t ?? Infinity) - p.t <= win / 2 + 1e-9; q++) if (pts[q]) out.push(pts[q]); return out; };
  const sm = pts.map((p, k) => {
    if (!p) return null;
    const w = around(k);
    return { t: p.t, x: w.reduce((m, q) => m + q.x, 0) / w.length, y: w.reduce((m, q) => m + q.y, 0) / w.length };
  });
  const sp = pts.map((p, k) => {
    if (!p) return null;
    const w = around(k);
    if (w.length < 3) return null;
    const mt = w.reduce((m, q) => m + q.t, 0) / w.length, mx = w.reduce((m, q) => m + q.x, 0) / w.length, my = w.reduce((m, q) => m + q.y, 0) / w.length;
    let stt = 0, stx = 0, sty = 0;
    for (const q of w) { stt += (q.t - mt) ** 2; stx += (q.t - mt) * (q.x - mx); sty += (q.t - mt) * (q.y - my); }
    return stt > 0 ? Math.hypot(stx / stt, sty / stt) : null;
  });
  return { sm, sp };
}

/** 啟動事件。oppHits：[{ t, no, src }]（對方擊球）。回傳 [{ afterShot, tHit, tOnset, d05, sdD05, noise, noisy, src }]。 */
export function detectStarts(series, cam, oppHits, o = {}) {
  const P = { ...FOOT_DEFAULTS, ...o };
  const { pts } = hipGround(series, cam);
  // 視窗：約 5 格（至少 0.12 秒、最多 smoothSec）；高幀率時窗太寬，起動前就「看到」之後的移動，起動會估得太早
  const dtS = median(series.slice(1).map((s, k) => s.t - series[k].t)) || 0.04;
  const { sm, sp } = smoothSpeed(pts, Math.min(P.smoothSec, Math.max(0.12, 4 * dtS)));
  const valid = sp.filter(fin);
  if (valid.length < 10) return [];
  const noise = Math.max(P.noiseFloor, quantile(valid, P.noiseQ));
  const noisy = noise > P.noiseMax;
  const out = [];
  for (const h of oppHits) {
    const ks = []; for (let k = 0; k < series.length; k++) if (fin(sp[k]) && series[k].t >= h.t + P.win[0] && series[k].t <= h.t + P.win[1]) ks.push(k);
    if (ks.length < P.onRun + 2) continue;
    let found = -1;
    for (let q = 0; q + P.onRun <= ks.length; q++) {
      if (ks.slice(q, q + P.onRun).every(k => sp[k] > P.onK * noise)) { found = q; break; }
    }
    if (found < 0) continue;
    // 往回推到越過 2 倍的那一格；要在窗內先有一段站定（≤ 2 倍）
    let q = found;
    while (q > 0 && sp[ks[q - 1]] > P.backK * noise) q--;
    if (q === 0) continue;                                   // 一直在動：不算
    // 越過 2 倍的時刻 t2（兩格之間內插）與越過 4 倍的時刻 t4；速度在起動後近似直線上升（等加速），
    // 從這兩點往回推到速度 0 的時刻當成起動（只用門檻穿越的那一格會固定偏晚，偏多少看加速度與雜訊）。最多往回推 rampMax 秒。
    const cross = (thr, from) => {
      for (let r = from; r < ks.length; r++) {
        const kb = ks[r], ka = ks[r - 1];
        if (ka == null || !(sp[kb] > thr)) continue;
        if (sp[ka] > thr) continue;
        const u = (thr - sp[ka]) / Math.max(1e-9, sp[kb] - sp[ka]);
        return series[ka].t + Math.max(0, Math.min(1, u)) * (series[kb].t - series[ka].t);
      }
      return null;
    };
    const t2 = cross(P.backK * noise, q), t4 = cross(P.onK * noise, q);
    if (!fin(t2)) continue;
    const back = fin(t4) && t4 > t2 ? (t4 - t2) * P.backK / (P.onK - P.backK) : 0;
    const tOnset = t2 - Math.min(P.rampMax, back);
    // 第一步位移：啟動後 0.5 秒內的地面位移（平滑後的位置，兩端內插）
    const at = (t) => {
      let a = null, b = null;
      for (const p of sm) { if (!p) continue; if (p.t <= t) a = p; if (p.t >= t) { b = p; break; } }
      if (!a || !b) return null;
      if (b.t === a.t) return a;
      const w = (t - a.t) / (b.t - a.t);
      return { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w };
    };
    const p0 = at(tOnset), p1 = at(tOnset + 0.5);
    // 起動時刻的不確定：一格、門檻穿越的抖動，與「往回推」那一段的一半（2 倍到 4 倍穿越點之間越長，往回推得越遠、越不準）
    const sOn = Math.hypot(dtS, P.onsetJitter, back / 2);
    // 0.5 秒窗的終點速度：起動時刻差 δ，位移差約 v(終點)·δ（起動時速度近 0）
    const pe = at(tOnset + 0.5), pe2 = at(tOnset + 0.6);
    const vEnd = pe && pe2 ? Math.hypot(pe2.x - pe.x, pe2.y - pe.y) / 0.1 : null;
    out.push({ afterShot: h.no, tHit: h.t, tOnset, sdOnset: sOn, vEnd, d05: p0 && p1 ? Math.hypot(p1.x - p0.x, p1.y - p0.y) : null, noise, noisy, src: 'auto' });
  }
  return out;
}

/** 分腿墊步：對方擊球前 0.4 s 到後 0.3 s 內落地的「兩腳同時離地」（腳的最高點 < 起跳的門檻）。回傳 [{ afterShot, tHit, tTo, tLand }]。 */
export function detectSplits(series, cam, oppHits, o = {}) {
  const P = { ...FOOT_DEFAULTS, ...o };
  const fl = detectFlights(series, cam, { minThr: 0.012, noiseK: 3, edgeK: 1.5, ...o.flight }).filter(f => f.peakFoot < JUMP_DEFAULTS.minRise && f.tf >= 0.06 && f.tf < JUMP_DEFAULTS.maxFlight);
  const out = [];
  for (const h of oppHits) {
    const c = fl.filter(f => f.tLand >= h.t + P.splitWin[0] && f.tLand <= h.t + P.splitWin[1]).sort((a, b) => Math.abs(a.tLand - h.t) - Math.abs(b.tLand - h.t))[0];
    if (c) out.push({ afterShot: h.no, tHit: h.t, tTo: c.tTo, tLand: c.tLand });
  }
  return out;
}

/**
 * 跨步：自己擊球前後 lungeWin 秒內，兩腳地面距離 ≥ lungeStride × 腿長、而且髖高比站立時降 ≥ lungeDrop。
 * 腿長≈站立髖高（這一回合髖高的第 90 百分位）。每一拍最多一次：取步幅最大的那一格。
 * ownHits：[{ t, no }]；toMatch(p)：球場座標 → 比賽座標（判斷前場用；離網 ≤ frontCourt）。o.sigmaP、o.sigmaPx：± 用。
 */
export function detectLunges(series, cam, ownHits, o = {}) {
  const P = { ...FOOT_DEFAULTS, ...o };
  const hip = series.map(s => (s.ok && vis(s.lm[23]) && vis(s.lm[24]) ? heightOnVertical(cam, s.mid.x, s.mid.y, (s.lm[23][1] + s.lm[24][1]) / 2) : NaN));
  const hipStand = quantile(hip.filter(fin), 0.9);
  if (!fin(hipStand)) return [];
  const leg = hipStand;
  // 步幅與髖高先做約 0.12 秒的移動平均（25 fps＝3 格、60 fps＝7 格）：雜訊的最大值會偏大，幀率高時峰值附近的格數多、偏得更多，所以窗寬用時間不用格數（第 2 輪審查：固定 3 格時 60 fps、相機 1.6 m 只涵蓋 79 %）
  const raw = series.map(s => (s.ok ? Math.hypot(s.L.x - s.R.x, s.L.y - s.R.y) : NaN));
  const dts = series.slice(1).map((s, i) => s.t - series[i].t).filter(d => d > 0).sort((x, y) => x - y);
  const hw = dts.length ? Math.max(1, Math.round(P.peakSmoothSec / 2 / dts[dts.length >> 1])) : 1;
  const avg3 = (a, k) => { const w = a.slice(Math.max(0, k - hw), k + hw + 1).filter(fin); return w.length ? w.reduce((m, v) => m + v, 0) / w.length : NaN; };
  const strideS = raw.map((_, k) => avg3(raw, k)), hipS = hip.map((_, k) => avg3(hip, k));
  const out = [];
  for (const h of ownHits) {
    let best = null;
    for (let k = 0; k < series.length; k++) {
      const s = series[k];
      if (!s.ok || Math.abs(s.t - h.t) > P.lungeWin || !fin(strideS[k]) || !fin(hipS[k])) continue;
      const stride = strideS[k];
      const drop = (hipStand - hipS[k]) / hipStand;
      if (stride >= P.lungeStride * leg && drop >= P.lungeDrop && (!best || stride > best.stride)) best = { k, t: s.t, stride, drop, hipDrop: hipStand - hipS[k] };
    }
    if (!best) continue;
    const s = series[best.k];
    // 前腳＝離網比較近的那一隻（球場座標的近端 y < 0：y 比較大＝比較靠網）
    const side = Math.abs(s.L.y) < Math.abs(s.R.y) ? 'L' : 'R';
    const front = side === 'L' ? s.L : s.R;
    const sp = fin(o.sigmaP) ? o.sigmaP : 0.08;
    const sz = fin(o.sigmaPx) && fin(o.mPerPx) ? o.sigmaPx * o.mPerPx : 0.03;
    out.push({ shotNo: h.no, t: best.t, stride: best.stride, hipDrop: best.hipDrop, hipStand, side, netDist: Math.abs(front.y), sdStride: Math.hypot(Math.SQRT2 * Math.max(sp, P.posFloor), best.stride * (o.sigmaK || 0)), sdHipDrop: Math.hypot(Math.SQRT2 * sz, best.hipDrop * (fin(o.sigmaK) ? o.sigmaK : 0.05)), src: 'auto', ok: null });
  }
  return out;
}

// ---------- 統計 ----------
/** 這位球員在選到的回合裡的事件（依時間對回合；否決的不算）。 */
function eventsOf(match, kind, code, o = {}) {
  const sci = match.sci; if (!sci) return [];
  const wins = rallyWindows(match, o.rallyIds);
  const tOf = (e) => e.tHit ?? e.t ?? e.tTo ?? e.tLand;
  return (sci[kind] || []).filter(e => e.player === code && counted(e) && wins.some(w => tOf(e) >= w.a - 0.5 && tOf(e) <= w.b + 0.5) && (!fin(o.upTo) || tOf(e) <= o.upTo));
}
const shotAt = (match, t) => { for (const r of match.rallies) for (const s of r.shots) if (fin(s.t) && Math.abs(s.t - t) < 1e-3) return s; return null; };
const noSci = (key, why = '資料不足：要先做「運科細看」（近端球員）') => gated(GATES, key, est(null, null, { level: 'estimate', noValueReason: why }));
/** 這位球員有沒有細看過（細看只做近端球員；遠端或沒看過的球員，姿勢類指標一律不給，也不寫 0）。 */
export const examined = (match, code) => (match.sci?.meta?.coverage?.[code] || []).length > 0 || (match.sci?.jumps || []).some(e => e.player === code) || Object.prototype.hasOwnProperty.call(match.sci?.bodyPx || {}, code);
const FAR_WHY = '遠端球員或沒有細看過：姿勢類的數字不給';
const iqr = (a) => { const q1 = quantile(a, 0.25), q3 = quantile(a, 0.75); return fin(q1) && fin(q3) ? [q1, q3] : null; };

/**
 * 啟動延遲（整場的中位數與四分位距；不給單次）。顯示條件：N ≥ 10、擊球時刻來自聲音或人工逐格、細看 ≥ 25 fps；
 * 擊球時刻只用姿勢（例如靜音影片沒有人工確認）→ 隱藏。名稱不叫「反應時間」。
 */
export function startDelaySummary(match, code, o = {}) {
  const sci = match.sci;
  if (!sci) return { n: 0, value: noSci('startDelay') };
  if (!examined(match, code)) return { n: 0, value: noSci('startDelay', FAR_WHY) };
  const all = eventsOf(match, 'starts', code, o);
  const fps = sci.fps;
  const withSrc = all.map(e => ({ e, src: hitSrcOf(shotAt(match, e.tHit)) }));
  const good = withSrc.filter(x => (x.src === 'audio' || x.src === 'frame') && !x.e.noisy);
  const poseOnly = withSrc.filter(x => x.src === 'pose' || x.src === 'key').length;
  const noisy = withSrc.filter(x => x.e.noisy).length;
  const d = good.map(x => x.e.tOnset - x.e.tHit);
  const sOn = Math.hypot(1 / fps, FOOT_DEFAULTS.onsetJitter);
  const sig = good.length ? Math.sqrt(good.reduce((a, x) => a + HIT_SD[x.src] ** 2 + sOn * sOn, 0) / good.length) : NaN;
  const value = d.length ? median(d) : null;
  // ± ＝ 隨機的部分 ÷ √N 再加上門檻造成、不會平均掉的偏差（onsetBias）
  const err = d.length ? Math.hypot(MEDIAN_K * sig / Math.sqrt(d.length), FOOT_DEFAULTS.onsetBias) : NaN;
  let level = 'estimate', why = '';
  if (fps < 25) { level = 'hidden'; why = `細看的幀率 ${fps} fps 低於 25 fps`; }
  else if (d.length < 10) {
    level = 'hidden';
    why = poseOnly > good.length ? `擊球時刻只用姿勢判斷（沒有聲音），未經人工逐格確認，不顯示（${poseOnly} 次）` : noisy > good.length ? '位置雜訊太大，啟動時刻量不準' : `資料不足：符合條件的啟動只有 ${d.length} 次（要至少 10 次）`;
  }
  const e = est(value, err, {
    level, hiddenReason: why,
    inputs: { n: { value: d.length, label: '次數', digits: 0 }, sig: { value: sig, label: '單次的 1 個標準差（秒）', digits: 3 } },
    formula: '中位數（近端球員開始移動的時刻 − 對方擊球的時刻）；± ≈ 1.25 × 單次的 σ ÷ √N，單次 σ = √(擊球時刻² + 起動偵測²)，再和起動偵測的系統偏差 0.08 秒平方和',
    note: `開始移動＝髖中點地面速度連續 3 格超過靜止雜訊的 4 倍，往回推到越過 2 倍的那一格。可為負（預判）。起動偵測會偏早或偏晚，最多約 0.08 秒，方向依動作與雜訊而定（沒有從數字裡扣掉，算在 ± 裡）。這是步法啟動的描述量，不是反應時間。${good.length < all.length ? `擊球時刻只用姿勢或邊播邊按、或雜訊太大的 ${all.length - good.length} 次沒有算。` : ''}`,
    refs: ['Uzu et al. 2009（分腿墊步與反應，網球，不是羽球）'],
  });
  return { n: d.length, all: all.length, iqr: iqr(d), value: gated(GATES, 'startDelay', e) };
}

/** 第一步位移（啟動後 0.5 秒內的地面位移）中位數與平均速度。 */
export function firstStepSummary(match, code, o = {}) {
  if (!match.sci) return { n: 0, value: noSci('firstStep'), speed: noSci('firstStep') };
  if (!examined(match, code)) return { n: 0, value: noSci('firstStep', FAR_WHY), speed: noSci('firstStep', FAR_WHY) };
  const ev = eventsOf(match, 'starts', code, o).filter(e => fin(e.d05) && !e.noisy);
  if (!ev.length) return { n: 0, value: noSci('firstStep', '沒有量到啟動'), speed: noSci('firstStep', '沒有量到啟動') };
  const v = median(ev.map(e => e.d05));
  // 單次的 ±（隨機的部分）：√2 × 位置雜訊（至少 0.05 m，規格 B.1）＋ 終點速度 × 起動時刻的不確定
  const sk = match.track?.load?.sigmaK?.near ?? 0.03;
  const sp = Math.max(match.sci.meta?.sigmaP?.[code] ?? 0, FOOT_DEFAULTS.posFloor);
  const sdRand = ev.map(e => Math.hypot(Math.SQRT2 * sp, fin(e.vEnd) && fin(e.sdOnset) ? e.vEnd * e.sdOnset : 0.1));
  // 中位數的 ±：隨機的部分 ÷ √N，加上不會平均掉的部分（門檻讓起動偏一個方向 ONSET_BIAS 秒 × 終點速度、比例尺誤差）
  const vE = median(ev.map(e => e.vEnd).filter(fin)) ?? 2;
  const err = Math.hypot((ev.length > 1 ? MEDIAN_K : 1) * median(sdRand) / Math.sqrt(ev.length), vE * FOOT_DEFAULTS.onsetBias, v * sk);
  const mk = (val, er, unit) => gated(GATES, 'firstStep', est(val, er, { level: 'estimate', formula: unit === 'm' ? '中位數（啟動後 0.5 秒內的地面位移）' : '第一步位移 ÷ 0.5 秒', note: `單次的 ± ＝ √(2 × 位置雜訊²（至少 ${FOOT_DEFAULTS.posFloor} m）＋（終點速度 × 起動時刻的不確定）²)；中位數的 ± ＝ √((1.25 × 單次 ÷ √N)² ＋（終點速度 × ${FOOT_DEFAULTS.onsetBias} 秒）² ＋（中位數 × 比例尺誤差）²)：起動偵測的偏差（偏早或偏晚）不會因為次數多而變小，所以這個 ± 常超過數值的 30 %，那時寫「估不準」。只算近端。`, inputs: { n: { value: ev.length, label: '次數', digits: 0 } } }));
  return { n: ev.length, value: mk(v, err, 'm'), speed: mk(v / 0.5, err / 0.5, 'm/s') };
}

/** 第一步加速度 2·d05／0.25（假設等加速）：隱藏。位置雜訊 ≥ 0.15 m 時程式自己回報雜訊太大。 */
export function firstAccelOf(d05, sigmaP) {
  const noisy = !(sigmaP < 0.15);
  const p = propagate(({ d }) => 2 * d / 0.25, { d: { value: d05, sd: Math.SQRT2 * (fin(sigmaP) ? sigmaP : 0.15) } });
  const e = est(noisy ? null : p.value, p.err, { level: 'estimate', noValueReason: '位置雜訊太大（≥ 0.15 m），量不到加速度', formula: 'a = 2·d05／0.25（假設等加速）' });
  return { ...gated(GATES, 'firstAccel', e), raw: p.value, noisy };
}

/** 分腿墊步時機（隱藏）：落地時刻 − 對方擊球。 */
export function splitSummary(match, code, o = {}) {
  const ev = eventsOf(match, 'splits', code, o);
  const d = ev.map(e => e.tLand - e.tHit);
  return { n: ev.length, value: gated(GATES, 'splitStep', est(d.length ? median(d) : null, NaN, { level: 'hidden', hiddenReason: '墊步離地只有幾公分，25 fps 下和關節點抖動分不開；打開條件：≥ 50 fps、人工標的墊步 ≥ 40 次，召回與精確 ≥ 80 %' })) };
}

/** 跨步次數（前場／其他）與深度（步幅、髖下降）。 */
export function lungeSummary(match, code, o = {}) {
  if (!match.sci) return { n: 0, count: noSci('lungeCount'), front: noSci('lungeCount'), stride: noSci('lungeDepth'), hipDrop: noSci('lungeDepth'), hipDropPct: noSci('lungeDepth') };
  if (!examined(match, code)) return { n: 0, far: true, count: noSci('lungeCount', FAR_WHY), front: noSci('lungeCount', FAR_WHY), stride: noSci('lungeDepth', FAR_WHY), hipDrop: noSci('lungeDepth', FAR_WHY), hipDropPct: noSci('lungeDepth', FAR_WHY) };
  const evAll = eventsOf(match, 'lunges', code, o);
  const ev = evAll.filter(confirmedOrAll);   // 自動找到的跨步確認後才計入（sci-jump.js 的 REQUIRE_CONFIRM）
  const pending = evAll.length - ev.length;
  const nR = rallyWindows(match, o.rallyIds).filter(w => (match.sci.meta?.coverage?.[code] || []).includes(w.id)).length || rallyWindows(match, o.rallyIds).length;
  const unconf = ev.filter(e => e.ok !== true).length;
  const cntErr = unconf ? Math.max(1, Math.sqrt(Math.max(1, nR)) * Math.min(1, unconf / Math.max(1, ev.length))) : 0;
  const cnt = (n, err, what) => { const e = est(n, err, { level: err > 0 ? 'estimate' : 'measure', formula: what, note: err > 0 ? `自動找的、還沒確認的跨步：每一回合約 ±1 次（${nR} 個回合合計 ±${err.toFixed(1)}）。` : `已確認的次數，是下限：自動偵測可能漏掉。細看了 ${(match.sci.meta?.coverage?.[code] || []).length} 個回合。`, refs: ['Kuntze et al. 2010（羽球跨步的生物力學）'] }); if (!e.show && n === 0 && err > 0) e.reason = `次數太少（± ${err.toFixed(1)} 次）`; if (pending > 0 && n === 0) { e.show = false; e.value = null; e.reason = `自動找到 ${pending} 次，要在事件清單確認後才計入`; } else if (evAll.length === 0 && n === 0) { e.show = false; e.value = null; e.reason = '細看的回合裡沒有找到（自動偵測可能漏，不寫 0）'; } return gated(GATES, err > 0 ? 'lungeCount' : 'lungeCountConfirmed', e); };
  const front = ev.filter(e => fin(e.netDist) && e.netDist <= FOOT_DEFAULTS.frontCourt);
  const mid = (k, sk, key, unit, f = 1) => {
    if (!ev.length) return noSci(key, pending ? `自動找到 ${pending} 次跨步，確認後才計入` : '沒有跨步');
    const v = median(ev.map(e => e[k] * f)), sd = median(ev.map(e => (fin(e[sk]) ? e[sk] * f : NaN)).filter(fin));
    // 步幅、髖降的誤差主要是深度與峰值的平滑，跨步之間不會平均掉：中位數的 ± 用單次 ± 的中位數，不除以 √N
    return gated(GATES, key, est(v, fin(sd) ? sd : NaN, { level: 'estimate', formula: `中位數（${unit}）；± ＝ 單次 ± 的中位數（不會平均掉）`, note: '步幅＝兩腳各自投影到地面的距離；髖下降＝站立髖高（這一回合的第 90 百分位）− 最低時的髖高。端線視角下不給關節角度（往網前跨步時腿沿著視線方向彎曲，2D 投影失真）。', refs: ['Kuntze et al. 2010'] }));
  };
  const pct = ev.length ? (() => { const v = median(ev.map(e => e.hipDrop / e.hipStand * 100)); const sd = median(ev.map(e => (fin(e.sdHipDrop) ? e.sdHipDrop / e.hipStand * 100 : NaN)).filter(fin)); return gated(GATES, 'lungeDepth', est(v, fin(sd) ? sd : NaN, { level: 'estimate', formula: '中位數（髖下降 ÷ 站立髖高 × 100）；± ＝ 單次 ± 的中位數' })); })() : noSci('lungeDepth', pending ? '確認後才計入' : '沒有跨步');
  return {
    n: ev.length, pending, count: cnt(ev.length, cntErr, '跨步的次數（兩腳距離 ≥ 0.6 × 腿長、髖高降 ≥ 12 %）'),
    front: cnt(front.length, front.length ? cntErr * front.length / Math.max(1, ev.length) : cntErr ? Math.max(1, cntErr / 2) : 0, '前場（離網 ≤ 3 m）的跨步次數'),
    stride: mid('stride', 'sdStride', 'lungeDepth', 'm'), hipDrop: mid('hipDrop', 'sdHipDrop', 'lungeDepth', 'cm', 100), hipDropPct: pct,
  };
}

// ---------- 位置類（track.hi，沒有就 match.track） ----------
/**
 * 一位球員在選到的回合、近端時段的位置樣本（比賽座標）。有 track.hi 而且那個回合裡有樣本就用它，否則用 match.track。
 * 回傳 { samples:[{ t, x, y }], src:'hi'|'track'|null, info（track.load）}。沒有 track.load 時 samples 為空（不知道近遠端）。
 */
export function nearSamples(match, code, o = {}) {
  const info = match.track?.load || null;
  if (!info) return { samples: [], src: null, info: null };
  const team = code.split('_')[0];
  const sc = sideChangesOf(match);
  const wins = rallyWindows(match, o.rallyIds);
  const hi = match.track?.hi?.players?.[code] || [];
  const lo = match.track?.players?.[code] || [];
  const out = []; let usedHi = false, usedLo = false;
  for (const w of wins) {
    const inW = (q) => q[0] >= w.a - 1e-6 && q[0] <= w.b + 1e-6 && (!fin(o.upTo) || q[0] <= o.upTo + 1e-9);
    const h = hi.filter(inW);
    const arr = h.length >= 3 ? h : lo.filter(inW);
    if (h.length >= 3) usedHi = true; else if (arr.length) usedLo = true;
    for (const q of arr) if (nearTeamAt(sc, q[0], info.nearTeam) === team) out.push({ t: q[0], x: q[1], y: q[2], rally: w.id });
  }
  return { samples: out, src: usedHi ? (usedLo ? 'mixed' : 'hi') : usedLo ? 'track' : null, info };
}
/** 樣本在時刻 t 的位置（前後最近的兩筆內插；離最近的樣本超過 maxDt 回傳 null）。 */
export function posAt(samples, t, maxDt = 0.3) {
  let a = null, b = null;
  for (const p of samples) { if (p.t <= t) a = p; if (p.t >= t) { b = p; break; } }
  if (a && b) { if (b.t - a.t > 2 * maxDt) return null; const w = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t); return { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w }; }
  const c = a || b; return c && Math.abs(c.t - t) <= maxDt ? { x: c.x, y: c.y } : null;
}
/** 半場的基準點（比賽座標）：x = 0, |y| = baseY，在自己的半場。 */
export const basePoint = (team, baseY = FOOT_DEFAULTS.baseY) => ({ x: 0, y: team === 'Us' ? -baseY : baseY });

/** 對方擊球那一刻的位置（近端時段）。回傳 [{ t, x, y, d（離基準點）, src, rally }]。 */
export function positionsAtOppHits(match, code, o = {}) {
  const { samples, src, info } = nearSamples(match, code, o);
  const team = code.split('_')[0];
  const b = o.base || basePoint(team);
  const wins = rallyWindows(match, o.rallyIds);
  const out = [];
  for (const w of wins) for (const s of w.r.shots) {
    if (!fin(s.t) || s.team === team || (fin(o.upTo) && s.t > o.upTo)) continue;
    const p = posAt(samples, s.t);
    if (p) out.push({ t: s.t, x: p.x, y: p.y, d: Math.hypot(p.x - b.x, p.y - b.y), src: hitSrcOf(s), rally: w.id });
  }
  return { list: out, samples, src, info };
}
/** 位置樣本的雜訊（m）：load-core 的 noiseOf（二次差分，取樣稀時也估得到）；估不到時 0.15（保守）。 */
function posNoise(samples) {
  const nz = noiseOf(samples.map(p => ({ t: p.t, x: p.x, y: p.y })), null);
  return nz && fin(nz.sigma) ? Math.max(0.05, nz.sigma) : 0.15;
}
const speedAround = (samples, t) => { const a = posAt(samples, t - 0.1), b = posAt(samples, t + 0.1); return a && b ? Math.hypot(b.x - a.x, b.y - a.y) / 0.2 : 0; };

/** 離中心距離：對方擊球那一刻離半場幾何中心（與個人基準點）的距離，中位數與四分位距。 */
export function baseDistSummary(match, code, o = {}) {
  const P = positionsAtOppHits(match, code, o);
  const miss = P.info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'];
  if (!P.list.length) { const e = gated(GATES, 'baseDist', est(null, null, { level: 'estimate', missing: miss, noValueReason: '沒有對方擊球時的近端位置' })); return { n: 0, value: e, personal: e, personalPoint: null }; }
  const sp = posNoise(P.samples), sk = P.info.sigmaK.near;
  const sig = (q) => Math.hypot(sp, speedAround(P.samples, q.t) * HIT_SD[q.src]);
  const rms = Math.sqrt(P.list.reduce((a, q) => a + sig(q) ** 2, 0) / P.list.length);
  const mk = (ds, label) => {
    const v = median(ds);
    return gated(GATES, 'baseDist', est(v, Math.hypot(MEDIAN_K * rms / Math.sqrt(ds.length), v * sk), {
      level: 'estimate', missing: miss,
      inputs: { n: { value: ds.length, label: '對方擊球次數', digits: 0 }, sp: { value: sp, label: '位置雜訊（m）', digits: 2 }, sk: { value: sk, label: '比例尺相對誤差', digits: 3 } },
      formula: `中位數（對方擊球那一刻離${label}的距離）；± = √((1.25·σ̄／√N)² + (中位數·σk)²)，σ = √(位置雜訊² + (移動速度 × 擊球時刻誤差)²)`,
      note: `四分位距 ${fmt2(iqr(ds))} m。${P.list.some(q => q.src === 'audio' || q.src === 'pose') ? '擊球時刻是自動的（建議）。' : ''}${P.src === 'track' ? '用的是每秒約 5 筆的位置（沒有細看），± 比較大。' : ''}回位是步法常用的描述，沒有對應的效標研究。`,
      refs: ['描述量（沒有效標研究）'],
    }));
  };
  const personalPoint = { x: median(P.list.map(q => q.x)), y: median(P.list.map(q => q.y)) };
  const dp = P.list.map(q => Math.hypot(q.x - personalPoint.x, q.y - personalPoint.y));
  return { n: P.list.length, value: mk(P.list.map(q => q.d), '半場中心'), personal: mk(dp, '個人基準點（他在對方擊球時位置的中位數）'), personalPoint, iqr: iqr(P.list.map(q => q.d)), suggested: P.list.some(q => q.src === 'audio' || q.src === 'pose') };
}
const fmt2 = (r) => (r ? `${r[0].toFixed(1)}–${r[1].toFixed(1)}` : '—');

/**
 * 回位比例（對方擊球時離基準點 ≤ baseR 的比例）與回位時間（自己擊球 → 回到 baseR 以內；遲滯：進到 baseR 以內算回位，離開要超過 baseR + baseHyst）。
 * 比例的 ± ＝ √(二項（加半個）² + 邊界誤判²)；邊界誤判＝每一次「位置誤差讓它跨過門檻的機率」的變異數合計 ÷ N。時間的 ± ＝ √2 × 一個取樣間隔。
 */
export function backToBaseSummary(match, code, o = {}) {
  const P = { ...FOOT_DEFAULTS, ...o };
  const A = positionsAtOppHits(match, code, o);
  const miss = A.info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'];
  const none = (why) => gated(GATES, 'backToBase', est(null, null, { level: 'estimate', missing: miss, noValueReason: why }));
  if (!A.list.length) return { n: 0, ratio: none('沒有對方擊球時的近端位置'), time: none('沒有可以算的回位'), notBack: 0 };
  const sp = posNoise(A.samples);
  const n = A.list.length, k = A.list.filter(q => q.d <= P.baseR).length;
  const pt = (k + 0.5) / (n + 1);
  const phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
  const border = Math.sqrt(A.list.reduce((a, q) => { const pr = phi(-Math.abs(q.d - P.baseR) / sp); return a + pr * (1 - pr); }, 0)) / n;
  // 比例用絕對的門檻（± ≤ 0.15 才顯示）：比例是 0 時「相對誤差」沒有意義（不寫 ±Infinity %）
  const rErr = Math.hypot(Math.sqrt(pt * (1 - pt) / n), border);
  const ratio = gated(GATES, 'backToBase', est(k / n, rErr, { level: 'estimate', missing: miss, maxRel: 1e9, formula: `對方擊球時離基準點 ≤ ${P.baseR} m 的比例（${k}／${n}）`, note: '± 由二項標準誤（加半個的比例）與位置誤差造成的門檻誤判合成；± 超過 0.15 時不顯示。半徑 1.0 m 與基準點（半場幾何中心）是暫定值。' }));
  if (!miss.length && ratio.level !== 'hidden') { ratio.show = rErr <= RATIO_MAX_ERR; ratio.reason = ratio.show ? '' : `估不準：比例的誤差約 ±${rErr.toFixed(2)}（超過 ±${RATIO_MAX_ERR}，次數太少）`; }
  // 回位時間
  const team = code.split('_')[0], b = basePoint(team);
  const wins = rallyWindows(match, o.rallyIds);
  const times = []; let notBack = 0;
  const dtS = medianDt(A.samples);
  for (const w of wins) {
    const shots = w.r.shots.filter(s => fin(s.t));
    shots.forEach((s, i) => {
      if (s.team !== team || (code.split('_')[1] && s.player && `${s.team}_${s.player}` !== code)) return;
      const next = shots.slice(i + 1).find(x => x.team !== team);
      if (!next || (fin(o.upTo) && next.t > o.upTo)) return;
      const seg = A.samples.filter(p => p.t >= s.t - 1e-9 && p.t <= next.t + 1e-9);
      if (seg.length < 2) return;
      // 回到 baseR 以內、而且之後 holdSec 秒（或到對方擊球）都沒有超出 baseR + baseHyst，才算回位（遲滯：在門檻附近晃不會一下算回、一下不算）
      const dist = seg.map(p => Math.hypot(p.x - b.x, p.y - b.y));
      let tBack = null;
      for (let q = 0; q < seg.length && tBack == null; q++) {
        if (dist[q] > P.baseR) continue;
        let held = true;
        for (let r = q + 1; r < seg.length && seg[r].t - seg[q].t <= P.holdSec + 1e-9; r++) if (dist[r] > P.baseR + P.baseHyst) { held = false; break; }
        if (held) tBack = seg[q].t - s.t;
      }
      if (tBack == null) notBack++; else times.push(tBack);
    });
  }
  const time = times.length ? gated(GATES, 'backToBase', est(median(times), Math.SQRT2 * (dtS || 0.2), { level: 'estimate', missing: miss, formula: '中位數（自己擊球 → 回到 1.0 m 以內的時間）', note: `對方擊球前沒回到的另計：未回位 ${notBack} 次。± ＝ √2 × 取樣間隔。` })) : none(notBack ? `每一次都在對方擊球前沒有回到 1.0 m 內（未回位 ${notBack} 次）` : '沒有可以算的回位');
  return { n, k, ratio, time, notBack, times };
}
function medianDt(s) { const d = []; for (let i = 1; i < s.length; i++) { const x = s[i].t - s[i - 1].t; if (x > 0 && x < 0.5) d.push(x); } return median(d); }
/** 誤差函數（Abramowitz–Stegun 7.1.26，誤差 < 1.5e-7）。 */
/** 比例（0–1）的 ± 超過這個就不顯示（絕對門檻）。 */
export const RATIO_MAX_ERR = 0.15;
export function erf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
