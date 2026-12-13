// 槓片偵測與追蹤：純函式，輸入灰階影像（Uint8Array / Uint8ClampedArray），瀏覽器與 Node 共用。
//
// 做法：
//   1. 梯度方向 Hough 投票找圓心（槓片的外緣、內圈、中心孔是同心圓，會投到同一點）。
//   2. 用徑向邊緣直方圖找各圈半徑，最外圈當作槓片外徑（比例尺來源）。
//   3. 追蹤時只在預測位置附近投票，再用「已知半徑的圓心最小平方擬合」取得次像素圓心。
// 圓對旋轉不敏感、不會像光流一樣累積漂移，被立柱擋住一部分也還能投票。

const TAU = Math.PI * 2;

/** 取 RGBA 影像的灰階（Rec.601）。 */
export function rgbaToGray(rgba, out) {
  const n = rgba.length >> 2;
  const g = out && out.length === n ? out : new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return g;
}

/** 以整數倍 box filter 縮小灰階影像。 */
export function downscaleGray(gray, w, h, f) {
  if (f <= 1) return { gray, w, h };
  const nw = Math.floor(w / f), nh = Math.floor(h / f);
  const out = new Uint8Array(nw * nh);
  const area = f * f;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) {
        const row = (y * f + dy) * w + x * f;
        for (let dx = 0; dx < f; dx++) s += gray[row + dx];
      }
      out[y * nw + x] = (s / area) | 0;
    }
  }
  return { gray: out, w: nw, h: nh };
}

/**
 * 在 ROI 內算 Sobel 梯度，回傳邊緣點清單（座標為整張影像座標）。
 * 門檻取「梯度強度的分位數」與絕對下限的較大者，暗色槓片配暗背景時也能留下邊緣。
 */
export function edgePoints(gray, w, h, roi, opts = {}) {
  const x0 = Math.max(1, Math.floor(roi.x0)), y0 = Math.max(1, Math.floor(roi.y0));
  const x1 = Math.min(w - 2, Math.ceil(roi.x1)), y1 = Math.min(h - 2, Math.ceil(roi.y1));
  const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
  if (rw < 3 || rh < 3) return { n: 0, xs: new Float32Array(0), ys: new Float32Array(0), ux: new Float32Array(0), uy: new Float32Array(0), mag: new Float32Array(0) };
  const total = rw * rh;
  const gxA = new Float32Array(total), gyA = new Float32Array(total), mA = new Float32Array(total);
  const hist = new Uint32Array(256);
  for (let y = y0; y <= y1; y++) {
    const r = y * w;
    for (let x = x0; x <= x1; x++) {
      const i = r + x;
      const a = gray[i - w - 1], b = gray[i - w], c = gray[i - w + 1];
      const d = gray[i - 1], f = gray[i + 1];
      const g = gray[i + w - 1], hh = gray[i + w], k = gray[i + w + 1];
      const gx = (c + 2 * f + k) - (a + 2 * d + g);
      const gy = (g + 2 * hh + k) - (a + 2 * b + c);
      const m = Math.sqrt(gx * gx + gy * gy);
      const j = (y - y0) * rw + (x - x0);
      gxA[j] = gx; gyA[j] = gy; mA[j] = m;
      hist[Math.min(255, (m / 4) | 0)]++;
    }
  }
  const keep = opts.keepFraction ?? 0.22;
  let acc = 0, bin = 255;
  const target = total * keep;
  for (; bin > 0; bin--) { acc += hist[bin]; if (acc >= target) break; }
  const thr = Math.max(opts.minMag ?? 24, bin * 4);
  // 有參考影格時，丟掉「兩格同一位置梯度幾乎一樣」的邊緣（靜止背景），只留會動的
  const ref = opts.ref;
  const sim = opts.refSimilarity ?? 0.45;
  const isStatic = (x, y, gx, gy, m) => {
    const lim = sim * sim * m * m;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const xx = x + ox, yy = y + oy;
        if (xx < 1 || yy < 1 || xx > w - 2 || yy > h - 2) continue;
        const i = yy * w + xx;
        const rx = (ref[i - w + 1] + 2 * ref[i + 1] + ref[i + w + 1]) - (ref[i - w - 1] + 2 * ref[i - 1] + ref[i + w - 1]);
        const ry = (ref[i + w - 1] + 2 * ref[i + w] + ref[i + w + 1]) - (ref[i - w - 1] + 2 * ref[i - w] + ref[i - w + 1]);
        const ex = gx - rx, ey = gy - ry;
        if (ex * ex + ey * ey < lim) return true;
      }
    }
    return false;
  };
  const idx = [];
  for (let j = 0; j < total; j++) {
    const m = mA[j];
    if (m < thr) continue;
    if (ref && isStatic(x0 + (j % rw), y0 + ((j / rw) | 0), gxA[j], gyA[j], m)) continue;
    idx.push(j);
  }
  const n = idx.length;
  const xs = new Float32Array(n), ys = new Float32Array(n), ux = new Float32Array(n), uy = new Float32Array(n), mag = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const j = idx[p], m = mA[j];
    xs[p] = x0 + (j % rw); ys[p] = y0 + ((j / rw) | 0);
    ux[p] = gxA[j] / m; uy[p] = gyA[j] / m; mag[p] = m;
  }
  return { n, xs, ys, ux, uy, mag, thr };
}

function boxBlur3(src, w, h) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = x > 0 ? src[r + x - 1] : 0, c = x < w - 1 ? src[r + x + 1] : 0;
      tmp[r + x] = a + src[r + x] + c;
    }
  }
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = y > 0 ? tmp[r - w + x] : 0, c = y < h - 1 ? tmp[r + w + x] : 0;
      out[r + x] = (a + tmp[r + x] + c) / 9;
    }
  }
  return out;
}

/**
 * 梯度方向投票：每個邊緣點沿梯度方向（正反兩邊）在距離 r 的位置各投一票。
 * radii 可以是連續範圍 {min,max,step} 或離散清單。回傳累加器與峰值。
 */
function voteCenters(edges, box, radii) {
  const aw = Math.ceil(box.x1 - box.x0) + 1, ah = Math.ceil(box.y1 - box.y0) + 1;
  const acc = new Float32Array(aw * ah);
  const list = Array.isArray(radii) ? radii : null;
  const { n, xs, ys, ux, uy } = edges;
  for (let i = 0; i < n; i++) {
    const x = xs[i] - box.x0, y = ys[i] - box.y0, dx = ux[i], dy = uy[i];
    if (list) {
      for (let k = 0; k < list.length; k++) {
        const r = list[k];
        for (let s = -1; s <= 1; s += 2) {
          const cx = Math.round(x + s * r * dx), cy = Math.round(y + s * r * dy);
          if (cx >= 0 && cy >= 0 && cx < aw && cy < ah) acc[cy * aw + cx] += 1;
        }
      }
    } else {
      for (let r = radii.min; r <= radii.max; r += radii.step) {
        for (let s = -1; s <= 1; s += 2) {
          const cx = Math.round(x + s * r * dx), cy = Math.round(y + s * r * dy);
          if (cx >= 0 && cy >= 0 && cx < aw && cy < ah) acc[cy * aw + cx] += 1;
        }
      }
    }
  }
  return { acc, aw, ah };
}

function topPeaks(acc, aw, ah, count, minDist) {
  const peaks = [];
  const used = [];
  const idx = Array.from(acc.keys()).filter(i => acc[i] > 0);
  idx.sort((a, b) => acc[b] - acc[a]);
  for (const i of idx) {
    const x = i % aw, y = (i / aw) | 0;
    let ok = true;
    for (const u of used) { const dx = u.x - x, dy = u.y - y; if (dx * dx + dy * dy < minDist * minDist) { ok = false; break; } }
    if (!ok) continue;
    used.push({ x, y });
    peaks.push({ x, y, v: acc[i] });
    if (peaks.length >= count) break;
  }
  return peaks;
}

/**
 * 徑向邊緣直方圖：統計「梯度方向大致沿半徑方向」的邊緣點到圓心的距離。
 * 每個 bin 再除以該半徑的圓周長，得到「這一圈有多完整」（0~1 左右）。
 */
export function radialProfile(edges, cx, cy, rMax, opts = {}) {
  const binW = opts.binWidth ?? 1;
  const nb = Math.ceil(rMax / binW) + 2;
  const hist = new Float32Array(nb);
  const cosMin = opts.cosMin ?? 0.92;
  const { n, xs, ys, ux, uy } = edges;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - cx, dy = ys[i] - cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 2 || d > rMax) continue;
    const c = Math.abs((dx * ux[i] + dy * uy[i]) / d);
    if (c < cosMin) continue;
    const f = d / binW, b = Math.floor(f), a = f - b;
    hist[b] += 1 - a; hist[b + 1] += a;
  }
  const cover = new Float32Array(nb);
  for (let b = 1; b < nb; b++) cover[b] = hist[b] / (TAU * b * binW); // 相對於一圈像素數的比例
  return { hist, cover, binW };
}

function profilePeaks(cover, binW, rMin, rMax, minCover) {
  const peaks = [];
  const lo = Math.max(2, Math.floor(rMin / binW)), hi = Math.min(cover.length - 3, Math.ceil(rMax / binW));
  for (let b = lo; b <= hi; b++) {
    const v = cover[b - 1] + cover[b] + cover[b + 1];
    const vl = cover[b - 2] + cover[b - 1] + cover[b], vr = cover[b] + cover[b + 1] + cover[b + 2];
    if (v >= minCover && v >= vl && v > vr) {
      const w0 = cover[b - 1], w1 = cover[b], w2 = cover[b + 1];
      const r = ((b - 1) * w0 + b * w1 + (b + 1) * w2) / (w0 + w1 + w2) * binW;
      peaks.push({ r, cover: v });
    }
  }
  return peaks;
}

/**
 * 已知各圈半徑，對圓心做最小平方擬合（Gauss–Newton），回傳次像素圓心。
 * 只用「離某一圈很近、梯度方向沿半徑」的邊緣點。
 */
export function refineCenter(edges, cx, cy, rings, opts = {}) {
  const tol0 = opts.tol ?? 2.5;
  const { n, xs, ys, ux, uy } = edges;
  let used = 0, rms = 0;
  for (let iter = 0; iter < (opts.iters ?? 6); iter++) {
    const tol = iter < 2 ? tol0 * 1.6 : tol0;
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0, cnt = 0, sse = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - cx, dy = ys[i] - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < 2) continue;
      let best = Infinity, br = 0;
      for (let k = 0; k < rings.length; k++) { const e = Math.abs(d - rings[k]); if (e < best) { best = e; br = rings[k]; } }
      if (best > tol) continue;
      const nx = dx / d, ny = dy / d;
      if (Math.abs(nx * ux[i] + ny * uy[i]) < 0.9) continue;
      const e = d - br;
      const wgt = 1 / (1 + (e / tol) * (e / tol));
      a11 += wgt * nx * nx; a12 += wgt * nx * ny; a22 += wgt * ny * ny;
      b1 += wgt * e * nx; b2 += wgt * e * ny;
      cnt++; sse += e * e;
    }
    used = cnt; rms = cnt ? Math.sqrt(sse / cnt) : NaN;
    if (cnt < 12) break;
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-6 * (a11 + a22) * (a11 + a22) + 1e-9) break;
    // 殘差 e = d - r，對圓心的偏導是 -n，解 (JᵀJ) Δ = -Jᵀe → Δ = (AᵀA)⁻¹ b
    const ddx = (a22 * b1 - a12 * b2) / det, ddy = (a11 * b2 - a12 * b1) / det;
    cx += ddx; cy += ddy;
    if (ddx * ddx + ddy * ddy < 1e-4) break;
  }
  return { cx, cy, used, rms };
}

/** 估計某一圈的實際半徑（徑向邊緣點距離的截尾平均），用來細修外徑。 */
export function refineRadius(edges, cx, cy, r, tol = 3) {
  const { n, xs, ys, ux, uy } = edges;
  const ds = [];
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - cx, dy = ys[i] - cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(d - r) > tol) continue;
    if (Math.abs((dx * ux[i] + dy * uy[i]) / d) < 0.92) continue;
    ds.push(d);
  }
  if (ds.length < 16) return { r, n: ds.length };
  ds.sort((a, b) => a - b);
  const lo = Math.floor(ds.length * 0.15), hi = Math.ceil(ds.length * 0.85);
  let s = 0;
  for (let i = lo; i < hi; i++) s += ds[i];
  return { r: s / (hi - lo), n: ds.length };
}

/**
 * 某個圓心的「分圈覆蓋率」：把圓周切成 sectors 等分，看每個半徑有多少等分找得到徑向邊緣。
 * 雜亂背景偶爾會湊出一段弧，但很難湊滿一整圈，所以用覆蓋率當分數比數邊緣點可靠。
 * 回傳 cover[r]（r 為整數像素半徑，已含 ±tol 的容差帶）。
 */
export function ringCoverage(edges, cx, cy, rMax, opts = {}) {
  const S = opts.sectors ?? 32;
  const nb = Math.ceil(rMax) + 3;
  const occ = new Uint16Array(nb * S);
  const cosMin = opts.cosMin ?? 0.9;
  const fill = opts.fill ?? 0.5; // 每一等分至少要有「弧長 × fill」個邊緣點才算有
  const { n, xs, ys, ux, uy } = edges;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - cx, dy = ys[i] - cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 2 || d > rMax + 1) continue;
    if (Math.abs((dx * ux[i] + dy * uy[i]) / d) < cosMin) continue;
    let a = Math.atan2(dy, dx); if (a < 0) a += TAU;
    const sct = Math.min(S - 1, (a / TAU * S) | 0);
    occ[Math.round(d) * S + sct]++;
  }
  const cover = new Float32Array(nb);
  const bw = opts.w, bh = opts.h; // 有給影像大小時，超出畫面的等分不列入分母
  const cosT = new Float32Array(S), sinT = new Float32Array(S);
  for (let sct = 0; sct < S; sct++) { const a = (sct + 0.5) / S * TAU; cosT[sct] = Math.cos(a); sinT[sct] = Math.sin(a); }
  for (let r = 2; r < nb - 1; r++) {
    const tol = Math.max(1, Math.round(r * (opts.relTol ?? 0.02)));
    const need = Math.max(1, fill * TAU * r / S);
    let c = 0, inside = 0;
    for (let sct = 0; sct < S; sct++) {
      if (bw) {
        const px = cx + r * cosT[sct], py = cy + r * sinT[sct];
        if (px < 2 || py < 2 || px > bw - 3 || py > bh - 3) continue;
      }
      inside++;
      let cnt = 0;
      for (let k = Math.max(2, r - tol); k <= Math.min(nb - 1, r + tol); k++) cnt += occ[k * S + sct];
      if (cnt >= need) c++;
    }
    cover[r] = inside >= S * 0.55 ? c / inside : 0;
  }
  return cover;
}

/**
 * 量槓片在畫面上的橢圓：鏡頭不是正側面時，圓形的槓片會被壓扁成橢圓。
 *   - 鏡頭左右偏（最常見）：水平方向被壓扁，垂直直徑不變。
 *   - 鏡頭俯仰：垂直方向被壓扁，而槓鈴的上下位移也被壓了同樣的比例。
 * 所以不管哪一種，「垂直位移用垂直半徑、水平位移用水平半徑」換算才對。
 * 做法：把邊緣點沿水平方向拉伸 1/q 倍，看哪個 q 讓它最像正圓（整圈覆蓋率最高）。
 * 輸入 c = { cx, cy, r }（大致的圓）。回傳 null（看不清楚）或
 *   { q（水平半徑÷垂直半徑）, a（水平半徑）, b（垂直半徑）, cx, cy, coverage, coverageAsCircle, yawDeg, isEllipse }
 */
export function measureEllipse(gray, w, h, c, opts = {}) {
  const pad = c.r * 1.5 + 6;
  const edges = edgePoints(gray, w, h, { x0: c.cx - pad, y0: c.cy - pad, x1: c.cx + pad, y1: c.cy + pad }, { keepFraction: 0.3, minMag: opts.minMag ?? 14 });
  const n = edges.n;
  if (n < 60) return null;
  const qLo = opts.qMin ?? 0.7, qHi = opts.qMax ?? 1.3, qStep = 0.02;
  const rMax = Math.ceil(c.r * 1.5) + 2, rMin = Math.max(4, Math.floor(c.r * 0.3));
  const hist = new Float32Array(rMax + 3), sm = new Float32Array(rMax + 3);
  /**
   * 把邊緣點沿水平方向拉伸 1/q 倍後，統計到圓心的距離。
   * q 對的時候，槓片上所有同心的圈（外緣、唇邊、輪轂）都會各自疊成很尖的峰；q 不對，峰就糊開。
   * 用「峰有多尖」（Σh² ÷ (Σh)²）當分數，同時用到所有的圈，也不會像覆蓋率那樣飽和。
   */
  const radial = (q, cx, cy) => {
    hist.fill(0);
    let tot = 0;
    for (let i = 0; i < n; i++) {
      const dx = (edges.xs[i] - cx) / q, dy = edges.ys[i] - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < rMin || d > rMax) continue;
      // 法線依反轉置矩陣變換；只收梯度方向沿半徑的點
      const nx = edges.ux[i] * q, ny = edges.uy[i], m = Math.sqrt(nx * nx + ny * ny) || 1;
      if (Math.abs((dx * nx + dy * ny) / (d * m)) < 0.92) continue;
      const f = d - Math.floor(d), k = Math.floor(d);
      hist[k] += 1 - f; hist[k + 1] += f; tot++;
    }
    if (tot < 40) return { score: 0, tot };
    let s2 = 0, s1 = 0;
    for (let r = rMin; r <= rMax; r++) { sm[r] = 0.25 * hist[r - 1] + 0.5 * hist[r] + 0.25 * hist[r + 1]; s1 += sm[r]; s2 += sm[r] * sm[r]; }
    return { score: s1 > 0 ? s2 / (s1 * s1) : 0, tot };
  };
  const scan = (cx, cy) => {
    let best = null; const all = [];
    for (let q = qLo; q <= qHi + 1e-9; q += qStep) { const r = radial(q, cx, cy); all.push({ q, score: r.score }); if (!best || r.score > best.score) best = { q, score: r.score }; }
    const i = all.findIndex(o => o.q === best.q);
    let q = best.q;
    if (i > 0 && i < all.length - 1) { const l = all[i - 1].score, r = all[i + 1].score, d = l - 2 * best.score + r; if (d < -1e-12) q += Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / d)) * qStep; }
    const one = all.reduce((a, o) => (Math.abs(o.q - 1) < Math.abs(a.q - 1) ? o : a));
    return { q, score: best.score, asCircle: one.score };
  };
  /** 在拉伸空間找外緣半徑 b，並把圓心修準。 */
  const rim = (q, cx, cy) => {
    const xs = new Float32Array(n), ux = new Float32Array(n), uy = new Float32Array(n);
    for (let i = 0; i < n; i++) { xs[i] = c.cx + (edges.xs[i] - c.cx) / q; const nx = edges.ux[i] * q, ny = edges.uy[i], m = Math.hypot(nx, ny) || 1; ux[i] = nx / m; uy[i] = ny / m; }
    const st = { n, xs, ys: edges.ys, ux, uy, mag: edges.mag };
    let sx = c.cx + (cx - c.cx) / q, sy = cy;
    // 原本的圓介於長短軸之間，所以垂直半徑 b 落在 [r, r/q]（q<1）或 [r/q, r]（q>1）附近
    const lo = c.r * Math.min(1, 1 / q) * 0.95, hi = c.r * Math.max(1, 1 / q) * 1.06;
    let b = 0, cov = 0;
    for (let pass = 0; pass < 2; pass++) {
      const cover = ringCoverage(st, sx, sy, hi + 3, { sectors: 36, relTol: 0.015, fill: 0.3 });
      let bestC = 0, bestR = 0;
      for (let r = Math.floor(lo); r <= Math.ceil(hi); r++) if (cover[r] > bestC) { bestC = cover[r]; bestR = r; }
      if (!bestR || bestC < 0.4) return null;
      if (pass === 0) {
        // 圓心用「最完整的那一圈」來修（最可靠），外緣等圓心修好再找
        const ref = refineCenter(st, sx, sy, [bestR], { tol: 2.5, iters: 5 });
        if (Number.isFinite(ref.cx) && Math.hypot(ref.cx - sx, ref.cy - sy) <= c.r * 0.12) { sx = ref.cx; sy = ref.cy; }
        continue;
      }
      // 最外面一圈夠完整的當外緣（內側的唇邊比外緣小，但通常更清楚）
      const thr = Math.max(0.4, bestC * 0.75);
      b = bestR; cov = bestC;
      // 覆蓋率有 ±tol 的容差帶，所以「最外面達標的半徑」比真正的外緣大 tol
      const tol = (r) => Math.max(1, Math.round(r * 0.015));
      let coarse = bestR;
      for (let r = Math.ceil(hi); r > bestR; r--) if (cover[r] >= thr) { coarse = r - tol(r); break; }
      // 用 1 像素解析度的徑向直方圖在附近取重心，得到次像素的外緣半徑
      radial(q, c.cx + (sx - c.cx) * q, sy);
      let sw = 0, sr = 0;
      for (let r = Math.max(rMin, Math.round(coarse) - 2); r <= Math.min(rMax, Math.round(coarse) + 2); r++) { sw += hist[r]; sr += hist[r] * r; }
      b = sw > 0 ? sr / sw : coarse;
    }
    return { b, coverage: cov, cx: c.cx + (sx - c.cx) * q, cy: sy };
  };
  // 第一輪用給定的圓心找 q，修正圓心後再找一次
  let s = scan(c.cx, c.cy);
  let rr = rim(s.q, c.cx, c.cy);
  if (!rr) return null;
  s = scan(rr.cx, rr.cy);
  rr = rim(s.q, rr.cx, rr.cy) ?? rr;
  if (rr.coverage < (opts.minCover ?? 0.5)) return null;
  // 沒有明顯比正圓尖，就當它是正圓（不要為了一點雜訊改比例尺）
  const gain = s.asCircle > 0 ? s.score / s.asCircle : 1;
  const isEllipse = Math.abs(s.q - 1) >= 0.05 && gain >= (opts.minGain ?? 1.10);
  if (!isEllipse) {
    // 正圓的半徑沿用原本的圓（那邊已經做過外緣搜尋），這裡只回報「不是橢圓」
    return { q: 1, a: c.r, b: c.r, cx: c.cx, cy: c.cy, coverage: rr.coverage, sharpness: s.asCircle, gain, yawDeg: 0, tilt: 'none', isEllipse: false, qRaw: s.q };
  }
  const ratio = Math.min(s.q, 1 / s.q);
  return { q: s.q, a: rr.b * s.q, b: rr.b, cx: rr.cx, cy: rr.cy, coverage: rr.coverage, sharpness: s.score, gain, yawDeg: Math.acos(Math.min(1, ratio)) * 180 / Math.PI, tilt: s.q <= 1 ? 'yaw' : 'pitch', isEllipse: true, qRaw: s.q };
}

function coveragePeaks(cover, rMin, rMax, minCover) {
  const peaks = [];
  const lo = Math.max(3, Math.floor(rMin)), hi = Math.min(cover.length - 2, Math.ceil(rMax));
  let r = lo;
  while (r <= hi) {
    if (cover[r] >= minCover) {
      // 一段連續達標的半徑視為同一圈，取覆蓋率加權的中心
      let s = 0, sw = 0, best = 0, e = r;
      while (e <= hi && cover[e] >= minCover) { s += e * cover[e]; sw += cover[e]; if (cover[e] > best) best = cover[e]; e++; }
      peaks.push({ r: s / sw, cover: best, width: e - r });
      r = e;
    } else r++;
  }
  return peaks;
}

/**
 * 找槓片候選。
 * opts: { hint:{x,y}, hintSigma, rMin, rMax, roi, maxCandidates }
 *   hint 通常是姿勢偵測到的手腕位置（側拍時槓鈴軸線會通過手）。
 * 回傳依分數排序的候選：{ cx, cy, r, rings, coverage, score }
 */
export function detectPlates(gray, w, h, opts = {}) {
  const rMinFull = opts.rMin ?? Math.min(w, h) * 0.04;
  const rMaxFull = opts.rMax ?? Math.min(w, h) * 0.28;
  let roi = opts.roi ?? { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  if (opts.hint && !opts.roi) {
    const reach = opts.hintReach ?? rMaxFull * 2.2;
    roi = { x0: Math.max(0, opts.hint.x - reach), y0: Math.max(0, opts.hint.y - reach), x1: Math.min(w - 1, opts.hint.x + reach), y1: Math.min(h - 1, opts.hint.y + reach) };
  }
  // 縮到外徑上限約 44 px 再找
  const f = Math.max(1, Math.round(rMaxFull / 44));
  const ds = downscaleGray(gray, w, h, f);
  const dsRef = opts.ref ? downscaleGray(opts.ref, w, h, f).gray : null;
  const sroi = { x0: Math.floor(roi.x0 / f), y0: Math.floor(roi.y0 / f), x1: Math.ceil(roi.x1 / f), y1: Math.ceil(roi.y1 / f) };
  const rMin = Math.max(4, rMinFull / f), rMax = rMaxFull / f;
  const pad = rMax + 2;
  const edges = edgePoints(ds.gray, ds.w, ds.h, { x0: sroi.x0 - pad, y0: sroi.y0 - pad, x1: sroi.x1 + pad, y1: sroi.y1 + pad }, { keepFraction: opts.keepFraction ?? 0.28, minMag: opts.minMag ?? 18, ref: dsRef });
  if (edges.n < 20) return [];
  // 圓心投票：每票權重 1/r，讓大圈小圈的「一整圈」總票數相同
  const aw = sroi.x1 - sroi.x0 + 1, ah = sroi.y1 - sroi.y0 + 1;
  const acc = new Float32Array(aw * ah);
  const rLo = Math.max(3, Math.floor(rMin * 0.3));
  for (let i = 0; i < edges.n; i++) {
    const x = edges.xs[i] - sroi.x0, y = edges.ys[i] - sroi.y0, dx = edges.ux[i], dy = edges.uy[i];
    for (let r = rLo; r <= rMax; r++) {
      const wgt = 1 / r;
      let cx = Math.round(x + r * dx), cy = Math.round(y + r * dy);
      if (cx >= 0 && cy >= 0 && cx < aw && cy < ah) acc[cy * aw + cx] += wgt;
      cx = Math.round(x - r * dx); cy = Math.round(y - r * dy);
      if (cx >= 0 && cy >= 0 && cx < aw && cy < ah) acc[cy * aw + cx] += wgt;
    }
  }
  const blurred = boxBlur3(acc, aw, ah);
  const peaks = topPeaks(blurred, aw, ah, opts.peakCount ?? 24, Math.max(3, rMin * 0.5));
  const cands = [];
  for (const p of peaks) {
    const cx = p.x + sroi.x0, cy = p.y + sroi.y0;
    const cover = ringCoverage(edges, cx, cy, rMax, { sectors: 24, relTol: 0.03, fill: opts.fill ?? 0.5, w: ds.w, h: ds.h });
    const rp = coveragePeaks(cover, rLo, rMax, 0.45);
    const outerC = rp.filter(q => q.r >= rMin && q.cover >= (opts.minCover ?? 0.62));
    if (!outerC.length) continue;
    // 可能的外徑不只一個（同心圈），每個都留下來，交給細修與後續動態一致性去選
    for (const o of outerC) {
      const rings = rp.filter(q => q.r < o.r - 1.5 && q.cover >= (opts.minCover ?? 0.62)).map(q => q.r);
      cands.push({ cx, cy, r: o.r, rings: [...rings, o.r], coarse: o.cover });
    }
  }
  const out = [];
  for (const c of cands) {
    const full = refineAtFullRes(gray, w, h, c.cx * f + (f - 1) / 2, c.cy * f + (f - 1) / 2, c.rings.map(r => r * f), f, opts.ref, !!opts.lenient);
    if (!full) continue;
    let score = full.coverage * (1 + 0.12 * Math.min(3, full.rings.length - 1));
    if (opts.hint) {
      const d = Math.hypot(full.cx - opts.hint.x, full.cy - opts.hint.y);
      const sg = opts.hintSigma ?? full.r * 1.2;
      score *= 0.25 + 0.75 * Math.exp(-(d * d) / (2 * sg * sg));
    }
    out.push({ ...full, score });
  }
  // 同一顆槓片常有好幾圈（外緣、外緣內側的凸緣、內圈）。同心的候選合併成一顆，
  // 外徑取「夠完整的最外圈」：比例尺要用真正的外緣，取到內側凸緣會讓速度整體偏高。
  out.sort((a, b) => b.score - a.score);
  const groups = [];
  for (const c of out) {
    const g = groups.find(q => Math.hypot(q[0].cx - c.cx, q[0].cy - c.cy) < Math.max(q[0].r, c.r) * 0.12);
    if (g) g.push(c); else groups.push([c]);
  }
  const uniq = [];
  for (const g of groups) {
    const bestCov = Math.max(...g.map(c => c.coverage));
    const ok = g.filter(c => c.coverage >= Math.max(0.55, bestCov * 0.72));
    const outer = ok.reduce((a, b) => (b.r > a.r ? b : a), ok[0] ?? g[0]);
    const rings = [...new Set(g.flatMap(c => c.rings).filter(r => r <= outer.r + 0.5).map(r => Math.round(r * 2) / 2))].sort((a, b) => a - b);
    // 相鄰太近的圈只留一個
    const rr = [];
    for (const r of rings) if (!rr.length || r - rr[rr.length - 1] > Math.max(2.5, outer.r * 0.04)) rr.push(r);
    if (Math.abs(rr[rr.length - 1] - outer.r) > 0.5) rr.push(outer.r); else rr[rr.length - 1] = outer.r;
    uniq.push({ ...outer, rings: rr, score: Math.max(...g.map(c => c.score)) });
  }
  uniq.sort((a, b) => b.score - a.score);
  return uniq.slice(0, opts.maxCandidates ?? 6);
}

function edges2(gray, w, h, cx, cy, reach, ref, lenient) {
  const pad = reach + 4;
  return edgePoints(gray, w, h, { x0: cx - pad, y0: cy - pad, x1: cx + pad, y1: cy + pad }, { keepFraction: lenient ? 0.4 : 0.3, minMag: lenient ? 10 : 14, ref });
}

function refineAtFullRes(gray, w, h, cx, cy, ringsGuess, f, ref, lenient) {
  const rOuterGuess = Math.max(...ringsGuess);
  const slack = Math.max(3, f * 2, rOuterGuess * 0.05);
  const pad = rOuterGuess + slack + 4;
  const edges = edgePoints(gray, w, h, { x0: cx - pad, y0: cy - pad, x1: cx + pad, y1: cy + pad }, { keepFraction: lenient ? 0.4 : 0.24, minMag: lenient ? 10 : 22, ref });
  if (edges.n < 30) return null;
  let c = refineCenter(edges, cx, cy, ringsGuess, { tol: Math.max(2.5, f * 1.5), iters: 8 });
  if (!Number.isFinite(c.cx) || Math.hypot(c.cx - cx, c.cy - cy) > slack * 2) c = { cx, cy };
  const cover = ringCoverage(edges, c.cx, c.cy, rOuterGuess + slack, { sectors: 36, relTol: 0.02, fill: lenient ? 0.35 : 0.5, w, h });
  const rp = coveragePeaks(cover, 4, rOuterGuess + slack, lenient ? 0.4 : 0.5);
  const near = rp.filter(q => Math.abs(q.r - rOuterGuess) <= slack);
  if (!near.length) return null;
  let outerPeak = near.reduce((a, b) => (b.cover > a.cover ? b : a));
  if (outerPeak.cover < (lenient ? 0.42 : 0.55)) return null;
  // 再往外看一點：很多槓片外緣內側有一圈明顯的凸緣，真正的外緣對比較弱。
  // 外面 18% 以內若還有一圈夠完整的邊緣，那才是外徑。
  {
    const reachOut = outerPeak.r * 1.18 + 2;
    const cov2 = ringCoverage(edges2(gray, w, h, c.cx, c.cy, reachOut, ref, lenient), c.cx, c.cy, reachOut, { sectors: 36, relTol: 0.02, fill: 0.35, w, h });
    const rp2 = coveragePeaks(cov2, outerPeak.r + Math.max(2.5, outerPeak.r * 0.03), reachOut, 0.42);
    const farther = rp2.filter(q => q.cover >= Math.max(0.45, outerPeak.cover * 0.55));
    if (farther.length) outerPeak = farther[farther.length - 1];
  }
  const eOut = edges2(gray, w, h, c.cx, c.cy, outerPeak.r * 1.05 + 3, ref, lenient);
  const rr = refineRadius(eOut, c.cx, c.cy, outerPeak.r, Math.max(2.5, outerPeak.r * 0.03));
  const rings = rp.filter(q => q.r < rr.r - Math.max(3, rr.r * 0.06) && q.cover >= 0.6 && q.r > rr.r * 0.1).map(q => q.r);
  rings.push(rr.r);
  const c2 = refineCenter(edges, c.cx, c.cy, rings, { tol: 2.2, iters: 6 });
  if (Number.isFinite(c2.cx)) c = c2;
  return { cx: c.cx, cy: c.cy, r: rr.r, rings, coverage: outerPeak.cover, rms: c.rms ?? NaN };
}

/**
 * 用兩格影像（槓鈴在高處與低處各一格）找槓片：
 *   1. 在 a 影格只留「兩格之間會動的邊緣」找圓，靜止的器材與牆上的圓形物體被消掉。
 *   2. 對每個候選，拿它在 a 的外觀去 b 影格比對（verify 由呼叫端提供，通常是 NCC）；
 *      位移要和手腕位移一致才算數。這一步確認「這顆圓真的跟著人一起動」。
 * a, b: { gray, hint:{x,y} }；opts: { w, h, bodyH, verify(candidate, predicted) → {x,y,score} }
 * 回傳 { plate, moved:{x,y}, score, candidates }；找不到時 plate 為 null。
 */
export function findPlateByMotion(a, b, opts) {
  const fwd = findOneWay(a, b, opts);
  const bwd = findOneWay(b, a, opts);
  // 兩個方向各找一次（槓片在高處可能被畫面上緣切到，在低處可能被身體或器材擋到）
  let best = null;
  if (fwd.plate) best = { ...fwd, frame: 'a' };
  if (bwd.plate && (!best || bwd.score > best.score)) best = { ...bwd, frame: 'b' };
  const candidates = [...fwd.candidates.map(c => ({ ...c, frame: 'a' })), ...bwd.candidates.map(c => ({ ...c, frame: 'b' }))];
  if (!best) return { plate: null, score: 0, candidates, confident: false };
  // 自動採用的門檻：外圈要夠完整，而且在另一格確實比對得到
  const confident = best.plate.coverage >= (opts.acceptCoverage ?? 0.68) && best.ncc >= 0.45;
  return { ...best, candidates, confident };
}

function findOneWay(a, b, opts) {
  const { w, h, bodyH } = opts;
  const rMin = opts.rMin ?? bodyH * 0.05, rMax = opts.rMax ?? bodyH * 0.42;
  const reach = opts.reach ?? bodyH * 0.5;
  const cands = detectPlates(a.gray, w, h, { rMin, rMax, hint: a.hint, hintReach: reach, hintSigma: bodyH * 0.25, ref: b.gray, minCover: 0.5, fill: 0.4, maxCandidates: 8, peakCount: 30 });
  const dwx = b.hint.x - a.hint.x, dwy = b.hint.y - a.hint.y;
  const dist = Math.hypot(dwx, dwy);
  let best = null;
  for (const c of cands) {
    if (!opts.verify) { if (!best || c.score > best.score) best = { plate: c, score: c.score, moved: null, ncc: NaN }; continue; }
    const pred = { x: c.cx + dwx, y: c.cy + dwy };
    const m = opts.verify(a, b, c, pred, Math.max(c.r * 0.6, dist * 0.2));
    if (!m || m.score < 0.4) continue;
    const mvx = m.x - c.cx, mvy = m.y - c.cy;
    // 實際位移至少要有手腕位移的一半，而且方向一致；靜止物體在這裡被排除
    const along = dist > 1 ? (mvx * dwx + mvy * dwy) / dist : 0;
    if (dist > c.r * 0.3 && along < dist * 0.5) continue;
    // 外圈完整度用平方加權：槓片邊緣是完整的圓，肩膀、頭這類圓弧只有一段
    const score = c.coverage * c.coverage * (0.5 + 0.5 * m.score) * (c.score / Math.max(1e-6, c.coverage));
    if (!best || score > best.score) best = { plate: c, score, moved: { x: mvx, y: mvy }, ncc: m.score };
  }
  return best ? { ...best, candidates: cands } : { plate: null, score: 0, candidates: cands };
}

/**
 * 邊緣內外的明暗是否一致。真的槓片是一整片：外緣內側幾乎整圈都比外側暗（或都比較亮）。
 * 背景裡湊巧排成圓弧的邊緣（人、架子、牆）則是有的地方內暗、有的地方內亮。
 * 回傳 { polarity: 0–1（1 = 整圈一致）, sign: 內側比較暗是 -1, n: 有效的方向數 }。
 * 取樣位置離邊緣遠一點（0.7–0.8r 與 1.15–1.25r），槓片被斜拍成橢圓（寬高比 ≥ 0.8）時仍然有效。
 */
export function rimPolarity(gray, w, h, cx, cy, r, opts = {}) {
  const n = opts.sectors ?? 36, thr = opts.minDiff ?? 8;
  let pos = 0, neg = 0, valid = 0;
  const mean = (a, f0, f1) => {
    let s = 0, c = 0;
    for (let q = 0; q < 3; q++) {
      const rr = r * (f0 + (f1 - f0) * q / 2);
      for (let da = -1; da <= 1; da++) {
        const ang = a + da * (Math.PI / n) * 0.5;
        const x = Math.round(cx + rr * Math.cos(ang)), y = Math.round(cy + rr * Math.sin(ang));
        if (x < 0 || y < 0 || x >= w || y >= h) return NaN;
        s += gray[y * w + x]; c++;
      }
    }
    return s / c;
  };
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const inner = mean(a, 0.7, 0.8), outer = mean(a, 1.15, 1.25);
    if (Number.isNaN(inner) || Number.isNaN(outer)) continue;
    valid++;
    const d = inner - outer;
    if (d > thr) pos++; else if (d < -thr) neg++;
  }
  if (valid < n * 0.5) return { polarity: 0, sign: 0, n: valid };
  return { polarity: Math.max(pos, neg) / valid, sign: neg >= pos ? -1 : 1, n: valid };
}
