// 羽球模組的進入點：首頁的比賽列表、設定 → 標記 → 分析 → 重播的切換、復原、自動存檔、影片、匯入、示範。
// 比賽紀錄（match）是不可變的：每次修改都由核心的 model.js 回傳新物件，所以「復原」只要留住舊物件就好。
// 影片只用 blob 網址在這台裝置上播放；紀錄裡只存檔名與長度，重新整理後請使用者再選一次同一支影片。
import { DISCIPLINES } from '../sports/badminton/vocab.js';
import { updateMeta } from '../sports/badminton/model.js';
import { parseMatchJson, matchJson } from '../sports/badminton/export.js';
import { makeDemoMatch } from '../sports/badminton/demo.js';
import { listMatches, loadMatch, saveMatch, deleteMatch, hasMatch, storageStatus, STORAGE_MSG, loadPrefs, savePrefs } from './badminton-storage.js';
import { renderSetup } from './badminton-setup.js';
import { createTagView, SHORTCUTS } from './badminton-tag.js';
import { createAnalysis } from './badminton-analysis.js';
import { createReplayView } from './badminton-replay.js';
import { $, $$, h, clock, saveFile } from './badminton-dom.js';
import { createPlaybackOverlay } from './badminton-share.js';
import { exportButtonState, openExportDialog } from './badminton-share-export.js';

const UNDO_MAX = 60;
const FRAME = 1 / 30;
/** 自動分析存校正點的鍵（和 badminton-auto.js 相同）：重新選同一支影片時，用它把球員位置投影回畫面。 */
const AUTO_CALIB_KEY = 'motionlab.badminton.autoCalib.';

/** 匯入失敗的說明：最多 3 項；每項冒號後面帶出的值截到 40 個字；其餘的只說還有幾項。 */
export function importErrorText(errors) {
  const cut = (e) => {
    const s = String(e), k = s.lastIndexOf('：');
    const head = k >= 0 ? s.slice(0, k + 1) : '', val = k >= 0 ? s.slice(k + 1) : s;
    const v = [...val].length > 40 ? [...val].slice(0, 40).join('') + '…' : val;
    return [...head].length > 60 ? [...head].slice(0, 60).join('') + '…' : head + v;
  };
  const list = errors.slice(0, 3).map(cut).join('；');
  return `這個紀錄檔不能匯入：${list}${errors.length > 3 ? `；…另有 ${errors.length - 3} 項` : ''}`;
}

export function createBadminton(ctx) {
  const S = {
    match: null, demo: false, undo: [], redo: [], view: null, back: 'bmtag',
    videoUrl: null, videoName: null, saveError: null, prefs: { autoPause: false, ...loadPrefs() },
    forceNoGL: new URLSearchParams(location.search).get('nogl') === '1',
    autoView: null,   // 自動分析的相機與近端隊伍 { matchId, cam, nearTeam, segment }：標註畫在球員的位置上
  };
  const video = $('#bm-video');

  // ---------- 存檔與復原 ----------
  function persist() {
    if (!S.match || S.demo) return;
    const r = saveMatch(S.match);
    S.saveError = r.ok ? null : r.reason;
    renderNotes();
  }
  function commit(m) {
    if (!m || m === S.match) return;
    S.undo.push(S.match); if (S.undo.length > UNDO_MAX) S.undo.shift();
    S.redo = [];
    S.match = m;
    persist();
  }
  function undo() {
    if (!S.undo.length) return;
    S.redo.push(S.match); S.match = S.undo.pop();
    tag.afterHistory(); persist(); rerender();
    status('已復原上一步。');
  }
  function redo() {
    if (!S.redo.length) return;
    S.undo.push(S.match); S.match = S.redo.pop();
    tag.afterHistory(); persist(); rerender();
    status('已重做。');
  }
  let stT = 0;
  function status(msg, tone = '') {
    const el = $('#bm-status'); el.textContent = msg; el.className = `bm-status ${tone}`;
    clearTimeout(stT); stT = setTimeout(() => { el.textContent = ''; }, 4000);
  }

  // ---------- 影片 ----------
  const vctl = {
    has: () => !!S.videoUrl && video.readyState >= 1,
    time: () => video.currentTime || 0,
    seek: (t) => { video.currentTime = Math.max(0, Math.min(video.duration || t, t)); },
    play: () => { video.play().catch(() => {}); },
    pause: () => video.pause(),
    paused: () => video.paused,
    frame: (d) => { video.pause(); vctl.seek(video.currentTime + d * FRAME); },
    back: (sec) => vctl.seek(video.currentTime - sec),
  };
  function attachVideo(file) {
    if (S.videoUrl) URL.revokeObjectURL(S.videoUrl);
    S.videoUrl = URL.createObjectURL(file); S.videoName = file.name;
    video.src = S.videoUrl;
    restoreAutoView(file);
    video.addEventListener('loadedmetadata', () => {
      if (!video.videoWidth) { status('這支影片無法在此瀏覽器播放，請改用 MP4（H.264）。', 'bad'); return; }
      $('#bm-video-stage').style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
      $('#bm-vseek').max = video.duration || 1;
      // 紀錄裡只存影片名稱與長度（之後重新選影片時用來核對）
      if (S.match && (S.match.meta.video?.name !== file.name || !S.match.meta.video?.duration)) {
        S.match = updateMeta(S.match, { video: { name: file.name, duration: Math.round(video.duration * 100) / 100 } });
        persist();
      }
      renderVideo(); if (S.view === 'bmtag') tag.render();
    }, { once: true });
  }
  /** 自動分析過的比賽重新選了同一支影片：用存下來的校正點算回相機，標註才能畫在球員的位置上。 */
  async function restoreAutoView(file) {
    const m = S.match;
    if (!m?.track || (S.autoView && S.autoView.matchId === m.id)) return;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(`${AUTO_CALIB_KEY}${file.name}|${file.size}`) || 'null'); } catch { saved = null; }
    if (!saved?.points?.length) return;
    try {
      const { calibrateBadminton } = await import('../sports/badminton/auto/court.js');
      const c = calibrateBadminton(saved.points, { width: saved.w || 1280, height: saved.h || 720 });
      if (c?.ok && S.match?.id === m.id) { S.autoView = { matchId: m.id, cam: c, nearTeam: saved.nearTeam || 'Us', segment: null }; share.draw(); }
    } catch (e) { console.warn(e); }
  }
  /** 標記畫面的標註要用的相機與近端：自動分析的這一場才有相機；其他用使用者選的「畫面下方是哪一隊」。 */
  function shareView() {
    const a = S.autoView && S.match && S.autoView.matchId === S.match.id ? S.autoView : null;
    return a ? { cam: a.cam, nearTeam: a.nearTeam, segment: a.segment, measured: true } : { cam: null, nearTeam: S.prefs.shareNear === 'Opp' ? 'Opp' : 'Us', segment: null, measured: false };
  }
  function releaseVideo() {
    video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ }
    if (S.videoUrl) URL.revokeObjectURL(S.videoUrl);
    S.videoUrl = null; S.videoName = null;
  }
  function renderVideo() {
    const has = !!S.videoUrl;
    $('#bm-video-card').hidden = !has;
    const want = S.match?.meta.video;
    const re = $('#bm-reattach');
    re.hidden = has || !want || S.demo;
    if (!re.hidden) $('#bm-reattach-msg').textContent = `這場比賽是對著影片「${want.name}」記的。影片不會存在紀錄裡，請重新選擇同一支影片，點回合才能跳到影片的時間。`;
    renderMarks();
  }
  /** 標註的設定列：量不到球員位置時讓使用者選「畫面下方是哪一隊」；匯出按鈕能不能按。 */
  function renderShareRow() {
    const m = S.match; if (!m) return;
    const v = shareView();
    const near = $('#bm-share-near'); near.textContent = '';
    near.hidden = v.measured;
    if (!v.measured) {
      near.append(h('span', { class: 'fine' }, '畫面下方是'), h('span', { class: 'seg', role: 'group', 'aria-label': '畫面下方是哪一隊' },
        ...['Us', 'Opp'].map(t => h('button', { type: 'button', class: `btn small${v.nearTeam === t ? ' on' : ''}`, 'data-near': t, 'aria-pressed': v.nearTeam === t ? 'true' : 'false', onclick: () => { S.prefs.shareNear = t; savePrefs(S.prefs); renderShareRow(); share.draw(); } }, t === 'Us' ? (m.meta.us.name || '我方') : (m.meta.opp.name || '對方')))));
    }
    const b = exportButtonState({ hasVideo: !!S.videoUrl, hasTimes: m.rallies.some(r => r.shots.some(x => Number.isFinite(x.t))) });
    $('#bm-share-export').disabled = b.disabled;
    const note = $('#bm-share-note'); note.hidden = !b.note; note.textContent = b.note;
  }
  function renderMarks() {
    share.draw(); renderShareRow();
    const box = $('#bm-vmarks'); box.textContent = '';
    if (!S.videoUrl || !S.match || !(video.duration > 0)) return;
    S.match.rallies.forEach((r, i) => {
      const t = r.tStart ?? r.shots[0]?.t; if (!Number.isFinite(t) || t > video.duration) return;
      const t1 = r.tEnd ?? r.shots.at(-1)?.t ?? t;
      box.append(h('i', { class: r.winner === 'Us' ? 'us' : r.winner === 'Opp' ? 'opp' : '', style: `left:${(t / video.duration * 100).toFixed(2)}%;width:${Math.max(0.4, (Math.min(t1, video.duration) - t) / video.duration * 100).toFixed(2)}%`, title: r.id }));
    });
  }
  const vUpd = () => { $('#bm-vclock').textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`; $('#bm-vseek').value = video.currentTime; };
  video.addEventListener('timeupdate', vUpd); video.addEventListener('seeked', vUpd);
  video.addEventListener('play', () => { $('#bm-vplay').textContent = '暫停'; });
  video.addEventListener('pause', () => { $('#bm-vplay').textContent = '播放'; });
  $('#bm-vplay').addEventListener('click', () => (video.paused ? vctl.play() : vctl.pause()));
  $('#bm-vseek').addEventListener('input', (e) => { video.currentTime = +e.target.value; });
  $('#bm-vback3').addEventListener('click', () => vctl.back(3));
  $('#bm-vprev').addEventListener('click', () => vctl.frame(-1));
  $('#bm-vnext').addEventListener('click', () => vctl.frame(1));
  for (const b of $$('#bm-vspeed [data-rate]')) b.addEventListener('click', () => { video.playbackRate = +b.dataset.rate; for (const x of $$('#bm-vspeed [data-rate]')) x.classList.toggle('on', x === b); });
  $('#bm-video-reattach').addEventListener('change', (ev) => {
    const f = ev.target.files?.[0]; ev.target.value = ''; if (!f) return;
    const want = S.match?.meta.video;
    attachVideo(f);
    if (want && want.name !== f.name) status(`選的影片（${f.name}）和記錄時的（${want.name}）檔名不同，時間可能對不上。`, 'warn');
    renderVideo();
  });

  // ---------- 觀看與分享：播放時的標註、即時數據、匯出標註影片 ----------
  const shareToggle = $('#bm-share-ov');
  shareToggle.checked = S.prefs.shareOverlay !== false;
  shareToggle.addEventListener('change', () => { S.prefs.shareOverlay = shareToggle.checked; savePrefs(S.prefs); });
  const liveBox = $('#bm-live');
  liveBox.open = S.prefs.livePanel !== false;   // 即時數據收合與否記在這台裝置（手機上標記時可以收起來，讓標記面板靠近影片）
  liveBox.addEventListener('toggle', () => { S.prefs.livePanel = liveBox.open; savePrefs(S.prefs); });
  const share = createPlaybackOverlay({
    stage: $('#bm-video-stage'), video, getMatch: () => (S.videoUrl ? S.match : null), getView: () => shareView(),
    toggle: shareToggle, panelHost: $('#bm-live-host'), details: $('#bm-live'),
  });
  function openExport(rallyIndex = null) {
    if (!S.match || !S.videoUrl) return;
    video.pause();
    const v = shareView();
    return openExportDialog({ match: S.match, videoUrl: S.videoUrl, cam: v.cam, nearTeam: v.nearTeam, segment: v.segment, rallyIndex, getDownloads: ctx.getDownloads });
  }
  $('#bm-share-export').addEventListener('click', () => { S.xp = openExport(tag.state.cursor ?? null); });

  // ---------- 子畫面 ----------
  const appApi = {
    get match() { return S.match; },
    commit: (m) => commit(m), undo, redo, canUndo: () => S.undo.length > 0,
    video: vctl, get prefs() { return S.prefs; },
    setPref: (k, v) => { S.prefs[k] = v; savePrefs(S.prefs); },
    openReplay: (i) => openReplay(i), status, afterRender: () => renderMarks(),
    gotoRally: (i) => { go('bmtag'); tag.selectRally(i); },
    getDownloads: ctx.getDownloads, isDemo: () => S.demo,
    videoUrl: () => S.videoUrl, back: () => go(S.back),
    get forceNoGL() { return S.forceNoGL; },
    shareView: () => shareView(),
    openExport: (i) => { S.xp = openExport(i); return S.xp; },
  };
  const tag = createTagView(appApi);
  const analysis = createAnalysis(appApi);
  const replay = createReplayView(appApi);
  $('#bm-keys-table').append(h('table', { class: 'bm-keytable' }, h('tbody', {}, ...SHORTCUTS.map(([k, v]) => h('tr', {}, h('th', {}, h('kbd', {}, k)), h('td', {}, v))))));

  function renderNav() {
    const m = S.match;
    for (const host of $$('[data-bm-nav]')) {
      host.textContent = '';
      if (!m) continue;
      const tab = (view, label) => h('button', { type: 'button', class: `btn small${S.view === view ? ' on' : ''}`, 'data-go': view, 'aria-current': S.view === view ? 'page' : null, disabled: view === 'bmsetup' && S.demo ? true : null, onclick: () => go(view) }, label);
      const disc = DISCIPLINES.find(d => d.id === m.meta.discipline)?.name || m.meta.discipline;
      host.append(
        h('div', { class: 'bm-nav-title' },
          h('p', { class: 'eyebrow' }, h('span', {}, disc), h('span', {}, m.meta.mode === 'rally' ? '只記回合' : '逐拍'), m.meta.date ? h('span', {}, m.meta.date) : null, S.demo ? h('b', { class: 'bm-sim' }, '模擬資料') : null),
          h('h1', {}, m.meta.title || '未命名的比賽')),
        h('div', { class: 'seg bm-tabs', role: 'tablist' }, tab('bmtag', '標記'), tab('bmanalysis', '分析'), tab('bmsetup', '設定')));
    }
  }
  function renderNotes() {
    const box = $('#bm-tag-notes'); if (!box) return;
    box.textContent = '';
    if (S.demo) box.append(h('div', { class: 'notice info' }, h('b', {}, '模擬資料'), '這是程式產生的模擬女雙比賽，用來示範；可以試著修改，但不會存到這台裝置。'));
    if (S.saveError) box.append(h('div', { class: 'notice bad', role: 'alert', id: 'bm-save-error' }, h('b', {}, '沒有存起來'), STORAGE_MSG[S.saveError]));
  }
  function go(view) {
    if (!S.match && view !== 'home') view = 'home';
    if (S.view === 'bmreplay' && view !== 'bmreplay') replay.close();
    if (view !== 'bmtag' && view !== 'bmreplay') video.pause();
    if (view !== 'bmreplay') S.back = view;
    S.view = view;
    ctx.show(view);
    renderNav();
    if (view === 'bmtag') { renderNotes(); renderVideo(); tag.render(); }
    else if (view === 'bmanalysis') analysis.render();
    else if (view === 'bmsetup') renderSetup({ match: S.match, video: null, onDone: (m) => { commit(m); go('bmtag'); }, onCancel: () => go('bmtag') });
  }
  function rerender() { if (S.view === 'bmtag') { renderNav(); tag.render(); } else if (S.view === 'bmanalysis') analysis.render(); }
  function openReplay(i) {
    if (S.view !== 'bmreplay') S.back = S.view;
    video.pause();
    S.view = 'bmreplay';
    ctx.show('bmreplay');
    replay.open(i);
  }

  // ---------- 開始 ----------
  function openMatch(m, { demo = false, view = 'bmtag' } = {}) {
    // 先選影片再建比賽時，影片長度在建比賽之前就讀到了：補進紀錄
    if (S.videoUrl && video.duration > 0 && !m.meta.video?.duration) m = updateMeta(m, { video: { name: S.videoName, duration: Math.round(video.duration * 100) / 100 } }, { touch: false });
    S.match = m; S.demo = demo; S.undo = []; S.redo = []; S.saveError = null;
    tag.reset(); analysis.reset();
    if (!demo) persist();
    go(view);
  }
  function startSetup(videoInfo) {
    S.match = null; S.demo = false;
    S.view = 'bmsetup';
    ctx.show('bmsetup');
    renderNav();
    $('#bm-setup-sub').textContent = videoInfo ? `影片：${videoInfo.name}` : '不用影片';
    renderSetup({ match: null, video: videoInfo, onDone: (m) => openMatch(m), onCancel: () => { cleanup(); ctx.show('home'); renderHome(); } });
  }
  function startWithVideo(file) { cleanup(); attachVideo(file); startSetup({ name: file.name, duration: null }); }
  function startNoVideo() { cleanup(); startSetup(null); }
  // ---------- 自動分析影片（第一次用到才載入）----------
  let auto = null;
  async function getAuto() {
    if (!auto) {
      const mod = await import('./badminton-auto.js');
      auto = mod.createAutoFlow({ ctx, renderSetup: (o) => { renderNav(); renderSetup(o); $('#bm-setup-title').textContent = '比賽設定（自動分析）'; }, openAutoMatch, status });
      api.auto = auto;
    }
    return auto;
  }
  async function startAuto(file) { cleanup(); (await getAuto()).start(file); }
  /** 接受自動分析的結果：影片交給標記畫面，紀錄存到這台裝置，進入標記畫面。 */
  function openAutoMatch(m, file, view = null) {
    if (file) attachVideo(file);
    S.autoView = view?.cam ? { matchId: m.id, cam: view.cam, nearTeam: view.nearTeam || 'Us', segment: view.segment || null } : null;
    openMatch(m);
    status('已接受自動分析的結果。標「自動」的欄位是程式判斷的，球種標「建議」；請逐回合檢查。');
  }
  function startDemo() { cleanup(); openMatch(makeDemoMatch(), { demo: true, view: 'bmanalysis' }); }
  async function importFile(file) {
    cleanup();
    let text = '';
    try { text = await file.text(); } catch { ctx.show('home'); ctx.homeError('讀不到這個檔案。'); return; }
    // 解析錯誤不要把瀏覽器的英文訊息原樣丟給使用者；驗證錯誤最多列 3 項，每項帶出的值最多 40 個字
    try { JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { ctx.show('home'); ctx.homeError('這個檔案不是有效的 JSON 紀錄檔。'); return; }
    const r = parseMatchJson(text);
    if (!r.ok) { ctx.show('home'); ctx.homeError(importErrorText(r.errors)); return; }
    let m = r.match;
    if (hasMatch(m.id) && !window.confirm('這台裝置上已經有同一場比賽（同一個編號）。按「確定」用檔案的內容覆蓋；按「取消」另存一份。')) m = { ...m, id: `${m.id}-${Date.now().toString(36)}` };
    openMatch(m);
    if (m.meta.video) status(`已匯入。這場比賽是對著影片「${m.meta.video.name}」記的，需要的話請重新選擇影片。`);
  }
  function continueMatch(id) {
    cleanup();
    const r = loadMatch(id);
    if (!r.match) { ctx.homeError(`這場比賽讀不出來：${r.errors.slice(0, 2).join('；')}`); return; }
    openMatch(r.match);
  }

  // ---------- 首頁：這台裝置上的比賽 ----------
  function renderHome() {
    const box = $('#bm-saved'); if (!box) return;
    box.textContent = '';
    const st = storageStatus();
    const items = listMatches();
    $('#bm-saved-sub').textContent = items.length ? `${items.length} 場` : '';
    if (!st.ok) box.append(h('div', { class: 'notice bad' }, STORAGE_MSG[st.reason]));
    if (!items.length) { box.append(h('p', { class: 'fine' }, '還沒有存過的比賽。')); return; }
    const ul = h('ul', { class: 'bm-saved-list' });
    for (const it of items) {
      const disc = DISCIPLINES.find(d => d.id === it.discipline)?.name || it.discipline;
      const ta = h('textarea', { rows: '4', readonly: true, hidden: true });
      ul.append(h('li', { 'data-id': it.id },
        h('div', { class: 'bm-saved-info' },
          h('b', {}, it.title || '未命名的比賽'),
          h('span', { class: 'fine' }, [it.date, disc, it.score || '尚無比分', `${it.rallies} 回合`, it.mode === 'rally' ? '只記回合' : null].filter(Boolean).join('・'))),
        h('div', { class: 'bm-saved-acts' },
          h('button', { type: 'button', class: 'btn small primary', 'data-act': 'continue', onclick: () => continueMatch(it.id) }, '繼續'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'export', onclick: async () => {
            const r = loadMatch(it.id); if (!r.match) return;
            await saveFile(ctx.getDownloads, `motionlab_badminton_${it.id}.json`, matchJson(r.match), 'application/json', () => { ta.value = matchJson(r.match); ta.hidden = false; ta.select(); });
          } }, '匯出'),
          h('button', { type: 'button', class: 'btn small ghost bm-danger', 'data-act': 'delete', onclick: () => {
            if (!window.confirm(`確定要刪除「${it.title || '未命名的比賽'}」嗎？刪除後無法復原（除非你有匯出的 JSON）。`)) return;
            deleteMatch(it.id); renderHome();
          } }, '刪除')),
        ta));
    }
    box.append(ul);
  }

  // ---------- 鍵盤 ----------
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (document.querySelector('dialog.bm-xp')) return;   // 匯出影片的對話框開著時不處理快捷鍵
    let used = false;
    if (S.view === 'bmtag' && !views('bmtag').hidden) used = tag.onKey(e);
    else if (S.view === 'bmreplay' && !views('bmreplay').hidden && !/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) used = replay.keys(e);
    else if (S.view === 'bmanalysis' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.shiftKey ? redo() : undo(); used = true; }
    if (used) e.preventDefault();
  });
  const views = (n) => ({ bmtag: $('#view-bm-tag'), bmreplay: $('#view-bm-replay') })[n];

  function cleanup() {
    auto?.cleanup();
    replay.close(); replay.releaseVideo();
    releaseVideo();
    S.xp?.close(); S.xp = null;
    S.match = null; S.demo = false; S.undo = []; S.redo = []; S.view = null; S.saveError = null; S.autoView = null;
    tag.reset(); analysis.reset();
    $('#bm-drill').hidden = true;
    share.draw();
  }

  const api = {
    startWithVideo, startNoVideo, startDemo, importFile, renderHome, cleanup, continueMatch, startAuto, getAuto, auto: null,
    state: S,
    // 測試用入口
    get tag() { return tag; }, get analysis() { return analysis; }, get replay() { return replay; }, get share() { return share; },
    undo, redo, go, openReplay,
  };
  S.ui = api;
  return api;
}
