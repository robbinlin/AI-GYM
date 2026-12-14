// 事件：輸入是 ball.js 的觸球點、落地、過網；輸出回合與每個觸球的類型、隊伍、觸球者。
// 1. 回合切分：只有正面證據才開新回合（拋球＋端線後的發球，或球「死掉」夠久而且球員停下來）；
//    球暫時沒看到（飛出畫面、偵測漏掉）不算回合結束，只有看到落地、外推落地之後球死掉、使用者強制、或影片結束才算。
// 2. 觸球隊伍與第幾觸：整個回合一起用動態規劃（Viterbi）決定。規則：每隊最多 3 觸、換邊一定要過網、攔網不計次；
//    證據是觸球點的位置（依深度不確定度加權）、觸球視線附近兩隊球員的距離、前後兩個觸球之間球有沒有過網。
import { BALL_R, NET_HEIGHT, REACH_MAX, otherTeam } from './court.js';
import { project, imageRay } from './calib.js';

export const EVENT_NAME = { toss: '拋球', serve: '發球', reception: '接發球', dig: '防守', receive: '接球', set: '舉球', attack: '攻擊', block: '攔網' };
export const EVENT_TYPES = Object.keys(EVENT_NAME);

export const EVENT_DEFAULTS = {
  blockX: 1.0,          // 攔網：離網 |x| < 1.0 m（依深度不確定度算機率）
  blockDt: 0.6,         // 攔網：對方攻擊後這麼短的時間內
  tossHSpeed: 3.0,      // 拋球：水平速度小於 3 m/s、往上
  serveX: 8.3,          // 發球：觸球點 |x| 大於這個值（端線附近或後方）
  deadGap: 1.5,         // 回合結束後這麼久內的觸球（撿球、反彈）不算新回合
  quietGap: 1.0,        // 發球前球至少這麼久沒有在飛（被拿在手上或不在畫面）
  longDead: 4.0,        // 外推落地後超過這麼久沒有球、而且球員幾乎停下來 → 回合結束
  slowSpeed: 1.2,       // 「球員停下來」：平均水平速度 < 這個值（m/s）
  backX: 6.5,           // 後場（|x| 大於這個值）：沒看到拋球時的發球證據之一
  serveQuiet: 2.0,      // 沒看到拋球時，發球前球至少這麼久沒在飛（而且球員幾乎停著）
  minSigmaX: 0.15,      // 位置不確定度下限（m）
  playerSigma: 0.8,
  useImageEvidence: true,  // 隊伍證據用影像上的球位置與像素半徑（不依賴深度估計）
  radiusSigma: 0.35,    // 球的像素半徑和預期值的對數比標準差     // 觸球視線到球員的水平距離尺度（m）
};

const LOG0 = -1e9;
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
  const playersAt = ctx.playersAt || null;
  const forced = (opts.rallyEnds || []).map(e => (typeof e === 'number' ? { t: e } : e)).filter(e => Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
  const segBy = new Map((ball.segments || []).map(s => [s.key, s]));
  const sx = (c) => Math.max(P.minSigmaX, c.sigmaP ? c.sigmaP[0] : 0.5);

  // ---- 拋球與發球的證據 ----
  const contacts = ball.contacts.slice().sort((a, b) => a.t - b.t);
  const pBehind = (c) => Phi((Math.abs(c.p[0]) - P.serveX) / sx(c));
  // 球在 t 之前 quietGap 秒內有沒有在飛（任何段覆蓋）
  const quietBefore = (t) => !(ball.segments || []).some(s => s.tEnd > t - P.quietGap && s.tStart < t - 0.05);
  const tossOf = new Map();   // 拋球觸球 key → 發球觸球
  for (let i = 0; i + 1 < contacts.length; i++) {
    const c = contacts[i], n = contacts[i + 1];
    // 拋球的起點可以是鏈的起點，也可以是端線後的運球（球拍地後接住再拋）
    const startOk = c.kind === 'start' || (c.kind === 'touch' && pBehind(c) > 0.5 && c.p[2] < 2.0);
    if (!startOk || n.kind !== 'touch' || n.segIn !== c.segOut || labels[c.key] && labels[c.key] !== 'toss') continue;
    const v = c.vOut, hs = v ? Math.hypot(v[0], v[1]) : 99;
    const same = (c.player != null && c.player === n.player) || Math.hypot(c.p[0] - n.p[0], c.p[1] - n.p[1]) < 1.5;
    const behind = pBehind(c) > 0.5 && pBehind(n) > 0.5 && Math.sign(c.p[0]) === Math.sign(n.p[0]);
    // 發球一定在端線後：拋球後的那個觸球要在端線後（依深度不確定度）
    if ((v && v[2] > 0 && n.t - c.t < 2.5 && pBehind(n) > 0.5 && ((hs < P.tossHSpeed && same) || behind)) || labels[c.key] === 'toss') tossOf.set(c.key, n);
  }
  const serveKeys = new Set([...tossOf.values()].map(n => n.key));
  // 沒看到拋球時：鏈的起點在端線後、高於 1.3 m、之前球至少 quietGap 秒沒在飛、而且不是影片一開始
  const clipStart = ctx.clipStart ?? (contacts.length ? Math.min(...contacts.map(c => c.t)) - 1 : 0);
  for (const c of contacts) {
    if (c.kind === 'start' && !tossOf.has(c.key) && pBehind(c) > 0.8 && c.p[2] > 1.3 && c.t - clipStart > P.quietGap + 0.25 && quietBefore(c.t)) serveKeys.add(c.key);
    // 端線附近（深度不準）但證據夠多：球至少 serveQuiet 秒沒在飛、球員在這段時間幾乎停著、觸球點在後場而且夠高
    else if (c.kind === 'start' && !tossOf.has(c.key) && Phi((Math.abs(c.p[0]) - P.backX) / sx(c)) > 0.5 && c.p[2] > 2.3 &&
      c.t - clipStart > P.serveQuiet + 0.25 && !(ball.segments || []).some(s => s.tEnd > c.t - P.serveQuiet && s.tStart < c.t - 0.05) && playersSlow(c.t - P.serveQuiet, c.t)) serveKeys.add(c.key);
    if (labels[c.key] === 'serve') serveKeys.add(c.key);
  }
  const isServeStart = (c) => serveKeys.has(c.key) || tossOf.has(c.key);

  // ---- 回合切分 ----
  const items = [];
  for (const c of contacts) items.push({ kind: 'contact', t: c.t, c });
  for (const l of ball.landings) items.push({ kind: 'landing', t: l.t, l });
  for (const f of forced) items.push({ kind: 'forced', t: f.t, f });
  items.sort((a, b) => a.t - b.t || (a.kind === 'forced' ? -1 : 0));
  function playersSlow(t0, t1) {
    if (!playersAt || !(t1 - t0 > 1)) return false;
    let sum = 0, n = 0;
    for (let t = t0 + 0.5; t + 0.5 <= t1; t += 0.5) {
      const a = playersAt(t), b = playersAt(t + 0.5);
      for (const p of a) { const q = b.find(x => x.id === p.id); if (q) { sum += Math.hypot(q.x - p.x, q.y - p.y) / 0.5; n++; } }
    }
    return n > 0 && sum / n < P.slowSpeed;
  }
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
    const serve = isServeStart(c);
    if (cur && pending) {
      if (serve || (c.t - pending.t > P.longDead && playersSlow(pending.t, c.t))) closePending();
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

  // 發球前在端線後運球（拍地、接住）：全部觸球都在同一條端線後、最多 2 個觸球、而且之後 4 秒內就有發球 → 不是回合
  for (let i = rallies.length - 2; i >= 0; i--) {
    const r = rallies[i], nx = rallies[i + 1];
    const cs = r.contacts;
    if (!cs.length || cs.length > 2 || r.winnerOverride) continue;
    const side = Math.sign(cs[0].p[0]);
    if (!cs.every(c => Math.sign(c.p[0]) === side && pBehind(c) > 0.5)) continue;
    if (!nx.contacts.length || !isServeStart(nx.contacts[0]) || nx.start - r.end > 4) continue;
    rallies.splice(i, 1);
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
    const seq = cs.slice(i0);
    const servedFirst = seq.length > 0 && isServeStart(seq[0]) && !r.inProgress;
    const path = decodeRally(seq, servedFirst, { P, netH, cam: ctx.cam, playersAt, ball, all, segBy });
    if (out.length && path.length) out[0].team = path[0].team;
    path.forEach((st, k) => out.push({ c: seq[k], team: st.team, n: st.n, type: st.type, reason: st.reason, margin: st.margin }));
    // 使用者修正類型
    for (const e of out) if (labels[e.c.key] && e.type !== labels[e.c.key]) { e.typeAuto = e.type; e.type = labels[e.c.key]; e.reason = '使用者修正'; }
    for (const e of out) events.push(mkEvent(attribute(e.c, e.team, ctx, P), e.type, e.typeAuto ?? e.type, e.team, r, e.reason, e.margin));
    // 得分
    const rEvents = out.filter(e => e.type !== 'toss');
    const lastTouch = rEvents[rEvents.length - 1];
    r.serveTeam = servedFirst && rEvents[0] ? rEvents[0].team : null;
    r.winner = null;
    if (r.winnerOverride) r.winner = r.winnerOverride;
    else if (r.landing) {
      const crossOut = ball.crossings.some(x => x.t > (lastTouch?.c.t ?? -1) && x.t < r.landing.t && x.outsideAntenna);
      if (r.landing.in && !crossOut) r.winner = otherTeam(r.landing.p[0] < 0 ? 'A' : 'B');
      else if (lastTouch && lastTouch.team) r.winner = otherTeam(lastTouch.team);
      if (crossOut) r.endReason = 'out';
    }
    r.touches = { A: rEvents.filter(e => e.team === 'A' && e.type !== 'block').length, B: rEvents.filter(e => e.team === 'B' && e.type !== 'block').length };
    r.eventKeys = out.map(e => e.c.key);
    r.confidence = r.landing ? (r.landing.bounce || r.landing.extrapolated < 0.3 ? 'high' : 'medium') : 'low';
    delete r.contacts; delete r.winnerOverride;
  }
  events.sort((a, b) => a.t - b.t);
  return { rallies, events };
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
  const pAof = (c) => Phi(-c.p[0] / Math.max(P.minSigmaX, c.sigmaP ? c.sigmaP[0] : 0.5));
  const rev = seq.map((c, i) => {
    if (i === 0 || i === N - 1) return 0;
    const a = pAof(seq[i - 1]), b = pAof(seq[i + 1]);
    return near[i] * (a * b + (1 - a) * (1 - b));
  });
  // 初始
  let score = STATES.map((st) => {
    let lp;
    if (servedFirst) lp = st.n === 'S' ? 0 : LOG0;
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
  const s = Math.max(P.minSigmaX, c.sigmaP ? c.sigmaP[0] : 0.5);
  const pA = Math.min(0.97, Math.max(0.03, Phi(-c.p[0] / s)));
  const out = { A: lg(pA), B: lg(1 - pA) };
  const pl = env.playersAt ? env.playersAt(c.t) : [];
  const im = P.useImageEvidence && env.cam ? imageObs(c, env) : null;
  if (pl && pl.length && im) {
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
    if (depth > 0.5) { const lr = Math.log(im.r / (cam.f * BALL_R / depth)); lik *= Math.exp(-(lr * lr) / (2 * P.radiusSigma ** 2)); }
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
  const pa = Phi(-a.p[0] / Math.max(P.minSigmaX, a.sigmaP ? a.sigmaP[0] : 0.5));
  const pb = Phi(-b.p[0] / Math.max(P.minSigmaX, b.sigmaP ? b.sigmaP[0] : 0.5));
  let pc = pa * (1 - pb) + (1 - pa) * pb;
  const sameChain = a.segOut != null && a.segOut === b.segIn;
  if (!sameChain) pc = 0.25 + 0.5 * pc;
  return Math.min(0.97, Math.max(0.03, pc));
}
/** 觸球在網邊（|x| < blockX）而且高於網頂附近的機率。 */
function nearNetProb(c, env) {
  const { P, netH } = env;
  if (c.p[2] < netH - 0.3) return 0.02;
  const s = Math.max(P.minSigmaX, c.sigmaP ? c.sigmaP[0] : 0.5);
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
function attribute(c, team, ctx, P) {
  if (!team || !ctx.playersAt) return c;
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
  const confidence = ['low', 'medium', 'high'][conf];
  return {
    key: c.key, t: c.t, type, typeAuto, name: EVENT_NAME[type], team, player: c.player, playerDist: c.playerDist,
    p: c.p, sigmaP: c.sigmaP ?? null, vIn: c.vIn, vOut: c.vOut, rally: r.index, confidence, reason, segIn: c.segIn, segOut: c.segOut,
    teamMargin: margin ?? null,
  };
}
