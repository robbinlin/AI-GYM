// 九宮格區域：區域編號的意義、方向推導、以及「區域 ↔ 畫面上的球場圖」對應。
// 區域一律用「站在那個半場、面向球網的那一隊」的視角命名：
//         （球網）
//   1 前左   2 前中   3 前右
//   4 中左   5 中中   6 中右
//   7 後左   8 後中   9 後右
//         （底線）
// 球場圖固定「我方在下、對方在上」，不隨換邊改變。對方面向球網是朝畫面下方，所以對方的「左」在畫面右邊、
// 對方的「前排」在對方半場靠網的那一列。這個對應只寫在這個檔裡。

export const ZONES = [1, 2, 3, 4, 5, 6, 7, 8, 9];
export const ZONE_NAME = { 1: '前左', 2: '前中', 3: '前右', 4: '中左', 5: '中中', 6: '中右', 7: '後左', 8: '後中', 9: '後右' };
export const END_SPECIAL = ['OUT', 'NET'];
/** 落點的匯出文字：1–9 照數字，OUT＝出界，NET＝掛網。 */
export const END_LABEL = { OUT: '出界', NET: '掛網' };

export const isZone = (z) => Number.isInteger(z) && z >= 1 && z <= 9;
export const isEndZone = (z) => isZone(z) || z === 'OUT' || z === 'NET';
/** 列：0 前排（1–3）、1 中排（4–6）、2 後排（7–9）。 */
export const zoneRow = (z) => (isZone(z) ? Math.floor((z - 1) / 3) : null);
/** 欄（該隊自己的視角）：0 左、1 中、2 右。 */
export const zoneCol = (z) => (isZone(z) ? (z - 1) % 3 : null);
/** 2、5、8 是中路／結合部。 */
export const isMiddle = (z) => zoneCol(z) === 1;
export const ROW_NAME = ['前排', '中排', '後排'];

/** 落點匯出：1–9 → '1'…'9'；OUT → 出界；NET → 掛網；沒有 → ''。 */
export const endZoneLabel = (z) => (isZone(z) ? String(z) : END_LABEL[z] ?? '');

/**
 * 球路方向：起點（擊球者視角）＋落點（接球方視角）。
 * 兩隊面對面，擊球者的左邊對著接球方的右邊，所以「左→右」「右→左」是直線，「左→左」「右→右」是斜線。
 *   落點缺、OUT、NET → null
 *   落點在中間欄 → 中路（不需要起點）
 *   起點缺 → null
 *   起點中間欄、落點左或右 → 斜線
 */
export function directionOf(startZone, endZone) {
  if (!isZone(endZone)) return null;
  const e = zoneCol(endZone);
  if (e === 1) return '中路';
  if (!isZone(startZone)) return null;
  const s = zoneCol(startZone);
  if (s === 1) return '斜線';
  return s !== e ? '直線' : '斜線';
}

/**
 * 區域在「世界座標」的左右：-1、0、+1，+1 是我方面向球網時的右手邊（3D 重播的 x 正向）。
 * 我方的左（欄 0）是 -1；對方面向我方，對方的左（欄 0）是 +1。
 * 畫面球場圖由左到右的欄 c 剛好等於 lateral + 1（zoneToScreen 用同一個對應），所以 2D 圖與 3D 不會左右相反。
 */
export function zoneLateral(team, zone) {
  if (!isZone(zone)) return null;
  const col = zoneCol(zone);
  return team === 'Us' ? col - 1 : 1 - col;
}

/**
 * 區域 → 畫面上的格子。畫面是 6 列 × 3 欄：r 0–2 是對方半場（0 是對方底線），r 3–5 是我方半場（5 是我方底線）；
 * c 0–2 由畫面左到右。
 */
export function zoneToScreen(team, zone) {
  if (!isZone(zone)) return null;
  const row = zoneRow(zone), col = zoneCol(zone);
  return { r: team === 'Us' ? 3 + row : 2 - row, c: zoneLateral(team, zone) + 1 };
}

/** 畫面上的格子 → { team, zone }，team 是那個半場的主人；超出範圍回傳 null。 */
export function screenToZone(r, c) {
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 5 || c < 0 || c > 2) return null;
  if (r >= 3) return { team: 'Us', zone: (r - 3) * 3 + c + 1 };
  return { team: 'Opp', zone: (2 - r) * 3 + (2 - c) + 1 };
}
