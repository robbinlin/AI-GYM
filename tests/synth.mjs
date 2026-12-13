// 合成測試影片：一顆有紋理的槓片在雜亂背景前做已知軌跡的運動，用來量追蹤與速度計算的誤差。
// 所有「真值」都由解析式算出，不經過任何影像處理。

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** 最小急動度（min-jerk）曲線：0→1，速度鐘形。回傳位置比例與速度比例（對 τ 的導數）。 */
function minJerk(u) {
  if (u <= 0) return [0, 0];
  if (u >= 1) return [1, 0];
  return [10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5, 30 * u ** 2 - 60 * u ** 3 + 30 * u ** 4];
}

/**
 * 產生一組深蹲的槓鈴垂直位置真值。
 * reps: [{ depth(m), down(s), pause(s), up(s) }]；回傳 pos(t)、vel(t)（公尺、向上為正）與每下的真值。
 */
export function makeTrajectory({ reps, lead = 0.8, rest = 0.7, driftX = 0.02 }) {
  const segs = [];
  let t = lead;
  const truth = [];
  for (const r of reps) {
    const t0 = t, t1 = t0 + r.down, t2 = t1 + (r.pause ?? 0.1), t3 = t2 + r.up;
    segs.push({ t0, t1, t2, t3, depth: r.depth });
    // min-jerk 的平均速度 = 位移/時間，峰值速度 = 1.875 × 平均
    truth.push({ tStart: t2, tEnd: t3, rom: r.depth, duration: r.up, mv: r.depth / r.up, pv: 1.875 * r.depth / r.up, eccDuration: r.down });
    t = t3 + rest;
  }
  const total = t + 0.3;
  const pos = (tt) => {
    for (const s of segs) {
      if (tt < s.t0) return 0;
      if (tt < s.t1) return -s.depth * minJerk((tt - s.t0) / (s.t1 - s.t0))[0];
      if (tt < s.t2) return -s.depth;
      if (tt < s.t3) return -s.depth * (1 - minJerk((tt - s.t2) / (s.t3 - s.t2))[0]);
    }
    return 0;
  };
  const vel = (tt) => {
    for (const s of segs) {
      if (tt < s.t0) return 0;
      if (tt < s.t1) return -s.depth * minJerk((tt - s.t0) / (s.t1 - s.t0))[1] / (s.t1 - s.t0);
      if (tt < s.t2) return 0;
      if (tt < s.t3) return s.depth * minJerk((tt - s.t2) / (s.t3 - s.t2))[1] / (s.t3 - s.t2);
    }
    return 0;
  };
  // 水平方向：下蹲時往前飄 driftX，站起時回來
  const posX = (tt) => driftX * (-pos(tt) / Math.max(...reps.map(r => r.depth)));
  return { pos, vel, posX, total, truth };
}

function plateIntensity(rho, theta, style) {
  // rho：到圓心距離／半徑；theta：已扣掉槓片轉角
  const dark = style === 'dark';
  const base = dark ? 28 : 150;
  if (rho < 0.10) return 205;                 // 槓鈴套筒端面
  if (rho < 0.17) return 110;                 // 卡扣
  if (rho < 0.20) return dark ? 60 : 90;
  if (rho < 0.52) {                           // 內盤：幾條放射狀紋路
    const spoke = Math.cos(theta * 5) > 0.82 && rho > 0.26 && rho < 0.46;
    return spoke ? base + 55 : base + 6;
  }
  if (rho < 0.57) return dark ? 72 : 95;      // 內圈凸緣
  if (rho < 0.92) {                           // 外盤：一段一段的字樣
    const a = ((theta % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3);
    const letter = a < 0.35 && rho > 0.68 && rho < 0.82 && Math.sin(theta * 40) > -0.2;
    return letter ? (dark ? 170 : 40) : base;
  }
  return dark ? 66 : 110;                     // 外緣
}

/**
 * 建立場景（背景只算一次）。opts: { w, h, style:'dark'|'light', clutter, posts, postInFront, seed }
 */
export function makeScene(opts) {
  const { w, h } = opts;
  const rand = rng(opts.seed ?? 7);
  const bg = new Float32Array(w * h);
  const dim = opts.dimBackground ? 0.35 : 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bg[y * w + x] = (70 + 50 * (y / h) + 25 * Math.sin(x / 90) + 12 * Math.sin(y / 37 + x / 61)) * dim;
  const clutter = opts.clutter ?? 14;
  for (let k = 0; k < clutter; k++) {         // 靜止的雜物：方塊與圓（掛片架上的槓片）
    const cx = rand() * w, cy = rand() * h, sz = 20 + rand() * 90, val = (30 + rand() * 190) * (opts.dimBackground ? 0.5 : 1);
    const circle = rand() < 0.45;
    for (let y = Math.max(0, Math.floor(cy - sz)); y < Math.min(h, cy + sz); y++) for (let x = Math.max(0, Math.floor(cx - sz)); x < Math.min(w, cx + sz); x++) {
      const inside = circle ? ((x - cx) ** 2 + (y - cy) ** 2 <= sz * sz) : (Math.abs(x - cx) < sz * 0.6 && Math.abs(y - cy) < sz);
      if (inside) bg[y * w + x] = val + (circle && ((x - cx) ** 2 + (y - cy) ** 2 < (sz * 0.15) ** 2) ? 60 : 0);
    }
  }
  const posts = (opts.posts ?? [0.18, 0.8]).map(p => ({ x: p * w, hw: 9 }));
  const drawPosts = (img) => { for (const p of posts) for (let y = 0; y < h; y++) for (let x = Math.max(0, Math.round(p.x - p.hw)); x <= Math.min(w - 1, Math.round(p.x + p.hw)); x++) img[y * w + x] = 215 - 30 * Math.abs(x - p.x) / p.hw; };
  if (!opts.postInFront) drawPosts(bg);
  return { ...opts, bg, drawPosts, rand };
}

/** 畫一格：槓片中心 (cx,cy)、半徑 r、轉角 angle；blur = 曝光期間的垂直位移（像素），用多次曝光平均模擬動態模糊。 */
export function renderFrame(scene, { cx, cy, r, angle = 0, blurX = 0, blurY = 0, noise = 3 }) {
  const { w, h, bg } = scene;
  const img = Float32Array.from(bg);
  const sub = Math.max(1, Math.min(5, Math.ceil(Math.hypot(blurX, blurY) / 2)));
  const x0 = Math.max(0, Math.floor(cx - r - Math.abs(blurX) - 2)), x1 = Math.min(w - 1, Math.ceil(cx + r + Math.abs(blurX) + 2));
  const y0 = Math.max(0, Math.floor(cy - r - Math.abs(blurY) - 2)), y1 = Math.min(h - 1, Math.ceil(cy + r + Math.abs(blurY) + 2));
  const SS = 2;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let acc = 0, cov = 0;
      for (let s = 0; s < sub; s++) {
        const f = sub === 1 ? 0 : s / (sub - 1) - 0.5;
        const pcx = cx + blurX * f, pcy = cy + blurY * f;
        for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
          const dx = x + (sx + 0.5) / SS - 0.5 - pcx, dy = y + (sy + 0.5) / SS - 0.5 - pcy;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d <= r) { acc += plateIntensity(d / r, Math.atan2(dy, dx) - angle, scene.style ?? 'dark'); cov++; }
        }
      }
      const tot = sub * SS * SS;
      if (cov) img[y * w + x] = (acc + (tot - cov) * bg[y * w + x]) / tot;
    }
  }
  if (scene.postInFront) scene.drawPosts(img);
  const out = new Uint8Array(w * h);
  const rand = scene.rand;
  for (let i = 0; i < w * h; i++) {
    let v = img[i];
    if (noise) { const u = rand() + rand() + rand() + rand() - 2; v += u * noise * 1.73; }
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}

/**
 * 產生整段合成影片的影格與真值。
 * cfg: { w, h, fps, rPx, plateM, reps, style, shutter(曝光佔一格的比例), rotate(rad/s), noise, ... }
 */
export function* synthFrames(cfg) {
  const traj = cfg.traj ?? makeTrajectory({ reps: cfg.reps, driftX: cfg.driftX ?? 0.02 });
  const scene = makeScene(cfg);
  const pxPerM = (2 * cfg.rPx) / (cfg.plateM ?? 0.45);
  const n = Math.floor(traj.total * cfg.fps);
  const cx0 = cfg.cx0 ?? cfg.w * 0.55, cy0 = cfg.cy0 ?? cfg.h * 0.30;
  const shutter = cfg.shutter ?? 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / cfg.fps;
    const cx = cx0 + traj.posX(t) * pxPerM, cy = cy0 - traj.pos(t) * pxPerM;
    const blurY = -traj.vel(t) * pxPerM * shutter / cfg.fps;
    const gray = renderFrame(scene, { cx, cy, r: cfg.rPx, angle: (cfg.rotate ?? 0) * Math.sin(t * 1.3), blurY, noise: cfg.noise ?? 3 });
    yield { index: i, t, gray, w: cfg.w, h: cfg.h, truth: { cx, cy, y: traj.pos(t), v: traj.vel(t) } };
  }
  return traj;
}

/** 把畫面以 (cx,cy) 為中心壓扁（qx、qy < 1）：模擬鏡頭偏斜時槓片變成橢圓。 */
export function squeezeFrame(gray, w, h, cx, cy, qx, qy = 1) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = cy + (y - cy) / qy; const y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = cx + (x - cx) / qx; const x0 = Math.floor(sx), fx = sx - x0;
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) { out[y * w + x] = 40; continue; }
      const i = y0 * w + x0;
      out[y * w + x] = (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
    }
  }
  return out;
}

/** 把整張圖平移 (dx,dy)（雙線性，邊界補最近的像素）：模擬手持晃動。 */
export function shiftFrame(g, w, h, dx, dy) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(w - 1.001, Math.max(0, x - dx)), sy = Math.min(h - 1.001, Math.max(0, y - dy));
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
    out[y * w + x] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
  }
  return out;
}

/** 測試用的手持晃動：慢的飄移加上快的抖動（像素）。 */
export function handShake(t, amp = 1) {
  return { dx: amp * (9 * Math.sin(t * 2.1) + 3 * Math.sin(t * 7.3)), dy: amp * (12 * Math.sin(t * 1.3 + 1) + 2.5 * Math.sin(t * 9.1)) };
}
