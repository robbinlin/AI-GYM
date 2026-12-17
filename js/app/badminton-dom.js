// 羽球介面共用的小工具。建 DOM 的函式和排球用同一套（避免兩份寫法分歧），這裡只加羽球自己的格式化與配色。
export { $, $$, h, svg, downloadText } from './volleyball-dom.js';
import { h } from './volleyball-dom.js';

/** 數字：最多 d 位小數；缺資料顯示「—」。 */
export const num = (v, d = 1) => (Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toString() : '—');
/** 影片時間 m:ss.s。 */
export const clock = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
/** 比率物件（stats.js 的 ratio）→「62%（13/21）」；分母為 0 顯示「—」。 */
export const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%` : '—');
export const frac = (r) => (r && r.d ? `${r.n}/${r.d}` : '0/0');

// 隊色沿用圖表序列色（--s1／--s2，已在深色底驗證過）；同隊兩人用同色相的深淺區分，另外一定有文字標籤，不只靠顏色。
export const TEAM_COLOR = { Us: '#EE6C4D', Opp: '#2FAFC0' };
export const PLAYER_COLOR = { Us_A: '#EE6C4D', Us_B: '#F6A58F', Opp_1: '#2FAFC0', Opp_2: '#8ED9E3' };
export const PLAYER_HEX = { Us_A: 0xEE6C4D, Us_B: 0xF6A58F, Opp_1: 0x2FAFC0, Opp_2: 0x8ED9E3 };

/** 球員顯示名稱：有填名稱用名稱，否則用代碼（我方 A、對方 1）。 */
export function playerName(match, team, id) {
  const t = team === 'Us' ? match.meta.us : match.meta.opp;
  const p = t.players.find(x => x.id === id);
  return p?.name ? p.name : `${team === 'Us' ? '我方' : '對方'} ${id}`;
}
/** 短名稱（按鈕用）：名稱或代碼。 */
export function playerShort(match, team, id) {
  const t = team === 'Us' ? match.meta.us : match.meta.opp;
  const p = t.players.find(x => x.id === id);
  return p?.name || id;
}
export const teamName = (match, team) => (team === 'Us' ? match.meta.us.name || '我方' : match.meta.opp.name || '對方');

/** 「自動／手動」的小標記。src：'auto'｜'manual'｜null。 */
export function srcTag(src) {
  if (!src) return null;
  return h('span', { class: `bm-src ${src}`, title: src === 'auto' ? '程式依規則自動帶出，可以改' : '你手動改過的值' }, src === 'auto' ? '自動' : '手動');
}

/** 一排選項按鈕（單選）。opts：{ options:[{value,label,key?}], value, src, onPick(v), allowClear, cls } */
export function choiceRow(o) {
  const wrap = h('div', { class: `bm-choices ${o.cls || ''}`, role: 'group', 'aria-label': o.label || '' });
  for (const op of o.options) {
    const on = op.value === o.value;
    const b = h('button', {
      type: 'button', class: `bm-choice${on ? ' on' : ''}${on && o.src ? ' ' + o.src : ''}`, 'aria-pressed': on ? 'true' : 'false',
      'data-value': String(op.value), onclick: () => o.onPick(on && o.allowClear ? null : op.value),
    }, op.label, op.key ? h('kbd', { class: 'bm-key' }, op.key) : null);
    wrap.append(b);
  }
  return wrap;
}

/**
 * 存成檔案：平台提供下載功能時用它；嵌入環境不能下載時，呼叫 onText(說明) 讓畫面改顯示可複製的文字（照其他模組的做法）。
 * 回傳 'saved'｜'downloaded'｜'text'｜'declined'。
 */
export async function saveFile(getDownloads, filename, text, type, onText) {
  try {
    const dl = getDownloads?.();
    if (dl) { await dl.save({ filename, data: text }); return 'saved'; }
    if (window.claude?.use) { onText('這個檢視環境不能直接存檔，請複製下面的文字。'); return 'text'; }
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })), download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return 'downloaded';
  } catch (e) {
    if (e?.code === 'declined') return 'declined';
    onText('沒有存成檔案，請複製下面的文字。'); return 'text';
  }
}
