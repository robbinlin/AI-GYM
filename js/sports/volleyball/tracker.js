// 地面座標上的多目標追蹤：腳點反投影 → 等速 Kalman（量測雜訊取自 groundSigma，非等向、隨位置變化）
// → 馬氏距離門檻＋匈牙利法配對 → 斷掉的追蹤事後重新接回 → RTS 平滑 → 分隊、場外人員、每隊 6 人。
import { imageToGround, groundSigmaOf } from './calib.js';
import { hungarian } from './linalg.js';
import { inCourt } from './court.js';

export const TRACK_DEFAULTS = {
  pxSigma: 2.0,       // 腳點在影像上的雜訊（px）；乘上 groundSigma 得到地面量測共變異數
  floor: 0.05,        // 地面量測雜訊下限（m），框底與真正著地點的差
  q: 6.0,             // 加速度白雜訊的譜密度（m²/s³）
  gate: 13.8,         // 馬氏距離平方門檻（2 自由度，99.9%）
  confirmHits: 3,     // 未配對的偵測連續出現 N 次才成立新追蹤
  maxCoast: 1.0,      // 連續 M 秒沒有配對就結束
  vmax: 10,           // 速度上限（m/s），超過視為量測錯誤
  vAssoc: 7,          // 配對時，離上一次量測的距離上限用的速度（m/s，球員衝刺約 6–7 m/s）
  borderMisses: 2,
  hitWindow: 12,      // 最近幾次偵測裡，配到的次數少於 minHits 就結束追蹤（空推時撿到零星誤檢會漂走）
  minHits: 3,    // 最後一次量測在畫面邊緣、之後連續漏幾次就結束（走出畫面，不再空推，以免撿到誤檢漂走）
  footRel: 0.03,      // 腳點誤差和框高成比例的部分（框高的比例）
  dropNested: true,   // 丟掉同一人被切出的小框（框在大框裡、外觀相同）
  candMisses: 1,      // 候選追蹤（尚未成立）容許的連續漏檢次數
  closeGap: 10.0,      // 全域補空檔：同一側片段的最大時間空檔（秒）
  closeSpeed: 6.0,    // 全域補空檔：空檔期間的平均移動速度上限（m/s）
  closeMaxDist: 12.0,  // 全域補空檔：最大距離（m）
  closeRatio: 1.0,    // 全域補空檔：最佳配對的代價要小於其他候選的這個倍數才接（1 = 不檢查歧義；0.5–0.7 在實拍上留下太多片段，模擬的 ID 交換沒有差別）
  offCourtFrac: 0.5,  // 在場內時間少於這個比例 → 場外人員
  minShow: 1.0,       // 總長短於這個秒數的片段不顯示
  relinkGap: 3.0,     // 斷掉的追蹤在幾秒內可以接回
  borderGap: 15,      // 走出畫面邊緣再回來，幾秒內可以接回
  borderPx: 40,       // 腳點離影像邊緣幾 px 內算「在邊緣」
  courtMargin: 1.0,   // 判斷「進過球場」用的外擴距離
  perTeam: 6,
  overlapTol: 1.5,    // 同隊超過 6 人的時間短於此（秒）不算，視為同一人兩段追蹤的交接
};

// ---- 4 維 Kalman（狀態 [x, y, vx, vy]）----
function predict(s, P, dt, q) {
  const x = [s[0] + dt * s[2], s[1] + dt * s[3], s[2], s[3]];
  const d3 = q * dt * dt * dt / 3, d2 = q * dt * dt / 2, d1 = q * dt;
  // P' = F P Fᵀ + Q（F 是等速模型）
  const F = [[1, 0, dt, 0], [0, 1, 0, dt], [0, 0, 1, 0], [0, 0, 0, 1]];
  const FP = F.map(r => [0, 1, 2, 3].map(j => r[0] * P[0][j] + r[1] * P[1][j] + r[2] * P[2][j] + r[3] * P[3][j]));
  const Pn = FP.map(r => [0, 1, 2, 3].map(j => r[0] * F[j][0] + r[1] * F[j][1] + r[2] * F[j][2] + r[3] * F[j][3]));
  Pn[0][0] += d3; Pn[1][1] += d3; Pn[0][2] += d2; Pn[2][0] += d2; Pn[1][3] += d2; Pn[3][1] += d2; Pn[2][2] += d1; Pn[3][3] += d1;
  return { s: x, P: Pn };
}
function innovation(s, P, z, R) {
  const y = [z[0] - s[0], z[1] - s[1]];
  const S = [[P[0][0] + R[0][0], P[0][1] + R[0][1]], [P[1][0] + R[1][0], P[1][1] + R[1][1]]];
  const det = S[0][0] * S[1][1] - S[0][1] * S[1][0];
  const Si = [[S[1][1] / det, -S[0][1] / det], [-S[1][0] / det, S[0][0] / det]];
  const d2 = y[0] * (Si[0][0] * y[0] + Si[0][1] * y[1]) + y[1] * (Si[1][0] * y[0] + Si[1][1] * y[1]);
  return { y, S, Si, det, d2 };
}
function update(s, P, z, R) {
  const { y, Si } = innovation(s, P, z, R);
  // K = P Hᵀ S⁻¹（H 取前兩個分量）
  const K = [0, 1, 2, 3].map(i => [P[i][0] * Si[0][0] + P[i][1] * Si[1][0], P[i][0] * Si[0][1] + P[i][1] * Si[1][1]]);
  const sn = s.map((v, i) => v + K[i][0] * y[0] + K[i][1] * y[1]);
  const Pn = [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => P[i][j] - (K[i][0] * P[0][j] + K[i][1] * P[1][j])));
  for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) { const a = (Pn[i][j] + Pn[j][i]) / 2; Pn[i][j] = a; Pn[j][i] = a; }
  return { s: sn, P: Pn };
}
function inv4(M) {
  const A = M.map((r, i) => [...r, ...[0, 1, 2, 3].map(j => (i === j ? 1 : 0))]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c] || 1e-12;
    for (let k = 0; k < 8; k++) A[c][k] /= d;
    for (let r = 0; r < 4; r++) if (r !== c) { const f = A[r][c]; if (f) for (let k = 0; k < 8; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map(r => r.slice(4));
}
const mm4 = (A, B) => A.map(r => [0, 1, 2, 3].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j] + r[3] * B[3][j]));
const tr4 = (A) => [0, 1, 2, 3].map(j => A.map(r => r[j]));

/**
 * 對一串量測（依時間排序，{ t, z:[x,y], R }）做 Kalman 濾波＋RTS 平滑。
 * 回傳 { t, x, y, vx, vy, sxx, sxy, syy }（每個量測時刻一筆）。
 */
export function smoothMeasurements(meas, q = TRACK_DEFAULTS.q) {
  const n = meas.length;
  const fs = [], fP = [], ps = [], pP = [];
  let s = [meas[0].z[0], meas[0].z[1], 0, 0];
  let P = [[meas[0].R[0][0], meas[0].R[0][1], 0, 0], [meas[0].R[1][0], meas[0].R[1][1], 0, 0], [0, 0, 4, 0], [0, 0, 0, 4]];
  for (let i = 0; i < n; i++) {
    if (i > 0) { const pr = predict(s, P, Math.max(1e-3, meas[i].t - meas[i - 1].t), q); s = pr.s; P = pr.P; }
    ps.push(s); pP.push(P);
    const u = update(s, P, meas[i].z, meas[i].R);
    s = u.s; P = u.P;
    fs.push(s); fP.push(P);
  }
  const xs = fs.slice(), Ps = fP.slice();
  for (let i = n - 2; i >= 0; i--) {
    const dt = Math.max(1e-3, meas[i + 1].t - meas[i].t);
    const F = [[1, 0, dt, 0], [0, 1, 0, dt], [0, 0, 1, 0], [0, 0, 0, 1]];
    const C = mm4(mm4(fP[i], tr4(F)), inv4(pP[i + 1]));
    const dx = xs[i + 1].map((v, k) => v - ps[i + 1][k]);
    xs[i] = fs[i].map((v, r) => v + C[r][0] * dx[0] + C[r][1] * dx[1] + C[r][2] * dx[2] + C[r][3] * dx[3]);
    const dP = Ps[i + 1].map((row, r) => row.map((v, c) => v - pP[i + 1][r][c]));
    const CdPCt = mm4(mm4(C, dP), tr4(C));
    Ps[i] = fP[i].map((row, r) => row.map((v, c) => v + CdPCt[r][c]));
  }
  const out = { t: new Float64Array(n), x: new Float64Array(n), y: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n), sxx: new Float64Array(n), sxy: new Float64Array(n), syy: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    out.t[i] = meas[i].t; out.x[i] = xs[i][0]; out.y[i] = xs[i][1]; out.vx[i] = xs[i][2]; out.vy[i] = xs[i][3];
    out.sxx[i] = Ps[i][0][0]; out.sxy[i] = Ps[i][0][1]; out.syy[i] = Ps[i][1][1];
  }
  return out;
}

/** 把偵測框轉成地面量測：{ z:[x,y], R（2×2，m²）, box }。反投影失敗（地平線以上）回傳 null。 */
export function measurementOf(cam, box, P = TRACK_DEFAULTS) {
  const u = box.x + box.w / 2, v = box.y + box.h;
  const g = imageToGround(cam, u, v, 0);
  if (!g) return null;
  const gs = groundSigmaOf(cam, g[0], g[1]);
  // 腳點的像素誤差：固定部分＋和框高成比例的部分（框常切在腳上方或下方，實測中位數約 3–6% 框高）
  const s2 = P.pxSigma * P.pxSigma + (P.footRel * box.h) ** 2, f2 = P.floor * P.floor;
  const W = cam.width || 1280, H = cam.height || 720, m = P.borderPx ?? 40;
  const border = u < m || u > W - m || v > H - m;
  return { z: g, R: [[gs.cov[0][0] * s2 + f2, gs.cov[0][1] * s2], [gs.cov[1][0] * s2, gs.cov[1][1] * s2 + f2]], box, border };
}

/**
 * 追蹤。frames：[{ t, persons: [{x,y,w,h,score,hist?}] | null }]（null 表示該格沒有跑偵測）。
 * 回傳 { tracks: [...], params }。opts 是使用者修正：
 *   hideTracks: [id…]、mergeTracks: [[a, b]…]（把 b 併進 a）、teamOf: { id: 'A'|'B' }、names: { id: '…' }、
 *   restore: [id…]（把被標成場外人員或 extra 的追蹤救回）。
 */
export function trackPlayers(frames, cam, opts = {}, params = {}) {
  const P = { ...TRACK_DEFAULTS, ...params };
  const raw = runOnline(frames, cam, P);
  let list = relink(raw, P);
  // 依第一次量測的時間給穩定的 id（1 起算）
  list.sort((a, b) => a.meas[0].t - b.meas[0].t || a.meas[0].z[0] - b.meas[0].z[0]);
  list = list.map((m, i) => ({ id: i + 1, meas: m.meas, merged: [] }));
  // 使用者合併
  for (const [a, b] of opts.mergeTracks || []) {
    const A = list.find(x => x.id === a), Bt = list.find(x => x.id === b);
    if (!A || !Bt || A === Bt) continue;
    A.meas = [...A.meas, ...Bt.meas].sort((p, q) => p.t - q.t);
    A.merged.push(b, ...Bt.merged);
    list = list.filter(x => x !== Bt);
  }
  const tracks = list.map(m => finalizeTrack(m, P));
  assignFlags(tracks, P, opts);
  return { tracks, params: P };
}

function runOnline(frames, cam, P) {
  let live = [], done = [], uid = 0;
  for (let fi = 0; fi < frames.length; fi++) {
    const fr = frames[fi];
    if (!fr.persons) continue;
    const t = fr.t;
    const meas = (P.dropNested ? dropNested(fr.persons) : fr.persons).map(b => measurementOf(cam, b, P)).filter(Boolean);
    for (const tr of live) {
      const pr = predict(tr.s, tr.P, Math.max(1e-3, t - tr.t), P.q);
      tr.s = pr.s; tr.P = pr.P; tr.t = t;
    }
    const used = new Set();
    const assign = (group) => {
      if (!group.length) return;
      const freeIdx = meas.map((_, j) => j).filter(j => !used.has(j));
      if (!freeIdx.length) { for (const tr of group) tr.missed = true; return; }
      const cost = group.map(tr => freeIdx.map(j => {
        const m = meas[j];
        const inn = innovation(tr.s, tr.P, m.z, m.R);
        if (inn.d2 > P.gate) return Infinity;
        const last = tr.meas[tr.meas.length - 1];
        const dtm = t - last.t, dd = Math.hypot(m.z[0] - last.z[0], m.z[1] - last.z[1]);
        const sig = Math.sqrt(m.R[0][0] + m.R[1][1] + last.R[0][0] + last.R[1][1]);
        if (dd > P.vAssoc * dtm + 3 * sig) return Infinity;
        return inn.d2 + Math.log(inn.det);
      }));
      const a = hungarian(cost);
      group.forEach((tr, i) => {
        if (a[i] < 0) { tr.missed = true; return; }
        const j = freeIdx[a[i]], m = meas[j];
        used.add(j);
        const u = update(tr.s, tr.P, m.z, m.R);
        tr.s = u.s; tr.P = u.P; tr.missed = false;
        tr.meas.push({ t, z: m.z, R: m.R, h: m.box.h, hist: m.box.hist, border: m.border });
        tr.hits++; tr.lastHit = t;
      });
    };
    for (const tr of live) tr.missed = true;
    assign(live.filter(tr => tr.confirmed));
    assign(live.filter(tr => !tr.confirmed));
    for (const tr of live) {
      if (tr.missed) tr.misses++; else tr.misses = 0;
      if (!tr.confirmed && tr.hits >= P.confirmHits) tr.confirmed = true;
      tr.win = [...(tr.win || []), !tr.missed].slice(-P.hitWindow);
      const nh = tr.win.filter(Boolean).length;
      if (tr.win.length === P.hitWindow && nh >= Math.ceil(P.hitWindow * 2 / 3)) tr.lastGood = t;
    }
    const keep = [];
    for (const tr of live) {
      if (!tr.confirmed && tr.misses > P.candMisses) continue;   // 候選追蹤漏太多次就丟（偵測會閃爍，容許少量漏檢）
      if (tr.confirmed && t - tr.lastHit > P.maxCoast) { done.push(tr); continue; }
      if (tr.confirmed && tr.win.length === P.hitWindow && tr.win.filter(Boolean).length < P.minHits) {
        // 配對率太低：最後一段多半是零星誤檢，砍到最後一次配對率正常的時刻
        if (tr.lastGood != null) tr.meas = tr.meas.filter(m => m.t <= tr.lastGood);
        if (tr.meas.length >= P.confirmHits) done.push(tr);
        continue;
      }
      if (tr.confirmed && tr.misses >= P.borderMisses && tr.meas[tr.meas.length - 1].border) { done.push(tr); continue; }
      keep.push(tr);
    }
    live = keep;
    meas.forEach((m, j) => {
      if (used.has(j)) return;
      live.push({
        uid: uid++, s: [m.z[0], m.z[1], 0, 0], t, confirmed: false, hits: 1, misses: 0, lastHit: t,
        P: [[m.R[0][0], m.R[0][1], 0, 0], [m.R[1][0], m.R[1][1], 0, 0], [0, 0, 9, 0], [0, 0, 0, 9]],
        meas: [{ t, z: m.z, R: m.R, h: m.box.h, hist: m.box.hist, border: m.border }],
      });
    });
  }
  for (const tr of live) if (tr.confirmed) done.push(tr);
  return done.map(tr => ({ meas: tr.meas }));
}

// 斷掉的追蹤（遮擋、漏檢）事後接回：前一段結尾外推到後一段開頭，在不確定度內且外觀相近就接上
// 切框：一個框大半（≥ 80% 面積）落在另一個更大的框裡（偵測器把同一人切出上半身框）→ 丟掉小框
function dropNested(persons) {
  return persons.filter((a, i) => !persons.some((b, j) => {
    if (i === j || b.w * b.h <= a.w * a.h) return false;
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    // 上緣對齊、水平置中（同一人的上半身框）；遠處的人被近處的人框住時上緣通常不對齊，不丟
    // 而且外觀相同（兩框都有顏色直方圖、相似度 ≥ 0.9）；沒有直方圖就不丟
    return ix * iy >= 0.8 * a.w * a.h && a.h < 0.85 * b.h && a.hist && b.hist && histSim(a.hist, b.hist) >= 0.9;
  }));
}

// 全域補空檔：同一側的片段，依「前一段結尾 → 後一段開頭」的代價由小到大接起來。
// 門檻：不瞬移（距離 ≤ 1 m＋6 m/s×空檔，最多 12 m）、不過網、外觀相近（有直方圖時）、不和已接上的片段時間重疊。
// 片段的主要一側：離網 1 m 以上的樣本裡，某一側佔 80% 以上才算（否則 0）
function majorSide(seg) {
  let a = 0, b = 0;
  for (const x of seg.sm.x) { if (x < -1) a++; else if (x > 1) b++; }
  if (a + b < 3) return 0;
  return a >= 0.8 * (a + b) ? -1 : b >= 0.8 * (a + b) ? 1 : 0;
}
// 接起來之後，兩側都有 5% 以上的樣本離網 2.5 m 以上（明顯跨網）→ 不接
function wouldCross(a, b) {
  let l = 0, r = 0;
  for (const x of a.sm.x) { if (x < -2.5) l++; else if (x > 2.5) r++; }
  for (const x of b.sm.x) { if (x < -2.5) l++; else if (x > 2.5) r++; }
  return Math.min(l, r) > 0.05 * (a.sm.x.length + b.sm.x.length);
}
function gapClose(segs, P) {
  const side = (s, i) => Math.sign(s.sm.x[i]);
  const costOf = (a, b) => {
    const n = a.sm.t.length - 1, gap = b.sm.t[0] - a.sm.t[n];
    if (gap < -0.15 || gap > P.closeGap) return null;
    if (Math.abs(a.sm.x[n]) > 0.8 && Math.abs(b.sm.x[0]) > 0.8 && side(a, n) !== side(b, 0)) return null;
    // 整段大部分時間在哪一側（網前量測誤差大，只看端點不夠）：兩段的主要一側不同就不接
    if (majorSide(a) * majorSide(b) < 0 || wouldCross(a, b)) return null;
    const d = Math.hypot(b.sm.x[0] - a.sm.x[n], b.sm.y[0] - a.sm.y[n]);
    const allow = Math.min(P.closeMaxDist, 1.0 + P.closeSpeed * Math.max(0, gap));
    if (d > allow) return null;
    let c = d / allow + 0.05 * Math.max(0, gap);
    const ha = a.meas[a.meas.length - 1].hist, hb = b.meas[0].hist;
    if (ha && hb) { const sim = histSim(ha, hb); if (sim < 0.7) return null; c += 2 * (1 - sim); }
    return c;
  };
  for (;;) {
    const pairs = [];
    for (const a of segs) for (const b of segs) if (a !== b) { const c = costOf(a, b); if (c != null) pairs.push({ a, b, c }); }
    pairs.sort((x, y) => x.c - y.c);
    // 只接「沒有歧義」的：這一對的代價比 a 的其他後繼、b 的其他前驅都明顯小（< closeRatio 倍）
    const pick = pairs.find(p => pairs.every(q => q === p || (q.a !== p.a && q.b !== p.b) || p.c < P.closeRatio * q.c));
    if (!pick) break;
    pick.a.meas = mergeMeas(pick.a.meas, pick.b.meas);
    pick.a.sm = smoothMeasurements(pick.a.meas, P.q);
    segs.splice(segs.indexOf(pick.b), 1);
  }
}

function relink(list, P) {
  const segs = list.map(m => ({ meas: m.meas, sm: smoothMeasurements(m.meas, P.q) }));
  fuseDuplicates(segs, P);
  for (;;) {
    let best = null;
    for (const a of segs) {
      const ta = a.meas[a.meas.length - 1].t, n = a.sm.t.length - 1;
      for (const b of segs) {
        if (a === b) continue;
        const tb = b.meas[0].t, gap = tb - ta;
        if (gap <= 0 || gap > P.relinkGap) continue;
        const tau = Math.min(gap, 0.6);
        const px = a.sm.x[n] + a.sm.vx[n] * tau, py = a.sm.y[n] + a.sm.vy[n] * tau;
        const d = Math.hypot(b.sm.x[0] - px, b.sm.y[0] - py);
        // 球員在回合中不會換到網子另一側：兩端都離網 1 m 以上又在不同側的不接
        if (Math.abs(a.sm.x[n]) > 1 && Math.abs(b.sm.x[0]) > 1 && Math.sign(a.sm.x[n]) !== Math.sign(b.sm.x[0])) continue;
        // 允許的距離：位置不確定度＋這段時間可能跑的距離（約 2.5 m/s，最多 3 m；漏檢造成的空檔多半很短）
        const sig = Math.sqrt(a.sm.sxx[n] + a.sm.syy[n] + b.sm.sxx[0] + b.sm.syy[0]);
        const allow = 3 * sig + 0.5 + Math.min(3.0, 2.5 * Math.max(0, gap - 0.3));
        if (d > Math.min(allow, P.vmax * gap + 3 * sig)) continue;
        let c = d / allow;
        const ha = a.meas[a.meas.length - 1].hist, hb = b.meas[0].hist;
        if (ha && hb) { const sim = histSim(ha, hb); if (sim < 0.5) continue; c += (1 - sim); }
        if (!best || c < best.c) best = { a, b, c };
      }
    }
    if (!best) break;
    best.a.meas = [...best.a.meas, ...best.b.meas];
    best.a.sm = smoothMeasurements(best.a.meas, P.q);
    segs.splice(segs.indexOf(best.b), 1);
  }
  // 走出畫面再走回來（例如端線後方機位拍不到發球員）：結尾與開頭都在畫面邊緣、同一半場、
  // 相隔 ≤ borderGap 秒、距離 ≤ 6 m 的，依時間間隔由短到長接回
  for (;;) {
    let best = null;
    for (const a of segs) {
      const ea = a.meas[a.meas.length - 1];
      if (!ea.border) continue;
      for (const b of segs) {
        if (a === b) continue;
        const sb = b.meas[0];
        const gap = sb.t - ea.t;
        if (!sb.border || gap <= 0 || gap > P.borderGap) continue;
        if (Math.sign(ea.z[0]) !== Math.sign(sb.z[0])) continue;
        const d = Math.hypot(ea.z[0] - sb.z[0], ea.z[1] - sb.z[1]);
        if (d > 6) continue;
        if (!best || gap < best.gap) best = { a, b, gap };
      }
    }
    if (!best) break;
    best.a.meas = [...best.a.meas, ...best.b.meas];
    best.a.sm = smoothMeasurements(best.a.meas, P.q);
    segs.splice(segs.indexOf(best.b), 1);
  }
  if (P.closeGap > 0) { gapClose(segs, P); if (P.fuseAfterClose) fuseDuplicates(segs, P); }
  return segs.map(s => ({ meas: s.meas }));
}

// 重複追蹤：同一個人被兩條追蹤輪流拿走量測（遠處沿視線方向雜訊大時常見）。
// 時間重疊的部分，兩條的位置一直在不確定度內重合（中位數 < 0.6 m 且 80% 的時間 < 1.2 m）就合併。
// 真正的交錯只有短暫靠近，不會被合併。
function fuseDuplicates(segs, P) {
  for (let changed = true; changed;) {
    changed = false;
    let best = null;
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i], b = segs[j];
      const t0 = Math.max(a.sm.t[0], b.sm.t[0]), t1 = Math.min(a.sm.t[a.sm.t.length - 1], b.sm.t[b.sm.t.length - 1]);
      if (t1 - t0 < 0.25) continue;
      const ds = [];
      for (let t = t0; t <= t1 + 1e-9; t += 0.1) {
        const pa = interp(a.sm, t), pb = interp(b.sm, t);
        ds.push(Math.hypot(pa[0] - pb[0], pa[1] - pb[1]));
      }
      ds.sort((x, y) => x - y);
      const med = ds[ds.length >> 1], frac = ds.filter(d => d < 1.2).length / ds.length;
      // 外觀也很像（直方圖相似度 ≥ 0.9）時放寬：腳點誤差和框高成比例，遠處同一人的兩條追蹤可能一直差 1 m 左右
      const ha = a.meas[a.meas.length >> 1].hist, hb = b.meas[b.meas.length >> 1].hist;
      const same = ha && hb && histSim(ha, hb) >= 0.9;
      const ok = (med < 0.6 && frac >= 0.8) || (same && med < 1.0 && ds.filter(d => d < 1.6).length / ds.length >= 0.75);
      if (ok && (!best || med < best.med)) best = { a, b, med };
    }
    if (best) {
      best.a.meas = mergeMeas(best.a.meas, best.b.meas);
      best.a.sm = smoothMeasurements(best.a.meas, P.q);
      segs.splice(segs.indexOf(best.b), 1);
      changed = true;
    }
  }
}
// 合併兩串量測；同一時刻都有量測時，用資訊矩陣加權平均成一筆
function mergeMeas(A, B) {
  const all = [...A, ...B].sort((p, q) => p.t - q.t);
  const out = [];
  for (const m of all) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.t - m.t) < 1e-6) {
      const Ia = inv2(prev.R), Ib = inv2(m.R);
      const I = [[Ia[0][0] + Ib[0][0], Ia[0][1] + Ib[0][1]], [Ia[1][0] + Ib[1][0], Ia[1][1] + Ib[1][1]]];
      const R = inv2(I);
      const ya = [Ia[0][0] * prev.z[0] + Ia[0][1] * prev.z[1], Ia[1][0] * prev.z[0] + Ia[1][1] * prev.z[1]];
      const yb = [Ib[0][0] * m.z[0] + Ib[0][1] * m.z[1], Ib[1][0] * m.z[0] + Ib[1][1] * m.z[1]];
      const z = [R[0][0] * (ya[0] + yb[0]) + R[0][1] * (ya[1] + yb[1]), R[1][0] * (ya[0] + yb[0]) + R[1][1] * (ya[1] + yb[1])];
      out[out.length - 1] = { ...prev, z, R };
    } else out.push(m);
  }
  return out;
}
function inv2(M) { const d = M[0][0] * M[1][1] - M[0][1] * M[1][0]; return [[M[1][1] / d, -M[0][1] / d], [-M[1][0] / d, M[0][0] / d]]; }
function interp(sm, t) {
  const n = sm.t.length;
  if (t <= sm.t[0]) return [sm.x[0], sm.y[0]];
  if (t >= sm.t[n - 1]) return [sm.x[n - 1], sm.y[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (sm.t[m] <= t) lo = m; else hi = m; }
  const a = (t - sm.t[lo]) / ((sm.t[hi] - sm.t[lo]) || 1);
  return [sm.x[lo] + a * (sm.x[hi] - sm.x[lo]), sm.y[lo] + a * (sm.y[hi] - sm.y[lo])];
}

function histSim(a, b) {   // Bhattacharyya 係數
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { na += a[i]; nb += b[i]; }
  for (let i = 0; i < a.length; i++) s += Math.sqrt((a[i] / (na || 1)) * (b[i] / (nb || 1)));
  return s;
}

function finalizeTrack(m, P) {
  const sm = smoothMeasurements(m.meas, P.q);
  const n = sm.t.length;
  let inCourtTime = 0, aTime = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const dt = i < n - 1 ? sm.t[i + 1] - sm.t[i] : (n > 1 ? sm.t[i] - sm.t[i - 1] : 0.08);
    if (inCourt(sm.x[i], sm.y[i], P.courtMargin)) inCourtTime += dt;
    if (sm.x[i] < 0) aTime += dt;
    total += dt;
  }
  const teamAuto = aTime >= total / 2 ? 'A' : 'B';
  // 場外人員：在場內（含外擴）的時間不到一半（裁判、教練、檢球員；發球員只有發球前後幾秒在場外）
  const mx = sm.x.reduce((a, b) => a + b, 0) / n, my = sm.y.reduce((a, b) => a + b, 0) / n;
  const offCourt = inCourtTime === 0 || inCourtTime < P.offCourtFrac * total || Math.abs(mx) > 11 || Math.abs(my) > 6.5;
  // 太短的片段（接不上任何人）：不顯示，使用者可以 restore
  const short = total < P.minShow;
  return { id: m.id, merged: m.merged, ...sm, n, maxGap: P.maxCoast + 0.25, start: sm.t[0], end: sm.t[n - 1], inCourtTime, total, teamAuto, team: teamAuto, offCourt, short, extra: false, hidden: false, name: '', meas: m.meas };
}

// 每隊最多 6 人：依在場時間排序，逐一加入；加入後同隊同時存在超過 6 條的時間超過 overlapTol 的，標成 extra
function assignFlags(tracks, P, opts) {
  const teamOf = opts.teamOf || {}, names = opts.names || {};
  const hide = new Set(opts.hideTracks || []), restore = new Set(opts.restore || []);
  for (const tr of tracks) {
    if (teamOf[tr.id]) tr.team = teamOf[tr.id];
    if (names[tr.id]) tr.name = names[tr.id];
  }
  for (const team of ['A', 'B']) {
    const cand = tracks.filter(t => t.team === team && ((!t.offCourt && !t.short) || restore.has(t.id))).sort((a, b) => b.inCourtTime - a.inCourtTime || a.id - b.id);
    const accepted = [];
    for (const tr of cand) {
      if (restore.has(tr.id)) { accepted.push(tr); continue; }
      // 加入後同隊同時超過 6 條的總時間；短暫重疊（同一人的兩段追蹤交接）不算
      const ev = [];
      for (const a of [...accepted, tr]) { ev.push([a.start, 1], [a.end, -1]); }
      ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      let c = 0, over = 0, tPrev = ev.length ? ev[0][0] : 0;
      for (const [te, d] of ev) { if (c > P.perTeam) over += te - tPrev; c += d; tPrev = te; }
      if (over > P.overlapTol) { tr.extra = true; continue; }
      // 短暫重疊（交接）：把這條在「同隊超過 6 條」時段裡的樣本剪掉，保證任何時刻同隊最多 6 條可見
      trimOver(tr, accepted, P.perTeam);
      if (tr.t.length) accepted.push(tr); else tr.extra = true;
    }
  }
  for (const tr of tracks) {
    tr.hidden = hide.has(tr.id);
    tr.restored = restore.has(tr.id);
    tr.visible = !tr.hidden && (tr.restored || (!tr.offCourt && !tr.extra && !tr.short));
  }
}

function trimOver(tr, others, cap) {
  const busy = (t) => others.filter(o => trackAt(o, t, 0.3)).length >= cap;
  const keep = tr.t.map(t => !busy(t) && !busy(t - 0.3) && !busy(t + 0.3));
  const n = tr.t.length;
  // 剪掉的區段記成 holes：trackAt 在洞裡一律回傳 null（不內插、不延伸）
  tr.holes = tr.holes || [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) continue;
    let j = i; while (j + 1 < n && !keep[j + 1]) j++;
    tr.holes.push([i > 0 ? tr.t[i - 1] : -Infinity, j + 1 < n ? tr.t[j + 1] : Infinity]);
    i = j;
  }
  for (const k of Object.keys(tr)) if (Array.isArray(tr[k]) && tr[k].length === n && k !== 'meas') tr[k] = tr[k].filter((_, i) => keep[i]);
  tr.n = tr.t.length;
  if (tr.n) { tr.start = tr.t[0]; tr.end = tr.t[tr.n - 1]; }
}

/** 追蹤在時刻 t 的位置（兩個平滑樣本之間線性內插）；超出追蹤時間範圍或落在長空檔裡（超過 pad 秒）回傳 null。 */
export function trackAt(tr, t, pad = 0) {
  const n = tr.n;
  if (t < tr.start - pad || t > tr.end + pad) return null;
  if (tr.holes && tr.holes.some(h => t > h[0] && t < h[1])) return null;
  if (t <= tr.start) return [tr.x[0], tr.y[0]];
  if (t >= tr.end) return [tr.x[n - 1], tr.y[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tr.t[m] <= t) lo = m; else hi = m; }
  // 接回的長空檔（例如走出畫面）裡沒有位置，不內插
  if (tr.t[hi] - tr.t[lo] > (tr.maxGap ?? Infinity)) {
    if (t - tr.t[lo] <= pad) return [tr.x[lo], tr.y[lo]];
    if (tr.t[hi] - t <= pad) return [tr.x[hi], tr.y[hi]];
    return null;
  }
  const a = (t - tr.t[lo]) / ((tr.t[hi] - tr.t[lo]) || 1);
  return [tr.x[lo] + a * (tr.x[hi] - tr.x[lo]), tr.y[lo] + a * (tr.y[hi] - tr.y[lo])];
}

/** 時刻 t 所有可見追蹤的位置：[{ id, team, x, y }]。 */
/**
 * 事件證據用的球員：可見的追蹤，再加上「只因為大部分時間在場外而隱藏」的追蹤此刻在場內或發球區
 * （|x| ≤ 13 m、|y| ≤ 5 m）的那一刻：短片段裡發球員多半在端線後，會被當成場外人員隱藏，
 * 但他就是發球的人。這些不會變成可見的追蹤，只在判斷觸球者與發球時當候選。隊伍依此刻在哪一側。
 */
export const SERVICE_ZONE = { xMax: 13, yMax: 5 };
export function evidencePlayersAt(tracks, t, pad = 0.3) {
  const out = playersAt(tracks, t, pad);
  for (const tr of tracks) {
    if (tr.visible || !tr.offCourt || tr.short || tr.extra || tr.hidden) continue;
    const p = trackAt(tr, t, pad);
    if (!p) continue;
    if (Math.abs(p[0]) <= SERVICE_ZONE.xMax && Math.abs(p[1]) <= SERVICE_ZONE.yMax) out.push({ id: tr.id, team: p[0] < 0 ? 'A' : 'B', x: p[0], y: p[1], serviceZone: true });
  }
  return out;
}

export function playersAt(tracks, t, pad = 0.3) {
  const out = [];
  for (const tr of tracks) {
    if (!tr.visible) continue;
    const p = trackAt(tr, t, pad);
    if (p) out.push({ id: tr.id, team: tr.team, x: p[0], y: p[1] });
  }
  return out;
}
