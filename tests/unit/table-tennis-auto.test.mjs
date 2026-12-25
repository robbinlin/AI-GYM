// 桌球功能 B（從擊球聲自動找回合）的模擬測試（規格 10.2）：合成波形連 audioOnsets 一起測，至少 20 個種子。
// 沒有達標的項目照慣例標成「待辦」並把數字寫在測試名稱上，不刪、不放寬。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthWave, simulateOnsets, scoreRallies, scoreKinds } from '../../js/sports/table-tennis/auto/sim.js';
import { analyzeAudio, analyzeOnsets, buildAutoMatch, AUDIO_TT, sizeCheck } from '../../js/sports/table-tennis/auto/index.js';
import { audioOnsets, AUDIO_DEFAULTS } from '../../js/sports/shared/onsets.js';
import { countShots, roughSegments, adaptiveGap, alignRally } from '../../js/sports/table-tennis/auto/rally.js';
import { onsetFeatures } from '../../js/sports/table-tennis/auto/features.js';
import { validateMatch } from '../../js/sports/table-tennis/model.js';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const waves = new Map();
const wave = (seed, o = {}) => { const k = seed + JSON.stringify(o); if (!waves.has(k)) waves.set(k, synthWave(seed, o)); return waves.get(k); };

/** 跑一組設定，回傳彙總。 */
function runSet(o = {}, aOpts = {}) {
  const tot = { truth: 0, det: 0, matched: 0, split: 0, merged: 0, startOk: 0, counted: 0, exact: 0, w1: 0, kN: 0, kOk: 0, usable: 0, levels: {}, perSeed: [] };
  for (const seed of SEEDS) {
    const w = wave(seed, o);
    const a = analyzeAudio(w, aOpts);
    const sc = scoreRallies(w.truth, a.rallies);
    tot.truth += sc.truthN; tot.det += sc.detN; tot.matched += sc.matched; tot.split += sc.split; tot.merged += sc.merged;
    tot.startOk += Math.round(sc.startOk * sc.matched); tot.counted += sc.counted;
    tot.exact += Math.round((sc.exact ?? 0) * sc.counted); tot.w1 += Math.round((sc.within1 ?? 0) * sc.counted);
    if (a.quality.kindsUsable) { const k = scoreKinds(w.events, a.onsets, a.onsets.map(x => x.kind)); tot.kN += k.n; tot.kOk += k.ok; tot.usable++; }
    tot.levels[a.quality.level] = (tot.levels[a.quality.level] || 0) + 1;
    tot.perSeed.push({ seed, n: a.rallies.length, level: a.quality.level, reasons: a.quality.reasons, precision: sc.precision });
  }
  tot.recall = tot.matched / tot.truth; tot.precision = tot.matched / tot.det; tot.splitMerge = (tot.split + tot.merged) / tot.truth;
  tot.start = tot.startOk / tot.matched; tot.exactP = tot.counted ? tot.exact / tot.counted : 0; tot.w1P = tot.counted ? tot.w1 / tot.counted : 0;
  tot.kindAcc = tot.kN ? tot.kOk / tot.kN : 0;
  return tot;
}
const pct = (x) => `${(x * 100).toFixed(1)}%`;

const clean = runSet();
// 第 1 輪審查第 7 項：達標的項目是真的斷言（退步就失敗）；還沒達標的項目一個 todo（規格門檻）＋一個真的「下限」斷言（不准再退步）。
// 哪些是 todo 寫死在這裡，不依結果決定。下限＝第 1 版量到的值往下約 1–2 個百分點（模擬是固定種子，結果每次相同）。
const must = (cond, name, val) => test(`table-tennis 聲音模擬：${name}（${val}）`, () => assert.ok(cond, `${name} 沒有達標：${val}`));
const todo = (name, val, floorCond, floorName) => {
  test.todo(`table-tennis 聲音模擬：${name}（${val}）待辦`);
  test(`table-tennis 聲音模擬：${floorName}（下限，${val}）`, () => assert.ok(floorCond, `${floorName} 退步了：${val}`));
};

todo('回合召回 ≥ 95% 且精確 ≥ 95%', `召回 ${pct(clean.recall)}（${clean.matched}/${clean.truth}）、精確 ${pct(clean.precision)}（${clean.matched}/${clean.det}）`, clean.recall >= 0.93 && clean.precision >= 0.94, '回合召回 ≥ 93% 且精確 ≥ 94%');
must(clean.splitMerge <= 0.02, '被切開或被併在一起的回合 ≤ 2%', `${pct(clean.splitMerge)}（切開 ${clean.split}、併錯 ${clean.merged}）`);
todo('回合起點誤差 ≤ 0.3 秒的比例 ≥ 90%', `${pct(clean.start)}`, clean.start >= 0.87, '回合起點誤差 ≤ 0.3 秒的比例 ≥ 87%');
todo('拍數完全正確 ≥ 70% 且差 1 拍以內 ≥ 92%（能分類時）', `完全正確 ${pct(clean.exactP)}、差 1 以內 ${pct(clean.w1P)}（${clean.counted} 個回合）`, clean.exactP >= 0.52 && clean.w1P >= 0.84, '拍數完全正確 ≥ 52% 且差 1 拍以內 ≥ 84%');
must(clean.kindAcc >= 0.95, '拍／桌分類正確 ≥ 95%（兩種聲音可分時）', `${pct(clean.kindAcc)}（${clean.kOk}/${clean.kN}，${clean.usable}/20 個種子能分類）`);

test('table-tennis 聲音模擬：兩種聲音做成一樣時 kindsUsable 一定是 false（20 個種子）', () => {
  for (const seed of SEEDS) {
    const a = analyzeAudio(wave(seed, { sameSound: true }));
    assert.equal(a.quality.kindsUsable, false, `種子 ${seed}`);
    assert.ok(a.rallies.every(r => r.shotsApprox), `種子 ${seed} 的拍數要標「約」`);
  }
  // 尖峰清單（a）也一樣
  for (const seed of SEEDS.slice(0, 5)) {
    const s = simulateOnsets(seed, { sameSound: true });
    assert.equal(analyzeOnsets(s.onsets, { duration: s.duration }).quality.kindsUsable, false);
  }
});

{
  const nb = runSet({ neighbor: { db: -6 } });
  const flagged = nb.perSeed.filter(s => s.level !== 'ok').length;
  const okSeeds = nb.perSeed.filter(s => s.level === 'ok');
  const precOk = okSeeds.length ? okSeeds.reduce((a, s) => a + s.precision, 0) / okSeeds.length : 1;
  must(flagged / 20 >= 0.9 && precOk >= 0.85, '鄰桌干擾（差 6 dB）：≥ 90% 的種子觸發拒絕或降級，其餘的回合精確率 ≥ 85%', `觸發 ${flagged}/20，其餘精確率 ${pct(precOk)}`);
}

{
  // 門檻 ±1 dB、整段位移半格重跑：回合數變動 ≤ 5%
  const base = SEEDS.map(seed => analyzeAudio(wave(seed)).rallies.length);
  const sum = base.reduce((a, b) => a + b, 0);
  const vary = (aOpts) => SEEDS.reduce((acc, seed, k) => acc + Math.abs(analyzeAudio(wave(seed), aOpts).rallies.length - base[k]), 0) / sum;
  const up = vary({ audio: { thresholdDb: AUDIO_TT.thresholdDb + 1 } });
  const dn = vary({ audio: { thresholdDb: AUDIO_TT.thresholdDb - 1 } });
  const sh = SEEDS.reduce((acc, seed, k) => {
    const w = wave(seed); const half = Math.round(w.sampleRate * AUDIO_TT.hopSec / 2);
    return acc + Math.abs(analyzeAudio({ samples: w.samples.subarray(half), sampleRate: w.sampleRate, t0: half / w.sampleRate }).rallies.length - base[k]);
  }, 0) / sum;
  must(up <= 0.05 && dn <= 0.05 && sh <= 0.05, '門檻 ±1 dB、整段位移半格重跑：回合數變動 ≤ 5%', `+1 dB ${pct(up)}、−1 dB ${pct(dn)}、位移半格 ${pct(sh)}`);
}

test('table-tennis 聲音：拒絕規則（沒有聲音、幾乎靜音、太長、太吵）', () => {
  assert.equal(analyzeAudio({ samples: new Float32Array(0), sampleRate: 48000 }).reason, 'noAudio');
  assert.equal(analyzeAudio({ samples: new Float32Array(48000 * 5), sampleRate: 48000 }).reason, 'silent');
  assert.match(analyzeAudio({ samples: new Float32Array(10), sampleRate: 48000 }).message, /沒有可用的聲音/);
  assert.equal(sizeCheck({ duration: 21 * 60 }), 'tooLong');
  assert.equal(sizeCheck({ bytes: 1.6e9 }), 'tooLong');
  assert.equal(sizeCheck({ duration: 600, bytes: 2e8 }), null);
  // 擊球聲太小：雜訊大到只高出背景一點點
  const loud = analyzeAudio(synthWave(3, { noiseDb: -22 }));
  assert.equal(loud.ok, false);
  assert.ok(['lowSnr', 'noRallies', 'notMatch'].includes(loud.reason), loud.reason);
  // 取樣率低於 16 kHz：降級（不分類）
  const low = analyzeAudio(synthWave(4, { rate: 11025 }));
  assert.equal(low.quality.kindsUsable, false);
});

test('table-tennis 聲音：桌球用的尖峰參數不改羽球的預設值', () => {
  assert.deepEqual(AUDIO_DEFAULTS, { hopSec: 0.005, medianSec: 0.2, thresholdDb: 12, mergeSec: 0.12, floorDb: -75, stride: 1 });
  assert.equal(AUDIO_TT.mergeSec, 0.04);
  // 間隔 0.1 秒的兩聲：羽球參數會併成一聲，桌球參數分得開
  const rate = 22050, x = new Float32Array(rate * 2);
  for (const t of [0.8, 0.9]) for (let k = 0; k < 400; k++) x[Math.round(t * rate) + k] += Math.exp(-k / 60) * Math.sin(k * 0.9);
  for (let i = 0; i < x.length; i++) x[i] += (Math.sin(i * 12.9898) * 43758.5453 % 1) * 1e-4;
  assert.equal(audioOnsets(x, rate).length, 1);
  assert.equal(audioOnsets(x, rate, AUDIO_TT).length, 2);
});

test('table-tennis 聲音：拍數規則、分段、特徵、交替動態規劃', () => {
  assert.deepEqual(countShots(['racket', 'table', 'table', 'racket', 'table'], true).shots, 2);
  assert.deepEqual(countShots(['racket', 'table', 'table', 'racket', 'table', 'table', 'racket'], true).shots, 4);   // 中間漏了一聲球拍
  assert.deepEqual(countShots([null, null, null, null, null, null, null], false), { shots: 3, approx: true });
  const on = [0, 0.3, 0.6, 3, 3.4, 9].map(t => ({ t }));
  assert.deepEqual(roughSegments(on, 1).map(s => s.length), [3, 2, 1]);
  assert.ok(adaptiveGap(on) >= 0.7 && adaptiveGap(on) <= 1.5);
  // 交替：拍 桌 桌 拍 桌 拍 桌，再接三聲地上彈跳（桌）→ 3 拍，彈跳不算
  const ts = [0, 0.15, 0.45, 0.65, 1.05, 1.25, 1.65, 2.2, 2.55, 2.8];
  const ks = ['racket', 'table', 'table', 'racket', 'table', 'racket', 'table', 'table', 'table', 'table'];
  const al = alignRally(ts.map((_, i) => i), ts.map(t => ({ t })), ks);
  assert.equal(al.shots, 3);
  assert.equal(al.last, 6);
  // 特徵：高頻的聲音重心比較高
  const rate = 22050, mk = (f) => { const x = new Float32Array(rate); for (let k = 0; k < 800; k++) x[2000 + k] = Math.exp(-k / 80) * Math.sin(2 * Math.PI * f * k / rate); return x; };
  const hi = onsetFeatures(mk(4000), rate, 2000 / rate), lo = onsetFeatures(mk(1000), rate, 2000 / rate);
  assert.ok(hi.centroid > lo.centroid + 1500);
  assert.equal(onsetFeatures(mk(1000), 8000, 0.1).bands.length, 2);   // 8 kHz 取樣：只算得到 0.5–2、2–5 kHz（5 kHz 以上超過一半取樣率）
});

test('table-tennis 聲音：buildAutoMatch 產生只記回合的草稿（得分方空白、自動欄位有標記），通過 validateMatch', () => {
  const w = wave(2);
  const a = analyzeAudio(w);
  const m = buildAutoMatch(a, { discipline: 'MS', video: { name: 'sim', duration: w.duration } });
  assert.equal(m.meta.mode, 'rally');
  assert.equal(m.rallies.length, a.rallies.length);
  assert.ok(m.rallies.every(r => r.winner === null && r.auto && r.auto.autoFields.includes('totalShots')));
  const v = validateMatch(JSON.parse(JSON.stringify(m)));
  assert.equal(v.ok, true, v.errors.join('；'));
  assert.deepEqual(v.match, m);
});
