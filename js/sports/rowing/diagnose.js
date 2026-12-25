// 划船機的觀察規則（暫定）：把每一槳的數字轉成「主要觀察、次要觀察、做得好的地方、警告」。純函式。
// 規格：docs/rowing/SPEC.md 5.7。門檻依一般技術教學設定，尚未以教練評分或實驗資料校正，集中放在 THRESHOLDS。
// 資料形狀照 js/core/diagnose.js：{ main, notes, good, warnings }，每項 { id, title, severity, reps, data, why, fix, drills }。

export const THRESHOLDS = {
  shinOverDeg: 10,        // 入水小腿角 > +10° → 往前擠過頭
  shinShortDeg: -15,      // 入水小腿角 < −15° → 沒有往前到位
  catchTrunkMin: 10,      // 入水軀幹角 < +10° → 沒有前傾
  catchTrunkMax: 40,      // 入水軀幹角 > +40° → 往前趴太多
  finishTrunkMax: -5,     // 結束軀幹角 > −5° → 沒有後仰
  finishTrunkMin: -30,    // 結束軀幹角 < −30° → 後仰過多
  backAtLegs50: 0.5,
  armsAtLegs50: 0.25,
  seatLead: 0.2,
  kneeAtHandsPass: 150,
  finishKneeMin: 160,
  rushedSpmMax: 24,
  rushedRatio: 1.3,
  cvPct: 6,
  driftLenPct: -5,
  driftTrunkDeg: 8,
  spmMismatch: 2,
  mainFrac: 0.3,          // 至少在 30% 的槳、且不少於 3 槳出現才列為主要觀察
  mainMin: 3,
  noteMin: 2,             // 次要觀察：至少 2 槳
};

const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '—');
const sgn = (v, d = 0) => (Number.isFinite(v) ? (v > 0 ? '+' : '') + fmt(v, d) : '—');
export const REF_NOTE = '一般技術教學的參考範圍（暫定，尚未以教練評分或實驗資料校正）';

const RULES = [
  { id: 'over_compress', kind: 'angle', get: s => s.catch.shin, test: (v, T) => v > T.shinOverDeg, title: '入水時往前擠過頭',
    data: (vals) => `入水點小腿超過垂直，往前傾 ${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}°（0° ＝小腿垂直）。`,
    why: '小腿越過垂直之後，再往前擠也拉不長行程，反而讓腿在不好出力的角度起動。',
    fix: '入水時讓小腿大約垂直就停，靠軀幹前傾把手送出去。', drills: ['在滑軌上貼一條膠帶當入水點的記號', '暫停划：在入水點停 1 秒確認小腿接近垂直'] },
  { id: 'short_catch', kind: 'angle', get: s => s.catch.shin, test: (v, T) => v < T.shinShortDeg, title: '入水時沒有往前到位',
    data: (vals) => `入水點小腿還往後傾 ${fmt(-Math.max(...vals))}–${fmt(-Math.min(...vals))}°，膝蓋沒有收到腳踝上方。`,
    why: '前面沒到位，行程變短，每一槳能做的功變少。', fix: '回槳最後一段讓膝蓋收到腳踝正上方，再開始拉。', drills: ['只用腿的划（手臂伸直、身體固定）', '回槳時數「手、身、滑」三拍'] },
  { id: 'catch_upright', kind: 'angle', get: s => s.catch.trunk, test: (v, T) => v < T.catchTrunkMin, title: '入水時身體沒有前傾',
    data: (vals) => `入水點軀幹前傾只有 ${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}°。`,
    why: '身體直立入水時，往前多出來的距離只能靠腿收得更緊或手伸更遠，容易擠過頭或聳肩。', fix: '回槳時手先伸直，接著從髖往前傾（約一點鐘方向），再讓座椅滑向前。', drills: ['手與身的划：腿伸直，只用手臂和軀幹', '前傾定位：在結束點把手推過膝後停住，身體前傾再滑'] },
  { id: 'over_reach', kind: 'angle', get: s => s.catch.trunk, test: (v, T) => v > T.catchTrunkMax, title: '入水時上半身往前趴太多',
    data: (vals) => `入水點軀幹前傾 ${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}°。`,
    why: '趴太多時背部在拉槳一開始就要先抬起來，力量沒有直接傳到把手。', fix: '前傾到約一點鐘方向就好，胸口保持打開。', drills: ['鏡子或回放對照：入水點的軀幹角度', '暫停划：在入水點停 1 秒'] },
  { id: 'no_layback', kind: 'angle', get: s => s.finish.trunk, test: (v, T) => v > T.finishTrunkMax, title: '結束時沒有後仰',
    data: (vals) => `結束點軀幹角 ${sgn(Math.min(...vals))}–${sgn(Math.max(...vals))}°（負值＝後仰）。`,
    why: '背沒用到，行程最後一段只靠手臂。', fix: '腿蹬直之後，從髖把身體打開到略為後仰（約十一點鐘方向），再用手拉到身前。', drills: ['只用手和身的划', '結束點停 1 秒確認後仰'] },
  { id: 'over_layback', kind: 'angle', get: s => s.finish.trunk, test: (v, T) => v < T.finishTrunkMin, title: '結束時後仰過多',
    data: (vals) => `結束點後仰 ${fmt(-Math.max(...vals))}–${fmt(-Math.min(...vals))}°。`,
    why: '後仰太多時回槳要花更多時間把身體拉回來，也容易用腰硬撐。', fix: '後仰到約十一點鐘方向就停，核心收緊。', drills: ['結束點停 1 秒確認角度', '降低強度、放慢槳頻練習'] },
  { id: 'early_back', kind: 'seq', get: s => s.seq?.backAtLegs50, test: (v, T) => v > T.backAtLegs50, title: '腿還沒蹬完，背就打開了',
    data: (vals) => `腿蹬到一半時，背已經打開 ${fmt(Math.min(...vals) * 100)}–${fmt(Math.max(...vals) * 100)}%。`,
    why: '背太早打開，腿的力量沒有完整傳到把手，背部負擔變大。', fix: '拉槳前半段想著「只用腿推」，手臂和背先保持不動。', drills: ['只用腿的划', '分段划：腿 → 背 → 手，每段停一下'] },
  { id: 'early_arms', kind: 'seq', get: s => s.seq?.armsAtLegs50, test: (v, T) => v > T.armsAtLegs50, title: '腿還在蹬，手就先彎了',
    data: (vals) => `腿蹬到一半時，手臂已經彎了 ${fmt(Math.min(...vals) * 100)}–${fmt(Math.max(...vals) * 100)}%。`,
    why: '手臂比腿弱很多，太早彎手會讓腿的力量傳不出去。', fix: '手臂像鏈條一樣伸直掛著，等腿蹬完、背打開後才彎。', drills: ['只用腿的划（手臂刻意伸直）', '分段划'] },
  { id: 'shoot_slide', kind: 'seq', get: s => s.seq?.seatLead, test: (v, T) => v > T.seatLead, title: '屁股先滑出去，把手沒跟著動',
    data: (vals) => `拉槳前 30% 的時間裡，座椅移動比把手多出座椅全程的 ${fmt(Math.min(...vals) * 100)}–${fmt(Math.max(...vals) * 100)}%。`,
    why: '座椅跑掉但把手沒動，表示腿推的力被上半身吸收掉了（常見原因是核心沒有撐住）。', fix: '入水時先把把手「掛」住、核心收緊，讓腿一推，把手和座椅一起走。', drills: ['只用腿的划，注意把手和座椅同時起動', '低槳頻、高張力的划'] },
  { id: 'knees_early', kind: 'rec', get: s => s.rec?.kneeAtHandsPass, test: (v, T) => v < T.kneeAtHandsPass, title: '回槳時手還沒過膝，膝蓋就彎了',
    data: (vals) => `手經過膝蓋時，膝角已經只剩 ${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}°。`,
    why: '膝蓋先抬起來，把手要繞過膝蓋，回槳的路線不順。', fix: '回槳順序是「手 → 身 → 腿」：手推過膝蓋之後，膝蓋才開始彎。', drills: ['回槳分段：手推出停一下、身體前傾停一下、再滑', '數「手、身、滑」三拍'] },
  { id: 'legs_not_flat', kind: 'angle', get: s => s.finish.knee, test: (v, T) => v < T.finishKneeMin, title: '結束時腿沒有蹬直',
    data: (vals) => `結束點膝角 ${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}°（2D 量的伸直值約 165–175°）。`,
    why: '腿沒蹬完，行程的最後一段浪費掉了。', fix: '把腿完全推直（不要鎖死），再打開背。', drills: ['只用腿的划，確認每一槳都推直'] },
];

/**
 * strokes：analyzeRowing 的槳（含 catch、finish、seq、rec；排除的槳不要傳進來）；summary：摘要；
 * ctx：{ viewLevel, seqAllowed, screenSpm, n }
 */
export function diagnoseRowing(strokes, summary, ctx = {}) {
  const T = { ...THRESHOLDS, ...(ctx.thresholds || {}) };
  const main = [], notes = [], good = [], warnings = [];
  const n = strokes.length;
  const anglesOk = ctx.viewLevel !== 'poor';
  const isMain = (k) => k >= Math.max(T.mainMin, Math.ceil(T.mainFrac * n));
  if (n >= 5) {
    for (const r of RULES) {
      if (r.kind === 'angle' && !anglesOk) continue;
      if ((r.kind === 'seq' || r.kind === 'rec') && (!ctx.seqAllowed || !anglesOk)) continue;
      const hit = strokes.filter(s => { const v = r.get(s); return Number.isFinite(v) && r.test(v, T); });
      if (!hit.length) continue;
      const vals = hit.map(r.get);
      const item = { id: r.id, title: r.title, severity: isMain(hit.length) ? 'high' : 'mid', reps: hit.map(s => s.index), data: `${hit.length}/${n} 槳：` + r.data(vals), why: r.why, fix: r.fix, drills: r.drills };
      if (isMain(hit.length)) main.push(item); else if (hit.length >= T.noteMin) notes.push(item);
    }
    // 整段的規則
    const sm = summary;
    if (Number.isFinite(sm.spmMean) && sm.spmMean <= T.rushedSpmMax && Number.isFinite(sm.ratioMean) && sm.ratioMean < T.rushedRatio) {
      main.push({ id: 'rushed_recovery', title: '回槳太趕', severity: 'high', reps: [], data: `平均槳頻 ${fmt(sm.spmMean, 1)}，拉回比只有 1 : ${fmt(sm.ratioMean, 2)}。`, why: '低槳頻時回槳一般約是拉槳的 2 倍；回槳太快，身體來不及準備下一槳，也浪費力氣在來回衝。', fix: '拉槳用力、回槳放鬆，數「拉 1、回 2、3」。', drills: ['固定槳頻 20 的划，專心延長回槳', '回槳在手過膝後停一下'] });
    }
    if ((Number.isFinite(sm.spmCv) && sm.spmCv > T.cvPct) || (Number.isFinite(sm.lengthCv) && sm.lengthCv > T.cvPct)) {
      main.push({ id: 'inconsistent', title: '每一槳差很多', severity: 'mid', reps: [], data: `槳頻變異係數 ${fmt(sm.spmCv, 1)}%，行程變異係數 ${fmt(sm.lengthCv, 1)}%。`, why: '節奏和行程忽快忽慢，比較難維持配速，也看不出哪裡需要改。', fix: '先用較低的槳頻（例如 20–22）把每一槳做成一樣，再慢慢加快。', drills: ['固定槳頻划 5 分鐘', '盯著螢幕的槳頻，保持在 ±1 以內'] });
    }
    const d = sm.drift;
    if (d && ((Number.isFinite(d.lengthPct) && d.lengthPct < T.driftLenPct) || (Number.isFinite(d.finishTrunk) && anglesOk && d.finishTrunk > T.driftTrunkDeg))) {
      main.push({ id: 'fatigue_drift', title: '後段動作變形', severity: 'mid', reps: [], data: `最後三分之一和最前三分之一相比：行程 ${sgn(d.lengthPct, 1)}%，結束點軀幹角 ${sgn(d.finishTrunk, 1)}°（正值＝越划越不後仰）。`, why: '疲勞時常先丟掉後仰和行程，划起來還是很累，但每一槳做的功變少。', fix: '後段先降一點槳頻，把行程和後仰找回來。', drills: ['間歇划：每段的最後 1 分鐘專心保持行程', '拍下前段和後段比較'] });
    }
    // 做得好的地方
    const ids = new Set([...main, ...notes].map(i => i.id));
    if (anglesOk && !['over_compress', 'short_catch', 'catch_upright', 'over_reach'].some(i => ids.has(i))) good.push({ id: 'catch_ok', title: '入水點的位置穩定', text: `入水點小腿角平均 ${sgn(sm.catchShin?.mean)}°、軀幹前傾 ${sgn(sm.catchTrunk?.mean)}°，都在${REF_NOTE}內。` });
    if (anglesOk && !['no_layback', 'over_layback', 'legs_not_flat'].some(i => ids.has(i))) good.push({ id: 'finish_ok', title: '結束點的姿勢穩定', text: `結束點軀幹角平均 ${sgn(sm.finishTrunk?.mean)}°，腿有蹬直。` });
    if (ctx.seqAllowed && anglesOk && !['early_back', 'early_arms', 'shoot_slide', 'knees_early'].some(i => ids.has(i))) good.push({ id: 'sequence_ok', title: '腿、背、手的順序清楚', text: '拉槳時腿先、背接著、手最後；回槳時手先伸出去、膝蓋最後才彎。' });
    if (!ids.has('inconsistent') && Number.isFinite(sm.spmCv)) good.push({ id: 'consistent', title: '節奏穩定', text: `槳頻變異係數 ${fmt(sm.spmCv, 1)}%、行程變異係數 ${fmt(sm.lengthCv, 1)}%。` });
  }
  if (Number.isFinite(ctx.screenSpm) && Number.isFinite(summary.spmMean) && Math.abs(ctx.screenSpm - summary.spmMean) > T.spmMismatch) {
    warnings.push({ id: 'spm_mismatch', title: '量到的槳頻和螢幕不一樣', text: `量到的和螢幕差 ${fmt(Math.abs(ctx.screenSpm - summary.spmMean), 1)}，請確認影片速度有沒有選對。` });
  }
  return { main, notes, good, warnings };
}
