// 排球外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.4）：移動距離（三種位置雜訊）、站著不動、± 的來源、速度區間、高速移動、加總、
// 近端／遠端與雜訊大的球員不列入全隊加總、回合工作／休息（量測／估計）、閘門（加減速與跳躍隱藏）。
// 後半是「故意改壞」：load-core.js、load.js 各改壞一處，檢查至少一項會失敗。檢查寫在 volleyball-load-checks.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as CORE from '../../js/sports/volleyball/load-core.js';
import * as LOAD from '../../js/sports/volleyball/load.js';
import { coreChecks, vbChecks } from './volleyball-load-checks.mjs';
import { courtPath, addNoise, truthHsr, ar1Noise } from './volleyball-load-synth.mjs';

for (const [name, fn] of coreChecks) test(`排球外部負荷（共用誤差模型）：${name}`, () => fn(CORE));
for (const [name, fn] of vbChecks) test(`排球外部負荷：${name}`, () => fn(LOAD));

// 規格 B.4 的門檻：σ = 0.30 m 時距離誤差 ≤ 20 %。站著的時間多的軌跡做不到（雜訊在站著時也會累積距離，0.4 秒低通與 0.3 m/s 不計擋不住），
// 照規則不放寬門檻，記成待辦；介面在這種雜訊下不顯示數字（± 超過 30 %，見上面的檢查），也不列入全隊加總。
test('排球外部負荷：σ = 0.30 m 時距離誤差 ≤ 20 %（規格門檻；目前做不到，見 docs/volleyball/TEST_REPORT.md）', { todo: true }, () => {
  for (let s = 1; s <= 8; s++) {
    const p = courtPath(s, { fps: 30 });
    const r = CORE.loadWithError(addNoise(p.pts, 0.30, 100 + s), { sigmaK: 0.01 });
    assert.ok(Math.abs(r.distance.value - p.D) / p.D <= 0.2, `第 ${s} 條 ${((r.distance.value - p.D) / p.D * 100).toFixed(1)} %`);
  }
});

// 同上：每秒 10 格（排球的球員偵測預設每秒 10 格）、σ = 0.15 m 時 8 條裡有 1 條差 10.7 %（門檻 10 %）。
test('排球外部負荷：每秒 10 格、σ = 0.15 m 時距離誤差 ≤ 10 %（規格門檻；8 條裡 1 條沒到，見 docs/volleyball/TEST_REPORT.md）', { todo: true }, () => {
  for (let s = 1; s <= 8; s++) {
    const p = courtPath(s, { fps: 10 });
    const r = CORE.loadWithError(addNoise(p.pts, 0.15, 100 + s), { sigmaK: 0.01 });
    assert.ok(Math.abs(r.distance.value - p.D) / p.D <= 0.1, `第 ${s} 條 ${((r.distance.value - p.D) / p.D * 100).toFixed(1)} %`);
  }
});

// 高速移動次數（閘門隱藏）：規格 B.4「計數誤差 ≤ 20 %」。兩次低通削掉峰值，零雜訊時 12 條就少數約 25 %。
test('排球外部負荷：高速移動次數的計數誤差 ≤ 20 %（12 條、σ = 0；規格門檻，目前做不到，所以閘門隱藏）', { todo: true }, () => {
  let err = 0, n = 0;
  for (let s = 1; s <= 12; s++) { const p = courtPath(s, { fps: 30, vpk: [3.5, 7] }); const r = CORE.loadWithError(p.pts, { sigmaK: 0.01, opts: { hsr: { speed: 4 } } }); const t = truthHsr(p, 4); err += Math.abs(r.hsr.value - t); n += t; }
  assert.ok(err / n <= 0.2, `${err}/${n}`);
});
// 相鄰格高度相關（每秒 30 格 ρ = 0.95、σ = 0.30 m）：會標 correlated／noisy（不顯示、不加總），但 ± 涵蓋不到真值（12 條裡 4 條）。
test('排球外部負荷：強相關的雜訊（ρ = 0.95、σ = 0.30 m）真值也落在 ± 2 個標準差內（目前做不到；這種情況一律降成信心低）', { todo: true }, () => {
  for (let s = 1; s <= 12; s++) { const p = courtPath(s, { fps: 30 }); const r = CORE.loadWithError(ar1Noise(p.pts, 0.3, 0.95, 100 + s), { sigmaK: 0.01 }); assert.ok(Math.abs(r.distance.value - p.D) <= 2 * r.distance.err, `第 ${s} 條`); }
});

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/volleyball');
const abs = (rel) => pathToFileURL(path.join(DIR, rel)).href;
function rewrite(src) {
  return src.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${abs(rel)}'`);
}
const MUTANTS = [
  ['load-core.js', coreChecks, [
    ['雜訊項沒有併進 ±', [['err: Math.hypot(scaleErr, bias, smooth, sampling), scale: scaleErr', 'err: Math.hypot(scaleErr, smooth, sampling), scale: scaleErr']]],
    ['平滑項沒有併進 ±', [['err: Math.hypot(scaleErr, bias, smooth, sampling), scale: scaleErr', 'err: Math.hypot(scaleErr, bias, sampling), scale: scaleErr']]],
    ['取樣項沒有併進 ±', [['err: Math.hypot(scaleErr, bias, smooth, sampling), scale: scaleErr', 'err: Math.hypot(scaleErr, bias, smooth), scale: scaleErr']]],
    ['取樣項不是真的每隔一點', [['    if (k % 2 === 0) out.push(p);', '    out.push(p);']]],
    ['取樣項的斷開門檻沒有加倍', [['{ ...opts, maxGap: 2 * (opts.maxGap ?? LOAD_DEFAULTS.maxGap) }', 'opts']]],
    ['比例尺沒有真的放大', [['x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k', 'x: p.x, y: p.y']]],
    ['站著不動的模擬沒有加雜訊', [['const q = { t: p.t, x: ex, y: ey };', 'const q = { t: p.t, x: 0, y: 0 };']]],
    ['站著不動的模擬不管相關', [['ex = rho * ex + sigma * c * normal(R); ey = rho * ey + sigma * c * normal(R);', 'ex = sigma * normal(R); ey = sigma * normal(R);']]],
    ['加總時比例尺項用平方和', [['for (const it of items) { v += it.distance.value; sc += it.distance.scale;', 'for (const it of items) { v += it.distance.value; sc = Math.hypot(sc, it.distance.scale);']]],
    ['加總少了取樣項', [['sm += (it.distance.smooth || 0) + (it.distance.sampling || 0);', 'sm += (it.distance.smooth || 0);']]],
    ['沒有比例尺誤差時當成 0', [['const sigmaK = fin(o.sigmaK) ? Math.abs(o.sigmaK) : NaN;', 'const sigmaK = fin(o.sigmaK) ? Math.abs(o.sigmaK) : 0;']]],
    ['取樣太稀時不改用二次差分估雜訊', [['  const sparse = !(dt > 0) || dt > smoothSec / 2 + 1e-9;', '  const sparse = false;'], ['for (const k of lags) { const d2 = secondDiffs(samples, k, dt); if (d2.length >= 10) sig.push(madSigma(d2)); }', 'if (!sparse) for (const k of lags) { const d2 = secondDiffs(samples, k, dt); if (d2.length >= 10) sig.push(madSigma(d2)); }']]],
    ['估不到雜訊時當成 0', [['  const noise = nz ? nz.sigma : NaN, rho = nz ? nz.rho : NaN;', '  const noise = nz ? nz.sigma : 0, rho = nz ? nz.rho : 0;']]],
    ['只看相鄰格的二次差分', [['  const lags = [1, 2, 4].filter(', '  const lags = [1].filter(']]],
    ['相關係數不降級', [["  if (fin(rho) && rho > RHO_LOW) flags.push('correlated');", '']]],
    ['高速移動的 ± 沒有下限', [['const hErr = fin(thrErr) ? Math.max(HSR_ERR_FLOOR, Math.hypot(thrErr, timing, atten)) : NaN;', 'const hErr = fin(thrErr) ? Math.hypot(thrErr, timing, atten) : NaN;']]],
    ['高速移動的 ± 沒有削峰項', [['Math.max(HSR_ERR_FLOOR, Math.hypot(thrErr, timing, atten))', 'Math.max(HSR_ERR_FLOOR, Math.hypot(thrErr, timing))']]],
    ['區間距離的 ± 只有比例尺項', [['distance: { value: z.distance, err: Math.hypot(dS, bias * share, smooth * share, sampling * share) }', 'distance: { value: z.distance, err: dS }']]],
  ]],
  ['load.js', vbChecks, [
    ['遠端也列入加總', [["const inTotal = !low && side !== 'far' && dist.show;", 'const inTotal = dist.show;']]],
    ['估不準的也列入加總', [["const inTotal = !low && side !== 'far' && dist.show;", "const inTotal = !low && side !== 'far';"]]],
    ['雜訊大不降級', [["if (r.flags.includes('noisy')) lowWhy.push", "if (false) lowWhy.push"]]],
    ['相關的雜訊不降級', [["if (r.flags.includes('correlated')) lowWhy.push", "if (false) lowWhy.push"]]],
    ['遠端的半場判反', [["return dA > dB ? 'A' : 'B';", "return dA > dB ? 'B' : 'A';"]]],
    ['未確認的邊界沒有誤差', [["if (fin(x.tStart)) inputs.push({ i, k: 'tStart', value: x.tStart, sd: x.sure ? 0 : BOUNDARY_SD });", "if (fin(x.tStart)) inputs.push({ i, k: 'tStart', value: x.tStart, sd: 0 });"], ["if (fin(x.tEnd)) inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: x.sure ? 0 : BOUNDARY_SD });", "if (fin(x.tEnd)) inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: 0 });"]]],
    ['片段結束時還在進行的回合也算', [["tEnd: r.endReason === 'clip_end' ? null : r.end", 'tEnd: r.end']]],
    ['比例尺誤差少了相機位置那一項', [['const a = fin(cam.sigmaC) && d > 0 ? cam.sigmaC / d : NaN;', 'const a = NaN;']]],
    ['沒有休息時寫成 0', [['  if (!T.rests.length) T.rest = null;\n', '']]],
    ['一個回合也算有效比例', [['  if (T.n < 2) { T.effectiveShare = null; T.density = null; }\n', '']]],
    ['指紋不看事件類型', [["    .map(e => `${e.key}:${e.type}:${e.team ?? '-'}:${e.player ?? '-'}`);", "    .map(e => `${e.key}`);"]]],
    ['指紋不看觸球者', [["    .map(e => `${e.key}:${e.type}:${e.team ?? '-'}:${e.player ?? '-'}`);", "    .map(e => `${e.key}:${e.type}:${e.team ?? '-'}`);"]]],
    ['指紋不看得分方', [["r.inProgress ? 'p' : '', r.winner ?? '-', r.endReason ?? '-', ...ev]", "r.inProgress ? 'p' : '', r.endReason ?? '-', ...ev]"]]],
    ['指紋不看邊界', [["return [f2(r.start), f2(r.end), r.inProgress ? 'p' : '', r.winner ?? '-', r.endReason ?? '-', ...ev].join('|');", "return [r.winner ?? '-', r.endReason ?? '-', ...ev].join('|');"]]],
    ['舊版的鍵陣列當成已確認', [['else if (legacy?.has(k)) changed.add(k);', 'else if (legacy?.has(k)) sure.add(k);']]],
  ]],
];
for (const [file, checks, mutants] of MUTANTS) {
  test(`排球 ${file}：故意改壞每一處，檢查都會抓到（${mutants.length} 處）`, async () => {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-load-mut-'));
    try {
      for (const [k, [name, pairs]] of mutants.entries()) {
        let m = src;
        for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${file}：${name}）`); m = m.replace(from, to); }
        // load.js 的改壞版要用改壞前的 load-core（真的）；load-core 的改壞版直接被檢查
        const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
        fs.writeFileSync(f, rewrite(m));
        const mod = await import(pathToFileURL(f).href);
        const failed = [];
        for (const [cname, fn] of checks) { try { fn(mod); } catch { failed.push(cname); } }
        assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
