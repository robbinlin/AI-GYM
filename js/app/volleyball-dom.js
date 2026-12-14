// 排球介面共用的小工具：建 DOM、格式化、顏色。
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs) {
    const v = attrs[k];
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
export function svg(tag, attrs = {}, text) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
}
export const fx = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '—');
export const fmtTime = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(2).padStart(5, '0')}`; };

// 隊色：A 隊、B 隊（已用 dataviz 的色彩檢查工具在深色底上驗證，見交接說明）。
export const TEAM_COLOR = { A: '#EE6C4D', B: '#2FAFC0' };
export const TEAM_HEX = { A: 0xEE6C4D, B: 0x2FAFC0 };
// 事件類型用字形（一個字）區分，顏色只表示隊別：事件標記常常挨在一起，超過三種顏色無法兩兩分辨。
export const EVENT_GLYPH = { toss: '拋', serve: '發', reception: '接', dig: '防', receive: '接', set: '舉', attack: '攻', block: '攔' };
export const CONF_NAME = { high: '高', medium: '中', low: '低' };
// 球速的連續色階（單一色相，深→淺＝慢→快；深色底上淺色是「多」）
export const SPEED_RAMP = ['#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd'];
export function rampColor(ramp, u) {
  const x = Math.max(0, Math.min(1, u)) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(x)), f = x - i;
  const a = hex2rgb(ramp[i]), b = hex2rgb(ramp[i + 1]);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
export function hex2rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
export const rgbCss = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;

/** 下載文字檔（沒有下載功能的嵌入環境由呼叫端改顯示文字）。 */
export function downloadText(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// 橫向捲動的表格：右邊（或左邊）還有欄位時，邊緣淡出提示；捲到底時淡出消失。
function updateCue(w) {
  const max = w.scrollWidth - w.clientWidth;
  w.classList.toggle('more-right', max > 2 && w.scrollLeft < max - 2);
  w.classList.toggle('more-left', max > 2 && w.scrollLeft > 2);
}
export function scrollCues(root = document) {
  for (const w of root.querySelectorAll('.vb-scroll')) {
    if (!w.__cue) { w.__cue = true; w.addEventListener('scroll', () => updateCue(w), { passive: true }); }
    updateCue(w);
  }
}
