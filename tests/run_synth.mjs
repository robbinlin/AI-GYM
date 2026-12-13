// 合成真值測試：追蹤位置誤差、每下速度誤差。用法：node tests/run_synth.mjs [--video 輸出目錄]
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { synthFrames, makeTrajectory, squeezeFrame, shiftFrame, handShake } from './synth.mjs';
import { detectPlates, measureEllipse } from '../js/core/plate.js';
import { createCameraMonitor, summarizeCamera } from '../js/core/camera.js';
import { createPlateTracker } from '../js/core/ncc.js';
import { buildKinematics, detectReps } from '../js/core/reps.js';

const REPS = [
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.75 },
  { depth: 0.55, down: 1.3, pause: 0.10, up: 0.85 },
  { depth: 0.54, down: 1.4, pause: 0.15, up: 1.00 },
  { depth: 0.53, down: 1.4, pause: 0.20, up: 1.25 },
  { depth: 0.52, down: 1.5, pause: 0.25, up: 1.60 },
];
const base = { w: 1280, h: 720, fps: 30, rPx: 100, plateM: 0.45, reps: REPS, style: 'dark', noise: 3, shutter: 0.5, rotate: 0.15, seed: 7 };
const CONDITIONS = [
  { name: '基準：1280×720、30fps、槓片半徑100px', cfg: {} },
  { name: '60fps', cfg: { fps: 60 } },
  { name: '24fps', cfg: { fps: 24 } },
  { name: '槓片較小（半徑45px，等於站得較遠）', cfg: { rPx: 45 } },
  { name: '槓片很小（半徑28px）', cfg: { rPx: 28 } },
  { name: '淺色槓片', cfg: { style: 'light' } },
  { name: '暗背景配暗槓片（低對比）', cfg: { dimBackground: true } },
  { name: '雜訊加倍、快門較慢（模糊較重）', cfg: { noise: 7, shutter: 0.9 } },
  { name: '槓片明顯轉動', cfg: { rotate: 0.8 } },
  { name: '前方有立柱遮擋', cfg: { postInFront: true, posts: [0.555, 0.8] } },
  { name: '直式手機 720×1280', cfg: { w: 720, h: 1280, cx0: 380, cy0: 420 } },
  // --- 不照指引拍的情況：先看「不處理」會差多少，再看處理之後 ---
  { name: '鏡頭偏約 32°（槓片成橢圓），不修正', cfg: { squeeze: 0.85, useEllipse: false } },
  { name: '鏡頭偏約 32°（槓片成橢圓），用垂直直徑修正', cfg: { squeeze: 0.85, useEllipse: true } },
  { name: '鏡頭偏約 45°（槓片成橢圓），用垂直直徑修正', cfg: { squeeze: 0.71, useEllipse: true } },
  { name: '手持晃動（上下左右約 ±15 px），不補償', cfg: { shake: 1, compensate: false } },
  { name: '手持晃動（上下左右約 ±15 px），用背景位移補償', cfg: { shake: 1, compensate: true } },
];

const outDir = process.argv.includes('--video') ? process.argv[process.argv.indexOf('--video') + 1] : null;
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / Math.max(1, a.length));
const only = process.argv.includes('--only') ? Number(process.argv[process.argv.indexOf('--only') + 1]) : null;
const results = [];
for (const c of CONDITIONS) {
  if (only !== null && CONDITIONS.indexOf(c) !== only) continue;
  const cfg = { ...base, ...c.cfg };
  const traj = makeTrajectory({ reps: cfg.reps, driftX: cfg.driftX ?? 0.02 });
  cfg.traj = traj;
  let tracker = null, init = null;
  const samples = [], errs = [], modes = {};
  let ff = null;
  if (outDir && c === CONDITIONS[0]) {
    fs.mkdirSync(outDir, { recursive: true });
    ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${cfg.w}x${cfg.h}`, '-r', String(cfg.fps), '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${outDir}/synth_squat.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
  }
  let ms = 0, nfr = 0, detErr = null, monitor = null, sh0 = null;
  const cam = [];
  for (const fr0 of synthFrames(cfg)) {
    // 不照指引拍的情況：把畫面壓扁（斜拍）或平移（手持晃動）。垂直方向的真值不變。
    const fr = { ...fr0, truth: { ...fr0.truth } };
    if (cfg.squeeze) fr.gray = squeezeFrame(fr.gray, fr.w, fr.h, fr.truth.cx, fr.truth.cy, cfg.squeeze, 1);
    let camTrue = { dx: 0, dy: 0 };
    if (cfg.shake) {
      const sh = handShake(fr.t, cfg.shake); sh0 ??= sh;
      camTrue = { dx: sh.dx - sh0.dx, dy: sh.dy - sh0.dy };
      fr.gray = shiftFrame(fr.gray, fr.w, fr.h, camTrue.dx, camTrue.dy);
    }
    if (ff) { if (!ff.stdin.write(Buffer.from(fr.gray))) await new Promise(r => ff.stdin.once('drain', r)); }
    if (!tracker) {
      // 初始化：給一個偏掉的提示點（模擬手腕位置），讓偵測自己找圓心與半徑
      const cands = detectPlates(fr.gray, fr.w, fr.h, { hint: { x: fr.truth.cx + cfg.rPx * 0.4, y: fr.truth.cy - cfg.rPx * 0.3 }, hintReach: cfg.rPx * 2.5, hintSigma: cfg.rPx * 1.2, rMin: cfg.rPx * 0.5, rMax: cfg.rPx * 1.8 });
      init = cands[0];
      if (!init) { init = { cx: fr.truth.cx, cy: fr.truth.cy, r: cfg.squeeze ? cfg.rPx * (1 + cfg.squeeze) / 2 : cfg.rPx, rings: [cfg.rPx], coverage: 0, manual: true }; }
      if (cfg.squeeze && cfg.useEllipse) {
        const e = measureEllipse(fr.gray, fr.w, fr.h, init);
        if (e && e.isEllipse) init = { ...init, ellipse: e, scaleR: e.b };
      }
      // 比例尺用的半徑：有量到橢圓就用垂直半徑，否則用圓的半徑。誤差是相對於「垂直方向的真實半徑」
      detErr = { center: Math.hypot((init.ellipse?.cx ?? init.cx) - fr.truth.cx, (init.ellipse?.cy ?? init.cy) - fr.truth.cy), radiusPct: ((init.scaleR ?? init.r) - cfg.rPx) / cfg.rPx * 100, auto: !init.manual };
      if (cfg.shake) monitor = createCameraMonitor(fr.gray, fr.w, fr.h, { exclude: [{ x0: fr.truth.cx - cfg.rPx * 1.8, y0: 0, x1: fr.truth.cx + cfg.rPx * 1.8, y1: fr.h }] });
      tracker = createPlateTracker(fr.gray, fr.w, fr.h, init);
      samples.push({ t: fr.t, x: init.cx, y: init.cy });
      errs.push({ ex: init.cx - fr.truth.cx, ey: init.cy - fr.truth.cy });
      continue;
    }
    const t0 = performance.now();
    const r = tracker.track(fr.gray, fr.w, fr.h);
    ms += performance.now() - t0; nfr++;
    modes[r.mode] = (modes[r.mode] ?? 0) + 1;
    let bx = r.cx, by = r.cy;
    if (monitor) {
      const m = monitor.update(fr.gray, fr.w, fr.h);
      cam.push(m ? { t: fr.t, ...m } : { t: fr.t, dx: NaN, dy: NaN });
      if (cfg.compensate && m) { bx -= m.dx; by -= m.dy; }
    }
    samples.push({ t: fr.t, x: bx, y: by });
    // 誤差是相對於「鏡頭不動時槓片該在的位置」
    if (r.found) errs.push({ ex: bx - fr.truth.cx, ey: by - fr.truth.cy });
  }
  if (ff) { ff.stdin.end(); await new Promise(r => ff.on('close', r)); }
  const mPerPx = (cfg.plateM) / (2 * (init.scaleR ?? init.r));
  const camSum = monitor ? summarizeCamera(cam) : null;
  const k = buildKinematics(samples, { mPerPx });
  const reps = detectReps(k);
  // 位置誤差扣掉固定偏移（圓心定義的常數差不影響速度）
  const mx = errs.reduce((s, e) => s + e.ex, 0) / errs.length, my = errs.reduce((s, e) => s + e.ey, 0) / errs.length;
  const posRms = rms(errs.map(e => Math.hypot(e.ex - mx, e.ey - my)));
  const repErr = traj.truth.map((tr, i) => {
    const r = reps.find(q => Math.abs(q.tStart - tr.tStart) < 0.4);
    if (!r) return null;
    return { mv: r.mv - tr.mv, pv: r.pv - tr.pv, rom: r.rom - tr.rom, dur: r.duration - tr.duration, mvTrue: tr.mv, pvTrue: tr.pv, mvPct: (r.mv - tr.mv) / tr.mv * 100, pvPct: (r.pv - tr.pv) / tr.pv * 100 };
  });
  const got = repErr.filter(Boolean);
  const row = {
    name: c.name, fps: cfg.fps, rPx: cfg.rPx,
    initAuto: detErr.auto, initCenterErrPx: +detErr.center.toFixed(2), initRadiusErrPct: +detErr.radiusPct.toFixed(2),
    trackedPct: +(errs.length / samples.length * 100).toFixed(1), modes,
    posRmsPx: +posRms.toFixed(3), posRmsMm: +(posRms * mPerPx * 1000).toFixed(2),
    repsFound: reps.length, repsTrue: traj.truth.length,
    mvMaeMs: got.length ? +(got.reduce((s, e) => s + Math.abs(e.mv), 0) / got.length).toFixed(4) : null,
    mvMaxAbsPct: got.length ? +Math.max(...got.map(e => Math.abs(e.mvPct))).toFixed(2) : null,
    pvMaeMs: got.length ? +(got.reduce((s, e) => s + Math.abs(e.pv), 0) / got.length).toFixed(4) : null,
    pvMaxAbsPct: got.length ? +Math.max(...got.map(e => Math.abs(e.pvPct))).toFixed(2) : null,
    romMaeMm: got.length ? +(got.reduce((s, e) => s + Math.abs(e.rom), 0) / got.length * 1000).toFixed(1) : null,
    msPerFrame: +(ms / Math.max(1, nfr)).toFixed(1),
    ellipse: init.ellipse ? { q: +init.ellipse.q.toFixed(3) } : null,
    camera: camSum ? { moving: camSum.moving, reliable: camSum.reliable, rangePx: +camSum.rangePx.toFixed(1), coverage: +camSum.coverage.toFixed(2) } : null,
  };
  results.push(row);
  console.log(`${row.name}\n   init ${row.initAuto ? 'auto' : 'MANUAL'} 圓心誤差 ${row.initCenterErrPx}px 半徑誤差 ${row.initRadiusErrPct}% | 追蹤 ${row.trackedPct}% ${JSON.stringify(modes)} 位置RMS ${row.posRmsPx}px (${row.posRmsMm}mm) | 次數 ${row.repsFound}/${row.repsTrue} | MV 誤差 MAE ${row.mvMaeMs} m/s 最大 ${row.mvMaxAbsPct}% | PV 誤差 MAE ${row.pvMaeMs} m/s 最大 ${row.pvMaxAbsPct}% | ROM MAE ${row.romMaeMm}mm | ${row.msPerFrame}ms/格`);
}
if (only !== null) fs.writeFileSync(new URL(`./.synth_part_${only}.json`, import.meta.url), JSON.stringify(results[0]));
else fs.writeFileSync(new URL('./synth_report.json', import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), base, results }, null, 2));
