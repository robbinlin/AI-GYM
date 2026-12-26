// 匹克球場的幾何（docs/SPORTS_SCIENCE_SPEC.md C.2）：自動分析用的球場規格、地標表、場線、非截擊區（廚房）。
// 純資料與純函式，不碰 DOM；只 import 平台共用的 court-auto（不 import 別的運動）。
// 座標：原點在球場中心地面，x 橫向（邊線 x = ±3.05）、y 縱向（底線 y = ±6.705）、z 向上，公尺。
//   球場座標：近端（靠鏡頭）的半場 y < 0。比賽座標：我方的半場 y < 0（近端是對方時旋轉 180°，court-auto 的 toMatchFrame）。
// 尺寸：13.41 × 6.10 m；非截擊區線離網 2.13 m（7 ft）；網高：邊柱 0.914 m（36 in）、中央 0.864 m（34 in）；網柱在邊線外 0.305 m（12 in）。
import { courtSpec } from '../shared/court-auto.js';

export const COURT_LEN = 13.41, COURT_W = 6.10;
export const HALF_LEN = COURT_LEN / 2, HALF_W = COURT_W / 2;
export const KITCHEN = 2.13;                 // 非截擊區線離網的距離
export const NET_POST = 0.914, NET_CENTER = 0.864;
export const POST_OUT = 0.305;               // 網柱在邊線外多遠

const mk = (id, name, p, kind = 'ground') => ({ id, name, p, kind });
/**
 * 地標（id 沿用共用 court-auto 的慣例：結尾 N／F＝近端／遠端半場，最後的 +／−＝x 的正負側；網柱以 post 開頭）。
 * 「左／右」是站在近端底線後面、面向球網時的左右（x 負＝左）。
 */
export function landmarks() {
  const W = HALF_W, L = HALF_LEN, K = KITCHEN, PX = HALF_W + POST_OUT;
  return [
    mk('cornerN-', '近端底線・左角', [-W, -L, 0]), mk('cornerN+', '近端底線・右角', [W, -L, 0]),
    mk('centerBackN', '近端底線・中點（中線）', [0, -L, 0]),
    mk('kitchenN-', '近端非截擊區線・左邊線', [-W, -K, 0]), mk('kitchenN+', '近端非截擊區線・右邊線', [W, -K, 0]),
    mk('centerKitchenN', '近端非截擊區線・中點（中線）', [0, -K, 0]),
    mk('kitchenF-', '遠端非截擊區線・左邊線', [-W, K, 0]), mk('kitchenF+', '遠端非截擊區線・右邊線', [W, K, 0]),
    mk('centerKitchenF', '遠端非截擊區線・中點（中線）', [0, K, 0]),
    mk('cornerF-', '遠端底線・左角', [-W, L, 0]), mk('cornerF+', '遠端底線・右角', [W, L, 0]),
    mk('centerBackF', '遠端底線・中點（中線）', [0, L, 0]),
    mk('post-', '左網柱・地面', [-PX, 0, 0]), mk('post+', '右網柱・地面', [PX, 0, 0]),
    mk('postTop-', '左網柱・頂端', [-PX, 0, NET_POST], 'net'), mk('postTop+', '右網柱・頂端', [PX, 0, NET_POST], 'net'),
  ];
}
export const CLICK_ORDER = landmarks().map(l => l.id);

/** 場線（地面線段 [[x0,y0],[x1,y1]]）：底線、邊線、非截擊區線、中線（兩個半場各一段，從非截擊區線到底線）。 */
export function groundLines() {
  const W = HALF_W, L = HALF_LEN, K = KITCHEN;
  return [
    [[-W, -L], [W, -L]], [[-W, L], [W, L]], [[-W, -L], [-W, L]], [[W, -L], [W, L]],
    [[-W, -K], [W, -K]], [[-W, K], [W, K]], [[0, -K], [0, -L]], [[0, K], [0, L]],
  ];
}
/** 疊圖用的線段（共用 court-auto 的 lines 格式）：場線＋網（網柱頂到中央）。 */
export function courtLines() {
  const PX = HALF_W + POST_OUT;
  const g = groundLines().map(([a, b]) => ({ kind: 'line', a: [a[0], a[1], 0], b: [b[0], b[1], 0] }));
  g.push({ kind: 'net', a: [-PX, 0, NET_POST], b: [0, 0, NET_CENTER] }, { kind: 'net', a: [0, 0, NET_CENTER], b: [PX, 0, NET_POST] });
  g.push({ kind: 'net', a: [-PX, 0, 0], b: [PX, 0, 0] });
  return g;
}

/** 給 js/sports/shared/court-auto.js 的球場規格（createCourtAuto(PICKLEBALL_SPEC)）。 */
export const PICKLEBALL_SPEC = courtSpec({
  id: 'pickleball', halfW: HALF_W, halfLen: HALF_LEN, netHeight: NET_POST,
  landmarks: landmarks(), lines: courtLines(), clickOrder: CLICK_ORDER,
  mistakeHint: '最常見的原因是某幾個點放錯位置（照示意圖的位置點），或把非截擊區線和底線點錯。',
});
/** 給 js/app/shared/court-observe.js 的 observeCourt(video, { court })。 */
export const OBSERVE_COURT = { halfW: HALF_W, halfLen: HALF_LEN, groundLines: [...groundLines(), [[-HALF_W, 0], [HALF_W, 0]]] };
/** 給 js/app/shared/court-viewer3d.js 的 opts.court：場線（都是 'b'）、非截擊區著色。 */
export function viewerCourt() {
  const W = HALF_W, K = KITCHEN;
  return {
    // netDepth：3D 裡網子從網頂往下畫多寬（只是外觀；匹克球網約 0.76 m 高的網面，下緣離地約 0.1 m）
    halfLen: HALF_LEN, halfW: HALF_W, netCenter: NET_CENTER, netPost: NET_POST, netDepth: 0.76,
    lines: groundLines().map(([a, b]) => [a[0], a[1], b[0], b[1], 'b']),
    fills: [{ x0: -W, y0: -K, x1: W, y1: 0, color: 0x6b4f2a, opacity: 0.55 }, { x0: -W, y0: 0, x1: W, y1: K, color: 0x6b4f2a, opacity: 0.55 }],
  };
}

// ---------- 非截擊區（廚房）的幾何（比賽座標或球場座標都適用：只看離網的距離） ----------
/** 離網的距離（m）。 */
export const netDist = (y) => Math.abs(y);
/** 腳點在非截擊區裡（離網 < 2.13 m；不含遲滯）。 */
export const inKitchen = (y) => Math.abs(y) < KITCHEN;
/** 離非截擊區線的距離：正＝在線後（離網較遠），負＝在非截擊區裡。 */
export const behindKitchenLine = (y) => Math.abs(y) - KITCHEN;

/**
 * 標記用九宮格區域的中心（比賽座標，公尺）：team 的半場、以 team 面向球網的視角命名（1–3 是第 1 排＝非截擊區）。
 * 匹克球的列：第 1 排＝非截擊區（離網 0–2.13 m），第 2、3 排平分剩下的長度。只給 3D 重播畫「示意」弧線用。
 */
export function zoneCenter(team, zone) {
  if (!Number.isInteger(zone) || zone < 1 || zone > 9) return null;
  const row = Math.floor((zone - 1) / 3), col = (zone - 1) % 3;
  const rest = (HALF_LEN - KITCHEN) / 2;
  const d = row === 0 ? KITCHEN / 2 : KITCHEN + rest * (row - 0.5);
  const lateral = team === 'Us' ? col - 1 : 1 - col;   // 我方面向 +y，左＝−x；對方面向 −y，左＝+x
  return { x: lateral * (COURT_W / 3), y: team === 'Us' ? -d : d };
}
