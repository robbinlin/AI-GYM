// 事件：用排球規則的結構做狀態機。輸入是 ball.js 的觸球點、落地、過網；輸出回合與每個觸球的類型。
import { NET_HEIGHT, otherTeam } from './court.js';

export const EVENT_NAME = { toss: '拋球', serve: '發球', reception: '接發球', dig: '防守', receive: '接球', set: '舉球', attack: '攻擊', block: '攔網' };
export const EVENT_TYPES = Object.keys(EVENT_NAME);

export const EVENT_DEFAULTS = {
  newRallyGap: 3.0,     // 兩個觸球相隔超過這個秒數，視為不同回合
  blockX: 0.8,          // 攔網：離網 |x| < 0.8 m
  blockDt: 0.6,         // 攔網：對方攻擊後這麼短的時間內
  tossHSpeed: 3.0,      // 拋球：水平速度小於 3 m/s、往上
  serveX: 8.3,          // 發球：鏈的起點 |x| 大於這個值（端線附近或後方）
  deadGap: 1.5,         // 外推的落地之後這麼久內又有觸球（且不像發球），落地不算
};

/**
 * ball：solveBall 的結果。ctx：{ netHeight, playersAt(t)（可選，用來改觸球者） }。
 * opts：{ labels: { [key]: type }（改事件類型）, rallyEnds: [t | { t, winner }]（在 t 之後強制結束回合，可指定得分方）}。
 * 回傳 { rallies, events }。
 */
export function buildEvents(ball, opts = {}, ctx = {}, params = {}) {
  const P = { ...EVENT_DEFAULTS, ...params };
  const netH = ctx.netHeight ?? NET_HEIGHT.men;
  const labels = opts.labels || {};
  const forced = (opts.rallyEnds || []).map(e => (typeof e === 'number' ? { t: e } : e)).sort((a, b) => a.t - b.t);

  // 時間軸：觸球（start／touch）與落地
  const items = [];
  for (const c of ball.contacts) items.push({ kind: 'contact', t: c.t, c });
  for (const l of ball.landings) items.push({ kind: 'landing', t: l.t, l });
  for (const f of forced) items.push({ kind: 'forced', t: f.t, f });
  items.sort((a, b) => a.t - b.t || (a.kind === 'forced' ? -1 : 0));

  const rallies = [];
  // 發球的樣子：鏈的第一個觸球在端線附近或後方、離地 1.3 m 以上（拋球或發球擊球點）
  const isServeStart = (c) => c.kind === 'start' && Math.abs(c.p[0]) > P.serveX && c.p[2] > 1.3;
  let cur = null, lastContactT = -Infinity, lastEndT = -Infinity, pending = null;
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
      // 看到的反彈直接結束回合；外推的落點先記著，等下一個觸球再決定
      if (it.l.bounce) close(it.t, it.l.in ? 'in' : 'out', it.l);
      else pending = it;
      continue;
    }
    const c = it.c;
    if (cur && pending) {
      // 外推落地之後很快又有觸球、且不像新的發球 → 多半是漏掉了中間的觸球（鏈斷了），落點不算
      if (isServeStart(c) || c.t - pending.t > P.deadGap) closePending();
      else pending = null;
    }
    if (cur && (c.t - lastContactT > P.newRallyGap || (isServeStart(c) && c.t - lastContactT > 1.0))) close(lastContactT, 'lost', null);
    if (!cur) {
      if (!isServeStart(c) && c.t - Math.max(lastEndT, lastContactT) < P.deadGap) continue;   // 落地後的反彈、撿球
      cur = { index: rallies.length, contacts: [], start: c.t };
    }
    cur.contacts.push(c);
    lastContactT = c.t;
  }
  if (cur) { if (pending) closePending(); else close(lastContactT, 'lost', null); }

  // 觸球者和判定的隊伍不同時，改找該隊最近的球員（水平 1.5 m 內）
  const attribute = (c, team) => {
    if (!c.player || c.playerTeam === team || !ctx.playersAt) return c;
    let best = null;
    for (const p of ctx.playersAt(c.t)) {
      if (p.team !== team) continue;
      const d = Math.hypot(p.x - c.p[0], p.y - c.p[1]);
      if (d <= 1.5 && (!best || d < best.d)) best = { p, d };
    }
    return { ...c, player: best ? best.p.id : null, playerTeam: best ? team : null, playerDist: best ? best.d : null };
  };
  // 每個回合跑一次狀態機
  const events = [];
  for (const r of rallies) {
    const cs = r.contacts;
    // 觸球方：離網遠的看球在哪一側。網邊的（離網 1 m 內；高於網頂時放寬到 2.5 m，因為遠處的深度誤差可達 1–2 m）
    // 依規則結構：上一球是對方的攻擊或發球 → 這一球是本方（攔網或防守）；上一球是攔網 → 看球在哪一側；
    // 其他 → 同一隊（例如舉球後的攻擊）
    const sideOf = (c) => (c.p[0] < 0 ? 'A' : 'B');
    const teamOfC = (c, prevTeam, prevType) => {
      const band = c.p[2] > netH ? 2.5 : 1.0;
      if (Math.abs(c.p[0]) > band || !prevTeam || prevType === 'block') return sideOf(c);
      return prevType === 'attack' || prevType === 'serve' ? otherTeam(prevTeam) : prevTeam;
    };
    let i0 = 0;
    // 拋球：回合第一段近乎鉛直往上，且下一個觸球是同一人（或水平 1.5 m 內）
    const first = cs[0];
    if (first && cs.length > 1 && !labels[first.key]) {
      const v = first.vOut, nx = cs[1];
      const hs = v ? Math.hypot(v[0], v[1]) : 99;
      const same = (first.player && first.player === nx.player) || Math.hypot(first.p[0] - nx.p[0], first.p[1] - nx.p[1]) < 1.5;
      // 遠端的發球深度誤差大，水平速度不準：兩個觸球都在同一側端線附近或後方，也算拋球
      const behind = Math.abs(first.p[0]) > P.serveX && Math.abs(nx.p[0]) > P.serveX && Math.sign(first.p[0]) === Math.sign(nx.p[0]);
      if (v && v[2] > 0 && nx.t - first.t < 2.5 && ((hs < P.tossHSpeed && same) || behind)) {
        events.push(mkEvent(first, 'toss', 'toss', sideOf(first), r, '回合第一段近乎鉛直往上，落回同一人手上：拋球'));
        i0 = 1;
      }
    }
    if (first && labels[first.key] === 'toss') { i0 = 1; events.push(mkEvent(first, 'toss', 'toss', sideOf(first), r, '使用者修正')); }
    let lastTeam = null, touches = 0, lastType = null, lastAttackT = -Infinity;
    const rEvents = [];
    for (let i = i0; i < cs.length; i++) {
      const c = cs[i], team = teamOfC(c, i > i0 ? lastTeam : null, lastType);
      let type, reason;
      if (i === i0) { type = 'serve'; reason = '回合第一次觸球'; touches = 0; }
      else if (team !== lastTeam) {
        const nearNet = Math.abs(c.p[0]) < P.blockX && c.p[2] > netH;
        if (lastType === 'attack' && nearNet && c.t - lastAttackT < P.blockDt) { type = 'block'; reason = `對方攻擊後 ${(c.t - lastAttackT).toFixed(2)} 秒，在網邊高於網頂的觸球`; touches = 0; }
        else {
          touches = 1;
          type = lastType === 'serve' ? 'reception' : lastType === 'attack' ? 'dig' : 'receive';
          reason = `球過網後 ${team} 隊第 1 次觸球，對方上一球是${EVENT_NAME[lastType] || '未知'}`;
        }
      } else if (lastType === 'block') {
        // 自己攔網後再觸球：算第 1 次（攔網不計次數）；對方上一球是攻擊
        touches = 1; type = 'dig'; reason = `${team} 隊攔網後第 1 次觸球（攔網不計入三次）`;
      } else if (touches >= 3) {
        // 同一隊第 4 次：中間多半漏了一個觸球（最常見的是對方攔網把球彈回來），重新算第 1 次
        touches = 1;
        const prevNet = lastType === 'attack' && Math.abs(cs[i - 1].p[0]) < 2.5 && cs[i - 1].p[2] > netH;
        type = prevNet ? 'receive' : 'dig';
        reason = prevNet ? `${team} 隊網前攻擊後又是本隊觸球：推定被攔網彈回，算第 1 次` : `${team} 隊第 4 次觸球：推定中間漏了觸球，算第 1 次`;
      } else {
        touches++;
        type = touches === 2 ? 'set' : 'attack';
        reason = touches === 2 ? `${team} 隊第 2 次觸球` : `${team} 隊第 3 次觸球`;
      }
      const auto = type;
      if (labels[c.key]) { type = labels[c.key]; reason = '使用者修正'; if (type === 'block') touches = 0; }
      rEvents.push({ c, type, typeAuto: auto, team, reason });
      if (type === 'attack' || type === 'serve') lastAttackT = c.t;
      lastTeam = team; lastType = type;
    }
    // 第 1 或第 2 次觸球後球直接過網（下一個觸球是對方、且不是攔網） → 改標為攻擊（二次球／處理球）
    for (let k = 0; k < rEvents.length - 1; k++) {
      const e = rEvents[k], n = rEvents[k + 1];
      if (['reception', 'dig', 'receive', 'set'].includes(e.type) && n.team !== e.team && !labels[e.c.key]) {
        e.type = 'attack'; e.reason += '；之後球直接過網，改標為攻擊（二次球／處理球）';
      }
    }
    // 最後一個觸球：之後過網才落地的，同樣改標
    const lastE = rEvents[rEvents.length - 1];
    if (lastE && ['reception', 'dig', 'receive', 'set'].includes(lastE.type) && !labels[lastE.c.key] && r.landing && Math.sign(r.landing.p[0]) !== Math.sign(lastE.c.p[0]) && Math.abs(lastE.c.p[0]) > 0.5) {
      lastE.type = 'attack'; lastE.reason += '；之後球直接過網落地，改標為攻擊';
    }
    for (const e of rEvents) events.push(mkEvent(attribute(e.c, e.team), e.type, e.typeAuto, e.team, r, e.reason));
    // 得分
    const lastTouch = [...rEvents].reverse()[0];
    r.serveTeam = rEvents[0]?.team ?? null;
    r.winner = null;
    if (r.winnerOverride) r.winner = r.winnerOverride;
    else if (r.landing) {
      const crossOut = ball.crossings.some(x => x.t > (lastTouch?.c.t ?? -1) && x.t < r.landing.t && x.outsideAntenna);
      if (r.landing.in && !crossOut) r.winner = otherTeam(r.landing.p[0] < 0 ? 'A' : 'B');
      else if (lastTouch) r.winner = otherTeam(lastTouch.team);
      if (crossOut) r.endReason = 'out';
    }
    r.touches = { A: rEvents.filter(e => e.team === 'A' && e.type !== 'block').length, B: rEvents.filter(e => e.team === 'B' && e.type !== 'block').length };
    r.eventKeys = [...(i0 ? [cs[0].key] : []), ...rEvents.map(e => e.c.key)];
    r.confidence = r.landing ? (r.landing.bounce || r.landing.extrapolated < 0.3 ? 'high' : 'medium') : 'low';
    delete r.contacts; delete r.winnerOverride;
  }
  return { rallies, events };
}

function mkEvent(c, type, typeAuto, team, r, reason) {
  const ci = c.confIn ?? null, co = c.confOut ?? null;
  const rank = { high: 2, medium: 1, low: 0 };
  const known = [ci, co].filter(Boolean).map(x => rank[x]);
  let conf = known.length ? Math.min(...known) : 0;
  if (!c.player) conf = Math.min(conf, 1);
  const confidence = ['low', 'medium', 'high'][conf];
  return {
    key: c.key, t: c.t, type, typeAuto, name: EVENT_NAME[type], team, player: c.player, playerDist: c.playerDist,
    p: c.p, vIn: c.vIn, vOut: c.vOut, rally: r.index, confidence, reason, segIn: c.segIn, segOut: c.segOut,
  };
}
