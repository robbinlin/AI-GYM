// 網球模組的單元測試：用參數已知的合成揮拍檢查「找揮拍、拍型、指標、診斷、矯正」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { rotY, heading, wrapDeg, jointAngle, dist } from '../../js/sports/tennis/vec.js';
import { buildSeries, J } from '../../js/sports/tennis/series.js';
import { makeTennisRaw, demoTennisRaw, GOOD, BAD } from '../../js/sports/tennis/demo.js';
import { analyzeTennis, tennisCsv } from '../../js/sports/tennis/session.js';
import { wristSpeed, MIN_SPEED } from '../../js/sports/tennis/strokes.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 得到 ${a}，預期 ${b} ±${tol}`);
const fh = (o = {}) => ({ kind: 'forehand', ...o });

test('向量：繞鉛直軸旋轉與方位角的正負號一致（從上往下看逆時針為正）', () => {
  const p = rotY([1, 0, 0], [0, 0, 0], 90);
  near(p[0], 0, 1e-9); near(p[2], -1, 1e-9);
  near(heading(p), 90, 1e-9);
  assert.equal(wrapDeg(190), -170); assert.equal(wrapDeg(-190), 170);
  near(jointAngle([1, 0, 0], [0, 0, 0], [0, 1, 0]), 90, 1e-9);
});

test('序列：座標轉成 y 朝上，缺格用內插補齊並計數', () => {
  const raw = makeTennisRaw({ strokes: [fh()] });
  const yDown = raw.frames[10].world[J.nose][1];
  for (let i = 30; i < 34; i++) { raw.frames[i].world = null; raw.frames[i].lm = null; }
  const S = buildSeries(raw);
  assert.equal(S.n, raw.frames.length);
  assert.ok(yDown < 0 && S.world[10][J.nose][1] > 0, '鼻子應該在骨盆上方');
  assert.ok(S.filled >= 4 && S.filled <= 6, `補了 ${S.filled} 格`);
  assert.equal(S.detected, raw.frames.length - 4);
});

test('找揮拍：3 拍正拍都找到，擊球格和設計值差 3 格以內', () => {
  const raw = makeTennisRaw({ strokes: [fh(), fh(), fh()] });
  const r = analyzeTennis(raw);
  assert.equal(r.strokes.length, 3);
  r.strokes.forEach((s, i) => { near(s.c, raw.centers[i], 3, '擊球格'); assert.equal(s.type, 'forehand'); });
  assert.equal(r.hand, 'R');
});

test('慣用手：左手球員自動判斷為左手，指標和右手版相同', () => {
  const a = analyzeTennis(makeTennisRaw({ strokes: [fh(BAD), fh(BAD)] }));
  const b = analyzeTennis(makeTennisRaw({ hand: 'L', strokes: [fh(BAD), fh(BAD)] }));
  assert.equal(b.hand, 'L'); assert.equal(b.handAuto, true);
  for (const k of ['turn', 'knee', 'lean', 'finish', 'offImpact', 'offPrep']) near(b.strokes[0].metrics[k], a.strokes[0].metrics[k], 0.5, k);
});

test('拍型：正拍、單手反拍、雙手反拍、發球都分得出來（左右手皆是）', () => {
  for (const hand of ['R', 'L']) {
    const r = analyzeTennis(makeTennisRaw({ hand, headingDeg: 40, strokes: [fh(), { kind: 'backhand1' }, { kind: 'backhand2' }, { kind: 'serve' }] }));
    assert.deepEqual(r.strokes.map(s => s.type), ['forehand', 'backhand1', 'backhand2', 'serve'], `慣用手 ${hand}`);
  }
});

test('指標：好的動作和有問題的動作，量出來的數值接近設計值', () => {
  const g = analyzeTennis(makeTennisRaw({ strokes: [fh(), fh()] })).strokes[0].metrics;
  const b = analyzeTennis(makeTennisRaw({ strokes: [fh(BAD), fh(BAD)] })).strokes[0].metrics;
  // 轉肩的設計值是「引拍轉了幾度」再加上擊球時多轉的 8°；擊球格早 1–2 格會少量幾度
  near(g.turn, GOOD.turn + 8, 14, '轉肩（好）'); near(b.turn, BAD.turn + 8, 8, '轉肩（差）');
  near(g.knee, GOOD.knee, 4, '膝蓋（好）'); near(b.knee, BAD.knee, 4, '膝蓋（差）');
  near(g.lean, GOOD.lean, 3, '前傾（好）'); near(b.lean, BAD.lean, 4, '前傾（差）');
  assert.ok(g.finish > 5 && b.finish < 0, `收拍 ${g.finish} / ${b.finish}`);
  assert.ok(g.offImpact > 0 && b.offImpact < -10, `非持拍手擊球 ${g.offImpact} / ${b.offImpact}`);
  assert.ok(g.offPrep < 10 && b.offPrep > 20, `非持拍手引拍 ${g.offPrep} / ${b.offPrep}`);
});

test('拍攝方向：同一個動作從側面、背後、斜角看，指標都一樣', () => {
  const base = analyzeTennis(makeTennisRaw({ headingDeg: 0, strokes: [fh(BAD), fh()] }));
  for (const h of [90, 135, 250]) {
    const r = analyzeTennis(makeTennisRaw({ headingDeg: h, strokes: [fh(BAD), fh()] }));
    for (const k of ['turn', 'knee', 'lean', 'finish', 'offImpact', 'offPrep', 'xfactor']) near(r.strokes[0].metrics[k], base.strokes[0].metrics[k], 0.5, `${k}@${h}`);
  }
  assert.equal(base.view, 'side');
  assert.equal(analyzeTennis(makeTennisRaw({ headingDeg: 90, strokes: [fh(), fh()] })).view, 'frontback');
});

test('診斷：出現 2 拍以上才是主要問題，只有 1 拍列為參考', () => {
  const r = analyzeTennis(makeTennisRaw({ strokes: [fh(), fh({ knee: 150 }), fh({ knee: 150, lean: 24 })] }));
  assert.deepEqual(r.diag.main.map(i => i.key), ['knee']);
  assert.deepEqual(r.diag.main[0].strokes, [1, 2]);
  assert.deepEqual(r.diag.minor.map(i => i.key), ['lean']);
  assert.equal(r.diag.best, 0);
  assert.equal(r.diag.worst, 2);
  assert.ok(r.diag.good.some(g => g.key === 'turn'));
  assert.ok(r.diag.main[0].text.includes('第 2 拍') && r.diag.main[0].drill.length > 5);
});

test('診斷：反拍不套用正拍專用的指標', () => {
  const r = analyzeTennis(makeTennisRaw({ strokes: [{ kind: 'backhand1' }, { kind: 'backhand1' }] }));
  for (const s of r.strokes) { assert.equal(s.metrics.offImpact, null); assert.equal(s.metrics.offPrep, null); assert.equal(s.metrics.turn, null); assert.ok(s.metrics.knee > 0); }
});

test('矯正版：超標的項目回到目標範圍，沒問題的項目幾乎不變', () => {
  const r = analyzeTennis(makeTennisRaw({ strokes: [fh(BAD), fh(BAD)] }));
  const s = r.strokes[0], m = s.corMetrics;
  assert.deepEqual(new Set(s.fix), new Set(['turn', 'knee', 'lean', 'finish', 'offImpact', 'offPrep']));
  assert.ok(m.turn >= 55, `轉肩 ${m.turn}`); assert.ok(m.knee <= 132, `膝蓋 ${m.knee}`); assert.ok(m.lean <= 10, `前傾 ${m.lean}`);
  assert.ok(m.finish > 0, `收拍 ${m.finish}`); assert.ok(m.offImpact >= 0, `非持拍手 ${m.offImpact}`); assert.ok(m.offPrep <= 12, `引拍手 ${m.offPrep}`);
  const g = analyzeTennis(makeTennisRaw({ strokes: [fh(), fh()] })).strokes[0];
  assert.equal(g.fix.length, 0);
  for (const k of ['turn', 'knee', 'lean', 'finish']) near(g.corMetrics[k], g.metrics[k], 1e-6, k);
});

test('矯正版：彎膝之後大腿、小腿長度不變，腳踝留在原地', () => {
  const r = analyzeTennis(makeTennisRaw({ strokes: [fh({ knee: 152 }), fh({ knee: 152 })] }));
  const s = r.strokes[0];
  for (const i of [s.c - 20, s.c - 9, s.c]) {
    const a = r.at(i), b = s.cor(i);
    for (const [h, k, an] of [[J.lHip, J.lKnee, J.lAnk], [J.rHip, J.rKnee, J.rAnk]]) {
      near(dist(b[h], b[k]), dist(a[h], a[k]), 0.012, '大腿長');
      near(dist(b[k], b[an]), dist(a[k], a[an]), 0.012, '小腿長');
      near(dist(b[an], a[an]), 0, 1e-9, '腳踝');
    }
  }
  assert.ok(s.cor(s.c - 9)[J.lHip][1] < r.at(s.c - 9)[J.lHip][1] - 0.08, '髖部要下降');
});

test('雜訊：關節加上 ±1.5 cm 的抖動，仍然找到同樣的拍數與主要問題', () => {
  const spec = { strokes: [fh(BAD), fh(), fh(BAD)], noise: 0.03, seed: 11 };
  const r = analyzeTennis(makeTennisRaw(spec));
  assert.equal(r.strokes.length, 3);
  assert.ok(r.diag.main.some(i => i.key === 'knee') && r.diag.main.some(i => i.key === 'turn'), r.diag.main.map(i => i.key).join());
});

test('沒有人或沒有揮拍：回報原因，不會當掉', () => {
  const raw = makeTennisRaw({ strokes: [fh()] });
  const empty = { ...raw, frames: raw.frames.map(f => ({ ...f, lm: null, world: null })) };
  const a = analyzeTennis(empty);
  assert.equal(a.ok, false); assert.equal(a.reason, 'no_person');
  const still = { ...raw, frames: raw.frames.map(f => ({ ...f, lm: raw.frames[0].lm, world: raw.frames[0].world })) };
  const b = analyzeTennis(still);
  assert.equal(b.ok, false); assert.equal(b.reason, 'no_stroke');
});

test('手動修正：可以改拍型、指定慣用手、微調擊球格', () => {
  const raw = makeTennisRaw({ strokes: [fh(), fh()] });
  const r0 = analyzeTennis(raw, { hand: 'R' });
  const r = analyzeTennis(raw, { types: { [r0.strokes[1].key]: 'backhand2' }, shift: { [r0.strokes[0].key]: 2 }, hand: 'R' });
  assert.equal(r.strokes[1].type, 'backhand2'); assert.equal(r.strokes[1].typeAuto, 'forehand');
  assert.equal(r.strokes[1].metrics.offImpact, null);
  assert.equal(r.strokes[0].c, r.strokes[0].cAuto + 2);
  assert.equal(r.handAuto, false);
});

test('示範資料與 CSV：5 拍、有主要問題、CSV 每拍一列', () => {
  const r = analyzeTennis(demoTennisRaw());
  assert.equal(r.strokes.length, 5);
  assert.ok(r.diag.main.length >= 2 && r.diag.main.length <= 4);
  assert.ok(r.summary[0].includes('5 拍'));
  const csv = tennisCsv(r).split('\r\n');
  assert.equal(csv.length, 6);
  assert.ok(csv[0].includes('引拍轉肩'));
});

test('手動修正：可以移除多出來的拍子、在指定的格補一拍', () => {
  const raw = makeTennisRaw({ strokes: [fh(), fh(), fh()] });
  const r0 = analyzeTennis(raw, { hand: 'R' });
  assert.equal(r0.strokes.length, 3);
  const k1 = r0.strokes[1].key;
  const r1 = analyzeTennis(raw, { hand: 'R', skip: [k1], types: { [r0.strokes[2].key]: 'backhand1' } });
  assert.equal(r1.strokes.length, 2);
  assert.deepEqual(r1.strokes.map(s => s.key), [r0.strokes[0].key, r0.strokes[2].key]);
  assert.equal(r1.strokes[1].type, 'backhand1', '移除中間一拍後，後面那拍的手動拍型還在');
  const r2 = analyzeTennis(raw, { hand: 'R', skip: [k1], add: [k1 + 1] });
  assert.equal(r2.strokes.length, 3);
  assert.equal(r2.strokes[1].manual, true); assert.equal(r2.strokes[1].c, k1 + 1);
  const r3 = analyzeTennis(raw, { hand: 'R', add: [k1 + 3] });
  assert.equal(r3.strokes.length, 3, '離現有的拍子太近的不重複加');
  const r4 = analyzeTennis(raw, { hand: 'R', skip: r0.strokes.map(s => s.key) });
  assert.equal(r4.ok, false);
});

test('找揮拍：手腕在一兩格內跳一下（偵測雜訊）不算一拍', () => {
  const raw = makeTennisRaw({ strokes: [fh(), fh()], gap: 170 });
  const base = analyzeTennis(raw, { hand: 'R' });
  assert.equal(base.strokes.length, 2);
  // 在兩拍中間、站著不動的地方，讓右手腕瞬間跳開 60 公分再跳回來
  const c0 = Math.round((base.strokes[0].c + base.strokes[1].c) / 2);
  const mid = Math.round(c0 * raw.fps / 30);
  const frames = raw.frames.map((f, i) => (Math.abs(i - mid) <= 1 ? { ...f, world: f.world.map((p, j) => (j === 16 ? [p[0] + 0.6, p[1], p[2]] : p)) } : f));
  const noisy = { ...raw, frames };
  const S = buildSeries(noisy), sp = wristSpeed(S, J.rWr);
  let peak = 0; for (let i = c0 - 8; i <= c0 + 8; i++) peak = Math.max(peak, sp[i]);
  assert.ok(peak > MIN_SPEED, `這個跳動的速度（${peak.toFixed(1)} m/s）要超過門檻，測試才有意義`);
  assert.equal(analyzeTennis(noisy, { hand: 'R' }).strokes.length, 2);
});
