// 樣板比對（零均值正規化互相關，NCC）追蹤：純函式。
// 槓片邊緣在暗背景下常常看不清楚，但中心的套筒、字樣、內圈紋理很穩定，
// 所以追蹤主要靠比對整塊外觀，圓形邊緣只用來細修。

import { edgePoints, refineCenter, ringCoverage } from './plate.js';

/** 取出以 (cx,cy) 為中心、半徑 hw 的方形區塊並縮小 f 倍（面積平均）。超出畫面的部分補邊緣值。 */
export function extractPatch(gray, w, h, cx, cy, hw, f) {
  const size = 2 * hw + 1;
  const n = Math.max(3, Math.floor(size / f));
  const out = new Float32Array(n * n);
  const x0 = Math.round(cx) - Math.floor(n * f / 2), y0 = Math.round(cy) - Math.floor(n * f / 2);
  const inv = 1 / (f * f);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) {
        let yy = y0 + j * f + dy; yy = yy < 0 ? 0 : yy >= h ? h - 1 : yy;
        const row = yy * w;
        for (let dx = 0; dx < f; dx++) {
          let xx = x0 + i * f + dx; xx = xx < 0 ? 0 : xx >= w ? w - 1 : xx;
          s += gray[row + xx];
        }
      }
      out[j * n + i] = s * inv;
    }
  }
  return { data: out, n, f, x0, y0 };
}

/**
 * 建立樣板：圓形遮罩、零均值。levels 為各層的縮小倍率（粗 → 細）。
 * opts.mx、opts.my：槓片成橢圓時，水平／垂直半徑相對於較長那一軸的比例（≤1）。
 * 遮罩跟著縮成橢圓，背景才不會混進樣板裡把追蹤慢慢拉走。
 */
export function makeTemplate(gray, w, h, cx, cy, r, opts = {}) {
  const hw = Math.max(8, Math.round(r * (opts.extent ?? 0.92)));
  const coarseF = Math.max(1, Math.round(hw / (opts.coarseHalf ?? 14)));
  const fineF = Math.max(1, Math.round(hw / (opts.fineHalf ?? 44)));
  const levels = [];
  for (const f of [coarseF, fineF]) {
    const p = extractPatch(gray, w, h, cx, cy, hw, f);
    const n = p.n, c = (n - 1) / 2, rad = n / 2;
    const mx = opts.mx ?? 1, my = opts.my ?? 1;
    const idx = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const u = (i - c) / mx, v = (j - c) / my; if (u * u + v * v <= rad * rad) idx.push(j * n + i); }
    let m = 0;
    for (const k of idx) m += p.data[k];
    m /= idx.length;
    let ss = 0;
    const t = new Float32Array(idx.length);
    for (let q = 0; q < idx.length; q++) { t[q] = p.data[idx[q]] - m; ss += t[q] * t[q]; }
    levels.push({ f, n, idx: Int32Array.from(idx), t, norm: Math.sqrt(ss) });
  }
  // 樣板以整數像素為中心取樣，ox/oy 記下真正中心與取樣中心的小數差
  return { hw, levels, r, cx, cy, ox: cx - Math.round(cx), oy: cy - Math.round(cy) };
}

function nccAt(img, iw, ih, lvl, ox, oy) {
  // img 是已縮小的影像，(ox,oy) 是樣板左上角在 img 的整數位置
  const { n, idx, t, norm } = lvl;
  if (ox < 0 || oy < 0 || ox + n > iw || oy + n > ih) return -1;
  let s = 0, s2 = 0, st = 0;
  const cnt = idx.length;
  for (let q = 0; q < cnt; q++) {
    const k = idx[q];
    const v = img[(oy + ((k / n) | 0)) * iw + ox + (k % n)];
    s += v; s2 += v * v; st += v * t[q];
  }
  const varI = s2 - s * s / cnt;
  if (varI < 1e-3 || norm < 1e-3) return 0;
  return st / (Math.sqrt(varI) * norm);
}

function parabola(l, c, r) {
  const d = l - 2 * c + r;
  if (Math.abs(d) < 1e-9) return 0;
  const o = 0.5 * (l - r) / d;
  return o < -0.5 ? -0.5 : o > 0.5 ? 0.5 : o;
}

/** 把影像中 (cx,cy) 附近的區域縮小 f 倍，回傳縮小圖與座標換算資訊。 */
function regionAtScale(gray, w, h, cx, cy, half, f) {
  let x0 = Math.floor(cx - half), y0 = Math.floor(cy - half);
  const size = Math.ceil(2 * half) + 1;
  const n = Math.max(3, Math.floor(size / f));
  const img = new Float32Array(n * n);
  const inv = 1 / (f * f);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) {
        let yy = y0 + j * f + dy; yy = yy < 0 ? 0 : yy >= h ? h - 1 : yy;
        const row = yy * w;
        for (let dx = 0; dx < f; dx++) {
          let xx = x0 + i * f + dx; xx = xx < 0 ? 0 : xx >= w ? w - 1 : xx;
          s += gray[row + xx];
        }
      }
      img[j * n + i] = s * inv;
    }
  }
  return { img, n, x0, y0, f };
}

/**
 * 在 (px,py) 周圍 ±search 像素內找樣板。回傳 { x, y, score }（x,y 為樣板中心的次像素位置）。
 * 粗層先掃整個範圍，細層在粗層最佳點附近精修並做拋物線內插。
 */
export function matchTemplate(gray, w, h, tpl, px, py, search) {
  const [coarse, fine] = tpl.levels;
  // --- 粗層 ---
  let f = coarse.f;
  let half = tpl.hw + search + f;
  let reg = regionAtScale(gray, w, h, px, py, half, f);
  let best = -2, bx = 0, by = 0;
  const maxO = reg.n - coarse.n;
  for (let oy = 0; oy <= maxO; oy++) {
    for (let ox = 0; ox <= maxO; ox++) {
      const sc = nccAt(reg.img, reg.n, reg.n, coarse, ox, oy);
      if (sc > best) { best = sc; bx = ox; by = oy; }
    }
  }
  // 樣板中心（原圖座標）
  let cxF = reg.x0 + (bx + coarse.n / 2) * f, cyF = reg.y0 + (by + coarse.n / 2) * f;
  if (fine.f === coarse.f) {
    const l = nccAt(reg.img, reg.n, reg.n, coarse, bx - 1, by), r = nccAt(reg.img, reg.n, reg.n, coarse, bx + 1, by);
    const u = nccAt(reg.img, reg.n, reg.n, coarse, bx, by - 1), d = nccAt(reg.img, reg.n, reg.n, coarse, bx, by + 1);
    return { x: cxF + parabola(l, best, r) * f - 0.5, y: cyF + parabola(u, best, d) * f - 0.5, score: best };
  }
  // --- 細層 ---
  const f2 = fine.f;
  const s2 = f + f2;
  half = tpl.hw + s2 + f2;
  reg = regionAtScale(gray, w, h, cxF, cyF, half, f2);
  let b2 = -2, fx = 0, fy = 0;
  const max2 = reg.n - fine.n;
  const scores = new Float32Array((max2 + 1) * (max2 + 1)).fill(-2);
  for (let oy = 0; oy <= max2; oy++) {
    for (let ox = 0; ox <= max2; ox++) {
      const sc = nccAt(reg.img, reg.n, reg.n, fine, ox, oy);
      scores[oy * (max2 + 1) + ox] = sc;
      if (sc > b2) { b2 = sc; fx = ox; fy = oy; }
    }
  }
  const at = (ox, oy) => (ox < 0 || oy < 0 || ox > max2 || oy > max2) ? b2 : scores[oy * (max2 + 1) + ox];
  const sx = parabola(at(fx - 1, fy), b2, at(fx + 1, fy)), sy = parabola(at(fx, fy - 1), b2, at(fx, fy + 1));
  return {
    x: reg.x0 + (fx + sx + fine.n / 2) * f2 - 0.5,
    y: reg.y0 + (fy + sy + fine.n / 2) * f2 - 0.5,
    score: b2,
  };
}

/**
 * 槓片追蹤器：外觀比對＋圓形邊緣細修。
 *   1. 用「近期樣板」T1 在預測位置附近找（T1 每格更新，所以槓片轉動、光線變化都跟得上）。
 *   2. 用圓形邊緣把圓心修到次像素。圓不受轉動影響、是絕對位置，可防止樣板逐格更新累積漂移。
 *   3. 邊緣不清楚時（暗背景、被遮住），改用固定的初始樣板 T0 確認；再不行才只用 T1 的結果。
 * 回傳的 mode：'rim'（邊緣確認）、'anchor'（初始樣板確認）、'flow'（只靠近期樣板）、'lost'。
 */
export function createPlateTracker(gray, w, h, init, opts0 = {}) {
  // 鏡頭偏斜時槓片是橢圓：把邊緣點拉回正圓再做圓形確認，樣板遮罩也用橢圓
  const ell = init.ellipse && init.ellipse.a > 0 && init.ellipse.b > 0 ? init.ellipse : null;
  const R = ell ? Math.max(ell.a, ell.b) : init.r;
  const mx = ell ? ell.a / R : 1, my = ell ? ell.b / R : 1;
  const opts = ell ? { ...opts0, mx, my } : opts0;
  if (ell) init = { ...init, cx: ell.cx ?? init.cx, cy: ell.cy ?? init.cy, r: R, rings: [R] };
  const rings = init.rings && init.rings.length ? init.rings.slice() : [init.r];
  const t0 = makeTemplate(gray, w, h, init.cx, init.cy, init.r, opts);
  const st = {
    cx: init.cx, cy: init.cy, r: init.r, rings, vx: 0, vy: 0, lost: 0, flowRun: 0, unconf: 0, off: null,
    search: opts.search ?? Math.max(12, init.r * 0.45),
    t0, t1: t0,
    minScore: opts.minScore ?? 0.45, anchorScore: opts.anchorScore ?? 0.6,
    rimCover: opts.rimCover ?? 0.5, useRim: opts.useRim ?? true,
  };
  /** 從 (x, y) 出發，用圓形（或橢圓）邊緣確認並細修位置。 */
  function rimCheck(g, gw, gh, x, y) {
    const out = { ok: false, soft: false, x, y, cv: 0, rank: 0 };
    const bandHi = Math.round(st.r + Math.max(6, st.r * 0.12)); // 外緣之外檢查到這裡
    const pad = bandHi + 2;
    const edges = edgePoints(g, gw, gh, { x0: x - pad, y0: y - pad, x1: x + pad, y1: y + pad }, { keepFraction: 0.24, minMag: 18 });
    if (ell && edges.n) {
      // 以目前位置為中心，把橢圓拉成半徑 R 的正圓；法線依反轉置矩陣變換
      for (let i = 0; i < edges.n; i++) {
        edges.xs[i] = x + (edges.xs[i] - x) / mx; edges.ys[i] = y + (edges.ys[i] - y) / my;
        const nx = edges.ux[i] * mx, ny = edges.uy[i] * my, m = Math.hypot(nx, ny) || 1;
        edges.ux[i] = nx / m; edges.uy[i] = ny / m;
      }
    }
    if (edges.n < 24) return out;
    const ref = refineCenter(edges, x, y, st.rings, { tol: 2.2, iters: 6 });
    if (!Number.isFinite(ref.cx)) return out;
    const sx = ref.cx, sy = ref.cy; // 拉伸空間的圓心
    // 換回影像座標
    const rx = ell ? x + (sx - x) * mx : sx, ry = ell ? y + (sy - y) * my : sy;
    if (Math.hypot(rx - x, ry - y) > Math.max(3, st.r * 0.05)) return out;
    const cover = ell
      ? ringCoverage(edges, sx, sy, bandHi, { sectors: 36, relTol: 0.02, fill: 0.35 })
      : ringCoverage(edges, sx, sy, bandHi, { sectors: 36, relTol: 0.02, w: gw, h: gh });
    // 外緣被相近亮度的背景吃掉時，改看槓片內部的同心圓（輪轂、唇邊），這些不受背景影響
    let cv = cover[Math.round(st.r)] ?? 0;
    for (const rr of st.rings) {
      // 只用離外緣夠遠的內圈：太靠近外緣的圈（唇邊）在模糊時會和外緣互相錯配，圓心會偏半個間距
      if (rr < st.r * 0.35 || rr < 12 || rr > st.r * 0.85) continue;
      const c = cover[Math.round(rr)] ?? 0;
      if (c > cv) cv = c;
    }
    // 外緣之外不該再有一圈：有的話代表把內側的唇邊當成外緣了（只用來比較不同起點，不單獨否決）
    let outer = 0;
    for (let rr = Math.round(st.r + Math.max(3, st.r * 0.04)); rr <= bandHi; rr++) { const c = cover[rr] ?? 0; if (c > outer) outer = c; }
    out.cv = cv; out.rank = cv - 0.6 * outer;
    if (cv >= st.rimCover) { out.ok = true; out.x = rx; out.y = ry; }
    else {
      // 任何一圈同心圓還看得到、而且圓心幾乎不用修：位置不動（避免錯配），但算作「還在槓片上」
      let any = 0;
      for (const rr of st.rings) { const c = cover[Math.round(rr)] ?? 0; if (c > any) any = c; }
      if (any >= st.rimCover && Math.hypot(rx - x, ry - y) <= 2) out.soft = true;
    }
    return out;
  }
  return {
    state: st,
    /**
     * hintDelta：外部提供的這一格預期位移（例如手腕位移），追丟時用來重新接上。
     * anchor：這一格身體參考點（肩或手腕）的位置。槓片相對它的位置幾乎不變，
     *         看不清楚邊緣時用來獨立確認「還在槓片上」，沒有漂走。
     */
    track(g, gw, gh, hintDelta, anchor) {
      let px = st.cx + st.vx, py = st.cy + st.vy;
      if (st.lost && hintDelta) { px = st.cx + hintDelta.x; py = st.cy + hintDelta.y; }
      const search = st.search * (1 + Math.min(4, st.lost) * 0.5);
      const m1 = matchTemplate(g, gw, gh, st.t1, px - st.t1.ox, py - st.t1.oy, search);
      let x = m1.x + st.t1.ox, y = m1.y + st.t1.oy, score = m1.score, mode = 'flow';
      let found = score >= st.minScore;
      if (found) {
        let rimOK = false, softRim = false;
        let m0 = null;
        if (st.useRim) {
          // 從兩個起點各做一次邊緣確認：近期樣板的位置、初始樣板的位置。
          // 槓片外緣內側常有一圈唇邊，快速移動（模糊）後近期樣板可能剛好偏一個「唇邊間距」，
          // 這時唇邊會被當成外緣、看起來也像確認成功；初始樣板不會累積偏移，可以把它拉回來。
          const c1 = rimCheck(g, gw, gh, x, y);
          let best = c1;
          m0 = matchTemplate(g, gw, gh, st.t0, x - st.t0.ox, y - st.t0.oy, Math.max(3, st.t0.levels[0].f * 1.5, st.r * 0.14));
          const ax = m0.x + st.t0.ox, ay = m0.y + st.t0.oy;
          const two = opts0.twoStart ?? 'rank';
          if (two !== 'off' && m0.score >= st.anchorScore * 0.9 && Math.hypot(ax - x, ay - y) > 1.5) {
            const c0 = rimCheck(g, gw, gh, ax, ay);
            if (two === 'rank') { if (c0.ok && (!c1.ok || c0.rank > c1.rank + 0.08)) best = c0; }
            else if (two === 't0first') { if (c0.ok && (!c1.ok || c0.rank >= c1.rank - 0.1)) best = c0; }
            else if (two === 'rescue') { if (c0.ok && !c1.ok) best = c0; }
          }
          if (best.ok) { x = best.x; y = best.y; mode = 'rim'; rimOK = true; score = Math.max(score, best.cv); }
          else softRim = c1.soft;
        }
        if (!rimOK) {
          // 只靠近期樣板連續走了幾格之後，可能已經累積漂移，把初始樣板的搜尋範圍放寬來拉回
          const wide = st.flowRun >= 2;
          const reach = wide ? Math.max(8, st.r * 0.14) : Math.max(4, st.r * 0.06);
          if (!m0) m0 = matchTemplate(g, gw, gh, st.t0, x - st.t0.ox, y - st.t0.oy, Math.max(3, st.t0.levels[0].f * 1.5, wide ? reach : 0));
          const ax = m0.x + st.t0.ox, ay = m0.y + st.t0.oy;
          if (m0.score >= st.anchorScore && Math.hypot(ax - x, ay - y) <= reach) { x = ax; y = ay; mode = 'anchor'; score = Math.max(score, m0.score); }
        }
        const nvx = x - st.cx, nvy = y - st.cy;
        st.vx = st.lost ? 0 : 0.7 * nvx + 0.3 * st.vx;
        st.vy = st.lost ? 0 : 0.7 * nvy + 0.3 * st.vy;
        st.cx = x; st.cy = y; st.lost = 0;
        st.flowRun = mode === 'flow' ? st.flowRun + 1 : 0;
        if (m1.score >= 0.5) st.t1 = makeTemplate(g, gw, gh, x, y, st.r, opts);
        // 槓片相對身體參考點的位置：有絕對確認時記下來，之後用來檢查有沒有漂走
        let bodyOK = false;
        if (anchor && Number.isFinite(anchor.x)) {
          const ox = x - anchor.x, oy = y - anchor.y;
          if (mode !== 'flow' || !st.off) st.off = st.off ? { x: 0.8 * st.off.x + 0.2 * ox, y: 0.8 * st.off.y + 0.2 * oy } : { x: ox, y: oy };
          else bodyOK = Math.hypot(ox - st.off.x, oy - st.off.y) <= Math.max(6, st.r * 0.25);
        }
        // 沒有任何獨立確認（圓形邊緣、初始樣板、同心圓、身體參考點）的格數越多，可信度越低
        st.unconf = mode === 'flow' && !softRim && !bodyOK ? st.unconf + 1 : 0;
        if (st.unconf > 3) score *= Math.max(0.3, 1 - (st.unconf - 3) * 0.04);
      } else {
        mode = 'lost';
        st.lost++;
        st.vx *= 0.5; st.vy *= 0.5;
        if (hintDelta) { st.cx += hintDelta.x; st.cy += hintDelta.y; }
      }
      return { cx: found ? x : NaN, cy: found ? y : NaN, conf: Math.max(0, Math.min(1, score)), found, mode, flowRun: st.flowRun, unconf: st.unconf };
    },
  };
}
