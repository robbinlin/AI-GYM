// 軟式網球的匯出（規格 3.6）：回合總表、逐拍明細表（CSV：UTF-8＋BOM、第一列欄位代碼）、JSON、文字摘要。
import { toCsv } from '../shared/csv.js';
import { endZoneLabel } from '../shared/tagging-zones.js';
import { sec, str, safeText, matchJson as kitJson } from './kit.js';
import { deriveMatch } from './derive.js';
import { gameScores, scoringOf } from './rules.js';
import { computeStats } from './stats.js';
import { parseMatchJson as parse } from './model.js';

export const RALLY_FIELDS = ['Game_No', 'Game_Score', 'Games_Score', 'Rally_ID', 'Serve_Team', 'Server', 'Serve_Court', 'Serve_No', 'Receiver', 'Total_Shots', 'Duration_Sec', 'Winner', 'End_Type', 'Error_Reason', 'Key_Player'];
// 最後四欄是這一分之前的局分與局數（純數字）：試算表會把 Game_Score 這種「4-2」當成日期，要計算時用這四欄。
export const RALLY_EXTRA_FIELDS = ['Final_Game', 'Game_Point', 'Match_Point', 'Formation_Us', 'Formation_Opp', 'Start_Time', 'End_Time', 'Note', 'Points_Us_Before', 'Points_Opp_Before', 'Games_Us_Before', 'Games_Opp_Before'];
export const SHOT_FIELDS = ['Rally_ID', 'Shot_No', 'Hitter', 'Role', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Hand', 'Direction', 'Initiative', 'Time_Sec'];
const COURT = { right: '右', left: '左' };
const code = (team, p) => (team && p ? `${team}_${p}` : '');

export function rallyRows(match) {
  return deriveMatch(match).map(d => {
    const r = match.rallies[d.index], e = d.tl;
    // 得分方只寫使用者按下的（程式的建議不算）；結局、原因、責任人在得分方確定後才寫建議值
    const ok = r.kind !== 'let' && !!r.winner;
    const n = (v) => (e.scoreKnown ? String(v) : '');
    return {
      Game_No: String(e.game), Game_Score: e.scoreKnown ? `${e.pointsBefore.us}-${e.pointsBefore.opp}` : '', Games_Score: e.scoreKnown ? `${e.gamesBefore.us}-${e.gamesBefore.opp}` : '',
      Rally_ID: r.id, Serve_Team: str(e.serveTeam), Server: code(e.serveTeam, e.server), Serve_Court: COURT[e.serveCourt] || '', Serve_No: str(r.serveNo),
      Receiver: code(e.receiverTeam, e.receiver), Total_Shots: str(d.total), Duration_Sec: sec(d.duration), Winner: str(r.kind === 'let' ? null : r.winner),
      End_Type: str(ok ? d.endType.v : r.endType), Error_Reason: str(ok ? d.errorReason.v : r.errorReason), Key_Player: str(ok ? d.keyPlayer.v : r.keyPlayer),
      Final_Game: e.isFinalGame ? '1' : '0', Game_Point: str(e.gamePointFor), Match_Point: str(e.matchPointFor),
      Formation_Us: str(d.formation.Us.v), Formation_Opp: str(d.formation.Opp.v), Start_Time: sec(r.tStart), End_Time: sec(r.tEnd), Note: safeText(r.note),
      Points_Us_Before: n(e.pointsBefore.us), Points_Opp_Before: n(e.pointsBefore.opp), Games_Us_Before: n(e.gamesBefore.us), Games_Opp_Before: n(e.gamesBefore.opp),
    };
  });
}
export function shotRows(match) {
  const rows = [];
  for (const d of deriveMatch(match)) for (const s of d.shots) rows.push({
    Rally_ID: d.id, Shot_No: String(s.no), Hitter: s.hitter, Role: str(s.role), Start_Zone: str(s.startZone), End_Zone: endZoneLabel(s.endZone),
    Shot_Type: str(s.type), Hand: str(s.hand), Direction: str(s.direction), Initiative: str(s.initiative), Time_Sec: sec(s.t),
  });
  return rows;
}
export const ralliesCsv = (match) => toCsv([...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS], rallyRows(match));
export const shotsCsv = (match) => toCsv(SHOT_FIELDS, shotRows(match));
export const matchJson = kitJson;
export const parseMatchJson = parse;

const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%（${r.n}/${r.d}）${r.small ? '，樣本少' : ''}` : '—');
export function summaryText(match) {
  const m = match.meta, st = computeStats(match), sc = scoringOf(match);
  const lines = [];
  lines.push(`${m.title || '軟式網球比賽紀錄'}${m.date ? `（${m.date}）` : ''}`);
  lines.push(`${m.us.name || '我方'} vs ${m.opp.name || '對方'}　${m.edited ? '精華剪輯（比分未記錄）' : gameScores(match).map(g => `${g.us}-${g.opp}`).join('、') || '尚無比分'}`);
  lines.push(`計分：${sc.games} 局制、決勝局${sc.finalGame === 'tiebreak7' ? ' 7 分' : '照一般局'}`);
  lines.push(`總分 ${st.overview.points}（我方 ${st.overview.won}、對方 ${st.overview.lost}）`);
  lines.push(`一發進球率 ${pct(st.serve.firstIn)}；一發得分率 ${pct(st.serve.firstWin)}；二發得分率 ${pct(st.serve.secondWin)}；雙發失誤 ${st.serve.doubleFaults.Us.length}`);
  lines.push(`局點得分率 ${pct(st.key.gamePoint)}；平分後 ${pct(st.key.deuce)}`);
  lines.push('※ 以上數字來自人工標記，不是自動判讀；分母小的比率僅供參考。');
  if (m.demo) lines.push('※ 這是模擬資料。');
  return lines.join('\n');
}
