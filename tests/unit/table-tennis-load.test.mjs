// 桌球的時間結構（docs/SPORTS_SCIENCE_SPEC.md B.6）、播放標註與總結卡的資料轉接（A.6）。
// 手寫 12 回合（含重發、判罰、沒有時間的回合、跨局）的比賽，時間與比值逐位核對；沒有時間的回合不當成 0 秒；± 由按鍵 ±0.4 秒傳遞。
// 最後是「故意改壞」：load.js、overlay-data.js 各改壞一處，至少一項檢查會失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as LOAD from '../../js/sports/table-tennis/load.js';
import * as OD from '../../js/sports/table-tennis/overlay-data.js';
import { createMatch, addRally } from '../../js/sports/table-tennis/model.js';
import { demoMatch } from '../../js/sports/table-tennis/demo.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
const NOW = '2026-01-01T00:00:00.000Z';

/**
 * 手寫的單打（11 分制、五局三勝）：第 1 局 11:0 打完（11 個回合，其中第 4 個沒有時間），第 2 局 1 個回合；另外一個重發、一個判罰。
 * 每個回合 3 拍（第 1 拍＝發球）。時間：回合 k 從 10k 秒開始、長 2+(k%3) 秒；第 1 拍在開始時刻。
 */
function handMatch() {
  let m = createMatch({ discipline: 'MS', points: 11, scoring: { bestOf: 5 }, id: 'tt-hand', now: NOW, title: '手寫', firstServer: { team: 'Us', player: 'A' } });
  const spec = [];
  for (let k = 0; k < 11; k++) spec.push({ k, timed: k !== 3, game: 1 });
  spec.push({ k: 20, timed: true, game: 2 });
  for (const s of spec) {
    const t0 = 10 * s.k, d = 2 + (s.k % 3);
    if (s.k === 5) m = addRally(m, { kind: 'let', tStart: t0 - 4, tEnd: t0 - 3.5 }, NOW);   // 重發：有時間、算工作、0.5 秒
    const shots = [0, 1, 2].map(j => ({ t: s.timed ? t0 + j * (d / 3) : null, type: j === 0 ? '下旋' : '搓球', endZone: 5 }));
    m = addRally(m, { tStart: s.timed ? t0 : null, tEnd: s.timed ? t0 + d : null, winner: 'Us', endType: '主動得分', shots }, NOW);
  }
  m = addRally(m, { kind: 'penalty', winner: 'Opp', tStart: 205 }, NOW);   // 判罰：沒有打，不算
  return m;
}

const checks = [
  ['手寫比賽：回合數、沒有時間的回合不當成 0 秒、判罰不算；平均時長與休息逐位核對（每一局分開，局間不算）', (L) => {
    const m = handMatch(), r = L.tableTennisLoad(m);
    // 有時間：第 1 局 10 個正式回合＋1 個重發，第 2 局 1 個 → 12；沒有時間：1 個
    assert.equal(r.n, 12); assert.equal(r.untimed, 1); assert.equal(r.total, 13);
    const durs = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10].map(k => 2 + (k % 3)).concat([0.5, 2 + (20 % 3)]);
    close(r.rallyDur.value, durs.reduce((a, b) => a + b, 0) / 12, 1e-9, '平均時長');
    // 第 1 局的休息：相鄰兩個都有時間的回合才算（第 2→3、3→4 回合之間不算，第 3 回合沒有時間）
    const end = (k) => 10 * k + 2 + (k % 3);
    // 重發插在第 4 回合（40–43 秒）與第 5 回合（50 秒開始）之間：46–46.5 秒
    const rests = [10 - end(0), 20 - end(1), 46 - end(4), 50 - 46.5, 60 - end(5), 70 - end(6), 80 - end(7), 90 - end(8), 100 - end(9)];
    close(r.restDur.value, rests.reduce((a, b) => a + b, 0) / rests.length, 1e-9, '平均休息');
    close(r.ratio.value, (r.work) / r.rest, 1e-12, '比值'); close(r.rest, rests.reduce((a, b) => a + b, 0), 1e-9, '休息合計');
    // 有效比例：工作 ÷（每一局第一回合開始到最後回合結束），第 2 局只有一個回合
    const span = (end(10) - 0) + (end(20) - 200);
    close(r.effectiveShare.value, r.work / span, 1e-12, '有效比例'); close(r.density.value, 12 / (span / 60), 1e-9, '密度');
  }],
  ['± 由按鍵時刻 ±0.4 秒傳遞：平均時長的 ± ＝ 0.4·√2／√n；估計等級；沒有時間的比賽不顯示（說明原因）', (L) => {
    const r = L.tableTennisLoad(handMatch());
    close(r.rallyDur.err, 0.4 * Math.SQRT2 / Math.sqrt(12), 1e-6, '平均時長的 ±');
    assert.equal(r.rallyDur.level, 'estimate'); assert.equal(r.ratio.level, 'estimate'); assert.ok(r.ratio.err > 0);
    const none = createMatch({ discipline: 'MS', id: 'tt-none', now: NOW });
    const n = L.tableTennisLoad(addRally(none, { winner: 'Us', totalShots: 4 }, NOW));
    assert.equal(n.hasTimes, false); assert.equal(n.rallyDur.show, false); assert.match(n.rallyDur.reason, /沒有回合時間/);
    assert.equal(n.shotsPerRally.value, 4, '只記回合模式的拍數照樣算'); assert.equal(n.shotsPerRally.level, 'measure');
    // 只有一個有時間的回合：有效比例（一定是 1）、密度、休息、比值寫「資料不足」，不寫 1.00 ± 0.00
    const one = L.tableTennisLoad(addRally(createMatch({ discipline: 'MS', id: 'tt-one', now: NOW }), { tStart: 3, tEnd: 7, winner: 'Us', totalShots: 4 }, NOW));
    assert.equal(one.rallyDur.show, true);
    for (const k of ['restDur', 'ratio', 'effectiveShare', 'density']) { assert.equal(one[k].show, false, k); assert.match(one[k].reason, /資料不足/, k); }
  }],
  ['拍數與擊球頻率是量測；發球前準備時間（上一回合結束 → 下一回合第一拍，同一局）是估計 ±', (L) => {
    const r = L.tableTennisLoad(handMatch());
    assert.equal(r.shotsPerRally.value, 3); assert.equal(r.shotsPerRally.level, 'measure');
    const durs = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 20].map(k => 2 + (k % 3));
    close(r.shotRate.value, durs.reduce((a, d) => a + 3 / d, 0) / 11, 1e-9, '擊球頻率（重發沒有拍）');
    assert.equal(r.shotRate.level, 'measure');
    const end = (k) => 10 * k + 2 + (k % 3);
    const gaps = [10 - end(0), 20 - end(1), 50 - 46.5, 60 - end(5), 70 - end(6), 80 - end(7), 90 - end(8), 100 - end(9)];   // 重發沒有拍：第 4 回合 → 重發不算；重發 → 第 5 回合算
    close(r.serveGap.value, gaps.reduce((a, b) => a + b, 0) / gaps.length, 1e-9, '準備時間');
    close(r.serveGap.err, 0.4 * Math.SQRT2 / Math.sqrt(gaps.length), 1e-6, '準備時間的 ±');
  }],
  ['分段：發球輪／接發輪、拍數區間的回合數與時間（量測）', (L) => {
    const r = L.tableTennisLoad(handMatch());
    assert.equal(r.phase.Us.n + r.phase.Opp.n, 12, '12 個正式回合（判罰、重發不算）');
    assert.equal(r.bins.find(b => b.id === '3-4').n, 12);
    assert.equal(r.bins.find(b => b.id === '3-4').timed, 11);
  }],
  ['沒有移動距離：分析頁的說明文字存在；閘門表的距離、速度、加減速是隱藏；輸出裡沒有距離', (L) => {
    assert.match(L.NO_DISTANCE_NOTE, /沒有移動距離/); assert.match(L.NO_DISTANCE_NOTE, /沒有追蹤球員的位置/);
    for (const k of ['dist', 'speed', 'accel']) assert.equal(L.GATES[k], 'hidden');
    const r = L.tableTennisLoad(handMatch());
    assert.ok(!('dist' in r) && !('distance' in r) && !('speed' in r));
  }],
];
const odChecks = [
  ['播放標註：每一拍有時刻的才有；球種標籤放在畫面上下（我方在下）；比分照時間累計（第 1 局打完後是第 2 局 0:0）', (O) => {
    const m = handMatch(), d = O.overlayData(m, {});
    assert.equal(d.shots.length, 11 * 3, '沒有時間的回合的拍子不算');
    assert.equal(d.edgeOf('Us'), 'bottom'); assert.equal(d.edgeOf('Opp'), 'top');
    assert.ok(d.shots.every(s => !s.suggested), '人工標記不標建議');
    assert.deepEqual(d.score(0).values, [0, 0]);
    assert.deepEqual(d.score(3).values, [1, 0]);
    const s2 = d.score(150);
    assert.equal(s2.game, 2); assert.deepEqual(s2.values, [0, 0]);
    assert.deepEqual(d.score(204).values, [1, 0]);
    assert.equal(d.shots[0].group, 'serve'); assert.equal(d.shots[1].group, 'receive');
    // 自動找回合來的回合（rally.auto），它的拍子標「建議」
    const am = handMatch(); am.rallies[0] = { ...am.rallies[0], auto: { conf: 0.7 } };
    const da = O.overlayData(am, {});
    assert.ok(da.shots.filter(x => x.rally === 0).every(x => x.suggested) && da.shots.filter(x => x.rally !== 0).every(x => !x.suggested));
  }],
  ['總結卡：說明裡有「沒有移動距離」；各局比分與回合數；沒有時間時說明沒有時間結構', (O) => {
    const m = handMatch();
    const s = O.summarySpec(m, { load: LOAD.tableTennisLoad(m) });
    assert.ok(s.footer.some(([t]) => /沒有移動距離/.test(t)));
    assert.ok(s.footer.some(([t]) => /工作：休息 \d+\.\d\d ± \d+\.\d\d（估計）/.test(t) && /±0\.4 秒/.test(t)), '估計值帶 ±');
    assert.equal(s.tiles[0].v, '11-0 1-1', '判罰一分也記在比分'); assert.equal(s.tiles[1].v, '12');
    const r = createMatch({ discipline: 'MS', id: 'x', now: NOW });
    const s2 = O.summarySpec(addRally(r, { winner: 'Us', totalShots: 3 }, NOW), { load: LOAD.tableTennisLoad(addRally(r, { winner: 'Us', totalShots: 3 }, NOW)) });
    assert.ok(s2.footer.some(([t]) => /沒有回合時間/.test(t)));
  }],
];
for (const [name, fn] of checks) test(`桌球時間結構：${name}`, () => fn(LOAD));
for (const [name, fn] of odChecks) test(`桌球播放標註與總結卡：${name}`, () => fn(OD));
test('桌球時間結構：示範比賽算得出來，每一項都不是 NaN', () => {
  const r = LOAD.tableTennisLoad(demoMatch({ seed: 7, discipline: 'MS' }));
  for (const k of ['rallyDur', 'restDur', 'ratio', 'effectiveShare', 'density', 'serveGap']) assert.ok(r[k].show && Number.isFinite(r[k].value) && Number.isFinite(r[k].err), k);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/table-tennis');
const rewrite = (src) => src.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${pathToFileURL(path.join(DIR, rel)).href}'`);
const MUTANTS = [
  ['load.js', checks, [
    ['判罰也算', [[".filter(x => x.r.kind !== 'penalty')", '']]],
    ['局間休息也算', [['const games = [...new Set(list.map(x => x.game))];', 'const games = [1];'], ['const T = temporalLoad(list.filter(x => x.game === g));', 'const T = temporalLoad(list);']]],
    ['按鍵的不確定度沒有用', [['inputs.map(p => ({ value: p.value, sd: PRESS_SD }))', 'inputs.map(p => ({ value: p.value, sd: 0 }))']]],
    ['準備時間不看是不是同一局', [['if (a.game !== b.game || !fin(a.tEnd)', 'if (!fin(a.tEnd)']]],
    ['擊球頻率除錯', [['.map(x => x.shots / (x.tEnd - x.tStart));', '.map(x => x.shots / (x.tEnd - x.tStart + 1));']]],
    ['一個回合也算有效比例', [['effectiveShare: n >= 2 && span > 0 ? work / span : null', 'effectiveShare: span > 0 ? work / span : null']]],
  ]],
  ['overlay-data.js', odChecks, [
    ['標籤上下反了', [["edgeOf: (team) => (team === 'Us' ? 'bottom' : 'top'),", "edgeOf: (team) => (team === 'Us' ? 'top' : 'bottom'),"]]],
    ['比分不看時間', [['for (const x of ends) if (x.t <= t + 1e-9) last = x;', 'for (const x of ends) last = x;']]],
    ['沒有時刻的拍子也算', [['      if (!fin(s.t)) return;\n', '']]],
    ['自動找的回合不標建議', [['suggested: !!r.auto,', 'suggested: false,']]],
    ['卡片上的估計值沒有 ±', [["(e.level === 'estimate' && fin(e.err) ? `${e.value.toFixed(d)} ± ${e.err.toFixed(d)}` : e.value.toFixed(d))", 'e.value.toFixed(d)']]],
  ]],
];
for (const [file, cs, mutants] of MUTANTS) {
  test(`桌球 ${file}：故意改壞每一處，檢查都會抓到（${mutants.length} 處）`, async () => {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-load-mut-'));
    try {
      for (const [k, [name, pairs]] of mutants.entries()) {
        let m = src;
        for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${file}：${name}）`); m = m.replace(from, to); }
        const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
        fs.writeFileSync(f, rewrite(m));
        const mod = await import(pathToFileURL(f).href);
        const failed = [];
        for (const [cname, fn] of cs) { try { fn(mod); } catch { failed.push(cname); } }
        assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
