// 標記用的 3×3 落點區域（1–9，2、5、8 是中路）。平台共用的純計算模組：實作在 badminton/zones.js，這裡只重新匯出。
export { isZone, isEndZone, zoneRow, zoneCol, isMiddle, endZoneLabel, directionOf, zoneToScreen, screenToZone } from '../badminton/zones.js';
