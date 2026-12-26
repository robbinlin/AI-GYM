// 羽球外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.5）：
//   誤差模型（load-core.js，和排球的逐字相同）、模擬雙打的真值軌跡（badminton/auto/sim.js）加三種位置雜訊、近端／遠端拆開與加總、
//   工作／休息（局間不算、人工＝量測、自動＝估計）、擊球頻率、搭檔間距、涵蓋面積、track.load 的驗證、movementStats 舊輸出不變。
// 最後是「故意改壞」：load.js 改壞一處，至少一項檢查會失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as CORE from '../../js/sports/badminton/load-core.js';
import * as LOAD from '../../js/sports/badminton/load.js';
import { simulateObservations } from '../../js/sports/badminton/auto/sim.js';
import { analyzeObservations } from '../../js/sports/badminton/auto/index.js';
import { calibrateBadminton } from '../../js/sports/badminton/auto/court.js';
import { validateMatch, createMatch, cleanTrackLoad, TRACK_SIGMA_K_MAX } from '../../js/sports/badminton/model.js';
import { movementStats } from '../../js/sports/badminton/stats.js';
import { coreChecks } from './volleyball-load-checks.mjs';
import { addNoise } from './volleyball-load-synth.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/badminton');

test('羽球外部負荷：load-core.js 和排球的逐字相同（只有檔頭第一行不同）', () => {
  const a = fs.readFileSync(path.join(here, '../../js/sports/volleyball/load-core.js'), 'utf8').split('\n').slice(1).join('\n');
  const b = fs.readFileSync(path.join(DIR, 'load-core.js'), 'utf8').split('\n').slice(1).join('\n');
  assert.equal(b, a);
});
for (const [name, fn] of coreChecks) test(`羽球外部負荷（誤差模型）：${name}`, () => fn(CORE));

// ---------- 模擬雙打的真值軌跡（match.track 約每 0.24 秒一筆，和自動分析一樣） ----------
function simTruth(seed) {
  const sim = simulateObservations({ seed, rallies: 12, discipline: 'MD' });
  const wins = sim.truth.rallies.map(r => [r.tStart, r.tEnd]);
  const inW = (t) => wins.some(([a, b]) => t >= a && t <= b);
  return Object.entries(sim.truth.players).map(([code, a]) => {
    let D = 0;
    for (let i = 1; i < a.length; i++) if (inW(a[i][0]) && inW(a[i - 1][0])) D += Math.hypot(a[i][1] - a[i - 1][1], a[i][2] - a[i - 1][2]);
    const step = Math.max(1, Math.round(0.2 / (a[1][0] - a[0][0])));
    const s = a.filter((_, i) => i % step === 0).map(q => (inW(q[0]) ? { t: q[0], x: q[1], y: q[2] } : { t: q[0], x: null, y: null }));
    return { code, D, s };
  });
}
const SIMS = [3, 8].flatMap(simTruth);
test('羽球外部負荷：模擬雙打的真值軌跡（約每 0.24 秒一筆）加 σ = 0.05 m 雜訊，回合內的移動距離誤差 ≤ 5 %（2 場 × 4 人）', () => {
  SIMS.forEach((p, k) => {
    const r = CORE.loadWithError(addNoise(p.s, 0.05, 30 + k), { sigmaK: 0.006 });
    assert.ok(Math.abs(r.distance.value - p.D) / p.D <= 0.05, `${p.code}：${((r.distance.value - p.D) / p.D * 100).toFixed(1)} %`);
  });
});
test('羽球外部負荷：σ = 0.15／0.30 m 時標 noisy（不列入全隊加總），而且算出的 ± 超過 30 %（介面寫「估不準」）', () => {
  for (const sigma of [0.15, 0.30]) SIMS.forEach((p, k) => {
    const r = CORE.loadWithError(addNoise(p.s, sigma, 50 + k), { sigmaK: 0.006 });
    if (sigma === 0.30) assert.ok(r.flags.includes('noisy'), `${p.code} σ=${sigma} 要標 noisy（雜訊估計 ${r.noise?.toFixed(3)}）`);
    assert.ok(r.distance.err / r.distance.value > 0.3 || r.flags.includes('noisy'), `${p.code} σ=${sigma}：±${(r.distance.err / r.distance.value * 100).toFixed(0)} %`);
  });
});
// 規格 B.5「容許值同 B.4」：σ = 0.15／0.30 m 時 ≤ 10／20 %。match.track 約每 0.24 秒一筆（每秒 5 筆的上限、觀測每 0.08 秒一格），0.4 秒的低通裡只有自己一筆，雜訊擋不掉（+26〜+116 %）。
// 照規則不放寬，記成待辦（docs/badminton/TEST_REPORT.md）；auto/ 的既有檔不能改，取樣率要加高是之後的工作。
for (const [sigma, tol] of [[0.15, 0.10], [0.30, 0.20]]) {
  test(`羽球外部負荷：σ = ${sigma} m 時距離誤差 ≤ ${tol * 100} %（規格門檻；約每 0.24 秒一筆做不到）`, { todo: true }, () => {
    SIMS.forEach((p, k) => {
      const r = CORE.loadWithError(addNoise(p.s, sigma, 50 + k), { sigmaK: 0.006 });
      assert.ok(Math.abs(r.distance.value - p.D) / p.D <= tol, `${p.code}：${((r.distance.value - p.D) / p.D * 100).toFixed(1)} %`);
    });
  });
}

// ---------- 手寫的比賽 ----------
/** 一場手寫的雙打：rallies（[tStart, tEnd, game, auto]）、每位球員的位置函數（match 座標）。 */
function fakeMatch({ rallies, pos, load = { nearTeam: 'Us', sigmaK: { near: 0.01, far: 0.02 } }, sideChanges = [], edited = false, shots = 4 }) {
  const m = createMatch({ discipline: 'MD', title: 't', mode: 'shot', ...(edited ? { edited: true } : {}) });
  m.meta.sideChanges = sideChanges;
  m.rallies = rallies.map(([a, b, game, auto], i) => ({
    id: `R${i + 1}`, game: game ?? 1, tStart: a, tEnd: b, winner: 'Us', shots: Array.from({ length: shots }, (_, k) => ({ t: a + (k + 0.5) * (b - a) / shots, team: k % 2 ? 'Opp' : 'Us', player: k % 2 ? '1' : 'A', ...(auto ? { auto: { conf: 0.8, fields: ['t', 'team', 'player'] } } : {}) })),
    ...(auto ? { auto: { conf: 0.8, winnerFrom: null, issues: [] } } : {}),
  }));
  const T = Math.max(...rallies.map(r => r[1])) + 2;
  const players = {};
  for (const code of ['Us_A', 'Us_B', 'Opp_1', 'Opp_2']) { players[code] = []; for (let t = 0; t <= T; t += 0.2) { const p = pos(code, t); players[code].push([+t.toFixed(2), p[0], p[1]]); } }
  m.track = { hz: 5, players, ...(load ? { load } : {}) };
  return m;
}
/** 左右移動：x = 1.5·sin(2πt／4)（最快約 2.4 m/s）；y 固定在自己的半場（前場 2.5 m、後場 5 m）。 */
const shuttle = (code, t) => { const x = 1.5 * Math.sin(2 * Math.PI * t / 4); const us = code.startsWith('Us'); const y = (us ? -1 : 1) * (code.endsWith('B') || code.endsWith('2') ? 5 : 2.5); return [x, y]; };
/** 真值：回合內 |dx/dt| 的積分。 */
const shuttleTruth = (wins) => wins.reduce((D, [a, b]) => { let d = 0; for (let t = a; t < b; t += 1e-3) d += Math.abs(1.5 * 2 * Math.PI / 4 * Math.cos(2 * Math.PI * t / 4)) * 1e-3; return D + d; }, 0);
const twoGames = [[2, 12, 1], [24, 30, 1], [44, 56, 1], [70, 80, 2], [95, 101, 2]];

const checks = [
  ['近端與遠端：影片開始時我方在近端、第 2 局換邊；遠端的時段另外算、不列入全隊加總；一直在遠端的球員距離不顯示', (L) => {
    const m = fakeMatch({ rallies: twoGames, pos: shuttle, sideChanges: [{ t: 62, nearTeam: 'Opp', game: 2 }] });
    const out = L.badmintonLoad(m);
    const ua = out.players.find(p => p.code === 'Us_A'), o1 = out.players.find(p => p.code === 'Opp_1');
    assert.ok(ua.nNear > 0 && ua.nFar > 0 && o1.nNear > 0 && o1.nFar > 0, '兩隊都有近端與遠端的時段');
    // 我方第 1 局（2–12、24–30、44–56 秒）在近端；對方第 2 局（70–80、95–101）在近端
    close(ua.nNear, (10 + 6 + 12) * 5 + 3, 3, '我方近端樣本數'); close(o1.nNear, (10 + 6) * 5 + 2, 3, '對方近端樣本數');
    assert.ok(ua.distFar && ua.distFar.show, '遠端的距離是估計（信心低）');
    close(ua.distPerRally.value, ua.dist.value / 3, 1e-9, '每回合＝近端距離 ÷ 他在近端的 3 個回合');
    close(out.teams.Us.dist.value, out.players.filter(p => p.team === 'Us').reduce((a, p) => a + p.dist.value, 0), 1e-9, '加總只算近端');
    const all = fakeMatch({ rallies: twoGames, pos: shuttle });
    const o = L.badmintonLoad(all);
    assert.equal(o.players.find(p => p.code === 'Opp_1').dist.show, false, '一直在遠端：不顯示');
    assert.equal(o.teams.Opp.n, 0); assert.equal(o.teams.Opp.dist.show, false);
    assert.equal(o.players.find(p => p.code === 'Opp_1').hsr.level, 'hidden', '遠端的高速移動隱藏');
  }],
  ['距離：左右移動（每秒 5 筆），回合內的距離和真值相差 ≤ 10 %（規格 B.5 近端 ±10–15 %）、真值在 ± 2 個標準差內；只算回合進行中', (L) => {
    const m = fakeMatch({ rallies: twoGames, pos: shuttle });
    const ua = L.badmintonLoad(m).players.find(p => p.code === 'Us_A');
    const D = shuttleTruth(twoGames);
    assert.ok(Math.abs(ua.dist.value - D) / D <= 0.10, `${ua.dist.value} vs ${D}`);
    assert.ok(Math.abs(ua.dist.value - D) <= 2 * ua.dist.err, `± ${ua.dist.err}`);
    assert.ok(ua.dist.err > 0 && ua.dist.level === 'estimate' && ua.dist.show);
    close(ua.distPerRally.value, ua.dist.value / 5, 1e-9, '每回合'); close(ua.distPerRally.err, ua.dist.err / 5, 1e-9, '每回合的 ±');
    close(ua.distPerShot.value, ua.dist.value / 20, 1e-9, '每拍（5 回合 × 4 拍）');
  }],
  ['沒有 track.load 的舊紀錄：距離類寫「重新自動分析後顯示」，不是 0 或 NaN', (L) => {
    const m = fakeMatch({ rallies: twoGames, pos: shuttle, load: null });
    const out = L.badmintonLoad(m);
    const ua = out.players.find(p => p.code === 'Us_A');
    assert.equal(ua.dist.show, false); assert.match(ua.dist.reason, /重新自動分析後顯示/);
  }],
  ['工作／休息：手寫 5 個回合（2 局）逐位核對；局間休息不算；人工標記＝量測；自動＝估計（每個邊界 ±0.5 秒，propagate）；精華剪輯不算休息', (L) => {
    const m = fakeMatch({ rallies: twoGames, pos: shuttle });
    const W = L.badmintonWorkRest(m);
    // 第 1 局：工作 10+6+12＝28、休息 12+14＝26、範圍 54；第 2 局：工作 10+6＝16、休息 15、範圍 31
    close(W.work.value, 44, 1e-9, '工作'); close(W.rest.value, 41, 1e-9, '休息'); close(W.ratio.value, 44 / 41, 1e-12, '比值');
    close(W.effectiveShare.value, 44 / 85, 1e-12, '有效比例'); close(W.density.value, 5 / (85 / 60), 1e-9, '密度');
    assert.equal(W.level, 'measure'); assert.equal(W.work.err, 0);
    const A = L.badmintonWorkRest(fakeMatch({ rallies: twoGames.map(r => [...r, true]), pos: shuttle }));
    assert.equal(A.level, 'estimate');
    close(A.work.err, 0.5 * Math.sqrt(10), 1e-6, '工作的 ±（10 個邊界）'); close(A.rest.err, 0.5 * Math.sqrt(6), 1e-6, '休息的 ±（3 段休息 × 2 個邊界）');
    const E = L.badmintonWorkRest(fakeMatch({ rallies: twoGames, pos: shuttle, edited: true }));
    assert.equal(E.rest.show, false); assert.match(E.rest.reason, /精華剪輯/); assert.equal(E.work.show, true);
  }],
  ['工作／休息：篩選與沒有時間的回合（第 1 輪審查第 3 項）——沒選到、沒時間的回合不會被當成休息；有篩選時有效比例與密度不算', (L) => {
    // 五個 10 秒的回合、中間各休息 10 秒（同一局）：真值 工作 50、休息 40、比值 1.25
    const five = [[0, 10, 1], [20, 30, 1], [40, 50, 1], [60, 70, 1], [80, 90, 1]];
    const m = fakeMatch({ rallies: five, pos: shuttle });
    const all = L.badmintonWorkRest(m);
    close(all.work.value, 50, 1e-9); close(all.rest.value, 40, 1e-9); close(all.ratio.value, 1.25, 1e-12);
    // 篩選只留 R1、R3、R5：兩兩不相鄰 → 沒有休息可以算（不是 60）
    const f = L.badmintonWorkRest(m, new Set(['R1', 'R3', 'R5']));
    close(f.work.value, 30, 1e-9); assert.equal(f.rest.show, false); assert.equal(f.ratio.show, false);
    assert.equal(f.effectiveShare.show, false); assert.match(f.effectiveShare.reason, /夾著沒選到/); assert.equal(f.filtered, true);
    // 留 R1、R2、R4：只有 R1–R2 相鄰 → 休息 10
    close(L.badmintonWorkRest(m, new Set(['R1', 'R2', 'R4'])).rest.value, 10, 1e-9);
    // R2 沒有時間：R1–R2、R2–R3 的休息都不算 → 休息 20（R3–R4、R4–R5）
    const un = fakeMatch({ rallies: five, pos: shuttle, shots: 0 });
    un.rallies[1].tStart = null; un.rallies[1].tEnd = null;
    const u = L.badmintonWorkRest(un);
    close(u.rest.value, 20, 1e-9); close(u.work.value, 40, 1e-9); assert.equal(u.untimed, 1);
  }],
  ['預設的畫面（最後一個回合還沒記完、不在選到的回合裡）不算「有篩選」：有效比例與密度照樣顯示；選到的回合之間夾著沒選的才算（第 2 輪審查 R2-1）', (L) => {
    const five = [[0, 10, 1], [20, 30, 1], [40, 50, 1], [60, 70, 1], [80, 90, 1]];
    const m = fakeMatch({ rallies: five, pos: shuttle });
    const d = L.badmintonWorkRest(m, new Set(['R1', 'R2', 'R3', 'R4']));
    assert.equal(d.filtered, false); assert.equal(d.effectiveShare.show, true); assert.equal(d.density.show, true);
    close(d.effectiveShare.value, 40 / 70, 1e-12); close(d.rest.value, 30, 1e-9);
    assert.equal(L.badmintonWorkRest(m, new Set(['R2', 'R3', 'R4', 'R5'])).filtered, false, '局頭沒選到也不算');
    assert.equal(L.badmintonWorkRest(m, new Set(['R1', 'R2', 'R4', 'R5'])).filtered, true, '中間夾著沒選的');
  }],
  ['沒有東西可以算的不寫成 0：一個回合時休息、比值、有效比例、密度寫「資料不足」', (L) => {
    const one = L.badmintonWorkRest(fakeMatch({ rallies: [[2, 9, 1]], pos: shuttle }));
    assert.equal(one.work.show, true);
    for (const k of ['rest', 'ratio', 'effectiveShare', 'density']) { assert.equal(one[k].show, false, k); assert.match(one[k].reason, /資料不足/, k); }
  }],
  ['擊球頻率：人工標記＝量測（平均拍數 ÷ 回合時間）；自動＝估計並標建議', (L) => {
    const m = fakeMatch({ rallies: twoGames, pos: shuttle });
    const r = L.shotRateOf(m);
    close(r.value.value, (4 / 10 + 4 / 6 + 4 / 12 + 4 / 10 + 4 / 6) / 5, 1e-12); assert.equal(r.value.level, 'measure'); assert.equal(r.suggested, false);
    const a = L.shotRateOf(fakeMatch({ rallies: twoGames.map(x => [...x, true]), pos: shuttle }));
    assert.equal(a.value.level, 'estimate'); assert.equal(a.suggested, true); assert.ok(a.value.err > 0);
  }],
  ['搭檔間距：同隊兩人縱向差 2.5 m、橫向一樣（加 4 cm 抖動）→ 間距中位數約 2.5 m、前後站位 100 %；間距的 ± ＝ √((中位數·σk)² + 2·雜訊²)；比例 100 % 時 ± 也不是 0（加半個）', (L) => {
    // 位置加一點固定的抖動（約 4 cm），讓雜訊項不是 0
    const jit = (code, t) => { const [x, y] = shuttle(code, t); const k = code.length; return [x + 0.04 * Math.sin(t * 91.7 + k), y + 0.04 * Math.sin(t * 57.3 + 2 * k)]; };
    const m = fakeMatch({ rallies: twoGames, pos: jit });
    const out = L.badmintonLoad(m), P = out.partner.Us;
    close(P.gap.value, 2.5, 0.1);
    assert.ok(out.players.filter(p => p.team === 'Us').every(p => p.noise > 0.005), '近端的雜訊估得到');
    const noise = [out.players.find(p => p.code === 'Us_A').noise, out.players.find(p => p.code === 'Us_B').noise].sort((a, b) => a - b);
    close(P.gap.err, Math.hypot(P.gap.value * 0.01, Math.SQRT2 * (noise[0] + noise[1]) / 2), 1e-6, '間距的 ±');
    assert.equal(P.frontBack.value, 1);
    const pt = (5 + 0.5) / 6; close(P.frontBack.err, Math.sqrt(pt * (1 - pt) / 5), 1e-9, '比例的 ±（5 個回合）');
  }],
  ['涵蓋面積：二維常態 σx = 1、σy = 0.5 的 95 % 橢圓 π·5.991·0.5（±8 %）；比例尺項＝2·σk·面積；位置雜訊讓面積偏大的幅度算進 ±', (L) => {
    let a = 1; const R = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
    const n = () => { let u = 0; while (u <= 1e-12) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); };
    const s = Array.from({ length: 4000 }, () => ({ x: n(), y: 0.5 * n() }));
    const c = L.coverWithError(s, 0.05, 0);
    assert.ok(Math.abs(c.value - Math.PI * 5.991 * 0.5) / (Math.PI * 5.991 * 0.5) < 0.08, `${c.value}`);
    close(c.err, 2 * 0.05 * c.value, 1e-3 * c.value, '比例尺項');
    const c2 = L.coverWithError(s, 0, 0.3);
    assert.ok(c2.err > 0.05 * c2.value, '雜訊項');
    assert.equal(L.coverWithError(s.slice(0, 4), 0.05, 0).value, null);
  }],
  ['track.load：相對比例尺誤差的公式（相機位置 ÷ 距離、重投影 × 每像素公尺數 ÷ 13.4 m）；遠的半場比較大', (L) => {
    const cam = { C: [0, -14, 6], sigmaC: 0.1, rmsPx: 2, groundSigma: () => ({ major: 0.01 }) };
    const i = L.trackLoadInfo(cam, 'Opp');
    const dN = Math.hypot(0, -14 + 3.35, 6), dF = Math.hypot(0, -14 - 3.35, 6);
    close(i.sigmaK.near, Math.hypot(0.1 / dN, 2 * 0.01 / 13.4), 1e-5); close(i.sigmaK.far, Math.hypot(0.1 / dF, 2 * 0.01 / 13.4), 1e-5);
    assert.equal(i.nearTeam, 'Opp'); assert.equal(L.trackLoadInfo({}), null);
    // 太大的（≥ 0.5）不存（第 1 輪審查第 1 項：只用四個點校正時可能 > 1，存進去之後整場打不開）
    assert.equal(L.trackLoadInfo({ ...cam, sigmaC: 8 }), null);
    assert.equal(L.trackLoadInfo({ ...cam, sigmaC: 0.1, C: [0, -14, 6], groundSigma: () => ({ major: 10 }) }), null);
  }],
  ['閘門：加減速隱藏；輸出裡沒有加減速的數字', (L) => {
    assert.equal(L.GATES.accel, 'hidden');
    // 高速移動次數隱藏（第 1 輪審查第 5 項）：閘門被改回估計時這裡會失敗
    assert.equal(L.GATES.hsr, 'hidden'); assert.equal(L.GATES.hsrFar, 'hidden');
    assert.ok(L.badmintonLoad(fakeMatch({ rallies: twoGames, pos: shuttle })).players.every(p => p.hsr.level === 'hidden' && !p.hsr.show));
    const p = L.badmintonLoad(fakeMatch({ rallies: twoGames, pos: shuttle })).players[0];
    assert.ok(!('accel' in p) && !('accelCount' in p));
  }],
];
for (const [name, fn] of checks) test(`羽球外部負荷：${name}`, () => fn(LOAD));

test('羽球外部負荷：validateMatch 保留 track.load、拒絕格式錯的；movementStats 的舊輸出不受影響（有沒有 track.load 都一樣）', () => {
  const m = fakeMatch({ rallies: twoGames, pos: shuttle });
  const v = validateMatch(m);
  assert.equal(v.ok, true, v.errors?.join());
  assert.deepEqual(v.match.track.load, { nearTeam: 'Us', sigmaK: { near: 0.01, far: 0.02 } });
  // 不合格的 track.load（第 1 輪審查第 1 項）：比賽紀錄照樣能開，只是丟掉 track.load、在 warnings 記一句；已經存下來的壞紀錄也能開
  for (const load of [{ nearTeam: 'X', sigmaK: { near: 0.01, far: 0.02 } }, { nearTeam: 'Us', sigmaK: { near: 1.2, far: 0.3 } }, { nearTeam: 'Us', sigmaK: { near: 0.2, far: 0.6 } }]) {
    const bad = validateMatch(JSON.parse(JSON.stringify({ ...m, track: { ...m.track, load } })));
    assert.equal(bad.ok, true, bad.errors?.join());
    assert.equal(bad.match.track.load, undefined); assert.ok(bad.warnings.some(w => /track\.load/.test(w)));
    assert.equal(cleanTrackLoad({ ...m, track: { ...m.track, load } }).track.load, undefined, '存檔前拿掉');
  }
  assert.equal(cleanTrackLoad(m), m, '合格的原樣');
  assert.equal(TRACK_SIGMA_K_MAX, 0.5);
  const noLoad = fakeMatch({ rallies: twoGames, pos: shuttle, load: null });
  assert.deepEqual(movementStats(validateMatch(noLoad).match), movementStats(v.match));
  assert.deepEqual(movementStats(validateMatch(noLoad).match), movementStats(noLoad));
});

test('羽球外部負荷：真的自動分析（模擬觀測 → analyzeObservations → track.load），近端那一隊的距離加總和真值相差 ≤ 15 %，而且真值在 ± 2 個標準差內（4 場 × 12 回合；第 1 輪審查第 4 項）', () => {
  for (const seed of [1, 3, 5, 9]) {
  const sim = simulateObservations({ seed, rallies: 12, discipline: 'MD' });
  const cam = calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
  const out = analyzeObservations({ frames: sim.frames, cam, meta: sim.meta, fps: sim.fps, audio: sim.audio });
  const m = validateMatch({ ...out.match, track: { ...out.match.track, load: LOAD.trackLoadInfo(cam, sim.meta.nearTeam) } }).match;
  const L = LOAD.badmintonLoad(m);
  const near = L.players.filter(p => p.dist.show);
  assert.equal(near.length, 2);
  const wins = m.rallies.map(r => [r.tStart, r.tEnd]);
  const inW = (t) => wins.some(([a, b]) => t >= a && t <= b);
  let D = 0;
  for (const p of near) {
    const a = sim.truth.players[p.code];
    for (let i = 1; i < a.length; i++) if (inW(a[i][0]) && inW(a[i - 1][0])) D += Math.hypot(a[i][1] - a[i - 1][1], a[i][2] - a[i - 1][2]);
  }
  const team = L.teams[near[0].team].dist;
  assert.ok(Math.abs(team.value - D) / D <= 0.15, `種子 ${seed}：${team.value.toFixed(1)} ± ${team.err.toFixed(1)} vs 真值 ${D.toFixed(1)}`);
  assert.ok(Math.abs(team.value - D) <= 2 * team.err, `種子 ${seed}：${team.value.toFixed(1)} ± ${team.err.toFixed(1)} 沒有涵蓋真值 ${D.toFixed(1)}`);
  }
});

const rewrite = (src) => src.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${pathToFileURL(path.join(DIR, rel)).href}'`);
const MUTANTS = [
  ['遠端也列入加總', [["players.push({\n        code, team, nNear: nValid(near), nFar: nValid(far), low: lowN, inTotal: dist.show && !lowN,", "players.push({\n        code, team, nNear: nValid(near), nFar: nValid(far), low: lowN, inTotal: true,"], ['raw.push({ code, team, r: rN, inTotal: dist.show && !lowN });', 'raw.push({ code, team, r: { ...rN, distance: { ...rN.distance, value: rN.distance.value + rF.distance.value } }, inTotal: dist.show && !lowN });']]],
  ['不管換邊', [['const isNear = info ? nearTeamAt(sc, t, info.nearTeam) === team : true;', 'const isNear = info ? info.nearTeam === team : true;']]],
  ['局間休息也算', [['const games = [...new Set(list.map(x => x.game))];', 'const games = [1];'], ['const T = temporalLoad(l.filter(x => x.game === g));', 'const T = temporalLoad(l);']]],
  ['自動的邊界沒有誤差', [["inputs.push({ i, k: 'tStart', value: x.tStart, sd: x.auto ? BOUNDARY_SD : 0 }); inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: x.auto ? BOUNDARY_SD : 0 });", "inputs.push({ i, k: 'tStart', value: x.tStart, sd: 0 }); inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: 0 });"]]],
  ['涵蓋面積的比例尺用一次方', [['const scaleTerm = fin(sigmaK) ? propagate(({ u }) => A * u * u,', 'const scaleTerm = fin(sigmaK) ? propagate(({ u }) => A * u,']]],
  ['每回合距離除錯數', [["distPerRally: perEst(dist, nearWins.length,", "distPerRally: perEst(dist, wins.length,"]]],
  ['只算回合進行中沒有做', [['near.push(ok && isNear ? p : gap); far.push(ok && !isNear ? p : gap);', 'near.push(isNear ? p : gap); far.push(!isNear ? p : gap);']]],
  ['比例尺誤差少了相機位置那一項', [['const a = fin(cam.sigmaC) && d > 0 ? cam.sigmaC / d : NaN;', 'const a = NaN;']]],
  ['比例尺誤差沒有上限', [['if (!fin(near) || !fin(far) || near >= TRACK_SIGMA_K_MAX || far >= TRACK_SIGMA_K_MAX) return null;', 'if (!fin(near) || !fin(far)) return null;']]],
  ['篩選沒選到的回合也當成相鄰', [['const ok = (!want || want.has(r.id)) && fin(a) && fin(b) && b > a;', 'const ok = fin(a) && fin(b) && b > a;'], ['  const list = all.map(r => {', '  const list = all.filter(r => !want || want.has(r.id)).map(r => {']]],
  ['沒有時間的回合被拿掉（前後變成相鄰）', [['    return { tStart: ok ? a : null, tEnd: ok ? b : null, game: r.game ?? 1, auto: !!r.auto, sel: !want || want.has(r.id) };\n  });', '    return { tStart: ok ? a : null, tEnd: ok ? b : null, game: r.game ?? 1, auto: !!r.auto, sel: !want || want.has(r.id) };\n  }).filter(x => x.tStart != null);']]],
  ['局頭局尾沒選到也算有篩選', [['return sel.length > 0 && idx.some(i => i > sel[0] && i < sel[sel.length - 1] && !want.has(all[i].id));', 'return idx.some(i => !want.has(all[i].id));']]],
  ['沒有休息時寫成 0', [['work: n ? work : null, rest: !edited && nr ? rest : null, n,', 'work: n ? work : null, rest: !edited ? rest : null, n,']]],
  ['間距的 ± 少了雜訊項', [['fin(noise) ? Math.SQRT2 * noise : NaN) : NaN;', '0) : NaN;']]],
  ['比例的 ± 沒有加半個', [['const pt = fin(fb) && nR > 0 ? (fb * nR + 0.5) / (nR + 1) : NaN;', 'const pt = fin(fb) && nR > 0 ? fb : NaN;']]],
];
test(`羽球 load.js：故意改壞每一處，檢查都會抓到（${MUTANTS.length} 處）`, async () => {
  const src = fs.readFileSync(path.join(DIR, 'load.js'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-load-mut-'));
  try {
    for (const [k, [name, pairs]] of MUTANTS.entries()) {
      let m = src;
      for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${name}）`); m = m.replace(from, to); }
      const f = path.join(dir, `load-${k}.mjs`);
      fs.writeFileSync(f, rewrite(m));
      const mod = await import(pathToFileURL(f).href);
      const failed = [];
      for (const [cname, fn] of checks) { try { fn(mod); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
