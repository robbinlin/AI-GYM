// 檢查各運動自己的樣式檔（css/<前綴>.css，app.css 以外）有沒有守 docs/PLATFORM.md 4.3 的範圍規則：
// 每條選擇器都要以 [id^="view-<前綴>-"]、#view-<前綴>-…、#sport-home[data-sport="<前綴>"]、#<前綴>-… 或 .<前綴>-… 開頭；
// @keyframes 的名稱要以 <前綴>- 開頭。顏色寫死（#hex、rgb()）只提醒、不算失敗（規則是「顏色只用設計變數」，交給審查）。
// 用法：node tools/check_sport_css.mjs [css 檔…]   （不給就檢查 css/ 底下 app.css 以外的每個檔）；有違規時以錯誤結束。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 一條選擇器是不是在允許的範圍裡。 */
export function selectorAllowed(sel, prefix) {
  const s = sel.trim();
  const p = esc(prefix);
  const ok = [
    new RegExp(`^\\[id\\^=(["']?)view-${p}-\\1\\]`),
    new RegExp(`^#view-${p}-[\\w-]`),
    new RegExp(`^#sport-home\\[data-sport=(["']?)${p}\\1\\]`),
    new RegExp(`^#${p}-[\\w-]`),
    new RegExp(`^\\.${p}-[\\w-]`),
  ];
  return ok.some(r => r.test(s));
}

/** 把 CSS 拆成規則（處理註解、@media／@supports 巢狀、@keyframes、@font-face）。回傳 { errors, warnings }。 */
export function checkCss(text, prefix) {
  const errors = [], warnings = [];
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lineOf = (i) => src.slice(0, i).split('\n').length;
  let i = 0;
  function block(depth) {
    while (i < src.length) {
      while (i < src.length && /\s/.test(src[i])) i++;
      const start = i;
      const open = src.indexOf('{', i), close = src.indexOf('}', i);
      if (close !== -1 && (open === -1 || close < open)) { i = close + 1; return; }
      if (open === -1) { if (src.slice(i).trim()) errors.push(`第 ${lineOf(i)} 行：多出來的文字`); i = src.length; return; }
      const head = src.slice(i, open).trim();
      i = open + 1;
      if (head.startsWith('@media') || head.startsWith('@supports') || head.startsWith('@container') || head.startsWith('@layer')) { block(depth + 1); continue; }
      const end = matchBrace(i);
      const body = src.slice(i, end);
      i = end + 1;
      if (head.startsWith('@keyframes') || head.startsWith('@-webkit-keyframes')) {
        const name = head.split(/\s+/)[1] || '';
        if (!name.startsWith(prefix + '-')) errors.push(`第 ${lineOf(start)} 行：@keyframes ${name} 要以 ${prefix}- 開頭`);
        continue;
      }
      if (head.startsWith('@')) { errors.push(`第 ${lineOf(start)} 行：不允許 ${head.split(/\s+/)[0]}`); continue; }
      for (const sel of splitSelectors(head)) if (!selectorAllowed(sel, prefix)) errors.push(`第 ${lineOf(start)} 行：選擇器「${sel.trim()}」不在 ${prefix} 的範圍裡`);
      const lit = body.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/g);
      if (lit) warnings.push(`第 ${lineOf(start)} 行：寫死的顏色 ${[...new Set(lit)].join('、')}（請改用 var(--…)）`);
    }
  }
  function matchBrace(j) {
    let d = 1;
    for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) return j; }
    errors.push('大括號沒有配對');
    return src.length;
  }
  block(0);
  return { errors, warnings };
}
function splitSelectors(head) {
  const out = []; let d = 0, cur = '';
  for (const ch of head) { if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--; if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch; }
  if (cur.trim()) out.push(cur);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(path.join(root, 'css')).filter(f => f.endsWith('.css') && f !== 'app.css').map(f => path.join(root, 'css', f));
  let bad = 0;
  for (const f of files) {
    const prefix = path.basename(f, '.css');
    const { errors, warnings } = checkCss(fs.readFileSync(f, 'utf8'), prefix);
    for (const e of errors) console.log(`✗ ${path.relative(root, f)} ${e}`);
    for (const w of warnings) console.log(`! ${path.relative(root, f)} ${w}`);
    bad += errors.length;
  }
  console.log(bad ? `${bad} 處違規（${files.length} 個檔）` : `通過（${files.length} 個檔）`);
  process.exit(bad ? 1 : 0);
}
