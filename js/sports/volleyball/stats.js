// 統計：球員（移動距離、速度、熱區、觸球）、球（發球／攻擊球速、舉球最高點、過網高度）、回合。
// 速度與高度都附信心等級；low 的不進平均。
import { mean } from '../../core/signal.js';
import { trajectory } from './physics.js';
import { trackAt } from './tracker.js';
import { HALF_LEN, HALF_WID } from './court.js';

export const HEAT_CELL = 0.5;

/** 由追蹤算球員統計。tracks 用 tracker 的輸出（只算 visible）。 */
export function playerStats(tracks, events = []) {
  const out = [];
  for (const tr of tracks) {
    if (!tr.visible) continue;
    let dist = 0, vmax = 0, time = 0;
    const nx = Math.round(2 * (HALF_LEN + 2) / HEAT_CELL), ny = Math.round(2 * (HALF_WID + 2) / HEAT_CELL);
    const heat = new Float32Array(nx * ny);
    for (let i = 0; i < tr.n; i++) {
      const dt = i < tr.n - 1 ? tr.t[i + 1] - tr.t[i] : 0;
      if (i < tr.n - 1 && dt <= (tr.maxGap ?? 1.5)) {
        dist += Math.hypot(tr.x[i + 1] - tr.x[i], tr.y[i + 1] - tr.y[i]);
        time += dt;
      }
      // 最高速度用 RTS 平滑後的速度（不直接差分位置，避免單格雜訊放大）
      const v = Math.hypot(tr.vx[i], tr.vy[i]);
      if (Number.isFinite(v)) vmax = Math.max(vmax, v);
      const cx = Math.floor((tr.x[i] + HALF_LEN + 2) / HEAT_CELL), cy = Math.floor((tr.y[i] + HALF_WID + 2) / HEAT_CELL);
      if (cx >= 0 && cx < nx && cy >= 0 && cy < ny) heat[cy * nx + cx] += dt || 0;
    }
    const mine = events.filter(e => e.player === tr.id);
    const counts = {};
    for (const e of mine) counts[e.type] = (counts[e.type] || 0) + 1;
    const heights = mine.filter(e => e.confidence !== 'low' && e.height != null).map(e => e.height);
    out.push({
      id: tr.id, name: tr.name, team: tr.team, distance: dist, time, avgSpeed: time > 0 ? dist / time : 0, maxSpeed: vmax,
      heat: { cell: HEAT_CELL, nx, ny, x0: -HALF_LEN - 2, y0: -HALF_WID - 2, values: heat },
      contacts: counts, contactHeights: heights, contactHeightMean: heights.length ? mean(heights) : null,
    });
  }
  return out;
}

/** 由事件與球段算球的統計。speedAfter：觸球後 dt 秒內的初速（依擬合模型）。 */
export function ballStats(ball, events, netH) {
  const segBy = new Map(ball.segments.map(s => [s.key, s]));
  const speedAfter = (e, dt = 0.03) => {
    const s = segBy.get(e.segOut);
    if (!s) return null;
    const t = Math.min(s.tEnd, e.t + dt);
    const { V } = trajectory(s.p, s.v, s.tref, [t], s.k);
    return { v: Math.hypot(...V[0]), confidence: s.confidence };
  };
  const serves = [], attacks = [], setApex = [], netCross = [];
  for (const e of events) {
    if (e.type === 'serve' || e.type === 'attack') {
      const sp = speedAfter(e);
      // 觸球後沒有飛行段（段尾觸球：之後球沒再被偵測到）：列出來但沒有數值，介面顯示「量不到」
      (e.type === 'serve' ? serves : attacks).push(sp
        ? { key: e.key, t: e.t, team: e.team, player: e.player, speed: sp.v, kmh: sp.v * 3.6, confidence: sp.confidence }
        : { key: e.key, t: e.t, team: e.team, player: e.player, speed: null, kmh: null, confidence: 'low' });
    }
    if (e.type === 'set') {
      const s = segBy.get(e.segOut);
      if (s) {
        const n = 40, ts = Array.from({ length: n + 1 }, (_, i) => s.tStart + (s.tEnd - s.tStart) * i / n);
        const { P } = trajectory(s.p, s.v, s.tref, ts, s.k);
        const zmax = Math.max(...P.map(p => p[2]));
        setApex.push({ key: e.key, t: e.t, team: e.team, player: e.player, apex: zmax, confidence: s.confidence });
      } else setApex.push({ key: e.key, t: e.t, team: e.team, player: e.player, apex: null, confidence: 'low' });
    }
  }
  for (const c of ball.crossings) {
    const s = segBy.get(c.segKey);
    netCross.push({ ...c, height: c.z, confidence: c.implausible ? 'low' : (s ? s.confidence : 'low') });
  }
  const avg = (list, key) => { const ok = list.filter(x => x.confidence !== 'low' && Number.isFinite(x[key])); return ok.length ? mean(ok.map(x => x[key])) : null; };
  return {
    serves, attacks, setApex, netCrossings: netCross,
    serveSpeedMean: avg(serves, 'speed'), attackSpeedMean: avg(attacks, 'speed'), setApexMean: avg(setApex, 'apex'), netClearanceMean: avg(netCross, 'clearance'),
    netHeight: netH,
  };
}

/** 回合統計：長度、每隊觸球數、接發球瞬間的接發隊站位。 */
export function rallyStats(rallies, events, tracks) {
  return rallies.map(r => {
    const ev = events.filter(e => e.rally === r.index);
    const rec = ev.find(e => e.type === 'reception');
    const serve = ev.find(e => e.type === 'serve');
    let formation = null;
    if (serve) {
      const recvTeam = serve.team === 'A' ? 'B' : 'A';
      formation = { team: recvTeam, t: serve.t, players: tracks.filter(t => t.visible && t.team === recvTeam).map(t => { const p = trackAt(t, serve.t, 0.3); return p ? { id: t.id, x: p[0], y: p[1] } : null; }).filter(Boolean) };
    }
    return { index: r.index, start: r.start, end: r.end, duration: r.end - r.start, winner: r.winner, winnerSource: r.winnerSource ?? null, winnerConflict: !!r.winnerConflict, endReason: r.endReason, serveTeam: r.serveTeam, touches: r.touches, receptionKey: rec ? rec.key : null, formation, confidence: r.confidence };
  });
}
