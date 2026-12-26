// 匹克球自動分析的紀錄、併入標記、3D 重播的資料（docs/SPORTS_SCIENCE_SPEC.md C.2）。純函式，不碰 DOM；不 import 別的運動。
//
// 存在裝置上的紀錄（record）：自動分析的結果（球員位置、回合邊界、校正點），和標記的比賽紀錄分開存
// （標記的紀錄格式由 kit.js 驗證，不認得的欄位會被丟掉；kit.js 這一輪不改）。record.matchId 指向併入的那一場標記紀錄。
//   toRecord(result, meta) → record；fromRecord(record) → result（autoMetrics 與重播要的形狀）；validateRecord(record)
// 併入標記（比照羽球的 mergeAutoIntoMatch）：mergeAutoIntoMatch(match, rallies) 把自動切分的回合邊界併到標記的比賽裡
//   （沒有對應的人工回合時新增一個「沒有得分方」的回合，有對應但缺時間時補上時間；人工填的一律不動）。
// 「到網前」兩種版本並列：kitchenCompare(match, result)：標記的（第一次在第 1 排擊球的拍序）與位置量到的（第一次到非截擊區線前 0.5 m）。
// 3D 重播：buildReplay(result, match) → court-viewer3d 的 replay；sampleAt(replay, t)；arcAt(shot, t)。
//   **球不畫**：球沒有被偵測；只有人工標了落點的拍，才畫一條「示意」弧線（從擊球那一隊的位置到落點格的中心）。
import { addRally, updateRally } from './model.js';
import { deriveMatch } from './derive.js';
import { zoneCenter } from './court.js';
import { PLAYER_CODES, teamOfCode } from './auto-analyze.js';
import { toNetTimes } from './auto-metrics.js';

export const RECORD_VERSION = 1;
export const AUTO_NOTE = '自動切分的回合（建議）：得分方請自己填';
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : null);

/** 分析結果 → 可存的紀錄（樣本壓成陣列：[t, x, y, sig, sx, sy, far, meas]）。meta：{ id, at, video, segment, simulated, calib:{ points, width, height } }。 */
export function toRecord(result, meta = {}) {
  return {
    v: RECORD_VERSION, id: meta.id, at: meta.at || new Date().toISOString(), matchId: meta.matchId ?? null,
    video: meta.video || null, segment: meta.segment || null, simulated: !!meta.simulated,
    fps: result.fps, nearTeam: result.nearTeam, span: result.span,
    calib: meta.calib ? { points: meta.calib.points.map(p => ({ id: p.id, u: r2(p.u), v: r2(p.v) })), width: meta.calib.width, height: meta.calib.height } : null,
    camera: result.camera ? { rmsPx: r2(result.camera.rmsPx), C: (result.camera.C || []).map(r2) } : null,
    players: result.players.map(p => ({ code: p.code, calSig: p.calSig ?? null,
      s: p.samples.map(q => [r2(q.t), r3(q.x), r3(q.y), r3(q.sig), r3(q.sx), r3(q.sy), q.far ? 1 : 0, q.meas ? 1 : 0]) })),
    rallies: result.rallies.map(r => ({ tStart: r2(r.tStart), tEnd: r2(r.tEnd), hits: r.hits ?? null, served: !!r.served, src: r.src || 'auto' })),
    swapRisk: result.swapRisk ? { Us: (result.swapRisk.Us || []).map(r2), Opp: (result.swapRisk.Opp || []).map(r2) } : null,
    merged: meta.merged ?? null,
    warnings: (result.warnings || []).slice(0, 20),
    audio: result.audio ? { used: !!result.audio.used, onsets: result.audio.onsets ?? 0, offset: r2(result.audio.offset), offsetApplied: !!result.audio.offsetApplied } : null,
  };
}
/** 紀錄 → 結果（autoMetrics、buildReplay 用）。 */
export function fromRecord(rec) {
  return {
    ok: true, fps: rec.fps, nearTeam: rec.nearTeam, span: rec.span, rallies: rec.rallies.map(r => ({ ...r })), warnings: rec.warnings || [], audio: rec.audio,
    swapRisk: rec.swapRisk ?? null, merged: rec.merged ?? null,
    camera: rec.camera, calib: rec.calib,
    players: rec.players.map(p => ({ code: p.code, team: teamOfCode(p.code), idx: p.code.endsWith('1') ? 1 : 0, calSig: p.calSig,
      samples: p.s.map(([t, x, y, sig, sx, sy, far, meas]) => ({ t, x, y, sig, sx, sy, far: !!far, meas: !!meas })) })),
  };
}
/** 檢查紀錄的形狀（裝置上的資料可能被改過或是較新的版本）。回傳 { ok, errors, record }。 */
export function validateRecord(rec) {
  const errors = [];
  if (!rec || typeof rec !== 'object') return { ok: false, errors: ['不是自動分析的紀錄'] };
  if (rec.v !== RECORD_VERSION) errors.push(`紀錄版本不認得：${rec.v}`);
  if (!Array.isArray(rec.players) || rec.players.length !== 4 || !rec.players.every(p => PLAYER_CODES.includes(p?.code) && Array.isArray(p.s))) errors.push('球員資料不正確');
  else if (!rec.players.every(p => p.s.every(q => Array.isArray(q) && q.length === 8 && fin(q[0]) && (q[1] === null || (fin(q[1]) && fin(q[2])))))) errors.push('球員位置的樣本不正確');
  if (!Array.isArray(rec.rallies) || !rec.rallies.every(r => fin(r?.tStart) && fin(r?.tEnd) && r.tEnd > r.tStart)) errors.push('回合資料不正確');
  if (!rec.span || !fin(rec.span.t0) || !fin(rec.span.t1)) errors.push('時間範圍不正確');
  if (!['Us', 'Opp'].includes(rec.nearTeam)) errors.push('近端的隊不正確');
  if (rec.merged != null && !(typeof rec.merged === 'object' && typeof rec.merged.matchId === 'string' && Array.isArray(rec.merged.times)
    && rec.merged.times.every(x => x && (x.kind === 'start' || x.kind === 'end') && fin(x.t)))) errors.push('併入的回合邊界資料不正確');
  if (rec.swapRisk != null && !(typeof rec.swapRisk === 'object' && ['Us', 'Opp'].every(t => Array.isArray(rec.swapRisk[t]) && rec.swapRisk[t].every(fin)))) errors.push('身分互換的資料不正確');
  return errors.length ? { ok: false, errors } : { ok: true, errors: [], record: rec };
}

// ---------- 併入標記 ----------
/** 一個標記回合的時間範圍：開始＝tStart（沒有就第一拍），結束＝tEnd（沒有就最後一拍）；都沒有回傳 null。 */
export function rallySpan(r) {
  const ts = (r.shots || []).map(s => s.t).filter(fin);
  const a = fin(r.tStart) ? r.tStart : ts.length ? Math.min(...ts) : null;
  const b = fin(r.tEnd) ? r.tEnd : ts.length ? Math.max(...ts) : null;
  return a != null || b != null ? { a: a ?? b, b: b ?? a } : null;
}
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * 把自動切分的回合邊界併到標記的比賽。rallies：[{ tStart, tEnd }]。
 * - 和某個人工回合重疊（≥ minOverlap 秒，或人工回合只有一個時刻而落在自動回合裡）：只補人工回合缺的 tStart／tEnd，其他不動。
 * - 沒有對應的：依時間插入一個新回合（kind 'point'、沒有得分方、備註 AUTO_NOTE）。
 * 補上的時間不會把人工記的拍切在回合外面（開始最晚到第一拍、結束最早到最後一拍）。
 * 回傳 { match, added, filled, kept, times }（kept：對到人工回合、什麼都沒改的數目；times：由自動切分補上的邊界 [{ kind:'start'|'end', t }]，
 * 存在自動分析的紀錄裡（record.merged），標記分析頁用它分辨哪些回合時間是自動的）。
 */
export function mergeAutoIntoMatch(match, rallies, o = {}) {
  const minOv = o.minOverlap ?? 0.3;
  let m = match, added = 0, filled = 0, kept = 0;
  const times = [];   // 由自動切分補上的邊界（之後在標記分析頁把它們當成估計，±0.5 秒）
  const auto = (rallies || []).filter(r => fin(r.tStart) && fin(r.tEnd)).slice().sort((a, b) => a.tStart - b.tStart);
  for (const ar of auto) {
    const spans = m.rallies.map(rallySpan);
    let hit = -1, best = 0;
    spans.forEach((s, i) => {
      if (!s) return;
      const ov = s.b > s.a ? overlap(s.a, s.b, ar.tStart, ar.tEnd) : (s.a >= ar.tStart && s.a <= ar.tEnd ? minOv : 0);
      if (ov >= minOv && ov > best) { best = ov; hit = i; }
    });
    if (hit >= 0) {
      const r = m.rallies[hit], patch = {};
      // 補上的邊界不能把人工記的拍切在回合外面：開始取「自動的開始」和「第一拍」較早的、結束取較晚的
      const ts = (r.shots || []).map(x => x.t).filter(fin);
      if (!fin(r.tStart)) { patch.tStart = ts.length ? Math.min(ar.tStart, ...ts) : ar.tStart; times.push({ kind: 'start', t: patch.tStart }); }
      if (!fin(r.tEnd)) { patch.tEnd = ts.length ? Math.max(ar.tEnd, ...ts) : ar.tEnd; times.push({ kind: 'end', t: patch.tEnd }); }
      if (Object.keys(patch).length) { m = updateRally(m, hit, patch, o.opts); filled++; } else kept++;
      continue;
    }
    let at = m.rallies.length;
    for (let i = 0; i < m.rallies.length; i++) { const s = spans[i]; if (s && s.a > ar.tStart) { at = i; break; } }
    m = addRally(m, { kind: 'point', tStart: ar.tStart, tEnd: ar.tEnd, note: AUTO_NOTE }, at, o.opts);
    times.push({ kind: 'start', t: ar.tStart }, { kind: 'end', t: ar.tEnd });
    added++;
  }
  return { match: m, added, filled, kept, times };
}

/**
 * 標記紀錄的回合時間，每個邊界帶不確定度：人工標的 0；併入時由自動切分補上的（merged.times 裡有同一個值、使用者之後沒改過）
 * BOUNDARY_SD（0.5 秒）；備註還是 AUTO_NOTE 的回合兩端都是自動的；merged 沒有（舊紀錄）時全部當成自動的。
 * 沒有 tStart 的回合用第一拍（人工）當開始。回傳 [{ tStart, tEnd, sdStart, sdEnd, auto }]。
 */
export function taggedRallies(match, merged, sd = 0.5) {
  // 不知道哪些邊界是自動補上的（舊紀錄沒有 merged）：保守地全部當成自動的
  const unknown = !merged || !Array.isArray(merged.times);
  const auto = unknown ? [] : merged.times;
  const isAuto = (kind, t) => fin(t) && (unknown || auto.some(a => a.kind === kind && Math.abs(a.t - t) < 0.006));
  const out = [];
  for (const r of match.rallies) {
    if (r.kind === 'let') continue;
    const sp = rallySpan(r);
    if (!sp || !(sp.b > sp.a)) continue;
    // 併入時新增的回合（備註還是 AUTO_NOTE）：兩個邊界都當成自動的，就算 merged.times 漏記
    const added = r.note === AUTO_NOTE;
    const aS = fin(r.tStart) && (added || isAuto('start', r.tStart)), aE = fin(r.tEnd) && (added || isAuto('end', r.tEnd));
    out.push({ tStart: sp.a, tEnd: sp.b, sdStart: aS ? sd : 0, sdEnd: aE ? sd : 0, auto: aS || aE });
  }
  return out;
}

/**
 * 「到網前」兩種版本並列（C.2）：每個有時間的標記回合，
 *   標記的：d.kitchen（這一回合第一次有該隊球員在第 1 排擊球的拍序；起點格沒填的拍不算）→ 先到的隊；
 *   位置的：該隊兩人第一次到非截擊區線前 0.5 m 以內的時刻（toNetTimes；回合開始時就在那裡＝0）→ 先到的隊。
 * 兩者定義不同（一個看擊球的位置、一個看腳的位置），不一致只是提示「請檢查這一回合」。
 * 回傳 { rows:[{ id, index, tagged:{ team, shot }, position:{ team, t }, agree, comparable }], agree, comparable }。
 */
export function kitchenCompare(match, result) {
  const ds = deriveMatch(match);
  const rows = [];
  for (const d of ds) {
    const r = match.rallies[d.index];
    const sp = rallySpan(r);
    if (!sp || !(sp.b > sp.a) || r.kind === 'let') continue;
    const kt = d.kitchen;
    const tagTeam = kt.Us == null && kt.Opp == null ? null : kt.Opp == null || (kt.Us != null && kt.Us < kt.Opp) ? 'Us' : 'Opp';
    const tagShot = tagTeam ? kt[tagTeam] : null;
    const first = {};
    for (const pl of result.players) {
      const x = toNetTimes(pl.samples, [{ tStart: sp.a, tEnd: sp.b }], { startSd: 0 })[0];
      if (x && fin(x.at)) first[pl.team] = Math.min(first[pl.team] ?? Infinity, x.at);
    }
    const seen = result.players.some(pl => pl.samples.some(q => q.x != null && q.t >= sp.a && q.t <= sp.b));
    const posTeam = first.Us == null && first.Opp == null ? null : first.Opp == null || (first.Us != null && first.Us < first.Opp) ? 'Us' : 'Opp';
    const tagged = d.shots.some(s => s.startZone != null);
    const comparable = seen && tagged;
    rows.push({ id: r.id, index: d.index, tagged: { team: tagTeam, shot: tagShot }, position: { team: posTeam, t: posTeam ? first[posTeam] : null }, comparable, agree: comparable ? tagTeam === posTeam : null });
  }
  const cmp = rows.filter(x => x.comparable);
  return { rows, comparable: cmp.length, agree: cmp.filter(x => x.agree).length };
}

// ---------- 3D 重播 ----------
/**
 * court-viewer3d 的 replay。時間用影片的秒數（setTime 直接給影片的 currentTime）。
 * o.marks：true 時每一拍的落點也畫一個圈（共用重播的 end：'in'）；預設不畫，和示意弧線一起由介面的勾選打開。
 * shots：只有人工標記了時間、而且直接填了落點（1–9；不含由下一拍起點推出的落點）的拍，畫成「示意」弧線（不是偵測到的球路）；沒有比賽紀錄時是空的。
 */
export function buildReplay(result, match = null, o = {}) {
  const players = PLAYER_CODES.map(code => ({ id: code, team: teamOfCode(code) }));
  const byCode = Object.fromEntries(result.players.map(p => [p.code, p.samples.filter(q => q.x != null)]));
  const shots = [];
  if (match) {
    for (const d of deriveMatch(match)) {
      d.shots.forEach((s, k) => {
        // 只用人工直接填的落點（s.raw.endZone）；由下一拍起點推出來的落點不算
        const ez = s.raw?.endZone;
        if (!fin(s.t) || !Number.isInteger(ez) || !s.team) return;
        const to = zoneCenter(s.team === 'Us' ? 'Opp' : 'Us', ez);
        const next = d.shots[k + 1];
        const t1 = next && fin(next.t) && next.t > s.t ? Math.min(next.t, s.t + 2.5) : s.t + 1.2;
        const from = teamPosAt(result, byCode, s.team, s.t, s.startZone);
        if (!from || !to) return;
        shots.push({ no: shots.length + 1, t0: s.t, t1, hitter: null, end: o.marks ? 'in' : null, from, to, schematic: true, rally: d.id });
      });
    }
  }
  return { ok: true, duration: result.span?.t1 ?? 0, t0: result.span?.t0 ?? 0, players, shots, court: { singles: false }, byCode };
}
/** 擊球那一隊在時刻 t 的位置：標了起點格就用離那一格中心較近的那位；沒標就兩人的中點。 */
function teamPosAt(result, byCode, team, t, startZone) {
  const ps = PLAYER_CODES.filter(c => teamOfCode(c) === team).map(c => posAt(byCode[c], t)).filter(Boolean);
  if (!ps.length) return null;
  const zc = Number.isInteger(startZone) ? zoneCenter(team, startZone) : null;
  if (zc) return ps.slice().sort((a, b) => Math.hypot(a.x - zc.x, a.y - zc.y) - Math.hypot(b.x - zc.x, b.y - zc.y))[0];
  return { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
}
/** 一條軌跡（已去掉缺的樣本、依時間排序）在時刻 t 的位置；離最近的樣本超過 maxDt 回傳 null。 */
export function posAt(arr, t, maxDt = 0.6) {
  if (!arr || !arr.length) return null;
  let lo = 0, hi = arr.length - 1;
  if (t <= arr[0].t) return arr[0].t - t <= maxDt ? { x: arr[0].x, y: arr[0].y } : null;
  if (t >= arr[hi].t) return t - arr[hi].t <= maxDt ? { x: arr[hi].x, y: arr[hi].y } : null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m; else hi = m; }
  const a = arr[lo], b = arr[hi];
  if (b.t - a.t > 2 * maxDt) { const n = t - a.t <= b.t - t ? a : b; return Math.abs(n.t - t) <= maxDt ? { x: n.x, y: n.y } : null; }
  const u = (t - a.t) / (b.t - a.t);
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}
/** court-viewer3d 的 opts.sample：球一律是 null（不畫球）。 */
export function sampleAt(replay, t) {
  const players = [];
  for (const p of replay.players) { const q = posAt(replay.byCode[p.id], t); if (q) players.push({ id: p.id, x: q.x, y: q.y }); }
  return { t, players, ball: null, shotNo: null };
}
/** court-viewer3d 的 opts.ballOn：示意弧線（起點離地 0.8 m、最高 1.6 m 的拋物線到落點）。 */
export function arcAt(shot, t) {
  const u = Math.max(0, Math.min(1, (t - shot.t0) / Math.max(1e-3, shot.t1 - shot.t0)));
  const z0 = 0.8, zMax = 1.6;
  // z(u) = z0 (1 − u) + 4 h u (1 − u)，h 讓頂點約在 zMax
  const h = zMax - z0 / 2;
  return { x: shot.from.x + (shot.to.x - shot.from.x) * u, y: shot.from.y + (shot.to.y - shot.from.y) * u, z: Math.max(0, z0 * (1 - u) + 4 * h * u * (1 - u)) };
}
