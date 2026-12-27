// 回合面板的資料（docs/badminton/SCIENCE_SPEC.md A.2、A.3、A.8）。純計算，不碰 DOM，Node 可測。
//
//   rallyTrail(match, rallyId, upTo) → { players:[{ code, team, near:[[x,y]…][], far:[[x,y]…][], now:[x,y]|null }], dist:{ 代碼: est }, jumps:{ 代碼: n }, hasLoad, src }
//     每位球員這一回合開始到 upTo 的地面軌跡（比賽座標；track.hi 有就用，沒有用 match.track）。近端時段在 near、遠端在 far；
//     觀測中斷超過 GAP_SEC（0.5 秒）的地方斷開成不同段。沒有 track.load（舊紀錄）時只給軌跡、dist 是空的。
//   rallyClock(match, i, t) → { no（第幾回合，從 1 起）, shots（到 t 為止的拍數）, sec（用時）, live（回合進行中）}：用時＝t − 第一拍（沒有用 tStart），結束後停在回合時長（derive.js 的定義）
//   shotIntervals(match, i) → [{ no, t, interval: est|null, src, digits, suggested }]：間隔＝這一拍 − 上一拍，± ＝ √2 × A.3 表的 1 個標準差
//   autoTimeSources(match, analysisRallies) → 新的 match：自動的拍依「擊球是不是對到聲音尖峰」標 shot.tSrc（'audio'｜'pose'）
//   hitLinks(match, rallyId, upTo) → [{ from:{x,y}, to:{x,y}, team, k, faded, end }]：A.8 的示意連線（兩次擊球位置），下一拍發生後才畫上一拍的線
import { est, gated } from '../shared/estimate.js';
import { GATES } from './gates.js';
import { nearTeamAt, sideChangesOf } from './rules.js';
import { playersOf } from './vocab.js';
import { rallyDuration } from './derive.js';
import { zonePoint } from './replay.js';
import { distRally } from './sci-load.js';
import { rallyWindows, confirmedOrAll } from './sci-jump.js';
import { HIT_SD, HIT_SRC_NAME, hitSrcOf, posAt } from './sci-footwork.js';
import { isZone } from './zones.js';

export const GAP_SEC = 0.5;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** 這一回合的地面軌跡。見檔頭。 */
export function rallyTrail(match, rallyId, upTo = Infinity, o = {}) {
  const w = rallyWindows(match, [rallyId])[0];
  const info = match.track?.load || null;
  const sc = sideChangesOf(match);
  const codes = ['Us', 'Opp'].flatMap(team => playersOf(team, match.meta.discipline).map(p => `${team}_${p}`));
  const out = { players: [], dist: {}, distFar: {}, jumps: {}, pending: {}, hasLoad: !!info, src: null };
  if (!w) return out;
  const t1 = Math.min(w.b, fin(upTo) ? upTo : w.b);
  for (const code of codes) {
    const team = code.split('_')[0];
    const inW = (q) => q[0] >= w.a - 1e-6 && q[0] <= t1 + 1e-9;
    const hi = (match.track?.hi?.players?.[code] || []).filter(inW);
    const arr = hi.length >= 3 ? hi : (match.track?.players?.[code] || []).filter(inW);
    if (hi.length >= 3) out.src = 'hi'; else if (arr.length && !out.src) out.src = 'track';
    const near = [], far = [];
    let cur = null, curNear = null, last = null;
    for (const q of arr) {
      const isNear = info ? nearTeamAt(sc, q[0], info.nearTeam) === team : true;
      if (!cur || curNear !== isNear || q[0] - last > GAP_SEC + 1e-9) { cur = []; (isNear ? near : far).push(cur); curNear = isNear; }
      cur.push([q[1], q[2]]);
      last = q[0];
    }
    const lastQ = arr.at(-1);
    const now = lastQ && t1 - lastQ[0] <= GAP_SEC + 1e-9 ? [lastQ[1], lastQ[2]] : null;
    out.players.push({ code, team, near: near.filter(s => s.length), far: far.filter(s => s.length), now });
    if (info && arr.length && o.dist !== false) {
      const d = distRally(match, code, rallyId, { upTo: t1 });
      if (near.some(seg => seg.length)) out.dist[code] = d.near;   // 只給有近端時段的球員
      if (d.far) out.distFar[code] = d.far;
    }
    if (match.sci) {
      const inR = (e) => e.player === code && e.tTo >= w.a - 0.5 && e.tTo <= t1;
      out.jumps[code] = match.sci.jumps.filter(e => inR(e) && confirmedOrAll(e)).length;   // 確認過的才算（REQUIRE_CONFIRM）
      out.pending[code] = match.sci.jumps.filter(e => inR(e) && e.ok == null).length;
    }
  }
  return out;
}

/** 回合計時。i：回合的索引；t：播放時刻。 */
export function rallyClock(match, i, t) {
  const r = match.rallies[i];
  if (!r) return null;
  const t0 = fin(r.shots?.[0]?.t) ? r.shots[0].t : r.tStart;
  const dur = rallyDuration(r);
  const shots = (r.shots || []).filter(s => fin(s.t) && s.t <= t + 1e-9).length;
  if (!fin(t0)) return { no: i + 1, shots, sec: dur, live: false };
  const live = t >= t0 && (!fin(r.tEnd) || t < r.tEnd);
  const sec = t < t0 ? 0 : fin(dur) && fin(r.tEnd) && t >= r.tEnd ? dur : t - t0;
  return { no: i + 1, shots, sec, live };
}

/** 擊球間隔的 ± 與顯示精度（A.3 的表）。 */
export const INTERVAL_DIGITS = { frame: 2, key: 1, audio: 2, pose: 1 };
export function shotIntervals(match, i) {
  const r = match.rallies[i];
  if (!r) return [];
  const fps = match.sci?.fps || 25;
  const sd = (src) => (src === 'frame' ? 1 / fps : HIT_SD[src]);
  return r.shots.map((s, k) => {
    const src = hitSrcOf(s);
    const prev = r.shots[k - 1];
    const suggested = src === 'audio' || src === 'pose';
    if (!prev || !fin(prev.t) || !fin(s.t)) return { no: s.no, t: s.t, interval: null, src, digits: INTERVAL_DIGITS[src], suggested };
    const ps = hitSrcOf(prev);
    const both = src === 'frame' && ps === 'frame';
    const err = Math.hypot(sd(src), sd(ps));   // 兩拍來源相同時 = √2 × σ
    const e = gated(GATES, both ? 'intervalFrame' : 'interval', est(s.t - prev.t, both ? 0 : err, {
      level: both ? 'measure' : 'estimate',
      formula: '這一拍的時刻 − 上一拍的時刻；± ＝ √(兩拍各自的 σ²)（來源相同時 √2 × σ）',
      note: `擊球時刻的來源：${HIT_SRC_NAME[src]}${src !== ps ? `、上一拍 ${HIT_SRC_NAME[ps]}` : ''}。${suggested ? '自動分析的時刻，還沒有人確認（建議）。' : ''}`,
    }));
    const digits = Math.min(INTERVAL_DIGITS[src], INTERVAL_DIGITS[ps]);
    return { no: s.no, t: s.t, interval: e, src, digits, suggested: suggested || ps === 'audio' || ps === 'pose' };
  });
}

/**
 * 自動分析的拍：依核心的擊球序列（analysis.rallies 裡有擊球的回合，和紀錄的回合一一對應）標 shot.tSrc：
 * 對到聲音尖峰的（hits[k].src === 'audio'）＝'audio'，其餘＝'pose'。人工的拍、時刻被改過的拍不動。回傳新的 match。
 */
export function autoTimeSources(match, analysisRallies) {
  const m = JSON.parse(JSON.stringify(match));
  const rs = (analysisRallies || []).filter(r => r.hits?.length);
  m.rallies.forEach((r, i) => {
    const hits = rs[i]?.hits || [];
    r.shots.forEach((s, k) => {
      if (!(s.auto?.fields || []).includes('t')) return;
      const h = hits.find(x => Math.abs(Math.round(x.t * 100) / 100 - s.t) < 0.006) || hits[k];
      s.tSrc = h?.src === 'audio' ? 'audio' : 'pose';
    });
  });
  return m;
}

/**
 * A.8 的示意連線：上一拍擊球點 → 這一拍擊球點（比賽座標的地面位置，介面依畫面投影）。擊球點＝擊球那一刻擊球者的位置
 * （track.hi／match.track；沒有位置時用這一拍的起點區域中心）。下一拍發生後才畫上一拍的線；回合最後一拍沒有線，
 * 除非人工標了落點區：畫到該區中心，end:'zone'（端點用「×」並標「標記的落點區」）。兩端任一擊球是自動未確認的 → faded。
 */
export function hitLinks(match, rallyId, upTo = Infinity) {
  const r = match.rallies.find(x => x.id === rallyId);
  if (!r) return [];
  const singles = !['MD', 'WD', 'XD'].includes(match.meta.discipline);
  const pos = (s) => {
    const code = s.player ? `${s.team}_${s.player}` : null;
    const hi = code ? (match.track?.hi?.players?.[code] || []) : [];
    const lo = code ? (match.track?.players?.[code] || []) : [];
    const toS = (a) => a.map(q => ({ t: q[0], x: q[1], y: q[2] }));
    const p = (hi.length ? posAt(toS(hi), s.t, 0.15) : null) || (lo.length ? posAt(toS(lo), s.t, 0.3) : null);
    if (p) return p;
    return s.startZone ? zonePoint(s.team, s.startZone, singles) : null;
  };
  const unconf = (s) => (s.auto?.fields || []).includes('t');
  const out = [];
  const shots = r.shots.filter(s => fin(s.t));
  for (let k = 1; k < shots.length; k++) {
    const a = shots[k - 1], b = shots[k];
    if (b.t > upTo + 1e-9) break;
    const pa = pos(a), pb = pos(b);
    if (pa && pb) out.push({ from: pa, to: pb, team: a.team, k: a.no, faded: unconf(a) || unconf(b), end: 'hit' });
  }
  const last = shots.at(-1);
  if (last && isZone(last.endZone) && fin(r.tEnd) && upTo >= r.tEnd - 1e-9) {
    const other = last.team === 'Us' ? 'Opp' : 'Us';
    const zc = zonePoint(other, last.endZone, singles);
    const pa = pos(last);
    if (pa && zc) out.push({ from: pa, to: zc, team: last.team, k: last.no, faded: unconf(last), end: 'zone' });
  }
  return out;
}
export const LINK_LEGEND = '虛線＝兩次擊球位置的連線（示意），不是球的軌跡';
