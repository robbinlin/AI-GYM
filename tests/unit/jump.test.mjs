// 垂直跳（jump.js、jump-session.js）的單元測試。
// 資料是運動學模型畫出來的火柴人加上隨機抖動，離地與落地的時刻是已知的。
// 這裡證明的是「訊號理想時演算法算得對」，不是和測力板比對的準確度。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeJumps, heightErrorPerFrame, G, footLowY } from '../../js/core/jump.js';
import { makeJumpFrames, makeJumpDemoRaw, SYNTH_STATURE } from '../../js/core/jump-demo.js';
import { computeJumpResults, jumpsToCsv, jumpSummaryText } from '../../js/core/jump-session.js';

const run = (o, extra = {}) => { const s = makeJumpFrames(o); return { s, r: analyzeJumps(s.frames, { heightM: s.heightM, ...extra }) }; };
const rms = a => Math.sqrt(a.reduce((x, v) => x + v * v, 0) / a.length);
const mean = a => a.reduce((x, v) => x + v, 0) / a.length;

// ---------- 高度 ----------
for (const [fps, rmsLimCm, maxLimCm] of [[30, 1.0, 2.0], [60, 0.8, 1.6], [120, 0.7, 1.4], [240, 0.6, 1.3]]) {
  test(`高度：${fps} fps、抖動 1.5 px，40 個不同高度與相位的跳躍，誤差 RMS < ${rmsLimCm} cm`, () => {
    const errs = [];
    for (let k = 0; k < 40; k++) {
      const h = 0.2 + 0.3 * ((k * 7) % 10) / 9;
      const { s, r } = run({ fps, noisePx: 1.5, seed: 100 + k, phase: (k % 8) / 8 / fps, jumps: [{ at: 1.0, height: h, depth: 0.2 + 0.02 * (k % 6) }] });
      assert.equal(r.jumps.length, 1, `k=${k} 應該剛好找到 1 跳`);
      errs.push((r.jumps[0].heightM - s.truth[0].heightM) * 100);
    }
    assert.ok(rms(errs) < rmsLimCm, `RMS ${rms(errs).toFixed(2)} cm`);
    assert.ok(Math.abs(mean(errs)) < 0.5, `平均偏差 ${mean(errs).toFixed(2)} cm`);
    assert.ok(Math.max(...errs.map(Math.abs)) < maxLimCm, `最大 ${Math.max(...errs.map(Math.abs)).toFixed(2)} cm`);
  });
}

test('高度：沒有抖動、60 fps 以上時，格與格之間的離地時刻推得回來（誤差 < 1 mm）', () => {
  for (const fps of [60, 120, 240]) for (let k = 0; k < 8; k++) {
    const { s, r } = run({ fps, noisePx: 0, phase: k / 8 / fps, jumps: [{ at: 1, height: 0.33 }] });
    assert.ok(Math.abs(r.jumps[0].heightM - s.truth[0].heightM) < 0.001, `${fps} fps 相位 ${k}`);
  }
});

test('高度：回報的 ± 和實際誤差同一個量級（不會嚴重低報）', () => {
  for (const fps of [30, 60, 240]) {
    const errs = [], claimed = [];
    for (let k = 0; k < 30; k++) {
      const { s, r } = run({ fps, noisePx: 1.5, seed: 500 + k, phase: (k % 6) / 6 / fps, jumps: [{ at: 1, height: 0.25 + 0.01 * k }] });
      errs.push(r.jumps[0].heightM - s.truth[0].heightM); claimed.push(r.jumps[0].heightErrM);
    }
    assert.ok(mean(claimed) > 0.6 * rms(errs), `${fps} fps：回報 ${(mean(claimed) * 100).toFixed(2)}，實際 RMS ${(rms(errs) * 100).toFixed(2)}`);
  }
});

test('高度公式與一格的誤差：40 cm 的跳躍在 30 fps 差一格約 4.7 cm', () => {
  assert.ok(Math.abs(heightErrorPerFrame(0.4, 30) * 100 - 4.67) < 0.1);
  assert.ok(Math.abs(heightErrorPerFrame(0.4, 240) * 100 - 0.58) < 0.05);
});

// ---------- 數幾跳、不該算的不算 ----------
test('三跳：找到三跳，每一跳都在 1.5 cm 內', () => {
  const { s, r } = run({ fps: 60, jumps: [{ at: 1, height: 0.3 }, { at: 4, height: 0.4 }, { at: 7, height: 0.25, depth: 0.2 }] });
  assert.equal(r.jumps.length, 3);
  r.jumps.forEach((j, i) => assert.ok(Math.abs(j.heightM - s.truth[i].heightM) < 0.015));
  assert.equal(r.summary.bestIndex, 2);
  assert.deepEqual(r.jumps.map(j => j.index), [1, 2, 3]);
});

for (const [motion, name] of [['squats', '只蹲不跳'], ['calf', '踮腳'], ['march', '原地踏步']]) {
  test(`不是跳：${name} → 0 跳（30 與 240 fps）`, () => {
    for (const fps of [30, 240]) {
      const { r } = run({ motion, fps, duration: 8, noisePx: 2 });
      assert.equal(r.ok, true);
      assert.equal(r.jumps.length, 0, `${fps} fps`);
    }
  });
}

test('影片開始時人已經在空中 → 不列入，也不會當掉', () => {
  const s = makeJumpFrames({ fps: 60, jumps: [{ at: 1, height: 0.35 }] });
  const r = analyzeJumps(s.frames.slice(110), { heightM: s.heightM });
  assert.equal(r.jumps.length, 0);
  assert.ok(r.rejected.some(x => x.reason === 'cut'));
});

test('影格太少或沒有人 → ok: false', () => {
  assert.equal(analyzeJumps([], {}).ok, false);
  assert.equal(analyzeJumps(Array.from({ length: 30 }, (_, i) => ({ t: i / 30, lm: null })), {}).ok, false);
});

// ---------- 反向動作、連續跳、落下跳 ----------
test('反向動作：下蹲深度在 3 cm 內，動作時間在 0.15 秒內，RSImod = 高度 ÷ 動作時間', () => {
  const { s, r } = run({ fps: 60, jumps: [{ at: 1, height: 0.35, depth: 0.3 }] });
  const j = r.jumps[0], tr = s.truth[0];
  assert.ok(Math.abs(j.cm.depthM - tr.depthM) < 0.03);
  const ttt = tr.tTakeoff - tr.tOnset;
  assert.ok(Math.abs(j.cm.timeToTakeoffS - ttt) < 0.15, `量到 ${j.cm.timeToTakeoffS.toFixed(3)}，真值 ${ttt.toFixed(3)}`);
  assert.ok(Math.abs(j.cm.rsiMod - j.heightM / j.cm.timeToTakeoffS) < 1e-9);
  assert.equal(j.rsi, null);
});

test('連續跳：6 跳都找到，後 5 跳有觸地時間（誤差 < 0.02 秒）與 RSI（誤差 < 12%）', () => {
  const hops = [{ at: 1, height: 0.2, depth: 0.15, absorb: 0.1, landDepth: 0.08 }];
  for (let i = 0; i < 5; i++) hops.push({ chain: true, height: 0.18 + 0.02 * i, up: 0.1, absorb: 0.1, landDepth: 0.08 });
  for (const fps of [30, 60, 240]) {
    const { s, r } = run({ fps, jumps: hops });
    assert.equal(r.jumps.length, 6, `${fps} fps`);
    for (let i = 1; i < 6; i++) {
      const contact = s.truth[i].tTakeoff - s.truth[i - 1].tLanding, rsi = s.truth[i].heightM / contact;
      assert.ok(Math.abs(r.jumps[i].contactS - contact) < 0.02, `${fps} fps 第 ${i + 1} 跳觸地 ${r.jumps[i].contactS.toFixed(3)} vs ${contact.toFixed(3)}`);
      assert.ok(Math.abs(r.jumps[i].rsi / rsi - 1) < 0.12, `${fps} fps 第 ${i + 1} 跳 RSI`);
      assert.equal(r.jumps[i].cm, null);
    }
    assert.equal(r.summary.rsiCount, 5);
  }
});

test('落下跳：從箱子落下那一段不算跳；緊接著的那一跳有觸地時間與 RSI', () => {
  const { s, r } = run({ fps: 120, jumps: [{ dropFrom: 0.3, at: 1.5, absorb: 0.12, landDepth: 0.15 }, { chain: true, height: 0.3, up: 0.13 }] });
  assert.equal(r.jumps.length, 1);
  assert.equal(r.others.length, 1);
  assert.equal(r.others[0].kind, 'drop');
  assert.ok(Math.abs(r.others[0].dropHeightM - 0.3) < 0.04);
  const j = r.jumps[0], contact = s.truth[1].tTakeoff - s.truth[0].tLanding;
  assert.equal(j.afterDrop, true);
  assert.ok(Math.abs(j.contactS - contact) < 0.015);
  assert.ok(Math.abs(j.heightM - 0.3) < 0.015);
});

// ---------- 檢查與標示 ----------
test('屈膝落地：量到的是腳真正碰地的時間（比名目高度高），並標示、可信度降為低', () => {
  const { s, r } = run({ fps: 60, jumps: [{ at: 1, height: 0.35, bend: 0.12 }] });
  const j = r.jumps[0];
  assert.ok(j.notes.includes('bent_landing'));
  assert.equal(j.confidence, 'low');
  assert.ok(Math.abs(j.flightS - s.truth[0].flightS) < 0.012);
  assert.ok(j.heightM > 0.38, '高度被高估（這正是要提醒的事）');
  const ok = run({ fps: 60, jumps: [{ at: 1, height: 0.35 }] }).r.jumps[0];
  assert.ok(!ok.notes.includes('bent_landing'));
});

test('影片速度設錯：慢動作 8 倍卻當成正常速度 → 重力檢查指出約 8 倍；設太大也看得出來', () => {
  const slow = run({ fps: 240, timeScale: 8, jumps: [{ at: 1, height: 0.35 }] }).r;
  assert.equal(slow.jumps.length, 0, '滯空 4 秒不會被當成一跳');
  assert.equal(slow.gravity.status, 'slower');
  assert.equal(slow.gravity.suggest, 8);
  const slow2 = run({ fps: 60, timeScale: 2, jumps: [{ at: 1, height: 0.3 }] }).r;
  assert.equal(slow2.gravity.status, 'slower');
  assert.equal(slow2.gravity.suggest, 2);
  const fast = run({ fps: 30, timeScale: 0.25, jumps: [{ at: 1, height: 0.35 }] }).r;
  assert.equal(fast.gravity.status, 'faster');
  assert.equal(fast.gravity.suggest, 0.25);
  const ok = run({ fps: 60, jumps: [{ at: 1, height: 0.35 }] }).r;
  assert.equal(ok.gravity.status, 'ok');
  assert.ok(Math.abs(ok.gravity.gMeasured - G) < 1.0);
});

test('被擋住：一跳裡大部分的影格沒抓到人 → 不列入，並說明原因', () => {
  // 60 fps、35 cm 的一跳約 32 格滯空；中間連掉 16 格（像有人從鏡頭前走過）
  const drop = []; for (let k = 108; k < 124; k++) drop.push(k);
  const s = makeJumpFrames({ fps: 60, jumps: [{ at: 1, height: 0.35 }, { at: 4, height: 0.3 }], dropFrames: drop });
  const r = analyzeJumps(s.frames, { heightM: s.heightM });
  assert.equal(r.jumps.length, 1, '只剩沒被擋住的那一跳');
  assert.ok(Math.abs(r.jumps[0].heightM - s.truth[1].heightM) < 0.025);
  assert.ok(r.rejected.some(x => x.reason === 'occluded'));
  const res = computeJumpResults({ frames: s.frames, fps: 60, slow: 1, width: s.width, height: s.height, settings: { exercise: 'cmj', heightM: s.heightM } });
  assert.ok(res.problems.some(q => q.id === 'occluded'));
});

test('腳貼著畫面下緣：提醒結果不可靠；腳下留有地面時不提醒', () => {
  const s = makeJumpFrames({ fps: 60, jumps: [{ at: 1, height: 0.35 }] });
  const mk = h => computeJumpResults({ frames: s.frames, fps: 60, slow: 1, width: s.width, height: h, settings: { exercise: 'cmj', heightM: s.heightM } });
  assert.ok(!mk(s.height).problems.some(q => q.id === 'feet_cropped'));
  const cropped = mk(1155); // 模擬資料的地面在 y = 1150 附近
  assert.equal(cropped.problems[0].id, 'feet_cropped');
  assert.equal(cropped.problems[0].level, 'bad');
});

test('缺格：滯空中和邊緣各掉幾格仍然找得到，邊緣缺格會標示', () => {
  const { s, r } = run({ fps: 60, jumps: [{ at: 1, height: 0.35 }], dropFrames: [104, 112, 113, 114, 136] });
  assert.equal(r.jumps.length, 1);
  assert.ok(Math.abs(r.jumps[0].heightM - s.truth[0].heightM) < 0.025);
  assert.ok(r.jumps[0].notes.includes('edge_gap'));
  assert.notEqual(r.jumps[0].confidence, 'high');
});

test('可信度：30 fps 最多是「中」，60 fps 乾淨的跳躍是「高」', () => {
  assert.equal(run({ fps: 30, jumps: [{ at: 1, height: 0.35 }] }).r.jumps[0].confidence, 'medium');
  assert.equal(run({ fps: 60, jumps: [{ at: 1, height: 0.35 }] }).r.jumps[0].confidence, 'high');
  assert.equal(run({ fps: 15, jumps: [{ at: 1, height: 0.35 }] }).r.jumps[0].confidence, 'low');
});

test('腳的最低點：看不清楚的點不採用', () => {
  const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]);
  lm[29] = [0, 500, 0, 0.9]; lm[30] = [0, 505, 0, 0.9]; lm[31] = [0, 510, 0, 0.9]; lm[32] = [0, 700, 0, 0.05];
  assert.equal(footLowY(lm), 510);
  assert.ok(Number.isNaN(footLowY(null)));
});

// ---------- 手動修正 ----------
test('手動修正：只改落地格 → 起跳時刻不動、滯空變長；兩邊都改 → 用格數算；指定回自動的格數 → 和自動結果相同', () => {
  const s = makeJumpFrames({ fps: 30, jumps: [{ at: 1, height: 0.35 }] });
  const a = analyzeJumps(s.frames, { heightM: s.heightM }).jumps[0];
  const m = analyzeJumps(s.frames, { heightM: s.heightM, overrides: [{ index: 1, iTakeoff: a.iTakeoff, iLanding: a.iLanding + 1 }] }).jumps[0];
  assert.equal(m.manual, true);
  assert.equal(m.iLanding, a.iLanding + 1);
  assert.deepEqual(m.auto, { iTakeoff: a.iTakeoff, iLanding: a.iLanding });
  // 只改落地格：起跳時刻保留自動估計，落地時刻取相鄰兩格的中間，滯空變長
  assert.equal(m.tTakeoff, a.tTakeoff);
  assert.ok(Math.abs(m.tLanding - (s.frames[m.iLanding - 1].t + s.frames[m.iLanding].t) / 2) < 1e-9);
  assert.ok(m.flightS > a.flightS && m.heightM > a.heightM);
  // 兩邊都改：滯空 =（落地格 − 起跳格）× 一格
  const both = analyzeJumps(s.frames, { heightM: s.heightM, overrides: [{ index: 1, iTakeoff: a.iTakeoff - 1, iLanding: a.iLanding + 1 }] }).jumps[0];
  assert.ok(Math.abs(both.flightS - (both.iLanding - both.iTakeoff) / 30) < 1e-6);
  const same = analyzeJumps(s.frames, { heightM: s.heightM, overrides: [{ index: 1, iTakeoff: a.iTakeoff, iLanding: a.iLanding }] }).jumps[0];
  assert.equal(same.manual, false);
  assert.equal(same.heightM, a.heightM);
});

// ---------- 結果頁用的整理 ----------
test('整理：示範資料 3 跳，有摘要、CSV、文字摘要；30 fps 會提醒一格等於幾公分', () => {
  const raw = makeJumpDemoRaw();
  const res = computeJumpResults(raw);
  assert.equal(res.ok, true);
  assert.equal(res.exercise, 'cmj');
  assert.equal(res.jumps.length, 3);
  res.jumps.forEach((j, i) => assert.ok(Math.abs(j.heightM - raw.truth[i].heightM) < 0.015));
  assert.equal(res.problems.filter(p => p.level === 'bad').length, 0);
  const csv = jumpsToCsv(res);
  assert.match(csv, /jump,height_cm,height_err_cm,flight_s/);
  assert.equal(csv.trim().split('\n').filter(l => !l.startsWith('#')).length, 4);
  const text = jumpSummaryText(res);
  assert.match(text, /垂直跳 3 跳/);
  assert.match(text, /尚未和測力板比對/);
  const s30 = makeJumpFrames({ fps: 30, jumps: [{ at: 1, height: 0.4 }] });
  const r30 = computeJumpResults({ frames: s30.frames, width: 720, height: 1280, slow: 1, settings: { exercise: 'cmj', heightM: s30.heightM } });
  const p = r30.problems.find(x => x.id === 'fps_low');
  assert.ok(p && /±4\.[4-9] cm/.test(p.text), p?.text);
});

test('整理：慢動作沒選倍率 → 提醒並給「用幾倍重算」，照做之後高度正確', () => {
  const s = makeJumpFrames({ fps: 240, timeScale: 8, jumps: [{ at: 1, height: 0.35 }] });
  const raw = { frames: s.frames, width: 720, height: 1280, slow: 1, settings: { exercise: 'cmj', heightM: SYNTH_STATURE } };
  const res = computeJumpResults(raw);
  assert.equal(res.jumps.length, 0);
  const p = res.problems.find(x => x.id === 'time_scale');
  assert.ok(p?.action);
  assert.equal(p.action.factor, 8);
  assert.match(p.action.label, /慢動作 8 倍/);
  const fixed = computeJumpResults(raw, { timeFactor: p.action.factor });
  assert.equal(fixed.jumps.length, 1);
  assert.ok(Math.abs(fixed.jumps[0].heightM - 0.35) < 0.01);
  assert.equal(fixed.problems.some(x => x.id === 'time_scale'), false);
});

test('整理：沒有跳躍、沒有姿勢模型時給清楚的說明', () => {
  const s = makeJumpFrames({ motion: 'squats', fps: 30, duration: 5 });
  const res = computeJumpResults({ frames: s.frames, width: 720, height: 1280, settings: { heightM: s.heightM } });
  assert.equal(res.ok, true);
  assert.ok(res.problems.some(p => p.id === 'no_jumps'));
  assert.equal(jumpSummaryText(res), '垂直跳：沒有偵測到跳躍。');
  const none = computeJumpResults({ frames: [], poseUnavailable: 'missing', settings: {} });
  assert.equal(none.ok, false);
  assert.match(none.error, /姿勢模型/);
});

// ---------- App 自己錄的影片 ----------
test('錄影：30 fps 的錄影提醒是相機給的幀率不夠，並指向手機內建的慢動作；一般影片則提到可以改用錄影', () => {
  const s = makeJumpFrames({ fps: 30, jumps: [{ at: 1, height: 0.4 }] });
  const raw = { frames: s.frames, width: 720, height: 1280, slow: 1, settings: { exercise: 'cmj', heightM: s.heightM } };
  const rec = computeJumpResults({ ...raw, recording: { recorded: true, camFps: 30, width: 1280, height: 720, seconds: 8 } });
  const p = rec.problems.find(x => x.id === 'fps_low');
  assert.match(p.text, /這次錄到的影片實際是每秒 30 格/);
  assert.match(p.text, /內建相機的慢動作模式/);
  assert.equal(rec.recording.camFps, 30);
  const file = computeJumpResults(raw).problems.find(x => x.id === 'fps_low');
  assert.match(file.text, /開相機錄垂直跳/);
  // 60 fps 錄到的就不提醒
  const s60 = makeJumpFrames({ fps: 60, jumps: [{ at: 1, height: 0.4 }] });
  const r60 = computeJumpResults({ frames: s60.frames, width: 720, height: 1280, slow: 1, settings: { heightM: s60.heightM }, recording: { recorded: true, camFps: 60 } });
  assert.equal(r60.problems.some(x => x.id === 'fps_low'), false);
});

test('錄影：時間和重力對不上時不給「改用慢動作幾倍重算」（錄影沒有倍率可以選錯），改成請使用者重錄', () => {
  const s = makeJumpFrames({ fps: 240, timeScale: 8, jumps: [{ at: 1, height: 0.35 }] });
  const res = computeJumpResults({ frames: s.frames, width: 720, height: 1280, slow: 1, settings: { heightM: SYNTH_STATURE }, recording: { recorded: true, camFps: 30 } });
  const p = res.problems.find(x => x.id === 'time_scale');
  assert.ok(p);
  assert.equal(p.action, undefined);
  assert.match(p.text, /重錄/);
});

test('錄影格式：照優先順序挑第一個錄得出來的；都不行就交給瀏覽器決定', async () => {
  const { pickMime } = await import('../../js/app/jump-record.js');
  assert.equal(pickMime(() => true), 'video/mp4;codecs=avc1.640028');
  assert.equal(pickMime(t => t.startsWith('video/webm')), 'video/webm;codecs=h264');
  assert.equal(pickMime(t => t === 'video/webm'), 'video/webm');
  assert.equal(pickMime(() => false), '');
  assert.equal(pickMime(() => { throw new Error('x'); }), '');
});

// ---------- 畫面慢慢飄（手持、踮腳時腳尖點浮起）----------
// 實拍 240 fps 的片段裡量到的狀況：起跳前整個畫面往上飄了幾公分，腳「高於地面」卻還沒離地。
const withDrift = (s, drift) => s.frames.map(f => ({ ...f, lm: f.lm.map(q => [q[0], q[1] + drift(f.t), q[2], q[3]]) }));
const bodyPx = s => s.frames[0].lm[27][1] - s.frames[0].lm[0][1];

for (const fps of [30, 60, 240]) {
  test(`畫面飄移：起跳前 0.6 秒往上飄 4% 身高、落地後再飄 5%，${fps} fps 的高度仍在 2 cm 內（只看腳比地面高多少會算成兩倍多）`, () => {
    const s = makeJumpFrames({ fps, noisePx: 1, seed: 7, duration: 4, jumps: [{ at: 1.2, height: 0.35 }] });
    const tr = s.truth[0], H = bodyPx(s);
    const drift = t => -H * (0.04 * Math.min(1, Math.max(0, (t - (tr.tTakeoff - 0.6)) / 0.6)) + 0.05 * Math.min(1, Math.max(0, (t - tr.tLanding - 0.2) / 1.0)));
    const r = analyzeJumps(withDrift(s, drift), { heightM: s.heightM });
    assert.equal(r.jumps.length, 1, '同一跳只列一次');
    assert.ok(Math.abs(r.jumps[0].heightM - tr.heightM) < 0.02, `${(r.jumps[0].heightM * 100).toFixed(1)} cm`);
    assert.ok(Math.abs(r.jumps[0].tTakeoff - tr.tTakeoff) < 0.02, `離地差 ${((r.jumps[0].tTakeoff - tr.tTakeoff) * 1000).toFixed(0)} ms`);
  });
}

test('整段都在晃（上下各 1% 身高、每秒一次）：30 fps 的離地門檻不會被「真的在動」撐大，高度在 3 cm 內', () => {
  const s = makeJumpFrames({ fps: 30, noisePx: 1, seed: 11, duration: 4, jumps: [{ at: 1.3, height: 0.35 }] });
  const H = bodyPx(s);
  const fr = withDrift(s, t => 0.01 * H * Math.sin(2 * Math.PI * t));
  const r = analyzeJumps(fr, { heightM: s.heightM });
  assert.ok(r.quality.thrPx <= 0.012 * r.scale.bodyHpx * 1.5, `門檻 ${r.quality.thrPx.toFixed(1)} px，下限 ${(0.012 * r.scale.bodyHpx).toFixed(1)} px`);
  assert.equal(r.jumps.length, 1);
  assert.ok(Math.abs(r.jumps[0].heightM - s.truth[0].heightM) < 0.03, `${(r.jumps[0].heightM * 100).toFixed(1)} cm`);
});

test('鏡頭位移量得到時從關節點扣掉，並提醒；可信度最多到「中」。量不準時標成不可靠', () => {
  const s = makeJumpFrames({ fps: 60, noisePx: 1, seed: 5, duration: 4, jumps: [{ at: 1.2, height: 0.35 }] });
  const tr = s.truth[0], H = bodyPx(s);
  const drift = t => -0.12 * H * Math.min(1, Math.max(0, (t - 0.4) / 2.5)); // 整段慢慢飄 12% 身高
  const frames = withDrift(s, drift);
  const base = { frames, width: 720, height: 1280, slow: 1, settings: { exercise: 'cmj', heightM: s.heightM } };
  const good = computeJumpResults({ ...base, cam: frames.map(f => ({ t: f.t, dx: 0, dy: drift(f.t), n: 6, spread: 0.3 })) });
  assert.equal(good.camera.compensated, true);
  assert.equal(good.jumps.length, 1);
  assert.ok(Math.abs(good.jumps[0].heightM - tr.heightM) < 0.015, `${(good.jumps[0].heightM * 100).toFixed(1)} cm`);
  const p = good.problems.find(x => x.id === 'camera_moving');
  assert.equal(p.level, 'warn');
  assert.notEqual(good.jumps[0].confidence, 'high');
  assert.equal(good.camera.offsets.length, frames.length);
  // 背景各處的位移不一致（spread 大）：不能拿來扣
  const bad = computeJumpResults({ ...base, cam: frames.map(f => ({ t: f.t, dx: 0, dy: drift(f.t), n: 6, spread: 40 })) });
  assert.equal(bad.camera.compensated, false);
  assert.equal(bad.problems.find(x => x.id === 'camera_moving').level, 'bad');
  for (const j of bad.jumps) assert.equal(j.confidence, 'low');
  // 鏡頭沒動：不提醒
  const still = computeJumpResults({ frames: s.frames, width: 720, height: 1280, slow: 1, settings: { heightM: s.heightM }, cam: s.frames.map(f => ({ t: f.t, dx: 0.2, dy: -0.3, n: 6, spread: 0.3 })) });
  assert.equal(still.problems.some(x => x.id === 'camera_moving'), false);
});

test('手動修正和顯示的格數一致：240 fps 把落地格往後一格高度變大、往前一格變小；離地格往前一格變大、往後一格變小', () => {
  const s = makeJumpFrames({ fps: 240, noisePx: 1.5, seed: 21, jumps: [{ at: 1, height: 0.35 }] });
  const base = analyzeJumps(s.frames, { heightM: s.heightM }).jumps[0];
  assert.equal(base.manual, false);
  // 顯示的格數要包住估計的時刻
  assert.ok(s.frames[base.iTakeoff - 1].t <= base.tTakeoff && base.tTakeoff < s.frames[base.iTakeoff].t);
  assert.ok(s.frames[base.iLanding - 1].t < base.tLanding && base.tLanding <= s.frames[base.iLanding].t);
  const withO = (dTo, dLand) => analyzeJumps(s.frames, { heightM: s.heightM, overrides: [{ index: 1, iTakeoff: base.iTakeoff + dTo, iLanding: base.iLanding + dLand }] }).jumps[0];
  assert.ok(withO(0, 1).heightM > base.heightM);
  assert.ok(withO(0, -1).heightM < base.heightM);
  assert.ok(withO(-1, 0).heightM > base.heightM);
  assert.ok(withO(1, 0).heightM < base.heightM);
  assert.equal(withO(0, 1).tTakeoff, base.tTakeoff, '沒改的那一邊不動');
  assert.equal(withO(0, 0).manual, false, '指定回自動的格數就是自動');
});
