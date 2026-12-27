// 羽球分析頁（規格 7.4）：篩選、總覽、回合長度、回答教練問題的指標、落點九宮格、回合清單、匯出。
// 所有數字都來自 stats.js 的 computeStats；這裡只負責排版。比率一律顯示「百分比＋分子／分母」，
// 分母小於門檻時標「樣本少」；每個數字點下去會列出對應的回合，再點就回到標記畫面並跳到影片的那一刻。
// 指標的鍵（例如失分原因）不寫死，照 computeStats 回傳的物件逐一列出，核心增加類別時介面不用改。
import { GATES as BM_GATES } from '../sports/badminton/gates.js';
import { computeStats } from '../sports/badminton/stats.js';
import { deriveMatch } from '../sports/badminton/derive.js';
import { setScoreStr, serverInfoStr, isEdited } from '../sports/badminton/rules.js';
import { ralliesCsv, shotsCsv, shotsSciCsv, eventsCsv, matchJson, summaryText, RALLY_FIELDS, SHOT_FIELDS } from '../sports/badminton/export.js';
import { ZONES, ZONE_NAME, zoneToScreen, ROW_NAME } from '../sports/badminton/zones.js';
import { DEFAULTS, TEAM_NAME } from '../sports/badminton/vocab.js';
import { barChart } from './charts.js';
import { $, h, num, pct, frac, teamName, playerShort, clock, saveFile, PLAYER_COLOR } from './badminton-dom.js';
import { renderSummaryCard, cardBlob, cardFileName, saveBlob, canShareFile, shareFile } from './badminton-share-card.js';
import { exportButtonState } from './badminton-share-export.js';
import { badmintonLoad, BM_LOAD } from '../sports/badminton/load.js';
import { estEl } from './shared/estimate-view.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { sciSections } from './badminton-sci-view.js';

const ZONES_KEY = 'motionlab.badminton.loadZones';
function loadZones() {
  try { const o = JSON.parse(localStorage.getItem(ZONES_KEY) || 'null'); if (o && Array.isArray(o.zones) && o.zones.length === 3 && o.zones.every(Number.isFinite) && Number.isFinite(o.hsr)) return o; } catch { /* 讀不到 */ }
  return { zones: BM_LOAD.zones.slice(), hsr: BM_LOAD.hsr };
}

/** app：{ match, gotoRally(i), openReplay(i), getDownloads(), isDemo() } */
export function createAnalysis(app) {
  const A = { filter: { game: null, keyOnly: false, serve: null }, drill: null, st: null };
  const host = $('#bm-analysis-host');

  const M = () => app.match;
  const idToIndex = (id) => M().rallies.findIndex(r => r.id === id);

  /** 一個可點的比率。 */
  function ratioBtn(r, title) {
    if (!r) return h('span', { class: 'dim' }, '—');
    const b = h('button', { type: 'button', class: `bm-num${r.d ? '' : ' empty'}`, disabled: r.d ? null : true, onclick: () => drill(title, r.ids?.length ? r.ids : r.all, r.ids?.length ? `${frac(r)}（分子的回合）` : '') },
      h('b', {}, pct(r)), h('small', {}, frac(r)), r.d && r.small ? h('span', { class: 'bm-small' }, '樣本少') : null);
    return b;
  }
  /** 一個可點的次數（ids：回合 id 清單）。 */
  function countBtn(n, ids, title) {
    return h('button', { type: 'button', class: `bm-num${n ? '' : ' empty'}`, disabled: n && ids?.length ? null : true, onclick: () => drill(title, ids) }, h('b', {}, String(n ?? 0)));
  }
  function table(head, rows, cls = '') {
    const t = h('table', { class: `bm-table ${cls}` }, h('thead', {}, h('tr', {}, ...head.map(x => h('th', {}, x)))), h('tbody', {}, ...rows.map(r => h('tr', {}, ...r.map(c => h('td', {}, c ?? '—'))))));
    return h('div', { class: 'table-wrap' }, t);
  }
  const SEC_ID = { 總覽: 'overview', 回合長度: 'lengths', 教練問題: 'coach', 球種與方向: 'shots', 落點分布: 'landing', 球員與節奏: 'players', 移動: 'move', 外部負荷: 'load', 爆發力代理: 'force', 跳躍: 'jumps', 每局移動: 'movepr', 負荷摘要: 'loadsum', 分享: 'share', 匯出: 'export' };
  const section = (title, sub, ...kids) => h('section', { class: 'card bm-sec', id: `bm-sec-${SEC_ID[title] || 'x'}` }, h('div', { class: 'card-head' }, h('h2', {}, title), sub ? h('span', { class: 'sub' }, sub) : null), ...kids);

  // ---------- 回合清單（點數字之後） ----------
  function drill(title, ids, sub = '') {
    A.drill = { title, ids: [...new Set(ids || [])], sub };
    renderDrill();
    $('#bm-drill').focus?.();
  }
  function renderDrill() {
    const box = $('#bm-drill');
    box.textContent = '';
    box.hidden = !A.drill;
    if (!A.drill) return;
    const m = M(), dm = deriveMatch(m);
    box.append(h('div', { class: 'card-head' }, h('h2', {}, A.drill.title), h('span', { class: 'sub' }, `${A.drill.ids.length} 回合${A.drill.sub ? '・' + A.drill.sub : ''}`),
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => { A.drill = null; renderDrill(); } }, '關閉')));
    const ul = h('ul', { class: 'bm-drill-list' });
    for (const id of A.drill.ids) {
      const i = idToIndex(id); if (i < 0) continue;
      const d = dm[i], r = m.rallies[i];
      ul.append(h('li', { 'data-id': id },
        h('button', { type: 'button', class: 'bm-drill-row', title: '到標記畫面看這一回合', onclick: () => app.gotoRally(i) },
          h('b', { class: 'mono' }, id), h('span', { class: 'mono' }, setScoreStr(d.tl)), h('span', { class: 'mono dim' }, serverInfoStr(d.tl)),
          h('span', {}, `${d.total ?? '—'} 拍`), h('span', { class: d.winner.v === 'Us' ? 'us' : 'opp' }, d.winner.v === 'Us' ? '得分' : d.winner.v === 'Opp' ? '失分' : '—'),
          h('span', { class: 'dim' }, [d.endType.v, d.errorReason.v, d.pattern.v].filter(Boolean).join('・')),
          Number.isFinite(r.tStart ?? r.shots[0]?.t) ? h('span', { class: 'mono dim' }, clock(r.tStart ?? r.shots[0]?.t)) : null),
        r.shots.length ? h('button', { type: 'button', class: 'btn small', 'data-act': 'replay', onclick: () => app.openReplay(i) }, '3D') : null));
    }
    box.append(ul);
  }

  // ---------- 篩選 ----------
  function filterBar(st) {
    const f = A.filter;
    const chip = (label, on, fn, attr) => h('button', { type: 'button', class: `chip${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', ...attr, onclick: () => { fn(); render(); } }, label);
    const games = computeStats(M(), {}).overview.games;
    return h('div', { class: 'card bm-filters', role: 'group', 'aria-label': '篩選' },
      h('div', { class: 'chips' }, h('span', { class: 'bm-label' }, '局'),
        chip('全部', f.game == null, () => { f.game = null; }, { 'data-filter': 'game-all' }),
        ...games.map(g => chip(`第 ${g.game} 局`, f.game === g.game, () => { f.game = g.game; }, { 'data-filter': `game-${g.game}` }))),
      // 精華剪輯：比分未記錄，沒有關鍵分可以篩（不顯示「只看關鍵分」，免得選了之後什麼都沒有）
      isEdited(M())
        ? h('div', { class: 'chips' }, h('span', { class: 'bm-label' }, '比分'), h('span', { class: 'fine', id: 'bm-filter-key-na' }, '精華剪輯：比分未記錄，沒有關鍵分可以篩選'))
        : h('div', { class: 'chips' }, h('span', { class: 'bm-label' }, '比分'),
          chip('全部', !f.keyOnly, () => { f.keyOnly = false; }, { 'data-filter': 'key-all' }),
          chip(`只看關鍵分（${M().meta.scoring.keyPointFrom} 分起）`, f.keyOnly, () => { f.keyOnly = true; }, { 'data-filter': 'key-only' })),
      h('div', { class: 'chips' }, h('span', { class: 'bm-label' }, '發球'),
        chip('全部', !f.serve, () => { f.serve = null; }, { 'data-filter': 'serve-all' }),
        chip('我方發球局', f.serve === 'Us', () => { f.serve = 'Us'; }, { 'data-filter': 'serve-us' }),
        chip('我方接發局', f.serve === 'Opp', () => { f.serve = 'Opp'; }, { 'data-filter': 'serve-opp' })),
      h('p', { class: 'fine', id: 'bm-filter-count' }, `目前納入 ${st.overview.rallies} 個已記完的回合。`));
  }

  // ---------- 各區塊 ----------
  function overview(st, dm) {
    const o = st.overview, m = M();
    const set = new Set(st.rallyIds);
    const rows = dm.filter(d => set.has(d.id));
    const tiles = h('div', { class: 'tiles' },
      // 精華剪輯（known＝false）：比分未記錄，不顯示假的 0:0
      ...o.games.map(g => (g.known === false
        ? h('div', { class: 'tile open bm-game-unknown' }, h('div', { class: 'k' }, `第 ${g.game} 局`), h('div', { class: 'v' }, h('small', {}, '比分未知（精華剪輯）')))
        : h('div', { class: `tile${g.complete ? '' : ' open'}` }, h('div', { class: 'k' }, `第 ${g.game} 局${g.complete ? '' : '（進行中）'}`), h('div', { class: 'v' }, `${g.us}`, h('small', {}, ':'), `${g.opp}`)))),
      h('div', { class: 'tile' }, h('div', { class: 'k' }, '回合數'), h('div', { class: 'v' }, countBtn(o.rallies, st.rallyIds, '全部回合'))),
      h('div', { class: 'tile' }, h('div', { class: 'k' }, '平均拍數'), h('div', { class: 'v' }, num(o.shots.avg, 1), h('small', {}, `最長 ${o.shots.max ?? '—'}`))),
      h('div', { class: 'tile' }, h('div', { class: 'k' }, '平均回合時長'), h('div', { class: 'v' }, o.duration.avg != null ? num(o.duration.avg, 1) : '—', h('small', {}, o.duration.max != null ? `秒・最長 ${num(o.duration.max, 1)}` : '沒有時間資料'))));
    // 得失分來源：分類的名稱照 computeStats 回傳的鍵
    const src = (obj, winner, title) => {
      const keys = Object.keys(obj).filter(k => k !== 'total');
      const map = { 主動得分: '主動得分', 對方受迫失誤: '受迫失誤', 對方非受迫失誤: '非受迫失誤', 對方主動得分: '主動得分', 我方受迫失誤: '受迫失誤', 我方非受迫失誤: '非受迫失誤' };
      const idsOf = (k) => rows.filter(d => d.winner.v === winner && (map[k] ? d.endType.v === map[k] : !d.endType.v)).map(d => d.id);
      const box = h('div', { class: 'bm-src-box' }, h('h3', {}, `${title}（${obj.total}）`));
      const chartHost = h('div', { class: 'bm-chart' });
      box.append(chartHost, table(['來源', '回合'], keys.map(k => [k, countBtn(obj[k], idsOf(k), `${title}：${k}`)])));
      requestAnimationFrame(() => barChart(chartHost, { height: 150, items: keys.map(k => ({ label: k.replace(/(失誤|得分)$/, '').replace(/^(.{2})$/, '$1') || k, tipTitle: k, value: obj[k] })), fmt: (v) => String(v), unit: '分', color: winner === 'Us' ? undefined : getComputedStyle(document.documentElement).getPropertyValue('--s1').trim(), onPick: (i) => drill(`${title}：${keys[i]}`, idsOf(keys[i])) }));
      return box;
    };
    return section('總覽', `${teamName(m, 'Us')} 對 ${teamName(m, 'Opp')}`, tiles, h('div', { class: 'bm-two' }, src(o.won, 'Us', '我方得分'), src(o.lost, 'Opp', '我方失分')));
  }

  function lengths(st) {
    const chartHost = h('div', { class: 'bm-chart' });
    requestAnimationFrame(() => barChart(chartHost, { height: 160, items: st.bins.map(b => ({ label: `${b.id} 拍`, value: b.rallies, note: `我方勝率 ${pct(b.win)}（${frac(b.win)}）` })), fmt: (v) => String(v), unit: '回合', onPick: (i) => drill(`${st.bins[i].id} 拍的回合`, st.bins[i].win.all) }));
    return section('回合長度', '拍數區間', chartHost,
      table(['拍數', '回合', '我方勝率'], st.bins.map(b => [`${b.id}`, countBtn(b.rallies, b.win.all, `${b.id} 拍的回合`), ratioBtn(b.win, `${b.id} 拍：我方得分的回合`)])));
  }

  function coach(st) {
    const m = M();
    const rows = [
      ['我方發球局勝率', ratioBtn(st.serveWin.Us, '我方發球局：得分的回合'), '發球方是我方時，我方得分的比例'],
      ['我方接發局勝率', ratioBtn(st.serveWin.Opp, '我方接發局：得分的回合'), '發球方是對方時，我方得分的比例'],
      ['關鍵分勝率', ratioBtn(st.keyPoint.key.win, '關鍵分：得分的回合'), `非關鍵分 ${pct(st.keyPoint.other.win)}（${frac(st.keyPoint.other.win)}）`],
      ['關鍵分我方非受迫失誤率', ratioBtn(st.keyPoint.key.ue, '關鍵分：我方非受迫失誤'), `非關鍵分 ${pct(st.keyPoint.other.ue)}（${frac(st.keyPoint.other.ue)}）`],
      [`多拍（≥ ${st.afterLong.threshold} 拍）後下一分的我方非受迫失誤率`, ratioBtn(st.afterLong.after.ue, '多拍後下一分：我方非受迫失誤'), `其他回合 ${pct(st.afterLong.other.ue)}（${frac(st.afterLong.other.ue)}）`],
      ['重殺直接得分率', ratioBtn(st.smash, '重殺直接得分'), '我方重殺是「得分的那一拍」的比例'],
      ['點殺／劈吊／滑板的助攻率', ratioBtn(st.assist, '點殺／劈吊／滑板之後我方下一拍得分'), '打出之後，我方下一次擊球就是得分的那一拍'],
    ];
    if (st.setupDirect) rows.push(['點殺／劈吊／滑板本身或逼出對方失誤', ratioBtn(st.setupDirect, '點殺／劈吊／滑板直接或逼出失誤得分'), '參考用，不算在助攻率裡']);
    const t = table(['指標', '數值', '說明'], rows, 'bm-coach');
    // 各球員×站位
    const bySrv = (obj, title) => Object.entries(obj).map(([k, r]) => [k.replace('_', ' ') + '區', ratioBtn(r, `${title} ${k}：得分的回合`)]);
    const srv = h('div', { class: 'bm-two' },
      h('div', {}, h('h3', {}, '我方發球：發球者與站位'), table(['發球者', '勝率'], bySrv(st.byServer.serve, '我方發球'))),
      h('div', {}, h('h3', {}, '我方接發：接發者與站位'), table(['接發者', '勝率'], bySrv(st.byServer.receive, '我方接發'))));
    const reasons = (obj, title, label = (k) => k) => table([title, '次數／失分'], Object.entries(obj).sort((a, b) => b[1].n - a[1].n).map(([k, r]) => [label(k), ratioBtn(r, `${title}：${label(k)}`)]));
    // 對方打得好的失分不是誰的責任：在責任人表裡標清楚，不要看起來像一位球員
    const kpLabel = (k) => (k === '對方主動得分' ? '（對方主動得分，不計責任）' : k === '未填' ? '（未填）' : k === 'AB配合' ? 'AB 配合' : `${k}（${playerShort(m, 'Us', k)}）`.replace(`${k}（${k}）`, k));
    const lost = h('div', { class: 'bm-two' }, h('div', {}, h('h3', {}, '失分原因'), reasons(st.errorReasons, '失分原因')),
      st.keyPlayers ? h('div', {}, h('h3', {}, '關鍵責任人'), reasons(st.keyPlayers, '責任人', kpLabel)) : null);
    return section('教練問題', '人工標記的統計', t, srv, lost);
  }

  function shotsSec(st, dm) {
    const m = M();
    const set = new Set(st.rallyIds);
    const rowsOf = dm.filter(d => set.has(d.id));
    const idsWith = (team, fn) => rowsOf.filter(d => d.shots.some(s => s.team === team && fn(s))).map(d => d.id);
    const typeTable = (team) => {
      const o = st.byType[team] || {};
      return table(['球種', '次數', '直接得分', '失誤'], Object.entries(o).sort((a, b) => b[1].count - a[1].count).map(([k, v]) => [k,
        countBtn(v.count, idsWith(team, s => (s.type || '未填') === k), `${TEAM_NAME[team]}的${k}`), String(v.win), String(v.err)]));
    };
    const dirTable = (team) => {
      const o = st.direction[team];
      return table(['方向', '次數', '得分那一拍'], Object.keys(o.counts).map(k => [k, countBtn(o.counts[k], idsWith(team, s => s.direction === k), `${TEAM_NAME[team]}${k}球`), String(o.winning[k])]));
    };
    return section('球種與方向', '只算有逐拍的回合',
      h('div', { class: 'bm-two' }, h('div', {}, h('h3', {}, `${teamName(m, 'Us')}的球種`), typeTable('Us')), h('div', {}, h('h3', {}, `${teamName(m, 'Opp')}的球種`), typeTable('Opp'))),
      h('div', { class: 'bm-two' }, h('div', {}, h('h3', {}, `${teamName(m, 'Us')}的球路方向`), dirTable('Us')), h('div', {}, h('h3', {}, `${teamName(m, 'Opp')}的球路方向`), dirTable('Opp'))),
      h('p', { class: 'fine' }, '「直接得分」與「得分那一拍」：球落在界內得分的最後一拍；對方受迫失誤時，算逼出失誤的那一拍；對方非受迫失誤不算誰打出來的。'));
  }

  /** 落點九宮格：一個半場，數字＋深淺；畫面方向和標記用的球場圖一致（對方在上）。 */
  function heat(team, data, dm, set) {
    const recv = team === 'Us' ? 'Opp' : 'Us';
    const max = Math.max(1, ...ZONES.map(z => data.zones[z].count));
    const g = h('div', { class: `bm-heat ${recv === 'Opp' ? 'top' : 'bottom'}`, 'data-team': team });
    const cells = [];
    for (const z of ZONES) {
      const { r, c } = zoneToScreen(recv, z), cell = data.zones[z];
      const ids = dm.filter(d => set.has(d.id) && d.shots.some(s => s.team === team && s.endZone === z)).map(d => d.id);
      cells.push({ r: recv === 'Opp' ? r : r - 3, c, el: h('button', { type: 'button', class: 'bm-heat-cell', 'data-zone': String(z), style: `--a:${(cell.count / max).toFixed(3)}`, disabled: cell.count ? null : true, onclick: () => drill(`${TEAM_NAME[team]}打到 ${z} 區（${ZONE_NAME[z]}）`, ids), title: `${z} ${ZONE_NAME[z]}` },
        h('b', {}, String(cell.count)), h('small', {}, `${z}・得分 ${cell.win}`)) });
    }
    cells.sort((a, b) => a.r - b.r || a.c - b.c).forEach(x => g.append(x.el));
    return h('div', { class: 'bm-heat-wrap' }, h('h3', {}, `${TEAM_NAME[team]}擊球的落點（${TEAM_NAME[recv]}半場）`), g, h('p', { class: 'fine' }, `出界 ${data.OUT}・掛網 ${data.NET}。格子的方向和標記畫面的球場圖一樣（對方在上）。`));
  }

  function landingSec(st, dm) {
    const set = new Set(st.rallyIds);
    return section('落點分布', '九宮格，數字是次數', h('div', { class: 'bm-two' }, heat('Us', st.landing.Us, dm, set), heat('Opp', st.landing.Opp, dm, set)));
  }

  function playersSec(st) {
    const m = M();
    const name = (code) => { const [t, p] = code.split('_'); return `${t === 'Us' ? '我方' : '對方'} ${p}${playerShort(m, t, p) !== p ? `（${playerShort(m, t, p)}）` : ''}`; };
    const fb = table(['球員', ...ROW_NAME], Object.entries(st.frontBack).map(([code, v]) => [name(code), ratioBtn(v.front, `${name(code)} 前排擊球`), ratioBtn(v.mid, `${name(code)} 中排擊球`), ratioBtn(v.back, `${name(code)} 後排擊球`)]));
    const kids = [h('h3', {}, '前後場比例（擊球起點）'), fb];
    if (st.targeted) {
      kids.push(h('h3', {}, `被針對：同一人連續擊球 ≥ ${DEFAULTS.targetedRun} 拍`));
      kids.push(table(['球員', '發生的回合', '最長連續', '佔該隊擊球'], Object.entries(st.targeted).map(([code, v]) => [name(code), countBtn(v.rallies, v.ids, `${name(code)} 被連續調動的回合`), String(v.maxRun), ratioBtn(v.share, `${name(code)} 的擊球`)])));
    }
    // 失去主動權的那一拍
    const li = st.lostInitiative;
    const keys = Object.keys(li.dist).map(Number).sort((a, b) => a - b);
    const chartHost = h('div', { class: 'bm-chart' });
    if (keys.length) requestAnimationFrame(() => barChart(chartHost, { height: 150, items: keys.map(k => ({ label: `第${k}拍`, value: li.dist[k] })), fmt: (v) => String(v), unit: '回合', onPick: (i) => drill(`我方第 ${keys[i]} 拍開始被動的失分回合`, li.ids[keys[i]]) }));
    kids.push(h('h3', {}, '失去主動權的那一拍'), h('p', { class: 'fine' }, `我方失分、有逐拍的 ${li.rallies} 個回合裡，我方第一次「被動」是第幾拍；${li.none} 個回合我方沒有被動過。`), chartHost);
    const tr = st.transitions;
    kids.push(h('h3', {}, '攻守轉換（每回合平均）'), table(['回合', '平均', '回合數'], [['全部', num(tr.all.avg, 2), String(tr.all.n)], ['我方得分', num(tr.won.avg, 2), String(tr.won.n)], ['我方失分', num(tr.lost.avg, 2), String(tr.lost.n)]]));
    return section('球員與節奏', st.doubles ? '雙打' : '單打（略去隊形與被針對）', ...kids);
  }

  // ---------- 移動（自動分析量到的球員位置，規格 11.5 第 6 項）----------
  function moveSec(st) {
    const m = M(), mv = st.movement;
    const ORDER = ['Us_A', 'Us_B', 'Opp_1', 'Opp_2'];
    const codes = Object.keys(mv.players).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    const name = (code) => { const [t, p] = code.split('_'); return `${t === 'Us' ? '我方' : '對方'} ${p}${playerShort(m, t, p) !== p ? `（${playerShort(m, t, p)}）` : ''}`; };
    const rows = codes.map(code => { const v = mv.players[code]; return [name(code), v.time > 0 ? `${num(v.distance, 0)} m` : '—', v.time > 0 ? `${num(v.time, 0)} 秒` : '—', num(v.avgSpeed, 2), num(v.maxSpeed, 2)]; });
    const heats = codes.map(code => {
      const v = mv.players[code], team = code.split('_')[0];
      const max = Math.max(1e-9, ...ZONES.map(z => v.heat[z] || 0));
      const cells = ZONES.map(z => { const { r, c } = zoneToScreen(team, z); const a = v.heat[z] || 0;
        return { r, c, el: h('div', { class: 'bm-heat-cell', 'data-zone': String(z), style: `--a:${(a / max).toFixed(3)}`, title: `${z} ${ZONE_NAME[z]}` }, h('b', {}, v.heatN ? `${Math.round(a * 100)}%` : '—'), h('small', {}, String(z))) }; });
      const g = h('div', { class: `bm-heat ${team === 'Opp' ? 'top' : 'bottom'}`, 'data-team': team === 'Us' ? 'Opp' : 'Us' });
      cells.sort((a, b) => a.r - b.r || a.c - b.c).forEach(x => g.append(x.el));
      return h('div', { class: 'bm-heat-wrap', 'data-code': code }, h('h3', {}, name(code)), g);
    });
    return section('移動', '自動分析量到的球員位置', 
      table(['球員', '移動距離', '量到的時間', '平均速度（m/s）', '最高速度（m/s）'], rows, 'bm-move-table'),
      h('h3', {}, '站位熱區（在自己半場各區停留的時間比例）'),
      h('div', { class: 'bm-move-heat' }, ...heats),
      h('p', { class: 'fine' }, `只算回合進行中、主鏡頭畫面、信心高的位置（${mv.rallies} 個回合）。距離與速度是腳點在地面上的移動，經過平滑；球員被擋住或量不到的時段不算。九宮格的方向和標記畫面的球場圖一樣（對方在上）。`));
  }

  // ---------- 外部負荷（運科規格 B.5）：估計 ±；人工標記的比賽只有時間類 ----------
  function loadSec(st) {
    const m = M();
    A.zones ||= loadZones();
    const L = badmintonLoad(m, { zones: A.zones.zones, hsr: A.zones.hsr, rallyIds: st.rallyIds });
    A.load = L;
    // 真的是 0 的估計值（沒有落在這一區、幾乎沒有移動）不寫「0 ± 0（估計）」：± 0 讀起來像很確定
    const zero = (e, unit, txt) => (e?.show && e.level === 'estimate' && e.value === 0 ? h('span', { class: 'est est-zero', 'data-zero': '1' }, `0${unit ? ` ${unit}` : ''}`, h('span', { class: 'fine' }, `（${txt}）`)) : null);
    const el = (e, unit, digits = 0, errDigits = digits, zeroTxt = '幾乎沒有移動') => zero(e, unit, zeroTxt) || estEl(e, { unit, digits, errDigits }) || h('span', { class: 'dim' }, '—');
    const ORDER = ['Us_A', 'Us_B', 'Opp_1', 'Opp_2'];
    const name = (code) => { const [t, p] = code.split('_'); return `${t === 'Us' ? '我方' : '對方'} ${p}${playerShort(m, t, p) !== p ? `（${playerShort(m, t, p)}）` : ''}`; };
    const kids = [h('p', { class: 'fine' }, '運科用的估計值：「估計」旁的 ± 是 1 個標準差（由誤差傳遞算出），點「公式」看算法與輸入。球員位置與自動找的回合是自動分析的建議值，沒有和穿戴式裝置或其他設備比對過。跟著上面的篩選（局、關鍵分、發球輪）一起變。')];
    // 不顯示的（估不準、缺輸入）把原因放在小字，不用大字
    const W = L.workRest, tile = (k, e, unit, d, sub, extra = null) => h('div', { class: 'tile', 'data-k': k }, h('div', { class: 'k' }, sub), e?.show ? h('div', { class: 'v' }, el(e, unit, d)) : h('div', { class: 'n' }, el(e, unit, d)), extra);
    kids.push(h('h3', {}, '回合的工作與休息'), h('div', { class: 'tiles', id: 'bm-load-wr' },
      tile('work', W.work, '秒', 1, '回合時間合計'), tile('rest', W.rest, '秒', 1, '回合間休息合計'), tile('ratio', W.ratio, '', 2, '工作：休息（比值）'),
      tile('eff', W.effectiveShare, '', 2, '有效比賽時間比例'), tile('dens', W.density, '回合／分', 1, '回合密度'),
      tile('rate', L.shotRate.value, '拍／秒', 2, '擊球頻率（回合內）', L.shotRate.suggested ? h('div', { class: 'n' }, h('span', { class: 'bm-src suggest' }, '建議'), ' 自動分析的拍數') : null)),
      h('p', { class: 'fine', id: 'bm-load-wr-note' }, `${W.n} 個回合有開始與結束時間${W.untimed ? `，${W.untimed} 個沒有（不當成 0 秒，它前後的休息也不算）` : ''}；每一局分開算、局間休息不算。${W.filtered ? '選到的回合之間夾著沒選到（篩選掉或還沒記完）的回合：休息只算前後相鄰、兩個都選到的回合之間，有效比賽時間比例與回合密度不算。' : ''}${W.level === 'measure' ? '回合邊界是人工標記的（量測）。' : '回合邊界是自動分析找的，每個邊界 ±0.5 秒（估計）。'}${W.edited ? '精華剪輯：回合之間不連續，不算休息。' : ''}`));
    if (!L.has) {
      kids.push(h('p', { class: 'fine', id: 'bm-load-nodist' }, '這場比賽沒有自動分析的球員位置，所以只有時間類的數字；移動距離、高速移動、搭檔間距要用「自動分析影片」才有。'));
      return section('外部負荷', '時間結構', ...kids);
    }
    const ps = L.players.slice().sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code));
    // 高速移動次數的閘門是隱藏時（第 1 輪審查第 5 項），整欄不出現
    const withHsr = ps.some(p => p.hsr.level !== 'hidden');
    const rows = ps.map(p => h('tr', { 'data-code': p.code, 'data-total': String(p.inTotal) },
      h('td', {}, h('i', { class: 'bm-live-dot', style: { background: PLAYER_COLOR[p.code] } }), name(p.code)),
      h('td', { 'data-k': 'dist' }, el(p.dist, 'm', 0, 1)),
      h('td', { 'data-k': 'far' }, p.distFar ? h('span', {}, el(p.distFar, 'm', 0, 1), h('span', { class: 'bm-small', title: '遠端：位置誤差大、距離偏高，不列入全隊加總' }, '信心低')) : h('span', { class: 'dim' }, '—')),
      withHsr ? h('td', { 'data-k': 'hsr' }, p.hsr.level === 'hidden' ? h('span', { class: 'dim' }, '不顯示') : el(p.hsr, '次', 0, 1)) : null,
      h('td', { 'data-k': 'perRally' }, el(p.distPerRally, 'm', 1)),
      h('td', { 'data-k': 'perShot' }, el(p.distPerShot, 'm', 2)),
      h('td', { 'data-k': 'cover' }, el(p.cover, 'm²', 1))));
    const teamRow = (team) => h('tr', { 'data-team': team, class: 'bm-load-team' }, h('td', {}, h('b', {}, `${teamName(m, team)} 加總（近端）`)), h('td', { 'data-k': 'dist' }, el(L.teams[team].dist, 'm', 0, 1)), h('td', {}, ''), withHsr ? h('td', {}, '') : null, h('td', {}, ''), h('td', {}, ''), h('td', {}, ''));
    kids.push(h('h3', {}, '每位球員'), h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-load-table' },
      h('thead', {}, h('tr', {}, ...['球員', '移動（近端）', '遠端時段', ...(withHsr ? [`高速移動（≥ ${fmtNum(L.opts.hsr, 1)} m/s）`] : []), '每回合', '每拍', '涵蓋面積'].map(x => h('th', {}, x)))),
      h('tbody', {}, ...rows, teamRow('Us'), teamRow('Opp')))),
    h('p', { class: 'fine' }, '每一刻依換邊判斷誰在近端（靠鏡頭的半場）。遠端時段的位置誤差可到 1 m 以上、距離會偏高：照樣列出但標信心低，不列入全隊加總。只算回合進行中、主鏡頭畫面、信心高的位置。'));
    if (L.partner) {
      const pr = ['Us', 'Opp'].map(t => L.partner[t] ? h('tr', { 'data-team': t }, h('td', {}, teamName(m, t)), h('td', { 'data-k': 'gap' }, el(L.partner[t].gap, 'm', 1)), h('td', { 'data-k': 'fb' }, el(L.partner[t].frontBack, '', 2))) : null).filter(Boolean);
      kids.push(h('h3', {}, '雙打站位'), h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-load-partner' }, h('thead', {}, h('tr', {}, ...['隊', '兩人間距（中位數）', '前後站位的時間比例'].map(x => h('th', {}, x)))), h('tbody', {}, ...pr))),
        h('p', { class: 'fine' }, '前後站位＝兩人縱向差大於橫向差的時間；其餘是左右站位。只算兩人都在近端半場的時刻。'));
    }
    const zh = ['球員', ...ps[0].zones.map(z => `${fmtNum(z.from, 1)}${Number.isFinite(z.to) ? `–${fmtNum(z.to, 1)}` : ' 以上'} m/s`)];
    const zr = ps.filter(p => p.dist.show).map(p => h('tr', {}, h('td', {}, name(p.code)), ...p.zones.map(z => h('td', {}, el(z.time, '秒', 1, 1, '沒有落在這一區'), ' ', z.time.value === 0 ? null : el(z.distance, 'm', 0)))));
    const inp = (k, v, lbl) => h('label', { class: 'field' }, h('span', {}, lbl), h('input', { type: 'number', step: '0.1', min: '0.2', max: '10', value: String(v), 'data-k': k, inputmode: 'decimal' }));
    const zmsg = h('p', { class: 'fine', role: 'status', id: 'bm-load-zmsg' });
    const form = h('form', { class: 'fields', id: 'bm-load-zones' }, inp('z0', A.zones.zones[0], '第 1 區上限'), inp('z1', A.zones.zones[1], '第 2 區上限'), inp('z2', A.zones.zones[2], '第 3 區上限'), BM_GATES.hsr === 'hidden' ? null : inp('hsr', A.zones.hsr, '高速門檻'),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn small' }, '套用'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { A.zones = { zones: BM_LOAD.zones.slice(), hsr: BM_LOAD.hsr }; try { localStorage.removeItem(ZONES_KEY); } catch { /* 不能存 */ } render(); } }, '回到預設')));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = (k) => parseFloat(form.querySelector(`[data-k="${k}"]`).value);
      const z = [v('z0'), v('z1'), v('z2')], hs = form.querySelector('[data-k="hsr"]') ? v('hsr') : A.zones.hsr;
      if (!z.every(x => x > 0) || !(z[0] < z[1] && z[1] < z[2]) || !(hs > 0)) { zmsg.textContent = '門檻要是正數，而且由小到大。'; return; }
      A.zones = { zones: z, hsr: hs };
      try { localStorage.setItem(ZONES_KEY, JSON.stringify(A.zones)); } catch { /* 不能存 */ }
      render();
    });
    kids.push(h('details', { class: 'bm-load-zones' }, h('summary', {}, '速度區間（暫定門檻，可改）'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table', id: 'bm-load-zones-table' }, h('thead', {}, h('tr', {}, ...zh.map(x => h('th', {}, x)))), h('tbody', {}, ...zr))),
      h('p', { class: 'fine' }, '預設 1.0、2.0、3.5 m/s 是暫定值（羽球沒有共識的切法）；運科團隊有慣用的切法時在這裡改（只存在這台裝置）。'), form, zmsg),
    h('p', { class: 'fine' }, '高速移動次數與加減速次數還沒有通過驗證，這一版不顯示。'));
    if (!L.info) kids.push(h('p', { class: 'fine', id: 'bm-load-noinfo' }, '這筆紀錄是舊版自動分析存的，沒有校正資訊，距離類的數字要重新做一次自動分析後才會顯示。'));
    return section('外部負荷', '估計值，近端時段才列入加總', ...kids);
  }

  // ---------- 分享：總結卡、標註影片 ----------
  function shareSec() {
    const m = M();
    const out = h('div', { class: 'bm-card-out', id: 'bm-card-out' });
    const msg = h('p', { class: 'fine', role: 'status', id: 'bm-card-msg', hidden: true });
    async function makeCard() {
      msg.hidden = true; out.textContent = '';
      const canvas = renderSummaryCard(M());
      const blob = await cardBlob(canvas);
      const filename = cardFileName(M());
      const file = new File([blob], filename, { type: 'image/png' });
      if (A.cardUrl) URL.revokeObjectURL(A.cardUrl);
      A.cardUrl = URL.createObjectURL(blob);
      A.lastCard = { filename, width: canvas.width, height: canvas.height, size: blob.size };
      const img = h('img', { src: A.cardUrl, alt: '總結卡預覽', class: 'bm-card-img', width: String(canvas.width), height: String(canvas.height) });
      const dl = async () => { const r = await saveBlob(app.getDownloads, filename, blob); msg.textContent = r === 'saved' ? `已存成 ${filename}` : r === 'declined' ? '沒有存檔。' : `已下載 ${filename}（1080×1350）`; msg.hidden = false; };
      const acts = h('div', { class: 'actions' });
      if (canShareFile(file)) {
        // 可以分享檔案的裝置（多半是手機）：先給「分享」，也可以存檔
        acts.append(h('button', { type: 'button', class: 'btn primary', id: 'bm-card-share', onclick: async () => { if (!(await shareFile(file, M().meta.title || '羽球比賽總結'))) { msg.textContent = '沒有分享（取消了，或這個裝置不能分享圖片）；可以改按「下載」。'; msg.hidden = false; } } }, '分享'),
          h('button', { type: 'button', class: 'btn', id: 'bm-card-download', onclick: dl }, '下載 PNG'));
      } else {
        await dl();
        acts.append(h('button', { type: 'button', class: 'btn', id: 'bm-card-download', onclick: dl }, '再下載一次'));
      }
      out.append(img, acts);
    }
    const hasTimes = m.rallies.some(r => r.shots.some(x => Number.isFinite(x.t)));
    const xb = exportButtonState({ hasVideo: !!app.videoUrl?.(), hasTimes });
    const box = h('div', { class: 'bm-share' },
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn', id: 'bm-card-make', onclick: () => makeCard().catch((e) => { console.error(e); msg.textContent = '總結卡產生失敗。'; msg.hidden = false; }) }, '產生總結卡'),
        h('button', { type: 'button', class: 'btn', id: 'bm-xp-open', disabled: xb.disabled ? true : null, onclick: () => app.openExport?.(null) }, '匯出標註影片')),
      h('p', { class: 'fine' }, '總結卡是一張 1080×1350 的圖：各局比分、每位球員的擊球與球種、兩隊的球種分布、最長回合與回合數。標註影片把球種、拍數、比分與即時數據疊在比賽影片上，錄成影片檔。'),
      xb.note ? h('p', { class: 'fine', id: 'bm-xp-note' }, xb.note) : null,
      msg, out);
    return section('分享', '總結卡與標註影片', box);
  }

  // ---------- 匯出 ----------
  function exportSec() {
    const m = M();
    const box = h('div', { class: 'bm-export' });
    const ta = h('textarea', { rows: '8', readonly: true, hidden: true, id: 'bm-export-text', 'aria-label': '匯出的文字' });
    const msg = h('p', { class: 'fine', role: 'status', hidden: true, id: 'bm-export-msg' });
    const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T-]/g, '');
    const base = `motionlab_badminton_${stamp()}`;
    async function save(filename, text, type) {
      msg.hidden = true;
      const r = await saveFile(app.getDownloads, filename, text, type, (t) => { ta.value = text; ta.hidden = false; msg.textContent = t; msg.hidden = false; ta.focus(); ta.select(); });
      if (r === 'saved' || r === 'downloaded') { msg.textContent = `已${r === 'saved' ? '存成' : '下載'} ${filename}`; msg.hidden = false; }
      A.lastExport = { filename, text };
    }
    box.append(h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', id: 'bm-exp-rallies', onclick: () => save(`${base}_rallies.csv`, ralliesCsv(m), 'text/csv') }, '回合總表 CSV'),
      h('button', { type: 'button', class: 'btn', id: 'bm-exp-shots', onclick: () => save(`${base}_shots.csv`, shotsCsv(m), 'text/csv') }, '逐拍明細表 CSV'),
      h('button', { type: 'button', class: 'btn', id: 'bm-exp-json', onclick: () => save(`${base}.json`, matchJson(m), 'application/json') }, '整份紀錄 JSON'),
      h('button', { type: 'button', class: 'btn', id: 'bm-exp-summary', onclick: async () => {
        const text = summaryText(m); ta.value = text; ta.hidden = false; msg.hidden = false;
        let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch { /* 這個環境不能直接複製 */ }
        msg.textContent = ok ? '已複製，可以直接貼到通訊軟體。' : '這個環境不能直接複製，請長按下面的文字全選後複製。';
      } }, '文字摘要')),
    h('p', { class: 'fine' }, `CSV 是 UTF-8（試算表可以直接開），第一列是欄位代碼：回合總表 ${RALLY_FIELDS.length} 欄＋附加欄位，逐拍明細表 ${SHOT_FIELDS.length} 欄＋時間。JSON 可以在首頁「載入紀錄檔」匯入。`),
    // 運科（SCIENCE_SPEC A.3、A.6）：逐拍表多擊球間隔與時刻來源兩欄；細看的事件表（候選也列出，只有確認過的列有高度與步幅）
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', id: 'bm-exp-shots-sci', onclick: () => save(`${base}_shots_interval.csv`, shotsSciCsv(m), 'text/csv') }, '逐拍明細＋擊球間隔 CSV'),
      m.sci ? h('button', { type: 'button', class: 'btn', id: 'bm-exp-events', onclick: () => save(`${base}_events.csv`, eventsCsv(m), 'text/csv') }, '細看事件 CSV') : null),
    h('p', { class: 'fine' }, '「逐拍明細＋擊球間隔」最後兩欄是 Interval_Sec（秒）與 Time_Src（frame 逐格、key 邊播邊按、audio 自動有聲音、pose 自動只用姿勢）。「細看事件」的 Status：Auto＝自動找到、還沒確認（只是候選，不給高度與步幅），Confirmed，Rejected。遠端球員沒有事件。'),
    msg, ta);
    return section('匯出', '', box);
  }

  /** 分析頁在手機上很長：篩選下方一排「跳到」的小按鈕，捲動時固定在畫面上方。 */
  function jumpRow() {
    const nav = h('nav', { class: 'bm-jump', 'aria-label': '跳到區塊' });
    for (const [title, id] of Object.entries(SEC_ID)) {
      nav.append(h('button', { type: 'button', class: 'chip', 'data-jump': id, onclick: () => {
        const el = document.getElementById(`bm-sec-${id}`);
        if (el) el.scrollIntoView({ block: 'start', behavior: 'instant' });
      } }, title));
    }
    return nav;
  }

  function render() {
    const m = M();
    if (isEdited(m)) A.filter.keyOnly = false;   // 精華剪輯沒有關鍵分（篩選列也不顯示這個選項）
    const st = computeStats(m, A.filter);
    const dm = deriveMatch(m);
    A.st = st;
    host.textContent = '';
    const notes = h('div', { class: 'bm-notes' });
    if (app.isDemo()) notes.append(h('div', { class: 'notice info bm-demo-note' }, h('b', {}, '模擬資料'), '這是程式用固定亂數產生的模擬女雙比賽，用來示範功能，不是真實比賽；修改不會存到這台裝置。'));
    if (m.rallies.some(r => r.auto)) notes.append(h('div', { class: 'notice', id: 'bm-auto-stat-note' }, h('b', {}, '這場的紀錄來自自動分析'), `回合、擊球時刻、擊球者與站位是程式從影片判斷的，球種是規則建議；請先在標記畫面檢查、修正，統計才可靠。分母小於 ${DEFAULTS.smallSample} 的比率標「樣本少」，只能當參考。`));
    else notes.append(h('div', { class: 'notice' }, h('b', {}, '這些數字來自人工標記'), `統計是依你標記的內容計算，不是自動判讀；分母小於 ${DEFAULTS.smallSample} 的比率標「樣本少」，只能當參考。`));
    host.append(notes, filterBar(st), jumpRow());
    if (!st.overview.rallies) {
      host.append(h('div', { class: 'card' }, h('p', {}, '這個篩選條件下沒有已記完的回合。')));
    } else {
      host.append(overview(st, dm), lengths(st), coach(st));
      if (dm.some(d => d.shots.length)) host.append(shotsSec(st, dm), landingSec(st, dm), playersSec(st));
      if (st.movement && Object.keys(st.movement.players).length) host.append(moveSec(st));
      else host.append(h('div', { class: 'card' }, h('p', { class: 'fine' }, '這場只記了回合，沒有逐拍資料，所以沒有球種、方向、落點與球員的統計。')));
      host.append(loadSec(st));
      // 運科區塊（SCIENCE_SPEC B 節）：爆發力代理指標（不是力）、跳躍與事件清單、每局／每回合移動、負荷摘要
      host.append(...sciSections({ match: m, commit: (mm) => { app.commit(mm); render(); }, seek: (t) => { app.gotoRally?.(Math.max(0, m.rallies.findIndex(r => (r.tEnd ?? Infinity) >= t))); setTimeout(() => app.video?.seek(t), 0); }, isDemo: app.isDemo }, () => render()));
    }
    host.append(shareSec(), exportSec());
    // 只記回合、或篩選後沒有回合時，有些區塊不存在：對應的「跳到」按鈕也收起來
    for (const b of host.querySelectorAll('[data-jump]')) b.hidden = !document.getElementById(`bm-sec-${b.dataset.jump}`);
    renderDrill();
  }

  return { render, drill, get state() { return A; }, reset() { A.filter = { game: null, keyOnly: false, serve: null }; A.drill = null; } };
}
