// 自動分析的觀測模擬器（規格 11.8）：真值＋經虛擬相機產生、帶雜訊的 11.4 格式觀測（frame），另有擊球聲音尖峰。
// 真值來自 demo.js 的模擬比賽（同一個種子永遠同樣的結果）：每一回合的擊球時刻、擊球者、球種取自紀錄，
// 球員的位置取自 replay.js 的重播（再加上平滑的隨機偏移），回合之間插入切到特寫的空檔（view 掉到接近 0）。
// 觀測：33 點姿勢（簡單的人形骨架，持拍手在每一拍附近快速揮動；另有不是擊球的手臂動作、搭檔的假動作、
// 回合之間的空揮、姿勢偵測的跳點）、外框與腳點雜訊、10% 漏偵測、場邊人員、近端擋住遠端（合併成一個框或漏掉）。
// 不用任何 Node 專屬 API，瀏覽器端（milestone B）也可以拿來接介面。
import { makeRng } from '../../volleyball/sim.js';
import { cameraFromPose, project } from '../../volleyball/calib.js';
import { makeDemoMatch } from '../demo.js';
import { buildReplay, sampleReplay, hitHeight, categoryOf } from '../replay.js';
import { validateMatch } from '../model.js';
import { scoreTimeline, nearTeamAt } from '../rules.js';
import { isDoubles, playersOf, hitterCode } from '../vocab.js';
import { landmarks, HALF_W, HALF_LEN, zoneAt, toMatchFrame } from './court.js';

export { makeRng };

/** 機位（1280×720，都在近端底線後方）。broadcast 是低角度、遠距離的轉播機位，近端球員會擋住遠端球員。 */
export const SIM_CAMERAS = {
  tripod: { position: [0.4, -HALF_LEN - 3.5, 3.0], lookAt: [0, 0.8, 0.5], hfovDeg: 72 },
  high: { position: [0, -HALF_LEN - 5, 5.5], lookAt: [0, 0.3, 0.4], hfovDeg: 62 },
  broadcast: { position: [0.3, -HALF_LEN - 19, 6.0], lookAt: [0, 0.2, 0.9], hfovDeg: 30 },
  angled: { position: [2.2, -HALF_LEN - 6, 4.0], lookAt: [0, 0.5, 0.6], hfovDeg: 60, roll: 1.2 },
};
export function simCamera(spec = 'broadcast', size = { width: 1280, height: 720 }) {
  const s = typeof spec === 'string' ? SIM_CAMERAS[spec] : spec;
  return cameraFromPose({ ...size, ...s });
}

/** 校正點擊：地標投影到影像再加雜訊（σ px）；看不到（畫面外）的點不點。 */
export function simCalibClicks(cam, { sigma = 1.5, rng = makeRng(1), ids = null } = {}) {
  const out = [];
  for (const l of landmarks()) {
    if (ids && !ids.includes(l.id)) continue;
    const q = project(cam, l.p);
    if (!q || q[0] < 0 || q[0] > cam.width || q[1] < 0 || q[1] > cam.height) continue;
    out.push({ id: l.id, u: q[0] + rng.normal(0, sigma), v: q[1] + rng.normal(0, sigma) });
  }
  return out;
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, u) => a + (b - a) * u;

// ---------- 手臂動作 ----------
/** 揮拍的種類：頭頂（over）、胸前（chest）、低手（under）。依球種的擊球高度決定。 */
export function swingKind(type) {
  const h = hitHeight(type);
  return h >= 2.0 ? 'over' : h >= 1.3 ? 'chest' : 'under';
}
/**
 * 一次揮拍的手腕關鍵點（身體座標：r＝持拍手那一側的橫向、f＝面向的前方、z＝離地高度），時間相對於擊球瞬間。
 * amp 放大後擺與隨揮的幅度（擊球 0.8–1.25、假動作 0.3–0.8）；zs＝肩高；cz＝低手擊球的手腕高度。
 */
function swingKeys(kind, amp, zs, cz) {
  const rest = [0.3, 0.32, zs - 0.35];
  let back, contact, follow;
  if (kind === 'over') { contact = [0.2, 0.25, zs + 0.15 + 0.45 * Math.min(amp, 1.1)]; back = [0.25, -0.25, zs + 0.2]; follow = [-0.15, 0.35, zs - 0.5]; }
  else if (kind === 'chest') { contact = [0.45, 0.38, zs - 0.3]; back = [0.55, -0.15, zs - 0.2]; follow = [-0.3, 0.35, zs - 0.35]; }
  else { contact = [0.45, 0.45, cz]; back = [0.45, -0.2, Math.max(cz + 0.3, 0.85)]; follow = [0.1, 0.5, zs - 0.15]; }
  const sc = (p) => contact.map((c, i) => c + (p[i] - c) * amp);
  return [[-0.55, rest], [-0.07, sc(back)], [0, contact], [0.07, sc(follow)], [0.5, rest]];
}
/** 非等距的三次 Hermite（Catmull-Rom 切線）。keys：[[t, [x,y,z]]…]，t 在範圍外回傳 null。 */
function hermite(keys, t) {
  if (t <= keys[0][0] || t >= keys[keys.length - 1][0]) return null;
  let i = 0;
  while (t > keys[i + 1][0]) i++;
  const [t0, p0] = keys[i], [t1, p1] = keys[i + 1];
  const tan = (k) => {
    const a = keys[Math.max(0, k - 1)], b = keys[Math.min(keys.length - 1, k + 1)];
    if (k === 0 || k === keys.length - 1) return [0, 0, 0];
    return b[1].map((v, j) => (v - a[1][j]) / (b[0] - a[0]));
  };
  const m0 = tan(i), m1 = tan(i + 1), h = t1 - t0, u = (t - t0) / h;
  const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
  return p0.map((v, j) => h00 * v + h10 * h * m0[j] + h01 * p1[j] + h11 * h * m1[j]);
}

// ---------- 人形骨架（MediaPipe 33 點） ----------
/**
 * 一個人在時刻 t 的 33 個 3D 點（球場座標）。body：{ x, y, z（離地，跳躍）, face:[fx,fy]（面向，單位向量）, H（身高）, right（持拍手在右）,
 * wrist:[r,f,z]（持拍手腕，身體座標）, off:[r,f,z]（另一手）, seated }。
 */
function skeleton(b) {
  const [fx, fy] = b.face;
  const lx = -fy, ly = fx;                      // 這個人的左手邊
  const H = b.H, z0 = b.z || 0, cr = b.crouch || 0;
  // 屈膝（準備姿勢、跨步）：膝蓋以上整個降低 cr，膝蓋降一半
  const P = (lat, fwd, z) => [b.x + lx * lat + fx * fwd, b.y + ly * lat + fy * fwd, z0 + (z > 0.2 * H ? z - (z > 0.35 * H ? cr : cr / 2) : z)];
  const seated = b.seated;
  const zs = seated ? 0.55 * H : 0.82 * H, zh = seated ? 0.45 * H : 0.53 * H, zk = seated ? 0.45 * H : 0.28 * H;
  const zn = seated ? 0.67 * H : 0.93 * H;
  const side = b.right ? -1 : 1;                // 持拍手那一側（lat 的正負）
  const wr = b.wrist, of = b.off;
  const W = (w, s) => P(s * w[0], w[1], w[2] + (w[2] > 0.35 * H ? 0 : cr));   // 手腕高度已經是相對地面算的，只跟著身體降（P 裡扣 cr）
  const RS = P(-0.2, 0, zs), LS = P(0.2, 0, zs);
  const wristR = b.right ? W(wr, -1) : W(of, -1), wristL = b.right ? W(of, 1) : W(wr, 1);
  const elbow = (sh, wrp, s) => [(sh[0] + wrp[0]) / 2 + lx * s * 0.1, (sh[1] + wrp[1]) / 2 + ly * s * 0.1, (sh[2] + wrp[2]) / 2 - 0.08];
  const hand = (w, s, d) => [w[0] + fx * 0.06 + lx * s * d, w[1] + fy * 0.06 + ly * s * d, w[2] - 0.02];
  const pts = new Array(33);
  pts[0] = P(0, 0.09, zn);
  for (let k = 1; k <= 3; k++) pts[k] = P(0.02 + 0.01 * k, 0.08, zn + 0.03);
  for (let k = 4; k <= 6; k++) pts[k] = P(-0.02 - 0.01 * (k - 3), 0.08, zn + 0.03);
  pts[7] = P(0.08, 0, zn + 0.01); pts[8] = P(-0.08, 0, zn + 0.01);
  pts[9] = P(0.025, 0.08, zn - 0.04); pts[10] = P(-0.025, 0.08, zn - 0.04);
  pts[11] = LS; pts[12] = RS;
  pts[13] = elbow(LS, wristL, 1); pts[14] = elbow(RS, wristR, -1);
  pts[15] = wristL; pts[16] = wristR;
  pts[17] = hand(wristL, 1, 0.03); pts[18] = hand(wristR, -1, 0.03);
  pts[19] = hand(wristL, 1, 0); pts[20] = hand(wristR, -1, 0);
  pts[21] = hand(wristL, 1, -0.03); pts[22] = hand(wristR, -1, -0.03);
  pts[23] = P(0.12, 0, zh); pts[24] = P(-0.12, 0, zh);
  const kneeF = seated ? 0.4 : 0.04, footF = seated ? 0.45 : 0;
  pts[25] = P(0.13, kneeF, zk); pts[26] = P(-0.13, kneeF, zk);
  pts[27] = P(0.15, footF, 0.08); pts[28] = P(-0.15, footF, 0.08);
  pts[29] = P(0.15, footF - 0.07, 0.03); pts[30] = P(-0.15, footF - 0.07, 0.03);
  pts[31] = P(0.16, footF + 0.15, 0.02); pts[32] = P(-0.16, footF + 0.15, 0.02);
  pts.top = P(0, 0, zn + 0.13);
  void side;
  return pts;
}

/** 單打沒有的球種換成單打對應的（只為了讓示範的雙打比賽能當單打的真值用）。 */
const TO_SINGLES = { 發偷後場: '發高遠', 接發撲: '接發殺', 封網撲球: '撲球', 防守挑球: '挑球', 網前放網: '放網', 平擋: '平抽', 彈後場: '平高球' };
/** 把示範比賽換成另一個賽別：雙打只換名稱；單打把球員、球種、失分原因、責任人換成單打合法的值。 */
function toDiscipline(match, discipline) {
  const dbl = isDoubles(discipline);
  const singlesReasons = ['下網', '出界', '發接發失誤', '步法不到位', '判斷失誤', '體力下降', '其他'];
  const m = JSON.parse(JSON.stringify(match));
  m.meta.discipline = discipline;
  if (!dbl) {
    m.meta.us.players = m.meta.us.players.slice(0, 1); m.meta.opp.players = m.meta.opp.players.slice(0, 1);
    m.games = m.games.map(g => ({ ...g, firstServer: { ...g.firstServer, player: playersOf(g.firstServer.team, discipline)[0] }, firstReceiver: { ...g.firstReceiver, player: playersOf(g.firstReceiver.team, discipline)[0] } }));
    for (const r of m.rallies) {
      r.keyPlayer = r.keyPlayer ? 'A' : null;
      if (r.errorReason && !singlesReasons.includes(r.errorReason)) r.errorReason = '其他';
      for (const sh of r.shots) { sh.player = null; sh.formation = null; if (TO_SINGLES[sh.type]) sh.type = TO_SINGLES[sh.type]; }
    }
  }
  const v = validateMatch(m);
  if (!v.ok) throw new Error(v.errors.join('；'));
  return v.match;
}

// ---------- 主程式 ----------
const ANKLE_Z = 0.08;

/**
 * 產生一段模擬影片的觀測與真值。
 * opts：{ seed（預設 1）, rallies（幾個回合，預設 10）, start（從示範比賽的第幾回合開始，預設隨機）, discipline（'MD'…，單打會把示範比賽轉成單打）,
 *   camera（SIM_CAMERAS 的名稱或 cameraFromPose 的參數，預設依種子輪流）, nearTeam（'Us'|'Opp'，預設依種子）, fps（預設 12.5）,
 *   noCutProb（兩回合之間不切鏡頭的機率，預設 0.15）, missRate（漏偵測，預設 0.1）,
 *   lateViewProb（發球時還在別的鏡頭、發球後 0.3–1.5 秒才切回主機位的機率，預設 0）,
 *   audio：{ missRate 0.2, falsePerSec 0.3, jitter 0.015, offset 0.06, serveMissRate（發球的聲音漏掉的機率，預設同 missRate）} 或 false,
 *   sideChanges（true：片段跨過局與局之間，兩隊在新的一局換邊；第 3 局有人到 11 分也換）,
 *   highlights（true：精華剪輯——回合從整場比賽裡不連續地挑出來，中間一定切鏡頭）,
 *   hist（true 或 { similar: true }：每個人加上上衣顏色直方圖；similar＝兩隊顏色很像）}
 * 回傳 { frames, cam（真實相機）, calibPoints（帶雜訊的校正點擊）, audio:{ onsets }|null, meta:{ discipline, nearTeam }, fps, truth }。
 * truth：{ rallies:[{ index, tStart, tEnd, serveTeam, winner, game, near, hits:[{ t, team, player, code, type, startZone, x, y }] }], players:{ code:[[t,x,y]…] }（比賽座標）,
 *   nearTeam（影片開始時的近端）, sideChanges:[{ t, nearTeam, game }]（換邊，沒有時是空陣列）, edited（精華剪輯）, discipline }
 */
export function simulateObservations(opts = {}) {
  const seed = opts.seed ?? 1;
  const R = makeRng(seed * 7919 + 13);
  const fps = opts.fps ?? 12.5, dt = 1 / fps;
  const camNames = Object.keys(SIM_CAMERAS);
  const camSpec = opts.camera ?? camNames[seed % camNames.length];
  const cam = simCamera(camSpec);
  const nearTeam = opts.nearTeam ?? (seed % 3 === 2 ? 'Opp' : 'Us');   // 影片開始時的近端
  const discipline = opts.discipline ?? 'MD';
  const dbl = isDoubles(discipline);
  // 比賽：示範比賽（女雙）；換成指定的賽別（雙打只換名稱，單打讓 syncMatch 把擊球者換成唯一的球員）
  let match = makeDemoMatch({ seed: 100 + seed });
  if (discipline !== match.meta.discipline) match = toDiscipline(match, discipline);
  const nR = Math.min(opts.rallies ?? 10, match.rallies.length);
  let start = opts.start ?? R.int(0, match.rallies.length - nR);
  // 要用到的回合（示範比賽的索引）：預設連續；換邊時跨過局與局之間；精華剪輯時從整場不連續地挑
  const tlDemo = scoreTimeline(match);
  const SR = makeRng(seed * 7 + 101);
  const nG2 = tlDemo.findIndex(e => e.game === 2);
  if (opts.sideChanges && opts.start == null && nG2 > 0 && !opts.highlights) start = Math.max(0, Math.min(match.rallies.length - nR, nG2 - SR.int(2, Math.max(2, nR - 3))));
  let idx = Array.from({ length: nR }, (_, k) => start + k);
  if (opts.highlights) {
    const pick = (lo, hi, n) => { const pool = Array.from({ length: hi - lo }, (_, k) => lo + k); const out = []; for (let k = 0; k < n && pool.length; k++) out.push(pool.splice(SR.int(0, pool.length - 1), 1)[0]); return out; };
    idx = opts.sideChanges && nG2 > 0 ? [...pick(0, nG2, Math.ceil(nR / 2)), ...pick(nG2, match.rallies.length, nR - Math.ceil(nR / 2))] : pick(0, match.rallies.length, nR);
    idx.sort((a, b) => a - b);
  }
  // 每一回合靠近鏡頭的隊：沒有換邊時固定；有換邊時第 2 局對調、第 3 局有人到 11 分之後再對調
  const near0 = opts.nearTeam ?? (seed % 3 === 2 ? 'Opp' : 'Us');
  const flipT = (t) => (t === 'Us' ? 'Opp' : 'Us');
  const nearOfRally = (i) => {
    if (!opts.sideChanges) return near0;
    const e = tlDemo[i];
    const flips = (e.game - 1) + (e.game === 3 && Math.max(e.scoreBefore.us, e.scoreBefore.opp) >= 11 ? 1 : 0);
    return flips % 2 ? flipT(near0) : near0;
  };
  const missRate = opts.missRate ?? 0.1;
  const noCutProb = opts.noCutProb ?? 0.15;
  const lateViewProb = opts.lateViewProb ?? 0;   // 轉播在發球時還在別的鏡頭、發球後才切回主機位的機率
  const hidden = [];                              // [t0, t1]：這段時間不是主機位
  const codes = ['Us', 'Opp'].flatMap(team => playersOf(team, discipline).map(p => hitterCode(team, p)));
  // 每位球員的身高、慣用手、偏移的頻率
  const people = Object.fromEntries(codes.map(c => [c, {
    H: R.uniform(1.68, 1.9), right: R.chance(0.85),
    wob: [0, 1, 2].map(() => ({ a: R.uniform(0.06, 0.16), w: R.uniform(0.4, 2.2), p: R.uniform(0, 6.3), b: R.uniform(0, 6.3) })),
    crouch: { base: R.uniform(0.04, 0.12), a: R.uniform(0.02, 0.06), w: R.uniform(0.7, 2.5), p: R.uniform(0, 6.3) },   // 習慣的屈膝程度（公尺）
    events: [],   // 手臂動作 { tc, kind, amp, cz, hit }
    jumps: [],    // 跳躍 { tc, h }
  }]));
  const sideChanges = [];                            // 真值的換邊 [{ t, nearTeam, game }]
  const nearAt = (t) => nearTeamAt(sideChanges, t, nearTeam);
  const toCam = (p, t) => toMatchFrame(p, nearAt(t));   // 比賽座標 ↔ 球場座標（同一個換算，近端依時間）

  // ---------- 時間軸 ----------
  const truth = { rallies: [], players: Object.fromEntries(codes.map(c => [c, []])), nearTeam, discipline, matchSlice: { start, count: nR, indices: idx }, sideChanges, edited: !!opts.highlights };
  const plan = [];        // 依時間的片段：{ kind:'pre'|'rally'|'post'|'cut'|'walk', t0, t1, ... }
  let T = R.uniform(0.3, 1.0);
  let prevEnd = null;     // 上一回合結束時各球員的位置（比賽座標）
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const rep = buildReplay(match, i);
    const r = match.rallies[i];
    const startPos = Object.fromEntries(sampleReplay(rep, 0).players.map(p => [p.id, { x: p.x, y: p.y }]));
    // 發球者站在前發球線後面一點（不是區域中心）
    const sv = rep.shots[0].hitter;
    startPos[sv] = { x: startPos[sv].x, y: Math.sign(startPos[sv].y) * R.uniform(2.1, 2.45) };
    if (k > 0) {
      // 換邊（新的一局）或精華剪輯：一定切鏡頭；換邊的時刻取切鏡頭的中間
      const swap = nearOfRally(i) !== nearOfRally(idx[k - 1]);
      const cut = !R.chance(noCutProb) || swap || !!opts.highlights;
      const gap = cut ? R.uniform(3, 8) : R.uniform(4, 7);
      plan.push({ kind: cut ? 'cut' : 'walk', t0: T, t1: T + gap, from: prevEnd, to: startPos });
      if (swap) {
        const e = tlDemo[i], g = e.game !== tlDemo[idx[k - 1]].game ? e.game : null;
        sideChanges.push({ t: +(T + gap / 2).toFixed(2), nearTeam: nearOfRally(i), game: g });
      }
      T += gap;
    }
    const pre = R.uniform(1.6, 3.4);
    plan.push({ kind: 'pre', t0: T, t1: T + pre, from: k > 0 ? null : startPos, pos: startPos, rep, server: sv });
    T += pre;
    const tServe = T;
    const lastHit = rep.shots.at(-1).t0;
    const tEndRally = tServe + rep.duration;
    plan.push({ kind: 'rally', t0: tServe, t1: tEndRally, rep, startPos, serverOverride: { id: sv, p: startPos[sv] } });
    if (lateViewProb && R.chance(lateViewProb)) hidden.push([tServe - pre - 0.1, tServe + Math.min(R.uniform(0.3, 1.5), rep.shots.at(-1).t0)]);
    const hits = rep.shots.map((s, j) => {
      const code = s.hitter, [team, player] = code.split('_');
      return { t: +(tServe + s.t0).toFixed(4), team, player, code, type: s.type, no: j + 1 };
    });
    truth.rallies.push({ index: i, id: r.id, tStart: tServe, tEnd: tServe + lastHit + 1.0, serveTeam: rep.shots[0].team, winner: r.winner, game: tlDemo[i].game, near: nearOfRally(i), hits });
    // 擊球的手臂動作
    rep.shots.forEach((s, j) => {
      const pp = people[s.hitter];
      const kind = swingKind(s.type);
      const serve = j === 0;
      const amp = serve ? (categoryOf(s.type) === 'serveShort' ? R.uniform(0.3, 0.45) : R.uniform(0.55, 0.75)) : R.uniform(0.8, 1.25);
      const cz = kind === 'under' ? clamp(hitHeight(s.type) - 0.25 + R.normal(0, 0.1), 0.35, 1.0) : 0;
      pp.events.push({ tc: tServe + s.t0, kind, amp, cz, hit: true });
      if (kind === 'over' && categoryOf(s.type) === 'smash' && R.chance(0.5)) pp.jumps.push({ tc: tServe + s.t0, h: R.uniform(0.15, 0.35) });
      // 搭檔的假動作（兩人都去搶）
      if (dbl && !serve && R.chance(0.12)) {
        const mate = hitterCode(s.team, playersOf(s.team, discipline).find(p => hitterCode(s.team, p) !== s.hitter));
        people[mate].events.push({ tc: tServe + s.t0 + R.normal(0, 0.06), kind: R.pick(['over', 'chest', 'under']), amp: R.uniform(0.35, 0.75), cz: 0.7, hit: false });
      }
    });
    // 致勝球之後，防守方伸手救球（沒打到，不是擊球）
    const last = rep.shots.at(-1);
    if (last.end === 'in' && R.chance(0.5)) {
      const ot = last.team === 'Us' ? 'Opp' : 'Us';
      const who = hitterCode(ot, R.pick(playersOf(ot, discipline)));
      people[who].events.push({ tc: tServe + lastHit + R.uniform(0.3, 0.55), kind: R.pick(['under', 'chest']), amp: R.uniform(0.45, 0.8), cz: 0.6, hit: false });
    }
    T = tEndRally + R.uniform(0.4, 1.6);
    plan.push({ kind: 'post', t0: tEndRally, t1: T, rep });
    prevEnd = Object.fromEntries(sampleReplay(rep, rep.duration).players.map(p => [p.id, { x: p.x, y: p.y }]));
    // 回合後有人往後退幾步、撿球
    for (const c of codes) prevEnd[c] = { x: prevEnd[c].x + R.normal(0, 0.5), y: prevEnd[c].y + (prevEnd[c].y < 0 ? -1 : 1) * R.uniform(0, 1.2) };
    plan[plan.length - 1].endPos = prevEnd;
  }
  const tTotal = T + R.uniform(1, 2.5);
  const tTotalPlan = tTotal + 1;
  plan.push({ kind: 'cut', t0: T, t1: tTotal, from: prevEnd, to: prevEnd, tail: true });

  // 不是擊球的手臂動作（回合中、發球前、回合後；切鏡頭時看不到，不用產生）
  for (const seg of plan) {
    if (seg.kind === 'cut') continue;
    const rate = seg.kind === 'rally' ? 0.75 : seg.kind === 'pre' ? 0.3 : 0.35;
    for (const c of codes) {
      let t = seg.t0 + R.uniform(0, 1 / rate) * R.next();
      while (t < seg.t1) {
        const big = seg.kind !== 'rally' && R.chance(0.35);   // 回合之間的空揮比較大
        people[c].events.push({ tc: t, kind: R.pick(['over', 'chest', 'under']), amp: big ? R.uniform(0.5, 0.9) : R.uniform(0.2, 0.65), cz: R.uniform(0.5, 1.0), hit: false });
        t += -Math.log(1 - R.next() * 0.999) / rate;
      }
    }
  }
  for (const c of codes) people[c].events.sort((a, b) => a.tc - b.tc);

  // ---------- 每位球員在時刻 t 的位置（比賽座標） ----------
  const wob = (c, t) => {
    let dx = 0, dy = 0;
    for (const w of people[c].wob) { dx += w.a * Math.sin(w.w * t + w.p); dy += w.a * Math.sin(w.w * 0.8 * t + w.b); }
    return { dx, dy };
  };
  const segAt = (t) => { let lo = 0, hi = plan.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (plan[m].t0 <= t) lo = m; else hi = m - 1; } return plan[lo]; };
  const basePos = (c, t) => {
    const s = segAt(t);
    if (s.kind === 'pre') return s.pos[c];
    if (s.kind === 'rally') {
      const u = t - s.t0;
      const sp = sampleReplay(s.rep, u).players.find(p => p.id === c);
      // 發球者在發球前後 0.3 秒從自己的站位接到重播的位置
      if (c === s.serverOverride.id && u < 0.4) { const w = u / 0.4; return { x: lerp(s.serverOverride.p.x, sp.x, w), y: lerp(s.serverOverride.p.y, sp.y, w) }; }
      return { x: sp.x, y: sp.y };
    }
    if (s.kind === 'post') {
      const a = sampleReplay(s.rep, s.rep.duration).players.find(p => p.id === c);
      const w = clamp((t - s.t0) / Math.max(0.3, s.t1 - s.t0), 0, 1);
      return { x: lerp(a.x, s.endPos[c].x, w), y: lerp(a.y, s.endPos[c].y, w) };
    }
    // cut／walk：從上一回合結束走到下一回合的站位（最後 1 秒站定）
    const w = clamp((t - s.t0) / Math.max(0.5, s.t1 - s.t0 - 1.0), 0, 1);
    const f = s.from[c], g = s.to[c];
    const sm = w * w * (3 - 2 * w);
    return { x: lerp(f.x, g.x, sm), y: lerp(f.y, g.y, sm) };
  };
  // 同隊兩人不會站在同一點（重播的位置取區域中心，搭檔有時會疊在一起或直接穿過對方）：
  // 先以 0.02 秒取樣，太近時沿著「兩人相對方向」推開到 MIN_SEP；相對方向只能慢慢轉（繞過對方），不會瞬間對調。
  const MIN_SEP = 0.75, SEP_DT = 0.02, TURN = Math.PI / 0.6 * SEP_DT;
  const mateOf = Object.fromEntries(codes.map(c => [c, codes.find(d => d !== c && d.split('_')[0] === c.split('_')[0]) || null]));
  const sepCache = {};
  const buildSep = (a, b) => {
    const n = Math.ceil(tTotalPlan / SEP_DT) + 2;
    const A = new Float64Array(2 * n), B = new Float64Array(2 * n);
    let dir = null;
    for (let i = 0; i < n; i++) {
      const t = i * SEP_DT, p = rawPosAt(a, t), q = rawPosAt(b, t);
      let rx = p.x - q.x, ry = p.y - q.y;
      const d = Math.hypot(rx, ry);
      let ux = d > 1e-6 ? rx / d : (dir ? dir[0] : 1), uy = d > 1e-6 ? ry / d : (dir ? dir[1] : 0);
      if (dir) {
        // 方向每一步最多轉 TURN
        const ang = Math.atan2(dir[0] * uy - dir[1] * ux, dir[0] * ux + dir[1] * uy);
        const turn = Math.max(-TURN, Math.min(TURN, ang));
        const c0 = Math.cos(turn), s0 = Math.sin(turn);
        ux = dir[0] * c0 - dir[1] * s0; uy = dir[0] * s0 + dir[1] * c0;
      }
      dir = [ux, uy];
      // 兩人在 dir 方向上的間距至少 MIN_SEP（沿 dir 的投影），橫向保持原狀
      const along = rx * ux + ry * uy, perpX = rx - along * ux, perpY = ry - along * uy;
      const need = Math.max(along, MIN_SEP);
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const hx = (perpX + need * ux) / 2, hy = (perpY + need * uy) / 2;
      A[2 * i] = mx + hx; A[2 * i + 1] = my + hy; B[2 * i] = mx - hx; B[2 * i + 1] = my - hy;
      if (d >= MIN_SEP * 1.5) { dir = [rx / d, ry / d]; A[2 * i] = p.x; A[2 * i + 1] = p.y; B[2 * i] = q.x; B[2 * i + 1] = q.y; }
    }
    sepCache[a] = A; sepCache[b] = B;
  };
  const posAt = (c, t) => {
    const m = mateOf[c];
    if (!m) return rawPosAt(c, t);
    if (!sepCache[c]) buildSep(c, m);
    const arr = sepCache[c], u = Math.max(0, t / SEP_DT), i = Math.min(Math.floor(u), arr.length / 2 - 2), w = u - i;
    const x = arr[2 * i] * (1 - w) + arr[2 * i + 2] * w, y = arr[2 * i + 1] * (1 - w) + arr[2 * i + 3] * w;
    const team = c.split('_')[0], sgn = team === 'Us' ? -1 : 1;
    return { x: clamp(x, -HALF_W - 1.3, HALF_W + 1.3), y: sgn * clamp(sgn * y, 0.2, HALF_LEN + 1.6) };
  };
  const rawPosAt = (c, t) => {
    const b = basePos(c, t), s = segAt(t);
    const still = s.kind === 'pre' ? 0.25 : 1;   // 發球前站定，晃動小
    const w = wob(c, t);
    const p = { x: b.x + still * w.dx, y: b.y + still * w.dy };
    const team = c.split('_')[0];
    // 不過網、不離開球場太遠
    const sgn = team === 'Us' ? -1 : 1;
    return { x: clamp(p.x, -HALF_W - 1.2, HALF_W + 1.2), y: sgn * clamp(sgn * p.y, 0.25, HALF_LEN + 1.5) };
  };
  // 回合中的真值補上：擊球時的位置與區域
  for (const tr of truth.rallies) for (const h of tr.hits) {
    const p = posAt(h.code, h.t);
    h.x = +p.x.toFixed(3); h.y = +p.y.toFixed(3);
    h.startZone = zoneAt(h.team, p.x, p.y, !dbl);
  }

  // ---------- 場邊人員（球場座標，固定或慢慢走動） ----------
  const extras = [];
  const nEx = R.int(3, 6);
  for (let k = 0; k < nEx; k++) {
    const kind = R.pick(['back', 'side', 'side', 'umpire']);
    let x, y, z = 0, seated = true;
    if (kind === 'back') { x = R.uniform(-3, 3); y = (R.chance(0.5) ? 1 : -1) * (HALF_LEN + R.uniform(2.3, 4)); }
    else if (kind === 'side') { x = (R.chance(0.5) ? 1 : -1) * (HALF_W + R.uniform(2.3, 4)); y = R.uniform(-6, 6); seated = R.chance(0.7); }
    else { x = HALF_W + 1.3; y = R.uniform(-0.3, 0.3); z = 1.4; }
    extras.push({ x, y, z, seated, H: R.uniform(1.6, 1.85), face: [x > 0 ? -1 : 1, 0], walk: !seated ? R.uniform(-0.3, 0.3) : 0, events: [], right: true });
  }
  for (const e of extras) { let t = R.uniform(0, 3); while (t < tTotal) { e.events.push({ tc: t, kind: 'chest', amp: R.uniform(0.2, 0.5), cz: 0.8, hit: false }); t += R.uniform(1, 6); } }

  // ---------- 手腕位置 ----------
  const wristOf = (pp, t, H) => {
    const zs = 0.82 * H;
    const rest = [0.3, 0.32, zs - 0.35];
    const off = [0, 0, 0];
    // 只取時間上最近的幾個動作（events 已排序）
    let lo = 0, hi = pp.events.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pp.events[m].tc < t - 0.6) lo = m + 1; else hi = m; }
    for (let k = lo; k < pp.events.length && pp.events[k].tc < t + 0.6; k++) {
      const e = pp.events[k];
      const q = hermite(swingKeys(e.kind, e.amp, zs, e.cz), t - e.tc);
      if (q) for (let j = 0; j < 3; j++) off[j] += q[j] - rest[j];
    }
    return [rest[0] + off[0], rest[1] + off[1], rest[2] + off[2]];
  };
  const jumpOf = (pp, t) => { let z = 0; for (const j of pp.jumps) { const u = (t - j.tc + 0.25) / 0.5; if (u > 0 && u < 1) z = Math.max(z, j.h * Math.sin(Math.PI * u) ** 2); } return z; };

  // ---------- 上衣顏色（opts.hist）：每隊一個基本的直方圖，每一格加雜訊、每一段鏡頭有一點光線變化 ----------
  const HR = makeRng(seed * 17 + 5), NB = 24;
  const baseHist = (dominant) => { const h = new Array(NB).fill(0.004); for (const [b, w] of dominant) h[b] += w; const s0 = h.reduce((a, v) => a + v, 0); return h.map(v => v / s0); };
  const teamHist = {};
  if (opts.hist) {
    const b0 = HR.int(0, 11), b1 = opts.hist.similar ? (b0 + 1) % 12 : (b0 + HR.int(4, 8)) % 12;
    teamHist.Us = baseHist([[b0, 0.5], [(b0 + 1) % 12, 0.2], [12 + HR.int(0, 5), 0.15]]);
    teamHist.Opp = opts.hist.similar ? teamHist.Us.map((v, j) => v * (1 + 0.15 * Math.sin(j * 1.7 + b1))) : baseHist([[b1, 0.5], [(b1 + 11) % 12, 0.2], [12 + HR.int(0, 5), 0.15]]);
  }
  const lightOf = new Map();   // 每一段鏡頭（plan 的片段）的光線變化
  const histFor = (team, t, cover, depth) => {
    const seg = segAt(t);
    if (!lightOf.has(seg)) lightOf.set(seg, Array.from({ length: NB }, () => 1 + HR.normal(0, 0.12)));
    const L = lightOf.get(seg), base = team ? teamHist[team] : baseHist([[HR.int(0, NB - 1), 0.6], [HR.int(0, NB - 1), 0.3]]);
    const sd = 0.012 * (1 + depth / 25) * (cover > 0.25 ? 2 : 1);
    const h = base.map((v, j) => Math.max(0, v * L[j] + HR.normal(0, sd)));
    const s0 = h.reduce((a, v) => a + v, 0);
    return h.map(v => +(v / s0).toFixed(4));
  };

  // ---------- 逐格觀測 ----------
  const frames = [];
  const W = cam.width, Hh = cam.height;
  const camDist = (p) => Math.hypot(p[0] - cam.C[0], p[1] - cam.C[1], p[2] - cam.C[2]);
  let missState = {};
  const nF = Math.floor(tTotal / dt);
  for (let fi = 0; fi < nF; fi++) {
    const t = +(fi * dt).toFixed(4);
    const s = segAt(t);
    const inCut = (s.kind === 'cut' && t > s.t0 + 0.04) || hidden.some(([a, b]) => t >= a && t < b);
    // view：主機位接近 1，切鏡頭接近 0，交界那一格在中間
    let view = inCut ? R.uniform(0, 0.2) : R.uniform(0.85, 1.0);
    if (s.kind === 'cut' && (Math.abs(t - s.t0) < dt * 0.6 || Math.abs(t - s.t1) < dt * 0.6)) view = R.uniform(0.35, 0.65);
    // 真值的位置（每一格都記，含切鏡頭時）
    for (const c of codes) { const p = posAt(c, t); truth.players[c].push([t, +p.x.toFixed(3), +p.y.toFixed(3)]); }
    if (view < 0.5) { frames.push({ t, view: +view.toFixed(3), persons: [] }); continue; }
    // 所有人（球員＋場邊人員）的 3D 骨架
    const bodies = [];
    for (const c of codes) {
      const pp = people[c], team = c.split('_')[0];
      const mp = posAt(c, t), cp = toCam(mp, t);
      const nearSide = cp.y < 0;
      const face = [0, nearSide ? 1 : -1];
      const H = pp.H;
      const wr = wristOf(pp, t, H);
      const offH = [0.28, 0.25 + 0.05 * Math.sin(t * 1.7 + H * 10), 0.82 * H - 0.45 + 0.05 * Math.sin(t * 2.3)];
      // 屈膝：回合中依習慣上下變動；發球前接發者壓低、發球者比較直；回合之間站直
      const ck = pp.crouch;
      let crouch = s.kind === 'rally' ? ck.base + ck.a * (1 + Math.sin(ck.w * t + ck.p)) : s.kind === 'pre' ? ck.base * 0.6 : 0.02;
      if (s.kind === 'pre' && s.rep && team !== s.rep.shots[0].team) crouch += 0.08;
      bodies.push({ id: c, team, player: true, pts: skeleton({ x: cp.x, y: cp.y, z: jumpOf(pp, t), face, H, right: pp.right, wrist: wr, off: offH, crouch }) });
    }
    for (const [k, e] of extras.entries()) {
      const wr = wristOf(e, t, e.H * (e.seated ? 0.7 : 1));
      const y = e.y + e.walk * Math.sin(t * 0.2 + k);
      bodies.push({ id: `x${k}`, team: null, player: false, pts: skeleton({ x: e.x, y, z: e.z, face: e.face, H: e.H, right: true, seated: e.seated, wrist: wr, off: [0.25, 0.25, 0.5] }) });
    }
    // 投影、外框
    for (const b of bodies) {
      const uv = b.pts.map(p => project(cam, p));
      const top = project(cam, b.pts.top);
      if (uv.some(q => !q) || !top) { b.vis = false; continue; }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of [...uv, top]) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
      const pw = (x1 - x0) * 0.08 + 2, ph = (y1 - y0) * 0.03 + 1;
      b.box = [x0 - pw, y0 - ph, x1 - x0 + 2 * pw, y1 - y0 + 2 * ph];
      b.uv = uv;
      b.depth = camDist([b.pts[23][0], b.pts[23][1], b.pts[23][2]]);
      b.vis = b.box[0] + b.box[2] > 0 && b.box[0] < W && b.box[1] + b.box[3] > 0 && b.box[1] < Hh;
    }
    const vis = bodies.filter(b => b.vis).sort((a, b) => a.depth - b.depth);
    const persons = [];
    const area = (bx) => bx[2] * bx[3];
    const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
    for (let k = 0; k < vis.length; k++) {
      const b = vis[k];
      let cover = 0, occ = null;
      for (let j = 0; j < k; j++) { const c = inter(b.box, vis[j].box) / area(b.box); if (c > cover) { cover = c; occ = vis[j]; } }
      b.cover = cover;
      // 漏偵測（有一點連續性）
      const ms = missState[b.id] || false;
      const miss = R.chance(ms ? 0.35 : missRate * 0.72);
      missState[b.id] = miss;
      if (miss) continue;
      if (cover > 0.55) {
        if (R.chance(0.8)) {
          // 被擋住：漏掉，或和前面那個人合併成一個框
          if (occ.out && R.chance(0.5)) {
            const a = occ.out.box, c = b.box;
            const x0 = Math.min(a[0], c[0]), y0 = Math.min(a[1], c[1]);
            occ.out.box = [x0, y0, Math.max(a[0] + a[2], c[0] + c[2]) - x0, Math.max(a[1] + a[3], c[1] + c[3]) - y0];
            occ.out.merged = true;
          }
          continue;
        }
      } else if (cover > 0.25 && R.chance(0.25)) continue;
      const bh = b.box[3];
      const noisy = cover > 0.25 ? 2.5 : 1;
      const sig = 0.012 * bh * noisy, sigW = 0.02 * bh * noisy;
      let lm = null;
      if (!R.chance(cover > 0.25 ? 0.25 : 0.03)) {
        lm = b.uv.map((q, j) => {
          const sg = j >= 13 && j <= 22 ? sigW : sig;
          const vv = clamp((cover > 0.25 ? R.uniform(0.3, 0.8) : R.uniform(0.85, 1)), 0, 1);
          return [q[0] + R.normal(0, sg), q[1] + R.normal(0, sg), +vv.toFixed(2)];
        });
        // 姿勢偵測的跳點：手腕偶爾跳到別的地方一格
        if (R.chance(0.03)) { const j = R.pick([15, 16]); lm[j][0] += R.normal(0, 0.25 * bh); lm[j][1] += R.normal(0, 0.25 * bh); }
        // 左右手偶爾對調一格
        if (R.chance(0.01)) { const a = lm[15]; lm[15] = lm[16]; lm[16] = a; }
      }
      const bx = b.box.map((v, j) => v + R.normal(0, j < 2 ? 0.015 * bh : 0.02 * bh));
      const out = { box: bx, score: +R.uniform(cover > 0.25 ? 0.45 : 0.6, 0.95).toFixed(3), lm, hist: opts.hist ? histFor(b.team, t, cover, b.depth) : null };
      b.out = out;
      persons.push(out);
    }
    // 腳點：有姿勢用兩腳踝中點，沒有就用外框底邊中點；合併的框用外框
    for (const p of persons) {
      if (p.lm && !p.merged) p.foot = [(p.lm[27][0] + p.lm[28][0]) / 2, (p.lm[27][1] + p.lm[28][1]) / 2];
      else p.foot = [p.box[0] + p.box[2] / 2, p.box[1] + p.box[3]];
      p.foot = p.foot.map(v => +v.toFixed(1));
      p.box = p.box.map(v => +v.toFixed(1));
      if (p.lm) p.lm = p.lm.map(q => [+q[0].toFixed(1), +q[1].toFixed(1), q[2]]);
      delete p.merged;
    }
    // 偵測順序打亂（偵測器不保證順序）
    for (let k = persons.length - 1; k > 0; k--) { const j = R.int(0, k); [persons[k], persons[j]] = [persons[j], persons[k]]; }
    frames.push({ t, view: +view.toFixed(3), persons });
  }

  // ---------- 聲音尖峰 ----------
  let audio = null;
  if (opts.audio !== false) {
    const ao = { missRate: 0.2, falsePerSec: 0.3, jitter: 0.015, offset: 0.06, ...(opts.audio || {}) };
    const AR = makeRng(seed * 31 + 7);
    const onsets = [];
    for (const tr of truth.rallies) for (const h of tr.hits) if (!AR.chance(h.no === 1 && ao.serveMissRate != null ? ao.serveMissRate : ao.missRate)) onsets.push({ t: h.t + ao.offset + AR.uniform(-ao.jitter, ao.jitter), strength: AR.uniform(14, 34) });
    let t = 0;
    while (true) { t += -Math.log(1 - AR.next() * 0.999) / ao.falsePerSec; if (t >= tTotal) break; onsets.push({ t, strength: AR.uniform(12, 26) }); }
    onsets.sort((a, b) => a.t - b.t);
    audio = { onsets: onsets.map(o => ({ t: +o.t.toFixed(4), strength: +o.strength.toFixed(2) })), offset: ao.offset };
  }
  const calibPoints = simCalibClicks(cam, { rng: makeRng(seed + 5) });
  truth.hidden = hidden;
  return { frames, cam, calibPoints, audio, fps, meta: { discipline, nearTeam }, truth, duration: tTotal };
}

/** 真值在時刻 t 靠近鏡頭的隊。 */
export function truthNearAt(truth, t) {
  return nearTeamAt(truth.sideChanges || [], t, truth.nearTeam);
}

/** 穩定性檢查用：每個座標加上 ±px 的均勻抖動（外框、腳點、姿勢）。 */
export function jitterFrames(frames, seed = 1, px = 1) {
  const R = makeRng(seed * 104729 + 3);
  const j = () => R.uniform(-px, px);
  return frames.map(f => ({
    ...f,
    persons: f.persons.map(p => ({
      ...p,
      box: p.box.map(v => v + j()),
      foot: p.foot ? p.foot.map(v => v + j()) : p.foot,
      lm: p.lm ? p.lm.map(q => [q[0] + j(), q[1] + j(), q[2]]) : null,
    })),
  }));
}
export { ANKLE_Z };

// ---------- 評分（11.8 的各項指標） ----------
/**
 * 拿分析結果和真值比。truth：simulateObservations 的 truth；match：analyzeObservations 的 match；
 * analysis（選填）：analyzeObservations 的 analysis，算「同隊兩人互換身分」要用。opts：{ tol（擊球配對容許秒數，預設 0.12）}。
 * 回傳各項的分子分母：rallies{found,total,split}、hits{matched,truth,pred}、team{ok,n}、player{ok,n}、zone{ok,n}、winner{ok,n}、swaps{count,rallies}，
 * 以及每個真值回合對到的預測回合與拍數（穩定性比較用）。
 */
export function evaluateAgainstTruth(truth, match, analysis = null, opts = {}) {
  const tol = opts.tol ?? 0.12;
  const pr = match.rallies;
  const ov = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const res = { rallies: { found: 0, total: truth.rallies.length, split: 0 }, hits: { matched: 0, truth: 0, pred: 0 }, team: { ok: 0, n: 0 }, player: { ok: 0, n: 0 }, zone: { ok: 0, n: 0 }, winner: { ok: 0, n: 0 }, swaps: { count: 0, rallies: pr.length }, perRally: [] };
  const rallyMap = truth.rallies.map(g => {
    const d = g.tEnd - g.tStart;
    const over = pr.map((p, i) => ({ i, o: ov(g.tStart, g.tEnd, p.tStart, p.tEnd) }));
    const best = over.reduce((a, b) => (b.o > a.o ? b : a), { i: -1, o: 0 });
    const found = best.o >= 0.5 * d;
    if (found) res.rallies.found++;
    if (over.filter(x => x.o > Math.max(0.5, 0.25 * d)).length >= 2) res.rallies.split++;
    return found ? best.i : -1;
  });
  // 擊球配對（全部一起，一對一，依時間差由小到大）
  const gh = truth.rallies.flatMap((g, gi) => g.hits.map(h => ({ ...h, gi })));
  const ph = pr.flatMap((r, ri) => r.shots.map(s => ({ ...s, ri })));
  res.hits.truth = gh.length; res.hits.pred = ph.length;
  const pairs = [];
  for (let a = 0; a < gh.length; a++) for (let b = 0; b < ph.length; b++) { const d = Math.abs(gh[a].t - ph[b].t); if (d <= tol) pairs.push({ a, b, d }); }
  pairs.sort((x, y) => x.d - y.d);
  const ua = new Set(), ub = new Set(), matched = [];
  for (const p of pairs) { if (ua.has(p.a) || ub.has(p.b)) continue; ua.add(p.a); ub.add(p.b); matched.push([gh[p.a], ph[p.b]]); }
  res.hits.matched = matched.length;
  // 球員代號的對應：每隊取讓正確數最多的那一種（代號本來就是任意的）
  const perm = {};
  for (const team of ['Us', 'Opp']) {
    const m = matched.filter(([g, p]) => g.team === team && p.team === team);
    const ids = [...new Set(m.map(([g]) => g.player))];
    const same = m.filter(([g, p]) => g.player === p.player).length;
    perm[team] = ids.length > 1 && m.length - same > same ? 'swap' : 'same';
  }
  for (const [g, p] of matched) {
    res.team.n++; if (g.team === p.team) res.team.ok++;
    res.player.n++;
    if (g.team === p.team) {
      const exp = perm[g.team] === 'swap' ? playersOf(g.team, truth.discipline).find(x => x !== g.player) ?? g.player : g.player;
      if (p.player === exp) res.player.ok++;
    }
    res.zone.n++; if (g.team === p.team && p.startZone === g.startZone) res.zone.ok++;
  }
  // 得分方（有下一回合時）
  truth.rallies.forEach((g, gi) => {
    if (gi === truth.rallies.length - 1) return;
    res.winner.n++;
    const i = rallyMap[gi];
    if (i >= 0 && pr[i].winner === g.winner) res.winner.ok++;
  });
  // 穩定性比較用
  res.perRally = truth.rallies.map((g, gi) => ({ found: rallyMap[gi] >= 0, shots: rallyMap[gi] >= 0 ? pr[rallyMap[gi]].shots.length : null }));
  // 同隊兩人互換身分：每個預測回合裡，每條軌跡最接近的真值球員換了幾次（持續 0.5 秒以上才算）
  if (analysis && analysis.rallies && isDoubles(truth.discipline)) {
    const dt = truth.players[Object.keys(truth.players)[0]][1][0] - truth.players[Object.keys(truth.players)[0]][0][0];
    const gAt = (c, t) => { const a = truth.players[c]; const q = a[Math.max(0, Math.min(a.length - 1, Math.round(t / dt)))]; return { x: q[1], y: q[2] }; };
    let flips = 0;
    for (const r of analysis.rallies) {
      for (const slot of r.seg.slots) {
        const near = truthNearAt(truth, (r.tStart + r.tEnd) / 2);
        const team = (slot.side === 'N') === (near === 'Us') ? 'Us' : 'Opp';
        const codes = playersOf(team, truth.discipline).map(p => hitterCode(team, p));
        const runs = [];
        for (const s of slot.samples) {
          if (s.t < r.tStart || s.t > r.tEnd || s.x == null) continue;
          const p = toMatchFrame({ x: s.x, y: s.y }, near);
          const best = codes.map(c => ({ c, d: Math.hypot(gAt(c, s.t).x - p.x, gAt(c, s.t).y - p.y) })).sort((a, b) => a.d - b.d)[0].c;
          if (runs.length && runs.at(-1).c === best) runs.at(-1).t1 = s.t; else runs.push({ c: best, t0: s.t, t1: s.t });
        }
        const solid = runs.filter(x => x.t1 - x.t0 >= 0.5);
        for (let k = 1; k < solid.length; k++) if (solid[k].c !== solid[k - 1].c) flips++;
      }
    }
    res.swaps.count = flips / 2;
  }
  return res;
}

/** 把幾次 evaluateAgainstTruth 的結果加總，並算出比例。 */
export function sumEvaluations(list) {
  const out = { rallies: { found: 0, total: 0, split: 0 }, hits: { matched: 0, truth: 0, pred: 0 }, team: { ok: 0, n: 0 }, player: { ok: 0, n: 0 }, zone: { ok: 0, n: 0 }, winner: { ok: 0, n: 0 }, swaps: { count: 0, rallies: 0 } };
  for (const e of list) for (const k of Object.keys(out)) for (const f of Object.keys(out[k])) out[k][f] += e[k][f];
  out.rates = {
    rallyFound: out.rallies.found / out.rallies.total,
    recall: out.hits.matched / out.hits.truth, precision: out.hits.matched / Math.max(1, out.hits.pred),
    team: out.team.ok / Math.max(1, out.team.n), player: out.player.ok / Math.max(1, out.player.n),
    zone: out.zone.ok / Math.max(1, out.zone.n), winner: out.winner.ok / Math.max(1, out.winner.n),
    swapsPerRally: out.swaps.count / Math.max(1, out.swaps.rallies),
  };
  return out;
}
