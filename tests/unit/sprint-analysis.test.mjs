// 短跑起跑：合成跑者的已知答案測試（docs/sprint/SPEC.md 8.1；聲音〔選做〕沒有做）。所有數字都是合成資料，不是真實影片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSprint, demoSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { buildGround } from '../../js/sports/sprint/ground.js';
import { analyzeSprint, sprintCsv, CSV_FIELDS, summaryText, historyRecord, RELEASE } from '../../js/sports/sprint/session.js';
import { summarizeCamera } from '../../js/core/camera.js';

const run = (o = {}, a = {}) => { const d = synthSprint(o); return { d, r: analyzeSprint(d.frames, { mode: o.mode ?? 'start', markers: a.noMarkers ? null : (a.markers ?? d.markers), width: d.width, heightM: STATURE_M, tier: 'full', ...a, cam: a.cam ? summarizeCamera(d.cam) : null }) }; };
/** 地面上 X 公尺處（貼地）在畫面上的 x。 */
const xOf = (o, X) => synthSprint({ ...o, markers: [X], noiseFrac: 0, steps: 2 }).markers[0].x;

test('sprint 地面：2 個標記、鏡頭對正 → toMeters 誤差 ≤ 1 cm', () => {
  const o = { markers: [0, 5] };
  const G = buildGround(synthSprint({ ...o, noiseFrac: 0, steps: 2 }).markers, 1280);
  assert.equal(G.kind, 'scale2');
  for (let X = -0.5; X <= 6; X += 0.5) assert.ok(Math.abs(G.toMeters(xOf(o, X)) - X) <= 0.01, `${X}`);
  assert.ok(G.warnings.some(w => w.id === 'two'), '兩個標記：寫明無法檢查');
});
test('sprint 地面：3 個標記、鏡頭偏轉 10° → 投影變換誤差 ≤ 2 cm；只用 2 個標記誤差 > 5 cm', () => {
  const o = { markers: [0, 2.5, 5], yawDeg: 10 };
  const mk = synthSprint({ ...o, noiseFrac: 0, steps: 2 }).markers;
  const G3 = buildGround(mk, 1280), G2 = buildGround([mk[0], mk[2]], 1280);
  assert.equal(G3.kind, 'proj3'); assert.ok(G3.ok);
  let e3 = 0, e2 = 0;
  for (let X = 0; X <= 5; X += 0.25) { const x = xOf(o, X); e3 = Math.max(e3, Math.abs(G3.toMeters(x) - X)); e2 = Math.max(e2, Math.abs(G2.toMeters(x) - X)); }
  assert.ok(e3 <= 0.02, `3 點 ${e3}`); assert.ok(e2 > 0.05, `2 點 ${e2}`);
  assert.ok(G3.warnings.some(w => w.id === 'proj'));
  assert.ok(G2.warnings.some(w => w.id === 'two'));
});
test('sprint 地面：標記距離填錯（5 m 填成 4 m，3 點）→ 對不起來、不給步長', () => {
  const d = synthSprint({ markers: [0, 2.5, 5] });
  const bad = d.markers.map((p, i) => ({ ...p, m: i === 2 ? 4 : p.m }));
  const G = buildGround(bad, 1280);
  assert.equal(G.ok, false); assert.ok(G.residualCm > 5, `${G.residualCm}`);
  const r = analyzeSprint(d.frames, { markers: bad, width: 1280, tier: 'full' });
  assert.ok(r.ok && r.steps.every(s => s.lengthM == null) && r.splits.length === 0);
  assert.ok(r.quality.problems.some(p => p.id === 'ground_residual'));
});
test('sprint 地面：標記太近、地面線傾斜 → 警告、步長信心降低', () => {
  const G = buildGround([{ x: 600, y: 480, m: 0 }, { x: 800, y: 480, m: 2 }], 1280);
  assert.ok(G.warnings.some(w => w.id === 'close') && G.lengthConf === 'low');
  const T = buildGround([{ x: 300, y: 450, m: 0 }, { x: 1000, y: 540, m: 5 }], 1280);
  assert.ok(T.warnings.some(w => w.id === 'tilt') && T.lengthConf === 'medium');
});

const timingCheck = (fps, tolT, tolC) => {
  const { d, r } = run({ fps });
  assert.ok(r.ok, JSON.stringify(r.refused));
  assert.equal(r.contacts.length, d.truth.contacts.length, '觸地次數');
  r.contacts.forEach((c, i) => {
    const t = d.truth.contacts[i];
    assert.ok(Math.abs(c.tTouch - t.tTouch) <= tolT, `${fps} fps 第 ${i + 1} 次著地誤差 ${(c.tTouch - t.tTouch).toFixed(4)}`);
    assert.ok(Math.abs(c.tOff - t.tOff) <= tolT, `${fps} fps 第 ${i + 1} 次離地誤差 ${(c.tOff - t.tOff).toFixed(4)}`);
    if (i < r.steps.length) assert.ok(Math.abs(r.steps[i].contactRaw - (t.tOff - t.tTouch)) <= tolC, `觸地時間誤差 ${(r.steps[i].contactRaw - (t.tOff - t.tTouch)).toFixed(4)}`);
  });
  return { d, r };
};
test('sprint 觸地：240 fps、6 步、觸地 0.20 → 0.12 秒 → 次數正確、時刻 ≤ 0.006 秒、觸地時間 ≤ 0.010 秒、信心高', () => {
  const { r } = timingCheck(240, 0.006, 0.010);
  assert.ok(r.steps.every(s => s.conf.contact === 'high' && Number.isFinite(s.contactSec) && Number.isFinite(s.flightSec)));
});
test('sprint 觸地：120 fps → 時刻誤差 ≤ 0.012 秒、信心中', () => {
  const { r } = timingCheck(120, 0.012, 0.012);
  assert.ok(r.steps.every(s => s.conf.contact === 'medium'));
});
test('sprint 觸地：60 fps 不給單步觸地時間、給單步步頻；30 fps 只給平均步頻（誤差 ≤ 3%）與步長', () => {
  const a = run({ fps: 60 }).r;
  assert.ok(a.steps.every(s => s.contactSec == null && s.flightSec == null && Number.isFinite(s.freq)));
  const { d, r } = run({ fps: 30 });
  const T = d.truth.contacts, fTrue = (T.length - 1) / (T[T.length - 1].tTouch - T[0].tTouch);
  assert.ok(r.steps.every(s => s.contactSec == null && s.freq == null && s.stepSec == null && Number.isFinite(s.lengthM)));
  assert.ok(Math.abs(r.summary.freqMean - fTrue) / fTrue <= 0.03, `${r.summary.freqMean} vs ${fTrue}`);
  assert.ok(r.quality.problems.some(p => p.id === 'fps_step'));
});
test('sprint 步長：每步誤差 ≤ 3 cm（跑者在標記線上，30／120／240 fps）', () => {
  for (const fps of [30, 120, 240]) {
    const { d, r } = run({ fps });
    r.steps.forEach((s, i) => { const a = d.truth.contacts[i], b = d.truth.contacts[i + 1]; assert.ok(Math.abs(s.lengthM - Math.abs(b.xM - a.xM)) <= 0.03, `${fps} fps 第 ${i + 1} 步 ${s.lengthM} vs ${Math.abs(b.xM - a.xM)}`); });
  }
});
test('sprint 步長：跑者偏離標記線 0.5 m（往鏡頭）、鏡頭 8 m → 步長偏大約 0.5 ÷ 7.5 ≈ 6.7%（這是規格寫明的限制，不修正）', () => {
  const { d, r } = run({ runnerZ: 0.5, camDist: 8 });
  const errs = r.steps.map((s, i) => s.lengthM / Math.abs(d.truth.contacts[i + 1].xM - d.truth.contacts[i].xM) - 1);
  const m = errs.reduce((a, b) => a + b, 0) / errs.length;
  assert.ok(m > 0.045 && m < 0.085, `平均偏差 ${(m * 100).toFixed(1)}%`);
  assert.equal(r.contacts.length, d.truth.contacts.length, '觸地仍正確（地面線會平移到腳踩的高度）');
});
test('sprint：左右腳標籤 30% 的影格對調 → 觸地次數與時刻仍然正確', () => {
  const { d, r } = run({ swapFrac: 0.3, seed: 5 });
  assert.equal(r.contacts.length, d.truth.contacts.length);
  r.contacts.forEach((c, i) => assert.ok(Math.abs(c.tTouch - d.truth.contacts[i].tTouch) <= 0.008));
  assert.ok(!r.contacts.some(c => c.notes.includes('swap_or_miss')));
});
test('sprint：漏一步（把一次觸地的腳抬高）→ swap_or_miss、相鄰兩步信心低', () => {
  const { r } = run({ liftContact: 3 });
  const flagged = r.steps.filter(s => s.notes.includes('swap_or_miss'));
  assert.ok(flagged.length >= 1 && flagged.every(s => s.conf.time === 'low' && s.conf.length === 'low'));
  assert.ok(r.quality.problems.some(p => p.id === 'swap'));
});
test('sprint 起跑：靜止 1 秒 → 第一個動作、後腳離地、前腳離地 ≤ 0.012 秒；起跑離地時間 ≤ 0.015 秒；第一步步長 ≤ 3 cm（240 fps，6 個種子）', () => {
  const errs = [];
  for (const seed of [3, 4, 9, 12, 13, 14]) {
    const { d, r } = run({ seed });
    const s = r.start, T = d.truth.start;
    assert.ok(s, `種子 ${seed} 沒有起跑事件`);
    const e = [s.tFirstMove - T.tFirstMove, s.tRearOff - T.tRearOff, s.tFrontOff - T.tFrontOff];
    errs.push(...e.map(Math.abs));
    assert.ok(e.every(x => Math.abs(x) <= 0.012), `種子 ${seed}：${e.map(x => x.toFixed(4))}`);
    assert.ok(Math.abs(s.clearanceSec - T.clearanceSec) <= 0.015, `種子 ${seed} 起跑離地時間 ${s.clearanceSec}`);
    assert.ok(Math.abs(s.firstStepM - T.firstStepM) <= 0.03, `種子 ${seed} 第一步 ${s.firstStepM} vs ${T.firstStepM}`);
  }
  errs.sort((a, b) => a - b);
  assert.ok(errs[Math.floor(errs.length / 2)] <= 0.006, `中位數 ${errs[Math.floor(errs.length / 2)]}`);
});
test('sprint 起跑：沒有靜止段 → 起跑事件不給，逐步指標照給', () => {
  const { r } = run({ staticSec: 0.05 });
  assert.ok(r.ok && r.start === null && r.steps.length >= 4);
  assert.ok(r.quality.problems.some(p => p.id === 'no_static'));
});
test('sprint 分段：通過 5 m 標記的時間誤差 ≤ 0.02 秒（120 fps）', () => {
  const { d, r } = run({ fps: 120, markers: [0, 2.5, 5] });
  const s5 = r.splits.find(s => s.m === 5), t5 = d.truth.splits.find(s => s.m === 5);
  assert.ok(Math.abs(s5.t - t5.t) <= 0.02, `${s5.t} vs ${t5.t}`);
});
test('sprint：鏡頭在第 3 步時平移 20 像素 → 不給步長與速度、時間信心低', () => {
  const { d, r } = run({ panAt: 1.95, panPx: 20 }, { cam: true });
  void d;
  assert.ok(r.ok && r.quality.cameraMoving);
  assert.ok(r.steps.every(s => s.lengthM == null && s.speed == null && s.conf.time === 'low'));
  assert.equal(r.splits.length, 0);
  assert.ok(r.quality.problems.some(p => p.id === 'camera'));
});
test('sprint：人太小、沒有標記、觸地少於 3 次、朝鏡頭跑', () => {
  const small = run({ camDist: 14 }).r;
  assert.ok(small.ok && small.quality.problems.some(p => p.id === 'small') && small.quality.timeConf === 'medium');
  assert.equal(run({ camDist: 20 }).r.refused.id, 'too_small');
  const nm = run({}, { noMarkers: true }).r;
  assert.ok(nm.ok && nm.steps.every(s => s.lengthM == null) && nm.splits.length === 0 && Number.isFinite(nm.summary.freqMean));
  const few = run({ steps: 2 }).r;
  assert.equal(few.refused.id, 'few_contacts'); assert.match(few.refused.text, /只找到 2 次著地/);
  assert.equal(run({ towardCam: true }).r.refused.id, 'not_side');
});
test('sprint：有效幀率 < 24 → 拒絕；找到人的影格 < 70% → 拒絕', () => {
  assert.equal(run({ fps: 20 }).r.refused.id, 'low_fps');
  assert.equal(run({ dropFrac: 0.4 }).r.refused.id, 'no_person');
});
test('sprint：幀率與倍率的組合（30×1、60×1、120×1、30×4、30×8）→ 步頻與觸地時間一致（差 ≤ 一格）', () => {
  const ref = run({ fps: 240 }).r;
  for (const [fpsFile, slow] of [[30, 1], [60, 1], [120, 1], [30, 4], [30, 8]]) {
    const fpsEff = fpsFile * slow;
    const d = synthSprint({ fps: fpsEff, slow });
    // 影格時間已經除以慢動作倍率（pose-pass 的做法）；檔案時間 tv = t × slow
    const r = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full', fps: fpsEff });
    assert.ok(Math.abs(r.summary.freqMean - ref.summary.freqMean) <= ref.summary.freqMean * (1 / fpsEff) / ref.summary.medianStepSec + 0.05, `${fpsFile}×${slow}：${r.summary.freqMean} vs ${ref.summary.freqMean}`);
    if (fpsEff >= 100) r.steps.forEach((s, i) => assert.ok(Math.abs(s.contactSec - ref.steps[i].contactSec) <= 1 / fpsEff + 0.004, `${fpsFile}×${slow} 第 ${i + 1} 步觸地 ${s.contactSec} vs ${ref.steps[i].contactSec}`));
  }
  // 慢動作沒選倍率（時間被拉長 4 倍）→ 步頻不合理的提示
  const d = synthSprint({ fps: 120 });
  const wrong = analyzeSprint(d.frames.map(f => ({ ...f, t: f.t * 4 })), { markers: d.markers, width: d.width, tier: 'full' });
  assert.ok(!wrong.ok || wrong.quality.problems.some(p => p.id === 'freq'), JSON.stringify(wrong.refused || wrong.quality.problems.map(p => p.id)));
});
test('sprint：手動把第 2 次著地往後 1 格 → 第 1、2 步重算、其他不變、標 edited', () => {
  const d = synthSprint({});
  const a = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full' });
  const b = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full', edits: { shift: { 2: { dTouch: 1 } } } });
  assert.ok(b.edited && b.contacts[1].edited && !b.contacts[0].edited);
  const df = 1 / 240;
  assert.ok(Math.abs(b.steps[0].stepRaw - (a.steps[0].stepRaw + df)) < 1e-9);
  assert.ok(Math.abs(b.steps[1].stepRaw - (a.steps[1].stepRaw - df)) < 1e-9);
  for (let i = 2; i < a.steps.length; i++) assert.equal(b.steps[i].stepRaw, a.steps[i].stepRaw);
  const c = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full', edits: { remove: [3] } });
  assert.equal(c.contacts.length, a.contacts.length - 1); assert.ok(c.edited);
});
test('sprint：途中模式（等速 8.5 m/s）→ 觸地、步長、分段從第一個標記起算', () => {
  const { d, r } = run({ mode: 'fly', fps: 240, markers: [0, 2.5, 5] }, { mode: 'fly' });
  assert.equal(r.mode, 'fly'); assert.equal(r.start, null);
  assert.equal(r.contacts.length, d.truth.contacts.length);
  const sp = r.splits.find(s => s.m === 5);
  assert.ok(Math.abs(sp.t - 5 / 8.5) <= 0.02, `${sp.t}`);
  assert.ok(r.steps.every(s => Number.isFinite(s.speed) && Math.abs(s.speed - 8.5) < 0.9));
});
test('sprint：上線分級——觸地／騰空時間與起跑卡預設不顯示、模式只有途中', () => {
  assert.equal(RELEASE.contactTimes, false); assert.equal(RELEASE.startCard, false);
  const d = demoSprint();
  const r = analyzeSprint(d.frames, { mode: 'start', markers: d.markers, width: d.width });
  assert.ok(r.ok); assert.equal(r.mode, 'fly'); assert.equal(r.start, null);
  assert.ok(r.steps.every(s => s.contactSec == null && s.flightSec == null));
  assert.ok(!Number.isFinite(r.summary.contactMean));
});
test('sprint：CSV（每步一列＋起跑事件＋分段）、摘要文字、紀錄', () => {
  const { r } = run({});
  const rows = sprintCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(rows[0], CSV_FIELDS.join(','));
  assert.equal(rows.length, 1 + 4 + r.steps.length + r.splits.length);
  assert.match(summaryText(r, { demo: true }), /起跑離地時間/);
  const h = historyRecord(r, {});
  assert.equal(h.summary.nSteps, r.steps.length); assert.ok(h.start.clearanceSec > 0.3);
});
