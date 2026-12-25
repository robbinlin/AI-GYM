// 跆拳道規則引擎的檢查（手寫比賽＋隨機比賽的性質，規格 10.1），給 taekwondo.test.mjs 與 taekwondo-mutation.test.mjs 共用。
// 手寫比賽的預期值是照規格 5.3 手算後寫死的。每個函式收一個 scoreTimeline，回傳不符合的地方（空陣列＝通過）。
import { createMatch } from '../../js/sports/taekwondo/model.js';
import { rng } from '../../js/sports/shared/rng.js';

// 事件的小工具：S（得分）、G（被判減分）、A（比分修正）
const Q = {
  punch: { technique: '正拳', target: 'trunk', turning: false }, trunk: { technique: '旋踢', target: 'trunk', turning: false },
  trunkTurn: { technique: '後踢', target: 'trunk', turning: true }, head: { technique: '旋踢', target: 'head', turning: false }, headTurn: { technique: '後旋踢', target: 'head', turning: true },
};
export const S = (round, by, key, t = null) => ({ kind: 'score', round, by, t, ...Q[key] });
export const G = (round, by, t = null) => ({ kind: 'gamjeom', round, by, t });
export const A = (round, by, delta) => ({ kind: 'adjust', round, by, delta });
const rep = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const ended = (no) => ({ no, tStart: 0, tEnd: 1000, pauses: [], decision: null });

export function handChecks(scoreTimeline) {
  const errs = [];
  const eq = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`${name}：預期 ${JSON.stringify(want)}，得到 ${JSON.stringify(got)}`); };
  const R = (m, no) => { const r = scoreTimeline(m).rounds.find(x => x.no === no); return r ? [r.score.chung, r.score.hong, r.winner, r.method, r.criteria] : null; };
  // bo3：9-7 時間到（青：頭 3＋軀幹轉身 4＋軀幹 2＝9；紅：頭轉身 5＋軀幹 2＝7）
  const m1 = createMatch({ rounds: [ended(1)], events: [S(1, 'chung', 'head'), S(1, 'hong', 'headTurn'), S(1, 'chung', 'trunkTurn'), S(1, 'hong', 'trunk'), S(1, 'chung', 'trunk')] });
  eq('bo3 9-7', R(m1, 1), [9, 7, 'chung', 'PTF', null]);
  // 14-2 分差勝（12 分差）之後同回合的事件被忽略
  const m2 = createMatch({ events: [S(1, 'hong', 'trunk'), ...rep(4, () => S(1, 'chung', 'headTurn')).slice(0, 2), S(1, 'chung', 'trunkTurn'), S(1, 'chung', 'head'), S(1, 'hong', 'head')] });
  // 青：5＋5＋4＝14，紅 2 → 第 4 筆後 14-2 PTG；第 5、6 筆忽略
  const t2 = scoreTimeline(m2);
  eq('bo3 14-2 分差勝', R(m2, 1), [14, 2, 'chung', 'PTG', null]);
  eq('14-2 之後的事件被忽略', t2.entries.map(e => e.ignored), [false, false, false, false, true, true]);
  eq('14-2 那一筆標回合結束', t2.entries[3].roundOverAfter, { winner: 'chung', method: 'PTG' });
  // 一回合紅方 5 次減分 → 青 PUN（同時 5-0，不到分差）
  const m3 = createMatch({ events: rep(5, () => G(1, 'hong')) });
  eq('bo3 減分 5 次', R(m3, 1), [5, 0, 'chung', 'PUN', null]);
  // 減分次數每回合歸零：第 1 回合紅 3 次、第 2 回合紅 2 次 → 第 2 回合不到上限
  const gjr = scoreTimeline(createMatch({ rounds: [ended(1), ended(2)], events: [...rep(3, () => G(1, 'hong')), S(1, 'hong', 'headTurn'), ...rep(2, () => G(2, 'hong')), S(2, 'hong', 'headTurn')] }));
  eq('減分次數每回合歸零', [gjr.rounds[1].winner, gjr.rounds[1].method, gjr.entries[5].gamjeom], ['hong', 'PTF', { chung: 0, hong: 2 }]);
  // 同一筆同時分差與減分上限 → PUN 優先：青先 11-0（頭轉身 5＋5＋拳 1），紅被判第 5 次 → 青 12-0 同時 PTG 與 PUN → PUN
  // 青 4（紅被判 4 次）＋軀幹轉身 4＋頭 3＝11，紅第 5 次減分 → 12-0 而且 5 次 → PUN
  const m3d = createMatch({ events: [...rep(4, () => G(1, 'hong')), S(1, 'chung', 'trunkTurn'), S(1, 'chung', 'head'), G(1, 'hong')] });
  eq('同一筆分差與減分上限 → PUN', R(m3d, 1), [12, 0, 'chung', 'PUN', null]);
  // 平分由 tieBreak 每一項決定
  const tie = (events) => createMatch({ rounds: [ended(1)], events });
  eq('平分：轉身得分', R(tie([S(1, 'chung', 'trunkTurn'), S(1, 'hong', 'trunk'), S(1, 'hong', 'trunk')]), 1), [4, 4, 'chung', 'SUP', 'turningPoints']);
  eq('平分：頭部次數', R(tie([S(1, 'chung', 'head'), S(1, 'chung', 'punch'), S(1, 'hong', 'trunk'), S(1, 'hong', 'trunk')]), 1), [4, 4, 'chung', 'SUP', 'headCount']);
  eq('平分：軀幹次數', R(tie([S(1, 'chung', 'trunk'), S(1, 'chung', 'trunk'), S(1, 'hong', 'punch'), S(1, 'hong', 'punch'), S(1, 'hong', 'trunk')]), 1), [4, 4, 'chung', 'SUP', 'trunkCount']);
  eq('平分：正拳次數', R(tie([S(1, 'chung', 'trunk'), S(1, 'chung', 'punch'), S(1, 'chung', 'punch'), S(1, 'hong', 'trunk'), S(1, 'hong', 'punch'), A(1, 'hong', 1)]), 1), [4, 4, 'chung', 'SUP', 'punchCount']);
  eq('平分：減分較少', R(tie([G(1, 'chung'), G(1, 'chung'), G(1, 'hong'), A(1, 'chung', 1)]), 1), [2, 2, 'hong', 'SUP', 'fewerGamjeom']);
  const allSame = tie([S(1, 'chung', 'trunk'), S(1, 'hong', 'trunk')]);
  const tAll = scoreTimeline(allSame);
  eq('平分：全部相同 → 等判定', [tAll.rounds[0].winner, tAll.rounds[0].needsDecision], [null, true]);
  const dec = createMatch({ rounds: [{ ...ended(1), decision: { winner: 'hong', method: 'SUP' } }], events: [S(1, 'chung', 'trunk'), S(1, 'hong', 'trunk')] });
  eq('判定', R(dec, 1), [2, 2, 'hong', 'SUP', null]);
  // 2-0 結束後第 3 回合的事件被忽略；1-1 進第 3 回合
  const two0 = createMatch({ rounds: [ended(1), ended(2), ended(3)], events: [S(1, 'chung', 'trunk'), S(2, 'chung', 'trunk'), S(3, 'hong', 'head')] });
  const t20 = scoreTimeline(two0);
  eq('2-0 結果', t20.result, { winner: 'chung', method: 'PTF' });
  eq('2-0 後第 3 回合忽略', t20.entries[2].ignored, true);
  const one1 = createMatch({ rounds: [ended(1), ended(2), ended(3)], events: [S(1, 'chung', 'trunk'), S(2, 'hong', 'trunk'), S(3, 'hong', 'head')] });
  const t11 = scoreTimeline(one1);
  eq('1-1 進第 3 回合', [t11.entries[2].ignored, t11.result], [false, { winner: 'hong', method: 'PTF' }]);
  // cumulative：第 2 回合結束時 20 分差
  const cum = (events, rounds = [ended(1), ended(2), ended(3)]) => createMatch({ format: 'cumulative', rounds, events });
  const c1 = cum([...rep(3, () => S(1, 'chung', 'headTurn')), ...rep(2, () => S(2, 'chung', 'headTurn')), S(2, 'chung', 'punch'), S(2, 'chung', 'trunkTurn'), S(3, 'hong', 'head')]);
  // 青：第 1 回合 15，第 2 回合 5+5+1+4＝15 → 30-0（第 2 回合中途 ≥ 20 不結束），第 2 回合結束時 PTG；第 3 回合的事件忽略
  const tc1 = scoreTimeline(c1);
  eq('累計：第 2 回合中途 20 分差不結束', tc1.entries.map(e => e.roundOverAfter), [null, null, null, null, null, null, null, null]);
  eq('累計：第 2 回合結束 PTG', tc1.result, { winner: 'chung', method: 'PTG' });
  eq('累計：之後的事件忽略', tc1.entries[7].ignored, true);
  // 第 3 回合中途 20 分差
  const c2 = cum([...rep(2, () => S(1, 'chung', 'headTurn')), S(2, 'chung', 'headTurn'), S(3, 'chung', 'headTurn'), S(3, 'chung', 'head'), S(3, 'chung', 'trunk'), S(3, 'hong', 'trunk')]);
  const tc2 = scoreTimeline(c2);
  // 青：10＋5＝15（第 2 回合結束 15-0 不到 20），第 3 回合第一筆 +5 → 20-0 PTG；之後的事件忽略
  eq('累計：第 3 回合中途 PTG', [tc2.entries[3].matchOverAfter, tc2.entries[4].ignored, tc2.entries[6].ignored], [{ winner: 'chung', method: 'PTG' }, true, true]);
  // 第 1 回合 20 分差不結束
  const c3 = cum([...rep(5, () => S(1, 'chung', 'headTurn'))], [ended(1)]);
  eq('累計：第 1 回合 25-0 不結束', [scoreTimeline(c3).result, scoreTimeline(c3).entries[4].roundOverAfter], [null, null]);
  // 整場 10 次減分
  const c4 = cum([...rep(4, () => G(1, 'hong')), ...rep(4, () => G(2, 'hong')), G(3, 'hong'), S(3, 'hong', 'trunk'), G(3, 'hong')]);
  eq('累計：整場 10 次減分 PUN', scoreTimeline(c4).result, { winner: 'chung', method: 'PUN' });
  // 平分進黃金回合的三種結束方式
  const base = [S(1, 'chung', 'trunk'), S(2, 'hong', 'trunk')];
  const gr = [ended(1), ended(2), ended(3), { no: 4, golden: true, tStart: 0, tEnd: null, pauses: [], decision: null }];
  const g1 = scoreTimeline(cum([...base, S(4, 'hong', 'trunk'), S(4, 'chung', 'head')], gr));
  eq('黃金回合：先得 2 分', [g1.result, g1.entries[3].ignored], [{ winner: 'hong', method: 'GDP' }, true]);
  const g2 = scoreTimeline(cum([...base, G(4, 'chung'), G(4, 'chung')], gr));
  eq('黃金回合：對方 2 次減分', g2.result, { winner: 'hong', method: 'GDP' });
  const gEnd = [...gr.slice(0, 3), { no: 4, golden: true, tStart: 0, tEnd: 60, pauses: [], decision: null }];
  const g3 = scoreTimeline(cum([...base, S(4, 'chung', 'punch')], gEnd));
  eq('黃金回合：時間到未分出 → 判定', [g3.result, g3.rounds[3].needsDecision, g3.rounds[3].score], [null, true, { chung: 1, hong: 0 }]);
  const g4 = scoreTimeline(cum([...base, S(4, 'chung', 'punch')], [...gEnd.slice(0, 3), { ...gEnd[3], decision: { winner: 'hong', method: 'SUP' } }]));
  eq('黃金回合：判定', g4.result, { winner: 'hong', method: 'SUP' });
  // adjust：加分、減分、減到 0
  const ad = scoreTimeline(createMatch({ events: [S(1, 'chung', 'trunk'), A(1, 'chung', 3), A(1, 'chung', -1), A(1, 'hong', -2)] }));
  eq('adjust', ad.entries.map(e => e.scoreAfter.chung + ':' + e.scoreAfter.hong), ['2:0', '5:0', '4:0', '4:0']);
  eq('adjust 減成負數回報', ad.issues.map(x => x.code), ['negative']);
  // 黃金回合：先得分門檻設高（10 分），只靠對方 2 次減分結束（第 2 次減分那一筆就結束，不是第 3 次）
  const gk = createMatch({ format: 'cumulative', rules: { golden: { sec: 60, winPoints: 10, loseGamjeom: 2 } }, rounds: gr, events: [...base, G(4, 'chung'), G(4, 'chung'), G(4, 'chung')] });
  const tgk = scoreTimeline(gk);
  eq('黃金回合：第 2 次減分就輸', [tgk.entries[3].matchOverAfter, tgk.entries[4].ignored], [{ winner: 'hong', method: 'GDP' }, true]);
  // 平分比較：記成打頭的正拳不算「踢中頭部」（青：正拳（頭）1＋軀幹 2；紅：軀幹 2＋正拳 1）→ 頭部 0-0、軀幹 1-1、正拳 1-1、減分 0-0 → 等判定
  const ph = scoreTimeline(tie([{ ...S(1, 'chung', 'punch'), target: 'head' }, S(1, 'chung', 'trunk'), S(1, 'hong', 'trunk'), S(1, 'hong', 'punch')]));
  eq('正拳打頭不算踢中頭部', [ph.rounds[0].winner, ph.rounds[0].needsDecision], [null, true]);
  // 回合結束後才輸入的比分修正仍然計分（影像重播後的修正）；一般得分不計
  const late = scoreTimeline(createMatch({ rounds: [{ no: 1, tStart: 0, tEnd: 100, pauses: [], decision: null }], events: [S(1, 'chung', 'trunk', 50), { ...A(1, 'hong', 3), t: 120 }, S(1, 'hong', 'head', 130)] }));
  eq('回合結束後的修正計分', [late.rounds[0].score, late.entries[1].ignored, late.entries[2].ignored], [{ chung: 2, hong: 3 }, false, true]);
  // 累計制：最後一回合以外的判定不適用
  const cd = scoreTimeline(createMatch({ format: 'cumulative', rounds: [{ ...ended(1), decision: { winner: 'hong', method: 'PTG' } }], events: [S(1, 'chung', 'trunk')] }));
  eq('累計制第 1 回合的判定不適用', [cd.rounds[0].winner, cd.result], [null, null]);
  // match.ended
  const en = scoreTimeline(createMatch({ events: [S(1, 'hong', 'trunk', 5), S(1, 'chung', 'head', 30)], ended: { round: 1, t: 20, winner: 'chung', method: 'RSC' } }));
  eq('提前結束', [en.result, en.entries[1].ignored], [{ winner: 'chung', method: 'RSC' }, true]);
  return errs;
}

// ---------- 隨機比賽 ----------
const KEYS = ['punch', 'trunk', 'trunkTurn', 'head', 'headTurn'];
export function randomMatch(seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const format = r() < 0.55 ? 'bo3' : 'cumulative';
  const points = { punch: 1 + Math.floor(r() * 2), trunk: 1 + Math.floor(r() * 3), trunkTurn: 2 + Math.floor(r() * 4), head: 2 + Math.floor(r() * 3), headTurn: 3 + Math.floor(r() * 4), gamjeom: 1 };
  const rules = { format, points, gap: r() < 0.85 ? (format === 'bo3' ? 8 + Math.floor(r() * 8) : 14 + Math.floor(r() * 12)) : null,
    gamjeomLimit: r() < 0.85 ? (format === 'bo3' ? 3 + Math.floor(r() * 4) : 6 + Math.floor(r() * 6)) : null,
    golden: format === 'cumulative' && r() < 0.7 ? { sec: 60, winPoints: 2, loseGamjeom: 2 } : null };
  const nRounds = format === 'cumulative' && rules.golden ? 4 : 3;
  const bias = 0.3 + r() * 0.4;
  const events = [], rounds = [];
  let t = 0;
  for (let no = 1; no <= nRounds; no++) {
    const t0 = t; let tt = t0;
    const n = Math.floor(r() * 14);
    for (let k = 0; k < n; k++) {
      tt += 1 + r() * 9;
      const by = r() < bias ? 'chung' : 'hong';
      const u = r();
      let e;
      if (u < 0.6) e = S(no, by, pick(KEYS), tt);
      else if (u < 0.72) e = G(no, by, tt);
      else if (u < 0.78) e = { ...A(no, by, pick([-2, -1, 1, 2])), t: tt };
      else if (u < 0.84) e = { kind: 'score', round: no, by, t: tt, technique: pick(['旋踢', '後踢', '正拳']), target: pick(['trunk', 'head']), turning: r() < 0.3, points: r() < 0.5 ? 1 + Math.floor(r() * 4) : null };
      else e = { kind: pick(['attempt', 'knockdown', 'note']), round: no, by, t: tt, technique: '旋踢', target: 'trunk' };
      events.push(e);
    }
    tt += 2;
    const rd = { no, golden: no === 4, tStart: t0, tEnd: r() < 0.9 ? tt : null, pauses: r() < 0.3 ? [[t0 + 1, t0 + 2]] : [], decision: r() < 0.15 ? { winner: r() < 0.5 ? 'chung' : 'hong', method: 'SUP' } : null };
    rounds.push(rd);
    t = tt + 30;
  }
  return createMatch({ format, rules, rounds, events, trackAttempts: true });
}
/** 鍵排序後的 JSON（比較用）。 */
const stable = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));
const swapSide = (s) => (s === 'chung' ? 'hong' : s === 'hong' ? 'chung' : s);
function swapMatch(m) {
  const c = JSON.parse(JSON.stringify(m));
  c.events.forEach(e => { e.by = swapSide(e.by); });
  c.rounds.forEach(r => { if (r.decision) r.decision.winner = swapSide(r.decision.winner); });
  if (c.ended) c.ended.winner = swapSide(c.ended.winner);
  return c;
}
const swapObj = (o) => (o && typeof o === 'object' ? (Array.isArray(o) ? o.map(swapObj) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k === 'chung' ? 'hong' : k === 'hong' ? 'chung' : k, ['winner', 'to'].includes(k) ? swapSide(v) : swapObj(v)]))) : o);

export function propertyChecks(scoreTimeline, nMatches = 300, seed0 = 1) {
  const errs = [];
  for (let s = 0; s < nMatches; s++) {
    const seed = seed0 + s * 7907;
    const bad = (msg) => { if (errs.length < 20) errs.push(`[seed ${seed}] ${msg}`); };
    const m = randomMatch(seed);
    const rules = m.meta.rules, cum = rules.format === 'cumulative';
    const need = Math.ceil(rules.rounds / 2);
    const tl = scoreTimeline(m);
    const P = rules.points;
    // 1. 每回合的分數＝計分事件的合計（沒有被夾在 0 的時候）
    for (const rd of tl.rounds) {
      const idx = m.events.map((e, i) => [e, i]).filter(([e]) => e.round === rd.no);
      const sum = { chung: 0, hong: 0 }; let clamped = false;
      for (const [e, i] of idx) {
        const x = tl.entries[i];
        if (x.ignored) continue;
        if (x.issue === 'negative') clamped = true;
        if (e.kind === 'score') sum[e.by] += e.points != null ? e.points : e.technique === '正拳' ? P.punch : e.target === 'trunk' ? (e.turning ? P.trunkTurn : P.trunk) : e.target === 'head' ? (e.turning ? P.headTurn : P.head) : 0;
        if (e.kind === 'gamjeom') sum[swapSide(e.by)] += P.gamjeom;
        if (e.kind === 'adjust') sum[e.by] += e.delta;
      }
      if (!clamped && (sum.chung !== rd.score.chung || sum.hong !== rd.score.hong)) bad(`第 ${rd.no} 回合分數 ${JSON.stringify(rd.score)} 和事件合計 ${JSON.stringify(sum)} 不同`);
      if (rd.score.chung < 0 && !cum) bad('分數變負');
    }
    for (const x of tl.entries) if (x.scoreAfter.chung < 0 || x.scoreAfter.hong < 0) bad('分數變負');
    // 2. 立刻結束之後同回合的事件全部忽略；沒有立刻結束時沒有 roundOverAfter
    let wins = { chung: 0, hong: 0 };
    let seenOver = false;
    tl.entries.forEach((x, i) => {
      const e = m.events[i];
      if (x.roundOverAfter) {
        const later = m.events.map((y, j) => [y, j]).filter(([y, j]) => j > i && y.round === e.round);
        if (later.some(([, j]) => !tl.entries[j].ignored)) bad(`${e.id}：回合結束後同回合的事件還在計分`);
        const lim = rules.gamjeomLimit;
        if (!cum && !(e.round === 4) && !m.rounds.find(q => q.no === e.round)?.decision) {
          const gjHit = lim != null && (x.gamjeom.chung >= lim || x.gamjeom.hong >= lim);
          if (gjHit && x.roundOverAfter.method !== 'PUN') bad(`${e.id}：減分到上限應該是 PUN`);
          if (!gjHit && !(rules.gap != null && Math.abs(x.scoreAfter.chung - x.scoreAfter.hong) >= rules.gap)) bad(`${e.id}：沒有分差也沒有減分上限卻結束回合`);
        }
        // 4. 累計制：只有最後一回合中途會因分差結束
        if (cum && x.roundOverAfter.method === 'PTG' && e.round !== rules.rounds) bad(`${e.id}：累計制在第 ${e.round} 回合中途分差結束`);
      } else if (!x.ignored && !cum && e.round <= rules.rounds) {
        const lim = rules.gamjeomLimit;
        if (rules.gap != null && Math.abs(x.scoreAfter.chung - x.scoreAfter.hong) >= rules.gap) bad(`${e.id}：分差 ≥ ${rules.gap} 卻沒有結束回合`);
        if (lim != null && (x.gamjeom.chung >= lim || x.gamjeom.hong >= lim)) bad(`${e.id}：減分到上限卻沒有結束回合`);
      }
      if (x.matchOverAfter) { if (seenOver) bad('比賽結束兩次'); seenOver = true; }
      // 8. 除了 adjust，分數對事件序列單調不減
      if (e.kind !== 'adjust' && !x.ignored && (x.scoreAfter.chung < x.scoreBefore.chung || x.scoreAfter.hong < x.scoreBefore.hong)) bad(`${e.id}：分數變少了`);
    });
    // 3. bo3：贏的回合數不超過 ceil(rounds/2)
    if (!cum) {
      for (const rd of tl.rounds) if (rd.winner && rd.over && !rd.golden) wins[rd.winner]++;
      if (wins.chung > need || wins.hong > need) bad(`贏的回合數超過 ${need}：${JSON.stringify(wins)}`);
      if (tl.result && wins[tl.result.winner] !== need && !m.ended) bad(`比賽結果和回合數不符：${JSON.stringify(wins)}`);
      if (!tl.result && (wins.chung >= need || wins.hong >= need)) bad('有一方贏夠回合卻沒有比賽結果');
    }
    // 11. 有判定的回合，勝方一定等於判定
    for (const rd of tl.rounds) { const rm = m.rounds.find(x => x.no === rd.no); if (rm?.decision && rd.over && rd.winner && !(cum && !rd.golden && rd.no !== rules.rounds) && rd.winner !== rm.decision.winner) bad(`第 ${rd.no} 回合沒有照判定`); }   // 累計制的正規回合（最後一回合以外）判定不適用
    // 5. 青紅對調
    const sw = scoreTimeline(swapMatch(m));
    if (stable(swapObj(JSON.parse(JSON.stringify(tl)))) !== stable(sw)) bad('青紅對調後輸出沒有跟著對調');
    // 6. 前綴
    const k = Math.floor(m.events.length / 2);
    const pre = scoreTimeline({ ...m, events: m.events.slice(0, k) });
    if (JSON.stringify(pre.entries) !== JSON.stringify(tl.entries.slice(0, k))) bad('前綴的時間線和整場的前段不同');
    // 7. 刪掉 attempt／knockdown／note，比分與結果不變
    const keep = m.events.filter(e => ['score', 'gamjeom', 'adjust'].includes(e.kind));
    const t7 = scoreTimeline({ ...m, events: keep });
    if (JSON.stringify(t7.rounds) !== JSON.stringify(tl.rounds) || JSON.stringify(t7.result) !== JSON.stringify(tl.result)) bad('刪掉不計分的事件改變了結果');
    // 9. 分值表、分差、手動分數、修正、黃金回合分數都乘以 2：勝負不變
    const dbl = JSON.parse(JSON.stringify(m));
    for (const key of Object.keys(dbl.meta.rules.points)) dbl.meta.rules.points[key] *= 2;
    if (dbl.meta.rules.gap != null) dbl.meta.rules.gap *= 2;
    if (dbl.meta.rules.golden) dbl.meta.rules.golden.winPoints *= 2;
    dbl.events.forEach(e => { if (e.points != null) e.points *= 2; if (e.kind === 'adjust') e.delta *= 2; });
    const t9 = scoreTimeline(dbl);
    if (JSON.stringify(t9.rounds.map(r => [r.winner, r.method])) !== JSON.stringify(tl.rounds.map(r => [r.winner, r.method])) || JSON.stringify(t9.result) !== JSON.stringify(tl.result)) bad('分值全部乘以 2 後勝負改變');
    // 10. 平分回合：拿掉決定勝負的那一項，改由後面的項目決定或變成等判定
    for (const rd of tl.rounds) if (rd.method === 'SUP' && rd.criteria) {
      const rm = m.rounds.find(x => x.no === rd.no);
      if (rm?.decision) continue;
      const m2 = JSON.parse(JSON.stringify(m));
      const at = rules.tieBreak.indexOf(rd.criteria);
      m2.meta.rules.tieBreak = rules.tieBreak.filter(c => c !== rd.criteria);
      const r2 = scoreTimeline(m2).rounds.find(x => x.no === rd.no);
      if (!(r2.needsDecision || (r2.method === 'SUP' && rules.tieBreak.indexOf(r2.criteria) > at))) bad(`第 ${rd.no} 回合拿掉 ${rd.criteria} 後出現第三種結果`);
      break;   // 只看第一個平分的回合（之後的回合可能因為前面的勝負改變而沒有打到）
    }
  }
  return errs;
}
