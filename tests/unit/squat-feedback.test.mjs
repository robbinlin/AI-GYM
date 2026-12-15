// 深蹲逐下評語（rep-score.js）與即時偵測（live-squat.js）的單元測試。
// 用的是示範用的模擬資料與手寫的指標，所以這裡只證明規則照寫的跑、兩條路徑的結論一致，不是準確度證據。
import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreRep, scoreSet, pointsUpTo, PENALTY, MAX_POINTS } from '../../js/core/rep-score.js';
import { createLiveSquat, replayLive, LIVE_DEFAULTS } from '../../js/core/live-squat.js';
import { THRESHOLDS } from '../../js/core/diagnose.js';
import { makeDemoRaw } from '../../js/core/demo.js';
import { computeResults, repsToCsv, summaryText } from '../../js/core/session.js';

const pose = (o = {}) => ({ thighAtBottom: -5, hipLead: 0.02, trunkRiseEarly: 1, barVsFootMaxFwd: 0.01, ...o });
const good = { level: 'good' }, poor = { level: 'poor' };

// ---------- 逐下評語 ----------
test('評語：深度、同步、路徑都在門檻內 → 100 分、做得好、沒有提示', () => {
  const s = scoreRep({ index: 1, xRange: 0.03 }, pose(), { hasBar: true, view: good });
  assert.equal(s.score, 100);
  assert.equal(s.grade, 'perfect');
  assert.equal(s.points, MAX_POINTS);
  assert.equal(s.cue, null);
  assert.deepEqual(s.judged, ['depth', 'sync', 'path']);
});

test('評語：深度門檻的兩段（接近平行扣少、明顯不夠扣多）', () => {
  const near = scoreRep({ index: 1 }, pose({ thighAtBottom: THRESHOLDS.depthNearDeg + 1 }), { view: good });
  assert.equal(near.grade, 'good');
  assert.equal(near.score, 100 - PENALTY.depth.minor);
  const high = scoreRep({ index: 1 }, pose({ thighAtBottom: THRESHOLDS.depthHighDeg + 1 }), { view: good });
  assert.equal(high.grade, 'fix');
  assert.equal(high.score, 100 - PENALTY.depth.major);
  assert.match(high.cue, /蹲低/);
  const ok = scoreRep({ index: 1 }, pose({ thighAtBottom: THRESHOLDS.depthNearDeg }), { view: good });
  assert.equal(ok.grade, 'perfect', '剛好在門檻上算通過');
});

test('評語：胸髖同步和診斷規則一樣，兩個條件都成立才扣分', () => {
  const T = THRESHOLDS;
  const both = scoreRep({ index: 1 }, pose({ hipLead: T.hipLead + 0.05, trunkRiseEarly: T.trunkRiseDeg + 3 }), { view: good });
  assert.equal(both.grade, 'fix');
  assert.equal(both.items.find(i => i.id === 'sync').level, 'major');
  for (const p of [pose({ hipLead: T.hipLead + 0.05 }), pose({ trunkRiseEarly: T.trunkRiseDeg + 3 })]) {
    assert.equal(scoreRep({ index: 1 }, p, { view: good }).grade, 'perfect', '只有一個條件成立不扣分');
  }
});

test('評語：槓鈴路徑只在有槓片時評；擺幅超過門檻扣分', () => {
  const T = THRESHOLDS;
  const no = scoreRep({ index: 1, xRange: 0.5 }, pose(), { hasBar: false, view: good });
  assert.ok(!no.judged.includes('path'));
  const minor = scoreRep({ index: 1, xRange: T.barRangeCm * 1.2 / 100 }, pose(), { hasBar: true, view: good });
  assert.equal(minor.items.find(i => i.id === 'path').level, 'minor');
  const major = scoreRep({ index: 1, xRange: T.barRangeCm * 1.6 / 100 }, pose(), { hasBar: true, view: good });
  assert.equal(major.items.find(i => i.id === 'path').level, 'major');
});

test('評語：拍攝角度偏離側面太多時不評姿勢項目；什麼都沒得評時分數是 null', () => {
  const s = scoreRep({ index: 1, xRange: 0.03 }, pose({ thighAtBottom: 40 }), { hasBar: true, view: poor });
  assert.deepEqual(s.judged, ['path'], '只剩槓鈴路徑');
  const none = scoreRep({ index: 1 }, pose({ thighAtBottom: 40 }), { hasBar: false, view: poor });
  assert.equal(none.score, null);
  assert.equal(none.grade, null);
  assert.equal(scoreRep({ index: 1 }, null, {}).score, null, '沒有姿勢也沒有槓片');
});

test('整組：平均、累計點數、各評語下數、最常被扣的項目', () => {
  const a = scoreRep({ index: 1 }, pose(), { view: good });
  const b = scoreRep({ index: 2 }, pose({ thighAtBottom: 20 }), { view: good });
  const c = scoreRep({ index: 3 }, pose({ thighAtBottom: 20 }), { view: good });
  const n = scoreRep({ index: 4 }, null, {});
  const set = scoreSet([a, b, c, n]);
  assert.equal(set.graded, 3);
  assert.equal(set.total, 4);
  assert.deepEqual(set.count, { perfect: 1, good: 0, fix: 2 });
  assert.equal(set.points, a.points + b.points + c.points);
  assert.equal(set.maxPoints, 3 * MAX_POINTS);
  assert.equal(set.top.id, 'depth');
  assert.equal(pointsUpTo([a, b, c, n], 1), a.points + b.points);
  assert.equal(scoreSet([n]), null);
});

test('示範資料：結果帶逐下評語，前 3 下做得好、後 2 下因為臀部先抬要調整；CSV 與摘要都有', () => {
  const raw = makeDemoRaw();
  const res = computeResults(raw);
  assert.equal(res.repScores.length, res.reps.length);
  assert.deepEqual(res.repScores.map(s => s.grade), ['perfect', 'perfect', 'perfect', 'fix', 'fix']);
  assert.match(res.repScores[4].cue, /胸口和臀部/);
  assert.equal(res.setScore.graded, 5);
  // 逐下評語和整組診斷不能互相矛盾：有被扣同步分的下數，診斷裡要有對應的問題
  const hips = res.diag.main.find(i => i.id === 'hips_first');
  assert.deepEqual(hips.reps, res.repScores.filter(s => s.items.some(i => i.id === 'sync' && i.penalty > 0)).map(s => s.index), '被扣同步分的下數要和診斷列的下數相同');
  const csv = repsToCsv(res);
  assert.match(csv, /form_score,form_grade,form_cue/);
  assert.match(summaryText(res, {}), /動作評語/);
});

test('非深蹲動作不給逐下評語', () => {
  const raw = makeDemoRaw();
  raw.settings.exercise = 'bench';
  const res = computeResults(raw);
  assert.equal(res.repScores, null);
  assert.equal(res.setScore, null);
});

// ---------- 即時偵測 ----------
test('即時：重播示範資料數到 5 下，評語和離線分析的姿勢項目一致', () => {
  const raw = makeDemoRaw();
  const off = computeResults({ ...raw, bar: null });      // 即時模式沒有槓片，和「只有姿勢」的離線結果比
  const live = replayLive(raw.frames);
  assert.equal(live.reps.length, 5);
  assert.deepEqual(live.reps.map(r => r.score.grade), off.repScores.map(s => s.grade));
  for (let i = 0; i < 5; i++) {
    assert.ok(Math.abs(live.reps[i].metrics.thighAtBottom - off.poseReps[i].thighAtBottom) <= 3, `第 ${i + 1} 下的最低點大腿角要接近離線值`);
    assert.ok(Math.abs(live.reps[i].tBottom - off.reps[i].tStart) <= 0.25, `第 ${i + 1} 下的最低點時間`);
  }
  const types = live.events.map(e => e.type);
  assert.equal(types[0] === 'view' || types[0] === 'ready', true);
  assert.equal(types.filter(t => t === 'ready').length, 1);
  assert.equal(types.filter(t => t === 'down').length, 5);
  assert.equal(types.filter(t => t === 'depth').length, 5, '示範的每一下都蹲過平行');
  assert.equal(types.filter(t => t === 'bottom').length, 5);
});

test('即時：每秒 10 格也數得到 5 下（手機上跑不快時）', () => {
  const raw = makeDemoRaw();
  const live = replayLive(raw.frames.filter((_, i) => i % 3 === 0));
  assert.equal(live.reps.length, 5);
});

// 手寫的側面骨架：膝角照給定的曲線走
function sideFrames(kneeAt, dur, fps = 30) {
  const frames = [];
  for (let i = 0; i < dur * fps; i++) {
    const t = i / fps, k = kneeAt(t) * Math.PI / 180;
    // 踝固定；小腿前傾 = (180−膝角)×0.35；大腿由膝角決定；軀幹直立
    const shin = (Math.PI - k) * 0.35;
    const ank = [300, 600], kn = [ank[0] + 120 * Math.sin(shin), ank[1] - 120 * Math.cos(shin)];
    const th = Math.PI - k - shin;                          // 大腿相對垂直線往後的角度
    const hip = [kn[0] - 120 * Math.sin(th), kn[1] - 120 * Math.cos(th)];
    const sh = [hip[0] + 20, hip[1] - 150];
    const lm = new Array(33).fill(null).map(() => [sh[0], sh[1], 0, 0.9]);
    const put = (r, l, p) => { lm[r] = [p[0], p[1], -0.1, 0.95]; lm[l] = [p[0] + 4, p[1] - 3, 0.1, 0.5]; };
    put(12, 11, sh); put(24, 23, hip); put(26, 25, kn); put(28, 27, ank); put(30, 29, [ank[0] - 15, ank[1] + 20]); put(32, 31, [ank[0] + 60, ank[1] + 22]);
    lm[0] = [sh[0] + 30, sh[1] - 60, 0, 0.9]; lm[8] = [sh[0] + 5, sh[1] - 60, -0.1, 0.9]; lm[7] = [sh[0] + 9, sh[1] - 62, 0.1, 0.5];
    frames.push({ t, lm, world: null });
  }
  return frames;
}
const repCurve = (bottom, t0 = 1, down = 1, up = 1) => t => {
  const u = t < t0 ? 0 : t < t0 + down ? (t - t0) / down : t < t0 + down + up ? 1 - (t - t0 - down) / up : 0;
  return 175 - (175 - bottom) * (0.5 - 0.5 * Math.cos(Math.PI * u));
};

test('即時：只彎一點點（膝角沒有低於門檻）不算一下', () => {
  const live = replayLive(sideFrames(repCurve(LIVE_DEFAULTS.minRepKnee + 8), 4));
  assert.equal(live.reps.length, 0);
});

test('即時：蹲下去沒站直不算；站直後才算完成', () => {
  const d = createLiveSquat();
  const frames = sideFrames(repCurve(70, 1, 1, 1), 4);
  let done = null;
  for (const f of frames) for (const e of d.push(f)) if (e.type === 'rep') done = e.t;
  assert.ok(done > 2.6 && done < 3.1, `站直的時間約 2.9 秒，得到 ${done}`);
  // 起身到一半就結束的片段：不算
  assert.equal(replayLive(frames.filter(f => f.t < 2.5)).reps.length, 0);
});

test('即時：底部彈一下仍是同一下', () => {
  const base = repCurve(70, 1, 1, 1.4);
  const bounce = t => base(t) + (t > 2.05 && t < 2.45 ? 22 * Math.sin((t - 2.05) / 0.4 * Math.PI) : 0);
  assert.equal(replayLive(sideFrames(bounce, 5)).reps.length, 1);
});

test('即時：人離開畫面超過 1 秒會回到找人，回來站好後繼續數，不會多算', () => {
  const k = t => (t < 4 ? repCurve(70, 1)(t) : repCurve(70, 7)(t));
  const frames = sideFrames(k, 10).map(f => (f.t > 4.2 && f.t < 5.8 ? { t: f.t, lm: null, world: null } : f));
  const live = replayLive(frames);
  assert.equal(live.reps.length, 2);
  assert.equal(live.events.filter(e => e.type === 'lost').length, 1);
  assert.equal(live.events.filter(e => e.type === 'ready').length, 2);
});
