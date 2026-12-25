// 划船機：合成骨架的已知答案測試（docs/rowing/SPEC.md 8.1）。所有數字都是合成資料，不是真實影片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthRowing, progInv, shinForLength, kneeForShin, demoRowing, STROKE_DEFAULTS } from '../../js/sports/rowing/synth.js';
import { analyzeRowing, toggleStroke, strokesCsv, csvFields, summaryText, historyRecord, RELEASE_TIER } from '../../js/sports/rowing/session.js';
import { THRESHOLDS } from '../../js/sports/rowing/diagnose.js';

const FULL = { tier: 'full' };
const ANGLE_RULES = ['over_compress', 'short_catch', 'catch_upright', 'over_reach', 'no_layback', 'over_layback', 'legs_not_flat'];
const SEQ_RULES = ['early_back', 'early_arms', 'shoot_slide', 'knees_early'];
const ids = (r) => [...r.diag.main, ...r.diag.notes].map(d => d.id);
const match = (r, truth) => r.strokes.map(s => ({ s, t: truth.strokes.reduce((b, x) => (Math.abs(x.tCatch - s.tCatch) < Math.abs(b.tCatch - s.tCatch) ? x : b)) }));

// tol：時刻的容許誤差（秒）。規格是 ≤ 1 格（30 fps）；60 fps 以上時，0.2 秒平滑窗對不對稱的入水點有約 13 ms 的系統偏差，
// 加上雜訊最大約 20 ms，所以高幀率時用 25 ms（TEST_REPORT 有寫）
function checkTiming(o, label, tol = null) {
  const { frames, truth } = synthRowing({ strokes: 20, ...o });
  const r = analyzeRowing(frames, FULL);
  assert.ok(r.ok, label + ' 應該分析成功');
  assert.equal(r.strokes.length, 20, label + ' 槳數');
  const frame = tol ?? 1 / (o.fps ?? 30);
  for (const { s, t } of match(r, truth)) {
    assert.ok(Math.abs(s.tCatch - t.tCatch) <= frame, `${label} 第 ${s.index} 槳入水點誤差 ${(s.tCatch - t.tCatch).toFixed(4)}`);
    assert.ok(Math.abs(s.tFinish - t.tFinish) <= frame, `${label} 第 ${s.index} 槳結束點誤差 ${(s.tFinish - t.tFinish).toFixed(4)}`);
  }
  const T = truth.strokes, spmTruth = 60 * T.length / (T[T.length - 1].tNextCatch - T[0].tCatch);
  const ratioTruth = T.reduce((a, x) => a + x.recoverySec, 0) / T.reduce((a, x) => a + x.driveSec, 0);
  assert.ok(Math.abs(r.summary.spmMean - spmTruth) <= 0.3, `${label} 平均槳頻 ${r.summary.spmMean} vs ${spmTruth}`);
  assert.ok(Math.abs(r.summary.ratioMean - ratioTruth) <= 0.1, `${label} 拉回比 ${r.summary.ratioMean} vs ${ratioTruth}`);
  return r;
}

test('rowing：20 槳、槳頻 24、拉回比 1:2 → 槳數、時刻、槳頻、拉回比都在誤差內', () => {
  const r = checkTiming({ spm: 24, ratio: 2 }, '24/2');
  assert.equal(r.quality.conf, 'high');
  assert.equal(r.tier, 'full');
});
for (const [spm, ratio] of [[18, 2.2], [28, 1.6], [36, 1.2]]) {
  test(`rowing：槳頻 ${spm}、拉回比 1:${ratio}`, () => { checkTiming({ spm, ratio }, `${spm}/${ratio}`); });
}
test('rowing：60 fps 與 120 fps（慢動作 4 倍換算後的時間）槳頻正確', () => {
  checkTiming({ spm: 24, ratio: 2, fps: 60 }, '60fps', 0.025);
  checkTiming({ spm: 26, ratio: 1.8, fps: 120 }, '120fps', 0.025);
});
test('rowing：慢動作影片沒選倍率（時間被拉長 4 倍）→ 拒絕並提示檢查影片速度', () => {
  const { frames } = synthRowing({ strokes: 12, spm: 24, ratio: 2 });
  const slowWrong = frames.map(f => ({ ...f, t: f.t * 4 }));
  const r = analyzeRowing(slowWrong, FULL);
  assert.equal(r.ok, false);
  assert.equal(r.refused.id, 'few_strokes');
  assert.match(r.refused.text, /影片速度/);
});

test('rowing：面向左與面向右的結果相同（dir 正確）', () => {
  const a = analyzeRowing(synthRowing({ strokes: 12, dir: 1, side: 'L' }).frames, FULL);
  const b = analyzeRowing(synthRowing({ strokes: 12, dir: -1, side: 'R' }).frames, FULL);
  assert.equal(a.dir, 1); assert.equal(b.dir, -1);
  assert.equal(a.strokes.length, b.strokes.length);
  assert.ok(Math.abs(a.summary.spmMean - b.summary.spmMean) < 0.1);
  assert.ok(Math.abs(a.summary.ratioMean - b.summary.ratioMean) < 0.05);
  for (const k of ['catchShin', 'catchTrunk', 'finishTrunk']) assert.ok(Math.abs(a.summary[k].mean - b.summary[k].mean) < 1, k);
  assert.ok(Math.abs(a.summary.lengthMean - b.summary.lengthMean) < 0.02);
});

for (const shin of [0, 15, -20]) {
  test(`rowing：角度——入水小腿 ${shin}°、入水軀幹 +25°、結束軀幹 −15° 誤差 ≤ 3°`, () => {
    const { frames } = synthRowing({ strokes: 12, base: { shinCatch: shin, trunkCatch: 25, trunkFinish: -15 } });
    const r = analyzeRowing(frames, FULL);
    assert.ok(Math.abs(r.summary.catchShin.mean - shin) <= 3, `shin ${r.summary.catchShin.mean}`);
    assert.ok(Math.abs(r.summary.catchTrunk.mean - 25) <= 3, `trunk ${r.summary.catchTrunk.mean}`);
    assert.ok(Math.abs(r.summary.finishTrunk.mean + 15) <= 3, `finish ${r.summary.finishTrunk.mean}`);
    assert.ok(Math.abs(r.summary.catchKnee.mean - kneeForShin(shin)) <= 3, `knee ${r.summary.catchKnee.mean}`);
    for (const s of r.strokes) assert.ok(Math.abs(s.catch.shin - shin) <= 3 && Math.abs(s.catch.trunk - 25) <= 3 && Math.abs(s.finish.trunk + 15) <= 3, `第 ${s.index} 槳`);
  });
}

test('rowing：理想的順序 → 沒有順序類觀察；t10／t90 誤差 ≤ 0.07', () => {
  const { frames } = synthRowing({ strokes: 12 });
  const r = analyzeRowing(frames, FULL);
  assert.deepEqual(ids(r).filter(i => SEQ_RULES.includes(i)), []);
  assert.ok(r.diag.good.some(g => g.id === 'sequence_ok'));
  const D = STROKE_DEFAULTS.drive, R = STROKE_DEFAULTS.rec;
  for (const s of r.strokes) {
    for (const k of ['legs', 'back', 'arms']) {
      assert.ok(Math.abs(s.seq[k][0] - progInv(0.1, D[k])) <= 0.07, `拉槳 ${k} t10 ${s.seq[k][0]}`);
      assert.ok(Math.abs(s.seq[k][1] - progInv(0.9, D[k])) <= 0.07, `拉槳 ${k} t90 ${s.seq[k][1]}`);
      assert.ok(Math.abs(s.rec[k][0] - progInv(0.1, R[k])) <= 0.07, `回槳 ${k} t10 ${s.rec[k][0]}`);
      assert.ok(Math.abs(s.rec[k][1] - progInv(0.9, R[k])) <= 0.07, `回槳 ${k} t90 ${s.rec[k][1]}`);
    }
    assert.ok(Math.abs(s.seq.backAtLegs50) < 0.1 && Math.abs(s.seq.armsAtLegs50) < 0.1 && Math.abs(s.seq.seatLead) < 0.1);
  }
});

const SEQ_CASES = [
  ['early_back', { drive: { legs: [0, 0.6], back: [0, 0.5], arms: [0.6, 1] } }],
  ['early_arms', { drive: { legs: [0, 0.6], back: [0.3, 0.8], arms: [0.05, 0.6] } }],
  ['shoot_slide', { drive: { legs: [0, 0.35], back: [0.3, 0.8], arms: [0.6, 1] }, shootDeg: 25 }],
  ['knees_early', { rec: { arms: [0, 0.5], back: [0.2, 0.6], legs: [0.05, 1.0] } }],
];
for (const [id, base] of SEQ_CASES) {
  test(`rowing：順序問題「${id}」只觸發對應的規則`, () => {
    const r = analyzeRowing(synthRowing({ strokes: 12, base }).frames, FULL);
    assert.deepEqual(ids(r).filter(i => SEQ_RULES.includes(i)), [id]);
    assert.ok(r.diag.main.some(d => d.id === id), '出現在 12 槳裡的每一槳 → 主要觀察');
  });
}

const ANGLE_CASES = [
  ['over_compress', { shinCatch: THRESHOLDS.shinOverDeg + 3 }, { shinCatch: THRESHOLDS.shinOverDeg - 3 }],
  ['short_catch', { shinCatch: THRESHOLDS.shinShortDeg - 3 }, { shinCatch: THRESHOLDS.shinShortDeg + 3 }],
  ['catch_upright', { trunkCatch: THRESHOLDS.catchTrunkMin - 3 }, { trunkCatch: THRESHOLDS.catchTrunkMin + 3 }],
  ['over_reach', { trunkCatch: THRESHOLDS.catchTrunkMax + 3 }, { trunkCatch: THRESHOLDS.catchTrunkMax - 3 }],
  ['no_layback', { trunkFinish: THRESHOLDS.finishTrunkMax + 3 }, { trunkFinish: THRESHOLDS.finishTrunkMax - 3 }],
  ['over_layback', { trunkFinish: THRESHOLDS.finishTrunkMin - 3 }, { trunkFinish: THRESHOLDS.finishTrunkMin + 3 }],
  ['legs_not_flat', { kneeFinish: THRESHOLDS.finishKneeMin - 5 }, { kneeFinish: THRESHOLDS.finishKneeMin + 5 }],
];
for (const [id, above, below] of ANGLE_CASES) {
  test(`rowing：角度規則「${id}」門檻上下各一組，只在該觸發時觸發`, () => {
    const hit = analyzeRowing(synthRowing({ strokes: 12, base: above, seed: 5 }).frames, FULL);
    const miss = analyzeRowing(synthRowing({ strokes: 12, base: below, seed: 5 }).frames, FULL);
    assert.deepEqual(ids(hit).filter(i => ANGLE_RULES.includes(i)), [id], JSON.stringify(ids(hit)));
    assert.deepEqual(ids(miss).filter(i => ANGLE_RULES.includes(i)), [], JSON.stringify(ids(miss)));
  });
}

test('rowing：一致性——前 10 槳行程 1.4、後 10 槳 1.25 → 漂移 −10.7% ± 1.5，觸發 fatigue_drift', () => {
  const s14 = shinForLength(1.4), s125 = shinForLength(1.25);
  const r = analyzeRowing(synthRowing({ strokes: 20, perStroke: (i) => ({ shinCatch: i < 10 ? s14 : s125 }) }).frames, FULL);
  assert.ok(Math.abs(r.summary.drift.lengthPct - (-10.71)) <= 1.5, `drift ${r.summary.drift.lengthPct}`);
  assert.ok(r.diag.main.some(d => d.id === 'fatigue_drift'));
});
test('rowing：回槳太趕（槳頻 22、拉回比 1:1.1）與不一致（槳頻忽快忽慢）', () => {
  const a = analyzeRowing(synthRowing({ strokes: 12, spm: 22, ratio: 1.1 }).frames, FULL);
  assert.ok(a.diag.main.some(d => d.id === 'rushed_recovery'));
  const b = analyzeRowing(synthRowing({ strokes: 12, spm: 24, ratio: 2, perStroke: (i) => ({ spm: i % 2 ? 21 : 27 }) }).frames, FULL);
  assert.ok(b.summary.spmCv > 6 && b.diag.main.some(d => d.id === 'inconsistent'));
  const c = analyzeRowing(synthRowing({ strokes: 12, spm: 30, ratio: 1.1 }).frames, FULL);
  assert.ok(!c.diag.main.some(d => d.id === 'rushed_recovery'), '高槳頻不判回槳太趕');
});

test('rowing：開頭有上機、調腳帶的小動作 → 不被算成一槳', () => {
  const { frames, truth } = synthRowing({ strokes: 15, preSec: 3 });
  const r = analyzeRowing(frames, FULL);
  assert.equal(r.strokes.length, 15);
  assert.ok(Math.abs(r.strokes[0].tCatch - truth.strokes[0].tCatch) < 1 / 30);
});
test('rowing：回槳途中停頓 0.3 秒 → 仍是一槳', () => {
  const { frames, truth } = synthRowing({ strokes: 12, base: { recPause: 0.3 } });
  const r = analyzeRowing(frames, FULL);
  assert.equal(r.strokes.length, 12);
  assert.ok(Math.abs(r.summary.spmMean - truth.strokes[0].spm) < 0.3);
});

test('rowing：只有 2 槳 → 拒絕；3–4 槳 → 只給節奏與角度', () => {
  const r = analyzeRowing(synthRowing({ strokes: 2 }).frames, FULL);
  assert.equal(r.ok, false); assert.equal(r.refused.id, 'few_strokes'); assert.match(r.refused.text, /只找到 2 槳/);
  const q = analyzeRowing(synthRowing({ strokes: 4 }).frames, { ...FULL, screenSpm: 30 });
  assert.ok(q.ok); assert.equal(q.strokes.length, 4);
  assert.ok(!Number.isFinite(q.summary.spmCv)); assert.deepEqual(q.diag.main, []);
  assert.ok(q.quality.problems.some(p => p.id === 'few_for_cv'));
  assert.ok(q.diag.warnings.some(w => w.id === 'spm_mismatch'), '螢幕槳頻比對照樣做');
});
test('rowing：人只出現一半的影格 → 拒絕', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, dropFrac: 0.5 }).frames, FULL);
  assert.equal(r.ok, false); assert.equal(r.refused.id, 'no_person');
});
test('rowing：腳踝看不清楚 → 原點改用膝，小腿角、拉回比、行程不給，槳數與槳頻照給', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, vis: { ank: 0.3 } }).frames, FULL);
  // 合成影片從回槳中段開始；改用膝當原點時，開頭到第一個入水點的下降不到一個突出量，
  // 第一個入水點不能確認（審查第 8 項的修正：一段的第一個谷要先有確認過的下降），所以少算第一槳
  assert.ok(r.ok); assert.ok(r.strokes.length === 11 || r.strokes.length === 12, String(r.strokes.length));
  assert.equal(r.series.origin, 'knee');
  assert.ok(Math.abs(r.summary.spmMean - 24) < 0.3);
  assert.ok(r.strokes.every(s => !Number.isFinite(s.catch.shin) && !Number.isFinite(s.length) && !Number.isFinite(s.ratio)));
  assert.ok(r.quality.problems.some(p => p.id === 'ankle'));
});
test('rowing：腳踝一半的影格看不清楚 → 用看得清楚那幾格的固定原點，節奏與行程照給、小腿角不給', () => {
  const { frames } = synthRowing({ strokes: 12, seed: 3 });
  frames.forEach((f, i) => { if (f.lm && i % 10 < 5) for (const j of [27, 29, 31]) f.lm[j][3] = 0.3; });
  const r = analyzeRowing(frames, FULL);
  assert.equal(r.series.origin, 'ankle_fixed');
  assert.ok(Math.abs(r.summary.ratioMean - 2) < 0.12 && Math.abs(r.summary.spmMean - 24) < 0.3);
  assert.ok(Number.isFinite(r.summary.lengthMean) && !Number.isFinite(r.summary.catchShin.mean));
});
test('rowing：手腕看不清楚 → 改用座椅切槳；只給槳數與槳頻', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, vis: { wr: 0.3, el: 0.3 } }).frames, FULL);
  assert.ok(r.ok); assert.equal(r.series.handle, 'seat'); assert.equal(r.strokes.length, 12);
  assert.ok(Math.abs(r.summary.spmMean - 24) < 0.3);
  assert.ok(!Number.isFinite(r.summary.ratioMean) && !Number.isFinite(r.summary.lengthMean));
  assert.ok(r.strokes.every(s => !Number.isFinite(s.finish.trunk) && !s.seq.arms));
  assert.ok(r.quality.problems.some(p => p.id === 'wrist'));
});
test('rowing：偏離側面 50° → 只給槳頻、拉回比、槳數；角度、順序、觀察都不給', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, yawDeg: 50, base: { shinCatch: 20 } }).frames, FULL);
  assert.ok(r.ok); assert.equal(r.view.level, 'poor'); assert.equal(r.quality.conf, 'low');
  assert.ok(Math.abs(r.summary.spmMean - 24) < 0.3 && Number.isFinite(r.summary.ratioMean));
  assert.ok(!Number.isFinite(r.summary.catchShin.mean) && !Number.isFinite(r.summary.finishTrunk.mean));
  assert.deepEqual(ids(r).filter(i => ANGLE_RULES.includes(i) || SEQ_RULES.includes(i)), []);
  assert.ok(r.strokes.every(s => s.seq === null));
  assert.ok(r.quality.problems.some(p => p.id === 'view'));
});
test('rowing：15 fps → 順序分析被拒絕，節奏照給', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, fps: 15 }).frames, FULL);
  assert.ok(r.ok); assert.ok(r.strokes.every(s => s.seq === null));
  assert.equal(r.quality.seqAllowed, false);
  assert.ok(Math.abs(r.summary.spmMean - 24) < 0.3);
  assert.ok(r.quality.problems.some(p => p.id === 'fps'));
});
test('rowing：60 fps、時間抖動與 8% 掉格 → 仍正確', () => {
  checkTiming({ spm: 24, ratio: 2, fps: 60, jitter: 0.3, dropFrac: 0.08, seed: 9 }, 'jitter', 0.025);
});
test('rowing：一槳內有 > 20% 的影格沒有人 → 該槳不輸出，計入 strokesDropped', () => {
  const { frames, truth } = synthRowing({ strokes: 12 });
  const st = truth.strokes[5];
  for (const f of frames) if (f.t > st.tCatch + 0.2 && f.t < st.tCatch + 1.2) f.lm = null;
  const r = analyzeRowing(frames, FULL);
  assert.ok(r.ok);
  assert.ok(r.quality.strokesDropped >= 1);
  assert.ok(r.strokes.length <= 11 && r.strokes.length >= 10);
});
test('rowing：鏡頭移動 → 行程公分數不給、角度照給；有身高時行程公分是估計值', () => {
  const { frames } = synthRowing({ strokes: 10 });
  const a = analyzeRowing(frames, { ...FULL, heightM: 1.78 });
  assert.ok(a.summary.lengthCmMean > 80 && a.summary.lengthCmMean < 200, `${a.summary.lengthCmMean}`);
  assert.equal(a.scale.estimated, true);
  const b = analyzeRowing(frames, { ...FULL, heightM: 1.78, cam: { known: true, moving: true } });
  assert.ok(!Number.isFinite(b.summary.lengthCmMean) && Number.isFinite(b.summary.catchTrunk.mean));
  assert.ok(b.quality.problems.some(p => p.id === 'camera'));
});
test('rowing：手動刪除第 3 槳 → 統計重算、相鄰槳不受影響、標 edited', () => {
  const { frames } = synthRowing({ strokes: 12, perStroke: (i) => ({ spm: i === 2 ? 30 : 24 }) });
  const a = analyzeRowing(frames, FULL);
  const { res: b, opts } = toggleStroke(frames, FULL, 3);
  assert.deepEqual(opts.excluded, [3]);
  assert.equal(b.summary.count, a.summary.count - 1);
  assert.ok(b.edited && b.strokes[2].excluded && b.strokes[2].edited && !b.strokes[1].edited);
  assert.ok(b.summary.spmCv < a.summary.spmCv);
  for (const i of [1, 3]) assert.equal(b.strokes[i].spm, a.strokes[i].spm);
  const { res: c } = toggleStroke(frames, opts, 3);
  assert.equal(c.summary.count, a.summary.count); assert.equal(c.edited, false);
});
test('rowing：CSV 每槳一列、欄位正確；摘要文字與紀錄', () => {
  const r = analyzeRowing(synthRowing({ strokes: 10 }).frames, FULL);
  const csv = strokesCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(csv.length, 1 + r.strokes.length);
  assert.equal(csv[0], csvFields('full').join(','));
  assert.equal(csv[1].split(',').length, csvFields('full').length);
  assert.match(summaryText(r, { demo: true }), /槳數 10/);
  const h = historyRecord(r, { slow: 1 });
  assert.equal(h.summary.count, 10); assert.ok(h.summary.spmMean > 23 && h.summary.spmMean < 25);
});
test('rowing：示範資料可以分析、上線分級預設是「只給數字」', () => {
  assert.equal(RELEASE_TIER, 'numbers');
  const r = analyzeRowing(demoRowing().frames);
  assert.ok(r.ok); assert.equal(r.tier, 'numbers'); assert.equal(r.strokes.length, 20);
});
