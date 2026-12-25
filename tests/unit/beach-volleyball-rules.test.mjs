// 沙灘排球功能 A 的規則引擎（docs/beach-volleyball/SPEC.md 8.1）：手算序列、隨機比賽的性質、故意改壞。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as rules from '../../js/sports/beach-volleyball/rules.js';
import { createMatch, addRally, setSetInfo, updateRally, insertRally } from '../../js/sports/beach-volleyball/model.js';
import { simulateMatch } from '../../js/sports/beach-volleyball/demo.js';
import { rng } from '../../js/sports/shared/rng.js';

const { scoreTimeline } = rules;
/** 依序加入得分方（'U'＝我方、'O'＝對方）；set 依目前狀態自動前進 */
function play(m, seq, R = rules) {
  for (const ch of seq) {
    const set = R.currentState(m).set;
    m = addRally(m, { set, winner: ch === 'U' ? 'Us' : 'Opp' }, 0);
  }
  return m;
}
const base = (o = {}) => createMatch({ now: 0, id: 't', usSideAtStart: 'left', ...o });

test('手算：一局 21-19，發球隊、發球者、發球輪、換邊（總分 7、14、21、28、35）與技術暫停', () => {
  // 一來一往到 19-19，我方連得兩分 21-19
  const seq = 'UO'.repeat(19) + 'UU';
  let m = play(base(), seq);
  const tl = scoreTimeline(m);
  const last = tl[tl.length - 1];
  assert.deepEqual(last.scoreAfter, { us: 21, opp: 19 });
  assert.equal(last.setOver, true); assert.equal(last.setWinner, 'Us');
  // 第一分：我方發，A 發；第二分（對方贏第一分之後才換）……
  assert.equal(tl[0].serveTeam, 'Us'); assert.equal(tl[0].server, 'A');
  assert.equal(tl[1].serveTeam, 'Us'); assert.equal(tl[1].server, 'A'); // 我方贏了第一分，繼續發
  assert.equal(tl[2].serveTeam, 'Opp'); assert.equal(tl[2].server, '1'); // 對方第一次拿回發球權
  assert.equal(tl[3].serveTeam, 'Us'); assert.equal(tl[3].server, 'B'); // 我方第二個發球輪換 B
  assert.equal(tl[4].serveTeam, 'Opp'); assert.equal(tl[4].server, '2');
  assert.equal(tl[5].serveTeam, 'Us'); assert.equal(tl[5].server, 'A');
  // 換邊恰好在總分 7、14、21、28、35
  const sw = tl.filter(d => d.switchAfter).map(d => d.scoreAfter.us + d.scoreAfter.opp);
  assert.deepEqual(sw, [7, 14, 21, 28, 35]);
  // 技術暫停：總分第一次到 21
  const tto = tl.filter(d => d.ttoAfter).map(d => d.scoreAfter.us + d.scoreAfter.opp);
  assert.deepEqual(tto, [21]);
  // 換邊後我方在右邊
  const i7 = tl.findIndex(d => d.switchAfter);
  assert.equal(tl[i7].usSide, 'left'); assert.equal(tl[i7 + 1].usSide, 'right');
});

test('手算：20-20 之後打到 24-22；局點、賽末點', () => {
  let m = play(base(), 'UO'.repeat(20) + 'UO' + 'UO' + 'UU');
  const tl = scoreTimeline(m);
  const last = tl[tl.length - 1];
  assert.deepEqual(last.scoreAfter, { us: 24, opp: 22 });
  assert.equal(last.setOver, true);
  // 20-20 時沒有局點；21-20 時我方局點
  const at = (u, o) => tl.find(d => d.scoreBefore.us === u && d.scoreBefore.opp === o);
  assert.equal(at(20, 20).setPointFor, null);
  assert.equal(at(21, 20).setPointFor, 'Us');
  assert.equal(at(20, 19).setPointFor, 'Us');
  assert.equal(at(20, 19).matchPointFor, null); // 第 1 局不是賽末點
});

test('手算：第 3 局 15-13（每 5 分換邊）、第 3 局的賽末點、比賽結束', () => {
  let m = play(base(), 'U'.repeat(21)); // 21-0
  m = play(m, 'O'.repeat(21)); // 0-21
  m = play(m, 'UOUOUOUOUOUOUOUOUOUOUOUOUO' + 'UU'); // 13-13 → 15-13
  const tl = scoreTimeline(m);
  const s3 = tl.filter(d => d.set === 3);
  assert.deepEqual(s3[s3.length - 1].scoreAfter, { us: 15, opp: 13 });
  assert.deepEqual(s3.filter(d => d.switchAfter).map(d => d.scoreAfter.us + d.scoreAfter.opp), [5, 10, 15, 20, 25]);
  assert.equal(s3.some(d => d.ttoAfter), false, '決勝局沒有技術暫停');
  assert.equal(s3[s3.length - 1].matchOver, true);
  assert.equal(s3[s3.length - 1].matchPointFor, 'Us'); // 14-13 時
  assert.equal(s3[s3.length - 2].matchPointFor, null); // 13-13 時
  // 第 2 局由第 1 局先發方的對手先發
  assert.equal(tl.find(d => d.set === 2).serveTeam, 'Opp');
  assert.equal(tl.find(d => d.set === 3).serveTeam, 'Us');
  // 21-0 那一局：總分 21 時局已結束，不標技術暫停
  assert.equal(tl.filter(d => d.set === 1).some(d => d.ttoAfter), false);
});

test('手算：連續得分時發球者不變；一來一往時兩人輪流', () => {
  const run = scoreTimeline(play(base(), 'UUUUU'));
  assert.deepEqual(run.map(d => d.server), ['A', 'A', 'A', 'A', 'A']);
  const alt = scoreTimeline(play(base(), 'OUOUOUOU'));
  assert.deepEqual(alt.map(d => d.server), ['A', '1', 'B', '2', 'A', '1', 'B', '2']);
  assert.deepEqual(alt.map(d => d.isSideout), [true, true, true, true, true, true, true, true]);
});

test('override、startScore、edited、replay', () => {
  let m = play(base(), 'UUO');
  m = updateRally(m, m.rallies[1].id, { override: { serveTeam: 'Us', server: 'B' } });
  const tl = scoreTimeline(m);
  assert.equal(tl[1].server, 'B');
  m = addRally(m, { set: 1, winner: 'Us' }, 0); // 對方發這一分、失分，我方拿回發球權
  m = addRally(m, { set: 1, winner: 'Us' }, 0);
  assert.equal(scoreTimeline(m)[3].server, '1');
  assert.equal(scoreTimeline(m)[4].server, 'A', 'B 發了上一個發球輪（改過的），下一輪換 A');
  // startScore：從第 2 局 10-12、局數 1-0 開始
  const s = scoreTimeline(play(base({ startScore: { set: 2, sets: { us: 1, opp: 0 }, points: { us: 10, opp: 12 } } }), 'UUUUUUUUUUU'));
  assert.deepEqual(s[0].scoreBefore, { us: 10, opp: 12 });
  assert.equal(s[0].set, 2);
  assert.equal(s.find(d => d.setOver).scoreAfter.us, 21);
  assert.equal(s.find(d => d.setOver).matchOver, true);
  // edited：比分未知、不提示換邊
  const e = scoreTimeline(play(base({ edited: true }), 'UUUUUUUUU'));
  assert.ok(e.every(d => !d.scoreKnown && !d.switchAfter && d.server === null));
  // replay 不計分
  let r = play(base(), 'UO');
  r = insertRally(r, 1, { set: 1, kind: 'replay' });
  const rt = scoreTimeline(r);
  assert.equal(rt[1].counted, false);
  assert.deepEqual(rt[2].scoreAfter, { us: 1, opp: 1 });
});

// ---------------- 隨機比賽的性質 ----------------
function properties(match, R = rules) {
  const sc = R.scoringOf(match);
  const tl = R.scoreTimeline(match);
  const bad = [];
  const need = Math.ceil(sc.bestOf / 2);
  const counted = tl.filter(d => d.counted);
  const bySet = new Map();
  for (const d of counted) { if (!bySet.has(d.set)) bySet.set(d.set, []); bySet.get(d.set).push(d); }
  for (const [no, ds] of bySet) {
    const last = ds[ds.length - 1];
    const final = no >= sc.bestOf;
    const target = final ? sc.finalSetPoints : sc.setPoints;
    if (last.setOver) {
      const w = Math.max(last.scoreAfter.us, last.scoreAfter.opp), l = Math.min(last.scoreAfter.us, last.scoreAfter.opp);
      if (sc.cap != null && w === sc.cap && w > l) { /* 封頂 */ } else {
        if (w < target || w - l < 2) bad.push(`1:${no} ${w}-${l}`);
        if (w > target && w - l !== 2) bad.push(`1b:${no} ${w}-${l}`);
      }
    }
    // 3. 每一分的發球隊 = 上一分的得分方（每局第一分除外）
    for (let i = 1; i < ds.length; i++) { const prevW = ds[i - 1].scoreAfter.us > ds[i - 1].scoreBefore.us ? 'Us' : 'Opp'; if (ds[i].serveTeam !== prevW) bad.push(`3:${no}:${i}`); }
    // 4. 同一發球輪發球者不變；同隊相鄰發球輪發球者不同；兩人發球輪數相差 ≤ 1
    const turns = [];
    for (const d of ds) { const t = turns[turns.length - 1]; if (!t || t.no !== d.serviceTurn) turns.push({ no: d.serviceTurn, team: d.serveTeam, server: d.server, servers: new Set([d.server]) }); else t.servers.add(d.server); }
    for (const t of turns) if (t.servers.size !== 1) bad.push(`4a:${no}`);
    for (const team of ['Us', 'Opp']) {
      const tt = turns.filter(t => t.team === team);
      for (let i = 1; i < tt.length; i++) if (tt[i].server === tt[i - 1].server) bad.push(`4b:${no}:${team}`);
      const cnt = {}; for (const t of tt) cnt[t.server] = (cnt[t.server] ?? 0) + 1;
      const v = Object.values(cnt); if (v.length && Math.max(...v) - (v.length === 2 ? Math.min(...v) : 0) > 1) bad.push(`4c:${no}:${team}`);
    }
    // 5. sideout 次數 = 發球輪切換次數（最後一分若是 sideout，開出的新發球輪還沒發，不算）
    if (ds.slice(0, -1).filter(d => d.isSideout).length !== turns.length - 1) bad.push(`5:${no}`);
    // 6. 換邊恰好在總分是倍數且局未結束；次數 = floor((終局總分 − 1) / every)
    const every = final ? sc.finalSwitchEvery : sc.switchEvery;
    for (const d of ds) { const n = d.scoreAfter.us + d.scoreAfter.opp; if (d.switchAfter !== (n % every === 0 && !d.setOver)) bad.push(`6:${no}:${n}`); }
    if (last.setOver) { const n = last.scoreAfter.us + last.scoreAfter.opp; if (ds.filter(d => d.switchAfter).length !== Math.floor((n - 1) / every)) bad.push(`6b:${no}`); }
    // 技術暫停最多一次、只在非決勝局
    const tto = ds.filter(d => d.ttoAfter);
    if (tto.length > 1 || (final && tto.length)) bad.push(`tto:${no}`);
    if (!final && sc.ttoAt != null && last.setOver) { const n = last.scoreAfter.us + last.scoreAfter.opp; if (n > sc.ttoAt && tto.length !== 1) bad.push(`tto2:${no}`); }
  }
  // 2. 贏的局數到 ceil(bestOf/2) 的那一分才 matchOver
  counted.forEach((d, i) => { const won = Math.max(d.setsAfter.us, d.setsAfter.opp); if (d.matchOver !== (won >= need)) bad.push(`2:${i}`); });
  // 7. usSide 在每次換邊與每局結束後對調，其他時候不變
  for (let i = 1; i < tl.length; i++) {
    const p = tl[i - 1], d = tl[i];
    const flips = (p.counted && (p.switchAfter || p.setOver));
    if (flips ? d.usSide === p.usSide : d.usSide !== p.usSide) bad.push(`7:${i}`);
  }
  return bad;
}

function randomMatch(seed) {
  const r = rng(seed * 7919 + 13);
  const bestOf = r() < 0.7 ? 3 : r() < 0.5 ? 1 : 5;
  const cap = r() < 0.3 ? 23 + Math.floor(r() * 5) : null;
  const scoring = { bestOf, cap };
  if (r() < 0.3) Object.assign(scoring, { setPoints: 15, switchEvery: 5 });
  return simulateMatch({ seed, scoring, pSideout: { Us: 0.3 + r() * 0.6, Opp: 0.3 + r() * 0.6 }, details: r() < 0.5, replayRate: 0.03, setStartServe: (no, rr) => (rr() < 0.5 ? 'Us' : 'Opp') });
}

test('隨機 300 場：每場都滿足 8.1 的性質 1–7', () => {
  let rallies = 0;
  for (let s = 1; s <= 300; s++) {
    const m = randomMatch(s);
    rallies += m.rallies.length;
    const bad = properties(m);
    assert.deepEqual(bad, [], `種子 ${s}：${bad.slice(0, 5).join(', ')}`);
    const tl = scoreTimeline(m);
    assert.equal(tl[tl.length - 1].matchOver, true, `種子 ${s} 應該打完`);
  }
  assert.ok(rallies > 300 * 30);
});

test('隨機：插入重打不改任何計分回合；前綴的 timeline 等於整場的前綴；override 之後性質 3–4 仍成立', () => {
  const pick = (d) => JSON.stringify({ ...d, id: undefined });
  for (let s = 1; s <= 60; s++) {
    const m = randomMatch(1000 + s);
    const tl = scoreTimeline(m);
    const r = rng(s);
    const at = Math.floor(r() * m.rallies.length);
    const withReplay = insertRally(m, at, { set: m.rallies[at].set, kind: 'replay' });
    const tl2 = scoreTimeline(withReplay).filter((d, i) => withReplay.rallies[i].kind !== 'replay' || m.rallies.some(x => x.id === withReplay.rallies[i].id));
    const a = tl.filter(d => d.counted).map(d => [d.scoreBefore, d.scoreAfter, d.serveTeam, d.server, d.switchAfter]);
    const b = scoreTimeline(withReplay).filter(d => d.counted).map(d => [d.scoreBefore, d.scoreAfter, d.serveTeam, d.server, d.switchAfter]);
    assert.deepEqual(b, a, `種子 ${s}：重打改變了結果`);
    assert.ok(tl2.length >= tl.length);
    const k = Math.floor(r() * m.rallies.length);
    const pre = scoreTimeline({ ...m, rallies: m.rallies.slice(0, k) });
    assert.deepEqual(pre.map(pick), tl.slice(0, k).map(pick), `種子 ${s}：前綴不同`);
    // override：在某一分把發球者改成同隊的另一人
    const j = Math.floor(r() * m.rallies.length);
    const d = tl[j];
    if (d.counted && d.server) {
      const mate = rules.teamOfPlayer(m, d.server) === 'Us' ? (d.server === 'A' ? 'B' : 'A') : (d.server === '1' ? '2' : '1');
      const mo = updateRally(m, m.rallies[j].id, { override: { serveTeam: d.serveTeam, server: mate } });
      const bad = properties(mo).filter(x => /^[34][ab]?:/.test(x) && !x.startsWith('4c'));
      // override 讓「同一發球輪」在那一分換人（使用者自己改的），只檢查其他發球輪
      const tlo = scoreTimeline(mo);
      assert.equal(tlo[j].server, mate);
      assert.ok(bad.every(x => x.startsWith('4a') || x.startsWith('4b')), `種子 ${s}：${bad.join(',')}`);
    }
  }
});

test('timelineIssues：沒記完的回合、比賽結束後的回合、接發者與進攻者矛盾', () => {
  let m = play(base(), 'UU');
  m = addRally(m, { set: 1, winner: null }, 0);
  m = addRally(m, { set: 1, winner: 'Us', receiver: 'A', endType: '發球失誤' }, 0);
  const msgs = rules.timelineIssues(m).map(x => x.msg).join('|');
  assert.match(msgs, /還沒記得分方/);
  assert.match(msgs, /接發球的人不是接發球隊/);
  assert.match(msgs, /「發球失誤」但得分的是發球隊/);
  let m2 = play(base(), 'U'.repeat(42));
  m2 = addRally(m2, { set: 3, winner: 'Us' }, 0);
  assert.match(rules.timelineIssues(m2).map(x => x.msg).join('|'), /比賽已經結束/);
  let m3 = addRally(base(), { set: 1, winner: 'Us', endType: '攻擊得分', attacker: '1' }, 0);
  assert.match(rules.timelineIssues(m3).map(x => x.msg).join('|'), /進攻者是失分的一方/);
});

// ---------------- 故意改壞：每一處都要讓上面的檢查失敗 ----------------
const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../js/sports/beach-volleyball/rules.js'), 'utf8');
const MUTANTS = [
  ['換邊用單方分數', 'if (every && total % every === 0)', 'if (every && points.us % every === 0)'],
  ['決勝局仍每 7 分換邊', "const every = isFinalSet(sc, setNo) ? sc.finalSwitchEvery : sc.switchEvery;\n        if (every && total", "const every = sc.switchEvery;\n        if (every && total"],
  ['發球輪內換人', '      if (isSideout) {', '      if (!isSideout) { st.server = st.order[serveTeam][(st.order[serveTeam].indexOf(st.server) + 1) % 2]; }\n      if (isSideout) {'],
  ['得分後不換發球隊', 'st.serveTeam = w; st.turnNo++;', 'st.turnNo++;'],
  ['局分用 25', '(isFinalSet(sc, setNo) ? sc.finalSetPoints : sc.setPoints)', '(isFinalSet(sc, setNo) ? sc.finalSetPoints : 25)'],
  ['領先 1 分就結束', 'a - b >= 2', 'a - b >= 1'],
  ['技術暫停重複觸發', '!ttoDone && total === sc.ttoAt', 'total >= sc.ttoAt'],
  ['isSideout 判反', 'isSideout = w !== serveTeam;', 'isSideout = w === serveTeam;'],
  ['下一局由同一隊先發', 'prevSetFirst ? other(prevSetFirst)', 'prevSetFirst ? prevSetFirst'],
  ['再幾分換邊算錯', 'toSwitch: every - (total % every), matchOver: last.matchOver', 'toSwitch: every - (total % every) + 1, matchOver: last.matchOver'],
  ['精華剪輯換局時不換邊', 'if (want > setNo) { usSide = flipSide(usSide); setNo = want;', 'if (want > setNo) { setNo = want;'],
  ['有得分方的重打也計分', "const scoring = r.kind !== 'replay' && (r.winner === 'Us' || r.winner === 'Opp');", "const scoring = (r.winner === 'Us' || r.winner === 'Opp');"],
  ['比賽結束後的分照樣計入', 'const ignored = scoring && matchOver;', 'const ignored = false;'],
  ['局數照存的欄位，不照比分', '} else if (st.over && !matchOver) { setNo++; beginSet(setNo, false); }', '} else if ((r.set ?? setNo) > setNo) { setNo = r.set; beginSet(setNo, false); }'],
];
/** 其他會被改壞的地方（toSwitch、精華剪輯換局、重打、比賽結束後、改了前面的回合）：任何一項不對就回 true */
function extraChecks(R) {
  // 再幾分換邊
  let m = base();
  if (R.currentState(m).toSwitch !== 7) return true;
  m = play(m, 'UUU', R);
  if (R.currentState(m).toSwitch !== 4) return true;
  // 精華剪輯：比分未知，局數照存的欄位；換局時我方換邊
  let e = base({ edited: true });
  e = addRally(e, { set: 1, winner: 'Us' }, 0); e = addRally(e, { set: 2, winner: 'Us' }, 0);
  const et = R.scoreTimeline(e);
  if (et[0].usSide !== 'left' || et[1].usSide !== 'right' || et[1].set !== 2) return true;
  // 有得分方的重打不計分
  let rp = addRally(base(), { set: 1, kind: 'replay', winner: 'Us' }, 0);
  if (R.scoreTimeline(rp)[0].counted || R.currentState(rp).points.us !== 0) return true;
  // 比賽結束後還記的分：不計
  let over = play(base({ scoring: { bestOf: 1, finalSetPoints: 3 } }), 'UUU', R);
  over = addRally(over, { set: 2, winner: 'Opp' }, 0);
  const ot = R.scoreTimeline(over);
  if (ot[3].counted || !ot[3].ignored || ot[3].scoreAfter.opp !== 0) return true;
  // 改了第 1 局的局點那一分（21-19 改成對方得分 → 20-20）：之後我方連 2 分 22-20 結束第 1 局，剩下 3 分算第 2 局
  let fl = play(base(), 'UO'.repeat(19) + 'UU' + 'UUUUU', R);
  fl = updateRally(fl, fl.rallies[39].id, { winner: 'Opp' });
  const ft = R.scoreTimeline(fl);
  const lastF = ft[ft.length - 1];
  if (!ft[41].setOver || ft[41].scoreAfter.us !== 22 || ft[41].scoreAfter.opp !== 20 || lastF.set !== 2 || lastF.scoreAfter.us !== 3 || lastF.setsAfter.us !== 1) return true;
  return false;
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-mut-'));
async function loadMutant(from, to) {
  assert.ok(SRC.includes(from), `改壞的位置找不到：${from}`);
  const f = path.join(tmp, `rules_${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(f, SRC.replace(from, to));
  return import(pathToFileURL(f).href);
}
async function caught(R) {
  // 手算序列（與上面相同的期待值）＋隨機性質
  try {
    const tl = R.scoreTimeline(play(base(), 'UO'.repeat(19) + 'UU', R));
    const last = tl[tl.length - 1];
    if (!last.setOver || last.scoreAfter.us !== 21) return true;
    if (JSON.stringify(tl.filter(d => d.switchAfter).map(d => d.scoreAfter.us + d.scoreAfter.opp)) !== '[7,14,21,28,35]') return true;
    if (tl.filter(d => d.ttoAfter).length !== 1) return true;
    if (tl[3].server !== 'B' || tl[2].serveTeam !== 'Opp') return true;
    const m3 = play(play(play(base(), 'U'.repeat(21), R), 'O'.repeat(21), R), 'UOUOUOUOUOUOUOUOUOUOUOUOUOUU', R);
    const t3 = R.scoreTimeline(m3);
    if (t3.find(d => d.set === 2)?.serveTeam !== 'Opp') return true;
    if (JSON.stringify(t3.filter(d => d.set === 3 && d.switchAfter).map(d => d.scoreAfter.us + d.scoreAfter.opp)) !== '[5,10,15,20,25]') return true;
    for (let s = 1; s <= 40; s++) if (properties(randomMatch(s), R).length) return true;
    if (extraChecks(R)) return true;
  } catch { return true; }
  return false;
}
for (const [name, from, to] of MUTANTS) {
  test(`故意改壞：${name} → 有檢查失敗`, async () => {
    const R = await loadMutant(from, to);
    assert.equal(await caught(R), true, `${name} 沒有被抓到`);
  });
}
test('原本的程式通過同一組檢查（改壞的檢查本身是對的）', async () => {
  const R = await loadMutant('export const TEAMS', 'export const TEAMS');
  assert.equal(await caught(R), false);
});
