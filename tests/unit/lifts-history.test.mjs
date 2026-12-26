// 重量訓練的個人歷史與兩次對照（docs/SPORTS_SCIENCE_SPEC.md A.1）：舊的負荷–速度紀錄照樣讀得進來、新的一組用同一個 id 另存完整摘要、
// 骨架片段只留最近 20 組、對照的數字表（深蹲有暫定門檻的兩項用網球的五種結論、硬舉一律中性）。
// Node 裡沒有 localStorage：js/app/store.js 會退回記憶體，createStore 用 memoryStorage。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from '../../js/app/shared/progress-store.js';
import { createLiftHistory, makeRepClip, clipFrames, validateSet, repValues, CLIP_JOINTS, CLIP_KEEP } from '../../js/app/lift-history.js';
import { compareRows } from '../../js/app/lift-compare.js';
import { loadHistory, addHistory } from '../../js/app/store.js';
import { computeResults } from '../../js/core/session.js';
import { makeDemoRaw } from '../../js/core/demo.js';
import { fitLoadVelocity } from '../../js/core/lvp.js';
import { NEUTRAL_NAME, VERDICT_NAME } from '../../js/sports/shared/compare.js';

const demo = (() => { const raw = makeDemoRaw(); return { raw, res: computeResults(raw) }; })();

test('舊的負荷–速度紀錄：照樣出現在同一個列表、照樣畫得出曲線（舊格式一筆都不改）', () => {
  addHistory({ id: 'oldA1', ts: 1700000000000, exercise: 'squat', loadKg: 60, bestMv: 1.02, reps: 5, lossPct: 10 });
  addHistory({ id: 'oldA2', ts: 1700000100000, exercise: 'squat', loadKg: 90, bestMv: 0.74, reps: 5, lossPct: 12 });
  const before = JSON.stringify(loadHistory());
  const H = createLiftHistory({ storage: memoryStorage() });
  const list = H.list('squat');
  assert.deepEqual(list.filter(e => e.id.startsWith('oldA')).map(e => [e.loadKg, e.bestMv, e.rich]), [[60, 1.02, null], [90, 0.74, null]]);
  const fit = fitLoadVelocity(loadHistory().filter(e => e.exercise === 'squat').map(e => ({ load: e.loadKg, v: e.bestMv })), 0.3);
  assert.ok(fit && !fit.invalid && fit.n >= 2);
  assert.equal(JSON.stringify(loadHistory()), before, '讀列表不改舊資料');
});

test('存一組：舊格式照寫（曲線用），完整摘要用同一個 id 另存；刪除兩邊都刪', () => {
  const H = createLiftHistory({ storage: memoryStorage() });
  const { res, raw } = demo;
  const clip = makeRepClip(raw, res, res.reps[0]);
  const r = H.save({ exercise: 'squat', loadKg: 100, bestMv: 0.79, reps: 5, lossPct: 39, repVals: repValues(res), clip, sci: { e1rm: 160, e1rmHalf95: 12, pMean: 749, pMeanErr: 34 }, view: { yawDeg: 3, side: 'L' } });
  assert.equal(r.rich.ok, true);
  const legacy = loadHistory().find(e => e.id === r.id);
  assert.deepEqual(Object.keys(legacy).sort(), ['bestMv', 'exercise', 'id', 'lossPct', 'reps', 'ts', 'loadKg'].sort(), '舊格式只有原本的欄位');
  const item = H.list('squat').find(e => e.id === r.id);
  assert.ok(item.rich?.hasClip);
  const rec = H.get(r.id);
  assert.equal(rec.sci.e1rm, 160);
  assert.ok(!JSON.stringify(rec).includes('bodyMass'), '完整摘要裡沒有體重');
  H.remove(r.id);
  assert.ok(!loadHistory().some(e => e.id === r.id));
  assert.equal(H.get(r.id), null);
});

test('骨架片段：只存關節點的整數座標與時間，讀回來畫得出骨架；錨點在片段裡', () => {
  const { res, raw } = demo;
  const rep = res.reps[2];
  const c = makeRepClip(raw, res, rep);
  assert.ok(c.frames.length > 10);
  assert.ok(c.frames.every(f => f.length === 1 || f.length === 1 + CLIP_JOINTS.length * 2));
  assert.ok(c.frames.every(f => f.every(Number.isInteger)));
  const fr = clipFrames(c);
  assert.equal(fr.length, c.frames.length);
  const k = c.anchors.bottom;
  const src = raw.frames.find(f => Math.abs(f.t - (raw.frames.find(g => g.t >= (rep.ecc ? rep.ecc.tStart : rep.tStart - 0.3) - 1e-9).t + fr[k].t)) < 1e-3);
  assert.ok(src?.lm, '錨點那一格找得到原始影格');
  for (const j of CLIP_JOINTS) assert.ok(Math.abs(fr[k].lm[j][0] - src.lm[j][0]) <= 0.5 && Math.abs(fr[k].lm[j][1] - src.lm[j][1]) <= 0.5, `關節點 ${j}`);
  assert.ok(c.anchors.lock > c.anchors.bottom);
  assert.equal(validateSet({ exercise: 'squat', loadKg: 100, bestMv: 0.7, repVals: [], clip: c }).ok, true);
  assert.equal(validateSet({ exercise: 'squat', loadKg: 100, bestMv: 0.7, repVals: [], clip: { ...c, anchors: { bottom: 9999, lock: 1 } } }).ok, false, '錨點超出範圍要擋');
  assert.equal(validateSet({ exercise: 'snatch', loadKg: 100, bestMv: 0.7, repVals: [] }).ok, false);
});

test(`片段只留最近 ${CLIP_KEEP} 組，舊的只剩數字`, () => {
  let t = 1_800_000_000_000;
  const H = createLiftHistory({ storage: memoryStorage(), now: () => (t += 1000) });
  const { res, raw } = demo;
  const clip = makeRepClip(raw, res, res.reps[0]);
  const ids = [];
  for (let i = 0; i < CLIP_KEEP + 3; i++) ids.push(H.save({ exercise: 'squat', loadKg: 100, bestMv: 0.79, reps: 5, lossPct: 39, repVals: [], clip }).id);
  const withClip = H.store.list().filter(s => s.hasClip).map(s => s.id);
  assert.equal(withClip.length, CLIP_KEEP);
  assert.ok(ids.slice(0, 3).every(id => !withClip.includes(id)), '最舊的 3 組沒有片段');
  assert.ok(ids.slice(0, 3).every(id => H.get(id)?.bestMv === 0.79), '但數字還在');
});

test('對照的數字表：深蹲的大腿角、槓鈴擺幅用網球的五種結論；速度與硬舉一律中性；拍攝角度差太多時角度項目無法判定', () => {
  const a = Array.from({ length: 5 }, () => ({ mv: 0.70, pv: 1.3, rom: 0.55, dur: 0.8, ecc: 1.3, xRange: 0.12, thigh: 14, trunk: 40 }));
  const b = Array.from({ length: 5 }, () => ({ mv: 0.80, pv: 1.3, rom: 0.55, dur: 0.8, ecc: 1.3, xRange: 0.05, thigh: 2, trunk: 40 }));
  const sq = Object.fromEntries(compareRows(a, b, { exercise: 'squat', yawA: 5, yawB: 8 }).map(r => [r.key, r]));
  const goalWords = new Set(Object.values(VERDICT_NAME)), neutralWords = new Set(Object.values(NEUTRAL_NAME));
  assert.equal(sq.mv.mode, 'neutral'); assert.equal(sq.mv.verdict, '數字變大');
  assert.equal(sq.thigh.mode, 'goal'); assert.ok(goalWords.has(sq.thigh.verdict.replace(/^可能/, '')), sq.thigh.verdict);
  assert.equal(sq.xRange.mode, 'goal');
  const dl = compareRows(a, b, { exercise: 'deadlift', yawA: 5, yawB: 8 });
  assert.ok(dl.every(r => r.mode === 'neutral' && neutralWords.has(r.verdict.replace(/^可能/, ''))), '硬舉只給數字：一律中性');
  const cam = Object.fromEntries(compareRows(a, b, { exercise: 'squat', yawA: 5, yawB: 40 }).map(r => [r.key, r]));
  assert.equal(cam.thigh.code, 'unknown'); assert.equal(cam.trunk.code, 'unknown');
  assert.notEqual(cam.mv.code, 'unknown', '速度不受拍攝角度影響');
});
