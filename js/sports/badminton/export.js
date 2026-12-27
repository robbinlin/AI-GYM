// 匯出（規格 5.3、5.4、6.4）：回合總表與逐拍明細表的一列、兩份 CSV、JSON、文字摘要，以及 JSON 匯入。
// CSV：UTF-8 開頭加 BOM（試算表才認得中文）、第一列是欄位代碼、逗號分隔、CRLF 換行，
// 含逗號、引號或換行的值用引號包起來（引號寫成兩個）。
import { isDoubles, shotBin, TEAM_NAME } from './vocab.js';
import { endZoneLabel } from './zones.js';
import { scoreTimeline, setScoreStr, scoreAfterStr, serverInfoStr, receiverInfoStr, gameScores } from './rules.js';
import { deriveMatch, deriveRally } from './derive.js';
import { validateMatch } from './model.js';
import { computeStats } from './stats.js';

/** 回合總表的欄位：使用者給的 12 個，再接附加欄位。 */
export const RALLY_FIELDS = ['Set_Score', 'Rally_ID', 'Serve_Team', 'Server_Info', 'Total_Shots', 'Duration_Sec', 'Rally_Pattern', 'Transition_Cnt', 'Winner', 'End_Type', 'Error_Reason', 'Key_Player'];
export const RALLY_EXTRA_FIELDS = ['Game', 'Score_After', 'Receiver', 'Key_Point', 'Shot_Bin', 'Targeted_Us', 'Targeted_Opp', 'Start_Time', 'End_Time', 'Note'];
/** 逐拍明細表的欄位。 */
export const SHOT_FIELDS = ['Rally_ID', 'Shot_No', 'Hitter', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Direction', 'Initiative', 'Formation'];
export const SHOT_EXTRA_FIELDS = ['Time_Sec'];

/** 秒數：最多兩位小數，去掉多餘的 0；缺資料為空字串。 */
const sec = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '');
const str = (v) => (v == null ? '' : String(v));
/** 被針對欄：連續擊球達門檻時寫「球員×拍數」，否則空白。 */
const targetedStr = (t) => (t && t.targeted ? `${t.player}×${t.run}` : '');

/** 由 deriveRally 的結果組出回合總表的一列與每個欄位的來源（'manual'｜'auto'｜null）。 */
function rowFromDerived(match, d) {
  const r = match.rallies[d.index];
  const e = d.tl;
  const row = {
    Set_Score: setScoreStr(e), Rally_ID: r.id, Serve_Team: e.serveTeam, Server_Info: serverInfoStr(e),
    Total_Shots: str(d.total), Duration_Sec: sec(d.duration), Rally_Pattern: str(d.pattern.v), Transition_Cnt: d.shots.length ? String(d.transitions.count) : '',
    Winner: str(d.winner.v), End_Type: str(d.endType.v), Error_Reason: str(d.errorReason.v), Key_Player: str(d.keyPlayer.v),
    Game: String(e.game), Score_After: scoreAfterStr(e), Receiver: receiverInfoStr(e), Key_Point: e.isKeyPoint ? '是' : '否',
    Shot_Bin: str(shotBin(d.total)), Targeted_Us: targetedStr(d.targeted?.Us), Targeted_Opp: targetedStr(d.targeted?.Opp),
    Start_Time: sec(r.tStart), End_Time: sec(r.tEnd), Note: str(r.note),
  };
  const src = {
    Serve_Team: e.overridden ? 'manual' : 'auto', Server_Info: e.overridden ? 'manual' : 'auto',
    Total_Shots: d.shots.length ? 'auto' : d.total != null ? 'manual' : null,
    Rally_Pattern: d.pattern.src, Winner: d.winner.src, End_Type: d.endType.src, Error_Reason: d.errorReason.src, Key_Player: d.keyPlayer.src,
  };
  return { row, src };
}

/** 回合總表第 i 列（鍵＝欄位代碼，值都是字串）與各欄的來源。 */
export function rallyRowWithSource(match, i) {
  const tl = scoreTimeline(match);
  return rowFromDerived(match, deriveRally(match, i, tl[i]));
}
/** 回合總表第 i 列（鍵＝欄位代碼）。要整場的列請用 rallyRows（只算一次時間線）。 */
export const rallyRow = (match, i) => rallyRowWithSource(match, i).row;
export const rallyRows = (match) => deriveMatch(match).map(d => rowFromDerived(match, d).row);

/** 逐拍明細表的列（整場）。單打的 Formation 一律空白。 */
export function shotRows(match) {
  const dbl = isDoubles(match.meta.discipline);
  const rows = [];
  for (const d of deriveMatch(match)) for (const s of d.shots) {
    rows.push({
      Rally_ID: d.id, Shot_No: String(s.no), Hitter: s.hitter, Start_Zone: str(s.startZone), End_Zone: endZoneLabel(s.endZone),
      Shot_Type: str(s.type), Direction: str(s.direction), Initiative: str(s.initiative), Formation: dbl ? str(s.formation) : '',
      Time_Sec: sec(s.t),
    });
  }
  return rows;
}

/** CSV 的一格：含逗號、引號、換行時用引號包起來。 */
export function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const BOM = '\uFEFF';
export function toCsv(fields, rows) {
  return BOM + [fields, ...rows.map(r => fields.map(f => r[f]))].map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
export const ralliesCsv = (match) => toCsv([...RALLY_FIELDS, ...RALLY_EXTRA_FIELDS], rallyRows(match));
export const shotsCsv = (match) => toCsv([...SHOT_FIELDS, ...SHOT_EXTRA_FIELDS], shotRows(match));

/** 整份紀錄的 JSON（存檔與匯出共用）。 */
export const matchJson = (match) => JSON.stringify(match, null, 2);

/** 匯入 JSON 文字：{ ok, errors, match }。解析失敗、資料不對或版本較新都會 ok:false 並說明原因。 */
export function parseMatchJson(text) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`不是有效的 JSON：${e.message}`], match: null }; }
  return validateMatch(obj);
}

const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%（${r.n}/${r.d}）${r.small ? '，樣本少' : ''}` : '—');

/** 給通訊軟體貼的文字摘要：比分、勝率重點、最主要的三個失分原因。註明是人工標記的統計。 */
export function summaryText(match) {
  const m = match.meta;
  const st = computeStats(match);
  const usName = m.us.name || TEAM_NAME.Us, oppName = m.opp.name || TEAM_NAME.Opp;
  const lines = [];
  lines.push(`${m.title || '羽球比賽紀錄'}${m.date ? `（${m.date}）` : ''}`);
  lines.push(`${usName} vs ${oppName}　${m.edited === true ? '精華剪輯（比分未記錄）' : gameScores(match).map(g => `${g.us}-${g.opp}`).join('、') || '尚無比分'}`);
  lines.push(`回合數 ${st.overview.rallies}，平均 ${st.overview.shots.avg != null ? st.overview.shots.avg.toFixed(1) : '—'} 拍，最長 ${st.overview.shots.max ?? '—'} 拍`);
  lines.push(`我方發球局勝率 ${pct(st.serveWin.Us)}；接發局勝率 ${pct(st.serveWin.Opp)}`);
  lines.push(`關鍵分勝率 ${pct(st.keyPoint.key.win)}；非關鍵分 ${pct(st.keyPoint.other.win)}`);
  const w = st.overview.won, l = st.overview.lost;
  lines.push(`我方得分 ${w.total}：主動得分 ${w['主動得分']}、對方受迫失誤 ${w['對方受迫失誤']}、對方非受迫失誤 ${w['對方非受迫失誤']}`);
  lines.push(`我方失分 ${l.total}：對方主動得分 ${l['對方主動得分']}、我方受迫失誤 ${l['我方受迫失誤']}、我方非受迫失誤 ${l['我方非受迫失誤']}`);
  const top = Object.entries(st.errorReasons).filter(([k]) => k !== '未填' && k !== '對方主動得分').sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 3);
  lines.push(`主要失分原因：${top.length ? top.map(([k, r]) => `${k} ${r.n} 次`).join('、') : '—'}`);
  lines.push('※ 以上數字來自人工標記的統計，不是自動判讀；分母小的比率僅供參考。');
  if (m.demo) lines.push('※ 這是模擬資料。');
  return lines.join('\n');
}

// ---------- 回合面板與運科數據（docs/badminton/SCIENCE_SPEC.md A.3、A.6；只加不改，上面兩份 CSV 的輸出不變） ----------
import { shotIntervals } from './sci-trail.js';
import { hitSrcOf } from './sci-footwork.js';
import { jumpHeightOf } from './sci-jump.js';
/** 逐拍明細表加兩欄（附加在最後，既有欄位順序不動）：擊球間隔（秒）、擊球時刻的來源（frame｜key｜audio｜pose）。 */
export const SHOT_SCI_FIELDS = ['Interval_Sec', 'Time_Src'];
export function shotSciRows(match) {
  const base = shotRows(match);
  const extra = [];
  match.rallies.forEach((r, i) => { const iv = shotIntervals(match, i); r.shots.forEach((s, k) => extra.push({ Interval_Sec: iv[k]?.interval?.show ? String(Math.round(iv[k].interval.value * 100) / 100) : '', Time_Src: Number.isFinite(s.t) ? hitSrcOf(s) : '' })); });
  return base.map((row, k) => ({ ...row, ...extra[k] }));
}
export const shotsSciCsv = (match) => toCsv([...SHOT_FIELDS, ...SHOT_EXTRA_FIELDS, ...SHOT_SCI_FIELDS], shotSciRows(match));
/**
 * 細看的事件表：每一跳、每一次跨步一列（候選也列出，Status：Auto＝自動、還沒確認；Confirmed；Rejected）。遠端球員本來就沒有事件（不細看）。
 * 高度、步幅只寫在確認過的列（沒確認的是候選，實拍檢查的誤報多）；高度是介面上的主數字（≤ 30 fps 一律滯空法，兩法不一致時也用滯空法，Methods_Agree＝no）。
 */
export const EVENT_FIELDS = ['Kind', 'Rally_ID', 'Player', 'Time_Sec', 'End_Sec', 'Flight_Sec', 'Height_cm', 'Height_SD_cm', 'Height_Method', 'Methods_Agree', 'Bent_Landing', 'Jump_Smash', 'Shot_No', 'Stride_m', 'Hip_Drop_cm', 'Front_Court', 'Source', 'Status'];
export function eventRows(match) {
  const sci = match.sci; if (!sci) return [];
  const n2 = (v, k = 100) => (Number.isFinite(v) ? String(Math.round(v * k) / k) : '');
  const status = (e) => (e.ok === true ? 'Confirmed' : e.ok === false ? 'Rejected' : 'Auto');
  const rows = [];
  for (const e of sci.jumps) {
    const H = jumpHeightOf(e, e.fps || sci.fps), ok = e.ok === true && H.main.show;
    rows.push({ Kind: 'jump', Rally_ID: e.rally, Player: e.player, Time_Sec: n2(e.tTo, 1000), End_Sec: n2(e.tLand, 1000), Flight_Sec: n2(e.tf, 1000), Height_cm: ok ? n2(H.main.value * 100, 10) : '', Height_SD_cm: ok ? n2(H.main.err * 100, 10) : '', Height_Method: ok ? H.method : '', Methods_Agree: ok && H.hip.show ? (H.inconsistent ? 'no' : 'yes') : '', Bent_Landing: e.bent ? 'yes' : '', Jump_Smash: e.smash ? 'yes' : '', Shot_No: e.shotNo ?? '', Stride_m: '', Hip_Drop_cm: '', Front_Court: '', Source: e.src, Status: status(e) });
  }
  for (const e of sci.lunges) { const ok = e.ok === true; rows.push({ Kind: 'lunge', Rally_ID: e.rally, Player: e.player, Time_Sec: n2(e.t, 1000), End_Sec: '', Flight_Sec: '', Height_cm: '', Height_SD_cm: '', Height_Method: '', Methods_Agree: '', Bent_Landing: '', Jump_Smash: '', Shot_No: e.shotNo ?? '', Stride_m: ok ? n2(e.stride) : '', Hip_Drop_cm: ok ? n2(e.hipDrop * 100, 10) : '', Front_Court: Number.isFinite(e.netDist) && e.netDist <= 3 ? 'yes' : '', Source: e.src, Status: status(e) }); }
  return rows.sort((a, b) => Number(a.Time_Sec) - Number(b.Time_Sec));
}
export const eventsCsv = (match) => toCsv(EVENT_FIELDS, eventRows(match));
