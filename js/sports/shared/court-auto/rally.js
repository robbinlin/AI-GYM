// 畫面分段與回合（場地型運動共用；複製自 js/sports/badminton/auto/rally.js，球場寬度改成參數，見 docs/PLATFORM.md「D.0 實作紀錄」）。
// view 高的區段裡，找「大家站定、發球者站在發球區」之後的第一個揮拍當發球，
// 再用 hits.js 的動態規劃選出每一個回合的擊球序列。一個回合＝發球到最後一拍後 1 秒；切鏡頭也代表回合結束。純函式。
// 座標：球場座標（近端 y < 0）。球場尺寸：opts.court = { halfW, halfLen }（必要）；發球站位的距離（serveDepth、recvDepth、centerDepth…）
// 預設是羽球的，其他運動用 params.rally 調。和羽球原檔唯一的差別：HALF_W 改成 opts.court.halfW（經過 params 傳進 serveScore）。
import { slotAt, courtDims } from './track.js';
import { poseCandidates, fuseCandidates, selectSequences, HIT_DEFAULTS } from './hits.js';

export const RALLY_DEFAULTS = {
  serveDepth: [0.2, 4.4],    // 發球者離網的距離（應在前發球線 1.98 後面；轉播鏡頭下腳點常被估得太靠網，所以下限放寬）
  recvDepth: [1.5, 4.9],     // 接發者離網的距離
  stillLevel: 0.7,           // 平均速度低於這個（m/s）算站定
  moveLevel: 1.3,            // 超過這個算開始動
  minStill: 0.7,             // 站定至少這麼久（秒）
  minStillStart: 0.12,       // 區段一開始就站定時，至少這麼久（轉播常在發球前一刻才切回主機位）
  onsetBefore: 0.25,         // 發球在起動時刻之前多久以內（平滑讓起動看起來早一點）
  onsetAfter: 0.45,          // 或之後多久以內
  onsetLag: 0.1,             // 最可能的位置（發球－起動）
  endCutSec: 3.0, endCutBonus: 1.0,          // 結束後這麼久以內切鏡頭：加分
  endProbe: [0.6, 2.5],                       // 結束後觀察這段時間的移動量
  endBusy: 1.6, endBusyPenalty: 0.5,          // 還在快速移動（m/s）：扣分
  endCalm: 0.9, endCalmBonus: 1.5,            // 慢下來：加分
  activeMinSec: 1.5, activeLevel: 1.0, forceStartBonus: 5,   // 區段夠長、平均移動夠快（m/s）卻沒有回合時，強制找一個
  lateServeWindow: 1.2, lateServeLunge: 0.4, lateServeLead: 0.5, lateServeStill: 1.0,   // 補推測的發球（見 segmentRallies）
  busyScore: 2.5, busyLook: 1.3,             // 起動前 busyLook 秒內有分數這麼高的擊球：回合還在進行
  strongDb: 12, softStartSec: 1.5,           // 聲音尖峰的一般門檻；低於它的只在發球附近用
  midStartWindow: 2.0,       // 區段開始後這麼久以內的擊球，可以當成「回合中途切回來」的第一拍
  midStartPenalty: 1.0,      // 這樣開始的回合扣的分數（沒看到發球）
  stillProbe: 0.8,           // 判斷區段開頭是否站定用的時間
  serverLook: 0.6, serverMove: 0.4,          // 發球前 serverLook 秒內往網前移動超過 serverMove（m）就不是發球者
  recvLook: 0.9, lungeWeight: 0.8,           // 發球後接發者往網前衝（m）的加分
  serveMerge: 0,             // 起動附近已經有這個人的發球候選（這麼近以內）時不再補推測的發球；0＝一律補，由序列挑
  inferredServeScore: -0.3,  // 推測的發球候選的分數
  depthWeight: 0.5, depthCap: 0.4,      // 發球站位：比對方最前面的人更靠網，每公尺加幾分
  partnerWeight: 1.0, partnerCap: 1.5,  // 發球站位：搭檔橫向離得比對方近，每公尺加幾分
  // 發球站位：發球者站在 T 點（中線和前發球線的交點）旁邊，接發者站在自己發球區的中間，所以發球者比接發者靠中線。
  // 橫向的位置幾乎不受腳點高低誤差影響（那個誤差沿著鏡頭的視線，兩個半場對球網的方向相反），比「誰比較靠網」可靠。
  centerWeight: 1.5, centerCap: 1.0,    // 比對方最前面的人更靠中線，每公尺加幾分／上限
  centerNear: 0.5, centerDepth: 1.5,    // 其中一人離中線這麼近（m）、兩人離網都至少這麼遠（m，前發球線 1.98 留誤差）才算
  tailSec: 1.0,              // 回合結束＝最後一拍後這麼久
  unreliableMissFrac: 0.4,   // 補上的「漏掉的擊球」超過這個比例 → 擊球判斷不可靠
};

const sideSign = (side) => (side === 'N' ? -1 : 1);

/**
 * 區段裡「大家從站定到開始動」的時刻（發球就在這附近）。用平滑後的位置算每一格所有球員的平均速度，
 * 低於 stillLevel 持續 minStill 秒（區段一開始時只要 minStillStart 秒）之後第一次超過 moveLevel，
 * 起動時刻取最後一個還低於 stillLevel 的那一格。回傳時刻陣列。
 */
export function motionOnsets(seg, R = RALLY_DEFAULTS) {
  const n = seg.slots[0]?.samples.length || 0;
  const sp = [];
  for (let k = 0; k < n; k++) {
    let sum = 0, c = 0;
    for (const sl of seg.slots) {
      const a = sl.samples[k - 1], b = sl.samples[k + 1];
      if (!a || !b || a.x == null || b.x == null) continue;
      sum += Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t); c++;
    }
    sp.push({ t: seg.slots[0].samples[k].t, v: c ? sum / c : null });
  }
  const sm = sp.map((q, k) => { const w = [sp[k - 1], q, sp[k + 1]].filter(x => x && x.v != null); return { t: q.t, v: w.length ? w.reduce((a, x) => a + x.v, 0) / w.length : null }; });
  const out = [];
  let stillFrom = null, lastStill = null;
  for (const q of sm) {
    if (q.v == null) continue;
    if (q.v < R.stillLevel) { if (stillFrom == null) stillFrom = q.t; lastStill = q.t; continue; }
    if (q.v > R.moveLevel && stillFrom != null) {
      const need = stillFrom - seg.t0 < 0.2 ? R.minStillStart : R.minStill;
      if (lastStill - stillFrom >= need) out.push(lastStill);
      stillFrom = null;
    } else if (q.v >= R.stillLevel && stillFrom != null && q.t - lastStill > 0.3) stillFrom = null;
  }
  return out;
}

/** 所有球員在 [t0, t1] 的平均速度（m/s）；量不到回傳 null。 */
export function meanActivity(seg, t0, t1) {
  let s = 0, c = 0;
  for (const sl of seg.slots) {
    const q = sl.samples.filter(x => x.x != null && x.t >= t0 && x.t <= t1);
    for (let k = 1; k < q.length; k++) { s += Math.hypot(q[k].x - q[k - 1].x, q[k].y - q[k - 1].y) / Math.max(1e-6, q[k].t - q[k - 1].t); c++; }
  }
  return c ? s / c : null;
}

/**
 * 回合在時刻 t 這一拍結束的證據：之後很快切鏡頭（轉播在回合結束後切特寫或重播）加分；
 * 之後大家還在快速移動（回合還在進行）扣分、大家慢下來加分。
 */
export function endScore(seg, t, R = RALLY_DEFAULTS) {
  let sc = 0;
  if (seg.t1 - t <= R.endCutSec) sc += R.endCutBonus;
  const a = seg.t1 - t > R.endProbe[0] + 0.4 ? meanActivity(seg, t + R.endProbe[0], Math.min(seg.t1, t + R.endProbe[1])) : null;
  if (a != null) sc += a > R.endBusy ? -R.endBusyPenalty : a < R.endCalm ? R.endCalmBonus : 0;
  return sc;
}

/** 一條軌跡在 [t0, t1] 的平均速度（m/s）；量不到回傳 null。 */
function meanSpeed1(sl, t0, t1) {
  const q = sl.samples.filter(x => x.x != null && x.t >= t0 && x.t <= t1);
  if (q.length < 2) return null;
  let d = 0;
  for (let k = 1; k < q.length; k++) d += Math.hypot(q[k].x - q[k - 1].x, q[k].y - q[k - 1].y);
  return d / Math.max(1e-6, q.at(-1).t - q[0].t);
}

/** 區段開頭 stillProbe 秒內所有人的平均速度是否低於 stillLevel（大家站定＝還沒發球）。 */
export function startsStill(seg, R = RALLY_DEFAULTS) {
  let s = 0, c = 0;
  for (const sl of seg.slots) {
    const q = sl.samples.filter(x => x.x != null && x.t <= seg.t0 + R.stillProbe);
    for (let k = 1; k < q.length; k++) { s += Math.hypot(q[k].x - q[k - 1].x, q[k].y - q[k - 1].y) / Math.max(1e-6, q[k].t - q[k - 1].t); c++; }
  }
  return c > 0 && s / c < R.stillLevel;
}

/**
 * 這個候選像不像發球：回傳加分（0–1.5）或 null（不像）。
 * 條件：擊球者站在自己的發球區（離網 serveDepth），對方有人站在對角的發球區（雙打與單打都是對角），
 * 而且就在「大家從站定到開始動」的時刻附近（motionOnsets）。onsets 不給時當場算。R.court：球場尺寸（必要；segmentRallies 會放進去）。
 */
export function serveScore(seg, slotKey, t, R = RALLY_DEFAULTS, onsets = null) {
  const me = seg.slots.find(s => key(s) === slotKey);
  const p = slotAt(me, t);
  if (!p) return null;
  const depth = Math.abs(p.y);
  if (depth < R.serveDepth[0] || depth > R.serveDepth[1] || Math.abs(p.x) > courtDims(R.court).halfW + 0.3) return null;
  // 雙打發球時搭檔站在後面：發球者是這一隊最靠網的人
  if (frontMost(seg, me.side, t) !== slotKey) return null;
  // 對角的接發者：兩隊面對面，各自的右區互為對角，在球場座標上 x 的正負相反（發球者站中線附近時不檢查左右）
  const opp = seg.slots.filter(s => s.side !== me.side).map(s => slotAt(s, t)).filter(Boolean);
  const recv = opp.some(q => { const d = Math.abs(q.y); return d >= R.recvDepth[0] && d <= R.recvDepth[1] && (Math.abs(p.x) < 0.25 || Math.sign(q.x) !== Math.sign(p.x) || Math.abs(q.x) < 0.25); });
  if (!recv) return null;
  const ons = onsets || motionOnsets(seg, R);
  let best = null;
  for (const o of ons) { const d = t - o; if (d >= -R.onsetBefore && d <= R.onsetAfter) { const sc = 1.5 - Math.abs(d - R.onsetLag) * 2; if (best == null || sc > best) best = sc; } }
  if (best == null) return null;
  // 發球者在擊球前是站著的（不會往前衝）；往網前移動超過 serverMove 的是接發者，不是發球者
  const toNet = (sl, a, b) => { const p0 = slotAt(sl, a), p1 = slotAt(sl, b); return p0 && p1 ? Math.abs(p0.y) - Math.abs(p1.y) : 0; };
  if (toNet(me, Math.max(seg.t0, t - R.serverLook), t) > R.serverMove) return null;
  return Math.max(0, best) + formationScore(seg, me.side, t, R) + receiverLunge(seg, me.side, t, R);
}

/**
 * 發球之後，接發者（對方在發球那一刻最靠網的人）會衝向網前去接發短球：往網前移動越多，「這一側是發球方」的加分越多；
 * 往後退（像是發球方自己的人在發完球後退）扣一點分。發偷後場時接發者往後退，所以扣分有上限。
 */
export function receiverLunge(seg, side, t, R = RALLY_DEFAULTS) {
  // 一側最靠網的人在發球後 recvLook 秒內最多往網前走了多少（m）
  const fwd = (sd) => {
    const k = frontMost(seg, sd, t);
    const sl = k && seg.slots.find(s => key(s) === k);
    const p0 = sl && slotAt(sl, t);
    if (!p0) return null;
    let best = -Infinity;
    for (let u = t + 0.1; u <= Math.min(seg.t1, t + R.recvLook) + 1e-9; u += 0.08) { const q = slotAt(sl, u); if (q) best = Math.max(best, Math.abs(p0.y) - Math.abs(q.y)); }
    return Number.isFinite(best) ? best : null;
  };
  const opp = fwd(side === 'N' ? 'F' : 'N'), me = fwd(side);
  if (opp == null || me == null) return 0;
  // 接發者往前衝得比發球者多：這一側是發球方；反過來則扣分
  const d = opp - me;
  return Math.max(-1, Math.min(1, d / 0.6)) * R.lungeWeight;
}

/**
 * 發球站位的形狀，分辨「發球方」和「接發方」最前面的人（兩個人在發球那一刻都站在發球區）：
 *  - 發球者通常比接發者更貼近前發球線；
 *  - 雙打時發球者的搭檔站在他正後方附近，接發者的搭檔站在另一個發球區（橫向離得比較遠）；
 *  - 發球者站在 T 點旁邊（離中線很近），接發者站在發球區中間（centerWeight；沒有人站在 T 點時不算）。
 * 回傳這一側是發球方的加分（可正可負）。
 */
export function formationScore(seg, side, t, R = RALLY_DEFAULTS) {
  const pos = (sd) => seg.slots.filter(s => s.side === sd).map(s => slotAt(s, t)).filter(Boolean).sort((a, b) => Math.abs(a.y) - Math.abs(b.y));
  const me = pos(side), op = pos(side === 'N' ? 'F' : 'N');
  if (!me.length || !op.length) return 0;
  let sc = Math.max(-R.depthCap, Math.min(R.depthCap, (Math.abs(op[0].y) - Math.abs(me[0].y)) * R.depthWeight));
  // 站在 T 點（中線旁）的是發球者：只在兩人都在前發球線後面（centerDepth 以後）、而且其中一人離中線 centerNear 以內時才算
  if (Math.min(Math.abs(me[0].y), Math.abs(op[0].y)) >= R.centerDepth && Math.min(Math.abs(me[0].x), Math.abs(op[0].x)) <= R.centerNear) {
    sc += Math.max(-R.centerCap, Math.min(R.centerCap, (Math.abs(op[0].x) - Math.abs(me[0].x)) * R.centerWeight));
  }
  if (me.length > 1 && op.length > 1) {
    const dm = Math.abs(me[1].x - me[0].x), dop = Math.abs(op[1].x - op[0].x);
    sc += Math.max(-R.partnerCap, Math.min(R.partnerCap, (dop - dm) * R.partnerWeight));
  }
  return sc;
}

export const key = (slot) => `${slot.side}${slot.slot}`;

/** 這一側（N／F）在時刻 t 最靠網的人（軌跡鍵）；沒有人回傳 null。 */
export function frontMost(seg, side, t) {
  let best = null, bd = Infinity;
  for (const s of seg.slots) {
    if (s.side !== side) continue;
    const p = slotAt(s, t);
    if (p && Math.abs(p.y) < bd) { bd = Math.abs(p.y); best = key(s); }
  }
  return best;
}

/**
 * 一個區段的回合。seg：track.js 的區段（seg.nearTeam＝這一段靠近鏡頭的隊）；audio：null 或 { onsets, offset, correct }；
 * opts：{ court: { halfW, halfLen }（必要）, nearTeam（seg 沒有時用）}。
 * 回傳 [{ seg, tStart, tEnd, served, hits:[{ t, key, side, team, pos:{x,y}, conf, src, pose|null, placeholder }], issues:[], score }]。
 */
export function segmentRallies(seg, audio, opts = {}, params = {}) {
  const R = { ...RALLY_DEFAULTS, ...(params.rally || {}), court: courtDims(opts.court || params.court) };
  const HP = { ...HIT_DEFAULTS, ...(params.hits || {}) };
  const nearTeam = seg.nearTeam || opts.nearTeam || 'Us';   // 這一段靠近鏡頭的隊（換邊之後不同）
  const teamOf = (side) => (side === 'N' ? nearTeam : nearTeam === 'Us' ? 'Opp' : 'Us');
  const poseBy = {};
  for (const s of seg.slots) poseBy[key(s)] = poseCandidates(s, HP);
  // 弱的聲音尖峰（低於一般門檻）只留在可能發球的時候：起動附近、或區段剛開始（轉播剛切回來）
  const onsets0 = motionOnsets(seg, R);
  const serveTime = (t) => t - seg.t0 <= R.softStartSec || onsets0.some(o => t >= o - 0.4 && t <= o + 0.8);
  const segAudio = audio && audio.onsets ? { ...audio, onsets: audio.onsets.filter(o => o.t - (audio.offset || 0) >= seg.t0 - 0.1 && o.t - (audio.offset || 0) <= seg.t1 + 0.1 && (o.strength >= R.strongDb || serveTime(o.t - (audio.offset || 0)))) } : null;
  // 聲音尖峰時看不到某位球員的姿勢（前後 0.12 秒內少於 2 格有姿勢）
  if (segAudio) segAudio.unseen = (k, t) => {
    const slot = seg.slots.find(s => key(s) === k);
    let n = 0;
    for (const q of slot.samples) if (Math.abs(q.t - t) <= 0.13 && q.lm) n++;
    return n < 2 && !!slotAt(slot, t);
  };
  if (segAudio) segAudio.tracked = (k, t) => !!slotAt(seg.slots.find(s => key(s) === k), t);
  const cands = fuseCandidates(poseBy, segAudio, HP);
  const onsets = motionOnsets(seg, R);
  // 區段一開始大家是不是站著（站著＝還沒發球；在動＝回合已經在進行）
  seg.startsStill = startsStill(seg, R);
  // 只有「站位像發球」的起動才算新的一分（回合中偶爾大家都慢下來，不能因此把回合切成兩段）
  // 起動前不久有人用力擊球（score ≥ busyScore）＝回合還在進行，不是新的一分
  const busy = (o) => cands.some(c => c.score >= R.busyScore && c.t >= o - R.busyLook && c.t <= o - 0.3);
  const serveOnsets = onsets.filter(o => !busy(o) && ['N', 'F'].some(sd => { const k = frontMost(seg, sd, o + R.onsetLag); return k && serveScore(seg, k, o + R.onsetLag, R, [o]) != null; }));
  for (const c of cands) {
    const slot = seg.slots.find(s => key(s) === c.key);
    c.side = slot.side; c.team = teamOf(slot.side);
    const tp = c.src === 'audio' || !c.pose ? c.t : c.pose.t;   // 有聲音時用聲音的時刻（比姿勢峰值準）
    c.pos = slotAt(slot, tp);
    c.serve = c.pos ? serveScore(seg, c.key, tp, R, onsets) : null;
    // 區段開始時已經在打（看不到發球）：允許從這裡開始一個回合，只扣一點
    if (c.serve == null && c.t - seg.t0 <= R.midStartWindow && !seg.startsStill) c.startPenalty = R.midStartPenalty;
    c.endScore = endScore(seg, c.t, R);
    // 擊球前 0.6 秒往網前移動了多少（m，負＝往後）：判斷接發者用
    { const p0 = slotAt(slot, Math.max(seg.t0, c.t - 0.6)); c.fwdBefore = p0 && c.pos ? Math.abs(p0.y) - Math.abs(c.pos.y) : NaN; }
    // 第幾個「起動」之後（起動前 onsetBefore 多一點算新的一分）：序列不能跨過起動
    c.epoch = serveOnsets.filter(o => o - R.onsetBefore - 0.05 < c.t).length;
  }
  // 發球的動作很小（發短球幾乎看不到揮拍），聲音也可能漏掉：在每個「起動」時刻，替每一隊站最前面、
  // 符合發球站位的人補一個「推測的發球」候選，讓序列可以從這裡開始；是哪一隊發球由後面的輪流關係決定。
  for (const o of onsets) {
    const t = o + R.onsetLag;
    for (const side of ['N', 'F']) {
      const k = frontMost(seg, side, t);
      if (!k) continue;
      const sc = serveScore(seg, k, t, R, onsets);
      if (sc == null) continue;
      if (cands.some(c => c.key === k && Math.abs(c.t - t) < R.serveMerge && c.serve != null)) continue;
      const slot = seg.slots.find(s => key(s) === k);
      cands.push({ t, key: k, side, team: teamOf(side), pos: slotAt(slot, t), serve: sc, score: R.inferredServeScore, src: 'serve', pose: null, onset: null });
    }
  }
  cands.sort((a, b) => a.t - b.t);
  const usable = cands.filter(c => c.pos);
  if (params.debug) params.debug.push(...usable);   // 除錯用：所有候選
  let seqs = selectSequences(usable, HP).filter(sq => sq.hits.length >= 2);   // 只有一拍的「回合」（多半是回合之間的空揮）不算
  // 主機位一切回來就在打（大家在動）卻選不出回合：擊球的證據太弱（姿勢少、聲音輕）。回合本身是確定的，
  // 所以強制從區段開頭開始選一串；這樣一點點雜訊（±1 px）也不會讓整個回合時有時無。
  let forced = false;
  if (!seqs.length && !seg.startsStill && seg.t1 - seg.t0 >= R.activeMinSec) {
    const act = meanActivity(seg, seg.t0, seg.t1);
    if (act != null && act >= R.activeLevel) {
      const early = usable.filter(c => c.t - seg.t0 <= R.midStartWindow);
      for (const c of early) c.startPenalty = -R.forceStartBonus;
      seqs = selectSequences(usable, HP).filter(sq => sq.hits.length >= 1).slice(0, 1);
      for (const c of early) c.startPenalty = R.midStartPenalty;
      forced = seqs.length > 0;
    }
  }
  const conf = (s) => 1 / (1 + Math.exp(-s / 1.5));
  return seqs.map(sq => {
    const hits = [];
    sq.hits.forEach((c, k) => {
      hits.push({ t: c.t, key: c.key, side: c.side, team: c.team, pos: c.pos, conf: +conf(c.score).toFixed(3), src: c.src, pose: c.pose || null, placeholder: false, fwdBefore: c.fwdBefore });
      const ph = sq.placeholders.find(p => p.after === k);
      if (ph) {
        // 中間漏掉的對方擊球：時刻取對方在這段時間裡最大的揮拍，沒有就取中點；誰打的取揮拍較大的那位
        const nx = sq.hits[k + 1];
        const oppSide = c.side === 'N' ? 'F' : 'N';
        let best = null;
        for (const s of seg.slots.filter(s => s.side === oppSide)) for (const pc of poseBy[key(s)]) {
          if (pc.t > c.t + HP.gapMin && pc.t < nx.t - HP.gapMin && (!best || pc.v > best.pc.v)) best = { pc, k: key(s) };
        }
        const tm = best ? best.pc.t : (c.t + nx.t) / 2;
        const slotKey = best ? best.k : key(seg.slots.find(s => s.side === oppSide));
        const pos = slotAt(seg.slots.find(s => key(s) === slotKey), tm);
        hits.push({ t: tm, key: slotKey, side: oppSide, team: teamOf(oppSide), pos, conf: 0.2, src: 'placeholder', pose: best ? best.pc : null, placeholder: true });
      }
    });
    const issues = [];
    // 轉播在發球後才切回主機位：第一個看到的擊球者如果像接發者（擊球前往網前衝），而對方最靠網的人一直站著，
    // 就在他前面補一個推測的發球（對方發的），這樣發球方（和上一回合的得分方）才推得出來
    let served = sq.served, inferredServe = false;
    const c0 = sq.hits[0];
    if (!served && c0 && c0.t - seg.t0 <= R.lateServeWindow && Number.isFinite(c0.fwdBefore) && c0.fwdBefore >= R.lateServeLunge) {
      const oppSide = c0.side === 'N' ? 'F' : 'N';
      const ts = c0.t - R.lateServeLead;
      const k = frontMost(seg, oppSide, Math.max(seg.t0, ts));
      const sl = k && seg.slots.find(x => key(x) === k);
      const a0 = seg.t0, a1 = Math.max(seg.t0, c0.t - 0.15);
      const still = sl ? (a1 - a0 < 0.2 ? true : (meanSpeed1(sl, a0, a1) ?? 0) < R.lateServeStill) : false;
      if (sl && still) {
        const pos = slotAt(sl, Math.max(seg.t0, ts));
        hits.unshift({ t: ts, key: k, side: oppSide, team: teamOf(oppSide), pos, conf: 0.25, src: 'inferredServe', pose: null, placeholder: true });
        served = true; inferredServe = true;
        issues.push('推測補上的發球：發球時還不是主機位，依接發者往前衝的動作推測對方發球，請確認');
      }
    }
    // 轉播剛切回來的第一拍沒有站定的過程可以判斷，但第二拍的人像接發者（擊球前往網前衝）、第一拍的人沒有往前衝：第一拍就是發球
    const c1 = sq.hits[1];
    if (!served && c0 && c1 && !sq.placeholders.some(p => p.after === 0) && c0.t - seg.t0 <= R.lateServeWindow
      && Number.isFinite(c1.fwdBefore) && c1.fwdBefore >= R.lateServeLunge && !(c0.fwdBefore >= 0.2)) {
      served = true;
      issues.push('發球是由接發者的動作推測的（轉播剛切回主機位），請確認');
    }
    if (!served) issues.push('沒看到發球（回合開頭可能不在畫面中）；拍數是下限（切回主機位前的擊球沒有算到）');
    const nPh = hits.filter(h => h.placeholder && h.src !== 'inferredServe').length;
    const unreliable = hits.length < 2 || nPh / hits.length > R.unreliableMissFrac;
    if (forced) issues.push('這一段主機位畫面在打球，但擊球的證據很弱，回合是強制找出來的，擊球請逐一確認');
    if (unreliable) issues.push('擊球判斷不可靠');
    else if (nPh) issues.push(`有 ${nPh} 拍是推測補上的（沒偵測到擊球動作）`);
    const tStart = hits[0].t;
    const tEnd = Math.min(hits.at(-1).t + R.tailSec, seg.t1 + 0.04);
    return { seg, tStart, tEnd, served, inferredServe, unreliable, hits, issues, score: sq.score };
  });
}

/** 依時間排好的全部回合（各區段合起來）。 */
export function detectRallies(tracks, audio, opts = {}, params = {}) {
  const out = [];
  for (const seg of tracks.segments) out.push(...segmentRallies(seg, audio, { ...opts, nearTeam: seg.nearTeam || tracks.nearTeam }, params));
  return out.sort((a, b) => a.tStart - b.tStart);
}
export { sideSign };
