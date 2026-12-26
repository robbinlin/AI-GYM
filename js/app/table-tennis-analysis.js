// 桌球：分析頁（規格 6.3、6.4）。篩選（局、關鍵分、發球輪／接發輪、球員）、每個統計區塊、點數字看回合清單、匯出（JSON、兩份 CSV、文字摘要）。
// 所有比率同時寫分子與分母；分母小於 5 標「樣本少」。數字全部來自人工標記。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { saveFile } from './shared/share.js';
import { computeStats } from '../sports/table-tennis/stats.js';
import { ralliesCsv, shotsCsv, matchJson, summaryText } from '../sports/table-tennis/export.js';
import { gameScores, scoringOf } from '../sports/table-tennis/rules.js';
import { PHASES, TEAMS, TEAM_NAME, playersOf, isDoubles, STROKE_HAND_NAME, SHOT_BINS } from '../sports/table-tennis/vocab.js';
import { renderTable } from './table-tennis-table.js';
import { tableTennisLoad, NO_DISTANCE_NOTE, PRESS_SD } from '../sports/table-tennis/load.js';
import { summarySpec } from '../sports/table-tennis/overlay-data.js';
import { estEl } from './shared/estimate-view.js';
import { renderCard, cardBlob } from './shared/summary-card.js';
import { saveBlob } from './shared/share.js';
import { TT_COLORS } from './table-tennis-tag.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%` : '—');

/** o：{ ctx, onBack(), onTag(match) } → { el, open(match), close() } */
export function createAnalysisView(o) {
  const st = { match: null, filter: {}, picked: null };
  const el = h('section', { id: 'view-table-tennis-analysis', class: 'view table-tennis-view' });
  const nameOf = (code) => {
    const [team, player] = String(code).split('_');
    const t = team === 'Us' ? st.match.meta.us : st.match.meta.opp;
    return t.players.find(p => p.id === player)?.name || `${TEAM_NAME[team]} ${player}`;
  };
  /** 一個可以點的比率：點了列出分子的回合。 */
  const R = (r, label) => {
    if (!r) return h('span', { text: '—' });
    const b = h('button', { type: 'button', class: 'table-tennis-num' + (r.small ? ' table-tennis-small-n' : ''), 'data-ids': (r.ids || []).join(','), title: r.small ? '樣本少' : '',
      onclick: () => { st.picked = { label, ids: r.ids || [] }; renderPicked(); } }, `${pct(r)}`, h('small', { text: `（${r.n}/${r.d}）${r.small && r.d ? '樣本少' : ''}` }));
    return b;
  };
  const picked = h('div', { class: 'table-tennis-picked card', id: 'table-tennis-picked', hidden: true });
  function renderPicked() {
    picked.textContent = '';
    if (!st.picked) { picked.hidden = true; return; }
    picked.hidden = false;
    const set = new Set(st.picked.ids);
    const rs = st.match.rallies.filter(r => set.has(r.id));
    put(picked, h('div', { class: 'card-head' }, h('h3', { text: `${st.picked.label}：${rs.length} 個回合` }), h('button', { type: 'button', class: 'btn small', onclick: () => { st.picked = null; renderPicked(); } }, '關閉')),
      rs.length ? h('ul', { class: 'table-tennis-pickedlist' }, rs.map(r => h('li', {}, h('b', { class: 'mono', text: r.id }), ` 第 ${r.game} 局，${r.winner ? TEAM_NAME[r.winner] + '得分' : ''}${r.endType ? '，' + r.endType : ''}${r.errorReason ? '／' + r.errorReason : ''}${Number.isFinite(r.tStart) ? `，${r.tStart.toFixed(1)} 秒` : ''}`))) : h('p', { class: 'fine', text: '沒有回合。' }));
    picked.scrollIntoView?.({ block: 'nearest' });
  }
  function exportPanel() {
    const out = h('pre', { class: 'table-tennis-exporttext', hidden: true });
    const save = async (name, text, type) => {
      const r = await saveFile(o.ctx.getDownloads, name, text, type, (msg) => { out.hidden = false; out.textContent = `${msg}\n\n${text}`; });
      if (r === 'saved' || r === 'downloaded') { out.hidden = true; }
    };
    const base = (st.match.meta.title || 'table-tennis').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) + '_' + (st.match.meta.date || '');
    return h('div', { class: 'card table-tennis-export', id: 'table-tennis-export' }, h('h3', { text: '匯出' }),
      h('div', { class: 'table-tennis-ctlrow' },
        h('button', { type: 'button', class: 'btn small', 'data-x': 'json', onclick: () => save(`${base}.json`, matchJson(st.match), 'application/json') }, '紀錄檔（JSON）'),
        h('button', { type: 'button', class: 'btn small', 'data-x': 'rallies', onclick: () => save(`${base}_rallies.csv`, ralliesCsv(st.match), 'text/csv') }, '回合總表（CSV）'),
        h('button', { type: 'button', class: 'btn small', 'data-x': 'shots', onclick: () => save(`${base}_shots.csv`, shotsCsv(st.match), 'text/csv') }, '逐拍明細表（CSV）'),
        h('button', { type: 'button', class: 'btn small', 'data-x': 'summary', onclick: () => { out.hidden = false; out.textContent = summaryText(st.match); } }, '文字摘要')),
      h('p', { class: 'fine', text: 'CSV 是 UTF-8（開頭加 BOM，Excel 打得開中文）；第一列是欄位代碼。' }), out);
  }
  // ---------- 時間結構（運科規格 B.6）：估計 ±；沒有移動距離（寫明原因） ----------
  function loadPanel() {
    const L = tableTennisLoad(st.match);
    st.load = L;
    const el = (e, unit, d) => estEl(e, { unit, digits: d }) || h('span', { text: '—' });
    const tile = (k, label, e, unit, d) => h('div', { class: 'tile', 'data-k': k }, h('div', { class: 'k', text: label }), h('div', { class: e?.show ? 'v' : 'n' }, el(e, unit, d)));
    const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');
    return h('div', { class: 'card table-tennis-sec table-tennis-load', id: 'table-tennis-load' }, h('h3', { text: '時間結構（運科估計）' }),
      h('p', { class: 'notice table-tennis-nodist', id: 'table-tennis-nodist', text: NO_DISTANCE_NOTE }),
      h('div', { class: 'tiles', id: 'table-tennis-load-tiles' },
        tile('rally', '平均回合時長', L.rallyDur, '秒', 1), tile('rest', '平均回合間休息', L.restDur, '秒', 1), tile('ratio', '工作：休息（比值）', L.ratio, '', 2),
        tile('eff', '有效比賽時間比例', L.effectiveShare, '', 2), tile('dens', '回合密度', L.density, '回合／分', 1), tile('gap', '發球前準備時間', L.serveGap, '秒', 1),
        tile('spr', '平均拍數', L.shotsPerRally, '拍', 1), tile('rate', '擊球頻率（回合內）', L.shotRate, '拍／秒', 2)),
      h('p', { class: 'fine', id: 'table-tennis-load-note', text: L.hasTimes ? `${L.n} 個回合有開始與結束時間${L.untimed ? `，${L.untimed} 個沒有（不當成 0 秒、前後的休息也不算）` : ''}；判罰一分不算。時間是看影片按鍵記的，每個時刻 ± ${PRESS_SD} 秒，「估計」旁的 ± 由此傳遞而來；每一局分開算，局間休息不算。` : '這場比賽的回合沒有時間（不是用影片模式記的），所以時間結構不顯示；平均拍數照樣是量測。' }),
      table(['發球', '回合數', '有時間的', '時間合計（秒）', '平均（秒）'], [['我方發球輪', String(L.phase.Us.n), String(L.phase.Us.timed), f1(L.phase.Us.total), f1(L.phase.Us.mean)], ['我方接發輪', String(L.phase.Opp.n), String(L.phase.Opp.timed), f1(L.phase.Opp.total), f1(L.phase.Opp.mean)]], 'table-tennis-load-phase'),
      table(['拍數', '回合數', '有時間的', '時間合計（秒）', '平均（秒）'], L.bins.map(b => [b.id, String(b.n), String(b.timed), f1(b.total), f1(b.mean)]), 'table-tennis-load-bins'));
  }
  function cardPanel() {
    const msg = h('p', { class: 'fine', role: 'status', id: 'table-tennis-card-msg', hidden: true });
    const out = h('div', { id: 'table-tennis-card-out' });
    const make = async () => {
      msg.hidden = true; out.textContent = '';
      const canvas = renderCard(summarySpec(st.match, { colors: TT_COLORS, load: st.load || tableTennisLoad(st.match) }));
      const blob = await cardBlob(canvas);
      if (st.cardUrl) URL.revokeObjectURL(st.cardUrl);
      st.cardUrl = URL.createObjectURL(blob);
      const filename = `${(st.match.meta.title || 'table-tennis').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'table-tennis'}_summary.png`;
      st.card = { filename, width: canvas.width, height: canvas.height, size: blob.size };
      put(out, h('img', { src: st.cardUrl, alt: '總結卡預覽', class: 'table-tennis-card-img', id: 'table-tennis-card-img', width: String(canvas.width), height: String(canvas.height) }),
        h('div', { class: 'table-tennis-ctlrow' }, h('button', { type: 'button', class: 'btn small', id: 'table-tennis-card-download', onclick: async () => { const r = await saveBlob(o.ctx.getDownloads, filename, blob); msg.textContent = r === 'saved' ? `已存成 ${filename}` : r === 'declined' ? '沒有存檔。' : `已下載 ${filename}（1080×1350）`; msg.hidden = false; } }, '下載 PNG')));
    };
    return h('div', { class: 'card table-tennis-sec', id: 'table-tennis-card' }, h('h3', { text: '總結卡' }),
      h('p', { class: 'fine', text: '一張 1080×1350 的圖：各局比分、回合數、最長回合、每位球員的擊球與技術分布，以及如實的說明（數字來自人工標記；沒有移動距離）。' }),
      h('div', { class: 'table-tennis-ctlrow' }, h('button', { type: 'button', class: 'btn small', id: 'table-tennis-card-make', onclick: () => make().catch((e) => { console.error(e); msg.textContent = '總結卡產生失敗。'; msg.hidden = false; }) }, '產生總結卡')),
      msg, out);
  }
  function filters() {
    const m = st.match;
    const sc = scoringOf(m);
    const f = st.filter;
    const games = gameScores(m).map(g => g.game);
    const set = (patch) => { st.filter = { ...st.filter, ...patch }; render(); };
    const people = TEAMS.flatMap(t => playersOf(t, m.meta.discipline).map(p => `${t}_${p}`));
    return h('div', { class: 'card table-tennis-filters', id: 'table-tennis-filters' },
      h('label', { class: 'field inline' }, h('span', { text: '局' }), h('select', { id: 'table-tennis-f-game', onchange: (e) => set({ game: e.target.value ? Number(e.target.value) : null }) },
        h('option', { value: '' }, '全部'), games.map(g => h('option', { value: String(g), selected: f.game === g ? true : null }, `第 ${g} 局`)))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'table-tennis-f-key', checked: f.keyOnly ? true : null, onchange: (e) => set({ keyOnly: e.target.checked }) }), `只看關鍵分（≥ ${sc.keyPointFrom} 分）`),
      h('label', { class: 'field inline' }, h('span', { text: '發球' }), h('select', { id: 'table-tennis-f-serve', onchange: (e) => set({ serve: e.target.value || null }) },
        h('option', { value: '' }, '全部'), h('option', { value: 'Us', selected: f.serve === 'Us' ? true : null }, '我方發球輪'), h('option', { value: 'Opp', selected: f.serve === 'Opp' ? true : null }, '我方接發輪'))),
      h('label', { class: 'field inline' }, h('span', { text: '球員' }), h('select', { id: 'table-tennis-f-player', onchange: (e) => set({ player: e.target.value || null }) },
        h('option', { value: '' }, '全部'), people.map(c => h('option', { value: c, selected: f.player === c ? true : null }, nameOf(c))))));
  }
  const table = (head, rows, id) => h('div', { class: 'table-wrap' }, h('table', { class: 'table-tennis-stats', ...(id ? { id } : {}) },
    h('thead', {}, h('tr', {}, head.map(x => h('th', { text: x })))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))));
  const sec = (title, ...kids) => h('div', { class: 'card table-tennis-sec' }, h('h3', { text: title }), ...kids);

  function render() {
    const m = st.match;
    const s = computeStats(m, st.filter);
    el.textContent = '';
    put(el, h('div', { class: 'table-tennis-head' }, h('h2', { text: `分析：${m.meta.title || '比賽'}` }),
      h('div', { class: 'table-tennis-headacts' }, h('button', { type: 'button', class: 'btn small', id: 'table-tennis-back-tag', onclick: () => o.onTag?.(st.match) }, '回到標記'))));
    if (m.meta.demo) put(el, h('p', { class: 'notice', text: '這是模擬資料（示範比賽），不是真實比賽。' }));
    put(el, h('p', { class: 'fine', text: '以下數字全部來自人工標記；旋轉、落點、技術是標記者的判讀。分母小於 5 的比率標「樣本少」，點百分比可以看是哪些回合。' }));
    put(el, filters());
    const ov = s.overview;
    put(el, sec('總覽',
      h('div', { class: 'tiles', id: 'table-tennis-overview' },
        h('div', { class: 'tile' }, h('div', { class: 'k', text: '各局比分' }), h('div', { class: 'v', text: m.meta.edited ? '—' : ov.games.map(g => `${g.us}-${g.opp}`).join(' ') || '—' })),
        h('div', { class: 'tile' }, h('div', { class: 'k', text: '回合數' }), h('div', { class: 'v', 'data-k': 'rallies', text: String(ov.rallies) }), h('div', { class: 'n', text: `重發 ${ov.lets}` })),
        h('div', { class: 'tile' }, h('div', { class: 'k', text: '我方勝率' }), h('div', { class: 'v' }, R(ov.usWin, '我方得分的回合'))),
        h('div', { class: 'tile' }, h('div', { class: 'k', text: '平均／最長拍數' }), h('div', { class: 'v', text: `${ov.shots.avg != null ? ov.shots.avg.toFixed(1) : '—'}／${ov.shots.max ?? '—'}` })),
        h('div', { class: 'tile' }, h('div', { class: 'k', text: '平均／最長時長（秒）' }), h('div', { class: 'v', text: `${ov.duration.avg != null ? ov.duration.avg.toFixed(1) : '—'}／${ov.duration.max != null ? ov.duration.max.toFixed(1) : '—'}` }))),
      table(['得分來源', '次數'], Object.entries(ov.won).filter(([k]) => k !== 'total').map(([k, v]) => [k, String(v)])),
      table(['失分來源', '次數'], Object.entries(ov.lost).filter(([k]) => k !== 'total').map(([k, v]) => [k, String(v)]))));
    put(el, sec('回合長度', table(['拍數', '回合數', '我方勝率'], s.lengths.map(l => [l.id, String(l.count), R(l.usWin, `${l.id} 拍的我方得分回合`)]), 'table-tennis-lengths'),
      h('p', { class: 'fine', text: `區間：${SHOT_BINS.map(b => b.id).join('、')} 拍。` })));
    put(el, sec('三段法（發搶段／接搶段／相持段）',
      table(['段落', '我方得分／失分', '我方得分率', '我方使用率', '對方得分／失分', '對方得分率', '對方使用率'], PHASES.map(ph => [ph,
        `${s.phases.Us[ph].W}／${s.phases.Us[ph].L}`, R(s.phases.Us[ph].rate, `我方${ph}得分`), R(s.phases.Us[ph].usage, `我方${ph}的回合`),
        `${s.phases.Opp[ph].W}／${s.phases.Opp[ph].L}`, R(s.phases.Opp[ph].rate, `對方${ph}得分`), R(s.phases.Opp[ph].usage, `對方${ph}的回合`)]), 'table-tennis-phases'),
      h('p', { class: 'fine', text: `第 1、3 拍＝發搶段，第 2、4 拍＝接搶段，第 5 拍以後＝相持段。判罰與沒有逐拍資料的回合不分段（${s.unphased} 個）。` })));
    put(el, sec('發球',
      h('p', {}, '我方發球輪勝率 ', R(s.serve.win.Us, '我方發球輪得分'), '；這一輪第 1 球 ', R(s.serve.byServeNo[1], '我方第 1 球發球得分'), '、第 2 球 ', R(s.serve.byServeNo[2], '我方第 2 球發球得分')),
      h('p', {}, '發球直接得分 ', R(s.serve.direct, '發球直接得分'), '；發球失誤 ', R(s.serve.faults, '發球失誤'), '；第 3 拍搶攻比例 ', R(s.serve.third, '第 3 拍搶攻'), '，搶攻後勝率 ', R(s.serve.thirdWin, '搶攻後得分')),
      table(['發球者', '勝率'], Object.entries(s.serve.byServer).filter(([c]) => c.startsWith('Us')).map(([c, r]) => [nameOf(c), R(r, `${nameOf(c)}發球得分`)])),
      s.serve.types.length ? table(['旋轉（判讀）', '長短', '落點', '次數', '該回合勝率'], s.serve.types.map(t => [t.type, t.length, t.side, String(t.count), R(t.win, `${t.type}${t.length}${t.side}得分`)]), 'table-tennis-servetypes') : h('p', { class: 'fine', text: '沒有逐拍資料。' })));
    put(el, sec('接發球',
      h('p', {}, '我方接發輪勝率 ', R(s.receive.win, '接發輪得分'), '；接發失誤率 ', R(s.receive.errors, '接發失誤'), '；被搶攻率（對方第 3 拍進攻） ', R(s.receive.attacked, '被搶攻')),
      s.receive.types.length ? table(['接發技術', '次數', '該回合勝率'], s.receive.types.map(t => [t.type, String(t.count), R(t.win, `接發${t.type}得分`)])) : null));
    put(el, sec('技術（我方）', s.tech.Us.length ? table(['技術', '正反手', '次數', '得分的那一拍', '失誤'], s.tech.Us.map(t => [t.type, STROKE_HAND_NAME[t.hand] || '—', String(t.count), String(t.wins), String(t.errors)]), 'table-tennis-tech') : h('p', { class: 'fine', text: '沒有逐拍資料。' })));
    const tblUs = h('div'), tblOpp = h('div');
    const zc = (t) => Object.fromEntries(Object.entries(s.place[t].zones).map(([z, v]) => [z, v.count]));
    renderTable(tblUs, { counts: { Opp: zc('Us') }, small: true });
    renderTable(tblOpp, { counts: { Us: zc('Opp') }, small: true });
    put(el, sec('落點（次數）', h('div', { class: 'table-tennis-two' },
      h('div', {}, h('h4', { text: '我方擊球落在對方半桌' }), tblUs, table(['', '次數', '得分'], Object.entries(s.place.Us.sides).map(([k, v]) => [k, String(v.count), String(v.wins)])), h('p', { class: 'fine', text: `出界 ${s.place.Us.out}、下網 ${s.place.Us.net}` })),
      h('div', {}, h('h4', { text: '對方擊球落在我方半桌' }), tblOpp, table(['', '次數', '得分'], Object.entries(s.place.Opp.sides).map(([k, v]) => [k, String(v.count), String(v.wins)])), h('p', { class: 'fine', text: `出界 ${s.place.Opp.out}、下網 ${s.place.Opp.net}` }))),
      h('p', { class: 'fine', text: '正手位／反手位依接球者的持拍手換算；落點是人工標記。' })));
    put(el, sec('正反手', table(['球員', '正手比例', '正手得分／失誤', '反手得分／失誤'], Object.entries(s.hands).map(([c, v]) => [nameOf(c), R(v.fhShare, `${nameOf(c)}正手`), `${v.FH.wins}／${v.FH.errors}`, `${v.BH.wins}／${v.BH.errors}`]))));
    put(el, sec('關鍵分與連續得失分',
      h('p', {}, '關鍵分我方勝率 ', R(s.keyPoint.key.win, '關鍵分得分'), '（非受迫失誤 ', R(s.keyPoint.key.unforced, '關鍵分非受迫失誤'), '）；其他回合 ', R(s.keyPoint.other.win, '其他回合得分')),
      h('p', {}, '我方局點把握 ', R(s.keyPoint.gamePointUs, '我方局點得分'), '；賽末點 ', R(s.keyPoint.matchPointUs, '我方賽末點得分'), '；救回對方局點 ', R(s.keyPoint.gamePointOppSaved, '救回對方局點')),
      h('p', { text: `最長連得 ${s.streaks.win} 分、最長連失 ${s.streaks.loss} 分（每局分開算；沒有暫停資料）。` })));
    if (s.doubles) put(el, sec('雙打', table(['誰發給誰', '我方勝率'], Object.entries(s.doubles.combos).map(([k, r]) => [k.split('→').map(nameOf).join(' → '), R(r, k)])),
      table(['球員', '得分的那一拍', '失誤'], Object.entries(s.doubles.players).map(([c, v]) => [nameOf(c), String(v.wins), String(v.errors)]))));
    put(el, loadPanel(), cardPanel());
    put(el, picked, exportPanel());
    renderPicked();
    void isDoubles;
  }
  return { el, state: st, open(match) { st.match = match; st.filter = {}; st.picked = null; render(); }, close() {}, render };
}
