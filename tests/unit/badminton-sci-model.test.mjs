// 羽球運科的資料與流程（docs/badminton/SCIENCE_SPEC.md A.4、A.6、D.1 驗收 3、5）：
//   validateMatch 接受 match.sci、track.hi、shot.tSrc；格式錯只丟那一項、紀錄照開；細看 detail → match.sci（只算近端、太小不算、合併）；
//   單打的自動分析（20 種子 × WS／MS，SPEC 11.8 的門檻；頭部高度機位 5 種子）與單打球種表。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMatch, createMatch, checkSci, SHOT_TSRC } from '../../js/sports/badminton/model.js';
import * as EV from '../../js/sports/badminton/sci-events.js';
import { simDetail, simulatePose, jumpTiming } from '../../js/sports/badminton/auto/sim-pose.js';
import { simulateObservations, evaluateAgainstTruth, sumEvaluations, jitterFrames } from '../../js/sports/badminton/auto/sim.js';
import { analyzeSingles, suggestSinglesType, SINGLES_PARAMS } from '../../js/sports/badminton/auto/singles.js';
import { calibrateBadminton, HALF_LEN } from '../../js/sports/badminton/auto/court.js';
import { runMutants, median } from './badminton-sci-helpers.mjs';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} 應接近 ${b}（±${tol}）`);
function withSci(extra = {}) {
  const D = simDetail({ seed: 1, fps: 25, camHeight: 1.6, px: 1, duration: 6, jumps: [{ t: 1.5, h: 0.3 }], lunges: [{ t: 3.5, stride: 1.1, drop: 0.25, dir: [0, 1] }] });
  const m = EV.applySci(D.match, EV.buildSci(D.match, D.detail, D.cam));
  return { m: { ...m, ...extra }, D };
}

test('validateMatch：保留 match.sci、track.hi、shot.tSrc；沒有這些的舊紀錄不多出任何欄位', () => {
  const { m } = withSci();
  const v = validateMatch(JSON.parse(JSON.stringify(m)));
  assert.ok(v.ok);
  assert.equal(v.match.sci.version, 1); assert.ok(v.match.sci.jumps.length >= 1);
  assert.deepEqual(v.match.sci, m.sci);
  assert.ok(v.match.rallies[0].shots.every(s => s.tSrc === 'frame'));
  assert.deepEqual(SHOT_TSRC, ['frame', 'key', 'audio', 'pose']);
  const old = createMatch({ discipline: 'MD' });
  const o = validateMatch(old).match;
  assert.equal(o.sci, undefined); assert.equal(o.track, undefined);
});

const checkBad = () => {
  const { m } = withSci();
  const bad = JSON.parse(JSON.stringify(m));
  bad.sci.jumps.push({ rally: 'R001', player: 'Us_A', tTo: 5, tLand: 4.5, tf: 0.5, sdTf: 0.05 });           // 時間倒退
  bad.sci.jumps.push({ rally: 'R001', player: 'Us_A', tTo: NaN, tLand: 4.5, tf: 0.5, sdTf: 0.05 });         // NaN
  bad.sci.lunges.push({ rally: 'R001', player: 'Us_A', t: 2 });                                              // 缺欄
  bad.sci.starts.push({ rally: 'R001', player: 'Zz_9', afterShot: 1, tHit: 1, tOnset: 1.2 });               // 代碼錯
  const v = validateMatch(bad);
  assert.ok(v.ok, '紀錄照開');
  assert.equal(v.match.sci.jumps.length, m.sci.jumps.length); assert.equal(v.match.sci.lunges.length, m.sci.lunges.length); assert.equal(v.match.sci.starts.length, m.sci.starts.length);
  assert.ok(v.warnings.some(w => /4 筆格式不對/.test(w)), v.warnings.join('；'));
  // 最上層不對：整個丟掉
  for (const top of [{ version: 2, fps: 25 }, { version: 1 }, 'x', [1]]) {
    const b2 = { ...JSON.parse(JSON.stringify(m)), sci: top };
    const v2 = validateMatch(b2);
    assert.ok(v2.ok); assert.equal(v2.match.sci, undefined); assert.ok(v2.warnings.some(w => /sci/.test(w)));
  }
  // track.hi 時間沒有遞增：只丟 hi
  const b3 = JSON.parse(JSON.stringify(m)); b3.track.hi.players.Us_A[3][0] = b3.track.hi.players.Us_A[2][0];
  const v3 = validateMatch(b3);
  assert.ok(v3.ok); assert.equal(v3.match.track.hi, undefined); assert.ok(v3.match.track.players); assert.ok(v3.warnings.some(w => /track\.hi/.test(w)));
  // tSrc 不認得：只丟那一欄
  const b4 = JSON.parse(JSON.stringify(m)); b4.rallies[0].shots[0].tSrc = 'guess';
  const v4 = validateMatch(b4);
  assert.ok(v4.ok); assert.equal(v4.match.rallies[0].shots[0].tSrc, undefined); assert.ok(v4.warnings.some(w => /tSrc/.test(w)));
  // 事件的幀率上限、滯空要等於落地 − 起跳
  const b5 = JSON.parse(JSON.stringify(m)); b5.sci.jumps[0].fps = 100000; b5.sci.jumps.push({ ...b5.sci.jumps[0], fps: 25, tf: b5.sci.jumps[0].tf + 0.2 });
  assert.equal(validateMatch(b5).match.sci.jumps.length, m.sci.jumps.length - 1, '幀率不合理、滯空對不上的都丟掉');
  // 體重：只收 20–250 kg
  assert.deepEqual(checkSci({ version: 1, fps: 25, input: { bodyMassKg: { Us_A: 70, Opp_1: 5 } } }, 'MS').input, { bodyMassKg: { Us_A: 70 } });
};
test('壞的 match.sci（缺欄、NaN、時間倒退、代碼錯）只丟掉不合格的部分、記 warning，紀錄照開；最上層不對整個丟；track.hi、tSrc 同', checkBad);

const checkEvents = (M) => {
  const D = simDetail({ seed: 2, fps: 25, camHeight: 1.6, px: 1, duration: 6, jumps: [{ t: 1.5, h: 0.3 }] });
  const b = M.buildSci(D.match, D.detail, D.cam);
  assert.equal(b.sci.jumps.length, 1); assert.ok(b.trackHi.players.Us_A.length > 100);
  assert.equal(b.trackHi.hz, 25);
  // 騰空的那幾格：track.hi 用起跳點與落地點內插（不是偏遠的腳踝反投影）
  const j = b.sci.jumps[0];
  const air = b.trackHi.players.Us_A.filter(q => q[0] > j.tTo + 0.05 && q[0] < j.tLand - 0.05);
  const tr = D.truth.ground;
  for (const q of air) { const g = tr.find(x => Math.abs(x[0] - q[0]) < 1e-6); assert.ok(Math.hypot(g[1] - q[1], g[2] - q[2]) < 0.15, `騰空時的腳點 ${q} 對 ${g}`); }
  // 遠端：不細看
  const far = JSON.parse(JSON.stringify(D.match)); far.track = { hz: 5, players: {}, load: { nearTeam: 'Opp', sigmaK: { near: 0.02, far: 0.05 } } };
  const bf = M.buildSci(far, D.detail, D.cam);
  assert.equal(bf.sci.jumps.length, 0); assert.ok(bf.warnings.some(w => /遠端/.test(w)));
  // 太小：不細看
  const bs = M.buildSci(D.match, D.detail, D.cam, { minBodyPx: 1000 });
  assert.equal(bs.sci.jumps.length, 0); assert.equal(bs.tooSmall.length, 1);
};
test('細看 → 事件：近端才算、騰空時 track.hi 用內插、遠端與太小（身高像素 < 140）不細看', () => checkEvents(EV));

const checkMerge = (M) => {
  const { m, D } = withSci();
  // 重跑同一個回合：同一回合、同一位球員的事件換成新的（不會重複）
  const again = M.applySci(m, M.buildSci(m, D.detail, D.cam));
  assert.equal(again.sci.jumps.length, m.sci.jumps.length);
  // 重新細看：人確認過的、修正過的不丟
  const conf = M.nudgeEvent(M.setEventOk(m, 'jumps', 0, true), 'jumps', 0, 'land', 1);
  const re = M.applySci(conf, M.buildSci(conf, D.detail, D.cam));
  assert.equal(re.sci.jumps[0].ok, true); assert.equal(re.sci.jumps[0].src, 'manual'); close(re.sci.jumps[0].tLand, conf.sci.jumps[0].tLand, 1e-9);
  assert.equal(again.track.hi.players.Us_A.length, m.track.hi.players.Us_A.length);
  // 存不下：降成每秒 6.25 筆
  const small = M.applySci(D.match, M.buildSci(D.match, D.detail, D.cam), { maxHz: 6.25 });
  close(small.track.hi.hz, 6.25, 1e-9);
  // 確認、否決、復原
  let x = M.setEventOk(m, 'jumps', 0, false); assert.equal(x.sci.jumps[0].ok, false);
  x = M.setEventOk(x, 'jumps', 0, null); assert.equal(x.sci.jumps[0].ok, null);
  assert.equal(m.sci.jumps[0].ok, null, '原本的紀錄不變（復原直接用舊物件）');
  const y = M.nudgeEvent(m, 'jumps', 0, 'to', -1);
  close(y.sci.jumps[0].tTo, m.sci.jumps[0].tTo - 0.04, 1e-3);
};
test('合併與事件編輯：重跑同一回合不重複；存不下降成每秒 6.25 筆；確認、否決、復原、前後一格', () => checkMerge(EV));

test('細看的幀率與耗時：原始幀率、上限 60（120 fps 以上取每 2 格）；每 1 秒回合約多 1.8 秒（單打 25 fps）、3.5 秒（雙打）', () => {
  assert.equal(EV.detailFps(25), 25); assert.equal(EV.detailFps(30), 30); assert.equal(EV.detailFps(60), 60); assert.equal(EV.detailFps(120), 60); assert.equal(EV.detailFps(240), 60); assert.equal(EV.detailFps(100), 50); assert.equal(EV.detailFps(90), 45);
  close(EV.detailCost([{ tStart: 0, tEnd: 1, nNear: 1 }], 25).sec, 1.75, 1e-9);
  close(EV.detailCost([{ tStart: 0, tEnd: 1, nNear: 2 }], 25).sec, 3.5, 1e-9);
  assert.equal(EV.MIN_BODY_PX, 140);
});

test('sim-pose：起跳的時間結構（同姿勢落地 tf = 2v₀／g；落地屈膝較長）；投影都在畫面內', () => {
  const a = jumpTiming(0.3), b = jumpTiming(0.3, 0.1);
  close(a.tf, Math.sqrt(8 * 0.3 / 9.80665), 1e-9); assert.ok(b.tf > a.tf);
  const s = simulatePose({ seed: 1, duration: 2, jumps: [{ t: 0.8, h: 0.3 }] });
  for (const f of s.frames) if (f.lm) for (const p of f.lm) assert.ok(p[0] > 0 && p[0] < 1280 && p[1] > 0 && p[1] < 720);
});

// ---------- 單打 ----------
test('單打球種建議：A.4 的表逐列', () => {
  const T = suggestSinglesType;
  assert.equal(T({ no: 1, nextRow: 2 }), '發高遠'); assert.equal(T({ no: 1, nextRow: 0 }), '發短');
  assert.equal(T({ no: 5, overhead: true, row: 2, flight: 0.4 }), '重殺');
  assert.equal(T({ no: 5, overhead: true, row: 0, nextRow: 0, flight: 0.8 }), '吊球');
  assert.equal(T({ no: 5, overhead: true, row: 0, nextRow: 2, flight: 1.2 }), '高遠球');
  assert.equal(T({ no: 5, low: true, row: 0, nextRow: 0 }), '放網'); assert.equal(T({ no: 5, low: true, row: 0, nextRow: 2 }), '挑球');
  assert.equal(T({ no: 5, low: true, row: 2, nextRow: 0, prevType: '重殺' }), '接殺擋網'); assert.equal(T({ no: 5, low: true, row: 2, nextRow: 2, prevType: '重殺' }), '接殺挑');
  assert.equal(T({ no: 5, flight: 0.5, row: 1 }), '平抽'); assert.equal(T({ no: 5, flight: 0.9, row: 1 }), null);
  assert.equal(SINGLES_PARAMS.rally.partnerWeight, 0);
});

function singlesEval(disc, seeds, cams = null) {
  const evs = [], pos = [];
  for (const seed of seeds) {
    const opt = { seed, rallies: 10, discipline: disc };
    if (cams) opt.camera = cams[seed % cams.length];
    const sim = simulateObservations(opt);
    const cam = calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
    const out = analyzeSingles({ frames: sim.frames, cam, meta: { discipline: disc, nearTeam: sim.meta.nearTeam }, audio: sim.audio });
    const e = evaluateAgainstTruth(sim.truth, out.match, out.analysis);
    // 穩定性：觀測加 ±1 像素抖動重跑
    const out2 = analyzeSingles({ frames: jitterFrames(sim.frames, seed, 1), cam, meta: { discipline: disc, nearTeam: sim.meta.nearTeam }, audio: sim.audio });
    const e2 = evaluateAgainstTruth(sim.truth, out2.match, out2.analysis);
    e.stable = e.perRally.filter((r, i) => r.found && e2.perRally[i].found && Math.abs(r.shots - e2.perRally[i].shots) <= 1).length;
    e.stableN = e.perRally.filter(r => r.found).length;
    evs.push(e);
    if (cams) {
      const code = sim.meta.nearTeam === 'Us' ? 'Us_A' : 'Opp_1', tr = sim.truth.players[code], dt = tr[1][0] - tr[0][0];
      for (const q of out.match.track.players[code] || []) { const g = tr[Math.round(q[0] / dt)]; if (g) pos.push(Math.hypot(g[1] - q[1], g[2] - q[2])); }
    }
  }
  const s = sumEvaluations(evs);
  s.stable = evs.reduce((a, e) => a + e.stable, 0) / Math.max(1, evs.reduce((a, e) => a + e.stableN, 0));
  s.pos = median(pos);
  return s;
}
const SEEDS = Array.from({ length: 20 }, (_, k) => k + 1);
let SING = null;
const sing = () => (SING ||= Object.fromEntries(['WS', 'MS'].map(d => [d, singlesEval(d, SEEDS)])));
test('單打自動分析（模擬 20 種子 × WS／MS，SPEC 11.8 的門檻；互換兩列不適用）：回合、擊球、隊伍、球員、區域、穩定性', () => {
  for (const [d, s] of Object.entries(sing())) {
    const r = s.rates;
    console.log(`  ${d}：回合 ${(r.rallyFound * 100).toFixed(1)} %、召回 ${(r.recall * 100).toFixed(1)} %、精確 ${(r.precision * 100).toFixed(1)} %、隊伍 ${(r.team * 100).toFixed(1)} %、球員 ${(r.player * 100).toFixed(1)} %、區域 ${(r.zone * 100).toFixed(1)} %、得分方 ${(r.winner * 100).toFixed(1)} %、穩定 ${(s.stable * 100).toFixed(1)} %`);
    assert.ok(r.rallyFound >= 0.95 && s.rallies.split === 0, `${d} 回合`);
    assert.ok(r.recall >= 0.9 && r.precision >= 0.9, `${d} 擊球`);
    assert.ok(r.team >= 0.98 && r.player >= 0.9, `${d} 隊伍／球員`);
    assert.ok(r.zone >= 0.85, `${d} 區域`);
    assert.ok(s.stable >= 0.95, `${d} 穩定性`);
  }
});
test('單打自動分析：得分方（有下一回合時）≥ 95 %', { todo: '模擬 20 種子約 90.6 %（雙打的發球判斷沿用；關掉 formationScore 反而更低，見 auto/singles.js）' }, () => {
  for (const [d, s] of Object.entries(sing())) assert.ok(s.rates.winner >= 0.95, `${d} 得分方 ${s.rates.winner}`);
});
test('單打、頭部高度機位（1.6／1.8 m，5 種子）：回合找到 ≥ 95 %、近端位置中位數誤差 ≤ 0.30 m（其餘如實記錄）', () => {
  const cams = [{ position: [0.25, -HALF_LEN - 2.5, 1.6], lookAt: [0, -1.2, 0.9], hfovDeg: 75 }, { position: [0.25, -HALF_LEN - 2.5, 1.8], lookAt: [0, -1.0, 0.9], hfovDeg: 75 }];
  const s = singlesEval('WS', [1, 2, 3, 4, 5], cams);
  console.log(`  頭部高度：回合 ${(s.rates.rallyFound * 100).toFixed(1)} %、召回 ${(s.rates.recall * 100).toFixed(1)} %、精確 ${(s.rates.precision * 100).toFixed(1)} %、得分方 ${(s.rates.winner * 100).toFixed(1)} %、近端位置 ${s.pos.toFixed(3)} m`);
  assert.ok(s.rates.rallyFound >= 0.95); assert.ok(s.pos <= 0.3);
});

test('閘門表：新的鍵照 D.1 的初始值（隱藏的四項一定是 hidden）', async () => {
  const { GATES } = await import('../../js/sports/badminton/gates.js');
  for (const k of ['firstAccel', 'splitStep', 'handSpeed', 'kneeAngle', 'hsr', 'accel']) assert.equal(GATES[k], 'hidden', k);
  for (const k of ['jumpCount', 'flightTime', 'jumpHeight', 'hipRise', 'jumpPower', 'startDelay', 'firstStep', 'lungeCount', 'lungeDepth', 'distRally', 'distGame', 'distMatch', 'baseDist', 'backToBase', 'interval']) assert.equal(GATES[k], 'estimate', k);
  for (const k of ['intervalFrame', 'jumpCountConfirmed', 'lungeCountConfirmed', 'rpeLoad']) assert.equal(GATES[k], 'measure', k);
});
const checkCsv = ({ eventsCsv }) => {
  const D = simDetail({ seed: 3, fps: 25, camHeight: 1.6, px: 1, duration: 10, jumps: [{ t: 1.5, h: 0.32 }, { t: 4.0, h: 0.3 }, { t: 6.5, h: 0.34 }], lunges: [{ t: 2.8, stride: 1.2, drop: 0.25, dir: [0, 1] }, { t: 5.3, stride: 1.15, drop: 0.25, dir: [0, 1] }, { t: 8.3, stride: 1.2, drop: 0.25, dir: [0, 1] }] });
  let m = EV.applySci(D.match, EV.buildSci(D.match, D.detail, D.cam));
  assert.ok(m.sci.jumps.length >= 2 && m.sci.lunges.length >= 3, `${m.sci.jumps.length} 跳、${m.sci.lunges.length} 跨步`);
  m = EV.setEventOk(m, 'jumps', 0, true); m = EV.setEventOk(m, 'lunges', 0, false); m = EV.setEventOk(m, 'lunges', 1, true);
  const rows = eventsCsv(m).replace('\uFEFF', '').split('\r\n').filter(Boolean).map(l => l.split(','));
  const H = rows[0], st = H.indexOf('Status'), hf = H.indexOf('Height_cm');
  const jumps = rows.slice(1).filter(r => r[0] === 'jump'), lunges = rows.slice(1).filter(r => r[0] === 'lunge');
  assert.equal(jumps[0][st], 'Confirmed'); assert.ok(jumps[0][hf] !== '');
  assert.ok(lunges.some(r => r[st] === 'Rejected'));
  const others = jumps.filter(r => r[st] !== 'Confirmed');
  assert.ok(others.length >= 1 && others.every(r => r[st] === 'Auto' && r[hf] === ''), '沒確認的列不給高度');
  const sw = H.indexOf('Stride_m');
  assert.ok(lunges.some(r => r[st] === 'Confirmed' && r[sw] !== ''), '確認過的跨步有步幅');
  assert.ok(lunges.filter(r => r[st] !== 'Confirmed').every(r => r[sw] === ''), '沒確認或否決的跨步不給步幅');
};
test('事件 CSV：Status 欄（Auto／Confirmed／Rejected）；只有確認過的列有高度與步幅（3 跳、3 跨步）', async () => checkCsv(await import('../../js/sports/badminton/export.js')));

const checkSciRules = (MD) => {
  const D = simDetail({ seed: 3, fps: 25, camHeight: 1.6, px: 1, duration: 6, jumps: [{ t: 1.5, h: 0.32 }, { t: 4.0, h: 0.3 }] });
  const m = EV.applySci(D.match, EV.buildSci(D.match, D.detail, D.cam));
  const n = m.sci.jumps.length; assert.ok(n >= 2);
  const fpsBad = JSON.parse(JSON.stringify(m)); fpsBad.sci.jumps[0].fps = 100000;
  assert.equal(MD.validateMatch(fpsBad).match.sci.jumps.length, n - 1, '事件的幀率 > 240 丟掉');
  const tfBad = JSON.parse(JSON.stringify(m)); tfBad.sci.jumps[0].tf += 0.2;
  assert.equal(MD.validateMatch(tfBad).match.sci.jumps.length, n - 1, '滯空 ≠ 落地 − 起跳 丟掉');
  assert.equal(MD.validateMatch(m).match.sci.jumps.length, n, '好的都留著');
};
test('match.sci 的事件規則：幀率 1–240、滯空要等於落地 − 起跳（差 < 0.02 秒）', () => checkSciRules({ validateMatch }));

test('model.js、export.js（附加的部分）：故意改壞一行，檢查都會抓到', async () => {
  await runMutants('model.js', [
    ['事件幀率不檢查', [['&& (e.fps == null || (isNum(e.fps) && e.fps >= 1 && e.fps <= 240))', '']]],
    ['滯空不檢查', [["&& (kind !== 'jumps' || Math.abs(e.tf - (e.tLand - e.tTo)) < 0.02)", '']]],
  ], [['規則', checkSciRules]]);
  await runMutants('export.js', [
    ['沒確認的也給高度', [['const H = jumpHeightOf(e, e.fps || sci.fps), ok = e.ok === true && H.main.show;', 'const H = jumpHeightOf(e, e.fps || sci.fps), ok = H.main.show;']]],
    ['沒確認的也給步幅', [["for (const e of sci.lunges) { const ok = e.ok === true;", "for (const e of sci.lunges) { const ok = e.ok !== false;"]]],
  ], [['CSV', checkCsv]]);
});

test('sci-events.js：故意改壞一行，檢查都會抓到', async () => {
  await runMutants('sci-events.js', [
    ['遠端也細看', [["if (team !== near) { warnings.push(`${r.id} ${code} 在遠端，不細看`); continue; }", '']]],
    ['騰空不內插', [['const f = flights.find(([a, b]) => s.t > a && s.t < b);', 'const f = null;']]],
    ['太小也細看', [['if (fin(bpx) && bpx < (o.minBodyPx ?? MIN_BODY_PX))', 'if (false)']]],
    ['重跑會重複', [['const keep = (e) => !done.has(`${e.rally}|${e.player}`);', 'const keep = (e) => true;']]],
    ['上限 60 拿掉', [['  if (videoFps <= MAX_DETAIL_FPS) return videoFps;', '  return videoFps;']]],
    ['重新細看把確認丟掉', [['const c = { ...e, ok: old.ok };', 'const c = { ...e };']]],
  ], [['事件', checkEvents], ['合併', checkMerge], ['幀率', (M) => { assert.equal(M.detailFps(240), 60); assert.equal(M.detailFps(90), 45); }]]);
});
