// 沙灘排球的介面入口（docs/beach-volleyball/SPEC.md 功能 A：比賽記分與回合標記）。
// 目前 manifest 是 planned：平台不會載入這個檔案；被載入時（例如 e2e 用 page.route 把 manifest 暫時改成 beta），
// 才走下面真正的介面。planned 的時候行為和平台的樁檔一樣，只說「還在開發中」。
// 這一版只做「不用影片，直接記錄」：設定、記分（比分、發球者、換邊全部自動推導）、回合清單（改、刪、插入、復原）、
// 統計、匯出 CSV／JSON、載入 JSON、每一局開始前改發球隊／發球順序／起始邊。
// 存檔：每一場一個鍵（motionlab.beach-volleyball.match.<id>）加一個索引，開新的一場或載入檔案不會蓋掉舊的。對著影片標記（選影片）與功能 B（自動追蹤）還沒做，見 docs/beach-volleyball/TEST_REPORT.md。
import { h } from './shared/dom.js';
import { saveFile } from './shared/share.js';
import { createMatch, addRally, updateRally, deleteRally, insertRally, setSetInfo, normalizeSets, withValidId, endTypeOptions, playerName, teamName, validateMatch, ATTACK_KINDS, ATTACK_DIRS } from '../sports/beach-volleyball/model.js';
import { scoreTimeline, currentState, timelineIssues } from '../sports/beach-volleyball/rules.js';
import { computeStats } from '../sports/beach-volleyball/stats.js';
import { ralliesCsv, matchJson, parseMatchJson, summaryText } from '../sports/beach-volleyball/export.js';
import { makeDemoMatch } from '../sports/beach-volleyball/demo.js';

const SIDE_NAME = { left: '左邊', right: '右邊', near: '近端', far: '遠端' };
const UNDO_MAX = 50;

export function createSport(ctx) {
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('沙灘排球還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() {} };
  }
  const LEGACY_KEY = ctx.storageKey('match.current'); // 第一版只有這一格；讀到就搬進索引
  const INDEX_KEY = ctx.storageKey('matches');
  const matchKey = (id) => ctx.storageKey(`match.${id}`);
  const MAX_MATCHES = 30;
  const state = { match: null, undo: [], pending: null, filter: {}, demo: false, lastMsg: '', saveError: null, lastExport: null, confirmDelete: null };
  const show = (name) => ctx.show(name);
  const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k != null && k !== false)); // replaceChildren 會把 null 變成文字

  // ---------- 存檔（自動；示範資料不存；每場一個鍵） ----------
  const readIndex = () => { try { const v = JSON.parse(localStorage.getItem(INDEX_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
  const writeIndex = (ids) => localStorage.setItem(INDEX_KEY, JSON.stringify(ids));
  function migrateLegacy() {
    try {
      const t = localStorage.getItem(LEGACY_KEY);
      if (!t) return;
      let m = JSON.parse(t);
      if (!m || typeof m !== 'object') return; // 不是紀錄：留著，不刪
      m = withValidId(m, readIndex()); // 沒有 id 或 id 撞到：換一個新的，不丟掉
      localStorage.setItem(matchKey(m.id), JSON.stringify(m));
      writeIndex([m.id, ...readIndex().filter(x => x !== m.id)]);
      if (localStorage.getItem(matchKey(m.id)) && readIndex().includes(m.id)) localStorage.removeItem(LEGACY_KEY); // 確定搬好了才刪舊的
    } catch { /* 搬不動就留著，不刪 */ }
  }
  function persist() {
    if (state.demo || !state.match) return;
    const m = state.match;
    try {
      const ids = readIndex().filter(x => x !== m.id);
      if (ids.length >= MAX_MATCHES) { state.saveError = `裝置上已經有 ${MAX_MATCHES} 場紀錄，這一場沒有存；請先回首頁刪掉用不到的（刪之前可以先匯出 JSON）。`; return; }
      localStorage.setItem(matchKey(m.id), JSON.stringify(m));
      writeIndex([m.id, ...ids]);
      state.saveError = null;
    } catch { state.saveError = '這台裝置不讓存檔，重新整理後紀錄會不見；請先匯出 JSON。'; }
  }
  /** 裝置上的紀錄：{ ok: [match…]（新的在前）, bad: 打不開的筆數 } */
  function listSaved() {
    migrateLegacy();
    const ok = [], bad = [];
    for (const id of readIndex()) {
      try { const v = validateMatch(JSON.parse(localStorage.getItem(matchKey(id)))); if (v.ok) ok.push(v.match); else bad.push(id); } catch { bad.push(id); }
    }
    return { ok, bad };
  }
  function removeSaved(id) {
    try { localStorage.removeItem(matchKey(id)); writeIndex(readIndex().filter(x => x !== id)); } catch { /* 刪不掉就算了 */ }
  }
  function commit(next) {
    const { match, moved } = normalizeSets(next);
    state.undo.push(state.match); if (state.undo.length > UNDO_MAX) state.undo.shift();
    state.match = match; state.lastMsg = moved ? `改了之後，後面 ${moved} 個回合的局數跟著比分調整了。` : '';
    persist(); renderScore();
  }
  function undo() { if (!state.undo.length) return; state.match = state.undo.pop(); state.lastMsg = ''; persist(); renderScore(); }

  // ---------- 畫面 ----------
  const scoreView = h('section', { class: 'view beach-volleyball-view', hidden: true });
  const anaView = h('section', { class: 'view beach-volleyball-view', hidden: true });
  ctx.registerView('beach-volleyball-score', scoreView);
  ctx.registerView('beach-volleyball-analysis', anaView);

  const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
  const val = (id) => document.getElementById(`beach-volleyball-${id}`)?.value ?? '';
  const ival = (id, d) => { const v = Math.round(+val(id)); return Number.isFinite(v) && v >= 1 ? v : d; };

  function renderHome(host) {
    host.replaceChildren(); // 回首頁時平台不一定先清空（13.2 第 6 點）；這個區塊只歸沙灘排球，整個重畫
    const saved = listSaved();
    const inp = (id, v) => h('input', { id: `beach-volleyball-${id}`, type: 'text', value: v, maxlength: 20 });
    const num = (id, v) => h('input', { id: `beach-volleyball-${id}`, type: 'number', value: String(v), min: 1, max: 99, inputmode: 'numeric' });
    const sel = (id, opts, v) => h('select', { id: `beach-volleyball-${id}` }, ...opts.map(([o, txt]) => h('option', { value: o, selected: o === v }, txt)));
    const label = (m) => `${m.meta.title || `${teamName(m, 'Us')} 對 ${teamName(m, 'Opp')}`}（${m.rallies.length} 個回合）`;
    const savedList = saved.ok.length ? h('div', { class: 'beach-volleyball-saved', id: 'beach-volleyball-saved' },
      h('h3', { text: '裝置上的紀錄' }),
      h('ul', { class: 'beach-volleyball-saved-list' }, ...saved.ok.slice(0, 10).map((m, i) => h('li', { 'data-match': m.id },
        h('button', { class: 'btn small', type: 'button', id: i === 0 ? 'beach-volleyball-resume' : null, 'data-resume': m.id, onclick: () => openMatch(m, false) }, `${i === 0 ? '繼續上次的紀錄' : '打開'}：${label(m)}`),
        h('button', { class: 'btn small ghost', type: 'button', 'data-del': m.id, onclick: (e) => {
          if (state.confirmDelete !== m.id) { state.confirmDelete = m.id; e.currentTarget.textContent = '再按一次確認刪除'; return; }
          state.confirmDelete = null; removeSaved(m.id); renderHome(host);
        } }, '刪除')))),
      saved.ok.length > 10 ? h('p', { class: 'fine', text: `只列出最近 10 場（共 ${saved.ok.length} 場）。` }) : null) : null;
    host.append(h('div', { class: 'card beach-volleyball-setup' },
      h('h2', { text: '比賽設定' }),
      h('div', { class: 'fields' },
        field('我方隊名', inp('us-name', '我方')), field('我方球員 1', inp('us-p1', '甲')), field('我方球員 2', inp('us-p2', '乙')),
        field('對方隊名', inp('opp-name', '對方')), field('對方球員 1', inp('opp-p1', '1 號')), field('對方球員 2', inp('opp-p2', '2 號')),
        field('第 1 局先發球', sel('first', [['Us', '我方'], ['Opp', '對方']], 'Us')),
        field('我方先發的人', sel('us-first', [['A', '球員 1'], ['B', '球員 2']], 'A')),
        field('對方先發的人', sel('opp-first', [['1', '球員 1'], ['2', '球員 2']], '1')),
        field('我方一開始在', sel('side', [['left', '左邊'], ['right', '右邊'], ['near', '近端'], ['far', '遠端']], 'left')),
        field('每局分數', num('set-points', 21)), field('決勝局分數', num('final-points', 15)),
        field('局數', sel('best-of', [['3', '三戰兩勝'], ['1', '一局決勝'], ['5', '五戰三勝']], '3')),
        field('每幾分換邊', num('switch', 7)), field('決勝局每幾分換邊', num('final-switch', 5))),
      h('p', { class: 'fine', text: '規則數字是可以改的預設值；比分、發球者、換邊由程式依回合推算。選「一局決勝」時那一局就是決勝局，用「決勝局分數」與「決勝局每幾分換邊」。第 2 局以後的發球隊、發球順序與起始邊，在那一局開始前可以改。' }),
      h('div', { class: 'beach-volleyball-row' },
        h('button', { class: 'btn primary', id: 'beach-volleyball-start', type: 'button', onclick: startNoVideo }, '開新的一場，不用影片直接記錄'),
        h('label', { class: 'btn', id: 'beach-volleyball-load-label' }, '載入紀錄檔（JSON）',
          h('input', { id: 'beach-volleyball-load', type: 'file', accept: 'application/json,.json', class: 'visually-hidden', onchange: (e) => loadFile(e.target.files?.[0]) }))),
      saved.bad.length ? h('p', { class: 'notice', id: 'beach-volleyball-bad-saved', text: `裝置上有 ${saved.bad.length} 場紀錄打不開（可能是較新版本存的，或資料損壞）；沒有刪除，也不會被蓋掉。` }) : null,
      savedList,
      h('p', { class: 'fine', text: '開新的一場或載入檔案不會蓋掉裝置上的紀錄。對著影片標記與自動追蹤還在開發中。紀錄只存在這台裝置上。' })));
  }
  function startNoVideo() {
    openMatch(createMatch({
      usName: val('us-name').trim() || '我方', oppName: val('opp-name').trim() || '對方',
      usPlayers: [val('us-p1').trim() || '甲', val('us-p2').trim() || '乙'], oppPlayers: [val('opp-p1').trim() || '1 號', val('opp-p2').trim() || '2 號'],
      serveTeam: val('first') || 'Us', usOrder: val('us-first') === 'B' ? ['B', 'A'] : ['A', 'B'], oppOrder: val('opp-first') === '2' ? ['2', '1'] : ['1', '2'],
      usSideAtStart: val('side') || 'left',
      scoring: { setPoints: ival('set-points', 21), finalSetPoints: ival('final-points', 15), bestOf: [1, 3, 5].includes(+val('best-of')) ? +val('best-of') : 3, switchEvery: ival('switch', 7), finalSwitchEvery: ival('final-switch', 5) },
    }), false);
  }
  async function loadFile(file) {
    if (!file) return;
    const r = parseMatchJson(await file.text());
    if (!r.ok) { ctx.homeError('這個檔案不能載入：' + r.errors.slice(0, 3).join(' ')); return; }
    ctx.homeError('');
    openMatch(withValidId(r.match, readIndex()), false); // 沒有 id、或同一個 id 已經在裝置上：存成新的一場，不蓋掉、不丟掉
  }
  function openMatch(m, demo) {
    state.match = m; state.demo = demo; state.undo = []; state.pending = null; state.filter = {}; state.lastMsg = '';
    try {
      if (demo) renderAnalysis(); else renderScore();
    } catch (e) {
      console.warn(e); state.match = null; ctx.homeError('這份紀錄打不開（算不出比分）。'); return;
    }
    if (!demo) persist(); // 畫得出來才存
    show(demo ? 'beach-volleyball-analysis' : 'beach-volleyball-score');
  }

  // ---------- 記分畫面 ----------
  function scoreLine() {
    const m = state.match, st = currentState(m);
    const bits = [
      h('div', { class: 'beach-volleyball-score', id: 'beach-volleyball-scoreline' },
        h('span', { class: 'beach-volleyball-team', text: teamName(m, 'Us') }),
        h('strong', { id: 'beach-volleyball-points', text: st.scoreKnown === false ? '比分未知' : st.matchOver ? `${st.lastScore.us} : ${st.lastScore.opp}` : `${st.points.us} : ${st.points.opp}` }),
        h('span', { class: 'beach-volleyball-team', text: teamName(m, 'Opp') })),
      st.matchOver
        ? h('p', { class: 'beach-volleyball-meta', id: 'beach-volleyball-status', 'data-set': st.lastSet, 'data-over': '1' }, `比賽結束｜局數 ${st.sets.us}-${st.sets.opp}｜最後一局 ${st.lastScore.us}-${st.lastScore.opp}`)
        : h('p', { class: 'beach-volleyball-meta', id: 'beach-volleyball-status', 'data-set': st.set, 'data-serve': st.serveTeam, 'data-server': st.server ?? '', 'data-side': st.usSide ?? '', 'data-to-switch': st.toSwitch },
          `第 ${st.set} 局｜局數 ${st.sets.us}-${st.sets.opp}｜發球：${teamName(m, st.serveTeam)} ${st.server ? playerName(m, st.server) : ''}｜我方在${SIDE_NAME[st.usSide] ?? '—'}｜再 ${st.toSwitch} 分換邊`),
    ];
    if (st.matchOver) bits.push(h('p', { class: 'notice', id: 'beach-volleyball-over', text: '比賽結束。' }));
    else if (st.matchPointFor) bits.push(h('p', { class: 'notice', text: `賽末點：${st.matchPointFor === 'both' ? '雙方' : teamName(m, st.matchPointFor)}` }));
    else if (st.setPointFor) bits.push(h('p', { class: 'notice', text: `局點：${st.setPointFor === 'both' ? '雙方' : teamName(m, st.setPointFor)}` }));
    const tl = scoreTimeline(m), last = tl[tl.length - 1];
    if (last?.switchAfter) bits.push(h('p', { class: 'notice beach-volleyball-switch', id: 'beach-volleyball-switch-note', role: 'status', text: '換邊！' }));
    if (last?.ttoAfter) bits.push(h('p', { class: 'notice', id: 'beach-volleyball-tto', text: '技術暫停。' }));
    return bits;
  }
  /** 每一局開始前（這一局還沒有回合）：發球隊、兩隊的發球順序、我方在哪一邊。預設是程式推的，改了就存進 sets[]。 */
  function setSetup() {
    const m = state.match, st = currentState(m);
    if (st.matchOver || st.ralliesInSet > 0 || st.scoreKnown === false) return null;
    const ord = st.order ?? { Us: ['A', 'B'], Opp: ['1', '2'] };
    const apply = () => {
      const first = val('set-first'), usF = val('set-us-first'), oppF = val('set-opp-first'), side = val('set-side');
      const us = m.meta.us.players.map(p => p.id), opp = m.meta.opp.players.map(p => p.id);
      commit(setSetInfo(m, st.set, {
        serveTeam: first === 'Opp' ? 'Opp' : 'Us',
        serveOrder: { Us: [usF, us.find(x => x !== usF)], Opp: [oppF, opp.find(x => x !== oppF)] },
        ...(side ? { usSideAtStart: side } : {}),
      }));
    };
    const sel = (id, opts, v) => h('select', { id: `beach-volleyball-${id}`, onchange: apply }, ...opts.map(([o, txt]) => h('option', { value: o, selected: o === v }, txt)));
    return h('div', { class: 'card beach-volleyball-setsetup', id: 'beach-volleyball-setsetup' },
      h('p', { text: `第 ${st.set} 局開始前（依猜邊的結果改，改完直接記第一分）：` }),
      h('div', { class: 'fields' },
        field('先發球', sel('set-first', [['Us', teamName(m, 'Us')], ['Opp', teamName(m, 'Opp')]], st.serveTeam)),
        field(`${teamName(m, 'Us')}先發的人`, sel('set-us-first', m.meta.us.players.map(p => [p.id, p.name || p.id]), ord.Us[0])),
        field(`${teamName(m, 'Opp')}先發的人`, sel('set-opp-first', m.meta.opp.players.map(p => [p.id, p.name || p.id]), ord.Opp[0])),
        field('我方在', sel('set-side', [['left', '左邊'], ['right', '右邊'], ['near', '近端'], ['far', '遠端']], st.usSide ?? 'left'))));
  }
  function rallyInput() {
    const m = state.match, st = currentState(m), p = state.pending;
    const winBtn = (team) => h('button', { class: 'btn primary beach-volleyball-big', type: 'button', id: `beach-volleyball-win-${team}`, disabled: st.matchOver, onclick: () => { state.pending = { winner: team }; renderScore(); } }, `${teamName(m, team)}得分`);
    if (!p) return h('div', { class: 'beach-volleyball-row' }, winBtn('Us'), winBtn('Opp'));
    const players = [...m.meta.us.players.map(x => [x, 'Us']), ...m.meta.opp.players.map(x => [x, 'Opp'])];
    const pSel = (id, label) => field(label, h('select', { id: `beach-volleyball-${id}` }, h('option', { value: '' }, '（不記）'), ...players.map(([x, t]) => h('option', { value: x.id }, `${x.name}（${teamName(m, t)}）`))));
    const listSel = (id, label, list) => field(label, h('select', { id: `beach-volleyball-${id}` }, h('option', { value: '' }, '（不記）'), ...list.map(k => h('option', { value: k }, k))));
    return h('div', { class: 'card beach-volleyball-pending' },
      h('p', { text: `${teamName(m, p.winner)}得分。怎麼結束的？` }),
      h('div', { class: 'beach-volleyball-row', id: 'beach-volleyball-endtypes' },
        ...endTypeOptions(p.winner, st.serveTeam).map(o => h('button', { class: 'btn small', type: 'button', 'data-end': o, onclick: () => finish(o) }, o)),
        h('button', { class: 'btn small ghost', type: 'button', id: 'beach-volleyball-skip', onclick: () => finish(null) }, '不記')),
      h('div', { class: 'fields' }, pSel('receiver', '接發球的人'), pSel('attacker', '進攻的人'), listSel('akind', '攻擊方式', ATTACK_KINDS), listSel('adir', '攻擊方向', ATTACK_DIRS)),
      h('button', { class: 'btn ghost small', type: 'button', id: 'beach-volleyball-cancel-pending', onclick: () => { state.pending = null; renderScore(); } }, '取消這一分'));
  }
  function finish(endType) {
    const m = state.match, st = currentState(m);
    const f = { set: st.set, winner: state.pending.winner, endType };
    for (const [id, k] of [['receiver', 'receiver'], ['attacker', 'attacker'], ['akind', 'attackKind'], ['adir', 'attackDir']]) { const v = val(id); if (v) f[k] = v; }
    state.pending = null;
    commit(addRally(m, f));
  }
  function rallyList() {
    const m = state.match, tl = scoreTimeline(m);
    const bad = new Map(timelineIssues(m, tl).map(x => [x.id, x.msg]));
    const items = m.rallies.map((r, i) => {
      const d = tl[i];
      return h('li', { class: 'beach-volleyball-rally', 'data-id': r.id },
        h('span', { class: 'beach-volleyball-rally-score', text: d.scoreKnown ? `第 ${d.set} 局 ${d.scoreAfter.us}-${d.scoreAfter.opp}` : `第 ${d.set} 局` }),
        h('span', { text: ` ${r.kind === 'replay' ? '重打' : r.winner ? teamName(m, r.winner) + '得分' : '未記'}${r.endType ? '・' + r.endType : ''}${d.server ? '・發球 ' + playerName(m, d.server) : ''}` }),
        bad.has(r.id) ? h('span', { class: 'beach-volleyball-issue', text: ` 注意：${bad.get(r.id)}` }) : null,
        h('span', { class: 'beach-volleyball-rally-actions' },
          r.kind === 'replay' ? null : h('button', { class: 'btn small ghost', type: 'button', 'data-act': 'flip', 'aria-label': `${r.id} 的得分方對調`, onclick: () => commit(updateRally(m, r.id, { winner: r.winner === 'Us' ? 'Opp' : 'Us', endType: null })) }, '對調得分方'),
          h('button', { class: 'btn small ghost', type: 'button', 'data-act': 'insert', 'aria-label': `在 ${r.id} 前面插入一分`, onclick: () => commit(insertRally(m, i, { set: r.set, winner: 'Us' })) }, '前面插入'),
          h('button', { class: 'btn small ghost', type: 'button', 'data-act': 'delete', 'aria-label': `刪除 ${r.id}`, onclick: () => commit(deleteRally(m, r.id)) }, '刪除')));
    }).reverse();
    return h('ol', { class: 'beach-volleyball-list', id: 'beach-volleyball-list', reversed: true }, ...items);
  }
  function renderScore() {
    if (!state.match) return;
    put(scoreView,
      h('h2', { text: state.match.meta.title || '比賽記分' }),
      ...scoreLine(), setSetup(), rallyInput(),
      h('div', { class: 'beach-volleyball-row' },
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-undo', disabled: !state.undo.length, onclick: undo }, '復原'),
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-to-analysis', onclick: () => { renderAnalysis(); show('beach-volleyball-analysis'); } }, '看統計'),
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-csv', onclick: () => exportFile('csv') }, '匯出 CSV'),
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-json', onclick: () => exportFile('json') }, '匯出 JSON')),
      state.saveError ? h('p', { class: 'err', text: state.saveError }) : null,
      h('p', { class: 'fine', id: 'beach-volleyball-msg', text: state.lastMsg || '鍵盤：← 我方得分、→ 對方得分、Ctrl+Z 復原。' }),
      rallyList());
  }
  async function exportFile(kind) {
    const m = state.match;
    const base = (m.meta.title || 'beach-volleyball').replace(/[^\w\u4e00-\u9fff-]+/g, '_');
    const text = kind === 'csv' ? ralliesCsv(m) : matchJson(m);
    const r = await saveFile(ctx.getDownloads, `${base}.${kind}`, text, kind === 'csv' ? 'text/csv' : 'application/json', (msg) => { state.lastMsg = msg; });
    state.lastExport = { kind, result: r, length: text.length };
  }

  // ---------- 統計 ----------
  const pctTxt = (r) => (r && r.d ? `${Math.round(100 * r.p)}%（${r.n}/${r.d}）${r.small ? ' 樣本少' : ''}` : '—');
  const table = (head, rows) => h('table', { class: 'beach-volleyball-table' },
    h('thead', {}, h('tr', {}, ...head.map(x => h('th', { scope: 'col', text: x })))),
    h('tbody', {}, ...rows.map(r => h('tr', {}, ...r.map(c => h('td', { text: String(c) }))))));
  function renderAnalysis() {
    const m = state.match, s = computeStats(m, state.filter), pn = (p) => playerName(m, p), tn = (t) => teamName(m, t);
    const sets = [...new Set(scoreTimeline(m).map(d => d.set))];
    const players = [...m.meta.us.players, ...m.meta.opp.players].map(p => p.id);
    put(anaView,
      h('h2', { text: '統計' }),
      state.demo ? h('p', { class: 'notice', id: 'beach-volleyball-demo-note', text: '這是模擬資料，不是真的比賽。' }) : null,
      h('div', { class: 'beach-volleyball-row', id: 'beach-volleyball-filter' },
        h('select', { id: 'beach-volleyball-f-set', 'aria-label': '只看哪一局', onchange: (e) => { state.filter = { ...state.filter, set: e.target.value ? +e.target.value : undefined }; renderAnalysis(); } },
          h('option', { value: '' }, '全部局'), ...sets.map(n => h('option', { value: n, selected: state.filter.set === n }, `第 ${n} 局`))),
        h('label', { class: 'btn small' }, h('input', { type: 'checkbox', id: 'beach-volleyball-f-late', checked: !!state.filter.late, onchange: (e) => { state.filter = { ...state.filter, late: e.target.checked }; renderAnalysis(); } }), ' 只看局末 5 分')),
      h('section', { class: 'card', id: 'beach-volleyball-overview' }, h('h3', { text: '總覽' }),
        h('p', { text: `各局：${s.overview.setScores.map(x => `${x.us}-${x.opp}`).join('、') || '—'}｜回合 ${s.overview.rallies}｜平均時長 ${s.overview.avgDuration != null ? s.overview.avgDuration.toFixed(1) + ' 秒' : '—'}｜最長連續得分 ${tn('Us')} ${s.overview.longestRun.Us}、${tn('Opp')} ${s.overview.longestRun.Opp}` })),
      h('section', { class: 'card', id: 'beach-volleyball-sideout' }, h('h3', { text: '接發球輪得分率' }),
        table(['', '整隊', '各接發者'], ['Us', 'Opp'].map(t => [tn(t), pctTxt(s.sideout[t].team), Object.entries(s.sideout[t].byReceiver).map(([p, r]) => `${pn(p)} ${pctTxt(r)}`).join('；')]))),
      h('section', { class: 'card', id: 'beach-volleyball-break' }, h('h3', { text: '發球' }),
        table(['發球者', '發球數', '發球得分', '發球失誤', '每輪平均連得'], players.map(p => [pn(p), s.serve[p].serves, pctTxt(s.serve[p].aces), pctTxt(s.serve[p].errors), s.serve[p].avgPointsPerTurn != null ? s.serve[p].avgPointsPerTurn.toFixed(2) : '—'])),
        h('p', { text: `發球輪得分率（破發）：${tn('Us')} ${pctTxt(s.breakPt.Us.team)}；${tn('Opp')} ${pctTxt(s.breakPt.Opp.team)}` })),
      h('section', { class: 'card', id: 'beach-volleyball-target' }, h('h3', { text: '發球找誰' }),
        table(['發球方', '接發者', '接了幾球', '接發球輪得分率'], ['Us', 'Opp'].flatMap(t => Object.entries(s.targeting[t]).map(([p, x]) => [tn(t), pn(p), pctTxt(x.share), pctTxt(x.sideout)])))),
      h('section', { class: 'card', id: 'beach-volleyball-attack' }, h('h3', { text: '進攻' }),
        table(['球員', '次數', '得分', '失誤', '被攔', '效率'], players.map(p => { const a = s.attack[p]; return [pn(p), a.attempts, pctTxt(a.kills), pctTxt(a.errors), pctTxt(a.blocked), a.efficiency != null ? a.efficiency.toFixed(2) + (a.small ? ' 樣本少' : '') : '—']; }))),
      h('section', { class: 'card', id: 'beach-volleyball-sides' }, h('h3', { text: '哪一邊、局末、攔網' }),
        table(['我方在', '我方得分率'], Object.entries(s.sides).map(([k, r]) => [SIDE_NAME[k] ?? k, pctTxt(r)])),
        h('p', { text: `局末（任一方到局分前 5 分）我方得分率：${pctTxt(s.late)}；攔網得分：${tn('Us')} ${s.blocks.Us.n}、${tn('Opp')} ${s.blocks.Opp.n}` })),
      h('pre', { class: 'beach-volleyball-summary', id: 'beach-volleyball-summary', text: summaryText(m) }),
      h('div', { class: 'beach-volleyball-row' },
        state.demo ? null : h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-back-score', onclick: () => { renderScore(); show('beach-volleyball-score'); } }, '回到記分'),
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-csv2', onclick: () => exportFile('csv') }, '匯出 CSV'),
        h('button', { class: 'btn', type: 'button', id: 'beach-volleyball-json2', onclick: () => exportFile('json') }, '匯出 JSON')));
  }

  // 鍵盤：只在記分畫面看得到時有作用
  document.addEventListener('keydown', (e) => {
    if (scoreView.hidden || !state.match || ctx.currentSport?.() !== 'beach-volleyball') return;
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (state.pending || currentState(state.match).matchOver) return; // 比賽結束後，按鈕停用，方向鍵也不記
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); state.pending = { winner: e.key === 'ArrowLeft' ? 'Us' : 'Opp' }; renderScore(); }
  });

  return {
    state,
    renderHome,
    startFromFile() { ctx.homeError('沙灘排球的對著影片標記還在開發中，請先用「不用影片，直接記錄」。'); },
    startDemo() { openMatch(makeDemoMatch(), true); },
    onLeave() { state.pending = null; },
  };
}
