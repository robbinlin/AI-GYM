// 「細看」的結果 → 比賽紀錄的事件（docs/badminton/SCIENCE_SPEC.md A.6）。純計算，不碰 DOM，Node 可測。
// detail（不存進紀錄，只在記憶體）：{ fps, rallies: { [rallyId]: { [code]: { t:[…], lm:[[u,v,vis]×33 | null] } } } }，影像座標（原始像素）。
// 只處理那一刻在近端半場的球員（遠端的姿勢類指標一律不算）。
//
//   buildSci(match, detail, cam, o) → { sci, trackHi, warnings, tooSmall }
//     sci：match.sci 的格式（version 1、fps、bodyPx、jumps、lunges、starts、splits、meta.coverage）；trackHi：match.track.hi
//   applySci(match, built, o) → 新的 match（通過 validateMatch）：同一個回合、同一位球員的事件換成新的（保留其他回合，讓「中止後保留已完成的回合」可以接著跑）
//   setEventOk(match, kind, i, ok)、nudgeEvent(match, kind, i, edge, frames)：事件清單上的確認、否決、前後一格修正（回傳新的 match）
//   MIN_BODY_PX：近端球員身高像素的中位數低於這個就不細看（「球員在畫面裡太小」）
import { poseSeries, seriesNoise, buildTrackHi, metersPerPxVertical, median } from './auto/track-hi.js';
import { toMatchFrame } from './auto/court.js';
import { detectJumps, flightSdEnd } from './sci-jump.js';
import { detectStarts, detectSplits, detectLunges, hitSrcOf } from './sci-footwork.js';
import { nearTeamAt, sideChangesOf } from './rules.js';
import { hitHeight, categoryOf } from './replay.js';
import { validateMatch } from './model.js';

export const MIN_BODY_PX = 140;
export const MAX_DETAIL_FPS = 60;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : v);
const clone = (o) => JSON.parse(JSON.stringify(o));

/** 細看用的幀率：影片原始幀率，上限 60（120 fps 以上取每 2 格）。 */
export function detailFps(videoFps) {
  if (!fin(videoFps) || videoFps <= 0) return 25;
  if (videoFps <= MAX_DETAIL_FPS) return videoFps;
  // 超過 60 fps：每 k 格取一格（k 取最小、讓幀率 ≤ 60），對得上原始的格（120 → 60、100 → 50、240 → 60）
  return videoFps / Math.ceil(videoFps / MAX_DETAIL_FPS);
}
/**
 * 細看的時間估計（秒）：每一格每位近端球員一次姿勢（msPerPose，測試機無顯示卡約 70 ms）。
 * rallies：[{ tStart, tEnd, nNear }]。回傳 { sec, poses }。
 */
export function detailCost(rallies, fps, msPerPose = 70) {
  let poses = 0;
  for (const r of rallies) if (fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart) poses += Math.ceil((r.tEnd - r.tStart) * fps) * (r.nNear || 1);
  return { poses, sec: poses * msPerPose / 1000 };
}
/** 身高像素：腳踝中點到鼻子的影像距離 ÷ 0.85（鼻子約在身高的 93 %、腳踝 4–5 %，換成頭頂到腳底）。 */
export function bodyPxOf(frames) {
  const v = [];
  for (const f of frames) {
    const lm = f.lm; if (!lm) continue;
    const ok = (p) => p && p[2] >= 0.3;
    if (!ok(lm[0]) || !ok(lm[27]) || !ok(lm[28])) continue;
    v.push(Math.abs((lm[27][1] + lm[28][1]) / 2 - lm[0][1]) / 0.85);
  }
  return median(v);
}

/** 這一刻的近端隊伍（track.load.nearTeam ＋ 換邊）。沒有 track.load 時用 o.nearTeam（預設 'Us'）。 */
const nearAt = (match, t, o) => nearTeamAt(sideChangesOf(match), t, match.track?.load?.nearTeam || o.nearTeam || 'Us');

export function buildSci(match, detail, cam, o = {}) {
  const fps = detail?.fps;
  const warnings = [];
  const sci = { version: 1, fps, bodyPx: {}, jumps: [], lunges: [], starts: [], splits: [], meta: { coverage: {}, frames: 0 } };
  const perHi = {};
  const tooSmall = [];
  if (!fin(fps) || !detail.rallies) return { sci, trackHi: null, warnings: ['細看沒有資料'], tooSmall };
  const sigmaK = match.track?.load?.sigmaK?.near;
  const bodyPxAll = {};
  for (const r of match.rallies) {
    const byCode = detail.rallies[r.id];
    if (!byCode) continue;
    const tMid = fin(r.tStart) && fin(r.tEnd) ? (r.tStart + r.tEnd) / 2 : r.shots.find(s => fin(s.t))?.t;
    const near = nearAt(match, tMid ?? 0, o);
    for (const [code, d] of Object.entries(byCode)) {
      const team = code.split('_')[0];
      if (team !== near) { warnings.push(`${r.id} ${code} 在遠端，不細看`); continue; }
      const frames = (d.t || []).map((t, k) => ({ t, lm: d.lm?.[k] || null })).filter(f => fin(f.t)).sort((a, b) => a.t - b.t);
      if (frames.length < 8) continue;
      const bpx = bodyPxOf(frames);
      // 太小的不細看，也不記身高像素（否則之後會被當成「細看過」）
      if (fin(bpx) && bpx < (o.minBodyPx ?? MIN_BODY_PX)) { tooSmall.push({ rally: r.id, code, bodyPx: bpx }); continue; }
      if (fin(bpx)) (bodyPxAll[code] ||= []).push(bpx);
      const series = poseSeries(frames, cam);
      const nz = seriesNoise(series);
      const ok = series.filter(s => s.ok);
      if (ok.length < 8) continue;
      const g0 = ok[Math.floor(ok.length / 2)].mid;
      const mPerPx = metersPerPxVertical(cam, g0.x, g0.y, 0.9);
      const shots = r.shots.filter(s => fin(s.t));
      const own = shots.filter(s => `${s.team}_${s.player}` === code || (s.team === team && !s.player)).map(s => ({ t: s.t, no: s.no, type: s.type }));
      const opp = shots.filter(s => s.team !== team).map(s => ({ t: s.t, no: s.no, src: hitSrcOf(s) }));
      const base = { rally: r.id, player: code };
      // 起跳
      const J = detectJumps(series, cam, { sigmaPx: nz.sigmaPx, sigmaP: nz.sigmaP, sigmaK });
      const flights = [];
      for (const j of J) {
        const hit = own.find(s => s.t >= j.tTo - 0.1 && s.t <= j.tLand + 0.1);
        const overhead = hit && hit.type ? hitHeight(hit.type) >= 2.0 : false;
        sci.jumps.push({ ...base, tTo: r3(j.tTo), tLand: r3(j.tLand), tf: r3(j.tf), sdTf: r3(Math.SQRT2 * (fin(j.sdEnd) ? j.sdEnd : flightSdEnd(fps))), hipRise: r3(j.hipRise), sdHip: r3(j.sdHip), peakFoot: r3(j.peakFoot), hipTo: r3(j.hipTo), hipLand: r3(j.hipLand), bent: !!j.bent, smash: !!(overhead && categoryOf(hit.type) === 'smash'), shotNo: hit ? hit.no : null, fps, src: 'auto', ok: null });
        flights.push([series[j.i].t, series[j.j].t]);
      }
      // 跨步、啟動、墊步
      for (const l of detectLunges(series, cam, own, { sigmaP: nz.sigmaP, sigmaPx: nz.sigmaPx, mPerPx, sigmaK })) sci.lunges.push({ ...base, ...roundAll(l) });
      const win = Math.min(0.2, Math.max(0.12, 4 / fps));
      for (const s of detectStarts(series, cam, opp)) {
        const sd = fin(nz.sigmaP) ? Math.hypot(Math.SQRT2 * nz.sigmaP / Math.sqrt(Math.max(1, win * fps)), fin(s.d05) && fin(sigmaK) ? s.d05 * sigmaK : 0) : null;
        sci.starts.push({ ...base, ...roundAll(s), sdD05: r3(sd) });
      }
      for (const s of detectSplits(series, cam, opp)) sci.splits.push({ ...base, ...roundAll(s) });
      // track.hi：腳點（騰空的那幾格用起跳點與落地點內插）
      const pts = [];
      for (const s of series) {
        if (!s.ok) continue;
        const f = flights.find(([a, b]) => s.t > a && s.t < b);
        let g = s.mid;
        if (f) {
          const a = series.find(q => q.t === f[0]), b = series.find(q => q.t === f[1]);
          if (a?.ok && b?.ok) { const u = (s.t - a.t) / (b.t - a.t); g = { x: a.mid.x + (b.mid.x - a.mid.x) * u, y: a.mid.y + (b.mid.y - a.mid.y) * u }; }
        }
        const conf = Math.min(s.lm[27][2], s.lm[28][2]);
        pts.push({ t: s.t, x: g.x, y: g.y, conf, nearTeam: near });
      }
      (perHi[code] ||= []).push(...pts);
      (sci.meta.coverage[code] ||= []).push(r.id);
      sci.meta.frames += frames.length;
      if (fin(nz.sigmaP)) (sci.meta.sigmaP ||= {})[code] = r3(nz.sigmaP);
    }
  }
  for (const [c, v] of Object.entries(bodyPxAll)) sci.bodyPx[c] = Math.round(median(v));
  const trackHi = Object.keys(perHi).length ? buildTrackHi(perHi, { hz: fps, maxHz: o.maxHz }) : null;
  return { sci, trackHi, warnings, tooSmall };
}
function roundAll(o) { const c = {}; for (const [k, v] of Object.entries(o)) c[k] = typeof v === 'number' ? r3(v) : v; return c; }

/**
 * 把 buildSci 的結果放進紀錄：覆蓋同一個回合、同一位球員的事件與 track.hi（其他回合保留）。回傳通過 validateMatch 的新紀錄。
 * o.maxHz：存不下時把 track.hi 降成每秒這麼多筆（例如 6.25）。
 */
export function applySci(match, built0, o = {}) {
  let built = built0;
  const m = clone(match);
  const old = m.sci && m.sci.version === 1 ? m.sci : null;
  const done = new Set();
  for (const [code, ids] of Object.entries(built.sci.meta?.coverage || {})) for (const id of ids) done.add(`${id}|${code}`);
  const keep = (e) => !done.has(`${e.rally}|${e.player}`);
  // 重新細看同一個回合時，人做過的事不丟：時間重疊的新事件沿用舊的確認／否決；人工修正過邊界（src 'manual'）的沿用舊的時刻
  const carry = (kind, list) => list.map(e => {
    const tOf = (x) => x.tTo ?? x.t;
    const old = (m.sci?.[kind] || []).find(o => o.player === e.player && !keep(o) && Math.abs(tOf(o) - tOf(e)) < 0.15 && (o.ok != null || o.src === 'manual'));
    if (!old) return e;
    const c = { ...e, ok: old.ok };
    if (old.src === 'manual') { for (const k of ['tTo', 'tLand', 'tf', 't', 'nudged', 'hipRise', 'sdHip']) if (k in old) c[k] = old[k]; c.src = 'manual'; }
    return c;
  });
  built = { ...built, sci: { ...built.sci, jumps: carry('jumps', built.sci.jumps), lunges: carry('lunges', built.sci.lunges) } };
  const sci = {
    version: 1, fps: built.sci.fps, bodyPx: { ...(old?.bodyPx || {}), ...built.sci.bodyPx },
    jumps: [...(old?.jumps || []).filter(keep), ...built.sci.jumps], lunges: [...(old?.lunges || []).filter(keep), ...built.sci.lunges],
    starts: [...(old?.starts || []).filter(keep), ...built.sci.starts], splits: [...(old?.splits || []).filter(keep), ...built.sci.splits],
    meta: { ...(old?.meta || {}), coverage: mergeCoverage(old?.meta?.coverage, built.sci.meta.coverage), frames: (old?.meta?.frames || 0) + (built.sci.meta.frames || 0), sigmaP: { ...(old?.meta?.sigmaP || {}), ...(built.sci.meta.sigmaP || {}) } },
  };
  if (old && old.fps !== built.sci.fps) sci.meta.mixedFps = true;
  m.sci = sci;
  if (built.trackHi && m.track) {
    const prev = m.track.hi?.players || {};
    const players = { ...prev };
    for (const [code, arr] of Object.entries(built.trackHi.players)) {
      const t0 = arr[0][0], t1 = arr.at(-1)[0];
      const kept = (prev[code] || []).filter(q => q[0] < t0 || q[0] > t1);
      players[code] = [...kept, ...arr].sort((a, b) => a[0] - b[0]).filter((q, i, a) => i === 0 || q[0] > a[i - 1][0]);
    }
    let hi = { hz: built.trackHi.hz, players };
    if (o.maxHz && hi.hz > o.maxHz) hi = buildTrackHiFrom(hi, o.maxHz);
    m.track.hi = hi;
  }
  const v = validateMatch(m);
  if (!v.ok) throw new Error(v.errors.join('；'));
  return v.match;
}
function mergeCoverage(a = {}, b = {}) {
  const out = { ...a };
  for (const [c, ids] of Object.entries(b)) out[c] = [...new Set([...(out[c] || []), ...ids])];
  return out;
}
/** track.hi 降取樣（每 k 筆取一筆）。 */
export function buildTrackHiFrom(hi, maxHz) {
  const k = Math.max(1, Math.round(hi.hz / maxHz));
  const players = {};
  for (const [c, arr] of Object.entries(hi.players)) players[c] = arr.filter((_, i) => i % k === 0);
  return { hz: +(hi.hz / k).toFixed(3), players };
}

/** 事件清單：確認（true）、否決（false）、復原成未確認（null）。kind：'jumps'|'lunges'。回傳新的 match。 */
export function setEventOk(match, kind, i, ok) {
  const m = clone(match);
  if (!m.sci?.[kind]?.[i]) return match;
  m.sci[kind][i].ok = ok === true ? true : ok === false ? false : null;
  return m;
}
/**
 * 起跳、落地的格前後修正（比照垂直跳的 overrides）：edge 'to'｜'land'，frames ±1。修正後 tf 重算，src 改成 'manual'，ok 設為 true（人看過了）。
 * 跨步：edge 't'。回傳新的 match（tLand 一定在 tTo 之後）。
 */
export function nudgeEvent(match, kind, i, edge, frames) {
  const m = clone(match);
  const e = m.sci?.[kind]?.[i];
  if (!e) return match;
  const dt = 1 / (e.fps || m.sci.fps);
  if (kind === 'jumps') {
    if (edge === 'to') e.tTo = r3(e.tTo + frames * dt); else e.tLand = r3(e.tLand + frames * dt);
    if (!(e.tLand > e.tTo + dt / 2)) return match;
    e.tf = r3(e.tLand - e.tTo);
    // 幾何法（髖部上升）是用自動的邊界算的，姿勢沒有存下來不能重算：修正後拿掉，只留滯空法
    e.hipRise = null; e.sdHip = null; e.nudged = true;
  } else if (fin(e.t)) e.t = r3(e.t + frames * dt);
  e.src = 'manual';
  if (e.ok !== false) e.ok = true;   // 否決的事件修正邊界不會被重新計入

  return m;
}
export { toMatchFrame };
