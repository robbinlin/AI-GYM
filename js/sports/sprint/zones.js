// 【樁檔】短跑 v2：通過標記的時刻、分段、飛行區。歸屬：P3（docs/sprint/SPEC_V2.md 6.2 的 splitSeg／splitStart／flyTime／flySpeed）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好，等級也由它遮蔽。
//   com：comSeries 的結果加上 comSpeed 的 { xM, v, vErr, sdM }（comSpeed 是 null 時這幾項是 null）
//   crossings(com, calib, markers) → [{ m, t, sdX（公尺：這個標記位置與質心位置的誤差）, v（通過時的速度） }]，依 m 由小到大；沒有通過 → t: null
//   splits(cross, o) → [{ m, fromStart: est, segment: est }]，和 cross 一樣長；第一個標記的 segment 沒有值。o：{ tStart（第一個動作的時刻 | null）, fps, calib }
//   flyZone(cross, com, o) → null（不是兩個標記都通過）或 { lengthM, time: est, speed: est, vEntry: est, vExit: est, accelerating: true | false | null }。o：{ fps, calib }
import { hiddenEst } from './gates.js';

export function crossings(com, calib, markers) {
  return [...new Set((markers || []).map(p => p.m))].sort((a, b) => a - b).map(m => ({ m, t: null, sdX: null, v: null }));
}
export function splits(cross, { tStart, fps, calib } = {}) { return cross.map(c => ({ m: c.m, fromStart: hiddenEst(), segment: hiddenEst() })); }
export function flyZone(cross, com, { fps, calib } = {}) {
  if (cross.length < 2) return null;
  return { lengthM: cross[cross.length - 1].m - cross[0].m, time: hiddenEst(), speed: hiddenEst(), vEntry: hiddenEst(), vExit: hiddenEst(), accelerating: null };
}
