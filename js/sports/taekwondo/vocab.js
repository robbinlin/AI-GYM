// 跆拳道（對打）標記的選項表與規則預設（規格 docs/taekwondo/SPEC.md 3、5.2）。介面、推導、統計、匯出都從這裡讀。
// 規則（分值、回合制、分差、減分上限、平分判定）近年改過好幾次，這裡只是可選的組合，不斷言哪一組是現行正式規則（規格第 13 節待確認）。

export const SIDES = ['chung', 'hong'];
export const SIDE_NAME = { chung: '青方', hong: '紅方' };
export const other = (s) => (s === 'chung' ? 'hong' : 'chung');

export const POINT_KEYS = ['punch', 'trunk', 'trunkTurn', 'head', 'headTurn', 'gamjeom'];
export const POINT_NAME = { punch: '正拳打中軀幹', trunk: '踢中軀幹', trunkTurn: '轉身踢中軀幹', head: '踢中頭部', headTurn: '轉身踢中頭部', gamjeom: '對方被判一次減分' };
export const DEFAULT_POINTS = { punch: 1, trunk: 2, trunkTurn: 4, head: 3, headTurn: 5, gamjeom: 1 };
export const TIE_BREAK = ['turningPoints', 'headCount', 'trunkCount', 'punchCount', 'fewerGamjeom'];
export const TIE_BREAK_NAME = { turningPoints: '轉身技術得分', headCount: '踢中頭部次數', trunkCount: '踢中軀幹次數', punchCount: '正拳得分次數', fewerGamjeom: '被判減分較少' };

/** 兩個預設組合（規格 3.2）。 */
export const PRESETS = {
  bo3: { format: 'bo3', rounds: 3, roundSec: 120, restSec: 60, gap: 12, gamjeomLimit: 5, tieBreak: [...TIE_BREAK], golden: null },
  cumulative: { format: 'cumulative', rounds: 3, roundSec: 120, restSec: 60, gap: 20, gamjeomLimit: 10, tieBreak: [], golden: { sec: 60, winPoints: 2, loseGamjeom: 2 } },
};
export const FORMAT_NAME = { bo3: '每回合獨立計分（三戰兩勝）', cumulative: '各回合累計' };
export const ROUND_SEC = [60, 90, 120];
export const defaultRules = (format = 'bo3') => ({ ...structuredClone(PRESETS[format] || PRESETS.bo3), points: { ...DEFAULT_POINTS } });

// ---------- 技術與事件 ----------
/** 技術與預設是否轉身（規格 5.2）。 */
export const TECHNIQUES = [
  { name: '正拳', turning: false, punch: true }, { name: '旋踢', turning: false }, { name: '前踢', turning: false }, { name: '側踢', turning: false },
  { name: '推踢', turning: false }, { name: '下壓', turning: false }, { name: '勾踢', turning: false }, { name: '後踢', turning: true },
  { name: '後旋踢', turning: true }, { name: '旋風踢', turning: true }, { name: '其他', turning: null },
];
export const TECH_NAMES = TECHNIQUES.map(t => t.name);
export const turningDefault = (name) => TECHNIQUES.find(t => t.name === name)?.turning ?? null;
export const PUNCH = '正拳';
export const TARGETS = ['trunk', 'head'];
export const TARGET_NAME = { trunk: '軀幹', head: '頭部' };
export const KINDS = ['score', 'gamjeom', 'adjust', 'attempt', 'knockdown', 'note'];
export const KIND_NAME = { score: '得分', gamjeom: '減分', adjust: '比分修正', attempt: '未得分的出腿', knockdown: '倒地讀秒', note: '備註' };
export const LEGS = ['L', 'R'];
export const LEG_NAME = { L: '左腳', R: '右腳' };
export const STANCES = ['前腳', '後腳'];
export const SITUATIONS = ['主動進攻', '反擊', '近身', '連續技'];
export const GAMJEOM_REASONS = ['出界', '倒地', '抓／抱／推', '迴避或消極', '抬腿阻擋', '攻擊腰部以下', '喊停後攻擊', '攻擊倒地的對手', '不當言行', '其他'];
export const METHODS = ['PTF', 'PTG', 'PUN', 'SUP', 'GDP', 'RSC', 'WDR', 'DSQ', '其他'];
export const METHOD_NAME = { PTF: '時間到比分領先', PTG: '分差勝', PUN: '減分達上限', SUP: '判定', GDP: '黃金得分', RSC: '裁判終止', WDR: '棄權', DSQ: '失格', 其他: '其他' };
export const EARLY_METHODS = ['RSC', 'WDR', 'DSQ', '其他'];

/** 快速輸入的五種得分（規格 4.2 第 4 點）。key：分值表的鍵。 */
export const QUICK = [
  { key: 'punch', label: '拳', technique: '正拳', target: 'trunk', turning: false },
  { key: 'trunk', label: '軀幹', technique: '旋踢', target: 'trunk', turning: false },
  { key: 'trunkTurn', label: '軀幹轉身', technique: '後踢', target: 'trunk', turning: true },
  { key: 'head', label: '頭', technique: '旋踢', target: 'head', turning: false },
  { key: 'headTurn', label: '頭轉身', technique: '後旋踢', target: 'head', turning: true },
];

/** 固定的聲明（規格 1.1）。每個畫面都要看得到。 */
export const DISCLAIMER = '本工具記錄的是你輸入的得分，不判定踢擊是否有效，不能取代電子護具或裁判。';
