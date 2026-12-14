// 球候選點（傳統影像處理部分，純函式：輸入灰階 typed array，輸出候選點）。Node 可測，不碰 DOM。
// 前提是固定機位。每一格 t（離線處理，所以 t+1 格已經有了）：
//   1. 灰階影像（呼叫端先縮到寬 640 左右）
//   2. 三格差分：|g_t − g_{t−1}| > tDiff 且 |g_{t+1} − g_t| > tDiff
//      （兩格差分會在球「剛離開的位置」留下殘影，三格差分把它去掉）
//   3. 背景模型：每個像素的慢速移動平均 B，只在沒有動的地方更新；前景 = |g_t − B| > tBg；遮罩 = 會動 且 是前景
//   4. 3×3 膨脹（把動態模糊拉長而斷成兩半的球接起來），8 連通區塊
//   5. 大小與形狀：等效半徑 r = √(面積/π) 在 [rMin, rMax]；允許動態模糊造成的拉長（外接框長短邊比 ≤ maxElong）；填滿率 ≥ minFill
//   6. 分數 = 大小先驗 × 緊實度 × 對比，留前 K 個
// 這一步只負責讓球「在候選點裡面」，選哪一個由球軌跡擬合決定。

/** RGBA → 灰階（BT.601 權重，和評估時相同）。out 可以重複使用。 */
export function greyFromRGBA(rgba, W, H, out = new Float32Array(W * H)) {
  const N = W * H;
  for (let i = 0, j = 0; i < N; i++, j += 4) out[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return out;
}

/**
 * 預設的球半徑範圍（分析影像的像素）。評估用的兩支 720p 影片縮到寬 640 後球直徑 7–8 px；
 * 範圍 1.2–7 px、最常見 3 px，依影像寬度等比例。之後由校正算出的各深度球大小取代。
 */
export function defaultRadiusRange(W) {
  const s = W / 640;
  return { rMin: 1.2 * s, rMax: 7 * s, rPrior: 3 * s };
}
/**
 * 呼叫端給的球半徑（原始畫面像素）→ 分析影像上的範圍。ballRadiusPx 可以是
 * 一個數字（預期半徑：範圍取 0.4–2.3 倍，涵蓋遠近與模糊）或 [最小, 最大]（幾何上的半徑範圍，例如
 * roi.js 的 ballRadiusRangeFromCalibration）。給範圍時下限放寬到 0.6 倍、上限 1.2 倍：三格差分量到的是「有變化的像素數」
 * 換算的半徑，球的一部分和背景顏色接近時會偏小（tekma 實測：校正算出 6.25–14.9 px，球的區塊半徑 5.9–11.5 px）。
 * scale = 分析寬 / 原始寬。
 */
export function radiusRangeFrom(ballRadiusPx, scale, W) {
  if (ballRadiusPx == null) return defaultRadiusRange(W);
  if (Array.isArray(ballRadiusPx)) {
    const [a, b] = ballRadiusPx.map(v => v * scale);
    const rMin = Math.max(0.8, 0.6 * a);
    return { rMin, rMax: Math.max(rMin + 0.5, 1.2 * b), rPrior: Math.sqrt(Math.max(0.8, a) * b) };
  }
  const r = ballRadiusPx * scale;
  return { rMin: Math.max(0.8, 0.4 * r), rMax: Math.max(2, 2.3 * r), rPrior: Math.max(1, r) };
}

export const BALL_DEFAULTS = { tDiff: 12, tBg: 18, alpha: 0.02, maxElong: 4.5, minFill: 0.3, K: 10 };

/**
 * 建立擷取器。W、H：分析影像大小。opts：門檻（見 BALL_DEFAULTS）與 rMin、rMax、rPrior。
 * push(grey) 送進第 t+1 格，回傳第 t 格的結果 { nBlobs, cands:[{u,v,r,score,w,h}] }（延遲一格），前兩次回傳 null。
 * 座標是分析影像的像素。只保留三格灰階與背景，不留畫面。
 */
export function createBallCandidateExtractor(W, H, opts = {}) {
  const o = { ...BALL_DEFAULTS, ...defaultRadiusRange(W), ...opts };
  const N = W * H;
  const ring = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  let filled = 0, head = 0; // head：下一個要寫的位置
  const bg = new Float32Array(N);
  const mask = new Uint8Array(N), dil = new Uint8Array(N), label = new Int32Array(N), stack = new Int32Array(N);
  let n = 0;
  function push(grey) {
    const g2 = ring[head]; g2.set(grey);
    const g1 = filled >= 1 ? ring[(head + 2) % 3] : null, g0 = filled >= 2 ? ring[(head + 1) % 3] : null;
    if (n === 0) bg.set(g2);
    const out = g0 && g1 ? extract(g0, g1, g2) : null;
    // 背景只在「這一格和上一格差不多」的地方更新；開頭 30 格快速收斂
    const a = n < 30 ? 0.2 : o.alpha;
    if (g1) for (let i = 0; i < N; i++) { if (Math.abs(g2[i] - g1[i]) < o.tDiff) bg[i] += a * (g2[i] - bg[i]); }
    head = (head + 1) % 3; filled = Math.min(3, filled + 1); n++;
    return out;
  }
  function extract(gp, gc, gn) {
    let any = false;
    for (let i = 0; i < N; i++) {
      const m = Math.abs(gc[i] - gp[i]) > o.tDiff && Math.abs(gn[i] - gc[i]) > o.tDiff && Math.abs(gc[i] - bg[i]) > o.tBg;
      mask[i] = m ? 1 : 0; if (m) any = true;
    }
    if (!any) return { nBlobs: 0, cands: [] };
    dil.fill(0);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; if (!mask[i]) continue;
      dil[i - W - 1] = dil[i - W] = dil[i - W + 1] = dil[i - 1] = dil[i] = dil[i + 1] = dil[i + W - 1] = dil[i + W] = dil[i + W + 1] = 1;
    }
    label.fill(0);
    let L = 0; const comps = [];
    for (let s = 0; s < N; s++) {
      if (!dil[s] || label[s]) continue;
      L++; let sp = 0; stack[sp++] = s; label[s] = L;
      let area = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = -1, y1 = -1, con = 0, raw = 0;
      while (sp) {
        const i = stack[--sp], x = i % W, y = (i / W) | 0;
        area++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (mask[i]) { raw++; con += Math.abs(gc[i] - bg[i]); }
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= W) continue;
            const j = yy * W + xx;
            if (dil[j] && !label[j]) { label[j] = L; stack[sp++] = j; }
          }
        }
      }
      if (!raw) continue;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      const r = Math.sqrt(raw / Math.PI);           // 用膨脹前的像素數算半徑（膨脹多加一圈）
      const elong = Math.max(bw, bh) / Math.min(bw, bh);
      const fill = area / (bw * bh);
      const rShort = Math.min(bw, bh) / 2 - 0.5;
      if (rShort > o.rMax || r < o.rMin || r > o.rMax * Math.sqrt(o.maxElong)) continue;
      if (elong > o.maxElong || fill < o.minFill) continue;
      const sizeP = Math.exp(-0.5 * Math.pow(Math.log(Math.max(r, 0.5) / o.rPrior) / 0.6, 2));
      const contrast = Math.min(1, con / raw / 60);
      const compact = fill / Math.sqrt(elong);
      comps.push({ u: sx / area, v: sy / area, r, w: bw, h: bh, score: sizeP * compact * (0.3 + 0.7 * contrast) });
    }
    comps.sort((a, b) => b.score - a.score);
    return { nBlobs: comps.length, cands: comps.slice(0, o.K) };
  }
  return { push, opts: o };
}

/**
 * 重複的畫面：社群平台的影片常是 15 fps 的內容放在 30 fps 的容器裡，每格重複一次。
 * 重複格會讓三格差分歸零，所以要跳過。兩個條件都要成立才算重複：
 *   1. 平均絕對差 < thr 灰階（抽樣，每 7 個像素取 1 個）
 *   2. 差超過 24 灰階的像素不到總數的 maxChangedFrac（640×360 約 12 個）
 * 只看平均不夠：畫面很乾淨、只有幾個人小幅移動的真實相鄰格，平均差也會低於 0.3（沙灘那支有 45 格），
 * 但總會有上百個像素明顯改變；重新編碼的重複格幾乎沒有（兩支社群影片的重複格多數是 0）。
 * 只有球在動時，球的位置也有幾十個像素明顯改變，不會被當成重複。
 */
export function isDuplicate(prevGrey, grey, thr = 0.3, maxChangedFrac = 5.2e-5) {
  if (!prevGrey || prevGrey.length !== grey.length) return false;
  let s = 0, n = 0;
  for (let i = 0; i < grey.length; i += 7) { s += Math.abs(grey[i] - prevGrey[i]); n++; }
  if (s / Math.max(1, n) >= thr) return false;
  const maxBig = Math.max(4, Math.round(maxChangedFrac * grey.length));
  let big = 0;
  for (let i = 0; i < grey.length; i++) if (Math.abs(grey[i] - prevGrey[i]) > 24 && ++big > maxBig) return false;
  return true;
}

/**
 * 固定機位檢查。兩種方法（三格差分、學習式偵測）在鏡頭移動或數位變焦時都完全失效，所以要先警告。
 * 定義：把畫面縮到 SW×SH（寬 160，區塊平均，順便去掉壓縮雜訊），每隔 STEP 秒取一張，
 * 和 LAG 秒前的那張比較，算「不變的像素比例」p = |差| < 12 灰階的像素數 ／ 總數。
 * 固定機位時只有球員和球在動（畫面的一小部分），p 高；手持、平移、變焦、剪接時整張都變，p 低。
 * 整段的分數 = 所有 p 的第 10 百分位（只要有一小段在動就會被抓到；剪接、短暫的變焦也會）。
 * 分數 < STATIC_THRESHOLD 判為非固定機位。門檻由五支評估影片量出（見 tests/unit/volleyball-observe.test.mjs 與交付說明）。
 */
export const STATIC_THRESHOLD = 0.6;
/** 縮成寬 SW 的灰階（區塊平均）。回傳 { img, w, h }。 */
export function shrinkGrey(grey, W, H, SW = 160) {
  const SH = Math.max(1, Math.round(SW * H / W));
  const img = new Float32Array(SW * SH), cnt = new Float32Array(SW * SH);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(SH - 1, (y * SH / H) | 0);
    for (let x = 0; x < W; x++) { const k = sy * SW + Math.min(SW - 1, (x * SW / W) | 0); img[k] += grey[y * W + x]; cnt[k]++; }
  }
  for (let k = 0; k < img.length; k++) img[k] /= cnt[k] || 1;
  return { img, w: SW, h: SH };
}
export function createStaticCameraMeter({ SW = 160, STEP = 0.25, LAG = 1.0, diff = 12 } = {}) {
  const hist = []; // [{ t, img }]，只留 LAG 秒內的
  const ps = [];
  let nextT = -Infinity, SH = 0;
  const shrink = (grey, W, H) => { const r = shrinkGrey(grey, W, H, SW); SH = r.h; return r.img; };
  return {
    /** 每一格都可以送進來，內部只每 STEP 秒取一張。t：秒。 */
    push(grey, W, H, t) {
      if (t < nextT) return;
      nextT = t + STEP;
      const img = shrink(grey, W, H);
      // 參考影像：最接近 LAG 秒前的那一張（從新往舊找第一張夠舊的）。比它更舊的之後用不到，丟掉
      let ri = -1;
      for (let i = hist.length - 1; i >= 0; i--) if (t - hist[i].t >= LAG - STEP / 2) { ri = i; break; }
      if (ri >= 0) {
        const ref = hist[ri].img;
        let same = 0;
        for (let k = 0; k < img.length; k++) if (Math.abs(img[k] - ref[k]) < diff) same++;
        ps.push(same / img.length);
        hist.splice(0, ri);
      }
      hist.push({ t, img });
    },
    result(threshold = STATIC_THRESHOLD) {
      if (!ps.length) return { score: null, ok: null, pairs: 0, threshold };
      const s = [...ps].sort((a, b) => a - b);
      const score = s[Math.floor(0.1 * (s.length - 1))];
      return { score: +score.toFixed(3), median: +s[Math.floor(0.5 * (s.length - 1))].toFixed(3), min: +s[0].toFixed(3), ok: score >= threshold, pairs: s.length, threshold };
    },
  };
}

/**
 * 合併學習式偵測（net）與三格差分（diff）的候選點：net 的排前面（它多半只給 1 個、命中率高），
 * diff 的候選點離任何已留下的點不到 max(minDist, ra + rb) 就視為同一個、不重複列。最多 K 個。
 * 座標要同一個單位（原始畫面像素）。每個點標上 src。
 */
export function mergeCandidates(netCands = [], diffCands = [], { K = 10, minDist = 4 } = {}) {
  const out = [];
  const near = (a, b) => Math.hypot(a.u - b.u, a.v - b.v) <= Math.max(minDist, (a.r || 0) + (b.r || 0));
  for (const c of netCands) { if (out.length >= K) break; if (!out.some(o => near(o, c))) out.push({ ...c, src: 'net' }); }
  for (const c of diffCands) { if (out.length >= K) break; if (!out.some(o => near(o, c))) out.push({ ...c, src: 'diff' }); }
  return out;
}

/**
 * 剪接偵測。固定機位分數看的是「1 秒前後」的整體變化，取第 10 百分位，剪接只占一兩個取樣時會被平均掉。
 * 剪接的特徵是單一格的整張畫面突變：和上一格相比，明顯改變（> 24 灰階）的像素比例 ≥ jump，
 * 而前後各 5 格的這個比例的中位數都 < calm（連續平移、手持晃動時是連續偏高，不是單格尖峰）。
 * 每格只留一個數字。push 送進「不重複」的格（重複格先跳過，不然 15 fps 內容的每一格都會被看成單格尖峰的鄰居）。
 */
export function createCutDetector({ SW = 160, jump = 0.4, calm = 0.15, side = 5 } = {}) {
  const fr = [], ts = [];
  let prev = null;
  return {
    push(grey, W, H, t) {
      const { img } = shrinkGrey(grey, W, H, SW);
      let f = 0;
      if (prev) { let big = 0; for (let k = 0; k < img.length; k++) if (Math.abs(img[k] - prev[k]) > 24) big++; f = big / img.length; }
      prev = img; fr.push(f); ts.push(t);
    },
    result() {
      const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
      const cuts = [];
      for (let i = 1; i < fr.length; i++) {
        if (fr[i] < jump) continue;
        if (med(fr.slice(Math.max(1, i - side), i)) < calm && med(fr.slice(i + 1, i + 1 + side)) < calm) cuts.push({ index: i, t: +ts[i].toFixed(3), changed: +fr[i].toFixed(3) });
      }
      return { count: cuts.length, cuts };
    },
  };
}

/**
 * 去掉「不動的」候選點（整段處理完之後做）。飛行中的球每格都在移動；一直待在同一個位置的不是飛行中的球：
 * 計分板上會閃的數字、場邊的燈、反光。學習式偵測特別容易在這些地方反覆給候選點，會讓軌跡擬合拿到一顆「不動的球」。
 * 兩條規則（任一成立就去掉）：
 *   1. 連續停留：包含這一格在內，連續 ≥ minRun 格（不重複的格）在 tol 像素內都有候選點。
 *   2. 反覆出現：整段裡有 ≥ max(minRecur, recurShare × 格數) 格在 cellR 像素內有候選點（閃爍的東西不連續，但一直回到同一點）。
 * tol 預設 3 px（原始畫面像素，球半徑 6 px 時），cellR = 2 × tol，都隨預期的球半徑 rPrior 等比例。
 * 實拍端線機位（720p）看高球的頂點：最慢的一段每格移動 1–2 px、垂直方向每格加速約 1 px，8 格內不會停在 3 px 內。
 * 限制：更遠、更高的球（頂點附近的影像加速度 < 約 0.5 px／格²）可能在頂點被去掉幾格。被拿在手上不動的球本來就不是飛行中的球。
 * frames：每格的候選點陣列 [{u,v,...}]（原始畫面像素）。回傳 { frames（新陣列）, removed, byRule: { run, recur }, rescued }。
 */
export function suppressStationary(frames, { rPrior = 6, tol, cellR, minRun = 8, minRecur = 12, recurShare = 0.05 } = {}) {
  tol = tol ?? Math.max(1.5, 3 * rPrior / 6);
  cellR = cellR ?? 2 * tol;
  const N = frames.length;
  // 網格索引：每格的候選點放進 cellR 大小的格子，找附近的點只看 3×3 格子
  const key = (gx, gy) => gx * 100003 + gy;
  const grid = new Map();
  frames.forEach((cs, i) => (cs || []).forEach((c) => {
    const k = key(Math.floor(c.u / cellR), Math.floor(c.v / cellR));
    let a = grid.get(k); if (!a) grid.set(k, a = []); a.push([i, c.u, c.v]);
  }));
  const framesNear = (c, rad) => {
    const gx = Math.floor(c.u / cellR), gy = Math.floor(c.v / cellR), set = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [i, u, v] of grid.get(key(gx + dx, gy + dy)) || []) if (Math.hypot(u - c.u, v - c.v) <= rad) set.add(i);
    return set;
  };
  const recurMin = Math.max(minRecur, Math.ceil(recurShare * N));
  // 第一輪：每個候選點標記是否不動（0 = 會動，1 = 連續停留，2 = 反覆出現）
  const flag = frames.map((cs, i) => (cs || []).map((c) => {
    if (framesNear(c, cellR).size >= recurMin) return 2;
    const close = framesNear(c, tol);
    let a = i, b = i;
    while (a - 1 >= 0 && close.has(a - 1)) a--;
    while (b + 1 < N && close.has(b + 1)) b++;
    return b - a + 1 >= minRun ? 1 : 0;
  }));
  // 第二輪：球飛過不動的點時，那一兩格會落在不動點旁邊而被誤標（前後一格也可能被標）。
  // 前一格、後一格各有一個候選點，兩者相距 > 2·tol（真的在動）、各離這一點 tol 到 maxStep、
  // 而且這一點大約在兩者中間（等速），就是飛過去的球，留下來。閃爍的點前後兩格要嘛沒有點、要嘛在同一處，救不回來
  const maxStep = 15 * tol;
  const moving = (j) => frames[j] || [];
  let run = 0, recur = 0, rescued = 0;
  const out = frames.map((cs, i) => (cs || []).filter((c, k) => {
    if (!flag[i][k]) return true;
    if (i > 0 && i < N - 1) {
      const P = moving(i - 1), Q = moving(i + 1);
      const ok = P.some(p => { const dp = Math.hypot(p.u - c.u, p.v - c.v); return dp > tol && dp < maxStep && Q.some(q => {
        if (Math.hypot(p.u - q.u, p.v - q.v) <= 2 * tol) return false;
        const dq = Math.hypot(q.u - c.u, q.v - c.v);
        return dq > tol && dq < maxStep && Math.hypot((p.u + q.u) / 2 - c.u, (p.v + q.v) / 2 - c.v) < 2 * tol + 0.25 * (dp + dq) / 2;
      }); });
      if (ok) { rescued++; return true; }
    }
    if (flag[i][k] === 2) recur++; else run++;
    return false;
  }));
  return { frames: out, removed: run + recur, byRule: { run, recur }, rescued };
}
