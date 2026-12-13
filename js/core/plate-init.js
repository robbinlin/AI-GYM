// 槓片初始化：從預掃抽樣的幾格畫面自動找槓片，或把手動圓圈貼齊邊緣。純函式（不碰 DOM）。
// prep 需要：{ W, H, bodyH, samples: [{ t, lm, gray }], hi?, exercise?, side? }
import { rimPolarity, detectPlates, measureEllipse } from './plate.js';
import { makeTemplate, matchTemplate } from './ncc.js';
import { wristCenter, analyzeView, SIDE_INDEX } from './pose-metrics.js';
import { median } from './signal.js';

/**
 * 「跟著槓鈴一起動」的身體參考點。
 * 背蹲舉時槓鈴架在肩上，而且手常被槓片擋住、手腕關節點會亂飄，所以用靠近鏡頭那一側的肩膀；
 * 其他動作（臥推、硬舉）槓鈴握在手上，用手腕。
 */
export function barAnchor(lm, exercise, side) {
  if (exercise === 'squat' && side) { const p = lm[SIDE_INDEX[side].sh]; return { x: p[0], y: p[1] }; }
  return wristCenter(lm);
}

export function anchorOf(prep) {
  const withPose = prep.samples.filter(s => s.lm);
  const side = prep.side ?? analyzeView(withPose)?.side ?? 'L';
  const ex = prep.exercise ?? 'squat';
  return lm => barAnchor(lm, ex, side);
}

/** 用參考點的位移當提示，把某一格的槓片位置搬到另一格。 */
export function relocate(prep, from, plate, to, anchor = anchorOf(prep)) {
  const { W, H } = prep;
  if (!from.lm || !to.lm) return null;
  const a = anchor(from.lm), b = anchor(to.lm);
  const tpl = makeTemplate(from.gray, W, H, plate.cx, plate.cy, plate.r);
  const px = plate.cx + (b.x - a.x), py = plate.cy + (b.y - a.y);
  const m = matchTemplate(to.gray, W, H, tpl, px - tpl.ox, py - tpl.oy, Math.max(18, plate.r * 0.7));
  if (!(m.score >= 0.5)) return null;
  let cx = m.x + tpl.ox, cy = m.y + tpl.oy;
  const c = detectPlates(to.gray, W, H, { hint: { x: cx, y: cy }, hintReach: plate.r * 0.3, hintSigma: plate.r * 0.2, rMin: plate.r * 0.92, rMax: plate.r * 1.08, minCover: 0.45 })[0];
  if (c && Math.hypot(c.cx - cx, c.cy - cy) <= plate.r * 0.15) { cx = c.cx; cy = c.cy; }
  return { ...plate, cx, cy, score: m.score };
}

/**
 * 自動找槓片：跨畫面一致性。
 *   1. 每一格抽樣畫面各自找圓。只看「和另一格相比會動的邊緣」，靜止的器材與牆上的圓形物體先被消掉。
 *   2. 把每個圓換成「相對身體參考點的位置」。真正的槓片跟著槓鈴走，在每一格的相對位置與半徑都差不多；
 *      碰巧像圓的東西（肩膀、頭、背景）則每一格都不一樣。
 *   3. 取支持格數最多的一群；格數不夠就當作找不到（寧可請使用者手動對位，也不要給錯的比例尺）。
 * prep.hi（可省略）：{ W, H, k, grays[] } 是同一批畫面的較高解析度版本（k = 高解析 ÷ 分析解析）。偵測用高解析，回傳值換回分析解析度。
 */
export function autoPlate(prep, opts = {}) {
  const { samples, bodyH } = prep;
  const hi = prep.hi ?? { W: prep.W, H: prep.H, k: 1, grays: samples.map(s => s.gray) };
  const k = hi.k, bh = bodyH * k;
  const idx = samples.map((s, i) => i).filter(i => samples[i].lm);
  if (idx.length < 4 || !(bh > 0)) return null;
  const anchor = anchorOf(prep);
  const A = {};
  for (const i of idx) { const a = anchor(samples[i].lm); A[i] = { x: a.x * k, y: a.y * k }; }
  // 1. 逐格找圓
  const all = [];
  for (const i of idx) {
    let j = -1, far = 0;
    for (const q of idx) { const d = Math.hypot(A[q].x - A[i].x, A[q].y - A[i].y); if (d > far) { far = d; j = q; } }
    const moving = far > bh * 0.08;
    if (!moving && !opts.allowStatic) continue; // 畫面裡槓鈴幾乎沒動，無法區分靜止物體
    const cands = detectPlates(hi.grays[i], hi.W, hi.H, {
      rMin: bh * 0.1, rMax: bh * 0.34, hint: A[i], hintReach: bh * 0.55, hintSigma: bh * 0.3,
      ref: moving ? hi.grays[j] : undefined, minCover: 0.5, fill: 0.4, maxCandidates: 6, peakCount: 30,
    });
    for (const c of cands) all.push({ i, cx: c.cx, cy: c.cy, r: c.r, rings: c.rings, coverage: c.coverage, dx: c.cx - A[i].x, dy: c.cy - A[i].y });
  }
  if (opts.debug) for (const i of idx) console.log(`   s${i}`, all.filter(c => c.i === i).map(c => `(${c.dx.toFixed(0)},${c.dy.toFixed(0)})r${c.r.toFixed(0)}c${c.coverage.toFixed(2)}`).join(' '));
  if (!all.length) return null;
  // 2. 分群：以每個候選為種子，找其他格裡半徑與相對位置相近的圓（每格最多一個）
  const collect = (r0, dx0, dy0, rTol, dTol) => {
    const by = new Map();
    for (const c of all) {
      if (Math.abs(c.r - r0) / r0 > rTol || Math.hypot(c.dx - dx0, c.dy - dy0) > dTol * r0) continue;
      const cur = by.get(c.i);
      if (!cur || c.coverage > cur.coverage) by.set(c.i, c);
    }
    return [...by.values()];
  };
  let best = null;
  for (const seed of all) {
    let m = collect(seed.r, seed.dx, seed.dy, 0.16, 0.45);
    if (m.length < 3) continue;
    const r1 = median(m.map(c => c.r)), dx1 = median(m.map(c => c.dx)), dy1 = median(m.map(c => c.dy));
    m = collect(r1, dx1, dy1, 0.15, 0.42);
    const cov = m.reduce((s, c) => s + c.coverage, 0) / Math.max(1, m.length);
    // 近側槓片比遠側的大；兩群都成立時偏好大的
    const score = m.length * cov * Math.sqrt(r1 / bh);
    if (!best || score > best.score) best = { members: m, r: r1, dx: dx1, dy: dy1, cov, score };
  }
  const need = Math.max(4, Math.ceil(idx.length * 0.5));
  if (opts.debug && best) console.log(`   best cluster: n=${best.members.length}/${idx.length} need=${need} r=${best.r.toFixed(1)} off=(${best.dx.toFixed(0)},${best.dy.toFixed(0)}) cov=${best.cov.toFixed(2)}`);
  if (!best || best.members.length < need || best.cov < 0.6) return null;
  // 半徑取「外圈最完整的那一半」的中位數：邊緣不完整的那幾格，半徑常被旁邊的東西帶偏
  {
    const byCov = best.members.slice().sort((a, b) => b.coverage - a.coverage);
    best.r = median(byCov.slice(0, Math.max(3, Math.ceil(byCov.length / 2))).map(c => c.r));
  }
  if (best.r > bh * 0.34) return null;
  // 3. 以最早有支持的那一格當起點，在那裡用一致的半徑再貼一次邊緣
  best.members.sort((a, b) => a.i - b.i);
  const first = best.members[0];
  let c0 = { cx: first.cx, cy: first.cy, r: best.r, rings: [best.r] };
  const fine = detectPlates(hi.grays[first.i], hi.W, hi.H, { hint: { x: first.cx, y: first.cy }, hintReach: best.r * 0.25, hintSigma: best.r * 0.2, rMin: best.r * 0.93, rMax: best.r * 1.07, minCover: 0.45, fill: 0.35 })[0];
  if (fine && Math.hypot(fine.cx - first.cx, fine.cy - first.cy) <= best.r * 0.2 && fine.r <= bh * 0.34) c0 = { cx: fine.cx, cy: fine.cy, r: fine.r, rings: fine.rings };
  let plate = { cx: c0.cx / k, cy: c0.cy / k, r: c0.r / k, rings: c0.rings.map(r => r / k) };
  const found = {};
  for (const m of best.members) found[m.i] = { cx: m.cx / k, cy: m.cy / k, r: plate.r, rings: [plate.r] };
  let at = first.i;
  found[at] = plate;
  // 再一格一格往前搬到最早的抽樣畫面，分析就能從頭開始
  for (let i = at - 1; i >= 0; i--) {
    const moved = relocate(prep, samples[at], plate, samples[i], anchor);
    if (!moved) break;
    plate = { cx: moved.cx, cy: moved.cy, r: plate.r, rings: plate.rings };
    at = i; found[i] = plate;
  }
  const out = { ...plate, sampleIndex: at, confident: true, perSample: found, support: best.members.length, sampled: idx.length, coverage: best.cov };
  // 鏡頭偏斜時槓片是橢圓：量出來，比例尺改用垂直半徑
  out.ellipse = plateEllipseRobust(prep, at, out);
  return out;
}

/**
 * 量這一格槓片的橢圓（鏡頭偏斜時）。通過檢查才回傳，否則 null。座標為分析解析度。
 * 檢查：整圈夠完整、比正圓明顯更吻合、垂直半徑和原本的圓差不多（避免抓到別的東西）。
 */
export function plateEllipse(prep, sampleIndex, circle) {
  const hi = prep.hi ?? { W: prep.W, H: prep.H, k: 1, grays: prep.samples.map(s => s.gray) };
  const k = hi.k, g = hi.grays[sampleIndex];
  if (!g) return null;
  let e = null;
  try { e = measureEllipse(g, hi.W, hi.H, { cx: circle.cx * k, cy: circle.cy * k, r: circle.r * k }); } catch { e = null; }
  if (!e || !e.isEllipse) return null;
  const rel = e.b / (circle.r * k);
  if (e.coverage < 0.7 || e.gain < 1.15 || rel < 0.9 || rel > 1.25) return null;
  if (Math.hypot(e.cx - circle.cx * k, e.cy - circle.cy * k) > circle.r * k * 0.2) return null;
  return { cx: e.cx / k, cy: e.cy / k, a: e.a / k, b: e.b / k, q: e.q, yawDeg: e.yawDeg, tilt: e.tilt, coverage: e.coverage };
}

/**
 * 同上，但圓圈本身不夠準時（斜拍時，跨畫面共識出來的圓常比槓片大一點）先貼齊邊緣再量一次。
 * 只接受垂直半徑和原本的圓差不多的結果。
 */
export function plateEllipseRobust(prep, sampleIndex, circle) {
  const direct = plateEllipse(prep, sampleIndex, circle);
  if (direct) return direct;
  const snap = snapManual(prep, sampleIndex, circle);
  const e = snap.ellipse;
  if (!e) return null;
  const rel = e.b / circle.r;
  if (rel < 0.8 || rel > 1.12 || Math.hypot(e.cx - circle.cx, e.cy - circle.cy) > circle.r * 0.25) return null;
  return e;
}

/**
 * 手動對位後，試著把圓貼齊真正的槓片邊緣。
 * 回傳 { cx, cy, r, rings, snapped, coverage, ellipse }；snapped 為 false 表示圓圈附近找不到清楚的圓形邊緣。
 * ellipse 不是 null 時，表示槓片在畫面上是橢圓（鏡頭偏斜）：{ cx, cy, a（水平半徑）, b（垂直半徑）, q, yawDeg }。
 */
export function snapManual(prep, sampleIndex, circle) {
  const hi = prep.hi ?? { W: prep.W, H: prep.H, k: 1, grays: prep.samples.map(s => s.gray) };
  const k = hi.k, g = hi.grays[sampleIndex];
  const c0 = { cx: circle.cx * k, cy: circle.cy * k, r: circle.r * k };
  const cands = detectPlates(g, hi.W, hi.H, { hint: { x: c0.cx, y: c0.cy }, hintReach: c0.r * 0.5, hintSigma: c0.r * 0.3, rMin: c0.r * 0.78, rMax: c0.r * 1.28, minCover: 0.4, fill: 0.35 });
  const c = cands[0];
  if (c && Math.hypot(c.cx - c0.cx, c.cy - c0.cy) <= c0.r * 0.35) {
    const out = { cx: c.cx / k, cy: c.cy / k, r: c.r / k, rings: c.rings.map(r => r / k), snapped: true, coverage: c.coverage };
    out.ellipse = plateEllipse(prep, sampleIndex, out);
    return out;
  }
  // 圓形偵測沒對上時，橢圓可能對得上（槓片被壓得比較扁）
  const ell = plateEllipse(prep, sampleIndex, circle);
  if (ell) return { cx: ell.cx, cy: ell.cy, r: (ell.a + ell.b) / 2, rings: [(ell.a + ell.b) / 2], snapped: true, coverage: ell.coverage, ellipse: ell };
  return { cx: circle.cx, cy: circle.cy, r: circle.r, rings: [circle.r], snapped: false, coverage: 0, ellipse: null };
}

/** 在點擊位置附近，找一格「畫面和這一格差最多」的抽樣畫面當對照（槓鈴在動，背景不動）。差太少回傳 -1。 */
function motionRef(hi, sampleIndex, p, reach) {
  const g = hi.grays[sampleIndex], W = hi.W, H = hi.H;
  const x0 = Math.max(0, Math.round(p.x - reach)), x1 = Math.min(W - 1, Math.round(p.x + reach));
  const y0 = Math.max(0, Math.round(p.y - reach)), y1 = Math.min(H - 1, Math.round(p.y + reach));
  let best = -1, bestD = 0;
  for (let j = 0; j < hi.grays.length; j++) {
    if (j === sampleIndex) continue;
    const q = hi.grays[j];
    let d = 0, n = 0;
    for (let y = y0; y <= y1; y += 3) for (let x = x0; x <= x1; x += 3) { d += Math.abs(g[y * W + x] - q[y * W + x]); n++; }
    d /= Math.max(1, n);
    if (d > bestD) { bestD = d; best = j; }
  }
  return bestD >= 6 ? best : -1;
}

/**
 * 使用者在槓片上點一下（不用先把圓圈拖到大約的位置）：在附近找一顆「包含這個點」的圓。
 * pt 是分析解析度的座標，點在槓片中心附近最可靠。回傳和 snapManual 相同的格式；找不到回傳 null。
 * 選圓的依據：邊緣完整度 × 邊緣內外明暗一致（整片的東西才會一致）× 點擊位置離圓心多近。
 */
export function findAtTap(prep, sampleIndex, pt, opts = {}) {
  const hi = prep.hi ?? { W: prep.W, H: prep.H, k: 1, grays: prep.samples.map(s => s.gray) };
  const k = hi.k, g = hi.grays[sampleIndex];
  const p = { x: pt.x * k, y: pt.y * k };
  const m = Math.min(hi.W, hi.H);
  const refIdx = opts.useMotion === false ? -1 : motionRef(hi, sampleIndex, p, m * 0.2);
  const pool = [];
  // 大小未知：分兩個尺度找（偵測會把影像縮到外徑上限約 44 px，小槓片要用小的上限才看得清楚）
  for (const [rMin, rMax] of [[m * 0.035, m * 0.12], [m * 0.09, m * 0.3]]) {
    const cands = detectPlates(g, hi.W, hi.H, { hint: p, hintReach: rMax * 1.05, hintSigma: rMax * 0.7, rMin, rMax, minCover: 0.5, fill: 0.4, maxCandidates: 8, peakCount: 30, ref: refIdx >= 0 ? hi.grays[refIdx] : undefined });
    for (const c of cands) {
      const d = Math.hypot(c.cx - p.x, c.cy - p.y) / c.r;
      if (d > 0.95) continue; // 點擊位置必須在圓裡面
      const pol = rimPolarity(g, hi.W, hi.H, c.cx, c.cy, c.r);
      if (pol.n < 27) continue; // 有四分之一以上超出畫面的不要
      const score = c.coverage * (0.25 + pol.polarity) * Math.exp(-(d * d) / (2 * 0.5 * 0.5));
      pool.push({ ...c, score, pol: pol.polarity, d });
    }
  }
  if (!pool.length) return null;
  pool.sort((a, b) => b.score - a.score);
  if (opts.debug) console.log(pool.slice(0, 5).map(c => `(${(c.cx / k).toFixed(0)},${(c.cy / k).toFixed(0)}) r${(c.r / k).toFixed(0)} cov${c.coverage.toFixed(2)} pol${c.pol.toFixed(2)} d${c.d.toFixed(2)} s${c.score.toFixed(3)}`).join(' | '));
  const best = pool[0];
  const rough = { cx: best.cx / k, cy: best.cy / k, r: best.r / k };
  const snapped = snapManual(prep, sampleIndex, rough);
  if (snapped.snapped) return snapped;
  const out = { ...rough, rings: best.rings.map(r => r / k), snapped: true, coverage: best.coverage };
  out.ellipse = plateEllipse(prep, sampleIndex, out);
  return out;
}
