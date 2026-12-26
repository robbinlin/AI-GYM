// 高爾夫結果頁新呈現的純計算部分（docs/SPORTS_SCIENCE_SPEC.md A.7）：數字總表、一行中性摘要、自動定格的標註、示意球桿、
// 紀錄（歷史）的格式與檢查、兩次對照的數字表。不碰 DOM，Node 可測（tests/unit/golf-view.test.mjs）。
//
// 高爾夫是「只給數字」（diagnose.js 的 JUDGE_MODE = 'number'）：這裡產生的文字一律只陳述數字，不帶好壞、建議或總評；
// 對照的結論只有四種中性用語（數字變大／數字變小／差不多／無法判定）。參考骨架與總評在 correct.js，閘門關閉（gates.js）。
import { METRICS, METRIC, NOISE_SD } from './metrics.js';
import { CONF_NAME, KIND_NAME, reasonText } from '../swing/confidence.js';
import { est, propagate, gateOf, fmtNum } from '../shared/estimate.js';
import { verdict, metricChanged, NEUTRAL_NAME } from '../shared/compare.js';
import { GOLF_GATES } from './gates.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const minus = (s) => String(s).replace(/-/g, '−');
const median = (a) => { const b = a.filter(fin).sort((x, y) => x - y); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
export const VIEW_NAME = { front: '正面', side: '後方沿目標線' };
export const UNVERIFIED_NOTE = '這一項還沒有用實拍影片檢查過';

/** 指標數值的文字（含單位）；同 js/app/swing-result.js 的 fmtMetric。 */
export function fmtValue(m, v) {
  if (v == null || !fin(v)) return '—';
  const d = m.digits ?? 1;
  if (m.fmt === 'ratio') return `${v.toFixed(d)} : 1`;
  const t = v.toFixed(d), num = /^-0(\.0+)?$/.test(t) ? t.slice(1) : minus(t);   // −0.4° 不寫成「−0°」
  return m.unit === '°' ? `${num}°` : `${num} ${m.unit}`;
}

// ---------- 數字總表 ----------
/** 總表的列（依序；只列這個視角有的）：轉肩、轉髖（正面是投影轉角；後方是 3D 參考）、頭部位移、上桿時間、下桿時間、節奏。 */
export const TABLE_KEYS = ['shTurn', 'hipTurn', 'shTurn3D', 'hipTurn3D', 'headSwayTop', 'headSwayImp', 'headFwd', 'headUp', 'headDown', 'tBack', 'tDown', 'tempo'];
export const HEIGHT_SD_CM = 1;   // 身高輸入的不確定度（公分）

/**
 * 頭部（或其他「倍身高」的位移）的約略公分數：值 × 身高 × k。± 由誤差傳遞：值的雜訊下限（NOISE_SD）、身高 ±1 cm、
 * 身高像素兩種算法的差（res.scale.diff 的一半，k＝1 ± diff／2）。沒填身高 →「填身高後顯示」；誤差超過 30 % →「這支影片估不準」。
 */
export function dispCmEst(key, v, res, heightM, level = gateOf(GOLF_GATES, 'headCm')) {
  const m = METRIC[key];
  const kSd = fin(res?.scale?.diff) ? res.scale.diff / 2 : 0;
  const inputs = {
    v: { label: m?.name || key, value: fin(v) ? v : NaN, sd: NOISE_SD[key] ?? 0, unit: '倍身高', digits: 3 },
    H: { label: '身高', value: fin(heightM) ? heightM * 100 : null, sd: HEIGHT_SD_CM, unit: 'cm', digits: 0 },
    k: { label: '身高像素兩種算法的差', value: 1, sd: kSd, digits: 2 },
  };
  if (!fin(heightM)) return est(null, null, { level, inputs, missing: ['身高'] });
  if (!fin(v)) return est(null, null, { level, inputs: {}, missing: [], noValueReason: '量不到' });
  const p = propagate(({ v: a, H, k }) => a * H * k, inputs);
  return est(p.value, p.err, { level, inputs, formula: '倍身高 × 身高', note: '畫面上的位移除以身高像素再乘回你的身高，是約略值；鏡頭的遠近與角度會影響它' });
}

/** 數字總表（這一次揮桿）。回傳 [{ key, name, text, ok, kind, conf, unverified, cm }]。 */
export function golfTableRows(rep, res, { heightM } = {}) {
  const rows = [];
  for (const key of TABLE_KEYS) {
    if (!res.metricKeys.includes(key)) continue;
    const m = METRIC[key], q = rep.mq[key];
    if (!q) continue;
    const ok = q.value != null;
    const text = ok ? fmtValue(m, q.value) : q.display || `量不到：${reasonText(q)}`;
    rows.push({ key, name: m.name, text, ok, kind: KIND_NAME[m.kind] || m.kind, conf: ok || q.display ? CONF_NAME[q.conf] : '—', unverified: !!m.unverified,
      cm: m.unit === '倍身高' ? dispCmEst(key, ok ? q.value : null, res, heightM) : null });
  }
  return rows;
}

/** 頭部上下移動（準備到擊球）：往上、往下取比較大的那個。回傳 { key, v } 或 null。 */
export function headVertical(rep) {
  const up = rep.mq.headUp?.value, dn = rep.mq.headDown?.value;
  if (!fin(up) && !fin(dn)) return null;
  return fin(dn) && (!fin(up) || dn >= up) ? { key: 'headDown', v: dn } : { key: 'headUp', v: up };
}

/** 一行中性摘要：「這一桿：轉肩 88°、節奏 2.9 : 1、頭部上下移動約 3 cm」。只放量得到的；不含評價字眼。 */
export function golfOneLine(rep, res, { heightM } = {}) {
  const parts = [];
  const turn = res.metricKeys.includes('shTurn') ? 'shTurn' : res.metricKeys.includes('shTurn3D') ? 'shTurn3D' : null;
  if (turn && fin(rep.mq[turn]?.value)) parts.push(`${turn === 'shTurn3D' ? '轉肩（3D 參考）' : '轉肩'} ${fmtValue(METRIC[turn], rep.mq[turn].value)}`);
  if (fin(rep.mq.tempo?.value)) parts.push(`節奏 ${fmtValue(METRIC.tempo, rep.mq.tempo.value)}`);
  const hv = headVertical(rep);
  if (hv) {
    const e = dispCmEst(hv.key, hv.v, res, heightM);
    parts.push(e.show ? `頭部上下移動約 ${Math.round(Math.abs(e.value))} cm` : `頭部上下移動 ${fmtValue(METRIC[hv.key], hv.v)}`);
  }
  return parts.length ? `這一桿：${parts.join('、')}` : '這一桿：量得到的數字見下面的總表。';
}

// ---------- 自動定格 ----------
export const FREEZE_KEYS = { TOP: ['shTurn', 'hipTurn', 'shTurn3D', 'hipTurn3D', 'headSwayTop'], IMP: ['spineImp', 'headSwayImp', 'headFwd', 'headV'] };
const ANCHOR = { sh: [11, 12], hip: [23, 24], head: [0] };
const anchorOf = (key) => (key.startsWith('hip') ? ANCHOR.hip : key.startsWith('head') ? ANCHOR.head : ANCHOR.sh);
/**
 * 兩個定格（上桿頂點、估計擊球）：每格標出該事件適用的數字。信心低的不標；還沒用實拍檢查過的帶註記。
 * anchor 是畫面座標（影格像素）。回傳 [{ t, name, event, labels: [{ key, title, value, note, anchor }] }]。
 */
export function golfFreezeStops(rep, res, { heightM } = {}) {
  const seg = res.segments[rep.seg], S = seg.S, img = S.imgScreen || S.img;
  const out = [];
  for (const [event, name] of [['TOP', '上桿頂點'], ['IMP', '估計擊球']]) {
    const ev = rep.events[event];
    if (!ev) continue;
    const fi = Math.max(0, Math.min(S.n - 1, Math.round(ev.fi ?? (ev.t - S.t0) * S.fps)));
    const labels = [];
    for (const k0 of FREEZE_KEYS[event]) {
      const hv = k0 === 'headV' ? headVertical(rep) : null;
      const key = hv ? hv.key : k0;
      if (!res.metricKeys.includes(key)) continue;
      const m = METRIC[key], q = rep.mq[key];
      if (!q || q.value == null || q.conf === 'low') continue;
      let value = fmtValue(m, q.value);
      if (m.unit === '倍身高') { const e = dispCmEst(key, q.value, res, heightM); if (e.show) value += `（約 ${fmtNum(e.value, 0)} ± ${fmtNum(e.err, 0)} cm，估計）`; }
      if (m.kind === 'ref') value += '（參考）';
      const js = anchorOf(key), p = img[fi];
      const anchor = p ? [js.reduce((s, j) => s + p[j][0], 0) / js.length, js.reduce((s, j) => s + p[j][1], 0) / js.length] : null;
      labels.push({ key, title: hv ? '頭部上下移動（準備到擊球）' : m.name, value, note: m.unverified ? UNVERIFIED_NOTE : null, anchor });
    }
    if (!labels.length) labels.push({ key: null, title: name, value: null, note: '這一格沒有信心夠的數字（信心低的不標）', anchor: null });
    out.push({ t: ev.t, name, event, labels });
  }
  return out;
}

// ---------- 示意球桿 ----------
export const CLUB_LEN = 1.0;   // 公尺（示意；不是偵測到的，也不拿來算任何數字）
/** 示意球桿：從雙手中點沿兩隻前臂（手肘 → 手腕）的平均方向畫固定長度的線段。pose：33 點（公尺）。量不到 → null。 */
export function clubSegment(pose, len = CLUB_LEN) {
  if (!pose) return null;
  const u = (a, b) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d); return l > 1e-6 ? d.map(x => x / l) : null; };
  const a = u(pose[13], pose[15]), b = u(pose[14], pose[16]);
  if (!a || !b) return null;
  const d = [a[0] + b[0], a[1] + b[1], a[2] + b[2]], l = Math.hypot(...d);
  if (!(l > 1e-6)) return null;
  const hm = [(pose[15][0] + pose[16][0]) / 2, (pose[15][1] + pose[16][1]) / 2, (pose[15][2] + pose[16][2]) / 2];
  return [hm, hm.map((x, k) => x + d[k] / l * len)];
}
export const CLUB_LEGEND = '示意球桿：依雙手方向畫的，不是偵測到的';

// ---------- 紀錄（歷史）----------
export const RECORD_V = 1;
export const CLIP_JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
export const CLIP_MAX_FRAMES = 160, CLIP_FPS = 60;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
/**
 * 一次揮桿的骨架片段（只存畫面座標的 17 個點，佔畫面寬高的萬分比，整數）：準備前 0.3 秒到擊球後 0.8 秒，最多每秒 60 格。
 * 回傳 { fps, width, height, frames: [[x, y, …]], anchors: { AD, TOP, IMP } }（anchors 是片段裡的格數）。
 */
export function golfClip(res, repIndex = 0, { width, height } = {}) {
  const r = res.reps[repIndex];
  if (!r || !r.events.IMP) return null;
  const S = res.segments[r.seg].S, img = S.imgScreen || S.img, W = width || 1, H = height || 1;
  const t0 = (r.events.AD?.t ?? r.events.TOP?.t ?? r.events.IMP.t - 1.2) - 0.3, t1 = r.events.IMP.t + 0.8;
  const step = Math.max(1, Math.round(S.fps / CLIP_FPS)), fps = S.fps / step;
  const a = Math.max(0, Math.round((t0 - S.t0) * S.fps)), b = Math.min(S.n - 1, Math.round((t1 - S.t0) * S.fps));
  const frames = [];
  for (let i = a; i <= b && frames.length < CLIP_MAX_FRAMES; i += step) {
    const p = img[i], row = [];
    for (const j of CLIP_JOINTS) row.push(Math.round(p[j][0] / W * 10000), Math.round(p[j][1] / H * 10000));
    frames.push(row);
  }
  const at = (ev) => (ev ? Math.max(0, Math.min(frames.length - 1, Math.round(((ev.t - S.t0) * S.fps - a) / step))) : null);
  return { fps: r4(fps), width: W, height: H, frames, anchors: { AD: at(r.events.AD), TOP: at(r.events.TOP), IMP: at(r.events.IMP) } };
}
/** 片段 → compare-view 的一格：{ label, width, height, frames: [{ t, lm: 33×[x, y] }], anchors }。沒存的關節是 [0, 0]（不畫）。 */
export function clipPane(clip, label) {
  const frames = clip.frames.map((row, k) => {
    const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0]);
    CLIP_JOINTS.forEach((j, q) => { lm[j] = [row[2 * q] / 10000 * clip.width, row[2 * q + 1] / 10000 * clip.height, 0, 1]; });
    return { t: k / clip.fps, lm };
  });
  const anchors = Object.fromEntries(Object.entries(clip.anchors).filter(([, v]) => Number.isInteger(v)));
  return { label, width: clip.width, height: clip.height, frames, anchors };
}
/** 存進紀錄庫的一筆（只有數字與骨架片段；不存影片、不存身高）。 */
export function golfRecord(res, { demo = false, clipRep = 0, width, height } = {}) {
  return {
    v: RECORD_V, algo: res.algo, view: res.view.declared, viewOk: res.view.ok, fps: Math.round(res.quality.fps), hand: res.hand, demo: !!demo, n: res.reps.length,
    reps: res.reps.map(r => ({ t: r4(r.t), m: Object.fromEntries(res.metricKeys.map(k => [k, r.mq[k] && fin(r.mq[k].value) ? [r4(r.mq[k].value), r.mq[k].conf] : null])) })),
    clip: golfClip(res, clipRep, { width, height }),
  };
}
/** 索引裡的摘要。 */
export function summarizeRecord(r) {
  const med = (k) => median((r.reps || []).map(x => x.m?.[k]?.[0]));
  return { view: r.view, n: r.n, demo: !!r.demo, fps: r.fps, shTurn: med(r.view === 'side' ? 'shTurn3D' : 'shTurn'), tempo: med('tempo') };
}
const CONF_OK = new Set(['high', 'mid', 'low']);
/** 讀回來的紀錄當成不可信：格式不對就不收。回傳 { ok, record?, errors? }。 */
export function validateRecord(r) {
  const errs = [];
  if (!r || typeof r !== 'object') return { ok: false, errors: ['不是物件'] };
  if (!['front', 'side'].includes(r.view)) errs.push('view');
  if (typeof r.algo !== 'string' || r.algo.length > 20) errs.push('algo');
  if (!Array.isArray(r.reps) || r.reps.length > 50) errs.push('reps');
  else for (const x of r.reps) {
    if (!x || typeof x.m !== 'object' || x.m == null) { errs.push('rep'); break; }
    for (const [k, v] of Object.entries(x.m)) { if (!METRIC[k]) { errs.push(`metric ${k}`); break; } if (v != null && !(Array.isArray(v) && fin(v[0]) && CONF_OK.has(v[1]))) { errs.push(`value ${k}`); break; } }
  }
  const c = r.clip;
  if (c != null) {
    if (!(c.width > 0) || !(c.height > 0) || !(c.fps > 0) || !Array.isArray(c.frames) || c.frames.length > CLIP_MAX_FRAMES || !c.anchors) errs.push('clip');
    else if (c.frames.some(f => !Array.isArray(f) || f.length !== CLIP_JOINTS.length * 2 || f.some(x => !Number.isInteger(x) || Math.abs(x) > 40000))) errs.push('clip frames');
    else for (const v of Object.values(c.anchors)) if (v != null && !(Number.isInteger(v) && v >= 0 && v < c.frames.length)) { errs.push('clip anchors'); break; }
  }
  return errs.length ? { ok: false, errors: errs } : { ok: true, record: r };
}

// ---------- 兩次對照 ----------
/** 指標定義的版本（gf-1：目前這一版）。定義改了要換 ALGO 並在這裡加一行；不認得的版本一律當成改過（無法判定）。 */
export const ALGO_DEFS = { 'gf-1': Object.fromEntries(METRICS.map(m => [m.key, 1])) };
export const COMPARE_ANCHORS = [{ key: 'AD', name: '準備' }, { key: 'TOP', name: '上桿頂點' }, { key: 'IMP', name: '估計擊球' }];
/**
 * 之前（a）和這次（b）兩筆紀錄的數字表。結論只有四種中性用語：數字變大、數字變小、差不多、無法判定（不說進步或退步：沒有好壞門檻）。
 * 只用信心「中」以上的那幾次；雜訊門檻是該指標的雜訊下限（NOISE_SD）。拍攝角度不同 → 不對照。
 * 回傳 { ok, why?, rows: [{ key, name, a, b, code, verdict, note, nA, nB }] }。
 */
export function golfCompare(a, b) {
  if (!a || !b) return { ok: false, why: '少了一筆紀錄。', rows: [] };
  if (a.view !== b.view) return { ok: false, why: `兩次的拍攝角度不同（${VIEW_NAME[a.view] || a.view}／${VIEW_NAME[b.view] || b.view}），數字不能直接比。`, rows: [] };
  const camOff = a.viewOk === false || b.viewOk === false;
  const rows = [];
  for (const m of METRICS) {
    if (!m.views.includes(a.view)) continue;
    const vals = (rec) => (rec.reps || []).map(r => r.m?.[m.key]).filter(x => x && x[1] !== 'low').map(x => x[0]);
    const A = vals(a), B = vals(b);
    if (!A.length && !B.length) continue;
    let v;
    if (camOff) v = { code: 'unknown', why: '其中一段看起來不是從設定的角度拍的，不下結論。' };
    else if (metricChanged(a.algo, b.algo, m.key, ALGO_DEFS)) v = { code: 'unknown', why: '兩次用的算法版本不同，這一項不能直接比。' };
    else v = verdict(A, B, { mode: 'neutral', noiseFloor: NOISE_SD[m.key] ?? 0, sigma0: NOISE_SD[m.key] ?? 0, fmt: (x) => fmtNum(x, m.digits ?? 1) });
    if (v.why) v = { ...v, why: v.why.replace(/拍/g, '次') };   // 共用模組的用語是網球的「拍」
    rows.push({ key: m.key, name: m.name, a: A.length ? fmtValue(m, median(A)) : '—', b: B.length ? fmtValue(m, median(B)) : '—', code: v.code, verdict: NEUTRAL_NAME[v.code] || NEUTRAL_NAME.unknown, note: v.why, nA: A.length, nB: B.length });
  }
  return { ok: true, rows };
}
