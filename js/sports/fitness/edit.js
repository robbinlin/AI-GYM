// 手動改判（規格 2.3）：每一下可以有效↔無效、刪除、在目前時間新增一下；計時類的起點與終點可以拖曳。
// 純計算：applyEdits(自動結果, 修改) → 新的結果（大數字跟著更新，保留自動結果供對照）。
import { isNum, round } from './common.js';

/** 一下的識別鍵：以最高點（或最低點）時間為準，重新分析（例如拖曳 30 秒窗的起點）之後還找得回來。 */
export const repKey = (r) => r.key ?? Math.round((r.tPeak ?? r.tStart) * 20) / 20;
const findRep = (reps, key) => reps.find(r => Math.abs(repKey(r) - key) <= 0.25);

/** 空的修改。 */
export function emptyEdits() { return { reps: {}, added: [], timing: {}, swapSides: false }; }
export function hasEdits(e) {
  return !!e && (Object.keys(e.reps || {}).length > 0 || (e.added || []).length > 0 || Object.keys(e.timing || {}).length > 0 || !!e.swapSides);
}

/**
 * base：analyzeX 的結果（自動）；edits：{ reps: { [key]: { valid?, deleted? } }, added: [{ t, valid }], timing: { tStart?, tStop?, attempt? }, swapSides }。
 * 回傳新的結果：reps 帶 edited／deleted／added；headline 依修改重算；autoHeadline 保留自動的大數字；edited：有沒有改過。
 */
export function applyEdits(base, edits) {
  if (!base) return base;
  const e = edits || emptyEdits();
  const res = structuredClone(base);
  res.autoHeadline = base.headline ? { ...base.headline } : null;
  res.edited = hasEdits(e);
  const test = res.test;
  if (test === 'sls') return applySls(res, e);
  if (test === 'tug') return applyTug(res, e);
  // 計次類
  for (const [k, ch] of Object.entries(e.reps || {})) {
    const r = findRep(res.reps, Number(k));
    if (!r) continue;
    if (ch.deleted) { r.deleted = true; r.edited = true; continue; }
    if (typeof ch.valid === 'boolean' && ch.valid !== r.valid) {
      r.valid = ch.valid; r.edited = true;
      r.reasons = ch.valid ? [] : (r.auto?.reasons?.length ? r.auto.reasons.slice() : ['manual']);
    }
  }
  const tw0 = res.timing?.tStart ?? -Infinity, tw1 = res.timing?.tStop ?? Infinity;
  (e.added || []).forEach((a, ai) => {
    if (!isNum(a.t)) return;
    res.reps.push({ index: 0, tStart: a.t, tPeak: a.t, tEnd: a.t, tCount: a.t, tUp: a.t, valid: a.valid !== false, reasons: a.valid === false ? ['manual'] : [], flags: [], added: true, addedIndex: ai, edited: true, inWindow: a.t >= tw0 - 1e-9 && a.t <= tw1 + 1e-9, values: {}, auto: null });
  });
  res.reps.sort((a, b) => (a.tPeak ?? a.tStart) - (b.tPeak ?? b.tStart));
  let i = 0; for (const r of res.reps) if (!r.deleted) r.index = ++i;
  // 分析被拒絕（沒有大數字）但使用者手動補上了幾下：給一個「手動計數」的大數字（只有嘗試次數、信心低），拒絕的說明照樣留著
  if (!res.headline && (e.added || []).some(a => isNum(a.t)) && ['sts30', 'pushup', 'pullup'].includes(test)) {
    res.headline = { value: 0, unit: '次', label: '嘗試次數（手動計數）', attempts: 0, attemptsOnly: true, manual: true };
    res.conf = 'low';
  }
  if (res.headline) {
    // 手動計數（自動分析被拒絕）：只算使用者自己補上的，被拒絕的分析偵測到的不算進去
    const live = res.reps.filter(r => !r.deleted && r.inWindow !== false && (!res.headline.manual || r.added));
    const attemptsOnly = !!res.headline.attemptsOnly;
    res.headline.value = attemptsOnly ? live.length : live.filter(r => r.valid).length;
    res.headline.attempts = live.length;
  }
  if (res.summary) { const live = res.reps.filter(r => !r.deleted && r.inWindow !== false); res.summary.valid = live.filter(r => r.valid).length; res.summary.attempts = live.length; }
  return res;
}

function applyTug(res, e) {
  const tm = e.timing || {};
  if (!res.timing) return res;
  if (isNum(tm.tStart)) { res.timing.tStart = tm.tStart; res.timing.startAdjusted = true; }
  if (isNum(tm.tStop)) { res.timing.tStop = tm.tStop; res.timing.stopAdjusted = true; }
  const total = res.timing.tStop - res.timing.tStart;
  res.timing.seconds = round(total, 2);
  if (res.headline) res.headline.value = round(total, 1);
  if (res.summary) res.summary.total = round(total, 2);
  if (res.phases?.length) { res.phases[0].t0 = res.timing.tStart; res.phases[res.phases.length - 1].t1 = res.timing.tStop; }
  return res;
}

function applySls(res, e) {
  const atts = res.attempts || [];
  for (const [k, ch] of Object.entries(e.reps || {})) {
    const a = atts.find(x => Math.abs(repKey(x) - Number(k)) <= 0.01) || atts.find(x => Math.abs(repKey(x) - Number(k)) <= 0.25);
    if (!a) continue;
    if (ch.deleted) { a.deleted = true; a.edited = true; }
    if (isNum(ch.tStart)) { a.tStart = ch.tStart; a.startAdjusted = true; a.edited = true; }
    if (isNum(ch.tStop)) { a.tStop = ch.tStop; a.stopAdjusted = true; a.edited = true; }
    if (a.edited) { a.hold = round(a.tStop - a.tStart, 2); a.values.hold = a.hold; }
  }
  if (e.swapSides) for (const a of atts) a.side = a.side === 'L' ? 'R' : 'L';
  let best = null;
  for (const a of atts) { a.best = false; if (!a.deleted && (!best || a.hold > best.hold)) best = a; }
  res.reps = atts;
  if (!best) { res.headline = null; res.timing = null; return res; }
  best.best = true;
  res.timing = { ...(res.timing || {}), tStart: best.tStart, tStop: best.tStop, seconds: best.hold, stopReason: best.stopReason, startAdjusted: !!best.startAdjusted, stopAdjusted: !!best.stopAdjusted };
  if (res.headline) {
    res.headline.value = round(best.hold, 1);
    res.headline.label = `單腳站立（${best.side === 'L' ? '左腳' : '右腳'}）`;
    if (best.stopReason === 'video_end' && !best.stopAdjusted) { res.headline.atLeast = true; res.headline.note = `≥ ${best.hold.toFixed(1)} 秒（影片結束時還沒放下）`; }
    else { delete res.headline.atLeast; delete res.headline.note; }
  }
  if (res.summary) { res.summary.best = best.hold; res.summary.side = best.side; res.summary.stopReason = best.stopReason; }
  return res;
}

/** 在時間 t 新增一下：同一格（± frameSec／2）已經有手動新增的就不重複加。回傳是否加了。 */
export function addRepAt(edits, t, frameSec = 1 / 30) {
  if (!isNum(t)) return false;
  if ((edits.added || []).some(a => Math.abs(a.t - t) < Math.max(1e-6, frameSec / 2))) return false;
  (edits.added ||= []).push({ t, valid: true });
  return true;
}
