// 軟式網球比賽紀錄的資料模型（規格 2.1、3.2、3.4）：建立、驗證與補預設、增刪改。共同的部分在 kit.js。
import * as K from './kit.js';
import * as V from './vocab.js';
import { scoreTimeline, scoringOf, startStateErrors } from './rules.js';

export const VERSION = 1;
const TEAMS = K.TEAMS;

function normMeta(meta, errors) {
  const s = meta.scoring && typeof meta.scoring === 'object' ? meta.scoring : {};
  if (s.games != null && !V.GAMES.includes(s.games)) errors.push(`局數只能是 ${V.GAMES.join('、')} 局制：${s.games}`);
  if (s.finalGame != null && !['tiebreak7', 'normal'].includes(s.finalGame)) errors.push(`決勝局的設定不正確：${s.finalGame}`);
  if (s.partnerServeEvery != null && s.partnerServeEvery !== 2 && s.partnerServeEvery !== 'game') errors.push(`雙打換發的設定不正確：${s.partnerServeEvery}`);
  if (s.finalEndChange != null && !['2then4', 'none'].includes(s.finalEndChange)) errors.push(`決勝局換邊的設定不正確：${s.finalEndChange}`);
  if (s.endChange != null && !['odd', 'none'].includes(s.endChange)) errors.push(`一般局換邊的設定不正確：${s.endChange}`);
  const scoring = scoringOf({ meta: { scoring: s } });
  const out = { scoring };
  if (meta.startState != null) {
    const errs = startStateErrors(meta.startState, scoring);
    errors.push(...errs);
    if (!errs.length) { const ss = meta.startState; out.startState = { game: ss.game, games: { us: ss.games.us, opp: ss.games.opp }, points: { us: ss.points.us, opp: ss.points.opp } }; }
  }
  return out;
}

function normGames(games, meta, errors) {
  const disc = meta.discipline;
  const out = [];
  for (const g of games) {
    if (!g || typeof g !== 'object' || !Number.isInteger(g.no) || g.no < 1 || g.no > meta.scoring.games) { errors.push(`局的編號不正確：${g?.no}`); continue; }
    if (out.some(x => x.no === g.no)) { errors.push(`第 ${g.no} 局的安排重複`); continue; }
    if (g.serveTeam != null && !TEAMS.includes(g.serveTeam)) { errors.push(`第 ${g.no} 局的發球隊不正確：${g.serveTeam}`); continue; }
    const o = { no: g.no };
    if (g.serveTeam) o.serveTeam = g.serveTeam;
    let bad = false;
    if (g.serveOrder != null) {
      o.serveOrder = {};
      for (const t of TEAMS) {
        const a = g.serveOrder[t]; if (a == null) continue;
        const ids = V.playersOf(t, disc);
        if (!Array.isArray(a) || a.length !== ids.length || [...a].sort().join() !== [...ids].sort().join()) bad = true; else o.serveOrder[t] = [...a];
      }
    }
    if (g.receive != null) {
      o.receive = {};
      for (const t of TEAMS) {
        const x = g.receive[t]; if (x == null) continue;
        const ids = V.playersOf(t, disc);
        if (!ids.includes(x.right) || !ids.includes(x.left) || (ids.length === 2 && x.right === x.left)) bad = true; else o.receive[t] = { right: x.right, left: x.left };
      }
    }
    if (bad) { errors.push(`第 ${g.no} 局的發球順序或接發站位不正確`); continue; }
    out.push(o);
  }
  const first = meta.startState?.game ?? 1;
  if (!out.some(g => g.no === first)) {
    const u = V.playersOf('Us', disc), p = V.playersOf('Opp', disc);
    out.push({ no: first, serveTeam: 'Us', serveOrder: { Us: [...u], Opp: [...p] }, receive: { Us: { right: u[0], left: u[1] ?? u[0] }, Opp: { right: p[0], left: p[1] ?? p[0] } } });
  }
  return out.sort((a, b) => a.no - b.no);
}

function normRally(r, tag, errors, disc) {
  const all = [...V.playersOf('Us', disc), ...V.playersOf('Opp', disc)];
  let override = null;
  const o = r.override;
  if (o != null) {
    if (typeof o !== 'object' || Array.isArray(o)) errors.push(`${tag} 的手動發球資訊不正確`);
    else {
      if (!K.nullOr(o.server, v => all.includes(v))) errors.push(`${tag} 的手動發球者不正確：${o.server}`);
      if (!K.nullOr(o.receiver, v => all.includes(v))) errors.push(`${tag} 的手動接發者不正確：${o.receiver}`);
      if (o.server && o.receiver && V.teamOfPlayer(o.server) === V.teamOfPlayer(o.receiver)) errors.push(`${tag} 的手動發球者與接發者是同一隊`);
      if (o.server || o.receiver) override = { server: o.server ?? null, receiver: o.receiver ?? null };
    }
  }
  if (!K.nullOr(r.serveNo, v => v === 1 || v === 2)) errors.push(`${tag} 的發球次數只能是 1 或 2：${r.serveNo}`);
  let formation = null;
  if (r.formation != null) {
    if (typeof r.formation !== 'object' || Array.isArray(r.formation)) errors.push(`${tag} 的隊形不正確`);
    else {
      for (const t of TEAMS) if (!K.nullOr(r.formation[t], v => V.FORMATIONS.includes(v))) errors.push(`${tag} 的隊形不正確：${K.cleanText(String(r.formation[t]), 20)}`);
      if (r.formation.Us || r.formation.Opp) formation = { Us: r.formation.Us ?? null, Opp: r.formation.Opp ?? null };
    }
  }
  return { override, fields: { serveNo: r.serveNo ?? null, formation } };
}
const normShot = () => ({});

/** 最後一拍 OUT／NET 時的失分原因建議：只有 1 拍且是二發 → 雙發失誤；第 2 拍 → 接發球失誤；截擊類 → 截擊失誤；其他照落點。 */
function errorReasonFor(dshots, rally) {
  const last = dshots.at(-1);
  if (dshots.length === 1 && rally?.serveNo === 2) return '雙發失誤';
  if (dshots.length === 2) return '接發球失誤';
  if (V.VOLLEYS.includes(last.type)) return '截擊失誤';
  return last.endZone === 'OUT' ? '出界' : '下網';
}

export const S = {
  id: 'soft-tennis', idPrefix: 'st', VERSION, DISCIPLINE_IDS: V.DISCIPLINE_IDS, isDoubles: V.isDoubles, playersOf: V.playersOf,
  scoreTimeline, shotTypes: V.shotTypes, END_TYPES: V.END_TYPES, errorReasons: V.errorReasons, keyPlayers: V.keyPlayers,
  suggestInitiative: V.suggestInitiative, errorReasonFor, normMeta, normGames, normRally, normShot,
  newRallyExtra: (o) => ({ serveNo: o.serveNo ?? null, formation: o.formation ?? null }),
};

/**
 * 建立一場新比賽。opts：{ discipline, scoring, title, date, event, usName, oppName, usPlayers, oppPlayers, mode, video,
 *   serveTeam, serveOrder:{Us,Opp}, receive:{Us,Opp}, startState, edited, id, now, random, demo, rallies }
 */
export function createMatch(opts = {}) {
  const disc = V.DISCIPLINE_IDS.includes(opts.discipline) ? opts.discipline : 'MD';
  const t = opts.now || new Date().toISOString();
  const players = (team, names = []) => V.playersOf(team, disc).map((id, k) => ({ id, name: names[k] ?? '', hand: 'R' }));
  const u = V.playersOf('Us', disc), p = V.playersOf('Opp', disc);
  const raw = {
    sport: 'soft-tennis', version: VERSION, id: opts.id || K.makeMatchId('st', t, opts.random), createdAt: t, updatedAt: t,
    meta: {
      title: opts.title || '', date: opts.date || '', event: opts.event || '', discipline: disc,
      scoring: { ...V.DEFAULT_SCORING, ...(opts.scoring || {}) },
      us: { name: opts.usName || '', players: players('Us', opts.usPlayers) }, opp: { name: opts.oppName || '', players: players('Opp', opts.oppPlayers) },
      video: opts.video || null, mode: opts.mode === 'rally' ? 'rally' : 'shot',
      ...(opts.startState ? { startState: opts.startState } : {}), ...(opts.edited ? { edited: true } : {}), ...(opts.demo ? { demo: true } : {}),
    },
    games: opts.games || [{ no: opts.startState?.game ?? 1, serveTeam: opts.serveTeam || 'Us',
      serveOrder: opts.serveOrder || { Us: [...u], Opp: [...p] },
      receive: opts.receive || { Us: { right: u[0], left: u[1] ?? u[0] }, Opp: { right: p[0], left: p[1] ?? p[0] } } }],
    rallies: opts.rallies || [],
  };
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
