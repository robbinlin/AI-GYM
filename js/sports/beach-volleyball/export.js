// 沙灘排球記分表的匯出（docs/beach-volleyball/SPEC.md 6.3）：CSV（UTF-8 加 BOM）、JSON、文字摘要。純函式。
import { toCsv } from '../shared/csv.js';
import { scoreTimeline, timelineIssues } from './rules.js';
import { validateMatch, playerName, teamName } from './model.js';
import { computeStats } from './stats.js';

export const RALLY_FIELDS = ['Set', 'Score_Before', 'Rally_ID', 'Serve_Team', 'Server', 'Receiver', 'Winner', 'Sideout', 'End_Type', 'Attacker', 'Attack_Kind', 'Attack_Dir', 'Serve_Kind', 'Us_Side', 'Switch_After', 'Duration_Sec'];
export const RALLY_EXTRA_FIELDS = ['Score_After', 'Set_Point', 'Match_Point', 'Start_Time', 'End_Time', 'Source', 'Note'];
const SIDE_NAME = { left: '左', right: '右', near: '近端', far: '遠端' };
const yn = (b) => (b ? 'Y' : 'N');
/** 試算表公式注入防護：使用者輸入的文字若以 = + - @ Tab CR 開頭，前面加一個 '，Excel／Numbers 就當成文字。
 *  只用在名稱、備註這類使用者打的字；比分、時間等程式產生的欄位不經過這裡。共用的 csvCell 沒有這個防護（見 PLATFORM_REQUESTS.md）。 */
export const safeText = (v) => { const t = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; };
const sc = (s, known) => (known ? `${s.us}-${s.opp}` : '');
const t2 = (v) => (v == null ? '' : v.toFixed(2));

export function rallyRows(match) {
  const tl = scoreTimeline(match);
  return match.rallies.map((r, i) => {
    const d = tl[i];
    return {
      Set: d.set, Score_Before: sc(d.scoreBefore, d.scoreKnown), Rally_ID: r.id,
      Serve_Team: safeText(teamName(match, d.serveTeam)), Server: d.server ? safeText(playerName(match, d.server)) : '', Receiver: r.receiver ? safeText(playerName(match, r.receiver)) : '',
      Winner: r.kind === 'replay' ? '重打' : safeText(teamName(match, r.winner)), Sideout: d.counted ? yn(d.isSideout) : '', End_Type: r.endType ?? '',
      Attacker: r.attacker ? safeText(playerName(match, r.attacker)) : '', Attack_Kind: r.attackKind ?? '', Attack_Dir: r.attackDir ?? '', Serve_Kind: r.serveKind ?? '',
      Us_Side: SIDE_NAME[d.usSide] ?? '', Switch_After: yn(d.switchAfter),
      Duration_Sec: r.tStart != null && r.tEnd != null ? (r.tEnd - r.tStart).toFixed(1) : '',
      Score_After: sc(d.scoreAfter, d.scoreKnown), Set_Point: d.setPointFor ? (d.setPointFor === 'both' ? '雙方' : safeText(teamName(match, d.setPointFor))) : '',
      Match_Point: d.matchPointFor ? (d.matchPointFor === 'both' ? '雙方' : safeText(teamName(match, d.matchPointFor))) : '',
      Start_Time: t2(r.tStart), End_Time: t2(r.tEnd), Source: r.auto ? '自動' : '人工', Note: safeText(r.note ?? ''),
    };
  });
}
export const ralliesCsv = (match) => toCsv([...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS], rallyRows(match));
export const matchJson = (match) => JSON.stringify(match, null, 2);

/** 匯入 JSON 文字：{ ok, errors, match } */
export function parseMatchJson(text) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`不是有效的 JSON：${e.message}`], match: null }; }
  return validateMatch(obj);
}

const pct = (r) => (r && r.d ? `${Math.round(100 * r.p)}%（${r.n}/${r.d}${r.small ? '，樣本少' : ''}）` : '—');

/** 文字摘要：比分、雙方接發球輪得分率、每位球員的進攻效率；註明是人工標記。 */
export function summaryText(match) {
  const s = computeStats(match);
  const lines = [];
  lines.push(`${match.meta.title || '沙灘排球'}：${teamName(match, 'Us')} 對 ${teamName(match, 'Opp')}`);
  lines.push('各局：' + (s.overview.setScores.map(x => `${x.us}-${x.opp}`).join('、') || '尚未記分'));
  lines.push(`接發球輪得分率：${teamName(match, 'Us')} ${pct(s.sideout.Us.team)}；${teamName(match, 'Opp')} ${pct(s.sideout.Opp.team)}`);
  for (const [p, a] of Object.entries(s.attack)) if (a.attempts) lines.push(`${playerName(match, p)} 進攻 ${a.attempts} 次，得分 ${a.kills.n}、失誤 ${a.errors.n}、被攔 ${a.blocked.n}，效率 ${a.efficiency.toFixed(2)}${a.small ? '（樣本少）' : ''}`);
  const issues = timelineIssues(match);
  if (issues.length) lines.push(`注意：紀錄有 ${issues.length} 處可能不一致。`);
  lines.push('以上由人工標記的回合推算。');
  return lines.join('\n');
}
