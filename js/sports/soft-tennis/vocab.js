// 軟式網球標記的選項表（規格 docs/racket-variants/SPEC.md 3.1、3.4）。介面、推導、統計、匯出都從這裡讀。
// 規則參數只是可選的組合，不斷言哪一種是現行正式規則（規格第 12 節：預設值待使用者確認）。

export const DISCIPLINES = [
  { id: 'MD', name: '男子雙打', doubles: true },
  { id: 'WD', name: '女子雙打', doubles: true },
  { id: 'XD', name: '混合雙打', doubles: true },
  { id: 'MS', name: '男子單打', doubles: false },
  { id: 'WS', name: '女子單打', doubles: false },
];
export const DISCIPLINE_IDS = DISCIPLINES.map(d => d.id);
export const isDoubles = (d) => !!DISCIPLINES.find(x => x.id === d)?.doubles;
export function playersOf(team, d) {
  const dbl = isDoubles(d);
  return team === 'Us' ? (dbl ? ['A', 'B'] : ['A']) : (dbl ? ['1', '2'] : ['1']);
}
export const teamOfPlayer = (p) => (p === 'A' || p === 'B' ? 'Us' : p === '1' || p === '2' ? 'Opp' : null);

// ---------- 計分 ----------
export const GAMES = [3, 5, 7, 9];
export const DEFAULT_SCORING = { games: 7, finalGame: 'tiebreak7', partnerServeEvery: 2, finalEndChange: '2then4', endChange: 'odd' };
export const FINAL_GAME = [{ id: 'tiebreak7', name: '決勝局 7 分（6-6 後領先 2 分）' }, { id: 'normal', name: '決勝局照一般局' }];
export const PARTNER_SERVE = [{ id: 2, name: '同隊兩人每 2 分輪流發' }, { id: 'game', name: '一局由同一人發完' }];
export const COURTS = ['right', 'left'];
export const COURT_NAME = { right: '右區', left: '左區' };

// ---------- 技術 ----------
export const SERVE_TYPES = ['上手平擊', '上手切球', '下手切球', '其他發球'];
export const BASE_TYPES = ['接發球', '正拍抽球', '反拍抽球', '中高球（半高球）', '高吊球', '切球短球'];
export const NET_TYPES = ['正拍截擊', '反拍截擊', '攔截（前衛搶截）', '高壓扣殺', '撲擊'];
export const DRIVES = ['正拍抽球', '反拍抽球'];
export const VOLLEYS = ['正拍截擊', '反拍截擊', '攔截（前衛搶截）'];
export const LOB = '高吊球';
export const ALL_TYPES = [...SERVE_TYPES, ...BASE_TYPES, ...NET_TYPES, '其他'];
export const shotTypes = () => ALL_TYPES;
/** 第 i 拍（0 起算）可選的技術：第 1 拍發球、第 2 拍以接發球開頭、之後底線與網前。 */
export function shotTypesAt(i) {
  if (i === 0) return SERVE_TYPES;
  if (i === 1) return [...BASE_TYPES, ...NET_TYPES, '其他'];
  return [...BASE_TYPES.slice(1), ...NET_TYPES, '其他'];
}
export const ROLES = ['前衛', '後衛'];
export const FORMATIONS = ['雁行陣（一前一後）', '雙後衛並行', '雙前衛並行'];
export const END_TYPES = ['主動得分', '受迫失誤', '非受迫失誤'];
export const ERROR_REASONS = ['下網', '出界', '雙發失誤', '接發球失誤', '截擊失誤', '被穿越', '搶球／讓球', '其他'];
export const errorReasons = () => ERROR_REASONS;
export const keyPlayers = (d) => (isDoubles(d) ? ['A', 'B', 'AB配合'] : ['A']);
export const RALLY_BINS = [[1, 2], [3, 4], [5, 8], [9, Infinity]];

/** 主動性建議：高壓扣殺、攔截、撲擊、截擊 → 主動；其餘（含高吊球、接發球）→ 相持。手動優先。 */
export function suggestInitiative(type) {
  if (!type) return null;
  if (['高壓扣殺', '攔截（前衛搶截）', '撲擊', '正拍截擊', '反拍截擊'].includes(type)) return '主動';
  return '相持';
}
