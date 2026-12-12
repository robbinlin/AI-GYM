// 核心演算法的單元測試。執行：node --test tests/unit/
// 門檻是「回歸防線」：比目前量到的誤差寬一些，數字變差時會失敗。實際量到的誤差見 docs/TEST_REPORT.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import { median, mean, fillGaps, resampleUniform, savgol, sgWindowFor, linearFit, hampel } from '../../js/core/signal.js';
import { buildKinematics, detectReps, summarizeSet } from '../../js/core/reps.js';
import { fitLoadVelocity, V1RM_DEFAULT } from '../../js/core/lvp.js';
import { detectPlates } from '../../js/core/plate.js';
import { createPlateTracker } from '../../js/core/ncc.js';
import { createCameraMonitor, summarizeCamera } from '../../js/core/camera.js';
import { makeDemoRaw, DEMO_HISTORY } from '../../js/core/demo.js';
import { computeResults, repsToCsv } from '../../js/core/session.js';
import { diagnoseSquat, THRESHOLDS } from '../../js/core/diagnose.js';
import { angleAt } from '../../js/core/pose-metrics.js';
import { makeTrajectory, synthFrames } from '../synth.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} 期望 ${b}±${tol}，得到 ${a}`);

// ---------- 訊號處理 ----------
test('median / mean 忽略不了 NaN 的情況要由呼叫端處理，基本值正確', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(mean([1, 2, 3, 6]), 3);
});

test('fillGaps：中間的缺漏線性補上、頭尾延伸', () => {
  const out = fillGaps([NaN, 1, NaN, NaN, 4, NaN]);
  assert.deepEqual(Array.from(out.values), [1, 1, 2, 3, 4, 4]);
  assert.equal(out.filled, 4);
});

test('resampleUniform：不等間隔的時間戳轉成等間隔', () => {
  const t = [0, 0.1, 0.25, 0.4, 0.5], v = t.map(x => 2 * x + 1);
  const r = resampleUniform(t, v, 0.1);
  assert.ok(r.t.length >= 5);
  r.t.forEach((tt, i) => near(r.v[i], 2 * tt + 1, 1e-9));
});

test('savgol：三次以下的多項式，平滑後不變，一階微分正確', () => {
  const dt = 1 / 30, n = 60;
  const y = Array.from({ length: n }, (_, i) => { const t = i * dt; return 0.5 * t * t * t - t * t + 2 * t + 1; });
  const w = sgWindowFor(30, 0.25);
  assert.equal(w % 2, 1, '視窗長度必須是奇數');
  const s = savgol(y, w, 3, 0, dt), d = savgol(y, w, 3, 1, dt);
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    near(s[i], y[i], 1e-6, `位置 i=${i}`);
    near(d[i], 1.5 * t * t - 2 * t + 2, 1e-5, `速度 i=${i}`);
  }
});

test('linearFit：回傳截距 a、斜率 b、r2', () => {
  const f = linearFit([1, 2, 3, 4], [3, 5, 7, 9]);
  near(f.a, 1, 1e-9); near(f.b, 2, 1e-9); near(f.r2, 1, 1e-9);
});

test('hampel：單點突波標成無效（之後由內插補上），其餘不動', () => {
  const v = [1, 1.1, 0.9, 1, 40, 1.05, 0.95, 1, 1.1];
  const out = hampel(v, 3, 4, 0);
  assert.ok(Number.isNaN(out[4]), `突波應標成 NaN，得到 ${out[4]}`);
  near(fillGaps(out).values[4], 1.025, 1e-9, '內插後');
  near(out[1], 1.1, 1e-9); near(out[7], 1, 1e-9);
});

test('angleAt：直角與平角', () => {
  near(angleAt([1, 0], [0, 0], [0, 1]), 90, 1e-6);
  near(angleAt([-1, 0], [0, 0], [1, 0]), 180, 1e-6);
  assert.ok(Number.isNaN(angleAt([0, 0], [0, 0], [1, 0])), '兩點重合時回傳 NaN');
});

// ---------- 切分與速度 ----------
const REPS = [
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 }, { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 },
  { depth: 0.54, down: 1.4, pause: 0.15, up: 1.00 }, { depth: 0.53, down: 1.4, pause: 0.20, up: 1.25 },
  { depth: 0.52, down: 1.5, pause: 0.25, up: 1.60 },
];
function noisySamples(traj, fps, noiseMm, seed0 = 11) {
  let seed = seed0; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73;
  const out = [];
  for (let i = 0; i < traj.total * fps; i++) { const t = i / fps; out.push({ t, x: 0, y: -(traj.pos(t) * 1000 + gauss() * noiseMm) }); }
  return out;
}

for (const fps of [30, 60]) {
  test(`切分：${fps} fps、1.5 mm 追蹤雜訊，5 下全部找到，平均速度誤差在防線內`, () => {
    const traj = makeTrajectory({ reps: REPS });
    const k = buildKinematics(noisySamples(traj, fps, 1.5), { mPerPx: 0.001 });
    const reps = detectReps(k);
    assert.equal(reps.length, REPS.length, '下數');
    traj.truth.forEach((tr, i) => {
      const r = reps[i];
      near(r.tStart, tr.tStart, 0.4, `第 ${i + 1} 下起點`);
      assert.ok(Math.abs(r.mv - tr.mv) / tr.mv < 0.15, `第 ${i + 1} 下 MV 誤差 ${((r.mv - tr.mv) / tr.mv * 100).toFixed(1)}%`);
      assert.ok(Math.abs(r.pv - tr.pv) / tr.pv < 0.10, `第 ${i + 1} 下 PV 誤差 ${((r.pv - tr.pv) / tr.pv * 100).toFixed(1)}%`);
      near(r.rom, tr.rom ?? REPS[i].depth, 0.03, `第 ${i + 1} 下行程`);
    });
  });
}

test('切分：出槓、回槓這種小位移不算一下', () => {
  const fps = 30, samples = [];
  // 2 cm 的小晃動 ×3，再接兩下 50 cm 的真動作
  const pos = (t) => {
    if (t < 3) return 0.02 * Math.sin(t * 4);
    const u = (t - 3) % 3; const d = u < 1.4 ? u / 1.4 : u < 1.5 ? 1 : u < 2.4 ? 1 - (u - 1.5) / 0.9 : 0;
    return -0.5 * (0.5 - 0.5 * Math.cos(Math.PI * d));
  };
  for (let i = 0; i < 9 * fps; i++) { const t = i / fps; samples.push({ t, x: 0, y: -pos(t) * 1000 }); }
  const reps = detectReps(buildKinematics(samples, { mPerPx: 0.001 }));
  assert.equal(reps.length, 2);
});

test('切分：追丟很久的區段不會被算成一下', () => {
  const traj = makeTrajectory({ reps: REPS.slice(0, 3) });
  const s = noisySamples(traj, 30, 1);
  const tr = traj.truth[1];
  for (const p of s) if (p.t > tr.tStart - 0.2 && p.t < tr.tEnd + 0.2) { p.x = NaN; p.y = NaN; }
  const reps = detectReps(buildKinematics(s, { mPerPx: 0.001 }));
  assert.equal(reps.length, 2, '被遮住的那一下應該被排除，而不是用內插硬算');
});

test('summarizeSet：速度流失與最佳一下', () => {
  const s = summarizeSet([{ mv: 0.8, rom: 0.5 }, { mv: 1.0, rom: 0.5 }, { mv: 0.6, rom: 0.5 }]);
  assert.equal(s.bestRep, 2);
  near(s.lossFromBestPct, 40, 1e-9);
  near(s.lossFromFirstPct, 25, 1e-9);
  near(s.romCv, 0, 1e-9);
});

// ---------- 負荷–速度曲線 ----------
test('LVP：完美直線時回推 1RM', () => {
  // v = 1.5 − 0.01·load；v1RM 0.30 → 120 kg
  const pts = [60, 80, 100, 110].map(load => ({ load, v: 1.5 - 0.01 * load }));
  const f = fitLoadVelocity(pts, V1RM_DEFAULT.squat);
  near(f.e1rm, 120, 1e-6); near(f.r2, 1, 1e-9);
  near(f.loadAt(0.5), 100, 1e-6); near(f.vAt(80), 0.7, 1e-9);
  assert.equal(f.quality, 'good');
});

test('LVP：只有一個重量 → null；速度沒隨重量下降 → invalid', () => {
  assert.equal(fitLoadVelocity([{ load: 100, v: 0.5 }, { load: 100, v: 0.6 }], 0.3), null);
  const bad = fitLoadVelocity([{ load: 60, v: 0.5 }, { load: 100, v: 0.7 }], 0.3);
  assert.equal(bad.invalid, true);
});

test('LVP：同一個重量只留最快的一筆', () => {
  const f = fitLoadVelocity([{ load: 60, v: 0.7 }, { load: 60, v: 0.9 }, { load: 100, v: 0.5 }], 0.3);
  near(f.vAt(60), 0.9, 1e-9);
});

// ---------- 槓片偵測與追蹤（合成影像，已知真值） ----------
const SYN = { w: 960, h: 540, fps: 30, rPx: 60, plateM: 0.45, style: 'dark', noise: 3, shutter: 0.5, rotate: 0.15, seed: 7, reps: REPS.slice(0, 2) };

test('槓片偵測：給一個偏掉的提示點，圓心誤差 < 2 px、半徑誤差 < 4%', () => {
  const fr = synthFrames(SYN).next().value;
  const c = detectPlates(fr.gray, fr.w, fr.h, { hint: { x: fr.truth.cx + 20, y: fr.truth.cy - 15 }, hintReach: SYN.rPx * 2.5, hintSigma: SYN.rPx * 1.2, rMin: SYN.rPx * 0.5, rMax: SYN.rPx * 1.8 })[0];
  assert.ok(c, '應該找到槓片');
  assert.ok(Math.hypot(c.cx - fr.truth.cx, c.cy - fr.truth.cy) < 2, `圓心誤差 ${Math.hypot(c.cx - fr.truth.cx, c.cy - fr.truth.cy).toFixed(2)} px`);
  assert.ok(Math.abs(c.r - SYN.rPx) / SYN.rPx < 0.04, `半徑 ${c.r.toFixed(1)}`);
});

test('追蹤＋速度：合成兩下，全程追到，位置均方根誤差 < 2 px，每下 MV 誤差 < 8%', () => {
  const traj = makeTrajectory({ reps: SYN.reps, driftX: 0.02 });
  let tracker = null; const samples = [], errs = [];
  for (const fr of synthFrames({ ...SYN, traj })) {
    if (!tracker) {
      const init = detectPlates(fr.gray, fr.w, fr.h, { hint: { x: fr.truth.cx, y: fr.truth.cy }, hintReach: SYN.rPx * 2, hintSigma: SYN.rPx, rMin: SYN.rPx * 0.5, rMax: SYN.rPx * 1.8 })[0];
      assert.ok(init);
      tracker = createPlateTracker(fr.gray, fr.w, fr.h, init);
      tracker.r0 = init.r;
      samples.push({ t: fr.t, x: init.cx, y: init.cy });
      continue;
    }
    const r = tracker.track(fr.gray, fr.w, fr.h);
    samples.push({ t: fr.t, x: r.found ? r.cx : NaN, y: r.found ? r.cy : NaN });
    if (r.found) errs.push(Math.hypot(r.cx - fr.truth.cx, r.cy - fr.truth.cy));
  }
  assert.equal(errs.length, samples.length - 1, '每一格都要追到');
  const rms = Math.sqrt(errs.reduce((s, v) => s + v * v, 0) / errs.length);
  assert.ok(rms < 2, `位置 RMS ${rms.toFixed(2)} px`);
  const reps = detectReps(buildKinematics(samples, { mPerPx: SYN.plateM / (2 * tracker.r0) }));
  assert.equal(reps.length, 2);
  traj.truth.forEach((tr, i) => assert.ok(Math.abs(reps[i].mv - tr.mv) / tr.mv < 0.08, `第 ${i + 1} 下 MV 誤差 ${((reps[i].mv - tr.mv) / tr.mv * 100).toFixed(1)}%`));
});

test('追蹤：槓片整個消失時回報追丟，不會回傳假位置', () => {
  const it = synthFrames(SYN);
  const fr = it.next().value;
  const init = detectPlates(fr.gray, fr.w, fr.h, { hint: { x: fr.truth.cx, y: fr.truth.cy }, hintReach: 100, hintSigma: 50, rMin: 25, rMax: 90 })[0];
  const trk = createPlateTracker(fr.gray, fr.w, fr.h, init);
  const blank = new Uint8Array(fr.w * fr.h).fill(60);
  const r = trk.track(blank, fr.w, fr.h);
  assert.equal(r.found, false);
  assert.ok(Number.isNaN(r.cx));
});

// ---------- 整體流程（模擬資料） ----------
test('示範資料：5 下、診斷出「髖先起」與「速度流失」，而且各至少 2 下', () => {
  const res = computeResults(makeDemoRaw());
  assert.equal(res.ok, true);
  assert.equal(res.reps.length, 5);
  const ids = res.diag.main.map(i => i.id);
  assert.ok(ids.includes('hips_first'), `主要問題：${ids}`);
  assert.ok(ids.includes('vel_loss'), `主要問題：${ids}`);
  const hips = res.diag.main.find(i => i.id === 'hips_first');
  assert.ok(hips.reps.length >= 2, '同一問題至少 2 下才列為主要問題');
  for (const item of res.diag.main) for (const k of ['title', 'data', 'why', 'fix']) assert.ok(item[k], `診斷卡片缺少 ${k}`);
});

test('診斷：只有 1 下出現的問題不會列為主要問題', () => {
  const mk = (thigh) => ({ thighAtBottom: thigh, kneeMin: 80, hipMin: 70, trunkAtBottom: 35, trunkMax: 40, trunkRiseEarly: 1, hipLead: 0, barVsFootMaxFwd: 0.01 });
  const reps = [1, 2, 3, 4].map(i => ({ index: i, mv: 0.6, mpv: 0.6, pv: 1, rom: 0.55, xRange: 0.03, duration: 1, tStart: i * 3, tEnd: i * 3 + 1, stickRel: NaN, ecc: { duration: 1.5, pause: 0.1 } }));
  const pose = [mk(-5), mk(-5), mk(-5), mk(THRESHOLDS.depthHigh + 8)];
  const d = diagnoseSquat(reps, pose, { hasBar: true, view: { level: 'good', yawDeg: 5 }, summary: summarizeSet(reps) });
  assert.ok(!d.main.some(i => i.id === 'depth_high'), '只有 1 下深度不足，不應列為主要問題');
});

test('CSV：欄位數一致、筆數等於下數', () => {
  const res = computeResults(makeDemoRaw());
  const lines = repsToCsv(res, { loadKg: 100 }).trim().split('\n').filter(l => !l.startsWith('#'));
  assert.equal(lines.length, res.reps.length + 1);
  const cols = lines[0].split(',').length;
  for (const l of lines) assert.equal(l.split(',').length, cols);
  assert.ok(lines[0].startsWith('rep,start_s,end_s,rom_cm'));
});

test('示範用的歷史紀錄可以推出合理的 1RM', () => {
  const res = computeResults(makeDemoRaw());
  const pts = [...DEMO_HISTORY.map(h => ({ load: h.loadKg, v: h.bestMv })), { load: 100, v: res.summary.best }];
  const f = fitLoadVelocity(pts, V1RM_DEFAULT.squat);
  assert.ok(f && !f.invalid);
  assert.ok(f.e1rm > 100 && f.e1rm < 250, `e1RM ${f.e1rm}`);
});

test('沒有槓片、沒有身高時仍有結果，但會標示比例尺未確認', () => {
  const raw = makeDemoRaw();
  raw.bar = null; raw.settings.heightM = null;
  const res = computeResults(raw);
  assert.equal(res.ok, true);
  assert.equal(res.hasBar, false);
  assert.ok(res.reps.length >= 4);
});

// ---------- 鏡頭偏斜：槓片橢圓 ----------
import { measureEllipse } from '../../js/core/plate.js';

/** 把影像以 (cx,cy) 為中心沿水平／垂直方向壓扁（雙線性取樣），模擬鏡頭偏斜時的槓片。 */
function squeeze(gray, w, h, cx, cy, qx, qy = 1) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = cy + (y - cy) / qy, y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = cx + (x - cx) / qx, x0 = Math.floor(sx), fx = sx - x0;
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) { out[y * w + x] = 40; continue; }
      const i = y0 * w + x0;
      out[y * w + x] = (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
    }
  }
  return out;
}
const ELL = { w: 1280, h: 720, fps: 30, rPx: 80, plateM: 0.45, style: 'dark', noise: 3, shutter: 0, rotate: 0, seed: 7, reps: REPS.slice(0, 1) };

test('橢圓：正圓的槓片不會被當成橢圓，半徑不變', () => {
  const fr = synthFrames(ELL).next().value;
  const e = measureEllipse(fr.gray, fr.w, fr.h, { cx: fr.truth.cx + 2, cy: fr.truth.cy - 1.5, r: ELL.rPx });
  assert.ok(e);
  assert.equal(e.isEllipse, false);
  assert.equal(e.b, ELL.rPx);
});

for (const [qx, qy, label] of [[0.9, 1, '鏡頭左右偏約 26°'], [0.8, 1, '鏡頭左右偏約 37°'], [1, 0.9, '鏡頭俯仰約 26°']]) {
  test(`橢圓：${label}，壓扁比例誤差 < 0.02、垂直半徑誤差 < 2%`, () => {
    const fr = synthFrames(ELL).next().value;
    const img = squeeze(fr.gray, fr.w, fr.h, fr.truth.cx, fr.truth.cy, qx, qy);
    const trueA = ELL.rPx * qx, trueB = ELL.rPx * qy;
    // 模擬圓形偵測給的圓：半徑介於兩軸之間、圓心偏 2 px
    const e = measureEllipse(img, fr.w, fr.h, { cx: fr.truth.cx + 2, cy: fr.truth.cy - 1.5, r: (trueA + trueB) / 2 });
    assert.ok(e && e.isEllipse, '應該判定為橢圓');
    near(e.q, qx / qy, 0.02, '水平÷垂直');
    assert.ok(Math.abs(e.b - trueB) / trueB < 0.02, `垂直半徑 ${e.b.toFixed(1)}（真值 ${trueB}）`);
    assert.equal(e.tilt, qx < qy ? 'yaw' : 'pitch');
  });
}

// ---------- 追蹤：看不到邊緣時，用身體參考點確認有沒有漂走 ----------
test('追蹤：只靠外觀比對時，位置和肩膀一致 → 維持可信；不一致 → 可信度一路掉到門檻以下', () => {
  const run = (anchorOf) => {
    const it = synthFrames({ ...SYN, reps: REPS.slice(0, 1) });
    const first = it.next().value;
    const init = detectPlates(first.gray, first.w, first.h, { hint: { x: first.truth.cx, y: first.truth.cy }, hintReach: 100, hintSigma: 60, rMin: 30, rMax: 110 })[0];
    // 關掉圓形邊緣與初始樣板的確認，強迫全程只靠近期樣板（等同看不清楚邊緣的情況）
    const trk = createPlateTracker(first.gray, first.w, first.h, init, { useRim: false, anchorScore: 2 });
    let last = null, n = 0;
    for (const fr of it) { last = trk.track(fr.gray, fr.w, fr.h, null, anchorOf(fr)); if (++n >= 60) break; }
    return last;
  };
  const consistent = run(fr => ({ x: fr.truth.cx - 40, y: fr.truth.cy + 25 }));
  assert.equal(consistent.mode, 'flow');
  assert.ok(consistent.conf >= 0.5, `一致時可信度 ${consistent.conf.toFixed(2)}`);
  const drifting = run(() => ({ x: 300, y: 300 }));
  assert.ok(drifting.conf < 0.3, `不一致時可信度 ${drifting.conf.toFixed(2)}，應低於 0.3`);
  const none = run(() => null);
  assert.ok(none.conf < 0.3, `沒有參考點時維持原本的保守做法（${none.conf.toFixed(2)}）`);
});

test('追蹤：槓片是橢圓（鏡頭偏 32°）時，給橢圓參數就能用邊緣確認，不會慢慢漂走', () => {
  const q = 0.85, cfg = { ...SYN, rPx: 70, reps: REPS.slice(0, 1) };
  const frames = [];
  for (const fr of synthFrames(cfg)) frames.push({ ...fr, gray: squeeze(fr.gray, fr.w, fr.h, fr.truth.cx, fr.truth.cy, q, 1) });
  const f0 = frames[0];
  const e = measureEllipse(f0.gray, f0.w, f0.h, { cx: f0.truth.cx + 2, cy: f0.truth.cy - 1, r: cfg.rPx * (1 + q) / 2 });
  assert.ok(e && e.isEllipse);
  // 合成影片有動態模糊，槓片快速移動時「邊緣中心」和「曝光中點的真值」本來就差幾個像素，
  // 圓形槓片也一樣；所以分開檢查：靜止時要很準，移動時不能比圓形基準差太多。
  const run = (fs, init) => {
    const g0 = fs[0];
    const trk = createPlateTracker(g0.gray, g0.w, g0.h, init);
    const still = [], all = [], modes = {};
    for (const fr of fs.slice(1)) {
      const r = trk.track(fr.gray, fr.w, fr.h); modes[r.mode] = (modes[r.mode] ?? 0) + 1;
      if (!r.found) continue;
      const d = Math.hypot(r.cx - fr.truth.cx, r.cy - fr.truth.cy);
      all.push(d); if (Math.abs(fr.truth.v) < 0.02) still.push(d);
    }
    const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    return { rms: rms(all), max: Math.max(...all), stillRms: rms(still), modes, n: fs.length - 1 };
  };
  const withEll = run(frames, { cx: e.cx, cy: e.cy, r: (e.a + e.b) / 2, rings: [(e.a + e.b) / 2], ellipse: e });
  const circFrames = [...synthFrames(cfg)];
  const c0 = circFrames[0];
  const circ = run(circFrames, { cx: c0.truth.cx, cy: c0.truth.cy, r: cfg.rPx, rings: [cfg.rPx] });
  assert.ok((withEll.modes.rim ?? 0) / withEll.n > 0.8, `邊緣確認的比例：${JSON.stringify(withEll.modes)}`);
  assert.ok(withEll.stillRms < 1, `靜止時位置誤差 RMS ${withEll.stillRms.toFixed(2)} px`);
  assert.ok(withEll.rms < circ.rms + 1.5 && withEll.max < circ.max + 3, `橢圓 RMS ${withEll.rms.toFixed(2)} / 最大 ${withEll.max.toFixed(2)} px；圓形基準 RMS ${circ.rms.toFixed(2)} / 最大 ${circ.max.toFixed(2)} px`);
});

// ---------- 鏡頭移動 ----------
/** 把整張圖平移 (dx,dy)（雙線性），模擬手持晃動。 */
function shiftFrame(g, w, h, dx, dy) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(w - 1.001, Math.max(0, x - dx)), sy = Math.min(h - 1.001, Math.max(0, y - dy));
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
    out[y * w + x] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
  }
  return out;
}

test('鏡頭移動：手持晃動時，背景位移量得準（< 0.5 px），補償後槓片位置誤差回到和固定鏡頭差不多', () => {
  const cfg = { ...SYN, reps: REPS.slice(0, 1) };
  const shake = (t) => ({ dx: 9 * Math.sin(t * 2.1) + 3 * Math.sin(t * 7.3), dy: 12 * Math.sin(t * 1.3 + 1) + 2.5 * Math.sin(t * 9.1) });
  const s0 = shake(0);
  let k = 0, mon, trk;
  const camErr = [], raw = [], comp = [], cam = [];
  for (const fr of synthFrames(cfg)) {
    const t = k / cfg.fps, s = shake(t), tdx = s.dx - s0.dx, tdy = s.dy - s0.dy;
    const g = shiftFrame(fr.gray, fr.w, fr.h, tdx, tdy);
    if (k === 0) {
      mon = createCameraMonitor(g, fr.w, fr.h, { exclude: [{ x0: fr.truth.cx - 110, y0: 0, x1: fr.truth.cx + 110, y1: fr.h }] });
      assert.ok(mon.patches.length >= 3, `背景參考點只有 ${mon.patches.length} 塊`);
      trk = createPlateTracker(g, fr.w, fr.h, { cx: fr.truth.cx, cy: fr.truth.cy, r: cfg.rPx, rings: [cfg.rPx] });
    } else {
      const m = mon.update(g, fr.w, fr.h), r = trk.track(g, fr.w, fr.h);
      cam.push(m ? { t, ...m } : { t, dx: NaN, dy: NaN });
      if (m) camErr.push(Math.hypot(m.dx - tdx, m.dy - tdy));
      if (r.found && m) { raw.push(Math.hypot(r.cx - fr.truth.cx, r.cy - fr.truth.cy)); comp.push(Math.hypot(r.cx - m.dx - fr.truth.cx, r.cy - m.dy - fr.truth.cy)); }
    }
    k++;
  }
  const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
  assert.ok(camErr.length >= (k - 1) * 0.95, `量得到背景位移的格數 ${camErr.length}/${k - 1}`);
  assert.ok(rms(camErr) < 0.5, `背景位移誤差 RMS ${rms(camErr).toFixed(2)} px`);
  assert.ok(rms(raw) > 8, `沒補償時應該有明顯誤差，實際 RMS ${rms(raw).toFixed(2)} px`);
  assert.ok(rms(comp) < 3, `補償後槓片位置誤差 RMS ${rms(comp).toFixed(2)} px`);
  const sum = summarizeCamera(cam);
  assert.ok(sum.known && sum.moving && sum.reliable, JSON.stringify({ known: sum.known, moving: sum.moving, reliable: sum.reliable, cov: sum.coverage, spread: sum.spreadPx }));
});

test('鏡頭移動：固定鏡頭不會被判成在動；量不到背景時回報「不知道」而不是「沒動」', () => {
  const still = Array.from({ length: 60 }, (_, i) => ({ t: i / 30, dx: 0.2 * Math.sin(i), dy: 0.15 * Math.cos(i * 1.7), n: 5, spread: 0.1 }));
  const a = summarizeCamera(still);
  assert.ok(a.known && !a.moving, JSON.stringify(a.rangePx));
  const none = summarizeCamera(Array.from({ length: 60 }, (_, i) => ({ t: i / 30, dx: NaN, dy: NaN })));
  assert.equal(none.known, false);
  assert.equal(summarizeCamera(null).known, false);
});

test('鏡頭移動：整段結果會扣掉鏡頭位移，並在資料品質裡說明', () => {
  const raw = makeDemoRaw();
  const base = computeResults(raw);
  // 整個畫面慢慢往下滑 40 px：槓片和背景一起動
  const drift = (t) => 40 * Math.min(1, t / 8);
  const moved = { ...raw, bar: { ...raw.bar, samples: raw.bar.samples.map(q => ({ ...q, y: q.y + drift(q.t) })) }, cam: raw.bar.samples.map(q => ({ t: q.t, dx: 0, dy: drift(q.t), n: 5, spread: 0.2 })) };
  const res = computeResults(moved);
  assert.ok(res.problems.some(p => p.id === 'camera_moving'), '應該提示鏡頭有移動');
  assert.equal(res.reps.length, base.reps.length);
  res.reps.forEach((r, i) => near(r.mv, base.reps[i].mv, 0.01, `第 ${i + 1} 下平均速度`));
  // 沒有背景資料時，同樣的滑動會直接混進位移裡
  const blind = computeResults({ ...moved, cam: null });
  assert.ok(!blind.problems.some(p => p.id === 'camera_moving'));
});

// ---------- 點一下找槓片 ----------
import { findAtTap } from '../../js/core/plate-init.js';
import { squeezeFrame } from '../synth.mjs';

function tapPrep(squeezeQ = 1) {
  const traj = makeTrajectory({ reps: SYN.reps, driftX: 0.02 });
  const all = [...synthFrames({ ...SYN, traj })];
  const step = Math.max(1, Math.floor(all.length / 12));
  const picked = all.filter((_, i) => i % step === 0).slice(0, 12);
  const samples = picked.map(fr => ({ gray: squeezeQ === 1 ? fr.gray : squeezeFrame(fr.gray, fr.w, fr.h, fr.truth.cx, fr.truth.cy, squeezeQ), truth: fr.truth }));
  return { W: SYN.w, H: SYN.h, samples };
}

test('點一下找槓片：點在中心附近（偏離 0.3 個半徑以內）都找到真正的外緣，不用先知道大小', () => {
  const prep = tapPrep();
  const T = prep.samples[0].truth;
  const taps = [[0, 0]];
  for (let a = 0; a < 8; a++) taps.push([0.3 * Math.cos(a * Math.PI / 4), 0.3 * Math.sin(a * Math.PI / 4)]);
  for (const [dx, dy] of taps) {
    const c = findAtTap(prep, 0, { x: T.cx + dx * SYN.rPx, y: T.cy + dy * SYN.rPx });
    assert.ok(c, `點在 (${dx.toFixed(2)}, ${dy.toFixed(2)}) 應該找到`);
    assert.ok(Math.hypot(c.cx - T.cx, c.cy - T.cy) < 2.5, `圓心誤差 ${Math.hypot(c.cx - T.cx, c.cy - T.cy).toFixed(2)} px`);
    assert.ok(Math.abs(c.r / SYN.rPx - 1) < 0.04, `半徑 ${c.r.toFixed(1)}（真值 ${SYN.rPx}）`);
    assert.equal(c.ellipse, null, '正圓不應該回報橢圓');
  }
});

test('點一下找槓片：斜拍（槓片寬是高的 85%）時回報橢圓，垂直半徑誤差 < 4%', () => {
  const prep = tapPrep(0.85);
  const T = prep.samples[0].truth;
  const c = findAtTap(prep, 0, { x: T.cx + 0.15 * SYN.rPx, y: T.cy - 0.1 * SYN.rPx });
  assert.ok(c, '應該找到');
  assert.ok(c.ellipse, '應該回報橢圓');
  assert.ok(Math.abs(c.ellipse.b / SYN.rPx - 1) < 0.04, `垂直半徑 ${c.ellipse.b.toFixed(1)}（真值 ${SYN.rPx}）`);
  assert.ok(Math.abs(c.ellipse.q - 0.85) < 0.05, `寬高比 ${c.ellipse.q.toFixed(3)}`);
});

test('點一下找槓片：點在離槓片很遠的空白處，不會把圓圈吸到槓片上', () => {
  const prep = tapPrep();
  const T = prep.samples[0].truth;
  const far = { x: T.cx > SYN.w / 2 ? T.cx - SYN.rPx * 3.2 : T.cx + SYN.rPx * 3.2, y: T.cy };
  const c = findAtTap(prep, 0, far);
  if (c) assert.ok(Math.hypot(c.cx - T.cx, c.cy - T.cy) > SYN.rPx, '回傳的圓不應該是那顆槓片');
});

// ---------- 文字摘要 ----------
import { summaryText } from '../../js/core/session.js';

test('文字摘要：有下數、每下速度、主要問題，而且一定帶上「尚未驗證」的提醒', () => {
  const res = computeResults(makeDemoRaw(), { exercise: 'squat', plateM: 0.45, heightM: 1.75, loadKg: 100 });
  const txt = summaryText(res, { loadKg: 100 });
  const lines = txt.split('\n');
  assert.match(lines[0], /^背蹲舉 100 kg × 5 下$/);
  assert.ok(lines.some(l => l.startsWith('每下平均速度：') && l.split(' / ').length === 5), '要列出 5 下的平均速度');
  assert.ok(lines.some(l => l.startsWith('主要問題：') && l.includes('臀部先抬起')), '要列出主要問題');
  assert.match(lines[lines.length - 1], /尚未以實驗室設備驗證/);
  assert.equal(summaryText({ ok: false }), '');
});

test('文字摘要：資料品質有問題時會寫出來，不會只給數字', () => {
  const raw = makeDemoRaw();
  raw.poseUnavailable = 'missing';
  raw.frames = raw.frames.map(f => ({ ...f, lm: null, world: null }));
  const res = computeResults(raw, { exercise: 'squat', plateM: 0.45, heightM: 1.75 });
  assert.equal(res.ok, true);
  assert.equal(res.hasPose, false);
  assert.ok(res.problems.some(p => p.id === 'pose_unavailable'));
  const txt = summaryText(res, {});
  assert.match(txt, /資料品質提醒：.*沒有姿勢資料/);
  assert.ok(!/最低點大腿角/.test(txt), '沒有姿勢時不應該出現角度');
});

test('影片後段讀不到時：結果會標示讀到第幾秒，文字摘要也會帶上', () => {
  const raw = makeDemoRaw();
  raw.frameStats = { frames: raw.frames.length, dropped: 0, truncated: true, readUntil: 12.34 };
  const res = computeResults(raw, { exercise: 'squat', plateM: 0.45, heightM: 1.75 });
  assert.equal(res.ok, true);
  const p = res.problems.find(q => q.id === 'video_truncated');
  assert.ok(p, '要有 video_truncated');
  assert.match(p.text, /第 12\.3 秒之後讀不到/);
  assert.match(summaryText(res, {}), /資料品質提醒：.*影片後段讀不到/);
});

// ---------- 檔案種類 ----------
import { sniffContainer, loadFailureMessage } from '../../js/core/filetype.js';

test('檔案開頭判斷容器：MP4／MOV、WebM、AVI 認得出來，文字檔認不出來', () => {
  const bytes = (...a) => Uint8Array.from(a.flatMap(x => typeof x === 'string' ? [...x].map(c => c.charCodeAt(0)) : [x]));
  assert.equal(sniffContainer(bytes(0, 0, 0, 0x20, 'ftypisom', 0, 0, 2, 0)), 'mp4');
  assert.equal(sniffContainer(bytes(0, 0, 0, 0x14, 'ftypqt  ', 0, 0, 0, 0)), 'mp4');
  assert.equal(sniffContainer(bytes(0, 0, 0, 8, 'wide', 0, 0, 0, 0, 'mdat')), 'mp4');
  assert.equal(sniffContainer(bytes(0x1a, 0x45, 0xdf, 0xa3, 1, 0, 0, 0, 0, 0, 0, 0x1f)), 'webm');
  assert.equal(sniffContainer(bytes('RIFF', 1, 2, 3, 4, 'AVI LIST')), 'avi');
  assert.equal(sniffContainer(bytes('this is not a video')), 'unknown');
  assert.equal(sniffContainer(new Uint8Array(4)), 'unknown');
  assert.match(loadFailureMessage('unknown'), /不是影片/);
  assert.match(loadFailureMessage('avi'), /AVI/);
  assert.equal(loadFailureMessage('mp4'), null, 'MP4 解不出來時沿用「無法解碼」的說明');
});
