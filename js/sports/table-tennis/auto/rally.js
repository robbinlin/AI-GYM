// 回合分段（規格 7.3 第 4–6 步）：尖峰連成段 → 去掉發球前拍球與回合後的彈跳 → 起訖、拍數、信心。純函式。

export const RALLY_TT = {
  gapStart: 1.0,        // 第一輪的分段間隔（秒）
  gapMul: 4,            // 之後取段內間隔中位數的幾倍（規格寫 3 倍；模擬裡漏一兩聲就會把回合切開，改成 4 倍，見 TEST_REPORT）
  gapMin: 0.7, gapMax: 1.5,
  minOnsets: 2, minDur: 0.25,
  pairMin: 0.08, pairMax: 0.35,   // 只有 2 聲的回合：兩聲的間隔範圍（發球：拍 → 自己桌面）
  tossPause: 0.5,       // 發球前拍球之後的停頓（拋球）
  bounceCv: 0.25,       // 拍球的間隔「幾乎固定」：變異係數上限
  bounceRatio: [0.5, 0.9],   // 等比遞減的相鄰比值範圍（拍球、回合後彈跳）
  endPad: 0.3,          // 結束＝最後一聲之後 0.3 秒
  splitWarn: 1.5,       // 相鄰回合間隔小於這個：標示「可能是同一回合被切開」
};

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 相鄰間隔 ≤ gap 的尖峰連成一段。回傳 [[索引…]…]。 */
export function roughSegments(onsets, gap) {
  const out = [];
  let cur = [];
  onsets.forEach((o, i) => {
    if (cur.length && o.t - onsets[cur[cur.length - 1]].t > gap) { out.push(cur); cur = []; }
    cur.push(i);
  });
  if (cur.length) out.push(cur);
  return out;
}
/** 分段間隔：先用 gapStart 分一次，再取段內間隔中位數的 gapMul 倍，夾在 gapMin–gapMax。 */
export function adaptiveGap(onsets, R = RALLY_TT) {
  const segs = roughSegments(onsets, R.gapStart).filter(s => s.length >= 3);
  const iv = [];
  for (const s of segs) for (let k = 1; k < s.length; k++) iv.push(onsets[s[k]].t - onsets[s[k - 1]].t);
  const m = median(iv);
  return m == null ? R.gapStart : clamp(R.gapMul * m, R.gapMin, R.gapMax);
}

/** 一串間隔是不是「幾乎固定或等比遞減」。 */
function regularRun(iv, R) {
  if (iv.length < 1) return false;
  if (iv.length === 1) return true;
  const mu = iv.reduce((a, b) => a + b, 0) / iv.length;
  const cv = Math.sqrt(iv.reduce((a, b) => a + (b - mu) ** 2, 0) / iv.length) / mu;
  if (cv <= R.bounceCv) return true;
  for (let k = 1; k < iv.length; k++) { const r = iv[k] / iv[k - 1]; if (r < R.bounceRatio[0] || r > R.bounceRatio[1]) return false; }
  return true;
}

/**
 * 去掉頭尾。seg：尖峰索引；kinds：分類結果（usable 為 false 時都是 null）。
 * 回傳 { idx（留下的尖峰索引）, head（去掉的開頭數）, tail（去掉的結尾數）, headGuess（不能分類時用規律判斷的）}。
 */
export function trimSegment(seg, onsets, kinds, usable, R = RALLY_TT) {
  let a = 0, b = seg.length;   // [a, b)
  let head = 0, tail = 0, headGuess = false;
  const T = (k) => onsets[seg[k]].t;
  // 發球前在桌上拍球：開頭一串（≥ 2 聲）間隔規律的尖峰，之後有 ≥ tossPause 的停頓
  for (let p = 1; p < Math.min(seg.length - 1, 12); p++) {
    const pause = T(p + 1) - T(p);
    if (pause < R.tossPause) continue;
    const runIv = []; for (let k = 1; k <= p; k++) runIv.push(T(k) - T(k - 1));
    if (!runIv.length) continue;
    // 停頓要比拍球的間隔明顯長
    if (pause < 1.3 * Math.max(...runIv)) continue;
    const allTable = usable && seg.slice(0, p + 1).every(i => kinds[i] === 'table');
    let guess = false;
    if (!usable) {
      const st = seg.slice(0, p + 1).map(i => onsets[i].strength);
      const fading = st.every((v, k) => k === 0 || v <= st[k - 1] + 1.5);
      guess = p >= 2 && regularRun(runIv, R) && fading;
    }
    if (allTable && p >= 1 && regularRun(runIv, R)) { a = p + 1; head = p + 1; break; }
    if (guess) { a = p + 1; head = p + 1; headGuess = true; break; }
  }
  // 回合後球在地上或桌上彈跳：結尾一串間隔等比遞減（相鄰比值 0.5–0.9）的尖峰 → 截掉（留第一聲：可能是最後的落桌）
  if (b - a >= 5) {
    let k = b - 1, run = 0;
    while (k - 2 >= a) {
      const i2 = T(k) - T(k - 1), i1 = T(k - 1) - T(k - 2);
      const r = i2 / i1;
      if (r >= R.bounceRatio[0] && r <= R.bounceRatio[1] && (!usable || kinds[seg[k]] !== 'racket')) { run++; k--; } else break;
    }
    if (run >= 2) { tail = run; b = b - run; }
  }
  // 能分類時，開始＝第一個球拍聲
  if (usable && !R.keepHead) { while (a < b - 1 && kinds[seg[a]] !== 'racket') { a++; head++; } }
  return { idx: seg.slice(a, b), head, tail, headGuess };
}

/**
 * 拍數。能分類：球拍聲的個數，再補上漏掉的（發球之後連續兩聲球桌之間少一聲球拍）；開頭若是「桌、桌」表示漏了發球那一拍。
 * 不能分類：round((尖峰數 − 1) / 2)，approx。
 */
export function countShots(labels, usable) {
  if (!usable) return { shots: Math.max(1, Math.round((labels.length - 1) / 2)), approx: true };
  let shots = 0, extra = 0;
  for (let k = 0; k < labels.length; k++) {
    if (labels[k] === 'racket') shots++;
    // 發球是「拍、桌、桌」：第 1、2 個桌聲之間不補
    else if (k >= 1 && labels[k - 1] === 'table') {
      const servePair = k === 2 && labels[0] === 'racket';
      if (!servePair) extra++;
    }
  }
  if (labels[0] === 'table' && labels[1] === 'table') extra = Math.max(extra, 1);
  return { shots: shots + extra, approx: false, filled: extra };
}

/**
 * 拍、桌交替的動態規劃（能分類時用；寫法參考羽球 auto/hits.js 的 selectSequences：最大化總分，限制相鄰的角色）。
 * 每一聲可以是回合裡的一個角色，或者「不是這一回合的聲音」（發球前拍球、回合後彈跳、雜音）。角色：
 *   R0 發球拍、S1 發球落自己桌面、S2 發球落對方桌面、R 擊球、T 落桌。
 * 轉移（後一聲減前一聲的間隔範圍、懲罰、增加的拍數）；漏掉一聲的轉移有懲罰，漏掉的若是球拍聲就多算一拍。
 * 回傳 { shots, included: [尖峰索引…], first, last, missed, score } 或 null（找不到合理的序列）。
 */
export const ALIGN_TT = {
  include: 0.5, skip: -0.3, match: 1, mismatch: -2.5, missPen: 2.0, offPen: 3, endMiss: 1.0,   // endMiss：最後一聲是經由「漏一聲」接上的（多半是回合後的彈跳）
  trans: {
    R0: { S1: [0.06, 0.35, 0, 0], S2: [0.3, 0.7, 2.0, 0] },
    S1: { S2: [0.15, 0.55, 0, 0], R: [0.35, 0.8, 2.0, 1] },
    S2: { R: [0.06, 0.45, 0, 1], T: [0.42, 0.9, 2.0, 1] },
    R: { T: [0.15, 0.7, 0, 0], R: [0.42, 0.95, 2.0, 1], T2: [0.8, 1.6, 4.0, 1] },
    T: { R: [0.06, 0.45, 0, 1], T: [0.42, 0.9, 2.0, 1], R2: [0.75, 1.5, 4.0, 2] },
  },
  // T2／R2：連漏兩聲（桌→拍、拍→桌）之後的落桌／擊球，角色和 T／R 相同
  start: { R0: [0, 1], S1: [3, 1] },   // [懲罰, 拍數]：從 S1 開始＝漏了發球那一拍
};
const ROLE_KIND = { R0: 'racket', R: 'racket', S1: 'table', S2: 'table', T: 'table', T2: 'table', R2: 'racket' };
const ROLE_AS = { T2: 'T', R2: 'R' };
export function alignRally(idx, onsets, kinds, A = ALIGN_TT) {
  const n = idx.length;
  if (!n) return null;
  const roles = Object.keys(ROLE_KIND);
  const emit = (i, role) => A.include + (kinds[idx[i]] == null ? 0 : kinds[idx[i]] === ROLE_KIND[role] ? A.match : A.mismatch);
  // best[i][role] = { s, shots, prev:[j, role] }
  const best = Array.from({ length: n }, () => ({}));
  let top = null;
  for (let i = 0; i < n; i++) {
    for (const [role, [pen, sh]] of Object.entries(A.start)) {
      const s = A.skip * i - pen + emit(i, role);
      if (!best[i][role] || s > best[i][role].s) best[i][role] = { s, shots: sh, prev: null };
    }
    for (let j = 0; j < i; j++) {
      const dt = onsets[idx[i]].t - onsets[idx[j]].t;
      if (dt > 1.6) continue;
      for (const pr of roles) {
        const b = best[j][pr];
        if (!b) continue;
        for (const [role0, [lo, hi, pen, sh]] of Object.entries(A.trans[ROLE_AS[pr] || pr] || {})) {
          const role = role0;
          const off = dt < lo ? (lo - dt) / 0.1 : dt > hi ? (dt - hi) / 0.1 : 0;
          const s = b.s + A.skip * (i - j - 1) - pen - A.offPen * off + emit(i, role);
          if (!best[i][role] || s > best[i][role].s) best[i][role] = { s, shots: b.shots + sh, prev: [j, pr], viaMiss: pen > 0 };
        }
      }
    }
  }
  for (let i = 0; i < n; i++) for (const role of roles) {
    const b = best[i][role]; if (!b) continue;
    const s = b.s + A.skip * (n - 1 - i) - (b.viaMiss ? A.endMiss : 0);
    if (!top || s > top.s) top = { s, i, role };
  }
  if (!top) return null;
  const inc = [];
  let cur = [top.i, top.role], missed = 0;
  const shots = best[top.i][top.role].shots;
  while (cur) { inc.push(idx[cur[0]]); const b = best[cur[0]][cur[1]]; cur = b.prev; }
  inc.reverse();
  // 至少要有一聲是球拍聲（只有落桌聲的是發球前拍球或彈跳，不是回合）
  if (!inc.some(i => kinds[i] === 'racket')) return null;
  return { shots, included: inc, first: inc[0], last: inc[inc.length - 1], missed, score: top.s };
}

/**
 * 由尖峰與分類結果切回合。回傳 [{ tStart, tEnd, onsetIdx: [i0, i1], idx, shots, shotsApprox, conf, level, issues }]。
 */
export function segmentRallies(onsets, kinds, usable, opts = {}) {
  const R = { ...RALLY_TT, ...opts };
  const gap = opts.gap ?? adaptiveGap(onsets, R);
  const segs = roughSegments(onsets, gap);
  const out = [];
  const strengths = onsets.map(o => o.strength);
  const medStr = median(strengths) || 1;
  for (const seg of segs) {
    if (seg.length < R.minOnsets) continue;
    const tr = trimSegment(seg, onsets, kinds, usable, usable ? { ...R, keepHead: true } : R);   // 能分類時開頭交給動態規劃（發球拍漏掉時，從落桌聲開始）
    let idx = tr.idx;
    let al = null;
    if (usable) {
      // 能分類：用拍、桌交替的動態規劃決定哪些聲音屬於回合（自然去掉頭尾的拍球與彈跳）與拍數
      al = alignRally(tr.idx, onsets, kinds, R.align || ALIGN_TT);
      if (!al) continue;
      idx = tr.idx.filter(i => i >= al.first && i <= al.last);
    } else if (seg.length >= 3) {
      // 不能分類：整段都是「間隔規律、強度漸弱」的一串（拍球或彈跳）就不是回合
      const iv = []; for (let k = 1; k < seg.length; k++) iv.push(onsets[seg[k]].t - onsets[seg[k - 1]].t);
      const st = seg.map(i => onsets[i].strength);
      if (regularRun(iv, R) && st.every((v, k) => k === 0 || v <= st[k - 1] + 1.5) && iv.every(x => x > 0.2)) continue;
    }
    if (idx.length < R.minOnsets) continue;
    const t0 = onsets[idx[0]].t, t1 = onsets[idx[idx.length - 1]].t;
    const labels = idx.map(i => kinds[i]);
    // 只有 2 聲的回合（發球失誤）：要像「拍、桌」——間隔 0.08–0.35 秒，能分類時第一聲是球拍；否則多半是兩個不相干的聲音
    if (idx.length === 2 && (t1 - t0 < R.pairMin || t1 - t0 > R.pairMax || (usable && !(labels[0] === 'racket' && labels[1] === 'table')))) continue;
    if (idx.length > 2 && t1 - t0 < R.minDur) continue;
    const sc = al ? { shots: al.shots, approx: false, filled: 0 } : countShots(labels, usable);
    if (al) { tr.head = seg.indexOf(idx[0]); tr.tail = seg.length - 1 - seg.indexOf(idx[idx.length - 1]); tr.headGuess = false; }
    const issues = [];
    // 信心：強度、交替是否規律、開頭像不像發球、有沒有截過頭尾
    const st = median(idx.map(i => onsets[i].strength)) / medStr;
    let conf = Math.min(1, 0.5 * st);
    if (usable) {
      let alt = 0; for (let k = 1; k < labels.length; k++) if (labels[k] !== labels[k - 1]) alt++;
      const altFrac = labels.length > 1 ? alt / (labels.length - 1) : 0;
      conf += 0.3 * altFrac;
      if (labels[0] === 'racket' && labels[1] === 'table' && labels[2] === 'table') conf += 0.2; else issues.push('開頭不像發球');
    } else {
      const iv = []; for (let k = 1; k < idx.length; k++) iv.push(onsets[idx[k]].t - onsets[idx[k - 1]].t);
      const mu = iv.reduce((a, b) => a + b, 0) / iv.length;
      const cv = Math.sqrt(iv.reduce((a, b) => a + (b - mu) ** 2, 0) / iv.length) / mu;
      conf += 0.3 * Math.max(0, 1 - cv);
    }
    if (tr.head) { conf -= tr.headGuess ? 0.25 : 0.05; issues.push(tr.headGuess ? '可能有發球前拍球（猜的）' : '去掉發球前拍球'); }
    if (tr.tail) { conf -= 0.05; issues.push('去掉回合後的彈跳'); }
    if (sc.filled) issues.push(`補了 ${sc.filled} 聲漏掉的球拍聲`);
    conf = Math.max(0, Math.min(1, conf));
    out.push({
      tStart: +t0.toFixed(3), tEnd: +(t1 + R.endPad).toFixed(3), onsetIdx: [idx[0], idx[idx.length - 1]], idx,
      shots: sc.shots, shotsApprox: sc.approx, conf: +conf.toFixed(3), level: conf >= 0.66 ? 'high' : conf >= 0.4 ? 'mid' : 'low', issues,
      alignScore: al ? al.score : null, included: al ? al.included.length : null,
    });
  }
  for (let k = 1; k < out.length; k++) if (out[k].tStart - out[k - 1].tEnd < R.splitWarn) { out[k].issues.push('可能和上一回合是同一回合被切開'); }
  return { rallies: out, gap, segs };
}
export { median };
