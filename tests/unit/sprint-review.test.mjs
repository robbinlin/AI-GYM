// 短跑起跑：第一輪審查（docs/sprint/TEST_REPORT.md「第一輪審查的修正」）補的測試。全部是合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthSprint, demoSprint, STATURE_M } from '../../js/sports/sprint/synth.js';
import { buildGround } from '../../js/sports/sprint/ground.js';
import { analyzeSprint, sprintCsv, RELEASE } from '../../js/sports/sprint/session.js';
import manifest from '../../js/sports/sprint/manifest.js';
import { createSport } from '../../js/app/sprint-main.js';

const run = (o = {}, a = {}) => { const d = synthSprint(o); return { d, r: analyzeSprint(d.frames, { mode: o.mode ?? 'start', markers: a.noMarkers ? null : (a.markers ?? d.markers), width: d.width, heightM: STATURE_M, tier: 'full', ...a }) }; };
const mk = (o) => synthSprint({ noiseFrac: 0, steps: 2, ...o }).markers;

test('sprint 審查 1／15：上線分級的結果裡找不到觸地時間（沒有離地時刻、原始觸地／騰空、偵測細節）', () => {
  const d = demoSprint();
  const r = analyzeSprint(d.frames, { mode: 'start', markers: d.markers, width: d.width, heightM: STATURE_M });
  assert.ok(r.ok);
  assert.ok(r.contacts.every(c => c.tOff === null));
  assert.ok(r.steps.every(s => s.contactSec === null && s.flightSec === null && s.contactRaw === null && s.flightRaw === null));
  assert.equal(r.det, null);
  assert.equal(r.start, null); assert.ok(!('startRaw' in r));
  assert.ok(!Number.isFinite(r.summary.contactMean) && !Number.isFinite(r.summary.flightMean));
  // CSV：觸地、騰空、離地欄都是空的
  const csv = sprintCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n'), head = csv[0].split(',');
  for (const row of csv.slice(1).filter(l => l.split(',')[1] === '步')) for (const k of ['離地_秒', '觸地_秒', '騰空_秒', '著地小腿角', '著地軀幹角']) assert.equal(row.split(',')[head.indexOf(k)], '', `${k}：${row}`);
});
test('sprint 審查 1：測試入口 tier=full 但幀率 < 100 → 一樣沒有離地時刻與原始觸地時間；< 50 fps 沒有單步的時間', () => {
  const a = run({ fps: 60 }).r;
  assert.ok(a.contacts.every(c => c.tOff === null) && a.steps.every(s => s.contactRaw === null && Number.isFinite(s.stepRaw)));
  const b = run({ fps: 30 }).r;
  assert.ok(b.steps.every(s => s.stepRaw === null && s.stepSec === null));
});
test('sprint 審查 3：著地時的小腿角、軀幹角在上線分級不給；測試入口和合成的真值相差 ≤ 3°', () => {
  assert.equal(RELEASE.angles, false);
  const d = demoSprint();
  const rel = analyzeSprint(d.frames, { markers: d.markers, width: d.width });
  assert.ok(rel.steps.every(s => s.shinAtTouch === null && s.trunkAtTouch === null));
  const { d: d2, r } = run({ seed: 4 });
  r.steps.forEach((s, i) => {
    const t = d2.truth.contacts[i];
    assert.ok(Math.abs(s.shinAtTouch - t.shinDeg) <= 3, `第 ${i + 1} 步小腿角 ${s.shinAtTouch} vs ${t.shinDeg}`);
    assert.ok(Math.abs(s.trunkAtTouch - t.trunkDeg) <= 3, `第 ${i + 1} 步軀幹角 ${s.trunkAtTouch} vs ${t.trunkDeg}`);
  });
});
test('sprint 審查 9：上線分級的說明不承諾會給觸地時間', () => {
  const d = synthSprint({ fps: 120 });
  const r = analyzeSprint(d.frames, { markers: d.markers, width: d.width });
  const ids = r.quality.problems.map(p => p.id);
  assert.ok(ids.includes('contact_hidden') && !ids.includes('fps_contact'));
  assert.ok(!r.quality.problems.some(p => /只給平均/.test(p.text)));
});

test('sprint 審查 4：3 個標記、填錯 10%（4.5）→ 對不起來；填錯 5%（4.75、5.25）或中間的標記填錯 → 要確認、步長信心最高為中', () => {
  const at = (i, m) => mk({ markers: [0, 2.5, 5] }).map((p, k) => ({ ...p, m: k === i ? m : p.m }));
  assert.equal(buildGround(at(2, 4.5), 1280).ok, false);
  for (const [i, m] of [[2, 4.75], [2, 5.25], [2, 5.5], [1, 2.25], [1, 2.75]]) {
    const G = buildGround(at(i, m), 1280);
    assert.ok(G.ok && G.needsConfirm && G.lengthConf === 'medium', `${i}:${m} → ${JSON.stringify({ ok: G.ok, c: G.needsConfirm, l: G.lengthConf })}`);
    assert.ok(G.warnings.some(w => w.id === 'proj' && /鏡頭偏了約/.test(w.text)));
  }
  const ok = buildGround(at(2, 5), 1280);
  assert.ok(ok.ok && !ok.needsConfirm && ok.lengthConf === 'high');
});
test('sprint 審查 4：鏡頭真的偏 ≥ 20°（3 個標記）→ 判定對不起來；10° → 要確認；2 個標記步長信心最高為中', () => {
  for (const y of [20, -20, 25, -25]) assert.equal(buildGround(mk({ markers: [0, 2.5, 5], yawDeg: y }), 1280).ok, false, `${y}°`);
  const G = buildGround(mk({ markers: [0, 2.5, 5], yawDeg: 10 }), 1280);
  assert.ok(G.ok && G.needsConfirm && Math.abs(Math.abs(G.impliedYawDeg) - 10) <= 1, `${G.impliedYawDeg}`);
  const two = buildGround(mk({ markers: [0, 5] }), 1280);
  assert.equal(two.lengthConf, 'medium');
});
test('sprint 審查 4b／14：身高的合理性檢查（節段長度加總，0.85–1.0）', () => {
  const ok = run({}).r;
  assert.ok(ok.quality.heightRatio >= 0.85 && ok.quality.heightRatio <= 1.0 && !ok.quality.problems.some(p => p.id === 'height'));
  const fly = run({ mode: 'fly' }, { mode: 'fly' }).r;
  assert.ok(!fly.quality.problems.some(p => p.id === 'height'), `途中模式 ${fly.quality.heightRatio}`);
  const wrong = run({}, { heightM: 1.55 }).r;
  assert.ok(wrong.quality.problems.some(p => p.id === 'height') && wrong.quality.lengthConf === 'low');
  const tall = run({}, { heightM: 2.3 }).r;
  assert.ok(tall.quality.problems.some(p => p.id === 'height'));
});

test('sprint 審查 10：著地點往回（例如跳到旁邊的人）→ 那一步不給步長、時間信心低；騰空是負的 → double_support', () => {
  const d = synthSprint({});
  const base = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full' });
  const c1 = base.contacts[0], c3 = base.contacts[2];
  const r = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full', edits: { add: [{ tTouch: c3.tTouch + 0.05, tOff: c3.tTouch + 0.1, xPx: c1.xPx }] } });
  const back = r.steps.find(s => Math.abs(s.tTouch - c3.tTouch) < 1e-9);
  assert.ok(back.notes.includes('order') && back.lengthM === null && back.speed === null && back.conf.time === 'low' && back.conf.length === null);
  const dbl = run({ flight0: -0.03 }).r;
  assert.ok(dbl.steps[0].flightSec < 0 && dbl.steps[0].notes.includes('double_support'));
});
test('sprint 審查 14：著地點在標記範圍外超過 30% → extrapolated、步長信心低', () => {
  const { r } = run({ markers: [0, 1] });
  const out = r.steps.filter(s => s.notes.includes('extrapolated'));
  assert.ok(out.length >= 3 && out.every(s => s.conf.length === 'low'));
  const inside = run({ markers: [0, 2.5, 5] }).r;
  assert.ok(inside.steps.filter(s => s.notes.includes('extrapolated')).length <= 1);
});
test('sprint 審查 14：擺動腳離地很低（低於高度門檻）時，靠「腳不動」分出觸地', () => {
  const { d, r } = run({ swingScale: 0.05 });
  assert.equal(r.contacts.length, d.truth.contacts.length);
  // 擺動腳整段都在高度門檻以下：著地時刻只能靠「腳停下來」，比真的著地早約 40 ms（記錄在 TEST_REPORT，不是準確度證據）
  r.contacts.forEach((c, i) => assert.ok(Math.abs(c.tTouch - d.truth.contacts[i].tTouch) <= 0.05, `${c.tTouch} vs ${d.truth.contacts[i].tTouch}`));
});
test('sprint 審查 14：身分跳動（姿勢模型在兩個人之間跳）→ 拒絕', () => {
  const d = synthSprint({});
  const H = d.truth.H;
  d.frames.forEach((f, i) => { if (f.lm && i % 5 === 0) f.lm = f.lm.map(p => [p[0] + 0.6 * H, p[1], p[2], p[3]]); });
  const r = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full' });
  assert.equal(r.refused?.id, 'identity');
});
test('sprint 審查 14：腳常常看不清楚 → 不給觸地時間、步長信心低', () => {
  const d = synthSprint({});
  d.frames.forEach((f, i) => { if (f.lm && i % 5 < 3) for (const j of [31, 32]) f.lm[j][3] = 0.3; });
  const r = analyzeSprint(d.frames, { markers: d.markers, width: d.width, tier: 'full' });
  assert.ok(r.ok && !r.quality.footsOk && r.quality.problems.some(p => p.id === 'feet'));
  assert.ok(r.steps.every(s => s.contactSec === null) && r.quality.lengthConf === 'low');
});
test('sprint 審查 14：騰空時間、起跑離地時的速度、CSV 的著地時刻和真值／結果一致（240 fps）', () => {
  const { d, r } = run({});
  r.steps.forEach((s, i) => { const t = d.truth.contacts; assert.ok(Math.abs(s.flightSec - (t[i + 1].tTouch - t[i].tOff)) <= 0.01, `第 ${i + 1} 步騰空 ${s.flightSec}`); });
  assert.ok(Math.abs(r.start.vAtClear - d.truth.start.vAtClear) <= 0.3, `${r.start.vAtClear} vs ${d.truth.start.vAtClear}`);
  const csv = sprintCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n'), head = csv[0].split(',');
  const rows = csv.slice(1).map(l => l.split(',')).filter(c => c[1] === '步');
  rows.forEach((c, i) => {
    assert.ok(Math.abs(Number(c[head.indexOf('著地_秒')]) - r.steps[i].tTouch) < 1e-3);
    assert.ok(Math.abs(Number(c[head.indexOf('步長_公尺')]) - r.steps[i].lengthM) < 1e-3);
  });
});
test('sprint 審查 7：步長 ≤ 3.5 cm（報告的 8 個種子 × 30／120／240 fps；規格 8.1 寫 3 cm，有一個種子 3.4 cm 見 TEST_REPORT）', () => {
  for (const fps of [30, 120, 240]) for (const seed of [3, 4, 5, 9, 12, 13, 14, 21]) {
    const { d, r } = run({ fps, seed });
    r.steps.forEach((s, i) => { const a = d.truth.contacts[i], b = d.truth.contacts[i + 1]; assert.ok(Math.abs(s.lengthM - Math.abs(b.xM - a.xM)) <= 0.035, `${fps} fps 種子 ${seed} 第 ${i + 1} 步`); });
  }
});
test('sprint 審查 5：生成器換成「著地前減速」與「加速度慢慢增加」時的誤差（記錄目前的偏差，不是準確度證據）', () => {
  // 著地前垂直速度漸漸變 0（landingCurv 0.5）：觸地時間平均偏長約 +9 ms（240 fps；等速下降時約 −2 ms）
  const e = [];
  for (const seed of [3, 4, 5, 9]) { const { d, r } = run({ landingCurv: 0.5, seed }); r.steps.forEach((s, i) => e.push(s.contactSec - (d.truth.contacts[i].tOff - d.truth.contacts[i].tTouch))); }
  const m = e.reduce((a, b) => a + b, 0) / e.length;
  assert.ok(m > 0.004 && m < 0.016, `平均 ${(m * 1000).toFixed(1)} ms`);
  // 加速度在 0.1 秒內才增加到最大（accelRamp 0.1）：第一個動作晚約 +40 ms
  const f = [];
  for (const seed of [3, 4, 5, 9]) { const { d, r } = run({ accelRamp: 0.1, seed }); f.push(r.start.tFirstMove - d.truth.start.tFirstMove); }
  const fm = f.reduce((a, b) => a + b, 0) / f.length;
  assert.ok(fm > 0.025 && fm < 0.055, `平均 ${(fm * 1000).toFixed(1)} ms`);
});

test('sprint 審查 16：manifest 維持 planned（規格 9.3：沒有合用的真實影片）；planned 時 createSport 和平台樁檔一樣', () => {
  // 上線時要刻意改這一行（並更新 docs/sprint/TEST_REPORT.md）
  assert.equal(manifest.status, 'planned');
  const calls = [], views = [];
  const api = createSport({ manifest: { ...manifest, status: 'planned' }, homeError: (m) => calls.push(m), registerView: (n) => views.push(n), storageKey: (k) => 'motionlab.sprint.' + k });
  assert.deepEqual(Object.keys(api).sort(), ['onLeave', 'renderHome', 'startDemo', 'startFromFile', 'state'].sort());
  api.renderHome(null); api.startDemo(); api.startFromFile(null); api.onLeave();
  assert.deepEqual(calls, ['短跑起跑還在開發中。', '短跑起跑還在開發中。', '短跑起跑還在開發中。']);
  assert.deepEqual(views, []);
});

test('sprint 第二輪：身高下限 0.85 是有作用的（比值約 0.82 時要警告）', () => {
  const ok = run({}).r;
  const h = STATURE_M * ok.quality.heightRatio / 0.82;   // 讓比值變成約 0.82：在 0.78–0.85 之間
  const r = run({}, { heightM: h }).r;
  assert.ok(r.quality.heightRatio > 0.80 && r.quality.heightRatio < 0.84, String(r.quality.heightRatio));
  assert.ok(r.quality.problems.some(p => p.id === 'height') && r.quality.lengthConf === 'low');
  const r2 = run({}, { heightM: STATURE_M * ok.quality.heightRatio / 0.95 }).r;
  assert.ok(!r2.quality.problems.some(p => p.id === 'height'));
});
test('sprint 第二輪：只有「隱含偏轉 > 4°」成立（各段比例尺差 < 4%）時也要確認', () => {
  const G = buildGround(mk({ markers: [0, 1, 2], yawDeg: 7 }), 1280);
  assert.ok(G.ok && G.segDiff <= 0.04 && Math.abs(G.impliedYawDeg) > 4, JSON.stringify({ seg: G.segDiff, yaw: G.impliedYawDeg }));
  assert.equal(G.needsConfirm, true);
  assert.ok(G.warnings.some(w => w.id === 'proj'));
  const G3 = buildGround(mk({ markers: [0, 1, 2], yawDeg: 3 }), 1280);
  assert.ok(!G3.needsConfirm);
});
test('sprint 第二輪：只有 2 次著地被拒絕時，結果裡也沒有離地時刻（上線分級與 < 100 fps）', () => {
  const d = synthSprint({ mode: 'fly', steps: 2 });   // 上線分級一律是途中模式
  const rel = analyzeSprint(d.frames, { markers: d.markers, width: d.width });
  assert.equal(rel.refused?.id, 'few_contacts');
  assert.ok(rel.contacts.length >= 1 && rel.contacts.every(c => c.tOff === null));
  const d60 = synthSprint({ steps: 2, fps: 60 });
  const low = analyzeSprint(d60.frames, { markers: d60.markers, width: d60.width, tier: 'full' });
  assert.ok(low.refused?.id === 'few_contacts' && low.contacts.every(c => c.tOff === null));
});
test('sprint 第二輪：3 個標記隱含偏轉 > 10° 又沒有身高 → 步長信心低；有身高 → 照身高檢查', () => {
  const d = synthSprint({});
  const bad = d.markers.map((p, i) => ({ ...p, m: i === 2 ? 5.5 : p.m }));   // 填錯 10%（確認之後）
  const r = analyzeSprint(d.frames, { markers: bad, width: d.width, tier: 'full' });
  assert.ok(Math.abs(r.ground.impliedYawDeg) > 10 && r.quality.lengthConf === 'low' && r.quality.problems.some(p => p.id === 'yaw_noheight'));
  assert.ok(r.steps.every(s => s.conf.length === 'low'));
  const y8 = synthSprint({ yawDeg: 8 });
  const r8 = analyzeSprint(y8.frames, { markers: y8.markers, width: y8.width, tier: 'full' });
  assert.ok(r8.quality.lengthConf === 'medium' && !r8.quality.problems.some(p => p.id === 'yaw_noheight'));
  const withH = analyzeSprint(d.frames, { markers: bad, width: d.width, tier: 'full', heightM: STATURE_M });
  assert.ok(!withH.quality.problems.some(p => p.id === 'yaw_noheight'));
});
