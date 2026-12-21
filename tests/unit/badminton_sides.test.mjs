// 羽球：換邊（雙打每一局之後兩隊交換場地）與精華剪輯（回合之間不連續）的單元測試。
// 規則與資料模型用手做的小資料測；自動分析用模擬器（sim.js 的 sideChanges／highlights／hist 選項）跑多個種子。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeObservations, mergeAutoIntoMatch, detectSideChanges, sideChangeList, histDistance, serveContinuity, normalizeFrames, EDITED_ISSUE,
} from '../../js/sports/badminton/auto/index.js';
import { simulateObservations, evaluateAgainstTruth, truthNearAt } from '../../js/sports/badminton/auto/sim.js';
import { createMatch, validateMatch, addRally, normSideChanges } from '../../js/sports/badminton/model.js';
import { scoreTimeline, timelineIssues, gameScores, setScoreStr, scoreAfterStr, nearTeamAt, sideChangesOf, isEdited } from '../../js/sports/badminton/rules.js';
import { statsUpTo } from '../../js/sports/badminton/stats.js';
import { summaryCardData } from '../../js/sports/badminton/share.js';
import { summaryText } from '../../js/sports/badminton/export.js';

const camOf = (sim) => ({ points: sim.calibPoints, width: 1280, height: 720 });
const run = (sim, meta = {}) => analyzeObservations({ frames: sim.frames, cam: camOf(sim), meta: { ...sim.meta, ...meta }, fps: sim.fps, audio: sim.audio });

// ---------- 規則：換邊與新的一局 ----------
test('換邊：nearTeamAt 依時間取最後一次換邊；sideChangesOf 依時間排序', () => {
  const ch = [{ t: 50, nearTeam: 'Us', game: 3 }, { t: 10, nearTeam: 'Opp', game: 2 }];
  const m = { meta: { sideChanges: ch } };
  assert.deepEqual(sideChangesOf(m).map(c => c.t), [10, 50]);
  assert.equal(nearTeamAt(sideChangesOf(m), 5, 'Us'), 'Us');
  assert.equal(nearTeamAt(sideChangesOf(m), 10, 'Us'), 'Opp');
  assert.equal(nearTeamAt(sideChangesOf(m), 49.9, 'Us'), 'Opp');
  assert.equal(nearTeamAt(sideChangesOf(m), 60, 'Us'), 'Us');
  assert.deepEqual(sideChangesOf({ meta: {} }), []);
});

test('換邊開新局：之後的第一個回合起是新的一局、比分歸零，前一局沒打完也一樣（不算任何一方贏，比分領先的一方先發）', () => {
  let m = createMatch({ discipline: 'MD', sideChanges: [{ t: 100, nearTeam: 'Opp', game: 2 }] });
  const ws = ['Us', 'Us', 'Opp', 'Us'];
  ws.forEach((w, k) => { m = addRally(m, { tStart: 10 + k * 20, winner: w }); });
  m = addRally(m, { tStart: 120, winner: 'Opp' });
  m = addRally(m, { tStart: 140, winner: null });
  const tl = scoreTimeline(m);
  assert.deepEqual(tl.map(e => e.game), [1, 1, 1, 1, 2, 2]);
  assert.deepEqual(tl[4].scoreBefore, { us: 0, opp: 0 });
  assert.equal(tl[4].forcedGame, true);
  assert.deepEqual(tl[4].gamesBefore, { us: 0, opp: 0 }, '前一局 3-1 沒打完：不算任何一方贏');
  assert.equal(tl[4].serveTeam, 'Us', '新的一局由上一局的贏方先發');
  assert.deepEqual(m.rallies.map(r => r.game), [1, 1, 1, 1, 2, 2]);
  assert.ok(!timelineIssues(m).some(x => x.includes('局還沒結束就換局')), timelineIssues(m).join('；'));
  assert.deepEqual(gameScores(m).map(g => [g.game, g.us, g.opp]), [[1, 3, 1], [2, 0, 1]]);
});

test('換邊開新局：前一局已經自然結束時不重複開局；第 3 局中場換邊（game 為 null）不換局', () => {
  let m = createMatch({ discipline: 'MD', points: 15, sideChanges: [{ t: 1000, nearTeam: 'Opp', game: 2 }, { t: 2000, nearTeam: 'Us', game: null }] });
  for (let k = 0; k < 15; k++) m = addRally(m, { tStart: 10 + k * 20, winner: 'Us' });       // 第 1 局 15-0（t < 1000）
  for (let k = 0; k < 3; k++) m = addRally(m, { tStart: 1100 + k * 20, winner: 'Opp' });
  for (let k = 0; k < 3; k++) m = addRally(m, { tStart: 2100 + k * 20, winner: 'Opp' });
  const tl = scoreTimeline(m);
  assert.equal(tl[14].gameOver, true);
  assert.equal(tl[15].game, 2);
  assert.equal(tl[15].forcedGame, false);
  assert.equal(tl.at(-1).game, 2, '中場換邊不換局');
  assert.deepEqual(tl.at(-1).scoreBefore, { us: 0, opp: 5 });
});

// ---------- 規則：精華剪輯 ----------
test('精華剪輯：得分方不改變比分與發球權；發球方只看 override；比分標成未知、沒有關鍵分', () => {
  let m = createMatch({ discipline: 'WD', edited: true, startScore: { game: 1, points: { us: 16, opp: 16 } } });
  m = addRally(m, { tStart: 1, winner: 'Us', override: { serveTeam: 'Opp', server: '2', serveSide: '左' } });
  m = addRally(m, { tStart: 20, winner: 'Us' });
  m = addRally(m, { tStart: 40, winner: null, override: { serveTeam: 'Us', server: null, serveSide: null } });
  const tl = scoreTimeline(m);
  assert.ok(isEdited(m));
  assert.ok(tl.every(e => e.scoreKnown === false && !e.isKeyPoint && !e.gameOver));
  assert.deepEqual(tl.map(e => e.serveTeam), ['Opp', 'Opp', 'Us'], '沒有 override 時沿用上一回合的發球方，不因得分方換');
  assert.equal(tl[0].server, '2'); assert.equal(tl[0].serveSide, '左');
  assert.equal(setScoreStr(tl[0]), '1_?-?'); assert.equal(scoreAfterStr(tl[1]), '1_?-?');
  assert.deepEqual(timelineIssues(m), []);
  assert.equal(gameScores(m)[0].known, false);
  const st = statsUpTo(m, 25);
  assert.deepEqual(st.score, { game: 1, us: null, opp: null, known: false });
  const card = summaryCardData(m);
  assert.equal(card.edited, true); assert.equal(card.games[0].known, false);
  assert.match(summaryText(m), /精華剪輯（比分未記錄）/);
  // 一般的比賽不受影響
  const n = createMatch({ discipline: 'WD' });
  assert.equal(scoreTimeline(addRally(n, { winner: 'Us' }))[0].scoreKnown, true);
  assert.deepEqual(Object.keys(statsUpTo(addRally(n, { winner: 'Us', tStart: 0 }), 5).score), ['game', 'us', 'opp']);
});

// ---------- 資料模型 ----------
test('資料模型：meta.edited 只能是 true／false（false 不存）；sideChanges 檢查時間、隊伍與局數；舊紀錄照舊', () => {
  const base = createMatch({ discipline: 'WD', now: '2026-01-01T00:00:00.000Z', id: 'x' });
  assert.equal(base.meta.edited, undefined);
  assert.equal(base.meta.sideChanges, undefined);
  const ok = validateMatch({ ...base, meta: { ...base.meta, edited: true, sideChanges: [{ t: 30.123, nearTeam: 'Opp', game: 2 }, { t: 5, nearTeam: 'Us', game: null }] } });
  assert.ok(ok.ok, ok.errors.join('；'));
  assert.equal(ok.match.meta.edited, true);
  assert.deepEqual(ok.match.meta.sideChanges, [{ t: 5, nearTeam: 'Us', game: null }, { t: 30.12, nearTeam: 'Opp', game: 2 }]);
  assert.equal(validateMatch({ ...base, meta: { ...base.meta, edited: false } }).match.meta.edited, undefined);
  assert.ok(!validateMatch({ ...base, meta: { ...base.meta, edited: 'yes' } }).ok);
  for (const bad of [[{ t: -1, nearTeam: 'Us', game: 2 }], [{ t: 1, nearTeam: 'A', game: 2 }], [{ t: 1, nearTeam: 'Us', game: 4 }], [{ t: 1, nearTeam: 'Us', game: 1 }], [{ nearTeam: 'Us' }], 'x']) {
    const v = validateMatch({ ...base, meta: { ...base.meta, sideChanges: bad } });
    assert.ok(!v.ok, `應該拒絕 ${JSON.stringify(bad)}`);
  }
  const old = validateMatch(JSON.parse(JSON.stringify(base)));
  assert.ok(old.ok);
  assert.ok(!('edited' in old.match.meta) && !('sideChanges' in old.match.meta));
  assert.deepEqual(normSideChanges([{ t: '3', nearTeam: 'Us', game: '' }]), [{ t: 3, nearTeam: 'Us', game: null }]);
});

// ---------- 換邊偵測（顏色） ----------
test('換邊偵測：直方圖距離；切鏡頭後兩個半場的顏色對調而且維持 → 提出換邊；只對調一段不算；兩隊顏色一樣時不提', () => {
  assert.equal(histDistance([0.5, 0.5], [0.5, 0.5]), 0);
  assert.ok(Math.abs(histDistance([1, 0], [0, 1]) - 1) < 1e-9);
  const cam = simulateObservations({ seed: 1, rallies: 2, audio: false }).cam;
  // 手做：每個區段 2 秒主鏡頭＋1 秒切走；近端（y<0）與遠端各一個人
  const A = [0.7, 0.2, 0.05, 0.05], B = [0.05, 0.05, 0.2, 0.7];
  const mk = (orients) => {
    const frames = [];
    let t = 0;
    orients.forEach(o => {
      for (let k = 0; k < 25; k++, t += 0.08) {
        const near = o ? B : A, far = o ? A : B;
        const jit = (h, j) => h.map((v, i) => Math.max(0, v + 0.02 * Math.sin(k * 1.3 + i + j)));
        const person = (x, y, h) => { const q = projectGround(cam, x, y); return { box: [q[0] - 20, q[1] - 120, 40, 120], score: 0.9, foot: q, lm: null, hist: h }; };
        frames.push({ t: +t.toFixed(2), view: 1, persons: [person(0.5, -3, jit(near, 1)), person(-0.8, 3.5, jit(far, 2))] });
      }
      for (let k = 0; k < 12; k++, t += 0.08) frames.push({ t: +t.toFixed(2), view: 0.05, persons: [] });
    });
    return normalizeFrames(frames);
  };
  const d1 = detectSideChanges(mk([0, 0, 0, 1, 1, 1]), cam);
  assert.equal(d1.changes.length, 1);
  assert.ok(d1.changes[0].conf >= 0.8, JSON.stringify(d1.changes[0]));
  assert.ok(d1.changes[0].t > d1.segments[2].t1 && d1.changes[0].t < d1.segments[3].t0);
  assert.deepEqual(d1.orientation, [0, 0, 0, 1, 1, 1]);
  // 中間一段兩個半場都是混在一起的顏色（雜訊、看不清楚）：不算換邊
  const noisy = mk([0, 0, 0, 0, 0]);
  const segT = [noisy[25 + 12 + 25 + 12].t, noisy[25 + 12 + 25 + 12 + 24].t];
  const mixed = noisy.map(f => (f.t >= segT[0] && f.t <= segT[1] ? { ...f, persons: f.persons.map(p => ({ ...p, hist: A.map((v, i) => (v + B[i]) / 2) })) } : f));
  assert.equal(detectSideChanges(mixed, cam).changes.length, 0, '看不清楚的一段不算換邊');
  // 只有一段對調而且很清楚（精華剪輯從別的局挑了一個回合）：前後各提一次
  assert.equal(detectSideChanges(mk([0, 0, 1, 0, 0]), cam).changes.length, 2);
  assert.equal(detectSideChanges(mk([0, 0, 0, 0]), cam).changes.length, 0);
  // 兩隊一樣顏色：分不出來，不提
  const same = mk([0, 0, 1, 1]).map(f => ({ ...f, persons: f.persons.map(p => ({ ...p, hist: A })) }));
  assert.equal(detectSideChanges(same, cam).changes.filter(c => c.conf >= 0.3).length, 0);
  // 換邊清單：近端每次對調；局數 2、3，之後是第 3 局的中場換邊
  assert.deepEqual(sideChangeList([{ t: 1 }, { t: 2 }, { t: 3 }], 'Us', 1), [{ t: 1, nearTeam: 'Opp', game: 2 }, { t: 2, nearTeam: 'Us', game: 3 }, { t: 3, nearTeam: 'Opp', game: null }]);
  assert.deepEqual(sideChangeList([{ t: 1 }], 'Opp', 3), [{ t: 1, nearTeam: 'Us', game: null }]);
});
function projectGround(cam, x, y) {
  const P = cam.P, X = [x, y, 0, 1];
  const r = P.map(row => row.reduce((s, v, i) => s + v * X[i], 0));
  return [r[0] / r[2], r[1] / r[2]];
}

test('回合連續性：同一隊兩次發球之間得了偶數分要在同一邊；不知道得分方時重新開始；新的一局從 0-0（右區）接著比', () => {
  const L = [
    { t: 0, serveTeam: 'Us', side: '右', winner: 'Us' },
    { t: 10, serveTeam: 'Us', side: '左', winner: 'Opp' },   // 得 1 分 → 換邊：對
    { t: 20, serveTeam: 'Opp', side: '右', winner: 'Us' },
    { t: 30, serveTeam: 'Us', side: '左', winner: null },     // Us 從上次發球後得 1 分（左→右），看到左：錯
    { t: 40, serveTeam: 'Us', side: '右', winner: 'Us' },     // 前一回合不知道得分方：重新開始
  ];
  const r = serveContinuity(L);
  assert.equal(r.checks, 2); assert.equal(r.conflicts, 1); assert.deepEqual(r.rallies, [3]);
  const r2 = serveContinuity([{ t: 0, serveTeam: 'Us', side: '左', winner: 'Us' }, { t: 20, serveTeam: 'Us', side: '左', winner: 'Us' }], [{ t: 10, nearTeam: 'Opp', game: 2 }]);
  assert.equal(r2.checks, 1); assert.equal(r2.conflicts, 1, '新的一局第一球應該在右區發');
  const r3 = serveContinuity([{ t: 0, serveTeam: 'Opp', side: '左', winner: 'Us' }], [], { us: 3, opp: 5 });
  assert.equal(r3.checks, 1); assert.equal(r3.conflicts, 0, '影片開始時對方 5 分 → 左區');
});

// ---------- 模擬：換邊 ----------
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const sideRuns = SEEDS.map(seed => {
  const sim = simulateObservations({ seed, rallies: 10, discipline: 'MD', sideChanges: true, hist: true });
  return { seed, sim, auto: run(sim), none: run(sim, { sideChanges: [] }), given: run(sim, { sideChanges: sim.truth.sideChanges }) };
});
/** 換邊前後兩段（真值的第一次換邊）各自的擊球隊伍正確率。 */
function teamByPart(list, key) {
  const acc = [{ ok: 0, n: 0 }, { ok: 0, n: 0 }];
  for (const x of list) {
    const tc = x.sim.truth.sideChanges[0].t;
    for (const [p, inPart] of [[0, (t) => t < tc], [1, (t) => t >= tc]]) {
      const truth = { ...x.sim.truth, rallies: x.sim.truth.rallies.filter(r => inPart(r.tStart)) };
      const match = { ...x[key].match, rallies: x[key].match.rallies.filter(r => inPart(r.tStart)) };
      const e = evaluateAgainstTruth(truth, match);
      acc[p].ok += e.team.ok; acc[p].n += e.team.n;
    }
  }
  return acc.map(a => a.ok / Math.max(1, a.n));
}

test(`模擬換邊（${SEEDS.length} 種子）：每一次換邊都自動找到並套用，時間落在切鏡頭的空檔裡`, () => {
  for (const x of sideRuns) {
    const tr = x.sim.truth.sideChanges;
    assert.ok(tr.length >= 1, `種子 ${x.seed} 的模擬要跨過局`);
    const ap = x.auto.report.sides.applied;
    assert.equal(ap.length, tr.length, `種子 ${x.seed}：${JSON.stringify(ap)} vs ${JSON.stringify(tr)}`);
    ap.forEach((c, k) => {
      assert.ok(Math.abs(c.t - tr[k].t) < 4, `種子 ${x.seed}：時間 ${c.t} vs ${tr[k].t}`);
      assert.equal(c.nearTeam, tr[k].nearTeam);
      assert.equal(c.game, tr[k].game);
    });
    assert.deepEqual(x.auto.match.meta.sideChanges, ap);
  }
});

test(`模擬換邊（${SEEDS.length} 種子）：第二局的擊球隊伍正確率和第一局一樣（沒有換邊時幾乎全錯）`, () => {
  const [a1, a2] = teamByPart(sideRuns, 'auto');
  const [g1, g2] = teamByPart(sideRuns, 'given');
  const [, n2] = teamByPart(sideRuns, 'none');
  assert.ok(a1 >= 0.97 && a2 >= 0.97 && Math.abs(a1 - a2) <= 0.02, `自動：第一局 ${a1}、第二局 ${a2}`);
  assert.ok(g1 >= 0.97 && g2 >= 0.97 && Math.abs(g1 - g2) <= 0.02, `手動給：第一局 ${g1}、第二局 ${g2}`);
  assert.ok(n2 < 0.2, `不換邊時第二局應該幾乎全錯：${n2}`);
});

test(`模擬換邊（${SEEDS.length} 種子）：紀錄的局數跟著換邊；得分方照樣推（新局的第一球由上一局贏方發）`, () => {
  let ok = 0, n = 0, wOk = 0, wN = 0;
  for (const x of sideRuns) {
    const m = x.auto.match;
    for (const g of x.sim.truth.rallies) {
      const r = m.rallies.find(q => Math.abs(q.tStart - g.tStart) < 1.5);
      if (!r) continue;
      n++; if (r.game === g.game) ok++;
    }
    const e = evaluateAgainstTruth(x.sim.truth, m);
    wOk += e.winner.ok; wN += e.winner.n;
  }
  assert.ok(ok / n >= 0.98, `局數 ${ok}/${n}`);
  assert.ok(wOk / wN >= 0.85, `得分方 ${wOk}/${wN}`);
});

// ---------- 模擬：精華剪輯 ----------
const HL = Array.from({ length: 16 }, (_, i) => i + 1).map(seed => {
  const sim = simulateObservations({ seed, rallies: 10, discipline: 'MD', highlights: true, hist: true });
  return { seed, sim, plain: run(sim), edited: run(sim, { edited: true }) };
});

test('模擬精華剪輯：回合真的是從整場比賽不連續地挑出來的', () => {
  for (const x of HL) {
    const idx = x.sim.truth.matchSlice.indices;
    assert.equal(idx.length, 10);
    assert.ok(idx.some((v, k) => k > 0 && v - idx[k - 1] > 1), `種子 ${x.seed}：${idx}`);
    assert.equal(x.sim.truth.edited, true);
  }
});

test('模擬精華剪輯＋勾選：不推任何得分方（留空並說明），比分未知，不標「和比分推算不一致」，擊球隊伍照樣對', () => {
  let tOk = 0, tN = 0;
  for (const x of HL) {
    const m = x.edited.match;
    assert.equal(m.meta.edited, true);
    assert.ok(m.rallies.length >= 8, `種子 ${x.seed}：${m.rallies.length} 回合`);
    for (const r of m.rallies) {
      assert.equal(r.winner, null, `種子 ${x.seed} ${r.id} 不應該推得分方`);
      assert.equal(r.auto.winnerFrom, null);
      assert.ok(r.auto.issues.includes(EDITED_ISSUE));
      assert.ok(!r.auto.issues.some(s => s.startsWith('發球者或發球站位和比分推算不一致') || s.startsWith('看到的發球方和計分規則推算的不一樣')), r.auto.issues.join('；'));
      assert.ok(r.override?.serveTeam, '每一回合的發球方是看到的');
    }
    assert.ok(scoreTimeline(m).every(e => e.scoreKnown === false));
    assert.equal(x.edited.report.edited.suggest, false);
    const e = evaluateAgainstTruth(x.sim.truth, m);
    tOk += e.team.ok; tN += e.team.n;
    assert.equal(e.winner.ok, 0);
  }
  assert.ok(tOk / tN >= 0.97, `擊球隊伍 ${tOk}/${tN}`);
});

// ---------- 建議：只在像的時候出現 ----------
const CONT = Array.from({ length: 24 }, (_, i) => i + 1).map(seed => {
  const sim = simulateObservations({ seed, rallies: 10, discipline: seed % 2 ? 'MD' : 'WD', hist: true });
  return { seed, sim, res: run(sim) };
});

test('建議：精華剪輯的模擬大多會建議勾選精華剪輯；連續的比賽（含換邊）一個都不會', () => {
  const hl = HL.filter(x => x.plain.report.edited.suggest).length;
  assert.ok(hl >= 0.7 * HL.length, `精華剪輯建議 ${hl}/${HL.length}`);
  const fpCont = CONT.filter(x => x.res.report.edited.suggest).map(x => x.seed);
  const fpSides = sideRuns.filter(x => x.auto.report.edited.suggest).map(x => x.seed);
  assert.deepEqual(fpCont, [], `連續的比賽誤報：${fpCont}`);
  assert.ok(fpSides.length <= 1, `有換邊的連續比賽誤報：${fpSides}`);
  // 有建議時報告的警告也有那一句
  const one = HL.find(x => x.plain.report.edited.suggest);
  assert.ok(one.plain.report.warnings.some(w => w.includes('精華剪輯')));
});

test('建議：連續的比賽（有顏色、沒有換邊）不會提出換邊；兩隊顏色很像時不會自動套用', () => {
  for (const x of CONT) assert.deepEqual(x.res.report.sides.detected, [], `種子 ${x.seed}`);
  for (const x of HL) assert.deepEqual(x.plain.report.sides.detected, [], `精華剪輯種子 ${x.seed}`);
  for (const seed of [1, 2, 3, 4]) {
    const sim = simulateObservations({ seed, rallies: 8, discipline: 'MD', sideChanges: true, hist: { similar: true } });
    const res = run(sim);
    assert.deepEqual(res.report.sides.applied, [], `種子 ${seed}：顏色很像時不應自動套用`);
  }
});

test('精華剪輯＋換邊：兩局各挑幾個回合，換邊照樣找到、局數跟著換邊、得分方都不推', () => {
  let tOk = 0, tN = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const sim = simulateObservations({ seed, rallies: 10, discipline: 'WD', highlights: true, sideChanges: true, hist: true });
    const res = run(sim, { edited: true });
    assert.equal(res.report.sides.applied.length, sim.truth.sideChanges.length, `種子 ${seed}`);
    const m = res.match;
    for (const g of sim.truth.rallies) {
      const r = m.rallies.find(q => Math.abs(q.tStart - g.tStart) < 1.5);
      if (r) assert.equal(r.game, g.game, `種子 ${seed} 局數`);
    }
    assert.ok(m.rallies.every(r => r.winner === null));
    const e = evaluateAgainstTruth(sim.truth, m);
    assert.ok(e.team.ok / e.team.n >= 0.9, `種子 ${seed} 隊伍 ${e.team.ok}/${e.team.n}`);
    tOk += e.team.ok; tN += e.team.n;
    // 真值的近端（模擬的換邊）和紀錄的換邊一致
    for (const c of m.meta.sideChanges) assert.equal(truthNearAt(sim.truth, c.t + 5), c.nearTeam);
  }
  assert.ok(tOk / tN >= 0.95, `擊球隊伍 ${tOk}/${tN}`);
});

test('使用者給的換邊照用（即使是空陣列）；偵測到的只當建議；合併進比賽設定保留精華剪輯與換邊', () => {
  const x = sideRuns[0];
  assert.equal(x.none.report.sides.auto, false);
  assert.deepEqual(x.none.report.sides.applied, []);
  assert.equal(x.none.report.sides.detected.length, 1);
  assert.equal(x.none.report.sides.detected[0].applied, false);
  assert.ok(x.none.report.warnings.some(w => w.includes('換邊')));
  assert.equal(x.none.match.meta.sideChanges, undefined);
  const base = createMatch({ discipline: 'MD', title: '測試', edited: true });
  const merged = mergeAutoIntoMatch(base, x.auto.match);
  assert.equal(merged.meta.title, '測試');
  assert.equal(merged.meta.edited, true);
  assert.deepEqual(merged.meta.sideChanges, x.auto.match.meta.sideChanges);
  const merged2 = mergeAutoIntoMatch({ ...base, meta: { ...base.meta, sideChanges: [{ t: 1, nearTeam: 'Opp', game: 2 }] } }, x.none.match);
  assert.equal(merged2.meta.sideChanges, undefined, '換邊以這次分析的為準');
  assert.throws(() => run(x.sim, { sideChanges: [{ t: 1, nearTeam: 'X' }] }));
});
