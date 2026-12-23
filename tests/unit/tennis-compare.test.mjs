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

// ---------- 審查後補的 ----------
import { verdictLabel, VERDICT_NAME, goalText, issueText, SIGMA0, DIR_SURE } from '../../js/sports/tennis/compare.js';
import { refLines, GOAL_VS_ISSUE } from '../../js/sports/tennis/metrics.js';

test('雜訊門檻用兩邊各自的離散程度：一邊很穩、一邊很亂時，不會被穩的那邊蓋掉（A=[25,30,35]、B=[30,41,90]）', () => {
  const v = verdict(fake([25, 30, 35]), fake([30, 41, 90]), T);
  // 以前把兩邊的離差合併取中位數（5），雜訊門檻只有 10°，差距少了 11° 就判「進步」
  assert.ok(v.code === 'same' || v.maybe, `${v.code} maybe=${v.maybe} M=${v.M}`);
  assert.equal(v.code, 'same');
  assert.ok(v.M > 11 && v.M > NOISE_FLOOR.turn, `M ${v.M}`);
  const sA = Math.max(1.4826 * 5, SIGMA0.turn), sB = Math.max(1.4826 * 11, SIGMA0.turn);
  assert.ok(Math.abs(v.SE - Math.sqrt(sA * sA / 3 + sB * sB / 3)) < 1e-9);
});

test('雜訊門檻的 1.5×SE：兩邊每拍差很多時，差距超過底限但沒超過 1.5×SE →「差不多」', () => {
  const v = verdict(fake([10, 20, 30, 40, 50]), fake([22, 32, 42, 52, 62]), T);
  assert.ok(v.delta >= NOISE_FLOOR.turn, `delta ${v.delta}`);
  assert.ok(v.delta < 1.5 * v.SE, `delta ${v.delta} SE ${v.SE}`);
  assert.equal(v.code, 'same');
  assert.match(v.why, /比平常大/);
  // 兩邊都很穩：底限主導
  const w = verdict(fake([28, 30, 31, 29]), fake([42, 43, 41, 44]), T);
  assert.equal(w.M, NOISE_FLOOR.turn); assert.equal(w.code, 'better');
});

test('離目標的差距：越小越好的指標（膝蓋、前傾、引拍時的非持拍手）方向正確；越大越好也一樣', () => {
  assert.equal(gapOf('knee', 140), 10); assert.equal(gapOf('knee', 120), 0);
  assert.equal(gapOf('lean', 16), 6); assert.equal(gapOf('lean', 4), 0);
  assert.equal(gapOf('offPrep', 25), 15); assert.equal(gapOf('offPrep', 0), 0);
  assert.equal(gapOf('turn', 30), 30); assert.equal(gapOf('turn', 70), 0);
  assert.equal(gapOf('finish', -12), 12); assert.equal(gapOf('offImpact', 5), 0);
  // 結論：膝蓋從 150° 彎到 128° 是進步，反過來是退步
  const K = { metric: 'knee', type: 'forehand' };
  assert.equal(verdict(fake([150, 152, 148, 151], { key: 'knee' }), fake([128, 126, 129, 127], { key: 'knee' }), K).code, 'better');
  assert.equal(verdict(fake([138, 140, 139, 141], { key: 'knee' }), fake([152, 150, 153, 151], { key: 'knee' }), K).code, 'worse');
  const L = { metric: 'lean', type: 'forehand' };
  assert.equal(verdict(fake([25, 24, 26, 23], { key: 'lean' }), fake([12, 11, 13, 12], { key: 'lean' }), L).code, 'better');
});

test('拍攝角度：兩邊都小於 60° 而 toward 不同 → 位置不同；兩邊都大於 60° 時 toward 不看', () => {
  assert.equal(camDiff({ angle: 40, toward: true, right: true }, { angle: 45, toward: false, right: true }).differs, true);
  assert.equal(camDiff({ angle: 40, toward: true, right: true }, { angle: 45, toward: true, right: true }).differs, false);
  assert.equal(camDiff({ angle: 70, toward: true, right: true }, { angle: 75, toward: false, right: true }).differs, false);
  assert.equal(camDiff({ angle: 70, toward: true, right: true }, { angle: 75, toward: true, right: false }).differs, true);
  assert.equal(camDiff({ angle: 20, toward: true, right: true }, { angle: 25, toward: true, right: false }).differs, false, '兩邊都小於 30° 時 right 不看');
});

test('任一邊沒有拍攝角度：對角度敏感的指標加「可能」並提醒；其他指標照常', () => {
  const A = fake([24, 28, 31, 26]), B = fake([58, 63, 55, 61]);
  delete B.cam;
  const c = checkCompat(A, B, T);
  assert.ok(c.ok && c.warnings.some(w => w.code === 'angleUnknown'), JSON.stringify(c.warnings));
  const v = verdict(A, B, T);
  assert.equal(v.code, 'better'); assert.equal(v.maybe, true); assert.equal(v.label, '可能進步');
  const K = { metric: 'knee', type: 'forehand' };
  const kA = fake([150, 152, 148, 151], { key: 'knee' }), kB = fake([128, 126, 129, 127], { key: 'knee' }); delete kB.cam;
  assert.equal(verdict(kA, kB, K).maybe, false);
});

test('範圍型指標從一邊跑到另一邊（太擠 0.50 → 太遠 1.40）：不是「差不多」', () => {
  const mk = (vals) => { const s = fake(vals, { key: 'space' }); for (const x of s.strokes) x.sp = { conf: 'high' }; return s; };
  const v = verdict(mk([0.50, 0.49, 0.51, 0.50]), mk([1.40, 1.41, 1.39, 1.40]), { metric: 'space', type: 'forehand' });
  assert.equal(v.code, 'crossed');
  assert.notEqual(v.label, VERDICT_NAME.same);
  assert.match(v.why, /下方.*上方/);
  // 同一邊、離範圍更遠：退步
  assert.equal(verdict(mk([0.55, 0.56, 0.54, 0.55]), mk([0.30, 0.31, 0.29, 0.30]), { metric: 'space', type: 'forehand' }).code, 'worse');
});

test('結論卡的數字：未達標用目標、另外列出超過問題門檻的拍數；兩條線的定義', () => {
  const v = verdict(fake([24, 28, 40, 50]), fake([58, 63, 55, 61, 66]), T);
  assert.equal(v.badA, 4); assert.equal(v.issueA, 2); assert.equal(v.badB, 2); assert.equal(v.issueB, 0);
  assert.match(v.facts, /目標 ≥ 60°/); assert.match(v.facts, /未達標 4／4 拍 → 2／5 拍/); assert.match(v.facts, /問題門檻（< 35°）2 → 0 拍/);
  assert.equal(goalText('turn'), '≥ 60°'); assert.equal(issueText('turn'), '< 35°');
  assert.deepEqual(refLines('turn'), { goal: [60], issue: [35], band: null });
  assert.deepEqual(refLines('space'), { goal: [], issue: [0.57, 1.33], band: [0.65, 1.25] });
  assert.deepEqual(refLines('xfactor').issue, [], '只供參考的指標沒有問題門檻');
  assert.ok(GOAL_VS_ISSUE.includes('目標') && GOAL_VS_ISSUE.includes('問題門檻'));
});

test('結論的文字：「可能」只加在進步與退步前面；過時的結論另外標示', () => {
  assert.equal(verdictLabel('better', true), '可能進步');
  assert.equal(verdictLabel('worse', true), '可能退步');
  assert.equal(verdictLabel('same', true), '差不多');
  assert.equal(verdictLabel('better', false, true), '進步（拍子改過，結論可能過時）');
});

test('只有一兩拍時，雜訊門檻不會因為 MAD＝0 而壓到底限（實拍：同一拍重跑，轉肩 32.9° 與 45.3°）', () => {
  const v = verdict(fake([32.9]), fake([45.3]), T);
  assert.equal(v.code, 'same', `${v.code} M=${v.M}`);
  assert.ok(v.M >= 1.5 * Math.SQRT2 * SIGMA0.turn - 1e-9);
  // 差很多時仍然是「可能進步」
  assert.equal(verdict(fake([20]), fake([58]), T).label, '可能進步');
});

test('擊球方向一下朝鏡頭、一下背向（分量的中位數接近 0）：toward 不拿來判斷拍攝位置不同', () => {
  const a = { angle: 37, toward: true, right: false, tz: 0.6, tx: -0.52 }, b = { angle: 47, toward: false, right: false, tz: -0.04, tx: -0.15 };
  assert.equal(camDiff(a, b).differs, false);
  assert.equal(camDiff(a, { ...b, tz: -0.5 }).differs, true);
  assert.ok(DIR_SURE > 0 && DIR_SURE < 0.5);
  // 存檔的 cam 有 tz、tx
  const s = sess(analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: [fh(), fh()] })));
  assert.ok(Number.isFinite(s.cam.forehand.tz) && Number.isFinite(s.cam.forehand.tx));
});

test('拍攝位置以「球員面向」為準（整段影片的平均，比每拍的擊球方向穩定）：相差 25° 以上才算不同', async () => {
  const { facingOf } = await import('../../js/sports/tennis/session.js');
  const { FACE_DIFF } = await import('../../js/sports/tennis/compare.js');
  const f = (h) => facingOf(analyzeTennis(makeTennisRaw({ headingDeg: h, strokes: [fh(), fh()] })).S);
  const a = f(20), b = f(70), c = f(25);
  assert.ok(a.r > 0.8);
  assert.ok(Math.abs(((b.deg - a.deg) + 540) % 360 - 180 - 50) < 2, `${a.deg} → ${b.deg}`);
  assert.equal(camDiff(null, null, a, b).differs, true); assert.equal(camDiff(null, null, a, b).why, 'face');
  assert.equal(camDiff(null, null, a, c).differs, false);
  // 面向一致時，擊球方向的 toward 翻過來（實拍重跑會這樣）也不算位置不同
  assert.equal(camDiff({ angle: 40, toward: true, right: false }, { angle: 45, toward: false, right: false }, a, a).differs, false);
  // 跨 ±180° 的角度差
  assert.equal(camDiff(null, null, { deg: 170, r: 0.8 }, { deg: -170, r: 0.8 }).differs, false);
  assert.equal(camDiff(null, null, { deg: 150, r: 0.8 }, { deg: -138, r: 0.8 }).deg, 72);
  // 面向太分散（r 小）時改用擊球方向
  assert.equal(camDiff({ angle: 40, toward: true, right: false }, { angle: 45, toward: false, right: false }, { deg: 0, r: 0.2 }, { deg: 90, r: 0.9 }).why, 'toward');
  assert.equal(FACE_DIFF, 25);
  // 存檔有 face；C7 的 20° 對 70° 用面向判定為不同
  const s = sess(analyzeTennis(makeTennisRaw({ headingDeg: 30, strokes: [fh(), fh()] })));
  assert.ok(Number.isFinite(s.face.deg) && s.face.r > 0.8);
});
