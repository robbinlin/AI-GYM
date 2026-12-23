// 前後對照（規格第 8 節、11.1 的 C 系列）。M0 只有 C8：每個指標的量測格。其餘在 M3 加入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTennisRaw, BAD } from '../../js/sports/tennis/demo.js';
import { analyzeTennis } from '../../js/sports/tennis/session.js';

const fh = (o = {}) => ({ kind: 'forehand', ...o });

// 合成器的設計時間（相對於設計擊球格）：轉肩在 −13…−9 格維持最大（取中間 −11）；膝蓋最彎在 −9 格；
// 收拍最高點直接從合成器輸出的無雜訊姿勢找（持拍手腕比肩中點高最多的那一格）。
function designFinish(raw, k, hand) {
  const c = raw.centers[k], wr = hand === 'L' ? 15 : 16;
  let best = c + 2, top = -Infinity;
  for (let i = c + 2; i <= c + 20; i++) {
    const w = raw.frames[i].world, y = (j) => -w[j][1];   // raw 的世界座標 y 朝下
    const v = y(wr) - (y(11) + y(12)) / 2;
    if (v > top) { top = v; best = i; }
  }
  return best - c;
}

test('C8 量測格：轉肩、膝蓋、收拍與合成器的設計時間差 ≤ 4 格', () => {
  for (const spec of [{ strokes: [fh(), fh(BAD), fh({ turn: 40, knee: 140 })] }, { headingDeg: 130, strokes: [fh(), fh(BAD)] }, { hand: 'L', strokes: [fh(), fh(BAD)] }]) {
    const raw = makeTennisRaw(spec), r = analyzeTennis(raw);
    assert.equal(r.strokes.length, spec.strokes.length);
    r.strokes.forEach((s, k) => {
      const rel = (key) => s.c + s.mf[key] - raw.centers[k];   // 量測格相對於設計擊球格
      assert.ok(Math.abs(rel('turn') - (-11)) <= 4, `轉肩 ${rel('turn')}`);
      assert.ok(Math.abs(rel('knee') - (-9)) <= 4, `膝蓋 ${rel('knee')}`);
      assert.ok(Math.abs(rel('finish') - designFinish(raw, k, spec.hand)) <= 4, `收拍 ${rel('finish')} vs ${designFinish(raw, k, spec.hand)}`);
      for (const key of ['lean', 'offImpact', 'elbow', 'space']) assert.equal(s.mf[key], 0, key);
    });
  }
});

// ---------- M3：代表拍、結論、相容檢查、同步；M5：弱透視投影、動作片段 ----------
import { sessionFromResult } from '../../js/sports/tennis/history.js';
import {
  representative, verdict, checkCompat, camDiff, gapOf, syncRange, anchorFrame, motionFromRes, motionFromClip, makeClip, validateClip,
  fitWeak, project, FIT_JOINTS, bodyHeightPx, clipKeys, NOISE_FLOOR, viewerRes, correctedMotion,
} from '../../js/sports/tennis/compare.js';
import { GOOD } from '../../js/sports/tennis/demo.js';

let seq = 0;
const sess = (res, extra = {}) => sessionFromResult(res, { id: 'S' + (++seq), profileId: 'P1', at: new Date(Date.UTC(2026, 11, 1 + seq)).toISOString(), label: 'x', source: { name: 'x.mp4', fps: 30 }, ...extra });
/** 手工做一筆紀錄：每一拍只給拍型與指標值（純邏輯的檢查用）。 */
function fake(vals, { key = 'turn', type = 'forehand', hand = 'R', algo = 'tn-2', cam = { angle: 30, toward: false, right: true }, partial = [] } = {}) {
  return { id: 'F' + (++seq), profileId: 'P1', hand, algo, cam: { [type]: cam }, source: { fps: 30 }, quality: {}, strokes: vals.map((v, i) => ({ i, key: 100 + i * 75, c: 100 + i * 75, t: i, type, partial: partial.includes(i), m: { [key]: v }, f: {}, sp: null, flags: [] })) };
}
const T = { metric: 'turn', type: 'forehand' };

test('C1 代表拍：選最接近中位數的那一拍；partial 的拍子不會被選', () => {
  const S = fake([30, 45, 52, 62, 70]);
  assert.equal(representative(S, 'forehand', 'turn').m.turn, 52);
  const P = fake([30, 45, 52, 62, 70], { partial: [2] });   // 中位數那拍不完整：剩 30、45、62、70，中位數 53.5 → 62 和 45 差 8.5，62 比較近
  const r = representative(P, 'forehand', 'turn');
  assert.notEqual(r.m.turn, 52);
  assert.equal(r.partial, false);
  // 用真的分析結果：代表拍的值確實是離中位數最近的
  const res = analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: [30, 44, 52, 63, 71].map(turn => fh({ ...GOOD, turn })) }));
  const s = sess(res), rr = representative(s, 'forehand', 'turn');
  const vals = s.strokes.map(x => x.m.turn).sort((a, b) => a - b);
  assert.equal(rr.m.turn, vals[2]);
});

test('C2 結論：之前 4 拍轉肩差、之後 4 拍轉肩好 →「進步」；對調則「退步」', () => {
  const A = fake([24, 28, 31, 26]), B = fake([58, 63, 55, 61]);
  assert.equal(verdict(A, B, T).code, 'better');
  assert.equal(verdict(A, B, T).label, '進步');
  assert.equal(verdict(B, A, T).code, 'worse');
  // 用合成的揮拍（真的跑分析）
  const before = sess(analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: [24, 28, 31, 26].map(turn => fh({ ...GOOD, turn })) })));
  const after = sess(analyzeTennis(makeTennisRaw({ headingDeg: 30, seed: 3, strokes: [52, 58, 47, 61].map(turn => fh({ ...GOOD, turn })) })));
  assert.ok(checkCompat(before, after, T).ok);
  assert.equal(verdict(before, after, T).code, 'better');
  assert.equal(verdict(after, before, T).code, 'worse');
});

test('C3 兩邊差距小於底限 →「差不多」', () => {
  const v = verdict(fake([40, 42, 44, 41]), fake([44, 46, 45, 47]), T);
  assert.equal(v.code, 'same');
  assert.ok(v.M >= NOISE_FLOOR.turn);
  assert.ok(Math.abs(v.delta) < v.M);
});

test('C4 兩邊都達標 →「兩次都在建議範圍內」', () => {
  assert.equal(verdict(fake([62, 66, 70]), fake([75, 80, 72]), T).code, 'bothOk');
});

test('C5 之後只有 2 拍 →「可能進步」', () => {
  const v = verdict(fake([24, 28, 31, 26]), fake([58, 63]), T);
  assert.equal(v.code, 'better');
  assert.equal(v.maybe, true);
  assert.equal(v.label, '可能進步');
  assert.ok(checkCompat(fake([24, 28, 31, 26]), fake([58, 63]), T).warnings.some(w => w.code === 'few'));
});

test('C6 慣用手不同、之後沒有該拍型、指標兩邊都是 null、algo 不同：各自回傳拒絕代碼，不丟例外', () => {
  const A = fake([30, 32, 31]);
  assert.equal(checkCompat(A, fake([60, 62, 61], { hand: 'L' }), T).code, 'hand');
  assert.equal(checkCompat(A, fake([60, 62, 61], { type: 'backhand1' }), T).code, 'type');
  assert.match(checkCompat(A, fake([60, 62, 61], { type: 'backhand1' }), T).message, /單手反拍 3 拍/);
  assert.equal(checkCompat(fake([null, null], { key: 'knee' }), fake([null, null], { key: 'knee' }), T).code, 'nometric');
  assert.equal(checkCompat(A, fake([60, 62, 61], { algo: 'tn-9' }), T).code, 'algo');
  // tn-1 和 tn-2 之間轉肩的定義沒變：可以比
  assert.equal(checkCompat(fake([30, 32, 31], { algo: 'tn-1' }), fake([60, 62, 61]), T).ok, true);
  assert.equal(checkCompat({ ...A, profileId: 'P2' }, fake([60, 62, 61]), T).code, 'profile');
  assert.doesNotThrow(() => checkCompat(null, A, T));
  assert.equal(verdict(fake([null]), fake([null]), T).code, 'unknown');
});

test('C7 球網方向 20° 對 70°：轉肩判定拍攝位置不同、結論「無法判定」；膝蓋仍有結論並帶提醒', () => {
  const A = sess(analyzeTennis(makeTennisRaw({ headingDeg: 20, strokes: [24, 28, 31].map(turn => fh({ ...GOOD, turn, knee: 150 })) })));
  const B = sess(analyzeTennis(makeTennisRaw({ headingDeg: 70, strokes: [62, 65, 68].map(turn => fh({ ...GOOD, turn })) })));
  assert.ok(camDiff(A.cam.forehand, B.cam.forehand).differs, JSON.stringify([A.cam, B.cam]));
  const c = checkCompat(A, B, T);
  assert.ok(c.ok && c.warnings.some(w => w.code === 'angle'));
  assert.equal(verdict(A, B, T).code, 'unknown');
  const K = { metric: 'knee', type: 'forehand' };
  assert.ok(checkCompat(A, B, K).warnings.some(w => w.code === 'angle'));
  assert.notEqual(verdict(A, B, K).code, 'unknown');
});

test('C9 同步：幀率 30 與 60、長度不同、停格點離擊球的格數不同', () => {
  const rA = analyzeTennis(makeTennisRaw({ fps: 30, strokes: [fh(), fh()] }));
  const rB = analyzeTennis(makeTennisRaw({ fps: 60, lead: 70, strokes: [fh(BAD), fh(), fh()] }));
  const mA = motionFromRes(rA, rA.strokes[1]), mB = motionFromRes(rB, rB.strokes[0]);
  const sA = sess(rA).strokes[1], sB = sess(rB).strokes[0];
  for (const anchor of ['metric', 'back', 'hit', 'finish']) {
    const pA = { n: mA.n, anchor: anchorFrame(mA, sA, anchor, 'turn') }, pB = { n: mB.n, anchor: anchorFrame(mB, sB, anchor, 'turn') };
    const { lo, hi } = syncRange([pA, pB]);
    assert.ok(lo <= 0 && hi >= 0);
    for (let k = lo; k <= hi; k++) {
      for (const [m, p] of [[mA, pA], [mB, pB]]) { const i = p.anchor + k; assert.ok(i >= 0 && i <= m.n - 1, `${anchor} k=${k}`); }
      const dA = mA.tv(pA.anchor + k) - mA.tv(pA.anchor), dB = mB.tv(pB.anchor + k) - mB.tv(pB.anchor);
      assert.ok(Math.abs(dA - dB) <= 1 / 60 + 1e-9, `${anchor} k=${k}: ${dA} vs ${dB}`);
    }
  }
  // 停格點的定義：量測的那一格＝c＋量測格；擊球＝c
  assert.equal(anchorFrame(mA, sA, 'hit', 'turn'), mA.c);
  assert.equal(anchorFrame(mA, sA, 'metric', 'turn'), mA.c + sA.f.turn);
  const back = anchorFrame(mA, sA, 'back', 'turn');
  assert.ok(back >= mA.c - 25 && back <= mA.c - 3);
});

test('C10 範圍型指標：gap 與結論（太擠 → 適中）→「進步」', () => {
  assert.equal(gapOf('space', 0.9), 0);
  assert.ok(Math.abs(gapOf('space', 0.4) - 0.25) < 1e-9);
  assert.ok(Math.abs(gapOf('space', 1.5) - 0.25) < 1e-9);
  const mk = (vals) => { const s = fake(vals, { key: 'space' }); for (const x of s.strokes) x.sp = { conf: 'high' }; return s; };
  const v = verdict(mk([0.40, 0.45, 0.42, 0.38]), mk([0.92, 0.88, 1.0, 0.95]), { metric: 'space', type: 'forehand' });
  assert.equal(v.code, 'better');
  // 信心都不是高：無法判定
  const mid = (vals) => { const s = mk(vals); for (const x of s.strokes) x.sp = { conf: 'mid' }; return s; };
  assert.equal(verdict(mid([0.4, 0.45, 0.42]), mid([0.9, 0.92, 0.95]), { metric: 'space', type: 'forehand' }).code, 'unknown');
});

test('C11 弱透視投影：把原本的 3D 關節點投回畫面，12 個點的平均誤差 ≤ 身體高度的 3%', () => {
  for (const spec of [{ headingDeg: 30, strokes: [fh(), fh(BAD)] }, { headingDeg: 90, depthScale: 1.4, strokes: [fh()] }, { hand: 'L', headingDeg: 130, noise: 0.03, strokes: [fh()] }]) {
    const res = analyzeTennis(makeTennisRaw(spec));
    for (const s of res.strokes) for (let i = s.a; i <= s.b; i += 5) {
      const p3 = res.S.world[i], p2 = res.S.img[i], fit = fitWeak(p3, p2);
      const err = FIT_JOINTS.reduce((a, j) => { const q = project(fit, p3[j]); return a + Math.hypot(q[0] - p2[j][0], q[1] - p2[j][1]); }, 0) / FIT_JOINTS.length;
      assert.ok(err <= 0.03 * bodyHeightPx(p2), `${err.toFixed(1)} px vs ${bodyHeightPx(p2).toFixed(0)}`);
    }
  }
});

test('動作片段：編碼、驗證、還原後和原本的關節點一致（毫米、萬分比的量化誤差內）', () => {
  const res = analyzeTennis(makeTennisRaw({ headingDeg: 40, strokes: [fh(), fh({ turn: 30 }), fh()] }));
  const s = sess(res, { source: { name: 'x.mp4', width: 720, height: 1280 } });
  const keys = clipKeys(s, 'forehand', 'turn');
  assert.equal(keys.length, 3);
  assert.equal(keys[0], representative(s, 'forehand', 'turn').key);
  const clip = makeClip(s.id, res, keys, { width: 720, height: 1280 });
  assert.ok(validateClip(clip));
  assert.equal(validateClip({ ...clip, v: 9 }), null);
  assert.equal(validateClip({ ...clip, strokes: [{ ...clip.strokes[0], world: new Int16Array(3) }] }), null);
  const bytes = clip.strokes.reduce((a, x) => a + x.world.byteLength + x.img.byteLength + x.tv.byteLength, 0) / clip.strokes.length;
  assert.ok(bytes < 25000, `每拍 ${bytes} bytes`);
  const st = res.strokes[1], cs = clip.strokes.find(x => x.key === st.key);
  const m1 = motionFromRes(res, st), m2 = motionFromClip(clip, cs);
  assert.equal(m1.n, m2.n); assert.equal(m1.c, m2.c);
  for (let i = 0; i < m1.n; i += 7) for (const j of [0, 12, 16, 24, 28]) {
    for (let d = 0; d < 3; d++) assert.ok(Math.abs(m1.at(i)[j][d] - m2.at(i)[j][d]) <= 0.0006);
    for (let d = 0; d < 2; d++) assert.ok(Math.abs(m1.img(i)[j][d] - m2.img(i)[j][d]) <= 0.1);
    assert.ok(Math.abs(m1.tv(i) - m2.tv(i)) <= 0.0006);
  }
  // 停格點兩邊一樣；矯正版與 3D 視窗用的資料可以從片段重算
  const ss = s.strokes.find(x => x.key === st.key);
  for (const a of ['metric', 'back', 'hit', 'finish']) assert.equal(anchorFrame(m1, ss, a, 'turn'), anchorFrame(m2, ss, a, 'turn'));
  const cor = correctedMotion(m2, ss);
  assert.ok(cor.fix.has('turn'));
  const vr = viewerRes(m2, ss, res.T);
  assert.equal(vr.strokes[0].c, m2.c);
  assert.ok(vr.strokes[0].corMetrics.turn > ss.m.turn + 10);
});
