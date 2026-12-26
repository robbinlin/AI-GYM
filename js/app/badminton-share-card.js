// 羽球總結卡：一張 1080×1350 的 PNG（手機直式貼文的比例），內容來自核心的 summaryCardData。
// 畫在 canvas 上：比賽名稱與日期、各局比分、每位球員的擊球與球種群組、兩隊的球種分布、最長回合、回合數，以及一行如實的說明。
// 下載或用系統的分享（Web Share API，可以分享檔案時）。
import { summaryCardData, fileBase } from '../sports/badminton/share.js';
import { SHOT_GROUPS } from '../sports/badminton/stats.js';
import { TEAM_COLOR, PLAYER_COLOR, h } from './badminton-dom.js';
import { FONT_BODY, FONT_NUM, drawMixBars, mixRows, shortEst } from './badminton-share.js';
import { badmintonLoad } from '../sports/badminton/load.js';

export const CARD_W = 1080, CARD_H = 1350;
const BG = '#081017', PANEL = '#0E1A24', PANEL2 = '#132331', LINE = '#1D3243', INK = '#DCE8EE', MUTED = '#8FA6B3', CYAN = '#5FE3F0', WARN = '#FFC857';
/** 表格的群組欄（「其他」不放進表格，算在擊球數裡）。 */
const COLS = SHOT_GROUPS.filter(g => g.id !== 'other');

const short = (s, n) => ([...String(s)].length > n ? [...String(s)].slice(0, n).join('') + '…' : String(s));
function rr(g, x, y, w, hh, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
/** 一行放不下時依字寬斷行（中文逐字），最多 maxLines 行，最後一行放不下加「…」。 */
function wrapText(g, text, maxW, maxLines) {
  const chars = [...String(text)], lines = [];
  let cur = '';
  for (const c of chars) {
    if (g.measureText(cur + c).width > maxW && cur) { lines.push(cur); cur = c; if (lines.length === maxLines) break; }
    else cur += c;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  const used = lines.join('').length;
  if (used < chars.length && lines.length) { let l = lines.at(-1); while (l && g.measureText(l + '…').width > maxW) l = l.slice(0, -1); lines[lines.length - 1] = l + '…'; }
  return lines;
}

/** 畫總結卡，回傳 canvas（1080×1350）。 */
export function renderSummaryCard(match, opts = {}) {
  const d = summaryCardData(match);
  // 外部負荷（規格 A.4、B.5）：自動分析而且有校正資訊的比賽才有；移動只算近端時段，工作：休息是整場
  const L = match.track?.load ? badmintonLoad(match) : null;
  const c = opts.canvas || document.createElement('canvas');
  c.width = CARD_W; c.height = CARD_H;
  const g = c.getContext('2d');
  // 底：深色、兩角淡淡的隊色光暈
  g.fillStyle = BG; g.fillRect(0, 0, CARD_W, CARD_H);
  for (const [x, y, col] of [[CARD_W, 0, 'rgba(95,227,240,0.10)'], [0, 0, 'rgba(255,122,89,0.10)']]) {
    const gr = g.createRadialGradient(x, y, 0, x, y, 700); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(8,16,23,0)');
    g.fillStyle = gr; g.fillRect(0, 0, CARD_W, CARD_H);
  }
  const X = 64, W = CARD_W - 128;
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  // 小標：賽別・日期・賽事
  let y = 96;
  g.font = `600 28px ${FONT_BODY}`; g.fillStyle = CYAN;
  g.fillText(short([d.discipline, d.date, d.event].filter(Boolean).join('・'), 34), X, y);
  // 標題（最多兩行）
  g.font = `700 52px ${FONT_BODY}`; g.fillStyle = INK;
  let lines = wrapText(g, d.title || '比賽總結', W, 1);
  // 標題一行放不下：字縮小、改成兩行，下面各區塊也排緊一點，讓球種分布保有足夠的高度
  const compact = [...(d.title || '')].length > 0 && g.measureText(d.title).width > W;
  if (compact) { g.font = `700 42px ${FONT_BODY}`; lines = wrapText(g, d.title, W, 2); }
  for (const l of lines) { y += compact ? 54 : 66; g.fillText(l, X, y); }
  y += compact ? 28 : 36;
  // 兩隊與局數
  const boxH = 214;
  g.fillStyle = PANEL; rr(g, X, y, W, boxH, 22); g.fill();
  g.strokeStyle = LINE; g.lineWidth = 2; rr(g, X, y, W, boxH, 22); g.stroke();
  const cy = y + 78;
  g.font = `700 40px ${FONT_BODY}`; g.textBaseline = 'middle';
  g.fillStyle = TEAM_COLOR.Us; g.textAlign = 'left'; g.fillText(short(d.us, 8), X + 36, cy);
  g.fillStyle = TEAM_COLOR.Opp; g.textAlign = 'right'; g.fillText(short(d.opp, 8), X + W - 36, cy);
  g.textAlign = 'center';
  if (d.edited) {
    // 精華剪輯：比分與局數都沒有記錄，不畫推不出來的數字
    g.font = `600 30px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText('精華剪輯', X + W / 2, cy + 4);
  } else {
    g.font = `700 76px ${FONT_NUM}`; g.fillStyle = INK;
    g.fillText(`${d.gamesWon.us} : ${d.gamesWon.opp}`, X + W / 2, cy + 4);
    g.font = `500 22px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText('局數', X + W / 2, cy - 54);
  }
  // 各局比分
  const games = d.games.length ? d.games : [{ game: d.startScore?.game ?? 1, us: d.startScore?.us ?? 0, opp: d.startScore?.opp ?? 0, complete: false }];
  const gw = Math.min(250, (W - 72) / games.length);
  games.forEach((gm, i) => {
    const gx = X + W / 2 - (gw * games.length) / 2 + i * gw;
    g.fillStyle = PANEL2; rr(g, gx + 8, y + 132, gw - 16, 46, 23); g.fill();
    g.font = `500 22px ${FONT_BODY}`; g.fillStyle = MUTED; g.textAlign = 'left'; g.fillText(`第${gm.game}局`, gx + 26, y + 155);
    if (gm.known === false) { g.textAlign = 'right'; g.fillText('比分未記錄', gx + gw - 26, y + 155); return; }
    g.font = `700 28px ${FONT_NUM}`; g.textAlign = 'right';
    g.fillStyle = gm.us > gm.opp ? TEAM_COLOR.Us : INK; const opS = String(gm.opp); g.fillText(`${gm.us}`, gx + gw - 26 - g.measureText(` – ${opS}`).width, y + 156);
    g.fillStyle = MUTED; g.fillText(' – ', gx + gw - 26 - g.measureText(opS).width, y + 156);
    g.fillStyle = gm.opp > gm.us ? TEAM_COLOR.Opp : INK; g.fillText(opS, gx + gw - 26, y + 156);
    if (!gm.complete) { g.font = `500 17px ${FONT_BODY}`; g.fillStyle = WARN; g.textAlign = 'center'; g.fillText('這一局還沒打完', gx + gw / 2, y + 198); }
  });
  y += boxH + (compact ? 20 : 28);
  // 三個數字
  const tiles = [['回合數', String(d.rallies), '回合'], ['最長回合', d.longest ? String(d.longest.shots) : '—', d.longest ? `拍（${d.longest.id}）` : ''], ['總擊球', String(d.teams.Us.shots + d.teams.Opp.shots), '拍']];
  if (L) { const r = L.workRest.ratio; tiles.push(['工作：休息', r.show ? r.value.toFixed(2) : '—', r.show ? (r.level === 'estimate' ? `±${r.err.toFixed(2)} 估計` : '') : '']); }
  const tw = (W - 16 * (tiles.length - 1)) / tiles.length, th = compact ? 108 : 124;
  tiles.forEach(([k, v, u], i) => {
    const tx = X + i * (tw + 16);
    g.fillStyle = PANEL; rr(g, tx, y, tw, th, 18); g.fill();
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.font = `500 24px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText(k, tx + 24, y + 40);
    g.font = `700 ${compact ? 48 : 54}px ${FONT_NUM}`; g.fillStyle = INK; g.fillText(v, tx + 24, y + th - 22);
    const vw = g.measureText(v).width; g.font = `500 22px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText(short(u, 9), tx + 34 + vw, y + th - 24);
  });
  y += th + (compact ? 44 : 52);
  // 每位球員：擊球與球種群組
  g.textAlign = 'left'; g.font = `600 26px ${FONT_BODY}`; g.fillStyle = INK; g.fillText('每位球員的擊球', X, y); y += 18;
  const nameW = 196, cw = (W - nameW - 8) / (COLS.length + 1 + (L ? 1 : 0));
  const headY = y + 32;
  g.font = `500 21px ${FONT_BODY}`; g.fillStyle = MUTED; g.textAlign = 'center';
  ['擊球', ...COLS.map(c2 => c2.name), ...(L ? ['移動 m'] : [])].forEach((t, i) => g.fillText(t, X + nameW + cw * (i + 0.5), headY));
  y = headY + 16;
  const rowH = d.players.length > 2 ? (compact ? 52 : 56) : 66;
  for (const p of d.players) {
    g.fillStyle = PANEL; rr(g, X, y, W, rowH - 8, 14); g.fill();
    const my = y + (rowH - 8) / 2;
    g.textBaseline = 'middle';
    g.fillStyle = PLAYER_COLOR[p.code] || INK; g.beginPath(); g.arc(X + 24, my, 9, 0, Math.PI * 2); g.fill();
    g.textAlign = 'left'; g.font = `600 25px ${FONT_BODY}`; g.fillStyle = INK;
    g.fillText(short(p.name ? `${p.player}・${p.name}` : `${p.team === 'Us' ? '我方' : '對方'} ${p.player}`, 6), X + 44, my);
    g.textAlign = 'center';
    [p.shots, ...COLS.map(c2 => p.groups[c2.id])].forEach((n, i) => {
      g.font = `${i === 0 ? 700 : 600} ${i === 0 ? 30 : 27}px ${FONT_NUM}`; g.fillStyle = n ? INK : '#4C6476';
      g.fillText(String(n), X + nameW + cw * (i + 0.5), my + 1);
    });
    if (L) { const v = shortEst(L.players.find(q => q.code === p.code)?.dist); g.font = `600 22px ${FONT_NUM}`; g.fillStyle = v === '—' ? '#4C6476' : INK; g.fillText(v, X + nameW + cw * (COLS.length + 1.5), my + 1); }
    g.textBaseline = 'alphabetic';
    y += rowH;
  }
  y += 24;
  // 兩隊球種分布
  const footH = (d.startScore || d.edited ? 124 : 92) + (L ? 32 : 0);
  const mixH = CARD_H - footH - y - 12;
  g.fillStyle = PANEL; rr(g, X, y, W, mixH, 20); g.fill();
  drawMixBars(g, match, mixRows({ teams: d.teams }), { x: X + 28, y: y + 36, w: W - 56, h: mixH - 48 }, 30);
  // 說明
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.font = `500 21px ${FONT_BODY}`; g.fillStyle = MUTED;
  const notes = [];
  if (d.edited) notes.push(['這段影片是精華剪輯（回合之間不連續），比分沒有記錄，只統計看到的回合。', MUTED]);
  else if (d.startScore) notes.push([`影片從第 ${d.startScore.game} 局 ${d.startScore.us}:${d.startScore.opp} 開始（局數 ${d.startScore.gamesUs}:${d.startScore.gamesOpp}），之前的回合不在統計裡。`, MUTED]);
  notes.push(['統計來自這場比賽的標記紀錄；擊球數包含沒有填球種的拍子。', MUTED]);
  notes.push(d.hasAuto ? ['自動分析的球種是建議值，可能有誤；擊球時刻與擊球者也是程式判斷的。', WARN] : ['球種與擊球者是人工標記的。', MUTED]);
  if (L) notes.push(['「移動」與「工作：休息」是估計值（±1 個標準差）；移動只算在近端半場的時段。', WARN]);
  notes.forEach(([tx, col], i) => { g.fillStyle = col; g.fillText(tx, X, CARD_H - footH + 30 + i * 32); });
  return c;
}

/** canvas → PNG Blob。 */
export const cardBlob = (canvas) => new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('PNG 產生失敗'))), 'image/png'));
export const cardFileName = (match) => `${fileBase(match)}_summary.png`;

/** 存檔（平台下載功能 → 一般下載）。host：放下載連結的地方（預設 body）。回傳 'saved'｜'downloaded'｜'declined'。 */
export async function saveBlob(getDownloads, filename, blob, host = document.body) {
  const dl = getDownloads?.();
  if (dl) { try { await dl.save({ filename, data: blob }); return 'saved'; } catch (e) { if (e?.code === 'declined') return 'declined'; } }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  // 對話框（showModal）開著時，對話框外面的元素是 inert，連結要放在對話框裡面，檔名才會用上
  host.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}
/** 系統分享（可以分享檔案時）。回傳 true／false（不支援或使用者取消）。 */
export function canShareFile(file) { try { return !!navigator.canShare && !!navigator.share && navigator.canShare({ files: [file] }); } catch { return false; } }
export async function shareFile(file, title) {
  try { await navigator.share({ files: [file], title }); return true; } catch { return false; }
}
