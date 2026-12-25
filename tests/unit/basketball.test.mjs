// 籃球投籃（docs/swing-sports/SPEC.md 9.4）：平台登記＋規格 12.2 的 S1–S18（籃球相關的項目）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/basketball/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';
import { makeShotRaw, shotTruth, demoShotRaw } from '../../js/sports/basketball/demo.js';
import { analyzeBasketball, basketballCsv } from '../../js/sports/basketball/session.js';
import { METRIC } from '../../js/sports/basketball/metrics.js';
import { JUDGE_MODE } from '../../js/sports/basketball/diagnose.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);
const run = (spec, opts = {}) => ({ truth: shotTruth(spec), res: analyzeBasketball(makeShotRaw(spec), { view: spec.view || 'side', ...opts }) });

test('basketball：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'basketball');
  assert.equal(getSport('basketball'), manifest);
});

test('S1 找到的次數：1、3、8 球，間隔不等', () => {
  for (const [n, gap] of [[1, 3], [3, [2.6, 3.4, 3]], [8, [2.6, 3.2, 2.8, 3.6, 2.7, 3.0, 2.9, 3]]]) {
    const { res } = run({ fps: 60, noisePx: 1, gap, shots: Array.from({ length: n }, (_, k) => ({ jump: k % 3 === 2 ? 0 : 0.25 })) });
    assert.equal(res.reps.length, n);
  }
});

test('S2 事件時刻：120 fps、phase 四種 → REL、TO、LD 誤差 ≤ 1 格（無雜訊）／≤ 2 格（2 px）', () => {
  for (const noisePx of [0, 2]) for (const phase of [0, 0.25, 0.5, 0.75]) {
    const { res, truth } = run({ fps: 120, phase, noisePx, shots: [{}] });
    const r = res.reps[0], T = truth[0].events, f = 1 / 120, tol = noisePx ? 2 * f : f;
    for (const k of ['REL', 'TO', 'LD']) near(r.events[k].t, T[k], tol, `${noisePx} ${phase} ${k}`);
    // 下沉最低點很平（膝蓋角在最低點附近幾乎不變），容許值加上回報的 ±
    near(r.events.DIP.t, T.DIP, tol + r.events.DIP.pm, `${noisePx} ${phase} DIP`);
    near(r.events.AP.t, T.AP, 2 * tol, 'AP');
  }
});

test('S3 30／60／120 fps：事件誤差隨幀率下降；低於 24 fps 是 fps', () => {
  const e = {};
  for (const fps of [30, 60, 120]) { const { res, truth } = run({ fps, phase: 0.4, shots: [{}] }); e[fps] = Math.abs(res.reps[0].events.REL.t - truth[0].events.REL); }
  assert.ok(e[120] <= e[30] + 1e-9, JSON.stringify(e));
  const { res } = run({ fps: 20, shots: [{}] });
  if (res.reps.length) for (const k of res.metricKeys) { const q = res.reps[0].mq[k]; if (!q.reasons.includes('noJump')) assert.ok(q.reasons.includes('fps'), k); }
});

const PLANE = ['kneeDip', 'spH', 'spElbow', 'relH', 'relKnee', 'armElev', 'trunkREL', 'drift'];
test('S4 畫面量測的指標（側面）：角度 ±2°／±5°；高度、位移 ±0.01／±0.02 倍身高', () => {
  for (const noisePx of [0, 2]) {
    const spec = { fps: 120, noisePx, shots: [{}, { jump: 0.35, relElev: 58 }, { spUp: 0.28, dipDepth: 0.2 }] };
    const { res, truth } = run(spec);
    res.reps.forEach((r, k) => {
      for (const key of PLANE) {
        const q = r.mq[key]; assert.ok(q.raw != null, `${key} ${q.reasons}`);
        const ang = METRIC[key].unit === '°';
        const t = ang ? truth[k][key] : truth[k][key] / (res.U / truth[k].U);
        // 出手高度：地面取起跳前站立時腳的最低點，和答案用的腳跟差一點
        near(q.raw, t, ang ? (noisePx ? 5 : 2) : key === 'relH' ? 0.04 : (noisePx ? 0.02 : 0.01), `np${noisePx} #${k} ${key}`);
      }
    });
  }
});

test('S9 投籃 dtApex：出手在最高點前 80 毫秒到後 60 毫秒、跳高 15–45 公分、60 fps → 誤差 ≤ 20 毫秒；定點投籃回報「沒有離地」', () => {
  for (const dtApex of [-0.08, -0.03, 0.02, 0.06]) for (const jump of [0.15, 0.3, 0.45]) {
    const { res } = run({ fps: 60, phase: 0.3, shots: [{ dtApex, jump }] });
    const q = res.reps[0].mq.dtApex;
    assert.ok(q.raw != null, `${dtApex} ${jump} ${q.reasons}`);
    near(q.raw, dtApex, 0.02, `dtApex ${dtApex} jump ${jump}`);
  }
  const { res } = run({ fps: 60, shots: [{ jump: 0 }] });
  const q = res.reps[0].mq.dtApex;
  assert.equal(q.value, null); assert.deepEqual(q.reasons, ['noJump']);
});

test('S10 一段式與兩段式：SP 的型態標示正確', () => {
  const { res } = run({ fps: 120, shots: [{ hold: 0.15 }, { hold: 0 }] });
  assert.equal(res.reps[0].events.SP.note, null);
  assert.equal(res.reps[1].events.SP.note, 'oneMotion');
});

test('S13 左手（鏡射）：自動判斷正確；指標和右手版差 ≤ 0.5', () => {
  const spec = { fps: 120, shots: [{}, { jump: 0.3 }] };
  const R = analyzeBasketball(makeShotRaw(spec), { view: 'side' }), L = analyzeBasketball(makeShotRaw({ ...spec, hand: 'L' }), { view: 'side' });
  assert.equal(R.hand, 'R'); assert.equal(L.hand, 'L');
  R.reps.forEach((r, k) => { for (const key of R.metricKeys) { const a = r.mq[key].raw; if (a == null) continue; near(L.reps[k].mq[key].raw, a, METRIC[key].unit === '倍身高' ? 0.005 : 0.5, key); } });
});

test('S14 模糊（手速高時可見度 0.3）：用到手的指標回報 hidden，膝蓋不受影響；次數不變', () => {
  const res = analyzeBasketball(makeShotRaw({ fps: 120, shots: [{}, {}], blur: { speed: 3.5, v: 0.3 } }), { view: 'side' });
  assert.equal(res.reps.length, 2);
  for (const r of res.reps) { assert.ok(r.mq.relElbow.reasons.includes('hidden')); assert.notEqual(r.mq.kneeDip.conf, 'low'); }
});

test('S15 手腕在 1–2 格內跳開 0.6 公尺再跳回：不會被當成一球', () => {
  for (const dur of [1 / 120, 2 / 120]) assert.equal(analyzeBasketball(makeShotRaw({ fps: 120, shots: [{}], spikes: [{ joint: 16, t: 0.6, dur, dx: 0.6 }, { joint: 20, t: 0.6, dur, dx: 0.6 }] }), { view: 'side' }).reps.length, 1);
});

test('S16 手動修正與進球標記：移除、補回、移格、進／沒進分組（任一邊 < 5 球不列）', () => {
  const raw = makeShotRaw({ fps: 60, shots: Array.from({ length: 10 }, () => ({})) });
  const a = analyzeBasketball(raw, { view: 'side' });
  assert.equal(a.reps.length, 10);
  const b = analyzeBasketball(raw, { view: 'side', skip: [a.reps[3].key] });
  assert.equal(b.reps.length, 9);
  const c = analyzeBasketball(raw, { view: 'side', skip: [a.reps[3].key], add: [a.reps[3].t] });
  assert.equal(c.reps.length, 10); assert.equal(c.reps[3].manual, true);
  const d = analyzeBasketball(raw, { view: 'side', shift: { [a.reps[0].key]: { REL: 1 } } });
  assert.equal(d.reps[0].events.REL.manual, true);
  const made = Object.fromEntries(a.reps.map((r, i) => [r.key, i < 5]));
  const e = analyzeBasketball(raw, { view: 'side', made });
  assert.equal(e.madeGroups.made, 5); assert.equal(e.madeGroups.miss, 5); assert.equal(e.madeGroups.show, true);
  const f = analyzeBasketball(raw, { view: 'side', made: { [a.reps[0].key]: true } });
  assert.equal(f.madeGroups.show, false);
});

test('S17 JUDGE_MODE＝number：flags 永遠是空的；沒有問題卡；摘要沒有判定用語', () => {
  assert.equal(JUDGE_MODE, 'number');
  const res = analyzeBasketball(demoShotRaw('side'), { view: 'side' });
  assert.equal(res.reps.length, 8);
  for (const r of res.reps) assert.deepEqual(r.flags, []);
  assert.deepEqual(res.diag.cards, []);
  for (const t of res.summary) assert.doesNotMatch(t, /錯誤|不良|應該|不好|問題/);
});

test('S18 CSV：欄位齊全；沒有離地寫「量不到」；進球欄', () => {
  const raw = makeShotRaw({ fps: 60, shots: [{}, { jump: 0 }] });
  const a = analyzeBasketball(raw, { view: 'side' });
  const res = analyzeBasketball(raw, { view: 'side', made: { [a.reps[0].key]: true } });
  const lines = basketballCsv(res).replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /"進球"$/);
  assert.match(lines[1], /"進"$/);
  assert.match(lines[2], /"量不到：沒有離地"/);
  assert.match(lines[1], /"不適用"/);   // 正面才有的手肘外張
});
