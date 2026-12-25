// 球拍聲／落桌聲的分類（規格 7.3 第 3 步）。不同球拍、球桌、麥克風的聲音差很多，所以不用固定門檻：
// 用這支影片自己的尖峰做兩群分群（固定亂數種子的 k-means），再用結構決定哪一群是球拍：
// 回合的第一聲是球拍（發球），接著連續兩聲球桌（發球：拍 → 自己桌面 → 對方桌面），之後兩種聲音交替。
// 分群的分離度（輪廓係數）與「相鄰兩聲不同類」的比例都過門檻才可以用；否則所有 kind 為 null。
import { rng } from '../../shared/rng.js';

export const KIND_DEFAULTS = {
  silMin: 0.4,      // 輪廓係數門檻（暫定，由模擬決定；見 TEST_REPORT）
  altMin: 0.7,      // 相鄰兩聲不同類的比例門檻（暫定）
  minOnsets: 12,    // 尖峰太少不分類
  silSample: 600,   // 算輪廓係數最多取幾個點
  iters: 30,
  seed: 20260101,
};

const d2 = (a, b) => { let s = 0; for (let k = 0; k < a.length; k++) { const d = a[k] - b[k]; s += d * d; } return s; };

/** 每一維標準化（z 分數）。 */
function standardize(X) {
  const D = X[0].length, n = X.length;
  const mu = new Array(D).fill(0), sd = new Array(D).fill(0);
  for (const x of X) for (let k = 0; k < D; k++) mu[k] += x[k] / n;
  for (const x of X) for (let k = 0; k < D; k++) sd[k] += (x[k] - mu[k]) ** 2 / n;
  for (let k = 0; k < D; k++) sd[k] = Math.sqrt(sd[k]) || 1;
  return X.map(x => x.map((v, k) => (v - mu[k]) / sd[k]));
}

/** 兩群 k-means（k-means++ 起始，固定種子）。回傳每個點的群（0／1）。 */
export function kmeans2(X, opts = {}) {
  const o = { ...KIND_DEFAULTS, ...opts };
  const rand = rng(o.seed);
  const n = X.length;
  const c0 = X[Math.floor(rand() * n)];
  const dist = X.map(x => d2(x, c0));
  const tot = dist.reduce((a, b) => a + b, 0);
  let r = rand() * tot, j = 0;
  while (j < n - 1 && r > dist[j]) { r -= dist[j]; j++; }
  let C = [c0.slice(), X[j].slice()];
  let lab = new Array(n).fill(0);
  for (let it = 0; it < o.iters; it++) {
    let changed = false;
    for (let i = 0; i < n; i++) { const l = d2(X[i], C[0]) <= d2(X[i], C[1]) ? 0 : 1; if (l !== lab[i]) { lab[i] = l; changed = true; } }
    const D = X[0].length;
    const S = [new Array(D).fill(0), new Array(D).fill(0)], cnt = [0, 0];
    for (let i = 0; i < n; i++) { cnt[lab[i]]++; for (let k = 0; k < D; k++) S[lab[i]][k] += X[i][k]; }
    if (!cnt[0] || !cnt[1]) break;
    C = S.map((s, c) => s.map(v => v / cnt[c]));
    if (!changed && it > 0) break;
  }
  return lab;
}

/** 輪廓係數（平均）。點太多時固定抽樣。 */
export function silhouette(X, lab, opts = {}) {
  const o = { ...KIND_DEFAULTS, ...opts };
  const n = X.length;
  if (n < 4 || !lab.includes(0) || !lab.includes(1)) return 0;
  let idx = [...Array(n).keys()];
  if (n > o.silSample) { const rand = rng(o.seed + 1); idx = idx.map(i => [rand(), i]).sort((a, b) => a[0] - b[0]).slice(0, o.silSample).map(p => p[1]); }
  let s = 0;
  for (const i of idx) {
    let a = 0, na = 0, b = 0, nb = 0;
    for (const j of idx) { if (i === j) continue; const d = Math.sqrt(d2(X[i], X[j])); if (lab[j] === lab[i]) { a += d; na++; } else { b += d; nb++; } }
    if (!na || !nb) continue;
    a /= na; b /= nb;
    s += (b - a) / Math.max(a, b, 1e-12);
  }
  return s / idx.length;
}

/**
 * 分類。onsets：[{ t, feat }]；groups：初步分段（每段是尖峰索引的陣列，由 rally.js 的 roughSegments 給）。
 * 回傳 { kinds: ['racket'|'table'|null…], usable, silhouette, alternation, reason }。
 */
export function classifyKinds(onsets, groups, opts = {}) {
  const o = { ...KIND_DEFAULTS, ...opts };
  const none = (reason, extra = {}) => ({ kinds: onsets.map(() => null), usable: false, silhouette: 0, alternation: 0, reason, ...extra });
  if (o.kindsUsable === false) return none('rate');
  const ok = onsets.map((x, i) => (x.feat && x.feat.every(Number.isFinite) ? i : -1)).filter(i => i >= 0);
  if (ok.length < o.minOnsets) return none('few');
  const X = standardize(ok.map(i => onsets[i].feat));
  const labIn = kmeans2(X, o);
  const sil = silhouette(X, labIn, o);
  const lab = new Array(onsets.length).fill(-1);
  ok.forEach((i, k) => { lab[i] = labIn[k]; });
  // 哪一群是球拍：每段的第一聲投票；「拍、桌、桌」開頭加一票
  const vote = [0, 0];
  for (const g of groups) {
    const ls = g.map(i => lab[i]).filter(l => l >= 0);
    if (ls.length < 2) continue;
    vote[ls[0]] += 1;
    if (ls.length >= 3 && ls[1] === ls[2] && ls[1] !== ls[0]) vote[ls[0]] += 1;
  }
  const racket = vote[1] > vote[0] ? 1 : 0;
  // 交替程度（段內相鄰兩聲不同類的比例）
  let diff = 0, pairs = 0;
  for (const g of groups) for (let k = 1; k < g.length; k++) { const a = lab[g[k - 1]], b = lab[g[k]]; if (a < 0 || b < 0) continue; pairs++; if (a !== b) diff++; }
  const alternation = pairs ? diff / pairs : 0;
  const kinds = lab.map(l => (l < 0 ? null : l === racket ? 'racket' : 'table'));
  // 交替程度先用粗分段算一個（含發球前拍球與回合後彈跳，偏低）；analyzeOnsets 會在切好回合之後用 rallyAlternation 重算再決定能不能用
  if (sil < o.silMin) return none('overlap', { silhouette: sil, alternation, rawKinds: kinds });
  return { kinds, usable: true, silhouette: sil, alternation, reason: null, rawKinds: kinds };
}

/**
 * 切好回合之後的交替程度：回合內相鄰兩聲不同類的比例，不算發球的「桌、桌」（第 2、3 聲）。
 * rallies：[{ idx: [尖峰索引…] }]。
 */
export function rallyAlternation(rallies, kinds) {
  let diff = 0, pairs = 0;
  for (const r of rallies) for (let k = 1; k < r.idx.length; k++) {
    if (k === 2) continue;
    const a = kinds[r.idx[k - 1]], b = kinds[r.idx[k]];
    if (a == null || b == null) continue;
    pairs++; if (a !== b) diff++;
  }
  return pairs ? diff / pairs : 0;
}
