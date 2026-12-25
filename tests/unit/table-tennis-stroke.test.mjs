// 桌球功能 C（單人揮拍分析）的純計算測試（規格 8、10.4、10.5 的 C 部分）：合成的多球練習（已知答案）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoSession, decimate } from '../../js/sports/table-tennis/stroke/demo.js';
import { analyzeSession, recompute, addStrokeAt, sessionCsv, STROKE_CSV_FIELDS, MIN_FPS, UNDER_FPS } from '../../js/sports/table-tennis/stroke/session.js';
import { buildSeries } from '../../js/sports/table-tennis/stroke/series.js';
import { findStrokes } from '../../js/sports/table-tennis/stroke/strokes.js';
import { styleOf } from '../../js/sports/table-tennis/stroke/classify.js';
import { buildSeries as tennisSeries } from '../../js/sports/tennis/series.js';

const match = (res, truth, tol = 0.08) => truth.map(tr => res.strokes.filter(s => !s.removed).find(s => Math.abs(s.t - tr.t) <= tol) || null);

test('table-tennis 揮拍：多球練習每一拍都找到，正手／反手與攻球／拉球都對（已知答案）', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { raw, truth } = demoSession({ seed, plan: [{ kind: 'FH', style: 'loop', n: 9 }, { kind: 'BH', style: 'drive', n: 9 }, { kind: 'FH', style: 'drive', n: 6 }, { kind: 'BH', style: 'loop', n: 6 }] });
    const a = analyzeSession(raw);
    assert.equal(a.ok, true);
    const m = match(a.result, truth);
    assert.equal(m.filter(Boolean).length, truth.length, `種子 ${seed} 召回`);
    assert.equal(a.result.count, truth.length, `種子 ${seed} 沒有多的拍`);
    m.forEach((s, k) => {
      assert.equal(s.strokeHand, truth[k].kind, `種子 ${seed} 第 ${k + 1} 拍的正反手`);
      assert.equal(s.style, truth[k].style, `種子 ${seed} 第 ${k + 1} 拍的攻球／拉球（swingAngle ${s.metrics.swingAngle?.toFixed(1)}，dropDepth ${s.metrics.dropDepth?.toFixed(2)}）`);
    });
    assert.equal(a.result.hand, 'R');
  }
});

test('table-tennis 揮拍：已知的膝蓋角度、上身前傾、轉肩大小（誤差範圍內）', () => {
  for (const knee of [125, 140, 155]) {
    const { raw } = demoSession({ seed: 7, knee, lean: 12 });
    const r = analyzeSession(raw).result;
    for (const s of r.strokes) {
      assert.ok(Math.abs(s.metrics.knee - knee) <= 3, `膝蓋 ${s.metrics.knee} vs ${knee}`);
      assert.ok(Math.abs(s.metrics.lean - 12) <= 2, `前傾 ${s.metrics.lean}`);
    }
  }
  const small = analyzeSession(demoSession({ seed: 8, turn: 20 }).raw).result, big = analyzeSession(demoSession({ seed: 8, turn: 60 }).raw).result;
  const avgTurn = (r) => { const v = r.strokes.filter(s => s.strokeHand === 'FH').map(s => s.metrics.turn); return v.reduce((a, b) => a + b, 0) / v.length; };
  assert.ok(avgTurn(big) > avgTurn(small) + 20, `轉肩 ${avgTurn(small).toFixed(1)} → ${avgTurn(big).toFixed(1)}`);
  // 反手不回報轉肩與肩髖扭轉
  assert.ok(small.strokes.filter(s => s.strokeHand === 'BH').every(s => s.metrics.turn == null && s.metrics.xfactor == null));
  // 第 2 拍起才有間隔
  assert.equal(small.strokes[0].metrics.interval, null);
  assert.ok(small.strokes.slice(1).every(s => s.metrics.interval > 0.6 && s.metrics.interval < 1.1));
});

test('table-tennis 揮拍：下半身看不清楚（球桌擋住）時膝蓋不回報；左手持拍', () => {
  const r = analyzeSession(demoSession({ seed: 9, lowVisLegs: true }).raw).result;
  assert.ok(r.strokes.length > 10 && r.strokes.every(s => s.metrics.knee == null && Number.isFinite(s.metrics.wristPeak)));
  const { raw, truth } = demoSession({ seed: 10, hand: 'L' });
  const L = analyzeSession(raw).result;
  assert.equal(L.hand, 'L');
  const m = match(L, truth);
  assert.equal(m.filter(Boolean).length, truth.length);
  m.forEach((s, k) => assert.equal(s.strokeHand, truth[k].kind, `左手第 ${k + 1} 拍`));
});

test('table-tennis 揮拍：幀率 < 30 拒絕、< 50 標「低估」；抽格到 60／30 格的手腕峰值速度', () => {
  const { raw } = demoSession({ seed: 11, fps: 120 });
  const r120 = analyzeSession(raw).result;
  const r60 = analyzeSession(decimate(raw, 2)).result;
  const r30 = analyzeSession(decimate(raw, 4)).result;
  assert.equal(r120.underestimate, false);
  assert.equal(r60.underestimate, false);
  assert.equal(r30.underestimate, true);
  assert.equal(r60.count, r120.count);
  const avg = (r) => r.strokes.reduce((a, s) => a + s.metrics.wristPeak, 0) / r.count;
  assert.ok(Math.abs(avg(r60) / avg(r120) - 1) < 0.05, `60 fps 偏差 ${(avg(r60) / avg(r120) - 1).toFixed(3)}`);
  const low = analyzeSession(decimate(raw, 5));   // 24 fps
  assert.equal(low.ok, false);
  assert.equal(low.reason, 'lowFps');
  assert.match(low.message, /每秒 60 格以上/);
  assert.equal(MIN_FPS, 30); assert.equal(UNDER_FPS, 50);
});

test('table-tennis 揮拍：移除一拍、補一拍、改拍型、穩定度與疲勞的規則', () => {
  const { raw, truth } = demoSession({ seed: 12, plan: [{ kind: 'FH', style: 'loop', n: 18 }] });
  const a = analyzeSession(raw);
  const r = a.result;
  assert.equal(r.count, 18);
  assert.equal(r.stability.FH.enough, true);
  assert.equal(r.stability.BH.enough, false);
  const st = r.stability.FH.metrics.wristPeak;
  assert.ok(st.mean > 0 && st.sd >= 0 && st.cv < 0.2);
  assert.ok(Number.isFinite(st.drift), '前後三分之一各 6 拍 → 有疲勞比較');
  assert.ok(Number.isFinite(r.stability.FH.rhythmCv));
  // 移除一拍
  const removed = r.strokes[3];
  removed.removed = true;
  recompute(r, a.S);
  assert.equal(r.count, 17);
  assert.equal(removed.no, null);
  assert.ok(r.strokes[4].metrics.interval > 1.4, '移除後下一拍的間隔變成兩拍');
  // 補回來（在原本的時間點附近）
  const back = addStrokeAt(r, a.S, truth[3].t + 0.05);
  assert.ok(back && Math.abs(back.t - truth[3].t) < 0.08);
  assert.equal(r.count, 18);
  assert.equal(addStrokeAt(r, a.S, truth[3].t), null, '同一個地方不重複補');
  // 改拍型
  r.strokes[0].handOverride = 'BH';
  recompute(r, a.S);
  assert.equal(r.strokes[0].strokeHand, 'BH');
  assert.equal(r.strokes[0].typeSource, 'manual');
  // 拍數少：前後三分之一不足 5 拍就不給疲勞比較
  const few = analyzeSession(demoSession({ seed: 13, plan: [{ kind: 'FH', style: 'drive', n: 10 }] }).raw).result;
  assert.equal(few.stability.FH.metrics.wristPeak.drift, null);
  assert.ok(Number.isFinite(few.stability.FH.metrics.wristPeak.cv));
});

test('table-tennis 揮拍：CSV 的表頭、檔頭註解、公式字元', () => {
  const r = analyzeSession(demoSession({ seed: 14 }).raw).result;
  const csv = sessionCsv(r, { model: 'full', fileName: '=x.mp4' });
  const lines = csv.slice(1).split('\r\n');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(lines[0], /^# 桌球揮拍分析 algo=tt-1 拍攝幀率=120 分析幀率=60 姿勢模型=full 影片==x\.mp4；/);   // 註解列以 # 開頭，檔名不在儲存格開頭，不會被當成公式
  assert.equal(lines[1], 'Stroke_No,Time_Sec,Hand,Stroke_Type,Type_Source,Wrist_Peak_mps,Swing_Angle_deg,Drop_Depth,Knee_deg,Lean_deg,Turn_deg,XFactor_deg,Elbow_deg,Finish_cm,Interval_s');
  assert.equal(STROKE_CSV_FIELDS.length, 15);
  assert.equal(lines.length - 3, r.count);
  assert.match(lines[2], /^1,[0-9.]+,R,(FH|BH),自動,/);
});

test('table-tennis 揮拍：拍型規則與邊界', () => {
  assert.equal(styleOf({ swingAngle: 45, dropDepth: 0.1 }), 'loop');
  assert.equal(styleOf({ swingAngle: 45, dropDepth: -0.1 }), 'none');
  assert.equal(styleOf({ swingAngle: 20, dropDepth: 0.5 }), 'drive');
  assert.equal(styleOf({ swingAngle: 30, dropDepth: 0.5 }), 'none');
  // 兩拍只隔約 0.8 秒也找得到（網球的 1 秒最小間隔會漏掉一半；合成動作一拍占 0.76 秒，所以不能再短）
  const { raw, truth } = demoSession({ seed: 15, interval: 0.82, plan: [{ kind: 'FH', style: 'drive', n: 14 }] });
  const S = buildSeries(raw);
  assert.equal(findStrokes(S).strokes.length, truth.length);
});

test('table-tennis 揮拍：自己的 buildSeries 在每秒 30 格、5 格平滑時和網球的完全相同（範本沒有分岔）', () => {
  const { raw } = demoSession({ seed: 16, fps: 60, plan: [{ kind: 'FH', style: 'drive', n: 4 }] });
  const a = buildSeries(raw, { fps: 30, smooth: 5 }), b = tennisSeries(raw);
  assert.equal(a.n, b.n);
  assert.deepEqual(a.world, b.world);
  assert.deepEqual(a.img, b.img);
});
