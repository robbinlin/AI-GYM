// 臥推：速度＋槓鈴路徑＋停頓與節奏（docs/lifts/SPEC.md 5.2）。v1 只給數字：躺姿的姿勢模型沒有驗證過，路徑的好壞也沒有公認門檻。
// 只保留和速度有關的既有規則，另加兩條「觀察」（不列為主要問題）。門檻暫定。
import { detectReps } from '../reps.js';
import { wristCenter } from '../pose-metrics.js';
import { savgol, sgWindowFor, fillGaps, resampleUniform, median } from '../signal.js';
import { fin, idxAt, interpAt, visibleShare, fastPoseSeries, sd, speedRules, GUIDE_COMMON } from './common.js';
import { benchDemoRaw } from './synth.js';

export const THRESHOLDS = {
  bouncePauseSec: 0.10,  // 停頓短於這個值，且
  bounceAccel: 6,        // 向心起點後 0.1 秒內的峰值加速度大於這個值（m/s²）→ 反彈
  touchSdCm: 3,          // 每一下最低點的標準差
  elbowVis: 0.6,         // 手肘角：肩肘腕可見度 ≥ 0.6 的影格
  elbowShare: 0.7,       //   至少要有這個比例才顯示
};

function segment(k, opts = {}) {
  // 出槓、回槓：除了既有的「相對最大行程 60%」，另外把水平位移大於垂直行程的上升段丟掉
  const reps = detectReps(k, { minRomM: opts.minRomM ?? 0.08, maxDxRatio: 1 });
  // 停頓與反彈都發生在 0.1–0.3 秒內，速度與加速度用較短的窗另外算一份（位置已經平滑過）
  const long = k.y.length >= 9;
  // 停頓用「輕度平滑」的位置與速度（0.1 秒窗）：從原始軌跡重算，避免 0.25 秒平滑把突然停住、起動的時刻抹開
  let yL = k.y, vyFast = k.vy;
  if (long && opts.samples && opts.mPerPx) {
    const fy = fillGaps(opts.samples.map(q => q.y)).values;
    const y0 = fy[0];
    const ry = resampleUniform(opts.samples.map(q => q.t), Array.from(fy, v => -(v - y0) * opts.mPerPx), k.dt);
    if (ry.v.length === k.y.length) {
      const w = sgWindowFor(k.fps, 0.10);
      yL = savgol(ry.v, w, 2, 0, k.dt); vyFast = savgol(ry.v, w, 2, 1, k.dt);
    }
  }
  const ayFast = long ? savgol(Array.from(k.y), sgWindowFor(k.fps, 0.12), 3, 2, k.dt) : k.ay;
  // 頭端：出槓前槓鈴所在的那一端（第一下之前的位置相對各下最低點的位置）
  let headSign = 0;
  if (reps.length) {
    const xs = reps.map(r => k.x[r.iStart]).sort((a, b) => a - b);
    const xMid = xs[Math.floor(xs.length / 2)];
    const pre = reps[0].iEccStart ?? reps[0].iStart;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= pre; i++) { if (k.x[i] < lo) lo = k.x[i]; if (k.x[i] > hi) hi = k.x[i]; }
    const far = Math.abs(lo - xMid) > Math.abs(hi - xMid) ? lo : hi;
    if (Number.isFinite(far) && Math.abs(far - xMid) > 0.05) headSign = Math.sign(far - xMid);
  }
  const T = THRESHOLDS;
  for (const r of reps) {
    // 胸口停頓：最低點附近 |vy| < 0.03 的連續時間
    const a0 = r.iEccStart ?? Math.max(0, r.iStart - Math.round(1.5 / k.dt));
    let ib = r.iStart; for (let i = a0; i <= r.iStart; i++) if (yL[i] < yL[ib]) ib = i;
    // 平滑後的速度在「突然停住／突然起動」的地方會提早變化（平滑窗 0.25 秒），直接用 |vy| < 0.03 會把停頓量短 0.05–0.1 秒。
    // 改成：下放最後 2 cm 用等減速外推到停住的時刻，推起最初 2 cm 用等加速外推到起動的時刻，兩者之間就是停頓。
    // 最低點的高度：取最低那一格前後 0.05 秒的中位數（雜訊序列的最小值會偏低）
    const wb = Math.max(1, Math.round(0.05 / k.dt));
    const yb = median(Array.from(yL.slice(Math.max(0, ib - wb), ib + wb + 1)));
    let iDn = -1; for (let i = ib; i >= a0; i--) if (yL[i] - yb > 0.02) { iDn = i; break; }
    let iUp = -1; for (let i = ib; i <= r.iEnd; i++) if (yL[i] - yb > 0.02) { iUp = i; break; }
    let tStop = k.t[ib], tGo = k.t[ib];
    if (iDn >= 0 && vyFast[iDn] < -0.05) tStop = Math.min(k.t[ib], k.t[iDn] + 2 * (yL[iDn] - yb) / -vyFast[iDn]);
    if (iUp >= 0 && vyFast[iUp] > 0.05) tGo = Math.max(k.t[ib], k.t[iUp] - 2 * (yL[iUp] - yb) / vyFast[iUp]);
    r.pauseSec = Math.max(0, tGo - tStop);
    r.tTouch = tStop; r.tPress = tGo;
    let amax = -Infinity; for (let i = r.iStart; i < k.t.length && k.t[i] <= r.tStart + 0.1; i++) if (ayFast[i] > amax) amax = ayFast[i];
    r.peakAccelStart = amax;
    r.bounce = r.pauseSec < T.bouncePauseSec && amax > T.bounceAccel;
    // 路徑：向心終點 − 起點（往頭的方向為正；判斷不出頭端時給絕對值）
    const dx = (k.x[r.iEnd] - k.x[r.iStart]) * 100;
    r.dxUpCm = headSign ? dx * headSign : Math.abs(dx);
    // 來回差：同一高度（ROM 50%）推起時的 x − 下放時的 x（往頭的方向為正）
    r.dxLoopCm = NaN;
    {
      const yMid = k.y[r.iStart] + 0.5 * r.rom;
      let iu = -1, id = -1;
      for (let i = r.iStart; i <= r.iEnd; i++) if (k.y[i] >= yMid) { iu = i; break; }
      const iMin = Math.max(0, r.iStart - Math.round(3 / k.dt));
      for (let i = r.iStart; i >= iMin; i--) if (k.y[i] >= yMid) { id = i; break; }
      if (iu > 0 && id >= 0 && id < r.iStart) {
        const xu = interpAt([k.y[iu - 1], k.y[iu]], [k.x[iu - 1], k.x[iu]], yMid);
        const xd = id < k.y.length - 1 ? interpAt([k.y[id + 1], k.y[id]], [k.x[id + 1], k.x[id]], yMid) : k.x[id];
        const d = (xu - xd) * 100;
        r.dxLoopCm = headSign ? d * headSign : Math.abs(d);
      }
    }
    r.yBottom = k.y[r.iStart]; r.yTop = k.y[r.iEnd];
  }
  reps.forEach(r => { r.headKnown = !!headSign; });
  return reps;
}

/** 手肘角（靠鏡頭那一側 肩–肘–腕）：只在肩肘腕看得清楚時給。 */
function poseMetrics(series, reps, opts = {}) {
  const frames = opts.frames || [], view = opts.view;
  const share = view ? visibleShare(frames, view.side, ['sh', 'el', 'wr'], THRESHOLDS.elbowVis) : 0;
  const ok = share >= THRESHOLDS.elbowShare;
  const fs = ok ? fastPoseSeries(frames, view, { spanSec: 0.15 }) : null;
  return reps.map((r) => {
    const m = { index: r.index, elbowShare: share, elbowOk: ok, elbowBottom: NaN, elbowLock: NaN };
    if (fs) {
      const i0 = idxAt(fs.t, r.tStart - 0.15), i1 = idxAt(fs.t, r.tStart + 0.15);
      let lo = Infinity; for (let i = i0; i <= i1; i++) if (fin(fs.elbow[i]) && fs.elbow[i] < lo) lo = fs.elbow[i];
      const j0 = idxAt(fs.t, r.tEnd - 0.1), j1 = idxAt(fs.t, r.tEnd + 0.3);
      let hi = -Infinity; for (let i = j0; i <= j1; i++) if (fin(fs.elbow[i]) && fs.elbow[i] > hi) hi = fs.elbow[i];
      m.elbowBottom = fin(lo) ? lo : NaN; m.elbowLock = fin(hi) ? hi : NaN;
    }
    return m;
  });
}

function diagnose(reps, pose, ctx = {}) {
  const T = THRESHOLDS;
  const sp = speedRules(reps, ctx);
  const issues = [...sp.issues], good = [...sp.good], warnings = [...sp.warnings];
  const n = reps.length;
  if (ctx.view && pose?.length && !pose[0]?.elbowOk) warnings.push({ id: 'bench_pose', title: '只給槓鈴的數字', text: '躺著的姿勢模型常常抓不準，這次只給槓鈴的數字，不顯示手肘角度。' });
  const bottoms = reps.map(r => r.yBottom * 100);
  const touch = sd(bottoms);
  if (n >= 3 && touch > T.touchSdCm) issues.push({ id: 'bp_touch_var', title: '每一下碰胸的位置不一樣', severity: 'info', reps: [], data: `最低點高度的標準差 ${touch.toFixed(1)} cm（觀察門檻暫定 ${T.touchSdCm} cm）。`, why: '碰胸的位置不同，行程就不同，速度也比較難互相比較。', fix: '每一下都讓槓鈴碰到胸口同一個位置（例如乳頭線附近）。', drills: [] });
  const b = reps.filter(r => r.bounce);
  if (n && b.length * 2 >= n && b.length) issues.push({ id: 'bp_bounce', title: '碰胸後反彈', severity: 'info', reps: b.map(r => r.index), data: `${b.length}/${n} 下在胸口幾乎沒有停頓（< ${T.bouncePauseSec} 秒），而且推起的一開始加速度很大（> ${T.bounceAccel} m/s²）。這只是觀察，門檻暫定。`, why: '用反彈推起的速度會比停頓推起快，和停頓臥推的速度不能直接比較；比賽規則也要求停住。', fix: '如果要和比賽或停頓臥推比較，碰胸後停一下再推。', drills: [] });
  if (!ctx.hasBar) warnings.push({ id: 'bench_nobar', title: '沒有追蹤槓片', text: '停頓、反彈與路徑都需要追蹤槓片。' });
  // 臥推 v1 只給數字：觀察都不列為主要問題，速度相關的照既有規則
  const main = issues.filter(i => i.severity !== 'info' && (i.id === 'vel_loss' || i.id === 'rom_var' || i.reps.length >= 2));
  const notes = issues.filter(i => !main.includes(i));
  return { main, notes, good, warnings };
}

function csv(res) {
  const f = (v, d = 1) => (fin(v) ? v.toFixed(d) : '');
  const header = ['chest_pause_s', 'bounce', 'peak_accel_start_m_s2', 'bar_dx_up_cm', 'bar_dx_loop_cm', 'head_direction_known', 'elbow_bottom_deg', 'elbow_lock_deg'];
  const rows = res.reps.map((r, i) => { const p = res.poseReps?.[i]; return [f(r.pauseSec, 2), r.bounce ? 1 : 0, f(r.peakAccelStart, 1), f(r.dxUpCm), f(r.dxLoopCm), r.headKnown ? 1 : 0, p?.elbowOk ? f(p.elbowBottom, 0) : '', p?.elbowOk ? f(p.elbowLock, 0) : '']; });
  return { header, rows };
}

/** 整組的路徑與一致性（介面與摘要用）。 */
export function benchSetStats(res) {
  const R = res.reps || [];
  return {
    touchSdCm: sd(R.map(r => r.yBottom * 100)),
    lockSdCm: sd(R.map(r => r.yTop * 100)),
    bounceN: R.filter(r => r.bounce).length,
    headKnown: R.some(r => r.headKnown),
  };
}

export default {
  id: 'bench',
  name: '臥推',
  label: '臥推（速度＋槓鈴路徑）',
  kind: 'rep',
  // 上線分級（docs/lifts/TEST_REPORT.md）：找到的 11 支公開影片沒有一支是正側面 → 不上線（退回只有速度）
  release: 'off',
  minRomM: 0.08,
  v1rm: 0.17,
  smoothSec: undefined,
  capabilities: { poseDiag: false, repScore: false, poseOnly: false, live: false, lvp: true, footRef: false, poseTable: 'bench', extraCard: 'bench' },
  barAnchor: (lm) => wristCenter(lm),
  tracker: { searchR: null },
  guide: [...GUIDE_COMMON, '鏡頭和槓鈴最低點同高（約臥推椅面上方 20–30 公分），距離 2.5–3.5 公尺。', '槓片從架上、胸口到鎖定全程都要看得到；肩、肘、腕最好也在畫面裡。', '架子的立柱常擋住槓片：鏡頭略往腳的方向移；保護者不要站在鏡頭和槓片之間。', '30 fps 以上，建議 60 fps。'],
  thresholds: THRESHOLDS,
  segment,
  poseMetrics,
  diagnose,
  score: null,
  csv,
  summary: null,
  demo: () => benchDemoRaw(),
};
