// 排球介面的純函式：示意圖方向、校正判定、左右對調、roi／球半徑、投影、修正→opts、復原、匯出入、CSV。
import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateMatch, simCalibClicks, simCamera, IDS_8_2, IDS_CORNERS, makeRng, CAMERAS } from '../../js/sports/volleyball/sim.js';
import { project } from '../../js/sports/volleyball/calib.js';
import { landmarks, NET_HEIGHT, BALL_R } from '../../js/sports/volleyball/court.js';
import { analyzeVolleyball } from '../../js/sports/volleyball/session.js';
import { diagramPoints, DIAGRAM_LAYOUTS, CLICK_ORDER, nextLandmark, swapSides, assessCalibration, relabelPoints, RELABEL_TEXT, cameraSide, projectCourt, projectSegment, remainingLandmarks } from '../../js/sports/volleyball/ui-calib.js';
import { buildReplay, applyEdit, createHistory, resultFingerprint, makeExport, parseImport, positionsCsv, eventsCsv, indexAt, describeEdit } from '../../js/sports/volleyball/ui-replay.js';

const WH = { width: 1280, height: 720 };

test('示意圖：照圖上的位置，左右與上下和畫面一致（兩種機位）', () => {
  for (const [layout, camName] of [['endline', 'endline'], ['side', 'side']]) {
    const cam = simCamera(camName);
    const D = diagramPoints(layout).filter(p => p.kind === 'ground');
    const img = new Map(D.map(p => [p.id, project(cam, p.p)]));
    // 同一條「水平」線（dy 相同）上的點：dx 越大，u 越大
    let pairs = 0;
    for (const a of D) for (const b of D) {
      if (a === b || Math.abs(a.dy - b.dy) > 1e-9 || a.dx >= b.dx) continue;
      assert.ok(img.get(a.id)[0] < img.get(b.id)[0], `${layout}: ${a.id} 應在 ${b.id} 左邊`);
      pairs++;
    }
    assert.ok(pairs >= 4);
    // 示意圖下方（dy 小）＝ 靠近鏡頭 ＝ 畫面下方（v 大）：比較同一 dx 的點
    for (const a of D) for (const b of D) {
      if (a === b || Math.abs(a.dx - b.dx) > 1e-9 || a.dy >= b.dy) continue;
      assert.ok(img.get(a.id)[1] > img.get(b.id)[1], `${layout}: ${a.id} 應在 ${b.id} 下方`);
    }
  }
});

test('點選順序涵蓋全部 12 個地標，nextLandmark 依序前進', () => {
  for (const k of Object.keys(CLICK_ORDER)) assert.deepEqual([...CLICK_ORDER[k]].sort(), landmarks().map(l => l.id).sort());
  assert.equal(nextLandmark([], 'endline'), CLICK_ORDER.endline[0]);
  assert.equal(nextLandmark([{ id: CLICK_ORDER.endline[0] }], 'endline'), CLICK_ORDER.endline[1]);
  assert.equal(nextLandmark(landmarks().map(l => ({ id: l.id })), 'side'), null);
  assert.equal(nextLandmark([], 'side', [CLICK_ORDER.side[0]]), CLICK_ORDER.side[1]);
});

test('校正判定：正確點 → good；少於 4 點 → none；點標反 → 核心自動換標，回傳改好的點且重算不再換標', () => {
  for (const camName of ['endline', 'side']) {
    const cam = simCamera(camName);
    const pts = simCalibClicks(cam, { ids: IDS_8_2, sigma: 0.5, rng: makeRng(3) });
    const ok = assessCalibration(pts, WH);
    assert.equal(ok.level, 'good', camName + ' ' + ok.title + ok.lines.join());
    assert.ok(ok.cam.rmsPx < 1.5);
    assert.ok(!ok.relabeled && !ok.fixedPoints);
    assert.equal(assessCalibration(pts.slice(0, 3), WH).level, 'none');
    // 左右點反：核心換標（mirrorY）救回來，判定可用，並說明已經對調
    const mir = assessCalibration(swapSides(pts), WH);
    assert.equal(mir.relabeled, 'mirrorY', camName + ' ' + mir.lines.join());
    assert.ok(mir.level === 'good' || mir.level === 'ok', mir.level);
    assert.equal(mir.lines[0], RELABEL_TEXT.mirrorY);
    // 改好的點＝原本的點（id 一致），再判定不需要換標，相機相同
    const byId = new Map(pts.map(p => [p.id, p]));
    for (const p of mir.fixedPoints) assert.deepEqual([p.u, p.v], [byId.get(p.id).u, byId.get(p.id).v], p.id);
    const again = assessCalibration(mir.fixedPoints, WH);
    assert.ok(!again.relabeled);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(again.cam.C[k] - mir.cam.C[k]) < 1e-6);
    // 兩隊標反（A／B 對調）：鏡射無法成立，核心換標救回（mirrorY 或 mirrorX 在幾何上等價：等於鏡頭在另一端）
    const ab = assessCalibration(relabelPoints(pts, 'mirrorX'), WH);
    assert.ok(ab.relabeled && ab.fixedPoints, camName + ' ' + ab.lines.join());
    assert.ok(ab.level === 'good' || ab.level === 'ok');
    assert.equal(assessCalibration(ab.fixedPoints, WH).relabeled, undefined);
  }
  // 只有地面四角也鏡射：核心同樣換標救回
  const cam = simCamera('endline');
  const four = simCalibClicks(cam, { ids: IDS_CORNERS, sigma: 0, rng: makeRng(1) });
  const m = assessCalibration(swapSides(four), WH);
  assert.equal(m.relabeled, 'mirrorY', m.lines.join());
  // 隨便亂點（點散在畫面上，不是球場）：不能用
  const junk = ['cornerA-', 'cornerA+', 'cornerB-', 'cornerB+', 'center-'].map((id, i) => ({ id, u: 100 + 37 * i * i, v: 600 - 90 * i }));
  assert.equal(assessCalibration(junk, WH).level, 'bad');
});

test('cameraSide：端線與側面機位', () => {
  assert.equal(cameraSide(simCamera('endline')).side, 'endline');
  assert.equal(cameraSide(simCamera('endline')).team, 'A');
  assert.equal(cameraSide(simCamera('side')).side, 'side');
});

test('projectCourt 與 project 一致；相機後方的線段被裁掉', () => {
  const cam = simCamera('endline');
  const lines = projectCourt(cam, NET_HEIGHT.men);
  const first = lines[0];
  const q = project(cam, [-9, -4.5, 0]);
  assert.ok(Math.hypot(first.a[0] - q[0], first.a[1] - q[1]) < 1e-6);
  assert.ok(lines.some(l => l.kind === 'net') && lines.some(l => l.kind === 'antenna') && lines.some(l => l.kind === 'post'));
  // 一端在相機後方：裁切後兩端都在前方
  const seg = projectSegment(cam, [-30, 0, 0], [0, 0, 0]);
  assert.ok(seg && seg.every(p => Number.isFinite(p[0])));
  assert.equal(projectSegment(cam, [-30, 0, 0], [-25, 0, 0]), null);
});

test('remainingLandmarks：畫面外的點標為可略過', () => {
  const cam = simCamera('side');
  const rem = remainingLandmarks([], cam, WH);
  assert.equal(rem.length, 12);
  for (const r of rem) {
    const q = project(cam, landmarks().find(l => l.id === r.id).p);
    assert.equal(r.inImage, q[0] >= 0 && q[0] <= 1280 && q[1] >= 0 && q[1] <= 720);
  }
});

test('applyEdit：每種修正都產生預期的 opts，且不改原本的物件', () => {
  const o0 = { names: { 3: '7 號' } };
  const frozen = JSON.stringify(o0);
  let o = applyEdit(o0, { type: 'hide', id: 5 });
  assert.deepEqual(o.hideTracks, [5]);
  o = applyEdit(o, { type: 'restore', id: 5 });
  assert.deepEqual(o.restore, [5]); assert.equal(o.hideTracks, undefined);
  o = applyEdit(o, { type: 'merge', into: 1, from: 2 });
  assert.deepEqual(o.mergeTracks, [[1, 2]]);
  o = applyEdit(o, { type: 'team', id: 4, team: 'B' });
  assert.equal(o.teamOf[4], 'B');
  o = applyEdit(o, { type: 'name', id: 3, name: '' });
  assert.equal(o.names, undefined);
  o = applyEdit(o, { type: 'label', key: 120, value: 'set' });
  assert.equal(o.labels[120], 'set');
  o = applyEdit(o, { type: 'label', key: 120, value: '' });
  assert.equal(o.labels, undefined);
  o = applyEdit(o, { type: 'label', key: 120, value: 'nonsense' });
  assert.equal(o.labels, undefined);
  o = applyEdit(o, { type: 'contactRemove', key: 99 });
  o = applyEdit(o, { type: 'contactAdd', t: 1.23456789 });
  assert.deepEqual(o.contactsRemove, [99]); assert.deepEqual(o.contactsAdd, [1.2346]);
  o = applyEdit(o, { type: 'ballPoint', t: 2, u: 10.111, v: 20 });
  o = applyEdit(o, { type: 'ballPoint', t: 2, u: 11, v: 21 });
  assert.deepEqual(o.ballPoints, [{ t: 2, u: 11, v: 21 }]);
  o = applyEdit(o, { type: 'rallyEnd', t: 5, winner: 'A' });
  o = applyEdit(o, { type: 'rallyEnd', t: 3 });
  assert.deepEqual(o.rallyEnds, [3, { t: 5, winner: 'A' }]);
  o = applyEdit(o, { type: 'rallyEndClear', t: 5 });
  assert.deepEqual(o.rallyEnds, [3]);
  assert.equal(JSON.stringify(o0), frozen);
  assert.throws(() => applyEdit({}, { type: 'x' }));
  assert.ok(describeEdit({ type: 'merge', into: 1, from: 2 }).includes('合併'));
});

test('復原／重做', () => {
  const h = createHistory({});
  assert.equal(h.canUndo, false);
  h.push({ type: 'hide', id: 1 });
  h.push({ type: 'hide', id: 2 });
  assert.deepEqual(h.opts.hideTracks, [1, 2]);
  assert.deepEqual(h.undo().hideTracks, [1]);
  assert.equal(h.canRedo, true);
  assert.deepEqual(h.redo().hideTracks, [1, 2]);
  h.undo(); h.push({ type: 'team', id: 3, team: 'A' });
  assert.equal(h.canRedo, false);
  assert.deepEqual(h.opts, { hideTracks: [1], teamOf: { 3: 'A' } });
  assert.deepEqual(h.undo(), { hideTracks: [1] });
  assert.deepEqual(h.undo(), {});
  assert.equal(h.entries().length, 2);
});

test('整合：每種修正改變結果、回到原 opts 結果完全相同；匯出→匯入重現；CSV', () => {
  const { truth, raw } = simulateMatch({ seed: 9, camera: 'endline', rallies: 2, jumps: false });
  const pts = simCalibClicks(truth.camera, { ids: IDS_8_2, rng: makeRng(9) });
  const run = (o) => analyzeVolleyball(raw, { points: pts }, o);
  const base = run({});
  assert.ok(base.ok);
  const fp0 = resultFingerprint(base);
  assert.equal(resultFingerprint(run({})), fp0, '同樣的輸入必須得到完全相同的結果');
  const vis = base.tracks.filter(t => t.visible);
  const ev = base.events.find(e => e.type !== 'serve') || base.events[0];
  const inner = base.ball.segments.find(s => s.tEnd - s.tStart > 0.5);
  const tMid = (inner.tStart + inner.tEnd) / 2;
  const fr = raw.frames.reduce((b, f) => (Math.abs(f.t - tMid) < Math.abs(b.t - tMid) ? f : b));
  const edits = [
    { type: 'hide', id: vis[0].id },
    { type: 'merge', into: vis[0].id, from: vis[1].id },
    { type: 'team', id: vis[0].id, team: vis[0].team === 'A' ? 'B' : 'A' },
    { type: 'name', id: vis[0].id, name: '7 號' },
    { type: 'label', key: ev.key, value: ev.type === 'block' ? 'dig' : 'block' },
    { type: 'contactRemove', key: base.events[base.events.length - 1].key },
    { type: 'contactAdd', t: tMid },
    { type: 'ballPoint', t: fr.t, u: 100, v: 100 },
    { type: 'rallyEnd', t: base.events[1].t + 0.01, winner: 'A' },
  ];
  for (const e of edits) {
    const r = run(applyEdit({}, e));
    assert.notEqual(resultFingerprint(r), fp0, describeEdit(e) + ' 沒有改變結果');
  }
  // 匯出 → JSON 文字 → 匯入 → 重算 = 相同
  const opts = applyEdit({}, edits[3]);
  const r1 = run(opts);
  const text = JSON.stringify(makeExport({ raw, calibPoints: pts, netHeight: NET_HEIGHT.men, opts, appVersion: 't', simulated: true }));
  const imp = parseImport(text);
  assert.ok(imp.ok, imp.error);
  const r2 = analyzeVolleyball(imp.data.raw, { points: imp.data.calibPoints }, imp.data.opts);
  assert.equal(resultFingerprint(r2), resultFingerprint(r1));
  assert.equal(parseImport('{').ok, false);
  assert.equal(parseImport({ kind: 'x' }).ok, false);
  assert.equal(parseImport({ kind: 'motionlab-volleyball', version: 1, raw: { frames: [] } }).ok, false);
  // 預先算好的播放資料與 CSV
  const rp = buildReplay(base, raw);
  assert.equal(rp.times.length, raw.frames.length);
  assert.equal(rp.players.length, vis.length);
  const s0 = base.ball.segments[0], i = indexAt(rp.times, (s0.tStart + s0.tEnd) / 2);
  assert.ok(rp.ball.seg[i] >= 0 && Number.isFinite(rp.ball.z[i]));
  const csv = positionsCsv(rp).trim().split('\n');
  assert.equal(csv.length, raw.frames.length + 1);
  assert.equal(csv[0].split(',').length, 6 + 2 * vis.length);
  const ecsv = eventsCsv(base).trim().split('\n');
  assert.equal(ecsv.length, base.events.length + 1);
});

test('數值規則：null、NaN、負的高度一律當量不到；平均只算信心不低而且有值的', async () => {
  const { finite, nonNeg, summarize } = await import('../../js/sports/volleyball/ui-values.js');
  assert.equal(finite(null), null); assert.equal(finite(NaN), null); assert.equal(finite('3'), null); assert.equal(finite(-2), -2);
  assert.equal(nonNeg(-0.01), null); assert.equal(nonNeg(0), 0); assert.equal(nonNeg(undefined), null); assert.equal(nonNeg(2.5), 2.5);
  const list = [{ v: 10, confidence: 'high' }, { v: 20, confidence: 'medium' }, { v: 99, confidence: 'low' }, { v: null, confidence: 'high' }, { v: -1, confidence: 'high' }];
  assert.deepEqual(summarize(list, 'v', { nonNegative: true }), { mean: 15, used: 2, low: 1, missing: 2 });
  assert.deepEqual(summarize(list, 'v'), { mean: 29 / 3, used: 3, low: 1, missing: 1 });
  assert.deepEqual(summarize([], 'v'), { mean: null, used: 0, low: 0, missing: 0 });
});

test('回合與觸球：clip_end 不算分、entry 不是觸球、每個沒顯示的追蹤都有原因', async () => {
  const { isTouch, touches, rallyOutcome, scoreOf, trackReason } = await import('../../js/sports/volleyball/ui-values.js');
  assert.equal(isTouch({ type: 'serve' }), true);
  assert.equal(isTouch({ type: 'dig', kind: 'entry' }), false);
  assert.equal(isTouch({ type: 'entry' }), false);
  assert.equal(touches({ events: [{ type: 'set' }, { kind: 'entry' }] }).length, 1);
  const rs = [{ winner: 'A', endReason: 'in' }, { winner: 'B', endReason: 'out', inProgress: true }, { winner: 'A', endReason: 'clip_end', inProgress: true }, { winner: null, endReason: 'lost' }];
  assert.deepEqual(scoreOf(rs), { A: 1, B: 1 });
  assert.deepEqual(rallyOutcome(rs[2]), { open: true, startedBefore: true, winner: null });
  assert.deepEqual(rallyOutcome(rs[1]), { open: false, startedBefore: true, winner: 'B' });
  for (const t of [{ short: true, start: 0, end: 0.4 }, { offCourt: true }, { extra: true }, { hidden: true }, {}]) assert.ok(trackReason(t).length > 4, JSON.stringify(t));
  assert.match(trackReason({ short: true, start: 1, end: 1.5 }), /太短（0\.5 秒）/);
  assert.match(trackReason({ hidden: true, holes: [[1, 2], [3, 4]] }), /2 段/);
});

test('buildReplay：追蹤的洞（holes）裡沒有位置（NaN），洞外照常', () => {
  const { truth, raw } = simulateMatch({ seed: 3, camera: 'endline', rallies: 1 });
  const res = analyzeVolleyball(raw, { points: simCalibClicks(truth.camera, { ids: IDS_8_2, rng: makeRng(3) }) }, {});
  assert.ok(res.ok);
  const tr = res.tracks.find(t => t.visible && t.n > 20);
  const tm = tr.t[Math.floor(tr.n / 2)];
  const before = buildReplay(res, raw).players.find(p => p.id === tr.id);
  tr.holes = [...(tr.holes || []), [tm - 0.5, tm + 0.5]];
  const after = buildReplay(res, raw).players.find(p => p.id === tr.id);
  const times = raw.frames.map(f => f.t);
  let inHole = 0, outside = 0;
  times.forEach((t, i) => {
    if (t > tm - 0.5 && t < tm + 0.5) { inHole++; assert.ok(Number.isNaN(after.x[i]), `t=${t}`); }
    else if (Number.isFinite(before.x[i])) { outside++; assert.equal(after.x[i], before.x[i]); }
  });
  assert.ok(inHole > 3 && outside > 10);
});

test('事件 CSV：entry 不列出、負的高度留空', () => {
  const res = { events: [
    { rally: 0, t: 1, type: 'serve', name: '發球', team: 'A', player: 1, p: [1, 2, -0.3], vOut: [1, 0, 0], confidence: 'high', reason: 'x' },
    { rally: 0, t: 2, type: 'dig', kind: 'entry', name: '防守', team: 'B', player: 2, p: [1, 2, 1], vOut: null, confidence: 'low', reason: 'y' },
  ] };
  const lines = eventsCsv(res).trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].split(',')[8], '');
});
