// 羽球標記畫面（規格 7.3）：比分列、回合控制、逐拍輸入、結束回合、回合列表、只記回合模式、鍵盤快捷鍵。
// 這裡只管畫面與操作；比分、發球、方向、主動性、隊形、得分方等一律呼叫核心推導，不在介面重算。
// 設計重點是「快」：按「擊球」記時間 → 點球種 → 點落點，一拍三下。擊球者、起點、方向、主動性、隊形都先自動帶好，
// 自動帶出的值有「自動」標記，點一下就能改；改過的標「手動」，再點一次回到自動。
import { isDoubles, playersOf, shotTypeOptions, DIRECTIONS, INITIATIVES, FORMATIONS, END_TYPES, errorReasons, keyPlayers, rallyPatterns, SIDES, TEAM_NAME } from '../sports/badminton/vocab.js';
import { isZone, zoneCol, endZoneLabel, ZONE_NAME } from '../sports/badminton/zones.js';
import { addRally, removeRally, updateRally, addShot, removeShot, updateShot } from '../sports/badminton/model.js';
import { scoreTimeline, matchState, setScoreStr, serverInfoStr, receiverInfoStr } from '../sports/badminton/rules.js';
import { deriveRally, shotTeam } from '../sports/badminton/derive.js';
import { courtPicker } from './badminton-court.js';
import { $, h, clock, num, srcTag, choiceRow, playerShort, teamName } from './badminton-dom.js';

/** 球種的鍵盤字母（避開 H 擊球、N 掛網、O 出界、P 換人）。順序就是畫面上的順序。 */
export const TYPE_KEYS = 'QWERTYUIASDFGJKLZXCVBM';

/**
 * 自動分析的紀錄（規格 11.5）：shot.auto.fields 列出哪些欄位是程式從影片判斷的。使用者改了某個欄位，就把它從 fields 移除
 * （和修改放在同一次 commit，復原時一起回來）。沒有 auto 的拍子原樣回傳 patch。
 */
export function withAutoEdited(shot, patch) {
  const a = shot?.auto;
  if (!a || !Array.isArray(a.fields)) return patch;
  const fields = a.fields.filter(f => !(f in patch));
  if (fields.length === a.fields.length) return patch;
  return { ...patch, auto: { ...a, fields, ...('type' in patch ? { typeSuggested: false } : {}) } };
}
/** 這一拍的某個欄位是不是自動分析帶出來、使用者還沒改過的。 */
export const isAutoField = (shot, f) => !!shot?.auto && Array.isArray(shot.auto.fields) && shot.auto.fields.includes(f);
/** 「建議」的小標記（球種）。 */
const suggestTag = () => h('span', { class: 'bm-src suggest', title: '自動分析依規則建議的球種，請確認；點別的球種就換成你的' }, '建議');

/**
 * app：{ match（getter）, commit(m, opts), undo(), redo(), video, prefs, setPref(k,v), openReplay(i), status(msg) }
 * video：{ has(), time(), seek(t), play(), pause(), paused(), frame(dir), back(sec) }
 */
export function createTagView(app) {
  // liveOpen：最後一回合是「正在輸入」的回合（就算已經點了得分方，存檔前都還是它）
  const T = { cursor: null, sel: 0, ending: false, autoPaused: false, listAll: false, liveOpen: false, reveal: null };
  const root = $('#bm-tag-panel'), listHost = $('#bm-rally-list'), scoreHost = $('#bm-scorebar');

  // ---------- 推導小工具 ----------
  const M = () => app.match;
  const disc = () => M().meta.discipline;
  const dbl = () => isDoubles(disc());
  /** 進行中的回合（最後一回合還沒有得分方）。 */
  const liveIndex = () => { const rs = M().rallies; if (!rs.length) return null; return T.liveOpen || !rs.at(-1).winner ? rs.length - 1 : null; };
  const tlOf = (i) => scoreTimeline(M())[i];

  /** 第 k 拍（0 起算）擊球者的預測：第 1 拍＝發球者、第 2 拍＝接發者，之後＝同隊上一次擊球的人。 */
  function predictPlayer(m, i, k) {
    const tl = scoreTimeline(m)[i], team = shotTeam(tl.serveTeam, k);
    if (k === 0) return tl.server;
    if (k === 1) return tl.receiver;
    const valid = playersOf(team, m.meta.discipline);
    for (let j = k - 2; j >= 0; j -= 2) { const p = m.rallies[i].shots[j]?.player; if (valid.includes(p)) return p; }
    return valid[0];
  }
  /** 起點的預測：第 1 拍＝發球站位（右區→前右 3、左區→前左 1）；之後＝上一拍的落點（同一個半場、同一隊視角）。 */
  function predictStart(m, i, k) {
    if (k === 0) { const tl = scoreTimeline(m)[i]; return tl.serveSide === '右' ? 3 : tl.serveSide === '左' ? 1 : null; }
    const prev = m.rallies[i].shots[k - 1];
    return isZone(prev?.endZone) ? prev.endZone : null;
  }

  // ---------- 動作 ----------
  const now = () => (app.video.has() ? Math.round(app.video.time() * 100) / 100 : null);
  function ensureLive(t) {
    let i = liveIndex();
    if (i == null) {
      app.commit(addRally(M(), { tStart: t }), { label: '開始回合' });
      i = M().rallies.length - 1;
      T.liveOpen = true;
    }
    T.cursor = i; return i;
  }
  function startRally() {
    if (decided()) { app.status(DECIDED_MSG, 'warn'); return; }
    if (liveIndex() != null) { T.cursor = liveIndex(); render(); return; }
    ensureLive(now()); T.sel = 0; T.ending = false; render();
  }
  /** 擊球：記下時間、加一拍並帶好擊球者與起點。 */
  /** 比賽已分勝負、也沒有正在輸入的回合：不再開新回合（補記請在回合列表插入回合，或到設定改計分）。 */
  const decided = () => liveIndex() == null && !!scoreTimeline(M()).at(-1)?.matchOver;
  const DECIDED_MSG = '比賽已分勝負，不再開新的回合。要補記漏掉的回合，請在回合列表用「在前面插入一回合」。';
  function hit() {
    if (M().meta.mode === 'rally') return;
    if (decided()) { app.status(DECIDED_MSG, 'warn'); return; }
    const t = now();
    const i = ensureLive(t);
    const m = M(), k = m.rallies[i].shots.length;
    const shot = { t, player: dbl() ? predictPlayer(m, i, k) : null, startZone: predictStart(m, i, k) };
    app.commit(addShot(m, i, shot), { label: `第 ${k + 1} 拍` });
    T.sel = k; T.ending = false; T.reveal = '.bm-types';
    if (app.video.has() && app.prefs.autoPause && !app.video.paused()) { app.video.pause(); T.autoPaused = true; }
    render();
  }
  /** 一拍輸入完：自動暫停過的話繼續播放；沒有影片就直接加下一拍。 */
  function nextShot() {
    if (app.video.has()) { if (T.autoPaused || app.video.paused()) { T.autoPaused = false; app.video.play(); } render(); return; }
    hit();
  }
  function setShot(patch, label) {
    const i = T.cursor, k = T.sel, m = M();
    if (i == null || !m.rallies[i]?.shots[k]) return;
    let next = updateShot(m, i, k, withAutoEdited(m.rallies[i].shots[k], patch));
    // 落點改了：下一拍的起點如果是自動帶的（等於舊落點或空的），跟著改
    if ('endZone' in patch) {
      const nx = m.rallies[i].shots[k + 1], old = m.rallies[i].shots[k].endZone;
      if (nx && (nx.startZone == null || nx.startZone === old)) next = updateShot(next, i, k + 1, withAutoEdited(nx, { startZone: isZone(patch.endZone) ? patch.endZone : null }));
    }
    app.commit(next, { label });
  }
  function pickEnd(z) {
    setShot({ endZone: z }, '落點');
    const r = M().rallies[T.cursor];
    const isLiveLast = T.cursor === liveIndex() && T.sel === r.shots.length - 1;
    // 出界或掛網一定是這一回合的最後一拍：直接開「結束回合」
    if ((z === 'OUT' || z === 'NET') && isLiveLast) { openEnd(); return; }
    if (isLiveLast) T.reveal = '#bm-hit';
    if (app.video.has() && T.autoPaused && isLiveLast) { T.autoPaused = false; app.video.play(); }
    render();
  }
  function openEnd() {
    const i = T.cursor ?? liveIndex();
    if (i == null) return;
    T.cursor = i; T.ending = true;
    if (app.video.has()) app.video.pause();
    T.reveal = '.bm-end';
    render();
  }
  /** 存檔：把得分方定下來（其餘留空＝沿用自動建議，之後改了逐拍會跟著重算）。 */
  function saveRally() {
    const i = T.cursor; if (i == null) return;
    const d = deriveRally(M(), i, tlOf(i));
    if (!d.winner.v) { app.status('還沒有得分方：請選「我方得分」或「對方得分」。', 'warn'); return; }
    const r = M().rallies[i];
    const patch = { winner: d.winner.v };
    if (r.tEnd == null) { const t = now(); patch.tEnd = t != null ? t : null; }
    if (r.tStart == null && r.shots[0]?.t != null) patch.tStart = r.shots[0].t;
    app.commit(updateRally(M(), i, patch), { label: '結束回合' });
    T.cursor = null; T.sel = 0; T.ending = false; T.liveOpen = false;
    render();
  }
  /** 只記回合：直接點得分方就建立回合（省掉「開始回合」那一下）。 */
  function quickWinner(w) {
    if (decided()) { app.status(DECIDED_MSG, 'warn'); return; }
    const t = now();
    app.commit(addRally(M(), { tStart: t, winner: w }), { label: '得分方' });
    T.liveOpen = true; T.cursor = M().rallies.length - 1; T.ending = true;
    render();
  }
  function setRally(patch, label) {
    if (T.cursor == null) return;
    // 自動分析由下一回合的發球方推出的得分方：使用者改了得分方，就不再標「自動」
    const r = M().rallies[T.cursor];
    if ('winner' in patch && r?.auto?.winnerFrom) patch = { ...patch, auto: { ...r.auto, winnerFrom: null } };
    app.commit(updateRally(M(), T.cursor, patch), { label }); render();
  }
  function deleteShot() {
    const i = T.cursor, r = M().rallies[i]; if (!r?.shots[T.sel]) return;
    app.commit(removeShot(M(), i, T.sel), { label: '刪除一拍' });
    T.sel = Math.max(0, Math.min(T.sel, M().rallies[i].shots.length - 1)); render();
  }
  function insertShotBefore() {
    const i = T.cursor; if (i == null) return;
    app.commit(addShot(M(), i, {}, T.sel), { label: '插入一拍' }); render();
  }
  function appendShot() {
    const i = T.cursor; if (i == null) return;
    const m = M(), k = m.rallies[i].shots.length;
    app.commit(addShot(m, i, { player: dbl() ? predictPlayer(m, i, k) : null, startZone: predictStart(m, i, k) }), { label: '新增一拍' });
    T.sel = k; render();
  }
  function selectRally(i, seek = true) {
    T.cursor = i; T.sel = Math.max(0, (M().rallies[i]?.shots.length || 1) - 1); T.ending = false;
    if (seek) { const r = M().rallies[i]; const t = r?.tStart ?? r?.shots[0]?.t; if (app.video.has() && Number.isFinite(t)) { app.video.pause(); app.video.seek(t); } }
    render();
    root.scrollIntoView?.({ block: 'start' });
  }
  function deleteRally(i) {
    if (!window.confirm(`確定要刪除 ${M().rallies[i].id} 嗎？之後的比分與發球會重算（可以用「復原」找回）。`)) return;
    if (i === liveIndex()) T.liveOpen = false;
    app.commit(removeRally(M(), i), { label: '刪除回合' });
    T.cursor = null; T.ending = false; render();
  }
  function insertRallyBefore(i) {
    app.commit(addRally(M(), {}, i), { label: '插入回合' });
    T.cursor = i; T.sel = 0; T.ending = true; render();
  }

  // ---------- 畫面 ----------
  function renderScore() {
    // 下一回合：有影片時當成在目前的影片時間開始（已經過了的換邊會開新局）
    const m = M(), st = matchState(m, { t: now() });
    const i = T.cursor ?? liveIndex();
    const e = i != null ? st.timeline[i] : st.next;
    const over = st.timeline.at(-1)?.matchOver;
    const games = st.games.filter(g => g.complete);
    // 勝局數：影片開始前贏的局＋打到局分結束的局（和總結卡同一個算法；換邊開新局時沒打完的局不算）
    const won = st.won;
    scoreHost.textContent = '';
    const nm = (team, id) => playerShort(m, team, id);
    // 比賽已分勝負、而且沒有在看某一回合：顯示最後結果，不顯示「下一局 0:0」與下一球的發球
    if (over && i == null) {
      const winTeam = won.Us > won.Opp ? 'Us' : 'Opp';
      scoreHost.append(
        h('div', { class: 'bm-score-main' },
          h('span', { class: 'bm-badge over' }, '比賽結束'),
          h('span', { class: 'bm-team us' }, teamName(m, 'Us')),
          h('b', { class: 'bm-pts', 'data-testid': 'score' }, `${won.Us}`, h('i', {}, ' : '), `${won.Opp}`),
          h('span', { class: 'bm-team opp' }, teamName(m, 'Opp')),
          h('span', { class: 'bm-games' }, `局數 ${won.Us}-${won.Opp}`)),
        h('div', { class: 'bm-score-serve bm-final' },
          h('span', {}, games.map(g => `${g.us}-${g.opp}`).join('、')),
          h('b', { class: winTeam === 'Us' ? 'us' : 'opp' }, `${teamName(m, winTeam)}獲勝`)));
      scoreHost.dataset.setScore = 'final'; scoreHost.dataset.server = ''; scoreHost.dataset.receiver = ''; scoreHost.dataset.serveTeam = '';
      return;
    }
    // 精華剪輯：回合之間不連續，比分推不出來，寫「比分未記錄」而不是假的累計比分
    const known = e.scoreKnown !== false;
    scoreHost.append(
      h('div', { class: 'bm-score-main' },
        h('span', { class: 'bm-game' }, `第 ${e.game} 局`),
        h('span', { class: 'bm-team us' }, teamName(m, 'Us')),
        known ? h('b', { class: 'bm-pts', 'data-testid': 'score' }, `${e.scoreBefore.us}`, h('i', {}, ' : '), `${e.scoreBefore.opp}`)
          : h('b', { class: 'bm-pts bm-pts-unknown', 'data-testid': 'score', title: '這段影片是精華剪輯（回合之間不連續），比分沒有記錄' }, '比分未記錄'),
        h('span', { class: 'bm-team opp' }, teamName(m, 'Opp')),
        known ? h('span', { class: 'bm-games', title: '勝局數' }, `局 ${won.Us}-${won.Opp}`) : h('span', { class: 'bm-badge' }, '精華剪輯'),
        e.isKeyPoint ? h('span', { class: 'bm-badge key' }, '關鍵分') : null,
        over ? h('span', { class: 'bm-badge over' }, '比賽已分勝負') : null),
      h('div', { class: 'bm-score-serve' },
        // 精華剪輯沒看到發球時，發球者、站位、接發者都不知道：只寫發球的隊，不補推算的人與站位
        h('span', {}, '發球 ', h('b', { class: e.serveTeam === 'Us' ? 'us' : 'opp' }, e.server ? `${nm(e.serveTeam, e.server)}` : teamName(m, e.serveTeam)), e.server && e.serveSide ? `（${e.server}_${e.serveSide}）` : e.server ? '（站位未知）' : '（發球者未知）'),
        h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'),
        h('span', {}, '接發 ', h('b', { class: e.receiverTeam === 'Us' ? 'us' : 'opp' }, e.receiver ? `${nm(e.receiverTeam, e.receiver)}` : teamName(m, e.receiverTeam)), e.receiver && e.serveSide ? `（${e.receiver}_${e.serveSide}）` : e.receiver ? '' : '（接發者未知）'),
        e.overridden ? h('span', { class: 'bm-badge' }, known ? '手動指定' : '看到的發球') : null,
        h('span', { class: 'bm-auto-note' }, known ? '全部自動推算' : '精華剪輯：發球方以畫面為準，得分方要手動填')),
    );
    scoreHost.dataset.setScore = setScoreStr(e);
    scoreHost.dataset.server = serverInfoStr(e);
    scoreHost.dataset.receiver = receiverInfoStr(e);
    scoreHost.dataset.serveTeam = e.serveTeam;
  }

  function renderControls() {
    const live = liveIndex(), m = M();
    const editingOld = T.cursor != null && T.cursor !== live;
    const r = live != null ? m.rallies[live] : null;
    // 結束回合的面板開著時，它有自己的「存檔／回去繼續記」：手機上固定在下方的按鈕列先收起來，免得蓋住面板
    const endOpen = live != null && T.cursor === live && (T.ending || m.meta.mode === 'rally');
    const bar = h('div', { class: `bm-ctl${endOpen ? ' end-open' : ''}` });
    if (editingOld) {
      bar.append(h('div', { class: 'bm-editing' }, h('span', {}, `正在修改 ${m.rallies[T.cursor].id}`), h('button', { type: 'button', class: 'btn small', id: 'bm-back-live', onclick: () => { T.cursor = null; T.ending = false; render(); } }, live != null ? '回到記錄中的回合' : '完成修改')));
    }
    const state = live != null ? `${r.id} 記錄中・${m.meta.mode === 'rally' ? '只記回合' : `已記 ${r.shots.length} 拍`}` : decided() ? '比賽已分勝負' : '等待下一回合';
    const btns = h('div', { class: 'bm-ctl-btns' });
    if (m.meta.mode === 'shot') {
      btns.append(
        h('button', { type: 'button', class: 'btn primary bm-hit', id: 'bm-hit', disabled: decided() ? true : null, onclick: hit }, '擊球', h('kbd', { class: 'bm-key' }, 'H')),
        h('button', { type: 'button', class: 'btn', id: 'bm-next', disabled: decided() && !app.video.has() ? true : null, onclick: nextShot }, app.video.has() ? '繼續播放' : '下一拍', h('kbd', { class: 'bm-key' }, '↵')),
        h('button', { type: 'button', class: 'btn', id: 'bm-end', disabled: live == null && !editingOld, onclick: openEnd }, '結束回合', h('kbd', { class: 'bm-key' }, '⇧↵')),
      );
    } else {
      btns.append(h('button', { type: 'button', class: 'btn', id: 'bm-start', disabled: live != null || decided() ? true : null, onclick: startRally }, live != null ? '回合進行中' : '開始回合'));
    }
    btns.append(h('button', { type: 'button', class: 'btn ghost', id: 'bm-undo', disabled: !app.canUndo(), onclick: () => { app.undo(); }, title: '復原（Ctrl+Z）' }, '上一步'));
    bar.append(h('div', { class: 'bm-ctl-state', role: 'status' }, state), btns);
    if (m.meta.mode === 'shot' && app.video.has()) {
      bar.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'bm-autopause', checked: !!app.prefs.autoPause, onchange: (e) => app.setPref('autoPause', e.target.checked) }), '按「擊球」時自動暫停，選完落點自動繼續'));
    }
    return bar;
  }

  function shotChips(r, d) {
    const row = h('div', { class: 'bm-shot-chips', role: 'tablist', 'aria-label': '這一回合的每一拍' });
    d.shots.forEach((s, k) => {
      const on = k === T.sel;
      row.append(h('button', { type: 'button', role: 'tab', 'aria-selected': on ? 'true' : 'false', class: `chip bm-shot-chip team-${s.team}${on ? ' on' : ''}`, 'data-k': String(k), onclick: () => { T.sel = k; const t = r.shots[k].t; if (app.video.has() && Number.isFinite(t)) { app.video.pause(); app.video.seek(t); } render(); } },
        h('b', {}, String(k + 1)), s.type || '…', isZone(s.endZone) || s.endZone ? ` → ${endZoneLabel(s.endZone)}` : ''));
    });
    return row;
  }

  function renderShotEditor(i) {
    const m = M(), r = m.rallies[i], tl = tlOf(i), d = deriveRally(m, i, tl);
    const box = h('div', { class: 'bm-shot' });
    if (!r.shots.length) {
      box.append(h('p', { class: 'bm-empty' }, app.video.has() ? '播放影片，在發球擊中球的那一刻按「擊球」。' : '發球時按「擊球」，接著點球種和落點。'));
      if (T.cursor !== liveIndex()) box.append(h('button', { type: 'button', class: 'btn small', onclick: appendShot }, '新增一拍'));
      return box;
    }
    T.sel = Math.min(T.sel, r.shots.length - 1);
    const k = T.sel, s = r.shots[k], ds = d.shots[k];
    box.append(shotChips(r, d));
    const head = h('div', { class: 'bm-shot-head' },
      h('b', {}, `第 ${k + 1} 拍`),
      h('span', { class: `bm-team-tag ${ds.team === 'Us' ? 'us' : 'opp'}` }, `${teamName(m, ds.team)}擊球`, srcTag('auto')),
      h('span', { class: 'mono sub' }, Number.isFinite(s.t) ? clock(s.t) : '沒有時間'), isAutoField(s, 't') ? srcTag('auto') : null,
      s.auto && Number.isFinite(s.auto.conf) ? h('span', { class: 'fine bm-auto-conf', title: '自動分析對這一拍的信心' }, `信心 ${Math.round(s.auto.conf * 100)}%`) : null);
    box.append(head);
    // 擊球者（雙打）
    if (dbl()) {
      const pred = predictPlayer(m, i, k);
      const src = s.player ? (s.player === pred || isAutoField(s, 'player') ? 'auto' : 'manual') : null;
      const opts = playersOf(ds.team, disc()).map(p => ({ value: p, label: playerShort(m, ds.team, p) === p ? `${ds.team === 'Us' ? '我方' : '對方'} ${p}` : playerShort(m, ds.team, p) }));
      box.append(h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, '擊球者', srcTag(src), h('kbd', { class: 'bm-key' }, 'P')),
        choiceRow({ options: opts, value: ds.player, src, cls: 'bm-players', label: '擊球者', onPick: (v) => setShot({ player: v ?? pred }, '擊球者') })));
    }
    // 球種
    const groups = shotTypeOptions(disc(), k + 1);
    const typeSug = !!s.type && isAutoField(s, 'type');
    const typeBox = h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, '球種', s.type ? (typeSug ? suggestTag() : srcTag('manual')) : h('span', { class: 'bm-need' }, '請選')));
    let n = 0;
    const tg = h('div', { class: 'bm-types' });
    for (const g of groups) {
      tg.append(h('div', { class: 'bm-type-group' }, h('span', { class: 'bm-group' }, g.group),
        choiceRow({ options: g.types.map(t => ({ value: t, label: t, key: TYPE_KEYS[n++] })), value: s.type, src: typeSug ? 'suggest' : 'manual', allowClear: !typeSug, label: g.group, onPick: (v) => { setShot({ type: v }, '球種'); T.reveal = v ? '.bm-court-wrap' : null; render(); } })));
    }
    typeBox.append(tg);
    box.append(typeBox);
    // 球場：起點與落點
    const predS = predictStart(m, i, k);
    const startSrc = s.startZone != null ? (s.startZone === predS || isAutoField(s, 'startZone') ? 'auto' : 'manual') : null;
    const isLast = k === r.shots.length - 1;
    box.append(h('div', { class: 'bm-field' },
      h('span', { class: 'bm-label' }, '起點與落點',
        h('small', {}, isLast ? '最後一拍的落點要填（區域、出界或掛網）' : '落點可以不填，會用下一拍的起點')),
      courtPicker({
        hitTeam: ds.team, startZone: s.startZone, startSrc, endZone: ds.endZone, endSrc: ds.endZoneSrc,
        names: { Us: teamName(m, 'Us'), Opp: teamName(m, 'Opp') },
        onStart: (z) => { setShot({ startZone: z == null ? predS : z }, '起點'); render(); },
        onEnd: (z) => pickEnd(ds.endZone === z && ds.endZoneSrc === 'manual' ? null : z),
      })));
    // 發球的落點不在對角的接發區（同名發球區＝各自視角的同一欄）：提醒一下，但不擋存檔
    if (k === 0 && tl.serveSide && isZone(ds.endZone) && zoneCol(ds.endZone) !== (tl.serveSide === '右' ? 2 : 0)) {
      box.append(h('p', { class: 'fine bm-warn', id: 'bm-serve-hint', role: 'status' }, '發球通常落在對角的接發區，確定是這一區嗎？'));
    }
    // 方向、主動性、隊形：顯示自動值，點了就變手動，再點一次回到自動
    const aux = h('div', { class: 'bm-aux' });
    const auxRow = (label, key, options, eff, src) => h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, label, srcTag(src), !eff ? h('small', {}, '（無法自動判斷）') : null),
      choiceRow({ options: options.map(v => ({ value: v, label: v })), value: eff, src, label, onPick: (v) => { setShot({ [key]: v === eff && src === 'manual' ? null : v }, label); render(); } }));
    aux.append(auxRow('方向', 'direction', DIRECTIONS, ds.direction, ds.directionSrc));
    aux.append(auxRow('主動性', 'initiative', INITIATIVES, ds.initiative, ds.initiativeSrc));
    if (dbl()) aux.append(auxRow('隊形', 'formation', FORMATIONS, ds.formation, ds.formationSrc));
    box.append(aux);
    box.append(h('div', { class: 'bm-shot-actions' },
      h('button', { type: 'button', class: 'btn small', id: 'bm-shot-del', onclick: deleteShot }, '刪除這一拍'),
      h('button', { type: 'button', class: 'btn small', id: 'bm-shot-ins', onclick: insertShotBefore }, '在前面插入一拍'),
      T.cursor !== liveIndex() ? h('button', { type: 'button', class: 'btn small', id: 'bm-shot-add', onclick: appendShot }, '在最後加一拍') : null));
    return box;
  }

  function renderEnd(i) {
    const m = M(), r = m.rallies[i], tl = tlOf(i), d = deriveRally(m, i, tl);
    const live = i === liveIndex();
    const box = h('div', { class: 'bm-end card', 'aria-label': '回合結果' });
    box.append(h('div', { class: 'card-head' }, h('h2', {}, live ? '結束回合' : `${r.id} 的結果`), h('span', { class: 'sub' }, [setScoreStr(tl), serverInfoStr(tl)].filter(Boolean).join('・'))));
    if (live) box.append(h('p', { class: 'fine' }, m.meta.mode === 'shot' && r.shots.length ? '下面是依最後一拍自動建議的結果，對就直接存檔；不對就點一下改。' : '得分方選好就可以存檔；其他欄位有空再補。'));
    // 存檔按鈕放在最上面：建議通常是對的，最常做的事就是直接存
    const acts = h('div', { class: 'actions bm-end-acts' });
    box.append(acts);
    const row = (label, key, options, eff, allowClear = true) => h('div', { class: 'bm-field', 'data-field': key }, h('span', { class: 'bm-label' }, label, srcTag(eff.src)),
      choiceRow({ options, value: eff.v, src: eff.src, allowClear, label, onPick: (v) => setRally({ [key]: v === eff.v && eff.src === 'manual' ? null : v }, label) }));
    if (m.meta.mode === 'rally' || !r.shots.length) {
      // 只記回合：總拍數、開始與結束時間
      const tot = r.totalShots ?? null;
      const step = (dv) => setRally({ totalShots: Math.max(0, (tot ?? 0) + dv) || null }, '總拍數');
      box.append(h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, '總拍數', r.shots.length ? srcTag('auto') : null),
        h('div', { class: 'bm-stepper' },
          h('button', { type: 'button', class: 'btn', 'aria-label': '減一拍', onclick: () => step(-1) }, '−'),
          h('input', { type: 'number', inputmode: 'numeric', min: '0', id: 'bm-total', value: tot ?? '', placeholder: '拍數', onchange: (e) => { const v = parseInt(e.target.value, 10); setRally({ totalShots: Number.isFinite(v) && v > 0 ? v : null }, '總拍數'); } }),
          h('button', { type: 'button', class: 'btn', 'aria-label': '加一拍', onclick: () => step(1) }, '＋'),
          ...[4, 8, 12, 20].map(v => h('button', { type: 'button', class: 'chip', onclick: () => setRally({ totalShots: v }, '總拍數') }, String(v))))));
      if (app.video.has()) {
        box.append(h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, '時間'),
          h('div', { class: 'bm-times' },
            h('button', { type: 'button', class: 'btn small', id: 'bm-set-start', onclick: () => setRally({ tStart: now() }, '開始時間') }, `開始 ${clock(r.tStart)}`),
            h('button', { type: 'button', class: 'btn small', id: 'bm-set-end', onclick: () => setRally({ tEnd: now() }, '結束時間') }, `結束 ${clock(r.tEnd)}`))));
      }
    }
    const winEff = r.auto?.winnerFrom && r.winner && d.winner.v === r.winner ? { ...d.winner, src: 'auto' } : d.winner;
    box.append(row('得分方', 'winner', [{ value: 'Us', label: `${teamName(m, 'Us')}得分` }, { value: 'Opp', label: `${teamName(m, 'Opp')}得分` }], winEff));
    if (r.auto?.issues?.length) box.append(h('p', { class: 'fine bm-warn', id: 'bm-auto-issues' }, `自動分析的提醒：${r.auto.issues.join('、')}`));
    box.append(row('結局性質', 'endType', END_TYPES.map(v => ({ value: v, label: v })), d.endType));
    box.append(row('失分原因', 'errorReason', errorReasons(disc()).map(v => ({ value: v, label: v })), d.errorReason));
    if (dbl()) box.append(row('關鍵責任人', 'keyPlayer', keyPlayers(disc()).map(v => ({ value: v, label: v === 'AB配合' ? 'AB 配合' : playerShort(m, 'Us', v) !== v ? `${v}（${playerShort(m, 'Us', v)}）` : v })), d.keyPlayer));
    box.append(row('主導態勢', 'pattern', rallyPatterns(disc()).map(v => ({ value: v, label: v })), d.pattern));
    // 自動算出的其他欄位（只顯示）
    const meta = [`總拍數 ${d.total ?? '—'}`, `時長 ${d.duration != null ? num(d.duration, 1) + ' 秒' : '—'}`, `攻守轉換 ${d.shots.length ? d.transitions.count : '—'}`];
    if (d.targeted) for (const t of ['Us', 'Opp']) if (d.targeted[t]?.targeted) meta.push(`${TEAM_NAME[t]} ${d.targeted[t].player} 連續 ${d.targeted[t].run} 拍（被針對）`);
    box.append(h('p', { class: 'fine bm-derived' }, meta.join('・')));
    box.append(h('label', { class: 'field' }, h('span', {}, '備註'), h('input', { type: 'text', value: r.note || '', maxlength: '200', onchange: (e) => setRally({ note: e.target.value }, '備註') })));
    // 手動改發球資訊（很少用到，收起來）
    const o = r.override || {};
    const ov = h('details', { class: 'bm-override' }, h('summary', {}, '發球資訊不對？手動指定'));
    const sel = (name, options, value, onch) => h('select', { name, onchange: onch }, ...options.map(([v, l]) => h('option', { value: v, selected: String(value ?? '') === v ? true : null }, l)));
    const setOv = (k, v) => { const n = { serveTeam: o.serveTeam ?? null, server: o.server ?? null, serveSide: o.serveSide ?? null, [k]: v || null }; if (k === 'serveTeam') n.server = null; setRally({ override: n.serveTeam || n.server || n.serveSide ? n : null }, '手動發球資訊'); };
    ov.append(h('div', { class: 'fields' },
      h('label', { class: 'field' }, h('span', {}, '發球方'), sel('serveTeam', [['', '自動'], ['Us', '我方'], ['Opp', '對方']], o.serveTeam, (e) => setOv('serveTeam', e.target.value))),
      h('label', { class: 'field' }, h('span', {}, '發球者'), sel('server', [['', '自動'], ...(o.serveTeam ? playersOf(o.serveTeam, disc()).map(p => [p, p]) : [])], o.server, (e) => setOv('server', e.target.value))),
      h('label', { class: 'field' }, h('span', {}, '站位'), sel('serveSide', [['', '自動'], ...SIDES.map(s => [s, s + '區'])], o.serveSide, (e) => setOv('serveSide', e.target.value)))),
    h('p', { class: 'fine' }, '指定之後，後面的回合會從這裡接著推算。'));
    box.append(ov);
    if (live) {
      acts.append(h('button', { type: 'button', class: 'btn primary', id: 'bm-save-rally', disabled: !d.winner.v, onclick: saveRally }, '存檔，下一回合', h('kbd', { class: 'bm-key' }, '↵')));
      if (m.meta.mode === 'shot') acts.append(h('button', { type: 'button', class: 'btn', onclick: () => { T.ending = false; render(); } }, '回去繼續記'));
      // 手機上這時下方的按鈕列收起來了，「上一步」放在面板裡
      acts.append(h('button', { type: 'button', class: 'btn ghost', id: 'bm-end-undo', disabled: !app.canUndo(), onclick: () => app.undo() }, '上一步'));
    } else {
      acts.append(h('button', { type: 'button', class: 'btn primary', id: 'bm-done-edit', onclick: () => { T.cursor = null; T.ending = false; render(); } }, '完成修改'));
      acts.append(h('button', { type: 'button', class: 'btn', onclick: () => app.openReplay(i) }, '3D 重播'));
    }
    if (!d.winner.v) acts.append(h('p', { class: 'fine bm-warn' }, '還沒有得分方，請先選。'));
    return box;
  }

  function renderPanel() {
    root.textContent = '';
    root.append(renderControls());
    const m = M();
    let i = T.cursor;
    if (i != null && !m.rallies[i]) { T.cursor = i = null; }
    if (i == null) {
      const live = liveIndex();
      if (live != null) { T.cursor = i = live; }
    }
    if (i == null) {
      if (decided()) { root.append(h('div', { class: 'bm-shot' }, h('p', { class: 'bm-empty', id: 'bm-decided' }, DECIDED_MSG))); return; }
      root.append(h('div', { class: 'bm-shot' }, h('p', { class: 'bm-empty' }, m.meta.mode === 'shot'
        ? (app.video.has() ? '播放影片，發球擊中球的那一刻按「擊球」（H）。' : '發球時按「擊球」（H），接著點球種和落點。')
        : '按「開始回合」，回合結束後選得分方並存檔。')));
      if (m.meta.mode === 'rally') {
        root.append(h('div', { class: 'bm-field bm-quick' }, h('span', { class: 'bm-label' }, '這一分誰得分？'),
          choiceRow({ options: [{ value: 'Us', label: `${teamName(m, 'Us')}得分` }, { value: 'Opp', label: `${teamName(m, 'Opp')}得分` }], value: null, cls: 'bm-quick-win', label: '得分方', onPick: (v) => v && quickWinner(v) })));
      }
      return;
    }
    const live = i === liveIndex();
    if (m.meta.mode === 'shot' && (m.rallies[i].shots.length || live)) root.append(renderShotEditor(i));
    if (m.meta.mode === 'rally' || T.ending || !live) root.append(renderEnd(i));
  }

  function renderList() {
    const m = M(), tl = scoreTimeline(m);
    listHost.textContent = '';
    const n = m.rallies.length;
    $('#bm-list-sub').textContent = n ? `${n} 回合・最新在上` : '';
    if (!n) { listHost.append(h('p', { class: 'fine' }, '還沒有回合。')); return; }
    const order = [...m.rallies.keys()].reverse();
    const show = T.listAll ? order : order.slice(0, 30);
    const ul = h('ol', { class: 'bm-rallies', reversed: true });
    for (const i of show) {
      const r = m.rallies[i], e = tl[i], d = deriveRally(m, i, e);
      const on = i === T.cursor;
      const li = h('li', { class: `bm-rally${on ? ' on' : ''}${r.winner ? '' : ' open'}`, 'data-i': String(i), 'data-id': r.id });
      li.append(h('button', { type: 'button', class: 'bm-rally-main', 'aria-expanded': on ? 'true' : 'false', onclick: () => selectRally(i) },
        h('b', { class: 'mono' }, r.id),
        h('span', { class: 'mono' }, setScoreStr(e)),
        h('span', { class: `mono ${e.serveTeam === 'Us' ? 'us' : 'opp'}` }, `${e.serveTeam === 'Us' ? '我發' : '對發'} ${serverInfoStr(e)}`),
        h('span', {}, d.total ? `${d.total} 拍` : '—'),
        r.winner ? h('span', { class: `bm-win ${r.winner === 'Us' ? 'us' : 'opp'}` }, r.winner === 'Us' ? '得分' : '失分') : h('span', { class: 'bm-badge' }, '未完成'),
        d.endType.v ? h('span', { class: 'dim' }, d.endType.v) : null,
        d.pattern.v ? h('span', { class: 'dim' }, d.pattern.v) : null,
        e.isKeyPoint ? h('span', { class: 'bm-badge key' }, '關鍵') : null,
        r.auto ? h('span', { class: `bm-badge bm-auto-badge ${r.auto.conf >= 0.7 ? 'good' : r.auto.conf >= 0.4 ? 'warn' : 'bad'}`, title: (r.auto.issues || []).join('、') || '自動分析產生的回合' }, r.auto.issues?.length ? `自動・${r.auto.issues.length} 個提醒` : '自動') : null,
        Number.isFinite(r.tStart ?? r.shots[0]?.t) ? h('span', { class: 'mono dim' }, clock(r.tStart ?? r.shots[0]?.t)) : null));
      if (on) {
        li.append(h('div', { class: 'bm-rally-acts' },
          r.shots.length ? h('button', { type: 'button', class: 'btn small', 'data-act': 'replay', onclick: () => app.openReplay(i) }, '3D 重播') : null,
          h('button', { type: 'button', class: 'btn small', 'data-act': 'insert', onclick: () => insertRallyBefore(i) }, '在前面插入一回合'),
          h('button', { type: 'button', class: 'btn small ghost bm-danger', 'data-act': 'delete', onclick: () => deleteRally(i) }, '刪除這一回合')));
      }
      ul.append(li);
    }
    listHost.append(ul);
    if (!T.listAll && n > 30) listHost.append(h('button', { type: 'button', class: 'btn small', onclick: () => { T.listAll = true; renderList(); } }, `顯示全部 ${n} 回合`));
  }

  function render() {
    // 復原、刪除或換了一場比賽之後，游標可能指到不存在的回合
    if (T.cursor != null && !M().rallies[T.cursor]) { T.cursor = null; T.ending = false; }
    renderScore();
    renderPanel();
    renderList();
    app.afterRender?.();
    if (T.reveal) { const sel = T.reveal; T.reveal = null; reveal(root.querySelector(sel)); }
  }
  /**
   * 一拍的三個輸入（球種、球場、結束）上下排開，手機（桌機的矮視窗也是）放不進一個畫面：每點一下，就把下一個要點的地方捲到看得到的位置。
   * 只在元素被比分列或下方的按鈕列擋住時才捲，已經看得到就不動，避免畫面跳來跳去。
   */
  function reveal(el) {
    if (!el) return;
    const top = (scoreHost.getBoundingClientRect().bottom || 0) + 8;
    const bar = root.querySelector('.bm-ctl-btns');
    const bottom = (bar && getComputedStyle(bar).position === 'fixed' ? bar.getBoundingClientRect().top : window.innerHeight) - 8;
    const r = el.getBoundingClientRect();
    if (r.top >= top && r.bottom <= bottom) return;
    const dy = r.height > bottom - top || r.top < top ? r.top - top : r.bottom - bottom;
    window.scrollBy({ top: dy, behavior: 'instant' });
  }

  // ---------- 鍵盤 ----------
  function onKey(e) {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
    const v = app.video, m = M();
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === 'z' || e.key === 'Z')) { e.shiftKey ? app.redo() : app.undo(); return true; }
    if (ctrl && (e.key === 'y' || e.key === 'Y')) { app.redo(); return true; }
    if (ctrl || e.altKey) return false;
    if (e.code === 'Space') { if (v.has()) { v.paused() ? v.play() : v.pause(); T.autoPaused = false; return true; } return false; }
    if (e.key === 'ArrowLeft') { if (!v.has()) return false; e.shiftKey ? v.back(3) : v.frame(-1); return true; }
    if (e.key === 'ArrowRight') { if (!v.has()) return false; v.frame(1); return true; }
    if (e.key === 'Escape') { if (T.ending) { T.ending = false; render(); return true; } return false; }
    if (e.key === 'Enter') {
      if (T.cursor != null && (T.ending || m.meta.mode === 'rally') && T.cursor === liveIndex()) { saveRally(); return true; }
      if (e.shiftKey) { openEnd(); return true; }
      if (m.meta.mode === 'shot') { nextShot(); return true; }
      return false;
    }
    if (m.meta.mode !== 'shot') return false;
    const k = e.key.toUpperCase();
    if (k === 'H') { hit(); return true; }
    const r = T.cursor != null ? m.rallies[T.cursor] : null;
    if (!r || !r.shots[T.sel]) return false;
    const d = deriveRally(m, T.cursor, tlOf(T.cursor)), ds = d.shots[T.sel];
    const digit = /^(Digit|Numpad)([1-9])$/.exec(e.code);
    if (digit) { const z = +digit[2]; if (e.shiftKey) { setShot({ startZone: z }, '起點'); render(); } else pickEnd(z); return true; }
    if (k === 'O') { pickEnd('OUT'); return true; }
    if (k === 'N') { pickEnd('NET'); return true; }
    if (k === 'P' && dbl()) { const ps = playersOf(ds.team, disc()); setShot({ player: ps.find(p => p !== ds.player) ?? ps[0] }, '擊球者'); render(); return true; }
    const idx = TYPE_KEYS.indexOf(k);
    if (idx >= 0 && k.length === 1) {
      const types = shotTypeOptions(disc(), T.sel + 1).flatMap(g => g.types);
      if (types[idx]) { setShot({ type: types[idx] }, '球種'); render(); return true; }
    }
    return false;
  }

  return {
    render, onKey, hit, openEnd, saveRally, selectRally, pickEnd, nextShot,
    get state() { return T; },
    reset() { T.cursor = null; T.sel = 0; T.ending = false; T.autoPaused = false; T.listAll = false; T.liveOpen = false; },
    /** 復原／重做之後：「正在輸入」改由資料判斷（最後一回合沒有得分方）。 */
    afterHistory() { T.liveOpen = false; T.ending = T.ending && liveIndex() != null; },
  };
}

/** 快捷鍵表（畫面上顯示）。 */
export const SHORTCUTS = [
  ['空白鍵', '播放／暫停'], ['H', '擊球（記下這一刻）'], ['Q W E R …', '選球種（按鈕上的字母）'], ['1–9', '落點區域（接球方視角）'],
  ['Shift + 1–9', '起點區域（擊球者視角）'], ['O ／ N', '出界／掛網'], ['P', '換另一位擊球者（雙打）'], ['Enter', '下一拍／繼續播放；結束時＝存檔'],
  ['Shift + Enter', '結束回合'], ['← →', '前後一格'], ['Shift + ←', '後退 3 秒'], ['Ctrl + Z', '復原（Ctrl + Shift + Z 重做）'], ['Esc', '關掉結束回合'],
];
export { ZONE_NAME };
