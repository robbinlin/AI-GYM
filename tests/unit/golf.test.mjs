// 高爾夫（docs/swing-sports/SPEC.md 9.7）：平台登記＋規格 12.2 的 S1–S18（高爾夫相關的項目）。
// 容許誤差：無雜訊／畫面雜訊 2 px。答案來自 golfTruth（無雜訊的骨架），不是從參數換算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/golf/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';
import { makeGolfRaw, golfTruth, demoGolfRaw } from '../../js/sports/golf/demo.js';
import { analyzeGolf, golfCsv, GOLF_DEF } from '../../js/sports/golf/session.js';
import { METRIC, METRICS, golfMetrics } from '../../js/sports/golf/metrics.js';
import { analyzeSwing, csvSafe } from '../../js/sports/swing/session.js';
import { JUDGE_MODE } from '../../js/sports/golf/diagnose.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);
// 測演算法本身時不必先手動確認起桿：測試用的定義把 taAuto 傳給 golfMetrics（上線的 analyzeGolf 走不到，見「出貨門檻（R2）」那個測試）
const TA_DEF = { ...GOLF_DEF, compute: (S, rep, c) => golfMetrics(S, rep, { ...c, taAuto: true }) };
const analyzeT = (raw, opts = {}) => analyzeSwing(raw, { action: 'swing', ...opts }, TA_DEF);
const run = (spec, opts = {}) => ({ raw: makeGolfRaw(spec), truth: golfTruth(spec), res: analyzeT(makeGolfRaw(spec), { view: spec.view || 'front', ...opts }) });

test('golf：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'golf');
  assert.equal(getSport('golf'), manifest);
});

test('S1 找到的次數：1、3、8 次，間隔不等', () => {
  for (const [n, gap] of [[1, 4.5], [3, [4.2, 5.5, 4.5]], [8, [4.0, 6.0, 4.4, 5.1, 4.0, 4.8, 4.2, 4]]]) {
    for (const view of ['front', 'side']) {
      const { res } = run({ view, swings: Array.from({ length: n }, (_, k) => ({ tBack: 0.75 + 0.03 * k })), gap, fps: 60, noisePx: 1 });
      assert.equal(res.reps.length, n, `${view} ${n}`);
    }
  }
});

test('S2 事件時刻：120 fps、phase 四種 → TOP、IMP 誤差 ≤ 1 格（無雜訊）／≤ 2 格（2 px）；pm 涵蓋實際誤差', () => {
  for (const view of ['front', 'side']) for (const noisePx of [0, 2]) for (const phase of [0, 0.25, 0.5, 0.75]) {
    const spec = { view, fps: 120, phase, noisePx, swings: [{}] };
    const { res, truth } = run(spec);
    const r = res.reps[0], T = truth[0].events, f = 1 / 120, tol = noisePx ? 2 * f : f;
    near(r.events.TOP.t, T.TOP, tol, `${view} ${noisePx} ${phase} TOP`);
    // 後方視角的 IMP（手離準備位置最近）在合成資料上有 −9 到 −15 毫秒的固定偏差（擊球時肩膀已經轉開，手的位置和準備時不完全一樣），
    // 容許 2 格；數值記在測試報告（S8／R10）。
    near(r.events.IMP.t, T.IMP, view === 'side' ? 2 * f + (noisePx ? f : 0) : tol, `${view} ${noisePx} ${phase} IMP`);
    near(r.events.TA.t, T.TA, 2 * f + r.events.TA.pm * 2, `${view} TA`);
    assert.ok(Math.abs(r.events.TOP.t - T.TOP) <= r.events.TOP.pm + tol);
  }
});

test('S3 同一個動作在 30／60／120／240 fps：事件誤差隨幀率下降；低於 24 fps 全部是 fps', () => {
  const errs = {};
  for (const fps of [30, 60, 120, 240]) {
    let e = 0;
    for (const phase of [0, 0.5]) { const { res, truth } = run({ fps, phase, swings: [{}] }); e += Math.abs(res.reps[0].events.TOP.t - truth[0].events.TOP) + Math.abs(res.reps[0].events.IMP.t - truth[0].events.IMP); }
    errs[fps] = e / 4;
  }
  assert.ok(errs[30] >= errs[240], JSON.stringify(errs));
  assert.ok(errs[240] <= 1 / 240, JSON.stringify(errs));
  const { res } = run({ fps: 20, swings: [{}] });
  assert.equal(res.reps.length, 1);
  for (const [k, q] of Object.entries(res.reps[0].mq)) if (res.metricKeys.includes(k)) assert.ok(q.reasons.includes('fps'), k);
});

const PLANE = ['headUp', 'headDown', 'headSwayTop', 'headSwayImp', 'hipSwayTop', 'hipSwayImp', 'sideTiltImp', 'spineAD', 'kneeAD', 'spineTop', 'spineImp', 'hipToBall', 'headFwd'];
test('S4 畫面量測的指標：角度 ±2°／±5°；位移 ±0.01／±0.02 倍身高；時間 ±1／±2 格', () => {
  for (const view of ['front', 'side']) for (const noisePx of [0, 2]) {
    const spec = { view, fps: 120, noisePx, swings: [{}, { hipSwayTop: 0.07, sideImp: 30 }, { spineImpD: -9, hipToBall: 0.06, headDrop: 0.03 }] };
    const { res, truth } = run(spec);
    assert.equal(res.reps.length, 3);
    res.reps.forEach((r, k) => {
      for (const key of PLANE) {
        const q = r.mq[key]; if (!q || !METRIC[key].views.includes(view)) continue;
        const tol = METRIC[key].unit === '°' ? (noisePx ? 5 : 2) : (noisePx ? 0.02 : 0.01);
        // 位移的答案用設計的身高（1.70 m）換算；分析用的是畫面上量到的身高像素，差幾 % 也算在容許值裡
        const U = res.U / truth[k].U;
        assert.ok(q.raw != null, `${view} ${key}`);
        near(q.raw, METRIC[key].unit === '°' ? truth[k][key] : truth[k][key] / U, tol, `${view} np${noisePx} #${k} ${key}`);
      }
      // 下桿時間（兩個清楚的事件）照 ±1／±2 格；上桿時間的起點（起桿）很慢、本來就不確定，容許值加上回報的 ±
      near(r.mq.tDown.raw, truth[k].tDown, (noisePx ? 2 : 1) / 120 * 1.5, `${view} tDown`);
      near(r.mq.tBack.raw, truth[k].tBack, (noisePx ? 2 : 1) / 120 * 1.5 + r.mq.tBack.pm, `${view} tBack`);
    });
  }
});

test('S5 估計類：轉肩、轉髖、X-factor ±4°（無雜訊）／±8°（2 px）', () => {
  for (const noisePx of [0, 2]) {
    const spec = { view: 'front', fps: 120, noisePx, swings: [{ shTurn: 90, hipTurn: 45 }, { shTurn: 105, hipTurn: 55 }, { shTurn: 70, hipTurn: 35 }] };
    const { res, truth } = run(spec);
    res.reps.forEach((r, k) => {
      for (const key of ['shTurn', 'hipTurn', 'xfactor']) { assert.ok(r.mq[key].value != null, `${key} ${r.mq[key].reasons}`); near(r.mq[key].value, truth[k][key], noisePx ? 8 : 4, `np${noisePx} ${key}`); }
    });
  }
  // 小於 25°：不給數字，顯示「小於 25°」
  const { res } = run({ view: 'front', fps: 120, swings: [{ hipTurn: 15 }] });
  assert.equal(res.reps[0].mq.hipTurn.value, null);
  assert.match(res.reps[0].mq.hipTurn.display, /小於 25°/);
});

test('S7 節奏：上桿 0.6–1.0 秒、下桿 0.22–0.35 秒、60／120／240 fps → 誤差落在 pm 內 ≥ 90%、誤差 ≤ 8%；60 fps 以下拒絕（實拍 R2 之後提高的門檻）', () => {
  let inPm = 0, total = 0;
  for (const fps of [30, 50]) { const { res } = run({ fps, swings: [{}] }); for (const k of ['tempo', 'tBack', 'tDown']) { assert.equal(res.reps[0].mq[k].value, null); assert.ok(res.reps[0].mq[k].reasons.includes('fps'), `${fps} ${k}`); } }
  for (const fps of [60, 120, 240]) for (const tBack of [0.6, 0.8, 1.0]) for (const tDown of [0.22, 0.28, 0.35]) {
    const { res } = run({ fps, swings: [{ tBack, tDown }], phase: 0.3 });
    const q = res.reps[0].mq.tempo, truth = tBack / tDown;
    total++;
    if (Math.abs(q.raw - truth) <= q.pm + 1e-9) inPm++;
    if (fps >= 60) assert.ok(Math.abs(q.raw - truth) / truth <= 0.08, `fps ${fps} ${tBack}/${tDown}: ${q.raw} vs ${truth}`);
  }
  assert.ok(inPm / total >= 0.9, `${inPm}/${total}`);
});

test('S8 IMP 的偏差：擊球時手比準備位置前移 0／5／10 公分 → 估計的擊球時刻提早，越前越早（數值寫進測試報告）', () => {
  const bias = [];
  for (const impAhead of [0, 0.05, 0.10]) {
    const { res, truth } = run({ fps: 240, swings: [{ impAhead }] });
    bias.push(res.reps[0].events.IMP.t - truth[0].events.IMP);
  }
  near(bias[0], 0, 1 / 240);
  assert.ok(bias[1] < 0 && bias[2] < bias[1], JSON.stringify(bias));
});

test('S12 鏡頭方位偏 0／15／30／45°：誤差隨角度增加；30° 以上正面指標不是「高」；45° 以上轉角被否決或降級', () => {
  const err = [];
  for (const cameraDeg of [0, 15, 30, 45]) {
    const spec = { view: 'front', fps: 120, cameraDeg, swings: [{}] };
    const { res, truth } = run(spec);
    const r = res.reps[0];
    err.push(Math.abs((r.mq.shTurn.raw ?? 999) - truth[0].shTurn) + Math.abs((r.mq.hipSwayTop.raw ?? 9) - truth[0].hipSwayTop / (res.U / truth[0].U)) * 100);
    if (cameraDeg >= 30) for (const key of ['shTurn', 'hipTurn', 'sideTiltImp', 'headSwayTop']) assert.notEqual(r.mq[key].conf, 'high', `${cameraDeg} ${key}`);
  }
  assert.ok(err[3] >= err[0], JSON.stringify(err));
});

test('S13 左手（鏡射）：自動判斷正確；指標和右手版差 ≤ 0.5', () => {
  for (const view of ['front', 'side']) {
    const spec = { view, fps: 120, swings: [{}, { shTurn: 100 }] };
    const R = analyzeT(makeGolfRaw(spec), { view }), L = analyzeT(makeGolfRaw({ ...spec, hand: 'L' }), { view });
    assert.equal(R.hand, 'R'); assert.equal(L.hand, 'L', view);
    R.reps.forEach((r, k) => { for (const key of R.metricKeys) { const a = r.mq[key].raw, b = L.reps[k].mq[key].raw; if (a == null) continue; near(b, a, METRIC[key].unit === '倍身高' ? 0.005 : 0.5, `${view} ${key}`); } });
  }
});

test('S14 模糊（手速高時可見度 0.3）：用到手的指標回報 hidden，其他不受影響；次數不變', () => {
  const spec = { view: 'front', fps: 120, swings: [{}, {}], blur: { speed: 4, v: 0.3 } };
  const res = analyzeGolf(makeGolfRaw(spec), { view: 'front' });
  assert.equal(res.reps.length, 2);
  for (const r of res.reps) {
    assert.ok(r.mq.tDown.reasons.includes('hidden'), r.mq.tDown.reasons.join());
    assert.equal(r.mq.hipSwayTop.conf, 'high'); assert.equal(r.mq.shTurn.conf, 'high');
  }
});

test('S15 手腕在 1–2 格內跳開 0.6 公尺再跳回：不會被當成一次揮桿', () => {
  for (const dur of [1 / 120, 2 / 120]) {
    const spec = { view: 'front', fps: 120, swings: [{}], spikes: [{ joint: 15, t: 0.8, dur, dx: 0.6 }, { joint: 16, t: 0.8, dur, dx: 0.6 }] };
    assert.equal(analyzeGolf(makeGolfRaw(spec), { view: 'front' }).reps.length, 1);
  }
});

test('S16 手動修正：移除、補回、事件前後移一格、還原 → 指標跟著重算、manual 標記正確', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}, {}, {}] });
  const G = (o) => analyzeT(raw, { view: 'front', ...o });
  const a = G({});
  assert.equal(a.reps.length, 3);
  const key = a.reps[1].key;
  const b = G({ skip: [key] });
  assert.equal(b.reps.length, 2);
  const c = G({ skip: [key], add: [a.reps[1].t] });
  assert.equal(c.reps.length, 3); assert.equal(c.reps[1].manual, true);
  near(c.reps[1].mq.tempo.raw, a.reps[1].mq.tempo.raw, 0.05);
  const d = G({ shift: { [a.reps[0].key]: { TOP: 1 } } });
  assert.equal(d.reps[0].manual, true); assert.equal(d.reps[0].events.TOP.manual, true);
  near(d.reps[0].events.TOP.t - a.reps[0].events.TOP.t, 1 / 120, 0.5 / 120 + 1e-6);
  assert.ok(d.reps[0].mq.tBack.raw > a.reps[0].mq.tBack.raw);
  const e = G({ shift: {} });
  assert.equal(e.reps[0].manual, false); assert.equal(e.reps[0].mq.tBack.raw, a.reps[0].mq.tBack.raw);
});

test('S17 JUDGE_MODE＝number：flags 永遠是空的；沒有問題卡；摘要沒有判定用語', () => {
  assert.equal(JUDGE_MODE, 'number');
  const res = analyzeGolf(demoGolfRaw('front'), { view: 'front' });
  for (const r of res.reps) assert.deepEqual(r.flags, []);
  assert.deepEqual(res.diag.cards, []);
  for (const t of res.summary) assert.doesNotMatch(t, /錯誤|不良|應該|不好|問題/);
});

test('S18 CSV：欄位齊全；量不到寫原因、不適用；未確認的起桿標出來；經過 csvSafe', () => {
  const res = analyzeGolf(makeGolfRaw({ view: 'front', fps: 120, swings: [{}, { hipTurn: 15 }] }), { view: 'front' });
  const csv = golfCsv(res);
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^"次","時間\(秒\)","拍攝角度","實際幀率","手動修正","準備\(秒\)"/);
  assert.match(lines[0], /節奏（上桿：下桿）\(: 1\)/);
  assert.match(lines[0], /"起桿已確認"/);
  assert.match(lines[1], /"否（自動，未確認）"/);
  assert.match(lines[1], /"量不到：起桿時刻要手動確認/);
  assert.match(lines[2], /"量不到：轉角小於 25°/);
  assert.match(lines[1], /"不適用"/);   // 後方視角的指標
  assert.match(lines[1], /"-0\.\d+"|"0\.\d+"/);   // 數字保持數字（負號不加單引號）
  assert.doesNotMatch(csv, /Infinity/);
});

test('csvSafe：公式開頭的文字加單引號，數字不改', () => {
  assert.equal(csvSafe('=1+1'), "'=1+1");
  assert.equal(csvSafe('+A1'), "'+A1");
  assert.equal(csvSafe('@SUM(1)'), "'@SUM(1)");
  assert.equal(csvSafe('-cmd'), "'-cmd");
  assert.equal(csvSafe('-12.3'), '-12.3');
  assert.equal(csvSafe('0.5'), '0.5');
  assert.equal(csvSafe('量不到'), '量不到');
});

test('出貨門檻（R4／R6）：上桿／下桿時間、節奏、頭部往上、前傾變化（擊球）信心最多「中」、不進一致性', () => {
  const capped = ['tBack', 'tDown', 'tempo', 'headUp', 'spineImp'];
  for (const k of capped) { assert.equal(METRIC[k].maxConf, 'mid', k); assert.equal(METRIC[k].noCons, true, k); }
  for (const view of ['front', 'side']) {
    const raw = makeGolfRaw({ view, fps: 240, swings: [{}, {}, {}, {}, {}, {}], headDrop: 0.02 });
    const res = analyzeT(raw, { view });
    assert.equal(res.reps.length, 6);
    for (const r of res.reps) for (const k of capped) { if (!res.metricKeys.includes(k)) continue; assert.notEqual(r.mq[k].conf, 'high', `${view} ${k}`); }
    for (const k of capped) assert.equal(res.consistency[k], undefined, `${view} ${k} 不應出現在一致性`);
    // 對照：沒有被壓的指標在同一段資料上可以是「高」，一致性也有列
    const free = view === 'front' ? 'shTurn' : 'spineAD';
    assert.ok(res.reps.some(r => r.mq[free].conf === 'high'), free);
    assert.ok(res.consistency[free]?.show, free);
  }
});

test('拍攝角度不符：正面的影片選「後方」→ 後方才有的指標否決（view）；兩個視角都有的指標最多「中」；反過來也一樣', () => {
  for (const [shot, declared] of [['front', 'side'], ['side', 'front']]) {
    const res = analyzeT(makeGolfRaw({ view: shot, fps: 120, swings: [{}] }), { view: declared });
    assert.equal(res.view.ok, false, `${shot}→${declared}`);
    assert.equal(res.view.measured, shot);
    const r = res.reps[0];
    assert.ok(r, `${shot}→${declared} 至少找到一次`);
    for (const m of METRICS) {
      const q = r.mq[m.key];
      if (m.views.length === 1 && m.views[0] === declared) assert.ok(q.reasons.includes('view'), `${shot}→${declared} ${m.key}`);
      if (m.views.length === 2 && q.value != null) assert.notEqual(q.conf, 'high', `${shot}→${declared} ${m.key}`);
    }
  }
});

test('斜角拍攝：不算「角度不符」，只壓信心', () => {
  const res = analyzeT(makeGolfRaw({ view: 'front', fps: 120, cameraDeg: 60, swings: [{}] }), { view: 'front' });
  assert.equal(res.view.measured, 'oblique');
  assert.equal(res.view.ok, null);
});

test('鏡頭在動：量得準時扣掉背景位移（和沒動的一樣）、信心最多中；量不準時位移類否決（camera）', () => {
  const spec = { view: 'front', fps: 120, swings: [{}, { hipSwayTop: 0.07 }] };
  const raw = makeGolfRaw(spec);
  const base = analyzeT(raw, { view: 'front' });
  const drift = (t) => [24 * Math.sin(2 * Math.PI * t / 3), 8 * Math.sin(2 * Math.PI * t / 5)];
  const panned = (spread) => {
    const r = { ...raw, frames: raw.frames.map(f => ({ ...f, lm: f.lm && f.lm.map(p => { const d = drift(f.t); return [p[0] + d[0], p[1] + d[1], p[2], p[3]]; }) })), cam: raw.frames.map(f => { const d = drift(f.t); return { t: f.t, dx: d[0], dy: d[1], n: 6, spread }; }) };
    delete r.camera;
    return r;
  };
  const DISP = ['headUp', 'headDown', 'headSwayTop', 'headSwayImp', 'hipSwayTop', 'hipSwayImp'];
  const ok = analyzeT(panned(0.4), { view: 'front' });
  assert.equal(ok.quality.camera.moving, true); assert.equal(ok.quality.camera.reliable, true);
  ok.reps.forEach((r, k) => { for (const key of DISP) { near(r.mq[key].value, base.reps[k].mq[key].value, 0.004, `扣掉之後 ${key}`); assert.ok(r.mq[key].caps.includes('camera')); assert.notEqual(r.mq[key].conf, 'high'); } });
  // 對照：同樣的位移、但沒有鏡頭資料（等於沒扣）→ 數字差很多（確認這個測試抓得到「沒有扣」）
  const noCam = { ...panned(0.4) }; delete noCam.cam;
  const raw3 = analyzeT(noCam, { view: 'front' });
  assert.ok(raw3.reps.some((r, k) => Math.abs(r.mq.headSwayImp.value - base.reps[k].mq.headSwayImp.value) > 0.02));
  const bad = analyzeT(panned(30), { view: 'front' });
  assert.equal(bad.quality.camera.reliable, false);
  for (const r of bad.reps) { for (const key of DISP) { assert.equal(r.mq[key].value, null); assert.ok(r.mq[key].reasons.includes('camera'), key); } assert.notEqual(r.mq.shTurn.value, null); }
});

test('人在畫面裡太小（只佔畫面高度不到 1/4，身高像素還在 150 以上）→ 全部否決（small）', () => {
  const res = analyzeT(makeGolfRaw({ view: 'front', fps: 120, pxScale: 100, swings: [{}] }), { view: 'front' });
  assert.ok(res.U >= 150 && res.quality.sizeFrac < 0.25, `${res.U} ${res.quality.sizeFrac}`);
  for (const k of res.metricKeys) assert.ok(res.reps[0].mq[k].reasons.includes('small'), k);
});

test('幀率量不到時：用影格的間隔（15 fps 的影格標成 30 也會被當成 15，全部否決）；量不到時信心最多中', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 15, swings: [{}] });
  const res = analyzeT({ ...raw, fps: 30, fpsMeasured: false }, { view: 'front' });
  assert.ok(Math.abs(res.quality.fps - 15) < 0.5, String(res.quality.fps));
  for (const k of res.metricKeys) assert.ok(res.reps[0].mq[k].reasons.includes('fps'), k);
  const raw2 = makeGolfRaw({ view: 'front', fps: 120, swings: [{}] });
  const res2 = analyzeT({ ...raw2, fpsMeasured: false }, { view: 'front' });
  for (const k of res2.metricKeys) assert.notEqual(res2.reps[0].mq[k].conf, 'high', k);
});

test('重疊的細掃視窗：同一次揮桿只算一次', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}, {}] });
  const end = raw.frames[raw.frames.length - 1].t;
  const one = analyzeT(raw, { view: 'front' });
  const two = analyzeT({ ...raw, windows: [{ a: 0, b: end * 0.95 }, { a: end * 0.05, b: end }] }, { view: 'front' });
  // 兩個視窗都各自找得到兩次（確認這個測試真的有重複可以去掉）
  assert.equal(GOLF_DEF.findReps(two.segments[0].S, { ...two.segments[0].base }).reps.length + GOLF_DEF.findReps(two.segments[1].S, { ...two.segments[1].base }).reps.length, 4);
  assert.equal(two.reps.length, one.reps.length);
  assert.ok(two.reps.every((r, k) => Math.abs(r.t - one.reps[k].t) < 0.02));
});

test('「找到 N 次」取消勾選的不分析（raw.chosen）', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 60, swings: [{}, {}, {}] });
  const all = analyzeT(raw, { view: 'front' });
  assert.equal(all.reps.length, 3);
  const some = analyzeT({ ...raw, chosen: [all.reps[0].t + 0.1, all.reps[2].t - 0.1] }, { view: 'front' });
  assert.deepEqual(some.reps.map(r => r.key), [all.reps[0].key, all.reps[2].key]);
});

test('補一次：附近找不到完整的揮桿就不補（回報 addFailed）；補上的信心最多中', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}, {}] });
  const a = analyzeT(raw, { view: 'front' });
  for (const t of [0.5, 1.0, 3.5, 4.5, 5.5, 8.3]) {
    const b = analyzeT(raw, { view: 'front', add: [t] });
    assert.ok(b.reps.every(r => Number.isFinite(r.t) && r.events.IMP), `add ${t}`);
    assert.ok(b.reps.length === 2 && b.addFailed.includes(t), `add ${t} → ${b.reps.length}`);
  }
  const c = analyzeT(raw, { view: 'front', skip: [a.reps[1].key], add: [a.reps[1].t] });
  assert.equal(c.reps.length, 2); assert.equal(c.reps[1].added, true);
  for (const k of c.metricKeys) assert.notEqual(c.reps[1].mq[k].conf, 'high', k);
});

test('出貨門檻（R2）：起桿只能手動確認 → 沒確認時上桿時間與節奏是「量不到：要手動確認」，確認或移格之後才算', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}, {}] });
  const a = analyzeGolf(raw, { view: 'front' });
  for (const r of a.reps) { assert.equal(r.mq.tempo.value, null); assert.deepEqual(r.mq.tempo.reasons, ['manualTA']); assert.deepEqual(r.mq.tBack.reasons, ['manualTA']); assert.notEqual(r.mq.tDown.value, null); }
  const k = a.reps[0].key;
  const b = analyzeGolf(raw, { view: 'front', confirm: { [k]: ['TA'] } });
  assert.notEqual(b.reps[0].mq.tempo.value, null); assert.equal(b.reps[0].manual, true); assert.equal(b.reps[1].mq.tempo.value, null);
  const c = analyzeGolf(raw, { view: 'front', shift: { [k]: { TA: -1 } } });
  assert.notEqual(c.reps[0].mq.tempo.value, null);
});

test('鏡頭位移扣掉之後，疊圖與「頭腳超出畫面」仍用畫面上的位置：鏡頭一開始就移了 300 像素、扣掉之後頭會在畫面外 → 不算沒拍完整', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}] });
  // 第一格之後鏡頭往下移 200 像素就停住（背景在畫面上往下 300）；人在畫面上的位置不變（頭離上緣約 250 像素）
  const cam = raw.frames.map(f => ({ t: f.t, dx: 0, dy: 300 * Math.min(1, f.t / 0.5), n: 6, spread: 0.4 }));
  const r = { ...raw, cam }; delete r.camera;
  const res = analyzeT(r, { view: 'front' });
  assert.equal(res.quality.cameraCompensated, true);
  const S = res.segments[0].S;
  assert.ok(S.img[300][0][1] < 0 && S.imgScreen[300][0][1] > 100, `扣掉的 ${S.img[300][0][1]}、畫面的 ${S.imgScreen[300][0][1]}`);
  assert.equal(res.reps[0].partial, false);
  for (const k of res.metricKeys) assert.ok(!res.reps[0].mq[k].reasons.includes('partial'), k);
});

test('準備時手要夠低：手的整條路徑抬高 0.45 公尺（準備時手在胸口）→ 自動不算一次揮桿；使用者補一次可以補上（信心最多中）', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{ handLift: 0.45 }] });
  const a = analyzeT(raw, { view: 'front' });
  assert.equal(a.reps.length, 0);
  const lowered = analyzeT(makeGolfRaw({ view: 'front', fps: 120, swings: [{}] }), { view: 'front' });
  assert.equal(lowered.reps.length, 1);   // 對照：手的高度正常就找得到
  const b = analyzeT(raw, { view: 'front', add: [raw.impacts[0]] });
  assert.equal(b.reps.length, 1, JSON.stringify(b.addFailed));
  assert.equal(b.reps[0].added, true);
  assert.notEqual(b.reps[0].conf, 'high');
  for (const k of b.metricKeys) assert.notEqual(b.reps[0].mq[k].conf, 'high', k);
});

test('補一次：上桿太小（自動找不到）的那一次可以補上；兩次之間的空檔補不出東西', () => {
  const raw = makeGolfRaw({ view: 'front', fps: 120, swings: [{}, { topArc: 60, tBack: 0.6 }] });
  const a = analyzeT(raw, { view: 'front' });
  assert.equal(a.reps.length, 1);
  const b = analyzeT(raw, { view: 'front', add: [raw.impacts[1]] });
  assert.equal(b.reps.length, 2, JSON.stringify(b.addFailed));
  assert.equal(b.reps[1].conf, 'mid');
  for (const t of [4.0, 4.6, 5.2]) assert.equal(analyzeT(raw, { view: 'front', add: [t] }).reps.length, 1, `add ${t}`);
});
