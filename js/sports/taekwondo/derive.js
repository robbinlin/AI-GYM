// 跆拳道的推導欄位（規格第 6 節）：每筆事件的分數、之後的比分、分差、領先易手、時鐘、剩餘時間、前中後段、連續得分、本回合第一筆得分、來源。
import { scoreTimeline } from './rules.js';
import { other } from './vocab.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** 回合的前段／中段／後段（clock 三等分）；沒有時鐘 → null。 */
export const phaseOf = (clock, roundSec) => (isNum(clock) && roundSec > 0 ? (clock < roundSec / 3 ? '前段' : clock < (2 * roundSec) / 3 ? '中段' : '後段') : null);
export const sourceOf = (e) => (e.kind === 'score' ? '技術' : e.kind === 'gamjeom' ? '對方減分' : e.kind === 'adjust' ? '修正' : null);

/**
 * 回傳 { tl, rows }。rows 和 match.events 一一對應：
 * { e, x（scoreTimeline 的 entry）, points, scoreAfter, diffAfter, leadChange, clock, timeLeft, phase, run, firstScore, source, ignored }
 * diffAfter：青減紅；有 perspective 時是我方減對方。Run：同一方連續得分（含對方減分造成的加分）的第幾筆。
 */
export function deriveEvents(match) {
  const tl = scoreTimeline(match);
  const rs = match.meta.rules.roundSec;
  const persp = match.meta.perspective;
  const sign = persp === 'hong' ? -1 : 1;
  let run = { side: null, n: 0, round: null };
  const firstSeen = new Set();
  const rows = match.events.map((e, i) => {
    const x = tl.entries[i];
    const scoring = !x.ignored && !!x.to && x.pts > 0;
    const lead = (s) => (s.chung === s.hong ? null : s.chung > s.hong ? 'chung' : 'hong');
    const lb = lead(x.scoreBefore), la = lead(x.scoreAfter);
    let runN = null;
    if (run.round !== e.round) run = { side: null, n: 0, round: e.round };
    if (scoring) { if (run.side === x.to) run.n++; else run = { side: x.to, n: 1, round: e.round }; runN = run.n; }
    const first = scoring && !firstSeen.has(e.round);
    if (first) firstSeen.add(e.round);
    return {
      e, x, points: x.ignored ? 0 : x.pts, scoreAfter: x.scoreAfter, diffAfter: sign * (x.scoreAfter.chung - x.scoreAfter.hong),
      leadChange: !x.ignored && la != null && lb === other(la), clock: x.clock, timeLeft: isNum(x.clock) ? Math.max(0, rs - x.clock) : null,
      phase: phaseOf(x.clock, rs), run: runN, firstScore: first, source: sourceOf(e), ignored: x.ignored,
    };
  });
  return { tl, rows };
}
