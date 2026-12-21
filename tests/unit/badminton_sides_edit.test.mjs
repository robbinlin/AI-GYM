// 羽球：換邊與精華剪輯的審查修正（2026-12-21）。
// 換邊開新局不決定比賽、局數依時間重新編號、手動換邊對齊切鏡頭、精華剪輯沒看到的發球者留空、時間的取法、
// 自動套用時略過信心低的換邊、換邊時間的上限。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, addRally, validateMatch, SIDE_CHANGE_MAX_T } from '../../js/sports/badminton/model.js';
import {
  scoreTimeline, timelineIssues, gameScores, matchState, gamesWon, renumberSideChanges, serverInfoStr, receiverInfoStr,
} from '../../js/sports/badminton/rules.js';
import { summaryCardData } from '../../js/sports/badminton/share.js';
import { rallyRows, ralliesCsv } from '../../js/sports/badminton/export.js';
import { computeStats } from '../../js/sports/badminton/stats.js';
import { buildReplay } from '../../js/sports/badminton/replay.js';
import {
  analyzeObservations, addSideChange, removeSideChange, setSideChangeGame, snapSideChangeTime, detectSideChanges, normalizeFrames,
} from '../../js/sports/badminton/auto/index.js';
import { simulateObservations, evaluateAgainstTruth } from '../../js/sports/badminton/auto/sim.js';

// ---------- 1. 換邊開新局不會讓比賽結束；局數各處一致 ----------
test('換邊開新局：沒打完的局不算任何一方贏，第 3 局的換邊之後比賽照常進行，各處的局數一致', () => {
  let m = createMatch({ discipline: 'MD', sideChanges: [{ t: 100, nearTeam: 'Opp', game: 2 }, { t: 200, nearTeam: 'Us', game: 3 }] });
  for (const [t, w] of [[10, 'Us'], [20, 'Us'], [30, 'Opp'], [110, 'Us'], [120, 'Us'], [210, 'Opp'], [220, 'Us'], [230, null]]) m = addRally(m, { tStart: t, winner: w });
  const tl = scoreTimeline(m);
  assert.deepEqual(tl.map(e => e.game), [1, 1, 1, 2, 2, 3, 3, 3]);
  assert.ok(tl.every(e => !e.afterMatch && !e.matchOver), '換邊本身不會決定比賽');
  assert.deepEqual(tl[5].gamesBefore, { us: 0, opp: 0 }, '前兩局沒打完，都不算');
  assert.equal(tl[3].serveTeam, 'Us', '新的一局由比分領先的一方先發');
  assert.ok(!timelineIssues(m).some(x => x.includes('比賽已經結束')), timelineIssues(m).join('；'));
  const gs = gameScores(m);
  assert.ok(gs.every(g => !g.complete && g.winner === null));
  const st = matchState(m);
  assert.deepEqual(st.won, { Us: 0, Opp: 0 });
  assert.equal(st.next.afterMatch, false);
  assert.deepEqual(summaryCardData(m).gamesWon, { us: 0, opp: 0 }, '總結卡和比分列一樣');
  // 打完的局照算（含影片開始前贏的局）：第 1 局 15 分制打完、第 2 局換邊開了但沒打完 → 1:0，比賽沒結束
  let n = createMatch({ discipline: 'MD', points: 15, sideChanges: [{ t: 1000, nearTeam: 'Opp', game: 2 }, { t: 2000, nearTeam: 'Us', game: 3 }] });
  for (let k = 0; k < 15; k++) n = addRally(n, { tStart: 10 + k * 20, winner: 'Us' });
  for (let k = 0; k < 3; k++) n = addRally(n, { tStart: 1100 + k * 20, winner: 'Us' });
  n = addRally(n, { tStart: 2100, winner: 'Opp' });
  const tn = scoreTimeline(n);
  assert.equal(tn.at(-1).game, 3);
  assert.equal(tn.at(-1).afterMatch, false);
  assert.deepEqual(tn.at(-1).gamesBefore, { us: 1, opp: 0 });
  assert.deepEqual(matchState(n).won, { Us: 1, Opp: 0 });
  assert.deepEqual(summaryCardData(n).gamesWon, { us: 1, opp: 0 });
  assert.deepEqual(gamesWon(n), { Us: 1, Opp: 0 });
});

// ---------- 3. 局數依時間重新編號 ----------
test('換邊的局數：重複或順序不對時 scoreTimeline 依時間當成下一局；renumberSideChanges 依序編、超過第 3 局改成中場', () => {
  const dup = [{ t: 50, nearTeam: 'Opp', game: 2 }, { t: 200, nearTeam: 'Us', game: 2 }];
  const mk = (sc) => { let m = createMatch({ discipline: 'MD', sideChanges: sc }); for (const t of [10, 60, 70, 210, 220]) m = addRally(m, { tStart: t, winner: 'Us' }); return m; };
  assert.deepEqual(scoreTimeline(mk(dup)).map(e => e.game), [1, 2, 2, 3, 3], '重複的局數 2 → 第二次是第 3 局');
  assert.deepEqual(scoreTimeline(mk([{ t: 50, nearTeam: 'Opp', game: 3 }, { t: 200, nearTeam: 'Us', game: 2 }])).map(e => e.game), [1, 2, 2, 3, 3], '順序不對');
  assert.deepEqual(renumberSideChanges([{ t: 9, game: 2 }, { t: 1, game: 3 }, { t: 5, game: null }, { t: 12, game: 2 }], 1).map(c => [c.t, c.game]), [[1, 2], [5, null], [9, 3], [12, null]]);
  assert.deepEqual(renumberSideChanges([{ t: 1, game: undefined }], 2).map(c => c.game), [3], '新加的（undefined）能開新局就開');
});

test('檢查畫面編輯換邊：加、移除、改局數後局數依時間重新編號，近端照每次對調', () => {
  const o = { initialNear: 'Us', startGame: 1 };
  const auto = [{ t: 200, nearTeam: 'Opp', game: 2 }];
  // 使用者補上前面漏掉的換邊（也當第 2 局）：自己的是第 2 局、原本的變第 3 局，近端跟著對調
  const added = addSideChange(auto, { t: 50 }, o);
  assert.deepEqual(added, [{ t: 50, nearTeam: 'Opp', game: 2 }, { t: 200, nearTeam: 'Us', game: 3 }]);
  // 兩次都套用時 scoreTimeline 兩次都開新局
  let m = createMatch({ discipline: 'MD', sideChanges: added });
  for (const t of [10, 60, 210]) m = addRally(m, { tStart: t, winner: 'Us' });
  assert.deepEqual(scoreTimeline(m).map(e => e.game), [1, 2, 3]);
  // 移除第一個：剩下的那一個是第 2 局（不是「第 3 局開始」），近端對調回來
  assert.deepEqual(removeSideChange(added, 0, o), [{ t: 200, nearTeam: 'Opp', game: 2 }]);
  // 改成中場換邊、再改回開新局
  const mid = setSideChangeGame(added, 0, false, o);
  assert.deepEqual(mid.map(c => c.game), [null, 2]);
  assert.deepEqual(setSideChangeGame(mid, 0, true, o).map(c => c.game), [2, 3]);
  // 套用偵測的建議（有近端，是偵測自己的結論）：之後的換邊不動；移除沒有對調的那一個也不動之後的
  const skip = [{ t: 10, nearTeam: 'Opp', game: 2 }, { t: 30, nearTeam: 'Opp', game: 3 }];
  assert.deepEqual(addSideChange(skip, { t: 20, nearTeam: 'Us' }, o).map(c => c.nearTeam), ['Opp', 'Us', 'Opp']);
  assert.deepEqual(removeSideChange(skip, 1, o), [{ t: 10, nearTeam: 'Opp', game: 2 }]);
  // 第 3 局之後再加：是中場換邊
  assert.deepEqual(addSideChange(added, { t: 300 }, o).at(-1), { t: 300, nearTeam: 'Opp', game: null });
});

// ---------- 2. 手動換邊對齊切鏡頭 ----------
test('手動換邊的時刻：在空檔照用；在主鏡頭裡移到前一次切鏡頭的空檔；沒有切鏡頭時移到回合開始之前', () => {
  const segments = [[0, 9.5], [16.7, 22.1], [29.4, 35.8]];
  const rallies = [{ tStart: 3, tEnd: 7 }, { tStart: 18, tEnd: 21 }, { tStart: 31, tEnd: 35 }];
  assert.deepEqual(snapSideChangeTime(12, { segments, rallies }), { t: 12, how: 'gap' });
  assert.deepEqual(snapSideChangeTime(19.5, { segments, rallies }), { t: 13.1, how: 'cut' });
  assert.deepEqual(snapSideChangeTime(5, { segments, rallies }), { t: 2.5, how: 'rally' }, '第一段沒有切鏡頭：移到回合之前');
  // 固定機位（整段一個區段）
  const one = [[0, 60]];
  const R2 = [{ tStart: 5, tEnd: 12 }, { tStart: 20, shots: [{ t: 20.5 }, { t: 27 }] }];
  assert.deepEqual(snapSideChangeTime(23, { segments: one, rallies: R2 }), { t: 16, how: 'rally' });
  assert.deepEqual(snapSideChangeTime(15, { segments: one, rallies: R2 }), { t: 15, how: 'between' });
  assert.deepEqual(snapSideChangeTime(23, { rallies: R2 }), { t: 16, how: 'rally' }, '沒有主鏡頭時段（舊紀錄）');
});

test('模擬（種子 3）：換邊之後 6 秒才標，原本會把回合切開、隊伍錯；對齊到切鏡頭後和真值一樣', () => {
  const sim = simulateObservations({ seed: 3, rallies: 10, discipline: 'MD', sideChanges: true, hist: true });
  const run = (sc) => analyzeObservations({ frames: sim.frames, cam: { points: sim.calibPoints, width: 1280, height: 720 }, meta: { ...sim.meta, sideChanges: sc }, fps: sim.fps, audio: sim.audio });
  const acc = (r) => { const e = evaluateAgainstTruth(sim.truth, r.match); return e.team.ok / e.team.n; };
  const tc = sim.truth.sideChanges[0];
  const given = acc(run(sim.truth.sideChanges));
  const lateRes = run([{ ...tc, t: tc.t + 6 }]);
  const snap = snapSideChangeTime(tc.t + 6, { segments: lateRes.match.track.segments, rallies: lateRes.match.rallies });
  assert.equal(snap.how, 'cut');
  assert.ok(Math.abs(snap.t - tc.t) < 2, `${snap.t} vs ${tc.t}`);
  assert.ok(acc(lateRes) < given, '沒對齊時應該比較差（回合被切開）');
  assert.equal(acc(run([{ ...tc, t: snap.t }])), given);
});

// ---------- 4. 精華剪輯：沒看到的發球者、站位、接發者留空 ----------
test('精華剪輯：沒看到發球時發球者／站位／接發者是空的（匯出、統計、重播都不補）；一般比賽照舊推', () => {
  const mk = (edited, disc = 'MD') => {
    let m = createMatch({ discipline: disc, edited });
    m = addRally(m, { tStart: 1, winner: null, shots: [{ t: 1, player: 'A' }, { t: 2 }], override: { serveTeam: 'Us', server: 'A', serveSide: '右' } });
    m.rallies[0].winner = 'Us';
    m = addRally(m, { tStart: 20, winner: 'Opp', shots: [{ t: 20 }, { t: 21 }], override: { serveTeam: 'Opp', server: null, serveSide: null } });
    m = addRally(m, { tStart: 40, winner: 'Us', shots: [{ t: 40 }, { t: 41 }] });
    return m;
  };
  const m = mk(true);
  const tl = scoreTimeline(m);
  assert.deepEqual([tl[0].server, tl[0].serveSide], ['A', '右'], '看到的照填');
  for (const e of tl.slice(1)) {
    assert.equal(e.server, null); assert.equal(e.serveSide, null); assert.equal(e.receiver, null);
    assert.equal(serverInfoStr(e), ''); assert.equal(receiverInfoStr(e), '');
  }
  assert.deepEqual(tl.map(e => e.serveTeam), ['Us', 'Opp', 'Opp']);
  assert.deepEqual(timelineIssues(m), []);
  const rows = rallyRows(m);
  assert.deepEqual(rows.map(r => r.Server_Info), ['A_右', '', '']);
  assert.ok(rows.slice(1).every(r => r.Receiver === ''));
  assert.ok(!/[AB12]_[右左]|null|undefined/.test(ralliesCsv(m).split('\n').slice(2).join('\n')), '匯出沒有推算的發球者');
  const st = computeStats(m);
  assert.ok(!('' in st.byServer.serve) && !('' in st.byServer.receive));
  const rp = buildReplay(m, 1);
  assert.ok(rp.ok && rp.notes.some(x => x.includes('假設')), JSON.stringify(rp.notes));
  // 單打：發球者與接發者只有一個人，照填；站位不知道
  const s = scoreTimeline(mk(true, 'MS'))[1];
  assert.deepEqual([s.server, s.receiver, s.serveSide], ['1', 'A', null]);
  // 一般的比賽：照比分推（和以前一樣）
  const n = scoreTimeline(mk(false));
  assert.deepEqual(n.map(e => serverInfoStr(e)), ['A_右', '1_右', '1_左']);
  assert.ok(n.every(e => e.receiver));
});

// ---------- 時間：沒有開始時間的回合、下一回合 ----------
test('回合沒有開始時間時用 tEnd 或上一回合結束的時刻；下一回合可以用目前的影片時間開新局', () => {
  let m = createMatch({ discipline: 'MD', mode: 'rally', sideChanges: [{ t: 100, nearTeam: 'Opp', game: 2 }] });
  m = addRally(m, { tEnd: 20, winner: 'Us' });
  m = addRally(m, { tEnd: 120, winner: 'Us' });
  m = addRally(m, { winner: 'Opp' });   // 沒有任何時間：用上一回合結束的時刻（120）
  assert.deepEqual(scoreTimeline(m).map(e => e.game), [1, 2, 2]);
  // 下一回合（比分列）：給了影片時間就照那個時間
  let n = createMatch({ discipline: 'MD', sideChanges: [{ t: 100, nearTeam: 'Opp', game: 2 }] });
  n = addRally(n, { tStart: 10, winner: 'Us' });
  assert.equal(matchState(n).next.game, 1, '沒有時間：接在最後一回合之後');
  const nx = matchState(n, { t: 130 }).next;
  assert.equal(nx.game, 2); assert.deepEqual(nx.scoreBefore, { us: 0, opp: 0 });
  // 整場都沒有時間：換邊不會開新局（規格寫明）
  let z = createMatch({ discipline: 'MD', mode: 'rally', sideChanges: [{ t: 1, nearTeam: 'Opp', game: 2 }] });
  z = addRally(z, { winner: 'Us' }); z = addRally(z, { winner: 'Us' });
  assert.deepEqual(scoreTimeline(z).map(e => e.game), [1, 1]);
});

// ---------- 資料模型：換邊時間的上限 ----------
test('資料模型：換邊時間超過 24 小時（例如 1e308）不收；存檔後重新讀進來一定通過', () => {
  const base = createMatch({ discipline: 'WD', now: '2026-01-01T00:00:00.000Z', id: 'x' });
  for (const t of [1e308, SIDE_CHANGE_MAX_T + 1, Infinity]) {
    assert.ok(!validateMatch({ ...base, meta: { ...base.meta, sideChanges: [{ t, nearTeam: 'Opp', game: 2 }] } }).ok, `t=${t}`);
  }
  const ok = validateMatch({ ...base, meta: { ...base.meta, sideChanges: [{ t: SIDE_CHANGE_MAX_T, nearTeam: 'Opp', game: 2 }] } });
  assert.ok(ok.ok);
  assert.ok(validateMatch(JSON.parse(JSON.stringify(ok.match))).ok);
});

// ---------- 自動套用：略過中間一次信心低的換邊 ----------
test('自動套用換邊：信心 高／低／高 時只套用高的，但之後的近端照偵測的結論（不會整段反過來）；低的列成建議', () => {
  const cam = simulateObservations({ seed: 1, rallies: 2, audio: false }).cam;
  const proj = (x, y) => { const r = cam.P.map(row => row[0] * x + row[1] * y + row[3]); return [r[0] / r[2], r[1] / r[2]]; };
  const A = [0.7, 0.2, 0.05, 0.05], B = [0.05, 0.05, 0.2, 0.7];
  const orient = [0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1], weak = new Set([5, 6]);
  const frames = [];
  let t = 0;
  orient.forEach((o, si) => {
    for (let k = 0; k < 25; k++, t += 0.08) {
      let near = o ? B : A, far = o ? A : B;
      if (weak.has(si)) { const mix = (h, g) => h.map((v, i) => 0.62 * v + 0.38 * g[i]); [near, far] = [mix(near, far), mix(far, near)]; }
      const jit = (h, j) => h.map((v, i) => Math.max(0, v + 0.02 * Math.sin(k * 1.3 + i + j)));
      const person = (x, y, h) => { const q = proj(x, y); return { box: [q[0] - 20, q[1] - 120, 40, 120], score: 0.9, foot: q, lm: null, hist: h }; };
      frames.push({ t: +t.toFixed(2), view: 1, persons: [person(0.5, -3, jit(near, 1)), person(-0.8, 3.5, jit(far, 2))] });
    }
    for (let k = 0; k < 12; k++, t += 0.08) frames.push({ t: +t.toFixed(2), view: 0.05, persons: [] });
  });
  const confs = detectSideChanges(normalizeFrames(frames), cam).changes.map(c => c.conf);
  assert.equal(confs.length, 3);
  assert.ok(confs[0] >= 0.8 && confs[1] < 0.8 && confs[2] >= 0.8, JSON.stringify(confs));
  const res = analyzeObservations({ frames, cam, meta: { discipline: 'MD', nearTeam: 'Us' } });
  const ap = res.report.sides.applied;
  assert.equal(ap.length, 2);
  assert.deepEqual(ap.map(c => c.nearTeam), ['Opp', 'Opp'], '第三次換邊之後是偵測認為的那一隊（Us→Opp→Us→Opp）');
  const last = res.analysis.tracks.segments.at(-1);
  assert.equal(last.nearTeam, 'Opp');
  const sug = res.report.sides.detected.find(d => !d.applied);
  assert.equal(sug.nearTeam, 'Us');
  assert.ok(res.report.warnings.some(w => w.includes('換邊沒有套用')));
});
