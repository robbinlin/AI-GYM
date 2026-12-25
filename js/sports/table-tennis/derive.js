// 逐拍與回合的推導（規格 5.4、6.1、6.2）：擊球者順序、來球落點、方向、落點的正反手位、主動性、
// 得分方與結局建議、得分的那一拍、三段法的歸段。純函式；手動填的值一律優先。
import { isDoubles, other, partnerOf, suggestInitiative, phaseOf, TEAMS, playersOf } from './vocab.js';
import { isZone, zoneCol, directionOf, placementOf, rowName } from './zones.js';
import { scoreTimeline } from './rules.js';

const partner = (p, disc) => ({ team: p.team, player: partnerOf(p.team, p.player, disc) });
export const code = (p) => (p ? `${p.team}_${p.player}` : null);

/**
 * 回合內第 m 拍（1 起算）的擊球者（5.4）。
 * 單打：發球者、接發者交替；雙打：[server, receiver, partner(server), partner(receiver)] 循環。
 * tl 沒有發球者（精華剪輯沒有 override）時回傳 null。
 */
export function hitterAt(tl, m, discipline) {
  if (!tl?.server || !tl?.receiver || !(m >= 1)) return null;
  const ring = isDoubles(discipline)
    ? [tl.server, tl.receiver, partner(tl.server, discipline), partner(tl.receiver, discipline)]
    : [tl.server, tl.receiver];
  return { ...ring[(m - 1) % ring.length] };
}
/** 依規則排的擊球順序（n 拍）。 */
export const hitterOrder = (tl, n, discipline) => Array.from({ length: n }, (_, k) => hitterAt(tl, k + 1, discipline));

/** 球員的持拍手（找不到回傳 'R'）。 */
export function handOf(match, p) {
  if (!p) return 'R';
  const t = p.team === 'Us' ? match.meta.us : match.meta.opp;
  return t?.players?.find(x => x.id === p.player)?.hand === 'L' ? 'L' : 'R';
}

/**
 * 推導一個回合的每一拍。回傳 [{ no, t, hitter:{team,player}|null, hitterCode, ruleHitter, hitterMismatch, receiver（該打下一拍的人）,
 *   hand, type, endZone, dist, comeFrom（來球落點，擊球者視角）, direction:{v,src}, initiative:{v,src}, placement, serveLength, phase }]
 */
export function deriveShots(match, rally, tl) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const shots = Array.isArray(rally?.shots) ? rally.shots : [];
  const out = [];
  shots.forEach((s, k) => {
    const no = k + 1;
    const rule = hitterAt(tl, no, disc);
    const manual = s.fixed === true && TEAMS.includes(s.team) && playersOf(s.team, disc).includes(s.player);
    const hitter = manual ? { team: s.team, player: s.player } : rule;
    const recv = hitterAt(tl, no + 1, disc) || (hitter ? { team: other(hitter.team), player: playersOf(other(hitter.team), disc)[0] } : null);
    // 來球落點：上一拍的 endZone（落在擊球者這一側）；第 1 拍雙打固定從右半區發（欄 2），單打留空
    const comeFrom = no === 1 ? (dbl ? 3 : null) : (isZone(shots[k - 1]?.endZone) ? shots[k - 1].endZone : null);
    let dirAuto = null;
    if (no === 1 && dbl) dirAuto = isZone(s.endZone) ? '斜線' : null;
    else dirAuto = directionOf(comeFrom, s.endZone);
    const initAuto = suggestInitiative(s.type, no);
    out.push({
      no, t: s.t ?? null, hitter, hitterCode: code(hitter), ruleHitter: rule, hitterMismatch: manual && !!rule && code(rule) !== code(hitter),
      receiver: recv, hand: s.hand ?? null, type: s.type ?? null, endZone: s.endZone ?? null, dist: s.dist ?? null, comeFrom,
      direction: s.direction ? { v: s.direction, src: 'manual' } : { v: dirAuto, src: dirAuto ? 'auto' : null },
      initiative: s.initiative ? { v: s.initiative, src: 'manual' } : { v: initAuto, src: initAuto ? 'auto' : null },
      placement: placementOf(s.endZone, handOf(match, recv)),
      serveLength: no === 1 ? rowName(s.endZone) : null,
      phase: phaseOf(no),
    });
  });
  return out;
}

/**
 * 得分方與結局建議（6.1）。dshots：deriveShots 的結果。回傳 { winner, endType, errorReason }（都可能是 null）。
 * 最後一拍 OUT／NET → 擊球方失誤；第 1 拍＝發球失誤、第 2 拍＝接發球失誤，否則照落點寫「出界」「下網」；結局預設非受迫失誤。
 * 最後一拍落在 1–9 → 擊球方得分、主動得分。
 */
export function suggestOutcome(dshots) {
  const last = dshots[dshots.length - 1];
  if (!last || !last.hitter) return { winner: null, endType: null, errorReason: null };
  if (last.endZone === 'OUT' || last.endZone === 'NET') {
    const reason = last.no === 1 ? '發球失誤' : last.no === 2 ? '接發球失誤' : last.endZone === 'OUT' ? '出界' : '下網';
    return { winner: other(last.hitter.team), endType: '非受迫失誤', errorReason: reason };
  }
  if (isZone(last.endZone)) return { winner: last.hitter.team, endType: '主動得分', errorReason: null };
  return { winner: null, endType: null, errorReason: null };
}

/**
 * 得分的那一拍（索引，0 起算）或 null：界內得分＝最後一拍；受迫失誤＝得分方的前一拍；非受迫失誤＝沒有。
 */
export function winningShotIndex(dshots, winner, endType) {
  const k = dshots.length - 1;
  const last = dshots[k];
  if (!last || !winner || !last.hitter) return null;
  if (last.hitter.team === winner) return isZone(last.endZone) ? k : null;
  if ((last.endZone === 'OUT' || last.endZone === 'NET') && endType === '受迫失誤' && k >= 1 && dshots[k - 1].hitter?.team === winner) return k - 1;
  return null;
}

/**
 * 三段法的歸段（6.2）。回傳 { Us: 段|null, Opp: 段|null, how }，how：'in'｜'error'｜'serveError'｜'none'。
 *   最後一拍（第 n 拍）界內：得分方＝第 n 拍的段，失分方＝第 n+1 拍的段（他本來該打的那一拍）。
 *   最後一拍失誤（OUT／NET），n ≥ 2：得分方＝第 n−1 拍的段，失分方＝第 n 拍的段。
 *   發球失誤（n＝1）：得分方＝接搶段，失分方＝發搶段。
 *   判罰、沒有逐拍資料：不歸段。
 */
export function rallyPhases(rally, dshots, winner) {
  const none = { Us: null, Opp: null, how: 'none' };
  if (!winner || rally?.kind === 'penalty' || rally?.kind === 'let' || !dshots.length) return none;
  const n = dshots.length, last = dshots[n - 1];
  const loser = other(winner);
  if (last.endZone === 'OUT' || last.endZone === 'NET') {
    if (n === 1) return { [winner]: '接搶段', [loser]: '發搶段', how: 'serveError' };
    return { [winner]: phaseOf(n - 1), [loser]: phaseOf(n), how: 'error' };
  }
  if (isZone(last.endZone)) return { [winner]: phaseOf(n), [loser]: phaseOf(n + 1), how: 'in' };
  return none;
}

/** 回合的總拍數：有逐拍資料就是拍數，否則是手填（或自動估計）的 totalShots。 */
export const totalShotsOf = (r) => (Array.isArray(r?.shots) && r.shots.length ? r.shots.length : Number.isFinite(r?.totalShots) ? r.totalShots : null);
export const durationOf = (r) => (Number.isFinite(r?.tStart) && Number.isFinite(r?.tEnd) && r.tEnd >= r.tStart ? r.tEnd - r.tStart : null);

/**
 * 推導一整個回合。回傳 { index, id, tl, shots, total, duration, winner:{v,src}, endType:{v,src}, errorReason:{v,src},
 *   suggestion, winShot, phases, mismatch（有手動改擊球者而和規則不一致） }
 * winner 的 src：'manual'（存的值）｜'suggest'（由最後一拍推的建議，沒有存）。統計只用存的值（手動確認過）。
 */
export function deriveRally(match, i, tl) {
  const r = match.rallies[i];
  const shots = deriveShots(match, r, tl);
  const suggestion = suggestOutcome(shots);
  const pick = (stored, sug) => (stored != null ? { v: stored, src: 'manual' } : sug != null ? { v: sug, src: 'suggest' } : { v: null, src: null });
  const winner = r.kind === 'let' ? { v: null, src: null } : pick(r.winner ?? null, suggestion.winner);
  const endType = pick(r.endType ?? null, r.winner == null || r.winner === suggestion.winner ? suggestion.endType : null);
  const errorReason = pick(r.errorReason ?? null, r.winner == null || r.winner === suggestion.winner ? suggestion.errorReason : null);
  const w = r.winner ?? null;
  return {
    index: i, id: r.id, tl, shots, total: totalShotsOf(r), duration: durationOf(r),
    winner, endType, errorReason, suggestion,
    winShot: winningShotIndex(shots, w, r.endType ?? null),
    phases: rallyPhases(r, shots, w),
    mismatch: shots.some(s => s.hitterMismatch),
  };
}
/** 整場一次推導（只算一次時間線）。 */
export function deriveMatch(match, tl = scoreTimeline(match)) {
  return (match.rallies || []).map((r, i) => deriveRally(match, i, tl[i]));
}
export { zoneCol };
