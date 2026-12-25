// 跆拳道的匯出（規格第 8 節）：事件表與回合表 CSV（UTF-8、BOM、第一列欄位代碼；文字欄以 = + - @ 開頭時加單引號）、JSON、文字摘要。
import { toCsv } from '../shared/csv.js';
import { deriveEvents } from './derive.js';
import { scoreTimeline } from './rules.js';
import { computeStats } from './stats.js';
import { SIDE_NAME, METHOD_NAME } from './vocab.js';
export { matchJson, parseMatchJson } from './model.js';

export const EVENT_FIELDS = ['Round', 'Event_No', 'Video_Time', 'Round_Clock', 'Kind', 'By', 'Technique', 'Target', 'Turning', 'Points', 'Score_Chung_After', 'Score_Hong_After', 'Leg', 'Stance', 'Situation', 'Reason'];
export const EVENT_EXTRA_FIELDS = ['Diff_After', 'Lead_Change', 'Phase', 'Run', 'First_Score', 'Source', 'Ignored', 'Note'];
export const ROUND_FIELDS = ['Round', 'Golden', 'Score_Chung', 'Score_Hong', 'Gamjeom_Chung', 'Gamjeom_Hong', 'Winner', 'Method', 'Criteria', 'Duration_Sec', 'Effective_Sec'];
const sec = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '');
const str = (v) => (v == null ? '' : String(v));
export const safeText = (v) => { const s = str(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };

export function eventRows(match) {
  const { rows } = deriveEvents(match);
  return rows.map((r, i) => ({
    Round: String(r.e.round), Event_No: String(i + 1), Video_Time: sec(r.e.t), Round_Clock: sec(r.clock), Kind: r.e.kind, By: r.e.by,
    Technique: str(r.e.technique), Target: str(r.e.target), Turning: r.e.turning == null ? '' : r.e.turning ? '1' : '0', Points: String(r.points),
    Score_Chung_After: String(r.x.scoreAfter.chung), Score_Hong_After: String(r.x.scoreAfter.hong), Leg: str(r.e.leg), Stance: str(r.e.stance), Situation: str(r.e.situation), Reason: str(r.e.reason),
    Diff_After: String(r.diffAfter), Lead_Change: r.leadChange ? '1' : '0', Phase: str(r.phase), Run: str(r.run), First_Score: r.firstScore ? '1' : '0', Source: str(r.source),
    Ignored: r.ignored ? '1' : '0', Note: safeText(r.e.note),
  }));
}
export function roundRows(match) {
  return scoreTimeline(match).rounds.filter(r => r.played || r.over).map(r => ({
    Round: String(r.no), Golden: r.golden ? '1' : '0', Score_Chung: String(r.score.chung), Score_Hong: String(r.score.hong), Gamjeom_Chung: String(r.gamjeom.chung), Gamjeom_Hong: String(r.gamjeom.hong),
    Winner: str(r.winner), Method: str(r.method), Criteria: str(r.criteria), Duration_Sec: sec(r.durationSec), Effective_Sec: sec(r.effectiveSec),
  }));
}
export const eventsCsv = (m) => toCsv([...EVENT_FIELDS, ...EVENT_EXTRA_FIELDS], eventRows(m));
export const roundsCsv = (m) => toCsv(ROUND_FIELDS, roundRows(m));

export function summaryText(match) {
  const m = match.meta, tl = scoreTimeline(match), st = computeStats(match);
  const nm = (s) => m[s].name || SIDE_NAME[s];
  const lines = [`${m.title || '跆拳道比賽紀錄'}${m.date ? `（${m.date}）` : ''}${m.division ? `　${m.division}` : ''}`];
  lines.push(`青方 ${nm('chung')} vs 紅方 ${nm('hong')}`);
  for (const r of tl.rounds.filter(r => r.played || r.over)) lines.push(`第 ${r.no} 回合${r.golden ? '（黃金回合）' : ''}：${r.score.chung}-${r.score.hong}${r.winner ? `，${SIDE_NAME[r.winner]}勝（${METHOD_NAME[r.method] || r.method}）` : r.needsDecision ? '，需要判定' : ''}`);
  if (tl.result) lines.push(`結果：${SIDE_NAME[tl.result.winner]}勝（${METHOD_NAME[tl.result.method] || tl.result.method}）`);
  for (const s of ['chung', 'hong']) { const x = st.sources[s]; lines.push(`${SIDE_NAME[s]}得分來源：正拳 ${x.punch.pts}、軀幹 ${x.trunk.pts}、軀幹轉身 ${x.trunkTurn.pts}、頭部 ${x.head.pts}、頭部轉身 ${x.headTurn.pts}、對方減分 ${x.gamjeom.pts}、修正 ${x.adjust.pts}；被判減分 ${st.gamjeom[s].ids.length} 次`); }
  lines.push('※ 以上是人工標記的紀錄，不代表正式成績；本工具不判定踢擊是否有效。');
  if (m.demo) lines.push('※ 這是模擬資料。');
  return lines.join('\n');
}
