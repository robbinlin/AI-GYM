// 揮擊／投擲核心（js/sports/swing/）的單元測試：規格 12.2 的 C1–C14。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ang2, tilt, tiltSigned, foreshort, fsGrade, turnRef, turnP, turnGrade, viewOf, viewNear } from '../../js/sports/swing/plane.js';
import { peaks, subframe, stillRuns, crossing } from '../../js/sports/swing/events.js';
import { evaluate, fpsGrade, FPS_NEED } from '../../js/sports/swing/confidence.js';
import { consistency } from '../../js/sports/swing/consistency.js';
import { jitterOf } from '../../js/sports/swing/jitter.js';
import { buildSwingSeries } from '../../js/sports/swing/series.js';
import { bodyPose, makeRaw, FACE_CAMERA, rng } from '../../js/sports/swing/synth.js';
import { J } from '../../js/sports/swing/vec.js';
import { validateManifest } from '../../js/app/platform/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);

test('C1 ang2、tilt：已知幾何 ±0.1°', () => {
  near(ang2([1, 0], [0, 0], [0, 1]), 90, 0.1);
  near(ang2([1, 0], [0, 0], [-1, 0]), 180, 0.1);
  near(ang2([1, 0], [0, 0], [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)]), 30, 0.1);
  // 畫面 y 向下：往上的線段是 0°；往右上 45°
  near(tilt([0, 0], [0, -10]), 0, 0.1);
  near(tilt([0, 0], [10, -10]), 45, 0.1);
  near(tilt([0, 0], [-10, -10]), 45, 0.1);
  near(tiltSigned([0, 0], [-10, -10], -1), 45, 0.1);
  near(tiltSigned([0, 0], [-10, -10], 1), -45, 0.1);
  near(tilt([0, 0], [10, -17.3205]), 30, 0.1);
});

/** 一段靜態或隨時間變化的合成姿勢 → 序列（不平滑）。 */
function seriesOf(poseAt, { fps = 60, duration = 2, noisePx = 0, seed = 3, scale = 300, depthScale = 1 } = {}) {
  const raw = makeRaw({ poseAt, fps, duration, noisePx, seed, pxScale: scale, depthScale });
  return buildSwingSeries(raw, { smooth: false });
}
const stand = (o = {}) => bodyPose({ facing: FACE_CAMERA, root: [0, 0.95, 0], ankL: [0.2, 0.08, 0], ankR: [-0.2, 0.08, 0], wrL: [0.3, 0.9, 0.1], wrR: [-0.3, 0.9, 0.1], ...o });

test('C2 縮短檢查：上臂轉出平面 0／30／45／60°，fs＝cos ±0.02；等級照 5.2', () => {
  const degs = [0, 30, 45, 60];
  // 右上臂水平往外伸（在畫面平面內），再往鏡頭方向轉出去
  const S = seriesOf((t) => { const k = Math.min(3, Math.floor(t * 2)); const a = degs[k] * Math.PI / 180; const sh = [-0.19, 1.45, 0]; return stand({ wrR: [sh[0] - 0.8 * Math.cos(a), 1.45, 0.8 * Math.sin(a)], poleR: [0, -1, 0] }); }, { duration: 1.99, fps: 30 });
  const seg = [J.rSh, J.rEl];
  const ref = 0.30 * 300;
  for (const [k, d] of degs.entries()) {
    const fs = foreshort(S, seg, k * 15 + 7, ref);
    near(fs, Math.cos(d * Math.PI / 180), 0.02, `${d}°`);
  }
  assert.equal(fsGrade(1), 'high'); assert.equal(fsGrade(0.86), 'high'); assert.equal(fsGrade(0.8), 'mid'); assert.equal(fsGrade(0.69), 'low');
});

function turnSeries(lean, angles0, opts = {}) {
  const angles = angles0.length >= 10 ? angles0 : [...angles0, ...Array(10 - angles0.length).fill(angles0[angles0.length - 1])];
  const n = angles.length;
  return seriesOf((t) => { const k = Math.min(n - 1, Math.floor(t * 10)); return stand({ lean, trunkYaw: -angles[k], pelvisYaw: -angles[k] * 0.5 }); }, { fps: 10, duration: (n - 0.01) / 10, ...opts });
}
test('C3 投影轉角：無雜訊、轉角 30–110°、前傾 0／35° → 誤差 ≤ 1°', () => {
  const angles = [0, 0, 0, 30, 45, 60, 75, 90, 110];
  for (const lean of [0, 35]) {
    const S = turnSeries(lean, angles);
    const ref = turnRef(S, 'sh', [0, 1, 2]);
    for (let i = 3; i < angles.length; i++) near(turnP(S, ref, i).deg, angles[i], 1, `lean ${lean} angle ${angles[i]}`);
    const refH = turnRef(S, 'hip', [0, 1, 2]);
    near(turnP(S, refH, 7).deg, 45, 1, 'hip');
  }
});

test('C4 投影轉角：畫面雜訊 2 px、dx0＝60／100／160 px → 45° 與 90° 的誤差標準差 ≤ 公式的 1.5 倍；小於 25° 回報 small', () => {
  for (const dx0 of [60, 100, 160]) {
    const scale = dx0 / 0.38;
    for (const ang of [45, 90]) {
      const angles = [0, 0, 0, 0, 0, 0, 0, 0, ...Array(60).fill(ang)];
      const S = turnSeries(0, angles, { noisePx: 2, scale, seed: dx0 + ang });
      const ref = turnRef(S, 'sh', [0, 1, 2, 3, 4, 5, 6, 7]);
      const err = [];
      for (let i = 8; i < angles.length; i++) err.push(turnP(S, ref, i).deg - ang);
      const m = err.reduce((a, b) => a + b, 0) / err.length;
      const sd = Math.sqrt(err.reduce((a, b) => a + (b - m) ** 2, 0) / (err.length - 1));
      const pred = (1.4 * 2 / dx0) / Math.sin(ang * Math.PI / 180) * 180 / Math.PI;
      assert.ok(sd <= pred * 1.5, `dx0 ${dx0} ang ${ang}: sd ${sd.toFixed(2)} pred ${pred.toFixed(2)}`);
    }
  }
  const S = turnSeries(0, [0, 0, 0, 15]);
  assert.equal(turnP(S, turnRef(S, 'sh', [0, 1, 2]), 3).small, true);
});

test('C5 投影轉角對 3D：depthScale 0.6／1.4 → turnP 不變（±1°）、turn3D 偏掉、信心降級', () => {
  const angles = [0, 0, 0, 45, 60];
  let maxDev = 0;
  for (const ds of [0.6, 1.4]) {
    const S = turnSeries(0, angles, { depthScale: ds });
    const ref = turnRef(S, 'sh', [0, 1, 2]);
    for (const i of [3, 4]) {
      const t = turnP(S, ref, i);
      near(t.deg, angles[i], 1, `ds ${ds}`);
      maxDev = Math.max(maxDev, Math.abs(t.turn3D - angles[i]));
      const g = turnGrade({ ...ref, dx0: 100 }, t);
      if (Math.abs(t.deg - t.turn3D) > 15) assert.ok(g.caps.includes('plane3d') || g.reasons.includes('plane'));
    }
  }
  assert.ok(maxDev > 8, `turn3D 應該偏掉：${maxDev}`);
  // 差 > 30° 否決
  assert.deepEqual(turnGrade({ dx0: 100 }, { deg: 90, turn3D: 50 }).reasons, ['plane']);
  assert.deepEqual(turnGrade({ dx0: 30 }, { deg: 90, turn3D: 88 }).reasons, ['small']);
});

/** 鐘形的速度脈衝，峰值在 tc。 */
const pulse = (n, fps, tcs, w = 0.06) => Float64Array.from({ length: n }, (_, i) => tcs.reduce((s, tc) => s + Math.exp(-(((i / fps) - tc) ** 2) / (2 * w * w)), 0));
test('C6 peaks、subframe：30／60／120／240 fps × phase 0–0.75 → 峰值誤差 ≤ 0.5 格、次數一致', () => {
  for (const fps of [30, 60, 120, 240]) for (const ph of [0, 0.25, 0.5, 0.75]) {
    const tcs = [1 + ph / fps, 2.7 + ph / fps, 4.1 + ph / fps];
    const v = pulse(Math.round(5.5 * fps), fps, tcs);
    const pk = peaks(v, fps, { minSec: 0.5 });
    assert.equal(pk.length, 3, `fps ${fps} ph ${ph}`);
    pk.forEach((p, k) => near(subframe(v, p.i), tcs[k] * fps, 0.5, `fps ${fps} ph ${ph}`));
  }
  // 低於較快那幾次 0.45 倍的不算
  const v = Float64Array.from(pulse(600, 120, [1, 2.5, 4]).map((x, i) => (i < 200 ? x * 0.2 : x)));
  assert.equal(peaks(v, 120, { minSec: 0.5 }).length, 2);
});

test('C7 stillRuns、crossing：已知訊號，時刻誤差 ≤ 0.25 格', () => {
  const fps = 60;
  const v = Float64Array.from({ length: 300 }, (_, i) => (i >= 40 && i < 100 ? 0.01 : i >= 200 && i < 215 ? 0.01 : 1));
  const runs = stillRuns(v, 0.05, 0.4, fps);
  assert.deepEqual(runs, [{ a: 40, b: 99 }]);
  const x = Float64Array.from({ length: 100 }, (_, i) => 3 * (i / fps) - 1);   // 越過 0 在 t＝1/3 秒＝第 20 格
  near(crossing(x, 0, 0, 1), 20, 0.25);
  const y = Float64Array.from({ length: 100 }, (_, i) => 1 - (i / fps) * 2.5);
  near(crossing(y, 0, 0, -1), fps / 2.5, 0.25);
  assert.equal(crossing(y, 5, 0, 1), null);
});

test('C8 否決條件逐項觸發：各自只觸發對應的代碼；被否決的指標是 null', () => {
  const S = seriesOf(() => stand(), { fps: 60, duration: 1 });
  const base = { S, fps: 120, sizeFrac: 0.6, view: 'front', declared: 'front', camera: null, scale: false, partial: false, events: { E: { conf: 'high' } } };
  const def = { key: 'k', group: 'still', views: ['front'], joints: [J.lSh], events: ['E'], range: [0, 10], disp: true };
  const out = { v: 5, frame: 30 };
  assert.deepEqual(evaluate(def, base, out).reasons, []);
  const cases = [
    ['fps', { ...base, fps: 20 }, out, def],
    ['small', { ...base, sizeFrac: 0.2 }, out, def],
    ['small', { ...base, U: 100 }, out, def],
    ['partial', { ...base, partial: true }, out, def],
    ['view', { ...base, declared: 'side', view: 'side' }, out, def],
    ['camera', { ...base, camera: { moving: true, reliable: false } }, out, def],
    ['event', { ...base, events: { E: { conf: 'low' } } }, out, def],
    ['range', base, { v: 12, frame: 30 }, def],
    ['plane', base, { v: 5, frame: 30, fs: 0.6 }, def],
  ];
  for (const [code, c, o, d] of cases) { const q = evaluate(d, c, o); assert.deepEqual(q.reasons, [code], code); assert.equal(q.value, null); assert.equal(q.conf, 'low'); }
  // hidden：量測格前後 1 格內可見度 < 0.5；gap：前後 2 格內有補上的格
  const S2 = { ...S, img: S.img.map((p, i) => (i === 31 ? p.map((q, j) => (j === J.lSh ? [q[0], q[1], q[2], 0.2] : q)) : p)), gap: Uint8Array.from(S.gap) };
  assert.deepEqual(evaluate(def, { ...base, S: S2 }, out).reasons, ['hidden']);
  const S3 = { ...S, gap: Uint8Array.from(S.gap.map((_, i) => (i === 32 ? 1 : 0))) };
  assert.deepEqual(evaluate(def, { ...base, S: S3 }, out).reasons, ['gap']);
  // 鏡頭在動但量得準：不否決，信心最多中
  const q = evaluate(def, { ...base, camera: { moving: true, reliable: true } }, out);
  assert.equal(q.conf, 'mid'); assert.ok(q.caps.includes('camera'));
});

test('C9 幀率需求表：每個指標群在下限、下限 −1、「高」的下限三個點的等級正確', () => {
  for (const [g, [lo, mid, hi]] of Object.entries(FPS_NEED)) {
    assert.equal(fpsGrade(g, lo - 1), 'reject', g);
    assert.equal(fpsGrade(g, lo), lo >= hi ? 'high' : 'mid', g);
    assert.equal(fpsGrade(g, hi), 'high', g);
    if (mid != null && hi - 1 >= lo) assert.equal(fpsGrade(g, hi - 1), 'mid', g);
  }
  assert.equal(fpsGrade('batSeq', 119.88), 'mid');   // 119.88 fps 當 120
});

test('C10 一致性：已知標準差的 8 次；等於下限的雜訊；n＝2、4、5 的顯示規則', () => {
  const R = rng(9);
  const vals = Array.from({ length: 8 }, () => 10 + 2 * R.n());
  const m = vals.reduce((a, b) => a + b, 0) / 8, sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / 7);
  const reps = (vs, conf = 'high') => vs.map(v => ({ mq: { k: { value: v, conf } } }));
  const c = consistency(reps(vals), ['k'], { k: sd }).k;
  near(c.sd, sd, sd * 0.15); assert.equal(c.below, true); assert.equal(c.n, 8);
  assert.equal(consistency(reps(vals), ['k'], { k: sd * 0.4 }).k.varied, true);
  assert.equal(consistency(reps([1, 2]), ['k']).k.show, false);
  const c4 = consistency(reps([1, 2, 3, 4]), ['k']).k;
  assert.equal(c4.show, true); assert.equal(c4.sd, null); assert.deepEqual(c4.range, [1, 4]);
  assert.notEqual(consistency(reps([1, 2, 3, 4, 5]), ['k']).k.sd, null);
  assert.equal(consistency(reps([1, 2, 3, 4, 5], 'low'), ['k']).k.show, false);
});

test('C11 抖動估計：靜止＋白雜訊、慢速移動＋雜訊 → ±25%，慢速移動不會撐大超過 1.5 倍', () => {
  const R = rng(4);
  const still = Array.from({ length: 600 }, () => 2 * R.n());
  near(jitterOf(still), 2, 0.5);
  const slow = Array.from({ length: 600 }, (_, i) => 40 * Math.sin(i / 120) + 2 * R.n());
  const j = jitterOf(slow);
  near(j, 2, 0.5); assert.ok(j <= 3);
});

test('C12 序列：240 fps 不會被降到 30；平滑視窗以秒計；峰值被削掉 ≤ 5%', () => {
  const fps = 240;
  const S = seriesOf((t) => stand({ wrR: [-0.3 - 0.25 * Math.exp(-((t - 1) ** 2) / (2 * 0.05 ** 2)), 0.9, 0.1] }), { fps, duration: 2 });
  assert.equal(S.fps, 240); assert.equal(S.n, 481);
  const raw = makeRaw({ poseAt: (t) => stand({ wrR: [-0.3 - 0.25 * Math.exp(-((t - 1) ** 2) / (2 * 0.05 ** 2)), 0.9, 0.1] }), fps, duration: 2 });
  const Sm = buildSwingSeries(raw);
  assert.equal(Sm.fps, 240); assert.ok(Sm.win >= 11 && Sm.win <= 13, `win ${Sm.win}`);
  const v = (X) => { const out = []; for (let i = 1; i < X.n - 1; i++) out.push(Math.abs(X.img[i + 1][J.rWr][0] - X.img[i - 1][J.rWr][0])); return Math.max(...out); };
  assert.ok(v(Sm) >= v(S) * 0.95, `${v(Sm)} vs ${v(S)}`);
  // 30 fps：不平滑
  assert.equal(buildSwingSeries(makeRaw({ poseAt: () => stand(), fps: 30, duration: 1 })).win, 0);
});

test('C13 隔離：核心與三個運動的檔案不 import 其他運動', () => {
  const OTHER = /\/(tennis|volleyball|badminton|lift|fitness|rowing|sprint|table-tennis|soft-tennis|pickleball|beach-volleyball|taekwondo|archery|soccer|swimming|aerial)[-/]|\/(tennis|volleyball|badminton|lift)-[a-z-]+\.js/;
  const files = [];
  for (const d of ['js/sports/swing', 'js/sports/golf', 'js/sports/basketball', 'js/sports/baseball']) for (const f of fs.readdirSync(path.join(ROOT, d))) if (f.endsWith('.js')) files.push(path.join(d, f));
  for (const f of fs.readdirSync(path.join(ROOT, 'js/app'))) if (/^(swing|golf|basketball|baseball)-.*\.js$/.test(f)) files.push(path.join('js/app', f));
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/(?:import|from)\s*\(?\s*['"]([^'"]+)['"]/g)) assert.ok(!OTHER.test(m[1]), `${f} import ${m[1]}`);
    if (f.startsWith('js/sports/')) for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) assert.ok(!m[1].includes('/app/'), `${f} 純計算不能 import js/app：${m[1]}`);
  }
});

test('C14 三個 manifest 通過 validateManifest', async () => {
  for (const id of ['golf', 'basketball', 'baseball']) {
    const m = (await import(`../../js/sports/${id}/manifest.js`)).default;
    assert.deepEqual(validateManifest(m), [], id);
  }
});

test('視角檢查：w 的分界與「夠正」', () => {
  assert.equal(viewOf(0.23), 'front'); assert.equal(viewOf(0.13), 'oblique'); assert.equal(viewOf(0.05), 'side');
  assert.equal(viewNear(0.23, 'front'), false); assert.equal(viewNear(0.20, 'front'), true);
  assert.equal(viewNear(0.03, 'side'), false); assert.equal(viewNear(0.09, 'side'), true);
});
