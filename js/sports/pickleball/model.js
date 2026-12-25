// 匹克球比賽紀錄的資料模型（規格 2.1、4.3、4.7）：建立、驗證與補預設、增刪改。共同的部分在 kit.js，這裡給匹克球自己的欄位。
import * as K from './kit.js';
import * as V from './vocab.js';
import { scoreTimeline, scoringOf, startStateErrors } from './rules.js';
import { isZone, zoneRow } from '../shared/tagging-zones.js';

export const VERSION = 1;
const TEAMS = K.TEAMS;
const isInt = (v) => Number.isInteger(v);

function normMeta(meta, errors, disc) {
  const s = meta.scoring && typeof meta.scoring === 'object' ? meta.scoring : {};
  if (s.mode != null && !['sideout', 'rally'].includes(s.mode)) errors.push(`計分方式只能是 sideout 或 rally：${s.mode}`);
  if (s.points != null && !V.POINTS.includes(s.points)) errors.push(`每局分數只能是 ${V.POINTS.join('、')}：${s.points}`);
  if (s.bestOf != null && !V.BEST_OF.includes(s.bestOf)) errors.push(`局數只能是 ${V.BEST_OF.join('、')} 局制：${s.bestOf}`);
  if (s.endChangeAt != null && !(isInt(s.endChangeAt) && s.endChangeAt >= 1 && s.endChangeAt <= 30)) errors.push(`決勝局換邊分數不正確：${s.endChangeAt}`);
  if (s.rallyFreezeAt != null && !(isInt(s.rallyFreezeAt) && s.rallyFreezeAt >= 1 && s.rallyFreezeAt <= 30)) errors.push(`凍結分數不正確：${s.rallyFreezeAt}`);
  if (s.rallyPlayersSwap != null && typeof s.rallyPlayersSwap !== 'boolean') errors.push('每球得分制的互換設定只能是 true 或 false');
  const scoring = scoringOf({ meta: { scoring: s } });
  if (s.endChangeAt === null) scoring.endChangeAt = null;
  const out = { scoring };
  if (meta.startState != null) {
    const errs = startStateErrors(meta.startState, scoring, disc);
    errors.push(...errs);
    if (!errs.length) {
      const ss = meta.startState;
      out.startState = { game: ss.game, games: { us: ss.games.us, opp: ss.games.opp }, points: { us: ss.points.us, opp: ss.points.opp },
        serveTeam: ss.serveTeam ?? null, server: ss.server ?? null, serverNo: ss.serverNo ?? null, ...(ss.startRight ? { startRight: { ...ss.startRight } } : {}) };
    }
  }
  return out;
}

function normGames(games, meta, errors) {
  const disc = meta.discipline;
  const out = [];
  for (const g of games) {
    if (!g || typeof g !== 'object' || !isInt(g.no) || g.no < 1 || g.no > meta.scoring.bestOf) { errors.push(`局的編號不正確：${g?.no}`); continue; }
    if (out.some(x => x.no === g.no)) { errors.push(`第 ${g.no} 局的開局安排重複`); continue; }
    if (g.serveTeam != null && !TEAMS.includes(g.serveTeam)) { errors.push(`第 ${g.no} 局的發球方不正確：${g.serveTeam}`); continue; }
    const sr = {};
    if (g.startRight != null) {
      if (typeof g.startRight !== 'object') { errors.push(`第 ${g.no} 局的站位不是物件`); continue; }
      let bad = false;
      for (const t of TEAMS) if (g.startRight[t] != null) { if (V.playersOf(t, disc).includes(g.startRight[t])) sr[t] = g.startRight[t]; else bad = true; }
      if (bad) { errors.push(`第 ${g.no} 局的站位球員代碼不正確`); continue; }
    }
    out.push({ no: g.no, ...(g.serveTeam ? { serveTeam: g.serveTeam } : {}), ...(Object.keys(sr).length ? { startRight: sr } : {}) });
  }
  const first = meta.startState?.game ?? 1;
  if (!out.some(g => g.no === first)) out.push({ no: first, serveTeam: 'Us', startRight: { Us: 'A', Opp: '1' } });
  return out.sort((a, b) => a.no - b.no);
}

function normRally(r, tag, errors, disc) {
  const o = r.override;
  let override = null;
  if (o != null) {
    if (typeof o !== 'object' || Array.isArray(o)) errors.push(`${tag} 的手動發球資訊不正確`);
    else {
      if (!K.nullOr(o.serveTeam, v => TEAMS.includes(v))) errors.push(`${tag} 的手動發球方不正確：${o.serveTeam}`);
      if (o.server != null && !(o.serveTeam && V.playersOf(o.serveTeam, disc).includes(o.server))) errors.push(`${tag} 的手動發球者不正確（要同時指定發球方）：${o.server}`);
      if (!K.nullOr(o.serverNo, v => v === 1 || v === 2)) errors.push(`${tag} 的手動第幾發球員只能是 1 或 2：${o.serverNo}`);
      if (o.serveTeam || o.server || o.serverNo) override = { serveTeam: o.serveTeam ?? null, server: o.server ?? null, serverNo: o.serverNo ?? null };
    }
  }
  return { override, fields: {} };
}
function normShot(s, tag, errors) {
  if (!K.nullOr(s.contact, v => V.CONTACTS.includes(v))) errors.push(`${tag} 的擊球方式不正確：${K.cleanText(String(s.contact), 20)}`);
  return { contact: s.contact ?? null };
}

/** 最後一拍 OUT／NET 時的失分原因建議：第 1 拍＝發球失誤、第 2 拍＝回發球失誤，其他照落點。 */
function errorReasonFor(dshots) {
  const last = dshots.at(-1);
  if (dshots.length === 1) return '發球失誤';
  if (dshots.length === 2) return '回發球失誤';
  return last.endZone === 'OUT' ? '出界' : '下網';
}
/** 發球（手動填的落點）落在第 1 排（廚房）→ 建議接發方得分、原因「發球失誤」（規格 4.7）。 */
function outcomeHint(dshots) {
  const s = dshots[0];
  if (s && s.team && isZone(s.raw?.endZone) && zoneRow(s.raw.endZone) === 0) return { winner: K.other(s.team), endType: '非受迫失誤', errorReason: '發球失誤' };
  return null;
}

/** 匹克球的運動定義（交給 kit.js 與介面）。 */
export const S = {
  id: 'pickleball', idPrefix: 'pb', VERSION, DISCIPLINE_IDS: V.DISCIPLINE_IDS, isDoubles: V.isDoubles, playersOf: V.playersOf,
  scoreTimeline, shotTypes: V.shotTypes, END_TYPES: V.END_TYPES, errorReasons: V.errorReasons, keyPlayers: V.keyPlayers,
  suggestInitiative: V.suggestInitiative, errorReasonFor, outcomeHint, normMeta, normGames, normRally, normShot,
  newShotExtra: (o) => ({ contact: o.contact ?? null }),
};

/**
 * 建立一場新比賽。opts：{ discipline, scoring, title, date, event, usName, oppName, usPlayers:[名稱…], oppPlayers, mode, video,
 *   serveTeam, startRight:{Us,Opp}, startState, edited, id, now, random, demo }
 */
export function createMatch(opts = {}) {
  const disc = V.DISCIPLINE_IDS.includes(opts.discipline) ? opts.discipline : 'XD';
  const t = opts.now || new Date().toISOString();
  const players = (team, names = []) => V.playersOf(team, disc).map((id, k) => ({ id, name: names[k] ?? '', hand: 'R' }));
  const first = opts.startState?.game ?? 1;
  const raw = {
    sport: 'pickleball', version: VERSION, id: opts.id || K.makeMatchId('pb', t, opts.random), createdAt: t, updatedAt: t,
    meta: {
      title: opts.title || '', date: opts.date || '', event: opts.event || '', discipline: disc,
      scoring: { ...V.DEFAULT_SCORING, ...(opts.scoring || {}) },
      us: { name: opts.usName || '', players: players('Us', opts.usPlayers) }, opp: { name: opts.oppName || '', players: players('Opp', opts.oppPlayers) },
      video: opts.video || null, mode: opts.mode === 'rally' ? 'rally' : 'shot',
      ...(opts.startState ? { startState: opts.startState } : {}), ...(opts.edited ? { edited: true } : {}), ...(opts.demo ? { demo: true } : {}),
    },
    games: [{ no: first, serveTeam: opts.serveTeam || 'Us', startRight: { Us: opts.startRight?.Us || 'A', Opp: opts.startRight?.Opp || V.playersOf('Opp', disc)[0] } }],
    rallies: opts.rallies || [],
  };
  if (opts.scoring && opts.scoring.endChangeAt === undefined && opts.scoring.points) raw.meta.scoring.endChangeAt = V.END_CHANGE_DEFAULT[opts.scoring.points];
  const r = K.validateMatch(S, raw);
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r.match;
}

export const validateMatch = (obj) => K.validateMatch(S, obj);
export const parseMatchJson = (text) => K.parseMatchJson(S, text);
export const syncMatch = (m, o) => K.syncMatch(S, m, o);
export const addRally = (m, r, at, o) => K.addRally(S, m, r, at, o);
export const removeRally = (m, i, o) => K.removeRally(S, m, i, o);
export const updateRally = (m, i, p, o) => K.updateRally(S, m, i, p, o);
export const addShot = (m, i, s, at, o) => K.addShot(S, m, i, s, at, o);
export const removeShot = (m, i, k, o) => K.removeShot(S, m, i, k, o);
export const updateShot = (m, i, k, p, o) => K.updateShot(S, m, i, k, p, o);
export const updateMeta = (m, p, o) => K.updateMeta(S, m, p, o);
export const setGame = (m, no, p, o) => K.setGame(S, m, no, p, o);
