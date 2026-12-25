// 示範比賽（模擬資料）：照第 5 節的規則一球一球產生，固定種子結果相同。用途：首頁「先看示範」、單元測試、聲音模擬器的回合來源。
// 這不是真實比賽，介面與匯出都標「模擬資料」。
import { rng } from '../shared/rng.js';
import { isDoubles, other, shotTypeOptions, STROKE_HANDS, DISTS } from './vocab.js';
import { createMatch, addRally } from './model.js';
import { currentState } from './rules.js';
export { rng };

const pick = (rand, a) => a[Math.floor(rand() * a.length) % a.length];

/** 這一拍可以選的技術（攤平）。 */
const typesFor = (no) => shotTypeOptions(no).flatMap(g => g.types).filter(t => t !== '其他' && t !== '其他發球');

/**
 * 產生一場示範比賽。opts：{ seed, discipline（預設 'MS'）, bestOf（預設 5）, points（預設 11）, usBias（我方每球得分機率，預設 0.54）,
 *   maxRallies（安全上限）, letEvery、penalty（是否插入一次重發與判罰）, rallyMode（只記回合） }
 */
export function demoMatch(opts = {}) {
  const seed = opts.seed ?? 7;
  const rand = rng(seed);
  const discipline = opts.discipline || 'MS';
  const dbl = isDoubles(discipline);
  const points = opts.points ?? 11;
  const usBias = opts.usBias ?? 0.54;
  let m = createMatch({
    discipline, points, scoring: { bestOf: opts.bestOf ?? 5 }, id: `tt-demo-${seed}-${discipline}`, now: '2026-01-01T00:00:00.000Z',
    title: '示範比賽（模擬資料）', date: '2026-01-01', usName: '我方', oppName: '對方', demo: true,
    usPlayers: dbl ? [{ name: '甲', hand: 'R' }, { name: '乙', hand: 'L' }] : [{ name: '甲', hand: 'R' }],
    oppPlayers: dbl ? [{ name: '丙', hand: 'R' }, { name: '丁', hand: 'R' }] : [{ name: '丙', hand: 'L' }],
    firstServer: { team: 'Us', player: 'A' }, firstReceiver: dbl ? { team: 'Opp', player: '1' } : null,
    mode: opts.rallyMode ? 'rally' : 'shot', video: { name: '（模擬資料）', duration: null },
  });
  let t = 4.0;
  const maxR = opts.maxRallies ?? 400;
  let k = 0, letDone = !(opts.letEvery ?? true), penDone = !(opts.penalty ?? true);
  while (k < maxR) {
    const st = currentState(m);
    if (st.matchOver) break;
    k++;
    // 偶爾一個重發與一個判罰
    if (!letDone && k === 6) { letDone = true; m = addRally(m, { kind: 'let', tStart: +t.toFixed(2), tEnd: +(t + 1.2).toFixed(2), note: '擦網重發' }); t += 6; continue; }
    if (!penDone && k === 17) { penDone = true; m = addRally(m, { kind: 'penalty', winner: 'Opp', note: '判罰一分' }); t += 3; continue; }
    const winner = rand() < usBias ? 'Us' : 'Opp';
    const serveTeam = st.server.team;
    // 拍數分佈：短（1–2）、發搶與接搶（3–4）、相持（5 以上）都要有
    const u = rand();
    let n = u < 0.12 ? 1 + Math.floor(rand() * 2) : u < 0.55 ? 3 + Math.floor(rand() * 2) : 5 + Math.floor(rand() * 8);
    // 最後一拍是界內得分（擊球方得分）或失誤（擊球方失分）：擊球隊＝第 n 拍奇數是發球方
    const hitterTeamOf = (no) => (no % 2 === 1 ? serveTeam : other(serveTeam));
    let inPlay = rand() < 0.45;
    if (n === 1) inPlay = rand() < 0.5;   // 發球直接得分或發球失誤
    const lastTeam = hitterTeamOf(n);
    if ((inPlay && lastTeam !== winner) || (!inPlay && lastTeam === winner)) {
      // 調一拍讓最後一拍的擊球隊合乎結果
      n = n + 1 <= 13 ? n + 1 : n - 1;
    }
    const shots = [];
    const tStart = t;
    for (let no = 1; no <= n; no++) {
      const last = no === n;
      const lastIn = last && hitterTeamOf(no) === winner;
      let endZone;
      if (no === 1 && dbl) endZone = pick(rand, [3, 6, 9]);            // 雙打發球落在對角（接發者的右半區）
      else if (no === 1) endZone = pick(rand, [1, 2, 3, 1, 2, 3, 4, 6, 7, 9]);
      else endZone = 1 + Math.floor(rand() * 9);
      if (last && !lastIn) endZone = rand() < 0.5 ? 'OUT' : 'NET';
      const type = pick(rand, typesFor(no));
      shots.push({
        t: +(tStart + (no - 1) * (0.62 + rand() * 0.3)).toFixed(2),
        hand: no === 1 ? 'FH' : pick(rand, STROKE_HANDS), type, endZone,
        dist: no <= 2 ? '近台' : pick(rand, DISTS),
      });
    }
    const lastShot = shots[shots.length - 1];
    const tEnd = +(lastShot.t + 0.5).toFixed(2);
    const errLast = lastShot.endZone === 'OUT' || lastShot.endZone === 'NET';
    const endType = errLast ? (rand() < 0.4 ? '受迫失誤' : '非受迫失誤') : '主動得分';
    const errorReason = errLast ? (n === 1 ? '發球失誤' : n === 2 ? '接發球失誤' : lastShot.endZone === 'OUT' ? '出界' : '下網') : null;
    const rally = { tStart: +tStart.toFixed(2), tEnd, winner, endType, errorReason };
    if (opts.rallyMode) Object.assign(rally, { totalShots: n });
    else rally.shots = shots;
    m = addRally(m, rally, '2026-01-01T00:00:00.000Z');
    t = tEnd + 6 + rand() * 8;
  }
  return m;
}
