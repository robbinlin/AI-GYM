// 把一次分析的原始資料（姿勢影格＋槓片軌跡）整理成結果。純函式，瀏覽器與 Node 測試共用。
//
// raw = {
//   source: 'video' | 'demo', width, height, fps,
//   frames: [{ t, lm: [[x_px, y_px, z, vis] × 33] | null, world: [[x, y, z] × 33] | null }],
//   bar: { r, samples: [{ t, x, y, conf, found, mode }] } | null,
//   settings: { exercise: 'squat'|'bench'|'deadlift'|'other', plateM, loadKg, heightM }
// }
// 所有時間 t 都是「真實秒數」（慢動作影片已換算）。
import { buildKinematics, summarizeSet } from './reps.js';
import { summarizeCamera } from './camera.js';
import { analyzeView, poseSeries, shoulderProxySamples, mPerPxFromHeight, LM } from './pose-metrics.js';
import { scoreSet, GRADE_WORD } from './rep-score.js';
import { median } from './signal.js';
import { getExercise } from './exercises/index.js';
import { olympicProblems } from './exercises/olympic.js';

export function computeResults(raw, opts = {}) {
  const s = raw.settings || {};
  const exercise = s.exercise || 'squat';
  // opts.module：直接指定動作模組（單元測試用來測尚未上線的完整實作）；平常查登記表
  const ex = opts && typeof opts.module === 'object' && opts.module ? opts.module : getExercise(exercise);
  const frames = raw.frames || [];
  const poseFrames = frames.filter(f => f.lm);
  const posePct = frames.length ? poseFrames.length / frames.length : 0;
  const hasPose = poseFrames.length >= 8 && posePct >= 0.5;
  const view = hasPose ? analyzeView(frames) : null;
  const problems = [];

  // 槓鈴軌跡：信心太低的格視為追丟
  let samples = null, mPerPx = NaN, scaleSource = null, hasBar = false, trackStats = null;
  if (raw.bar && raw.bar.samples?.length >= 8) {
    const bs = raw.bar.samples;
    const ok = bs.filter(q => q.found && q.conf >= 0.3);
    const modes = {};
    for (const q of bs) modes[q.mode || 'init'] = (modes[q.mode || 'init'] || 0) + 1;
    trackStats = { frames: bs.length, tracked: ok.length, trackedPct: ok.length / bs.length, modes, weakPct: bs.filter(q => q.found && q.mode === 'flow').length / bs.length };
    if (trackStats.trackedPct >= 0.6) {
      hasBar = true;
      samples = bs.map(q => (q.found && q.conf >= 0.3 ? { t: q.t, x: q.x, y: q.y } : { t: q.t, x: NaN, y: NaN }));
      mPerPx = (s.plateM || 0.45) / (2 * (raw.bar.scaleR || raw.bar.r));
      scaleSource = 'plate';
    } else {
      problems.push({ id: 'track_lost', text: `槓片只追蹤到 ${(trackStats.trackedPct * 100).toFixed(0)}% 的影格，這次改用姿勢估計。建議重新對位槓片，或換一個槓片沒有被遮住的拍攝位置。` });
    }
  }
  const olympic = ex.kind === 'olympic';
  // 奧舉不退回姿勢估計：翻腕時手腕不再代表槓鈴，肩膀更不是
  if (!hasBar && olympic) return { ok: false, error: trackStats ? `槓片在最快的那一段追丟了（只追到 ${(trackStats.trackedPct * 100).toFixed(0)}%）。奧舉需要整片槓片從地面到頭頂全程在畫面裡。請重新對位，或站遠一點重拍。` : '抓舉、挺舉需要追蹤槓片，這次沒有槓片軌跡。請回到對位畫面，把圓圈對到槓片上再開始。', problems: [] };
  if (!hasBar) {
    if (!hasPose) return { ok: false, error: !frames.length ? '沒有可分析的影格。' : raw.poseUnavailable ? '這次沒有姿勢模型，也沒有可用的槓片軌跡，所以算不出結果。請重新對位槓片（圓圈要和槓片外緣重合），或先在首頁載入姿勢模型。' : '影片中找不到完整的人體，也沒有可用的槓片軌跡。請確認全身入鏡、光線充足，並從側面拍攝。', problems };
    mPerPx = mPerPxFromHeight(frames, s.heightM || 1.7);
    samples = shoulderProxySamples(frames, view);
    scaleSource = 'height';
  }

  // 鏡頭移動：背景位移一致時，從軌跡裡扣掉（近似補償）
  const camera = summarizeCamera(raw.cam);
  const camAt = (t) => {
    const cs = camera.series; if (!cs.length) return { dx: 0, dy: 0 };
    let lo = 0, hi = cs.length - 1;
    if (t <= cs[0].t) return cs[0]; if (t >= cs[hi].t) return cs[hi];
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cs[m].t <= t) lo = m; else hi = m; }
    const f = (t - cs[lo].t) / Math.max(1e-6, cs[hi].t - cs[lo].t);
    return { dx: cs[lo].dx + f * (cs[hi].dx - cs[lo].dx), dy: cs[lo].dy + f * (cs[hi].dy - cs[lo].dy) };
  };
  camera.compensated = camera.known && camera.moving && camera.reliable;
  if (camera.compensated) samples = samples.map(q => { if (!Number.isFinite(q.x)) return q; const c = camAt(q.t); return { t: q.t, x: q.x - c.dx, y: q.y - c.dy }; });

  const k = buildKinematics(samples, ex.smoothSec ? { mPerPx, smoothSec: ex.smoothSec } : { mPerPx });
  let reps = olympic ? [] : ex.segment(k, { minRomM: ex.minRomM, frames, view, samples, mPerPx });
  const summary = olympic ? null : summarizeSet(reps, 'mv');

  // 像素座標的槓鈴（或替代點）軌跡，給畫面疊圖與「槓鈴相對足中」用
  const first = samples.find(q => Number.isFinite(q.x) && Number.isFinite(q.y));
  // （有補償鏡頭移動時，把鏡頭位移加回來，疊圖才會和影片畫面對齊）
  const barPx = first ? { t: k.t, x: k.x.map((v, i) => first.x + v / mPerPx + (camera.compensated ? camAt(k.t[i]).dx : 0)), y: k.y.map((v, i) => first.y - v / mPerPx + (camera.compensated ? camAt(k.t[i]).dy : 0)) } : null;

  let series = null, poseReps = null;
  if (hasPose) {
    series = poseSeries(frames, view);
    if (!olympic) poseReps = ex.poseMetrics(series, reps, { ...(hasBar && barPx ? { bar: barPx, pxPerM: 1 / mPerPx } : {}), k, frames, view, hasBar });
  }

  // 診斷：每個動作自己的規則（深蹲：diagnose.js；其他：只有速度相關）
  const ctx = { hasBar, view, summary, scaleSource };
  const dts0 = []; for (let i = 1; i < frames.length; i++) dts0.push(frames[i].t - frames[i - 1].t);
  const fpsA = dts0.length ? 1 / median(dts0) : raw.fps || 30;
  let lifts = null, olyAll = [];
  if (olympic) {
    const o = ex.analyze({ k, frames, view, hasPose, heightM: s.heightM || 1.7, plateM: s.plateM || 0.45, barPx, pxPerM: 1 / mPerPx, barSamples: raw.bar.samples, fps: fpsA, camera, ellipse: raw.bar?.ellipse ?? null });
    if (o.error) return { ok: false, error: o.error, problems };
    lifts = o.lifts.filter(L => !L.dropped && !L.incomplete);
    lifts.forEach((L, i) => { L.index = i + 1; });
    if (o.lifts.some(L => L.dropped)) lifts.droppedCount = o.lifts.filter(L => L.dropped).length;
    olyAll = o.lifts;
  }
  const diag = olympic
    ? ex.diagnose(lifts, null, { ...ctx, type: ex.id })
    : ex.diagnose(reps, poseReps, { ...ctx, k, frames, camera, ellipse: raw.bar?.ellipse ?? null, sumo: !!s.sumo });

  // 逐下評語與分數（目前只有深蹲有規則）
  const repScores = ex.score ? reps.map((r, i) => ex.score(r, poseReps?.[i] ?? null, { hasBar, view })) : null;
  const setScore = repScores ? scoreSet(repScores) : null;

  // 資料品質
  const dts = []; for (let i = 1; i < frames.length; i++) dts.push(frames[i].t - frames[i - 1].t);
  const fps = dts.length ? 1 / median(dts) : raw.fps || 30;
  if (fps < 28 && !olympic) problems.push(raw.source === 'live'
    ? { id: 'fps_low', text: `即時模式這次每秒處理約 ${fps.toFixed(0)} 格（受裝置運算速度限制）。格數少時速度估計會更粗略，要看精確數字請改用錄好的影片分析。` }
    : { id: 'fps_low', text: `影片實際幀率約 ${fps.toFixed(0)} fps。幀率低時，快速動作的峰值速度會被低估，建議用 60 fps 拍攝。` });
  if (hasBar && raw.bar.r < 24) problems.push({ id: 'plate_small', text: '槓片在畫面中太小（半徑不到 24 像素），位移解析度不足。請站近一點，或用更高解析度拍攝。' });
  if (hasBar && trackStats.weakPct > 0.35) problems.push({ id: 'track_weak', text: `有 ${(trackStats.weakPct * 100).toFixed(0)}% 的影格只靠外觀比對追蹤（看不清楚槓片邊緣），這些區段的位置精度較低。` });
  if (hasBar && raw.bar.ellipse) {
    const e = raw.bar.ellipse;
    problems.push({ id: 'plate_ellipse', text: `槓片在畫面上是橢圓（寬是高的 ${(e.q * 100).toFixed(0)}%），表示鏡頭偏離正側面大約 ${e.yawDeg.toFixed(0)}°（粗估）。上下方向的位移與速度已改用槓片的垂直直徑換算（這個修正目前只在模擬影片上驗證過）；槓鈴的前後偏移會被低估，關節角度也會失真。下次請把手機放在正側面。` });
  }
  if (camera.known && camera.moving) {
    const cm = camera.rangePx * mPerPx * 100;
    const size = `畫面位移約 ${camera.rangePx.toFixed(0)} 像素${Number.isFinite(cm) ? `，相當於 ${cm.toFixed(0)} 公分` : ''}`;
    problems.push({ id: 'camera_moving', text: camera.compensated
      ? `鏡頭在拍攝過程中有移動（${size}）。已用背景的位移做補償，但補償只是近似，位移與速度請保守看待。下次請把手機固定在腳架上，或靠著東西放好。`
      : `鏡頭在拍攝過程中有移動（${size}），而且背景量不出一致的位移，無法補償：槓鈴的位移和速度裡混著鏡頭的移動，不可靠。請把手機固定後重拍。` });
  }
  if (raw.frameStats && raw.frameStats.dropped > Math.max(3, raw.frameStats.frames * 0.05)) problems.push({ id: 'frames_dropped', text: `有 ${raw.frameStats.dropped} 格畫面沒有拿到，已略過（共 ${raw.frameStats.frames} 格）。常見原因：瀏覽器來不及更新畫面，或影片本身的幀率不固定、那些時間點沒有新畫面。略過的地方用前後內插，快速動作的峰值速度可能略有誤差。` });
  if (raw.frameStats?.truncated) problems.push({ id: 'video_truncated', text: `影片在第 ${Math.max(0, raw.frameStats.readUntil ?? 0).toFixed(1)} 秒之後讀不到畫面（檔案可能不完整或已損壞），只分析了前面的部分。請重新匯出或重新傳一次原始影片。` });
  if (hasBar && raw.bar.init && raw.bar.init.verified === false) problems.push({ id: 'scale_unverified', text: '開始分析時，圓圈位置沒有對上清楚的圓形邊緣，比例尺可能不準。位移與速度的絕對數值請保守看待；每一下之間的相對比較（例如速度流失）不受影響。' });
  // 身體有沒有超出畫面：頭或腳被切掉時，模型給的是猜測位置，用身高換算的比例尺和角度都會受影響
  if (hasPose && raw.width && raw.height) {
    const W = raw.width, H = raw.height, m = 2;
    let head = 0, feet = 0;
    for (const f of poseFrames) {
      const n = f.lm[LM.nose];
      if (n[1] < m || n[0] < m || n[0] > W - m) head++;
      const ys = [LM.lank, LM.rank, LM.lheel, LM.rheel].map(i => f.lm[i][1]);
      if (Math.max(...ys) > H - m) feet++;
    }
    const hp = head / poseFrames.length, fp = feet / poseFrames.length;
    if (hp > 0.08 || fp > 0.08) {
      const what = hp > 0.08 && fp > 0.08 ? '頭和腳' : hp > 0.08 ? '頭' : '腳';
      problems.push({ id: 'cropped', text: `有 ${(Math.max(hp, fp) * 100).toFixed(0)}% 的影格${what}超出畫面。超出畫面的部位是模型猜的，${scaleSource === 'height' ? '用身高換算的速度與行程會不準，' : ''}相關角度也不可靠。請把手機放遠一點，讓全身從頭到腳都在畫面裡。` });
    }
  }
  if (raw.poseUnavailable) problems.push({ id: 'pose_unavailable', text: raw.poseUnavailable === 'missing' ? '這次沒有載入姿勢模型，所以只有槓鈴的速度與路徑，沒有關節角度、深度和姿勢診斷。要開啟姿勢分析，請回首頁依說明載入模型檔。' : '這個瀏覽器環境跑不動姿勢偵測（可能沒有 WebGL），所以只有槓鈴的速度與路徑，沒有關節角度、深度和姿勢診斷。換一個瀏覽器或裝置再試。' });
  if (olympic) {
    problems.push(...olympicProblems(olyAll, { fps, plateR: raw.bar.r, mPerPx }));
    if (lifts.some(L => L.notes.includes('no_jerk'))) problems.push({ id: 'no_jerk', text: '只偵測到上膊，沒有偵測到上挺（架槓靜止後的預蹲、上推）。這次只給上膊的數字。' });
    if (!lifts.length) problems.push({ id: 'no_attempt', text: olyAll.some(L => L.dropped) ? '槓片在試舉過程中有一半以上的影格追丟，這次試舉不輸出數字。請重新對位，或站遠一點、讓槓片全程在畫面裡重拍。' : '沒有偵測到完整的試舉。請確認影片從槓鈴在地上開始、到舉起後站直。' });
    if (lifts.length === 1) problems.push({ id: 'single_attempt', text: '只有一次試舉，數字與觀察僅供參考。' });
  } else if (!reps.length) problems.push({ id: 'no_reps', text: '沒有偵測到完整的一下。請確認影片包含完整的下降與起身，且槓鈴（或肩膀）上下移動至少 ' + (ex.minRomM * 100).toFixed(0) + ' 公分。' });

  const out = {
    ok: true, exercise, ex: ex.id, kind: ex.kind, lifts, hasBar, hasPose, scaleSource, mPerPx, view, kin: k, reps, summary, series, poseReps, diag, barPx, repScores, setScore,
    quality: { fps, frames: frames.length, posePct, track: trackStats, kin: k.quality, camera: { known: camera.known, moving: camera.moving, compensated: camera.compensated, rangePx: camera.rangePx, coverage: camera.coverage }, frameStats: raw.frameStats ?? null },
    problems,
  };
  // 這次用的動作模組（不列舉，不會跑進 JSON）：CSV 與摘要照同一個模組
  Object.defineProperty(out, 'module', { value: ex, enumerable: false });
  return out;
}

/** 匯出每一下的數據（CSV 文字）。 */
export function repsToCsv(res, meta = {}) {
  const ex = res.module ?? getExercise(res.exercise);
  const head = ['rep', 'start_s', 'end_s', 'rom_cm', 'duration_s', 'mean_velocity_m_s', 'mean_propulsive_velocity_m_s', 'peak_velocity_m_s', 'time_to_peak_s', 'pct_of_best', 'ecc_duration_s', 'pause_s', 'bar_path_range_cm', 'thigh_angle_bottom_deg', 'knee_min_deg', 'hip_min_deg', 'trunk_lean_bottom_deg', 'trunk_lean_max_deg', 'bar_vs_midfoot_max_fwd_cm', 'form_score', 'form_grade', 'form_cue'];
  const f = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '');
  const extra = ex.csv ? ex.csv(res, meta) : null;
  // 運科欄位（docs/SPORTS_SCIENCE_SPEC.md B.1）：只有呼叫端給 meta.science（lift-science.js 的 scienceCsv）時才加，接在最後；沒給時輸出和以前逐位相同
  const sci = meta.science && Array.isArray(meta.science.header) ? meta.science : null;
  const rows = res.reps.map((r, i) => {
    const p = res.poseReps?.[i];
    return [r.index, f(r.tStart), f(r.tEnd), f(r.rom * 100, 1), f(r.duration), f(r.mv, 3), f(r.mpv, 3), f(r.pv, 3), f(r.timeToPeak), f(res.summary.pctOfBest[i], 1), f(r.ecc?.duration), f(r.ecc?.pause), res.hasBar ? f(r.xRange * 100, 1) : '', f(p?.thighAtBottom, 1), f(p?.kneeMin, 1), f(p?.hipMin, 1), f(p?.trunkAtBottom, 1), f(p?.trunkMax, 1), f(p?.barVsFootMaxFwd * 100, 1), res.repScores?.[i]?.score ?? '', res.repScores?.[i]?.grade ?? '', res.repScores?.[i]?.cue ?? '', ...(extra ? extra.rows[i] ?? [] : []), ...(sci ? sci.rows[i] ?? [] : [])].join(',');
  });
  const info = [
    `# exercise,${res.exercise}`, `# load_kg,${meta.loadKg ?? ''}`, `# scale_source,${res.scaleSource}`, `# analysis_fps,${f(res.quality.fps, 2)}`,
    `# view_yaw_deg,${f(res.view?.yawDeg, 0)}`, `# note,${res.scaleSource === 'plate' ? 'velocity from plate tracking' : 'velocity estimated from shoulder position and body height'}`,
  ];
  if (extra?.replace) return [...info, extra.header.join(','), ...extra.rows.map(r => r.join(','))].join('\n') + '\n';
  if (sci?.info?.length) info.push(...sci.info);
  return [...info, [...head, ...(extra ? extra.header : []), ...(sci ? sci.header : [])].join(','), ...rows].join('\n') + '\n';
}

/**
 * 給人看的文字摘要（貼到通訊軟體用）。只放數字和已經列為主要問題的診斷，
 * 並一定帶上資料品質的提醒，避免數字被單獨轉傳後看起來比實際可靠。
 */
export function summaryText(res, meta = {}) {
  if (!res || !res.ok) return '';
  const ex = res.module ?? getExercise(res.exercise);
  if (ex.summary) return ex.summary(res, meta);
  const f = (v, d = 2) => { if (!Number.isFinite(v)) return '–'; const t = v.toFixed(d); return Number(t) === 0 ? t.replace('-', '') : t; };
  const lines = [];
  const s = res.summary;
  const load = Number(meta.loadKg) > 0 ? ` ${Number(meta.loadKg)} kg` : '';
  lines.push(`${ex.name}${load} × ${res.reps.length} 下`);
  if (s && res.reps.length) {
    const last = res.reps[res.reps.length - 1];
    lines.push(`最快 ${f(s.best)} m/s（第 ${s.bestRep} 下）｜最後一下 ${f(last.mv)} m/s｜速度流失 ${f(Math.max(0, s.lossFromBestPct), 0)}%`);
    lines.push(`每下平均速度：${res.reps.map(r => f(r.mv)).join(' / ')} m/s`);
    lines.push(`每下峰值速度：${res.reps.map(r => f(r.pv)).join(' / ')} m/s`);
    lines.push(`平均行程 ${f(s.meanRom * 100, 0)} cm`);
  }
  // 最低點大腿角是深蹲的指標；新的硬舉、臥推模組不印（舊行為的動作照印，和重構前相同）
  if (res.hasPose && res.poseReps?.length && !['deadlift', 'bench'].includes(ex.capabilities?.poseTable)) {
    const th = res.poseReps.map(p => p.thighAtBottom).filter(Number.isFinite);
    if (th.length) lines.push(`最低點大腿角：${th.map(v => f(v, 0)).join(' / ')}°（0° = 髖膝同高，負值更低）`);
  }
  if (res.setScore) {
    const q = res.setScore, W = GRADE_WORD;
    lines.push(`動作評語：${res.repScores.map(x => (x.grade ? W[x.grade] : '–')).join(' / ')}（平均 ${f(q.avg, 0)} 分；評的項目：${q.judged.map(j => ({ depth: '深度', sync: '胸髖同步', path: '槓鈴路徑' }[j])).join('、')}）`);
  }
  const main = res.diag?.main ?? [];
  if (main.length) lines.push('主要問題：' + main.map(d => d.title + (d.reps?.length ? `（第 ${d.reps.join('、')} 下）` : '')).join('；'));
  const notes = [];
  if (res.scaleSource !== 'plate') notes.push('速度是用身高估計的，不是量槓片');
  const ids = new Set((res.problems ?? []).map(p => p.id));
  if (ids.has('plate_ellipse')) notes.push('鏡頭不在正側面');
  if (ids.has('camera_moving')) notes.push('鏡頭有移動');
  if (ids.has('fps_low')) notes.push('幀率偏低，峰值速度可能低估');
  if (ids.has('scale_unverified')) notes.push('比例尺未確認');
  if (ids.has('track_weak') || ids.has('track_lost')) notes.push('槓片追蹤品質不佳');
  if (ids.has('frames_dropped')) notes.push('有畫面被略過');
  if (ids.has('video_truncated')) notes.push('影片後段讀不到，只分析了前面');
  if (ids.has('pose_unavailable')) notes.push('沒有姿勢資料');
  if (notes.length) lines.push('資料品質提醒：' + notes.join('、'));
  lines.push('（手機影片分析的原型，準確度尚未以實驗室設備驗證）');
  return lines.join('\n');
}
