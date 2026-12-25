// 桌球標記的所有選項（賽別、技術、方向、主動性、結局、失誤原因、段落）。
// 介面、推導、統計、匯出都從這裡讀，不在別處寫死字串；改選項只改這一個檔（規格 4.3）。
// 規則的預設值是規劃者對國際桌總規則的理解，全部做成可調的設定，不在這裡斷言「現行正式規則」（規格開頭與第 13 節）。

/** 賽別。雙打＝MD／WD／XD。 */
export const DISCIPLINES = [
  { id: 'MS', name: '男子單打', doubles: false },
  { id: 'WS', name: '女子單打', doubles: false },
  { id: 'MD', name: '男子雙打', doubles: true },
  { id: 'WD', name: '女子雙打', doubles: true },
  { id: 'XD', name: '混合雙打', doubles: true },
];
export const DISCIPLINE_IDS = DISCIPLINES.map(d => d.id);
export const isDoubles = (discipline) => !!DISCIPLINES.find(d => d.id === discipline)?.doubles;

/** 隊伍與球員代碼（匯出一律用代碼，名稱另外放在比賽資訊）。 */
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
/** 'Us_A' → { team:'Us', player:'A' }；不合法回傳 null。 */
export function parseHitter(code) {
  const m = /^(Us|Opp)_([AB12])$/.exec(String(code || ''));
  return m ? { team: m[1], player: m[2] } : null;
}

export const HANDS = ['R', 'L'];
export const HAND_NAME = { R: '右手', L: '左手' };
export const GRIPS = ['shakehand', 'penhold'];
export const GRIP_NAME = { shakehand: '橫拍', penhold: '直拍' };
export const STROKE_HANDS = ['FH', 'BH'];
export const STROKE_HAND_NAME = { FH: '正手', BH: '反手' };
export const DISTS = ['近台', '中台', '遠台'];

// ---------- 計分設定（規格 2.4） ----------
export const POINT_CHOICES = [11, 21];
export const BEST_OF_CHOICES = [1, 3, 5, 7];
/** 某個每局分數的預設設定。自訂分數時：每人連發 2 球、關鍵分門檻＝分數−2、決勝局換邊＝floor(分數/2)。 */
export function defaultScoring(points = 11) {
  const p = Number.isInteger(points) && points >= 3 ? points : 11;
  if (p === 21) return { points: 21, bestOf: 5, serveEvery: 5, keyPointFrom: 18, decidingSwitchAt: 10, expedite: false };
  return { points: p, bestOf: 5, serveEvery: 2, keyPointFrom: p === 11 ? 9 : Math.max(1, p - 2), decidingSwitchAt: Math.floor(p / 2), expedite: false };
}
/** 計分設定的錯誤（中文）。設定畫面與 validateMatch 共用。 */
export function scoringErrors(s) {
  const errs = [];
  if (!s || typeof s !== 'object') return ['計分設定不是物件'];
  const int = (v) => Number.isInteger(v);
  if (!int(s.points) || s.points < 3 || s.points > 99) errs.push(`每局分數要是 3–99 的整數：${s.points}`);
  if (!BEST_OF_CHOICES.includes(s.bestOf)) errs.push(`幾局幾勝只能是 ${BEST_OF_CHOICES.join('、')} 局：${s.bestOf}`);
  if (!int(s.serveEvery) || s.serveEvery < 1 || s.serveEvery > 10) errs.push(`每人連發球數要是 1–10 的整數：${s.serveEvery}`);
  else if (int(s.points) && (2 * (s.points - 1)) % s.serveEvery !== 0) errs.push(`每人連發 ${s.serveEvery} 球和每局 ${s.points} 分搭不起來：2×(${s.points}−1)＝${2 * (s.points - 1)} 要是 ${s.serveEvery} 的倍數`);
  if (!int(s.keyPointFrom) || s.keyPointFrom < 0 || (int(s.points) && s.keyPointFrom > s.points)) errs.push(`關鍵分門檻要是 0 到每局分數之間的整數：${s.keyPointFrom}`);
  if (!int(s.decidingSwitchAt) || s.decidingSwitchAt < 1 || (int(s.points) && s.decidingSwitchAt >= s.points)) errs.push(`決勝局換邊分數要是 1 到（每局分數−1）的整數：${s.decidingSwitchAt}`);
  if (typeof s.expedite !== 'boolean') errs.push('輪換發球法的設定要是 true 或 false');
  return errs;
}
export const gamesToWin = (bestOf) => Math.ceil(bestOf / 2);

// ---------- 技術（規格 4.3） ----------
// 每個群組：serve＝只有第 1 拍；receive＝第 2 拍排最前；attack／control／defense＝第 2 拍以後；
// defenseFirst＝第 3 拍以後排前面；other＝都有。同一個名稱可以出現在兩個群組（例如「擰拉」），以第一個出現的群組為準。
export const SHOT_GROUPS = [
  { id: 'serve', name: '發球', types: ['下旋', '不轉', '側下旋', '側上旋', '上旋急長', '逆旋轉', '其他發球'] },
  { id: 'receive', name: '接發球', types: ['擺短', '劈長', '搓球', '挑打', '擰拉', '接發搶拉'] },
  { id: 'attack', name: '進攻', types: ['拉球（弧圈球）', '快攻', '扣殺', '擰拉', '挑打', '反拉', '快帶'] },
  { id: 'control', name: '控制', types: ['搓球', '擺短', '劈長'] },
  { id: 'defense', name: '防守', types: ['擋球', '放高球', '削球'] },
  { id: 'other', name: '其他', types: ['其他'] },
];
export const SERVE_TYPES = SHOT_GROUPS[0].types;
/** 全部技術名稱（不重複，依表的順序）。 */
export const ALL_SHOT_TYPES = [...new Set(SHOT_GROUPS.flatMap(g => g.types))];
export const ATTACK_TYPES = SHOT_GROUPS.find(g => g.id === 'attack').types;
export const DEFENSE_TYPES = SHOT_GROUPS.find(g => g.id === 'defense').types;
/** 第 shotNo 拍的這個技術算哪個群組（第 2 拍的「擰拉」算接發球；第 3 拍以後的「擰拉」算進攻）。 */
export function groupOf(type, shotNo = 3) {
  if (type == null) return null;
  if (shotNo === 1) return SERVE_TYPES.includes(type) ? 'serve' : type === '其他' ? 'other' : null;
  const order = shotNo === 2 ? ['receive', 'attack', 'control', 'defense', 'other'] : ['attack', 'control', 'defense', 'other'];
  for (const id of order) if (SHOT_GROUPS.find(g => g.id === id).types.includes(type)) return id;
  return null;
}
/** 這一拍是不是「進攻群組」的技術（接發搶拉、擰拉、挑打在第 2 拍也算主動的攻擊；這裡只看進攻表）。 */
export const isAttack = (type) => ATTACK_TYPES.includes(type) || type === '接發搶拉';
/**
 * 介面用：第 shotNo 拍可以選的技術，依群組分好、排好。回傳 [{ id, name, types }]。
 * 第 1 拍：發球＋其他；第 2 拍：接發球排最前，其後進攻、控制、防守、其他；第 3 拍以後：防守排前面，其後進攻、控制、其他。
 */
export function shotTypeOptions(shotNo) {
  const g = (id) => SHOT_GROUPS.find(x => x.id === id);
  let ids;
  if (shotNo === 1) ids = ['serve', 'other'];
  else if (shotNo === 2) ids = ['receive', 'attack', 'control', 'defense', 'other'];
  else ids = ['defense', 'attack', 'control', 'other'];
  return ids.map(id => ({ id, name: g(id).name, types: [...g(id).types] }));
}
/** 這個技術能不能出現在第 shotNo 拍。 */
export const typeAllowed = (type, shotNo) => type == null || shotTypeOptions(shotNo).some(g => g.types.includes(type));

// ---------- 其他欄位 ----------
export const SERVE_LENGTHS = ['短', '半出台', '長'];
export const DIRECTIONS = ['直線', '斜線', '中路'];
export const INITIATIVES = ['主動', '相持', '被動'];
export const END_TYPES = ['主動得分', '受迫失誤', '非受迫失誤'];
export const ERROR_REASONS = ['下網', '出界', '發球失誤', '接發球失誤', '漏接', '判斷旋轉錯誤', '其他'];
export const KINDS = ['point', 'let', 'penalty'];
export const KIND_NAME = { point: '一般', let: '重發', penalty: '判罰一分' };
export const MODES = { shot: '逐拍', rally: '只記回合' };

/** 主動性建議（手動優先）：進攻群組 → 主動；防守群組 → 被動；其餘 → 相持。 */
export function suggestInitiative(type, shotNo = 3) {
  if (type == null) return null;
  // 第 2 拍的擰拉、挑打同時在接發球與進攻表裡，算進攻；接發搶拉也是主動上手
  if (shotNo >= 2 && isAttack(type)) return '主動';
  if (DEFENSE_TYPES.includes(type)) return '被動';
  return '相持';
}

// ---------- 段落（規格 6.2，三段法） ----------
// 每一拍依拍序屬於哪一段。之後要加四段法，只要在 PHASE_SCHEMES 加一張表。
export const PHASE_SCHEMES = {
  three: { name: '三段法', phases: ['發搶段', '接搶段', '相持段'], of: (shotNo) => (shotNo === 1 || shotNo === 3 ? '發搶段' : shotNo === 2 || shotNo === 4 ? '接搶段' : shotNo >= 5 ? '相持段' : null) },
};
export const PHASES = PHASE_SCHEMES.three.phases;
export const phaseOf = (shotNo, scheme = 'three') => (Number.isInteger(shotNo) && shotNo >= 1 ? PHASE_SCHEMES[scheme].of(shotNo) : null);

/** 拍數區間（回合長度統計與 Shot_Bin）。 */
export const SHOT_BINS = [
  { id: '1-2', lo: 1, hi: 2 },
  { id: '3-4', lo: 3, hi: 4 },
  { id: '5-8', lo: 5, hi: 8 },
  { id: '9+', lo: 9, hi: Infinity },
];
export const shotBin = (n) => (Number.isFinite(n) && n > 0 ? SHOT_BINS.find(b => n >= b.lo && n <= b.hi).id : null);

/** 推導與統計用的可調門檻。 */
export const DEFAULTS = {
  smallSample: 5,          // 分母小於這個數，介面標示「樣本少」
  expediteCheckShots: 26,  // 輪換發球法：拍數達到這個數而發球方得分時提示檢查（接發方回擊滿 13 板）
};

/** 字串欄位的長度上限（validateMatch 用）。 */
export const LIMITS = { title: 120, name: 60, note: 500, style: 60, event: 120, short: 40, rallies: 5000, shots: 400 };
