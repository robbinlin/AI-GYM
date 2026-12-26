// 總結卡（docs/SPORTS_SCIENCE_SPEC.md A.3、A.6；D.0）。平台共用模組，只用不改。
// 一張 1080×1350 的 PNG（手機直式貼文的比例）：外框、標題列、數字格、表格、長條、頁尾聲明；內容由運動給。
// 由羽球的 js/app/badminton-share-card.js 抽出版面骨架重新寫成（配色、字型、圓角、斷行的做法相同）；羽球維持用自己的檔案。
// 存檔與分享用 js/app/shared/share.js（saveBlob、cardBlob、canShareFile、shareFile）。
//
//   renderCard(spec, { canvas }) → canvas
//     spec：{ eyebrow（小標）, title（最多兩行，太長會縮小）, accents: [左上, 右上]（兩角光暈的顏色）,
//             tiles: [{ k, v, u }]（最多 4 格的大數字）,
//             sections: [
//               { kind: 'table', title, columns: ['…'], rows: [{ name, color, cells: [數字或文字] }] },
//               { kind: 'bars', title, a: { name, color }, b: { name, color }, rows: [{ name, a, b }] }（兩隊對比的長條，會撐滿剩下的高度）,
//               { kind: 'text', title, lines: ['…'] } ],
//             footer: [[文字, 'muted'|'warn']]（如實的說明，最多 4 行） }
//   cardLayout(spec)：純函式，回傳每一區的 y 與高度（測試用：確認不超出 1350）
import { cardBlob } from './share.js';
import { FONT_BODY, FONT_NUM, drawMixBars, roundRect as rr } from './match-overlay.js';

export { cardBlob };
export const CARD_W = 1080, CARD_H = 1350;
const BG = '#081017', PANEL = '#0E1A24', LINE = '#1D3243', INK = '#DCE8EE', MUTED = '#8FA6B3', CYAN = '#5FE3F0', WARN = '#FFC857';
const X = 64, W = CARD_W - 128;
const short = (s, n) => ([...String(s ?? '')].length > n ? [...String(s)].slice(0, n).join('') + '…' : String(s ?? ''));

/** 一行放不下時依字寬斷行（中文逐字），最多 maxLines 行，最後一行放不下加「…」。 */
export function wrapText(g, text, maxW, maxLines) {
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

/** 每一區的位置（不畫）。回傳 { blocks: [{ kind, y, h }], footY, overflow }。 */
export function cardLayout(spec, titleLines = 1) {
  const footN = Math.min(4, (spec.footer || []).length);
  const footH = footN ? 40 + footN * 32 : 24;
  let y = 96 + titleLines * 66 + 36;
  const blocks = [];
  if (spec.tiles?.length) { blocks.push({ kind: 'tiles', y, h: 124 }); y += 124 + 40; }
  const secs = spec.sections || [];
  const fixed = secs.map(s => (s.kind === 'table' ? 52 + 34 + Math.min(8, (s.rows || []).length) * 58 : s.kind === 'text' ? 52 + Math.min(6, (s.lines || []).length) * 34 : 0));
  const bars = secs.filter(s => s.kind === 'bars').length;
  const room = CARD_H - footH - 12 - y - fixed.reduce((a, b) => a + b, 0) - secs.length * 24;
  secs.forEach((s, i) => {
    const hh = s.kind === 'bars' ? Math.max(120, room / Math.max(1, bars)) : fixed[i];
    blocks.push({ kind: s.kind, y, h: hh }); y += hh + 24;
  });
  return { blocks, footY: CARD_H - footH, overflow: y - 24 > CARD_H - footH };
}

export function renderCard(spec, opts = {}) {
  const c = opts.canvas || document.createElement('canvas');
  c.width = CARD_W; c.height = CARD_H;
  const g = c.getContext('2d');
  g.fillStyle = BG; g.fillRect(0, 0, CARD_W, CARD_H);
  const [ac0, ac1] = spec.accents || ['rgba(255,122,89,0.10)', 'rgba(95,227,240,0.10)'];
  for (const [x, y, col] of [[0, 0, ac0], [CARD_W, 0, ac1]]) {
    const gr = g.createRadialGradient(x, y, 0, x, y, 700); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(8,16,23,0)');
    g.fillStyle = gr; g.fillRect(0, 0, CARD_W, CARD_H);
  }
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  let y = 96;
  g.font = `600 28px ${FONT_BODY}`; g.fillStyle = CYAN; g.fillText(short(spec.eyebrow || '', 34), X, y);
  g.font = `700 52px ${FONT_BODY}`; g.fillStyle = INK;
  let lines = wrapText(g, spec.title || '總結', W, 1);
  const compact = g.measureText(spec.title || '').width > W;
  if (compact) { g.font = `700 42px ${FONT_BODY}`; lines = wrapText(g, spec.title, W, 2); }
  for (const l of lines) { y += compact ? 54 : 66; g.fillText(l, X, y); }
  const L = cardLayout(spec, compact ? 2 * 54 / 66 : 1);
  for (const b of L.blocks) {
    if (b.kind === 'tiles') {
      const tiles = spec.tiles.slice(0, 4), tw = (W - 16 * (tiles.length - 1)) / tiles.length;
      tiles.forEach((t, i) => {
        const tx = X + i * (tw + 16);
        g.fillStyle = PANEL; rr(g, tx, b.y, tw, b.h, 18); g.fill();
        g.textAlign = 'left'; g.textBaseline = 'alphabetic';
        g.font = `500 24px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText(short(t.k, 8), tx + 24, b.y + 40);
        g.font = `700 54px ${FONT_NUM}`; g.fillStyle = INK; const v = String(t.v ?? '—'); g.fillText(v, tx + 24, b.y + b.h - 22);
        const vw = g.measureText(v).width; g.font = `500 22px ${FONT_BODY}`; g.fillStyle = MUTED; g.fillText(short(t.u || '', 9), tx + 34 + vw, b.y + b.h - 24);
      });
    }
  }
  const secs = spec.sections || [];
  L.blocks.filter(b => b.kind !== 'tiles').forEach((b, i) => {
    const s = secs[i];
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = `600 26px ${FONT_BODY}`; g.fillStyle = INK;
    if (s.title) g.fillText(short(s.title, 30), X, b.y + 26);
    const top = b.y + 52;
    if (s.kind === 'table') {
      const cols = s.columns || [], nameW = 220, cw = (W - nameW - 8) / Math.max(1, cols.length);
      g.font = `500 21px ${FONT_BODY}`; g.fillStyle = MUTED; g.textAlign = 'center';
      cols.forEach((t, k) => g.fillText(short(t, 5), X + nameW + cw * (k + 0.5), top + 10));
      let ry = top + 26;
      for (const r of (s.rows || []).slice(0, 8)) {
        g.fillStyle = PANEL; rr(g, X, ry, W, 50, 14); g.fill();
        const my = ry + 25; g.textBaseline = 'middle';
        g.fillStyle = r.color || INK; g.beginPath(); g.arc(X + 24, my, 9, 0, Math.PI * 2); g.fill();
        g.textAlign = 'left'; g.font = `600 25px ${FONT_BODY}`; g.fillStyle = INK; g.fillText(short(r.name, 7), X + 44, my);
        g.textAlign = 'center';
        (r.cells || []).forEach((v, k) => { g.font = `600 27px ${FONT_NUM}`; g.fillStyle = v === 0 || v === '—' ? '#4C6476' : INK; g.fillText(short(String(v ?? '—'), 7), X + nameW + cw * (k + 0.5), my + 1); });
        g.textBaseline = 'alphabetic'; ry += 58;
      }
    } else if (s.kind === 'bars') {
      g.fillStyle = PANEL; rr(g, X, top - 12, W, b.h - 40, 20); g.fill();
      const data = { teams: [{ id: 'a', ...s.a }, { id: 'b', ...s.b }], groupTitle: s.groupTitle };
      drawMixBars(g, data, s.rows || [], { x: X + 28, y: top + 24, w: W - 56, h: b.h - 96 }, 30);
    } else if (s.kind === 'text') {
      g.font = `500 24px ${FONT_BODY}`; g.fillStyle = INK; g.textAlign = 'left';
      (s.lines || []).slice(0, 6).forEach((t, k) => g.fillText(short(t, 40), X, top + 12 + k * 34));
    }
  });
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = `500 21px ${FONT_BODY}`;
  (spec.footer || []).slice(0, 4).forEach(([t, tone], i) => { g.fillStyle = tone === 'warn' ? WARN : MUTED; g.fillText(short(t, 46), X, L.footY + 30 + i * 32); });
  g.strokeStyle = LINE; g.lineWidth = 2; g.beginPath(); g.moveTo(X, L.footY); g.lineTo(X + W, L.footY); g.stroke();
  return c;
}
