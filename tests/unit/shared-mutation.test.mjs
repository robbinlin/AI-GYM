// 共用純計算模組的「故意改壞」測試（docs/SPORTS_SCIENCE_SPEC.md B 的「改壞會被抓到」、D.0）：
// 把 estimate.js、external-load.js、kinseq.js、compare.js 的每一個公式各改壞一處，寫成暫存檔載入，shared-checks.mjs 的檢查至少要有一項失敗。
// 改壞的地方找不到時測試失敗（表示原檔改過，這裡要跟著更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { estimateChecks, loadChecks, kinseqChecks, compareChecks } from './shared-checks.mjs';
import { tennisRef } from './shared-tennis-ref.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHARED = path.join(here, '../../js/sports/shared');
const TENNIS_COMPARE = pathToFileURL(path.join(here, '../../js/sports/tennis/compare.js')).href;

const MODULES = [
  ['estimate.js', estimateChecks, [
    ['誤差的平方和改成直接相加', [['    s2 += c * c;', '    s2 += c;']]],
    ['中央差分少除 2', [['const d = (call(up) - call(dn)) / (2 * hh);', 'const d = (call(up) - call(dn)) / hh;']]],
    ['extra（公式的估計標準誤）沒有合併', [['for (const x of extra) s2 += x * x;', 'for (const x of extra) s2 += 0;']]],
    ['30 % 的界線用 ≥', [['rel > maxRel) {', 'rel >= maxRel) {']]],
    ['缺輸入不檢查', [['else if (missing.length) {', 'else if (false) {']]],
    ['閘門表沒有的項目預設成估計', [["return LEVELS.includes(lv) ? lv : 'hidden';", "return LEVELS.includes(lv) ? lv : 'estimate';"]]],
    ['閘門不取比較嚴格的', [['const level = RANK[g] > RANK[e.level] ? g : e.level;', 'const level = g;']]],
    ['量測值也顯示 ±', [["if (e.level === 'measure') return `${fmtNum(e.value, d)}${u}`;", '']]],
    ['隱藏的照樣顯示', [["if (level === 'hidden') { show = false;", "if (level === 'hidden') { show = true;"]]],
    ['負數的誤差比例沒取絕對值', [['(value !== 0 ? e / Math.abs(value)', '(value !== 0 ? e / value']]],
  ]],
  ['external-load.js', loadChecks, [
    ['站著的抖動也算距離（deadband 沒用）', [['if (v >= o.deadband) { distance += step;', 'if (true) { distance += step;']]],
    ['沒有低通', [['const sm = smoothRun(run, o.smoothSec);', 'const sm = smoothRun(run, 1e-6);']]],
    ['速度區間歸錯一格', [['let k = 0; while (k < edges.length && v >= edges[k]) k++; return k;', 'let k = 0; while (k < edges.length && v >= edges[k]) k++; return Math.max(0, k - 1);']]],
    ['高速移動不看持續時間', [['hsrCount += countBouts(ts, sp, H.speed, H.minSec, 1, H.bridgeSec);', 'hsrCount += countBouts(ts, sp, H.speed, 0, 1, H.bridgeSec);']]],
    ['減速用正號', [['decelCount += countBouts(ts, acc, A.thr, A.minSec, -1, A.bridgeSec);', 'decelCount += countBouts(ts, acc, A.thr, A.minSec, 1, A.bridgeSec);']]],
    ['雜訊估計沒乘 1.4826', [['noise = (1.4826 * mad) / Math.sqrt(', 'noise = (mad) / Math.sqrt(']]],
    ['雜訊太大照樣算加減速', [['const accelNoisy = noise == null || noise > A.maxNoise;', 'const accelNoisy = false;']]],
    ['間隔太長不切開', [['    if (cur.length && p.t - cur[cur.length - 1].t > maxGap) { runs.push(cur); cur = []; }\n', '']]],
    ['沒有時間的回合當成 0 秒', [['(r && fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart ? { tStart: r.tStart, tEnd: r.tEnd } : null)', '(r ? { tStart: fin(r.tStart) ? r.tStart : r.tEnd, tEnd: r.tEnd } : null)']]],
    ['跨過沒有時間的回合也算休息', [['  for (let i = 1; i < list.length; i++) {\n    const a = list[i - 1], b = list[i];', '  const tl = list.filter(Boolean);\n  for (let i = 1; i < tl.length; i++) {\n    const a = tl[i - 1], b = tl[i];']]],
    ['工作休息比反過來', [['ratio: rests.length && rest > 0 ? work / rest : null,', 'ratio: rests.length && rest > 0 ? rest / work : null,']]],
    ['回合密度用每秒', [['density: span > 0 ? timed.length / (span / 60) : null,', 'density: span > 0 ? timed.length / span : null,']]],
    ['前後站位的判斷反了', [['if (dy > dx) fb++;', 'if (dx > dy) fb++;']]],
    ['涵蓋面積的卡方值開了根號', [['return Math.PI * (-2 * Math.log(1 - p)) * Math.sqrt(det);', 'return Math.PI * Math.sqrt(-2 * Math.log(1 - p)) * Math.sqrt(det);']]],
    ['搭檔間距不檢查時間差', [['if (t <= arr[0].t) return arr[0].t - t <= maxDt ? arr[0] : null;', 'if (t <= arr[0].t) return arr[0];']]],
  ]],
  ['kinseq.js', kinseqChecks, [
    ['不檢查幀率', [['if (!(fps >= P.minFps)) {', 'if (false) {']]],
    ['繞垂直軸的角度用錯平面', [['const h = [0, 1, 2].filter(i => i !== upAxis);', 'const h = [0, 1];']]],
    ['角速度沒有換成度', [['.map(w => (fin(w) ? Math.abs(w) * DEG : null))', '.map(w => (fin(w) ? Math.abs(w) : null))']]],
    ['微分忘了除時間', [['out[i] = (v[b] - v[a]) / (ts[b] - ts[a]);', 'out[i] = (v[b] - v[a]);']]],
    ['相差不到 2 格也當成分得出先後', [['const ok = Math.abs(frames) >= P.minGapFrames - 1e-9;', 'const ok = true;']]],
    ['順序反了也算由近到遠', [['out.proximalToDistal = bad ? false : unsure ? null : true;', 'out.proximalToDistal = unsure ? null : true;']]],
    ['峰值時刻不內插', [['return { t: ts[bi] + u, value: c0 + c1 * u + c2 * u * u, i: bi };', 'return { t: ts[bi], value: bv, i: bi };']]],
    ['角度不去纏繞', [['while (d > Math.PI) { off -= 2 * Math.PI; d -= 2 * Math.PI; } while (d < -Math.PI) { off += 2 * Math.PI; d += 2 * Math.PI; }', '']]],
    ['時間窗的終點沒有用', [['if (ts[i] <= t1 + 1e-9) { i1 = i; break; }', '{ i1 = i; break; }']]],
  ]],
  ['compare.js', null, [
    ['SE 沒有開根號', [['const SE = Math.sqrt(sgA ** 2 / nA + sgB ** 2 / nB);', 'const SE = sgA ** 2 / nA + sgB ** 2 / nB;']]],
    ['雜訊門檻的倍數改成 1', [['const M = Math.max(floor, 1.5 * SE);', 'const M = Math.max(floor, 1.0 * SE);']]],
    ['中性模式的差值方向反了', [['} else delta = mB - mA;', '} else delta = mA - mB;']]],
    ['MAD 沒有乘 1.4826', [['const robustSigma = (vals, md) => 1.4826 * median(', 'const robustSigma = (vals, md) => median(']]],
    ['拍數少不加「可能」', [['const maybe = few || camUnknown;', 'const maybe = camUnknown;']]],
    ['從範圍的一邊跑到另一邊不檢查', [["if (sideA && sideB && sideA !== sideB) return done('crossed'", "if (false) return done('crossed'"]]],
    ['面向的門檻多了 5°', [['return { differs: deg > P.faceDiff, deg,', 'return { differs: deg > P.faceDiff + 5, deg,']]],
    ['不認得的算法版本當成沒改', [['  if (!a || !b) return true;\n  return a[key] == null', '  if (!a || !b) return false;\n  return a[key] == null']]],
    ['片段的縱向用寬度換算', [['img[k * 66 + j * 2 + 1] = q16(q[j][1] / H * 10000);', 'img[k * 66 + j * 2 + 1] = q16(q[j][1] / W * 10000);']]],
  ]],
];

for (const [file, checks0, mutants] of MODULES) {
  test(`共用模組 ${file}：故意改壞每一個公式，檢查都會抓到（${mutants.length} 處）`, async () => {
    const checks = checks0 || compareChecks(tennisRef);
    const src = fs.readFileSync(path.join(SHARED, file), 'utf8');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-mut-'));
    try {
      for (const [k, [name, pairs]] of mutants.entries()) {
        let m = src;
        for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${file}：${name}）：原檔改過了，請更新這個測試`); m = m.replace(from, to); }
        m = m.replace("from '../tennis/compare.js'", `from '${TENNIS_COMPARE}'`);
        const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
        fs.writeFileSync(f, m);
        const mod = await import(pathToFileURL(f).href);
        const failed = [];
        for (const [cname, fn] of checks) { try { fn(mod); } catch { failed.push(cname); } }
        assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
