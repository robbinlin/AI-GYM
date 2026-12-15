// 排球介面：數值與狀態的顯示規則（純函式，有單元測試）。
// 核心的數字可能是 null（量不到）或偶爾不合理（負的高度）；介面一律顯示「—」、整列變灰、不列入平均。

/** 有限數字原樣回傳，其他（null、undefined、NaN、字串）回傳 null。 */
export const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 高度、淨空、距離這類不可能是負的量：負數也當成量不到。 */
export const nonNeg = (v) => { const x = finite(v); return x != null && x >= 0 ? x : null; };

/**
 * 一串量測的摘要：平均只算信心不低而且有值的。
 * 回傳 { mean, used, low, missing }：low＝信心低（有值）、missing＝沒有值或不合理。
 */
export function summarize(list, key, { nonNegative = false } = {}) {
  let sum = 0, used = 0, low = 0, missing = 0;
  for (const x of list || []) {
    const v = nonNegative ? nonNeg(x[key]) : finite(x[key]);
    if (v == null) { missing++; continue; }
    if (x.confidence === 'low') { low++; continue; }
    sum += v; used++;
  }
  return { mean: used ? sum / used : null, used, low, missing };
}

/** 觸球（事件）才算：球回到畫面（entry）不是觸球。 */
export const isTouch = (e) => !!e && e.kind !== 'entry' && e.type !== 'entry';
export const touches = (res) => (res?.events || []).filter(isTouch);

/** 回合的結果：clip_end＝片段結束時回合還在進行，沒有得分方。 */
export function rallyOutcome(r) {
  const open = r.endReason === 'clip_end';
  return { open, startedBefore: !!r.inProgress, winner: open ? null : (r.winner === 'A' || r.winner === 'B' ? r.winner : null) };
}

/**
 * 得分方是怎麼判的（白話）。回傳 { estimated, text }；沒有得分方時回傳 null。
 * estimated = true：從落點或最後觸球推的，最後一擊沒追到時可能不對（片段裡最後一個回合只能這樣判）。
 */
export function winnerBasis(r) {
  if (!r || !(r.winner === 'A' || r.winner === 'B') || r.endReason === 'clip_end') return null;
  switch (r.winnerSource) {
    case 'manual': return { estimated: false, text: '手動指定' };
    case 'next_serve': return { estimated: false, text: `下一球由 ${r.winner} 隊發球，所以這一球是 ${r.winner} 隊得分${r.winnerConflict ? '（和從落點推的結果不同，以發球方為準）' : ''}` };
    case 'landing': return { estimated: true, text: '依球的落點推估；片段裡沒有下一球的發球可以對照，最後一擊沒追到時可能不對' };
    case 'last_touch': return { estimated: true, text: '依最後觸球的一隊推估；片段裡沒有下一球的發球可以對照，可能不對' };
    default: return { estimated: true, text: '推估' };
  }
}

/** 比分：只算有得分方、而且不是片段結束時還在進行的回合。 */
export function scoreOf(rallies) {
  const s = { A: 0, B: 0 };
  for (const r of rallies || []) { const w = rallyOutcome(r).winner; if (w) s[w]++; }
  return s;
}

const fmt1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '?');

/** 沒有顯示的追蹤：為什麼沒顯示（每一個都要有原因）。 */
export function trackReason(t) {
  const why = [];
  if (t.hidden) why.push('你把它隱藏了');
  if (t.offCourt) why.push('判為場外人員（大部分時間不在球場裡）');
  if (t.short) why.push(`出現時間太短（${fmt1((t.end ?? 0) - (t.start ?? 0))} 秒），多半是誤偵測或一閃而過的人`);
  if (t.extra) why.push('這一隊已經有 6 人，這個追蹤在場時間較短');
  if (!why.length) why.push('自動判斷不顯示');
  const holes = (t.holes || []).length;
  if (holes) why.push(`有 ${holes} 段和其他球員重疊而被剪掉，那幾段不會畫出來`);
  return why.join('；');
}
