// 排球外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.4）的檢查。不是測試檔：volleyball-load.test.mjs 用真的模組逐項跑，
// 同一個檔案的「故意改壞」部分把 load-core.js、load.js 各改壞一處，確認至少一項檢查會失敗。
// 真值：合成軌跡（volleyball-load-synth.mjs，解析的 min-jerk 移動在 400 Hz 下積分）、手寫的回合序列、已知的相機。
import assert from 'node:assert/strict';
import { courtPath, addNoise, truthHsr, stillPts } from './volleyball-load-synth.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
const relErr = (a, b) => (a - b) / b;

/** load-core.js 的檢查（M＝模組）。 */
export const coreChecks = [
  ['距離：位置雜訊 σ = 0.05／0.15 m 時誤差 ≤ 5／10 %（8 條 60 秒的合成軌跡，每秒 30 格；每秒 10 格只到 σ = 0.05，0.15 見待辦）', (M) => {
    for (const [fps, sigma, tol] of [[30, 0, 0.05], [30, 0.05, 0.05], [30, 0.15, 0.10], [10, 0, 0.05], [10, 0.05, 0.05]]) {
      for (let s = 1; s <= 8; s++) {
        const p = courtPath(s, { fps });
        const r = M.loadWithError(addNoise(p.pts, sigma, 100 + s), { sigmaK: 0.01 });
        const e = relErr(r.distance.value, p.D);
        assert.ok(Math.abs(e) <= tol, `fps=${fps} σ=${sigma} 第 ${s} 條：${(e * 100).toFixed(1)} %`);
      }
    }
  }],
  ['距離：σ = 0.30 m 時，算出的 ± 超過數值的 30 %（介面會寫「估不準」），而且真值落在 ± 2 個標準差內', (M) => {
    for (let s = 1; s <= 8; s++) {
      const p = courtPath(s, { fps: 30 });
      const r = M.loadWithError(addNoise(p.pts, 0.30, 100 + s), { sigmaK: 0.01 });
      assert.ok(r.distance.err / r.distance.value > 0.3, `第 ${s} 條 ±${(r.distance.err / r.distance.value * 100).toFixed(0)} %`);
      assert.ok(Math.abs(r.distance.value - p.D) <= 2 * r.distance.err, `第 ${s} 條：真值 ${p.D.toFixed(1)}、估計 ${r.distance.value.toFixed(1)} ± ${r.distance.err.toFixed(1)}`);
      assert.ok(r.flags.includes('noisy'), '要標 noisy');
    }
  }],
  ['站著不動：σ = 0.05 m、60 秒累計 < 3 m；站著的晃動（振幅 8 cm、0.25–0.6 Hz）不算距離（< 3 m）', (M) => {
    for (const seed of [5, 6, 7]) {
      const r = M.loadWithError(stillPts(60, 30, 0.05, seed), { sigmaK: 0.01 });
      assert.ok(r.distance.value < 3, `靜止累計 ${r.distance.value.toFixed(2)} m`);
    }
    const sway = courtPath(3, { fps: 30, dwell: [70, 71], sway: 0.08 });
    assert.ok(M.loadWithError(sway.pts, { sigmaK: 0.01 }).distance.value < 3, '晃動');
  }],
  ['± 是算出來的：比例尺項 ≈ σk × 距離（σk = 2 %、5 %）；沒有雜訊時雜訊項是 0；雜訊項＝站著不動的人在同樣雜訊下被算出的距離', (M) => {
    const p = courtPath(2, { fps: 30 });
    for (const sk of [0.02, 0.05]) {
      const r = M.loadWithError(p.pts, { sigmaK: sk });
      close(r.distance.scale, sk * r.distance.value, 0.1 * sk * r.distance.value, `σk=${sk}`);
      assert.equal(r.distance.bias, 0, '沒有雜訊');
      close(r.distance.err, Math.hypot(r.distance.scale, r.distance.smooth), 1e-9, '只有比例尺項與平滑項');
    }
    const n = M.loadWithError(addNoise(p.pts, 0.15, 9), { sigmaK: 0 });
    const still = M.loadWithError(stillPts(60, 30, n.noise, 3), { sigmaK: 0 }).distance.value;
    assert.ok(n.distance.bias > 0.5 * still && n.distance.bias < 1.6 * still, `雜訊項 ${n.distance.bias.toFixed(1)}、靜止 ${still.toFixed(1)}`);
    close(n.distance.err, Math.hypot(n.distance.bias, n.distance.smooth), 1e-9, 'σk = 0 時只有雜訊項與平滑項');
    // 平滑項：沒有雜訊的軌跡，真值落在 ± 2 個標準差內（低通少算的部分有算進 ±）
    for (let k = 1; k <= 8; k++) { const q = courtPath(k, { fps: 10 }); const r = M.loadWithError(q.pts, { sigmaK: 0.005 }); assert.ok(Math.abs(r.distance.value - q.D) <= 2 * r.distance.err, `第 ${k} 條 ${r.distance.value.toFixed(1)} ± ${r.distance.err.toFixed(2)}，真值 ${q.D.toFixed(1)}`); }
    assert.ok(Number.isNaN(M.loadWithError(p.pts, {}).distance.err), '沒有比例尺誤差時 ± 是 NaN（介面寫缺什麼），不是 0');
  }],
  ['取樣很稀（每 0.24 秒一筆，0.4 秒的窗裡只有自己）：雜訊改用二次差分估計（σ = 0.15 m 時估計在 ±30 % 內），σ = 0.2 m 標 noisy，± 涵蓋多算的距離', (M) => {
    const still = stillPts(60, 1 / 0.24, 0.15, 11);
    const r = M.loadWithError(still, { sigmaK: 0 });
    assert.ok(Math.abs(r.noise - 0.15) / 0.15 <= 0.3, `雜訊估計 ${r.noise}`);
    assert.ok(r.distance.value <= 2 * r.distance.err + 1, `靜止 ${r.distance.value.toFixed(1)} ± ${r.distance.err.toFixed(1)}`);
    assert.ok(M.loadWithError(stillPts(60, 1 / 0.24, 0.2, 12), { sigmaK: 0 }).flags.includes('noisy'));
  }],
  ['速度區間：四段等速（0.5、2、3、5 m/s 各 10 秒）各區的時間 ±0.6 秒；每區的 ± 都是有限值', (M) => {
    const speeds = [0.5, 2, 3, 5], pts = []; let x = 0;
    for (let k = 0; k < 4; k++) for (let i = 0; i < 300; i++) { pts.push({ t: (k * 300 + i) / 30, x, y: 0 }); x += speeds[k] / 30; }
    const r = M.loadWithError(pts, { sigmaK: 0.02, opts: { zones: [1.0, 2.5, 4.0] } });
    r.zones.forEach((z, k) => { close(z.time.value, 10, 0.6, `區間 ${k}`); assert.ok(Number.isFinite(z.time.err) && Number.isFinite(z.distance.err)); });
  }],
  ['高速移動：8 條軌跡的次數和真值相差 ≤ 20 %（σ = 0.05 m、每秒 30 格、門檻 4 m/s）；± 是有限值', (M) => {
    let err = 0, n = 0;
    for (let s = 1; s <= 8; s++) {
      const p = courtPath(s, { fps: 30, vpk: [3.5, 7] });
      const r = M.loadWithError(addNoise(p.pts, 0.05, 40 + s), { sigmaK: 0.01, opts: { hsr: { speed: 4.0 } } });
      const tr = truthHsr(p, 4.0);
      err += Math.abs(r.hsr.value - tr); n += tr;
      assert.ok(Number.isFinite(r.hsr.err));
    }
    assert.ok(n > 10 && err / n <= 0.2, `高速移動 ${err}/${n}`);
  }],
  ['加總：比例尺項直接相加（同一台相機）、雜訊項平方和', (M) => {
    const a = { distance: { value: 100, scale: 3, bias: 4 } }, b = { distance: { value: 50, scale: 1, bias: 3 } };
    const s = M.sumDistance([a, b]);
    close(s.value, 150, 1e-12); close(s.err, Math.hypot(4, 5), 1e-12); assert.equal(s.n, 2);
    const s2 = M.sumDistance([{ distance: { ...a.distance, smooth: 1 } }, { distance: { ...b.distance, smooth: 2 } }]);
    close(s2.err, Math.hypot(4, 5, 3), 1e-12, '平滑項直接相加');
  }],
];

/** 已知相機（端線後方、高 4 m），讓 load.js 判斷近端與遠端。 */
export function fakeCam(o = {}) {
  return { C: [-16, 0, 4], sigmaC: o.sigmaC ?? 0.2, rmsPx: o.rmsPx ?? 1.0, groundSigma: () => ({ major: o.mpp ?? 0.01 }) };
}
/** 一條追蹤（tracker 的格式，只用到 meas、visible、team、id）。 */
export function fakeTrack(id, team, pts) { return { id, team, visible: true, name: '', meas: pts.map(p => ({ t: p.t, z: [p.x, p.y] })) }; }

/** load.js 的檢查（L＝模組）。 */
export const vbChecks = [
  ['近端與遠端：端線後方的相機，A 半場是近端、B 是遠端；側面機位兩邊都算「中間」', (L) => {
    assert.equal(L.farHalf(fakeCam()), 'B');
    assert.equal(L.farHalf({ C: [16, 0, 4] }), 'A');
    assert.equal(L.farHalf({ C: [0.5, 14, 4] }), null);
  }],
  ['遠端球員：距離照樣是估計，但標信心低、不列入全隊加總；遠端的高速移動隱藏', (L) => {
    const a = courtPath(1, { side: -1 }), b = courtPath(2, { side: -1 }), c = courtPath(3, { side: 1 });
    const res = { calib: fakeCam(), quality: { calibQuality: 'good' }, tracks: [fakeTrack(1, 'A', addNoise(a.pts, 0.05, 1)), fakeTrack(2, 'A', addNoise(b.pts, 0.05, 2)), fakeTrack(3, 'B', addNoise(c.pts, 0.05, 3))], rallies: [], events: [] };
    const out = L.volleyballLoad(res);
    const p3 = out.players.find(p => p.id === 3), p1 = out.players.find(p => p.id === 1);
    assert.equal(p3.side, 'far'); assert.equal(p3.low, true); assert.equal(p3.inTotal, false);
    assert.equal(p3.dist.level, 'estimate'); assert.equal(p3.hsr.level, 'hidden');
    assert.equal(p1.side, 'near'); assert.equal(p1.inTotal, true); assert.equal(p1.hsr.level, 'estimate');
    assert.equal(out.teams.B.n, 0, '遠端不加總'); assert.equal(out.teams.B.dist.show, false);
    close(out.teams.A.dist.value, p1.dist.value + out.players.find(p => p.id === 2).dist.value, 1e-9, 'A 隊加總');
  }],
  ['位置雜訊 σ = 0.15、0.30 m 的近端球員：標信心低、不列入加總（站著也會累積距離）；σ = 0.05 m 照常', (L) => {
    for (const [sigma, low] of [[0.05, false], [0.20, true], [0.30, true]]) {
      const a = courtPath(4, { side: -1 });
      const res = { calib: fakeCam(), quality: { calibQuality: 'good' }, tracks: [fakeTrack(1, 'A', addNoise(a.pts, sigma, 7))], rallies: [], events: [] };
      const p = L.volleyballLoad(res).players[0];
      assert.equal(p.low, low, `σ=${sigma}`); assert.equal(p.inTotal, !low, `σ=${sigma} 加總`);
    }
    const s = { calib: fakeCam(), quality: { calibQuality: 'poor' }, tracks: [fakeTrack(1, 'A', courtPath(4, { side: -1 }).pts)], rallies: [], events: [] };
    assert.equal(L.volleyballLoad(s).players[0].low, true, '校正誤差大也是信心低');
  }],
  ['比例尺誤差 σk：sigmaC ÷ 距離 與 rmsPx × 每像素公尺數 ÷ 18 m 的平方和；都沒有時 NaN（距離寫「填校正資料後顯示」）', (L) => {
    const cam = fakeCam({ sigmaC: 0.3, rmsPx: 2, mpp: 0.02 });
    const d = Math.hypot(-16 - (-4), 0 - 1, 4);
    close(L.scaleSigma(cam, [-4, 1]), Math.hypot(0.3 / d, 2 * 0.02 / 18), 1e-12);
    assert.ok(Number.isNaN(L.scaleSigma({ C: [-16, 0, 4] }, [-4, 1])));
    const res = { calib: { C: [-16, 0, 4] }, quality: {}, tracks: [fakeTrack(1, 'A', courtPath(1).pts)], rallies: [], events: [] };
    const p = L.volleyballLoad(res).players[0];
    assert.equal(p.dist.show, false); assert.match(p.dist.reason, /填校正資料後顯示/);
  }],
  ['工作／休息：手寫 4 個回合逐位核對；片段開始時已在進行、結束時還在進行的回合不當成 0 秒；全部確認＝量測、未確認＝估計（± 由邊界 ±0.5 秒傳遞）', (L) => {
    const R = (k, start, end, o = {}) => ({ index: k, start, end, eventKeys: [`k${k}`], ...o });
    const rallies = [R(0, 0, 3, { inProgress: true }), R(1, 10, 18), R(2, 30, 36), R(3, 50, 60, { endReason: 'clip_end' })];
    const all = L.volleyballWorkRest({ rallies }, ['k0', 'k1', 'k2', 'k3']);
    assert.equal(all.level, 'measure'); assert.equal(all.n, 2); assert.equal(all.untimed, 2);
    close(all.work.value, 8 + 6, 1e-12, '工作'); close(all.rest.value, 12, 1e-12, '休息'); close(all.ratio.value, 14 / 12, 1e-12, '比值');
    close(all.effectiveShare.value, 14 / 26, 1e-12, '有效比例'); close(all.density.value, 2 / (26 / 60), 1e-9, '密度');
    assert.equal(all.ratio.err, 0);
    const none = L.volleyballWorkRest({ rallies }, []);
    assert.equal(none.level, 'estimate'); assert.equal(none.ratio.level, 'estimate');
    // 工作 14 = (18−10)+(36−30)：4 個邊界各 ±0.5 → σ = 0.5·√4 = 1；休息 12 = 30−18：2 個邊界 → σ = 0.5·√2
    close(none.work.err, 1, 1e-6, '工作的 ±'); close(none.rest.err, 0.5 * Math.SQRT2, 1e-6, '休息的 ±');
    const half = L.volleyballWorkRest({ rallies }, ['k1']);
    close(half.work.err, 0.5 * Math.SQRT2, 1e-6, '只有第 3 回合沒確認');
  }],
  ['閘門：加減速、跳躍次數、自動接發評分是隱藏；輸出裡沒有加減速的數字', (L) => {
    assert.equal(L.GATES.accel, 'hidden'); assert.equal(L.GATES.jumpCount, 'hidden'); assert.equal(L.GATES.recvAutoGrade, 'hidden');
    const res = { calib: fakeCam(), quality: {}, tracks: [fakeTrack(1, 'A', courtPath(1).pts)], rallies: [], events: [] };
    const p = L.volleyballLoad(res).players[0];
    assert.ok(!('accel' in p) && !('accelCount' in p) && !('decel' in p));
  }],
  ['跳躍次數（隱藏，只有介面）：合成離地高度 5 次跳躍（0.3–0.6 秒）＋1 次太短（0.1 秒）→ 5', (L) => {
    const s = []; const jumps = [[2, 0.4], [5, 0.3], [8, 0.6], [12, 0.45], [15, 0.5], [18, 0.1]];
    for (let t = 0; t < 20; t += 1 / 30) { const j = jumps.find(([a, d]) => t >= a && t <= a + d); s.push({ t, h: j ? 0.4 : 0.01 }); }
    assert.equal(L.countJumps(s), 5);
    assert.equal(L.countJumps([]), null);
  }],
];
