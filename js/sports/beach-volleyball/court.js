// 沙灘排球的球場設定（docs/beach-volleyball/SPEC.md 5.1）。純資料與純函式，Node 可直接測。
// 座標同室內排球：原點在球場中心地面，x 沿長邊（−8…+8，網在 x = 0），y 沿寬邊（−4…+4），z 向上，單位公尺。
// 功能 B（自動追蹤）沒有通過 M0（見 docs/beach-volleyball/TEST_REPORT.md），這裡只先把常數與地標定好，供日後使用與測試。

export const COURT = Object.freeze({
  halfLen: 8, halfWid: 4, attackX: null, netHeight: 2.43, antennaAbove: 0.8,
  ballR: 0.107, ballM: 0.27, freeZone: 3, teamSize: 2, blockCountsAsTouch: true,
});

/** 地標：四個角（必要）、標誌桿與網頂帶交點（至少一個）、標誌桿頂（可選）。 */
export function landmarks(netHeight = COURT.netHeight) {
  const { halfLen: L, halfWid: W, antennaAbove: A } = COURT;
  return [
    { id: 'c1', label: '近左角', world: [-L, -W, 0], required: true },
    { id: 'c2', label: '近右角', world: [L, -W, 0], required: true },
    { id: 'c3', label: '遠右角', world: [L, W, 0], required: true },
    { id: 'c4', label: '遠左角', world: [-L, W, 0], required: true },
    { id: 'n1', label: '近側標誌桿與網頂', world: [0, -W, netHeight], required: false, group: 'net' },
    { id: 'n2', label: '遠側標誌桿與網頂', world: [0, W, netHeight], required: false, group: 'net' },
    { id: 'a1', label: '近側標誌桿頂', world: [0, -W, netHeight + A], required: false },
    { id: 'a2', label: '遠側標誌桿頂', world: [0, W, netHeight + A], required: false },
  ];
}

/** 校正點夠不夠：四個角都要、網頂至少一個。回傳 { ok, missing: [...], message } */
export function checkLandmarks(points) {
  const have = new Set(Object.keys(points || {}).filter(k => points[k]));
  const corners = ['c1', 'c2', 'c3', 'c4'].filter(k => !have.has(k));
  if (corners.length) return { ok: false, missing: corners, message: '沙灘球場只有四個角可以對位，請把鏡頭拉遠或架高，讓四個角都入鏡。' };
  if (!have.has('n1') && !have.has('n2')) return { ok: false, missing: ['n1'], message: '請至少點一個標誌桿與網頂帶的交點，四個地面點沒有多餘的點可以檢查。' };
  return { ok: true, missing: [], message: '' };
}

/** 場線（地面上的線段）：四條邊界與網的投影。 */
export function courtLines() {
  const { halfLen: L, halfWid: W } = COURT;
  return [
    [[-L, -W, 0], [L, -W, 0]], [[L, -W, 0], [L, W, 0]], [[L, W, 0], [-L, W, 0]], [[-L, W, 0], [-L, -W, 0]],
    [[0, -W, 0], [0, W, 0]],
  ];
}

/** (x, y) 在界內嗎？margin 為容許的外擴（公尺）。 */
export function inCourt(x, y, margin = 0) {
  return Math.abs(x) <= COURT.halfLen + margin && Math.abs(y) <= COURT.halfWid + margin;
}

/** 場地哪一側：'A'（x < 0）或 'B'（x > 0）；在網的正下方回 null。 */
export function sideOf(x, eps = 1e-9) { return x < -eps ? 'A' : x > eps ? 'B' : null; }
