// 匹克球自動分析的「故意改壞」測試（docs/SPORTS_SCIENCE_SPEC.md B 的通用說明：每個公式都有一個「改壞會被抓到」的測試）。
// 把 auto-metrics.js／auto-merge.js／auto-analyze.js 的某一行改壞，寫成暫存檔（import 改成絕對路徑）載入，pickleball-auto-checks.mjs 的檢查一定要抓到。
// 改壞的地方找不到時測試失敗（表示原檔改過、這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { metricChecks, mergeChecks, analyzeChecks, identityCheck } from './pickleball-auto-checks.mjs';
import { simCamera } from '../../js/sports/badminton/auto/sim.js';
import * as Mo from '../../js/sports/pickleball/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/pickleball');

const METRIC_MUTANTS = [
  ['沒有遲滯', 'const enter = line - hyst, exit = line + hyst;', 'const enter = line, exit = line;'],
  ['出來的門檻＝線', 'const enter = line - hyst, exit = line + hyst;', 'const enter = line - hyst, exit = line;'],
  ['次數的變異數少了 (1 − p)', 'v2 += p * (1 - p);', 'v2 += p;'],
  ['次數的 ± 沒有模型誤差', 'err: Math.sqrt(v2 + (km * entries.length) ** 2)', 'err: Math.sqrt(v2)'],
  ['一開始在區裡也算進入', 'let inside = Math.abs(run[0].y) < line;', 'let inside = false;'],
  ['一開始在區裡的那段也當候選', 'if (!startInside) cands.push(seg);', 'cands.push(seg);'],
  ['穿越時刻的不確定度乘速度', 'const s = v > 1e-3 ? sy / v : 1;', 'const s = v > 1e-3 ? sy * v : 1;'],
  ['進去的時刻用進入門檻', 'if (dp >= line && dq < line) lastIn', 'if (dp >= enter && dq < enter) lastIn'],
  ['停留時間少減', 'for (const e of entries) e.dwell = e.tOut - e.tIn;', 'for (const e of entries) e.dwell = e.tOut;'],
  ['停留平均除錯數', 's / (ts.length / 2); }, inputs);', 's / ts.length; }, inputs);'],
  ['到網前的範圍在線的另一邊', 'const lim = (o.line ?? KITCHEN) + (o.band ?? TO_NET_BAND)', 'const lim = (o.line ?? KITCHEN) - (o.band ?? TO_NET_BAND)'],
  ['到網前不要求停留', 'if (s[k].t - s[k0].t >= hold - 1e-9) { found = true; break; }', 'if (true) { found = true; break; }'],
  ['到網前的停留可以跨過缺樣本', 'if (k0 >= 0 && s[k].t - s[k - 1].t > LOAD_DEFAULTS.maxGap) k0 = k;', ''],
  ['到網前的 ± 沒有回合開始的不確定度', 'sd: Math.hypot(crossSd(p, q), fin(r.sdStart) ? r.sdStart : startSd)', 'sd: crossSd(p, q)'],
  ['很晚才看到也算開始就在網前', 's[0].t - r.tStart <= START_SEEN ?', 'true ?'],
  ['中位數的 ± 用錯的值', 'return { value: v[k].value, err: v[k].sd || 0, n: v.length };', 'return { value: v[k].value, err: 0, n: v.length };'],
  ['到網前的中位數含開始就在網前', 'const tnMed = medianEst(arrived.filter(x => !x.atStart)', 'const tnMed = medianEst(arrived'],
  ['橫向間距的 ± 直接相加', 'sdLat.push(Math.hypot(sxa, sxb));', 'sdLat.push(sxa + sxb);'],
  ['縱向落差的 ± 是 0', 'depth: { ...sp.depth, err: median(sdDep) }', 'depth: { ...sp.depth, err: 0 }'],
  ['間距比例的 ± 是 0', 'err: Math.abs(wideHi - wideLo) / 2 }', 'err: 0 }'],
  ['一起上網比例的 ± 是 0', 'err: Math.abs(tog(band + sdYm) - tog(band - sdYm)) / 2 }', 'err: 0 }'],
  ['一起上網的範圍在線的另一邊', 'band = (o.line ?? KITCHEN) + (o.together ?? TOGETHER_BAND);', 'band = (o.line ?? KITCHEN) - (o.together ?? TOGETHER_BAND);'],
  ['回合結束的時間沒有不確定度', '{ value: r.tEnd, sd: sdOf(r.sdEnd) }', '{ value: r.tEnd, sd: 0 }'],
  ['回合邊界自己的不確定度被忽略', 'const sdOf = (v) => (fin(v) ? v : sd);', 'const sdOf = () => sd;'],
  ['長暫停也算休息', 'export const MAX_REST = 30;', 'export const MAX_REST = 3000;'],
  ['比例尺少了 √2', 'Math.SQRT2 * o.calSig / 13.41', 'o.calSig / 13.41'],
  ['雜訊注入沒有作用', 'sum += Math.max(0, externalLoad(pert, { zones }).distance - load.distance);', 'sum += 0;'],
  ['距離的 ± 沒有模型誤差', '{ extra: [noiseDist, modelDist] }', '{ extra: [noiseDist] }'],
  ['遠端用近端的模型', "const side = far > 0.5 ? 'far' : 'near';", "const side = 'near';"],
  ['遠端不標信心低', 'if (far > 0.5) why.push', 'if (far > 2) why.push'],
  ['速度區間的 ± 沒有模型誤差', 'return Math.hypot(sc, (zm[i] ?? 0) * load.time);', 'return sc;'],
  ['身分沒驗證也分開顯示', 'const split = IDENTITY_VALIDATED && risk === 0;', 'const split = risk === 0;'],
  ['兩人合計的次數 ± 是 0', 'estOf(kA.count + kB.count, Math.hypot(kA.err, kB.err),', 'estOf(kA.count + kB.count, 0,'],
  ['兩人合計的距離 ± 取比較小的', 'estOf(lA.load.distance + lB.load.distance, Math.hypot(lA.distErr, lB.distErr),', 'estOf(lA.load.distance + lB.load.distance, Math.min(lA.distErr, lB.distErr),'],
  ['只藏個人的次數', "for (const k of ['kitchen', 'dwell', 'toNet', 'dist']) if (pp[k].level", "for (const k of ['kitchen']) if (pp[k].level"],
  ['個人的速度區間沒藏', 'pp.zones = pp.zones.map(', 'pp.zones = pp.zones.filter(() => true).map(z => z) || pp.zones.map('],
  ['有自動補上的邊界仍算量測', 'const humanOnly = tagged && wr.n >= 2 && !wr.auto;', 'const humanOnly = tagged;'],
];
const MERGE_MUTANTS = [
  ['缺的結束時間不補', "if (!fin(r.tEnd)) { patch.tEnd = ts.length ? Math.max(ar.tEnd, ...ts) : ar.tEnd; times.push({ kind: 'end', t: patch.tEnd }); }", ''],
  ['缺的開始時間不補', "if (!fin(r.tStart)) { patch.tStart = ts.length ? Math.min(ar.tStart, ...ts) : ar.tStart; times.push({ kind: 'start', t: patch.tStart }); }", ''],
  ['補上的開始把人工的拍切在外面', 'patch.tStart = ts.length ? Math.min(ar.tStart, ...ts) : ar.tStart;', 'patch.tStart = ar.tStart;'],
  ['補上的結束把人工的拍切在外面', 'patch.tEnd = ts.length ? Math.max(ar.tEnd, ...ts) : ar.tEnd;', 'patch.tEnd = ar.tEnd;'],
  ['補上的邊界沒有記下來', "times.push({ kind: 'start', t: ar.tStart }, { kind: 'end', t: ar.tEnd });", ''],
  ['自動的邊界當成人工的', 'out.push({ tStart: sp.a, tEnd: sp.b, sdStart: aS ? sd : 0, sdEnd: aE ? sd : 0, auto: aS || aE });', 'out.push({ tStart: sp.a, tEnd: sp.b, sdStart: 0, sdEnd: 0, auto: false });'],
  ['重播畫了球', 'return { t, players, ball: null, shotNo: null };', 'return { t, players, ball: { x: 0, y: 0, z: 1 }, shotNo: null };'],
  ['推出來的落點也畫弧線', 'const ez = s.raw?.endZone;', 'const ez = s.endZone;'],
  ['落點圈不跟著勾選', "end: o.marks ? 'in' : null", "end: 'in'"],
  ['新增的回合帶得分方', "m = addRally(m, { kind: 'point', tStart: ar.tStart, tEnd: ar.tEnd, note: AUTO_NOTE }, at, o.opts);", "m = addRally(m, { kind: 'point', winner: 'Us', tStart: ar.tStart, tEnd: ar.tEnd, note: AUTO_NOTE }, at, o.opts);"],
  ['對到人工回合也新增', 'if (hit >= 0) {', 'if (false) {'],
  ['不知道時當成人工的', 'const unknown = !merged || !Array.isArray(merged.times);', 'const unknown = false;'],
  ['新增的回合不看備註', 'const added = r.note === AUTO_NOTE;', 'const added = false;'],
  ['讀回來掉了身分互換', 'swapRisk: rec.swapRisk ?? null, merged: rec.merged ?? null,', 'swapRisk: null, merged: null,'],
  ['不檢查併入的邊界資料', "if (rec.merged != null && !(typeof rec.merged === 'object'", "if (false && !(typeof rec.merged === 'object'"],
];
const ANALYZE_MUTANTS = [
  ['遠端的旗標反了', 'far: s.y > 0,', 'far: s.y < 0,'],
  ['像素誤差沒有校正的部分', 'Math.hypot(FOOT_PX, fin(cam?.rmsPx) ? cam.rmsPx : 0)', 'FOOT_PX'],
  ['跨切鏡頭不接回身分', 'perm = cost([0, 1]) <= cost([1, 0]) ? [0, 1] : [1, 0];', 'perm = [0, 1];'],
  ['身分互換的時刻分錯隊', "out[w.side === 'N' ? near : (near === 'Us' ? 'Opp' : 'Us')]", "out[w.side === 'N' ? (near === 'Us' ? 'Opp' : 'Us') : near]"],
];

/** 檢查有不符合的地方，或改壞的程式直接丟錯（也算抓到）。 */
const fails = (fn) => { try { return fn().length > 0; } catch { return true; } };

/** 改壞一行，寫成暫存檔載入（相對路徑的 import 改成絕對路徑）。 */
async function loadMutant(file, from, to, dir, k) {
  const src = fs.readFileSync(path.join(DIR, file), 'utf8');
  assert.ok(src.includes(from), `找不到要改壞的地方：${file} 改過了，請更新這個測試（${from.slice(0, 60)}）`);
  const out = src.replace(from, to).replace(/from '(\.{1,2}\/[^']+)'/g, (_, rel) => `from '${pathToFileURL(path.resolve(DIR, rel)).href}'`);
  const f = path.join(dir, `${file.replace(/\.js$/, '')}-${k}.mjs`);
  fs.writeFileSync(f, out);
  return import(pathToFileURL(f).href);
}

test('匹克球自動分析：故意改壞每個公式的一行，檢查都會抓到', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-auto-mut-'));
  try {
    for (const [k, [name, from, to]] of METRIC_MUTANTS.entries()) {
      const mod = await loadMutant('auto-metrics.js', from, to, dir, k);
      assert.ok(fails(() => metricChecks(mod)), `改壞「${name}」之後沒有任何檢查失敗`);
    }
    for (const [k, [name, from, to]] of MERGE_MUTANTS.entries()) {
      const mod = await loadMutant('auto-merge.js', from, to, dir, k);
      assert.ok(fails(() => mergeChecks(mod, Mo)), `改壞「${name}」之後沒有任何檢查失敗`);
    }
    const cam = simCamera('high');
    for (const [k, [name, from, to]] of ANALYZE_MUTANTS.entries()) {
      const mod = await loadMutant('auto-analyze.js', from, to, dir, k);
      assert.ok(fails(() => analyzeChecks(mod, cam)) || fails(() => identityCheck(mod)), `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('正常版本通過同一組檢查', async () => {
  const M = await import('../../js/sports/pickleball/auto-metrics.js');
  const X = await import('../../js/sports/pickleball/auto-merge.js');
  const A = await import('../../js/sports/pickleball/auto-analyze.js');
  assert.deepEqual(metricChecks(M), []);
  assert.deepEqual(mergeChecks(X, Mo), []);
  assert.deepEqual(analyzeChecks(A, simCamera('high')), []);
  assert.deepEqual(identityCheck(A), []);
});
