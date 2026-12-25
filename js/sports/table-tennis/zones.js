// 球桌的落點格（規格 2.3）。編號與左右對應直接用平台共用的 tagging-zones（和羽球同一套）：
//         （球網）
//   1 短左   2 短中   3 短右        第 1 排「短」：離網 0–0.46 m
//   4 半左   5 半中   6 半右        第 2 排「半出台」：0.46–0.91 m
//   7 長左   8 長中   9 長右        第 3 排「長」：0.91–1.37 m
//         （端線）
// 一律用「站在那個半桌後面、面向球網的那一方」的視角。這裡只加桌球自己的排名、正反手位與匯出文字。
import { isZone, zoneRow, zoneCol, directionOf, zoneToScreen, screenToZone } from '../shared/tagging-zones.js';

export { isZone, zoneRow, zoneCol, directionOf, zoneToScreen, screenToZone };

/** 球桌尺寸（公尺）。 */
export const TABLE = { length: 2.74, width: 1.525, height: 0.76, netHeight: 0.1525 };
export const ROW_NAME = ['短', '半出台', '長'];
export const ROW_EDGES_M = [0, 0.46, 0.91, 1.37];
export const isEndZone = (z) => isZone(z) || z === 'OUT' || z === 'NET';
/** 落點匯出：1–9 → '1'…'9'；OUT → 出界；NET → 下網；沒有 → ''。 */
export const END_LABEL = { OUT: '出界', NET: '下網' };
export const endZoneLabel = (z) => (isZone(z) ? String(z) : END_LABEL[z] ?? '');
/** 匯出文字還原（匯入時用）。 */
export function parseEndZone(v) {
  if (v === 'OUT' || v === '出界') return 'OUT';
  if (v === 'NET' || v === '下網') return 'NET';
  const n = Number(v);
  return isZone(n) ? n : null;
}
/** 發球長短：由落點的排推導（短／半出台／長）。 */
export const rowName = (z) => (isZone(z) ? ROW_NAME[zoneRow(z)] : null);

/**
 * 對接球者而言的「正手位／中路／反手位」。欄 0＝接球者的左、2＝右（接球者視角）；
 * 右手球員的右欄是正手位、左欄是反手位；左手相反；中欄＝中路（追身）。
 */
export function sideFor(zone, hand = 'R') {
  if (!isZone(zone)) return null;
  const c = zoneCol(zone);
  if (c === 1) return '中路';
  const right = c === 2;
  return (hand === 'L' ? !right : right) ? '正手位' : '反手位';
}
/** Placement：「正手位短」「中路長」「反手位半出台」。 */
export function placementOf(zone, hand = 'R') {
  if (!isZone(zone)) return null;
  return sideFor(zone, hand) + rowName(zone);
}
export const SIDE_NAMES = ['反手位', '中路', '正手位'];
