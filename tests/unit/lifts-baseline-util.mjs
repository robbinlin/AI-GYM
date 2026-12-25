// L0 重構的等價檢查用：把 computeResults 的輸出整理成可比較的 JSON（大陣列只留雜湊），以及固定的合成輸入。
// 不是測試檔（檔名不是 .test.mjs），由 lifts-registry.test.mjs 匯入。
import crypto from 'node:crypto';
import { makeDemoRaw } from '../../js/core/demo.js';
import { computeResults, repsToCsv, summaryText } from '../../js/core/session.js';
import { makeTrajectory } from '../synth.mjs';

const REPS = [
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 },
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 },
  { depth: 0.54, down: 1.4, pause: 0.15, up: 1.00 },
  { depth: 0.53, down: 1.4, pause: 0.20, up: 1.25 },
  { depth: 0.52, down: 1.5, pause: 0.25, up: 1.60 },
];

/** 只有槓片軌跡（沒有姿勢）的合成原始資料：tests/synth.mjs 的深蹲軌跡，加可重現的 0.5 px 雜訊。 */
export function synthBarRaw(exercise = 'squat', fps = 30) {
  const traj = makeTrajectory({ reps: REPS, driftX: 0.02 });
  const rPx = 75, pxPerM = 2 * rPx / 0.45, cx0 = 528, cy0 = 162;
  let seed = 99;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  const samples = [], frames = [];
  const n = Math.floor(traj.total * fps);
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    samples.push({ t, x: cx0 + traj.posX(t) * pxPerM + rnd(), y: cy0 - traj.pos(t) * pxPerM + rnd(), conf: 0.95, found: true, mode: 'rim' });
    frames.push({ t, lm: null, world: null });
  }
  return { source: 'video', width: 960, height: 540, fps, frames, bar: { r: rPx, scaleR: rPx, samples }, settings: { exercise, plateM: 0.45, loadKg: 100, heightM: 1.75 } };
}

const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const arr = (a) => (a ? Array.from(a) : null);

/** computeResults 的輸出 → 可比較的物件。kin、series、barPx 只留雜湊（深度相等的代理）。 */
export function digest(res) {
  if (!res.ok) return { ok: false, error: res.error, problems: res.problems };
  const kin = res.kin ? { t: arr(res.kin.t), x: arr(res.kin.x), y: arr(res.kin.y), vx: arr(res.kin.vx), vy: arr(res.kin.vy), ay: arr(res.kin.ay), quality: res.kin.quality } : null;
  const series = res.series ? Object.fromEntries(Object.entries(res.series).map(([k, v]) => [k, Array.isArray(v) || ArrayBuffer.isView(v) ? arr(v) : v])) : null;
  const out = {
    ok: true, exercise: res.exercise, hasBar: res.hasBar, hasPose: res.hasPose, scaleSource: res.scaleSource, mPerPx: res.mPerPx, view: res.view,
    reps: res.reps, summary: res.summary, poseReps: res.poseReps, diag: res.diag, repScores: res.repScores, setScore: res.setScore,
    quality: res.quality, problems: res.problems,
    kinHash: hash(kin), seriesHash: hash(series), barPxHash: hash(res.barPx ? { t: arr(res.barPx.t), x: arr(res.barPx.x), y: arr(res.barPx.y) } : null),
  };
  return JSON.parse(JSON.stringify(out));
}

/** 重構前後要逐位相同的案例。 */
export function baselineCases() {
  const demo = () => makeDemoRaw();
  const noBar = () => { const r = makeDemoRaw(); r.bar = null; return r; };
  const withEx = (raw, ex) => { raw.settings = { ...raw.settings, exercise: ex }; return raw; };
  return {
    demo_squat: demo(),
    demo_squat_posebar_none: noBar(),
    demo_other: withEx(demo(), 'other'),
    synth_squat_30: synthBarRaw('squat', 30),
    synth_squat_60: synthBarRaw('squat', 60),
    synth_other_30: synthBarRaw('other', 30),
  };
}

export function computeBaseline() {
  const out = {};
  for (const [name, raw] of Object.entries(baselineCases())) {
    const res = computeResults(raw);
    out[name] = { res: digest(res), csv: res.ok ? repsToCsv(res, { loadKg: raw.settings.loadKg }) : null, summary: res.ok ? summaryText(res, { loadKg: raw.settings.loadKg }) : null };
  }
  return out;
}
