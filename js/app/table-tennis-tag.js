// 桌球：標記畫面（規格 3.2）。比分列（全部自動）、影片（可沒有）、回合控制、逐拍輸入、結束回合、回合列表、鍵盤、復原／重做、自動存檔。
// 進行中的回合直接放進比賽紀錄（得分方空白＝還沒記完），所以重新整理也不會丟；比分與發球每次由規則引擎重算。DOM 一律用 h()。
import { h, fmtTime } from './shared/dom.js';
import { loadVideo, estimateFps } from './frames.js';
import { snapFps, frameStepTarget, frameLabel } from '../sports/table-tennis/video.js';
import { renderTable } from './table-tennis-table.js';
import {
  isDoubles, playersOf, shotTypeOptions, STROKE_HAND_NAME, DIRECTIONS, INITIATIVES, END_TYPES, ERROR_REASONS, DISTS, KIND_NAME, TEAM_NAME, other, gamesToWin,
} from '../sports/table-tennis/vocab.js';
import { scoreTimeline, currentState, gameScores, timelineIssues, scoringOf, setScoreStr, isEdited, expediteDefaultServer } from '../sports/table-tennis/rules.js';
import { addRally, updateRally, deleteRally, insertRally, addShot, updateShot, deleteShot, matchFinished, setGameFirst } from '../sports/table-tennis/model.js';
import { deriveMatch, deriveShots, suggestOutcome, hitterAt, handOf } from '../sports/table-tennis/derive.js';
import { endZoneLabel, placementOf } from '../sports/table-tennis/zones.js';
import { overlayData } from '../sports/table-tennis/overlay-data.js';
import { createPlaybackOverlay } from './shared/match-overlay.js';

/** 標註與總結卡的顏色（css/app.css 的 --cyan、--coral；畫在 canvas 上要寫實際的值）。 */
export const TT_COLORS = { Us: '#5FE3F0', Opp: '#FF7A59' };

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const UNDO_MAX = 100;
const editableTarget = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName || '') || e.target?.isContentEditable;
/** 焦點在按鈕、連結、摘要上時，Enter 與空白鍵是「按下它」，快捷鍵不搶（第 1 輪審查第 2 項）。 */
const activatable = (e) => !!e.target?.closest?.('button, a[href], summary, [role="button"]');

/**
 * 建立標記畫面。o：{ ctx, onChange(match)（每次修改後，給自動存檔）, onAnalysis(match), onSettings(match), onExport(match) }
 * 回傳 { el, open(match, { file, url }), close(), get match, undo(), redo(), state }
 */
export function createTagView(o) {
  const st = { match: null, undo: [], redo: [], editing: null, cur: null, url: null, msg: '' };
  const el = h('section', { id: 'view-table-tennis-tag', class: 'view table-tennis-view' });
  const head = h('div', { class: 'table-tennis-head' });
  const score = h('div', { class: 'table-tennis-scorebar', id: 'table-tennis-scorebar', 'aria-live': 'polite' });
  const videoWrap = h('div', { class: 'table-tennis-video', hidden: true });
  const video = h('video', { id: 'table-tennis-video', playsinline: true, preload: 'auto', muted: true });
  video.muted = true; video.playsInline = true;
  const seek = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: 0, class: 'table-tennis-seek', 'aria-label': '影片時間軸' });
  const marks = h('div', { class: 'table-tennis-marks', 'aria-hidden': 'true' });
  const clock = h('span', { class: 'table-tennis-clock mono', text: '0:00.00' });
  const rateSel = h('select', { 'aria-label': '播放速度' }, [0.25, 0.5, 1, 1.5, 2].map(r => h('option', { value: String(r), selected: r === 1 ? true : null }, `${r}×`)));
  const btnPlay = h('button', { type: 'button', class: 'btn small', id: 'table-tennis-play' }, '播放');
  // 逐格：量到影片的幀率就一次一格，量不到就一次 1/30 秒，按鈕照實寫（第 1 輪審查第 10 項）
  const btnPrev = h('button', { type: 'button', class: 'btn small', id: 'table-tennis-prev', onclick: () => stepFrame(-1) }, '◀ 1/30 秒');
  const btnNext = h('button', { type: 'button', class: 'btn small', id: 'table-tennis-next-frame', onclick: () => stepFrame(1) }, '1/30 秒 ▶');
  function frameLabels() {
    const fd = st.frameDur;
    const txt = frameLabel(st.fps);
    btnPrev.textContent = `◀ ${txt}`; btnNext.textContent = `${txt} ▶`;
    btnPrev.setAttribute('aria-label', fd ? '上一格' : '後退 1/30 秒'); btnNext.setAttribute('aria-label', fd ? '下一格' : '前進 1/30 秒');
  }
  async function measureFrames(url) {
    let v = null;
    try {
      v = await loadVideo(url);
      const f = await estimateFps(v, { sampleSec: 0.5 });
      const fs = snapFps(f);
      if (st.url === url && fs) { st.fps = fs; st.frameDur = 1 / fs; frameLabels(); }
    } catch { /* 量不到就維持 1/30 秒 */ } finally { if (v) { v.removeAttribute('src'); try { v.load(); } catch { /* 沒關係 */ } } }
  }
  // 看影片時的即時標註與面板（運科規格 A.6；平台的 match-overlay）：回合數、比分、每一拍的技術、得分方；面板是每位球員的擊球數與技術分布
  const stageEl = h('div', { class: 'table-tennis-stage' }, video);
  const ovToggle = h('input', { type: 'checkbox', id: 'table-tennis-ov', checked: true });
  const liveHost = h('div', { id: 'table-tennis-live-host' });
  const liveBox = h('details', { class: 'table-tennis-live', id: 'table-tennis-live', open: true }, h('summary', { text: '播放中的統計' }), liveHost);
  put(videoWrap, stageEl,
    h('div', { class: 'table-tennis-seekwrap' }, seek, marks),
    h('div', { class: 'table-tennis-transport' }, btnPlay,
      h('button', { type: 'button', class: 'btn small', onclick: () => stepTime(-3) }, '−3 秒'),
      btnPrev, btnNext,
      rateSel, clock),
    h('label', { class: 'check table-tennis-ovtoggle' }, ovToggle, ' 顯示標註（回合、比分、技術、得分方）'),
    liveBox);
  let ovCache = null;
  // 畫面藏起來（切到分析頁）或還沒排版時不畫：共用的 match-overlay 在寬度只有幾個像素時圓角半徑會變負數而丟例外
  // （docs/volleyball/PLATFORM_REQUESTS.md 第 4 項）
  const ovData = () => {
    if (!st.url || !st.match || stageEl.clientWidth < 80) return null;
    if (ovCache?.m === st.match) return ovCache.d;
    const d = overlayData(st.match, { colors: TT_COLORS });
    const has = d.shots.length > 0 || d.rallies.some(r => r.tStart != null);
    ovCache = { m: st.match, d: has ? d : null };
    return ovCache.d;
  };
  const playback = createPlaybackOverlay({ stage: stageEl, video, getData: ovData, toggle: ovToggle, panelHost: liveHost, details: liveBox });
  const controls = h('div', { class: 'table-tennis-controls card' });
  const shotPanel = h('div', { class: 'table-tennis-shotpanel card', hidden: true });
  const endPanel = h('div', { class: 'table-tennis-endpanel card', hidden: true });
  const status = h('p', { class: 'fine table-tennis-status', id: 'table-tennis-status', role: 'status' });
  const issues = h('div', { class: 'table-tennis-issues' });
  const list = h('div', { class: 'table-tennis-list card' });
  const keys = h('details', { class: 'table-tennis-keys card' }, h('summary', { text: '鍵盤快捷鍵（桌機）' }),
    h('div', { class: 'table-tennis-keygrid' }, [
      ['空白鍵', '播放／暫停'], ['H', '擊球（記時間）'], ['F／B', '正手／反手'], ['1–9', '落點'], ['N', '下網'], ['O', '出界'],
      ['Enter', '下一拍／確認'], ['← →', '前後一格（量不到幀率時 1/30 秒）'], ['Shift+←', '後退 3 秒'], ['Ctrl+Z', '復原'], ['Ctrl+Shift+Z', '重做'],
    ].map(([k, v]) => [h('kbd', { text: k }), h('span', { text: v })])));
  put(el, head, score, h('div', { class: 'table-tennis-taggrid', id: 'table-tennis-taggrid' }, h('div', { class: 'table-tennis-left' }, videoWrap), h('div', { class: 'table-tennis-right' }, controls, shotPanel, endPanel, status)), issues, list, keys);

  // ---------- 影片 ----------
  const vt = () => (st.url && Number.isFinite(video.currentTime) ? Math.round(video.currentTime * 1000) / 1000 : null);
  function stepTime(d) { if (!st.url) return; video.pause(); video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + d)); }
  // 跳到目標格的中間（第 2 輪審查第 3 項）；量不到幀率時一次 1/30 秒
  function stepFrame(n) {
    if (!st.url) return;
    video.pause();
    if (!st.frameDur) { stepTime(n / 30); return; }
    video.currentTime = Math.min(video.duration || Infinity, frameStepTarget(video.currentTime, n, st.frameDur));
  }
  function togglePlay() { if (!st.url) return; if (video.paused) video.play().catch(() => {}); else video.pause(); }
  btnPlay.addEventListener('click', togglePlay);
  rateSel.addEventListener('change', () => { video.playbackRate = Number(rateSel.value); });
  video.addEventListener('play', () => { btnPlay.textContent = '暫停'; });
  video.addEventListener('pause', () => { btnPlay.textContent = '播放'; });
  video.addEventListener('timeupdate', () => { clock.textContent = fmtTime(video.currentTime); if (document.activeElement !== seek) seek.value = String(video.currentTime); });
  video.addEventListener('loadedmetadata', () => { seek.max = String(video.duration || 1); drawMarks(); });
  seek.addEventListener('input', () => { video.currentTime = Number(seek.value); });
  function drawMarks() {
    marks.textContent = '';
    const d = video.duration;
    if (!st.match || !Number.isFinite(d) || d <= 0) return;
    for (const r of st.match.rallies) if (Number.isFinite(r.tStart)) {
      const w = Number.isFinite(r.tEnd) ? Math.max(0.4, (r.tEnd - r.tStart) / d * 100) : 0.4;
      put(marks, h('i', { style: { left: `${(r.tStart / d) * 100}%`, width: `${w}%` }, class: r.winner === 'Us' ? 'table-tennis-mk-us' : r.winner === 'Opp' ? 'table-tennis-mk-opp' : '' }));
    }
  }

  // ---------- 修改與復原 ----------
  function commit(next, msg = '') {
    if (!next || next === st.match) return;
    st.undo.push(st.match); if (st.undo.length > UNDO_MAX) st.undo.shift();
    st.redo = [];
    st.match = next; st.msg = msg;
    o.onChange?.(st.match);
    render();
  }
  function undo() { if (!st.undo.length) return; st.redo.push(st.match); st.match = st.undo.pop(); st.msg = '已復原。'; o.onChange?.(st.match); render(); }
  function redo() { if (!st.redo.length) return; st.undo.push(st.match); st.match = st.redo.pop(); st.msg = '已重做。'; o.onChange?.(st.match); render(); }

  const nameOf = (p) => {
    if (!p) return '—';
    const t = p.team === 'Us' ? st.match.meta.us : st.match.meta.opp;
    const n = t.players.find(x => x.id === p.player)?.name;
    return n ? `${n}` : `${TEAM_NAME[p.team]} ${p.player}`;
  };
  const lastRally = () => st.match.rallies[st.match.rallies.length - 1];
  const inProgress = () => { const r = lastRally(); return !!r && r.kind === 'point' && r.winner == null && !r.__done; };
  const shotMode = () => st.match.meta.mode === 'shot';

  // ---------- 動作 ----------
  function startRally() {
    if (matchFinished(st.match)) { st.msg = '比賽已經分出勝負，不能再開新回合（要先改設定或刪回合）。'; render(); return; }
    if (inProgress()) return;
    st.cur = null;
    commit(addRally(st.match, { tStart: vt() }), '回合開始。');
  }
  function hitShot() {
    // 比賽結束（或其他原因）沒能開始新回合時就停下，不可以把擊球加到已經記完的最後一回合（第 1 輪審查第 1 項）
    if (!inProgress()) { startRally(); if (!inProgress()) return; }
    if (!shotMode()) return;
    const ri = st.match.rallies.length - 1;
    const r = st.match.rallies[ri];
    const tl = scoreTimeline(st.match)[ri];
    const who = hitterAt(tl, r.shots.length + 1, st.match.meta.discipline);
    // 正手／反手預設沿用這位球員上一拍
    let hand = null;
    for (let i = st.match.rallies.length - 1; i >= 0 && hand == null; i--) {
      const ss = st.match.rallies[i].shots;
      for (let k = ss.length - 1; k >= 0; k--) if (ss[k].team === who?.team && ss[k].player === who?.player && ss[k].hand) { hand = ss[k].hand; break; }
    }
    st.cur = r.shots.length;
    commit(addShot(st.match, ri, { t: vt(), hand }), `第 ${r.shots.length + 1} 拍：${nameOf(who)}`);
  }
  function setShot(patch) {
    const ri = st.match.rallies.length - 1;
    if (!inProgress() || st.cur == null) return;
    commit(updateShot(st.match, ri, st.cur, patch));
  }
  function prevStep() {
    const ri = st.match.rallies.length - 1;
    if (!inProgress()) return;
    const n = st.match.rallies[ri].shots.length;
    if (n) { commit(deleteShot(st.match, ri, n - 1), '已刪掉最後一拍。'); st.cur = n - 2 >= 0 ? n - 2 : null; }
    else commit(deleteRally(st.match, ri), '已取消這個回合。');
  }
  function endRally() {
    const ri = st.match.rallies.length - 1;
    const r = st.match.rallies[ri];
    if (!inProgress()) return;
    if (shotMode()) {
      const last = r.shots[r.shots.length - 1];
      if (!last) { st.msg = '還沒有記任何一拍；只記回合請改用「只記回合」模式，或用「判罰一分」。'; render(); return; }
      if (last.endZone == null) { st.msg = '最後一拍一定要填落點（或下網、出界）。'; render(); return; }
    }
    st.ending = { tEnd: vt() };
    render();
  }
  function confirmEnd(winner, endType, errorReason, totalShots) {
    const ri = st.match.rallies.length - 1;
    const patch = { winner, endType: endType || null, errorReason: errorReason || null, tEnd: st.ending?.tEnd ?? lastRally().tEnd ?? null };
    if (!shotMode()) patch.totalShots = Number.isInteger(totalShots) ? totalShots : null;
    st.ending = null; st.cur = null;
    commit(updateRally(st.match, ri, patch), `已存：${winner === 'Us' ? '我方' : '對方'}得分。`);
    if (matchFinished(st.match)) { st.msg = '比賽結束。'; render(); }
  }
  function letRally() {
    st.cur = null; st.ending = null;
    if (inProgress()) commit(updateRally(st.match, st.match.rallies.length - 1, { kind: 'let', tEnd: vt() }), '重發：不計分，同一人重發。');
    else commit(addRally(st.match, { kind: 'let', tStart: vt(), tEnd: vt() }), '重發：不計分，同一人重發。');
  }
  function penalty(team) {
    if (matchFinished(st.match)) return;
    if (inProgress() && lastRally().shots.length) { st.msg = '這個回合已經記了擊球：請先結束回合（或按「上一步」刪掉擊球），再記判罰。'; render(); return; }
    const base = inProgress() ? deleteRally(st.match, st.match.rallies.length - 1) : st.match;
    st.cur = null; st.ending = null;
    commit(addRally(base, { kind: 'penalty', winner: team, tStart: vt(), note: '判罰一分' }), `判罰一分給${team === 'Us' ? '我方' : '對方'}。`);
  }
  function expediteFrom(serverCode) {
    const [team, player] = serverCode.split('_');
    const tl = currentState(st.match);
    const recv = isDoubles(st.match.meta.discipline) ? (tl.receiver && tl.receiver.team !== team ? tl.receiver : { team: other(team), player: playersOf(other(team), st.match.meta.discipline)[0] }) : null;
    if (!inProgress()) commit(addRally(st.match, { tStart: vt(), expediteStart: true, override: { server: { team, player }, receiver: recv } }), '從這一球起輪換發球：每球換發。');
    else commit(updateRally(st.match, st.match.rallies.length - 1, { expediteStart: true, override: { server: { team, player }, receiver: recv } }), '從這一球起輪換發球：每球換發。');
  }

  /** 輪換發球法的開始：預設選規則推出的下一位發球者；說明兩種情況（第 1 輪審查第 11 項）。 */
  function expediteBox(cs, servers) {
    const def = expediteDefaultServer(st.match);
    const sel = h('select', { id: 'table-tennis-expedite', 'aria-label': '輪換發球法開始時的發球者' },
      servers.map(p => h('option', { value: `${p.team}_${p.player}`, selected: def && def.team === p.team && def.player === p.player ? true : null }, nameOf(p))));
    const n = cs.scoreBefore.us + cs.scoreBefore.opp;
    return h('div', { class: 'table-tennis-expbox' },
      h('label', { class: 'field inline' }, h('span', { text: '輪換發球法，這一球的發球者：' }), sel),
      h('button', { type: 'button', class: 'btn small', id: 'table-tennis-expedite-go', onclick: () => expediteFrom(sel.value) }, '從這一球起輪換發球'),
      h('p', { class: 'fine', text: '預設是上一球的接發者：中斷時球不在比賽中，由上一球的接發者發球。中斷時球還在比賽中，由這一球原本的發球者重發，請改選他。這一局還沒打任何一球時預設照比分推。輪換發球法一般不在這一局雙方合計 18 分以後才開始。以上請依你用的規則書確認。' }),
      n >= 18 ? h('p', { class: 'notice', text: `這一局已經 ${cs.scoreBefore.us}–${cs.scoreBefore.opp}（合計 ${n} 分），通常不會在這時才開始輪換發球法。` }) : null);
  }

  // ---------- 畫面 ----------
  function render() {
    const m = st.match;
    if (!m) return;
    try { playback.draw(); } catch (e) { console.warn(e); }   // 標註畫不出來不能擋住標記畫面
    const disc = m.meta.discipline;
    const sc = scoringOf(m);
    const cs = currentState(m);
    const games = gameScores(m);
    const done = matchFinished(m);
    head.textContent = '';
    put(head, h('h2', { text: m.meta.title || '比賽標記' }), h('div', { class: 'table-tennis-headacts' },
      h('button', { type: 'button', class: 'btn small', id: 'table-tennis-to-analysis', onclick: () => o.onAnalysis?.(st.match) }, '看分析'),
      h('button', { type: 'button', class: 'btn small', onclick: () => o.onSettings?.(st.match) }, '改設定'),
      h('button', { type: 'button', class: 'btn small', onclick: () => o.onExport?.(st.match) }, '匯出'),
      h('button', { type: 'button', class: 'btn small', id: 'table-tennis-undo', disabled: st.undo.length ? null : true, onclick: undo }, '復原'),
      h('button', { type: 'button', class: 'btn small', id: 'table-tennis-redo', disabled: st.redo.length ? null : true, onclick: redo }, '重做')));
    if (m.meta.demo) put(head, h('p', { class: 'notice', text: '這是模擬資料（示範比賽），不是真實比賽。' }));
    // 比分列
    score.textContent = '';
    const edited = isEdited(m);
    const gamesLine = edited ? '精華剪輯：比分不推導' : `局分 ${games.filter(g => g.done).reduce((a, g) => a + (g.us > g.opp ? 1 : 0), 0)}–${games.filter(g => g.done).reduce((a, g) => a + (g.opp > g.us ? 1 : 0), 0)}（${sc.bestOf} 局 ${gamesToWin(sc.bestOf)} 勝）`;
    const flags = [];
    if (!edited && !done) {
      if (cs.matchPointFor) flags.push(`${TEAM_NAME[cs.matchPointFor]}賽末點`);
      else if (cs.gamePointFor) flags.push(`${TEAM_NAME[cs.gamePointFor]}局點`);
      if (cs.isKeyPoint) flags.push('關鍵分');
      if (cs.isDeuce) flags.push('平分（每球換發）');
      if (cs.deciding) flags.push(`決勝局：先到 ${sc.decidingSwitchAt} 分時換邊`);
      if (cs.expedite) flags.push('輪換發球法');
    }
    const prev = m.rallies.length ? scoreTimeline(m)[m.rallies.length - 1] : null;
    if (prev?.endsSwitchedAfter) flags.push('換邊（決勝局）');
    else if (prev?.gameOver && !prev.matchOver) flags.push('換邊（新的一局）');
    put(score, 
      h('div', { class: 'table-tennis-score-main' },
        h('span', { class: 'table-tennis-team-us', text: m.meta.us.name || '我方' }),
        h('b', { class: 'table-tennis-pts', id: 'table-tennis-pts', text: edited ? '?–?' : done ? '比賽結束' : `${cs.scoreBefore.us}–${cs.scoreBefore.opp}` }),
        h('span', { class: 'table-tennis-team-opp', text: m.meta.opp.name || '對方' })),
      h('div', { class: 'table-tennis-score-sub' }, h('span', { text: `第 ${cs.game} 局　${gamesLine}` }),
        games.length ? h('span', { class: 'mono', text: games.map(g => `${g.us}-${g.opp}`).join('　') }) : null),
      done ? null : h('div', { class: 'table-tennis-serve', id: 'table-tennis-serve' },
        h('span', {}, '發球：', h('b', { id: 'table-tennis-server', 'data-code': cs.server ? `${cs.server.team}_${cs.server.player}` : '', text: cs.server ? nameOf(cs.server) : '（未知）' })),
        cs.serveNo ? h('span', { id: 'table-tennis-serveno', 'data-n': String(cs.serveNo), text: `這一輪第 ${cs.serveNo}／${cs.expedite || cs.isDeuce ? 1 : sc.serveEvery} 球` }) : null,
        isDoubles(disc) && cs.receiver ? h('span', {}, '接發：', h('b', { id: 'table-tennis-receiver', 'data-code': `${cs.receiver.team}_${cs.receiver.player}`, text: nameOf(cs.receiver) })) : null),
      flags.length ? h('div', { class: 'table-tennis-flags', id: 'table-tennis-flags' }, flags.map(f => h('span', { class: 'table-tennis-flag', text: f }))) : null);
    // 回合控制
    controls.textContent = '';
    const prog = inProgress();
    const servers = ['Us', 'Opp'].flatMap(t => playersOf(t, disc).map(p => ({ team: t, player: p })));
    put(controls, 
      h('div', { class: 'table-tennis-ctlrow' },
        prog ? null : h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-start', disabled: done ? true : null, onclick: startRally }, shotMode() ? '開始回合' : '開始（記時間）'),
        prog && shotMode() ? h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-hit', onclick: hitShot }, '擊球（H）') : null,
        prog ? h('button', { type: 'button', class: 'btn', id: 'table-tennis-end', onclick: endRally }, shotMode() ? '結束回合' : '結束（記時間）') : null),
      h('div', { class: 'table-tennis-ctlrow table-tennis-small' },
        h('button', { type: 'button', class: 'btn small', id: 'table-tennis-let', disabled: done ? true : null, onclick: letRally }, '重發（擦網等）'),
        h('button', { type: 'button', class: 'btn small', id: 'table-tennis-pen-us', disabled: done ? true : null, onclick: () => penalty('Us') }, '判罰一分給我方'),
        h('button', { type: 'button', class: 'btn small', id: 'table-tennis-pen-opp', disabled: done ? true : null, onclick: () => penalty('Opp') }, '判罰一分給對方'),
        sc.expedite && !cs.expedite && !done ? expediteBox(cs, servers) : null),
      // 雙打第 2 局以後：局開始時選這一局的先發球員（隊伍由規則決定；先接發者由規則推）
      !done && !prog && !edited && isDoubles(disc) && cs.game > 1 && cs.scoreBefore.us + cs.scoreBefore.opp === 0 && !m.rallies.some(r => r.game === cs.game && r.kind !== 'let')
        ? h('label', { class: 'field inline' }, h('span', { text: `第 ${cs.game} 局先發球員：` }),
          h('select', { id: 'table-tennis-game-first', onchange: (e) => { const [team, player] = e.target.value.split('_'); commit(setGameFirst(st.match, cs.game, { team, player }), `第 ${cs.game} 局由 ${nameOf({ team, player })} 先發。`); } },
            playersOf(cs.server.team, disc).map(p => h('option', { value: `${cs.server.team}_${p}`, selected: cs.server.player === p ? true : null }, nameOf({ team: cs.server.team, player: p })))))
        : null,
      done ? h('p', { class: 'notice', text: '比賽已經分出勝負。要再記回合，請先改設定或刪掉回合。' }) : null);
    // 逐拍輸入
    renderShotPanel(prog);
    renderEndPanel(prog);
    status.textContent = st.msg || '';
    // 自我檢查
    issues.textContent = '';
    const iss = timelineIssues(m).filter(x => x.code !== 'unfinished' || x.index < m.rallies.length - 1);
    if (iss.length) put(issues, h('div', { class: 'notice', role: 'note' }, h('b', { text: '檢查：' }), h('ul', {}, iss.slice(0, 6).map(x => h('li', { text: x.msg })))));
    renderList();
    drawMarks();
  }

  function renderShotPanel(prog) {
    shotPanel.textContent = '';
    const m = st.match;
    shotPanel.hidden = !(prog && shotMode()) || !!st.ending;
    if (shotPanel.hidden) return;
    const ri = m.rallies.length - 1, r = m.rallies[ri];
    const tl = scoreTimeline(m)[ri];
    const ds = deriveShots(m, r, tl);
    if (st.cur == null || st.cur >= r.shots.length) st.cur = r.shots.length ? r.shots.length - 1 : null;
    const nextWho = hitterAt(tl, r.shots.length + 1, m.meta.discipline);
    put(shotPanel, h('div', { class: 'table-tennis-shotchips', id: 'table-tennis-shotchips' },
      ds.map((s, k) => h('button', { type: 'button', class: 'chip' + (k === st.cur ? ' on' : ''), 'data-shot': k + 1, onclick: () => { st.cur = k; render(); } },
        h('b', { text: `${k + 1}` }), `${nameOf(s.hitter)}${s.endZone != null ? '・' + endZoneLabel(s.endZone) : ''}`))));
    if (st.cur == null) { put(shotPanel, h('p', { class: 'fine', text: `按「擊球」記第 1 拍（發球：${nameOf(nextWho)}）。` })); return; }
    const s = r.shots[st.cur], d = ds[st.cur];
    const no = st.cur + 1;
    put(shotPanel, h('div', { class: 'table-tennis-shothead' },
      h('b', { id: 'table-tennis-hitter', 'data-code': d.hitterCode || '', text: `第 ${no} 拍：${nameOf(d.hitter)}` }),
      h('span', { class: 'fine', text: s.t != null ? fmtTime(s.t) : '（沒有時間）' }),
      d.hitterMismatch ? h('span', { class: 'table-tennis-warn', text: '擊球順序和規則不一致' }) : null));
    put(shotPanel, h('div', { class: 'table-tennis-hands' }, ['FH', 'BH'].map(hd => h('button', {
      type: 'button', class: 'btn table-tennis-big' + (s.hand === hd ? ' on' : ''), 'data-hand': hd, 'aria-pressed': s.hand === hd ? 'true' : 'false', onclick: () => setShot({ hand: s.hand === hd ? null : hd }),
    }, `${STROKE_HAND_NAME[hd]}（${hd === 'FH' ? 'F' : 'B'}）`))));
    const types = h('div', { class: 'table-tennis-types' });
    for (const g of shotTypeOptions(no)) put(types, h('div', { class: 'table-tennis-typegroup' }, h('span', { class: 'table-tennis-glabel', text: g.name }),
      h('div', { class: 'chips' }, g.types.map(t => h('button', { type: 'button', class: 'chip' + (s.type === t ? ' on' : ''), 'data-type': t, 'aria-pressed': s.type === t ? 'true' : 'false', onclick: () => setShot({ type: s.type === t ? null : t }) }, t)))));
    put(shotPanel, types);
    const tbl = h('div', { class: 'table-tennis-tblhost' });
    renderTable(tbl, { target: d.hitter ? other(d.hitter.team) : 'Opp', selected: s.endZone, onPick: (z) => setShot({ endZone: s.endZone === z ? null : z }) });
    put(shotPanel, h('div', { class: 'table-tennis-glabel', text: `落點（${d.hitter ? (d.hitter.team === 'Us' ? '對方' : '我方') : '接球方'}半桌）${no === st.match.rallies[ri].shots.length ? '：最後一拍一定要填' : ''}` }), tbl);
    const sel = (name, opts, v, auto, id) => h('label', { class: 'field inline' }, h('span', { text: name }),
      h('select', { id, onchange: (e) => setShot({ [id.replace('table-tennis-', '')]: e.target.value || null }) },
        h('option', { value: '' }, `自動${auto ? `（${auto}）` : ''}`), opts.map(x => h('option', { value: x, selected: v === x ? true : null }, x))));
    put(shotPanel, h('div', { class: 'table-tennis-auto-fields' },
      sel('方向', DIRECTIONS, s.direction, d.direction.src === 'auto' ? d.direction.v : null, 'table-tennis-direction'),
      sel('主動性', INITIATIVES, s.initiative, d.initiative.src === 'auto' ? d.initiative.v : null, 'table-tennis-initiative'),
      h('label', { class: 'field inline' }, h('span', { text: '離台' }), h('select', { onchange: (e) => setShot({ dist: e.target.value || null }) }, h('option', { value: '' }, '—'), DISTS.map(x => h('option', { value: x, selected: s.dist === x ? true : null }, x)))),
      d.placement ? h('span', { class: 'fine', text: `落點：${d.placement}` }) : null));
    put(shotPanel, h('div', { class: 'table-tennis-ctlrow' },
      h('button', { type: 'button', class: 'btn', id: 'table-tennis-next', onclick: hitShot }, '下一拍（Enter）'),
      h('button', { type: 'button', class: 'btn ghost', id: 'table-tennis-back', onclick: prevStep }, '上一步')));
  }

  function renderEndPanel(prog) {
    endPanel.textContent = '';
    const m = st.match;
    const show = prog && (!!st.ending || (!shotMode() && lastRally()?.tEnd != null && false));
    endPanel.hidden = !show;
    if (!show) return;
    const ri = m.rallies.length - 1, r = m.rallies[ri];
    const tl = scoreTimeline(m)[ri];
    const sug = shotMode() ? suggestOutcome(deriveShots(m, r, tl)) : { winner: null, endType: null, errorReason: null };
    const v = { winner: sug.winner, endType: sug.endType, errorReason: sug.errorReason };
    const winBtns = h('div', { class: 'table-tennis-hands' });
    const drawWin = () => { winBtns.textContent = ''; for (const t of ['Us', 'Opp']) put(winBtns, h('button', { type: 'button', class: 'btn table-tennis-big' + (v.winner === t ? ' on' : ''), 'data-winner': t, 'aria-pressed': v.winner === t ? 'true' : 'false', onclick: () => { v.winner = t; drawWin(); } }, `${t === 'Us' ? (m.meta.us.name || '我方') : (m.meta.opp.name || '對方')}得分${t === 'Us' ? '（←）' : '（→）'}`)); };
    drawWin();
    const et = h('select', { id: 'table-tennis-endtype' }, h('option', { value: '' }, '—'), END_TYPES.map(x => h('option', { value: x, selected: v.endType === x ? true : null }, x)));
    const er = h('select', { id: 'table-tennis-errreason' }, h('option', { value: '' }, '—'), ERROR_REASONS.map(x => h('option', { value: x, selected: v.errorReason === x ? true : null }, x)));
    const tot = h('input', { type: 'number', min: 0, max: 400, id: 'table-tennis-total', value: r.totalShots ?? '', 'aria-label': '總拍數' });
    put(endPanel, h('h3', { text: '結束回合' }),
      shotMode() && sug.winner ? h('p', { class: 'fine', text: `建議：${TEAM_NAME[sug.winner]}得分（${sug.endType}${sug.errorReason ? '、' + sug.errorReason : ''}）。確認或修改後存檔。` }) : null,
      winBtns,
      h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', { text: '結局' }), et), h('label', { class: 'field' }, h('span', { text: '失誤原因' }), er),
        shotMode() ? null : h('label', { class: 'field' }, h('span', { text: '總拍數（可空）' }), tot)),
      h('div', { class: 'table-tennis-ctlrow' },
        h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-confirm', onclick: () => { if (!v.winner) { st.msg = '請選得分方。'; render(); return; } confirmEnd(v.winner, et.value, er.value, tot.value === '' ? null : Math.round(Number(tot.value))); } }, '確認存檔（Enter）'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => { st.ending = null; render(); } }, '還沒結束')));
    st.endConfirm = () => { if (v.winner) confirmEnd(v.winner, et.value, er.value, tot.value === '' ? null : Math.round(Number(tot.value))); };
    st.endPick = (t) => { v.winner = t; drawWin(); };
  }

  function renderList() {
    list.textContent = '';
    const m = st.match;
    const dm = deriveMatch(m);
    put(list, h('div', { class: 'card-head' }, h('h3', { text: `回合列表（${m.rallies.length}）` }), h('span', { class: 'sub', text: '最近的在上' })));
    if (!m.rallies.length) { put(list, h('p', { class: 'fine', text: '還沒有回合。' })); return; }
    const ul = h('ol', { class: 'table-tennis-rallies', id: 'table-tennis-rallies', reversed: true });
    for (let i = dm.length - 1; i >= 0; i--) {
      const d = dm[i], r = m.rallies[i], e = d.tl;
      const editing = st.editing === i;
      const li = h('li', { class: 'table-tennis-rally' + (e.afterMatch ? ' table-tennis-after' : ''), 'data-rally': r.id },
        h('div', { class: 'table-tennis-rally-main' },
          h('b', { class: 'mono', text: r.id }), h('span', { class: 'mono', text: setScoreStr(e) }),
          h('span', { text: r.kind !== 'point' ? KIND_NAME[r.kind] : `${nameOf(e.server)} 發${e.serveNo ? `（第 ${e.serveNo} 球）` : ''}` }),
          h('span', { text: d.total != null ? `${d.total} 拍` : '' }),
          h('span', { class: r.winner === 'Us' ? 'table-tennis-w-us' : r.winner === 'Opp' ? 'table-tennis-w-opp' : '', text: r.winner ? `${TEAM_NAME[r.winner]}得分` : r.kind === 'let' ? '' : '未記完' }),
          r.endType ? h('span', { class: 'fine', text: r.endType + (r.errorReason ? `／${r.errorReason}` : '') }) : null,
          r.auto ? h('span', { class: 'table-tennis-autotag', text: r.auto.autoFields?.length ? '自動' : '自動＋人工' }) : null,
          d.mismatch ? h('span', { class: 'table-tennis-warn', text: '擊球順序和規則不一致' }) : null,
          e.afterMatch ? h('span', { class: 'table-tennis-warn', text: '比賽結束後' }) : null),
        h('div', { class: 'table-tennis-rally-acts' },
          st.url && Number.isFinite(r.tStart) ? h('button', { type: 'button', class: 'btn small', onclick: () => { video.currentTime = r.tStart; video.play().catch(() => {}); } }, '看影片') : null,
          h('button', { type: 'button', class: 'btn small', 'data-act': 'edit', onclick: () => { st.editing = editing ? null : i; render(); } }, editing ? '收起' : '修改'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'insert', onclick: () => { commit(insertRally(st.match, i, {}), `已在 ${r.id} 前插入一個回合。`); st.editing = i; render(); } }, '前面插入'),
          h('button', { type: 'button', class: 'btn small table-tennis-danger', 'data-act': 'delete', onclick: () => { if (confirm(`刪掉 ${r.id}？`)) { commit(deleteRally(st.match, i), `已刪掉 ${r.id}。`); st.editing = null; } } }, '刪除')));
      if (editing) put(li, rallyEditor(i, d));
      put(ul, li);
    }
    put(list, ul);
  }

  function rallyEditor(i, d) {
    const m = st.match, r = m.rallies[i];
    const disc = m.meta.discipline;
    const upd = (patch) => commit(updateRally(st.match, i, patch));
    const box = h('div', { class: 'table-tennis-editor' });
    const people = ['Us', 'Opp'].flatMap(t => playersOf(t, disc).map(p => ({ team: t, player: p })));
    put(box, h('div', { class: 'fields' },
      h('label', { class: 'field' }, h('span', { text: '種類' }), h('select', { 'data-f': 'kind', onchange: (e) => upd({ kind: e.target.value }) }, Object.entries(KIND_NAME).map(([k, v]) => h('option', { value: k, selected: r.kind === k ? true : null }, v)))),
      r.kind === 'let' ? null : h('label', { class: 'field' }, h('span', { text: '得分方' }), h('select', { 'data-f': 'winner', onchange: (e) => upd({ winner: e.target.value || null }) }, h('option', { value: '' }, '未記'), ['Us', 'Opp'].map(t => h('option', { value: t, selected: r.winner === t ? true : null }, TEAM_NAME[t])))),
      r.kind === 'let' ? null : h('label', { class: 'field' }, h('span', { text: '結局' }), h('select', { onchange: (e) => upd({ endType: e.target.value || null }) }, h('option', { value: '' }, '—'), END_TYPES.map(x => h('option', { value: x, selected: r.endType === x ? true : null }, x)))),
      r.kind === 'let' ? null : h('label', { class: 'field' }, h('span', { text: '失誤原因' }), h('select', { onchange: (e) => upd({ errorReason: e.target.value || null }) }, h('option', { value: '' }, '—'), ERROR_REASONS.map(x => h('option', { value: x, selected: r.errorReason === x ? true : null }, x)))),
      r.shots.length ? null : h('label', { class: 'field' }, h('span', { text: '總拍數（可空）' }), h('input', { type: 'number', min: 0, max: 400, value: r.totalShots ?? '', onchange: (e) => upd({ totalShots: e.target.value === '' ? null : Math.round(Number(e.target.value)) }) })),
      h('label', { class: 'field' }, h('span', { text: '這一球的發球者（手動指定；留空＝照規則）' }), h('select', { 'data-f': 'override', onchange: (e) => {
        if (!e.target.value) { upd({ override: null }); return; }
        const [team, player] = e.target.value.split('_');
        const recv = isDoubles(disc) ? (d.tl.receiver && d.tl.receiver.team !== team ? d.tl.receiver : { team: other(team), player: playersOf(other(team), disc)[0] }) : null;
        upd({ override: { server: { team, player }, receiver: recv } });
      } }, h('option', { value: '' }, '照規則'), people.map(p => h('option', { value: `${p.team}_${p.player}`, selected: r.override?.server && r.override.server.team === p.team && r.override.server.player === p.player ? true : null }, nameOf(p))))),
      isDoubles(disc) && r.override ? h('label', { class: 'field' }, h('span', { text: '這一球的接發者' }), h('select', { onchange: (e) => { const [team, player] = e.target.value.split('_'); upd({ override: { ...r.override, receiver: { team, player } } }); } },
        people.filter(p => p.team !== r.override.server.team).map(p => h('option', { value: `${p.team}_${p.player}`, selected: r.override.receiver?.player === p.player ? true : null }, nameOf(p))))) : null,
      h('label', { class: 'field' }, h('span', { text: '開始（秒）' }), h('input', { type: 'number', step: 0.01, min: 0, value: r.tStart ?? '', onchange: (e) => upd({ tStart: e.target.value === '' ? null : Number(e.target.value) }) })),
      h('label', { class: 'field' }, h('span', { text: '結束（秒）' }), h('input', { type: 'number', step: 0.01, min: 0, value: r.tEnd ?? '', onchange: (e) => upd({ tEnd: e.target.value === '' ? null : Number(e.target.value) }) })),
      h('label', { class: 'field' }, h('span', { text: '備註' }), h('input', { maxlength: 500, value: r.note || '', onchange: (e) => upd({ note: e.target.value }) }))));
    if (r.kind !== 'penalty' && shotMode()) {
      const tbl = h('table', { class: 'table-tennis-shottable' }, h('thead', {}, h('tr', {}, ['拍', '擊球者', '正反手', '技術', '落點', ''].map(x => h('th', { text: x })))));
      const tb = h('tbody');
      d.shots.forEach((s, k) => {
        const hs = r.shots[k];
        put(tb, h('tr', { 'data-shot': k + 1 },
          h('td', { text: String(k + 1) }),
          h('td', {}, h('select', { 'aria-label': '擊球者', onchange: (e) => { if (!e.target.value) commit(updateShot(st.match, i, k, { fixed: false, team: null, player: null })); else { const [team, player] = e.target.value.split('_'); commit(updateShot(st.match, i, k, { fixed: true, team, player })); } } },
            h('option', { value: '' }, `照規則（${nameOf(s.ruleHitter)}）`), people.map(p => h('option', { value: `${p.team}_${p.player}`, selected: hs.fixed && hs.team === p.team && hs.player === p.player ? true : null }, nameOf(p))))),
          h('td', {}, h('select', { 'aria-label': '正反手', onchange: (e) => commit(updateShot(st.match, i, k, { hand: e.target.value || null })) }, h('option', { value: '' }, '—'), ['FH', 'BH'].map(x => h('option', { value: x, selected: hs.hand === x ? true : null }, STROKE_HAND_NAME[x])))),
          h('td', {}, h('select', { 'aria-label': '技術', onchange: (e) => commit(updateShot(st.match, i, k, { type: e.target.value || null })) }, h('option', { value: '' }, '—'), shotTypeOptions(k + 1).flatMap(g => g.types).map(x => h('option', { value: x, selected: hs.type === x ? true : null }, x)))),
          h('td', {}, h('select', { 'aria-label': '落點', 'data-f': 'endZone', onchange: (e) => commit(updateShot(st.match, i, k, { endZone: e.target.value === '' ? null : /^\d$/.test(e.target.value) ? Number(e.target.value) : e.target.value })) },
            h('option', { value: '' }, '—'), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(z => h('option', { value: String(z), selected: hs.endZone === z ? true : null }, `${z}（${placementOf(z, handOf(st.match, s.receiver))}）`)), h('option', { value: 'NET', selected: hs.endZone === 'NET' ? true : null }, '下網'), h('option', { value: 'OUT', selected: hs.endZone === 'OUT' ? true : null }, '出界'))),
          h('td', {}, h('button', { type: 'button', class: 'btn small table-tennis-danger', 'data-act': 'delshot', onclick: () => commit(deleteShot(st.match, i, k), `已刪掉 ${r.id} 第 ${k + 1} 拍。`) }, '刪'))));
      });
      put(tbl, tb);
      put(box, h('div', { class: 'table-wrap' }, tbl), h('button', { type: 'button', class: 'btn small', 'data-act': 'addshot', onclick: () => commit(addShot(st.match, i, {}), `已在 ${r.id} 加一拍。`) }, '加一拍'));
    }
    return box;
  }

  // ---------- 鍵盤 ----------
  function onKey(e) {
    if (el.hidden || !st.match || editableTarget(e)) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if ((k === 'Enter' || k === ' ') && activatable(e)) return;
    if (st.ending) {
      if (k === 'ArrowLeft') { e.preventDefault(); st.endPick?.('Us'); return; }
      if (k === 'ArrowRight') { e.preventDefault(); st.endPick?.('Opp'); return; }
      if (k === 'Enter') { e.preventDefault(); st.endConfirm?.(); return; }
    }
    if (k === ' ') { if (!st.url) return; e.preventDefault(); togglePlay(); return; }
    if (k === 'ArrowLeft') { e.preventDefault(); if (e.shiftKey) stepTime(-3); else stepFrame(-1); return; }
    if (k === 'ArrowRight') { e.preventDefault(); stepFrame(1); return; }
    if (k === 'h' || k === 'H') { e.preventDefault(); hitShot(); return; }
    if (!inProgress() || !shotMode()) return;
    if (k === 'f' || k === 'F') { e.preventDefault(); setShot({ hand: 'FH' }); return; }
    if (k === 'b' || k === 'B') { e.preventDefault(); setShot({ hand: 'BH' }); return; }
    if (/^[1-9]$/.test(k)) { e.preventDefault(); setShot({ endZone: Number(k) }); return; }
    if (k === 'n' || k === 'N') { e.preventDefault(); setShot({ endZone: 'NET' }); return; }
    if (k === 'o' || k === 'O') { e.preventDefault(); setShot({ endZone: 'OUT' }); return; }
    if (k === 'Enter') { e.preventDefault(); hitShot(); }
  }
  document.addEventListener('keydown', onKey);

  return {
    el, state: st,
    get match() { return st.match; },
    open(match, { url = null } = {}) {
      st.match = match; st.undo = []; st.redo = []; st.editing = null; st.cur = null; st.ending = null; st.msg = '';
      if (st.url && st.url !== url) { video.removeAttribute('src'); video.load(); }
      st.url = url;
      videoWrap.hidden = !url;
      el.querySelector('#table-tennis-taggrid')?.classList.toggle('table-tennis-novideo', !url);
      if (url && video.src !== url) { video.src = url; video.playbackRate = Number(rateSel.value); st.frameDur = null; st.fps = null; frameLabels(); measureFrames(url); }
      render();
    },
    close() { video.pause(); },
    release() { video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 沒關係 */ } st.url = null; videoWrap.hidden = true; el.querySelector('#table-tennis-taggrid')?.classList.add('table-tennis-novideo'); },
    undo, redo, render, setGameFirst: (no, fs) => commit(setGameFirst(st.match, no, fs)),
    get playback() { return playback; },
  };
}
