// 桌球規則引擎的檢查（規格 10.1）：手算序列與隨機比賽的性質。給 table-tennis-rules.test.mjs 用，
// 也給 table-tennis-mutation.test.mjs 用（對「故意改壞」的程式跑同一組檢查，每一處都要有檢查失敗）。
// 檢查函式都收一包模組 { rules, derive, model, vocab, rng }，失敗時丟出 Error（訊息寫是哪一項）。

export class CheckError extends Error {}
const fail = (msg) => { throw new CheckError(msg); };
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${msg}：期望 ${JSON.stringify(b)}，得到 ${JSON.stringify(a)}`); };
const ok = (c, msg) => { if (!c) fail(msg); };
const code = (p) => (p ? `${p.team}_${p.player}` : null);

/** 用得分方序列（'U'／'O'）建一場比賽（不經過 addRally，直接組 JSON 再 sync）。 */
export function matchFrom(M, opts, winners, extra = {}) {
  const m = M.model.createMatch(opts);
  m.rallies = winners.split('').map(c => M.model.newRally({ winner: c === 'U' ? 'Us' : c === 'O' ? 'Opp' : null, kind: c === 'L' ? 'let' : 'point', ...extra }));
  if (opts.games) m.games = opts.games;
  return M.model.syncMatch(m);
}
const servers = (tl) => tl.map(e => code(e.server));
const pairs = (tl) => tl.map(e => `${e.server?.player}${e.receiver?.player}`);

// ---------- 手算序列 ----------
export function handSequences(M) {
  const { rules } = M;
  // 1. 單打一局 11-9：9 平以前交替得分，之後我方連得 2 分
  {
    const m = matchFrom(M, { discipline: 'MS' }, 'UOUOUOUOUOUOUOUOUOUU');
    const tl = rules.scoreTimeline(m);
    eq(tl.map(e => (e.serveTeam === 'Us' ? 'U' : 'O')).join(''), 'UUOOUUOOUUOOUUOOUUOO', '單打 11-9 每一球的發球方');
    eq(tl.map(e => e.serveNo).join(''), '12121212121212121212', '單打 11-9 每一球的 serveNo');
    const last = tl[tl.length - 1];
    eq([last.scoreAfter.us, last.scoreAfter.opp, last.gameOver], [11, 9, true], '單打 11-9 終局');
    ok(tl.slice(0, -1).every(e => !e.gameOver), '單打 11-9 之前不該結束');
  }
  // 2. 單打 10 平後打到 14-12（每球換發）
  {
    const m = matchFrom(M, { discipline: 'MS' }, 'UOUOUOUOUOUOUOUOUOUO' + 'UOUOUU');
    const tl = rules.scoreTimeline(m);
    eq(tl.slice(20).map(e => (e.serveTeam === 'Us' ? 'U' : 'O')).join(''), 'UOUOUO', '10 平後每球換發');
    eq(tl.slice(20).map(e => e.serveNo).join(''), '111111', '10 平後 serveNo 都是 1');
    eq(tl.slice(20).map(e => e.isDeuce), [true, true, true, true, true, true], '10 平後都是平分');
    const last = tl[tl.length - 1];
    eq([last.scoreAfter.us, last.scoreAfter.opp, last.gameOver], [14, 12, true], '14-12 終局');
    eq(tl[25].gamePointFor, 'Us', '13-12 我方局點');
    eq(tl[24].gamePointFor, null, '12-12 沒有局點');
  }
  // 3. 雙打第 1 局前 16 球：A→1→B→2 每人連發 2 球
  {
    const m = matchFrom(M, { discipline: 'MD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }, 'UOUOUOUOUOUOUOUO');
    const tl = rules.scoreTimeline(m);
    eq(pairs(tl).join(' '), 'A1 A1 1B 1B B2 B2 2A 2A A1 A1 1B 1B B2 B2 2A 2A', '雙打第 1 局前 16 球的發球者與接發者');
  }
  // 4. 雙打第 2 局兩種先發選擇的接發者（上一局順序 A→1→B→2）
  for (const [first, want] of [['1', 'A'], ['2', 'B']]) {
    const m = matchFrom(M, {
      discipline: 'MD', firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' },
      games: [{ no: 1, firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' } }, { no: 2, firstServer: { team: 'Opp', player: first }, firstReceiver: null }],
    }, 'UUUUUUUUUUU' + 'UOUO');
    const tl = rules.scoreTimeline(m);
    eq(tl[11].game, 2, '第 12 球是第 2 局');
    eq(`${tl[11].server.team}_${tl[11].server.player}→${tl[11].receiver.player}`, `Opp_${first}→${want}`, `第 2 局 ${first} 先發時的接發者`);
    const pp = pairs(tl.slice(11)).join(' ');
    eq(pp, first === '1' ? '1A 1A A2 A2' : '2B 2B B1 B1', `第 2 局 ${first} 先發的前 4 球`);
  }
  // 5. 雙打決勝局（五戰三勝的第 5 局）到 5 分換接發：一輪中間與剛好換發兩種時機，之後 8 球逐球核對
  const deciding = (winners) => {
    const m = matchFrom(M, {
      discipline: 'XD', startScore: { game: 5, games: { us: 2, opp: 2 }, points: { us: 0, opp: 0 } },
      firstServer: { team: 'Us', player: 'A' }, firstReceiver: { team: 'Opp', player: '1' },
    }, winners);
    return rules.scoreTimeline(m);
  };
  {
    // 我方連得 5 分：5-0（n＝5，一輪中間）時換接發
    const tl = deciding('UUUUU' + 'OOOOOOOO');
    eq(pairs(tl.slice(0, 5)).join(' '), 'A1 A1 1B 1B B2', '決勝局（一輪中間）換邊前');
    eq(tl.map(e => e.endsSwitchedAfter).indexOf(true), 4, '決勝局（一輪中間）在 5-0 那一球換邊');
    eq(tl.filter(e => e.endsSwitchedAfter).length, 1, '決勝局只換一次');
    eq(pairs(tl.slice(5, 13)).join(' '), 'B1 1A 1A A2 A2 2B 2B B1', '決勝局（一輪中間）換邊後 8 球');
  }
  {
    // 0-1 後我方連得 5 分：5-1（n＝6，剛好換發）時先換發、再換接發
    const tl = deciding('OUUUUU' + 'OOOOOOOO');
    eq(pairs(tl.slice(0, 6)).join(' '), 'A1 A1 1B 1B B2 B2', '決勝局（剛好換發）換邊前');
    eq(tl.map(e => e.endsSwitchedAfter).indexOf(true), 5, '決勝局（剛好換發）在 5-1 那一球換邊');
    eq(pairs(tl.slice(6, 14)).join(' '), '2B 2B B1 B1 1A 1A A2 A2', '決勝局（剛好換發）換邊後 8 球');
  }
  // 6. let 不改比分與發球；penalty 照總分推發球
  {
    const m = matchFrom(M, { discipline: 'MS' }, 'ULUU');
    const tl = rules.scoreTimeline(m);
    eq(tl.map(e => e.serveNo).join(''), '1221', 'let 不算一球（同一人重發同一球）');
    eq(tl[1].counts, false, 'let 不計分');
    eq(tl[3].serveTeam, 'Opp', 'let 之後第 3 分換對方發');
  }
  // 7. 五戰三勝：第三局結束的那一球 matchOver 才為真
  {
    const m = matchFrom(M, { discipline: 'MS', scoring: { bestOf: 5 } }, 'U'.repeat(33) + 'UU');
    const tl = rules.scoreTimeline(m);
    eq(tl.map(e => e.matchOver).indexOf(true), 32, '第 33 球結束比賽');
    eq(tl[33].afterMatch, true, '比賽結束之後的回合');
    eq([tl[11].game, tl[11].serveTeam, tl[22].serveTeam], [2, 'Opp', 'Us'], '每局先發方交替');
  }
}

// ---------- 第 1 輪審查補的序列（override、中途開始的奇數輪、輪換發球法跨局、賽末點、關鍵分邊界） ----------
export function reviewSequences(M) {
  const { rules, model } = M;
  // 8. 第 1 球手動改成對方發（設定寫我方先發是錯的）：第 1 局照對方先發推，第 2 局由我方先發
  {
    const m = model.createMatch({ discipline: 'MS' });
    m.rallies = Array.from({ length: 13 }, () => model.newRally({ winner: 'Us' }));
    m.rallies[0].override = { server: { team: 'Opp', player: '1' }, receiver: null };
    const tl = rules.scoreTimeline(model.syncMatch(m));
    eq(tl.map(e => e.serveTeam[0]).join(''), 'OOUUOOUUOOU' + 'UU', '第 1 球 override 對方發：第 1 局與第 2 局的發球方');
    eq([tl[11].game, tl[11].scoreBefore.us + tl[11].scoreBefore.opp], [2, 0], '第 12 球是第 2 局第 1 球');
  }
  // 9. 影片從第 3 局 9-10 開始、第一球對方發（總分 19＝第 9 輪＝奇數輪 → 這一局的先發是我方）；對方得分結束這一局 → 第 4 局對方先發
  {
    const m = matchFrom(M, { discipline: 'MS', startScore: { game: 3, games: { us: 1, opp: 1 }, points: { us: 9, opp: 10 } }, firstServer: { team: 'Opp', player: '1' } }, 'OO');
    const tl = rules.scoreTimeline(m);
    eq([tl[0].serveNo, tl[0].serveTeam, tl[0].gameOver, tl[1].game, tl[1].serveTeam], [2, 'Opp', true, 4, 'Opp'], '中途開始在奇數輪：下一局的先發方');
  }
  // 10. 輪換發球法一旦開始，整場都是：第 1 局第 1 球起，第 2 局也是每球換發、serveNo 都是 1
  {
    const m = matchFrom(M, { discipline: 'MS', scoring: { expedite: true, bestOf: 3 } }, 'U'.repeat(11) + 'UOUO');
    m.rallies[0].expediteStart = true;
    m.rallies[0].override = { server: { team: 'Us', player: 'A' }, receiver: null };
    const tl = rules.scoreTimeline(m);
    eq(tl.map(e => e.serveTeam[0]).join(''), 'UOUOUOUOUOU' + 'OUOU', '輪換發球法跨局：每球換發');
    eq(tl.slice(11).map(e => `${e.serveNo}${e.expedite ? 'x' : ''}`).join(' '), '1x 1x 1x 1x', '第 2 局仍是輪換發球法');
  }
  // 11. 賽末點：一局制 10-0 是局點也是賽末點；三局兩勝的第 1 局 10-0 只是局點
  {
    const one = rules.scoreTimeline(matchFrom(M, { discipline: 'MS', scoring: { bestOf: 1 } }, 'U'.repeat(11)));
    eq([one[10].gamePointFor, one[10].matchPointFor, one[9].gamePointFor], ['Us', 'Us', null], '一局制的賽末點');
    const three = rules.scoreTimeline(matchFrom(M, { discipline: 'MS', scoring: { bestOf: 3 } }, 'U'.repeat(11) + 'O'.repeat(11) + 'U'.repeat(11)));
    eq([three[10].matchPointFor, three[21].gamePointFor, three[21].matchPointFor, three[32].matchPointFor], [null, 'Opp', null, 'Us'], '三局兩勝的賽末點');
  }
  // 12. 關鍵分門檻是「≥」：9 分（11 分制預設）那一球起算
  {
    const tl = rules.scoreTimeline(matchFrom(M, { discipline: 'MS' }, 'U'.repeat(10)));
    eq(tl.map(e => e.isKeyPoint ? 'K' : '-').join(''), '---------K', '關鍵分從 9 分起');
  }
}

// ---------- 雙打的回合內擊球順序、三段法 ----------
export function deriveChecks(M) {
  const { rules, derive, model } = M;
  const m0 = model.createMatch({ discipline: 'WD', firstServer: { team: 'Us', player: 'B' }, firstReceiver: { team: 'Opp', player: '2' } });
  m0.rallies = [model.newRally({ shots: Array.from({ length: 6 }, () => ({})) })];
  const m = model.syncMatch(m0);
  const tl = rules.scoreTimeline(m);
  eq(m.rallies[0].shots.map(s => `${s.team}_${s.player}`).join(' '), 'Us_B Opp_2 Us_A Opp_1 Us_B Opp_2', '雙打 6 拍的擊球者四人循環');
  // 三段法四種結束方式
  const mk = (n, last) => {
    const mm = model.createMatch({ discipline: 'MS' });
    mm.rallies = [model.newRally({ shots: Array.from({ length: n }, (_, k) => ({ endZone: k === n - 1 ? last : 5 })) })];
    const s = model.syncMatch(mm);
    const t = rules.scoreTimeline(s);
    const ds = derive.deriveShots(s, s.rallies[0], t[0]);
    const w = derive.suggestOutcome(ds).winner;
    return derive.rallyPhases(s.rallies[0], ds, w);
  };
  eq(mk(3, 5), { Us: '發搶段', Opp: '接搶段', how: 'in' }, '第 3 拍界內得分：得分方發搶、失分方接搶（第 4 拍）');
  eq(mk(4, 'NET'), { Us: '發搶段', Opp: '接搶段', how: 'error' }, '第 4 拍失誤：得分方第 3 拍、失分方第 4 拍');
  eq(mk(1, 'OUT'), { Opp: '接搶段', Us: '發搶段', how: 'serveError' }, '發球失誤');
  eq(mk(6, 7), { Opp: '相持段', Us: '相持段', how: 'in' }, '第 6 拍界內得分');
  eq(mk(2, 3), { Opp: '接搶段', Us: '發搶段', how: 'in' }, '接發球直接得分：失分方是第 3 拍的段');
  // 「對方碰到但失誤」與「對方沒碰到」的歸屬一致
  eq({ ...mk(4, 'OUT'), how: 'in' }, mk(3, 5), '兩種記法歸屬一致');
  void tl;
}

// ---------- 隨機比賽 ----------
const DISCS = ['MS', 'WS', 'MD', 'WD', 'XD'];
/** 一場隨機比賽（得分方偏向一方、隨機賽別、局數、11／21 分制）。回傳 { match, opts }。 */
export function randomMatch(M, seed) {
  const rand = M.rng(seed);
  const r = () => rand();
  const discipline = DISCS[Math.floor(r() * DISCS.length)];
  const dbl = M.vocab.isDoubles(discipline);
  const points = r() < 0.25 ? 21 : 11;
  const bestOf = [1, 3, 5, 7][Math.floor(r() * 4)];
  const bias = 0.3 + r() * 0.4;
  const sTeam = r() < 0.5 ? 'Us' : 'Opp';
  const ps = (t) => M.vocab.playersOf(t, discipline);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const fs = { team: sTeam, player: pick(ps(sTeam)) };
  const fr = dbl ? { team: sTeam === 'Us' ? 'Opp' : 'Us', player: pick(ps(sTeam === 'Us' ? 'Opp' : 'Us')) } : null;
  const games = [{ no: 1, firstServer: fs, firstReceiver: fr }];
  // 第 2 局以後的先發球員（隊伍照規則交替），有時不給（用預設）
  let team = sTeam;
  for (let g = 2; g <= bestOf; g++) { team = team === 'Us' ? 'Opp' : 'Us'; if (r() < 0.7) games.push({ no: g, firstServer: { team, player: pick(ps(team)) }, firstReceiver: null }); }
  const m = M.model.createMatch({ discipline, points, scoring: { bestOf }, firstServer: fs, firstReceiver: fr });
  m.games = games;
  const rallies = [];
  for (let k = 0; k < 4000; k++) rallies.push(M.model.newRally({ winner: r() < bias ? 'Us' : 'Opp', shots: Array.from({ length: 1 + Math.floor(r() * 7) }, () => ({})) }));
  m.rallies = rallies;
  // 截到比賽結束那一球
  const tl = M.rules.scoreTimeline(m);
  const end = tl.findIndex(e => e.matchOver);
  m.rallies = rallies.slice(0, end + 1);
  return { match: M.model.syncMatch(m), discipline, dbl, points, bestOf, rand };
}

/** 依「得分的回合」把時間線切成每一局、每一輪。 */
function turnsOf(M, tl, sc) {
  const out = [];   // [{ game, turn, entries }]
  for (const e of tl) {
    if (!e.counts) continue;
    const n = e.scoreBefore.us + e.scoreBefore.opp;
    const t = e.expedite ? `x${n}` : M.rules.turnIndex(n, sc);
    const last = out[out.length - 1];
    if (last && last.game === e.game && last.turn === t) last.entries.push(e);
    else out.push({ game: e.game, turn: t, entries: [e] });
  }
  return out;
}

/** 對一場比賽檢查性質 1–8、11（不含 let 與 override）。fromIndex：只檢查這一回合之後（override 用）。 */
export function checkProps(M, match, { fromIndex = 0, label = '' } = {}) {
  const { rules, vocab, derive } = M;
  const tl = rules.scoreTimeline(match);
  const sc = rules.scoringOf(match);
  const disc = match.meta.discipline;
  const dbl = vocab.isDoubles(disc);
  const toWin = vocab.gamesToWin(sc.bestOf);
  const P = sc.points, D = 2 * (P - 1);
  const L = (s) => `${label}${s}`;
  // 1. 每一局的終局比分合法；局結束後沒有多的回合留在這一局
  const finals = tl.filter(e => e.gameOver);
  for (const e of finals) {
    const a = Math.max(e.scoreAfter.us, e.scoreAfter.opp), b = Math.min(e.scoreAfter.us, e.scoreAfter.opp);
    ok(a >= P && a - b >= 2, L(`性質 1：終局比分 ${a}-${b} 不合法`));
    ok(!(a > P) || a - b === 2, L(`性質 1：延長賽的終局 ${a}-${b} 要恰好領先 2`));
    ok(!tl.some(x => x.index > e.index && x.game === e.game && !x.afterMatch), L(`性質 1：第 ${e.game} 局結束後還有回合`));
  }
  for (const e of tl) if (e.counts && !e.gameOver) ok(!(Math.max(e.scoreAfter.us, e.scoreAfter.opp) >= P && Math.abs(e.scoreAfter.us - e.scoreAfter.opp) >= 2), L('性質 1：該結束的局沒有結束'));
  // 2. 贏的局數到 ceil(bestOf/2) 那一球 matchOver 才第一次為真
  const mo = tl.findIndex(e => e.matchOver);
  const winIdx = tl.findIndex(e => e.gameOver && Math.max(e.gamesAfter.us, e.gamesAfter.opp) >= toWin);
  ok(mo >= 0 && mo === winIdx, L(`性質 2：matchOver 第一次為真在 ${mo}，應在 ${winIdx}`));
  ok(mo === tl.length - 1 || tl.slice(mo + 1).every(e => e.afterMatch), L('性質 2：比賽結束後的回合沒有標示'));
  const gw = tl[mo]?.gamesAfter;
  ok(gw && Math.max(gw.us, gw.opp) === toWin && Math.min(gw.us, gw.opp) < toWin, L('性質 2：局數不對'));
  // 3–5：每一輪
  const turns = turnsOf(M, tl, sc).filter(t => t.entries[t.entries.length - 1].index >= fromIndex);
  const byGame = new Map();
  for (const t of turns) { if (!byGame.has(t.game)) byGame.set(t.game, []); byGame.get(t.game).push(t); }
  for (const [g, ts] of byGame) {
    ts.forEach((t, k) => {
      const lastTurn = k === ts.length - 1;
      const n0 = t.entries[0].scoreBefore.us + t.entries[0].scoreBefore.opp;
      const want = t.entries[0].expedite || n0 >= D ? 1 : sc.serveEvery;
      if (t.entries[0].index >= fromIndex) {
        if (!lastTurn) ok(t.entries.length === want, L(`性質 3：第 ${g} 局第 ${t.turn} 輪發了 ${t.entries.length} 球，應該 ${want} 球`));
        else ok(t.entries.length <= want, L(`性質 3：第 ${g} 局最後一輪發太多球`));
        // 一輪裡同一人發
        ok(t.entries.every(e => code(e.server) === code(t.entries[0].server)), L(`性質 3：第 ${g} 局第 ${t.turn} 輪換了發球者`));
        ok(t.entries.map(e => e.serveNo).join(',') === t.entries.map((_, i) => (want === 1 ? 1 : i + 1)).join(','), L(`性質 3：serveNo 不對`));
      }
      if (k > 0 && ts[k - 1].entries[0].index >= fromIndex) {
        const prev = ts[k - 1];
        // 4. 發球隊伍每一輪交替
        ok(prev.entries[0].serveTeam !== t.entries[0].serveTeam, L(`性質 4：第 ${g} 局第 ${t.turn} 輪發球隊伍沒有交替`));
        // 5. 雙打（沒有決勝局換邊時）：上一輪的接發者是這一輪的發球者
        if (dbl && !prev.entries.some(e => e.endsSwitchedAfter)) ok(code(prev.entries[0].receiver) === code(t.entries[0].server), L(`性質 5：第 ${g} 局上一輪的接發者不是這一輪的發球者`));
      }
      for (const e of t.entries) ok(e.receiver && e.server && e.receiver.team !== e.server.team, L('性質 5：接發者和發球者同隊'));
    });
    // 5. 雙打每位球員每四輪發一次（在沒有換邊的連續輪裡）
    if (dbl) {
      for (let k = 0; k + 4 < ts.length; k++) {
        const seg = ts.slice(k, k + 5);
        if (seg[0].entries[0].index < fromIndex || seg.slice(0, 4).some(t => t.entries.some(e => e.endsSwitchedAfter))) continue;
        ok(new Set(seg.slice(0, 4).map(t => code(t.entries[0].server))).size === 4, L(`性質 5：第 ${g} 局連續四輪不是四個人各發一次`));
        ok(code(seg[4].entries[0].server) === code(seg[0].entries[0].server), L(`性質 5：第 ${g} 局第五輪不是回到第一位`));
      }
    }
  }
  // 4. 相鄰兩局的先發隊伍不同
  const firstOf = new Map();
  for (const e of tl) if (e.counts && !firstOf.has(e.game) && e.scoreBefore.us + e.scoreBefore.opp === 0) firstOf.set(e.game, e);
  const gnos = [...firstOf.keys()].sort((a, b) => a - b);
  for (let k = 1; k < gnos.length; k++) if (firstOf.get(gnos[k]).index >= fromIndex) ok(firstOf.get(gnos[k]).serveTeam !== firstOf.get(gnos[k - 1]).serveTeam, L(`性質 4：第 ${gnos[k]} 局的先發隊伍和上一局相同`));
  // 6. 雙打：第 g+1 局的先接發者＝第 g 局裡發球給該局先發者的人（取第 g 局最後一次 X 接發時的發球者）
  if (dbl) for (let k = 1; k < gnos.length; k++) {
    const first = firstOf.get(gnos[k]);
    if (first.index < fromIndex || first.overridden) continue;
    const X = code(first.server);
    const prevGame = tl.filter(e => e.game === gnos[k - 1] && e.counts && code(e.receiver) === X);
    if (!prevGame.length) continue;
    // override 會改順序環：只在 X 最後一次接發是在該局最後一個 override 之後時檢查
    const ovs = tl.filter(e => e.game === gnos[k - 1] && e.overridden);
    if (ovs.length && ovs[ovs.length - 1].index > prevGame[prevGame.length - 1].index) continue;
    ok(code(prevGame[prevGame.length - 1].server) === code(first.receiver), L(`性質 6：第 ${gnos[k]} 局的先接發者不對`));
  }
  // 7. 決勝局：換邊恰好一次；那一球之後發球者照換發、接發者換成搭檔
  const sw = tl.filter(e => e.endsSwitchedAfter);
  const decidingPlayed = tl.some(e => e.deciding && e.counts);
  const decidingReached = tl.some(e => e.deciding && e.counts && Math.max(e.scoreAfter.us, e.scoreAfter.opp) >= sc.decidingSwitchAt);
  ok(sw.length === (decidingPlayed && decidingReached ? 1 : 0), L(`性質 7：決勝局換邊 ${sw.length} 次`));
  if (sw.length === 1) {
    const e = sw[0];
    ok(e.deciding && Math.max(e.scoreAfter.us, e.scoreAfter.opp) === sc.decidingSwitchAt && Math.max(e.scoreBefore.us, e.scoreBefore.opp) === sc.decidingSwitchAt - 1, L('性質 7：換邊時機不對'));
    const nx = tl[e.index + 1];
    if (nx && nx.counts !== undefined && nx.server && !nx.overridden && !nx.afterMatch && !e.gameOver) {
      const n = e.scoreBefore.us + e.scoreBefore.opp;
      const rot = e.expedite || rules.turnIndex(n + 1, sc) !== rules.turnIndex(n, sc);
      const partner = (p) => ({ team: p.team, player: vocab.partnerOf(p.team, p.player, disc) });
      const wantS = rot ? e.receiver : e.server;
      const wantR = rot ? partner(e.server) : e.receiver;
      ok(code(nx.server) === code(wantS), L('性質 7：換邊後的發球者不對'));
      ok(code(nx.receiver) === code(partner(wantR)), L('性質 7：換邊後的接發者不是搭檔'));
    }
  }
  // 8. 回合內擊球者：單打交替；雙打任一連續四拍四個人各一次
  match.rallies.forEach((r, i) => {
    if (i < fromIndex || !tl[i].server) return;
    const hs = r.shots.map(s => `${s.team}_${s.player}`);
    if (!dbl) hs.forEach((h, k) => k && ok(h !== hs[k - 1], L(`性質 8：單打第 ${i + 1} 回合沒有交替`)));
    else for (let k = 0; k + 3 < hs.length; k++) ok(new Set(hs.slice(k, k + 4)).size === 4, L(`性質 8：雙打第 ${i + 1} 回合連續四拍不是四個人`));
    ok(hs[0] === code(tl[i].server), L(`性質 8：第 ${i + 1} 回合第 1 拍不是發球者`));
  });
  // 11. 前綴
  for (const k of [1, Math.floor(match.rallies.length / 3), Math.floor(match.rallies.length / 2), match.rallies.length - 1]) {
    if (k < 1) continue;
    const pre = rules.scoreTimeline({ ...match, rallies: match.rallies.slice(0, k) });
    ok(JSON.stringify(pre) === JSON.stringify(tl.slice(0, k)), L(`性質 11：前 ${k} 回合的時間線和整場的前綴不同`));
  }
  void derive;
  return tl;
}

/** 性質 9：插入 let 後，計分回合的比分與發球者不變。 */
export function checkLets(M, match, rand) {
  const tl = M.rules.scoreTimeline(match);
  const m2 = JSON.parse(JSON.stringify(match));
  const k = 1 + Math.floor(rand() * 6);
  const where = [];
  for (let i = 0; i < k; i++) { const at = Math.floor(rand() * (m2.rallies.length + 1)); m2.rallies.splice(at, 0, M.model.newRally({ kind: 'let' })); where.push(at); }
  const tl2 = M.rules.scoreTimeline(M.model.syncMatch(m2)).filter(e => e.kind !== 'let');
  const strip = (e) => [e.game, e.scoreBefore, e.scoreAfter, code(e.server), code(e.receiver), e.serveNo, e.matchOver];
  ok(JSON.stringify(tl2.map(strip)) === JSON.stringify(tl.map(strip)), `性質 9：插入 ${k} 個 let 後比分或發球改變了`);
}

/** 性質 10：隨機挑一個回合設 override，從它接續，第 3–5 項仍成立。 */
export function checkOverride(M, match, rand) {
  const disc = match.meta.discipline;
  const tl = M.rules.scoreTimeline(match);
  const cands = tl.filter(e => e.counts && !e.gameOver && !e.endsSwitchedAfter && !e.deciding);
  if (!cands.length) return;
  const e = cands[Math.floor(rand() * cands.length)];
  // 照規則換一個合理的發球者：同一輪的同一隊換成搭檔（雙打）或維持（單打）；接發者換成對方另一人
  const ps = (t) => M.vocab.playersOf(t, disc);
  const server = { team: e.server.team, player: ps(e.server.team)[Math.floor(rand() * ps(e.server.team).length)] };
  const rt = server.team === 'Us' ? 'Opp' : 'Us';
  const receiver = { team: rt, player: ps(rt)[Math.floor(rand() * ps(rt).length)] };
  const m2 = JSON.parse(JSON.stringify(match));
  // override 放在一輪的第一球，讓「每輪 serveEvery 球」在它之後仍成立
  const sc = M.rules.scoringOf(match);
  let idx = e.index;
  while (idx > 0) {
    const p = tl[idx - 1];
    if (!p.counts || p.game !== e.game || M.rules.turnIndex(p.scoreBefore.us + p.scoreBefore.opp, sc) !== M.rules.turnIndex(e.scoreBefore.us + e.scoreBefore.opp, sc)) break;
    idx--;
  }
  m2.rallies[idx].override = { server, receiver: M.vocab.isDoubles(disc) ? receiver : null };
  const m3 = M.model.syncMatch(m2);
  const t3 = M.rules.scoreTimeline(m3);
  ok(t3[idx].overridden && code(t3[idx].server) === code(server), '性質 10：override 沒有生效');
  checkProps(M, m3, { fromIndex: idx, label: '（override 後）' });
}

/** 跑 n 場隨機比賽的全部性質。 */
export function propertySuite(M, n = 300, seed0 = 1000) {
  const stats = { matches: 0, doubles: 0, deciding: 0, p21: 0, bestOf: {} };
  for (let s = 0; s < n; s++) {
    const { match, dbl, points, bestOf, rand } = randomMatch(M, seed0 + s);
    const tl = checkProps(M, match, { label: `種子 ${seed0 + s}：` });
    checkLets(M, match, rand);
    checkOverride(M, match, rand);
    stats.matches++; if (dbl) stats.doubles++; if (points === 21) stats.p21++;
    if (tl.some(e => e.endsSwitchedAfter)) stats.deciding++;
    stats.bestOf[bestOf] = (stats.bestOf[bestOf] || 0) + 1;
  }
  return stats;
}
