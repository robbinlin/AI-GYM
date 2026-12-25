// 匹克球的「運動外掛」：把規則核心、選項表、比分列的字、設定欄位、分析頁的區塊交給共用的標記介面（pickleball-tagui.js）。
import * as M from '../sports/pickleball/model.js';
import * as R from '../sports/pickleball/rules.js';
import * as D from '../sports/pickleball/derive.js';
import * as V from '../sports/pickleball/vocab.js';
import { computeStats } from '../sports/pickleball/stats.js';
import { ralliesCsv, shotsCsv, summaryText, matchJson } from '../sports/pickleball/export.js';
import { makeDemoMatch } from '../sports/pickleball/demo.js';
import { createUndo, UNDO_LIMIT } from '../sports/pickleball/kit.js';

const TEAM = { Us: '我方', Opp: '對方' };
const pname = (m, t, p) => (t === 'Us' ? m.meta.us : m.meta.opp).players.find(x => x.id === p)?.name || p;
const tname = (m, t) => (t === 'Us' ? m.meta.us.name || '我方' : m.meta.opp.name || '對方');

export const PLUG = {
  id: 'pickleball', name: '匹克球',
  core: {
    createMatch: M.createMatch, validateMatch: M.validateMatch, parseMatchJson: M.parseMatchJson, matchJson,
    addRally: M.addRally, removeRally: M.removeRally, updateRally: M.updateRally, addShot: M.addShot, removeShot: M.removeShot, updateShot: M.updateShot,
    updateMeta: M.updateMeta, setGame: M.setGame,
    scoreTimeline: R.scoreTimeline, matchState: R.matchState, gameScores: R.gameScores, timelineIssues: R.timelineIssues,
    deriveMatch: D.deriveMatch, computeStats, ralliesCsv, shotsCsv, summaryText, makeDemoMatch, createUndo, UNDO_LIMIT,
  },
  V: { DISCIPLINES: V.DISCIPLINES, isDoubles: V.isDoubles, playersOf: V.playersOf, shotTypesAt: V.shotTypesAt, END_TYPES: V.END_TYPES, ERROR_REASONS: V.ERROR_REASONS, keyPlayers: V.keyPlayers },
  shotExtras: [{ key: 'contact', label: '擊球方式', options: V.CONTACTS }],
  strings: {
    homeNote: '用「標記比賽（選影片）」邊看影片邊記，或不用影片直接記分。程式依你選的計分規則推出報分、第幾發球員、發球區與接發者；每個數字都來自你的標記，不是自動判讀。',
    swingNote: '單人揮拍分析還沒開放：要等平台提供網球分析核心的共用版本（見 docs/pickleball/PLATFORM_REQUESTS.md）。',
    courtHint: '點擊球者自己半場的格子＝起點，點對方半場＝落點（第 1 排＝非截擊區）。我方固定在下方。',
    keys: ['空白鍵：播放／暫停', '← →：前後一格；Shift＋←：後退 3 秒', 'Enter：記一拍（時間取影片目前的時間）', '1–9：這一拍的落點；O：出界；N：掛網；F／B：正手／反手', 'U：我方得分；I：對方得分', 'Ctrl＋Z：復原；Ctrl＋Shift＋Z：重做'],
  },
  /** 比分列（e 是「這一分之前」的狀態）。 */
  scoreLine(e, m) {
    const sc = R.scoringOf(m);
    const dbl = V.isDoubles(m.meta.discipline);
    const lines = [];
    if (e.scoreKnown) {
      lines.push(`發球：${tname(m, e.serveTeam)} ${pname(m, e.serveTeam, e.server)}${e.serverNo ? `（第 ${e.serverNo} 發球員）` : ''}　${V.COURT_NAME[e.serveCourt]}`);
      lines.push(`接發：${tname(m, e.receiverTeam)} ${pname(m, e.receiverTeam, e.receiver)}`);
      if (dbl && e.positions) lines.push(`站位：我方 右 ${pname(m, 'Us', e.positions.Us.right)}／左 ${pname(m, 'Us', e.positions.Us.left)}；對方 右 ${pname(m, 'Opp', e.positions.Opp.right)}／左 ${pname(m, 'Opp', e.positions.Opp.left)}`);
    } else {
      lines.push(`發球方：${e.serveTeam ? tname(m, e.serveTeam) : '—'}${e.server ? ` ${pname(m, e.serveTeam, e.server)}` : ''}（精華剪輯：只記你指定的發球者）`);
    }
    lines.push(`${sc.mode === 'sideout' ? '發球方得分制' : '每球得分制'}・每局 ${sc.points} 分・${sc.bestOf} 局制`);
    const flags = [];
    if (e.afterMatch) flags.push('比賽已結束');
    else {
      if (e.matchPointFor) flags.push(`賽末點（${tname(m, e.matchPointFor)}）`);
      else if (e.gamePointFor) flags.push(`局點（${tname(m, e.gamePointFor)}）`);
    }
    return { call: e.scoreKnown ? `報分 ${e.callBefore}` : '比分未記錄', game: `第 ${e.game} 局${e.isFinalGame ? '（決勝局）' : ''}`, lines, flags };
  },
  listCall: (e) => (e.scoreKnown ? e.callBefore : '—'),
  rallyNotes: (d) => d.notes.map(n => n.msg),
  /** 手動指定這一分的發球方、發球者、第幾發球員（rally.override）。 */
  overrideControls({ match, rally, entry, choiceRow, set }) {
    const disc = match.meta.discipline, sc = R.scoringOf(match);
    const o = rally?.override || {};
    const team = o.serveTeam || entry.serveTeam || 'Us';
    const merged = (patch) => set({ serveTeam: o.serveTeam ?? null, server: o.server ?? null, serverNo: o.serverNo ?? null, ...patch });
    const out = [choiceRow({ label: '發球方', options: ['Us', 'Opp'].map(t => ({ value: t, label: tname(match, t) })), value: o.serveTeam ?? null, allowClear: true, onPick: (v) => merged({ serveTeam: v, server: v ? o.server && V.playersOf(v, disc).includes(o.server) ? o.server : null : null }) })];
    if (V.isDoubles(disc)) out.push(choiceRow({ label: '發球者', options: V.playersOf(team, disc).map(p => ({ value: p, label: pname(match, team, p) })), value: o.server ?? null, allowClear: true, onPick: (v) => merged({ serveTeam: team, server: v }) }));
    if (V.isDoubles(disc) && sc.mode === 'sideout') out.push(choiceRow({ label: '第幾發球員', options: [{ value: 1, label: '第 1 發球員' }, { value: 2, label: '第 2 發球員' }], value: o.serverNo ?? null, allowClear: true, onPick: (v) => merged({ serverNo: v }) }));
    return out;
  },
  /** 這一局的開局安排（games[n]）：誰先發、各隊開局站右半區的人。 */
  gameControls({ match, game, arrangement, entry, choiceRow, set }) {
    const disc = match.meta.discipline;
    const g = arrangement || {};
    const out = [choiceRow({ label: '這一局先發球', options: ['Us', 'Opp'].map(t => ({ value: t, label: tname(match, t) })), value: g.serveTeam ?? null, onPick: (v) => set({ serveTeam: v }) })];
    if (V.isDoubles(disc)) for (const t of ['Us', 'Opp']) out.push(choiceRow({ label: `${tname(match, t)}開局站右半區`, options: V.playersOf(t, disc).map(p => ({ value: p, label: pname(match, t, p) })), value: g.startRight?.[t] ?? null,
      onPick: (v) => set({ startRight: { ...(g.startRight || {}), [t]: v } }) }));
    void game; void entry;
    return out;
  },
  setup: { render: renderSetup },
  analysis: renderAnalysis,
};

// ---------- 設定 ----------
function renderSetup(host, { discipline, match, h }) {
  const sc = match ? R.scoringOf(match) : { ...V.DEFAULT_SCORING };
  const g0 = match ? match.games[0] : { serveTeam: 'Us', startRight: { Us: 'A', Opp: V.playersOf('Opp', discipline)[0] } };
  const dbl = V.isDoubles(discipline);
  const sel = (name, label, opts, val) => h('label', { class: 'field' }, h('span', {}, label), h('select', { name, id: `pickleball-${name}` }, opts.map(([v, l]) => h('option', { value: String(v), selected: String(val) === String(v) ? true : null }, l))));
  const numIn = (name, label, val, hint) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'number', name, id: `pickleball-${name}`, min: 1, max: 30, step: 1, value: val ?? '' }), hint ? h('small', {}, hint) : null);
  const ss = match?.meta.startState;
  const box = h('div', {},
    h('h3', {}, '計分規則'),
    h('p', { class: 'fine' }, '每球得分制在各聯賽的細節不同，請依你的賽事規定選擇。這些組合只是選項，不代表哪一種是現行正式規則。'),
    h('div', { class: 'fields' },
      sel('sc_mode', '計分方式', V.MODES.map(x => [x.id, x.name]), sc.mode),
      sel('sc_points', '每局分數（領先 2 分才贏）', V.POINTS.map(p => [p, `${p} 分`]), sc.points),
      sel('sc_bestOf', '局數', V.BEST_OF.map(b => [b, `${b} 局制`]), sc.bestOf),
      numIn('sc_endChange', '決勝局換邊分數（空白＝不換）', sc.endChangeAt, '最後一局第一次有人到這個分數時換邊'),
      numIn('sc_freeze', '每球得分制：凍結分數（空白＝不用）', sc.rallyFreezeAt, '分數到這裡的一方，接發時贏只取得發球權'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'sc_swap', id: 'pickleball-sc_swap', checked: sc.rallyPlayersSwap ? true : null }), '每球得分制：發球方得分後兩人左右互換')),
    h('h3', {}, match ? `第 ${g0.no} 局的開局安排` : '開局安排'),
    h('div', { class: 'fields' },
      sel('g_serve', '先發球', [['Us', '我方'], ['Opp', '對方']], g0.serveTeam || 'Us'),
      dbl ? sel('g_rUs', '我方開局站右半區', V.playersOf('Us', discipline).map(p => [p, `球員 ${p}`]), g0.startRight?.Us || 'A') : null,
      dbl ? sel('g_rOpp', '對方開局站右半區', V.playersOf('Opp', discipline).map(p => [p, `球員 ${p}`]), g0.startRight?.Opp || '1') : null),
    h('details', { class: 'pickleball-midstart', open: ss ? true : null }, h('summary', {}, '影片從比賽中途開始'),
      h('div', { class: 'fields' },
        numIn('ss_game', '影片開始時是第幾局', ss?.game ?? ''), numIn('ss_gu', '局數：我方', ss?.games.us ?? ''), numIn('ss_go', '局數：對方', ss?.games.opp ?? ''),
        numIn('ss_pu', '比分：我方', ss?.points.us ?? ''), numIn('ss_po', '比分：對方', ss?.points.opp ?? ''),
        sel('ss_team', '這一分的發球方', [['', '（同開局安排）'], ['Us', '我方'], ['Opp', '對方']], ss?.serveTeam ?? ''),
        sel('ss_server', '發球者', [['', '（自動）'], ...['A', 'B', '1', '2'].filter(p => V.playersOf('Us', discipline).includes(p) || V.playersOf('Opp', discipline).includes(p)).map(p => [p, `球員 ${p}`])], ss?.server ?? ''),
        dbl ? sel('ss_no', '第幾發球員', [['', '（自動）'], ['1', '第 1 發球員'], ['2', '第 2 發球員']], ss?.serverNo ?? '') : null)));
  host.append(box);
  const val = (n) => host.querySelector(`[name="${n}"]`)?.value ?? '';
  const intOrNull = (n) => { const v = val(n).trim(); if (v === '') return null; const x = Number(v); if (!Number.isInteger(x) || x < 0) throw new Error('請填整數'); return x; };
  return {
    read() {
      const scoring = { mode: val('sc_mode'), points: Number(val('sc_points')), bestOf: Number(val('sc_bestOf')), endChangeAt: intOrNull('sc_endChange'), rallyFreezeAt: intOrNull('sc_freeze'), rallyPlayersSwap: !!host.querySelector('[name="sc_swap"]')?.checked };
      if (scoring.mode === 'sideout') { scoring.rallyFreezeAt = null; scoring.rallyPlayersSwap = false; }
      const serveTeam = val('g_serve') || 'Us';
      const startRight = dbl ? { Us: val('g_rUs') || 'A', Opp: val('g_rOpp') || '1' } : { Us: 'A', Opp: '1' };
      let startState;
      const game = intOrNull('ss_game');
      if (game != null) {
        const team = val('ss_team') || null, server = val('ss_server') || null;
        if (server && team && !V.playersOf(team, discipline).includes(server)) throw new Error('發球者不屬於發球方');
        if (server && !team) throw new Error('指定發球者時也要選發球方');
        startState = { game, games: { us: intOrNull('ss_gu') ?? 0, opp: intOrNull('ss_go') ?? 0 }, points: { us: intOrNull('ss_pu') ?? 0, opp: intOrNull('ss_po') ?? 0 }, serveTeam: team, server, serverNo: dbl && val('ss_no') ? Number(val('ss_no')) : null };
        const errs = R.startStateErrors(startState, R.scoringOf({ meta: { scoring } }), discipline);
        if (errs.length) throw new Error(errs.join('；'));
      }
      const no = startState?.game ?? match?.games[0]?.no ?? 1;
      return { create: { scoring, serveTeam, startRight, startState }, meta: { scoring, startState: startState ?? undefined }, game: { no, patch: { serveTeam, startRight } } };
    },
  };
}

// ---------- 分析頁 ----------
function renderAnalysis(body, st, m, H) {
  const { h } = H;
  const dbl = V.isDoubles(m.meta.discipline);
  const fmt = (v, d = 1) => (v == null ? '—' : v.toFixed(d));
  const o = st.overview;
  body.append(H.section('總覽',
    H.table(['局', tname(m, 'Us'), tname(m, 'Opp')], o.games.map(g => [`第 ${g.game} 局${g.done ? '' : '（未完）'}`, String(g.us), String(g.opp)])),
    H.count('計分的回合', o.ids), H.count('換發球權（次）', o.sideOutIds),
    H.text('拍數（平均）', fmt(o.shots.avg)), H.count(`最長的回合（${o.shots.max ?? '—'} 拍）`, o.longestIds), H.text('回合時長（平均／最長，秒）', `${fmt(o.duration.avg)}／${fmt(o.duration.max)}`),
    H.bar(st.lengths.map(b => ({ label: b.bin, value: b.n })), { yLabel: '回合數' })));
  const servers = Object.entries(st.serve.perServer).map(([k, r]) => { const [t, p] = k.split('_'); return [`${TEAM[t]} ${p ? pname(m, t, p) : ''}`, H.ratio('', r)]; });
  body.append(H.section('發球輪',
    H.text('每個發球輪平均得分（我方）', `${fmt(st.serve.perTurn.Us.avg, 2)}（${st.serve.perTurn.Us.turns} 輪）`),
    H.text('每個發球輪平均得分（對方）', `${fmt(st.serve.perTurn.Opp.avg, 2)}（${st.serve.perTurn.Opp.turns} 輪）`),
    H.ratio('我方發球時的回合勝率', st.serve.winServing), H.ratio('我方接發時的回合勝率', st.serve.winReceiving),
    h('p', { class: 'fine' }, '發球方得分制下，發球時贏一回合才得分、接發時贏只是拿回發球權，兩者意義不同。'),
    H.table(['發球者', '發球時的回合勝率'], servers),
    H.count('發球失誤（我方）', st.serve.faults.Us), H.count('發球失誤（對方）', st.serve.faults.Opp)));
  body.append(H.section('第三拍（我方發球）',
    H.table(['選擇', '次數', '該回合勝率'], Object.entries(st.third.byType).map(([t, x]) => [t, H.num(x.n, x.ids, t), H.ratio('', x.win)])),
    H.ratio('第 3 拍失誤率', st.third.errors)));
  body.append(H.section('回發球（我方接發）',
    H.table(['回發球', '次數', '該回合勝率'], Object.entries(st.returns.byType).map(([t, x]) => [t, H.num(x.n, x.ids, t), H.ratio('', x.win)])),
    H.ratio('回發球失誤率', st.returns.errors)));
  body.append(H.section('網前',
    H.ratio('丁克回合（連續 ≥ 4 拍丁克）的我方勝率', st.net.dinkRallies.win),
    H.count('丁克失誤（我方）', st.net.dinkErrors.Us), H.count('丁克失誤（對方）', st.net.dinkErrors.Opp),
    H.table(['快打', '拍數（點了列出回合）', '直接得分（回合）', '失誤（回合）'], ['Us', 'Opp'].map(t => [TEAM[t], H.num(st.net.speedups[t].count, st.net.speedups[t].rallies, `${TEAM[t]}快打`), H.num(st.net.speedups[t].winners.length, st.net.speedups[t].winners, `${TEAM[t]}快打得分`), H.num(st.net.speedups[t].errors.length, st.net.speedups[t].errors, `${TEAM[t]}快打失誤`)]))));
  const distRows = (dist) => Object.entries(dist).sort((a, b) => (a[0] === '沒到' ? 1 : b[0] === '沒到' ? -1 : a[0] - b[0])).map(([k, ids]) => [k === '沒到' ? '沒有到網前' : `第 ${k} 拍`, H.num(ids.length, ids, `到網前：${k}`)]);
  body.append(H.section('到網前（我方）',
    h('p', { class: 'fine' }, '「到網前」＝這一回合第一次有我方球員在第 1 排（非截擊區線附近）擊球的拍序；起點沒填的拍不算。'),
    H.table(['我方發球時', '回合數'], distRows(st.kitchen.usServing)), H.table(['我方接發時', '回合數'], distRows(st.kitchen.usReceiving)),
    H.ratio('接發方先到網前的比例', st.kitchen.receiverFirst)));
  body.append(H.section('落點', H.zones('Us', st.zones.Us, `${tname(m, 'Us')}的擊球落點`), H.zones('Opp', st.zones.Opp, `${tname(m, 'Opp')}的擊球落點`)));
  const vrows = [];
  for (const [reason, by] of Object.entries(st.violations)) for (const [who, ids] of Object.entries(by)) { const [t, p] = who.split('_'); vrows.push([reason, `${TEAM[t]}${p ? ` ${pname(m, t, p)}` : ''}`, H.num(ids.length, ids, reason)]); }
  body.append(H.section('違規', vrows.length ? H.table(['原因', '球員', '次數'], vrows) : h('p', { class: 'fine' }, '沒有記到非截擊區違規或兩跳規則違規。')));
  body.append(H.section('回合長度', H.table(['拍數', '回合數', '我方勝率'], st.lengths.map(b => [b.bin, H.num(b.n, b.ids, `${b.bin} 拍`), H.ratio('', b.win)]))));
  const reasonRows = Object.entries(st.reasons.Us).sort((a, b) => b[1].length - a[1].length).map(([k, ids]) => [k, H.num(ids.length, ids, `我方失分：${k}`)]);
  const ue = Object.entries(st.unforced).map(([who, ids]) => { const [t, p] = who.split('_'); return [`${TEAM[t]}${p ? ` ${pname(m, t, p)}` : ''}`, H.num(ids.length, ids, '非受迫失誤')]; });
  body.append(H.section('失分原因',
    reasonRows.length ? H.table(['我方失分原因', '次數'], reasonRows) : h('p', { class: 'fine' }, '我方還沒有失分。'),
    dbl ? H.table(['責任人（我方失分）', '次數'], Object.entries(st.keyPlayers).map(([k, ids]) => [k === 'AB配合' ? '配合' : pname(m, 'Us', k), H.num(ids.length, ids, `責任人 ${k}`)])) : null,
    H.table(['非受迫失誤', '次數'], ue)));
  if (dbl && st.targeted) body.append(H.section('被針對（同一人連續擊球 ≥ 4 拍）', H.count('我方被針對的回合', st.targeted.Us), H.count('對方被針對的回合', st.targeted.Opp)));
}
