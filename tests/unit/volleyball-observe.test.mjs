// 排球觀測層的單元測試：分塊幾何、球候選點（在程式產生的合成畫面上）、重複格、固定機位檢查、候選點聯集。
// 全部用合成影像，不用任何實拍影片。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTiles, chooseTiling, letterbox, fromLetterbox, toLetterbox, insideTileContent, mergeTiles, fuseTileSplits, nms, iou, roiFromPolygon } from '../../js/sports/volleyball/tiling.js';
import { createBallCandidateExtractor, defaultRadiusRange, radiusRangeFrom, isDuplicate, createStaticCameraMeter, mergeCandidates, greyFromRGBA, STATIC_THRESHOLD, suppressStationary, createCutDetector } from '../../js/sports/volleyball/ballcand.js';
import { torsoHist, torsoRegion } from '../../js/app/volleyball-detect.js';
import { heatComponents } from '../../js/app/volleyball-ballnet.js';
import { observeVideo, MAX_SEGMENT_SEC } from '../../js/app/volleyball-observe.js';

// ---------- 合成畫面 ----------
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (x, y) => { let h = (x * 374761393 + y * 668265263) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** 有紋理的背景（連續函數＋固定的格點雜訊），sx、sy 是取樣座標（平移、縮放用）。 */
const texture = (sx, sy) => 110 + 35 * Math.sin(sx * 0.21 + sy * 0.05) * Math.cos(sy * 0.17) + 18 * (hash(Math.round(sx), Math.round(sy)) - 0.5);
function disc(g, W, H, cx, cy, r, val) {
  for (let y = Math.max(0, Math.floor(cy - r - 1)); y <= Math.min(H - 1, Math.ceil(cy + r + 1)); y++)
    for (let x = Math.max(0, Math.floor(cx - r - 1)); x <= Math.min(W - 1, Math.ceil(cx + r + 1)); x++) {
      const a = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(x - cx, y - cy)));
      if (a > 0) g[y * W + x] = g[y * W + x] * (1 - a) + val * a;
    }
}
/**
 * 產生 n 格灰階畫面。ball：'bright' | 'dark' | null。distract：會動的干擾物（大人形、3 個小塊、閃爍的單點雜訊）。
 * pan：每格水平平移幾個像素；zoom：每格放大比例。回傳 { frames, ballPos }。
 */
function makeScene({ W = 640, H = 360, n = 60, ball = 'bright', distract = true, pan = 0, zoom = 0, noise = 2, seed = 1 } = {}) {
  const R = rng(seed), frames = [], ballPos = [];
  const blobs = [[200, 120], [420, 260], [520, 90]].map(([x, y]) => ({ x, y }));
  for (let i = 0; i < n; i++) {
    const g = new Float32Array(W * H), s = 1 + zoom * i, cx = W / 2, cy = H / 2;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = texture(cx + (x - cx) / s + pan * i, cy + (y - cy) / s);
    disc(g, W, H, 600, 40, 5, 240);                       // 不動的亮塊：永遠不該成為候選點
    if (distract) {
      const px = 100 + 2 * i;                              // 大人形：太大，要被大小過濾掉
      for (let y = 180; y < 260; y++) for (let x = px; x < px + 30; x++) g[y * W + x] = 40;
      for (const b of blobs) { b.x += (R() - 0.5) * 3; b.y += (R() - 0.5) * 3; disc(g, W, H, b.x, b.y, 2.5, 200); }
      for (let k = 0; k < 200; k++) { const j = (R() * W * H) | 0; g[j] = R() < 0.5 ? 0 : 255; } // 單點雜訊
    }
    if (ball) {
      const bx = 60 + 9 * i, by = 300 - 14 * i + 0.25 * i * i;  // 拋物線
      disc(g, W, H, bx, by, 3.5, ball === 'bright' ? 235 : 20);
      ballPos.push([bx, by]);
    }
    if (noise) for (let j = 0; j < g.length; j++) g[j] += (R() + R() + R() - 1.5) * noise * 2;
    frames.push(g);
  }
  return { frames, ballPos, W, H };
}

// ---------- 分塊 ----------
test('分塊：塊落在 ROI 內、聯集蓋滿 ROI、相鄰塊重疊約 20%', () => {
  const roi = [0, 250, 1280, 470];
  for (const tl of ['2x1', '3x1', { cols: 2, rows: 2 }]) {
    const tiles = makeTiles(1280, 720, roi, tl);
    for (const t of tiles) assert.ok(t.x >= roi[0] && t.y >= roi[1] && t.x + t.w <= roi[0] + roi[2] && t.y + t.h <= roi[1] + roi[3], `塊超出 ROI：${JSON.stringify(t)}`);
    for (let y = roi[1]; y < roi[1] + roi[3]; y += 7) for (let x = roi[0]; x < roi[0] + roi[2]; x += 7)
      assert.ok(tiles.some(t => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h), `(${x},${y}) 沒被任何塊蓋到`);
  }
  const t2 = makeTiles(1280, 720, roi, '2x1');
  assert.equal(t2.length, 2);
  const ov = (t2[0].x + t2[0].w - t2[1].x) / t2[0].w;
  assert.ok(Math.abs(ov - 0.2) < 0.01, `重疊 ${ov}`);
  assert.deepEqual(makeTiles(1280, 720, roi, '1x1'), [{ x: 0, y: 250, w: 1280, h: 470 }]);
});

test('分塊數：寬 ROI 切 2 塊、接近正方形或小的 1 塊、很寬的 3 塊，最多 3 塊', () => {
  assert.equal(chooseTiling([0, 250, 1280, 470]).cols, 2);
  assert.equal(chooseTiling([0, 150, 1280, 450]).cols, 2);
  assert.equal(chooseTiling([100, 100, 600, 500]).cols, 1);
  assert.equal(chooseTiling([0, 0, 400, 120]).cols, 1);              // 小：長邊不到 448×1.3
  assert.equal(chooseTiling([0, 0, 1920, 400]).cols, 3);
  assert.equal(chooseTiling([0, 0, 20000, 100]).cols, 3);
  assert.equal(chooseTiling([0, 0, 20000, 100]).mode, '3x1');
});

test('補邊成正方形：座標來回換算不變，補出來的灰邊上的框不算', () => {
  const tile = { x: 569, y: 250, w: 711, h: 470 };
  for (const side of [undefined, 448]) {
    const lb = letterbox(tile, side);
    assert.equal(lb.side, side ?? 711);
    const b = { x: 600.5, y: 300.25, w: 40, h: 120, score: 0.8 };
    const back = fromLetterbox(toLetterbox(b, tile, lb), tile, lb);
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(back[k] - b[k]) < 1e-9, k);
    assert.equal(back.score, 0.8);
  }
  const lb = letterbox(tile);
  // 正方形畫布上 (100,100) 的點 → 原畫面 (669, 350)
  const m = fromLetterbox({ x: 100, y: 100, w: 10, h: 10 }, tile, lb);
  assert.deepEqual([m.x, m.y], [669, 350]);
  assert.ok(insideTileContent({ x: 300, y: 300, w: 20, h: 60 }, tile, lb));
  assert.ok(!insideTileContent({ x: 300, y: 600, w: 20, h: 60 }, tile, lb), '中心在下方灰邊（470 以下）的框要排除');
});

test('合併：重複框去掉、被包含的半身框去掉、不同的人保留', () => {
  const a = { x: 100, y: 100, w: 40, h: 120, score: 0.9 };
  const dup = { x: 103, y: 98, w: 41, h: 118, score: 0.7 };
  const half = { x: 100, y: 100, w: 40, h: 60, score: 0.5 };
  const other = { x: 400, y: 100, w: 40, h: 120, score: 0.6 };
  const m = mergeTiles([dup, half, other, a]);
  assert.equal(m.length, 2);
  assert.ok(m.includes(a) && m.includes(other));
  assert.equal(nms([a, dup], 0.5).length, 1);
  // 同一塊裡被大框包住的小框是另一個（被擋住的）人，要保留；不同塊才當成切開的半身框丟掉
  const front = { x: 100, y: 100, w: 60, h: 160, score: 0.9, tile: 0 }, behind = { x: 110, y: 110, w: 25, h: 50, score: 0.5, tile: 0 };
  assert.equal(mergeTiles([front, behind]).length, 2);
  assert.equal(mergeTiles([front, { ...behind, tile: 1 }]).length, 1);
  assert.ok(iou(a, a) > 0.999 && iou(a, other) === 0);
});

test('合併：被塊邊界切成左右兩半的人接回一個框', () => {
  const roi = [0, 250, 1280, 470], tiles = makeTiles(1280, 720, roi, '2x1');
  const e0 = tiles[0].x + tiles[0].w, e1 = tiles[1].x; // 711、569
  const left = { x: 500, y: 400, w: e0 - 500, h: 200, score: 0.6 }, right = { x: e1, y: 402, w: 800 - e1, h: 198, score: 0.7 };
  const far = { x: 100, y: 400, w: 40, h: 120, score: 0.9 };
  assert.equal(mergeTiles([left, right, far]).length, 3, '前提：一般合併去不掉這一對');
  const f = fuseTileSplits([left, right, far], tiles, roi);
  assert.equal(f.length, 2);
  const big = f.find(b => b.w > 200);
  assert.ok(big && big.x === 500 && big.x + big.w === 800 && big.score === 0.7, JSON.stringify(f));
  // 不貼著內部邊界的兩個框（兩個並排的人）不能合併
  const p1 = { x: 300, y: 400, w: 60, h: 150, score: 0.8 }, p2 = { x: 350, y: 400, w: 60, h: 150, score: 0.8 };
  assert.equal(fuseTileSplits([p1, p2], tiles, roi).length, 2);
});

test('ROI：由球場多邊形外擴，往上多擴，夾在畫面內', () => {
  const poly = [[200, 400], [1080, 400], [1250, 650], [30, 650]];
  const [x, y, w, h] = roiFromPolygon(poly, 1280, 720, 0.15);
  for (const [u, v] of poly) assert.ok(u >= x && u <= x + w && v >= y && v <= y + h);
  assert.ok(400 - y > (y + h) - 650, '上方外擴要比下方多（人站在場上時身體在腳點上方）');
  assert.ok(x >= 0 && y >= 0 && x + w <= 1280 && y + h <= 720);
  assert.equal(y, 400 - 2 * 0.15 * 250);
  assert.deepEqual(roiFromPolygon([], 640, 360), [0, 0, 640, 360]);
  assert.deepEqual(roiFromPolygon([{ u: -50, v: 10 }, { u: 700, v: 300 }], 640, 360, 0), [0, 10, 640, 290]);
});

// ---------- 球候選點 ----------
function runExtractor(scene, opts) {
  const ex = createBallCandidateExtractor(scene.W, scene.H, opts), out = [];
  for (let i = 0; i < scene.frames.length; i++) { const r = ex.push(scene.frames[i]); if (r) out[i - 1] = r; }
  return out;
}
for (const kind of ['bright', 'dark']) {
  test(`球候選點：${kind === 'bright' ? '亮' : '暗'}的球在有紋理、干擾物和雜訊的背景上移動，95% 以上的格在前 10 名內`, () => {
    const sc = makeScene({ ball: kind, seed: kind === 'bright' ? 3 : 4 });
    const out = runExtractor(sc);
    let hit = 0, tot = 0, rank1 = 0;
    for (let i = 1; i < sc.frames.length - 1; i++) {
      const [bx, by] = sc.ballPos[i];
      if (bx < 5 || bx > sc.W - 5 || by < 5 || by > sc.H - 5) continue;
      tot++;
      const k = out[i].cands.findIndex(c => Math.hypot(c.u - bx, c.v - by) <= 1.5 * 7);
      if (k >= 0) hit++; if (k === 0) rank1++;
      assert.ok(out[i].cands.length <= 10);
      // 不動的亮塊（600,40）和大人形永遠不該出現
      assert.ok(!out[i].cands.some(c => Math.hypot(c.u - 600, c.v - 40) < 8), `第 ${i} 格：不動的亮塊成了候選點`);
      assert.ok(!out[i].cands.some(c => c.w > 20 || c.h > 20), `第 ${i} 格：大塊沒被過濾`);
    }
    assert.ok(tot >= 40, `球在畫面內的格數 ${tot}`);
    assert.ok(hit / tot >= 0.95, `命中 ${hit}/${tot}`);
    assert.ok(rank1 / tot >= 0.5, `第 1 名 ${rank1}/${tot}`);
  });
}

test('球候選點：只有雜訊的靜止畫面沒有任何候選點；半徑範圍外的球被過濾', () => {
  const st = makeScene({ ball: null, distract: false, seed: 5 });
  const out = runExtractor(st);
  assert.equal(out.filter(Boolean).length, st.frames.length - 2);
  assert.ok(out.filter(Boolean).every(r => r.cands.length === 0), '靜止畫面出現候選點');
  // 呼叫端給的半徑範圍（例如來自校正）比球小很多：球要被濾掉
  const sc = makeScene({ ball: 'bright', distract: false, seed: 6 });
  const small = runExtractor(sc, { rMin: 0.5, rMax: 1.2, rPrior: 0.8 });
  const near = small.filter(Boolean).filter((r, i) => r.cands.some(c => Math.hypot(c.u - sc.ballPos[i + 1][0], c.v - sc.ballPos[i + 1][1]) < 6)).length;
  assert.ok(near <= 2, `太大的球仍被留下 ${near} 格`);
});

test('球半徑範圍：預設隨畫面寬度縮放，呼叫端的半徑換算到分析影像', () => {
  assert.deepEqual(defaultRadiusRange(640), { rMin: 1.2, rMax: 7, rPrior: 3 });
  assert.equal(defaultRadiusRange(1280).rMax, 14);
  const r = radiusRangeFrom(8, 0.5, 640);  // 原始畫面半徑 8 px，分析影像縮一半 → 4 px
  assert.equal(r.rPrior, 4); assert.ok(r.rMin < 4 && r.rMax > 4);
  const r2 = radiusRangeFrom([4, 12], 0.5, 640);
  assert.ok(Math.abs(r2.rMin - 1.2) < 1e-9 && Math.abs(r2.rMax - 7.2) < 1e-9, JSON.stringify(r2));   // 幾何範圍 2–6 px 放寬成 1.2–7.2
  assert.deepEqual(radiusRangeFrom(undefined, 0.5, 640), defaultRadiusRange(640));
});

test('灰階轉換：BT.601 權重', () => {
  const g = greyFromRGBA(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 100, 100, 100, 255]), 4, 1);
  assert.deepEqual(Array.from(g, v => +v.toFixed(2)), [76.25, 149.68, 29.07, 100]);
});

test('重複格：重複的畫面認得出來；有雜訊的相鄰格、只有球在動的乾淨畫面都不算重複', () => {
  const sc = makeScene({ ball: 'bright', seed: 7, n: 6 });
  assert.ok(isDuplicate(sc.frames[2], Float32Array.from(sc.frames[2])));
  const reenc = sc.frames[2].map(v => v + (hash(v | 0, 3) - 0.5) * 0.3); // 重新編碼造成的微小差異
  assert.ok(isDuplicate(sc.frames[2], reenc));
  assert.ok(!isDuplicate(sc.frames[2], sc.frames[3]));
  const clean = makeScene({ ball: 'bright', distract: false, noise: 0, seed: 8, n: 3 });
  assert.ok(!isDuplicate(clean.frames[0], clean.frames[1]), '只有球在動的格被當成重複');
  assert.ok(!isDuplicate(null, sc.frames[0]));
  // 每格重複一次的序列：一半被跳過
  let dups = 0, prev = null;
  for (const f of sc.frames.flatMap(f => [f, Float32Array.from(f)])) { if (isDuplicate(prev, f)) dups++; else prev = f; }
  assert.equal(dups, sc.frames.length);
});

test('固定機位檢查：固定鏡頭通過；平移、變焦的鏡頭被標出', () => {
  const score = (opts) => {
    const sc = makeScene({ n: 75, ...opts }), m = createStaticCameraMeter();
    sc.frames.forEach((g, i) => m.push(g, sc.W, sc.H, i / 25));
    return m.result();
  };
  const fixed = score({ seed: 9 });
  assert.ok(fixed.pairs >= 5 && fixed.ok === true && fixed.score > 0.9, JSON.stringify(fixed));
  const panning = score({ seed: 10, pan: 2 });
  assert.equal(panning.ok, false, JSON.stringify(panning));
  const zooming = score({ seed: 11, zoom: 0.004 });
  assert.equal(zooming.ok, false, JSON.stringify(zooming));
  assert.equal(fixed.threshold, STATIC_THRESHOLD);
  assert.equal(createStaticCameraMeter().result().score, null);
});

test('候選點聯集：學習式的排前面、相近的不重複、最多 10 個', () => {
  const net = [{ u: 100, v: 100, r: 4, score: 0.9 }];
  const diff = [{ u: 103, v: 101, r: 3, score: 0.8 }, { u: 300, v: 50, r: 3, score: 0.5 }];
  const m = mergeCandidates(net, diff);
  assert.equal(m.length, 2);
  assert.deepEqual(m.map(c => [c.u, c.src]), [[100, 'net'], [300, 'diff']]);
  const many = Array.from({ length: 15 }, (_, i) => ({ u: i * 50, v: 0, r: 3, score: 1 - i / 20 }));
  const m2 = mergeCandidates([], many);
  assert.equal(m2.length, 10); assert.equal(m2[9].u, 450);
  assert.equal(mergeCandidates([{ u: 0, v: 0, r: 2 }], many).length, 10);
  assert.equal(mergeCandidates([{ u: 0, v: 0, r: 2 }], many)[0].src, 'net');
  assert.deepEqual(mergeCandidates([], []), []);
});

// ---------- 不動的候選點 ----------
/** 球沿拋物線飛（原始像素，每格 vx、初速 vy、重力 g），回傳每格的位置。 */
const flight = (n, { x0 = 100, y0 = 500, vx = 6, vy = -14, g = 0.5 } = {}) => Array.from({ length: n }, (_, i) => ({ u: x0 + vx * i, v: y0 + vy * i + 0.5 * g * i * i, r: 6, score: 0.9 }));
const has = (cs, p, tol = 0.01) => cs.some(c => Math.hypot(c.u - p.u, c.v - p.v) <= tol);

test('不動的候選點：一直在同一處的點去掉，飛過它的球每一格都留下', () => {
  const ball = flight(40, { x0: 100, y0: 300, vx: 7, vy: 0, g: 0 });     // 水平飛過 (240,300)
  const blob = { u: 240.5, v: 300.5, r: 5, score: 0.95 };
  const frames = ball.map((b, i) => [{ ...blob, u: blob.u + (i % 3) * 0.5 }, b]);
  const r = suppressStationary(frames, { rPrior: 6 });
  frames.forEach((cs, i) => {
    assert.ok(has(r.frames[i], ball[i]), `第 ${i} 格的球被去掉了`);
    // 球正好疊在不動點上的那一格，兩者是同一個位置，留哪一個都可以
    if (Math.hypot(ball[i].u - blob.u, ball[i].v - blob.v) > 6) assert.ok(!r.frames[i].some(c => c.score === 0.95), `第 ${i} 格的不動點還在`);
  });
  assert.ok(r.removed >= 38, `去掉 ${r.removed}`);
  assert.ok(r.rescued >= 1, '球經過不動點的那一格應該被救回');
});

test('不動的候選點：閃爍（不連續但反覆回到同一點）的點去掉；短暫停留（7 格）的點保留', () => {
  const N = 200, frames = Array.from({ length: N }, () => []);
  for (let i = 0; i < N; i++) if (i % 18 < 4) frames[i].push({ u: 510 + (i % 2), v: 106, r: 6, score: 0.8 });   // 每 18 格亮 4 格
  for (let i = 50; i < 57; i++) frames[i].push({ u: 900, v: 400, r: 6, score: 0.7 });                        // 停 7 格
  for (let i = 120; i < 128; i++) frames[i].push({ u: 300, v: 200, r: 6, score: 0.6 });                     // 停 8 格
  const r = suppressStationary(frames, { rPrior: 6 });
  assert.ok(!r.frames.some(cs => cs.some(c => c.score === 0.8)), '閃爍點沒有去掉');
  assert.equal(r.frames.slice(50, 57).filter(cs => cs.some(c => c.score === 0.7)).length, 7);
  assert.equal(r.frames.slice(120, 128).filter(cs => cs.some(c => c.score === 0.6)).length, 0);
  assert.equal(r.byRule.run, 8);
});

test('不動的候選點：拋物線頂點附近每格只移動 1–2 px 的球不去掉；重複格（每個位置出現兩次）也不去掉', () => {
  // 端線機位看高球：水平幾乎不動，垂直在頂點附近變慢（實拍 16.6 秒的頂點：每格 1、2、4、5 px，影像加速度約 1 px／格²）
  const apex = flight(30, { x0: 690, y0: 120, vx: 0.3, vy: -14, g: 1 });
  const r = suppressStationary(apex.map(b => [b]), { rPrior: 6 });
  assert.equal(r.removed, 0, `頂點的球被去掉 ${r.removed} 格`);
  const doubled = flight(30).flatMap(b => [[b], [{ ...b }]]);
  assert.equal(suppressStationary(doubled, { rPrior: 6 }).removed, 0);
  // 半徑大一倍時容許距離也大一倍：同樣 4 px 的抖動，rPrior 6 會留下、rPrior 12 會判成不動
  const jitter = Array.from({ length: 10 }, (_, i) => [{ u: 400 + (i % 2) * 4, v: 300, r: 6 }]);   // 10 格：不到「反覆出現」的 12 格
  assert.equal(suppressStationary(jitter, { rPrior: 6 }).removed, 0);
  assert.equal(suppressStationary(jitter, { rPrior: 12 }).removed, 10);
  assert.deepEqual(suppressStationary([], {}).frames, []);
});

test('剪接偵測：單格整張畫面突變算一次剪接；固定畫面、連續平移都不算', () => {
  const run = (frames, W, H) => { const d = createCutDetector(); frames.forEach((g, i) => d.push(g, W, H, i / 25)); return d.result(); };
  const a = makeScene({ n: 20, seed: 12, W: 320, H: 180 }), b = makeScene({ n: 20, seed: 13, W: 320, H: 180, pan: 0 });
  const other = b.frames.map(g => g.map((v, j) => 255 - v + (j % 7)));          // 另一個鏡頭：完全不同的畫面
  const cut = run([...a.frames, ...other], 320, 180);
  assert.equal(cut.count, 1); assert.equal(cut.cuts[0].index, 20);
  assert.equal(run(a.frames, 320, 180).count, 0);
  assert.equal(run(makeScene({ n: 30, seed: 14, W: 320, H: 180, pan: 3 }).frames, 320, 180).count, 0);
});

// ---------- 其他 ----------
test('球衣直方圖：24 格、總和 1，紅和藍分得開，同色相似度接近 1', () => {
  const patch = (r, g, b, n = 100) => { const a = new Uint8ClampedArray(n * 4); for (let i = 0; i < n; i++) a.set([r, g, b, 255], i * 4); return a; };
  const red = torsoHist(patch(200, 30, 30), 10, 10), blue = torsoHist(patch(30, 30, 200), 10, 10), white = torsoHist(patch(240, 240, 240), 10, 10);
  assert.equal(red.length, 24);
  assert.ok(Math.abs(red.reduce((a, b) => a + b) - 1) < 1e-3);
  const bc = (a, b) => a.reduce((s, x, i) => s + Math.sqrt(x * b[i]), 0); // tracker.js 的比較方式
  assert.ok(bc(red, red) > 0.999);
  assert.ok(bc(red, blue) < 0.01 && bc(red, white) < 0.01 && bc(blue, white) < 0.01);
  assert.deepEqual(torsoRegion({ x: 100, y: 100, w: 40, h: 100 }, 1280, 720), { x: 110, y: 120, w: 20, h: 35 });
  assert.equal(torsoRegion({ x: 1279, y: 100, w: 40, h: 100 }, 1280, 720), null);
});

test('學習式偵測的熱度圖解碼：依面積排序、中心正確', () => {
  const W = 64, H = 32, hm = new Float32Array(W * H);
  for (let y = 10; y < 13; y++) for (let x = 20; x < 23; x++) hm[y * W + x] = 0.9;  // 3×3，中心 (21,11)
  hm[5 * W + 50] = 0.7;                                                             // 1 個像素
  hm[20 * W + 5] = 0.4;                                                             // 門檻以下
  const c = heatComponents(hm, W, H, 0.5);
  assert.equal(c.length, 2);
  assert.deepEqual([c[0].u, c[0].v, c[0].area], [21, 11, 9]);
  assert.deepEqual([c[1].u, c[1].v], [50, 5]);
  assert.ok(Math.abs(c[0].score - 0.9) < 1e-6);
});

test(`分析片段超過 ${MAX_SEGMENT_SEC} 秒：在讀任何畫面前就以中文說明拒絕`, async () => {
  const fake = { videoWidth: 1280, videoHeight: 720, duration: 300 };
  await assert.rejects(observeVideo(fake, { t0: 10, t1: 75 }), (e) => e.code === 'SEGMENT_TOO_LONG' && /最長 60 秒/.test(e.message) && /65\.0 秒/.test(e.message));
  await assert.rejects(observeVideo(fake, { t0: 20, t1: 10 }), /起點必須早於終點/);
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(observeVideo(fake, { t0: 0, t1: 5, signal: ctl.signal }), (e) => e.name === 'AbortError');
});
