// 播放時的標註「某一刻要顯示什麼」（docs/SPORTS_SCIENCE_SPEC.md A.3、A.6；D.0 的 match-overlay）。平台共用的純計算模組：不碰 DOM，Node 可測。
// 由羽球的 js/sports/badminton/share.js（overlayAt）與 stats.js（statsUpTo）抽出與運動無關的規則重新寫成：吃通用的比賽資料，不認識羽球的資料結構。
// 羽球維持用自己的檔案。畫法在 js/app/shared/match-overlay.js。
//
// 比賽資料 data：
//   teams：[{ id, name, color }]（兩隊）；players：[{ code, team, name, color }]
//   rallies：[{ id, tStart, tEnd, winner: 隊 id | null, confirmed? }]（依時間順序；沒有時間的回合不顯示）
//   shots：[{ t, team, player: 球員 code | null, text（球種或事件，沒有時「擊球」）, suggested（自動、未經人工確認）, group（分布的群組 id）, rally（回合索引）}]
//   groups：[{ id, name }]（分布的群組，例如球種群組、事件類型）
//   score(t) → { game, values: [a, b] | null, known }（可以沒有：不顯示比分）
//   inView(t) → boolean（主鏡頭；可以沒有＝一律是）
//
//   overlayState(data, t, { labelSec, bannerSec }) → { t, rally, label, banner, hitter, players, teams, score }
//     rally：t 之前最晚開始的回合 { index, id, no, shots（到 t 為止的拍數）, elapsed（秒）, ended, winner }；還沒有回合時 null
//     label：t 前 labelSec 秒內最近的一拍 { t, team, player, text, suggested, age, alpha }；banner：t 前 bannerSec 秒內結束、得分方已知的回合
//     players：{ code: { shots, last, lastSuggested, groups: { 群組: 次數 } } }；teams：{ 隊: { shots, groups, untyped } }（只算 t 以前、有時刻的拍）
export const LABEL_SEC = 0.8, BANNER_SEC = 1.2;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const fade = (age, dur) => Math.max(0, Math.min(1, (dur - age) / 0.2));

/** 回合的開始與結束時刻（沒有就用拍子的時刻）。 */
export function rallySpan(data, i) {
  const r = data.rallies[i];
  const ts = (data.shots || []).filter(s => s.rally === i && fin(s.t)).map(s => s.t);
  const t0 = fin(r?.tStart) ? r.tStart : ts.length ? Math.min(...ts) : null;
  const t1 = fin(r?.tEnd) ? r.tEnd : ts.length ? Math.max(...ts) : null;
  return { t0, t1 };
}

/** 擊球累計（filter：要算的拍）。 */
export function tally(data, filter = () => true) {
  const groups = (data.groups || []).map(g => g.id);
  const z = () => Object.fromEntries(groups.map(g => [g, 0]));
  const players = Object.fromEntries((data.players || []).map(p => [p.code, { shots: 0, last: null, lastSuggested: false, lastT: -Infinity, groups: z() }]));
  const teams = Object.fromEntries((data.teams || []).map(tm => [tm.id, { shots: 0, groups: z(), untyped: 0 }]));
  for (const s of data.shots || []) {
    if (!filter(s)) continue;
    const tm = teams[s.team];
    if (tm) { tm.shots++; if (s.group && s.group in tm.groups) tm.groups[s.group]++; else tm.untyped++; }
    const p = s.player ? players[s.player] : null;
    if (p) {
      p.shots++;
      if (s.group && s.group in p.groups) p.groups[s.group]++;
      if (!fin(s.t) || s.t >= p.lastT) { p.last = s.text || null; p.lastSuggested = !!s.suggested; p.lastT = fin(s.t) ? s.t : p.lastT; }
    }
  }
  for (const p of Object.values(players)) delete p.lastT;
  return { players, teams };
}

export function overlayState(data, t, o = {}) {
  const labelSec = o.labelSec ?? LABEL_SEC, bannerSec = o.bannerSec ?? BANNER_SEC;
  const T = Number(t);
  const { players, teams } = tally(data, (s) => fin(s.t) && s.t <= T + 1e-9);
  let rally = null;
  (data.rallies || []).forEach((r, i) => {
    const { t0, t1 } = rallySpan(data, i);
    if (!fin(t0) || t0 > T + 1e-9) return;
    if (rally && t0 < rally.t0) return;
    const timed = (data.shots || []).filter(s => s.rally === i && fin(s.t) && s.t <= T + 1e-9);
    const first = timed.length ? Math.min(...timed.map(s => s.t)) : null;
    const ended = fin(t1) && T >= t1;
    rally = { index: i, id: r.id, no: i + 1, t0, shots: timed.length, elapsed: first != null ? Math.max(0, Math.min(T, ended ? t1 : T) - first) : 0, ended, winner: ended && r.winner != null ? r.winner : null };
  });
  let label = null;
  for (const s of data.shots || []) {
    if (!fin(s.t) || s.t > T + 1e-9 || T - s.t >= labelSec) continue;
    if (label && s.t < label.t) continue;
    label = { t: s.t, team: s.team || null, player: s.player || null, text: s.text || '擊球', suggested: !!s.suggested, age: T - s.t, alpha: fade(T - s.t, labelSec) };
  }
  let banner = null;
  (data.rallies || []).forEach((r, i) => {
    if (r.winner == null) return;
    const { t1 } = rallySpan(data, i);
    if (!fin(t1) || t1 > T + 1e-9 || T - t1 >= bannerSec) return;
    if (banner && t1 < banner.tEnd) return;
    banner = { index: i, id: r.id, winner: r.winner, tEnd: t1, age: T - t1, alpha: fade(T - t1, bannerSec) };
  });
  const score = typeof data.score === 'function' ? data.score(T) : null;
  return { t: T, rally, label, banner, hitter: label?.player || null, players, teams, score };
}
