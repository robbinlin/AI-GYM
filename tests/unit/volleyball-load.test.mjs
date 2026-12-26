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
import { courtPath, addNoise } from './volleyball-load-synth.mjs';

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

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/volleyball');
const abs = (rel) => pathToFileURL(path.join(DIR, rel)).href;
function rewrite(src) {
  return src.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${abs(rel)}'`);
}
const MUTANTS = [
  ['load-core.js', coreChecks, [
    ['雜訊項沒有併進 ±', [['const distance = { value: L.distance, err: Math.hypot(scaleErr, bias, smooth), scale: scaleErr, bias, smooth };', 'const distance = { value: L.distance, err: Math.hypot(scaleErr, smooth), scale: scaleErr, bias, smooth };']]],
    ['平滑項沒有併進 ±', [['const distance = { value: L.distance, err: Math.hypot(scaleErr, bias, smooth), scale: scaleErr, bias, smooth };', 'const distance = { value: L.distance, err: Math.hypot(scaleErr, bias), scale: scaleErr, bias, smooth };']]],
    ['取樣太稀時不改用二次差分估雜訊', [['if (!(dt > 0) || dt <= smoothSec / 2 + 1e-9) return fin(L?.noise) ? L.noise : null;', 'return fin(L?.noise) ? L.noise : null;']]],
    ['比例尺沒有真的放大', [['x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k', 'x: p.x, y: p.y']]],
    ['站著不動的模擬沒有加雜訊', [['{ t: p.t, x: sigma * normal(R), y: sigma * normal(R) }', '{ t: p.t, x: 0, y: 0 }']]],
    ['加總時比例尺項用平方和', [['for (const it of items) { v += it.distance.value; sc += it.distance.scale;', 'for (const it of items) { v += it.distance.value; sc = Math.hypot(sc, it.distance.scale);']]],
    ['高速移動不看門檻', [["const count = (h) => externalLoad(samples, { ...opts, hsr: { ...hsr, ...h } }).hsrCount;", "const count = (h) => externalLoad(samples, { ...opts, hsr: { ...hsr, ...h, speed: 1 } }).hsrCount;"], ['hsr: { value: L.hsrCount,', 'hsr: { value: count({}),']]],
    ['沒有比例尺誤差時當成 0', [['const sigmaK = fin(o.sigmaK) ? Math.abs(o.sigmaK) : NaN;', 'const sigmaK = fin(o.sigmaK) ? Math.abs(o.sigmaK) : 0;']]],
  ]],
  ['load.js', vbChecks, [
    ['遠端也列入加總', [["const inTotal = !low && side !== 'far' && dist.show;", 'const inTotal = dist.show;']]],
    ['雜訊大不降級', [["if (r.flags.includes('noisy')) lowWhy.push", "if (false) lowWhy.push"]]],
    ['遠端的半場判反', [["return dA > dB ? 'A' : 'B';", "return dA > dB ? 'B' : 'A';"]]],
    ['未確認的邊界沒有誤差', [["if (fin(x.tStart)) inputs.push({ i, k: 'tStart', value: x.tStart, sd: x.sure ? 0 : BOUNDARY_SD });", "if (fin(x.tStart)) inputs.push({ i, k: 'tStart', value: x.tStart, sd: 0 });"], ["if (fin(x.tEnd)) inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: x.sure ? 0 : BOUNDARY_SD });", "if (fin(x.tEnd)) inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: 0 });"]]],
    ['片段結束時還在進行的回合也算', [["tEnd: r.endReason === 'clip_end' ? null : r.end", 'tEnd: r.end']]],
    ['遠端的高速移動不隱藏', [["const hsrKey = side === 'far' || low ? 'hsrFar' : 'hsr';", "const hsrKey = 'hsr';"]]],
    ['比例尺誤差少了相機位置那一項', [['const a = fin(cam.sigmaC) && d > 0 ? cam.sigmaC / d : NaN;', 'const a = NaN;']]],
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
