// 匹克球的推導（規格 4.7、4.8）：一致性提示、到網前（廚房）的拍序、第三拍、丁克回合。共同的推導在 kit.js。
import * as K from './kit.js';
import { S } from './model.js';
import { THIRD_TYPES, DINK, VOLLEY } from './vocab.js';
import { isZone, zoneRow } from '../shared/tagging-zones.js';

export const deriveRally = (match, i, tl, o) => withExtras(K.deriveRally(S, match, i, tl, o));
export const deriveMatch = (match, o) => K.deriveMatch(S, match, o).map(withExtras);
export const deriveShots = (match, rally, serveTeam) => K.deriveShots(S, match, rally, serveTeam);

function withExtras(d) {
  d.kitchen = { Us: kitchenArrival(d.shots, 'Us'), Opp: kitchenArrival(d.shots, 'Opp') };
  d.thirdShot = thirdShot(d.shots);
  d.dink = isDinkRally(d.shots);
  d.notes = consistencyNotes(d.shots);
  return d;
}

/** 到網前：某隊在這一回合第一次有球員在第 1 排（廚房線附近，起點 1–3）擊球的拍序（1 起算）；沒有就 null。 */
export function kitchenArrival(dshots, team) {
  const s = dshots.find(x => x.team === team && isZone(x.startZone) && zoneRow(x.startZone) === 0);
  return s ? s.no : null;
}
/** 第 3 拍的選擇（第三拍小球／抽球／高吊）；不是這三種就 null。 */
export function thirdShot(dshots) {
  const t = dshots[2]?.type;
  return THIRD_TYPES.includes(t) ? t : null;
}
/** 丁克回合：有連續 ≥ 4 拍都是丁克（兩隊輪流，所以雙方都在丁克）。 */
export function isDinkRally(dshots, n = 4) {
  let run = 0;
  for (const s of dshots) { run = s.type === DINK ? run + 1 : 0; if (run >= n) return true; }
  return false;
}

/**
 * 一致性提示（不擋輸入，規格 4.7）：回傳 [{ no, code, msg }]。
 *  twoBounce：第 2 或第 3 拍記成截擊；kitchenVolley：截擊而起點在第 1 排；serveKitchen：發球落點在第 1 排（廚房）。
 */
export function consistencyNotes(dshots) {
  const out = [];
  dshots.forEach((s, i) => {
    const contact = s.raw?.contact;
    if ((i === 1 || i === 2) && contact === VOLLEY) out.push({ no: s.no, code: 'twoBounce', msg: `第 ${s.no} 拍：兩跳規則：這一拍應該落地後才打，或應記為違規` });
    if (contact === VOLLEY && isZone(s.startZone) && zoneRow(s.startZone) === 0) out.push({ no: s.no, code: 'kitchenVolley', msg: `第 ${s.no} 拍：在非截擊區內截擊，是否應記為違規？` });
  });
  const sv = dshots[0];
  if (sv && isZone(sv.raw?.endZone) && zoneRow(sv.raw.endZone) === 0) out.push({ no: 1, code: 'serveKitchen', msg: '發球落在非截擊區（廚房）：建議得分方是接發方、原因「發球失誤」' });
  return out;
}
