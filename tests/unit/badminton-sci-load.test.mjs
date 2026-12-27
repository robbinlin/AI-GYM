// 羽球移動距離（每回合、每局、整場）、每局拆分、負荷摘要（docs/badminton/SCIENCE_SPEC.md B.2、B.4），
// 以及 D.1 驗收第 2 項：沒有 match.sci、track.hi 的紀錄，badmintonLoad、movementStats、兩份既有 CSV 的輸出和基準分支逐項相同（直接比基準分支的程式）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as SL from '../../js/sports/badminton/sci-load.js';
import { simulateObservations, makeRng } from '../../js/sports/badminton/auto/sim.js';
import { analyzeObservations } from '../../js/sports/badminton/auto/index.js';
import { calibrateBadminton } from '../../js/sports/badminton/auto/court.js';
import { createMatch, validateMatch } from '../../js/sports/badminton/model.js';
import { makeDemoMatch } from '../../js/sports/badminton/demo.js';
import { badmintonLoad, trackLoadInfo } from '../../js/sports/badminton/load.js';
import { movementStats } from '../../js/sports/badminton/stats.js';
import { ralliesCsv, shotsCsv, shotsSciCsv, eventsCsv, SHOT_FIELDS, SHOT_EXTRA_FIELDS, SHOT_SCI_FIELDS } from '../../js/sports/badminton/export.js';
import { runMutants, median } from './badminton-sci-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '../..');
const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);

/** 模擬單打的真值軌跡（sim.js，每 0.08 秒一筆＝12.5 筆／秒）加位置雜訊 σ，當成 match.track（有 track.load）。 */
function truthMatch(seed, sig) {
  const sim = simulateObservations({ seed, rallies: 10, discipline: 'MS' });
  const R = makeRng(seed * 31);
  const m = createMatch({ discipline: 'MS', now: '2026-01-01T00:00:00.000Z', id: `bm-t${seed}` });
  m.rallies = sim.truth.rallies.map(r => ({ tStart: r.tStart, tEnd: r.tEnd, shots: [], winner: r.winner }));
  const players = {};
  for (const [c, a] of Object.entries(sim.truth.players)) players[c] = a.map(q => [q[0], +(q[1] + R.normal(0, sig)).toFixed(3), +(q[2] + R.normal(0, sig)).toFixed(3)]);
  m.track = { hz: 12.5, players, load: { nearTeam: sim.truth.nearTeam, sigmaK: { near: 0.02, far: 0.06 } } };
  const v = validateMatch(m); assert.ok(v.ok, v.errors.join(';'));
  return { m: v.match, sim };
}
function rallyEval(M, sig, seeds = 6) {
  const rel = []; let cov = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { m, sim } = truthMatch(seed, sig);
    const code = sim.truth.nearTeam === 'Us' ? 'Us_A' : 'Opp_1';
    for (const r of m.rallies) {
      const tr = sim.truth.players[code].filter(q => q[0] >= r.tStart && q[0] <= r.tEnd);
      let D = 0; for (let i = 1; i < tr.length; i++) D += Math.hypot(tr[i][1] - tr[i - 1][1], tr[i][2] - tr[i - 1][2]);
      const e = M.distRally(m, code, r.id).near;
      if (e.value == null || !Number.isFinite(e.err)) continue;
      rel.push((e.value - D) / D);
      if (Math.abs(e.value - D) <= 2 * e.err) cov++;
    }
  }
  return { bias: median(rel), abs: median(rel.map(Math.abs)), cover: cov / rel.length, n: rel.length };
}
const checkRally = (M) => {
  const a = rallyEval(M, 0.05), b = rallyEval(M, 0.15);
  assert.ok(a.abs <= 0.08, `σ 0.05 m：回合距離誤差中位數 ${a.abs.toFixed(3)}`);
  assert.ok(b.abs <= 0.15, `σ 0.15 m：回合距離誤差中位數 ${b.abs.toFixed(3)}`);
  assert.ok(b.cover >= 0.9, `σ 0.15 m：±2σ 涵蓋 ${b.cover.toFixed(3)}`);
};
test('每回合距離：sim.js 真值加 σ = 0.05／0.15 m、12.5 筆／秒，誤差中位數 ≤ 8／15 %；σ = 0.15 m 時真值在 ±2σ 內 ≥ 90 %', () => checkRally(SL));
const checkCover05 = (M) => {
  // 加了靜止門檻項（sci-load.js 的 withDeadband）之後：σ = 0.05 m 也要涵蓋 ≥ 90 %（原本 65 %）
  const a = rallyEval(M, 0.05);
  console.log(`  σ 0.05 m：±2σ 涵蓋 ${(a.cover * 100).toFixed(1)} %（偏差 ${(a.bias * 100).toFixed(1)} %、n=${a.n}）`);
  assert.ok(a.cover >= 0.9, `σ 0.05 m：±2σ 涵蓋 ${a.cover.toFixed(3)}（偏差 ${a.bias.toFixed(3)}）`);
};
test('每回合距離：σ = 0.05 m 時真值在 ±2σ 內 ≥ 90 %（靜止門檻項）', () => checkCover05(SL));

const checkSums = (M) => {
  const { m, sim } = truthMatch(3, 0.05);
  const code = sim.truth.nearTeam === 'Us' ? 'Us_A' : 'Opp_1';
  const G = M.distGames(m, code);
  const per = G.perRally.filter(x => x.raw && Number.isFinite(x.raw.distance.err));
  const sum = per.reduce((a, x) => a + x.raw.distance.value, 0);
  close(G.match.value, sum, 1e-9, '整場＝各回合相加');
  // ± ：比例尺項線性相加、其餘平方和
  const sc = per.reduce((a, x) => a + x.raw.distance.scale, 0);
  const rest = Math.sqrt(per.reduce((a, x) => a + x.raw.distance.bias ** 2 + x.raw.distance.smooth ** 2 + x.raw.distance.sampling ** 2, 0));
  close(G.match.err, Math.hypot(sc, rest), 1e-9, '整場的 ±');
  close(G.games.reduce((a, g) => a + (g.dist.value || 0), 0), G.match.value, 1e-9, '各局相加＝整場');
  assert.ok(per.every(x => x.raw.sigmaK === m.track.load.sigmaK.near), '近端用近端半場的比例尺誤差');
  // 遠端的時段不加總
  const farCode = code === 'Us_A' ? 'Opp_1' : 'Us_A';
  const F = M.distGames(m, farCode);
  assert.equal(F.match.show, false, '整段都在遠端的球員沒有近端加總');
  const one = M.distRally(m, farCode, m.rallies[0].id);
  assert.ok(one.far && one.far.low === true, '遠端的那一段：信心低');
};
test('每局、整場：加總等於各回合相加；比例尺項線性相加、其餘平方和；遠端信心低、不加總', () => checkSums(SL));

const checkSides = (M) => {
  // 換邊：第 5 回合開始近端換成另一隊，拆對近遠端
  const { m, sim } = truthMatch(4, 0.05);
  const t = (m.rallies[4].tStart + m.rallies[3].tEnd) / 2;
  const mm = JSON.parse(JSON.stringify(m)); mm.meta.sideChanges = [{ t: +t.toFixed(2), nearTeam: sim.truth.nearTeam === 'Us' ? 'Opp' : 'Us', game: null }];
  const v = validateMatch(mm); assert.ok(v.ok);
  const code = sim.truth.nearTeam === 'Us' ? 'Us_A' : 'Opp_1';
  const before = M.distRally(v.match, code, v.match.rallies[2].id), after = M.distRally(v.match, code, v.match.rallies[6].id);
  assert.ok(before.near.value > 0 && !before.far, '換邊前在近端');
  assert.equal(after.near.value, null); assert.ok(after.far, '換邊後在遠端');
};
test('換邊前後拆對：同一位球員換邊前算近端、換邊後算遠端（信心低）', () => checkSides(SL));

const checkHi = (M) => {
  // 有 track.hi 的回合用它（src＝'hi'），沒有的回合退回 match.track
  const { m } = truthMatch(5, 0.05);
  const r0 = m.rallies[0], code = Object.keys(m.track.players)[0];
  const hi = m.track.players[code].filter(q => q[0] >= r0.tStart && q[0] <= r0.tEnd).map(q => [q[0], q[1], q[2], 0.9]);
  const mm = JSON.parse(JSON.stringify(m)); mm.track.hi = { hz: 12.5, players: { [code]: hi } };
  const v = validateMatch(mm); assert.ok(v.ok);
  assert.equal(M.distRally(v.match, code, r0.id).src, 'hi');
  assert.equal(M.distRally(v.match, code, v.match.rallies[1].id).src, 'track');
};
test('來源：有 track.hi 的回合用它，沒有的退回 match.track', () => checkHi(SL));

const checkSummary = (M) => {
  const { m } = truthMatch(6, 0.05);
  const S = M.loadSummary(m, { rpe: 6, minutes: 40 });
  const rpe = S.rows.find(r => r.key === 'rpe').cells[0].value;
  assert.equal(rpe.value, 240); assert.equal(rpe.level, 'measure'); assert.match(rpe.note, /主觀量表/);
  assert.match(M.loadSummary(m, {}).rows.find(r => r.key === 'rpe').cells[0].value.reason, /RPE/);
  for (const r of S.rows) for (const c of r.cells) assert.ok(c.value && ['measure', 'estimate', 'hidden'].includes(c.value.level), `${r.key} 每一格都要有等級`);
  assert.ok(!S.rows.some(r => /分數|score/i.test(r.label)), '不合成單一負荷分數');
  assert.match(S.note, /不合成單一/);
};
test('負荷摘要：每一格都帶等級；RPE × 分鐘＝量測（自填、主觀量表）；沒填寫原因；不合成單一分數', () => checkSummary(SL));

test('每局的工作／休息與速度區間：照局拆開', () => {
  const { m } = truthMatch(2, 0.05);
  const mm = JSON.parse(JSON.stringify(m));
  mm.meta.sideChanges = [{ t: +((mm.rallies[5].tStart + mm.rallies[4].tEnd) / 2).toFixed(2), nearTeam: m.track.load.nearTeam, game: 2 }];
  const v = validateMatch(mm); assert.ok(v.ok, v.errors.join(';'));
  const W = SL.workRestByGame(v.match);
  assert.equal(W.length, 2);
  assert.equal(W[0].wr.n + W[1].wr.n, v.match.rallies.length);
  const Z = SL.gameSplits(v.match, Object.keys(v.match.track.players)[0]);
  assert.equal(Z.length, 2);
});

// ---------- D.1 驗收第 2 項：舊紀錄的輸出和基準分支逐項相同 ----------
function baseTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-base-'));
  try {
    // 基準＝這個分支和運科整合分支的分岔點（不是 HEAD：提交之後 HEAD 就是這個分支自己）
    const base = execFileSync('git', ['-C', ROOT, 'merge-base', 'HEAD', 'origin/integration/sports-science']).toString().trim();
    const tar = execFileSync('git', ['-C', ROOT, 'archive', base, 'js'], { maxBuffer: 1 << 28 });
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
    return dir;
  } catch { fs.rmSync(dir, { recursive: true, force: true }); return null; }
}
test('沒有 match.sci、track.hi 的紀錄：badmintonLoad、movementStats、兩份既有 CSV 和基準分支（和 origin/integration/sports-science 的分岔點）逐項相同', async (t) => {
  const dir = baseTree();
  if (!dir) { t.skip('沒有 git 或找不到 origin/integration/sports-science，無法取出基準分支'); return; }
  try {
    const B = (p) => import(pathToFileURL(path.join(dir, 'js/sports/badminton', p)).href);
    const [bLoad, bStats, bExp, bModel] = await Promise.all([B('load.js'), B('stats.js'), B('export.js'), B('model.js')]);
    const sim = simulateObservations({ seed: 11, rallies: 8, discipline: 'MD' });
    const cam = calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
    const out = analyzeObservations({ frames: sim.frames, cam, meta: { discipline: 'MD', nearTeam: sim.meta.nearTeam }, audio: sim.audio });
    const auto = { ...out.match, track: { ...out.match.track, load: trackLoadInfo(cam, sim.meta.nearTeam) } };
    for (const [name, raw] of [['示範比賽', makeDemoMatch({ seed: 3 })], ['自動分析（有 track.load）', auto]]) {
      const mNew = validateMatch(JSON.parse(JSON.stringify(raw))).match, mOld = bModel.validateMatch(JSON.parse(JSON.stringify(raw))).match;
      assert.deepStrictEqual(mNew, mOld, `${name}：validateMatch`);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(badmintonLoad(mNew))), JSON.parse(JSON.stringify(bLoad.badmintonLoad(mOld))), `${name}：badmintonLoad`);
      assert.deepStrictEqual(movementStats(mNew), bStats.movementStats(mOld), `${name}：movementStats`);
      assert.equal(ralliesCsv(mNew), bExp.ralliesCsv(mOld), `${name}：回合總表 CSV`);
      assert.equal(shotsCsv(mNew), bExp.shotsCsv(mOld), `${name}：逐拍明細 CSV`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('新的 CSV：逐拍表附加 Interval_Sec、Time_Src（在最後，既有欄位順序不動）；事件表', () => {
  const m = makeDemoMatch({ seed: 3 });
  const head = shotsSciCsv(m).split('\r\n')[0].replace('\uFEFF', '').split(',');
  assert.deepEqual(head, [...SHOT_FIELDS, ...SHOT_EXTRA_FIELDS, ...SHOT_SCI_FIELDS]);
  assert.deepEqual(head.slice(-2), ['Interval_Sec', 'Time_Src']);
  assert.equal(eventsCsv(m).split('\r\n').filter(Boolean).length, 1, '沒有細看：事件表只有表頭');
});

test('sci-load.js：故意改壞一行，檢查都會抓到', async () => {
  await runMutants('sci-load.js', [
    ['比例尺項也平方和', [['return { value: v, err: Math.hypot(sc, Math.sqrt(r2)), n: items.length };', 'return { value: v, err: Math.sqrt(sc * sc + r2), n: items.length };'], ['for (const it of items) { v += it.distance.value; sc += it.distance.scale;', 'for (const it of items) { v += it.distance.value; sc = Math.hypot(sc, it.distance.scale);']]],
    ['遠端也加總', [["const isNear = info ? nearTeamAt(sc, q[0], info.nearTeam) === team : true;", 'const isNear = true;']]],
    ['沒有 track.hi 也不退回', [['const arr = useHi ? hi : (match.track?.players?.[code] || []).filter(inW);', 'const arr = hi;']]],
    ['RPE 寫成估計', [["level: 'measure', missing: ok ? [] : ['自覺強度（RPE 0–10）與時間（分鐘）'],", "level: 'estimate', missing: ok ? [] : ['自覺強度（RPE 0–10）與時間（分鐘）'],"]]],
    ['RPE × 小時', [['return gated(GATES, \'rpeLoad\', est(ok ? rpe * minutes : null', 'return gated(GATES, \'rpeLoad\', est(ok ? rpe * minutes / 60 : null']]],
      ['沒有靜止門檻項', [['err: Math.hypot(r.distance.err, db) } };', 'err: r.distance.err } };']]],
    ['近端用遠端的比例尺', [['withDeadband(loadWithError(S.near, { sigmaK: info ? info.sigmaK.near : NaN,', 'withDeadband(loadWithError(S.near, { sigmaK: info ? info.sigmaK.far : NaN,']]],
  ], [['回合', checkRally], ['涵蓋', checkCover05], ['加總', checkSums], ['換邊', checkSides], ['來源', checkHi], ['摘要', checkSummary]]);
});
