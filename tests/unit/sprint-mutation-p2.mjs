// 短跑 v2 的「故意改壞」清單：P2（calib.js、presets.js、modes.js、pose-source.js）。由 sprint-mutation.test.mjs 執行。
//   MUTANTS：[{ file, name, pairs: [[原來的字串, 改成], …] }]；CHECKS：[[名稱, async (copy) => …]]，一律用 copy.load 載入要檢查的模組。
import assert from 'node:assert/strict';
import { synthCalib, heightFor } from '../../js/sports/sprint/synth-calib.js';
import { detectContacts } from '../../js/sports/sprint/contacts.js';
import { bodyHeightPx } from '../../js/core/pose-metrics.js';

const cache = {};
/** 合成的一段（快取）：synthCalib 的結果，加上 args（buildCalib 要的影格、寬度、觸地）。 */
export function scene(o) {
  const key = JSON.stringify(o);
  if (!cache[key]) {
    const d = synthCalib({ mode: 'fly', fps: 120, steps: 6, clip: true, noiseFrac: 0.001, ...o });
    const det = detectContacts(d.frames, { fps: d.fps, H: bodyHeightPx(d.frames), groundY: null });
    cache[key] = { ...d, args: { markers: d.markers, frames: d.frames, width: d.width, det: { ...det, contacts: det.contacts.filter(c => c.partial == null) } } };
  }
  return cache[key];
}
/** 跑者那條線上的兩點（世界 X）換算出來的距離 ÷ 真的距離 − 1。 */
export const scaleErr = (d, c, x1, x2) => { const u = (X) => { const p = d.image(X * d.dir, 0, d.runnerZ); return c.toM(p[0], p[1]); }; return Math.abs(u(x2) - u(x1)) / Math.abs(x2 - x1) - 1; };
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m}：${a} 應該是 ${b} ± ${tol}`);
const D8 = { value: 8, sd: 0.8 };
const F1280 = 640 / Math.tan(32.5 * Math.PI / 180);
const only = (d, o) => ({ ...d.args, det: { ...d.args.det, contacts: o.map(xPx => ({ track: -1, iStart: -1, iEnd: -1, xPx })) } });

export const CHECKS = [
  ['放法 (a)：和 v1 的 toMeters 逐位相同，v1Ground 是 null', async (copy) => {
    const { buildCalib } = await copy.load('calib.js'), { buildGround } = await copy.load('ground.js');
    for (const o of [{}, { yawDeg: 8 }, { marks: [0, 5] }, { marks: [0, 1.5, 3, 5] }]) {
      const d = scene(o), c = buildCalib(d.args), G = buildGround(d.markers, d.width);
      assert.ok(c.ok && c.v1Ground === null && c.kind === 'markers');
      for (let x = 10; x < 1280; x += 37) { assert.equal(c.toMeters(x), G.toMeters(x)); if (!o.yawDeg) near(c.toM(x, c.groundY(x)), G.toMeters(x), 1e-9, 'toM'); }
    }
  }],
  ['鏡頭傾斜 3°：髖用 toM 誤差 ≤ 0.02 m，用 toMeters(x) 會差更多', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const rollDeg of [3, -3]) {
      const d = scene({ rollDeg, noiseFrac: 0 }), c = buildCalib(d.args); let e = 0, bad = 0;
      for (let X = -1; X <= 5.5; X += 0.5) { const p = d.image(X, 0.95, 0); e = Math.max(e, Math.abs(c.toM(...p) - X)); bad = Math.max(bad, Math.abs(c.toMeters(p[0]) - X)); }
      assert.ok(e <= 0.02 && bad > 0.03, `${e} ${bad}`);
    }
  }],
  ['放法 (b)：跑者偏 ±0.3 m，取交點 ≤ 1.5 %；還沒找到觸地時取中點', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const runnerZ of [0.3, -0.3]) {
      const d = scene({ place: 'b', runnerZ }), c = buildCalib(d.args), c0 = buildCalib({ ...d.args, det: null });
      for (const [a, b] of [[-1, 1], [1, 3], [3, 5]]) assert.ok(Math.abs(scaleErr(d, c, a, b)) <= 0.015, `${runnerZ} ${a} ${scaleErr(d, c, a, b)}`);
      const G0 = c0.v1Ground, m = d.markers[2]; near(G0.toMeters((m.x + m.xFar) / 2), 5, 1e-6, '中點');
      assert.ok(c.v1Ground && !c.noLength);
    }
  }],
  ['放法 (c)：手算 D＝8、偏 0.61：長度乘 8.61 ÷ 8（靠鏡頭）與 7.39 ÷ 8（遠離鏡頭）', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const [side, k] of [['near', 8.61 / 8], ['far', 7.39 / 8]]) {
      const markers = [340, 640, 940].map((x, i) => ({ x, y: 500, m: 2.5 * i, place: 'c', side }));
      const c = buildCalib({ markers, width: 1280, D: D8 });
      near(c.toMeters(940) - c.toMeters(340), 5 * k, 1e-6, side);
      near(c.toMeters(640), 2.5, 1e-6, '畫面中央不動');
    }
  }],
  ['放法 (c)：合成資料修正後 ≤ 1.5 %；偏轉、混用放法也對', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const o of [{ side: 'near' }, { side: 'far' }, { side: 'near', yawDeg: 8 }, { side: 'far', rollDeg: 3 }, { place: ['a', 'c', 'a'], side: 'far' }, { place: ['c', 'b', 'a'] }]) {
      const d = scene({ place: 'c', ...o }), c = buildCalib({ ...d.args, D: { value: d.D } });
      for (const [a, b] of [[-0.5, 1.5], [1.5, 3], [3, 5]]) assert.ok(Math.abs(scaleErr(d, c, a, b)) <= 0.015, `${JSON.stringify(o)} ${a} ${scaleErr(d, c, a, b)}`);
    }
  }],
  ['放法 (c)：幾何是精確的（沒有觸地、沒有雜訊時誤差 < 0.1 %）', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const o of [{ place: 'c', yawDeg: 12, side: 'far' }, { place: 'c', yawDeg: -12 }, { place: ['c', 'c', 'a'], camDist: 5 }]) {
      const d = scene({ clip: false, ...o }), c = buildCalib({ markers: d.markers, width: d.width, D: { value: d.D } });
      const u = (X) => c.toMeters(d.image(X, 0, 0)[0]);
      for (const X of [0, 1, 2.5, 4, 5]) assert.ok(Math.abs(u(X) - X) < 0.003, `${JSON.stringify(o)} ${X} ${u(X)}`);
    }
  }],
  ['σ_scale：標記、平面、透視三項的值與平方和', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    // 沒有影格：偏轉用預設 3°。兩個標記距離 5 m、相隔 600 像素；看 x = 1140（離中央 500 像素）
    const mk = (place, o = {}) => [340, 940].map((x, i) => ({ x, y: 500, m: 5 * i, place, ...o }));
    const c = buildCalib({ markers: mk('a'), width: 1280, D: D8, det: { contacts: [{ track: -1, xPx: 1140 }] } });
    const marker = Math.hypot(2 * Math.SQRT2 / 600, 0.01 / 5), plane = 0.15 / 8, persp = 2 * (500 / F1280) * 3 * Math.PI / 180;
    near(c.parts.marker, marker, 1e-6, '標記'); near(c.parts.plane, plane, 1e-9, '平面'); near(c.parts.persp, persp, 1e-9, '透視');
    near(c.scaleRel(1140), Math.hypot(marker, plane, persp), 1e-6, '平方和');
    near(c.scaleRel(640), Math.hypot(marker, plane), 1e-6, '中央沒有透視項');
    const cc = buildCalib({ markers: mk('c'), width: 1280, D: D8 });
    near(cc.parts.plane, Math.hypot(0.2, 0.061) / 8, 1e-9, '(c) 的平面項');
    const b = buildCalib({ markers: mk('b').map(p => ({ ...p, xFar: p.x, yFar: 480 })), width: 1280, D: D8 });
    near(b.parts.plane, 0.1 / 8, 1e-9, '(b) 的平面項');
    near(buildCalib({ markers: mk('a'), preset: 'start-110h-100', width: 1280, D: D8 }).parts.marker, Math.hypot(2 * Math.SQRT2 / 600, 0.02 / 5), 1e-6, '預設的距離不確定度');
    assert.equal(buildCalib({ markers: mk('a'), preset: 'start-110h-100', width: 1280 }).kind, 'preset');
    // 標記不對稱（都在右半邊）時，離標記越遠越不準，不是只看離中央多遠
    const r = buildCalib({ markers: [640, 1180].map((x, i) => ({ x, y: 500, m: 5 * i })), width: 1280, D: D8 });
    near(Math.sqrt(r.scaleRel(140) ** 2 - r.scaleRel(910) ** 2), Math.sqrt((770 / F1280) ** 2 - (270 / F1280) ** 2) * 2 * 3 * Math.PI / 180, 1e-6, '不對稱');
  }],
  ['σ_scale：放法 (b) 找到觸地後，腳尖點高度的偏差（2 公分 × 鏡頭距離 ÷ 鏡頭高）算進平面項', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const [camY, camDist] of [[1, 8], [1.5, 8], [1, 10]]) { const d = scene({ place: 'b', camY, camDist }), c = buildCalib({ ...d.args, D: { value: camDist } }); near(c.parts.plane, Math.hypot(0.1, 0.02 * camDist / camY) / camDist, 4e-4, `${camY} ${camDist}`); }
  }],
  ['σ_scale：3 個標記沒有透視項、外插處的標記項變大；4 個標記用殘差', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    const at = (ms, xs) => buildCalib({ markers: xs.map((x, i) => ({ x, y: 500, m: ms[i] })), width: 1280, D: D8 });
    const c = at([0, 2.5, 5], [340, 640, 940]);
    assert.equal(c.parts.persp, 0); assert.ok(c.scaleRel(1240) > 1.5 * c.scaleRel(640));
    // 等距三點二次內插的導數誤差：√(6u² + 0.5) × σ ÷ h（u＝離中央幾個間距）；投影變換在正對時的一階誤差相同
    near(Math.sqrt(c.scaleRel(940) ** 2 - (0.15 / 8) ** 2), Math.hypot(Math.sqrt(6.5) * 2 / 300, Math.hypot(2, 1.5) * 0.01 / 2.5), 2e-4, '端點');
    const r = at([0, 1.7, 3.3, 5], [340, 541, 742, 940]); assert.ok(r.ok && r.parts.persp > 1e-4 && r.parts.persp < 0.01, `${r.parts.persp}`);
  }],
  ['鏡頭距離 D：使用者 → 兩條橫線 → 視角', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    const d = scene({ marks: [0, 10], place: 'b', camDist: 12, camX: 5, xFly0: -0.8, width: 1920, height: 1080 });
    const c = buildCalib(d.args); assert.equal(c.D.source, 'lines'); near(c.D.value, 12, 0.25, 'D'); assert.ok(c.D.sd > 0.1 && c.D.sd < 0.8);
    assert.deepEqual(buildCalib({ ...d.args, D: { value: 11 } }).D, { value: 11, sd: 1.1, source: 'user' });
    const a = scene({}), v = buildCalib(a.args).D; assert.equal(v.source, 'fov'); near(v.value, 8, 0.05, 'fov'); near(v.sd / v.value, 0.2, 1e-9, 'σ_D');
  }],
  ['身高換算的 ±：離擬合中心越遠越大，斜率的標準誤算兩倍（手算）', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    // 直立的人停在 8 個等距的位置各 6 格，身體（大腿＋小腿＋軀幹）像素長 400 × (1 ± 4 %)，正負號左右對稱 → 斜率剛好 0
    const frames = [1, -1, -1, 1, 1, -1, -1, 1].flatMap((s, i) => Array.from({ length: 6 }, (_, k) => {
      const x = 150 + 140 * i, q = 100 * (1 + 0.04 * s), y = 650, lm = Array.from({ length: 33 }, () => [x, y, 0, 0.9]), put = (ids, v) => { for (const j of ids) lm[j] = [x, v, 0, 0.9]; };
      put([25, 26], y - q); put([23, 24], y - 2 * q); put([11, 12], y - 4 * q); put([0, 7, 8], y - 4.6 * q); return { t: (6 * i + k) / 60, tv: 0, lm, world: null };
    }));
    const c = buildCalib({ heightM: 1.8, frames, width: 1280 }); assert.equal(c.noLength, null);
    // 殘差 ±e（e ＝ 4 %）、n ＝ 8：s ＝ e√(8/6)；水平標準誤 s/√8；斜率標準誤 s/√Sxx，Sxx ＝ 42 × 140²
    const s = 0.04 * Math.sqrt(8 / 6), at = (d) => Math.hypot(0.05, 0.04, 0.01 / 1.8, Math.hypot(s / Math.sqrt(8), 2 * s / Math.sqrt(42) * d)), x0 = 150 + 140 * 3.5;
    for (const d of [3.5, 5]) near(c.scaleRel(x0 + 140 * d), at(d), 1e-6, `離中心 ${d} 段`);
    assert.ok(at(3.5) > 0.08);
  }],
  ['體型梯度：量得到偏轉、只會把 2 個標記的 σ_ψ 變大、和標記對不上時警告，而且不改任何公尺數', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const yawDeg of [6, -6]) { const c = buildCalib(scene({ marks: [0, 5], yawDeg }).args); near(c.bodyYaw.deg, yawDeg, 0.7, '偏轉'); }
    const two = scene({ marks: [0, 5], yawDeg: 6 }), c2 = buildCalib(two.args), blind = buildCalib({ ...two.args, frames: [], D: c2.D });
    for (const x of [100, 640, 1200]) assert.equal(c2.toMeters(x), blind.toMeters(x));
    const part = (yawDeg) => { const d = scene({ marks: [0, 5], yawDeg }), mid = (d.markers[0].x + d.markers[1].x) / 2; return [buildCalib(only(d, [900])).parts.persp, 2 * Math.max(260, 900 - mid) / F1280]; };
    const [p6, k6] = part(6); near(p6 / k6 * 180 / Math.PI, 6, 0.7, 'σ_ψ＝估計值'); const [p0, k0] = part(0); near(p0 / k0 * 180 / Math.PI, 3, 1e-9, '估計值小於 3° 時不變小');
    const bad = scene({}), m = bad.markers.map((p, i) => (i === 1 ? { ...p, m: 2.7 } : p));
    assert.ok(buildCalib({ ...bad.args, markers: m }).warnings.some(w => w.id === 'yaw_mismatch'));
    assert.ok(!buildCalib(scene({ yawDeg: 8 }).args).warnings.some(w => w.id === 'yaw_mismatch'));
  }],
  ['身高換算：比例一致 ≤ 3 %，偏轉 10° ≤ 5 %，± 不小於 7 %，方向與原點', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    const run = (o) => { const d = scene(o); return [d, buildCalib({ ...d.args, markers: null, heightM: heightFor(0.77) })]; };
    for (const [o, tol] of [[{}, 0.03], [{ mode: 'start', fps: 240 }, 0.03], [{ rollDeg: 3 }, 0.03], [{ yawDeg: 10, clip: 0.1 }, 0.05], [{ yawDeg: -10, clip: 0.1 }, 0.05], [{ dir: -1 }, 0.03]]) {
      const [d, c] = run(o); assert.ok(c.ok && c.kind === 'height', `${JSON.stringify(o)} ${c.noLength?.text}`);
      for (const [a, b] of [[-1, 1], [1, 3], [3, 5]]) assert.ok(Math.abs(scaleErr(d, c, a, b)) <= tol, `${JSON.stringify(o)} ${a} ${scaleErr(d, c, a, b)}`);
      const u = (X) => c.toMeters(d.image(X * d.dir, 0, 0)[0]); assert.ok(u(3) > u(1), '沿跑的方向遞增');
      for (const x of [100, 640, 1200]) assert.ok(c.scaleRel(x) >= 0.07 && c.scaleRel(x) < 0.09);
    }
    const [d, c] = run({ mode: 'start', fps: 240 }); near(c.toMeters(d.image(-0.40, 0, 0)[0]), 0, 0.03, '原點＝前腳靜止時的腳尖');
    const [f, g] = run({}), k = f.args.det.contacts[0]; near(g.toMeters(k.xPx), 0, 1e-9, '原點＝第一次著地');
    // K 的個人差異 5 %、關節偏差 4 %、身高 1 cm、擬合 2 %：兩端再加上斜率的誤差
    const s = buildCalib({ ...f.args, markers: null, heightM: 0.15 }); near(s.scaleRel(640), Math.hypot(0.05, 0.04, 0.01 / 0.15, 0.02), 1e-3, '平方和');
  }],
  ['拒絕：每一條', async (copy) => {
    const { buildCalib } = await copy.load('calib.js'), a = scene({}).args;
    const id = (o) => { const c = buildCalib(o); if (c.noLength) assert.ok(!c.ok && c.toM === null && c.toMeters === null && c.span === null && c.noLength.text && c.warnings.some(w => w.id === c.noLength.id)); return c.noLength?.id ?? null; };
    assert.equal(id(a), null); assert.equal(id({ ...a, wide: true }), 'wide'); assert.equal(id({ ...a, markers: null }), 'no_markers');
    // 比例尺 10 % 的兩側：只有平面項時 0.15 ÷ D
    const wideMk = [140, 640, 1140].map((x, i) => ({ x, y: 500, m: 500 * i })), P = (D) => ({ markers: wideMk, width: 1280, D: { value: D, sd: 0.01 }, det: { contacts: [{ track: -1, xPx: 640 }] } });
    assert.equal(id(P(1.505)), null, 'P1.505'); assert.equal(id(P(1.495)), 'scale', 'P1.495'); assert.match(buildCalib(P(1.495)).noLength.text, /±10 %.*平面/);
    const C = (D, o) => ({ markers: [340, 640, 940].map((x, i) => ({ x, y: 500, m: 2.5 * i, place: 'c', side: 'near', ...o })), width: 1280, D: { value: D, sd: 0.01 } });
    assert.equal(id(C(4.1)), null, 'C4.1'); assert.equal(id(C(4.0)), 'offset', 'C4');
    const two = { ...C(0), markers: C(0).markers.slice(0, 2) }; assert.equal(id({ ...two, width: NaN }), 'no_distance', 'nd'); assert.equal(id(two), null, '沒填 D：用視角假設');
    const h = { ...a, markers: null, heightM: heightFor(0.77) }; assert.equal(id(h), null, 'h');
    const cut = (fn) => ({ ...h, frames: h.frames.map((f, i) => (fn(f, i) ? f : { ...f, lm: null })) });
    const n = h.frames.filter(f => f.lm).length; let k = 0;
    assert.equal(id(cut(f => f.lm && k++ % Math.ceil(n / 29) === 0)), 'height_frames', 'frames');
    const tall = (s) => ({ ...h, frames: h.frames.map(f => ({ ...f, lm: f.lm && f.lm.map(p => [p[0], p[1] * s, p[2], p[3]]) })) });
    assert.equal(id(tall(0.7)), 'height_small');
  }],
  ['fitGroundLine：斜線、離群點、範圍太小', async (copy) => {
    const { fitGroundLine } = await copy.load('calib.js');
    const pts = Array.from({ length: 60 }, (_, i) => ({ x: 100 + 18 * i, y: 500 + 0.05 * 18 * i + (i % 3 - 1) * 0.5 - (i > 40 && i % 4 === 0 ? 30 : 0) }));
    const L = fitGroundLine(pts, { H: 200, width: 1280 }); near(L.b, 0.05, 0.002, '斜率'); near(L.groundY(600), 525, 0.7, '高度'); near(L.a + L.b * 600, L.groundY(600), 1e-9, 'a、b');
    assert.equal(fitGroundLine(pts.slice(0, 10), { H: 200, width: 1280 }).b, 0); assert.equal(fitGroundLine([{ x: 1, y: 1 }]), null); assert.equal(fitGroundLine(null), null);
  }],
  ['沒有標記：斜的地面線（鏡頭傾斜）交給 v1，沒有長度', async (copy) => {
    const { buildCalib } = await copy.load('calib.js');
    for (const rollDeg of [3, -3, 0]) { const c = buildCalib({ ...scene({ rollDeg }).args, markers: null }), b = c.groundY(1) - c.groundY(0); near(b, Math.tan(rollDeg * Math.PI / 180), 0.004, '斜率'); assert.ok(c.v1Ground.ok === false && c.v1Ground.groundY === c.groundY && c.kind === 'none'); }
  }],
  ['modeRefusal：飛行區的每一條', async (copy) => {
    const { modeRefusal, cameraDistance } = await copy.load('modes.js'), { buildCalib } = await copy.load('calib.js');
    const d = scene({ marks: [0, 5] }), c = buildCalib(d.args), no = (cal, fr = d.frames) => modeRefusal('flyzone', cal, fr)?.id ?? null;
    assert.equal(no(c), null); for (const m of ['start', 'pass']) assert.equal(modeRefusal(m, buildCalib({ ...d.args, markers: null }), d.frames), null);
    assert.equal(no(buildCalib({ ...d.args, markers: null, heightM: heightFor(0.77) })), 'fly_markers'); assert.equal(no(buildCalib({ ...d.args, markers: d.markers.slice(0, 1) })), 'fly_markers');
    assert.equal(no(buildCalib({ ...d.args, wide: true })), 'fly_scale'); assert.equal(modeRefusal('flyzone', c, d.frames.map(f => ({ ...f, lm: null }))).suggest, 'pass');
    assert.equal(no({ ...c, marks: [{ x: 63, m: 0 }, { x: 900, m: 5 }] }), 'fly_edge'); assert.equal(no({ ...c, marks: [{ x: 300, m: 0 }, { x: 900, xFar: 1217, m: 5 }] }), 'fly_edge');
    assert.equal(no({ ...c, marks: [{ x: 65, m: 0 }, { x: 1215, m: 5 }] }), null);
    const mid = d.image(4.5, 0, 0)[0]; assert.equal(no(c, d.frames.filter(f => !f.lm || f.lm[23][0] < mid)), 'fly_cross'); assert.equal(no(c, d.frames.filter(f => !f.lm || f.lm[23][0] > mid)), 'fly_cross');
    for (const [z, D] of [[5, 5.5], [10, 9.5], [20, 17.4]]) near(cameraDistance(z), D, 0.1, '鏡頭距離');
  }],
  ['跑道預設：規格 4.4 的距離', async (copy) => {
    const { TRACK_PRESETS } = await copy.load('presets.js');
    assert.deepEqual(TRACK_PRESETS.map(p => p.marks[1]), [10, 13, 8.5, 13.72, 9.14, 30]);
    for (const p of TRACK_PRESETS) assert.ok(p.marks[0] === 0 && p.sdM === 0.02 && p.places.includes(p.place) && p.note.includes('標準 400 m 跑道') && !p.note.includes('規則'));
    assert.deepEqual(TRACK_PRESETS.filter(p => p.places.includes('c')).length, 4);
  }],
  ['姿勢轉接：每個來源的關節點對到 33 點', async (copy) => {
    const { normalizePose } = await copy.load('pose-source.js');
    const names = ['鼻', '左眼', '右眼', '左耳', '右耳', '左肩', '右肩', '左肘', '右肘', '左腕', '右腕', '左髖', '右髖', '左膝', '右膝', '左踝', '右踝'];
    const mp = { 鼻: 0, 左眼: 2, 右眼: 5, 左耳: 7, 右耳: 8, 左肩: 11, 右肩: 12, 左肘: 13, 右肘: 14, 左腕: 15, 右腕: 16, 左髖: 23, 右髖: 24, 左膝: 25, 右膝: 26, 左踝: 27, 右踝: 28 };
    const kp = (n) => Array.from({ length: n }, (_, i) => [100 + i, 200 + 2 * i, 0.5 + i / 100]);
    for (const [source, n] of [['coco17', 17], ['halpe26', 26]]) {
      const r = normalizePose([{ t: 0, tv: 0, lm: kp(n) }, { t: 1, tv: 2, lm: null }], { source, model: 'x' }), lm = r.frames[0].lm;
      names.forEach((k, i) => assert.deepEqual(lm[mp[k]], [100 + i, 200 + 2 * i, 0, 0.5 + i / 100], `${source} ${k}`));
      assert.ok(lm.length === 33 && lm.every(p => p.length === 4 && p.every(Number.isFinite)) && r.frames[1].lm === null && r.frames[1].tv === 2);
      assert.deepEqual(r.meta, { source, model: 'x', hasFeet: n === 26, hasWorld: false });
      if (n === 26) for (const [to, from] of [[29, 24], [30, 25], [31, 20], [32, 21]]) assert.deepEqual(lm[to].slice(0, 2), [100 + from, 200 + 2 * from]);
      else for (const i of [29, 30, 31, 32]) assert.equal(lm[i][3], 0);
      for (const i of [1, 9, 17, 22]) assert.equal(lm[i][3], 0);
    }
    const f = [{ t: 0, lm: null, world: [] }], r = normalizePose(f); assert.ok(r.frames === f && r.meta.hasWorld && r.meta.hasFeet && r.meta.source === 'mediapipe');
    assert.throws(() => normalizePose([], { source: 'x' })); assert.throws(() => normalizePose([{ t: 0, lm: kp(17) }], { source: 'halpe26' }), /26/);
    assert.equal(normalizePose([{ t: 0, lm: kp(17).map(p => [p[0], p[1], 1.2]) }], { source: 'coco17' }).frames[0].lm[0][3], 1);
  }],
];

const c = (name, ...pairs) => ({ file: 'calib.js', name, pairs });
export const MUTANTS = [
  c('平方和改成相加', ['Math.sqrt(v.reduce((s, x) => s + (x ?? 0) ** 2, 0))', 'v.reduce((s, x) => s + (x ?? 0), 0)']),
  c('σ_scale 少了平面項', ['rss(p.marker, p.plane, p.persp)', 'rss(p.marker, p.persp)']),
  c('σ_scale 少了標記項', ['rss(p.marker, p.plane, p.persp)', 'rss(p.plane, p.persp)']),
  c('σ_scale 少了透視項', ['rss(p.marker, p.plane, p.persp)', 'rss(p.marker, p.plane)']),
  c('平面修正的正負號反了', ["(p.side === 'far' ? 1 : -1)", "(p.side === 'far' ? -1 : 1)"]),
  c('(D − Δz) ÷ D 寫成 D ÷ (D − Δz)', ['const k = (planeD[i] - dz[i]) / planeD[i]', 'const k = planeD[i] / (planeD[i] - dz[i])']),
  c('平面修正沒有用偏轉', ['let yaw = G.impliedYawDeg ?? 0;', 'let yaw = 0;'], ['yaw = next;', 'yaw = 0;']),
  c('放法混用時每個標記的平面距離一樣', ['dist.value + z) : NaN', 'dist.value) : NaN']),
  c('橫線取近端點而不是交點', ['return { x: at.x, y: line.groundY(at.x), m: p.m, sx,', 'return { x: p.x, y: p.y, m: p.m, sx,']),
  c('橫線永遠取中點', ['if (!det || !line) return mid;', 'return mid;']),
  c('偏轉項的 tan 換成 sin', ['const tan = (x) => (x - cx) / f,', 'const tan = (x) => Math.sin(Math.atan((x - cx) / f)),']),
  c('偏轉項少了 2 倍', ['? 2 * Math.max(Math.abs(tan(x))', '? Math.max(Math.abs(tan(x))']),
  c('偏轉項沒有看離標記多遠', [', Math.abs(tan(x) - tanMid))', ', 0)']),
  c('2 個標記的 σ_ψ 沒有換成體型梯度', ['Math.max(C.yawSdDeg, bodyYaw ? Math.abs(bodyYaw.deg) : 0, bodyYaw?.sd ?? 0)', 'C.yawSdDeg']),
  c('σ_ψ 可以比 3° 小', ['Math.max(C.yawSdDeg, bodyYaw ? Math.abs(bodyYaw.deg) : 0, bodyYaw?.sd ?? 0)', '(bodyYaw ? Math.max(Math.abs(bodyYaw.deg), bodyYaw.sd) : C.yawSdDeg)']),
  c('身高換算：斜率的誤差只算一倍', ['rss(L.seLevel, 2 * L.seB * (x - L.x0))', 'rss(L.seLevel, L.seB * (x - L.x0))']),
  c('體型梯度的正負號', ['Math.atan(-line.b * f / S0)', 'Math.atan(line.b * f / S0)']),
  c('節段的水平分量沒有補', ['(p[0] - q[0]) * rho((p[0] + q[0]) / 2)', '(p[0] - q[0])']),
  c('(c) 的平面項少了 σ_D', ['rss(C.placeSd[pl[i]], dz[i] * dist.sd / dist.value, toe)', 'rss(C.placeSd[pl[i]], toe)']),
  c('放法 (b) 沒有算腳尖點高度的偏差', ['toeSdM: 0.02', 'toeSdM: 0']),
  c('三種放法的 σ_Δz 對調', ['a: 0.15, b: 0.10', 'a: 0.10, b: 0.15']),
  c('皮尺誤差漏掉', ['sd: p.m === first ? 0 : tapeSd', 'sd: 0']),
  c('4 個標記的殘差沒有列入', ['n > 3 ? G.residualCm / 100 / spanM : 0', '0']),
  c('D 的來源順序', ['const dist = ctx.D ?? distFromLines(', 'const dist = distFromLines(']),
  c('橫線反推 D 沒有用', ["distFromLines(marks.filter((_, i) => pl[i] === 'b'), G) ??", 'null ??']),
  c('比例尺 10 % 的檢查拿掉', ['xs.length && !(r <= SCALE_MAX)', 'false']),
  c('比例尺門檻放寬', ['!(r <= SCALE_MAX)', '!(r <= 1.05 * SCALE_MAX)']),
  c('超廣角沒有拒絕', ['if (wide) refuse', 'if (false) refuse']),
  c('Δz ÷ D 的上限', ['maxOffsetFrac: 0.15', 'maxOffsetFrac: 0.16']),
  c('拒絕時還留著換算函式', ['c.ok = false; c.toM = null; c.toMeters = null;', 'c.ok = false;']),
  c('K 換成 0.491', ['K: 0.77', 'K: 0.491']),
  c('身高換算的 ± 沒有 7 % 下限', ['Math.max(C.heightMinRel, rss(', 'Math.max(0, rss(']),
  c('身高換算少了個人差異', ['rss(C.kPersonRel, C.kJointRel,', 'rss(C.kJointRel,']),
  c('身高換算：公尺每像素用 1 ÷ S 而不是 1 ÷ S²', ['dir * q * (x - x0) / (S(x) * S(x0))', 'dir * q * (x - x0) / (S(x) * S0)']),
  c('身高換算：偏轉的 cos', ['C.K * heightM * S0 / Math.cos(psi)', 'C.K * heightM * S0 * Math.cos(psi) ** 4']),
  c('身高換算的方向', ['const toMeters = (x) => dir * q', 'const toMeters = (x) => q']),
  c('起跑的原點', ['staticToe(F, H, dir) ??', 'null ??']),
  c('影格太少也換算', ['minFrames: 30', 'minFrames: 20']),
  c('跑者太小也換算', ['minHpx: 160', 'minHpx: 120']),
  c('toM 直接用畫面的 x', ['toMeters(ex * (x * ex + (y - y0) * ey))', 'toMeters(x)']),
  c('toM 的傾斜方向', ['+ (y - y0) * ey', '- (y - y0) * ey']),
  c('地面線：線上方的點沒有降低權重', ['r < 0 ? h ** 3 : h', '1']),
  c('地面線：範圍太小沒有退回水平線', ['flat || !(sxx > 1e-9) ? 0', '!(sxx > 1e-9) ? 0']),
  c('放法 (a) 也換掉 v1 的地面', ["if (pl.some(p => p !== 'a') && G.groundY)", 'if (G.groundY)']),
  { file: 'modes.js', name: '身高換算也能用飛行區', pairs: [['marks.length < 2', 'false']] },
  { file: 'modes.js', name: '沒有比例尺也能用飛行區', pairs: [['!calib.ok || calib.noLength', 'false']] },
  { file: 'modes.js', name: '橫線的遠端沒有檢查邊緣', pairs: [['[p.x, p.xFar]', '[p.x]']] },
  { file: 'modes.js', name: '邊緣的比例', pairs: [['FLY_EDGE_FRAC = 0.05', 'FLY_EDGE_FRAC = 0.045']] },
  { file: 'modes.js', name: '只檢查有沒有通過第一個標記', pairs: [['-Infinity) > hi', '-Infinity) > lo']] },
  { file: 'modes.js', name: '只檢查有沒有通過最後一個標記', pairs: [['Infinity) < lo', 'Infinity) < hi']] },
  { file: 'presets.js', name: '欄間距離', pairs: [['9.14', '9.41']] },
  { file: 'pose-source.js', name: 'halpe26 腳跟與腳尖對調', pairs: [['29: 24, 30: 25, 31: 20, 32: 21', '29: 20, 30: 21, 31: 24, 32: 25']] },
  { file: 'pose-source.js', name: 'halpe26 左右對調', pairs: [['31: 20, 32: 21', '31: 21, 32: 20']] },
  { file: 'pose-source.js', name: 'coco17 說自己有腳', pairs: [['n: 17, hasFeet: false', 'n: 17, hasFeet: true']] },
  { file: 'pose-source.js', name: '沒有的點沿用可見度', pairs: [['out[i] = [p[0], p[1], 0, 0]', 'out[i] = [...p]']] },
];
