// 深蹲的逐下評語與分數：把每一下的指標轉成「做得好／不錯／再調整」和 0–100 分。純函式。
// 門檻直接用 diagnose.js 的 THRESHOLDS（暫定值，尚未以實驗資料校正），兩邊的結論才會一致。
// 只評看得到的項目：有姿勢才評深度與胸髖同步，有槓片才評槓鈴路徑；拍攝角度偏離側面太多時不評姿勢項目。
import { THRESHOLDS } from './diagnose.js';

/** 各項目的扣分（滿分 100）。minor：稍微超過門檻；major：明顯超過。 */
export const PENALTY = {
  depth: { minor: 15, major: 35 },
  sync: { major: 30 },
  path: { minor: 15, major: 30 },
};
export const GRADE_WORD = { perfect: '做得好', good: '差一點', fix: '再調整' };
export const GRADE_TEXT = GRADE_WORD;
/** 每一下最多拿到的點數（分數 ÷ 5，四捨五入）。 */
export const MAX_POINTS = 20;

const fin = Number.isFinite;

/**
 * 評一下。
 * rep：槓鈴（或替代點）的這一下 { index, xRange(m) }；pose：repPoseMetrics 的這一下（可為 null）；
 * ctx：{ hasBar, view: { level }, thresholds }
 * 回傳 { index, score, points, grade, word, text, cue, items: [{ id, level: 'ok'|'minor'|'major', penalty, text, cue }], judged: [id…] }
 * 沒有任何可評的項目時 score、grade 為 null。
 */
export function scoreRep(rep, pose, ctx = {}) {
  const T = { ...THRESHOLDS, ...(ctx.thresholds || {}) };
  const viewOK = !ctx.view || ctx.view.level !== 'poor';
  const items = [];
  const add = (id, level, text, cue) => items.push({ id, level, penalty: level === 'ok' ? 0 : PENALTY[id][level], text, cue: level === 'ok' ? null : cue });

  if (pose && viewOK && fin(pose.thighAtBottom)) {
    const a = pose.thighAtBottom;
    if (a > T.depthHighDeg) add('depth', 'major', `最低點大腿仍高於水平 ${a.toFixed(0)}°，沒有蹲到平行`, '再蹲低一點');
    else if (a > T.depthNearDeg) add('depth', 'minor', `最低點大腿高於水平 ${a.toFixed(0)}°，接近平行`, '再低一點點');
    else add('depth', 'ok', `蹲到平行或更低（大腿角 ${a.toFixed(0)}°）`);
  }
  if (pose && viewOK && fin(pose.hipLead) && fin(pose.trunkRiseEarly)) {
    const lead = pose.hipLead > T.hipLead, lean = pose.trunkRiseEarly > T.trunkRiseDeg;
    // 和診斷規則相同：髖領先和軀幹多前傾兩個條件都成立才算（只有一個成立時不扣分）
    if (lead && lean) add('sync', 'major', `起身時臀部先抬，軀幹多前傾 ${pose.trunkRiseEarly.toFixed(0)}°`, '胸口和臀部一起上來');
    else add('sync', 'ok', '起身時胸與髖同步');
  }
  if (ctx.hasBar && rep && fin(rep.xRange)) {
    const range = rep.xRange * 100;
    const fwd = pose && viewOK && fin(pose.barVsFootMaxFwd) ? pose.barVsFootMaxFwd * 100 : NaN;
    const over = Math.max(range / T.barRangeCm, fin(fwd) ? fwd / T.barFwdCm : 0);
    const what = fin(fwd) && fwd / T.barFwdCm >= range / T.barRangeCm ? `槓鈴跑到足中前方 ${fwd.toFixed(1)} cm` : `槓鈴前後擺幅 ${range.toFixed(1)} cm`;
    if (over > 1.5) add('path', 'major', what, '槓鈴保持在腳掌正上方');
    else if (over > 1) add('path', 'minor', what, '槓鈴再貼近腳掌正上方一點');
    else add('path', 'ok', `槓鈴路徑接近垂直（擺幅 ${range.toFixed(1)} cm）`);
  }

  const index = rep?.index ?? pose?.index ?? null;
  if (!items.length) return { index, score: null, points: 0, grade: null, word: '', text: '', cue: null, items, judged: [] };
  const score = Math.max(0, 100 - items.reduce((s, i) => s + i.penalty, 0));
  const worst = items.reduce((w, i) => (i.penalty > w.penalty ? i : w), items[0]);
  const grade = items.some(i => i.level === 'major') ? 'fix' : items.some(i => i.level === 'minor') ? 'good' : 'perfect';
  return {
    index, score, points: Math.round(score / (100 / MAX_POINTS)), grade,
    word: GRADE_WORD[grade], text: GRADE_TEXT[grade],
    cue: worst.penalty > 0 ? worst.cue : null,
    items, judged: items.map(i => i.id),
  };
}

/** 整組：平均分數、累計點數、各評語的下數。scores 是 scoreRep 的結果陣列。 */
export function scoreSet(scores) {
  const g = (scores || []).filter(s => s && s.score != null);
  if (!g.length) return null;
  const count = { perfect: 0, good: 0, fix: 0 };
  for (const s of g) count[s.grade]++;
  // 最常被扣分的項目（給整組一句話的提示）
  const hit = {};
  for (const s of g) for (const i of s.items) if (i.penalty > 0) { hit[i.id] = hit[i.id] || { id: i.id, n: 0, penalty: 0, cue: i.cue }; hit[i.id].n++; hit[i.id].penalty += i.penalty; }
  const top = Object.values(hit).sort((a, b) => b.penalty - a.penalty)[0] || null;
  return {
    graded: g.length, total: scores.length,
    avg: g.reduce((s, x) => s + x.score, 0) / g.length,
    points: g.reduce((s, x) => s + x.points, 0), maxPoints: g.length * MAX_POINTS,
    count, top,
    judged: [...new Set(g.flatMap(s => s.judged))],
  };
}

/** 到第 k 下（含）為止的累計點數，給回放疊圖用。 */
export function pointsUpTo(scores, k) {
  let p = 0;
  for (let i = 0; i <= k && i < scores.length; i++) p += scores[i]?.points || 0;
  return p;
}
