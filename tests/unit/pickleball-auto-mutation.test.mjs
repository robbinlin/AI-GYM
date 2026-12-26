// 匹克球自動分析的「故意改壞」測試（docs/SPORTS_SCIENCE_SPEC.md B 的通用說明：每個公式都有一個「改壞會被抓到」的測試）。
// 把 auto-metrics.js／auto-merge.js 的某一行改壞，寫成暫存檔（import 改成絕對路徑）載入，pickleball-auto-checks.mjs 的檢查一定要抓到。
// 改壞的地方找不到時測試失敗（表示原檔改過、這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { metricChecks, mergeChecks } from './pickleball-auto-checks.mjs';
import * as Mo from '../../js/sports/pickleball/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/pickleball');

const METRIC_MUTANTS = [
  ['沒有遲滯', 'const enter = line - hyst, exit = line + hyst;', 'const enter = line, exit = line;'],
  ['出來的門檻＝線', 'const enter = line - hyst, exit = line + hyst;', 'const enter = line - hyst, exit = line;'],
  ['次數的變異數少了 (1 − p)', 'v2 += p * (1 - p);', 'v2 += p;'],
  ['穿越時刻的不確定度乘速度', 'const s = v > 1e-3 ? sy / v : 1;', 'const s = v > 1e-3 ? sy * v : 1;'],
  ['進去的時刻用進入門檻', 'if (dp >= line && dq < line) lastIn', 'if (dp >= enter && dq < enter) lastIn'],
  ['停留時間少減', 'for (const e of entries) e.dwell = e.tOut - e.tIn;', 'for (const e of entries) e.dwell = e.tOut;'],
  ['停留平均除錯數', 's / (ts.length / 2); }, inputs);', 's / ts.length; }, inputs);'],
  ['到網前的範圍在線的另一邊', 'const lim = (o.line ?? KITCHEN) + (o.band ?? TO_NET_BAND)', 'const lim = (o.line ?? KITCHEN) - (o.band ?? TO_NET_BAND)'],
  ['到網前不要求停留', 'if (s[k].t - s[k0].t >= hold - 1e-9) { found = true; break; }', 'if (true) { found = true; break; }'],
  ['橫向間距的 ± 直接相加', 'sdLat.push(Math.hypot(sxa, sxb));', 'sdLat.push(sxa + sxb);'],
  ['一起上網的範圍在線的另一邊', 'band = (o.line ?? KITCHEN) + (o.together ?? TOGETHER_BAND);', 'band = (o.line ?? KITCHEN) - (o.together ?? TOGETHER_BAND);'],
  ['回合結束的時間沒有不確定度', 'list.flatMap(r => [{ value: r.tStart, sd }, { value: r.tEnd, sd }]);', 'list.flatMap(r => [{ value: r.tStart, sd }, { value: r.tEnd, sd: 0 }]);'],
  ['比例尺少了 √2', 'Math.SQRT2 * o.calSig / 13.41', 'o.calSig / 13.41'],
  ['雜訊注入沒有作用', 'sum += Math.max(0, externalLoad(pert, { zones }).distance - load.distance);', 'sum += 0;'],
];
const MERGE_MUTANTS = [
  ['缺的結束時間不補', 'if (!fin(r.tEnd)) patch.tEnd = ar.tEnd;', ''],
  ['重播畫了球', 'return { t, players, ball: null, shotNo: null };', 'return { t, players, ball: { x: 0, y: 0, z: 1 }, shotNo: null };'],
  ['推出來的落點也畫弧線', 'const ez = s.raw?.endZone;', 'const ez = s.endZone;'],
  ['新增的回合帶得分方', "m = addRally(m, { kind: 'point', tStart: ar.tStart, tEnd: ar.tEnd, note: AUTO_NOTE }, at, o.opts);", "m = addRally(m, { kind: 'point', winner: 'Us', tStart: ar.tStart, tEnd: ar.tEnd, note: AUTO_NOTE }, at, o.opts);"],
];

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
      assert.ok(metricChecks(mod).length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
    for (const [k, [name, from, to]] of MERGE_MUTANTS.entries()) {
      const mod = await loadMutant('auto-merge.js', from, to, dir, k);
      assert.ok(mergeChecks(mod, Mo).length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('正常版本通過同一組檢查', async () => {
  const M = await import('../../js/sports/pickleball/auto-metrics.js');
  const X = await import('../../js/sports/pickleball/auto-merge.js');
  assert.deepEqual(metricChecks(M), []);
  assert.deepEqual(mergeChecks(X, Mo), []);
});
