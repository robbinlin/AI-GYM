// 跆拳道比賽標記的介面（規格 docs/taekwondo/SPEC.md 第 4 節）：首頁區塊、比賽設定、標記畫面、分析頁、裝置上的紀錄。
// 這一版只有功能 A（人工標記＋規則推導）。不判定踢擊是否有效；畫面上固定顯示 1.1 的聲明。DOM 一律用 h()；影片只在本機讀。
import { h } from './shared/dom.js';
import { createStore } from './shared/progress-store.js';
import { saveFile } from './shared/share.js';
import { barChart, lineChart } from './charts.js';
import * as M from '../sports/taekwondo/model.js';
import { scoreTimeline, timelineIssues, clockOf } from '../sports/taekwondo/rules.js';
import { computeStats } from '../sports/taekwondo/stats.js';
import { eventsCsv, roundsCsv, summaryText } from '../sports/taekwondo/export.js';
import { makeDemoMatch } from '../sports/taekwondo/demo.js';
import * as V from '../sports/taekwondo/vocab.js';

const P = 'taekwondo';
const c = (s) => `${P}-${s}`;
const clock = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%` : '—');
const STORE_MSG = {
  quota: '這台裝置的瀏覽器儲存空間不足，剛才的變更沒有存起來。請先用「匯出 JSON」存成檔案，再刪掉舊比賽。',
  blocked: '這個瀏覽器不允許網頁存資料（可能是無痕模式），重新整理後紀錄會消失。請記得用「匯出 JSON」存成檔案。',
  limit: '裝置上的紀錄太多或太大，剛才的變更沒有存起來。請匯出 JSON 後刪掉舊比賽。',
  readonly: '這台裝置上的紀錄是較新版本的程式存的，這一版只能讀、不能改。', invalid: '紀錄沒有通過檢查，沒有存起來。',
};
const disclaimer = () => h('p', { class: c('disclaimer') }, V.DISCLAIMER);

export function createTkdApp(ctx) {
  const state = { view: 'home', match: null, round: 1, demo: false, videoUrl: null, videoName: null, editId: null, filter: { round: null, side: null }, drill: null, saveMsg: '' };
  const store = createStore({
    prefix: 'motionlab.taekwondo.matches.',
    validate: (rec) => { const r = M.validateMatch(rec.match); return r.ok ? { ok: true, record: { ...rec, match: r.match } } : { ok: false, errors: r.errors }; },
    summarize: (rec) => ({ title: rec.match.meta.title, date: rec.match.meta.date, division: rec.match.meta.division, score: roundSummary(rec.match), events: rec.match.events.length }),
  });
  const views = {};
  for (const n of ['setup', 'tag', 'analysis']) views[n] = ctx.registerView(`${P}-${n}`, h('section', {}));
  const show = (n) => { state.view = n; ctx.show(n === 'home' ? 'home' : `${P}-${n}`); };
  const side = (m, s) => m.meta[s].name || V.SIDE_NAME[s];
  const sideLabel = (m, s) => `${V.SIDE_NAME[s]}${m.meta[s].name ? ` ${m.meta[s].name}` : ''}`;
  function roundSummary(m) { const tl = scoreTimeline(m); return tl.rounds.filter(r => r.over || r.played).map(r => `${r.score.chung}-${r.score.hong}`).join('、'); }

  // ---------- 存檔與復原 ----------
  const undoStack = M.createUndo(M.UNDO_LIMIT);
  function persist() {
    if (!state.match || state.demo) { state.saveMsg = state.demo ? '模擬資料不會存到裝置上。' : ''; return; }
    const r = store.save({ id: state.match.id, at: state.match.updatedAt, v: 1, match: state.match });
    state.saveMsg = r.ok ? (store.persistent ? '' : STORE_MSG.blocked) : (STORE_MSG[r.reason] || STORE_MSG.blocked);
  }
  function commit(next) { if (!next || next === state.match) return; undoStack.push(state.match); state.match = next; persist(); render(); }
  function undo() { const p = undoStack.undo(state.match); if (p) { state.match = p; persist(); render(); } }
  function redo() { const p = undoStack.redo(state.match); if (p) { state.match = p; persist(); render(); } }

  // ---------- 首頁 ----------
  function renderHome(host) {
    host.textContent = '';
    state.view = 'home';
    const list = store.list();
    const jin = h('input', { type: 'file', accept: 'application/json,.json', id: c('json-input'), class: 'visually-hidden', onchange: async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; ctx.homeError(''); const r = M.parseMatchJson(await f.text()); if (!r.ok) { ctx.homeError(`這個檔案不能載入：${r.errors.slice(0, 3).join('；')}`); return; }
      let m = r.match;
      // 裝置上已經有同一場：問要取代還是另存一份，不默默蓋掉比較新的紀錄
      if (store.list().some(x => x.id === m.id) && !confirm('這台裝置上已經有這場比賽（同一個紀錄）。\n按「確定」用檔案取代裝置上的版本；按「取消」另存成一份新的。')) { const v = M.validateMatch({ ...m, id: `${m.id.slice(0, 24)}-c${Date.now().toString(36)}` }); if (v.ok) m = v.match; }
      open(m, false); persist(); } });
    host.append(h('div', { class: c('home') },
      h('div', { class: c('home-actions') }, h('button', { type: 'button', class: 'btn', id: c('btn-novideo'), onclick: () => { ctx.homeError(''); openSetup(null); } }, '不用影片，現場記錄'), h('label', { class: 'btn', for: c('json-input') }, '載入紀錄檔（JSON）'), jin),
      h('p', { class: 'fine' }, '照著記分板（或裁判的判決）一筆一筆按：誰、什麼技術、打到哪裡。程式依你選的賽制算每回合比分、回合勝負與比賽勝負。'),
      h('p', { class: `fine ${c('kick-note')}` }, '「踢擊速度（單人練習影片）」這一版不開放：還沒有每秒 120 格以上、正側面的對照影片可以驗證（見 docs/taekwondo/TEST_REPORT.md）。'),
      !store.persistent ? h('p', { class: 'fine' }, STORE_MSG.blocked) : null,
      h('h3', {}, '存在這台裝置上的比賽'),
      list.length ? h('ul', { class: c('saved'), id: c('saved') }, list.map(s => h('li', { class: c('saved-item'), 'data-id': s.id },
        h('div', { class: c('saved-main') }, h('b', {}, s.title || '（沒有標題）'), h('span', { class: 'sub' }, [s.date, s.division, s.score, `${s.events} 筆`].filter(Boolean).join('　'))),
        h('div', { class: c('saved-btns') },
          h('button', { type: 'button', class: 'btn small', 'data-act': 'open', onclick: () => { const r = store.get(s.id); if (r.ok) open(r.record.match, false); else ctx.homeError('這場比賽的資料讀不出來。'); } }, '繼續'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'export', onclick: () => { const r = store.get(s.id); if (r.ok) exportText(`${fileBase(r.record.match)}.json`, M.matchJson(r.record.match), 'application/json'); } }, '匯出'),
          h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'delete', onclick: () => { if (confirm(`刪除「${s.title || '（沒有標題）'}」？刪除後無法復原。`)) { store.remove(s.id); renderHome(host); } } }, '刪除'))))) : h('p', { class: 'fine' }, '還沒有存過的比賽。'),
      disclaimer()));
  }
  function open(m, demo) {
    revokeVideo();
    state.match = m; state.demo = demo; state.editId = null; state.drill = null; state.filter = { round: null, side: null };
    undoStack.clear();
    state.round = currentRound(m);
    // 沒有影片時碼表從這場比賽已知最晚的時間接著走（重新整理、離開再回來都不會從 0 開始，回合結束也不會早於已記的事件）
    sw.acc = M.latestTime(m); sw.t0 = null;
    show('tag'); render();
  }
  /** 下一筆事件預設記在哪一回合：最後一個開始了而且還沒結束的回合；都結束了就是下一個（比賽結束時停在最後一回合）。 */
  function currentRound(m) {
    const tl = scoreTimeline(m);
    const maxNo = Math.max(1, ...m.rounds.map(r => r.no), ...m.events.map(e => e.round));
    const r = tl.rounds.find(x => x.no === maxNo);
    if (tl.result || !r || !r.over) return maxNo;
    return nextRoundNo(m, tl, maxNo) ?? maxNo;
  }
  function nextRoundNo(m, tl, from = state.round) {
    if (tl.result) return null;
    const R = m.meta.rules.rounds;
    if (from < R) return from + 1;
    if (m.meta.rules.format === 'cumulative' && m.meta.rules.golden && from === R) return R + 1;
    return null;
  }

  // ---------- 設定 ----------
  function openSetup(file, existing = null) {
    if (file) { revokeVideo(); state.videoUrl = URL.createObjectURL(file); state.videoName = file.name; }
    const v = views.setup; v.textContent = '';
    const m = existing, meta = m?.meta, rules = meta?.rules || V.defaultRules('bo3');
    const txt = (name, label, val, max = 60) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', name, id: c(`s-${name}`), maxlength: max, value: val ?? '' }));
    const num = (name, label, val, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'number', name, id: c(`s-${name}`), min: 0, max: 600, step: 1, value: val ?? '', ...attrs }));
    const sel = (name, label, opts, val) => h('label', { class: 'field' }, h('span', {}, label), h('select', { name, id: c(`s-${name}`) }, opts.map(([x, l]) => h('option', { value: String(x), selected: String(val ?? '') === String(x) ? true : null }, l))));
    const err = h('p', { class: 'err', hidden: true, id: c('setup-err') });
    const form = h('form', { id: c('setup-form'), onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h2', {}, m ? '比賽設定' : '跆拳道：新的比賽紀錄'),
      state.videoName && !m ? h('p', { class: 'fine' }, `影片：${state.videoName}（只在這台裝置上播放，不會上傳）`) : null,
      h('div', { class: 'fields' }, txt('title', '比賽名稱', meta?.title, 120), txt('date', '日期', meta?.date || new Date().toISOString().slice(0, 10), 20), txt('event', '賽事', meta?.event, 120), txt('division', '量級與組別', meta?.division),
        txt('cName', '青方選手', meta?.chung.name), txt('cTeam', '青方單位', meta?.chung.team), txt('hName', '紅方選手', meta?.hong.name), txt('hTeam', '紅方單位', meta?.hong.team),
        sel('persp', '我方是哪一色（可不選）', [['', '不指定'], ['chung', '青方'], ['hong', '紅方']], meta?.perspective)),
      h('h3', {}, '賽制'),
      h('p', { class: 'fine' }, '跆拳道的規則近年改過好幾次，這兩組只是預設組合，請依你的賽事調整；不代表哪一組是現行正式規則。'),
      h('div', { class: 'fields' },
        sel('format', '預設組合', [['bo3', V.FORMAT_NAME.bo3], ['cumulative', V.FORMAT_NAME.cumulative]], rules.format),
        num('rounds', '回合數', rules.rounds, { min: 1, max: 5 }), sel('roundSec', '每回合秒數', V.ROUND_SEC.map(s => [s, `${s} 秒`]), rules.roundSec),
        num('gap', '分差勝（空白＝不用）', rules.gap), num('gjLimit', '減分上限（空白＝不用）', rules.gamjeomLimit),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'golden', id: c('s-golden'), checked: rules.golden ? true : null }), '平分時進黃金回合（累計制）'),
        num('gWin', '黃金回合：先得幾分', rules.golden?.winPoints ?? 2), num('gLose', '黃金回合：被判幾次減分就輸', rules.golden?.loseGamjeom ?? 2),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'tie', id: c('s-tie'), checked: rules.tieBreak.length ? true : null }), '回合平分時依序比較（轉身得分、頭部、軀幹、正拳、減分較少）')),
      h('h3', {}, '分值表'),
      h('div', { class: 'fields' }, V.POINT_KEYS.map(k => num(`p_${k}`, V.POINT_NAME[k], rules.points[k], { min: 0, max: 20 }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'attempts', id: c('s-attempts'), checked: meta?.trackAttempts ? true : null }), '也記「未得分的出腿」（才算得出得分率；標記工作量會大很多）'),
      m && m.events.length ? h('p', { class: 'fine' }, '改到賽制或分值後，比分會重算。') : null, err,
      h('div', { class: c('setup-btns') }, h('button', { type: 'submit', class: 'btn primary', id: c('btn-start') }, m ? '儲存設定' : '開始標記'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => (m ? show('tag') : (revokeVideo(), show('home'))) }, '取消')),
      disclaimer());
    v.append(form);
    form.querySelector('[name="format"]').addEventListener('change', (e) => {
      const d = V.PRESETS[e.target.value];
      const set = (n, x) => { form.querySelector(`[name="${n}"]`).value = x ?? ''; };
      set('rounds', d.rounds); set('roundSec', d.roundSec); set('gap', d.gap); set('gjLimit', d.gamjeomLimit);
      form.querySelector('[name="golden"]').checked = !!d.golden; form.querySelector('[name="tie"]').checked = d.tieBreak.length > 0;
    });
    show('setup');
    function submit() {
      err.hidden = true;
      const val = (n) => form.querySelector(`[name="${n}"]`).value.trim();
      const intOr = (n, d) => { const s = val(n); if (s === '') return d; const x = Number(s); if (!Number.isInteger(x) || x < 0) throw new Error(`「${form.querySelector(`[name="${n}"]`).closest('label').firstChild.textContent}」要填整數`); return x; };
      try {
        const format = val('format');
        const r = { format, rounds: intOr('rounds', 3), roundSec: Number(val('roundSec')), restSec: 60, gap: intOr('gap', null), gamjeomLimit: intOr('gjLimit', null),
          tieBreak: form.querySelector('[name="tie"]').checked ? [...V.TIE_BREAK] : [],
          golden: form.querySelector('[name="golden"]').checked ? { sec: 60, winPoints: intOr('gWin', 2) || 2, loseGamjeom: intOr('gLose', 2) || 2 } : null,
          points: Object.fromEntries(V.POINT_KEYS.map(k => [k, intOr(`p_${k}`, V.DEFAULT_POINTS[k])])) };
        const metaPatch = { title: val('title'), date: val('date'), event: val('event'), division: val('division'), chung: { name: val('cName'), team: val('cTeam') }, hong: { name: val('hName'), team: val('hTeam') }, perspective: val('persp') || null, trackAttempts: form.querySelector('[name="attempts"]').checked };
        if (m) {
          const chk = M.validateMatch({ ...M.updateMeta(m, { ...metaPatch, rules: r }) });
          if (!chk.ok) throw new Error(chk.errors.join('；'));
          commit(chk.match); show('tag'); render();
        } else {
          const nm = M.createMatch({ ...metaPatch, rules: r, format, video: state.videoName ? { name: state.videoName, duration: null } : null });
          state.match = nm; state.demo = false; state.round = 1; undoStack.clear(); sw.acc = 0; sw.t0 = null; persist(); show('tag'); render();
        }
      } catch (e) { err.textContent = `設定有問題：${e.message}`; err.hidden = false; }
    }
  }

  // ---------- 影片與碼表 ----------
  let videoEl = null, videoFor, swTimer = 0, tickHost = null;
  const sw = { acc: 0, t0: null, time() { return Math.round((this.acc + (this.t0 != null ? (performance.now() - this.t0) / 1000 : 0)) * 10) / 10; }, get running() { return this.t0 != null; }, get started() { return this.t0 != null || this.acc > 0; } };
  const swToggle = () => { if (sw.t0 != null) { sw.acc += (performance.now() - sw.t0) / 1000; sw.t0 = null; } else sw.t0 = performance.now(); };
  function revokeVideo() { videoFor = undefined; if (videoEl) { try { videoEl.pause(); } catch { /* 忽略 */ } videoEl.removeAttribute('src'); videoEl = null; } if (state.videoUrl) URL.revokeObjectURL(state.videoUrl); state.videoUrl = null; state.videoName = null; }
  const now = () => (videoEl && Number.isFinite(videoEl.currentTime) ? Math.round(videoEl.currentTime * 100) / 100 : sw.started ? sw.time() : null);
  const seek = (t) => { if (videoEl && Number.isFinite(t)) videoEl.currentTime = Math.max(0, t); };
  function togglePlay() { if (!videoEl) { swToggle(); render(); return; } if (videoEl.paused) videoEl.play().catch(() => {}); else videoEl.pause(); }
  function videoBlock() {
    const m = state.match;
    if (!state.videoUrl) {
      const vin = h('input', { type: 'file', accept: 'video/*', id: c('video-input'), class: 'visually-hidden', onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; revokeVideo(); state.videoUrl = URL.createObjectURL(f); state.videoName = f.name; if (!m.meta.video) commit(M.updateMeta(state.match, { video: { name: f.name, duration: null } })); else render(); } });
      return h('div', { class: c('video'), id: c('video') }, h('div', { class: c('stopwatch') }, h('b', { id: c('sw-time'), class: c('sw-time') }, clock(sw.time())),
        h('button', { type: 'button', class: 'btn small', id: c('sw-toggle'), onclick: () => { swToggle(); render(); } }, sw.running ? '碼表暫停' : sw.started ? '碼表繼續' : '碼表開始'),
        h('label', { class: 'btn small', for: c('video-input') }, m.meta.video ? `選影片（${m.meta.video.name}）` : '加入影片'), vin),
        h('p', { class: 'fine' }, '沒有影片時，事件與回合的時間取碼表（碼表沒開始時不記時間；重新打開比賽時，碼表從最後一筆記錄的時間接著走）。'));
    }
    videoEl = h('video', { class: c('video-el'), id: c('video-el'), src: state.videoUrl, playsinline: true, preload: 'auto', muted: true });
    videoEl.muted = true;
    const tl = h('span', { class: 'clock', id: c('vtime') }, '0:00.0');
    const seekBar = h('input', { type: 'range', class: c('seek'), id: c('seek'), min: '0', max: '1', step: '0.01', value: '0', 'aria-label': '影片時間', oninput: (e) => seek(+e.target.value) });
    tickHost = h('div', { class: c('ticks'), id: c('ticks'), 'aria-hidden': 'true' });
    const ve = videoEl;
    ve.addEventListener('loadedmetadata', () => { seekBar.max = String(ve.duration || 1); drawTicks(); });
    ve.addEventListener('timeupdate', () => { tl.textContent = clock(ve.currentTime); seekBar.value = String(ve.currentTime); });
    const fr = 1 / 30;
    return h('div', { class: c('video'), id: c('video') }, videoEl, h('div', { class: c('timeline') }, tickHost, seekBar),
      h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small', id: c('play'), onclick: togglePlay }, '播放／暫停'),
        h('button', { type: 'button', class: 'btn small', onclick: () => seek(videoEl.currentTime - 3) }, '−3 秒'),
        h('button', { type: 'button', class: 'btn small', 'aria-label': '上一格', onclick: () => { videoEl.pause(); seek(videoEl.currentTime - fr); } }, '◀ 1 格'),
        h('button', { type: 'button', class: 'btn small', 'aria-label': '下一格', onclick: () => { videoEl.pause(); seek(videoEl.currentTime + fr); } }, '1 格 ▶'),
        h('label', { class: 'field inline' }, h('span', {}, '速度'), h('select', { id: c('speed'), 'aria-label': '播放速度', onchange: (e) => { videoEl.playbackRate = +e.target.value; } }, [0.25, 0.5, 1, 1.5, 2].map(r => h('option', { value: String(r), selected: r === 1 ? true : null }, `${r}×`)))), tl));
  }
  /** 時間軸上畫每筆事件（青、紅兩色，另用上下位置區分）。 */
  function drawTicks() {
    if (!tickHost || !videoEl || !Number.isFinite(videoEl.duration) || !state.match) return;
    tickHost.textContent = '';
    const d = videoEl.duration || 1;
    for (const e of state.match.events) if (Number.isFinite(e.t)) tickHost.append(h('i', { class: `${c('tick')} ${c(`tick-${e.by}`)}`, style: { left: `${Math.min(100, (e.t / d) * 100).toFixed(2)}%` } }));
  }

  // ---------- 標記畫面 ----------
  const top = h('div', { class: c('top') }), vhost = h('div', { class: c('vhost') }), bottom = h('div', { class: c('bottom') });
  views.tag.append(h('div', { class: c('wrap') }, top, vhost, bottom), disclaimer());
  function render() {
    if (state.view === 'analysis') return renderAnalysis();
    const m = state.match;
    const tl = scoreTimeline(m);
    const rd = tl.rounds.find(r => r.no === state.round) || { no: state.round, score: { chung: 0, hong: 0 }, gamjeom: { chung: 0, hong: 0 }, cumScore: { chung: 0, hong: 0 }, over: false };
    const rm = m.rounds.find(r => r.no === state.round);
    const rules = m.meta.rules, cum = rules.format === 'cumulative';
    const shown = cum && !rd.golden ? rd.cumScore : rd.score;
    // 這一回合的減分次數（累計制：整場）
    const gjNow = { chung: 0, hong: 0 };
    tl.entries.forEach((x, i) => { const e = m.events[i]; if (!x.ignored && e.kind === 'gamjeom' && (cum ? (e.round <= state.round && (!rd.golden || e.round === state.round)) : e.round === state.round)) gjNow[e.by]++; });
    const wins = { chung: 0, hong: 0 }; for (const r of tl.rounds) if (!cum && !r.golden && r.over && r.winner) wins[r.winner]++;
    const clk = rm ? clockOf(rm, now() ?? rm.tEnd) : null;
    const warn = [];
    const diff = Math.abs(shown.chung - shown.hong);
    if (rules.gap != null && !rd.over && diff >= rules.gap - 3 && diff < rules.gap && (!cum || state.round >= rules.rounds - 1)) warn.push(`分差 ${diff}，再 ${rules.gap - diff} 分就分差勝`);
    for (const s of V.SIDES) if (rules.gamjeomLimit != null && !rd.golden && gjNow[s] === rules.gamjeomLimit - 1) warn.push(`${V.SIDE_NAME[s]}再被判一次減分就${cum ? '輸掉比賽' : '輸掉這一回合'}`);
    const issues = timelineIssues(m);
    top.textContent = '';
    top.append(h('div', { class: c('scorebar'), id: c('scorebar'), 'aria-live': 'polite' },
      h('div', { class: c('sb-head') }, h('b', { id: c('round-label') }, `第 ${state.round} 回合${rd.golden ? '（黃金回合）' : ''}`), h('span', { class: c('clock'), id: c('clock') }, clk != null ? `回合時鐘 ${clock(clk)}` : '回合還沒開始'),
        m.meta.demo ? h('span', { class: c('demo-tag') }, '模擬資料') : null),
      h('div', { class: c('sb-score') }, ...V.SIDES.map(s => h('div', { class: `${c('sb-side')} ${c(`side-${s}`)}`, id: c(`sb-${s}`) },
        h('span', { class: c('sb-name') }, sideLabel(m, s)), h('b', { class: c('sb-pts'), id: c(`pts-${s}`) }, String(shown[s])), h('span', { class: c('sb-gj'), id: c(`gj-${s}`) }, `減分 ${gjNow[s]}`)))),
      h('div', { class: c('sb-line'), id: c('sb-line') }, cum ? `累計制・總分 ${shown.chung}-${shown.hong}` : `已贏回合 青 ${wins.chung}：紅 ${wins.hong}（先贏 ${Math.ceil(rules.rounds / 2)} 回合者勝）`),
      warn.length ? h('div', { class: c('sb-warn'), id: c('sb-warn') }, warn.join('；')) : null,
      rd.over ? h('div', { class: c('sb-over'), id: c('round-over') }, rd.winner ? `這一回合結束：${V.SIDE_NAME[rd.winner]}勝（${V.METHOD_NAME[rd.method] || rd.method}${rd.criteria ? `，平分比較：${V.TIE_BREAK_NAME[rd.criteria]}` : ''}）` : '這一回合結束：需要判定') : null,
      tl.result ? h('div', { class: c('sb-over'), id: c('result') }, `比賽結束：${V.SIDE_NAME[tl.result.winner]}勝（${V.METHOD_NAME[tl.result.method] || tl.result.method}）`) : null));
    const vkey = state.videoUrl || `sw:${sw.running}:${sw.started}:${!!m.meta.video}`;
    if (vkey !== videoFor) { videoFor = vkey; vhost.textContent = ''; videoEl = null; tickHost = null; vhost.append(videoBlock()); }
    drawTicks();
    clearInterval(swTimer);
    swTimer = setInterval(() => { if (state.view !== 'tag') { clearInterval(swTimer); return; } const el = document.getElementById(c('sw-time')); if (el) el.textContent = clock(sw.time()); const ck = document.getElementById(c('clock')); const r2 = state.match?.rounds.find(r => r.no === state.round); if (ck && r2 && Number.isFinite(r2.tStart) && !Number.isFinite(r2.tEnd)) { const v2 = clockOf(r2, now()); if (v2 != null) ck.textContent = `回合時鐘 ${clock(v2)}`; } }, 250);
    bottom.textContent = '';
    bottom.append(...[roundControls(m, tl, rd, rm), quickInput(m, rd), otherEvents(m),
      state.saveMsg ? h('p', { class: state.demo ? 'fine' : 'err', id: c('save-msg') }, state.saveMsg) : null,
      issues.length ? h('details', { class: c('issues') }, h('summary', {}, `需要留意的地方（${issues.length}）`), h('ul', {}, issues.slice(0, 30).map(x => h('li', {}, x.msg)))) : null,
      toolbar(), eventList(m, tl),
      h('details', { class: c('keys') }, h('summary', {}, '鍵盤快捷鍵（桌機）'), h('ul', { class: 'fine' }, ['空白鍵：播放／暫停（沒有影片時是碼表）', '青方：1 拳、2 軀幹、3 軀幹轉身、4 頭、5 頭轉身、Q 減分', '紅方：6 拳、7 軀幹、8 軀幹轉身、9 頭、0 頭轉身、P 減分', 'R：回合開始／結束；T：暫停／繼續', '← →：前後一格；Shift＋←：後退 3 秒', 'Ctrl＋Z：復原；Ctrl＋Shift＋Z：重做'].map(k => h('li', {}, k))))].filter(Boolean));
  }
  function roundControls(m, tl, rd, rm) {
    const started = rm && Number.isFinite(rm.tStart), endedR = rm && Number.isFinite(rm.tEnd);
    const paused = rm && rm.pauses.length && rm.pauses.at(-1)[1] == null;
    const next = nextRoundNo(m, tl);
    const canNext = rd.over && next != null && next !== state.round;
    const box = h('div', { class: c('rounds'), id: c('round-ctl') },
      h('div', { class: c('round-btns') },
        !started ? h('button', { type: 'button', class: 'btn', id: c('round-start'), disabled: tl.result ? true : null, onclick: () => commit(M.updateRound(state.match, state.round, { tStart: now() ?? 0 })) }, '回合開始') : null,
        started && !endedR && !paused ? h('button', { type: 'button', class: 'btn', id: c('round-pause'), onclick: () => commit(M.updateRound(state.match, state.round, { pauses: [...rm.pauses, [now() ?? rm.tStart, null]] })) }, '暫停（裁判喊停）') : null,
        paused ? h('button', { type: 'button', class: 'btn', id: c('round-resume'), onclick: () => { const ps = rm.pauses.map(p => [...p]); ps.at(-1)[1] = Math.max(ps.at(-1)[0], now() ?? ps.at(-1)[0]); commit(M.updateRound(state.match, state.round, { pauses: ps })); } }, '繼續') : null,
        started && !endedR ? h('button', { type: 'button', class: 'btn', id: c('round-end'), onclick: () => { const tEnd = Math.max(rm.tStart, now() ?? rm.tStart, M.latestEventTime(state.match, state.round)); commit(M.updateRound(state.match, state.round, { tEnd, pauses: rm.pauses.map(p => [p[0], p[1] ?? Math.max(p[0], tEnd)]) })); } }, '回合結束') : null,
        // 比賽已經有結果也可以取消（按錯回合結束的常常就是決定比賽的那一回合）；只有提前結束（match.ended）時不提供
        endedR && !m.ended ? h('button', { type: 'button', class: 'btn small ghost', id: c('round-reopen'), onclick: () => commit(M.updateRound(state.match, state.round, { tEnd: null })) }, '取消回合結束') : null,
        canNext ? h('button', { type: 'button', class: 'btn primary', id: c('round-next'), onclick: () => { state.round = next; render(); } }, `進到第 ${next} 回合${next > m.meta.rules.rounds ? '（黃金回合）' : ''}`) : null,
        h('label', { class: 'field inline' }, h('span', {}, '記到'), h('select', { id: c('round-sel'), onchange: (e) => { state.round = +e.target.value; render(); } },
          Array.from({ length: m.meta.rules.rounds + (m.meta.rules.format === 'cumulative' && m.meta.rules.golden ? 1 : 0) }, (_, i) => i + 1).map(n => h('option', { value: String(n), selected: n === state.round ? true : null }, `第 ${n} 回合${n > m.meta.rules.rounds ? '（黃金）' : ''}`)))),
      ),
      !canNext && rd.over && next == null && !tl.result ? null : null,
      tl.result && rd.over && state.round < m.meta.rules.rounds && !m.ended ? h('p', { class: 'fine', id: c('no-next') }, '比賽已經分出勝負，不能再開下一回合（要繼續請到「設定」改賽制）。') : null);
    if (rd.needsDecision || (rd.over && !rd.winner)) box.append(h('div', { class: c('decision'), id: c('decision') }, h('p', {}, '這一回合平分，逐項比較也分不出來：請依裁判的判定選勝方。'),
      ...V.SIDES.map(s => h('button', { type: 'button', class: `btn ${c(`side-${s}`)}`, 'data-decide': s, onclick: () => commit(M.updateRound(state.match, state.round, { decision: { winner: s, method: 'SUP' } })) }, `判定${V.SIDE_NAME[s]}勝`))));
    const tb = rd.method === 'SUP' && rd.criteria ? h('p', { class: 'fine', id: c('tiebreak') }, `平分：依「${V.TIE_BREAK_NAME[rd.criteria]}」決定。`) : null;
    if (tb) box.append(tb);
    if (rm?.decision) box.append(h('button', { type: 'button', class: 'btn small ghost', onclick: () => commit(M.updateRound(state.match, state.round, { decision: null })) }, '取消判定'));
    // 比賽提前結束
    const meth = h('select', { id: c('early-method'), 'aria-label': '結束方式' }, V.EARLY_METHODS.map(x => h('option', { value: x }, V.METHOD_NAME[x])));
    box.append(h('details', { class: c('early') }, h('summary', {}, m.ended ? `比賽提前結束：${V.SIDE_NAME[m.ended.winner]}勝（${V.METHOD_NAME[m.ended.method]}）` : '比賽提前結束'),
      m.ended ? h('button', { type: 'button', class: 'btn small', onclick: () => commit(M.setEnded(state.match, null)) }, '取消提前結束') : h('div', { class: 'transport wrap' }, meth,
        ...V.SIDES.map(s => h('button', { type: 'button', class: 'btn small', 'data-early': s, onclick: () => commit(M.setEnded(state.match, { round: state.round, t: now(), winner: s, method: meth.value })) }, `${V.SIDE_NAME[s]}勝`)))));
    return box;
  }
  function addEv(ev) {
    const t = now();
    const m = M.addEvent(state.match, { ...ev, round: state.round, t });
    commit(m);
    return m.events.find(e => !state.match || true) && m;
  }
  function quickInput(m, rd) {
    const P0 = m.meta.rules.points;
    const col = (s) => h('div', { class: `${c('col')} ${c(`side-${s}`)}`, role: 'group', 'aria-label': V.SIDE_NAME[s] },
      h('div', { class: c('col-head') }, sideLabel(m, s)),
      ...V.QUICK.map((q, k) => h('button', { type: 'button', class: `btn ${c('q')}`, 'data-q': `${s}-${q.key}`, onclick: () => addEv({ kind: 'score', by: s, technique: q.technique, target: q.target, turning: q.turning }) }, `${q.label} +${P0[q.key]}`, h('kbd', {}, s === 'chung' ? String(k + 1) : String((k + 6) % 10)))),
      h('button', { type: 'button', class: `btn ${c('q')} ${c('q-gj')}`, 'data-q': `${s}-gamjeom`, onclick: () => { const nm = M.addEvent(state.match, { kind: 'gamjeom', by: s, round: state.round, t: now() }); state.editId = nm.events.reduce((a, e) => (Number(e.id.slice(1)) > Number(a.slice(1)) ? e.id : a), 'E0'); commit(nm); } }, `減分（對方 +${P0.gamjeom}）`, h('kbd', {}, s === 'chung' ? 'Q' : 'P')));
    return h('div', { class: c('quick'), id: c('quick') }, rd.over ? h('p', { class: 'fine' }, '這一回合已經結束，再按得分會記下來但不計分（列表上會標示）。') : null, h('div', { class: c('cols') }, col('chung'), col('hong')));
  }
  function otherEvents(m) {
    const sideSel = h('select', { id: c('o-side'), 'aria-label': '哪一方' }, V.SIDES.map(s => h('option', { value: s }, V.SIDE_NAME[s])));
    const delta = h('input', { type: 'number', id: c('o-delta'), value: '1', min: -20, max: 20, step: 1, 'aria-label': '加減幾分' });
    return h('details', { class: c('other'), id: c('other') }, h('summary', {}, '其他事件（比分修正、未得分的出腿、倒地讀秒、備註）'),
      h('div', { class: 'transport wrap' }, h('label', { class: 'field inline' }, h('span', {}, '哪一方'), sideSel),
        h('label', { class: 'field inline' }, h('span', {}, '加減幾分'), delta),
        h('button', { type: 'button', class: 'btn small', id: c('o-adjust'), onclick: () => { const d = Math.round(Number(delta.value)); if (Number.isFinite(d) && d !== 0) addEv({ kind: 'adjust', by: sideSel.value, delta: d }); } }, '比分修正'),
        m.meta.trackAttempts ? h('button', { type: 'button', class: 'btn small', id: c('o-attempt'), onclick: () => addEv({ kind: 'attempt', by: sideSel.value, technique: '旋踢', target: 'trunk' }) }, '未得分的出腿') : null,
        h('button', { type: 'button', class: 'btn small', id: c('o-knock'), onclick: () => addEv({ kind: 'knockdown', by: sideSel.value }) }, '倒地讀秒'),
        h('button', { type: 'button', class: 'btn small', id: c('o-note'), onclick: () => addEv({ kind: 'note', by: sideSel.value }) }, '備註')));
  }
  function toolbar() {
    return h('div', { class: c('toolbar') },
      h('button', { type: 'button', class: 'btn small', id: c('undo'), disabled: undoStack.canUndo ? null : true, onclick: undo }, '復原'),
      h('button', { type: 'button', class: 'btn small', id: c('redo'), disabled: undoStack.canRedo ? null : true, onclick: redo }, '重做'),
      h('button', { type: 'button', class: 'btn small', id: c('to-analysis'), onclick: () => { state.drill = null; show('analysis'); renderAnalysis(); } }, '分析頁'),
      h('button', { type: 'button', class: 'btn small', id: c('to-setup'), onclick: () => openSetup(null, state.match) }, '設定'),
      h('button', { type: 'button', class: 'btn small', id: c('export-json'), onclick: () => exportText(`${fileBase(state.match)}.json`, M.matchJson(state.match), 'application/json') }, '匯出 JSON'));
  }
  function evText(m, e, x) {
    const what = e.kind === 'score' ? `${e.technique || ''}${e.target ? `・${V.TARGET_NAME[e.target]}` : ''}${e.turning ? '・轉身' : ''}` : e.kind === 'gamjeom' ? `被判減分${e.reason ? `（${e.reason}）` : ''}` : e.kind === 'adjust' ? `比分修正 ${e.delta > 0 ? '+' : ''}${e.delta}` : V.KIND_NAME[e.kind];
    const pts = x.to && x.pts ? `${V.SIDE_NAME[x.to]} ${x.pts > 0 ? '+' : ''}${x.pts}` : '';
    return { what, pts };
  }
  function eventList(m, tl) {
    const idx = m.events.map((e, i) => i).reverse();
    return h('div', { class: c('list'), id: c('list') }, h('h3', {}, `事件（${m.events.length}）`),
      idx.length ? h('ol', { class: c('events'), reversed: true }, idx.slice(0, 500).map(i => {
        const e = m.events[i], x = tl.entries[i], t = evText(m, e, x);
        const row = h('li', { class: `${c('ev')} ${c(`side-${e.by}`)} ${x.ignored ? c('ignored') : ''} ${state.editId === e.id ? c('cur') : ''}`, 'data-ev': e.id },
          h('button', { type: 'button', class: c('ev-main'), onclick: () => { state.editId = state.editId === e.id ? null : e.id; if (Number.isFinite(e.t)) seek(e.t); render(); } },
            h('b', {}, e.id), h('span', {}, `第 ${e.round} 回合`), h('span', { class: c('ev-side') }, V.SIDE_NAME[e.by]), h('span', {}, t.what), h('span', { class: c('ev-pts') }, t.pts),
            h('span', { class: 'sub' }, Number.isFinite(e.t) ? clock(e.t) : '—'), x.ignored ? h('span', { class: c('ev-flag') }, '回合結束之後（不計分）') : null,
            e.kind === 'score' && e.technique === V.PUNCH && e.target === 'head' ? h('span', { class: c('ev-flag') }, '正拳打頭？') : null,
            e.kind === 'score' && e.technique && V.turningDefault(e.technique) != null && e.turning != null && V.turningDefault(e.technique) !== e.turning ? h('span', { class: c('ev-flag') }, '轉身與技術不一致') : null));
        if (state.editId === e.id) row.append(editor(m, e));
        return row;
      })) : h('p', { class: 'fine' }, '還沒有事件。'));
  }
  function editor(m, e) {
    const set = (patch) => commit(M.updateEvent(state.match, e.id, patch));
    const sel = (label, key, opts, val) => h('label', { class: 'field' }, h('span', {}, label), h('select', { 'data-field': key, onchange: (ev) => { const v = ev.target.value; set({ [key]: v === '' ? null : v === 'true' ? true : v === 'false' ? false : v }); } },
      h('option', { value: '' }, '—'), opts.map(([v, l]) => h('option', { value: String(v), selected: String(val) === String(v) ? true : null }, l))));
    const box = h('div', { class: c('editor'), id: c('editor') });
    if (e.kind === 'score' || e.kind === 'attempt') box.append(
      sel('技術', 'technique', V.TECH_NAMES.map(t => [t, t]), e.technique), sel('部位', 'target', V.TARGETS.map(t => [t, V.TARGET_NAME[t]]), e.target),
      sel('轉身', 'turning', [[true, '轉身'], [false, '非轉身']], e.turning), sel('哪一腳', 'leg', V.LEGS.map(l => [l, V.LEG_NAME[l]]), e.leg),
      sel('前腳／後腳', 'stance', V.STANCES.map(s => [s, s]), e.stance), sel('情境', 'situation', V.SITUATIONS.map(s => [s, s]), e.situation));
    if (e.kind === 'score') box.append(h('label', { class: 'field' }, h('span', {}, '手動指定分數（空白＝照分值表）'), h('input', { type: 'number', min: 0, max: 20, value: e.points ?? '', 'data-field': 'points', onchange: (ev) => set({ points: ev.target.value === '' ? null : Math.max(0, Math.round(+ev.target.value)) }) })));
    if (e.kind === 'gamjeom') box.append(sel('減分原因', 'reason', V.GAMJEOM_REASONS.map(r => [r, r]), e.reason));
    if (e.kind === 'adjust') box.append(h('label', { class: 'field' }, h('span', {}, '加減幾分'), h('input', { type: 'number', value: e.delta, 'data-field': 'delta', onchange: (ev) => set({ delta: Math.round(+ev.target.value) || 0 }) })));
    box.append(sel('哪一方', 'by', V.SIDES.map(s => [s, V.SIDE_NAME[s]]), e.by),
      sel('回合', 'round', Array.from({ length: m.meta.rules.rounds + 1 }, (_, i) => [i + 1, `第 ${i + 1} 回合`]), e.round),
      h('label', { class: 'field' }, h('span', {}, '備註'), h('input', { type: 'text', maxlength: 300, value: e.note || '', 'data-field': 'note', onchange: (ev) => set({ note: ev.target.value }) })),
      h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small', 'data-act': 'now', onclick: () => set({ t: now() }) }, '時間改成現在'),
        Number.isFinite(e.t) && videoEl ? h('button', { type: 'button', class: 'btn small', onclick: () => seek(e.t) }, '影片跳到這裡') : null,
        h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'delete', onclick: () => { state.editId = null; commit(M.removeEvent(state.match, e.id)); } }, '刪除')));
    // round 選單的值要是數字
    box.querySelector('[data-field="round"]').onchange = (ev) => set({ round: Number(ev.target.value) });
    return box;
  }

  // ---------- 鍵盤 ----------
  window.addEventListener('keydown', (ev) => {
    if (state.view !== 'tag' || !state.match) return;
    const tg = ev.target?.tagName;
    if (tg === 'INPUT' || tg === 'SELECT' || tg === 'TEXTAREA') return;
    const k = ev.key, mod = ev.ctrlKey || ev.metaKey;
    if (mod && (k === 'z' || k === 'Z')) { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
    if (mod || ev.altKey) return;
    if (k === ' ') { ev.preventDefault(); togglePlay(); return; }
    if (k === 'ArrowLeft' && videoEl) { ev.preventDefault(); videoEl.pause(); seek(videoEl.currentTime - (ev.shiftKey ? 3 : 1 / 30)); return; }
    if (k === 'ArrowRight' && videoEl) { ev.preventDefault(); videoEl.pause(); seek(videoEl.currentTime + 1 / 30); return; }
    const map = { 1: ['chung', 0], 2: ['chung', 1], 3: ['chung', 2], 4: ['chung', 3], 5: ['chung', 4], 6: ['hong', 0], 7: ['hong', 1], 8: ['hong', 2], 9: ['hong', 3], 0: ['hong', 4] };
    if (map[k]) { const [s, q] = map[k]; const Q = V.QUICK[q]; addEv({ kind: 'score', by: s, technique: Q.technique, target: Q.target, turning: Q.turning }); return; }
    const lk = k.toLowerCase();
    if (lk === 'q' || lk === 'p') { addEv({ kind: 'gamjeom', by: lk === 'q' ? 'chung' : 'hong' }); return; }
    if (lk === 'r') { const b = document.getElementById(c('round-start')) || document.getElementById(c('round-end')); b?.click(); return; }
    if (lk === 't') { const b = document.getElementById(c('round-pause')) || document.getElementById(c('round-resume')); b?.click(); }
  });

  // ---------- 分析頁 ----------
  function renderAnalysis() {
    const v = views.analysis; v.textContent = '';
    const m = state.match;
    const st = computeStats(m, state.filter);
    const drillBox = h('div', { class: c('drill'), id: c('drill') });
    const drill = (ids, label) => { state.drill = { ids, label }; drawDrill(drillBox, m); };
    const num = (value, ids, label) => (ids && ids.length ? h('button', { type: 'button', class: c('num'), 'data-ids': ids.join(','), onclick: () => drill(ids, label) }, String(value)) : h('span', { class: c('num0') }, String(value)));
    const ratioEl = (label, r) => h('div', { class: c('stat') }, h('span', {}, label), h('span', { class: c('stat-v') }, pct(r), '（', num(r?.n ?? 0, r?.ids, `${label}（分子）`), '/', r?.all?.length ? num(r.d, r.all, `${label}（分母）`) : String(r?.d ?? 0), '）', r?.small && r?.d ? h('small', {}, '樣本少') : null));
    const sec = (title, ...kids) => h('section', { class: `card ${c('sec')}`, 'data-sec': title }, h('h3', {}, title), ...kids);
    const table = (head, rows) => h('div', { class: c('tablewrap') }, h('table', { class: c('table') }, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(x => h('td', {}, x)))))));
    const sides = V.SIDES.filter(s => !state.filter.side || state.filter.side === s);
    const body = h('div', { class: c('sections') });
    const o = st.overview;
    body.append(sec('總覽', table(['回合', '青', '紅', '勝方', '方式'], o.rounds.map(r => [`第 ${r.no} 回合${r.golden ? '（黃金）' : ''}`, String(r.score.chung), String(r.score.hong), r.winner ? V.SIDE_NAME[r.winner] : r.needsDecision ? '需要判定' : '—', r.method ? V.METHOD_NAME[r.method] || r.method : ''])),
      h('p', {}, o.result ? `比賽結果：${V.SIDE_NAME[o.result.winner]}勝（${V.METHOD_NAME[o.result.method] || o.result.method}）` : '比賽還沒有結果'),
      h('p', {}, `總得分 青 ${o.totals.chung}：紅 ${o.totals.hong}　有效比賽時間 ${o.effectiveSec != null ? `${Math.round(o.effectiveSec)} 秒` : '—'}　每分鐘得分 ${o.perMin ? `青 ${o.perMin.chung.toFixed(1)}／紅 ${o.perMin.hong.toFixed(1)}` : '—'}`)));
    const SRC = [['punch', '正拳'], ['trunk', '軀幹'], ['trunkTurn', '軀幹轉身'], ['head', '頭部'], ['headTurn', '頭部轉身'], ['gamjeom', '對方減分'], ['adjust', '修正']];
    body.append(sec('得分來源', table(['來源', ...sides.map(s => V.SIDE_NAME[s])], SRC.map(([k, l]) => [l, ...sides.map(s => { const x = st.sources[s][k]; return h('span', {}, num(x.n, x.ids, `${V.SIDE_NAME[s]} ${l}`), ` 次／${x.pts} 分`); })]))));
    const techRows = [];
    for (const s of sides) for (const [t, x] of Object.entries(st.techTarget[s])) techRows.push([V.SIDE_NAME[s], t, h('span', {}, num(x.trunk.n, x.trunk.ids, `${t} 軀幹`), `／${x.trunk.pts} 分`), h('span', {}, num(x.head.n, x.head.ids, `${t} 頭部`), `／${x.head.pts} 分`)]);
    body.append(sec('技術 × 部位', techRows.length ? table(['一方', '技術', '軀幹（次／分）', '頭部（次／分）'], techRows) : h('p', { class: 'fine' }, '還沒有得分。')));
    body.append(sec('頭部與轉身', ...sides.flatMap(s => [ratioEl(`${V.SIDE_NAME[s]} 頭部得分佔比（分）`, st.headTurn[s].head), ratioEl(`${V.SIDE_NAME[s]} 轉身技術得分佔比（分）`, st.headTurn[s].turning)])));
    const filledSec = (title, data, vals, name = (x) => x) => sec(title, ...sides.flatMap(s => [ratioEl(`${V.SIDE_NAME[s]} 填寫率`, data[s].fill), table(['', '次數', '分數'], vals.map(v2 => [name(v2), num(data[s].by[v2].n, data[s].by[v2].ids, `${V.SIDE_NAME[s]} ${name(v2)}`), String(data[s].by[v2].pts)]))]));
    body.append(filledSec('左右腳', st.legs, V.LEGS, (x) => V.LEG_NAME[x]), filledSec('前腳／後腳', st.stances, V.STANCES), filledSec('情境', st.situations, V.SITUATIONS));
    body.append(sec('減分', ...sides.flatMap(s => { const g = st.gamjeom[s]; return [h('div', { class: c('stat') }, h('span', {}, `${V.SIDE_NAME[s]}被判減分`), num(g.ids.length, g.ids, `${V.SIDE_NAME[s]}減分`)), table(['原因', '次數'], Object.entries(g.reasons).map(([k, ids]) => [k, num(ids.length, ids, k)])), ratioEl(`${V.SIDE_NAME[s]}送給對方的分數佔對方總分`, g.shareOfOpp)]; })));
    const phaseRows = ['前段', '中段', '後段', '沒有時鐘'].filter(p => st.phases[p]).map(p => [p, String(st.phases[p].chung), String(st.phases[p].hong), num(st.phases[p].ids.length, st.phases[p].ids, p)]);
    const binKeys = Object.keys(st.bins).map(Number).sort((a, b) => a - b);
    const chartHost = h('div', { class: c('chart') });
    body.append(sec('時間', phaseRows.length ? table(['時段', '青（分）', '紅（分）', '筆數'], phaseRows) : h('p', { class: 'fine' }, '還沒有得分。'), binKeys.length ? chartHost : h('p', { class: 'fine' }, '每 30 秒的分布要有回合時鐘（按回合開始）才算得出來。')));
    const trendHost = h('div', { class: c('chart') });
    body.append(sec('走勢', trendHost, h('p', {}, '領先易手 ', num(st.leadChanges.length, st.leadChanges, '領先易手'), ` 次；最大領先 青 ${st.maxLead.chung}／紅 ${st.maxLead.hong}；最長連續得分 `, num(st.longestRun.n, st.longestRun.ids, '最長連續得分'), st.longestRun.side ? `（${V.SIDE_NAME[st.longestRun.side]}）` : '')));
    body.append(sec('先得分', ratioEl('先得分的一方贏下該回合', st.firstWin)));
    if (st.attempts) body.append(sec('得分率（未得分的出腿由標記者判斷）', h('p', { class: 'fine' }, '未得分的出腿由標記者判斷什麼算一次出腿，不同標記者之間可能不一致。'), ...sides.flatMap(s => [h('h4', {}, `${V.SIDE_NAME[s]}（每分鐘出腿 ${st.attempts[s].perMin != null ? st.attempts[s].perMin.toFixed(1) : '—'}）`), table(['技術', '得分率'], Object.entries(st.attempts[s]).filter(([k]) => k !== 'perMin').map(([t, r]) => [t, ratioEl('', r)]))])));
    const rounds = scoreTimeline(m).rounds.filter(r => r.played || r.over);
    v.append(h('div', { class: c('analysis') },
      h('h2', {}, `${m.meta.title || '跆拳道比賽'}：分析`, m.meta.demo ? h('span', { class: c('demo-tag') }, '模擬資料') : null),
      h('div', { class: 'transport wrap' },
        h('label', { class: 'field inline' }, h('span', {}, '回合'), h('select', { id: c('f-round'), onchange: (e) => { state.filter.round = e.target.value ? +e.target.value : null; renderAnalysis(); } }, h('option', { value: '' }, '全部'), rounds.map(r => h('option', { value: String(r.no), selected: state.filter.round === r.no ? true : null }, `第 ${r.no} 回合`)))),
        h('label', { class: 'field inline' }, h('span', {}, '一方'), h('select', { id: c('f-side'), onchange: (e) => { state.filter.side = e.target.value || null; renderAnalysis(); } }, h('option', { value: '' }, '雙方'), V.SIDES.map(s => h('option', { value: s, selected: state.filter.side === s ? true : null }, V.SIDE_NAME[s]))))),
      h('p', { class: 'fine' }, '所有數字都來自人工標記；有底線的數字點了可以看是哪些事件（分數類的數字列出的是得到那些分的事件）。分母小於 5 標「樣本少」。'),
      body, drillBox,
      h('div', { class: c('exports') }, h('h3', {}, '匯出'), h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small', id: c('csv-events'), onclick: () => exportText(`${fileBase(m)}-事件.csv`, eventsCsv(m), 'text/csv') }, '事件表 CSV'),
        h('button', { type: 'button', class: 'btn small', id: c('csv-rounds'), onclick: () => exportText(`${fileBase(m)}-回合.csv`, roundsCsv(m), 'text/csv') }, '回合表 CSV'),
        h('button', { type: 'button', class: 'btn small', onclick: () => exportText(`${fileBase(m)}.json`, M.matchJson(m), 'application/json') }, 'JSON'),
        h('button', { type: 'button', class: 'btn small', id: c('summary'), onclick: () => showText(summaryText(m), '文字摘要（可以複製貼上）') }, '文字摘要')), h('div', { id: c('export-text') })),
      h('div', { class: 'transport' }, h('button', { type: 'button', class: 'btn', id: c('back-tag'), onclick: () => { show('tag'); render(); } }, '回到標記')),
      disclaimer()));
    queueMicrotask(() => {
      try { if (binKeys.length) barChart(chartHost, { items: binKeys.map(b => ({ label: `${b * 30}–${b * 30 + 30}`, value: st.bins[b].chung + st.bins[b].hong })), fmt: (x) => String(Math.round(x)), height: 170, yLabel: '分數' }); } catch (e) { console.error(e); }
      try {
        const series = Object.entries(st.trend).map(([no, pts], k) => ({ name: `第 ${no} 回合`, color: ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--warn)'][k % 4], x: pts.map((_, i) => i + 1), y: pts.map(p => p.diff) }));
        if (series.length) lineChart(trendHost, { series, height: 180, yLabel: '分差（青−紅）', xLabel: '第幾筆事件', zeroLine: true, fmt: (x) => String(Math.round(x)) });
      } catch (e) { console.error(e); }
    });
    if (state.drill) drawDrill(drillBox, m);
  }
  function drawDrill(box, m) {
    box.textContent = '';
    const d = state.drill; if (!d) return;
    box.append(h('h3', {}, `${d.label}：${d.ids.length} 筆`), h('ul', { class: c('drill-list') }, d.ids.map(id => {
      const e = m.events.find(x => x.id === id);
      return h('li', {}, h('button', { type: 'button', class: 'btn small', 'data-drill': id, onclick: () => { state.editId = id; state.round = e.round; show('tag'); render(); if (Number.isFinite(e.t)) seek(e.t); } }, `${id}　第 ${e.round} 回合　${V.SIDE_NAME[e.by]}　${V.KIND_NAME[e.kind]}${Number.isFinite(e.t) ? `　${clock(e.t)}` : ''}`));
    })), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { state.drill = null; box.textContent = ''; } }, '關閉清單'));
  }

  // ---------- 匯出 ----------
  const fileBase = (m) => `taekwondo-${(m.meta.date || 'match').replace(/[^0-9A-Za-z-]/g, '')}-${m.id.slice(-4)}`;
  async function exportText(name, text, type) { await saveFile(ctx.getDownloads, name, text, type, (msg) => showText(text, msg)); }
  function showText(text, msg) {
    const box = document.getElementById(c('export-text')) || views[state.view === 'analysis' ? 'analysis' : 'tag'];
    box.querySelector?.(`.${c('textout')}`)?.remove();
    box.append(h('div', { class: c('textout') }, h('p', { class: 'fine' }, msg), h('textarea', { rows: 8, readonly: true, id: c('text-out') }, text)));
  }

  return {
    state, store,
    renderHome,
    startFromFile(file) { ctx.homeError(''); if (!/^video\//.test(file.type || '') && !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name || '')) { ctx.homeError('這不是影片檔。要載入紀錄檔請按「載入紀錄檔（JSON）」。'); return; } openSetup(file); },
    startDemo() { open(makeDemoMatch(), true); state.saveMsg = '模擬資料不會存到裝置上。'; render(); },
    onLeave() { revokeVideo(); clearInterval(swTimer); sw.acc = 0; sw.t0 = null; state.view = 'home'; },
  };
}
