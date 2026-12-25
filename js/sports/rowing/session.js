// 划船機的總入口：影格 → 切槳 → 每槳指標 → 摘要 → 觀察；另有手動刪槳、CSV、摘要文字。純函式。
// 規格：docs/rowing/SPEC.md 第 4、5、6 節。
import { mean, median } from '../../core/signal.js';
import { analyzeView } from '../../core/pose-metrics.js';
import { toCsv } from '../shared/csv.js';
import { buildSeries, strokeMetrics, mPerPxFromSitting, idxAt } from './metrics.js';
import { segmentStrokes } from './strokes.js';
import { strokeSequence, SEQ_DEFAULTS } from './sequence.js';
import { diagnoseRowing } from './diagnose.js';

export const SESSION_DEFAULTS = {
  minPosePct: 0.8,        // 找到人的影格 < 80% → 拒絕
  minStrokes: 3,          // < 3 槳 → 拒絕；3–4 槳：不給一致性與觀察
  fullStrokes: 5,
  spmRange: [14, 45],     // 範圍外的槳 conf=low、排除在統計之外
  confVis: 0.7,
};

/**
 * 上線分級（docs/rowing/TEST_REPORT.md）：沒有合用的真實影片能驗證角度、順序與觀察，所以預設是 'numbers'：
 * 只給槳數、槳頻、拉回比、行程、一致性，角度標「參考值」，順序圖與觀察卡片不顯示。
 * 'full' 只給測試入口用（單元測試、e2e 檢查畫面），驗證通過前不對使用者開放。
 */
export const RELEASE_TIER = 'numbers';

const sd = (a) => { const f = a.filter(Number.isFinite); if (f.length < 2) return NaN; const m = mean(f); return Math.sqrt(f.reduce((s, v) => s + (v - m) ** 2, 0) / (f.length - 1)); };
const cv = (a) => { const f = a.filter(Number.isFinite); const m = mean(f); return f.length >= 5 && m ? sd(f) / Math.abs(m) * 100 : NaN; };
const ms = (a) => { const f = a.filter(Number.isFinite); return { mean: f.length ? mean(f) : NaN, sd: sd(f), n: f.length }; };

export const REFUSE = {
  no_person: '畫面裡找不到人，或人被擋住太多。',
  few_strokes: (n) => `只找到 ${n} 槳。請拍至少連續 10 槳。`,
  no_joints: '手腕和腳踝都看不清楚，沒辦法判斷把手和座椅的位置。請讓靠鏡頭那一側的手和腳都在畫面裡。',
  no_frames: '影片裡沒有可以分析的畫面。',
};

/**
 * frames：pose-pass 的影格（t 已是真實秒數）。
 * opts：{ heightM, fps, screenSpm, cam（summarizeCamera 的結果）, excluded: [槳的 index…]（手動刪除）, tier }
 */
export function analyzeRowing(frames, opts = {}) {
  const P = { ...SESSION_DEFAULTS, ...(opts.params || {}) };
  const tier = opts.tier || RELEASE_TIER;
  const refuse = (id, text, extra = {}) => ({ ok: false, refused: { id, text }, strokes: [], summary: null, diag: { main: [], notes: [], good: [], warnings: [] }, tier, ...extra });
  if (!frames?.length) return refuse('no_frames', REFUSE.no_frames);
  const nValid = frames.filter(f => f.lm).length;
  const posePct = nValid / frames.length;
  const problems = [];
  if (posePct < P.minPosePct) return refuse('no_person', REFUSE.no_person, { quality: { posePct, problems } });
  const view = analyzeView(frames);
  const series = buildSeries(frames, view, { fps: opts.fps });
  const fps = series.fps;
  const quality = { fps, posePct, strokesDropped: 0, camera: opts.cam || null, problems };
  if (!series.ankleOk && !series.wristOk) return refuse('no_joints', REFUSE.no_joints, { view, quality, series });
  if (!series.ankleOk) problems.push({ id: 'ankle', text: series.origin === 'knee'
    ? '靠鏡頭那一側的腳踝幾乎都看不清楚（可能被腳踏板擋住）：原點改用膝，入水點的時刻可能偏幾格；只給槳數與槳頻，拉回比、小腿角、膝角與行程不給。'
    : '靠鏡頭那一側的腳踝常常看不清楚（可能被腳踏板擋住）：原點改用看得清楚的那幾格的腳踝位置；小腿角與膝角不給。' });
  if (!series.wristOk) problems.push({ id: 'wrist', text: '靠鏡頭那一側的手腕常常看不清楚：改用座椅位置切槳，「結束點」改成腿蹬直的那一刻（比把手早）；只給槳數與槳頻，拉回比、行程、結束點角度、手的順序、把手高度不給。' });
  const seqAllowed = fps >= SEQ_DEFAULTS.minFps && view.level !== 'poor';
  if (fps < SEQ_DEFAULTS.minFps) problems.push({ id: 'fps', text: `有效幀率只有 ${fps.toFixed(0)} fps：順序分析需要至少 ${SEQ_DEFAULTS.minFps} fps，這次不給；節奏與角度照給。` });
  if (view.level === 'poor') problems.push({ id: 'view', text: `拍攝角度偏離正側面太多（約 ${view.yawDeg.toFixed(0)}°）：只給槳數、槳頻、拉回比；角度、順序、觀察都不給。請從正側面重拍。` });
  else if (view.level === 'ok') problems.push({ id: 'view_ok', text: `拍攝角度略偏（約 ${view.yawDeg.toFixed(0)}°）：角度可能有幾度偏差。` });
  const camMoving = opts.cam?.known && opts.cam.moving;
  if (camMoving) problems.push({ id: 'camera', text: '鏡頭有移動：角度照給（角度是相對的），行程的公分數不給。請用腳架固定後重拍。' });

  const seg = segmentStrokes(series);
  quality.strokesDropped = seg.dropped.filter(d => d.missing).length;
  if (quality.strokesDropped) problems.push({ id: 'dropped', text: `有 ${quality.strokesDropped} 槳的畫面裡有超過 20% 的影格找不到人，這幾槳不列出。` });
  const mPerPx = !camMoving && series.handle === 'wrist' ? mPerPxFromSitting(series, opts.heightM) : null;
  const scale = { mPerPx, source: mPerPx ? 'height' : null, unitLen: series.unitLen, estimated: !!mPerPx };

  const excluded = new Set(opts.excluded || []);
  const all = seg.strokes.map((s) => {
    const timing = series.handle === 'wrist' && series.origin !== 'knee';   // 座椅切槳、或原點退回用膝時，拉槳／回槳的分界不準，只給槳頻
    const driveSec = timing ? s.tFinish - s.tCatch : NaN, recoverySec = timing ? s.tNextCatch - s.tFinish : NaN;
    const spm = 60 / (s.tNextCatch - s.tCatch);
    const m = strokeMetrics(series, s, { mPerPx });
    const sq = seqAllowed ? strokeSequence(series, s) : { seq: null, rec: null };
    const flags = [];
    let conf = 'medium';
    if (spm < P.spmRange[0] || spm > P.spmRange[1]) { conf = 'low'; flags.push('spm_range'); }
    else {
      const vis = series.vis, i0 = idxAt(series.t, s.tCatch), i1 = idxAt(series.t, s.tFinish);
      const near = (i) => [i - 1, i, i + 1].filter(j => j >= 0 && j < series.t.length);
      const joints = ['sh', 'hip', 'kn', ...(series.ankleOk ? ['ank'] : []), ...(series.wristOk ? ['wr', 'el'] : [])];
      const visOk = [...near(i0), ...near(i1)].every(j => joints.every(k => vis[k][j] >= P.confVis));
      const bigOk = sq.seq ? !Object.keys(sq.seq.skipped).length && !Object.keys(sq.rec.skipped).length : true;
      if (visOk && bigOk && view.level === 'good' && series.ankleOk && series.wristOk) conf = 'high';
    }
    if (view.level === 'ok' && conf === 'high') conf = 'medium';
    return {
      index: s.index, tCatch: s.tCatch, tFinish: s.tFinish, tNextCatch: s.tNextCatch,
      driveSec, recoverySec, ratio: recoverySec / driveSec, spm,
      length: m.length, lengthCm: m.lengthCm, handleRise: m.handleRise,
      catch: m.catch, finish: m.finish,
      seq: sq.seq, rec: sq.rec, conf, flags, edited: false, excluded: excluded.has(s.index),
    };
  });
  const usable = all.filter(s => !s.excluded && s.conf !== 'low');
  const nUsable = usable.length;
  if (all.filter(s => !s.excluded).length && all.every(s => s.excluded || s.flags.includes('spm_range'))) problems.push({ id: 'spm_all', text: '每一槳的槳頻都在 14–45 次／分以外，請檢查「影片速度」有沒有選對。' });
  if (nUsable < P.minStrokes) {
    const cyc = seg.dropped.filter(d => d.reason === 'cycle').length;
    const text = REFUSE.few_strokes(nUsable) + (cyc >= 2 ? `另外有 ${cyc} 段動作的週期不在每分鐘 12–50 次的範圍內，請確認「影片速度」有沒有選對。` : '');
    return refuse('few_strokes', text, { view, quality, series, strokes: all, dir: series.dir, scale, seg });
  }
  for (const s of all) s.edited = s.excluded;

  const summary = summarize(usable, all, { fps, view, series, seqAllowed, P });
  const diag = (nUsable >= P.fullStrokes) ? diagnoseRowing(usable, summary, { viewLevel: view.level, seqAllowed, screenSpm: opts.screenSpm }) : { main: [], notes: [], good: [], warnings: [] };
  if (nUsable < P.fullStrokes) problems.push({ id: 'few_for_cv', text: `只有 ${nUsable} 槳：只給節奏與角度，一致性與觀察要至少 ${P.fullStrokes} 槳。` });
  if (nUsable < P.fullStrokes && Number.isFinite(opts.screenSpm)) diag.warnings.push(...diagnoseRowing([], summary, { screenSpm: opts.screenSpm }).warnings);
  // 整體信心：各槳的眾數，再受拍攝條件限制
  const counts = { high: 0, medium: 0, low: 0 };
  for (const s of usable) counts[s.conf]++;
  let conf = counts.high >= counts.medium ? 'high' : 'medium';
  if (view.level === 'ok' && conf === 'high') conf = 'medium';
  if (view.level === 'poor' || !series.ankleOk || !series.wristOk) conf = conf === 'high' ? 'medium' : conf;
  if (view.level === 'poor') conf = 'low';
  // 上線分級「只給數字」：順序指標與觀察在這裡就拿掉（不只是畫面不畫），CSV、紀錄、測試入口的狀態都拿不到（審查第 2、15 項）
  let diagOut = diag;
  if (tier !== 'full') {
    for (const s of all) { s.seq = null; s.rec = null; }
    diagOut = { main: [], notes: [], good: [], warnings: diag.warnings };
  }
  return {
    ok: true, refused: null, tier,
    view, dir: series.dir, scale, series, strokes: all, summary, diag: diagOut,
    quality: { ...quality, conf, seqAllowed, anglesAllowed: view.level !== 'poor', excludedCount: excluded.size },
    edited: excluded.size > 0,
  };
}

function summarize(usable, all, { view, series }) {
  const n = usable.length;
  const cat = usable.map(s => s.tCatch), nxt = usable.map(s => s.tNextCatch);
  // 平均槳頻＝60 ×（槳數）÷（第一個入水點到最後一槳的下一個入水點）——刪掉中間的槳時改用各槳週期的平均
  const contiguous = usable.every((s, i) => i === 0 || Math.abs(s.tCatch - usable[i - 1].tNextCatch) < 1e-6);
  const spmMean = contiguous ? 60 * n / (nxt[n - 1] - cat[0]) : 60 / mean(usable.map(s => s.tNextCatch - s.tCatch));
  const drive = usable.map(s => s.driveSec), rec = usable.map(s => s.recoverySec);
  const ratioMean = mean(rec) / mean(drive);
  const len = usable.map(s => s.length);
  const anglesOk = view.level !== 'poor';
  const A = (f) => (anglesOk ? ms(usable.map(f)) : { mean: NaN, sd: NaN, n: 0 });
  let drift = null;
  if (n >= 9) {
    const k = Math.floor(n / 3), first = usable.slice(0, k), last = usable.slice(n - k);
    const d = (f) => mean(last.map(f)) - mean(first.map(f));
    const lf = mean(first.map(s => s.length));
    drift = { spm: d(s => s.spm), length: d(s => s.length), lengthPct: Number.isFinite(lf) && lf ? d(s => s.length) / lf * 100 : NaN, finishTrunk: anglesOk ? d(s => s.finish.trunk) : NaN };
  }
  return {
    count: n, countAll: all.filter(s => !s.excluded).length,
    spmMean, spmCv: cv(usable.map(s => s.spm)),
    driveMean: mean(drive), recoveryMean: mean(rec), ratioMean, driveCv: cv(drive),
    lengthMean: mean(len), lengthCmMean: mean(usable.map(s => s.lengthCm ?? NaN)), lengthCv: cv(len),
    catchShin: series.ankleOk ? A(s => s.catch.shin) : { mean: NaN, sd: NaN, n: 0 },
    catchTrunk: A(s => s.catch.trunk), catchKnee: A(s => s.catch.knee), catchHip: A(s => s.catch.hip),
    finishTrunk: A(s => s.finish.trunk), finishKnee: A(s => s.finish.knee), finishElbow: A(s => s.finish.elbow), handleHeight: A(s => s.finish.handleHeight),
    drift,
  };
}

/** 手動刪除（或復原）一槳：回傳重算後的新結果。 */
export function toggleStroke(frames, opts, index) {
  const ex = new Set(opts.excluded || []);
  if (ex.has(index)) ex.delete(index); else ex.add(index);
  return { opts: { ...opts, excluded: [...ex].sort((a, b) => a - b) }, res: analyzeRowing(frames, { ...opts, excluded: [...ex] }) };
}

const f1 = (v, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : '');
const ANGLE_COLS = ['入水小腿角', '入水軀幹角', '入水膝角', '入水髖角', '結束軀幹角', '結束膝角', '結束肘角'];
const SEQ_COLS = ['腿_t10', '腿_t90', '背_t10', '背_t90', '手_t10', '手_t90', '背在腿50', '手在腿50', '座椅領先', '手過膝時膝角'];
/** CSV 的欄位：角度一律標「_參考值」（沒有和人工量測比對過）；「只給數字」的分級沒有順序欄位。 */
export function csvFields(tier = RELEASE_TIER) {
  return ['槳', '入水點_秒', '結束點_秒', '下一個入水點_秒', '拉槳_秒', '回槳_秒', '拉回比_1比', '槳頻_次每分', '行程_腿長倍數', '行程_公分',
    ...ANGLE_COLS.map(c => c + '_參考值'), '把手高度', ...(tier === 'full' ? SEQ_COLS : []), '信心', '排除', '已手動修改'];
}
export const CSV_FIELDS = csvFields(RELEASE_TIER);
/** 每槳一列的 CSV（Excel 打得開的 UTF-8 加 BOM）。 */
export function strokesCsv(res) {
  const ang = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k + '_參考值', v]));
  const rows = res.strokes.map(s => ({
    '槳': s.index, '入水點_秒': f1(s.tCatch, 3), '結束點_秒': f1(s.tFinish, 3), '下一個入水點_秒': f1(s.tNextCatch, 3),
    '拉槳_秒': f1(s.driveSec, 3), '回槳_秒': f1(s.recoverySec, 3), '拉回比_1比': f1(s.ratio), '槳頻_次每分': f1(s.spm, 1),
    '行程_腿長倍數': f1(s.length), '行程_公分': f1(s.lengthCm ?? NaN, 0),
    ...ang({ '入水小腿角': f1(s.catch.shin, 1), '入水軀幹角': f1(s.catch.trunk, 1), '入水膝角': f1(s.catch.knee, 1), '入水髖角': f1(s.catch.hip, 1),
      '結束軀幹角': f1(s.finish.trunk, 1), '結束膝角': f1(s.finish.knee, 1), '結束肘角': f1(s.finish.elbow, 1) }),
    '把手高度': f1(s.finish.handleHeight),
    '腿_t10': f1(s.seq?.legs?.[0]), '腿_t90': f1(s.seq?.legs?.[1]), '背_t10': f1(s.seq?.back?.[0]), '背_t90': f1(s.seq?.back?.[1]), '手_t10': f1(s.seq?.arms?.[0]), '手_t90': f1(s.seq?.arms?.[1]),
    '背在腿50': f1(s.seq?.backAtLegs50 ?? NaN), '手在腿50': f1(s.seq?.armsAtLegs50 ?? NaN), '座椅領先': f1(s.seq?.seatLead ?? NaN), '手過膝時膝角': f1(s.rec?.kneeAtHandsPass ?? NaN, 1),
    '信心': { high: '高', medium: '中', low: '低' }[s.conf], '排除': s.excluded ? '是' : '', '已手動修改': s.edited ? '是' : '',
  }));
  return toCsv(csvFields(res.tier), rows);
}

const fx = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
/** 可以複製的摘要文字。 */
export function summaryText(res, o = {}) {
  if (!res.ok) return `划船機分析：${res.refused?.text || '沒有結果'}`;
  const s = res.summary;
  const lines = [
    `划船機分析${o.demo ? '（模擬資料）' : ''}${res.edited ? '（已手動修改）' : ''}`,
    `槳數 ${s.count}｜平均槳頻 ${fx(s.spmMean)} 次／分｜拉回比 1 : ${fx(s.ratioMean, 2)}`,
    `平均行程 ${Number.isFinite(s.lengthCmMean) ? fx(s.lengthCmMean, 0) + ' 公分（估計值）' : fx(s.lengthMean, 2) + ' 倍腿長'}${Number.isFinite(s.lengthCv) ? `｜行程變異 ${fx(s.lengthCv)}%` : ''}`,
  ];
  if (res.quality.anglesAllowed) lines.push(`入水：小腿 ${fx(s.catchShin.mean)}°、軀幹 ${fx(s.catchTrunk.mean)}°｜結束：軀幹 ${fx(s.finishTrunk.mean)}°（參考值）`);
  lines.push(`信心：${{ high: '高', medium: '中', low: '低' }[res.quality.conf]}；有效幀率 ${fx(res.quality.fps, 0)} fps`);
  return lines.join('\n');
}

/** 存到紀錄用的精簡內容（只存摘要、設定、信心）。 */
export function historyRecord(res, settings = {}) {
  const s = res.summary;
  const pick = (o) => (o && Number.isFinite(o.mean) ? { mean: Number(o.mean.toFixed(1)), sd: Number.isFinite(o.sd) ? Number(o.sd.toFixed(1)) : null } : null);
  return {
    summary: { count: s.count, spmMean: f1(s.spmMean, 1), ratioMean: f1(s.ratioMean), lengthMean: f1(s.lengthMean), lengthCmMean: Number.isFinite(s.lengthCmMean) ? Math.round(s.lengthCmMean) : null, spmCv: f1(s.spmCv, 1), lengthCv: f1(s.lengthCv, 1), catchShin: pick(s.catchShin), catchTrunk: pick(s.catchTrunk), finishTrunk: pick(s.finishTrunk) },
    conf: res.quality.conf, edited: !!res.edited, settings,
  };
}
export { median };
