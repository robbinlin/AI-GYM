// 軟式網球的「運動外掛」：規則核心、選項表、比分列的字、設定欄位、分析頁的區塊，交給共用的標記介面（soft-tennis-tagui.js）。
import * as M from '../sports/soft-tennis/model.js';
import * as R from '../sports/soft-tennis/rules.js';
import * as D from '../sports/soft-tennis/derive.js';
import * as V from '../sports/soft-tennis/vocab.js';
import { computeStats } from '../sports/soft-tennis/stats.js';
import { ralliesCsv, shotsCsv, summaryText, matchJson } from '../sports/soft-tennis/export.js';
import { makeDemoMatch } from '../sports/soft-tennis/demo.js';
import { createUndo, UNDO_LIMIT } from '../sports/soft-tennis/kit.js';

const TEAM = { Us: '我方', Opp: '對方' };
const pname = (m, t, p) => (t === 'Us' ? m.meta.us : m.meta.opp).players.find(x => x.id === p)?.name || p;
const tname = (m, t) => (t === 'Us' ? m.meta.us.name || '我方' : m.meta.opp.name || '對方');

export const PLUG = {
  id: 'soft-tennis', name: '軟式網球',
  core: {
    createMatch: M.createMatch, validateMatch: M.validateMatch, parseMatchJson: M.parseMatchJson, matchJson,
    addRally: M.addRally, removeRally: M.removeRally, updateRally: M.updateRally, addShot: M.addShot, removeShot: M.removeShot, updateShot: M.updateShot,
    updateMeta: M.updateMeta, setGame: M.setGame,
    scoreTimeline: R.scoreTimeline, matchState: R.matchState, gameScores: R.gameScores, timelineIssues: R.timelineIssues,
    deriveMatch: D.deriveMatch, computeStats, ralliesCsv, shotsCsv, summaryText, makeDemoMatch, createUndo, UNDO_LIMIT,
  },
  V: { DISCIPLINES: V.DISCIPLINES, isDoubles: V.isDoubles, playersOf: V.playersOf, shotTypesAt: V.shotTypesAt, END_TYPES: V.END_TYPES, ERROR_REASONS: V.ERROR_REASONS, keyPlayers: V.keyPlayers },
  shotExtras: [],
  strings: {
    homeNote: '用「標記比賽（選影片）」邊看影片邊記，或不用影片直接記分。程式依你選的計分規則推出報分、發球者、發球區與接發者；每個數字都來自你的標記，不是自動判讀。',
    swingNote: '單人揮拍分析還沒開放：要等平台提供網球分析核心的共用版本（見 docs/pickleball/PLATFORM_REQUESTS.md）。',
    courtHint: '點擊球者自己半場的格子＝起點（第 1 排靠網＝前衛位置），點對方半場＝落點。我方固定在下方。',
    keys: ['空白鍵：播放／暫停', '← →：前後一格；Shift＋←：後退 3 秒', 'Enter：記一拍（時間取影片目前的時間）', '1–9：這一拍的落點；O：出界；N：掛網；F／B：正手／反手', 'U：我方得分；I：對方得分', 'Ctrl＋Z：復原；Ctrl＋Shift＋Z：重做'],
  },
  scoreLine(e, m) {
    const sc = R.scoringOf(m);
    const lines = [];
    if (e.scoreKnown) {
      lines.push(`發球：${tname(m, e.serveTeam)} ${pname(m, e.serveTeam, e.server)}　${V.COURT_NAME[e.serveCourt]}`);
      lines.push(`接發：${tname(m, e.receiverTeam)} ${pname(m, e.receiverTeam, e.receiver)}`);
      lines.push(`局分（我方-對方）${e.pointsBefore.us}-${e.pointsBefore.opp}`);
    } else lines.push(`發球方：${tname(m, e.serveTeam)}${e.server ? ` ${pname(m, e.serveTeam, e.server)}` : ''}（精華剪輯：只記你指定的發球者）`);
    lines.push(`${sc.games} 局制・決勝局${sc.finalGame === 'tiebreak7' ? ' 7 分' : '照一般局'}`);
    const flags = [];
    if (e.afterMatch) flags.push('比賽已結束');
    else {
      if (e.isDeuce) flags.push('平分');
      if (e.matchPointFor) flags.push(`賽末點（${tname(m, e.matchPointFor)}）`); else if (e.gamePointFor) flags.push(`局點（${tname(m, e.gamePointFor)}）`);
    }
    return { call: e.scoreKnown ? `報分 ${e.callBefore}` : '比分未記錄', game: `第 ${e.game} 局${e.isFinalGame ? '（決勝局）' : ''}`, lines, flags };
  },
  listCall: (e) => (e.scoreKnown ? `${e.pointsBefore.us}-${e.pointsBefore.opp}` : '—'),
  /** 回合的附加欄位：一發／二發、隊形（雙打）。 */
  rallyExtras({ match, rally, h, choiceRow, set }) {
    const out = [choiceRow({ label: '這一分用的是', options: [{ value: 1, label: '一發' }, { value: 2, label: '二發' }], value: rally?.serveNo ?? null, allowClear: true, onPick: (v) => set({ serveNo: v }) })];
    if (rally && V.isDoubles(match.meta.discipline)) out.push(choiceRow({ label: '我方隊形（可空）', options: V.FORMATIONS.map(f => ({ value: f, label: f })), value: rally.formation?.Us ?? null, allowClear: true, onPick: (v) => set({ formation: { Us: v, Opp: rally.formation?.Opp ?? null } }) }));
    return out;
  },
  /** 手動指定這一分的發球者與接發者（rally.override）；之後照新的順序接續。 */
  overrideControls({ match, rally, entry, choiceRow, set }) {
    const disc = match.meta.discipline;
    const o = rally?.override || {};
    const all = [...V.playersOf('Us', disc).map(p => ['Us', p]), ...V.playersOf('Opp', disc).map(p => ['Opp', p])];
    const sTeam = o.server ? V.teamOfPlayer(o.server) : entry.serveTeam || 'Us';
    const rTeam = sTeam === 'Us' ? 'Opp' : 'Us';
    const out = [choiceRow({ label: '發球者', options: all.map(([t, p]) => ({ value: p, label: `${TEAM[t]} ${pname(match, t, p)}` })), value: o.server ?? null, allowClear: true,
      onPick: (v) => set({ server: v, receiver: v && o.receiver && V.teamOfPlayer(o.receiver) === V.teamOfPlayer(v) ? null : o.receiver ?? null }) })];
    if (V.isDoubles(disc)) out.push(choiceRow({ label: '接發者', options: V.playersOf(rTeam, disc).map(p => ({ value: p, label: `${TEAM[rTeam]} ${pname(match, rTeam, p)}` })), value: o.receiver ?? null, allowClear: true, onPick: (v) => set({ server: o.server ?? null, receiver: v }) }));
    return out;
  },
  /** 這一局的安排（games[n]）：先發隊、各隊先發的人（發球順序）、各隊接右區的人。 */
  gameControls({ match, arrangement, choiceRow, set }) {
    const disc = match.meta.discipline;
    const g = arrangement || {};
    const other = (arr, x) => arr.find(y => y !== x) ?? x;
    const out = [choiceRow({ label: '這一局第一分的發球隊', options: ['Us', 'Opp'].map(t => ({ value: t, label: tname(match, t) })), value: g.serveTeam ?? null, onPick: (v) => set({ serveTeam: v }) })];
    if (V.isDoubles(disc)) for (const t of ['Us', 'Opp']) {
      const ps = V.playersOf(t, disc);
      out.push(choiceRow({ label: `${tname(match, t)}先發的球員`, options: ps.map(p => ({ value: p, label: pname(match, t, p) })), value: g.serveOrder?.[t]?.[0] ?? null, onPick: (v) => set({ serveOrder: { ...(g.serveOrder || {}), [t]: [v, other(ps, v)] } }) }));
      out.push(choiceRow({ label: `${tname(match, t)}接右區的球員`, options: ps.map(p => ({ value: p, label: pname(match, t, p) })), value: g.receive?.[t]?.right ?? null, onPick: (v) => set({ receive: { ...(g.receive || {}), [t]: { right: v, left: other(ps, v) } } }) }));
    }
    return out;
  },
  setup: { render: renderSetup },
  analysis: renderAnalysis,
};

function renderSetup(host, { discipline, match, h }) {
  const sc = match ? R.scoringOf(match) : { ...V.DEFAULT_SCORING };
  const dbl = V.isDoubles(discipline);
  const u = V.playersOf('Us', discipline), p = V.playersOf('Opp', discipline);
  const g0 = match ? match.games[0] : { no: 1, serveTeam: 'Us', serveOrder: { Us: u, Opp: p }, receive: { Us: { right: u[0], left: u[1] }, Opp: { right: p[0], left: p[1] } } };
  const sel = (name, label, opts, val) => h('label', { class: 'field' }, h('span', {}, label), h('select', { name, id: `soft-tennis-${name}` }, opts.map(([v, l]) => h('option', { value: String(v), selected: String(val) === String(v) ? true : null }, l))));
  const numIn = (name, label, val) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'number', name, id: `soft-tennis-${name}`, min: 0, max: 60, step: 1, value: val ?? '' }));
  const ss = match?.meta.startState;
  host.append(h('div', {},
    h('h3', {}, '計分規則'),
    h('p', { class: 'fine' }, '這些組合只是選項，各協會與賽事的規定不完全相同，請依你的賽事選擇。預設值待確認（見規格第 12 節）。'),
    h('div', { class: 'fields' },
      sel('sc_games', '局數', V.GAMES.map(g => [g, `${g} 局制`]), sc.games),
      sel('sc_final', '決勝局', V.FINAL_GAME.map(x => [x.id, x.name]), sc.finalGame),
      dbl ? sel('sc_partner', '雙打一般局換發', V.PARTNER_SERVE.map(x => [x.id, x.name]), sc.partnerServeEvery) : null,
      sel('sc_endChange', '一般局換邊', [['odd', '奇數局結束後換邊'], ['none', '不記換邊']], sc.endChange),
      sel('sc_finalEnd', '決勝局換邊', [['2then4', '前 2 分後換邊，之後每 4 分'], ['none', '不記換邊']], sc.finalEndChange)),
    h('h3', {}, match ? `第 ${g0.no} 局的安排` : '開局安排'),
    h('div', { class: 'fields' },
      sel('g_serve', '這一局先發球', [['Us', '我方'], ['Opp', '對方']], g0.serveTeam || 'Us'),
      dbl ? sel('g_oUs', '我方先發的球員', u.map(x => [x, `球員 ${x}`]), g0.serveOrder?.Us?.[0] || u[0]) : null,
      dbl ? sel('g_oOpp', '對方先發的球員', p.map(x => [x, `球員 ${x}`]), g0.serveOrder?.Opp?.[0] || p[0]) : null,
      dbl ? sel('g_rUs', '我方接右區的球員', u.map(x => [x, `球員 ${x}`]), g0.receive?.Us?.right || u[0]) : null,
      dbl ? sel('g_rOpp', '對方接右區的球員', p.map(x => [x, `球員 ${x}`]), g0.receive?.Opp?.right || p[0]) : null),
    h('details', { class: 'soft-tennis-midstart', open: ss ? true : null }, h('summary', {}, '影片從比賽中途開始'),
      h('p', { class: 'fine' }, '填影片開始時的局數與這一局的比分；「這一局先發球」是這一局第一分的發球隊。'),
      h('div', { class: 'fields' }, numIn('ss_game', '影片開始時是第幾局', ss?.game), numIn('ss_gu', '局數：我方', ss?.games.us), numIn('ss_go', '局數：對方', ss?.games.opp),
        numIn('ss_pu', '這一局比分：我方', ss?.points.us), numIn('ss_po', '這一局比分：對方', ss?.points.opp)))));
  const val = (n) => host.querySelector(`[name="${n}"]`)?.value ?? '';
  const intOrNull = (n) => { const v = val(n).trim(); if (v === '') return null; const x = Number(v); if (!Number.isInteger(x) || x < 0) throw new Error('請填整數'); return x; };
  const otherOf = (arr, x) => arr.find(y => y !== x) ?? x;
  return {
    read() {
      const scoring = { games: Number(val('sc_games')), finalGame: val('sc_final'), partnerServeEvery: val('sc_partner') === 'game' ? 'game' : 2, endChange: val('sc_endChange'), finalEndChange: val('sc_finalEnd') };
      const serveTeam = val('g_serve') || 'Us';
      const serveOrder = dbl ? { Us: [val('g_oUs'), otherOf(u, val('g_oUs'))], Opp: [val('g_oOpp'), otherOf(p, val('g_oOpp'))] } : { Us: u, Opp: p };
      const receive = dbl ? { Us: { right: val('g_rUs'), left: otherOf(u, val('g_rUs')) }, Opp: { right: val('g_rOpp'), left: otherOf(p, val('g_rOpp')) } } : { Us: { right: u[0], left: u[0] }, Opp: { right: p[0], left: p[0] } };
      let startState;
      const game = intOrNull('ss_game');
      if (game != null) {
        startState = { game, games: { us: intOrNull('ss_gu') ?? 0, opp: intOrNull('ss_go') ?? 0 }, points: { us: intOrNull('ss_pu') ?? 0, opp: intOrNull('ss_po') ?? 0 } };
        const errs = R.startStateErrors(startState, R.scoringOf({ meta: { scoring } }));
        if (errs.length) throw new Error(errs.join('；'));
      }
      const no = startState?.game ?? match?.games[0]?.no ?? 1;
      return { create: { scoring, serveTeam, serveOrder, receive, startState }, meta: { scoring, startState: startState ?? undefined }, game: { no, patch: { serveTeam, serveOrder, receive } } };
    },
  };
}

function renderAnalysis(body, st, m, H) {
  const { h } = H;
  const fmt = (v, d = 1) => (v == null ? '—' : v.toFixed(d));
  const o = st.overview;
  body.append(H.section('總覽',
    H.table(['局', tname(m, 'Us'), tname(m, 'Opp')], o.games.map(g => [`第 ${g.game} 局${g.done ? '' : '（未完）'}`, String(g.us), String(g.opp)])),
    H.count('總分', o.ids), H.count('我方得分', o.wonIds), H.count('對方得分', o.lostIds),
    H.text('發球局保住／被破（我方；跟著局與發球篩選）', `${o.held.Us}／${o.broken.Us}`), H.text('發球局保住／被破（對方）', `${o.held.Opp}／${o.broken.Opp}`),
    H.text('拍數（平均）', fmt(o.shots.avg)), H.count(`最長的分（${o.shots.max ?? '—'} 拍）`, o.longestIds), H.text('時長（平均／最長，秒）', `${fmt(o.duration.avg)}／${fmt(o.duration.max)}`),
    H.bar(st.lengths.map(b => ({ label: b.bin, value: b.n })), { yLabel: '分數' })));
  body.append(H.section('發球（我方）',
    H.ratio('一發進球率', st.serve.firstIn), H.ratio('一發得分率', st.serve.firstWin), H.ratio('二發得分率', st.serve.secondWin),
    H.count('雙發失誤', st.serve.doubleFaults.Us), H.ratio('右區發球得分率', st.serve.right), H.ratio('左區發球得分率', st.serve.left),
    H.table(['發球者', '得分率'], Object.entries(st.serve.perServer).map(([p, r]) => [pname(m, 'Us', p), H.ratio('', r)])),
    h('p', { class: 'fine' }, '一發／二發要在每一分記「這一分用的是」才算得出來；沒記的分不進分母。')));
  body.append(H.section('接發（我方）', H.table(['接發者', '得分率', '接發球失誤率'], Object.entries(st.receive).map(([p, x]) => [pname(m, 'Us', p), H.ratio('', x.win), H.ratio('', x.errors)]))));
  body.append(H.section('關鍵分', H.ratio('局點的得分率', st.key.gamePoint), H.ratio('賽末點的得分率', st.key.matchPoint), H.ratio('平分（3-3 以後）的得分率', st.key.deuce), H.ratio('決勝局的得分率', st.key.finalGame)));
  if (st.doubles) body.append(H.section('前衛（我方）',
    H.table(['球員', '網前擊球', '截擊／攔截得分', '截擊失誤'], Object.entries(st.net).map(([p, x]) => [pname(m, 'Us', p), H.num(x.netShots, x.rallies, `${p} 網前擊球`), H.num(x.volleyWinners.length, x.volleyWinners, `${p} 截擊得分`), H.num(x.volleyErrors.length, x.volleyErrors, `${p} 截擊失誤`)])),
    H.ratio('前衛參與率（有逐拍的分裡，前衛至少碰到一次球）', st.netInvolvement)));
  body.append(H.section('後衛（我方）',
    H.count('底線抽球次數', st.back.driveRallies, st.back.drives),
    H.table(['方向', '次數'], Object.entries(st.back.direction).map(([k, ids]) => [k, String(ids.length)])),
    H.ratio('高吊球比例（佔我方擊球）', st.back.lobShare), H.count('底線失誤', st.back.errors)));
  body.append(H.section('落點', H.zones('Us', st.zones.Us, `${tname(m, 'Us')}的擊球落點`), H.zones('Opp', st.zones.Opp, `${tname(m, 'Opp')}的擊球落點`)));
  body.append(H.section('回合長度', H.table(['拍數', '分數', '我方勝率'], st.lengths.map(b => [b.bin, H.num(b.n, b.ids, `${b.bin} 拍`), H.ratio('', b.win)]))));
  body.append(H.section('失分原因',
    H.table(['我方失分原因', '次數'], Object.entries(st.reasons.Us).sort((a, b) => b[1].length - a[1].length).map(([k, ids]) => [k, H.num(ids.length, ids, `我方失分：${k}`)])),
    st.doubles ? H.table(['責任人（我方失分）', '次數'], Object.entries(st.keyPlayers).map(([k, ids]) => [k === 'AB配合' ? '配合' : pname(m, 'Us', k), H.num(ids.length, ids, `責任人 ${k}`)])) : null));
  if (st.doubles) body.append(H.section('隊形（我方）', H.table(['隊形', '我方勝率'], Object.entries(st.formation).map(([f, r]) => [f, H.ratio('', r)])), h('p', { class: 'fine' }, '隊形有手動填的照填的算；沒填時由兩人擊球的起點推（資料不足就不算）。')));
  void TEAM;
}
