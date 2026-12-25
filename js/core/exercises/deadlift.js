// 硬舉：速度＋起槓姿勢、髖先起、槓鈴路徑、鎖定、中途停住（docs/lifts/SPEC.md 5.1）。
// 門檻全部是暫定值（依一般教學經驗設定，尚未以實驗資料校正），集中放在 THRESHOLDS。
import { detectReps } from '../reps.js';
import { repPoseMetrics, wristCenter } from '../pose-metrics.js';
import { mean } from '../signal.js';
import { fin, idxAt, windowStat, visibleShare, speedRules, speedOnlyDiagnose, GUIDE_COMMON } from './common.js';
import { deadliftDemoRaw } from './synth.js';

export const THRESHOLDS = {
  hipLead: 0.18,          // 起槓前段，髖上升比例領先肩膀這麼多（深蹲 0.16 再放寬一點：硬舉起槓本來就髖高）
  trunkRiseDeg: 8,        // 同時軀幹多前傾的角度
  barFwdStartCm: 6,       // 起槓時槓鈴在足中前方超過這麼多（約腳長的四分之一）
  barDriftCm: 6,          // 拉的過程槓鈴往前飄離起點
  lockHipDeg: 165,        // 鎖定時髖角低於這個值算沒站直（2D 角度站直時常只有 165–175°）
  lockKneeDeg: 165,
  overLeanDeg: -12,       // 鎖定時軀幹後仰超過 12°
  hitchSec: 0.08,         // 向心段中途（ROM 20–90%）速度 < 0 持續超過這麼久
  minRepsForMain: 2,
  poseVisShare: 0.7,      // 該側髖膝踝可見度 ≥ 0.5 的影格至少要有這個比例，才評姿勢規則
};

const fmt = (v, d = 0) => (fin(v) ? v.toFixed(d) : '–');

/**
 * 切分：每一下的起訖點、平均速度、次數都和舊版 detectReps 相同（存下的負荷–速度紀錄才比得起來；第 2 輪審查 R2-1）。
 * 中途停住又再拉：舊版只把「停住之後那一段」算成一下（或兩段都太短而不算）。這裡另外用合併兩段的切分找出停住的那一下，
 * 標在舊版對應的那一下上（hitch、hitchSec、hitchWhole＝整下的起訖點與平均速度，只另存、不進負荷–速度曲線）；
 * 舊版沒有算到的那一下（兩段都太短）記在 reps.unmatchedHitches（不列舉的屬性），只做說明，不改次數與速度。
 */
function segment(k, opts = {}) {
  const minRomM = opts.minRomM ?? 0.15;
  const reps = detectReps(k, { minRomM });
  const merged = detectReps(k, { minRomM, mergeHitch: { maxGapSec: 0.4, minRiseM: 0.15 } }).filter(m => m.hitch);
  const w = Math.max(1, Math.round(0.1 / k.dt));
  const hitchRun = (i0, i1, y0, rom) => {
    let run = 0, best = 0;
    for (let i = i0; i <= i1; i++) {
      const f = (k.y[i] - y0) / rom;
      if (f >= 0.2 && f <= 0.9 && k.vy[i] < 0) { run += k.dt; if (run > best) best = run; } else run = 0;
    }
    return best;
  };
  for (const r of reps) refineBounds(r, k);
  for (const r of reps) { r.hitchSec = hitchRun(r.iStart, r.iEnd, k.y[r.iStart], r.rom); r.hitchWhole = null; }
  const unmatched = [];
  for (const m of merged) {
    const sec = hitchRun(m.iStart, m.iEnd, k.y[m.iStart], m.rom);
    if (!(sec > 0)) continue;   // 合併了，但中間沒有真的往下掉：不算停住（舊版的那一下照舊）
    // 舊版的對應：停住之後那一段（終點相同、起點在停住之後）
    const r = reps.find(x => x.iEnd === m.iEnd && x.iStart > m.iStart);
    const whole = { tStart: m.tStart, tEnd: m.tEnd, duration: m.duration, rom: m.rom, mv: m.mv, tStop: m.hitch.tStart, tGo: m.hitch.tEnd, iStart: m.iStart };
    if (r) { r.hitch = m.hitch; r.hitchSec = sec; r.hitchWhole = whole; }
    else unmatched.push({ ...whole, hitchSec: sec });
  }
  Object.defineProperty(reps, 'unmatchedHitches', { value: unmatched, enumerable: false });
  for (const r of reps) {
    // 離地：向心段內 y 第一次超過起點 1 cm，且之後 0.1 秒內 vy 都 > 0.03 m/s（中途停住的那一下從整下的起點算）
    const i0 = r.hitchWhole ? r.hitchWhole.iStart : r.iStart;
    const y0 = k.y[i0];
    r.tLift = k.t[i0];
    for (let i = i0; i <= r.iEnd; i++) {
      if (k.y[i] - y0 <= 0.01) continue;
      let ok = true;
      for (let j = i; j <= Math.min(r.iEnd, i + w); j++) if (!(k.vy[j] > 0.03)) { ok = false; break; }
      if (ok) { r.tLift = k.t[i]; break; }
    }
  }
  for (let n = 0; n < reps.length; n++) {
    if (!n) { reps[n].floorPause = NaN; continue; }
    const a = reps[n - 1], b = reps[n];
    let lo = Infinity; for (let i = a.iEnd; i <= b.iStart; i++) if (k.y[i] < lo) lo = k.y[i];
    let c = 0; for (let i = a.iEnd; i <= b.iStart; i++) if (k.y[i] <= lo + 0.02) c++;
    b.floorPause = c * k.dt;
  }
  return reps;
}

/**
 * 硬舉的「修正後起訖點」（只另外存，不取代既有的起訖點與平均速度）。
 * detectReps 的起點是「速度離開雜訊底」的地方；硬舉從地上靜止直接拉起、一開始就有加速度時，平滑後的速度會提早升起。
 * 這裡另外算一份：找槓鈴第一次比起點高 2 cm 的那一格，假設等加速度往回推（t − 2·Δy／v）；終點同理（等減速停住）。
 * 這個修正只在「真的是等加速度起動」時比較準（min-jerk 那種慢慢起步時反而偏高約 10%，見 docs/lifts/TEST_REPORT.md），
 * 真實槓速的剖面還沒有驗證，所以 mv、duration、mpv、tStart、tEnd 一律維持既有的定義（存下的紀錄和舊版相同），
 * 修正後的值放在 tStartRefined、tEndRefined、mvRefined（CSV 另列，介面不用）。
 */
function refineBounds(r, k) {
  const { t, y, vy } = k;
  r.tStartRefined = NaN; r.tEndRefined = NaN; r.mvRefined = NaN;
  const y0 = y[r.iStart], y1 = y[r.iEnd];
  let i1 = -1; for (let i = r.iStart; i <= r.iEnd; i++) if (y[i] - y0 > 0.02) { i1 = i; break; }
  let i2 = -1; for (let i = r.iEnd; i >= r.iStart; i--) if (y1 - y[i] > 0.02) { i2 = i; break; }
  if (i1 < 0 || i2 < 0 || i2 <= i1) return;
  let t0 = vy[i1] > 0.05 ? t[i1] - 2 * (y[i1] - y0) / vy[i1] : r.tStart;
  let t1 = vy[i2] > 0.05 ? t[i2] + 2 * (y1 - y[i2]) / vy[i2] : r.tEnd;
  t0 = Math.min(t[i1], Math.max(r.tStart, t0));
  t1 = Math.max(t[i2], Math.min(r.tEnd, t1));
  if (!(t1 > t0)) return;
  r.tStartRefined = t0; r.tEndRefined = t1; r.mvRefined = r.rom / (t1 - t0);
}

/** 每一下的姿勢指標：沿用深蹲的 repPoseMetrics（髖先起、槓鈴相對足中），另加起槓、過膝、鎖定、飄離。 */
function poseMetrics(series, reps0, opts = {}) {
  // 中途停住的那一下：姿勢指標（起槓、髖先起、飄離）用整下的起訖點算（速度照舊版只算停住之後的那一段）
  const reps = reps0.map(r => (r.hitchWhole ? { ...r, tStart: r.hitchWhole.tStart, iStart: r.hitchWhole.iStart, rom: r.hitchWhole.rom } : r));
  const base = repPoseMetrics(series, reps, opts.bar && opts.pxPerM ? { bar: opts.bar, pxPerM: opts.pxPerM } : {});
  const { t } = series, fc = series.facing;
  const k = opts.k;
  return reps.map((r, n) => {
    const m = base[n] ? { ...base[n] } : { index: r.index };
    const tl = r.tLift ?? r.tStart;
    m.tLift = tl;
    m.hipStart = windowStat(t, series.hip, tl - 0.1, tl);
    m.kneeStart = windowStat(t, series.knee, tl - 0.1, tl);
    m.trunkStart = windowStat(t, series.trunk, tl - 0.1, tl);
    // 鎖定：向心終點後 0.3 秒內的最大值；後仰：同一段時間軀幹角的最小值（負＝後仰）
    m.lockHip = windowStat(t, series.hip, r.tEnd, r.tEnd + 0.3, 'max');
    m.lockKnee = windowStat(t, series.knee, r.tEnd, r.tEnd + 0.3, 'max');
    m.lockLean = windowStat(t, series.trunk, r.tEnd, r.tEnd + 0.3, 'min');
    m.barVsFootStartCm = NaN; m.tKneePass = NaN; m.romAtKneePct = NaN; m.barDriftCm = NaN;
    if (opts.bar && opts.pxPerM) {
      const bt = opts.bar.t, bx = opts.bar.x, by = opts.bar.y;
      const rel = [];
      for (let i = idxAt(t, tl - 0.1); i <= idxAt(t, tl); i++) { const j = idxAt(bt, t[i]); const v = (bx[j] - series.midFootX[i]) * fc / opts.pxPerM * 100; if (fin(v)) rel.push(v); }
      if (rel.length) { rel.sort((a, b) => a - b); m.barVsFootStartCm = rel[Math.floor(rel.length / 2)]; }
      // 過膝：槓鈴（圓心，像素）上升到起槓時膝關節的高度
      const kneeY = windowStat(t, series.knY, tl - 0.1, tl);
      if (fin(kneeY)) {
        for (let j = idxAt(bt, tl); j < bt.length && bt[j] <= r.tEnd; j++) {
          if (by[j] <= kneeY) { m.tKneePass = bt[j]; if (k) { const ik = idxAt(k.t, bt[j]); m.romAtKneePct = (k.y[ik] - k.y[r.iStart]) / r.rom * 100; } break; }
        }
      }
      // 槓鈴飄離：向心段內「往前」（遠離選手）位移的最大值
      if (k) {
        let mx = -Infinity;
        for (let i = r.iStart; i <= r.iEnd; i++) { const v = (k.x[i] - k.x[r.iStart]) * fc * 100; if (v > mx) mx = v; }
        m.barDriftCm = mx;
      }
    }
    return m;
  });
}

/**
 * 姿勢與路徑能不能評（拒絕規則，第 6 節）：完整判讀與「只給數字」共用。
 * 回傳 { poseOK, pathOK, visShare, warnings }：poseOK 為 false 時姿勢相關的數字要拿掉（或只標參考），pathOK 為 false 時槓鈴飄離拿掉。
 */
export function gatesOf(pose, ctx = {}, T = THRESHOLDS) {
  const warnings = [];
  const P = (pose || []).filter(Boolean);
  const view = ctx.view;
  const sumo = !!ctx.sumo;
  const ellYaw = ctx.ellipse && Number.isFinite(ctx.ellipse.yawDeg) ? ctx.ellipse.yawDeg : NaN;
  const ellBad = ellYaw > 30;
  const viewOK = !!view && view.level !== 'poor' && !ellBad;
  const visShare = view && ctx.frames ? visibleShare(ctx.frames, view.side, ['hip', 'kn', 'ank'], 0.5) : 0;
  const poseOK = viewOK && visShare >= T.poseVisShare && !sumo && P.length > 0;
  const camBad = !!(ctx.camera && ctx.camera.known && ctx.camera.moving && !ctx.camera.compensated);
  const pathOK = !!ctx.hasBar && viewOK && !camBad && P.length > 0;
  if (view && !viewOK) {
    const yaw = ellBad && !(view.level === 'poor') ? ellYaw : view.yawDeg;
    const how = ellBad && !(view.level === 'poor') ? '（從槓片的橢圓推估）' : '';
    warnings.push({ id: 'view', title: '拍攝角度偏離側面太多', text: `估計偏離正側面約 ${fmt(yaw)}°${how}。這次不給姿勢與槓鈴前後位置的數字，只給槓鈴的速度。建議把手機放在正側面、膝到髖之間的高度重拍。` });
  } else if (view && view.level === 'ok') warnings.push({ id: 'view', title: '拍攝角度略偏', text: `估計偏離正側面約 ${fmt(view.yawDeg)}°，角度數值可能有幾度的偏差。` });
  if (sumo) warnings.push({ id: 'sumo', title: '相撲站姿', text: '你勾選了相撲站姿：側面看不到髖的外展，姿勢診斷不適用，這次只給槓鈴速度與路徑。' });
  else if (viewOK && !poseOK && P.length) warnings.push({ id: 'pose_vis', title: '姿勢看不清楚', text: `靠鏡頭這一側的髖、膝、踝只有 ${fmt(visShare * 100)}% 的影格看得清楚（需要 70%），這次不給起槓、髖先起、鎖定這些姿勢的數字。` });
  if (!view) warnings.push({ id: 'no_pose', title: '沒有姿勢資料', text: '這次沒有姿勢資料，只給槓鈴速度與「中途停住」；起槓姿勢、髖先起、鎖定與槓鈴相對身體的位置都需要姿勢。' });
  if (camBad && P.length) warnings.push({ id: 'camera_path', title: '鏡頭有移動', text: '鏡頭的移動無法補償，這次不給槓鈴往前飄離的數字。' });
  return { poseOK, pathOK, visShare, sumo, warnings };
}

function diagnose(reps, pose, ctx = {}) {
  const T = { ...THRESHOLDS, ...(ctx.thresholds || {}) };
  const issues = [], good = [];
  const n = reps.length;
  const P = (pose || []).filter(Boolean);
  const G = gatesOf(pose, ctx, T);
  const warnings = [...G.warnings];
  const poseOK = G.poseOK, pathOK = G.pathOK, visShare = G.visShare;
  const sev = (k) => (k >= T.minRepsForMain ? 'high' : 'mid');

  if (poseOK) {
    const hit = P.filter(p => p.hipLead > T.hipLead && p.trunkRiseEarly > T.trunkRiseDeg);
    if (hit.length) issues.push({ id: 'dl_hip_shoot', title: '髖先起，變成用背拉', severity: sev(hit.length), reps: hit.map(p => p.index),
      data: `${hit.length}/${P.length} 下在起槓前段，髖部已完成 ${fmt(mean(hit.map(p => p.hipFracEarly)) * 100)}% 的上升，肩膀只完成 ${fmt(mean(hit.map(p => p.shFracEarly)) * 100)}%；軀幹同時多前傾 ${fmt(mean(hit.map(p => p.trunkRiseEarly)))}°（門檻暫定：髖領先 ${T.hipLead}、多前傾 ${T.trunkRiseDeg}°）。`,
      why: '槓鈴還沒離地多少，臀部就先抬高，等於先把腿伸直、再用背把槓拉起來，下背的負擔變大。',
      fix: '起槓時想著「把地板推開」，胸口和臀部一起上來；重量先降到能維持起槓姿勢的範圍。',
      drills: ['暫停硬舉：槓鈴離地約 5 公分時停 2 秒，練習維持起槓姿勢。', '節奏硬舉：用較輕的重量，離地的前段放慢。'] });
    else if (P.length >= 2) good.push({ id: 'dl_ok_sync', title: '起槓時胸與髖同步', text: `起槓前段軀幹角度穩定（平均只多傾 ${fmt(mean(P.map(p => Math.max(0, p.trunkRiseEarly ?? 0))))}°）。` });

    if (ctx.hasBar) {
      const has = P.filter(p => fin(p.barVsFootStartCm));
      const fwd = has.filter(p => p.barVsFootStartCm > T.barFwdStartCm);
      if (fwd.length) issues.push({ id: 'dl_bar_fwd_start', title: '起槓時槓鈴離身體太遠', severity: sev(fwd.length), reps: fwd.map(p => p.index),
        data: `${fwd.length}/${has.length} 下起槓時，槓鈴在足中前方 ${fmt(Math.min(...fwd.map(p => p.barVsFootStartCm)), 1)}–${fmt(Math.max(...fwd.map(p => p.barVsFootStartCm)), 1)} cm（門檻暫定 ${T.barFwdStartCm} cm）。`,
        why: '槓鈴離足中越遠，力臂越長，同樣的重量更難拉，起槓時也容易被往前拖。',
        fix: '站位時讓槓鈴在腳掌中間的正上方（大約鞋帶的位置），小腿靠近槓鈴再握槓。', drills: [] });
      else if (has.length) good.push({ id: 'dl_ok_start', title: '起槓位置貼近足中', text: `起槓時槓鈴在足中前後平均 ${fmt(mean(has.map(p => p.barVsFootStartCm)), 1)} cm。` });
    }
    const soft = P.filter(p => (fin(p.lockHip) && p.lockHip < T.lockHipDeg) || (fin(p.lockKnee) && p.lockKnee < T.lockKneeDeg));
    if (soft.length) issues.push({ id: 'dl_soft_lock', title: '最後沒有站直鎖定', severity: sev(soft.length), reps: soft.map(p => p.index),
      data: `${soft.length}/${P.length} 下到頂時，髖角最大 ${fmt(Math.min(...soft.map(p => p.lockHip)))}°、膝角最大 ${fmt(Math.min(...soft.map(p => p.lockKnee)))}°（門檻暫定 ${T.lockHipDeg}°；2D 影像裡站直通常是 165–175°）。`,
      why: '沒有完全站直，這一下的行程就比較短，前後幾下的速度也不好比較。',
      fix: '到頂時臀部往前收、膝蓋伸直，肩膀在髖的正上方，停一下再放下。', drills: [] });
    else if (P.some(p => fin(p.lockHip))) good.push({ id: 'dl_ok_lock', title: '鎖定完整', text: '每一下到頂時髖與膝都伸直。' });
    const lean = P.filter(p => fin(p.lockLean) && p.lockLean < T.overLeanDeg);
    if (lean.length) issues.push({ id: 'dl_over_lean', title: '鎖定時過度後仰', severity: sev(lean.length), reps: lean.map(p => p.index),
      data: `${lean.length}/${P.length} 下到頂時軀幹往後仰 ${fmt(Math.max(...lean.map(p => -p.lockLean)))}°（門檻暫定 ${-T.overLeanDeg}°）。`,
      why: '鎖定時往後仰不會讓動作更完整，反而把壓力轉到下背。',
      fix: '站直就好：臀部收緊、肋骨往下收，身體成一直線。', drills: [] });
  }
  if (pathOK) {
    const has = P.filter(p => fin(p.barDriftCm));
    const drift = has.filter(p => p.barDriftCm > T.barDriftCm);
    if (drift.length) issues.push({ id: 'dl_bar_drift', title: '拉的過程槓鈴飄離身體', severity: sev(drift.length), reps: drift.map(p => p.index),
      data: `${drift.length}/${has.length} 下的槓鈴在上升途中往前飄了 ${fmt(Math.min(...drift.map(p => p.barDriftCm)), 1)}–${fmt(Math.max(...drift.map(p => p.barDriftCm)), 1)} cm（門檻暫定 ${T.barDriftCm} cm）。`,
      why: '槓鈴往前飄，力臂變長，背要出更多力才拉得住。',
      fix: '全程讓槓鈴貼著小腿和大腿往上滑，背闊肌出力把槓往身體壓。', drills: [] });
    else if (has.length) good.push({ id: 'dl_ok_path', title: '槓鈴貼著身體上升', text: `往前飄離平均 ${fmt(mean(has.map(p => p.barDriftCm)), 1)} cm。` });
  }
  if (ctx.hasBar) {
    const hitch = reps.filter(r => r.hitchSec > T.hitchSec);
    if (hitch.length) issues.push({ id: 'dl_hitch', title: '中途停住又再拉', severity: sev(hitch.length), reps: hitch.map(r => r.index),
      data: `${hitch.length}/${n} 下在上升途中，槓鈴停住或往下掉了 ${fmt(Math.max(...hitch.map(r => r.hitchSec)), 2)} 秒之後才繼續往上。`,
      why: '中途停住常表示重量已經接近極限，或過膝時節奏斷掉。',
      fix: '先減輕重量，把整個上升練成一個連續的動作；過膝時髖往前推，不要停。', drills: [] });
  }

  const sp = speedRules(reps, ctx);
  issues.push(...sp.issues); good.push(...sp.good); warnings.push(...sp.warnings);
  const rank = { high: 0, mid: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity] || b.reps.length - a.reps.length);
  const setLevel = new Set(['vel_loss', 'rom_var']);
  const main = issues.filter(i => i.severity !== 'info' && (setLevel.has(i.id) || i.reps.length >= T.minRepsForMain));
  const notes = issues.filter(i => !main.includes(i));
  return { main, notes, good, warnings, judged: { pose: poseOK, path: pathOK, visShare } };
}

/**
 * 「只給數字」的判讀（上線分級 numbers）：姿勢規則一律不評，只留既有的速度規則；
 * 拒絕規則照樣跑（gatesOf），看不清楚、鏡頭在動、角度偏、相撲站姿時，對應的數字在卡片與 CSV 裡拿掉並說明。
 */
export function numbersDiagnose(reps, pose, ctx = {}) {
  const d = speedOnlyDiagnose(reps, pose, ctx);
  const G = gatesOf(pose, ctx);
  d.warnings = d.warnings.filter(w => w.id !== 'module');
  d.warnings.push(...G.warnings);
  const hit = reps.filter(r => r.hitchWhole);
  if (hit.length) d.warnings.push({ id: 'hitch_note', title: '中途停頓', text: `第 ${hit.map(r => r.index).join('、')} 下中途停住又再拉。和舊版相同，這一下的平均速度與時間只算停住之後的那一段；整下（從地上到鎖定）的數字另外列在 CSV（hitch_whole_*），不進負荷–速度曲線。` });
  const un = reps.unmatchedHitches || [];
  if (un.length) d.warnings.push({ id: 'hitch_unmatched', title: '中途停頓', text: `另有 ${un.length} 下中途停住又再拉，停住前後兩段都太短，和舊版一樣沒有算成一下（不在次數與速度裡）。` });
  d.warnings.push({ id: 'numbers_only', title: '只給數字', text: '硬舉的姿勢判讀還沒有用足夠的真實影片驗證，這一版只顯示量到的數字（參考值），不給姿勢好壞的判讀。' });
  d.judged = { pose: G.poseOK, path: G.pathOK, visShare: G.visShare };
  return d;
}

/** 依拒絕規則拿掉不能給的姿勢數字（卡片與 CSV 共用）：回傳這一下可以顯示的值（拿掉的是 NaN）。 */
export const POSE_KEYS = ['hipStart', 'kneeStart', 'trunkStart', 'barVsFootStartCm', 'hipLead', 'romAtKneePct', 'lockHip', 'lockKnee', 'lockLean'];
export function shownPose(p, judged) {
  if (!p) return {};
  const o = { ...p };
  if (judged && !judged.pose) for (const k of POSE_KEYS) o[k] = NaN;
  if (judged && !judged.path) o.barDriftCm = NaN;
  return o;
}

function csv(res) {
  const f = (v, d = 1) => (fin(v) ? v.toFixed(d) : '');
  const header = ['t_lift_s', 'hip_start_deg', 'knee_start_deg', 'trunk_start_deg', 'bar_vs_midfoot_start_cm', 'hip_lead', 'knee_pass_rom_pct', 'bar_drift_cm', 'lock_hip_deg', 'lock_knee_deg', 'lock_lean_deg', 'hitch_s', 'floor_pause_s'];
  header.push('t_start_refined_s', 't_end_refined_s', 'mean_velocity_refined_m_s', 'hitch_whole_t_start_s', 'hitch_whole_duration_s', 'hitch_whole_mean_velocity_m_s');
  const rows = res.reps.map((r, i) => {
    const p = shownPose(res.poseReps?.[i], res.diag?.judged);
    return [f(r.tLift, 2), f(p?.hipStart), f(p?.kneeStart), f(p?.trunkStart), f(p?.barVsFootStartCm), f(p?.hipLead, 3), f(p?.romAtKneePct, 0), f(p?.barDriftCm), f(p?.lockHip), f(p?.lockKnee), f(p?.lockLean), f(r.hitchSec, 2), f(r.floorPause, 2), f(r.tStartRefined, 2), f(r.tEndRefined, 2), f(r.mvRefined, 3), f(r.hitchWhole?.tStart, 2), f(r.hitchWhole?.duration, 2), f(r.hitchWhole?.mv, 3)];
  });
  return { header, rows };
}

export default {
  id: 'deadlift',
  name: '硬舉',
  label: '硬舉（速度＋姿勢診斷）',
  kind: 'rep',
  // 上線分級（docs/lifts/TEST_REPORT.md）：合用的公開影片只有 3 支 → 只給數字
  release: 'numbers',
  minRomM: 0.15,
  v1rm: 0.25,
  smoothSec: undefined,
  capabilities: { poseDiag: true, repScore: false, poseOnly: false, live: false, lvp: true, footRef: true, poseTable: 'deadlift', sumo: true, extraCard: 'deadlift' },
  barAnchor: (lm) => wristCenter(lm),
  tracker: { searchR: null },
  guide: [...GUIDE_COMMON, '鏡頭約在膝到髖之間的高度（0.5–0.9 公尺），距離 3–4 公尺，全身和地上的槓片都要入鏡。', '影片從槓鈴靜止在地上開始；槓片不要被槓片架或旁人擋住。', '30 fps 以上，建議 60 fps。'],
  thresholds: THRESHOLDS,
  segment,
  poseMetrics,
  diagnose,
  numbersDiagnose,
  score: null,
  csv,
  summary: null,
  demo: () => deadliftDemoRaw(),
};
