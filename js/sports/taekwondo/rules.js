// 跆拳道的規則引擎（規格 docs/taekwondo/SPEC.md 5.3）：純函式。比分、減分次數、回合勝負、比賽勝負不存，每次由事件重算。
// 規則參數只是可選的組合（vocab.js 的 PRESETS），不斷言哪一組是現行正式規則。
import { other, DEFAULT_POINTS, PUNCH } from './vocab.js';

const Z = () => ({ chung: 0, hong: 0 });
const cp = (o) => ({ chung: o.chung, hong: o.hong });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 一筆事件值幾分：{ to, pts, gamjeomOf, issue }。
 *  score：加給 by；points 有值用它，否則正拳 → punch、軀幹 → turning ? trunkTurn : trunk、頭部 → turning ? headTurn : head；部位缺 → 0 並回報。
 *  gamjeom：加給 by 的對手 gamjeom 分，by 的減分次數 +1。adjust：加給 by，delta 分。其他：0。
 */
export function pointsOf(e, rules) {
  const P = rules?.points || DEFAULT_POINTS;
  if (e.kind === 'score') {
    if (isNum(e.points)) return { to: e.by, pts: e.points, gamjeomOf: null, issue: null };
    if (e.technique === PUNCH) return { to: e.by, pts: P.punch, gamjeomOf: null, issue: e.target === 'head' ? 'punchHead' : null };
    if (e.target === 'trunk') return { to: e.by, pts: e.turning ? P.trunkTurn : P.trunk, gamjeomOf: null, issue: null };
    if (e.target === 'head') return { to: e.by, pts: e.turning ? P.headTurn : P.head, gamjeomOf: null, issue: null };
    return { to: e.by, pts: 0, gamjeomOf: null, issue: 'noTarget' };
  }
  if (e.kind === 'gamjeom') return { to: other(e.by), pts: P.gamjeom, gamjeomOf: e.by, issue: null };
  if (e.kind === 'adjust') return { to: e.by, pts: isNum(e.delta) ? e.delta : 0, gamjeomOf: null, issue: null };
  return { to: null, pts: 0, gamjeomOf: null, issue: null };
}

/** 回合時鐘：(t − tStart) − 落在 [tStart, t] 內的暫停總長；缺資料 → null。 */
export function clockOf(round, t) {
  if (!round || !isNum(round.tStart) || !isNum(t)) return null;
  let paused = 0;
  for (const [a, b0] of round.pauses || []) {
    const b = isNum(b0) ? b0 : t;
    const lo = Math.max(a, round.tStart), hi = Math.min(b, t);
    if (hi > lo) paused += hi - lo;
  }
  return Math.max(0, t - round.tStart - paused);
}

/** 平分時逐項比較（規格 5.3 第 7 點）。counted：這一回合計分的事件（含 pointsOf 結果）。回傳 { winner, criteria } 或 { winner: null }。 */
export function tieBreakOf(counted, list) {
  const tally = (f) => { const t = Z(); for (const x of counted) { const v = f(x); if (v) t[v.side] += v.n; } return t; };
  const crit = {
    turningPoints: () => tally(x => (x.e.kind === 'score' && x.e.turning === true ? { side: x.e.by, n: x.p.pts } : null)),
    headCount: () => tally(x => (x.e.kind === 'score' && x.e.technique !== PUNCH && x.e.target === 'head' ? { side: x.e.by, n: 1 } : null)),
    trunkCount: () => tally(x => (x.e.kind === 'score' && x.e.technique !== PUNCH && x.e.target === 'trunk' ? { side: x.e.by, n: 1 } : null)),
    punchCount: () => tally(x => (x.e.kind === 'score' && x.e.technique === PUNCH ? { side: x.e.by, n: 1 } : null)),
    fewerGamjeom: () => { const g = tally(x => (x.e.kind === 'gamjeom' ? { side: x.e.by, n: 1 } : null)); return { chung: -g.chung, hong: -g.hong }; },
  };
  for (const c of list || []) {
    if (!crit[c]) continue;
    const t = crit[c]();
    if (t.chung !== t.hong) return { winner: t.chung > t.hong ? 'chung' : 'hong', criteria: c };
  }
  return { winner: null, criteria: null };
}

/**
 * 依序走過事件。回傳 { entries（和 match.events 一一對應）, rounds（每回合摘要）, result, issues }。
 * entry：{ id, round, clock, pts, to, scoreBefore, scoreAfter, gamjeom, roundsWon, total, roundOverAfter, matchOverAfter, ignored, issue }
 *   scoreBefore／scoreAfter：bo3 是這一回合的分數，cumulative 是累計分數；total 是整場（計分事件）累計。
 * rounds：{ no, golden, score（這一回合得到的分）, gamjeom（這一回合的次數）, winner, method, criteria, needsDecision, over, durationSec, effectiveSec }
 * result：null 或 { winner, method }。
 * 規則：
 *  - 回合「時間到」只看使用者有沒有按回合結束（tEnd）、或後面有沒有更後面回合的事件、或有沒有判定（decision）；不因時鐘超過就自己結束。
 *  - 回合已結束（含 tEnd 之後的事件）、比賽已結束、match.ended 之後的事件：ignored，不計分。
 *  - bo3：每回合從 0-0；|差| ≥ gap → 領先者 PTG；某方減分次數到上限 → 對手 PUN（同一筆兩者都成立時 PUN）。時間到：分高者 PTF；平分依 tieBreak 逐項比較（SUP），都相同等判定。
 *    先贏 ceil(rounds/2) 回合者勝。decision 有值時永遠以它為準。
 *  - cumulative：分數與減分次數累計；整場減分到上限 → 對手 PUN；最後一回合的前一回合結束時、或最後一回合中任何一筆事件之後 |差| ≥ gap → PTG；
 *    最後一回合結束：分高者 PTF；平分有 golden → 黃金回合（從 0 起算；先得 ≥ winPoints 分或對方被判 loseGamjeom 次減分 → GDP），沒分出 → 判定；沒有 golden → 判定。
 */
export function scoreTimeline(match) {
  const rules = match.meta.rules;
  const R = rules.rounds;
  const need = Math.ceil(R / 2);
  const cum = rules.format === 'cumulative';
  const events = match.events || [];
  const roundsMeta = match.rounds || [];
  const roundOf = (no) => roundsMeta.find(r => r.no === no) || null;
  const maxRound = Math.max(0, ...events.map(e => e.round), ...roundsMeta.map(r => r.no));
  const ended = match.ended || null;
  const entries = new Array(events.length);
  const rounds = [];
  const issues = [];
  let result = null;
  let roundsWon = Z();
  let cumScore = Z(), cumGj = Z(), total = Z();
  // 事件依回合分組（保持陣列順序）
  const byRound = new Map();
  events.forEach((e, i) => { if (!byRound.has(e.round)) byRound.set(e.round, []); byRound.get(e.round).push(i); });
  const goldenNo = cum && rules.golden ? R + 1 : null;
  const lastNo = goldenNo && (maxRound >= goldenNo) ? goldenNo : R;
  const afterEnded = (e) => ended && (e.round > ended.round || (e.round === ended.round && isNum(ended.t) && isNum(e.t) && e.t > ended.t));
  const mark = (i, o) => { entries[i] = { id: events[i].id, round: events[i].round, ...o }; };
  // 回合編號超過設定的事件
  for (const [no, idxs] of byRound) if (no < 1 || no > lastNo) for (const i of idxs) {
    const e = events[i];
    mark(i, { clock: clockOf(roundOf(no), e.t), pts: 0, to: null, scoreBefore: cp(cum ? cumScore : Z()), scoreAfter: cp(cum ? cumScore : Z()), gamjeom: Z(), roundsWon: cp(roundsWon), total: cp(total), roundOverAfter: null, matchOverAfter: null, ignored: true, issue: 'roundOutOfRange' });
  }
  for (let no = 1; no <= lastNo; no++) {
    const rm = roundOf(no) || { no, golden: no === goldenNo, tStart: null, tEnd: null, pauses: [], decision: null };
    const golden = no === goldenNo;
    let score = cum && !golden ? cumScore : Z();
    let gj = cum && !golden ? cumGj : Z();
    const own = Z(), ownGj = Z();
    let over = null, overIdx = -1;   // { winner, method, criteria }；立刻結束的那一筆
    const counted = [];
    const idxs = byRound.get(no) || [];
    const later = events.some(e => e.round > no) || roundsMeta.some(r => r.no > no && (isNum(r.tStart) || r.decision));
    for (const i of idxs) {
      const e = events[i];
      const p = pointsOf(e, rules);
      const before = cp(score);
      // 回合結束（tEnd）之後才輸入的事件不計分；比分修正例外（影像重播後的修正通常在回合結束後才輸入）
      const ign = !!result || !!over || afterEnded(e) || (e.kind !== 'adjust' && isNum(rm.tEnd) && isNum(e.t) && e.t > rm.tEnd + 1e-6);
      let roundOverAfter = null, matchOverAfter = null, issue = p.issue;
      if (!ign) {
        if (p.to && p.pts) {
          score[p.to] += p.pts; own[p.to] += p.pts; total[p.to] += p.pts;
          if (score[p.to] < 0) { issue = 'negative'; own[p.to] -= score[p.to]; total[p.to] -= score[p.to]; score[p.to] = 0; }
        }
        if (p.gamjeomOf) { gj[p.gamjeomOf]++; ownGj[p.gamjeomOf]++; }
        const scoring = e.kind === 'score' || e.kind === 'gamjeom' || e.kind === 'adjust';
        if (scoring) counted.push({ e, p });
        // 立刻結束（只在計分的事件之後判斷：備註、倒地、未得分的出腿不改變結果）
        const diff = score.chung - score.hong;
        if (!scoring) { /* 不判斷 */ } else if (golden) {
          const gjOver = ['chung', 'hong'].find(s => gj[s] >= rules.golden.loseGamjeom);
          const ptOver = ['chung', 'hong'].find(s => own[s] >= rules.golden.winPoints);
          if (gjOver) over = { winner: other(gjOver), method: 'GDP', criteria: null };
          else if (ptOver) over = { winner: ptOver, method: 'GDP', criteria: null };
        } else if (!cum) {
          const lim = rules.gamjeomLimit;
          const gjOver = lim != null ? ['chung', 'hong'].find(s => gj[s] >= lim) : null;
          if (gjOver) over = { winner: other(gjOver), method: 'PUN', criteria: null };
          else if (rules.gap != null && Math.abs(diff) >= rules.gap) over = { winner: diff > 0 ? 'chung' : 'hong', method: 'PTG', criteria: null };
        } else {
          const lim = rules.gamjeomLimit;
          const gjOver = lim != null ? ['chung', 'hong'].find(s => gj[s] >= lim) : null;
          if (gjOver) over = { winner: other(gjOver), method: 'PUN', criteria: null };
          else if (rules.gap != null && no === R && Math.abs(diff) >= rules.gap) over = { winner: diff > 0 ? 'chung' : 'hong', method: 'PTG', criteria: null };
        }
        if (over) {
          overIdx = i;
          roundOverAfter = { winner: over.winner, method: over.method };
          if (!cum && !golden) { roundsWon[over.winner]++; if (roundsWon[over.winner] >= need) { result = { winner: over.winner, method: over.method }; matchOverAfter = result; } }
          else { result = { winner: over.winner, method: over.method }; matchOverAfter = result; }
        }
      }
      mark(i, { clock: clockOf(rm, e.t), pts: ign ? 0 : p.to ? p.pts : 0, to: p.to, scoreBefore: before, scoreAfter: cp(score), gamjeom: cp(gj), roundsWon: cp(roundsWon), total: cp(total), roundOverAfter, matchOverAfter, ignored: ign, issue });
      if (issue) issues.push({ index: i, id: e.id, code: issue });
    }
    // 時間到（使用者按了回合結束，或後面有更後面回合的事件／開始，或有判定）。比賽在這一回合之前就有結果時不再判。
    const decidedBefore = !!result && !over;
    const timeUp = !over && !decidedBefore && (isNum(rm.tEnd) || later || !!rm.decision);
    let winner = over?.winner ?? null, method = over?.method ?? null, criteria = null, needsDecision = false;
    if (timeUp) {
      if (golden) needsDecision = true;                       // 黃金回合時間到仍未分出 → 判定
      else if (!cum) {
        if (score.chung !== score.hong) { winner = score.chung > score.hong ? 'chung' : 'hong'; method = 'PTF'; }
        else { const tb = tieBreakOf(counted, rules.tieBreak); if (tb.winner) { winner = tb.winner; method = 'SUP'; criteria = tb.criteria; } else needsDecision = true; }
      } else if (no === R) {
        if (score.chung !== score.hong) { winner = score.chung > score.hong ? 'chung' : 'hong'; method = 'PTF'; }
        else if (!rules.golden) needsDecision = true;           // 平分而且有黃金回合：交給黃金回合
      } else if (no === R - 1 && rules.gap != null && Math.abs(score.chung - score.hong) >= rules.gap) {
        winner = score.chung > score.hong ? 'chung' : 'hong'; method = 'PTG';
      }
    }
    // 累計制的正規回合（最後一回合以外）沒有回合勝負，判定不適用
    const decisionApplies = rm.decision && SIDES_OK(rm.decision.winner) && !decidedBefore && !(cum && !golden && no !== R);
    if (decisionApplies) {
      if (over && over.winner !== rm.decision.winner) {   // 判定改了立刻結束的勝方：回合數、比賽結果、那一筆的標示都跟著改
        const x = entries[overIdx];
        x.roundOverAfter = { winner: rm.decision.winner, method: rm.decision.method || 'SUP' };
        if (!cum && !golden) {
          roundsWon[over.winner]--; roundsWon[rm.decision.winner]++;
          result = roundsWon[rm.decision.winner] >= need ? { winner: rm.decision.winner, method: rm.decision.method || 'SUP' } : null;
        } else result = { winner: rm.decision.winner, method: rm.decision.method || 'SUP' };
        x.matchOverAfter = result;
      }
      winner = rm.decision.winner; method = rm.decision.method || 'SUP'; needsDecision = false;
    }
    const roundDone = !!over || timeUp;
    void decisionApplies;
    if (!decidedBefore && winner && !over) {
      if (!cum && !golden) { roundsWon[winner]++; if (roundsWon[winner] >= need) result = { winner, method }; }
      else if (golden || no === R || method === 'PTG') result = { winner, method };
    }
    const dur = isNum(rm.tStart) && isNum(rm.tEnd) ? rm.tEnd - rm.tStart : null;
    const eff = dur != null ? clockOf(rm, rm.tEnd) : null;
    rounds.push({ no, golden, score: cp(own), gamjeom: cp(ownGj), cumScore: cp(score), winner, method, criteria, needsDecision: needsDecision && !rm.decision, over: roundDone, durationSec: dur, effectiveSec: eff, played: idxs.length > 0 || isNum(rm.tStart) });
    if (cum && !golden) { cumScore = score; cumGj = gj; }
  }
  // 比賽提前結束
  if (ended && !result && SIDES_OK(ended.winner)) result = { winner: ended.winner, method: ended.method || '其他' };
  else if (ended && result) issues.push({ index: -1, id: null, code: 'endedAfterResult' });
  return { entries, rounds, result, issues };
}
const SIDES_OK = (s) => s === 'chung' || s === 'hong';

/** 目前的狀態（比分列用）：下一筆事件會記在哪一回合、這一回合的分數與減分、已贏回合、累計、是否結束。 */
export function matchState(match, roundNo) {
  const tl = scoreTimeline(match);
  const rules = match.meta.rules;
  const cum = rules.format === 'cumulative';
  const r = tl.rounds.find(x => x.no === roundNo) || null;
  const wins = { chung: 0, hong: 0 };
  for (const x of tl.rounds) if (!cum && !x.golden && x.over && x.winner) wins[x.winner]++;
  return { round: r, rounds: tl.rounds, result: tl.result, roundsWon: wins, entries: tl.entries };
}

/** 時間線的問題（不擋輸入）：回合編號超過、時間不在回合內、回合結束後還有事件、需要判定、adjust 讓分數變負、正拳打頭、score 缺部位。 */
export function timelineIssues(match) {
  const tl = scoreTimeline(match);
  const out = [];
  const MSG = { roundOutOfRange: '回合編號超過設定', negative: '比分修正讓分數變成負的（已夾在 0）', punchHead: '正拳只有打中軀幹護具才計分，請確認。', noTarget: '得分沒有填部位（以 0 分計）' };
  for (const x of tl.issues) if (x.index >= 0) out.push({ index: x.index, id: x.id, msg: `${x.id}：${MSG[x.code] || x.code}` });
  (match.events || []).forEach((e, i) => {
    const rm = (match.rounds || []).find(r => r.no === e.round);
    if (rm && isNum(e.t) && isNum(rm.tStart) && e.t < rm.tStart - 1e-6) out.push({ index: i, id: e.id, msg: `${e.id}：時間在回合開始之前` });
    if (tl.entries[i]?.ignored && !tl.issues.some(x => x.index === i && x.code === 'roundOutOfRange') && ['score', 'gamjeom', 'adjust'].includes(e.kind)) out.push({ index: i, id: e.id, msg: `${e.id}：回合或比賽已經結束，這一筆不計分` });
  });
  for (const r of tl.rounds) if (r.needsDecision) out.push({ index: -1, id: null, msg: `第 ${r.no} 回合${r.golden ? '（黃金回合）' : ''}平分，需要判定勝方` });
  return out;
}
