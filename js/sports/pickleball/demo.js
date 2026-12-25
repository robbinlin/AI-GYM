// 匹克球的示範比賽（固定亂數種子；畫面上標「模擬資料」）。照規則引擎走：每一回合先問引擎誰發球、誰接發，
// 第 1 拍一定是發球者、第 2 拍一定是接發者，最後一拍決定得分方，所以示範資料一定通過 timelineIssues。
import { rng } from '../shared/rng.js';
import { createMatch, addRally } from './model.js';
import { matchState } from './rules.js';
import { SERVE_TYPES, THIRD_TYPES, DINK, SPEEDUP, playersOf, isDoubles } from './vocab.js';

export const DEMO_SEED = 20261225;

export function makeDemoMatch(seed = DEMO_SEED, opts = {}) {
  const R = rng(seed);
  const pickOf = (a) => a[Math.floor(R() * a.length)];
  const between = (a, b) => a + R() * (b - a);
  let m = createMatch({
    discipline: opts.discipline || 'XD', title: '示範比賽（模擬資料）', date: '2026-12-25', event: '社區聯誼賽',
    usName: '藍隊', oppName: '白隊', usPlayers: ['阿明', '小華'], oppPlayers: ['大偉', '佳佳'], mode: 'shot', demo: true,
    scoring: opts.scoring, id: 'pb-demo-' + seed.toString(36), now: '2026-12-25T08:00:00.000Z',
  });
  const disc = m.meta.discipline;
  let t = 6;
  for (let guard = 0; guard < 400; guard++) {
    const st = matchState(m);
    if (st.matchOver) break;
    const serveTeam = st.serveTeam, rt = serveTeam === 'Us' ? 'Opp' : 'Us';
    // 拍數：偶爾發球失誤（1 拍）或回發球失誤（2 拍），多數 4–14 拍
    const u = R();
    const n = u < 0.05 ? 1 : u < 0.09 ? 2 : 3 + Math.floor(R() * R() * 12);
    const shots = [];
    let tt = t;
    for (let k = 0; k < n; k++) {
      const team = k % 2 === 0 ? serveTeam : rt;
      const player = k === 0 ? st.server : k === 1 ? st.receiver : pickOf(playersOf(team, disc));
      // 位置：發球方前 3 拍在底線（第 3 排），接發方第 2 拍在底線、第 4 拍起上網；發球方第 5 拍起上網
      const atNet = team === rt ? k >= 3 : k >= 4;
      const row = atNet ? 0 : k <= 2 ? 2 : 1;
      const col = Math.floor(R() * 3);
      let type, contact = '落地後擊球';
      if (k === 0) type = pickOf(SERVE_TYPES.slice(0, 3));
      else if (k === 1) type = R() < 0.75 ? '回發球（深）' : '回發球（短）';
      else if (k === 2) type = R() < 0.6 ? THIRD_TYPES[0] : R() < 0.8 ? THIRD_TYPES[1] : THIRD_TYPES[2];
      else if (atNet) { const v = R(); type = v < 0.62 ? DINK : v < 0.8 ? SPEEDUP : v < 0.9 ? '截擊' : '卸力回擋（重置）'; if (type === SPEEDUP || type === '截擊') contact = '截擊（不落地）'; }
      else type = R() < 0.5 ? '卸力回擋（重置）' : '抽球';
      // 截擊不從廚房內打（示範資料不製造違規提示）
      const startZone = contact === '截擊（不落地）' && row === 0 ? 4 + col : row * 3 + col + 1;
      shots.push({ t: Math.round(tt * 100) / 100, player: isDoubles(disc) ? player : null, startZone, type, contact, hand: R() < 0.6 ? 'FH' : 'BH' });
      tt += type === DINK ? between(1.1, 1.6) : between(0.7, 1.2);
    }
    // 最後一拍：界內（擊球方得分）或失誤（對方得分）。我方稍微佔優
    const lastTeam = (n - 1) % 2 === 0 ? serveTeam : rt;
    const wantUs = R() < 0.54;
    const inBounds = (lastTeam === 'Us') === wantUs;
    const last = shots[n - 1];
    if (inBounds) last.endZone = 4 + Math.floor(R() * 6);
    else { last.endZone = R() < 0.55 ? 'NET' : 'OUT'; }
    const winner = inBounds ? lastTeam : (lastTeam === 'Us' ? 'Opp' : 'Us');
    const endType = inBounds ? '主動得分' : (n > 4 && R() < 0.35 ? '受迫失誤' : '非受迫失誤');
    const errorReason = inBounds ? null : n === 1 ? '發球失誤' : n === 2 ? '回發球失誤' : last.endZone === 'OUT' ? '出界' : '下網';
    const keyPlayer = !inBounds && lastTeam === 'Us' && isDoubles(disc) ? last.player : null;
    m = addRally(m, { tStart: Math.round((t - 0.6) * 100) / 100, tEnd: Math.round((tt + 0.4) * 100) / 100, shots, winner, endType, errorReason, keyPlayer }, undefined, { now: '2026-12-25T08:00:00.000Z' });
    t = tt + between(9, 16);
  }
  return m;
}
