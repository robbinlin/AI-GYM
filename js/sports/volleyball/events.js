// 事件：輸入是 ball.js 的觸球點、落地、過網；輸出回合與每個觸球的類型、隊伍、觸球者。
// 1. 回合切分：只有正面證據才開新回合（拋球＋端線後的發球，或球「死掉」夠久而且球員停下來）；
//    球暫時沒看到（飛出畫面、偵測漏掉）不算回合結束，只有看到落地、外推落地之後球死掉、使用者強制、或影片結束才算。
// 2. 觸球隊伍與第幾觸：整個回合一起用動態規劃（Viterbi）決定。規則：每隊最多 3 觸、換邊一定要過網、攔網不計次；
//    證據是觸球點的位置（依深度不確定度加權）、觸球視線附近兩隊球員的距離、前後兩個觸球之間球有沒有過網。
import { BALL_R, HALF_LEN, HALF_WID, NET_HEIGHT, REACH_MAX, otherTeam } from './court.js';
import { project, imageRay } from './calib.js';
import { trajectory } from './physics.js';

export const EVENT_NAME = { toss: '拋球', serve: '發球', reception: '接發球', dig: '防守', receive: '接球', set: '舉球', attack: '攻擊', block: '攔網' };
export const EVENT_TYPES = Object.keys(EVENT_NAME);

export const EVENT_DEFAULTS = {
  blockX: 1.0,          // 攔網：離網 |x| < 1.0 m（依深度不確定度算機率）
  blockDt: 0.6,         // 攔網：對方攻擊後這麼短的時間內
  tossHSpeedServer: 5.0, // 拋球那一下的觸球者就是端線後的發球員時，水平速度放寬到這個值（跳發的拋球往前丟）
  tossHSpeed: 3.0,      // 拋球：水平速度小於 3 m/s、往上
  serveX: 8.3,          // 發球：觸球點 |x| 大於這個值（端線附近或後方）
  deadGap: 1.5,         // 回合結束後這麼久內的觸球（撿球、反彈）不算新回合
  quietGap: 1.0,        // 發球前球至少這麼久沒有在飛（被拿在手上或不在畫面）
  longDead: 4.0,        // 外推落地後超過這麼久沒有球、而且球員幾乎停下來 → 回合結束
  slowSpeed: 1.2,       // 「球員停下來」：平均水平速度 < 這個值（m/s）
  backX: 6.5,           // 後場（|x| 大於這個值）：沒看到拋球時的發球證據之一
  offCourtX: 1.5,       // 整段飛行都在端線外這麼遠（m）……
  offCourtY: 6.5,       // ……或離中線這麼遠（m）：不算比賽中的飛行
  blindMinFlight: 0.6,  // ……那一段飛行至少看到這麼久（s；發球飛行 0.8 s 以上，假軌跡多半很短）
  blindLandX: 7.0,      // ……而且外推的落點離端線不超過這麼遠（m；端線低機位的深度可以差 2–3 m，所以放寬）
  blindLandY: 4.0,      // ……離邊線不超過這麼遠（m）
  endContacts: true,    // 用不用飛行段結尾的觸球（球在球員手邊不見了）
  endMinScore: 0.3,     // ……視線上最可能的球員的可觸及分數至少這麼高
  blindQuiet: 2.0,      // 發球員沒被追到時：之前要這麼久沒有比賽中的飛行，而且球員幾乎站著，才把往對方過網的第一球當發球
  serveQuiet: 0.6,      // 發球（或拋球）前球至少這麼久沒有比賽中的飛行（發球員自己拍球、接住丟回來的球之後）
  minSigmaX: 0.15,      // 位置不確定度下限（m）
  playerSigma: 0.8,
  useImageEvidence: true,  // 隊伍證據用影像上的球位置與像素半徑（不依賴深度估計）
  radiusSigma: 0.35,    // 球的像素半徑和預期值的對數比標準差     // 觸球視線到球員的水平距離尺度（m）
  teamEvidence: 'reach',   // 隊伍的球員證據：'reach'（可觸及候選，見 reachCandidates）、'image'（影像上落在球員範圍內＋半徑）、'ray'
  posWeight: 1,         // 觸球點位置（擬合深度）證據的權重（teamEvidence 不是 'reach' 時）
  posMix: 0.1,          // 'reach'：沒有候選球員時，退回觸球點在哪一側的權重
  serverMinScore: 0.3,  // 發球員：最可能的觸球者的可觸及分數至少這麼高
  serveCrossMax: 2.5,   // 發球後這麼多秒內要往對方過網
  serveMinVx: 4,        // 球在過網前就看不到時，外推要用的最小水平速度（m/s）
  reach: {},            // reachCandidates 的參數覆寫
  depthFloorScale: 1.48, // 深度不確定度下限＝觸球點與可觸及候選距離的中位數 × 這個值
  depthFloorMin: 0.3,   // ……至少這麼大（m）
  depthCheckMin: 6,
  preServeGap: 4.0,     // 發球前這麼多秒內、沒看到發球的短「回合」是拿球、拍球
  preServeQuietGap: 12, // 發球前這麼多秒內、沒看到發球、球也沒有過網的一段（前面已經有回合結束）：撿球、把球送回給發球員
  entryServe: true,     // 球第一次被看到時已經在發球的飛行中（擊球那一下沒偵測到）：往回外推到端線，補成發球
  entryServeMinX: 4.5,  // ……第一次看到時球還在發球方的後半場（離網這麼遠，m）
  entryServeBack: 0.6,  // ……往回外推到端線不超過這麼久（s）
  entryServeZ: [1.0, 4.5], // ……外推到端線時的高度範圍（m；單一鏡頭的高度隨深度誤差變動，所以放寬）
  entryServeMaxRx: 0.7, // ……相機到球的水平視線在 x 方向的分量不超過這麼大才用（端線機位時 x 就是深度，不可信，不用這條）
  mergeAfterExtrap: true, // 前一個回合靠外推的落地結束、之後沒看到發球又有一段比賽：球其實沒落地，接回同一個回合
  mergeGap: 4.0,        // ……兩段相隔不超過這麼久（s；真正的死球到下一次發球通常 6 秒以上）
  mergeMinExtrap: 0.15, // ……前一段的落地至少外推了這麼久（s；看到球落到地板附近的不接）
  winnerFromNextServe: true, // 影片裡有下一個回合的發球時，得分方＝下一球的發球方（得分的一隊發下一球）
  nextServeMaxGap: 45,  // ……下一次發球離這個回合結束不超過這麼久（s；更久的話中間可能漏了一整個回合）
  serveKin: true,       // x 方向可信（側面機位）時，發球的擊球點和球速要像發球（擋掉場外救回來的高球被當成拋球＋發球）
  serveKinMinVx: 5.0,   // ……球往對方的水平速度至少這麼快（m/s；實拍的發球 14–19，救球的高球 2–3）
  serveKinBack: 0.6,    // ……而且照這個速度從擊球點往回外推到端線不超過這麼久（s；發球從端線後打出）
  minInProgressContacts: 2, // 前一回合結束後、沒看到發球的「回合」至少要有這麼多個觸球才輸出     // 至少這麼多個觸球才估，不然用 depthFloorMin
};

/**
 * 發球的擊球點與球速像不像發球（只在 x 方向可信時檢查）。p：擊球點，vOut：擊球後的速度，team：發球隊（A 在 x<0、往 +x 發），
 * camC：相機位置。相機到球的水平視線在 x 方向的分量超過 maxRx（端線機位：x 就是深度）或沒有相機位置時不檢查，回傳 true。
 */
export function serveKinematicsOK(p, vOut, team, camC, P = EVENT_DEFAULTS) {
  if (!camC) return true;
  const lx = p[0] - camC[0], ly = p[1] - camC[1];
  if (Math.abs(lx) > P.entryServeMaxRx * Math.hypot(lx, ly)) return true;
  if (!vOut) return false;
  const sgn = team === 'A' ? -1 : 1, vx = -sgn * vOut[0];
  if (!(vx >= P.serveKinMinVx)) return false;
  // 擊球點用「照這個速度往回外推到端線要多久」來看：球第一次被看到時可能已經飛了一小段（擊球那一下沒偵測到）
  return (HALF_LEN - sgn * p[0]) / vx <= P.serveKinBack;
}

/**
 * 可觸及候選球員（不依賴球的擬合深度）：觸球時刻球在影像上的像素 uv 定出一條視線；
 * 對每位球員，取視線上離「過他腳點的鉛直線」最近的點：水平偏離 miss（側向）、該點高度 z。
 * 高度不在 0–REACH_MAX 時，算出要沿視線水平移多遠才進入範圍（along）：
 * 往相機方向移（球員跳起來時，腳點投影到比實際遠的地方）容忍 jumpSigma，反方向只容忍腳點誤差。
 * 回傳依 score 由大到小排序的 [{ id, team, x, y, miss, z, along, score }]，只留 score ≥ minScore。
 */
export const REACH_DEFAULTS = { lateralSigma: 0.5, jumpSigma: 1.5, footPx: 8, zLo: -0.3, zHi: REACH_MAX, minScore: 0.1 };
/**
 * fitted（可省略）：{ p, sigmaP, floor } 球的擬合觸球點、其不確定度、深度不確定度下限（m）。有給時，再乘上
 * 「候選點和擬合點的水平距離」的權重，σ = max(0.3, 擬合的不確定度, floor)：
 * 深度擬合得好時它主導，深度不準時（floor 大）退回只看可觸及。
 */
export function reachCandidates(cam, uv, players, params = {}, fitted = null) {
  const R = { ...REACH_DEFAULTS, ...params };
  if (!cam || !uv || !players || !players.length) return [];
  const { origin: o, dir: d } = imageRay(cam, uv[0], uv[1]);
  const hh = d[0] * d[0] + d[1] * d[1];
  if (!(hh > 1e-9)) return [];
  const hn = Math.sqrt(hh);
  const out = [];
  for (const p of players) {
    const s = ((p.x - o[0]) * d[0] + (p.y - o[1]) * d[1]) / hh;
    if (!(s > 0)) continue;
    const q = [o[0] + s * d[0], o[1] + s * d[1], o[2] + s * d[2]];
    const miss = Math.hypot(q[0] - p.x, q[1] - p.y);
    // 高度超出範圍：沿視線要移多少水平距離（正值＝遠離相機）
    let along = 0;
    if (Math.abs(d[2]) > 1e-9) {
      const zt = q[2] < R.zLo ? R.zLo : q[2] > R.zHi ? R.zHi : q[2];
      along = (zt - q[2]) / d[2] * hn;
    } else if (q[2] < R.zLo || q[2] > R.zHi) continue;
    const gs = cam.groundSigma ? cam.groundSigma(p.x, p.y).major : 0.05;
    const sa = along < 0 ? Math.hypot(R.jumpSigma, R.footPx * gs) : Math.max(0.5, R.footPx * gs);
    let score = Math.exp(-(miss * miss) / (2 * R.lateralSigma ** 2) - (along * along) / (2 * sa * sa));
    if (fitted && fitted.p) {
      const dd = Math.hypot(q[0] - fitted.p[0], q[1] - fitted.p[1]);
      const sp = fitted.sigmaP ? Math.hypot(fitted.sigmaP[0], fitted.sigmaP[1]) : 1;
      const sd = Math.max(0.3, sp, fitted.floor || 0);
      score *= Math.exp(-(dd * dd) / (2 * sd * sd));
    }
    // 隊伍用追蹤的標籤（顏色直方圖＋大部分時間在哪一側）；試過「以此刻在哪一側為準」，實拍變差（併框、遮擋讓遠側球員的腳點落到近側）
    if (score >= R.minScore) out.push({ id: p.id, team: p.team, x: p.x, y: p.y, miss, z: q[2], along, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

const LOG0 = -1e9;
const HEIGHT_MIN = 0;   // 觸球時球心高度下限（m）
const lg = (p) => (p > 0 ? Math.log(p) : LOG0);
// 標準常態累積分佈（Abramowitz–Stegun 7.1.26）
function Phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/**
 * ball：solveBall 的結果。ctx：{ netHeight, playersAt(t), cam, clipStart, clipEnd }（後四個可省略）。
 * opts：{ labels: { [key]: type }（改事件類型）, rallyEnds: [t | { t, winner }]（在 t 強制結束回合，可指定得分方）}。
 * 回傳 { rallies, events }。
 */
export function buildEvents(ball, opts = {}, ctx = {}, params = {}) {
  const P = { ...EVENT_DEFAULTS, ...params };
  const netH = ctx.netHeight ?? NET_HEIGHT.men;
  const labels = opts.labels || {};
  const removed = new Set((opts.contactsRemove || []).map(String));   // 段尾觸球（key 是字串 'e…'）的刪除在這一層處理
  const playersAt = ctx.playersAt || null;
  const forced = (opts.rallyEnds || []).map(e => (typeof e === 'number' ? { t: e } : e)).filter(e => Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
  const segBy = new Map((ball.segments || []).map(s => [s.key, s]));

  // ---- 觸球的可觸及候選球員（依影像上的球位置，不依賴擬合深度） ----
  const contacts = ball.contacts.slice().sort((a, b) => a.t - b.t);
  const evPlayersAt = ctx.evidencePlayersAt || playersAt;
  const cam = ctx.cam || null;
  const candCache = new Map();
  const pixelOf = (c) => { const im = imageObs(c, { segBy }); return im ? [im.u, im.v] : (cam ? project(cam, c.p) : null); };
  const candOf = (c) => {
    if (!candCache.has(c.key)) candCache.set(c.key, cam && evPlayersAt ? reachCandidates(cam, pixelOf(c), evPlayersAt(c.t), P.reach, { p: c.p, sigmaP: c.sigmaP, floor: depthFloor }) : []);
    return candCache.get(c.key);
  };
  const sideOfX = (x) => (x < 0 ? 'A' : 'B');
  const clipStart = ctx.clipStart ?? (contacts.length ? contacts[0].t - 1 : 0);
  // ---- 深度的可信度（整段影片一個值）----
  // 擬合的共變異數只含像素雜訊，不含校正誤差、模型誤差、選錯局部解；實拍時觸球點沿視線常常錯好幾公尺而 σ 只有 0.1 m。
  // 用影片本身量：每個觸球，「只看側向」最可能的觸球者和擬合觸球點的水平距離，取中位數 × depthFloorScale 當沿視線的不確定度下限。
  // 模擬（深度準）約 0.4 m，實拍端線低機位約 1.6 m。
  const depthFloor = (() => {
    if (!cam || !evPlayersAt || !cam.C) return 0;
    const ds = [];
    for (const c of contacts) {
      if (c.kind === 'entry' || c.kind === 'end') continue;
      const q = reachCandidates(cam, pixelOf(c), evPlayersAt(c.t), P.reach)[0];
      if (q) ds.push(Math.hypot(q.x - c.p[0], q.y - c.p[1]));
    }
    if (ds.length < P.depthCheckMin) return P.depthFloorMin;
    ds.sort((a, b) => a - b);
    return Math.max(P.depthFloorMin, P.depthFloorScale * ds[ds.length >> 1]);
  })();
  // 觸球點 x 的不確定度：擬合的 σx 加上沿視線（水平）方向的深度下限在 x 上的分量
  const sx = (c) => {
    const s0 = c.sigmaP ? c.sigmaP[0] : 0.5;
    let rx = 1;
    if (cam && cam.C) { const dx = c.p[0] - cam.C[0], dy = c.p[1] - cam.C[1], n = Math.hypot(dx, dy) || 1; rx = dx / n; }
    return Math.max(P.minSigmaX, Math.hypot(s0, depthFloor * rx));
  };

  // ---- 飛行段結尾的觸球（kind 'end'）：視線上要有可觸及分數夠高的球員才用；用了就不再把那一段外推成落地 ----
  for (let i = contacts.length - 1; i >= 0; i--) {
    const c = contacts[i];
    if (c.kind !== 'end') continue;
    // 使用者刪掉的不用；使用者標過類型的一定用
    if (removed.has(c.key)) { contacts.splice(i, 1); continue; }
    if (labels[c.key]) continue;
    const q = P.endContacts ? candOf(c)[0] : null;
    if (!q || q.score < P.endMinScore) contacts.splice(i, 1);
  }
  const endSegs = new Set(contacts.filter(c => c.kind === 'end').map(c => c.segIn));

  // ---- 拋球與發球的證據 ----
  // 發球＝回合的第一個觸球（之前 serveQuiet 秒內球沒在比賽中飛；影片開頭之前視為沒有），
  //       觸球者站在端線後（依腳點不確定度），或是本隊離網最遠的人而且在後場，
  //       而且之後的飛行（球的水平方向沒有折返之前）往對方過網。
  // 觸球者用可觸及候選（腳點＋視線），不用球的擬合深度（端線機位、低相機時深度很不準）。
  const pBehind = (c) => Phi((Math.abs(c.p[0]) - P.serveX) / sx(c));
  // 球在 t 之前 serveQuiet 秒內有沒有「比賽中的飛行」：發球員自己拍球、拋球不算（那段的起點觸球者候選裡有他，而且沒有過網）；
  // 從地板反彈開始的段（起點不是觸球）也不算。影片開頭之前視為沒有。
  const startContactOf = new Map();
  for (const c of contacts) if (c.segOut != null) startContactOf.set(c.segOut, c);
  // 而且：之前 quietGap 秒都沒有比賽中的飛行，或球員在發球前幾乎站著（發球前兩隊站好位置；比賽中球員一直在移動）
  const quietBefore = (t, serverId = null) => quietFor(t, serverId, P.serveQuiet) && (quietFor(t, serverId, P.quietGap) || playersSlow(Math.max(clipStart, t - 2), t));
  const quietFor = (t, serverId, gap, skip = null) => {
    if (ball.crossings.some(x => x.t > t - gap && x.t < t - 0.05 && !(segBy.get(x.segKey) && offCourt(segBy.get(x.segKey))))) return false;
    for (const s of ball.segments || []) {
      if (!(s.tEnd > t - gap && s.tStart < t - 0.05)) continue;
      const c0 = startContactOf.get(s.key);
      if (!c0) continue;
      if (offCourt(s)) continue;
      if (skip && skip(s)) continue;
      if (serverId != null && candOf(c0).some(q => q.id === serverId && q.score >= P.serverMinScore)) continue;
      return false;
    }
    return true;
  };
  // 整段都在場外很遠的飛行（球僮丟球、球滾在場邊）不算比賽中的飛行
  const offCourtCache = new Map();
  function offCourt(s) {
    if (!offCourtCache.has(s.key)) {
      const { P: X } = trajectory(s.p, s.v, s.tref, [s.tStart, (s.tStart + s.tEnd) / 2, s.tEnd], s.k);
      offCourtCache.set(s.key, X.every(p => Math.abs(p[0]) > HALF_LEN + P.offCourtX || Math.abs(p[1]) > P.offCourtY));
    }
    return offCourtCache.get(s.key);
  }
  function serverOf(c) {
    const cs = candOf(c);
    // 任何一個可觸及分數夠高的候選站在端線後（依腳點不確定度），或是本隊離網最遠的人而且在後場：
    // 低機位時視線幾乎水平，同一條視線上前後好幾個人都「碰得到」，所以不只看分數最高的那位
    const pl = cs.length ? evPlayersAt(c.t) : [];
    for (const b of cs) {
      if (b.score < P.serverMinScore) break;
      const team = sideOfX(b.x), ax = Math.abs(b.x);
      const gs = cam.groundSigma ? cam.groundSigma(b.x, b.y).major : 0.05;
      const behind = Phi((ax - (HALF_LEN - 0.5)) / Math.max(0.3, REACH_DEFAULTS.footPx * gs));
      const deepest = pl.every(p => p.id === b.id || sideOfX(p.x) !== team || Math.abs(p.x) <= ax + 0.3);
      if (behind > 0.5 || (deepest && ax > P.backX)) return { team, id: b.id, x: b.x };
    }
    // 沒有符合的候選（發球員沒被追到）：退回用擬合的觸球點，依深度的可信度（sx 含整段影片的深度下限）
    if (pBehind(c) > 0.8 && c.p[2] > 1.3) return { team: sideOfX(c.p[0]), id: null, x: c.p[0] };
    return null;
  }
  // c 之後的飛行（同一條鏈、球的水平方向沒有折返之前，serveCrossMax 秒內）往對方過網
  function servedOver(c, team) {
    const other = otherTeam(team);
    let tStop = c.t + P.serveCrossMax;
    for (const n of contacts) {
      if (n.t <= c.t + 0.02) continue;
      if (n.t >= tStop) break;
      if (n.kind !== 'touch' || !n.vIn || !n.vOut || Math.sign(n.vIn[0]) !== Math.sign(n.vOut[0])) { tStop = n.t; break; }
    }
    if (ball.crossings.some(x => x.t > c.t && x.t <= tStop && x.toward === other)) return true;
    // 球在過網前就看不到了（飛出畫面、漏偵測）：從這條鏈最後看到的狀態往前外推（不含阻力，偏保守）落地點在對方場區
    let s = segBy.get(c.segOut), guard = 0;
    while (s && guard++ < 10) { const nx = contacts.find(n => n.segIn === s.key && n.t < tStop); if (!nx) break; s = segBy.get(nx.segOut); }
    if (!s || s.tEnd > tStop + 0.05) return false;   // 段尾觸球的時間是最後一個觀測，比段的 tEnd 早半格
    const { P: X, V } = trajectory(s.p, s.v, s.tref, [s.tEnd], s.k);
    const p = X[0], v = V[0], disc = v[2] * v[2] + 2 * 9.81 * Math.max(0, p[2]);
    const tl = (v[2] + Math.sqrt(disc)) / 9.81;
    const xl = p[0] + v[0] * tl;
    return sideOfX(xl) === other && Math.abs(v[0]) >= P.serveMinVx;
  }
  // 發球員沒被追到、擬合的觸球點也不在端線後（低機位時深度很不準）時的退路：只看不依賴深度的證據——
  // 之前 blindQuiet 秒都沒有比賽中的飛行、兩隊球員幾乎站著（發球前站好位置）、這一球接著往對方過網。
  // 隊伍用球的水平方向（整段發球飛行的方向比單點深度可靠）。影片開頭 1 秒內量不到球員速度，不用這條退路。
  const blindServer = (c) => {
    const v = c.vOut;
    if (!v || Math.abs(v[0]) < P.serveMinVx) return null;
    return { team: v[0] > 0 ? 'A' : 'B', id: null, x: c.p[0], blind: true };
  };
  const blindOK = (t) => {
    if (!quietFor(t, null, P.blindQuiet)) return false;
    const sp = playersSpeed(Math.max(clipStart, t - 2), t);
    return sp != null && sp < P.slowSpeed;
  };
  const quietOK = (t, sv) => (sv.blind ? blindOK(t) : quietBefore(t, sv.id));
  // 退路的「往對方過網」要更嚴：真的看到過網（不只外推）、那一段飛行看得夠久、外推的落點在球場附近
  // （假的球軌跡——場邊的東西被當成球——通常很短，而且「飛」到場外十幾公尺）
  const overOK = (c, sv) => {
    if (!servedOver(c, sv.team)) return false;
    if (!sv.blind) return true;
    const other = otherTeam(sv.team);
    if (!ball.crossings.some(x => x.t > c.t && x.t <= c.t + P.serveCrossMax && x.toward === other)) return false;
    const s = segBy.get(c.segOut);
    if (!s || s.tEnd - s.tStart < P.blindMinFlight) return false;
    const { P: X, V } = trajectory(s.p, s.v, s.tref, [s.tEnd], s.k);
    const p = X[0], v = V[0], tl = (v[2] + Math.sqrt(v[2] * v[2] + 2 * 9.81 * Math.max(0, p[2]))) / 9.81;
    return Math.abs(p[0] + v[0] * tl) <= HALF_LEN + P.blindLandX && Math.abs(p[1] + v[1] * tl) <= HALF_WID + P.blindLandY;
  };
  // 水平速度裡影像看得出來的分量（垂直於相機到球的水平視線）。單一鏡頭對沿視線的速度幾乎沒有約束，
  // 鉛直的拋球常被擬合成沿視線飛（側面機位時是 y 方向），所以拋球的「水平慢」只看這個分量。
  const lateralSpeed = (c, v) => {
    if (!cam || !cam.C) return Math.hypot(v[0], v[1]);
    const dx = c.p[0] - cam.C[0], dy = c.p[1] - cam.C[1], n = Math.hypot(dx, dy);
    return n > 1e-6 ? Math.abs(v[0] * dy - v[1] * dx) / n : Math.hypot(v[0], v[1]);
  };
  // 球第一次被看到時已經在飛（擊球那一下沒偵測到：球在發球員手上、身體前面時常常抓不到）：
  // 往對方飛、第一次看到時還在發球方後半場、往回外推不到 entryServeBack 秒就到端線、之前球沒在比賽中飛而且球員幾乎站著、
  // 之後真的看到過網 → 補一個發球，時間與位置用外推到端線的值。x 方向不可信（端線機位）時不用。
  const entryServe = (c) => {
    if (!P.entryServe || !cam || !cam.C) return null;
    const s = segBy.get(c.segOut), v = c.vOut;
    if (!s || !v || Math.abs(v[0]) < P.serveMinVx) return null;
    const lx = c.p[0] - cam.C[0], ly = c.p[1] - cam.C[1];
    if (Math.abs(lx) > P.entryServeMaxRx * Math.hypot(lx, ly)) return null;
    const team = v[0] > 0 ? 'A' : 'B', sgn = team === 'A' ? -1 : 1;
    const ax = sgn * c.p[0];
    if (ax < P.entryServeMinX) return null;
    const dt = Math.max(0, (HALF_LEN - ax) / Math.abs(v[0]));
    if (dt > P.entryServeBack) return null;
    const tb = c.t - dt;
    if (contacts.some(n => n !== c && n.t >= tb - 0.05 && n.t < c.t)) return null;
    const { P: X, V } = trajectory(s.p, s.v, s.tref, [tb], s.k);
    const p = X[0];
    if (!(p[2] >= P.entryServeZ[0] && p[2] <= P.entryServeZ[1])) return null;
    // 之前 blindQuiet 秒沒有比賽中的飛行：發球員自己拿球、拍球、拋球的段（整段都在發球方後場、沒有過網）不算
    const held = (g) => { const { P: Y } = trajectory(g.p, g.v, g.tref, [g.tStart, (g.tStart + g.tEnd) / 2, g.tEnd], g.k); return g.tEnd <= c.t && Y.every(q => sgn * q[0] >= P.entryServeMinX); };
    if (!quietFor(tb, null, P.blindQuiet, held)) return null;
    const sp = playersSpeed(Math.max(clipStart, tb - 2), tb);
    if (!(sp != null && sp < P.slowSpeed)) return null;
    if (!overOK(c, { team, id: null, x: p[0], blind: true })) return null;
    return { ...c, kind: 'start', t: tb, p, vOut: V[0], inferred: 'entry_serve', serveTeam: team };
  };
  // 發球的擊球點與球速（只在 x 方向可信時檢查：相機到球的水平視線大致垂直於 x，也就是側面機位；端線機位的 x 是深度，不檢查）。
  // 場外救回來的高球會被看成「近乎鉛直往上、落回同一個人手邊」的拋球，但它的「擊球」不在後場、球也沒有往對方快速飛。
  const serveKinOK = (n, team) => !P.serveKin || !cam || serveKinematicsOK(n.p, n.vOut, team, cam.C, P);
  const tossOf = new Map();   // 拋球觸球 key → 發球觸球
  const serveKeys = new Set(), serveTeamOf = new Map();
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    const lab = labels[c.key];
    // 先看是不是拋球：下一個觸球在同一條鏈上、球往上、水平慢（或同一人），拋球那段沒有過網，下一個觸球符合發球
    const n = contacts[i + 1];
    if (n && n.kind === 'touch' && n.segIn === c.segOut && (!lab || lab === 'toss')) {
      const v = c.vOut, hs = v ? lateralSpeed(c, v) : 99;
      // 發球員：擊球那一下的觸球者；沒找到時用拋球那一下的（同一個人拋、同一個人打，拋球時球還在他手邊，比較好認）
      const svC = serverOf(n) ? null : serverOf(c);
      const sv = serverOf(n) || svC || (c.kind === 'start' ? blindServer(n) : null);
      const crossesInToss = ball.crossings.some(x => x.t > c.t && x.t < n.t);
      const same = sv && sv.id != null && candOf(c).length && candOf(c)[0].id === sv.id;
      if (P.debugServe && sv) P.debugServe.push({ toss: c.t, t: n.t, sv, quiet: quietOK(c.t, sv), over: servedOver(n, sv.team), speed: playersSpeed(Math.max(clipStart, c.t - 2), c.t), pToss: c.p, pServe: n.p, vServe: n.vOut, kind: c.kind, hs, same: !!same, accepted: !!(sv && v && v[2] > 0 && serveKinOK(n, sv.team) && n.t - c.t < 2.5 && !crossesInToss && (hs < P.tossHSpeed || same || (svC && hs < P.tossHSpeedServer)) && quietOK(c.t, sv) && overOK(n, sv)) });
      if (lab === 'toss' || (sv && v && v[2] > 0 && serveKinOK(n, sv.team) && n.t - c.t < 2.5 && !crossesInToss && (hs < P.tossHSpeed || same || (svC && hs < P.tossHSpeedServer)) && quietOK(c.t, sv) && overOK(n, sv))) {
        tossOf.set(c.key, n); serveKeys.add(n.key); if (sv) serveTeamOf.set(n.key, sv.team);
        continue;
      }
    }
    // 拋球可以從「球回到畫面」開始（近端拋高，球從上緣出去再回來），但球回到畫面本身不會是發球；
    // 例外是 entryServe：第一次看到時已經在發球的飛行中
    if (c.kind === 'entry' && !lab && !serveKeys.has(c.key)) {
      const pe = entryServe(c);
      if (P.debugServe) P.debugServe.push({ t: c.t, kind: 'entry', entryServe: pe ? { t: pe.t, team: pe.serveTeam, p: pe.p } : null });
      if (pe) { contacts[i] = pe; serveKeys.add(pe.key); serveTeamOf.set(pe.key, pe.serveTeam); continue; }
    }
    if (serveKeys.has(c.key) || c.kind === 'entry') continue;
    if (lab === 'serve') { serveKeys.add(c.key); continue; }
    if (lab || c.kind === 'end') continue;
    const sv = serverOf(c) || (c.kind === 'start' ? blindServer(c) : null);
    if (P.debugServe) {
      const dirTeam = c.vOut ? (c.vOut[0] > 0 ? 'A' : 'B') : null;
      P.debugServe.push({ t: c.t, kind: c.kind, sv, quiet: sv ? quietOK(c.t, sv) : null, q15: quietFor(c.t, sv ? sv.id : null, 1.5), q2: quietFor(c.t, sv ? sv.id : null, 2), over: sv ? servedOver(c, sv.team) : null,
        dirTeam, overDir: dirTeam ? servedOver(c, dirTeam) : null, speed: playersSpeed(Math.max(clipStart, c.t - 2), c.t), speed1: playersSpeed(Math.max(clipStart, c.t - 1.2), c.t), p: c.p, vOut: c.vOut });
    }
    if (sv && serveKinOK(c, sv.team) && quietOK(c.t, sv) && overOK(c, sv)) { serveKeys.add(c.key); serveTeamOf.set(c.key, sv.team); }
  }
  const isServeStart = (c) => serveKeys.has(c.key) || tossOf.has(c.key);

  // 段尾觸球之後球還在不在玩（下一個觸球不是發球、離外推落地不到 longDead、球員也沒停下來；和下面「外推落地之後球還在玩」同一個判準）：
  // 還在玩 → 是觸球，那一段外推的落地作廢；
  // 沒在玩、而且快落地（nearFloor）→ 是落地，不是觸球；
  // 沒在玩、球還在半空 → 觸球留著當事件（例如接發球噴掉），但外推的落地也留著（回合照舊在那裡結束）
  for (let i = contacts.length - 1; i >= 0; i--) {
    const c = contacts[i];
    if (c.kind !== 'end') continue;
    const n = contacts.slice(i + 1).find(x => x.kind !== 'entry');
    const alive = n && !isServeStart(n) && n.t - c.landT <= P.longDead && !(n.t - c.landT > P.deadGap && playersSlow(c.landT, n.t));
    if (alive) continue;
    endSegs.delete(c.segIn);
    if (c.nearFloor && !labels[c.key]) contacts.splice(i, 1);
  }

  // ---- 回合切分 ----
  const items = [];
  for (const c of contacts) items.push({ kind: 'contact', t: c.t, c });
  for (const l of ball.landings) if (l.bounce || !endSegs.has(l.key)) items.push({ kind: 'landing', t: l.t, l });
  for (const f of forced) items.push({ kind: 'forced', t: f.t, f });
  items.sort((a, b) => a.t - b.t || (a.kind === 'forced' ? -1 : 0));
  function playersSpeed(t0, t1) {
    if (!playersAt || !(t1 - t0 > 1)) return null;
    let sum = 0, n = 0;
    for (let t = t0 + 0.5; t + 0.5 <= t1; t += 0.5) {
      const a = playersAt(t), b = playersAt(t + 0.5);
      for (const p of a) { const q = b.find(x => x.id === p.id); if (q) { sum += Math.hypot(q.x - p.x, q.y - p.y) / 0.5; n++; } }
    }
    return n > 0 ? sum / n : null;
  }
  function playersSlow(t0, t1) { const v = playersSpeed(t0, t1); return v != null && v < P.slowSpeed; }
  const rallies = [];
  let cur = null, lastActT = -Infinity, lastEndT = -Infinity, pending = null;
  const close = (endT, reason, landing, winnerOverride) => {
    if (!cur) return;
    cur.end = endT; cur.endReason = reason; cur.landing = landing || null; cur.winnerOverride = winnerOverride || null;
    rallies.push(cur); cur = null; pending = null; lastEndT = endT;
  };
  const closePending = () => close(pending.t, pending.l.in ? 'in' : 'out', pending.l);
  for (const it of items) {
    if (it.kind === 'forced') { if (cur) close(it.t, 'manual', null, it.f.winner); continue; }
    if (it.kind === 'landing') {
      if (!cur) continue;
      // 看到的反彈直接結束回合；外推的落點先記著，之後看球有沒有「死掉」
      if (it.l.bounce) close(it.t, it.l.in ? 'in' : 'out', it.l);
      else pending = it;
      continue;
    }
    const c = it.c;
    // 進行中的回合（沒看到結束）裡的發球：之前球要停夠久（longDead），或停了 quietGap 以上而且球員幾乎停著
    const serve = isServeStart(c) && (!cur || !!pending || c.t - lastActT > P.longDead || (c.t - lastActT > P.quietGap && playersSlow(lastActT, c.t)));
    if (cur && pending) {
      if (serve || c.t - pending.t > P.longDead || (c.t - pending.t > P.deadGap && playersSlow(pending.t, c.t))) closePending();
      else pending = null;   // 外推落地之後球還在玩：不是落地（多半是漏了觸球）
    }
    // 正在進行的回合遇到發球（之前球有一段時間沒在飛）：上一個回合在最後的動作時結束（沒看到結果）
    if (cur && serve && c.t - lastActT > P.quietGap) close(lastActT, 'lost', null);
    if (!cur) {
      if (!serve && c.t - lastEndT < P.deadGap) continue;   // 回合結束後的反彈、撿球
      if (c.kind === 'entry' && !serve && rallies.length && c.t - lastEndT < P.longDead) continue;
      cur = { index: rallies.length, contacts: [], start: c.t, inProgress: !serve };
    }
    cur.contacts.push(c);
    lastActT = Math.max(lastActT, c.t, segBy.get(c.segOut)?.tEnd ?? c.t);
  }
  const clipEnd = ctx.clipEnd ?? Infinity;
  if (cur) {
    if (pending && (clipEnd - pending.t > 0.3 || pending.l.extrapolated < 0.5)) closePending();
    else close(Math.min(lastActT, clipEnd), clipEnd - lastActT < 1.0 ? 'clip_end' : 'lost', null);
  }

  // 發球前的拿球、拍球、把球丟給發球員：沒看到發球、最多 2 個觸球、而且之後 preServeGap 秒內就是有發球的回合 → 不是回合
  // （回合結束到下一次發球通常 8 秒以上，比賽中的回合不會這麼快接著另一個發球）
  // 回合的第一個擊球（拋球之後的那一個）與它的發球隊（有看到發球的回合才有）
  const firstHit = (r) => { const cs = r.contacts.filter(c => c.kind !== 'entry'); return cs[0] && tossOf.has(cs[0].key) ? tossOf.get(cs[0].key) : cs[0]; };
  const serveTeamAt = (r) => { const c = firstHit(r); return c && !r.inProgress ? (serveTeamOf.get(c.key) ?? null) : null; };
  for (let i = rallies.length - 2; i >= 0; i--) {
    const r = rallies[i], nx = rallies[i + 1];
    const cs = r.contacts.filter(c => c.kind !== 'entry');
    if (r.winnerOverride || !nx.contacts.length || nx.inProgress) continue;
    const crossed = ball.crossings.some(x => x.t >= r.start - 0.05 && x.t <= r.end + 0.05);
    // 最多 2 個觸球的「發球回合」結束後 preServeGap 秒內同一隊又發球：前一個是發球前的拍球、拋了又接住，或上一球落地後的反彈，
    // 不是回合（真正的死球到下一次發球不會這麼快；發球失誤的話下一球是對方發）
    if (!r.inProgress) {
      if (cs.length <= 2 && nx.start - r.end <= P.preServeGap && serveTeamAt(r) && serveTeamAt(r) === serveTeamAt(nx) && !labels[firstHit(r)?.key]) rallies.splice(i, 1);
      continue;
    }
    // 另一種：前面已經有回合結束、這一段裡球沒有過網、之後 preServeQuietGap 秒內就是有發球的回合 → 撿球、把球滾回去給發球員，
    // 不管有幾個「觸球」（球在地上彈、被人撥來撥去時可以有好幾個）
    const short = cs.length <= 2 && nx.start - r.end <= P.preServeGap;
    const noCross = i > 0 && nx.start - r.end <= P.preServeQuietGap && !crossed;
    if (!short && !noCross) continue;
    rallies.splice(i, 1);
  }
  // 沒看到發球就不是新回合：前一個回合是靠外推的落地結束的（沒看到球落地），之後 mergeGap 秒內又有一段沒看到發球、
  // 有內容（至少 2 個觸球，或球過了網）的「回合」→ 球其實沒有落地（中間漏了觸球，或球有一陣子沒被追到），接回前一個回合。
  // 真正的死球之後要先發球才有下一個回合，而死球到下一次發球通常 6 秒以上。
  if (P.mergeAfterExtrap) {
    for (let i = rallies.length - 2; i >= 0; i--) {
      const r = rallies[i], nx = rallies[i + 1];
      if (!nx.inProgress || r.winnerOverride || r.endReason === 'manual') continue;
      if (!r.landing || r.landing.bounce || !(r.landing.extrapolated >= P.mergeMinExtrap)) continue;
      if (nx.start - r.end > P.mergeGap) continue;
      const cs = nx.contacts.filter(c => c.kind !== 'entry');
      if (cs.length < 2 && !ball.crossings.some(x => x.t >= nx.start - 0.05 && x.t <= nx.end + 0.05)) continue;
      r.contacts.push(...nx.contacts);
      r.end = nx.end; r.endReason = nx.endReason; r.landing = nx.landing; r.winnerOverride = nx.winnerOverride;
      r.merged = (r.merged || 0) + 1 + (nx.merged || 0);
      rallies.splice(i + 1, 1);
    }
  }
  rallies.forEach((r, i) => { r.index = i; });

  // ---- 每個回合：隊伍與第幾觸（Viterbi） ----
  const events = [];
  for (const r of rallies) {
    const all = r.contacts;
    const cs = all.filter(c => c.kind !== 'entry');
    let i0 = 0;
    const out = [];
    if (cs.length && tossOf.has(cs[0].key) && tossOf.get(cs[0].key) === cs[1]) {
      out.push({ c: cs[0], type: 'toss', team: null, reason: labels[cs[0].key] === 'toss' ? '使用者修正' : '回合第一段近乎鉛直往上，落回同一人手上：拋球' });
      i0 = 1;
    }
    let seq = cs.slice(i0);
    const servedFirst = seq.length > 0 && isServeStart(seq[0]) && !r.inProgress;
    const serveTeam = servedFirst ? (serveTeamOf.get(seq[0].key) ?? null) : null;
    if (servedFirst && serveTeam) {
      // 發球隊不能碰自己發出的球：發球之後、往對方過網之前，球的水平方向沒有折返的「觸球」是擬合把一段飛行切開，不是觸球
      const xc = ball.crossings.find(x => x.t > seq[0].t && x.toward === otherTeam(serveTeam));
      if (xc) seq = seq.filter((c, k) => k === 0 || c.t >= xc.t || !(c.kind === 'touch' && c.vIn && c.vOut && Math.sign(c.vIn[0]) === Math.sign(c.vOut[0])));
    }
    const path = decodeRally(seq, servedFirst, { P, netH, cam: ctx.cam, playersAt, ball, all, segBy, candOf, serveTeam, sx });
    if (out.length && path.length) out[0].team = path[0].team;
    path.forEach((st, k) => out.push({ c: seq[k], team: st.team, n: st.n, type: st.type, margin: st.margin,
      reason: st.type === 'serve' && seq[k].inferred === 'entry_serve' ? '發球：擊球那一下沒看到，從之後的飛行往回外推到端線' : st.reason }));
    // 使用者修正類型
    for (const e of out) if (labels[e.c.key] && e.type !== labels[e.c.key]) { e.typeAuto = e.type; e.type = labels[e.c.key]; e.reason = '使用者修正'; }
    // 沒有任何指派給隊伍的觸球、也沒有過網的「回合」（例如發球前拿球、撿球）不輸出
    if (!out.some(e => e.team) && !ball.crossings.some(x => x.t >= r.start - 0.05 && x.t <= r.end + 0.05)) { r.drop = true; continue; }
    // 前一個回合在影片中已經結束、這個回合沒看到發球、而且觸球少於 minInProgressContacts 個：回合之間把球丟回發球員、撿球，不輸出
    if (r.inProgress && r.index > 0 && !r.winnerOverride && out.filter(e => e.team).length < P.minInProgressContacts) { r.drop = true; continue; }
    for (const e of out) events.push(mkEvent(attribute(e.c, e.team, ctx, P, candOf), e.type, e.typeAuto ?? e.type, e.team, r, e.reason, e.margin));
    // 得分
    const rEvents = out.filter(e => e.type !== 'toss');
    const lastTouch = rEvents[rEvents.length - 1];
    r.serveTeam = servedFirst && rEvents[0] ? rEvents[0].team : null;
    r.winner = null; r.winnerSource = null;
    if (r.winnerOverride) { r.winner = r.winnerOverride; r.winnerSource = 'manual'; }
    else if (r.landing) {
      const crossOut = ball.crossings.some(x => x.t > (lastTouch?.c.t ?? -1) && x.t < r.landing.t && x.outsideAntenna);
      if (r.landing.in && !crossOut) { r.winner = otherTeam(r.landing.p[0] < 0 ? 'A' : 'B'); r.winnerSource = 'landing'; }
      else if (lastTouch && lastTouch.team) { r.winner = otherTeam(lastTouch.team); r.winnerSource = 'last_touch'; }
      if (crossOut) r.endReason = 'out';
    }
    r.touches = { A: rEvents.filter(e => e.team === 'A' && e.type !== 'block').length, B: rEvents.filter(e => e.team === 'B' && e.type !== 'block').length };
    r.eventKeys = out.map(e => e.c.key);
    r.confidence = r.landing ? (r.landing.bounce || r.landing.extrapolated < 0.3 ? 'high' : 'medium') : 'low';
    delete r.contacts; delete r.winnerOverride;
  }
  const kept = rallies.filter(r => !r.drop);
  // 得分的一隊發下一球：影片裡接著有下一個回合的發球時，用它的發球方當這個回合的得分方。
  // 最後一擊（扣球、攔網）常常沒追到，從落點推的得分方在那種時候靠不住；發球方是從拋球／發球飛行認的，可靠得多。
  // 原本從落點推的結果留在 winnerByLanding；兩者不一樣時 winnerConflict = true。
  if (P.winnerFromNextServe) {
    for (let i = 0; i + 1 < kept.length; i++) {
      const r = kept[i], nx = kept[i + 1];
      if (r.winnerSource === 'manual' || nx.inProgress || !nx.serveTeam) continue;
      if (!(nx.start - r.end <= P.nextServeMaxGap)) continue;
      r.winnerByLanding = r.winner;
      r.winnerConflict = !!r.winner && r.winner !== nx.serveTeam;
      r.winner = nx.serveTeam; r.winnerSource = 'next_serve';
    }
  }
  const remap = new Map(kept.map((r, i) => [r.index, i]));
  kept.forEach((r) => { r.index = remap.get(r.index); delete r.contacts; delete r.winnerOverride; });
  for (const e of events) e.rally = remap.get(e.rally);
  events.sort((a, b) => a.t - b.t);
  return { rallies: kept, events };
}

/**
 * 一個回合的觸球序列 → 每個觸球的 (隊伍, 第幾觸)。狀態 n：'S' 發球、1–3 第幾觸、'K' 攔網。
 * 回傳 [{ team, n, type, reason, margin }]（margin：最佳路徑和「這個觸球換成另一隊」的最佳路徑的對數機率差）。
 */
function decodeRally(seq, servedFirst, env) {
  const { P, netH } = env;
  const N = seq.length;
  if (!N) return [];
  const STATES = [];
  for (const team of ['A', 'B']) for (const n of ['S', 1, 2, 3, 'K']) STATES.push({ team, n });
  const S = STATES.length;
  const emit = seq.map((c, i) => emission(c, i, env));
  // 相鄰觸球之間過網的機率
  const cross = seq.map((c, i) => (i + 1 < N ? crossProb(c, seq[i + 1], env) : 0.5));
  const near = seq.map(c => nearNetProb(c, env));
  // 折返：網邊高處的觸球，前後兩個觸球在同一側（球從那一側來、又回到那一側）→ 多半是攔網，
  // 對方的攻擊和攔網太接近（< 0.1 s）而併成一個觸球時，攔網離前一個看到的觸球（舉球）可能超過 blockDt
  const pAof = (c) => Phi(-c.p[0] / env.sx(c));
  const rev = seq.map((c, i) => {
    if (i === 0 || i === N - 1) return 0;
    const a = pAof(seq[i - 1]), b = pAof(seq[i + 1]);
    return near[i] * (a * b + (1 - a) * (1 - b));
  });
  // 初始
  let score = STATES.map((st) => {
    let lp;
    if (servedFirst) lp = st.n === 'S' && (!env.serveTeam || st.team === env.serveTeam) ? 0 : LOG0;
    else lp = st.n === 'S' ? LOG0 : st.n === 'K' ? lg(0.1) : lg(0.3);
    return lp + emit[0][st.team] + (st.n === 'K' ? lg(near[0]) : 0);
  });
  const back = [];
  for (let i = 1; i < N; i++) {
    const pc = cross[i - 1], dt = seq[i].t - seq[i - 1].t;
    const ns = new Array(S).fill(LOG0), bp = new Array(S).fill(-1);
    STATES.forEach((to, b) => {
      if (to.n === 'S') return;
      STATES.forEach((from, a) => {
        if (score[a] <= LOG0 / 2) return;
        const w = transition(from, to, pc, dt, near[i], P, rev[i]);
        if (w <= 0) return;
        const v = score[a] + lg(w);
        if (v > ns[b]) { ns[b] = v; bp[b] = a; }
      });
      ns[b] += emit[i][to.team];
    });
    back.push(bp);
    score = ns;
  }
  let bi = 0;
  for (let b = 1; b < S; b++) if (score[b] > score[bi]) bi = b;
  const idx = new Array(N);
  idx[N - 1] = bi;
  for (let i = N - 1; i > 0; i--) idx[i - 1] = back[i - 1][idx[i]];
  const path = idx.map(k => STATES[k]);
  // 信心：只看隊伍的對數證據差（emission），給事件的 confidence 用
  const out = path.map((st, i) => {
    const prev = path[i - 1], next = path[i + 1];
    let type, reason;
    if (st.n === 'S') { type = 'serve'; reason = '發球：拋球後的觸球，或端線後、之前球沒在飛'; }
    else if (st.n === 'K') { type = 'block'; reason = '對方攻擊後很快、在網邊高於網頂的觸球：攔網（不計入三次）'; }
    else if (st.n === 1) {
      if (!prev) { type = 'receive'; reason = '回合中途開始看到的第一個觸球'; }
      else if (prev.team !== st.team && prev.n === 'S') { type = 'reception'; reason = '對方發球後本隊第 1 次觸球'; }
      else if (prev.n === 'K' && prev.team !== st.team) { type = 'receive'; reason = '對方攔網彈回本隊後的第 1 次觸球（規格：對方上一球不是發球或攻擊 → 接球）'; }
      else if (prev.n === 'K') { type = 'dig'; reason = '本隊攔網後（球軟化進本隊場內）的第 1 次觸球'; }
      else if (prev.team !== st.team) { type = 'dig'; reason = '對方攻擊後本隊第 1 次觸球'; }
      else { type = 'receive'; reason = '本隊第 1 次觸球（推定中間漏了觸球）'; }
    } else if (st.n === 2) { type = 'set'; reason = '本隊第 2 次觸球'; }
    else { type = 'attack'; reason = '本隊第 3 次觸球'; }
    // 第 1、2 次觸球後球直接過網給對方（下一個不是攔網）→ 攻擊（二次球／處理球）
    if ((st.n === 1 || st.n === 2) && next && next.team !== st.team && next.n !== 'K') { type = 'attack'; reason += '；之後球直接過網，改標為攻擊'; }
    const margin = Math.abs(emit[i].A - emit[i].B);
    return { team: st.team, n: st.n, type, reason, margin };
  });
  return out;
}

/** 隊伍的證據（對數機率）：觸球點在網子哪一側（依深度不確定度）＋觸球視線附近有沒有該隊球員。 */
function emission(c, i, env) {
  const { P } = env;
  const s = env.sx(c);
  const pA = Math.min(0.97, Math.max(0.03, Phi(-c.p[0] / s)));
  const out = { A: P.posWeight * lg(pA), B: P.posWeight * lg(1 - pA) };
  const pl = env.playersAt ? env.playersAt(c.t) : [];
  const im = P.useImageEvidence && env.cam && P.teamEvidence === 'image' ? imageObs(c, env) : null;
  if (P.teamEvidence === 'reach' && env.candOf && env.cam && pl && pl.length) {
    // 可觸及候選：每隊取分數最高的候選球員（側向偏離、高度、和擬合觸球點的距離——已含深度，所以不再另外乘位置項）；
    // 沒有候選時（球員沒被追到）才退回觸球點在哪一側（權重 posMix）
    const cs = env.candOf(c);
    for (const t of ['A', 'B']) {
      let best = 0;
      for (const q of cs) if (q.team === t) best = Math.max(best, q.score);
      out[t] = lg(best + P.posMix * (t === 'A' ? pA : 1 - pA));
    }
  } else if (pl && pl.length && im) {
    // 影像證據（不依賴深度）：觸球時球在影像上落在哪位球員的可觸及範圍裡，而且球的像素半徑和那位球員的距離相符
    for (const t of ['A', 'B']) {
      let best = 0;
      for (const p of pl) if (p.team === t) best = Math.max(best, playerImageLik(env.cam, im, p, P));
      out[t] += lg(best + 0.05);
    }
  } else if (pl && pl.length && env.cam) {
    const uv = project(env.cam, c.p);
    if (uv) {
      const d = { A: rayDist(env.cam, uv, pl.filter(p => p.team === 'A')), B: rayDist(env.cam, uv, pl.filter(p => p.team === 'B')) };
      for (const t of ['A', 'B']) out[t] += lg(Math.exp(-(Math.min(d[t], 4) ** 2) / (2 * P.playerSigma ** 2)) + 0.05);
    }
  }
  if (P.debug) P.debug.push({ t: c.t, pA, im, out: { ...out }, pl: pl ? pl.length : 0 });
  return out;
}
/** 觸球時刻附近（±0.15 s）實際看到的球：影像位置與像素半徑（取最近 3 個觀測的中位數）。 */
function imageObs(c, env) {
  const segs = env.segBy ? [env.segBy.get(c.segIn), env.segBy.get(c.segOut)].filter(Boolean) : [];
  const obs = [];
  for (const s of segs) for (const o of s.obs || []) if (Math.abs(o.t - c.t) <= 0.15) obs.push(o);
  if (!obs.length) return null;
  obs.sort((a, b) => Math.abs(a.t - c.t) - Math.abs(b.t - c.t));
  const near = obs.slice(0, 3);
  const med = (arr) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const rs = near.map(o => o.r).filter(r => Number.isFinite(r) && r > 0);
  return { u: near[0].u, v: near[0].v, r: rs.length ? med(rs) : null };
}
/** 一位球員「碰到這個影像上的球」的似然：影像距離（以該球員深度的每公尺像素數正規化）× 半徑相符程度。 */
function playerImageLik(cam, im, p, P) {
  const foot = project(cam, [p.x, p.y, 0]), top = project(cam, [p.x, p.y, REACH_MAX]);
  if (!foot || !top) return 0;
  const dx = top[0] - foot[0], dy = top[1] - foot[1], L2 = dx * dx + dy * dy;
  if (L2 < 1) return 0;
  const s = Math.min(1, Math.max(0, ((im.u - foot[0]) * dx + (im.v - foot[1]) * dy) / L2));
  const ppm = Math.sqrt(L2) / REACH_MAX;
  const dM = Math.hypot(im.u - (foot[0] + s * dx), im.v - (foot[1] + s * dy)) / ppm;
  let lik = Math.exp(-(dM * dM) / (2 * P.playerSigma ** 2));
  if (im.r && cam.f) {
    const R = cam.R, X = [p.x, p.y, 2.2];
    const depth = R[2][0] * X[0] + R[2][1] * X[1] + R[2][2] * X[2] + cam.t[2];
    if (depth > 0.5) { const lr = Math.log(im.r / ((cam.fr || cam.f) * BALL_R / depth)); lik *= Math.exp(-(lr * lr) / (2 * P.radiusSigma ** 2)); }
  }
  return lik;
}
/** 球員到觸球視線（在可觸及的高度範圍內）的最小水平距離。 */
function rayDist(cam, uv, players) {
  const { origin: o, dir: d } = imageRay(cam, uv[0], uv[1]);
  const hh = d[0] * d[0] + d[1] * d[1];
  let best = Infinity;
  for (const p of players) {
    let s = hh > 1e-9 ? ((p.x - o[0]) * d[0] + (p.y - o[1]) * d[1]) / hh : 0;
    // 限制在視線上 0–REACH_MAX 高度的範圍
    const sLo = d[2] < 0 ? (REACH_MAX + 0.3 - o[2]) / d[2] : 0, sHi = d[2] < 0 ? (-0.2 - o[2]) / d[2] : Infinity;
    s = Math.min(Math.max(s, Math.max(0, sLo)), sHi);
    const q = [o[0] + s * d[0], o[1] + s * d[1]];
    best = Math.min(best, Math.hypot(q[0] - p.x, q[1] - p.y));
  }
  return best;
}
/** 兩個相鄰觸球之間球過網的機率：兩端 x 的符號不同的機率；兩者不在同一條鏈上時打折成接近 0.5。 */
function crossProb(a, b, env) {
  const { P } = env;
  const pa = Phi(-a.p[0] / env.sx(a));
  const pb = Phi(-b.p[0] / env.sx(b));
  let pc = pa * (1 - pb) + (1 - pa) * pb;
  const sameChain = a.segOut != null && a.segOut === b.segIn;
  if (!sameChain) pc = 0.25 + 0.5 * pc;
  return Math.min(0.97, Math.max(0.03, pc));
}
/** 觸球在網邊（|x| < blockX）而且高於網頂附近的機率。 */
function nearNetProb(c, env) {
  const { P, netH } = env;
  if (c.p[2] < netH - 0.3) return 0.02;
  const s = env.sx(c);
  return Math.max(0.02, Math.min(0.95, Phi((P.blockX - c.p[0]) / s) - Phi((-P.blockX - c.p[0]) / s)));
}
/** 狀態轉移的權重（未正規化）。 */
function transition(from, to, pc, dt, pNear, P, pRev = 0) {
  const same = from.team === to.team;
  if (to.n === 'K') {
    // 攔網：對方剛攻擊（第 3 觸、發球或二次球）過網，很快就在網邊碰到
    if (same || from.n === 'K') return 0;
    if (dt > P.blockDt) return from.n === 'S' ? 0 : 0.6 * pRev;   // 沒看到攻擊（和攔網併成一個觸球）：要有折返的證據
    return pc * pNear * 0.6;
  }
  if (same) {
    if (from.n === 'K') return to.n === 1 ? (1 - pc) : 0;               // 自己攔網後再觸球：第 1 觸
    if (from.n === 'S') return 0;                                         // 發球之後一定是對方
    if (to.n === from.n + 1) return (1 - pc);
    if (from.n === 3 && to.n === 1) return (1 - pc) * 0.01;               // 第 4 觸：中間多半漏了觸球
    return 0;
  }
  // 換邊：一定是過網
  if (to.n !== 1) return 0;
  const after = from.n === 3 || from.n === 'S' || from.n === 'K' ? 1 : 0.3;   // 第 1、2 觸就過網較少見
  return pc * after * (1 - 0.6 * pNear * (dt <= P.blockDt ? 1 : 0));
}

// 觸球者：判定的隊伍裡，離觸球視線（或觸球點）最近的球員（水平 1.5 m 內）
function attribute(c, team, ctx, P, candOf) {
  if (!team || !ctx.playersAt) return c;
  if (P.teamEvidence === 'reach' && candOf) {
    // 判定的隊伍裡可觸及分數最高的球員
    const q = candOf(c).find(x => x.team === team);
    if (q) return { ...c, player: q.id, playerTeam: team, playerDist: q.miss };
  }
  if (c.player != null && c.playerTeam === team) return c;
  const pl = ctx.playersAt(c.t).filter(p => p.team === team);
  let best = null;
  for (const p of pl) {
    let d = Math.hypot(p.x - c.p[0], p.y - c.p[1]);
    if (ctx.cam) { const uv = project(ctx.cam, c.p); if (uv) d = Math.min(d, rayDist(ctx.cam, uv, [p]) + 0.3); }
    if (d <= 1.5 && (!best || d < best.d)) best = { p, d };
  }
  return { ...c, player: best ? best.p.id : null, playerTeam: best ? team : null, playerDist: best ? best.d : null };
}

function mkEvent(c, type, typeAuto, team, r, reason, margin) {
  const ci = c.confIn ?? null, co = c.confOut ?? null;
  const rank = { high: 2, medium: 1, low: 0 };
  const known = [ci, co].filter(Boolean).map(x => rank[x]);
  let conf = known.length ? Math.min(...known) : 0;
  if (c.player == null) conf = Math.min(conf, 1);
  if (margin != null && margin < 1) conf = Math.min(conf, 1);   // 隊伍的證據不夠明確
  // 觸球高度（球心）：低於地面或高於可觸及範圍＋0.3 m 物理上不可能，表示深度擬合錯了 → height 為 null、信心 low（不夾值）
  const z = c.p ? c.p[2] : null;
  const heightOk = Number.isFinite(z) && z >= HEIGHT_MIN && z <= REACH_MAX + 0.3;
  if (!heightOk || c.inferred) conf = 0;   // 外推補上的觸球（沒有實際看到）一律 low
  const confidence = ['low', 'medium', 'high'][conf];
  return {
    key: c.key, t: c.t, type, typeAuto, name: EVENT_NAME[type], team, player: c.player, playerDist: c.playerDist,
    p: c.p, sigmaP: c.sigmaP ?? null, vIn: c.vIn, vOut: c.vOut, rally: r.index, confidence, reason, segIn: c.segIn, segOut: c.segOut,
    teamMargin: margin ?? null, height: heightOk ? z : null, implausible: !heightOk,
  };
}
