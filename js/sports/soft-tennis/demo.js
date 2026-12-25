// 軟式網球的示範比賽（固定亂數種子；畫面上標「模擬資料」）。照規則引擎走：第 1 拍是發球者、第 2 拍是接發者，
// 最後一拍決定得分方，所以示範資料一定通過 timelineIssues。
import { rng } from '../shared/rng.js';
import { createMatch, addRally } from './model.js';
import { matchState } from './rules.js';
import { SERVE_TYPES, DRIVES, VOLLEYS, playersOf, isDoubles } from './vocab.js';

export const DEMO_SEED = 20261226;

export function makeDemoMatch(seed = DEMO_SEED, opts = {}) {
  const R = rng(seed);
  const pickOf = (a) => a[Math.floor(R() * a.length)];
  const between = (a, b) => a + R() * (b - a);
  let m = createMatch({
    discipline: opts.discipline || 'MD', title: '示範比賽（模擬資料）', date: '2026-12-26', event: '校際聯賽', usName: '紅隊', oppName: '綠隊',
    usPlayers: ['志明', '建宏'], oppPlayers: ['俊傑', '家豪'], mode: 'shot', demo: true, scoring: opts.scoring, id: 'st-demo-' + seed.toString(36), now: '2026-12-26T08:00:00.000Z',
  });
  const disc = m.meta.discipline;
  // 每隊一前（前衛）一後（後衛）
  const frontOf = { Us: playersOf('Us', disc)[1] ?? 'A', Opp: playersOf('Opp', disc)[1] ?? '1' };
  let t = 5;
  for (let guard = 0; guard < 600; guard++) {
    const st = matchState(m);
    if (st.matchOver) break;
    const serveTeam = st.serveTeam, rt = serveTeam === 'Us' ? 'Opp' : 'Us';
    const firstIn = R() < 0.72;
    const serveNo = firstIn ? 1 : 2;
    const df = !firstIn && R() < 0.12;
    const shots = [];
    let tt = t + (firstIn ? 0 : 4);
    const n = df ? 1 : R() < 0.08 ? 2 : 3 + Math.floor(R() * R() * 10);
    for (let k = 0; k < n; k++) {
      const team = k % 2 === 0 ? serveTeam : rt;
      let player = k === 0 ? st.server : k === 1 ? st.receiver : null;
      const atNet = k >= 2 && R() < 0.3;
      if (!player) player = isDoubles(disc) ? (atNet ? frontOf[team] : playersOf(team, disc)[0]) : playersOf(team, disc)[0];
      const row = atNet ? 0 : 2;
      const type = k === 0 ? pickOf(SERVE_TYPES.slice(0, 3)) : k === 1 ? '接發球' : atNet ? pickOf([...VOLLEYS, '高壓扣殺']) : R() < 0.8 ? pickOf(DRIVES) : pickOf(['高吊球', '中高球（半高球）', '切球短球']);
      shots.push({ t: Math.round(tt * 100) / 100, player: isDoubles(disc) ? player : null, startZone: row * 3 + 1 + Math.floor(R() * 3), type, hand: type === '反拍抽球' || type === '反拍截擊' ? 'BH' : 'FH' });
      tt += between(0.9, 1.5);
    }
    const lastTeam = (n - 1) % 2 === 0 ? serveTeam : rt;
    const wantUs = R() < 0.53;
    const inBounds = !df && (lastTeam === 'Us') === wantUs;
    const last = shots[n - 1];
    last.endZone = inBounds ? 4 + Math.floor(R() * 6) : (R() < 0.5 ? 'NET' : 'OUT');
    const winner = inBounds ? lastTeam : (lastTeam === 'Us' ? 'Opp' : 'Us');
    const errorReason = inBounds ? null : df ? '雙發失誤' : n === 2 ? '接發球失誤' : VOLLEYS.includes(last.type) ? '截擊失誤' : last.endZone === 'OUT' ? '出界' : '下網';
    m = addRally(m, { tStart: Math.round((t - 0.5) * 100) / 100, tEnd: Math.round((tt + 0.3) * 100) / 100, shots, winner, serveNo,
      endType: inBounds ? '主動得分' : n > 4 && R() < 0.3 ? '受迫失誤' : '非受迫失誤', errorReason,
      keyPlayer: !inBounds && lastTeam === 'Us' && isDoubles(disc) ? last.player : null }, undefined, { now: '2026-12-26T08:00:00.000Z' });
    t = tt + between(8, 14);
  }
  return m;
}
