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
