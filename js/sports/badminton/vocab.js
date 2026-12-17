// 羽球標記的所有選項（球種、方向、主動性、隊形、結局、失分原因、責任人、主導態勢）。
// 介面、推導、統計、匯出都從這裡讀，不在別處寫死字串；改選項只改這一個檔。

/** 賽別。雙打＝WD／MD／XD。 */
export const DISCIPLINES = [
  { id: 'WD', name: '女子雙打', doubles: true },
  { id: 'MD', name: '男子雙打', doubles: true },
  { id: 'XD', name: '混合雙打', doubles: true },
  { id: 'WS', name: '女子單打', doubles: false },
  { id: 'MS', name: '男子單打', doubles: false },
];
export const DISCIPLINE_IDS = DISCIPLINES.map(d => d.id);
export const isDoubles = (discipline) => !!DISCIPLINES.find(d => d.id === discipline)?.doubles;

/** 隊伍與球員代碼（匯出一律用代碼，顯示名稱另外放在比賽資訊）。 */
export const TEAMS = ['Us', 'Opp'];
export const TEAM_NAME = { Us: '我方', Opp: '對方' };
export const other = (team) => (team === 'Us' ? 'Opp' : 'Us');
/** 一隊的球員代碼：雙打兩位，單打一位。 */
export function playersOf(team, discipline) {
  const d = isDoubles(discipline);
  return team === 'Us' ? (d ? ['A', 'B'] : ['A']) : (d ? ['1', '2'] : ['1']);
}
/** 同隊的另一位（單打回傳自己）。 */
export function partnerOf(team, player, discipline) {
  const ps = playersOf(team, discipline);
  return ps.length === 1 ? ps[0] : ps.find(p => p !== player) ?? ps[0];
}
export const hitterCode = (team, player) => `${team}_${player}`;

/** 計分制。cap＝封頂分數；keyPointFrom＝預設的關鍵分門檻。不在這裡斷言哪一種是正式規則。 */
export const SCORING = {
  21: { points: 21, deuceFrom: 20, cap: 30, keyPointFrom: 15, name: '每局 21 分（20 平後領先 2 分，最高 30 分）' },
  15: { points: 15, deuceFrom: 14, cap: 21, keyPointFrom: 11, name: '每局 15 分（14 平後領先 2 分，最高 21 分）' },
};
export const GAMES_TO_WIN = 2;   // 三戰兩勝

/** 發球站位：發球方分數偶數在右區、奇數在左區。 */
export const SIDES = ['右', '左'];

// ---------- 球種 ----------
// 雙打依使用者提供的分類，加上「封網撲球」「接殺擋網」「其他」三個實務上需要的。
const DOUBLES_TYPES = [
  { group: '發接發', serve: true, types: ['發短', '發偷後場'] },
  { group: '發接發', receive: true, types: ['接發撲', '接發推', '接發放', '接發挑'] },
  { group: '進攻', attack: true, types: ['重殺', '點殺', '劈吊', '滑板', '封網撲球'] },
  { group: '平抽擋', types: ['平抽', '平擋', '彈後場'] },
  { group: '防守／過渡', types: ['高遠球', '防守挑球', '接殺擋網', '網前放網', '勾對角'] },
  { group: '其他', types: ['其他'] },
];
const SINGLES_TYPES = [
  { group: '發接發', serve: true, types: ['發高遠', '發短', '發平快'] },
  { group: '發接發', receive: true, types: ['接發推', '接發放', '接發挑', '接發殺'] },
  { group: '進攻', attack: true, types: ['重殺', '點殺', '劈吊', '滑板', '撲球'] },
  { group: '拉吊', types: ['高遠球', '平高球', '吊球', '推球'] },
  { group: '網前', types: ['放網', '搓球', '勾對角', '挑球'] },
  { group: '防守', types: ['接殺擋網', '接殺挑', '平抽'] },
  { group: '其他', types: ['其他'] },
];
const typeTable = (discipline) => (isDoubles(discipline) ? DOUBLES_TYPES : SINGLES_TYPES);

/** 全部球種（依顯示順序）。 */
export const shotTypes = (discipline) => typeTable(discipline).flatMap(g => g.types);
export const serveTypes = (discipline) => typeTable(discipline).filter(g => g.serve).flatMap(g => g.types);
export const receiveTypes = (discipline) => typeTable(discipline).filter(g => g.receive).flatMap(g => g.types);
/** 「進攻類」＝進攻群組（主導態勢第 2 條用）。 */
export const attackTypes = (discipline) => typeTable(discipline).filter(g => g.attack).flatMap(g => g.types);
/** 球種所屬群組名稱。 */
export const groupOf = (discipline, type) => typeTable(discipline).find(g => g.types.includes(type))?.group ?? null;

/**
 * 介面用：第 shotNo 拍可以選的球種，依群組分好、排好。
 * 第 1 拍只有發球類（照規格，連「其他」也不放）；第 2 拍接發類排最前面、其後是其餘（不含發球類）；第 3 拍以後不含發球類。
 * 回傳 [{ group, types: [...] }]，同名群組會合併。
 */
export function shotTypeOptions(discipline, shotNo) {
  const t = typeTable(discipline);
  let groups;
  if (shotNo === 1) groups = t.filter(g => g.serve);
  else if (shotNo === 2) groups = t.filter(g => g.receive).concat(t.filter(g => !g.serve && !g.receive));
  else groups = t.filter(g => !g.serve);
  const out = [];
  for (const g of groups) {
    const last = out[out.length - 1];
    if (last && last.group === g.group) last.types.push(...g.types);
    else out.push({ group: g.group, types: [...g.types] });
  }
  return out;
}

/** 主動性建議（手動優先）：在這兩張表裡的照表，其餘一律「相持」。 */
export const ACTIVE_TYPES = ['重殺', '點殺', '劈吊', '滑板', '封網撲球', '撲球', '接發撲', '接發殺'];
export const PASSIVE_TYPES = ['防守挑球', '接殺擋網', '接殺挑', '接發挑', '挑球'];

/**
 * 主導態勢第 3 條的「平抽擋與網前球種」。規格只寫了類別名稱，這裡把每一種列出來：
 * 雙打＝平抽擋群組＋網前的放網、勾對角、封網撲球；單打＝網前群組＋撲球、平抽。
 */
export const FAST_TYPES = {
  doubles: ['平抽', '平擋', '彈後場', '網前放網', '勾對角', '封網撲球'],
  singles: ['放網', '搓球', '勾對角', '挑球', '撲球', '平抽'],
};
export const fastTypes = (discipline) => (isDoubles(discipline) ? FAST_TYPES.doubles : FAST_TYPES.singles);

// ---------- 其他欄位 ----------
export const DIRECTIONS = ['直線', '斜線', '中路'];
export const INITIATIVES = ['主動', '相持', '被動'];
export const FORMATIONS = ['前後進攻', '左右平行防守', '輪轉過渡中'];
export const END_TYPES = ['主動得分', '受迫失誤', '非受迫失誤'];
export const ERROR_REASONS = {
  doubles: ['下網', '出界', '發接發失誤', '搶球/讓球', '輪轉空檔', '體力下降', '其他'],
  singles: ['下網', '出界', '發接發失誤', '步法不到位', '判斷失誤', '體力下降', '其他'],
};
export const errorReasons = (discipline) => (isDoubles(discipline) ? ERROR_REASONS.doubles : ERROR_REASONS.singles);
export const KEY_PLAYERS = { doubles: ['A', 'B', 'AB配合'], singles: ['A'] };
export const keyPlayers = (discipline) => (isDoubles(discipline) ? KEY_PLAYERS.doubles : KEY_PLAYERS.singles);
export const RALLY_PATTERNS = {
  doubles: ['連貫下壓', '多拍拉吊', '防反逆轉', '前場快節奏'],
  singles: ['下壓進攻', '多拍拉吊', '防守反擊', '網前控制'],
};
export const rallyPatterns = (discipline) => (isDoubles(discipline) ? RALLY_PATTERNS.doubles : RALLY_PATTERNS.singles);
/** 主導態勢規則（5.2）對應的名稱：counter＝第 1 條、press＝第 2 條、fast＝第 3 條、long＝第 4 條。 */
export function patternName(discipline, rule) {
  const d = isDoubles(discipline);
  return {
    counter: d ? '防反逆轉' : '防守反擊',
    press: d ? '連貫下壓' : '下壓進攻',
    fast: d ? '前場快節奏' : '網前控制',
    long: '多拍拉吊',
  }[rule];
}
export const MODES = { shot: '逐拍', rally: '只記回合' };

/** 拍數區間（回合長度統計與 Shot_Bin）。 */
export const SHOT_BINS = [
  { id: '1-4', lo: 1, hi: 4 },
  { id: '5-10', lo: 5, hi: 10 },
  { id: '11-20', lo: 11, hi: 20 },
  { id: '21+', lo: 21, hi: Infinity },
];
export const shotBin = (n) => (Number.isFinite(n) && n > 0 ? SHOT_BINS.find(b => n >= b.lo && n <= b.hi).id : null);

/** 推導與統計用的可調門檻。 */
export const DEFAULTS = {
  targetedRun: 4,     // 同一人連續擊球幾拍以上算「被針對」
  longRally: 11,      // 「多拍後的下一分」的前一回合拍數門檻
  smallSample: 5,     // 分母小於這個數，介面標示「樣本少」
};
