// 軟式網球的推導（規格 3.4）：每一拍的位置角色（前衛／後衛）、隊形建議。共同的推導在 kit.js。
import * as K from './kit.js';
import { S } from './model.js';
import { isDoubles } from './vocab.js';
import { isZone, zoneRow } from '../shared/tagging-zones.js';

export const deriveRally = (match, i, tl, o) => withExtras(match, K.deriveRally(S, match, i, tl, o));
export const deriveMatch = (match, o) => K.deriveMatch(S, match, o).map(d => withExtras(match, d));

/** 位置角色：起點在第 1 排（靠網）＝前衛，其餘有起點的＝後衛；沒有起點 → null。 */
export const roleOf = (startZone) => (isZone(startZone) ? (zoneRow(startZone) === 0 ? '前衛' : '後衛') : null);

/**
 * 隊形建議（雙打）：同隊兩位球員都有擊球而且都有起點時，依兩人在這一分的位置推——
 * 一人碰過網前、一人沒有 → 雁行陣；兩人都只在底線 → 雙後衛並行；兩人都在網前擊球過 → 雙前衛並行。資料不足 → null。
 */
export function suggestFormation(dshots, team, doubles) {
  if (!doubles) return null;
  const by = {};
  for (const s of dshots) if (s.team === team && s.player && isZone(s.startZone)) (by[s.player] ||= []).push(zoneRow(s.startZone));
  const ps = Object.keys(by);
  if (ps.length < 2) return null;
  const front = ps.filter(p => by[p].includes(0)).length;
  return front === 1 ? '雁行陣（一前一後）' : front === 0 ? '雙後衛並行' : '雙前衛並行';
}

function withExtras(match, d) {
  const r = match.rallies[d.index];
  const dbl = isDoubles(match.meta.discipline);
  for (const s of d.shots) s.role = roleOf(s.startZone);
  d.formation = {};
  for (const t of ['Us', 'Opp']) d.formation[t] = K.pick(r.formation?.[t] ?? null, suggestFormation(d.shots, t, dbl));
  d.serveNo = r.serveNo ?? null;
  return d;
}
