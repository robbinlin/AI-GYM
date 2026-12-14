// 排球場模型（球場座標，公尺，右手系）：原點在球網正下方的地面，x 沿長邊（網在 x = 0，x < 0 是 A 隊），
// y 沿寬邊，z 向上。地標表給校正用，場線線段給 viewer 與疊圖用。

export const HALF_LEN = 9;          // 端線 x = ±9
export const HALF_WID = 4.5;        // 邊線 y = ±4.5
export const ATTACK_X = 3;          // 進攻線 x = ±3
export const NET_HEIGHT = { men: 2.43, women: 2.24 };
export const ANTENNA_ABOVE = 0.8;   // 標誌桿高出網頂
export const BALL_R = 0.105;        // 球半徑
export const BALL_M = 0.27;         // 球質量（kg）
export const REACH_MAX = 3.6;       // 可觸及高度上限
export const G = 9.81;

/** 預設阻力係數 k = ½ρ·Cd·A/m（m⁻¹），ρ = 1.2、Cd = 0.3、A = π·0.105²。 */
export const DRAG_K = 0.5 * 1.2 * 0.3 * Math.PI * BALL_R * BALL_R / BALL_M;

/**
 * 可點選的地標。ground：地面 10 點；net：網頂 2 點（z 依網高）。
 * id 固定，校正介面與測試都用這些 id。
 */
export function landmarks(netHeight = NET_HEIGHT.men) {
  const L = HALF_LEN, W = HALF_WID, A = ATTACK_X;
  return [
    { id: 'cornerA-', name: 'A 隊端線左角', p: [-L, -W, 0], kind: 'ground' },
    { id: 'cornerA+', name: 'A 隊端線右角', p: [-L, W, 0], kind: 'ground' },
    { id: 'cornerB-', name: 'B 隊端線左角', p: [L, -W, 0], kind: 'ground' },
    { id: 'cornerB+', name: 'B 隊端線右角', p: [L, W, 0], kind: 'ground' },
    { id: 'center-', name: '中線左端', p: [0, -W, 0], kind: 'ground' },
    { id: 'center+', name: '中線右端', p: [0, W, 0], kind: 'ground' },
    { id: 'attackA-', name: 'A 隊進攻線左端', p: [-A, -W, 0], kind: 'ground' },
    { id: 'attackA+', name: 'A 隊進攻線右端', p: [-A, W, 0], kind: 'ground' },
    { id: 'attackB-', name: 'B 隊進攻線左端', p: [A, -W, 0], kind: 'ground' },
    { id: 'attackB+', name: 'B 隊進攻線右端', p: [A, W, 0], kind: 'ground' },
    { id: 'net-', name: '網頂左端（標誌桿）', p: [0, -W, netHeight], kind: 'net' },
    { id: 'net+', name: '網頂右端（標誌桿）', p: [0, W, netHeight], kind: 'net' },
  ];
}

export function landmarkById(id, netHeight) { return landmarks(netHeight).find(l => l.id === id) || null; }

/** 場線、球網、標誌桿的 3D 線段 [[a,b]…]（給 viewer 與疊圖）。 */
export function courtLines(netHeight = NET_HEIGHT.men) {
  const L = HALF_LEN, W = HALF_WID, A = ATTACK_X, H = netHeight;
  const g = (x, y) => [x, y, 0];
  return [
    { kind: 'line', a: g(-L, -W), b: g(L, -W) }, { kind: 'line', a: g(-L, W), b: g(L, W) },
    { kind: 'line', a: g(-L, -W), b: g(-L, W) }, { kind: 'line', a: g(L, -W), b: g(L, W) },
    { kind: 'line', a: g(0, -W), b: g(0, W) },
    { kind: 'line', a: g(-A, -W), b: g(-A, W) }, { kind: 'line', a: g(A, -W), b: g(A, W) },
    { kind: 'net', a: [0, -W, H], b: [0, W, H] }, { kind: 'net', a: [0, -W, H - 1], b: [0, W, H - 1] },
    { kind: 'antenna', a: [0, -W, H - 1], b: [0, -W, H + ANTENNA_ABOVE] },
    { kind: 'antenna', a: [0, W, H - 1], b: [0, W, H + ANTENNA_ABOVE] },
  ];
}

/** 是否在球場範圍內（含線；margin 為外擴公尺數）。 */
export function inCourt(x, y, margin = 0) { return Math.abs(x) <= HALF_LEN + margin && Math.abs(y) <= HALF_WID + margin; }
/** 地面位置屬於哪一隊的半場。 */
export const sideOf = (x) => (x < 0 ? 'A' : 'B');
export const otherTeam = (t) => (t === 'A' ? 'B' : 'A');
