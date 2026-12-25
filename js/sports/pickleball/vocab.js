// 匹克球標記的選項表（規格 docs/racket-variants/SPEC.md 4.2、4.7）。介面、推導、統計、匯出都從這裡讀。
// 規則參數只是「可選的組合」，不斷言哪一種是現行正式規則（規格開頭與第 12 節）。

export const DISCIPLINES = [
  { id: 'XD', name: '混合雙打', doubles: true },
  { id: 'MD', name: '男子雙打', doubles: true },
  { id: 'WD', name: '女子雙打', doubles: true },
  { id: 'MS', name: '男子單打', doubles: false },
  { id: 'WS', name: '女子單打', doubles: false },
];
export const DISCIPLINE_IDS = DISCIPLINES.map(d => d.id);
export const isDoubles = (d) => !!DISCIPLINES.find(x => x.id === d)?.doubles;
export function playersOf(team, d) {
  const dbl = isDoubles(d);
  return team === 'Us' ? (dbl ? ['A', 'B'] : ['A']) : (dbl ? ['1', '2'] : ['1']);
}
export const partnerOf = (team, p, d) => { const ps = playersOf(team, d); return ps.length === 1 ? ps[0] : ps.find(x => x !== p) ?? ps[0]; };

// ---------- 計分 ----------
export const MODES = [{ id: 'sideout', name: '發球方得分制' }, { id: 'rally', name: '每球得分制' }];
export const POINTS = [11, 15, 21];
export const BEST_OF = [1, 3, 5];
/** 決勝局換邊分數的預設（依每局分數）。 */
export const END_CHANGE_DEFAULT = { 11: 6, 15: 8, 21: 11 };
export const DEFAULT_SCORING = { mode: 'sideout', points: 11, bestOf: 3, endChangeAt: 6, firstTurnSingleServer: true, rallyFreezeAt: null, rallyPlayersSwap: false };
export const COURTS = ['right', 'left'];
export const COURT_NAME = { right: '右區', left: '左區' };

// ---------- 技術 ----------
export const SERVE_TYPES = ['高深發球', '平快發球', '旋轉發球', '其他發球'];
export const RETURN_TYPES = ['回發球（深）', '回發球（短）', '其他'];
export const THIRD_TYPES = ['第三拍小球', '第三拍抽球', '第三拍高吊'];
export const GENERAL_TYPES = ['丁克（網前小球）', '截擊', '快打（加速球）', '卸力回擋（重置）', '抽球', '高吊球', '高壓扣殺', '繞柱球', '其他'];
export const DINK = '丁克（網前小球）';
export const SPEEDUP = '快打（加速球）';
const uniq = (a) => [...new Set(a)];
export const ALL_TYPES = uniq([...SERVE_TYPES, ...RETURN_TYPES, ...THIRD_TYPES, ...GENERAL_TYPES]);
export const shotTypes = () => ALL_TYPES;
/** 第 i 拍（0 起算）可選的技術：第 1 拍發球、第 2 拍回發球、第 3 拍第三拍＋一般、之後一般。 */
export function shotTypesAt(i) {
  if (i === 0) return SERVE_TYPES;
  if (i === 1) return RETURN_TYPES;
  if (i === 2) return uniq([...THIRD_TYPES, ...GENERAL_TYPES]);
  return GENERAL_TYPES;
}
export const CONTACTS = ['落地後擊球', '截擊（不落地）'];
export const VOLLEY = '截擊（不落地）';
export const END_TYPES = ['主動得分', '受迫失誤', '非受迫失誤'];
export const ERROR_REASONS = ['下網', '出界', '發球失誤', '回發球失誤', '非截擊區違規（進廚房截擊）', '兩跳規則違規', '被打穿', '其他'];
export const errorReasons = () => ERROR_REASONS;
export const keyPlayers = (d) => (isDoubles(d) ? ['A', 'B', 'AB配合'] : ['A']);
/** 拍數區間（統計 4.8）。 */
export const RALLY_BINS = [[1, 3], [4, 6], [7, 12], [13, Infinity]];

const ACTIVE = ['高壓扣殺', SPEEDUP, '繞柱球', '第三拍抽球'];
const PASSIVE = ['卸力回擋（重置）', '高吊球', '第三拍高吊'];
/** 主動性建議（只看技術；手動優先）。 */
export function suggestInitiative(type) {
  if (!type) return null;
  if (ACTIVE.includes(type)) return '主動';
  if (PASSIVE.includes(type)) return '被動';
  return '相持';
}
