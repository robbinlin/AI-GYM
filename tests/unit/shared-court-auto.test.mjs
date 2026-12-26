// 場地型運動的共用自動分析（js/sports/shared/court-auto.js、js/app/shared/court-observe.js；docs/SPORTS_SCIENCE_SPEC.md C、D.0）。
// 這兩個是羽球自動分析「複製並參數化」的版本（羽球繼續用自己的檔案）。這裡證明：以羽球的球場參數呼叫時，輸出和羽球的原檔逐項相同——
// 用羽球的模擬器（badminton/auto/sim.js）跑多個種子、四種機位、單打與雙打、近端兩種、有聲音與沒聲音、轉播晚切回主機位。
// 另外檢查：沒給球場會丟錯、換一個球場（匹克球場的地標）照樣校正得出相機。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as BA from '../../js/sports/badminton/auto/index.js';
import { simulateObservations, simCamera, simCalibClicks, makeRng, SIM_CAMERAS } from '../../js/sports/badminton/auto/sim.js';
import * as CA from '../../js/sports/shared/court-auto.js';
import * as BO from '../../js/app/badminton-auto-observe.js';
import * as CO from '../../js/app/shared/court-observe.js';
import { cameraFromPose, project } from '../../js/sports/volleyball/calib.js';

/** 羽球的球場規格（給共用版本用；數字全部來自羽球的 court.js）。 */
export const BADMINTON_SPEC = {
  id: 'badminton', halfW: BA.HALF_W, halfLen: BA.HALF_LEN, netHeight: BA.NET_POST, landmarks: BA.landmarks(), lines: BA.courtLines(), clickOrder: BA.CLICK_ORDER,
  mistakeHint: '最常見的原因是某幾個點放錯位置（照示意圖的位置點），或把前發球線和後發球線點錯。',
};
const OBS_COURT = { halfW: BA.HALF_W, halfLen: BA.HALF_LEN, groundLines: BO.courtGroundLines() };
const noFn = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v !== 'function')) : o);

test('court-auto：羽球的模擬比賽（12 組設定）——校正、球員軌跡、回合、主機位時段、聲音的時間差，和羽球原檔逐項相同', () => {
  const cams = Object.keys(SIM_CAMERAS);
  const cases = [];
  for (let seed = 1; seed <= 12; seed++) cases.push({ seed, rallies: 4 + (seed % 3), camera: cams[seed % cams.length], discipline: seed % 4 === 3 ? 'MS' : 'MD', nearTeam: seed % 2 ? 'Us' : 'Opp', audio: seed % 3 !== 0, lateViewProb: seed % 5 === 0 ? 0.6 : 0 });
  let rallies = 0;
  for (const c of cases) {
    const sim = simulateObservations(c);
    const input = { frames: sim.frames, cam: { points: sim.calibPoints, width: 1280, height: 720 }, audio: c.audio ? sim.audio : null, fps: sim.fps };
    const b = BA.analyzeObservations({ ...input, meta: { ...sim.meta, sideChanges: [] } });
    const s = CA.analyzeCourt({ ...input, spec: BADMINTON_SPEC, meta: { doubles: c.discipline !== 'MS', nearTeam: sim.meta.nearTeam, sideChanges: [] } });
    const tag = JSON.stringify(c);
    assert.deepStrictEqual(noFn(s.camera), noFn(b.analysis.camera), `相機 ${tag}`);
    assert.deepStrictEqual(s.tracks, b.analysis.tracks, `軌跡 ${tag}`);
    assert.deepStrictEqual(s.rallies, b.analysis.rallies, `回合 ${tag}`);
    assert.deepStrictEqual(s.segments, b.match.track.segments, `主機位時段 ${tag}`);
    assert.deepStrictEqual(s.audio, b.report.audio, `聲音 ${tag}`);
    rallies += s.rallies.length;
  }
  assert.ok(rallies > 30, `回合數 ${rallies}`);
});

test('court-auto：有給換邊時，軌跡與回合也和羽球相同（換邊的時刻切開區段、近端對調）', () => {
  const sim = simulateObservations({ seed: 4, rallies: 8, sideChanges: true });
  const sc = sim.truth.sideChanges.map(x => ({ t: x.t, nearTeam: x.nearTeam, game: x.game }));
  assert.ok(sc.length >= 1, '模擬要有換邊');
  const input = { frames: sim.frames, cam: { points: sim.calibPoints, width: 1280, height: 720 }, audio: sim.audio, fps: sim.fps };
  const b = BA.analyzeObservations({ ...input, meta: { ...sim.meta, sideChanges: sc } });
  const s = CA.analyzeCourt({ ...input, spec: BADMINTON_SPEC, meta: { doubles: true, nearTeam: sim.meta.nearTeam, sideChanges: sc } });
  assert.deepStrictEqual(s.tracks, b.analysis.tracks);
  assert.deepStrictEqual(s.rallies, b.analysis.rallies);
});

test('court-auto：校正、校正判定、場線投影、偵測範圍和羽球相同（含點標反了的自動換標、點太少、點錯）', () => {
  const R = makeRng(3);
  for (const name of Object.keys(SIM_CAMERAS)) {
    const cam = simCamera(name);
    const clicks = simCalibClicks(cam, { sigma: 1.5, rng: R });
    for (const pts of [clicks, BA.relabelPoints(clicks, 'mirrorX'), BA.relabelPoints(clicks, 'rotate180'), BA.relabelPoints(clicks, 'mirrorY'), clicks.slice(0, 3), clicks.slice(0, 5)]) {
      const a = CA.calibrateCourt(pts, BADMINTON_SPEC, { width: 1280, height: 720 }), b = BA.calibrateBadminton(pts, { width: 1280, height: 720 });
      assert.deepStrictEqual(noFn(a), noFn(b), name);
      const qa = CA.assessCalibration(pts, BADMINTON_SPEC, { width: 1280, height: 720 }), qb = BA.assessBadmintonCalibration(pts, { width: 1280, height: 720 });
      assert.deepStrictEqual({ ...qa, cam: noFn(qa.cam) }, { ...qb, cam: noFn(qb.cam) }, `判定 ${name}`);
      if (b.ok) {
        assert.deepStrictEqual(CA.projectCourtLines(b, BADMINTON_SPEC, 3), BA.projectCourtLines(b, 3));
        assert.deepStrictEqual(CA.detectionRoi(b, BADMINTON_SPEC), BA.detectionRoi(b));
      }
    }
    // 點錯：把兩個點互換
    const bad = clicks.map((p, i) => (i === 2 ? { ...p, u: clicks[9].u, v: clicks[9].v } : i === 9 ? { ...p, u: clicks[2].u, v: clicks[2].v } : p));
    const qa = CA.assessCalibration(bad, BADMINTON_SPEC), qb = BA.assessBadmintonCalibration(bad);
    assert.deepStrictEqual({ ...qa, cam: noFn(qa.cam) }, { ...qb, cam: noFn(qb.cam) });
  }
  const auto = CA.createCourtAuto(BADMINTON_SPEC);
  const cam = simCamera('high');
  assert.deepStrictEqual(auto.projectLines(cam), BA.projectCourtLines(cam));
  for (const [x, y] of [[0, 0], [3.5, -7], [-5.2, 9.1]]) assert.equal(CA.nearCourt(x, y, BADMINTON_SPEC), BA.nearCourt(x, y));
});

test('court-observe：觀測層的純函式以羽球的球場參數呼叫時和羽球相同（偵測範圍、view 遮罩、離場距離、挑候選、丟掉邊線外沒有姿勢的人）', () => {
  const R = makeRng(9);
  assert.deepStrictEqual(CO.courtGroundLines(OBS_COURT), BO.courtGroundLines());
  for (const name of Object.keys(SIM_CAMERAS)) {
    const cam = simCamera(name);
    assert.deepStrictEqual(CO.courtRoi(cam, 1280, 720, { court: OBS_COURT }), BO.courtRoi(cam, 1280, 720), name);
    assert.deepStrictEqual(CO.courtRoi(cam, 1280, 720, { court: OBS_COURT, yFrom: -2, yTo: 3 }), BO.courtRoi(cam, 1280, 720, { yFrom: -2, yTo: 3 }), name);
    assert.deepStrictEqual(CO.viewMask(cam, 192, 108, { court: OBS_COURT }), BO.viewMask(cam, 192, 108), name);
    const persons = Array.from({ length: 12 }, () => {
      const x = R.uniform(-6, 6), y = R.uniform(-10, 10), q = project(cam, [x, y, 0]) || [640, 360];
      return { box: [q[0] - 20, q[1] - 90, 40, 90], score: R.uniform(0.3, 0.95), foot: q, lm: R.chance(0.5) ? [[0, 0, 1]] : null };
    });
    assert.deepStrictEqual(CO.selectCandidates(persons, cam, { court: OBS_COURT }), BO.selectCandidates(persons, cam), name);
    const sel = BO.selectCandidates(persons, cam, { keep: 9 });
    assert.deepStrictEqual(CO.dropUnposedOffSide(sel, false, OBS_COURT), BO.dropUnposedOffSide(sel));
    assert.deepStrictEqual(CO.dropUnposedOffSide(sel, true, OBS_COURT), BO.dropUnposedOffSide(sel, true));
  }
  for (const [x, y] of [[0, 0], [4, 1], [-3.2, 8.4], [9, -9]]) assert.equal(CO.outsideDist(x, y, OBS_COURT), BO.outsideDist(x, y));
  // 和球場無關的函式是同一份程式（逐字複製）
  for (const fn of ['cropOf', 'poseMaskRect', 'footOf', 'boxFromLandmarks', 'poseFitsBox', 'poseShapeOk', 'poseSettings', 'viewScore', 'greyOf']) assert.equal(String(CO[fn]), String(BO[fn]), fn);
  assert.equal(CO.monoSlice, BO.monoSlice); assert.equal(CO.hasSignal, BO.hasSignal); assert.equal(CO.decodeSegmentAudio, BO.decodeSegmentAudio);
});

test('court-auto：沒給球場尺寸時丟出錯誤（不會默默用羽球的）', () => {
  const sim = simulateObservations({ seed: 2, rallies: 2 });
  const cam = BA.calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
  assert.throws(() => CA.trackPlayers(CA.normalizeFrames(sim.frames), cam, {}), /球場尺寸/);
  assert.throws(() => CA.analyzeCourt({ frames: sim.frames, cam }), /球場規格/);
  assert.throws(() => CO.courtRoi(cam, 1280, 720), /球場尺寸/);
  const tracks = CA.trackPlayers(CA.normalizeFrames(sim.frames), cam, { court: { halfW: BA.HALF_W, halfLen: BA.HALF_LEN } });
  assert.throws(() => CA.detectRallies(tracks, null, {}), /球場尺寸/);
  assert.ok(CO.courtOf({ halfW: 3, halfLen: 6.7 }).groundLines.length === 5, '沒給場線時用外框＋網下');
});

test('court-auto：換一個球場（匹克球場的地標：四角、非截擊區線、中線、網柱）照樣校正得出相機與場線', () => {
  const W = 3.05, L = 6.705, K = 2.13;
  const mk = (id, p, kind = 'ground') => ({ id, name: id, p, kind });
  const landmarks = [
    mk('cornerN-', [-W, -L, 0]), mk('cornerN+', [W, -L, 0]), mk('cornerF-', [-W, L, 0]), mk('cornerF+', [W, L, 0]),
    mk('kitchenN-', [-W, -K, 0]), mk('kitchenN+', [W, -K, 0]), mk('kitchenF-', [-W, K, 0]), mk('kitchenF+', [W, K, 0]),
    mk('centerKitchenN', [0, -K, 0]), mk('centerKitchenF', [0, K, 0]), mk('centerBackN', [0, -L, 0]), mk('centerBackF', [0, L, 0]),
    mk('post-', [-W - 0.3, 0, 0]), mk('post+', [W + 0.3, 0, 0]), mk('postTop-', [-W - 0.3, 0, 0.914], 'net'), mk('postTop+', [W + 0.3, 0, 0.914], 'net'),
  ];
  const g = (x, y) => [x, y, 0];
  const lines = [[g(-W, -L), g(W, -L)], [g(-W, L), g(W, L)], [g(-W, -L), g(-W, L)], [g(W, -L), g(W, L)], [g(-W, -K), g(W, -K)], [g(-W, K), g(W, K)], [g(0, -K), g(0, -L)], [g(0, K), g(0, L)]].map(([a, b]) => ({ kind: 'line', a, b }));
  const spec = { id: 'pickleball', halfW: W, halfLen: L, netHeight: 0.914, landmarks, lines };
  const cam = cameraFromPose({ position: [0.5, -L - 5, 4.0], lookAt: [0, 0.5, 0.4], hfovDeg: 64, width: 1280, height: 720 });
  const R = makeRng(5);
  const clicks = landmarks.map(l => { const q = project(cam, l.p); return { id: l.id, u: q[0] + R.normal(0, 1), v: q[1] + R.normal(0, 1) }; });
  const auto = CA.createCourtAuto(spec);
  const c = auto.calibrate(clicks, { width: 1280, height: 720 });
  assert.ok(c.ok, c.reason);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(c.C[i] - cam.C[i]) < 0.15, `C[${i}] ${c.C[i]} vs ${cam.C[i]}`);
  const flipped = auto.calibrate(CA.relabelPoints(clicks, 'rotate180', auto.spec), { width: 1280, height: 720 });
  assert.ok(flipped.ok && flipped.C[1] < 0, '點標反了也會換回來（近端 y < 0）');
  assert.equal(auto.assess(clicks).level, 'good');
  assert.equal(auto.projectLines(c).length, 8);
  const roi = auto.roi(c);
  assert.ok(roi.w > 300 && roi.h > 200, JSON.stringify(roi));
});
