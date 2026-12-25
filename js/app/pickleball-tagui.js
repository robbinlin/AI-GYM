// 球拍類比賽標記的共用介面（首頁區塊、比賽設定、標記畫面、分析頁、裝置上的紀錄）。
// 這個檔在 js/app/pickleball-tagui.js 與 js/app/soft-tennis-tagui.js 各有一份，內容逐字相同（tests/unit/pickleball-kit.test.mjs 檢查）；
// 平台把它搬到 js/app/shared/ 之前不能各自修改（請求寫在 docs/pickleball/PLATFORM_REQUESTS.md）。
// 運動自己的東西（規則、選項表、比分列的字、設定欄位、分析頁的區塊）由 P（運動外掛，<id>-plug.js）傳進來。
// DOM 一律用 h()；影片只在本機讀（URL.createObjectURL），不上傳。
import { h, svg } from './shared/dom.js';
import { createStore } from './shared/progress-store.js';
import { saveFile } from './shared/share.js';
import { barChart } from './charts.js';
import { zoneToScreen, screenToZone, isZone, endZoneLabel } from '../sports/shared/tagging-zones.js';

const TEAM = { Us: '我方', Opp: '對方' };
const other = (t) => (t === 'Us' ? 'Opp' : 'Us');
const clock = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
const pct = (r) => (r && r.d ? `${Math.round(r.p * 100)}%` : '—');
const STORE_MSG = {
  quota: '這台裝置的瀏覽器儲存空間不足，剛才的變更沒有存起來。請先用「匯出 JSON」把紀錄存成檔案，再刪掉不需要的舊比賽。',
  blocked: '這個瀏覽器不允許網頁存資料（可能是無痕模式或隱私設定），重新整理後紀錄會消失。請記得用「匯出 JSON」存成檔案。',
  limit: '裝置上的紀錄已經太多或太大，剛才的變更沒有存起來。請匯出 JSON 後刪掉舊比賽。',
  readonly: '這台裝置上的紀錄是較新版本的程式存的，這一版只能讀、不能改。請更新程式。',
  invalid: '紀錄的內容沒有通過檢查，沒有存起來。',
};

/**
 * 建立標記功能。ctx：平台的 ctx；P：運動外掛。回傳 createSport 要的 { state, renderHome, startFromFile, startDemo, onLeave }。
 */
export function createTagApp(ctx, P) {
  const C = P.core, V = P.V, id = P.id;
  const c = (s) => `${id}-${s}`;            // 類別與元素 id 的前綴
  const state = { panels: {}, editingOld: false, view: 'home', match: null, cur: null, shot: null, demo: false, videoUrl: null, videoName: null, filter: { game: null, serve: null }, listIds: null, saveMsg: '' };
  const undo = C.createUndo(C.UNDO_LIMIT);
  const store = createStore({
    prefix: `motionlab.${id}.matches.`,
    validate: (rec) => { const r = C.validateMatch(rec.match); return r.ok ? { ok: true, record: { ...rec, match: r.match } } : { ok: false, errors: r.errors }; },
    summarize: (rec) => ({ title: rec.match.meta.title, date: rec.match.meta.date, discipline: rec.match.meta.discipline, score: scoreSummary(rec.match), rallies: rec.match.rallies.length, video: rec.match.meta.video?.name || null }),
  });
  const scoreSummary = (m) => (m.meta.edited ? '精華剪輯（比分未記錄）' : C.gameScores(m).map(g => `${g.us}-${g.opp}`).join('、'));
  const teamName = (m, t) => (t === 'Us' ? m.meta.us.name || '我方' : m.meta.opp.name || '對方');
  const playerName = (m, t, p) => { const x = (t === 'Us' ? m.meta.us : m.meta.opp).players.find(q => q.id === p); return x?.name || p; };

  // ---------- 畫面 ----------
  const views = {};
  for (const name of ['setup', 'tag', 'analysis']) views[name] = ctx.registerView(`${id}-${name}`, h('section', { class: c('view') }));
  const show = (name) => { state.view = name; ctx.show(name === 'home' ? 'home' : `${id}-${name}`); };

  // ---------- 存檔 ----------
  function persist() {
    const m = state.match;
    if (!m || state.demo) { state.saveMsg = state.demo ? '模擬資料不會存到裝置上。' : ''; return; }
    const r = store.save({ id: m.id, at: m.updatedAt, v: 1, match: m });
    state.saveMsg = r.ok ? (store.persistent ? '' : STORE_MSG.blocked) : (STORE_MSG[r.reason] || STORE_MSG.blocked);
  }
  /** 改了比賽：記復原、換成新的、存檔、重畫。 */
  function commit(next, opts = {}) {
    if (!next || next === state.match) return;
    undo.push(state.match);
    state.match = next;
    persist();
    if (opts.render !== false) render();
  }
  function doUndo() { const p = undo.undo(state.match); if (p) { state.match = p; afterUndo(); } }
  function doRedo() { const p = undo.redo(state.match); if (p) { state.match = p; afterUndo(); } }
  /** 復原／重做之後：最後一個回合還沒記完（沒有得分方）時游標放回它，下一個動作接著記，不會另開一個回合。 */
  function afterUndo() {
    const n = state.match.rallies.length, last = state.match.rallies[n - 1];
    if (last && last.kind !== 'let' && !last.winner && (state.cur == null || state.cur >= n - 1)) { state.cur = n - 1; state.editingOld = false; if (state.shot != null && state.shot >= last.shots.length) state.shot = last.shots.length ? last.shots.length - 1 : null; }
    else clampCursor();
    persist(); render();
  }
  function clampCursor() {
    const n = state.match.rallies.length;
    if (state.cur != null && state.cur >= n) state.cur = null;
    if (state.cur != null) { const k = state.match.rallies[state.cur].shots.length; if (state.shot != null && state.shot >= k) state.shot = k ? k - 1 : null; } else state.shot = null;
  }

  // ---------- 首頁 ----------
  function renderHome(host) {
    state.view = 'home';
    host.textContent = '';
    const list = store.list();
    const jsonIn = h('input', { type: 'file', accept: 'application/json,.json', id: c('json-input'), class: 'visually-hidden', onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importFile(f); } });
    const st = store.status();
    host.append(h('div', { class: c('home') },
      h('div', { class: c('home-actions') },
        h('button', { type: 'button', class: 'btn', id: c('btn-novideo'), onclick: () => { ctx.homeError(''); openSetup(null); } }, '不用影片，直接記錄'),
        h('label', { class: 'btn', for: c('json-input') }, '載入紀錄檔（JSON）'), jsonIn),
      h('p', { class: 'fine' }, P.strings.homeNote),
      P.strings.swingNote ? h('p', { class: `fine ${c('swing-note')}` }, P.strings.swingNote) : null,
      !st.persistent ? h('p', { class: 'fine' }, STORE_MSG.blocked) : null,
      st.readonly ? h('p', { class: 'fine' }, STORE_MSG.readonly) : null,
      h('h3', {}, '存在這台裝置上的比賽'),
      list.length ? h('ul', { class: c('saved'), id: c('saved') }, list.map(s => h('li', { class: c('saved-item'), 'data-id': s.id },
        h('div', { class: c('saved-main') }, h('b', {}, s.title || '（沒有標題）'), h('span', { class: 'sub' }, [s.date, s.score, `${s.rallies} 回合`].filter(Boolean).join('　'))),
        h('div', { class: c('saved-btns') },
          h('button', { type: 'button', class: 'btn small', 'data-act': 'open', onclick: () => openSaved(s.id) }, '繼續'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'export', onclick: () => { const r = store.get(s.id); if (r.ok) exportText(`${fileBase(r.record.match)}.json`, C.matchJson(r.record.match), 'application/json'); } }, '匯出'),
          h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'delete', onclick: () => { if (confirm(`刪除「${s.title || '（沒有標題）'}」？刪除後無法復原。`)) { store.remove(s.id); host.textContent = ''; renderHome(host); } } }, '刪除'))))) : h('p', { class: 'fine', id: c('saved-empty') }, '還沒有存過的比賽。'),
    ));
  }
  function openSaved(mid) {
    const r = store.get(mid);
    if (!r.ok) { ctx.homeError('這場比賽的資料讀不出來（可能已損壞）。'); return; }
    loadMatch(r.record.match, false);
  }
  async function importFile(f) {
    ctx.homeError('');
    const text = await f.text();
    const r = C.parseMatchJson(text);
    if (!r.ok) { ctx.homeError(`這個檔案不能載入：${r.errors.slice(0, 3).join('；')}`); return; }
    let m = r.match;
    // 裝置上已經有同一場（同一個 id）：問要取代還是另存一份，不默默蓋掉比較新的紀錄
    if (store.list().some(x => x.id === m.id) && !confirm('這台裝置上已經有這場比賽（同一個紀錄）。\n按「確定」用檔案取代裝置上的版本；按「取消」另存成一份新的。')) {
      const v = C.validateMatch({ ...m, id: `${m.id.slice(0, 24)}-c${Date.now().toString(36)}` });
      if (v.ok) m = v.match;
    }
    loadMatch(m, false);
    persist();
  }
  function loadMatch(m, demo) {
    revokeVideo();
    state.match = m; state.demo = demo; state.cur = null; state.shot = null; state.listIds = null; state.filter = { game: null, serve: null };
    undo.clear();
    show('tag'); render();
  }

  // ---------- 比賽設定 ----------
  function openSetup(file, existing = null) {
    if (file) { revokeVideo(); state.videoUrl = URL.createObjectURL(file); state.videoName = file.name; }
    const v = views.setup;
    v.textContent = '';
    const m = existing;
    const meta = m?.meta;
    const f = (name, label, value, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', name, value: value ?? '', maxlength: attrs.maxlength || 60, ...attrs }));
    const disc = h('select', { name: 'discipline', disabled: m && m.rallies.length ? true : null }, V.DISCIPLINES.map(d => h('option', { value: d.id, selected: (meta?.discipline || V.DISCIPLINES[0].id) === d.id ? true : null }, d.name)));
    const players = h('div', { class: `fields ${c('players')}` });
    const drawPlayers = () => {
      players.textContent = '';
      const dd = disc.value;
      for (const t of ['Us', 'Opp']) for (const p of V.playersOf(t, dd)) players.append(f(`p_${t}_${p}`, `${TEAM[t]}球員 ${p}`, meta ? playerName(m, t, p) === p ? '' : playerName(m, t, p) : '', { maxlength: 40 }));
      sportBox.textContent = '';
      sportForm = P.setup.render(sportBox, { discipline: dd, match: m, h });
    };
    const sportBox = h('div', { class: c('sport-setup') });
    let sportForm = null;
    disc.addEventListener('change', drawPlayers);
    const mode = h('select', { name: 'mode' }, [['shot', '逐拍標記（每一拍的技術與落點）'], ['rally', '只記回合（每一分的得分方）']].map(([val, lab]) => h('option', { value: val, selected: (meta?.mode || 'shot') === val ? true : null }, lab)));
    const edited = h('input', { type: 'checkbox', name: 'edited', checked: meta?.edited ? true : null });
    const err = h('p', { class: 'err', hidden: true, id: c('setup-err') });
    const form = h('form', { class: c('setup'), id: c('setup-form'), onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h2', {}, m ? '比賽設定' : `${P.name}：新的比賽紀錄`),
      state.videoName && !m ? h('p', { class: 'fine' }, `影片：${state.videoName}（只在這台裝置上播放，不會上傳）`) : null,
      h('div', { class: 'fields' }, f('title', '比賽名稱', meta?.title, { maxlength: 120 }), f('date', '日期', meta?.date || new Date().toISOString().slice(0, 10), { maxlength: 20 }), f('event', '賽事或場地', meta?.event, { maxlength: 120 }),
        h('label', { class: 'field' }, h('span', {}, '賽別'), disc), f('usName', '我方隊名', meta?.us.name), f('oppName', '對方隊名', meta?.opp.name),
        h('label', { class: 'field' }, h('span', {}, '標記方式'), mode)),
      players, sportBox,
      h('label', { class: 'check' }, edited, '精華剪輯（回合之間不連續，比分不記）'),
      m && m.rallies.length ? h('p', { class: 'fine' }, '改計分規則或開局安排後，比分與發球順序會依新設定重算。') : null,
      err,
      h('div', { class: c('setup-btns') }, h('button', { type: 'submit', class: 'btn primary', id: c('btn-start') }, m ? '儲存設定' : '開始標記'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => (m ? show('tag') : (revokeVideo(), show('home'))) }, '取消')));
    v.append(form);
    drawPlayers();
    show('setup');
    function submit() {
      err.hidden = true;
      const fd = new FormData(form);
      const dd = disc.value;
      let sp;
      try { sp = sportForm.read(); } catch (e) { err.textContent = e.message; err.hidden = false; return; }
      const names = (t) => V.playersOf(t, dd).map(p => String(fd.get(`p_${t}_${p}`) || '').trim());
      const base = { title: String(fd.get('title') || '').trim(), date: String(fd.get('date') || '').trim(), event: String(fd.get('event') || '').trim(), mode: mode.value, edited: edited.checked };
      try {
        if (m) {
          let next = C.updateMeta(m, {
            title: base.title, date: base.date, event: base.event, mode: base.mode, edited: edited.checked ? true : undefined,
            us: { ...m.meta.us, name: String(fd.get('usName') || '').trim(), players: m.meta.us.players.map((p, k) => ({ ...p, name: names('Us')[k] })) },
            opp: { ...m.meta.opp, name: String(fd.get('oppName') || '').trim(), players: m.meta.opp.players.map((p, k) => ({ ...p, name: names('Opp')[k] })) },
            ...sp.meta,
          });
          next = JSON.parse(JSON.stringify(next));
          if (!edited.checked) delete next.meta.edited;
          for (const [k, v] of Object.entries(sp.meta)) if (v === undefined) delete next.meta[k];
          if (sp.game) next = C.setGame(next, sp.game.no, sp.game.patch);
          const chk = C.validateMatch(next);
          if (!chk.ok) throw new Error(chk.errors.join('；'));
          commit(chk.match, { render: false });
          show('tag'); render();
        } else {
          const nm = C.createMatch({ ...base, discipline: dd, usName: String(fd.get('usName') || '').trim(), oppName: String(fd.get('oppName') || '').trim(), usPlayers: names('Us'), oppPlayers: names('Opp'),
            video: state.videoName ? { name: state.videoName, duration: null } : null, ...sp.create });
          state.match = nm; state.demo = false; state.cur = null; state.shot = null; undo.clear(); persist();
          show('tag'); render();
        }
      } catch (e) { err.textContent = `設定有問題：${e.message}`; err.hidden = false; }
    }
  }

  // ---------- 影片 ----------
  let videoEl = null;
  function revokeVideo() { videoFor = undefined; if (videoEl) { try { videoEl.pause(); } catch { /* 忽略 */ } videoEl.removeAttribute('src'); videoEl = null; } if (state.videoUrl) URL.revokeObjectURL(state.videoUrl); state.videoUrl = null; state.videoName = null; }
  // 時間：有影片取影片時間；沒有影片取碼表（碼表沒開過＝不記時間）
  const now = () => (videoEl && Number.isFinite(videoEl.currentTime) ? Math.round(videoEl.currentTime * 100) / 100 : stopwatch.started ? stopwatch.time() : null);
  const stopwatch = createStopwatch();
  function seek(t) { if (videoEl && Number.isFinite(t)) { videoEl.currentTime = Math.max(0, t); } }
  function videoBlock() {
    if (!state.videoUrl) {
      const vin = h('input', { type: 'file', accept: 'video/*', id: c('video-input'), class: 'visually-hidden', onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { revokeVideo(); state.videoUrl = URL.createObjectURL(f); state.videoName = f.name; if (!state.match.meta.video) commit(C.updateMeta(state.match, { video: { name: f.name, duration: null } }), { render: false }); render(); } } });
      const sw = h('div', { class: c('stopwatch') }, h('span', { class: c('sw-time'), id: c('sw-time') }, clock(stopwatch.time())),
        h('button', { type: 'button', class: 'btn small', id: c('sw-toggle'), onclick: () => { stopwatch.toggle(); render(); } }, stopwatch.running ? '碼表暫停' : stopwatch.time() ? '碼表繼續' : '碼表開始'),
        h('label', { class: 'btn small', for: c('video-input') }, state.match.meta.video ? `選影片（${state.match.meta.video.name}）` : '加入影片'), vin);
      return h('div', { class: c('video'), id: c('video') }, sw, h('p', { class: 'fine' }, '沒有影片時，回合與擊球的時間取碼表。'));
    }
    videoEl = h('video', { class: c('video-el'), id: c('video-el'), src: state.videoUrl, playsinline: true, preload: 'auto', muted: true });
    videoEl.muted = true;
    const tlabel = h('span', { class: 'clock', id: c('vtime') }, '0:00.0');
    const ve = videoEl;
    ve.addEventListener('timeupdate', () => { tlabel.textContent = clock(ve.currentTime); });
    const speed = h('select', { 'aria-label': '播放速度', id: c('speed'), onchange: (e) => { videoEl.playbackRate = +e.target.value; } }, [0.25, 0.5, 1, 1.5, 2].map(r => h('option', { value: String(r), selected: r === 1 ? true : null }, `${r}×`)));
    const fr = 1 / 30;
    return h('div', { class: c('video'), id: c('video') }, videoEl,
      h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small', id: c('play'), onclick: () => togglePlay() }, '播放／暫停'),
        h('button', { type: 'button', class: 'btn small', onclick: () => seek(videoEl.currentTime - 3) }, '−3 秒'),
        h('button', { type: 'button', class: 'btn small', 'aria-label': '上一格', onclick: () => { videoEl.pause(); seek(videoEl.currentTime - fr); } }, '◀ 1 格'),
        h('button', { type: 'button', class: 'btn small', 'aria-label': '下一格', onclick: () => { videoEl.pause(); seek(videoEl.currentTime + fr); } }, '1 格 ▶'),
        h('label', { class: 'field inline' }, h('span', {}, '速度'), speed), tlabel));
  }
  function togglePlay() { if (!videoEl) { stopwatch.toggle(); render(); return; } if (videoEl.paused) videoEl.play().catch(() => {}); else videoEl.pause(); }

  // ---------- 標記畫面 ----------
  function timeline() { return C.scoreTimeline(state.match); }
  /** 目前在編輯的回合：state.cur（索引）或 null（下一個新回合）。 */
  function curEntry(tl) {
    if (state.cur != null) return tl[state.cur];
    return C.matchState(state.match);
  }
  /** 改目前的回合；下一分還沒建立時，建立與修改合成同一步（復原一次就回到原狀，不會留下空的回合）。 */
  function changeRally(patch, opts) {
    if (state.cur != null) { commit(C.updateRally(state.match, state.cur, patch), opts); return state.cur; }
    const m = C.addRally(state.match, { tStart: now(), ...patch });
    state.cur = m.rallies.length - 1;
    state.editingOld = false;
    commit(m, opts);
    return state.cur;
  }
  // 標記畫面分三塊：上（比分列）、影片（只在換影片時重建，播放不中斷）、下（輸入與列表）
  const tagTop = h('div', { class: c('tagtop') }), videoHost = h('div', { class: c('videohost') }), tagBottom = h('div', { class: c('tagbottom') });
  views.tag.append(h('div', { class: c('tagwrap') }, tagTop, videoHost, tagBottom));
  let videoFor = undefined, swTimer = 0;
  function render() {
    if (state.view === 'analysis') return renderAnalysis();
    const m = state.match;
    const tl = timeline();
    const e = curEntry(tl);
    const derived = C.deriveMatch(m);
    const cur = state.cur != null ? m.rallies[state.cur] : null;
    const d = state.cur != null ? derived[state.cur] : null;
    const sb = P.scoreLine(e, m);
    const issues = C.timelineIssues(m);
    tagTop.textContent = '';
    tagTop.append(h('div', { class: c('scorebar'), id: c('scorebar'), 'aria-live': 'polite' },
      h('div', { class: c('sb-top') }, h('b', { class: c('sb-call'), id: c('call') }, sb.call), h('span', { class: c('sb-game') }, sb.game), m.meta.demo ? h('span', { class: c('demo-tag') }, '模擬資料') : null),
      h('div', { class: c('sb-lines') }, sb.lines.map((t, k) => h('span', { 'data-sb': String(k), class: c(`sb-line${k}`) }, t))),
      sb.flags.length ? h('div', { class: c('sb-flags'), id: c('flags') }, sb.flags.map(t => h('span', { class: c('flag') }, t))) : null,
      h('div', { class: c('sb-games'), id: c('games') }, `局數 ${teamName(m, 'Us')} ${e.gamesBefore.us} : ${e.gamesBefore.opp} ${teamName(m, 'Opp')}　${scoreSummary(m) ? `各局 ${scoreSummary(m)}` : ''}`)));
    const vkey = state.videoUrl || `sw:${stopwatch.running}:${!!m.meta.video}`;
    if (vkey !== videoFor) { videoFor = vkey; videoHost.textContent = ''; videoEl = null; videoHost.append(videoBlock()); }
    clearInterval(swTimer);
    if (!state.videoUrl && stopwatch.running) swTimer = setInterval(() => { const el = document.getElementById(c('sw-time')); if (el) el.textContent = clock(stopwatch.time()); else clearInterval(swTimer); }, 200);
    tagBottom.textContent = '';
    tagBottom.append(...[
      h('div', { class: c('editor'), id: c('editor') }, editorBlock(e, cur, d)),
      state.saveMsg ? h('p', { class: state.demo ? 'fine' : 'err', id: c('save-msg') }, state.saveMsg) : null,
      issues.length ? h('details', { class: c('issues') }, h('summary', {}, `需要留意的地方（${issues.length}）`), h('ul', {}, issues.slice(0, 30).map(x => h('li', {}, x.msg)))) : null,
      toolbar(),
      rallyList(derived, tl),
      h('details', { class: c('keys') }, h('summary', {}, '鍵盤快捷鍵（桌機）'), h('ul', { class: 'fine' }, P.strings.keys.map(k => h('li', {}, k))))].filter(Boolean));
  }
  function toolbar() {
    return h('div', { class: c('toolbar') },
      h('button', { type: 'button', class: 'btn small', id: c('undo'), disabled: undo.canUndo ? null : true, onclick: doUndo }, '復原'),
      h('button', { type: 'button', class: 'btn small', id: c('redo'), disabled: undo.canRedo ? null : true, onclick: doRedo }, '重做'),
      h('button', { type: 'button', class: 'btn small', id: c('to-analysis'), onclick: () => { state.listIds = null; state.view = 'analysis'; show('analysis'); renderAnalysis(); } }, '分析頁'),
      h('button', { type: 'button', class: 'btn small', id: c('to-setup'), onclick: () => openSetup(null, state.match) }, '設定'),
      h('button', { type: 'button', class: 'btn small', id: c('export-json'), onclick: () => exportText(`${fileBase(state.match)}.json`, C.matchJson(state.match), 'application/json') }, '匯出 JSON'));
  }

  function editorBlock(e, cur, d) {
    const m = state.match;
    const dbl = V.isDoubles(m.meta.discipline);
    const shotMode = m.meta.mode === 'shot';
    const box = h('div', {});
    const title = state.cur != null ? `${cur.id}（正在修改；第 ${e.game} 局）` : `下一分（第 ${e.game} 局）`;
    box.append(h('div', { class: c('ed-head') }, h('b', { id: c('ed-title') }, title),
      state.cur != null ? h('button', { type: 'button', class: 'btn small', id: c('ed-new'), onclick: () => { state.cur = null; state.shot = null; render(); } }, '回到下一分') : null,
      h('button', { type: 'button', class: 'btn small', id: c('mark-start'), onclick: () => changeRally({ tStart: now() }) }, `回合開始${cur?.tStart != null ? `（${clock(cur.tStart)}）` : ''}`)));
    if (e.afterMatch) box.append(h('p', { class: 'fine' }, '比賽已經結束。後面記的回合不會計分。'));
    // 逐拍
    if (shotMode) {
      const shots = cur?.shots || [];
      const ds = d?.shots || [];
      box.append(h('div', { class: c('shots'), id: c('shots') }, shots.length ? ds.map((s, k) => h('button', {
        type: 'button', class: `chip ${state.shot === k ? 'on' : ''}`, 'data-shot': String(k + 1), onclick: () => { state.shot = k; render(); },
      }, h('b', {}, String(k + 1)), `${s.player ? playerName(m, s.team, s.player) : TEAM[s.team] || ''} ${s.type || ''} ${s.endZone ? `→${endZoneLabel(s.endZone)}` : ''}`)) : h('span', { class: 'fine' }, '還沒有擊球。按「記一拍」或 Enter 開始。')));
      box.append(h('div', { class: c('shot-btns') },
        h('button', { type: 'button', class: 'btn primary', id: c('add-shot'), onclick: addShotNow }, '記一拍（Enter）'),
        state.shot != null ? h('button', { type: 'button', class: 'btn small ghost', id: c('del-shot'), onclick: () => { const k = state.shot; commit(C.removeShot(state.match, state.cur, k), { render: false }); state.shot = state.match.rallies[state.cur].shots.length ? Math.min(k, state.match.rallies[state.cur].shots.length - 1) : null; render(); } }, '刪除這一拍') : null,
        state.shot != null ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { commit(C.addShot(state.match, state.cur, { t: now() }, state.shot), { render: false }); render(); } }, '在前面插入一拍') : null));
      if (state.shot != null && cur?.shots[state.shot]) box.append(shotEditor(cur, ds[state.shot], state.shot, dbl));
    }
    // 結束回合
    const sug = d ? { winner: d.winner, endType: d.endType, errorReason: d.errorReason, keyPlayer: d.keyPlayer } : null;
    const winBtn = (t, key) => h('button', { type: 'button', class: `btn ${c('win')} ${sug?.winner.v === t ? c('on') : ''}`, 'data-win': t, id: c(`win-${t}`), 'aria-pressed': sug?.winner.v === t ? 'true' : 'false', onclick: () => endRally(t) }, `${teamName(m, t)}得分`, h('kbd', {}, key));
    box.append(h('div', { class: c('end') },
      h('div', { class: c('end-row') }, winBtn('Us', 'U'), winBtn('Opp', 'I'),
        h('button', { type: 'button', class: `btn small ${c('let')}`, id: c('let'), onclick: () => endRally('let') }, '重打（不計分）')),
      ...(P.rallyExtras ? P.rallyExtras({ match: m, rally: cur, entry: e, h, choiceRow: cr, set: (patch) => changeRally(patch) }) : []),
      overrideBlock(e, cur), gameBlock(e),
      cur && cur.winner ? h('div', { class: c('end-detail') },
        cr({ label: '結局', options: V.END_TYPES.map(x => ({ value: x, label: x })), value: sug.endType.v, src: sug.endType.src, allowClear: true, onPick: (x) => commit(C.updateRally(state.match, state.cur, { endType: x })) }),
        h('label', { class: 'field' }, h('span', {}, '失分原因'), h('select', { id: c('reason'), onchange: (ev) => commit(C.updateRally(state.match, state.cur, { errorReason: ev.target.value || null })) },
          h('option', { value: '' }, sug.errorReason.v && !cur.errorReason ? `（建議：${sug.errorReason.v}）` : '—'), V.ERROR_REASONS.map(x => h('option', { value: x, selected: cur.errorReason === x ? true : null }, x)))),
        dbl ? cr({ label: '責任人（我方失分時）', options: V.keyPlayers(m.meta.discipline).map(x => ({ value: x, label: x === 'AB配合' ? '配合' : playerName(m, 'Us', x) })), value: sug.keyPlayer.v, src: sug.keyPlayer.src, allowClear: true, onPick: (x) => commit(C.updateRally(state.match, state.cur, { keyPlayer: x })) }) : null,
        h('label', { class: 'field' }, h('span', {}, '備註'), h('input', { type: 'text', id: c('note'), maxlength: 500, value: cur.note || '', onchange: (ev) => commit(C.updateRally(state.match, state.cur, { note: ev.target.value })) }))) : null,
      d && P.rallyNotes ? notesBlock(P.rallyNotes(d)) : null));
    return box;
  }
  /** 「發球資訊不對？手動指定」：這一分的發球方／發球者（運動外掛給選項），之後從這裡接續推。 */
  function overrideBlock(e, cur) {
    if (!P.overrideControls) return null;
    const o = cur?.override || null;
    const set = (ov) => changeRally({ override: ov && Object.values(ov).some(v => v != null) ? ov : null });
    return h('details', { class: c('override'), id: c('override'), open: o || state.panels.override ? true : null, ontoggle: (ev) => { state.panels.override = ev.target.open; } }, h('summary', {}, o ? '發球資訊：已手動指定' : '發球資訊不對？手動指定'),
      h('p', { class: 'fine' }, '指定這一分實際的發球資訊；之後的分從這裡接著推。精華剪輯時只會顯示你指定的發球者。'),
      ...P.overrideControls({ match: state.match, rally: cur, entry: e, h, choiceRow: cr, set }),
      o ? h('button', { type: 'button', class: 'btn small ghost', id: c('override-clear'), onclick: () => set(null) }, '取消手動指定') : null);
  }
  /** 「第 N 局的開局安排」：誰先發、站位、發球順序（運動外掛給選項）；改了會從這一局開始重算。 */
  function gameBlock(e) {
    if (!P.gameControls || e.afterMatch) return null;
    const g = (state.match.games || []).find(x => x.no === e.game) || null;
    return h('details', { class: c('gamearr'), id: c('gamearr'), open: state.panels.gamearr ? true : null, ontoggle: (ev) => { state.panels.gamearr = ev.target.open; } }, h('summary', {}, `第 ${e.game} 局的開局安排${g ? '（已設定）' : '（沿用上一局）'}`),
      ...P.gameControls({ match: state.match, game: e.game, arrangement: g, entry: e, h, choiceRow: cr, set: (patch) => commit(C.setGame(state.match, e.game, patch)) }));
  }
  function notesBlock(notes) { return notes.length ? h('ul', { class: c('notes'), id: c('notes') }, notes.map(n => h('li', {}, n))) : null; }
  function shotEditor(cur, ds, k, dbl) {
    const m = state.match;
    const s = cur.shots[k];
    const set = (patch) => commit(C.updateShot(state.match, state.cur, k, patch));
    const wrap = h('div', { class: c('shot-ed'), id: c('shot-ed') }, h('div', { class: c('ed-sub') }, `第 ${k + 1} 拍：${TEAM[ds.team] || '?'}擊球${Number.isFinite(s.t) ? `（${clock(s.t)}）` : ''}`,
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => set({ t: now() }) }, '時間改成現在')));
    if (dbl && ds.team) wrap.append(cr({ label: '擊球者', options: V.playersOf(ds.team, m.meta.discipline).map(p => ({ value: p, label: playerName(m, ds.team, p) })), value: ds.player, src: s.player ? null : 'auto', onPick: (p) => set({ player: p }) }));
    wrap.append(cr({ label: '技術', options: V.shotTypesAt(k).map(t => ({ value: t, label: t })), value: s.type, allowClear: true, onPick: (t) => set({ type: t }), cls: c('types') }));
    wrap.append(courtGrid(ds, s, set));
    wrap.append(cr({ label: '正反手', options: [{ value: 'FH', label: '正手' }, { value: 'BH', label: '反手' }], value: s.hand, allowClear: true, onPick: (x) => set({ hand: x }) }));
    for (const x of P.shotExtras || []) wrap.append(cr({ label: x.label, options: x.options.map(o => ({ value: o, label: o })), value: s[x.key], allowClear: true, onPick: (v) => set({ [x.key]: v }) }));
    return wrap;
  }
  /** 球場九宮格：點擊球者自己的半場＝起點，點對方半場＝落點；另有出界、掛網。我方固定在下。 */
  function courtGrid(ds, s, set) {
    const team = ds.team;
    const g = h('div', { class: c('court'), id: c('court'), role: 'group', 'aria-label': '起點與落點' });
    for (let r = 0; r < 6; r++) for (let col = 0; col < 3; col++) {
      const z = screenToZone(r, col);
      const isStart = z.team === team && s.startZone === z.zone;
      const isEnd = z.team !== team && ds.endZone === z.zone;
      const label = `${z.team === team ? '起點' : '落點'} ${z.zone}`;
      g.append(h('button', { type: 'button', class: `${c('cell')} ${z.team === 'Us' ? c('us') : c('opp')} ${r === 2 ? c('net-above') : ''} ${isStart ? c('start') : ''} ${isEnd ? c('endz') : ''}`, 'data-r': String(r), 'data-c': String(col), 'data-zone': `${z.team}-${z.zone}`, 'aria-label': label, 'aria-pressed': isStart || isEnd ? 'true' : 'false',
        onclick: () => { if (!team) return; if (z.team === team) set({ startZone: s.startZone === z.zone ? null : z.zone }); else set({ endZone: s.endZone === z.zone ? null : z.zone }); } },
      isStart ? '起' : isEnd ? (ds.endZoneSrc === 'auto' && s.endZone == null ? '落*' : '落') : String(z.zone)));
    }
    return h('div', { class: c('court-wrap') }, h('div', { class: 'fine' }, P.strings.courtHint), g,
      h('div', { class: c('special') }, ['OUT', 'NET'].map(x => h('button', { type: 'button', class: `btn small ${s.endZone === x ? 'on' : ''}`, 'data-end': x, 'aria-pressed': s.endZone === x ? 'true' : 'false', onclick: () => set({ endZone: s.endZone === x ? null : x }) }, x === 'OUT' ? '出界（O）' : '掛網（N）'))));
  }
  function addShotNow() {
    if (state.cur == null) { changeRally({ shots: [{ t: now() }] }, { render: false }); state.shot = 0; render(); return; }
    const k = state.match.rallies[state.cur].shots.length;
    commit(C.addShot(state.match, state.cur, { t: now() }), { render: false });
    state.shot = k;
    render();
  }
  function endRally(w) {
    const patch = w === 'let' ? { kind: 'let', winner: null } : { kind: 'point', winner: w };
    if (!state.editingOld || state.cur == null || state.match.rallies[state.cur].tEnd == null) patch.tEnd = now();
    changeRally(patch, { render: false });
    // 新回合：結束後回到下一分；修改舊回合時留在原地
    if (!state.editingOld) { state.cur = null; state.shot = null; }
    render();
  }

  function rallyList(derived, tl) {
    const m = state.match;
    const rows = [...derived].reverse();
    return h('div', { class: c('list'), id: c('list') }, h('h3', {}, `回合列表（${m.rallies.length}）`),
      rows.length ? h('ol', { class: c('rallies'), reversed: true }, rows.slice(0, 400).map(d => {
        const r = m.rallies[d.index], e = tl[d.index];
        return h('li', { class: `${c('rally')} ${state.cur === d.index ? c('cur') : ''}`, 'data-rally': r.id },
          h('button', { type: 'button', class: c('rally-main'), onclick: () => { state.cur = d.index; state.shot = null; state.editingOld = true; if (Number.isFinite(r.tStart)) seek(r.tStart); render(); } },
            h('b', {}, r.id), h('span', { class: c('r-call') }, r.kind === 'let' ? '重打' : P.listCall(e)),
            h('span', {}, r.kind === 'let' ? '' : r.winner ? `${teamName(m, r.winner)}得分` : d.winner.v ? `未完成（建議：${teamName(m, d.winner.v)}得分）` : '未完成'),
            h('span', { class: 'sub' }, `${d.total ?? 0} 拍${Number.isFinite(r.tStart) ? `　${clock(r.tStart)}` : ''}`)),
          h('div', { class: c('rally-btns') },
            h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'insert', onclick: () => { commit(C.addRally(state.match, {}, d.index), { render: false }); state.cur = d.index; state.editingOld = true; render(); } }, '前面插入'),
            h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'del', onclick: () => { commit(C.removeRally(state.match, d.index), { render: false }); state.cur = null; state.shot = null; render(); } }, '刪除')));
      })) : h('p', { class: 'fine' }, '還沒有回合。'));
  }

  // ---------- 鍵盤 ----------
  function onKey(ev) {
    if (state.view !== 'tag' || !state.match) return;
    const tagName = ev.target?.tagName;
    if (tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'TEXTAREA') return;
    const k = ev.key;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && (k === 'z' || k === 'Z')) { ev.preventDefault(); if (ev.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && (k === 'y' || k === 'Y')) { ev.preventDefault(); doRedo(); return; }
    if (mod || ev.altKey) return;
    if (k === ' ') { ev.preventDefault(); togglePlay(); return; }
    if (k === 'ArrowLeft' && videoEl) { ev.preventDefault(); videoEl.pause(); seek(videoEl.currentTime - (ev.shiftKey ? 3 : 1 / 30)); return; }
    if (k === 'ArrowRight' && videoEl) { ev.preventDefault(); videoEl.pause(); seek(videoEl.currentTime + 1 / 30); return; }
    if (k === 'Enter' && state.match.meta.mode === 'shot') { ev.preventDefault(); addShotNow(); return; }
    const lk = k.toLowerCase();
    if (lk === 'u') { endRally('Us'); return; }
    if (lk === 'i') { endRally('Opp'); return; }
    if (state.cur != null && state.shot != null) {
      const set = (patch) => commit(C.updateShot(state.match, state.cur, state.shot, patch));
      if (/^[1-9]$/.test(k)) { set({ endZone: Number(k) }); return; }
      if (lk === 'o') { set({ endZone: 'OUT' }); return; }
      if (lk === 'n') { set({ endZone: 'NET' }); return; }
      if (lk === 'f') { set({ hand: 'FH' }); return; }
      if (lk === 'b') { set({ hand: 'BH' }); return; }
    }
  }
  window.addEventListener('keydown', onKey);

  // ---------- 分析頁 ----------
  function renderAnalysis() {
    const v = views.analysis;
    v.textContent = '';
    const m = state.match;
    const st = C.computeStats(m, state.filter);
    const games = [...new Set(C.scoreTimeline(m).map(e => e.game))];
    const sel = (label, idv, opts, val, on) => h('label', { class: 'field inline' }, h('span', {}, label), h('select', { id: c(idv), onchange: (e) => on(e.target.value || null) }, opts.map(([v2, l]) => h('option', { value: v2 ?? '', selected: (val ?? '') === (v2 ?? '') ? true : null }, l))));
    const listBox = h('div', { class: c('drill'), id: c('drill') });
    const H = helpers(m, (ids, label) => { state.listIds = { ids, label }; drawDrill(listBox, m); listBox.scrollIntoView({ block: 'nearest' }); });
    const body = h('div', { class: c('sections') });
    v.append(h('div', { class: c('analysis') },
      h('h2', {}, `${m.meta.title || `${P.name}比賽`}：分析`, m.meta.demo ? h('span', { class: c('demo-tag') }, '模擬資料') : null),
      h('div', { class: `transport wrap ${c('filters')}` },
        sel('局', 'f-game', [[null, '全部'], ...games.map(g => [String(g), `第 ${g} 局`])], state.filter.game == null ? null : String(state.filter.game), (x) => { state.filter.game = x == null ? null : Number(x); renderAnalysis(); }),
        sel('發球', 'f-serve', [[null, '全部'], ['Us', '我方發球'], ['Opp', '我方接發']], state.filter.serve, (x) => { state.filter.serve = x; renderAnalysis(); })),
      h('p', { class: 'fine' }, '所有數字都來自人工標記；括號裡是分子／分母。有底線的數字點了可以看是哪些回合（落點格與快打是「拍數」，清單列的是那些拍所在的回合）。分母小於 5 標「樣本少」。'),
      body, listBox,
      h('div', { class: c('exports') }, h('h3', {}, '匯出'),
        h('div', { class: 'transport wrap' },
          h('button', { type: 'button', class: 'btn small', id: c('csv-rallies'), onclick: () => exportText(`${fileBase(m)}-回合.csv`, C.ralliesCsv(m), 'text/csv') }, '回合總表 CSV'),
          h('button', { type: 'button', class: 'btn small', id: c('csv-shots'), onclick: () => exportText(`${fileBase(m)}-逐拍.csv`, C.shotsCsv(m), 'text/csv') }, '逐拍明細 CSV'),
          h('button', { type: 'button', class: 'btn small', onclick: () => exportText(`${fileBase(m)}.json`, C.matchJson(m), 'application/json') }, 'JSON'),
          h('button', { type: 'button', class: 'btn small', id: c('summary'), onclick: () => showText(C.summaryText(m), '文字摘要（可以複製貼上）') }, '文字摘要')),
        h('div', { id: c('export-text') })),
      h('div', { class: 'transport' }, h('button', { type: 'button', class: 'btn', id: c('back-tag'), onclick: () => { state.view = 'tag'; show('tag'); render(); } }, '回到標記'))));
    P.analysis(body, st, m, H);
    if (state.listIds) drawDrill(listBox, m);
  }
  function drawDrill(box, m) {
    box.textContent = '';
    const x = state.listIds;
    if (!x) return;
    const byId = new Map(m.rallies.map((r, i) => [r.id, i]));
    const tl = C.scoreTimeline(m);
    box.append(h('h3', {}, `${x.label}：${x.ids.length} 個回合`), h('ul', { class: c('drill-list') }, x.ids.map(rid => {
      const i = byId.get(rid), r = m.rallies[i];
      return h('li', {}, h('button', { type: 'button', class: 'btn small', 'data-drill': rid, onclick: () => { state.view = 'tag'; state.cur = i; state.shot = null; state.editingOld = true; show('tag'); render(); if (Number.isFinite(r.tStart)) seek(r.tStart); } }, `${rid}　${P.listCall(tl[i])}${Number.isFinite(r.tStart) ? `　${clock(r.tStart)}` : ''}`));
    })), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { state.listIds = null; box.textContent = ''; } }, '關閉清單'));
  }
  /** 分析頁的小元件（給運動外掛畫自己的區塊）。 */
  function helpers(m, drill) {
    const num = (value, ids, label) => (ids && ids.length ? h('button', { type: 'button', class: c('num'), 'data-ids': ids.join(','), onclick: () => drill(ids, label) }, String(value)) : h('span', { class: c('num0') }, String(value)));
    return {
      h, teamName: (t) => teamName(m, t), playerName: (t, p) => playerName(m, t, p),
      section: (title, ...kids) => h('section', { class: `card ${c('sec')}`, 'data-sec': title }, h('h3', {}, title), ...kids),
      /** 比率：「53%（20/38）」；點分子看贏的回合、點分母看全部。 */
      ratio: (label, r) => h('div', { class: c('stat') }, h('span', { class: c('stat-l') }, label),
        h('span', { class: c('stat-v') }, pct(r), '（', num(r?.n ?? 0, r?.ids, `${label}（分子）`), '/', num(r?.d ?? 0, r?.all, `${label}（分母）`), '）', r?.small && r?.d ? h('small', {}, '樣本少') : null)),
      count: (label, ids, value) => h('div', { class: c('stat') }, h('span', { class: c('stat-l') }, label), h('span', { class: c('stat-v') }, num(value ?? ids.length, ids, label))),
      text: (label, t) => h('div', { class: c('stat') }, h('span', { class: c('stat-l') }, label), h('span', { class: c('stat-v') }, t)),
      table: (head, rows) => h('div', { class: c('tablewrap') }, h('table', { class: c('table') }, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(x => h('td', {}, x))))))),
      num,
      bar: (items, opts = {}) => { const host = h('div', { class: c('chart') }); queueMicrotask(() => { try { barChart(host, { items, fmt: (x) => String(Math.round(x)), height: 170, ...opts }); } catch (e) { console.error(e); } }); return host; },
      zones: (team, zs, label) => zoneHeat(team, zs, label, drill),
    };
  }
  /** 落點九宮格（擊球隊伍打到對方半場的哪裡）：次數與得分數，顏色深淺＝次數。 */
  function zoneHeat(team, zs, label, drill) {
    const max = Math.max(1, ...Object.values(zs).map(x => x.n));
    const g = h('div', { class: c('heat'), role: 'group', 'aria-label': label });
    const target = other(team);
    for (let r = 0; r < 3; r++) for (let col = 0; col < 3; col++) {
      // 畫在「被打的那一隊」的半場，以那一隊的視角編號
      const rr = target === 'Opp' ? r : r + 3;
      const z = screenToZone(rr, col).zone;
      const x = zs[z];
      const a = x.n / max;
      g.append(h('button', { type: 'button', class: c('heat-cell'), style: { background: `color-mix(in srgb, var(--cyan) ${Math.round(8 + a * 50)}%, var(--bg))` }, 'data-zone': String(z), disabled: x.ids.length ? null : true, onclick: () => drill(x.ids, `${label} 區域 ${z}`) },
        h('b', {}, `${x.n} 拍`), h('small', {}, `得分 ${x.won}`)));
    }
    return h('div', { class: c('heat-wrap') }, h('div', { class: 'fine' }, `${label}（${target === 'Opp' ? '上方是對方半場；1–3 靠網' : '我方半場；1–3 靠網'}）`), g);
  }

  // ---------- 匯出 ----------
  const fileBase = (m) => `${id}-${(m.meta.date || 'match').replace(/[^0-9A-Za-z-]/g, '')}-${m.id.slice(-4)}`;
  async function exportText(name, text, type) {
    await saveFile(ctx.getDownloads, name, text, type, (msg) => showText(text, msg));
  }
  function showText(text, msg) {
    const box = document.getElementById(c('export-text')) || views[state.view === 'analysis' ? 'analysis' : 'tag'];
    const old = box.querySelector?.(`.${c('textout')}`); old?.remove();
    box.append(h('div', { class: c('textout') }, h('p', { class: 'fine' }, msg), h('textarea', { rows: 8, readonly: true, id: c('text-out') }, text)));
  }

  // ---------- 平台介面 ----------
  return {
    state,
    store,
    renderHome(host) { renderHome(host); },
    startFromFile(file) { ctx.homeError(''); if (!/^video\//.test(file.type || '') && !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name || '')) { ctx.homeError('這不是影片檔。要載入紀錄檔請按「載入紀錄檔（JSON）」。'); return; } openSetup(file); },
    startDemo() { loadMatch(C.makeDemoMatch(), true); state.saveMsg = '模擬資料不會存到裝置上。'; render(); },
    onLeave() { revokeVideo(); stopwatch.reset(); clearInterval(swTimer); state.view = 'home'; },
    open: loadMatch,
    keydown: onKey,
  };
  // 共用的單選按鈕列
  function cr(o) { return choiceRow(o, c); }
}

/** 一排單選按鈕。o：{ label, options:[{value,label}], value, src('auto'|'manual'|null), onPick(v), allowClear, cls } */
export function choiceRow(o, c) {
  const wrap = h('div', { class: `${c('choices')} ${o.cls || ''}`, role: 'group', 'aria-label': o.label || '' }, o.label ? h('span', { class: c('choices-l') }, o.label) : null);
  for (const op of o.options) {
    const on = op.value === o.value;
    wrap.append(h('button', { type: 'button', class: `${c('choice')} ${on ? c('on') : ''} ${on && o.src === 'auto' ? c('auto') : ''}`, 'aria-pressed': on ? 'true' : 'false', 'data-value': String(op.value),
      onclick: () => o.onPick(on && o.allowClear ? null : op.value) }, op.label));
  }
  return wrap;
}

/** 沒有影片時的碼表（秒）。 */
function createStopwatch() {
  let acc = 0, t0 = null;
  return {
    time: () => Math.round((acc + (t0 != null ? (performance.now() - t0) / 1000 : 0)) * 100) / 100,
    toggle() { if (t0 != null) { acc += (performance.now() - t0) / 1000; t0 = null; } else t0 = performance.now(); },
    get running() { return t0 != null; },
    get started() { return t0 != null || acc > 0; },
    reset() { acc = 0; t0 = null; },
  };
}
export { svg, isZone, zoneToScreen };
