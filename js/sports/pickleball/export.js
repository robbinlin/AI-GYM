// 匹克球的匯出（規格 4.9）：回合總表、逐拍明細表（CSV：UTF-8＋BOM、第一列欄位代碼）、JSON、文字摘要。
import { toCsv } from '../shared/csv.js';
import { endZoneLabel } from '../shared/tagging-zones.js';
import { sec, str, safeText, matchJson as kitJson } from './kit.js';
import { deriveMatch } from './derive.js';
import { gameScores, scoreAfterStr, scoringOf } from './rules.js';
import { computeStats } from './stats.js';
import { parseMatchJson as parse } from './model.js';

export const RALLY_FIELDS = ['Game_No', 'Call', 'Rally_ID', 'Serve_Team', 'Server', 'Server_No', 'Serve_Court', 'Receiver', 'Total_Shots', 'Duration_Sec', 'Winner', 'Point_Scored', 'Side_Out', 'End_Type', 'Error_Reason', 'Key_Player'];
// 最後兩欄是這一分之前的比分（純數字）：試算表會把 Call、Score_After 這種「4-2」當成日期，要計算時用這兩欄。
export const RALLY_EXTRA_FIELDS = ['Score_After', 'Game_Point', 'Third_Shot', 'Kitchen_Arrival_Us', 'Kitchen_Arrival_Opp', 'Start_Time', 'End_Time', 'Note', 'Score_Us_Before', 'Score_Opp_Before'];
export const SHOT_FIELDS = ['Rally_ID', 'Shot_No', 'Hitter', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Contact', 'Hand', 'Direction', 'Initiative', 'Time_Sec'];
const COURT = { right: '右', left: '左' };

export function rallyRows(match) {
  return deriveMatch(match).map(d => {
    const r = match.rallies[d.index], e = d.tl;
    const code = (team, p) => (team && p ? `${team}_${p}` : '');
    // 得分方只寫使用者按下的（程式的建議不算）；結局、原因、責任人在得分方確定後才寫建議值
    const ok = r.kind !== 'let' && !!r.winner;
    return {
      Game_No: String(e.game), Call: r.kind === 'let' ? '重打' : str(e.callBefore), Rally_ID: r.id, Serve_Team: str(e.serveTeam), Server: code(e.serveTeam, e.server),
      Server_No: str(e.serverNo), Serve_Court: COURT[e.serveCourt] || '', Receiver: code(e.receiverTeam, e.receiver), Total_Shots: str(d.total), Duration_Sec: sec(d.duration),
      Winner: str(r.kind === 'let' ? null : r.winner), Point_Scored: str(e.pointScored), Side_Out: e.complete && r.kind !== 'let' ? (e.sideOutAfter ? '1' : '0') : '',
      End_Type: str(ok ? d.endType.v : r.endType), Error_Reason: str(ok ? d.errorReason.v : r.errorReason), Key_Player: str(ok ? d.keyPlayer.v : r.keyPlayer),
      Score_After: scoreAfterStr(e), Game_Point: str(e.gamePointFor), Third_Shot: str(d.thirdShot),
      Kitchen_Arrival_Us: str(d.kitchen.Us), Kitchen_Arrival_Opp: str(d.kitchen.Opp), Start_Time: sec(r.tStart), End_Time: sec(r.tEnd), Note: safeText(r.note),
      Score_Us_Before: e.scoreKnown ? String(e.scoreBefore.us) : '', Score_Opp_Before: e.scoreKnown ? String(e.scoreBefore.opp) : '',
    };
  });
}
export function shotRows(match) {
  const rows = [];
  for (const d of deriveMatch(match)) for (const s of d.shots) rows.push({
    Rally_ID: d.id, Shot_No: String(s.no), Hitter: s.hitter, Start_Zone: str(s.startZone), End_Zone: endZoneLabel(s.endZone), Shot_Type: str(s.type),
    Contact: str(s.raw?.contact), Hand: str(s.hand), Direction: str(s.direction), Initiative: str(s.initiative), Time_Sec: sec(s.t),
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
  const us = m.us.name || '我方', opp = m.opp.name || '對方';
  const lines = [];
  lines.push(`${m.title || '匹克球比賽紀錄'}${m.date ? `（${m.date}）` : ''}`);
  lines.push(`${us} vs ${opp}　${m.edited ? '精華剪輯（比分未記錄）' : gameScores(match).map(g => `${g.us}-${g.opp}`).join('、') || '尚無比分'}`);
  lines.push(`計分：${sc.mode === 'sideout' ? '發球方得分制' : '每球得分制'}、每局 ${sc.points} 分、${sc.bestOf} 局制`);
  lines.push(`回合數 ${st.overview.rallies}，換發球權 ${st.overview.sideOuts} 次，平均 ${st.overview.shots.avg != null ? st.overview.shots.avg.toFixed(1) : '—'} 拍`);
  lines.push(`我方發球時的回合勝率 ${pct(st.serve.winServing)}；接發時 ${pct(st.serve.winReceiving)}`);
  lines.push(`接發方先到網前的比例 ${pct(st.kitchen.receiverFirst)}`);
  lines.push('※ 以上數字來自人工標記，不是自動判讀；分母小的比率僅供參考。');
  if (m.demo) lines.push('※ 這是模擬資料。');
  return lines.join('\n');
}
