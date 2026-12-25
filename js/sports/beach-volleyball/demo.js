// 沙灘排球的示範比賽（模擬資料，固定種子）。也是隨機比賽性質測試的產生器。純函式。
import { rng } from '../shared/rng.js';
import { createMatch, addRally, setSetInfo, ATTACK_KINDS, ATTACK_DIRS, SERVE_KINDS } from './model.js';
import { currentState, other } from './rules.js';

export const DEMO_SEED = 7;

/**
 * 模擬一場比賽。opts：{ seed, scoring, pSideout: { Us, Opp }（該隊接發球時贏的機率）, details（填結束方式等欄位，預設 true）,
 *   replayRate（重打的比例）, maxRallies }
 */
export function simulateMatch(opts = {}) {
  const rand = rng(opts.seed ?? DEMO_SEED);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let m = createMatch({ now: 0, id: opts.id ?? `demo-${opts.seed ?? DEMO_SEED}`, title: opts.title ?? '示範比賽（模擬資料）', scoring: opts.scoring, usSideAtStart: opts.usSideAtStart ?? 'left', usName: '藍隊', oppName: '紅隊', usPlayers: ['小安', '小白'], oppPlayers: ['阿杰', '阿明'], serveTeam: opts.firstServe ?? 'Us' });
  const pSo = { Us: opts.pSideout?.Us ?? 0.66, Opp: opts.pSideout?.Opp ?? 0.6 };
  const details = opts.details !== false;
  let t = 5;
  const max = opts.maxRallies ?? 400;
  for (let i = 0; i < max; i++) {
    const st = currentState(m);
    if (st.matchOver) break;
    if (opts.setStartServe && st.points.us + st.points.opp === 0 && !m.sets.some(s => s.no === st.set)) m = setSetInfo(m, st.set, { serveTeam: opts.setStartServe(st.set, rand) }, 0);
    const recv = other(st.serveTeam);
    const dur = 4 + rand() * 10;
    if (rand() < (opts.replayRate ?? 0.01)) { m = addRally(m, { set: st.set, kind: 'replay', tStart: t, tEnd: t + dur, note: '重打' }, 0); t += dur + 15; continue; }
    const winner = rand() < pSo[recv] ? recv : st.serveTeam;
    const loser = other(winner);
    const recvPlayers = recv === 'Us' ? ['A', 'B'] : ['1', '2'];
    // 發球的一方偏好發給其中一人
    const receiver = rand() < 0.62 ? recvPlayers[0] : recvPlayers[1];
    const f = { set: st.set, tStart: +t.toFixed(2), tEnd: +(t + dur).toFixed(2), winner };
    if (details) {
      f.receiver = receiver; f.serveKind = pick(SERVE_KINDS);
      const x = rand();
      const winP = winner === 'Us' ? ['A', 'B'] : ['1', '2'], loseP = loser === 'Us' ? ['A', 'B'] : ['1', '2'];
      if (winner === st.serveTeam && x < 0.12) { f.endType = '發球得分'; }
      else if (winner === recv && x < 0.1) { f.endType = '發球失誤'; f.receiver = null; }
      else if (x < 0.62) { f.endType = '攻擊得分'; f.attacker = winner === recv ? receiver : pick(winP); /* 接發的人通常就是進攻的人（甲 → 乙 → 甲） */ f.attackKind = pick(ATTACK_KINDS); f.attackDir = pick(ATTACK_DIRS); }
      else if (x < 0.78) { f.endType = '攻擊失誤'; f.attacker = pick(loseP); f.attackKind = pick(ATTACK_KINDS); }
      else if (x < 0.86) { f.endType = '攔網得分'; f.attacker = pick(loseP); }
      else if (x < 0.96) { f.endType = '對方失誤'; }
      else { f.endType = '犯規'; f.note = '觸網'; }
    }
    m = addRally(m, f, 0);
    t += dur + 12 + rand() * 10;
  }
  return m;
}

export const makeDemoMatch = (seed = DEMO_SEED) => simulateMatch({ seed });
