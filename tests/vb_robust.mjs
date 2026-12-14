// 排球：實拍結果對偵測小擾動的穩定性。手動執行：
//   node tests/vb_robust.mjs [次數=10]
// 對實拍長回合的偵測結果做很小的擾動（隨機拿掉 3% 的球候選點、位置加 0.3 px 的雜訊），重跑分析並和目視標註比對。
// 同一支影片在瀏覽器裡每次實跑，偵測結果本來就會有這種程度的差異（影片解碼的時間點、裁切範圍），
// 所以這裡的「範圍」比單一份偵測結果的分數更接近實際會看到的表現。
import { scoreReal, REAL_DUMPS } from './vb_real.mjs';

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** 擾動：每個球候選點以 drop 的機率拿掉，剩下的位置加標準差 jit（px）的高斯雜訊。seed 相同結果相同。 */
export function perturbFrames(frames, seed, drop = 0.03, jit = 0.3) {
  const r = rng(seed);
  const g = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  return frames.map(f => ({ ...f, balls: (f.balls || []).filter(() => r() >= drop).map(b => ({ ...b, u: b.u + jit * g(), v: b.v + jit * g() })) }));
}
export function robustness(name, n = 10, drop = 0.03, jit = 0.3) {
  const rows = [];
  for (let seed = 1; seed <= n; seed++) rows.push(scoreReal(name, { mapFrames: (fr) => perturbFrames(fr, seed * 7919, drop, jit) }));
  const base = scoreReal(name);
  return { base, rows };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const n = +(process.argv[2] || 10);
  const line = (label, r) => `| ${label} | ${r.recall}/${r.nTruth} | ${r.sideOk}/${r.sideN} | ${r.typeOk}/${r.typeN} | ${r.extra} | ${r.serveOk ? '是' : '否'} | ${r.rallies} |`;
  for (const name of REAL_DUMPS) {
    const { base, rows } = robustness(name, n);
    console.log(`\n${name}（${n} 次擾動：拿掉 3% 的球候選點、位置加 0.3 px 雜訊）`);
    console.log('| 資料 | 觸球找到 | 隊伍正確 | 類型正確 | 多出來 | 發球找到且隊伍對 | 回合數（答案 1） |');
    console.log('|---|---|---|---|---|---|---|');
    console.log(line('原始偵測結果', base));
    rows.forEach((r, i) => console.log(line(`擾動 ${i + 1}`, r)));
    const mean = (k) => (rows.reduce((a, x) => a + x[k], 0) / rows.length).toFixed(1), mn = (k) => Math.min(...rows.map(x => x[k])), mx = (k) => Math.max(...rows.map(x => x[k]));
    console.log(`平均：觸球找到 ${mean('recall')}/${base.nTruth}（${mn('recall')}–${mx('recall')}），隊伍正確 ${mean('sideOk')}，類型正確 ${mean('typeOk')}（${mn('typeOk')}–${mx('typeOk')}），多出來 ${mean('extra')}；` +
      `發球找到且隊伍對 ${rows.filter(x => x.serveOk).length}/${n}；回合數正確 ${rows.filter(x => x.rallies === 1).length}/${n}`);
  }
}
