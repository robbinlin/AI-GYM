// 共用純計算模組（js/sports/shared/estimate.js、external-load.js、kinseq.js、compare.js）的檢查。不是測試檔（npm test 只收 *.test.mjs）。
// 每個模組一組 [名稱, 檢查函式]；檢查函式收到模組（真的或故意改壞的），不合格時丟出錯誤。
// shared-*.test.mjs 用真的模組逐項跑（每項一個 test）；shared-mutation.test.mjs 把每個公式改壞一處，確認至少一項會失敗。
// 所有的真值都是解析解或用已知答案產生的合成資料（tests/unit/shared-synth.mjs）。
import assert from 'node:assert/strict';
import { rng, synthSwing } from './shared-synth.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
const relClose = (a, b, rel, msg = '') => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${msg} ${a} 和 ${b} 差超過 ${rel * 100}%（${((a - b) / b * 100).toFixed(1)}%）`);

// =====================================================================================================
// estimate.js
// =====================================================================================================
export const estimateChecks = [
  ['propagate：線性函數的誤差＝各項係數 × σ 的平方和開根號（解析解）', (M) => {
    const r = M.propagate(({ x, y }) => 3 * x - 2 * y + 5, { x: { value: 2, sd: 0.5 }, y: { value: 7, sd: 1.5 } });
    close(r.value, 3 * 2 - 2 * 7 + 5, 1e-12, '值');
    close(r.err, Math.hypot(3 * 0.5, 2 * 1.5), 1e-6, '誤差');
    close(r.partials.x, 3, 1e-6, '∂/∂x'); close(r.partials.y, -2, 1e-6, '∂/∂y');
    close(r.contrib.x, 1.5, 1e-6, 'x 的貢獻'); close(r.contrib.y, 3, 1e-6, 'y 的貢獻');
  }],
  ['propagate：乘積與開根號（一階近似的解析解）；陣列形式的輸入', (M) => {
    const p = M.propagate((x, y) => x * y, [{ value: 4, sd: 0.1 }, { value: 5, sd: 0.2 }]);
    close(p.value, 20, 1e-12); close(p.err, Math.hypot(5 * 0.1, 4 * 0.2), 1e-6, '乘積');
    const g = 9.81, hh = 0.40, sh = 0.02;
    const v = M.propagate(({ h }) => Math.sqrt(g * h / 2), { h: { value: hh, sd: sh } });
    close(v.err, 0.5 * Math.sqrt(g / 2) / Math.sqrt(hh) * sh, 1e-6, '√(g·h/2)');
  }],
  ['propagate：extra（公式本身的估計標準誤）用平方和合併；σ＝0 的輸入不貢獻（Sayers 1999 的例子）', (M) => {
    const r = M.propagate(({ h, BM }) => 60.7 * h + 45.3 * BM - 2055, { h: { value: 40, sd: 1.2 }, BM: { value: 75, sd: 0 } }, { extra: [350] });
    close(r.value, 60.7 * 40 + 45.3 * 75 - 2055, 1e-9, '值');
    close(r.err, Math.hypot(60.7 * 1.2, 350), 1e-4, '誤差');
    assert.equal(r.contrib.BM, 0);
    assert.deepEqual(r.contrib.extra, [350]);
  }],
  ['propagate：和蒙地卡羅模擬的標準差一致（非線性、小誤差；20000 次，差 ≤ 4%）', (M) => {
    const f = ({ m, a, v }) => m * (9.81 + a) * v;   // 槓鈴功率 P = m·(g + a)·v
    const inp = { m: { value: 100, sd: 1.5 }, a: { value: 1.2, sd: 0.3 }, v: { value: 0.8, sd: 0.03 } };
    const r = M.propagate(f, inp);
    const R = rng(11); const xs = [];
    for (let i = 0; i < 20000; i++) xs.push(f({ m: R.normal(100, 1.5), a: R.normal(1.2, 0.3), v: R.normal(0.8, 0.03) }));
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
    relClose(r.err, sd, 0.04, '傳遞 vs 模擬');
  }],
  ['est：誤差超過數值的 30 % 不顯示並說明原因；剛好 30 % 照樣顯示；估計值一定要有誤差', (M) => {
    const ok = M.est(10, 3);
    assert.equal(ok.show, true, '30 % 要顯示');
    close(ok.rel, 0.3, 1e-12);
    const bad = M.est(10, 3.01);
    assert.equal(bad.show, false);
    assert.match(bad.reason, /估不準/);
    assert.equal(M.est(10, NaN).show, false, '沒有誤差的估計值不顯示');
    assert.equal(M.est(10, 1, { maxRel: 0.05 }).show, false, 'maxRel 可以改');
    assert.equal(M.est(-10, 2).show, true, '負數用絕對值算比例');
    close(M.est(-10, 2).rel, 0.2, 1e-12, '負數的誤差比例');
    assert.equal(M.est(-10, 4).show, false, '負數、誤差 40 %');
  }],
  ['est：缺必要輸入（null、NaN）時寫「填…後顯示」，不是 0 或 NaN；量測值不需要誤差', (M) => {
    const e = M.est(null, null, { inputs: { BM: { value: null, label: '體重' }, h: 0.4 } });
    assert.equal(e.show, false); assert.equal(e.reason, '填體重後顯示'); assert.deepEqual(e.missing, ['體重']);
    const e2 = M.est(500, 40, { inputs: { BM: NaN } });
    assert.equal(e2.show, false); assert.match(e2.reason, /填BM後顯示/);
    const m = M.est(0.52, undefined, { level: 'measure' });
    assert.equal(m.show, true); assert.equal(m.err, 0);
    const hid = M.est(1, 0.1, { level: 'hidden' });
    assert.equal(hid.show, false, '隱藏的一律不顯示');
    assert.equal(M.est(NaN, 1).show, false, '數字不是有限值不顯示');
  }],
  ['fmtEst：共用格式「72 ± 9 W／kg（估計）」；量測沒有 ±；負號用「−」；不顯示時回傳原因', (M) => {
    assert.equal(M.fmtEst(M.est(72.2, 8.6), { unit: 'W／kg' }), '72 ± 9 W／kg（估計）');
    assert.equal(M.fmtEst(M.est(0.523, 0.031), { unit: 'm/s', digits: 2 }), '0.52 ± 0.03 m/s（估計）');
    assert.equal(M.fmtEst(M.est(72.2, 0, { level: 'measure' }), { unit: 'W／kg' }), '72 W／kg');
    assert.equal(M.fmtEst(M.est(-3.2, 0.8), { digits: 1 }), '−3.2 ± 0.8（估計）');
    assert.equal(M.fmtEst(M.est(10, 5)), M.est(10, 5).reason);
    assert.equal(M.fmtNum(-0.04, 1), '0.0', '−0.0 不出現');
  }],
  ['gateOf／gated：閘門表沒有或不認得 → hidden；等級取比較嚴格的一個', (M) => {
    const G = { a: 'measure', b: 'estimate', c: { level: 'hidden' }, d: 'bogus', e: { level: 'estimate' } };
    assert.equal(M.gateOf(G, 'a'), 'measure'); assert.equal(M.gateOf(G, 'b'), 'estimate'); assert.equal(M.gateOf(G, 'c'), 'hidden');
    assert.equal(M.gateOf(G, 'd'), 'hidden'); assert.equal(M.gateOf(G, 'zz'), 'hidden'); assert.equal(M.gateOf(G, 'e'), 'estimate');
    assert.equal(M.gateOf(null, 'a'), 'hidden'); assert.equal(M.gateOf(G, 'toString'), 'hidden');
    assert.equal(M.gated(G, 'c', M.est(10, 1)).show, false, '閘門關掉的不顯示');
    assert.equal(M.gated(G, 'b', M.est(10, 1, { level: 'measure' })).level, 'estimate', '量測被閘門降成估計');
    assert.equal(M.gated(G, 'a', M.est(10, 1)).level, 'estimate', '閘門不會把估計升成量測');
  }],
];

// =====================================================================================================
// external-load.js
// =====================================================================================================
/** 平滑的場上移動（4 個正弦的和，頻率 0.1–0.4 Hz），真實距離用 400 Hz 數值積分。 */
function courtPath(seed, dur = 60, fps = 12.5) {
  const R = rng(seed);
  const comps = Array.from({ length: 4 }, () => ({ ax: 0.4 + R.u() * 1.0, ay: 0.4 + R.u() * 1.0, f: 0.1 + R.u() * 0.3, px: R.u() * 6.28, py: R.u() * 6.28 }));
  const at = (t) => { let x = 0, y = 0; for (const c of comps) { x += c.ax * Math.sin(2 * Math.PI * c.f * t + c.px); y += c.ay * Math.sin(2 * Math.PI * c.f * t + c.py); } return { x, y }; };
  const pts = []; for (let i = 0; i < dur * fps; i++) { const t = i / fps; pts.push({ t, ...at(t) }); }
  let d = 0, prev = at(0); for (let i = 1; i <= dur * 400; i++) { const q = at(i / 400); d += Math.hypot(q.x - prev.x, q.y - prev.y); prev = q; }
  return { pts, dist: d };
}
const addNoise = (pts, sigma, seed) => { const R = rng(seed); return pts.map(p => ({ t: p.t, x: p.x + R.normal(0, sigma), y: p.y + R.normal(0, sigma) })); };
/** 急加速、維持、急減速的衝刺（直線，方向隨機）。回傳取樣、細的真實速度與加速度（400 Hz）。 */
function sprints(seed, fps = 12.5) {
  const R = rng(seed);
  const fine = []; let t = 0, x = 0, y = 0, v = 0; const dt = 1 / 400;
  for (let k = 0; k < 12; k++) {
    // 最高速度不是明顯低於（2.8–3.2 m/s）就是明顯高於（5–6 m/s）高速門檻 4 m/s，加速度 3.5–5 m/s²（明顯高於門檻 2.5）
    const a = 3.5 + R.u() * 1.5, vTop = R.u() < 0.5 ? 2.8 + R.u() * 0.4 : 5 + R.u(), ta = vTop / a, cruise = 0.5 + R.u() * 1.0, rest = 1.5 + R.u() * 1.5, dir = R.u() * 6.28;
    for (const [dur, acc] of [[rest, 0], [ta, a], [cruise, 0], [ta, -a]]) {
      for (let u = 0; u < dur - 1e-9; u += dt) { const v0 = v; v = Math.max(0, v + acc * dt); x += v * Math.cos(dir) * dt; y += v * Math.sin(dir) * dt; t += dt; fine.push({ t, x, y, v, a: (v - v0) / dt }); }
    }
  }
  const step = Math.round(400 / fps);
  return { fine, pts: fine.filter((_, i) => i % step === 0).map(p => ({ t: p.t, x: p.x, y: p.y })) };
}
/** 測試自己的真值計數（不用模組的函式）：≥ thr 持續 ≥ minSec 的次數。 */
function truthBouts(fine, key, thr, minSec, sign = 1) {
  let n = 0, start = null, last = null;
  for (const p of fine) {
    const on = sign > 0 ? p[key] >= thr : p[key] <= -thr;
    if (on) { if (start == null) start = p.t; last = p.t; } else if (start != null) { if (last - start >= minSec) n++; start = null; }
  }
  if (start != null && last - start >= minSec) n++;
  return n;
}

export const loadChecks = [
  ['距離：位置雜訊 σ = 0／0.05／0.15／0.30 m 時誤差 ≤ 5／5／10／20 %（8 條合成軌跡，每條 60 秒、每秒 12.5 格）', (M) => {
    for (const [sigma, tol] of [[0, 0.05], [0.05, 0.05], [0.15, 0.10], [0.30, 0.20]]) {
      for (let s = 1; s <= 8; s++) {
        const { pts, dist } = courtPath(s);
        const L = M.externalLoad(addNoise(pts, sigma, 100 + s));
        relClose(L.distance, dist, tol, `σ=${sigma} 第 ${s} 條`);
        close(L.time, 60 - 1 / 12.5, 1e-6, '時間');
      }
    }
  }],
  ['距離：靜止的球員 60 秒累計 < 3 m（σ = 0.05 m）；雜訊估計值 ±20 %，σ = 0.30 m 時標 noisy', (M) => {
    for (const [sigma, seed] of [[0.05, 5], [0.05, 6], [0.05, 7]]) {
      const pts = addNoise(Array.from({ length: 750 }, (_, i) => ({ t: i / 12.5, x: 1, y: 2 })), sigma, seed);
      const L = M.externalLoad(pts);
      assert.ok(L.distance < 3, `靜止累計 ${L.distance.toFixed(2)} m`);
      relClose(L.noise, sigma, 0.2, '雜訊估計');
      assert.ok(!L.flags.includes('noisy'));
    }
    const L3 = M.externalLoad(addNoise(Array.from({ length: 750 }, (_, i) => ({ t: i / 12.5, x: 1, y: 2 })), 0.30, 9));
    relClose(L3.noise, 0.30, 0.2, '雜訊估計 0.30');
    assert.ok(L3.flags.includes('noisy') && L3.flags.includes('accelNoisy'), L3.flags.join());
    const { pts } = courtPath(3);
    relClose(M.externalLoad(addNoise(pts, 0.15, 4)).noise, 0.15, 0.2, '移動中的雜訊估計');
  }],
  ['速度區間：四段等速（0.5、2、3、5 m/s 各 10 秒）各區的時間 ±0.6 秒、距離 ±5 %；區間門檻可以改', (M) => {
    const speeds = [0.5, 2, 3, 5], pts = []; let x = 0;
    for (let k = 0; k < 4; k++) for (let i = 0; i < 125; i++) { pts.push({ t: (k * 125 + i) / 12.5, x, y: 0 }); x += speeds[k] / 12.5; }
    const L = M.externalLoad(pts);
    assert.deepEqual(L.zones.map(z => [z.from, z.to]), [[0, 1], [1, 2.5], [2.5, 4], [4, Infinity]]);
    L.zones.forEach((z, k) => { close(z.time, 10, 0.6, `區間 ${k} 時間`); relClose(z.distance, speeds[k] * 10, 0.05, `區間 ${k} 距離`); });
    const L2 = M.externalLoad(pts, { zones: [2.5] });
    assert.equal(L2.zones.length, 2);
    close(L2.zones[0].time, 20, 0.6); close(L2.zones[1].time, 20, 0.6);
  }],
  ['高速移動與加減速：12 次衝刺的計數和真值相同（σ = 0、0.05 m；每秒 12.5、25、30 格）', (M) => {
    for (const fps of [12.5, 25, 30]) for (const sigma of [0, 0.05]) {
      let errA = 0, errD = 0, nA = 0, errH = 0, nH = 0;
      for (let s = 1; s <= 6; s++) {
        const { fine, pts } = sprints(s, fps);
        const L = M.externalLoad(addNoise(pts, sigma, 40 + s));
        const tA = truthBouts(fine, 'a', 2.5, 0.3, 1), tD = truthBouts(fine, 'a', 2.5, 0.3, -1), tH = truthBouts(fine, 'v', 4.0, 0.3, 1);
        assert.ok(L.accelCount != null, `fps=${fps} σ=${sigma} 不應判成雜訊太大`);
        errA += Math.abs(L.accelCount - tA); errD += Math.abs(L.decelCount - tD); nA += tA;
        errH += Math.abs(L.hsrCount - tH); nH += tH;
      }
      assert.ok(errA / nA <= 0.2 && errD / nA <= 0.2, `fps=${fps} σ=${sigma} 加減速誤差 ${(errA / nA * 100).toFixed(0)}% / ${(errD / nA * 100).toFixed(0)}%`);
      assert.ok(nH > 0 && errH / nH <= 0.2, `fps=${fps} σ=${sigma} 高速移動 ${errH}/${nH}`);
    }
  }],
  ['高速移動要持續 0.3 秒：0.24 秒的 8 m/s（平滑後超過 4 m/s 不到 0.3 秒）不算，0.6 秒的 5 m/s 算一次', (M) => {
    const burst = (v, dur) => { const pts = []; let x = 0, t = 0; for (let i = 0; i < 100; i++) { pts.push({ t, x, y: 0 }); x += (t > 3 && t < 3 + dur ? v : 2) / 12.5; t += 1 / 12.5; } return pts; };
    assert.equal(M.externalLoad(burst(8, 0.24)).hsrCount, 0);
    assert.equal(M.externalLoad(burst(5, 0.6)).hsrCount, 1);
    assert.equal(M.externalLoad(burst(5, 0.6), { hsr: 5.5 }).hsrCount, 0, '門檻可以改（數字＝速度）');
  }],
  ['加速與減速分開算：急加速（4 m/s²）、慢慢停（1.5 m/s²，低於門檻）6 次 → 加速 6、減速 0', (M) => {
    const pts = []; let t = 0, x = 0, v = 0; const dt = 1 / 400;
    for (let k = 0; k < 6; k++) for (const [dur, acc] of [[2, 0], [0.8, 4], [0.5, 0], [3.2 / 1.5, -1.5]]) for (let u = 0; u < dur - 1e-9; u += dt) { v = Math.max(0, v + acc * dt); x += v * dt; t += dt; if (Math.round(t * 400) % 32 === 0) pts.push({ t, x, y: 0 }); }
    const L = M.externalLoad(pts);
    assert.equal(L.accelCount, 6); assert.equal(L.decelCount, 0);
  }],
  ['加減速：σ = 0.30 m 時程式自己回報雜訊太大（accelCount 是 null，不是 0）', (M) => {
    const { pts } = sprints(2);
    const L = M.externalLoad(addNoise(pts, 0.30, 3));
    assert.equal(L.accelCount, null); assert.equal(L.decelCount, null);
    assert.ok(L.flags.includes('accelNoisy'));
  }],
  ['斷開：缺的樣本與超過 maxGap 的間隔把軌跡切開，跳過去的位移不算距離', (M) => {
    const a = Array.from({ length: 50 }, (_, i) => ({ t: i / 10, x: i * 0.2, y: 0 }));   // 2 m/s，4.9 秒 → 9.8 m
    const b = Array.from({ length: 50 }, (_, i) => ({ t: 10 + i / 10, x: 50 + i * 0.2, y: 0 }));
    const L = M.externalLoad([...a, ...b]);
    assert.equal(L.runs, 2); assert.ok(L.flags.includes('gaps'));
    relClose(L.distance, 2 * 9.8, 0.05, '兩段的距離');
    const withNull = [...a.slice(0, 25), { t: 2.55, x: null, y: null }, ...a.slice(26)];
    assert.equal(M.externalLoad(withNull).runs, 2, '缺的樣本切開');
    assert.ok(M.externalLoad([]).flags.includes('noData'));
  }],
  ['回合時間：手寫 12 回合逐位核對；沒有時間的回合不當成 0 秒、前後的休息也不算；局間休息另計', (M) => {
    const R = []; let t = 5;
    const durs = [6, 4, 8, 3, 5, 7, 4, 6, 9, 3, 5, 4], rests = [12, 15, 10, 14, 11, 13, 12, 16, 10, 14, 12];
    durs.forEach((d, i) => { R.push({ tStart: t, tEnd: t + d }); t += d + (rests[i] ?? 0); });
    const r = M.temporalLoad(R);
    const W = durs.reduce((a, b) => a + b, 0), S = rests.reduce((a, b) => a + b, 0);
    assert.equal(r.n, 12); assert.equal(r.untimed, 0);
    close(r.work, W, 1e-9); close(r.rest, S, 1e-9); close(r.ratio, W / S, 1e-12);
    close(r.effectiveShare, W / (W + S), 1e-12); close(r.density, 12 / ((W + S) / 60), 1e-9);
    close(r.meanRally, W / 12, 1e-12); close(r.meanRest, S / 11, 1e-12);
    const R2 = R.map((x, i) => (i === 4 ? { tStart: null, tEnd: x.tEnd } : x));
    const r2 = M.temporalLoad(R2);
    assert.equal(r2.n, 11); assert.equal(r2.untimed, 1);
    close(r2.work, W - durs[4], 1e-9, '工作');
    close(r2.rest, S - rests[3] - rests[4], 1e-9, '休息（第 4、5 回合之後的不算）');
    const r3 = M.temporalLoad(R, { maxRest: 15.5 });
    assert.deepEqual(r3.longBreaks, [16]); close(r3.rest, S - 16, 1e-9);
    assert.equal(M.temporalLoad([]).ratio, null);
  }],
  ['搭檔間距：固定的橫向 1 m、縱向 3 m → 間距 √10、前後站位 100 %；時間錯開 0.04 秒照樣對得上；both 條件', (M) => {
    const a = Array.from({ length: 100 }, (_, i) => ({ t: i * 0.08, x: 0.5 * Math.sin(i / 10), y: -2 }));
    const b = Array.from({ length: 100 }, (_, i) => ({ t: i * 0.08 + 0.04, x: 0.5 * Math.sin((i + 0.5) / 10) + 1, y: -5 }));
    const r = M.pairSpacing(a, b);
    assert.ok(r.n >= 98, `配對 ${r.n}`);
    close(r.dist.median, Math.sqrt(10), 0.01); close(r.lateral.median, 1, 0.01); close(r.depth.median, 3, 1e-9);
    assert.equal(r.frontBack, 1); assert.equal(r.sideBySide, 0); assert.equal(r.wideShare, 0);
    assert.equal(M.pairSpacing(a, b, { wide: 3 }).wideShare, 1);
    assert.equal(M.pairSpacing(a, b, { both: (p, q) => p.y > -3 && q.y > -3 }).bothShare, 0);
    const far = b.map(p => ({ ...p, t: p.t + 5 }));
    assert.ok(M.pairSpacing(a, far).n < 40, '時間對不上的不算');
  }],
  ['涵蓋面積：二維常態 σx = 1、σy = 0.5 的 95 % 橢圓面積 π·5.991·0.5（±8 %）', (M) => {
    const R = rng(21); const s = Array.from({ length: 4000 }, () => ({ x: R.normal(3, 1), y: R.normal(-1, 0.5) }));
    relClose(M.coverArea(s), Math.PI * 5.991 * 0.5, 0.08);
    relClose(M.coverArea(s, { p: 0.5 }), Math.PI * 1.3863 * 0.5, 0.08);
    assert.equal(M.coverArea(s.slice(0, 4)), null);
  }],
];

// =====================================================================================================
// kinseq.js
// =====================================================================================================
const ORDER = ['pelvis', 'trunk', 'arm', 'hand'];
export const kinseqChecks = [
  ['120／240 fps：順序全對、由近到遠、峰值時刻與相鄰間隔誤差 ≤ 1 格（各 10 個種子；每格位置雜訊 120 fps 2 mm、240 fps 1 mm，240 fps 另外 2 mm 只查順序）', (M) => {
    for (let seed = 1; seed <= 10; seed++) {
      const S = synthSwing({ fps: 240, noise: 0.002, seed });
      assert.deepEqual(M.kinematicSequence(S.frames, { fps: 240, window: { t0: 0.3, t1: 0.8 } }).order, ORDER, `240 fps 2 mm seed=${seed}`);
    }
    for (const [fps, noise] of [[120, 0.002], [240, 0.001]]) for (let seed = 1; seed <= 10; seed++) {
      const S = synthSwing({ fps, noise, seed });
      const r = M.kinematicSequence(S.frames, { fps, window: { t0: 0.3, t1: 0.8 } });
      assert.equal(r.resolvable, true, r.reason);
      assert.deepEqual(r.order, ORDER, `fps=${fps} seed=${seed}`);
      assert.equal(r.proximalToDistal, true);
      for (const p of r.peaks) assert.ok(Math.abs(p.t - S.truth[p.seg].t) * fps <= 1, `${p.seg} 差 ${((p.t - S.truth[p.seg].t) * fps).toFixed(2)} 格`);
      r.gaps.forEach((g, k) => { const tg = (S.truth[ORDER[k + 1]].t - S.truth[ORDER[k]].t) * 1000; assert.ok(Math.abs(g.ms - tg) <= 1000 / fps, `${g.a}→${g.b} ${g.ms.toFixed(1)} vs ${tg.toFixed(1)} ms`); });
    }
  }],
  ['沒有雜訊時峰值時刻的誤差 ≤ 0.2 格（拋物線內插）', (M) => {
    for (const fps of [120, 240]) {
      const S = synthSwing({ fps, noise: 0, pelvis: { t: 0.5013 }, trunk: { t: 0.5437 }, arm: { t: 0.5791 }, hand: { t: 0.6229 } });
      const r = M.kinematicSequence(S.frames, { fps });
      for (const p of r.peaks) assert.ok(Math.abs(p.t - S.truth[p.seg].t) * fps <= 0.2, `${fps} ${p.seg} 差 ${((p.t - S.truth[p.seg].t) * fps).toFixed(3)} 格`);
    }
  }],
  ['60 fps：回報「幀率不足」，不給順序與間隔（峰值仍然算）', (M) => {
    const S = synthSwing({ fps: 60, noise: 0.002 });
    const r = M.kinematicSequence(S.frames, { fps: 60 });
    assert.equal(r.resolvable, false); assert.equal(r.order, null); assert.equal(r.gaps, null); assert.equal(r.proximalToDistal, null);
    assert.match(r.reason, /幀率不足/);
    assert.equal(r.peaks.length, 4);
    assert.equal(M.kinematicSequence(synthSwing({ fps: 119 }).frames, { fps: 119 }).resolvable, false, '119 fps 也不行');
  }],
  ['手的峰值速度（120 fps，誤差 ≤ 10 %）；骨盆、軀幹、上臂的峰值角速度（合成資料誤差 ≤ 10 %）；scale 是比例尺', (M) => {
    for (const v of [12, 18]) {
      const S = synthSwing({ fps: 120, noise: 0.002, hand: { v } });
      const r = M.kinematicSequence(S.frames, { fps: 120 });
      const by = Object.fromEntries(r.peaks.map(p => [p.seg, p]));
      relClose(by.hand.value, v, 0.10, '手速');
      assert.equal(by.hand.unit, 'm/s');
      for (const s of ['pelvis', 'trunk', 'arm']) { relClose(by[s].value, S.truth[s].value, 0.10, s); assert.equal(by[s].unit, '°/s'); }
      relClose(M.kinematicSequence(S.frames, { fps: 120, scale: 1.1 }).peaks.find(p => p.seg === 'hand').value, by.hand.value * 1.1, 1e-9, 'scale');
    }
  }],
  ['順序反了（手比上臂先到峰值）→ proximalToDistal:false、order 照實；相差不到 2 格 → 列在 ties、proximalToDistal:null', (M) => {
    const S = synthSwing({ fps: 240, arm: { t: 0.63 }, hand: { t: 0.60 } });
    const r = M.kinematicSequence(S.frames, { fps: 240 });
    assert.deepEqual(r.order, ['pelvis', 'trunk', 'hand', 'arm']);
    assert.equal(r.proximalToDistal, false);
    assert.ok(r.gaps[2].ms < 0);
    const T = synthSwing({ fps: 120, arm: { t: 0.58 }, hand: { t: 0.588 } });
    const r2 = M.kinematicSequence(T.frames, { fps: 120 });
    assert.deepEqual(r2.ties, [['arm', 'hand']]);
    assert.equal(r2.gaps[2].resolvable, false);
    assert.equal(r2.proximalToDistal, null);
    const U = synthSwing({ fps: 120, arm: { t: 0.58 }, hand: { t: 0.5975 } });   // 2.1 格：分得出
    assert.equal(M.kinematicSequence(U.frames, { fps: 120 }).ties.length, 0);
  }],
  ['時間窗：只在窗裡找峰值；窗裡沒有影格時說明原因', (M) => {
    const S = synthSwing({ fps: 240, dur: 1.6, hand: { t: 0.62 } });
    for (const f of S.frames) if (f.t > 1.2) f.world[16] = [f.world[16][0] + 30 * (f.t - 1.2), f.world[16][1], f.world[16][2]];   // 窗外有一段更快的手（30 m/s）
    const inWin = M.kinematicSequence(S.frames, { fps: 240, window: { t0: 0.3, t1: 1.0 } });
    close(inWin.peaks.find(p => p.seg === 'hand').t, 0.62, 1 / 240);
    const r = M.kinematicSequence(S.frames, { fps: 240, window: { t0: 5, t1: 6 } });
    assert.equal(r.resolvable, false); assert.match(r.reason, /時間窗/);
  }],
  ['垂直軸朝下（MediaPipe 原始座標）結果相同；左手持拍用左邊的關節；影格直接給陣列也可以', (M) => {
    const S = synthSwing({ fps: 120, noise: 0.002, seed: 4 });
    const a = M.kinematicSequence(S.frames, { fps: 120 });
    const flipped = S.frames.map(f => ({ t: f.t, world: f.world.map(p => [p[0], -p[1], p[2]]) }));
    const b = M.kinematicSequence(flipped, { fps: 120 });
    a.peaks.forEach((p, k) => { close(b.peaks[k].t, p.t, 1e-9); relClose(b.peaks[k].value, p.value, 1e-9); });
    const L = synthSwing({ fps: 120, hand: 'L' });
    const rl = M.kinematicSequence(L.frames, { fps: 120, hand: 'L' });
    assert.deepEqual(rl.order, ORDER);
    relClose(rl.peaks.find(p => p.seg === 'hand').value, L.truth.hand.value, 0.1);
    const raw = M.kinematicSequence(S.frames.map(f => f.world), { fps: 120 });
    assert.deepEqual(raw.order, ORDER);
    // 朝向跨過 ±180°（要去纏繞）：骨盆、軀幹的峰值照樣對
    const Hd = synthSwing({ fps: 120, heading: 150 });
    const rh = M.kinematicSequence(Hd.frames, { fps: 120 });
    for (const s of ['pelvis', 'trunk']) relClose(rh.peaks.find(p => p.seg === s).value, Hd.truth[s].value, 0.1, `跨 180° 的 ${s}`);
  }],
];

// =====================================================================================================
// compare.js（tn：網球的 compare.js 與 metrics.js，對照用）
// =====================================================================================================
let seq = 0;
function fakeSession(vals, { key = 'turn', type = 'forehand', cam = { angle: 30, toward: false, right: true }, face = null } = {}) {
  return { id: 'F' + (++seq), profileId: 'P1', hand: 'R', algo: 'tn-2', cam: cam ? { [type]: cam } : {}, face, source: { fps: 30 }, quality: {}, strokes: vals.map((v, i) => ({ i, key: 100 + i, c: 100 + i, t: i, type, partial: false, m: { [key]: v }, f: {}, sp: null, flags: [] })) };
}
export function compareChecks(tn) {
  return [
    ['verdict（goal 模式）：以網球的參數呼叫時和網球的 verdict 逐項相同（7 個指標 × 400 組隨機紀錄，含拍攝角度不同、沒有角度資料、拍數少）', (M) => {
      const R = rng(31);
      const metrics = ['turn', 'knee', 'lean', 'finish', 'offImpact', 'offPrep', 'xfactor'];
      const center = { turn: 55, knee: 135, lean: 12, finish: -3, offImpact: -2, offPrep: 12, xfactor: 30 };
      for (const metric of metrics) for (let k = 0; k < 400; k++) {
        const nA = 1 + Math.floor(R.u() * 7), nB = 1 + Math.floor(R.u() * 7);
        const spread = [1, 4, 12][Math.floor(R.u() * 3)];
        const mk = (n, shift) => Array.from({ length: n }, () => Math.round((center[metric] + shift + R.normal(0, spread)) * 10) / 10);
        const camA = R.u() < 0.15 ? null : { angle: 20 + R.u() * 40, toward: R.u() < 0.5, right: R.u() < 0.5 };
        const camB = R.u() < 0.15 ? null : { angle: 20 + R.u() * 40, toward: R.u() < 0.5, right: R.u() < 0.5 };
        const A = fakeSession(mk(nA, R.normal(0, 8)), { key: metric, cam: camA }), B = fakeSession(mk(nB, R.normal(0, 8)), { key: metric, cam: camB });
        const want = tn.verdict(A, B, { metric, type: 'forehand' });
        const got = M.verdict(want.valsA, want.valsB, {
          mode: 'goal', noiseFloor: tn.NOISE_FLOOR[metric], sigma0: tn.SIGMA0[metric], gap: (v) => tn.gapOf(metric, v), side: (v) => tn.bandSide(metric, v),
          sensitive: tn.ANGLE_SENSITIVE.includes(metric), cam: tn.camDiff(A.cam?.forehand, B.cam?.forehand, A.face, B.face), fmt: (v) => tn.fmtValue(metric, v),
        });
        for (const f of ['code', 'maybe', 'label', 'why', 'mA', 'mB', 'nA', 'nB', 'delta', 'M', 'SE']) assert.deepEqual(got[f], want[f], `${metric} #${k} ${f}`);
      }
    }],
    ['verdict（neutral 模式）：已知差異的合成資料 → 數字變大／變小／差不多；拍數少加「可能」；沒有進步、退步字眼', (M) => {
      const R = rng(41);
      const draw = (n, m, sd) => Array.from({ length: n }, () => R.normal(m, sd));
      const o = { noiseFloor: 2, sigma0: 1 };
      assert.equal(M.verdict(draw(12, 50, 2), draw(12, 58, 2), o).code, 'bigger');
      assert.equal(M.verdict(draw(12, 50, 2), draw(12, 42, 2), o).code, 'smaller');
      assert.equal(M.verdict(draw(12, 50, 2), draw(12, 50.5, 2), o).code, 'same');
      const few = M.verdict([50, 51], [60, 61], o);
      assert.equal(few.code, 'bigger'); assert.equal(few.maybe, true); assert.equal(few.label, '可能數字變大');
      assert.equal(M.verdict([], [1, 2], o).code, 'unknown');
      assert.equal(M.verdict([50, 50, 50], [60, 60, 60], { ...o, sensitive: true, cam: { differs: true, known: true } }).code, 'unknown');
      // 雜訊門檻：M = max(底限, 1.5·SE)，SE = √(σA²/nA + σB²/nB)，σ = max(1.4826·MAD, sigma0)
      const A = [10, 12, 14, 16, 18], B = [20, 20, 20, 20, 20];
      const r = M.verdict(A, B, { noiseFloor: 0.5, sigma0: 1 });
      close(r.SE, Math.sqrt((1.4826 * 2) ** 2 / 5 + 1 / 5), 1e-9, 'SE'); close(r.M, 1.5 * r.SE, 1e-12, 'M'); close(r.delta, 6, 1e-12);
      for (const code of ['bigger', 'smaller', 'same', 'unknown']) for (const mb of [true, false]) assert.doesNotMatch(M.neutralLabel(code, mb), /進步|退步/);
      // goal 模式：建議範圍 10–20，之前在下方、這次在上方 → crossed；兩次都在範圍內 → bothOk
      const band = { gap: (v) => Math.max(0, 10 - v, v - 20), side: (v) => (v < 10 ? -1 : v > 20 ? 1 : 0), noiseFloor: 1 };
      assert.equal(M.verdict([5, 6, 5], [25, 24, 26], band).code, 'crossed');
      assert.equal(M.verdict([12, 13, 12], [18, 17, 18], band).code, 'bothOk');
      assert.equal(M.verdict([2, 3, 2], [8, 8, 9], band).code, 'better');
    }],
    ['camDiff、metricChanged：以網球的參數和網球的版本逐項相同（隨機 3000 組）；syncRange 就是網球的', (M) => {
      const R = rng(51);
      for (let k = 0; k < 3000; k++) {
        const c = () => (R.u() < 0.1 ? null : { angle: R.u() * 90, toward: R.u() < 0.5, right: R.u() < 0.5, ...(R.u() < 0.5 ? { tz: R.normal(0, 0.5), tx: R.normal(0, 0.5) } : {}) });
        const f = () => (R.u() < 0.4 ? null : { deg: R.u() * 360, r: R.u() });
        const a = c(), b = c(), fa = f(), fb = f();
        assert.deepEqual(M.camDiff(a, b, fa, fb), tn.camDiff(a, b, fa, fb), `#${k}`);
      }
      const keys = ['turn', 'space', 'elbow', 'nope'], algos = ['tn-1', 'tn-2', 'tn-9', undefined];
      for (const x of algos) for (const y of algos) for (const key of keys) assert.equal(M.metricChanged(x, y, key, tn.ALGO_DEFS), tn.metricChanged(x, y, key), `${x} ${y} ${key}`);
      assert.equal(M.syncRange, tn.syncRange);
      assert.deepEqual(M.syncRange([{ n: 10, anchor: 3 }, { n: 20, anchor: 15 }]), { lo: -3, hi: 4 });
      assert.equal(M.camDiff({ angle: 10 }, { angle: 25 }, null, null, { angleDiff: 10 }).differs, true, '門檻可以改');
    }],
    ['動作片段：存進去再讀出來和網球的片段相同（3D 到毫米、畫面到萬分之一）；壞掉的片段被拒絕', (M) => {
      const res = tn.analyzeTennis(tn.makeTennisRaw({ strokes: [{ kind: 'forehand' }, { kind: 'forehand' }] }));
      const W = 1280, H = 720;
      const tnClip = tn.makeClip('S1', res, res.strokes.map(s => s.key), { width: W, height: H });
      const frames = res.S.world.map((w, i) => ({ t: res.S.tv[i], tv: res.S.tv[i], world: w, lm: res.S.img[i] }));
      const clip = M.makeClip(frames, res.strokes.map(s => ({ key: s.key, a: s.a, b: s.b, c: s.c })), { width: W, height: H });
      assert.ok(M.validateClip(clip));
      clip.segs.forEach((cs, k) => {
        const a = M.motionFromClip(clip, cs), b = tn.motionFromClip(tnClip, tnClip.strokes[k]);
        assert.equal(a.n, b.n); assert.equal(a.c, b.c);
        for (let i = 0; i < a.n; i += 3) { assert.deepEqual(a.at(i), b.at(i)); assert.deepEqual(a.img(i), b.img(i)); assert.equal(a.tv(i), b.tv(i)); }
        close(a.at(5)[16][1], res.S.world[cs.a + 5][16][1], 0.0006, '3D 毫米');
        close(a.img(5)[16][0], res.S.img[cs.a + 5][16][0], W / 10000, '畫面萬分比');
      });
      const bad = { ...clip, segs: [{ ...clip.segs[0], c: clip.segs[0].b + 1 }] };
      assert.equal(M.validateClip(bad), null);
      assert.equal(M.validateClip({ ...clip, v: 99 }), null);
      assert.equal(M.validateClip({ ...clip, segs: [{ ...clip.segs[0], tv: [1, 2] }] }), null);
      const gap = M.makeClip([{ t: 0, world: null, lm: null }, frames[0]], [{ key: 1, a: 0, b: 1, c: 1 }], { width: W, height: H });
      const mo = M.motionFromClip(gap, gap.segs[0]);
      assert.equal(mo.missing(0), true); assert.equal(mo.missing(1), false);
    }],
  ];
}
