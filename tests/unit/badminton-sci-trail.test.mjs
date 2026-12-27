// 回合面板的資料（docs/badminton/SCIENCE_SPEC.md A.2、A.3、A.8）：每回合軌跡、回合計時、擊球間隔與精度、自動拍的時刻來源、示意連線的規則。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as TR from '../../js/sports/badminton/sci-trail.js';
import { simulateObservations, truthNearAt } from '../../js/sports/badminton/auto/sim.js';
import { analyzeObservations } from '../../js/sports/badminton/auto/index.js';
import { calibrateBadminton } from '../../js/sports/badminton/auto/court.js';
import { createMatch, validateMatch } from '../../js/sports/badminton/model.js';
import { trackLoadInfo } from '../../js/sports/badminton/load.js';
import { runMutants, median } from './badminton-sci-helpers.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);

function autoMatch(seed, discipline = 'MD') {
  const sim = simulateObservations({ seed, rallies: 6, discipline });
  const cam = calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
  const out = analyzeObservations({ frames: sim.frames, cam, meta: { discipline, nearTeam: sim.meta.nearTeam }, audio: sim.audio });
  const m = { ...out.match, track: { ...out.match.track, load: trackLoadInfo(cam, sim.meta.nearTeam) } };
  return { m: validateMatch(m).match, sim, out };
}
const checkTrail = (M) => {
  const errs = []; let farSeen = 0;
  for (const seed of [1, 2, 3]) {
    const { m, sim } = autoMatch(seed);
    for (const r of m.rallies) {
      const T = M.rallyTrail(m, r.id);
      const near = truthNearAt(sim.truth, (r.tStart + r.tEnd) / 2);
      for (const p of T.players) {
        if (p.far.length) farSeen++;
        if (p.team !== near) continue;
        // 每一點對到真值：軌跡點的順序就是 match.track 裡回合中的樣本
        const samples = (m.track.players[p.code] || []).filter(q => q[0] >= r.tStart - 1e-6 && q[0] <= r.tEnd + 1e-6);
        const flat = p.near.flat();
        assert.equal(flat.length, samples.length, '近端的點數＝回合中的樣本數');
        const tr = sim.truth.players[p.code], dt = tr[1][0] - tr[0][0];
        samples.forEach(q => { const g = tr[Math.round(q[0] / dt)]; if (g) errs.push(Math.hypot(g[1] - q[1], g[2] - q[2])); });
      }
      assert.ok(Object.keys(T.dist).length > 0, '有 track.load：給距離');
    }
  }
  assert.ok(median(errs) <= 0.3, `近端軌跡點的中位數誤差 ${median(errs).toFixed(3)} m`);
  assert.ok(farSeen > 0, '遠端時段有軌跡（介面要出現「遠端：信心低」圖例）');
};
test('每回合軌跡：模擬比賽的自動分析，近端軌跡點和真值的中位數誤差 ≤ 0.30 m；遠端時段另外一組', () => checkTrail(TR));

function handMatch({ load = true } = {}) {
  const m = createMatch({ discipline: 'MS', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' }, now: '2026-01-01T00:00:00.000Z', id: 'bm-h' });
  m.rallies = [{ tStart: 1, tEnd: 6, shots: [{ t: 1.2, tSrc: 'frame', startZone: 5 }, { t: 2.0, tSrc: 'frame', startZone: 8 }, { t: 2.9, tSrc: 'key', startZone: 2 }, { t: 3.5, auto: { conf: 0.8, fields: ['t', 'team', 'player'] }, tSrc: 'audio', startZone: 5 }, { t: 4.3, auto: { conf: 0.7, fields: ['t'] }, startZone: 7, endZone: 2 }], winner: 'Us' }];
  const tr = []; for (let t = 1; t <= 6; t += 0.2) { if (t > 2.4 && t < 3.2) continue; tr.push([+t.toFixed(2), 0.5 * Math.sin(t), -3 + 0.3 * Math.cos(t)]); }
  m.track = { hz: 5, players: { Us_A: tr, Opp_1: tr.map(q => [q[0], -q[1], -q[2]]) }, ...(load ? { load: { nearTeam: 'Us', sigmaK: { near: 0.02, far: 0.06 } } } : {}) };
  const v = validateMatch(m); assert.ok(v.ok, v.errors.join(';'));
  return v.match;
}
const checkGaps = (M) => {
  const m = handMatch();
  const T = M.rallyTrail(m, m.rallies[0].id);
  const us = T.players.find(p => p.code === 'Us_A'), op = T.players.find(p => p.code === 'Opp_1');
  assert.equal(us.near.length, 2, '中斷 > 0.5 秒的地方斷成兩段');
  assert.equal(us.far.length, 0);
  assert.equal(op.far.length, 2, '遠端的球員在 far'); assert.equal(op.near.length, 0);
  assert.ok(T.dist.Us_A && !T.dist.Opp_1, '距離只給近端');
  const T2 = M.rallyTrail(m, m.rallies[0].id, 2.0);
  assert.equal(T2.players[0].near.flat().length, 6, '只到播放的時刻');
  // 舊紀錄（沒有 track.load）：只畫軌跡、不給距離
  const old = M.rallyTrail(handMatch({ load: false }), 'R001');
  assert.equal(Object.keys(old.dist).length, 0); assert.equal(old.hasLoad, false);
  assert.ok(old.players[0].near.length > 0);
};
test('軌跡：中斷 > 0.5 秒斷開不連（段數）、遠端另一組、只到播放時刻；沒有 track.load 的舊紀錄只畫軌跡不給距離', () => checkGaps(TR));

const checkClock = (M) => {
  const m = handMatch();
  assert.deepEqual(M.rallyClock(m, 0, 0.5), { no: 1, shots: 0, sec: 0, live: false });
  const c = M.rallyClock(m, 0, 3.0);
  assert.equal(c.shots, 3); close(c.sec, 1.8, 1e-9); assert.equal(c.live, true);
  const e = M.rallyClock(m, 0, 9);
  close(e.sec, 6 - 1.2, 1e-9, '結束後停在回合時長（derive.js：tEnd − 第一拍）'); assert.equal(e.live, false);
};
test('回合計時：用時＝播放時刻 − 第一拍，結束後停在回合時長', () => checkClock(TR));

const checkIntervals = (M) => {
  const m = handMatch();
  const iv = M.shotIntervals(m, 0);
  assert.equal(iv[0].interval, null, '第 1 拍留空');
  // 人工逐格 → 量測、兩位小數
  assert.equal(iv[1].interval.level, 'measure'); close(iv[1].interval.value, 0.8, 1e-9); assert.equal(iv[1].digits, 2);
  // 逐格＋邊播邊按 → 估計，± ＝ √(0.04² + 0.15²)，一位小數
  assert.equal(iv[2].interval.level, 'estimate'); close(iv[2].interval.err, Math.hypot(1 / 25, 0.15), 1e-9); assert.equal(iv[2].digits, 1);
  // 邊播邊按＋聲音
  close(iv[3].interval.err, Math.hypot(0.15, 0.015), 1e-9); assert.equal(iv[3].suggested, true);
  // 自動（只用姿勢，沒有 tSrc）
  assert.equal(iv[4].src, 'pose'); close(iv[4].interval.err, Math.hypot(0.015, 0.08), 1e-9); assert.equal(iv[4].digits, 1);
  // 兩拍都聲音：√2 × 0.015
  const m2 = JSON.parse(JSON.stringify(m)); m2.rallies[0].shots[4].tSrc = 'audio';
  close(M.shotIntervals(validateMatch(m2).match, 0)[4].interval.err, Math.SQRT2 * 0.015, 1e-9);
};
test('擊球間隔：第 1 拍留空；精度依來源（逐格＝量測兩位小數；邊播邊按、只用姿勢一位小數；自動標建議）；± ＝ √(兩拍 σ²)', () => checkIntervals(TR));

const checkLinks = (M) => {
  const m = handMatch();
  assert.equal(M.hitLinks(m, 'R001', 1.5).length, 0, '第 2 拍發生前不畫第 1 拍的線');
  assert.equal(M.hitLinks(m, 'R001', 2.05).length, 1);
  const all = M.hitLinks(m, 'R001', 4.4);
  assert.equal(all.length, 4, '5 拍 → 4 條（最後一拍沒有線）');
  assert.ok(all.every(l => l.end === 'hit'));
  assert.equal(all[0].faded, false); assert.equal(all[2].faded, true, '一端是自動未確認：淡一階');
  // 標了落點區：回合結束後畫到該區中心、端點標「標記的落點區」
  const fin = M.hitLinks(m, 'R001', 7);
  assert.equal(fin.length, 5); assert.equal(fin.at(-1).end, 'zone');
  const noZone = JSON.parse(JSON.stringify(m)); noZone.rallies[0].shots[4].endZone = null;
  assert.equal(M.hitLinks(validateMatch(noZone).match, 'R001', 7).length, 4, '沒有落點：最後一拍沒有線');
  assert.match(M.LINK_LEGEND, /示意/); assert.match(M.LINK_LEGEND, /不是球的軌跡/);
};
test('示意連線：下一拍發生後才畫上一拍的線；最後一拍沒有線（標了落點區才畫到該區中心）；自動未確認的淡一階；圖例文字', () => checkLinks(TR));

test('自動拍的時刻來源：對到聲音尖峰＝audio、其餘＝pose；人工的拍不動', () => {
  const { m, out } = autoMatch(4);
  const mm = TR.autoTimeSources(m, out.analysis.rallies);
  const srcs = mm.rallies.flatMap(r => r.shots.map(s => s.tSrc));
  assert.ok(srcs.includes('audio') && srcs.every(s => s === 'audio' || s === 'pose'));
  const v = validateMatch(mm); assert.ok(v.ok); assert.ok(v.match.rallies.flatMap(r => r.shots).every(s => s.tSrc));
});

const checkJumpCount = (M) => {
  // 回合面板的起跳次數：只算確認過的
  const m = handMatch();
  const mm = JSON.parse(JSON.stringify(m));
  mm.sci = { version: 1, fps: 25, bodyPx: { Us_A: 200 }, jumps: [{ rally: 'R001', player: 'Us_A', tTo: 2.0, tLand: 2.4, tf: 0.4, sdTf: 0.057, src: 'auto', ok: null }, { rally: 'R001', player: 'Us_A', tTo: 3.4, tLand: 3.8, tf: 0.4, sdTf: 0.057, src: 'auto', ok: true }], lunges: [], starts: [], splits: [], meta: { coverage: { Us_A: ['R001'] } } };
  const v = validateMatch(mm).match;
  assert.equal(M.rallyTrail(v, 'R001').jumps.Us_A, 1);
  assert.equal(M.rallyTrail(v, 'R001').pending.Us_A, 1);
  const rj = JSON.parse(JSON.stringify(v)); rj.sci.jumps[0].ok = false;
  assert.equal(M.rallyTrail(validateMatch(rj).match, 'R001').pending.Us_A, 0, '否決的不是待確認');
};
test('回合面板的起跳次數：只算確認過的', () => checkJumpCount(TR));

test('sci-trail.js：故意改壞一行，檢查都會抓到', async () => {
  await runMutants('sci-trail.js', [
    ['中斷不斷開', [['export const GAP_SEC = 0.5;', 'export const GAP_SEC = 50;']]],
    ['遠端也當近端', [['const isNear = info ? nearTeamAt(sc, q[0], info.nearTeam) === team : true;', 'const isNear = true;']]],
    ['間隔的 ± 少了一拍', [['const err = Math.hypot(sd(src), sd(ps));', 'const err = sd(src);']]],
    ['最後一拍也畫線', [['    if (b.t > upTo + 1e-9) break;', '    if (b.t > upTo + 99) break;']]],
    ['自動未確認不淡', [['faded: unconf(a) || unconf(b), end: \'hit\'', 'faded: false, end: \'hit\'']]],
    ['結束後計時不停', [['const sec = t < t0 ? 0 : fin(dur) && fin(r.tEnd) && t >= r.tEnd ? dur : t - t0;', 'const sec = t < t0 ? 0 : t - t0;']]],
      ['待確認也算否決的', [['out.pending[code] = match.sci.jumps.filter(e => inR(e) && e.ok == null).length;', 'out.pending[code] = match.sci.jumps.filter(e => inR(e) && e.ok !== true).length;']]],
    ['起跳次數算沒確認的', [['match.sci.jumps.filter(e => inR(e) && confirmedOrAll(e)).length;', 'match.sci.jumps.filter(e => inR(e) && e.ok !== false).length;']]],
  ], [['起跳次數', checkJumpCount], ['軌跡', checkTrail], ['斷開', checkGaps], ['計時', checkClock], ['間隔', checkIntervals], ['連線', checkLinks]]);
});
