// 重量訓練的個人歷史（docs/SPORTS_SCIENCE_SPEC.md A.1「個人歷史」「兩次訓練並排對照」）。只存數字與骨架座標，不存影片。
//
// 存法：
//   1. 既有的負荷–速度紀錄（js/app/store.js 的 motionlab.history.v1）照舊寫、照舊讀：負荷–速度曲線讀的還是它，舊紀錄一筆都不搬、不改。
//   2. 新的一組另外用平台共用的 createStore（前綴 motionlab.lift.sets.）存「同一個 id」的完整摘要：每一下的數字、功率、估計 1RM，
//      以及最快那一下的骨架片段（給兩次對照用；只留最近 CLIP_KEEP 組，舊的只留數字）。
//   列表＝舊紀錄（同一個列表），有完整摘要的就補上。所以舊紀錄照樣出現在時間線與負荷–速度曲線上，只是沒有片段可以對照。
// 不碰 DOM；storage 由呼叫端給（測試用 memoryStorage）。
import { createStore, newRecordId } from './shared/progress-store.js';
import { loadHistory, addHistory, removeHistory } from './store.js';

export const SETS_PREFIX = 'motionlab.lift.sets.';
export const SET_VERSION = 1;
export const CLIP_KEEP = 20;
/** 片段裡存的關節點（兩側的肩、肘、腕、髖、膝、踝、腳跟、腳尖）：兩次對照畫骨架只用到這些。 */
export const CLIP_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const EXS = ['squat', 'bench', 'deadlift', 'other'];
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** 一筆完整摘要的檢查（讀回來的資料當成不可信）。 */
export function validateSet(r) {
  const errors = [];
  if (!EXS.includes(r.exercise)) errors.push('動作不對');
  if (!(fin(r.loadKg) && r.loadKg > 0)) errors.push('重量不對');
  if (!fin(r.bestMv)) errors.push('速度不對');
  if (!Array.isArray(r.repVals) || r.repVals.length > 60) errors.push('每一下的數字不對');
  if (r.clip != null && !validClip(r.clip)) errors.push('片段不對');
  return errors.length ? { ok: false, errors } : { ok: true, record: r };
}
export const summarizeSet = (r) => ({ exercise: r.exercise, loadKg: r.loadKg, bestMv: r.bestMv, hasClip: !!r.clip });

function validClip(c) {
  if (!c || typeof c !== 'object' || !(c.width > 0) || !(c.height > 0) || !Array.isArray(c.frames) || c.frames.length < 2 || c.frames.length > 900) return false;
  for (const f of c.frames) if (!Array.isArray(f) || !fin(f[0]) || (f.length !== 1 && f.length !== 1 + CLIP_JOINTS.length * 2)) return false;
  const n = c.frames.length, a = c.anchors || {};
  return ['bottom', 'lock'].every(k => Number.isInteger(a[k]) && a[k] >= 0 && a[k] < n) && (a.sticking == null || (Number.isInteger(a.sticking) && a.sticking >= 0 && a.sticking < n));
}

const nearest = (frames, t) => { let best = 0; for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - t) < Math.abs(frames[best].t - t)) best = i; return best; };

/**
 * 一下的骨架片段：從這一下開始下降（沒有離心就是向心起點前 0.3 秒）到站直後 0.2 秒。
 * 每一格 [t（毫秒，從片段開頭算）, x₁, y₁, …]（畫面像素取整數）；沒抓到人的格只有 [t]。錨點：最低點、卡點（有才有）、鎖定。
 */
export function makeRepClip(raw, res, rep) {
  if (!raw?.frames?.length || !rep) return null;
  const t0 = (rep.ecc ? rep.ecc.tStart : rep.tStart - 0.3), t1 = rep.tEnd + 0.2;
  const fr = raw.frames.filter(f => f.t >= t0 - 1e-9 && f.t <= t1 + 1e-9);
  if (fr.length < 2 || !fr.some(f => f.lm)) return null;
  const tz = fr[0].t;
  const frames = fr.map(f => (f.lm ? [Math.round((f.t - tz) * 1000), ...CLIP_JOINTS.flatMap(j => [Math.round(f.lm[j][0]), Math.round(f.lm[j][1])])] : [Math.round((f.t - tz) * 1000)]));
  const anchors = { bottom: nearest(fr, rep.tStart), lock: nearest(fr, rep.tEnd) };
  if (rep.sticking && fin(rep.sticking.t)) anchors.sticking = nearest(fr, rep.sticking.t);
  return { width: raw.width, height: raw.height, rep: rep.index, frames, anchors };
}

/** 片段 → compare-view 吃的影格 [{ t, lm: 33×[x, y, 0, 1] | null }]（沒存的關節點複製肩膀的位置，畫骨架用不到）。 */
export function clipFrames(clip) {
  return clip.frames.map(f => {
    if (f.length === 1) return { t: f[0] / 1000, lm: null };
    const lm = Array.from({ length: 33 }, () => [f[1], f[2], 0, 1]);
    CLIP_JOINTS.forEach((j, k) => { lm[j] = [f[1 + 2 * k], f[2 + 2 * k], 0, 1]; });
    return { t: f[0] / 1000, lm };
  });
}

/** 存進完整摘要的每一下數字（兩次對照的數字表用）。 */
export function repValues(res) {
  return res.reps.map((r, i) => {
    const p = res.poseReps?.[i];
    return { mv: r.mv, pv: r.pv, rom: r.rom, dur: r.duration, ecc: r.ecc?.duration ?? null, xRange: res.hasBar ? r.xRange : null, thigh: p?.thighAtBottom ?? null, trunk: p?.trunkAtBottom ?? null };
  });
}

export function createLiftHistory({ storage, now } = {}) {
  const store = createStore({ prefix: SETS_PREFIX, storage, now, version: SET_VERSION, limits: { records: 200, bytes: 1_500_000 }, validate: validateSet, summarize: summarizeSet });
  const rich = () => new Map(store.list().map(s => [s.id, s]));
  return {
    store,
    /** 同一個列表：舊的負荷–速度紀錄，依時間排；有完整摘要的帶 rich（摘要）。exercise 給了就只留那個動作。 */
    list(exercise) {
      const m = rich();
      return loadHistory().filter(e => !exercise || e.exercise === exercise).map(e => ({ ...e, rich: m.get(e.id) || null })).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
    },
    /** 存一組：舊格式照寫（負荷–速度曲線用），完整摘要另存。回傳 { id, rich: { ok, reason? } }。 */
    save(entry) {
      const id = newRecordId(now ? now() : Date.now());
      const ts = now ? now() : Date.now();
      addHistory({ id, ts, exercise: entry.exercise, loadKg: entry.loadKg, bestMv: entry.bestMv, reps: entry.reps, lossPct: entry.lossPct });
      const rec = { id, at: new Date(ts).toISOString(), exercise: entry.exercise, loadKg: entry.loadKg, bestMv: entry.bestMv, reps: entry.reps, lossPct: entry.lossPct, repVals: entry.repVals || [], sci: entry.sci || null, view: entry.view || null, clip: entry.clip || null };
      let r = store.save(rec);
      if (!r.ok && rec.clip) r = store.save({ ...rec, clip: null });   // 空間不夠：只存數字
      if (r.ok) trimClips();
      return { id, rich: r };
    },
    get(id) { const r = store.get(id); return r.ok ? r.record : null; },
    remove(id) { removeHistory(id); store.remove(id); },
    get persistent() { return store.persistent; },
  };
  /** 只留最近 CLIP_KEEP 組的片段，舊的改成只有數字。 */
  function trimClips() {
    const withClip = store.list().filter(s => s.hasClip);
    for (const s of withClip.slice(CLIP_KEEP)) { const r = store.get(s.id); if (r.ok) store.save({ ...r.record, clip: null }); }
  }
}
