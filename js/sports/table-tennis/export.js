// 匯出（規格 6.4）：回合總表與逐拍明細表的 CSV、JSON、文字摘要，以及 JSON 匯入。
// CSV：UTF-8 開頭加 BOM、第一列是欄位代碼、CRLF 換行；含逗號、引號、換行的值用引號包起來；
// 以 =、+、-、@ 開頭的儲存格（數字除外）前面加單引號，避免試算表當成公式。
import { shotBin, TEAM_NAME, KIND_NAME, STROKE_HAND_NAME, PHASES } from './vocab.js';
import { endZoneLabel } from './zones.js';
import { scoreTimeline, setScoreStr, scoreAfterStr, personCode, gameScores } from './rules.js';
import { deriveMatch } from './derive.js';
import { validateMatch } from './model.js';
import { computeStats } from './stats.js';
import { BOM } from '../shared/csv.js';

export { BOM };
export const RALLY_FIELDS = ['Set_Score', 'Rally_ID', 'Serve_Team', 'Server', 'Receiver', 'Serve_No', 'Total_Shots', 'Duration_Sec', 'Winner', 'End_Type', 'Error_Reason', 'Phase_Us', 'Phase_Opp', 'Win_Shot_No'];
export const RALLY_EXTRA_FIELDS = ['Game', 'Score_After', 'Kind', 'Key_Point', 'Game_Point', 'Shot_Bin', 'Start_Time', 'End_Time', 'Source', 'Note'];
export const SHOT_FIELDS = ['Rally_ID', 'Shot_No', 'Hitter', 'Hand', 'Shot_Type', 'End_Zone', 'Placement', 'Direction', 'Initiative', 'Phase', 'Distance', 'Time_Sec'];

const sec = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '');
const str = (v) => (v == null ? '' : String(v));
/** 公式開頭字元加單引號（純數字不加）。 */
/** 公式開頭字元（=、+、-、@、Tab、CR，前面有空白或換行也算）加單引號；純數字（含負數、指數）不加。 */
export const csvSafe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s.trimStart()) && !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s) ? `'${s}` : s; };
/** CSV 的一格。 */
export function csvCell(v) {
  const s = csvSafe(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(fields, rows) {
  return BOM + [fields, ...rows.map(r => fields.map(f => r[f]))].map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** 回合總表的列（整場，鍵＝欄位代碼）。 */
export function rallyRows(match) {
  const tl = scoreTimeline(match);
  return deriveMatch(match, tl).map(d => {
    const r = match.rallies[d.index], e = d.tl;
    return {
      Set_Score: setScoreStr(e), Rally_ID: r.id, Serve_Team: str(e.serveTeam), Server: personCode(e.server), Receiver: personCode(e.receiver),
      Serve_No: str(e.serveNo), Total_Shots: str(d.total), Duration_Sec: sec(d.duration),
      Winner: str(r.winner), End_Type: str(r.endType), Error_Reason: str(r.errorReason),
      Phase_Us: str(d.phases.Us), Phase_Opp: str(d.phases.Opp), Win_Shot_No: d.winShot == null ? '' : String(d.winShot + 1),
      Game: String(e.game), Score_After: scoreAfterStr(e), Kind: r.kind, Key_Point: e.isKeyPoint ? '是' : '否',
      Game_Point: e.matchPointFor ? `${e.matchPointFor}_賽末點` : e.gamePointFor ? `${e.gamePointFor}_局點` : '',
      Shot_Bin: str(shotBin(d.total)), Start_Time: sec(r.tStart), End_Time: sec(r.tEnd),
      Source: r.auto ? (Array.isArray(r.auto.autoFields) && r.auto.autoFields.length ? '自動' : '自動＋人工') : '人工', Note: str(r.note),
    };
  });
}
/** 逐拍明細表的列（整場）。 */
export function shotRows(match) {
  const rows = [];
  for (const d of deriveMatch(match)) for (const s of d.shots) {
    rows.push({
      Rally_ID: d.id, Shot_No: String(s.no), Hitter: str(s.hitterCode), Hand: str(s.hand), Shot_Type: str(s.type),
      End_Zone: endZoneLabel(s.endZone), Placement: str(s.placement), Direction: str(s.direction.v), Initiative: str(s.initiative.v),
      Phase: str(s.phase), Distance: str(s.dist), Time_Sec: sec(s.t),
    });
  }
  return rows;
}
export const ralliesCsv = (match) => toCsv([...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS], rallyRows(match));
export const shotsCsv = (match) => toCsv(SHOT_FIELDS, shotRows(match));
export const matchJson = (match) => JSON.stringify(match, null, 2);

/** 匯入 JSON 文字：{ ok, errors, warnings, match }。 */
export function parseMatchJson(text) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`不是有效的 JSON：${e.message}`], warnings: [], match: null }; }
  return validateMatch(obj);
}

const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%（${r.n}/${r.d}）${r.small ? '，樣本少' : ''}` : '—');

/** 給通訊軟體貼的文字摘要：比分、三段法重點、主要失分原因。註明是人工標記。 */
export function summaryText(match) {
  const m = match.meta;
  const st = computeStats(match);
  const usName = m.us.name || TEAM_NAME.Us, oppName = m.opp.name || TEAM_NAME.Opp;
  const lines = [];
  lines.push(`${m.title || '桌球比賽紀錄'}${m.date ? `（${m.date}）` : ''}`);
  lines.push(`${usName} vs ${oppName}　${m.edited === true ? '精華剪輯（比分未記錄）' : gameScores(match).map(g => `${g.us}-${g.opp}`).join('、') || '尚無比分'}`);
  lines.push(`回合數 ${st.overview.rallies}，平均 ${st.overview.shots.avg != null ? st.overview.shots.avg.toFixed(1) : '—'} 拍，最長 ${st.overview.shots.max ?? '—'} 拍`);
  lines.push(`我方發球輪勝率 ${pct(st.serve.win.Us)}；接發輪勝率 ${pct(st.receive.win)}`);
  lines.push(`三段法（我方得分率）：${PHASES.map(ph => `${ph} ${pct(st.phases.Us[ph].rate)}`).join('；')}`);
  const top = Object.entries(st.errorReasons).filter(([k]) => k !== '未填' && k !== '對方主動得分').sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 3);
  lines.push(`主要失分原因：${top.length ? top.map(([k, r]) => `${k} ${r.n} 次`).join('、') : '—'}`);
  lines.push('※ 以上數字來自人工標記的統計，不是自動判讀；旋轉與落點是標記者的判讀；分母小的比率僅供參考。');
  if (m.demo) lines.push('※ 這是模擬資料。');
  return lines.join('\n');
}
export { KIND_NAME, STROKE_HAND_NAME };
