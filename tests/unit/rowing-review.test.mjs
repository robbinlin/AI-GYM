// 划船機：第一輪審查（docs/rowing/TEST_REPORT.md「第一輪審查的修正」）補的測試。全部是合成資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthRowing, LEG, BODY } from '../../js/sports/rowing/synth.js';
import { analyzeRowing, strokesCsv, csvFields, RELEASE_TIER } from '../../js/sports/rowing/session.js';
import manifest from '../../js/sports/rowing/manifest.js';
import { createSport } from '../../js/app/rowing-main.js';

const FULL = { tier: 'full' };
const near = (s, truth) => truth.strokes.reduce((b, x) => (Math.abs(x.tCatch - s.tCatch) < Math.abs(b.tCatch - s.tCatch) ? x : b));

test('rowing 審查 8：影片從拉槳中途開始 → 不會把第一格當成入水點', () => {
  const { frames, truth } = synthRowing({ strokes: 12, spm: 24, ratio: 2 });
  for (const frac of [0.2, 0.4, 0.6]) {
    const T0 = truth.strokes[2].tCatch + frac * truth.strokes[2].driveSec;
    const fr = frames.filter(f => f.t >= T0).map(f => ({ ...f, t: f.t - T0 }));
    const r = analyzeRowing(fr, FULL);
    assert.equal(r.strokes.length, 9, `從拉槳 ${frac * 100}% 開始：只有 9 個完整的槳`);
    assert.ok(r.strokes[0].tCatch > 1, `第一個入水點不是第一格：${r.strokes[0].tCatch}`);
    assert.ok(Math.abs(r.summary.spmMean - 24) < 0.1);
  }
});
test('rowing 審查 8：缺口（人不見 0.75 秒）之後 → 不會有假的入水點，少掉的槳計入 strokesDropped', () => {
  const { frames, truth } = synthRowing({ strokes: 12, spm: 24, ratio: 2 });
  const st = truth.strokes[5];
  for (const f of frames) if (f.t > st.tCatch - 0.6 && f.t < st.tCatch + 0.15) f.lm = null;
  const r = analyzeRowing(frames, FULL);
  for (const s of r.strokes) { const t = near(s, truth); assert.ok(Math.abs(s.tCatch - t.tCatch) < 1 / 30 + 1e-6 && Math.abs(s.spm - 24) < 0.5, `第 ${s.index} 槳 ${s.tCatch.toFixed(2)} ${s.spm.toFixed(1)}`); }
  assert.ok(r.quality.strokesDropped >= 1);
});

test('rowing 審查 2／15：「只給數字」的分級在分析結果裡就沒有順序指標與觀察；CSV 沒有順序欄位、角度欄位標參考值', () => {
  assert.equal(RELEASE_TIER, 'numbers');
  const r = analyzeRowing(synthRowing({ strokes: 12, base: { drive: { legs: [0, 0.6], back: [0, 0.5], arms: [0.6, 1] } } }).frames);
  assert.equal(r.tier, 'numbers');
  assert.ok(r.strokes.every(s => s.seq === null && s.rec === null));
  assert.deepEqual([r.diag.main, r.diag.notes, r.diag.good], [[], [], []]);
  const csv = strokesCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(csv[0], csvFields('numbers').join(','));
  for (const h of ['腿_t10', '背在腿50', '座椅領先', '手過膝時膝角']) assert.ok(!csv[0].includes(h), h);
  for (const h of ['入水小腿角', '入水軀幹角', '結束軀幹角', '結束膝角']) assert.ok(csv[0].includes(h + '_參考值'), h);
  assert.ok(!/(^|,)入水軀幹角(,|$)/.test(csv[0]));
  // 同一份資料用測試入口（full）才有順序與觀察
  const f = analyzeRowing(synthRowing({ strokes: 12, base: { drive: { legs: [0, 0.6], back: [0, 0.5], arms: [0.6, 1] } } }).frames, FULL);
  assert.ok(f.strokes.every(s => s.seq) && f.diag.main.some(d => d.id === 'early_back'));
});

test('rowing 審查 13：每槳的拉回比、行程公分（已知身體）、CSV 的數字和結果一致', () => {
  const { frames, truth } = synthRowing({ strokes: 12, spm: 22, ratio: 2.2 });
  const r = analyzeRowing(frames, { ...FULL, heightM: 1.78 });
  // 已知的系統偏差（TEST_REPORT 1）：入水點早約 13 ms、結束點晚約 10 ms → 每槳拉回比偏小約 0.05–0.16
  const bias = r.strokes.map(s => s.ratio - near(s, truth).ratio);
  assert.ok(bias.every(b => b < 0.05 && b > -0.2), bias.map(b => b.toFixed(3)).join());
  for (const s of r.strokes) {
    const t = near(s, truth);
    assert.ok(Math.abs(s.ratio - t.ratio) <= 0.2, `第 ${s.index} 槳拉回比 ${s.ratio} vs ${t.ratio}`);
    assert.ok(Math.abs(s.driveSec - t.driveSec) <= 2 / 30 && Math.abs(s.recoverySec - t.recoverySec) <= 2 / 30);   // 兩端各 ≤ 1 格
    // 已知身體：坐姿長度＝大腿＋小腿＋軀幹（像素），身高 1.78 m × 0.78（人體節段比例，暫定）
    const mPerPx = 1.78 * 0.78 / (BODY.thigh + BODY.shin + BODY.torso);
    const want = t.length * LEG * mPerPx * 100;
    assert.ok(Math.abs(s.lengthCm - want) / want <= 0.04, `第 ${s.index} 槳行程 ${s.lengthCm} vs ${want}`);
  }
  const csv = strokesCsv(r).replace(/^\uFEFF/, '').trim().split('\r\n');
  const head = csv[0].split(','), row = csv[3].split(','), s = r.strokes[2];
  const col = (k) => Number(row[head.indexOf(k)]);
  assert.ok(Math.abs(col('入水點_秒') - s.tCatch) < 1e-3 && Math.abs(col('結束點_秒') - s.tFinish) < 1e-3);
  assert.ok(Math.abs(col('拉回比_1比') - s.ratio) < 0.01 && Math.abs(col('槳頻_次每分') - s.spm) < 0.06);
  assert.ok(Math.abs(col('行程_公分') - s.lengthCm) < 0.6 && Math.abs(col('入水軀幹角_參考值') - s.catch.trunk) < 0.06);
});
test('rowing 審查 13：槳頻 14–45 以外的槳排除在統計之外；全部都在範圍外 → 提示影片速度', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, spm: 24, perStroke: (i) => (i === 5 ? { spm: 13 } : {}) }).frames, FULL);
  const low = r.strokes.filter(s => s.conf === 'low');
  assert.equal(low.length, 1); assert.ok(low[0].flags.includes('spm_range') && low[0].spm < 14);
  assert.equal(r.summary.countAll, r.summary.count + 1);
  const all = analyzeRowing(synthRowing({ strokes: 8, spm: 13, ratio: 2 }).frames, FULL);
  assert.equal(all.ok, false); assert.ok(all.quality.problems.some(p => p.id === 'spm_all'));
});
test('rowing 審查 13：一槳的週期 < 1.2 秒（每分鐘 > 50 次）不算一槳', () => {
  const r = analyzeRowing(synthRowing({ strokes: 12, spm: 55, ratio: 1 }).frames, FULL);
  assert.equal(r.ok, false); assert.equal(r.refused.id, 'few_strokes');
  assert.match(r.refused.text, /影片速度/);
});
test('rowing 審查 13：一槳內零星掉格超過 20%（每個缺口都短、會被補起來）→ 該槳不輸出', () => {
  const { frames, truth } = synthRowing({ strokes: 12 });
  const st = truth.strokes[5];
  let k = 0;
  for (const f of frames) if (f.t > st.tCatch + 0.05 && f.t < st.tNextCatch - 0.05 && (k++ % 3) !== 0) f.lm = null;   // 三格掉兩格
  const r = analyzeRowing(frames, FULL);
  assert.ok(r.ok);
  assert.ok(!r.strokes.some(s => Math.abs(s.tCatch - st.tCatch) < 0.1), '那一槳不輸出');
  assert.ok(r.quality.strokesDropped >= 1);
});
test('rowing 審查 13：關節可見度只有 0.6（< 0.7）→ 每槳信心為中，不是高', () => {
  const r = analyzeRowing(synthRowing({ strokes: 8, vis: { default: 0.6 } }).frames, FULL);
  assert.ok(r.ok); assert.ok(r.strokes.every(s => s.conf === 'medium'), r.strokes.map(s => s.conf).join());
  const g = analyzeRowing(synthRowing({ strokes: 8 }).frames, FULL);
  assert.ok(g.strokes.every(s => s.conf === 'high'));
});
test('rowing 審查 13：把手高度（結束點手腕在肩與髖之間的位置）與後段結束點軀幹角漂移的方向', () => {
  const { frames } = synthRowing({ strokes: 9, noise: 0 });
  const r = analyzeRowing(frames, FULL);
  // 合成：結束點手腕在腳踝上方 112 px、髖在腳踝上方 30 px、肩＝髖往上 150·cos(−15°)
  const want = (150 * Math.cos(-15 * Math.PI / 180) - (112 - 30)) / (150 * Math.cos(-15 * Math.PI / 180));
  for (const s of r.strokes) assert.ok(Math.abs(s.finish.handleHeight - want) < 0.05, `${s.finish.handleHeight} vs ${want}`);
  const d = analyzeRowing(synthRowing({ strokes: 12, perStroke: (i) => ({ trunkFinish: -20 + i * 1.5 }) }).frames, FULL);
  assert.ok(d.summary.drift.finishTrunk > 8, `越划越不後仰 → 正值：${d.summary.drift.finishTrunk}`);
});

test('rowing 審查 16：manifest 維持 planned（規格 9.3：沒有合用的真實影片）；planned 時 createSport 和平台樁檔一樣', () => {
  // 上線時要刻意改這一行（並更新 docs/rowing/TEST_REPORT.md）
  assert.equal(manifest.status, 'planned');
  const calls = [], views = [];
  const api = createSport({ manifest: { ...manifest, status: 'planned' }, homeError: (m) => calls.push(m), registerView: (n) => views.push(n), storageKey: (k) => 'motionlab.rowing.' + k });
  assert.deepEqual(Object.keys(api).sort(), ['onLeave', 'renderHome', 'startDemo', 'startFromFile', 'state'].sort());
  api.renderHome(null); api.startDemo(); api.startFromFile(null); api.onLeave();
  assert.deepEqual(calls, ['划船機還在開發中。', '划船機還在開發中。', '划船機還在開發中。']);
  assert.deepEqual(views, []);
});
