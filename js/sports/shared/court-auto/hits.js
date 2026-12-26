// 擊球候選與擊球序列（場地型運動共用；逐字複製自 js/sports/badminton/auto/hits.js，見 docs/PLATFORM.md「D.0 實作紀錄」）。純函式。
// 這個檔案和球場尺寸無關，內容和羽球原檔相同（只有這段檔頭不同）；預設參數是羽球的（球速 shuttleSpeed 等），其他運動用 params.hits 調。
// 姿勢：每位球員手腕相對肩膀中點的速度（以身高的像素數為單位，每秒幾個身高），取峰值。
// 聲音：擊球聲的尖峰（audio.js）是時刻最準的候選；姿勢決定是誰打的、補上聲音漏掉的擊球；附近沒有人揮拍的聲音不採用。
// 序列：在一個主機位區段裡用動態規劃選出一串或幾串（幾個回合）候選：每一串的第一拍是發球、兩隊輪流、間隔合理，總分最大。

export const HIT_DEFAULTS = {
  minPeak: 1.4,        // 速度峰值（身高／秒）至少這麼大才當候選
  vRef: 2.8,           // 分數的零點：峰值比這個大是正分
  vScale: 1.1,         // 每多 1 身高／秒加幾分
  scoreMin: -2.5, scoreMax: 3.5,
  vCap: 10,            // 峰值的上限（防跳點）
  glitchRatio: 0.35,   // 手腕跳一格又跳回來（淨位移／路徑長小於這個）視為姿勢跳點
  glitchPenalty: 1.7,
  elbowRatio: 0.22,    // 手肘位移／手腕位移小於這個（手腕自己跳）
  dedupSec: 0.17,      // 同一人相距更近的峰只留一個
  maxDt: 0.17,         // 相鄰兩個姿勢樣本超過這個間隔就不算速度
  // 聲音
  audioWindow: 0.22,   // 聲音尖峰前後多久內的揮拍算「這一聲是他打的」
  audioBonus: 1.8,     // 有聲音尖峰的候選加分（依強度再調一點）
  strengthWeight: 0.08, strengthCap: 1.0,   // 聲音尖峰強度（比 20 dB 每多 1 dB）的加分與上限
  audioPoseSigma: 0.08, // 聲音尖峰和揮拍峰值的時間差（秒）
  noAudioPenalty: 1.5, // 有聲音的時候，沒有對到聲音的姿勢候選扣分（聲音只漏 20% 左右）
  unseenScore: -1.0,   // 聲音尖峰時看不到某位球員的姿勢：這個人的候選分數（加在聲音分數上）
  noPeakScore: -2.5,   // 聲音尖峰時看得到某位球員、但他沒有揮拍峰值
  offsetApply: 0.1,    // 聲音與畫面的時間差超過這個才修正
  offsetMinPairs: 5,
  // 序列
  gapMin: 0.22, gapMax: 2.6,      // 相鄰兩拍的間隔（秒）
  shuttleSpeed: 32,               // 依兩人距離調整間隔下限：距離／這個速度（m/s）
  missPenalty: 4.5,               // 同一隊連續兩拍（中間對方的擊球沒偵測到）的扣分
  missGapMin: 0.55, missGapMax: 3.6,
  missReturnGap: [0.4, 1.6], missReturnPenalty: 3.0,   // 漏掉接發球（發球後直接是發球方的第二拍）
  newRallyGap: 2.5,               // 兩個回合之間至少隔這麼久
  serveBonus: 2.5,                // 第一拍符合發球的樣子
  serveWeight: 1.0,               // 發球站位分數（serveScore）的權重
  receiveWeight: 1.5,             // 第二拍（接發）擊球者在擊球前往網前移動的加分（往後退扣分）
  noServePenalty: 7,              // 第一拍不像發球（回合開頭不在畫面中）
  gapMid: 0.75, gapSigma: 0.42,   // 間隔的先驗：log(間隔／gapMid) 的常態分布（扣分＝½·z²）
  gapSigmaShort: 0.42,            // 比 gapMid 短的那一側另外的寬度（可放寬：實拍的平抽、網前來回常只有 0.3 秒）
  gapPerMeter: 0, gapMidMin: 0.35, // 依兩人距離調整先驗中心（秒／公尺；0＝不用）
  continueBonus: 0.5,             // 回合繼續下去的先驗（一個回合平均約十拍，在任何一拍結束的機會小）
  fastSpeed: 25, smashSpeed: 32,  // 球的平均速度上限（m/s）：一般／上一拍是頭頂擊球
  speedCost: 0.3,                 // 每超過 1 m/s 扣幾分
};

/** 相鄰兩拍間隔的扣分（間隔的先驗，log 空間的常態分布）。 */
export function gapCost(g, P = HIT_DEFAULTS, dist = null) {
  // 兩人距離近（網前、平抽擋）時球飛得短、間隔也短：先驗的中心依距離調整（gapPerMeter 秒／公尺），截在 [gapMidMin, gapMid]
  const mid = dist != null && P.gapPerMeter ? Math.max(P.gapMidMin, Math.min(P.gapMid, dist * P.gapPerMeter)) : P.gapMid;
  const z = Math.log(g / mid) / (g < mid && P.gapSigmaShort ? P.gapSigmaShort : P.gapSigma);
  return 0.5 * z * z;
}

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/**
 * 一條軌跡的姿勢擊球候選。slot：track.js 的軌跡（samples 有 lm、box）。
 * 回傳 [{ t, v, score, glitch, overhead, low, wrist（0 左、1 右）}]，t 是速度峰值的時刻（相鄰兩格中點，再用拋物線細修）。
 */
export function poseCandidates(slot, params = {}) {
  const P = { ...HIT_DEFAULTS, ...params };
  const S = slot.samples.filter(s => s.lm && s.box);
  if (S.length < 3) return [];
  // 身高（像素）：外框高度的移動中位數（舉手時外框會變高，用中位數穩一點）
  const hs = S.map(s => s.box[3]);
  const H = S.map((_, k) => { const w = hs.slice(Math.max(0, k - 12), k + 13).slice().sort((a, b) => a - b); return w[w.length >> 1] || 1; });
  const rel = S.map(s => { const sh = mid(s.lm[11], s.lm[12]); return [[s.lm[15][0] - sh[0], s.lm[15][1] - sh[1]], [s.lm[16][0] - sh[0], s.lm[16][1] - sh[1]]]; });
  // 每個間隔（k−1 → k）的速度，取兩手較大者
  const V = [];
  for (let k = 1; k < S.length; k++) {
    const dt = S[k].t - S[k - 1].t;
    if (!(dt > 0) || dt > P.maxDt) { V.push(null); continue; }
    let best = 0, wi = 0;
    for (const w of [0, 1]) {
      const d = Math.hypot(rel[k][w][0] - rel[k - 1][w][0], rel[k][w][1] - rel[k - 1][w][1]) / H[k] / dt;
      if (d > best) { best = d; wi = w; }
    }
    V.push({ k, v: Math.min(best, P.vCap * 1.5), w: wi, t: (S[k].t + S[k - 1].t) / 2 });
  }
  const out = [];
  for (let i = 0; i < V.length; i++) {
    const c = V[i];
    if (!c || c.v < P.minPeak) continue;
    const a = V[i - 1], b = V[i + 1];
    if ((a && a.v > c.v) || (b && b.v >= c.v)) continue;
    // 拋物線細修峰值時刻
    let t = c.t;
    if (a && b && Math.abs(b.t - c.t - (c.t - a.t)) < 0.02) {
      const den = a.v - 2 * c.v + b.v;
      if (den < 0) t = c.t + Math.max(-0.5, Math.min(0.5, 0.5 * (a.v - b.v) / den)) * (b.t - c.t);
    }
    // 跳點：手腕跳出去一格又跳回來（k 或 k−1 那一格是跳點）
    const k = c.k, w = c.w;
    const pt = (j) => (j >= 0 && j < rel.length ? rel[j][w] : null);
    const ratio = (j0, j1, j2) => {
      const p0 = pt(j0), p1 = pt(j1), p2 = pt(j2);
      if (!p0 || !p1 || !p2) return 1;
      const net = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]), path = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      return path > 0 ? net / path : 1;
    };
    // 真的揮拍時手肘也跟著動（約手腕的一半）；姿勢偵測的跳點通常只有手腕跳，所以「來回跳」而且手肘幾乎沒動才算跳點
    // （頭頂揮拍在每秒 12.5 格下本來就是「上去又下來」，只看來回會誤判）
    const elb = (j) => { const q = S[j]?.lm?.[13 + w], sh = S[j] && mid(S[j].lm[11], S[j].lm[12]); return q && sh ? [q[0] - sh[0], q[1] - sh[1]] : null; };
    const e0 = elb(k - 1), e1 = elb(k), w0 = pt(k - 1), w1 = pt(k);
    const elbowRatio = e0 && e1 && w0 && w1 ? Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) / Math.max(1e-6, Math.hypot(w1[0] - w0[0], w1[1] - w0[1])) : 1;
    const glitch = elbowRatio < P.elbowRatio && Math.min(ratio(k - 1, k, k + 1), ratio(k - 2, k - 1, k)) < P.glitchRatio;
    // 擊球點高低：手腕（峰值前後兩格的較高者）和鼻子、髖部比
    const s0 = S[k - 1], s1 = S[k];
    const wy = Math.min(s0.lm[15 + w][1], s1.lm[15 + w][1]);
    const nose = (s0.lm[0][1] + s1.lm[0][1]) / 2, hip = (s0.lm[23][1] + s0.lm[24][1] + s1.lm[23][1] + s1.lm[24][1]) / 4;
    const wyLow = Math.max(s0.lm[15 + w][1], s1.lm[15 + w][1]);
    const overhead = wy < nose, low = wyLow > hip && !overhead;
    const v = Math.min(c.v, P.vCap);
    // 分數≈對數概似比（模擬資料量出來的：擊球與非擊球的峰值分布），截在 [scoreMin, scoreMax]
    let score = Math.max(P.scoreMin, Math.min(P.scoreMax, (v - P.vRef) * P.vScale));
    if (glitch) score = Math.min(score, 0) - P.glitchPenalty;
    out.push({ t, v, score, glitch, overhead, low, wrist: w });
  }
  // 同一人相距太近的峰只留分數高的
  out.sort((a, b) => a.t - b.t);
  const ded = [];
  for (const c of out) {
    const l = ded.at(-1);
    if (l && c.t - l.t < P.dedupSec) { if (c.score > l.score) ded[ded.length - 1] = c; }
    else ded.push(c);
  }
  return ded;
}

/**
 * 估計聲音與畫面的時間差：強的聲音尖峰配上附近（±0.35 秒）最大的手腕峰值，取時間差的中位數。
 * onsets：[{t,strength}]；peaks：[{ t, v }]（所有球員的姿勢候選）。回傳 { offset, n, applied }（offset＝聲音 − 畫面，秒）。
 */
export function estimateAudioOffset(onsets, peaks, params = {}) {
  const P = { ...HIT_DEFAULTS, ...params };
  const strong = peaks.filter(p => !p.glitch && p.v >= P.vRef + 1).sort((a, b) => a.t - b.t);
  const diffs = [];
  for (const o of onsets) {
    if (o.strength < 15) continue;
    let best = null;
    for (const p of strong) { const d = o.t - p.t; if (Math.abs(d) <= 0.35 && (!best || p.v > best.v)) best = { v: p.v, d }; }
    if (best) diffs.push(best.d);
  }
  if (diffs.length < P.offsetMinPairs) return { offset: 0, n: diffs.length, applied: false };
  diffs.sort((a, b) => a - b);
  const offset = diffs[diffs.length >> 1];
  return { offset: +offset.toFixed(3), n: diffs.length, applied: Math.abs(offset) > P.offsetApply };
}

/**
 * 把聲音尖峰和姿勢候選合在一起，變成序列要用的候選。who：每個姿勢候選所屬的球員鍵（字串），poseBy：{ key: [姿勢候選…] }。
 * audio：null（只用姿勢）或 { onsets, offset }（offset 已經決定要不要修正：傳進來的就是要扣掉的量）。
 * 回傳 [{ t, key, score, src:'audio'|'pose', pose（對到的姿勢候選或 null）, onset }]，依時間排序。
 */
export function fuseCandidates(poseBy, audio, params = {}) {
  const P = { ...HIT_DEFAULTS, ...params };
  const out = [];
  const keys = Object.keys(poseBy);
  if (!audio || !audio.onsets || !audio.onsets.length) {
    for (const key of keys) for (const c of poseBy[key]) out.push({ t: c.t, key, score: c.score, src: 'pose', pose: c, onset: null });
    return out.sort((a, b) => a.t - b.t);
  }
  const shift = audio.offset || 0;          // 對位用（不論是否修正輸出的時刻）
  const corr = audio.correct ? shift : 0;   // 輸出時刻要扣掉的量
  const used = new Set();
  for (const o of audio.onsets) {
    const ta = o.t - shift;
    // 有聲音尖峰的對數概似比（擊球約八成有聲音；非擊球的動作附近剛好有假尖峰的機會小），再依強度微調
    const bonus = P.audioBonus + Math.max(-0.5, Math.min(P.strengthCap, (o.strength - 20) * P.strengthWeight));
    for (const key of keys) {
      // 這位球員在聲音附近的揮拍（取分數最高的一個）
      let best = null;
      for (const c of poseBy[key]) if (Math.abs(c.t - ta) <= P.audioWindow && !c.glitch && (!best || c.score > best.score)) best = c;
      if (!best) {
        // 這段時間看不到他的姿勢（漏偵測、被擋住）：不能說他沒揮拍，給一個接近中性的候選；
        // 看得到卻沒有揮拍峰值：多半不是他打的，但姿勢也可能剛好漏了那一格，給一個很低的分數，讓輪流關係決定
        const unseen = audio.unseen && audio.unseen(key, ta);
        if (audio.tracked && !audio.tracked(key, ta)) continue;
        // 看得到卻沒揮拍：不論聲音多大都是負分（附近沒有人揮拍的聲音不採用）
        out.push({ t: o.t - corr, key, score: unseen ? bonus + P.unseenScore : P.audioBonus + P.noPeakScore, src: 'audio', pose: null, onset: o });
        continue;
      }
      used.add(best);
      // 這位球員有揮拍：加上姿勢的分數（是不是他打的），時間差越大扣越多
      const z = (best.t - ta) / P.audioPoseSigma;
      const ps = best.score - 0.5 * z * z;
      out.push({ t: o.t - corr, key, score: bonus + ps, src: 'audio', pose: best, onset: o });
    }
  }
  // 每個揮拍也保留「沒有聲音」的版本（聲音尖峰可能是旁邊的假尖峰，時間會偏），由序列決定用哪一個
  for (const key of keys) for (const c of poseBy[key]) out.push({ t: c.t, key, score: c.score - P.noAudioPenalty, src: 'pose', pose: c, onset: null });
  return out.sort((a, b) => a.t - b.t);
}

/**
 * 在一個區段裡選擊球序列（可以有幾個回合）。cands：fuseCandidates 的結果，每個要另外帶
 *   team（'Us'|'Opp'）、pos（擊球時的位置 {x,y}，球場座標）、serve（發球分數：null＝不像發球、數字＝像發球的加分）。
 * 回傳 [{ hits:[cand…], placeholders:[{ after（hits 的索引）, team }], served, score }]（每一個是一個回合）。
 */
export function selectSequences(cands, params = {}) {
  const P = { ...HIT_DEFAULTS, ...params };
  const n = cands.length;
  if (!n) return [];
  const F = new Float64Array(n).fill(-Infinity), prev = new Int32Array(n).fill(-2), miss = new Uint8Array(n);
  // best[i]：在 cands[i].t 之前就結束的「完整安排」的最佳分數（含沒有回合＝0）
  const endBest = [];  // [{ t, score, i }]，依時間遞增、分數遞增
  const bestBefore = (t) => {
    let lo = 0, hi = endBest.length - 1, r = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (endBest[m].t <= t) { r = endBest[m]; lo = m + 1; } else hi = m - 1; }
    return r || { score: 0, i: -1 };
  };
  const pending = [];  // 已算好 F、等時間到了才放進 endBest
  for (let i = 0; i < n; i++) {
    const c = cands[i];
    // 時間在 c.t − newRallyGap 之前結束的安排，可以接一個新回合
    pending.sort((a, b) => a.t - b.t);
    while (pending.length && pending[0].t <= c.t - P.newRallyGap) {
      const e = pending.shift();
      const last = endBest.at(-1);
      if (!last || e.score > last.score) endBest.push(e);
    }
    const base = bestBefore(c.t - P.newRallyGap);
    // 第一拍：像發球的加分；不像發球的扣分（區段一開始就在打的回合——轉播切回主機位時發球已經發完——扣得少）
    const startBonus = c.serve != null ? P.serveBonus + P.serveWeight * c.serve : -(c.startPenalty ?? P.noServePenalty);
    let best = base.score + startBonus, bp = -1 - (base.i + 1);   // bp < 0：新回合（−1−(前一個安排的最後一拍+1)）
    for (let j = i - 1; j >= 0; j--) {
      const d = cands[j];
      const g = c.t - d.t;
      if (g > P.missGapMax) break;
      if (!(F[j] > -Infinity)) continue;
      // 中間有「大家站定後重新開始動」（新的一分的發球）時，兩拍不屬於同一個回合
      if (c.epoch != null && d.epoch != null && c.epoch !== d.epoch) continue;
      let tr;
      if (d.team !== c.team) {
        const dist = c.pos && d.pos ? Math.hypot(c.pos.x - d.pos.x, c.pos.y - d.pos.y) : 6;
        const gmin = Math.max(P.gapMin, Math.min(0.5, dist / P.shuttleSpeed));
        if (g < gmin || g > P.gapMax) continue;
        tr = P.continueBonus - gapCost(g, P, dist);
        // 接發球：發球之後的第一拍是接發者打的，他在擊球前多半往網前移動（接發短球）；往後退的多半是發完球後退的發球者
        if (prev[j] < 0 && d.serve != null && Number.isFinite(c.fwdBefore)) tr += P.receiveWeight * Math.max(-1, Math.min(1, (c.fwdBefore - 0.15) / 0.4));
        // 球的平均速度：殺球（上一拍頭頂擊球）以外，很少超過 fastSpeed
        const vmax = d.pose && d.pose.overhead ? P.smashSpeed : P.fastSpeed;
        if (dist / g > vmax) tr -= (dist / g - vmax) * P.speedCost;
      } else if (prev[j] < 0 && d.serve != null && g >= P.missReturnGap[0] && g <= P.missReturnGap[1]) {
        // 發球之後直接是發球方的第二拍：中間的接發球漏掉了（接發多半是網前的小動作、聲音也輕，最常漏），扣得比一般漏掉的少
        tr = 2 * P.continueBonus - P.missReturnPenalty;
      } else {
        if (g < P.missGapMin) continue;
        tr = 2 * P.continueBonus - P.missPenalty - gapCost(g / 2, P) * 2;
      }
      const v = F[j] + tr;
      if (v > best) { best = v; bp = j; }
    }
    F[i] = best + c.score;
    prev[i] = bp;
    miss[i] = bp >= 0 && cands[bp].team === c.team ? 1 : 0;
    // 回合在這一拍結束：加上「結束」的證據（之後大家停下來、很快切鏡頭）
    pending.push({ t: c.t, score: F[i] + (c.endScore || 0), i });
  }
  // 最佳的結尾
  let bi = -1, bs = 0;
  for (let i = 0; i < n; i++) { const v = F[i] + (cands[i].endScore || 0); if (v > bs) { bs = v; bi = i; } }
  const rallies = [];
  let cur = [];
  let i = bi;
  while (i >= 0) {
    cur.push(i);
    const p = prev[i];
    if (p >= 0) { i = p; continue; }
    rallies.push(cur.reverse());
    cur = [];
    i = -p - 2;   // 前一個安排的最後一拍（−1＝沒有）
  }
  return rallies.reverse().map(idx => {
    const hits = idx.map(k => cands[k]);
    const placeholders = [];
    for (let k = 1; k < hits.length; k++) if (hits[k].team === hits[k - 1].team) placeholders.push({ after: k - 1, team: hits[k].team === 'Us' ? 'Opp' : 'Us' });
    return { hits, placeholders, served: hits[0].serve != null, score: idx.reduce((a, k) => a + cands[k].score, 0) };
  });
}
