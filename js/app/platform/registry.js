// 運動登記表（平台檔案，只有平台工程師與整合者能改）。
// 靜態 import 每個運動的 manifest（只有資料，不碰 DOM），Node 單元測試可以直接讀。
// 規劃中的運動（status: 'planned'）也在這裡：選擇器不顯示、不會被載入；運動工程師只改自己的 manifest，不改這個檔案。
import lift from '../../sports/lift/manifest.js';
import tennis from '../../sports/tennis/manifest.js';
import volleyball from '../../sports/volleyball/manifest.js';
import badminton from '../../sports/badminton/manifest.js';
// 規劃中（status: 'planned'）：各運動規格開頭的「平台登記」表
import fitness from '../../sports/fitness/manifest.js';
import rowing from '../../sports/rowing/manifest.js';
import sprint from '../../sports/sprint/manifest.js';
import baseball from '../../sports/baseball/manifest.js';
import basketball from '../../sports/basketball/manifest.js';
import golf from '../../sports/golf/manifest.js';
import tableTennis from '../../sports/table-tennis/manifest.js';
import softTennis from '../../sports/soft-tennis/manifest.js';
import pickleball from '../../sports/pickleball/manifest.js';
import beachVolleyball from '../../sports/beach-volleyball/manifest.js';
import taekwondo from '../../sports/taekwondo/manifest.js';
import archery from '../../sports/archery/manifest.js';
import soccer from '../../sports/soccer/manifest.js';
import swimming from '../../sports/swimming/manifest.js';
import aerial from '../../sports/aerial/manifest.js';

/** 群組：順序即顯示順序。 */
export const GROUPS = [
  { id: 'strength', name: '重量訓練與體能' },
  { id: 'racket', name: '球拍運動' },
  { id: 'team', name: '球隊運動' },
  { id: 'track', name: '田徑與耐力' },
  { id: 'other', name: '其他' },
];
export const STATUSES = ['planned', 'beta', 'ready'];
export const USES_KEYS = ['pose', 'personDetector', 'points', 'audio', 'viewer3d', 'camera', 'history', 'share'];
/** 舊的值與別名 → 現行 id。 */
export const ALIASES = { squat: 'lift', weights: 'lift', lifts: 'lift' };

const ALL = [
  lift, tennis, volleyball, badminton,
  fitness, rowing, sprint, baseball, basketball, golf, tableTennis, softTennis, pickleball, beachVolleyball, taekwondo, archery, soccer, swimming, aerial,
];

const groupIndex = (g) => { const i = GROUPS.findIndex(x => x.id === g); return i < 0 ? GROUPS.length : i; };
/** 依群組、群組內排序、id 排好。 */
export function sortSports(list) {
  return [...list].sort((a, b) => groupIndex(a.group) - groupIndex(b.group) || (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
/** 依 group、order 排好的 manifest 陣列（含 planned）。 */
export const SPORTS = Object.freeze(sortSports(ALL));

export function getSport(id) { return SPORTS.find(s => s.id === id) || null; }
/** 選擇器上看得到的運動（status !== 'planned'）。 */
export function visibleSports() { return SPORTS.filter(s => s.status !== 'planned'); }
export const isVisible = (m) => !!m && m.status !== 'planned';

/** 網址或舊存檔裡的值 → 登記表裡的 id；不認得回 null。（planned 的 id 也會回傳，由呼叫端決定要不要用：見 isVisible） */
export function resolveSportId(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  const id = ALIASES[v] ?? v;
  return getSport(id) ? id : null;
}

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** 一個 manifest 的格式檢查。回傳錯誤字串陣列（空陣列＝通過）。 */
export function validateManifest(m) {
  const err = [];
  if (!m || typeof m !== 'object') return ['manifest 不是物件'];
  const id = m.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) err.push(`id 要是小寫英數與連字號：${id}`);
  if (typeof m.name !== 'string' || !m.name.trim()) err.push(`${id}：缺少名稱`);
  else {
    if ([...m.name].length > 5) err.push(`${id}：名稱「${m.name}」超過 5 個字`);
    if (/\s/.test(m.name)) err.push(`${id}：名稱不能有空白`);
  }
  if (!GROUPS.some(g => g.id === m.group)) err.push(`${id}：群組 ${m.group} 不存在`);
  if (!Number.isFinite(m.order)) err.push(`${id}：order 要是數字`);
  if (!STATUSES.includes(m.status)) err.push(`${id}：status 要是 ${STATUSES.join('／')}`);
  if (typeof m.load !== 'function') err.push(`${id}：load 要是函式`);
  if (m.css != null && m.css !== `css/${id}.css`) err.push(`${id}：css 要是 null 或 css/${id}.css`);
  if (m.preload != null && typeof m.preload !== 'boolean') err.push(`${id}：preload 要是 true／false`);
  const hm = m.home;
  if (!hm || typeof hm !== 'object') err.push(`${id}：缺少 home`);
  else {
    if (!Array.isArray(hm.title) || !hm.title.length) err.push(`${id}：home.title 要是非空陣列`);
    else for (const p of hm.title) {
      const ok = (typeof p === 'string' && p.length) || (p && typeof p === 'object' && ((typeof p.em === 'string' && p.em.length && Object.keys(p).length === 1) || (p.wbr === true && Object.keys(p).length === 1)));
      if (!ok) { err.push(`${id}：home.title 只能是字串、{ em: '…' } 或 { wbr: true }`); break; }
    }
    if (hm.lead != null && typeof hm.lead !== 'string') err.push(`${id}：home.lead 要是 null 或字串`);
    if (hm.file != null && (typeof hm.file !== 'object' || typeof hm.file.label !== 'string' || !hm.file.label)) err.push(`${id}：home.file 要是 null 或 { label }`);
    if (typeof hm.demo !== 'boolean') err.push(`${id}：home.demo 要是 true／false`);
    if (hm.backLabel != null && (typeof hm.backLabel !== 'string' || !hm.backLabel)) err.push(`${id}：home.backLabel 要是字串`);
    if (hm.modelBox != null && typeof hm.modelBox !== 'boolean') err.push(`${id}：home.modelBox 要是 true／false`);
  }
  const u = m.uses;
  if (!u || typeof u !== 'object') err.push(`${id}：缺少 uses`);
  else {
    for (const k of Object.keys(u)) if (!USES_KEYS.includes(k)) err.push(`${id}：uses.${k} 不是認得的共用能力`);
    for (const k of USES_KEYS) if (typeof u[k] !== 'boolean') err.push(`${id}：uses.${k} 要是 true／false`);
  }
  return err;
}
/** 整個登記表的檢查：每個 manifest 各自通過、id 不重複。 */
export function validateRegistry(list = SPORTS) {
  const err = [];
  const seen = new Set();
  for (const m of list) {
    err.push(...validateManifest(m));
    if (seen.has(m?.id)) err.push(`id 重複：${m.id}`);
    seen.add(m?.id);
  }
  return err;
}
/** 首頁是不是要顯示「姿勢模型」卡片（沒有內建模型時）：用到姿勢、而且沒有關掉。 */
export const showsModelBox = (m) => !!m?.uses?.pose && m.home?.modelBox !== false;
