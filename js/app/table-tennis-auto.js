// 桌球功能 B 的介面（規格 3.3、7.6）：選影片 → 拍攝條件檢查表 → 選片段 → 比賽設定 → 分析（進度、可停止）→ 檢查畫面
// （聲音時間軸、回合列表的合併／切開／刪除／新增／改起訖、快速記分、品質面板）→「接受」進入標記畫面（只記回合模式）。
// 聲音只在本機解碼（decodeSegmentAudio），不讀畫面、不需要姿勢模型。DOM 一律用 h()。
import { h, svg, fmtTime } from './shared/dom.js';
import { decodeSegmentAudio } from './shared/audio-decode.js';
import { renderSetup } from './table-tennis-setup.js';
import { analyzeAudio, buildAutoMatch, sizeCheck, REASONS, QUALITY_TT } from '../sports/table-tennis/auto/index.js';
import { currentState, scoreTimeline, gameScores } from '../sports/table-tennis/rules.js';
import { syncMatch, newRally, matchFinished } from '../sports/table-tennis/model.js';
import { TEAM_NAME } from '../sports/table-tennis/vocab.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


/**
 * 上線等級（規格 10.3 的門檻表，依公開影片盲測的結果決定；依據見 docs/table-tennis/TEST_REPORT.md）：
 *   'full'＝首頁顯示；'experimental'＝放在「實驗功能」開關後面、預設關閉；'off'＝不出現在介面。
 * SHOW_SHOTS：'number'（拍數顯示數字）｜'approx'（顯示「約 n 拍」）｜'none'（只給時長）；SHOW_KINDS：時間軸畫不畫拍／桌。
 */
export const AUTO_LEVEL = 'off';
export const SHOW_SHOTS = 'approx';
export const SHOW_KINDS = false;
export const LEVEL_NOTE = '開發中的功能：公開影片裡找不到符合條件（固定機位、單一球桌、有現場聲）的比賽可以評分，還沒有通過上線門檻。結果只是草稿，請逐一檢查。';
/** 實際的等級：AUTO_LEVEL 是 'off' 時，網址加 ?tt-auto=1（開發與端對端測試用，不在介面上提供）才以實驗功能出現。 */
export function autoLevel() {
  try { if (AUTO_LEVEL === 'off' && new URLSearchParams(location.search).get('tt-auto') === '1') return 'experimental'; } catch { /* 沒有 location */ }
  return AUTO_LEVEL;
}

const shotsText = (r) => {
  if (r.totalShots == null || SHOW_SHOTS === 'none') return '';
  if (SHOW_SHOTS === 'approx' || r.auto?.shotsApprox) return `約 ${r.totalShots} 拍`;
  return `${r.totalShots} 拍`;
};

export function createAutoFlow(o) {
  const ctx = o.ctx;
  const st = { file: null, duration: null, analysis: null, match: null, undo: [], quick: null, abort: null, msg: '', forced: false, t0: 0, t1: null };
  const view = h('section', { id: 'view-table-tennis-auto', class: 'view table-tennis-view' });
  const review = h('section', { id: 'view-table-tennis-review', class: 'view table-tennis-view' });
  ctx.registerView('table-tennis-auto', view);
  ctx.registerView('table-tennis-review', review);
  let url = null;
  const video = h('video', { id: 'table-tennis-review-video', playsinline: true, preload: 'auto', muted: true });
  video.muted = true; video.playsInline = true;
  const fileIn = h('input', { type: 'file', accept: 'video/*,audio/*', id: 'table-tennis-file-auto', hidden: true });
  fileIn.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { ctx.homeError(''); ctx.resetAll(); start(f); } });

  function homeButton() {
    return h('div', { class: 'table-tennis-ctlrow' }, fileIn, h('button', { type: 'button', class: 'btn', id: 'table-tennis-auto-btn', onclick: () => fileIn.click() }, '自動找回合（選固定機位影片）'));
  }
  function release() { video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 沒關係 */ } if (url) { URL.revokeObjectURL(url); url = null; } }

  // ---------- 1. 檢查表與片段 ----------
  async function start(file) {
    release();
    st.file = file; st.analysis = null; st.match = null; st.undo = []; st.msg = ''; st.forced = false;
    url = URL.createObjectURL(file);
    video.src = url;
    st.duration = await new Promise((res) => {
      const done = () => res(Number.isFinite(video.duration) ? video.duration : null);
      if (video.readyState >= 1) done(); else { video.addEventListener('loadedmetadata', done, { once: true }); video.addEventListener('error', () => res(null), { once: true }); setTimeout(() => res(null), 8000); }
    });
    view.textContent = '';
    const checks = [
      '固定機位（腳架或放在桌上，整段不移動）',
      '收音範圍內只有這一張球桌在打',
      '有現場聲音，沒有背景音樂、旁白、觀眾聲',
    ].map((t, k) => h('label', { class: 'check table-tennis-checkrow' }, h('input', { type: 'checkbox', 'data-check': k }), t));
    const t0 = h('input', { type: 'number', id: 'table-tennis-seg-t0', min: 0, step: 0.1, value: '0' });
    const t1 = h('input', { type: 'number', id: 'table-tennis-seg-t1', min: 0, step: 0.1, value: st.duration ? st.duration.toFixed(1) : '' });
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    const tooBig = sizeCheck({ duration: st.duration, bytes: file.size });
    put(view, h('h2', { text: '自動找回合' }),
      h('p', { class: 'fine', text: `影片：${file.name}（${st.duration ? fmtTime(st.duration) : '長度不明'}，${(file.size / 1048576).toFixed(1)} MB）。只在這台裝置上解出聲音，不上傳。` }),
      tooBig ? h('p', { class: 'notice', id: 'table-tennis-auto-refuse', text: REASONS.tooLong }) : null,
      h('div', { class: 'card' }, h('h3', { text: '拍攝條件（都符合才勾）' }), checks,
        h('p', { class: 'fine', text: '麥克風離球桌 1–5 公尺最好。轉播影片（旁白、觀眾、重播）不保證能用。' })),
      h('div', { class: 'card' }, h('h3', { text: '片段（秒）' }), h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', { text: '從' }), t0), h('label', { class: 'field' }, h('span', { text: '到（空白＝到結尾）' }), t1)),
        h('p', { class: 'fine', text: `上限 ${QUALITY_TT.maxSec / 60} 分鐘、檔案 1.5 GB。` })),
      err,
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-auto-next', disabled: tooBig ? true : null, onclick: () => {
          if (!checks.every(c => c.querySelector('input').checked)) { err.textContent = '三項拍攝條件都要符合；不符合的影片請改用手動標記。'; err.hidden = false; return; }
          const a = Number(t0.value) || 0, b = t1.value === '' ? null : Number(t1.value);
          if (b != null && !(b > a + 1)) { err.textContent = '片段的結束要比開始晚至少 1 秒。'; err.hidden = false; return; }
          if (sizeCheck({ duration: (b ?? st.duration ?? 0) - a })) { err.textContent = REASONS.tooLong; err.hidden = false; return; }
          st.t0 = a; st.t1 = b;
          setup();
        } }, '下一步：比賽設定'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => { release(); ctx.show('home'); } }, '取消')));
    ctx.show('table-tennis-auto');
  }

  // ---------- 2. 比賽設定 ----------
  function setup() {
    view.textContent = '';
    const host = h('div');
    put(view, h('h2', { text: '比賽設定' }), h('p', { class: 'fine', text: '自動找回合不推得分方（桌球的發球輪替和誰贏無關），所以得分方要你補；比分與發球照這裡的設定推。' }), host);
    renderSetup(host, {
      mode: 'rally', video: { name: st.file.name, duration: st.duration }, title: st.file.name.replace(/\.[^.]+$/, ''),
      onDone: (m) => { st.meta = m; run(); },
      onCancel: () => { release(); ctx.show('home'); },
    });
  }

  // ---------- 3. 分析 ----------
  async function run() {
    ctx.show('work');
    ctx.setStatus('解出聲音中（整支影片讀進記憶體）…');
    ctx.setProgress(0.1);
    const ac = new AbortController();
    st.abort = ac;
    let dec;
    try {
      const t1 = st.t1 ?? st.duration ?? 1e9;
      dec = await decodeSegmentAudio(st.file, st.t0, t1, { signal: ac.signal, duration: st.duration });
    } catch (e) { if (e?.name === 'AbortError') return; dec = { ok: false, reason: 'decode' }; }
    if (ac.signal.aborted) return;
    ctx.setProgress(0.6);
    ctx.setStatus('找擊球聲與回合…');
    await new Promise(r => setTimeout(r, 20));
    let a;
    if (!dec.ok) a = { ok: false, reason: dec.reason === 'long' ? 'tooLong' : 'noAudio', message: dec.reason === 'long' ? REASONS.tooLong : REASONS.noAudio, onsets: [], rallies: [], quality: { level: 'refuse', reasons: [dec.reason] } };
    else a = analyzeAudio({ samples: dec.samples, sampleRate: dec.sampleRate, t0: dec.t0 }, { force: st.forced });
    st.analysis = a;
    st.decoded = dec.ok ? dec : null;
    ctx.setProgress(null);
    st.match = buildAutoMatch(a, matchMetaOpts(st.meta));
    st.undo = [];
    renderReview();
    ctx.show('table-tennis-review');
  }
  function matchMetaOpts(m) {
    return {
      discipline: m.meta.discipline, scoring: m.meta.scoring, title: m.meta.title, date: m.meta.date, event: m.meta.event,
      usName: m.meta.us.name, oppName: m.meta.opp.name, usPlayers: m.meta.us.players, oppPlayers: m.meta.opp.players,
      video: { name: st.file.name, duration: st.duration }, firstServer: m.games[0].firstServer, firstReceiver: m.games[0].firstReceiver,
      startScore: m.meta.startScore, edited: m.meta.edited, usEndAtStart: m.meta.usEndAtStart,
    };
  }

  // ---------- 4. 檢查畫面 ----------
  const commit = (m) => { st.undo.push(st.match); if (st.undo.length > 60) st.undo.shift(); st.match = syncMatch(m); renderReview(); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const markEdited = (r, field) => { if (r.auto?.autoFields) r.auto.autoFields = r.auto.autoFields.filter(f => f !== field); };
  function editRally(i, fn) { const m = clone(st.match); fn(m.rallies[i], m); commit(m); }
  function merge(i) {
    const m = clone(st.match); const a = m.rallies[i], b = m.rallies[i + 1]; if (!b) return;
    a.tEnd = b.tEnd; a.totalShots = (a.totalShots ?? 0) + (b.totalShots ?? 0) || null;
    a.auto = { ...(a.auto || {}), conf: Math.min(a.auto?.conf ?? 0, b.auto?.conf ?? 0), onsets: [...(a.auto?.onsets || []), ...(b.auto?.onsets || [])], issues: [...(a.auto?.issues || []), '手動合併'], shotsApprox: true, autoFields: [] };
    m.rallies.splice(i + 1, 1); commit(m);
  }
  function split(i) {
    const m = clone(st.match); const r = m.rallies[i];
    const ons = r.auto?.onsets || [];
    let cut = (r.tStart + r.tEnd) / 2, k = -1, best = 0;
    for (let j = 1; j < ons.length; j++) { const g = ons[j][0] - ons[j - 1][0]; if (g > best) { best = g; k = j; } }
    if (k > 0) cut = (ons[k - 1][0] + ons[k][0]) / 2;
    const a = { ...r, tEnd: Math.round(cut * 1000) / 1000, auto: { ...r.auto, onsets: ons.slice(0, Math.max(0, k)), issues: [...(r.auto?.issues || []), '手動切開'], shotsApprox: true, autoFields: [] } };
    const b = newRally({ tStart: Math.round(cut * 1000) / 1000, tEnd: r.tEnd, auto: { ...r.auto, onsets: ons.slice(Math.max(0, k)), issues: ['手動切開'], shotsApprox: true, autoFields: [] } });
    a.totalShots = k > 0 ? Math.max(1, Math.round((k - 1) / 2)) : null; b.totalShots = k > 0 ? Math.max(1, Math.round((ons.length - k - 1) / 2)) : null;
    m.rallies.splice(i, 1, a, b); commit(m);
  }
  function addManual() {
    const m = clone(st.match);
    const t = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const r = newRally({ tStart: Math.round(t * 1000) / 1000, tEnd: Math.round((t + 3) * 1000) / 1000, note: '手動新增' });
    const at = m.rallies.findIndex(x => x.tStart > t);
    m.rallies.splice(at < 0 ? m.rallies.length : at, 0, r); commit(m);
  }
  function playRally(i) {
    const r = st.match.rallies[i]; if (!r || !url) return;
    video.pause();
    video.currentTime = Math.max(0, (r.tStart ?? 0) - 0.5);
    const stopAt = (r.tEnd ?? r.tStart + 3) + 0.5;
    const onT = () => { if (video.currentTime >= stopAt) { video.pause(); video.removeEventListener('timeupdate', onT); } };
    video.addEventListener('timeupdate', onT);
    video.play().catch(() => {});
  }
  function quickKey(k) {
    const q = st.quick; if (!q) return false;
    const i = q.i, r = st.match.rallies[i]; if (!r) { st.quick = null; renderReview(); return true; }
    if (k === 'ArrowLeft' || k === 'ArrowRight') { editRally(i, (x) => { x.winner = k === 'ArrowLeft' ? 'Us' : 'Opp'; x.kind = 'point'; }); next(); }
    else if (k === 'l' || k === 'L') { editRally(i, (x) => { x.kind = 'let'; x.winner = null; }); next(); }
    else if (k === 'x' || k === 'X') { const m = clone(st.match); m.rallies.splice(i, 1); commit(m); if (st.quick) { if (st.quick.i >= st.match.rallies.length) st.quick = null; else playRally(st.quick.i); } renderReview(); }
    else if (k === 'r' || k === 'R') playRally(i);
    else return false;
    return true;
    function next() { if (!st.quick) return; st.quick.i++; if (st.quick.i >= st.match.rallies.length || matchFinished(st.match)) { st.quick = null; video.pause(); renderReview(); } else { renderReview(); playRally(st.quick.i); } }
  }
  document.addEventListener('keydown', (e) => {
    if (review.hidden || !st.quick || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName || '')) return;
    if (quickKey(e.key)) e.preventDefault();
  });

  function timeline() {
    const a = st.analysis;
    const T0 = st.t0, T1 = st.t1 ?? st.duration ?? Math.max(10, ...(a.onsets.map(x => x.t)));
    const W = 1000, H = 70, sx = (t) => ((t - T0) / Math.max(1e-6, T1 - T0)) * W;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'table-tennis-tl', id: 'table-tennis-tl', role: 'img', 'aria-label': `聲音時間軸：${a.onsets.length} 個尖峰、${st.match.rallies.length} 個回合` });
    put(s, svg('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, class: 'table-tennis-tl-axis' }));
    for (const r of st.match.rallies) if (Number.isFinite(r.tStart)) put(s, svg('rect', { x: sx(r.tStart), y: 6, width: Math.max(2, sx(r.tEnd ?? r.tStart + 1) - sx(r.tStart)), height: H - 12, class: `table-tennis-tl-r table-tennis-conf-${(r.auto?.conf ?? 1) >= 0.66 ? 'high' : (r.auto?.conf ?? 1) >= 0.4 ? 'mid' : 'low'}` }));
    for (const on of a.onsets) {
      const up = SHOW_KINDS && on.kind === 'racket', dn = SHOW_KINDS && on.kind === 'table';
      put(s, svg('line', { x1: sx(on.t), x2: sx(on.t), y1: dn ? H / 2 : 12, y2: up ? H / 2 : H - 12, class: 'table-tennis-tl-on' }));
    }
    return h('div', { class: 'table-tennis-tlwrap' }, s, h('div', { class: 'table-tennis-tl-legend fine', text: SHOW_KINDS ? '刻度：上＝球拍聲、下＝落桌聲；色塊＝回合（顏色越淡信心越低）' : '刻度＝聲音尖峰；色塊＝回合（顏色越淡信心越低）。拍／桌分類沒有通過驗證，不畫。' }));
  }

  function renderReview() {
    const a = st.analysis, m = st.match;
    review.textContent = '';
    put(review, h('h2', { text: '檢查自動找到的回合' }), h('p', { class: 'notice', text: `${LEVEL_NOTE}得分方一律要你補。` }));
    const q = a.quality || {};
    if (!a.ok) {
      put(review, h('div', { class: 'card table-tennis-refuse', id: 'table-tennis-auto-refuse', role: 'alert' }, h('h3', { text: '沒有產生草稿' }), h('p', { text: a.message || '這支影片不適合自動找回合。' }),
        q.reasons?.includes('background') ? h('button', { type: 'button', class: 'btn', id: 'table-tennis-auto-force', onclick: () => { st.forced = true; run(); } }, '仍然試試（全部低信心）') : null,
        h('p', { class: 'fine', text: '請改用手動標記（首頁「標記比賽」）。' })));
    } else if (q.reasons?.length) put(review, h('p', { class: 'notice', id: 'table-tennis-auto-degrade', text: q.reasons.map(r => REASONS[r]).filter(Boolean).join(' ') + (q.forced ? '（仍然試試：全部低信心）' : '') }));
    put(review, h('details', { class: 'card table-tennis-quality', id: 'table-tennis-quality' }, h('summary', { text: '品質面板' }),
      h('div', { class: 'kv' }, [
        ['尖峰數', String(a.onsets.length)], ['擊球聲訊噪比（中位數）', q.snrDb != null ? `${q.snrDb} dB（門檻 ${QUALITY_TT.snrMinDb}）` : '—'],
        ['回合外的背景尖峰率', q.backgroundRate != null ? `每分鐘 ${q.backgroundRate}（門檻 ${QUALITY_TT.bgRateMax}）` : '—'],
        ['回合裡夾雜的聲音', q.strayFrac != null ? `${Math.round(q.strayFrac * 100)}%` : '—'],
        ['拍／桌分得開的程度（輪廓係數）', q.clusterSep != null ? String(q.clusterSep) : '—'], ['相鄰兩聲不同類', q.alternation != null ? `${Math.round(q.alternation * 100)}%` : '—'],
        ['拍／桌能不能分', q.kindsUsable ? '能' : '不能（拍數只是估計）'], ['回合中位時長', q.medianDur != null ? `${q.medianDur} 秒` : '—'],
      ].map(([k, v]) => h('div', {}, h('span', { class: 'k', text: k }), h('b', { text: v }))))));
    if (!a.ok && !m.rallies.length) { put(review, h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => { release(); ctx.show('home'); } }, '回首頁'))); return; }
    put(review, timeline());
    // 影片與快速記分
    const cs = currentState(m);
    const done = matchFinished(m);
    put(review, h('div', { class: 'card table-tennis-quick' },
      h('div', { class: 'table-tennis-stage' }, video),
      h('div', { class: 'table-tennis-score-sub', id: 'table-tennis-review-score' },
        h('b', { text: m.meta.edited ? '精華剪輯：比分不推導' : done ? `比賽結束（${gameScores(m).map(g => `${g.us}-${g.opp}`).join(' ')}）` : `第 ${cs.game} 局 ${cs.scoreBefore.us}–${cs.scoreBefore.opp}` }),
        !done && cs.server ? h('span', { text: `　下一球發球：${TEAM_NAME[cs.server.team]} ${cs.server.player}` }) : null),
      st.quick ? h('p', { class: 'table-tennis-quickbar', id: 'table-tennis-quickbar', text: `快速記分：第 ${st.quick.i + 1}／${m.rallies.length} 個回合。←＝我方得分、→＝對方得分、L＝重發、X＝不是回合（刪除）、R＝重看` }) : null,
      h('div', { class: 'table-tennis-ctlrow' },
        st.quick ? h('button', { type: 'button', class: 'btn', onclick: () => { st.quick = null; video.pause(); renderReview(); } }, '停止快速記分')
          : h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-quick-start', onclick: () => { const i = m.rallies.findIndex(r => r.kind === 'point' && !r.winner); if (i < 0) return; st.quick = { i }; renderReview(); playRally(i); } }, '開始快速記分'),
        st.quick ? ['ArrowLeft', 'ArrowRight', 'L', 'X', 'R'].map(k => h('button', { type: 'button', class: 'btn small', 'data-qk': k, onclick: () => quickKey(k) }, { ArrowLeft: '← 我方得分', ArrowRight: '→ 對方得分', L: '重發', X: '不是回合', R: '重看' }[k])) : null,
        h('button', { type: 'button', class: 'btn small', id: 'table-tennis-auto-add', onclick: addManual }, '在目前時間新增回合'),
        h('button', { type: 'button', class: 'btn small', id: 'table-tennis-auto-undo', disabled: st.undo.length ? null : true, onclick: () => { if (st.undo.length) { st.match = st.undo.pop(); renderReview(); } } }, '復原'))));
    // 回合列表
    const tl = scoreTimeline(m);
    const ol = h('ol', { class: 'table-tennis-rallies', id: 'table-tennis-auto-list' });
    m.rallies.forEach((r, i) => {
      const conf = r.auto?.conf;
      const lvl = conf == null ? null : conf >= 0.66 ? '高' : conf >= 0.4 ? '中' : '低';
      put(ol, h('li', { class: 'table-tennis-rally' + (st.quick?.i === i ? ' table-tennis-cur' : ''), 'data-rally': r.id },
        h('div', { class: 'table-tennis-rally-main' },
          h('b', { class: 'mono', text: r.id }),
          h('span', { class: 'mono', text: `${fmtTime(r.tStart)}–${fmtTime(r.tEnd)}` }),
          h('span', { text: Number.isFinite(r.tEnd) && Number.isFinite(r.tStart) ? `${(r.tEnd - r.tStart).toFixed(1)} 秒` : '' }),
          h('span', { text: shotsText(r) }),
          lvl ? h('span', { class: `table-tennis-autotag table-tennis-conf-${conf >= 0.66 ? 'high' : conf >= 0.4 ? 'mid' : 'low'}`, text: `信心${lvl}` }) : null,
          h('span', { class: r.winner === 'Us' ? 'table-tennis-w-us' : r.winner === 'Opp' ? 'table-tennis-w-opp' : '', text: r.kind === 'let' ? '重發' : r.winner ? `${TEAM_NAME[r.winner]}得分` : '得分方未填' }),
          tl[i]?.afterMatch ? h('span', { class: 'table-tennis-warn', text: '比賽結束後' }) : null,
          (r.auto?.issues || []).length ? h('span', { class: 'fine', text: r.auto.issues.join('；') }) : null),
        h('div', { class: 'table-tennis-rally-acts' },
          h('button', { type: 'button', class: 'btn small', onclick: () => playRally(i) }, '播放'),
          h('label', { class: 'field inline' }, h('span', { text: '起' }), h('input', { type: 'number', step: 0.05, min: 0, value: r.tStart ?? '', 'aria-label': `${r.id} 開始`, onchange: (e) => editRally(i, (x) => { x.tStart = Number(e.target.value); markEdited(x, 'tStart'); }) })),
          h('label', { class: 'field inline' }, h('span', { text: '訖' }), h('input', { type: 'number', step: 0.05, min: 0, value: r.tEnd ?? '', 'aria-label': `${r.id} 結束`, onchange: (e) => editRally(i, (x) => { x.tEnd = Number(e.target.value); markEdited(x, 'tEnd'); }) })),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'merge', disabled: i < m.rallies.length - 1 ? null : true, onclick: () => merge(i) }, '和下一個合併'),
          h('button', { type: 'button', class: 'btn small', 'data-act': 'split', onclick: () => split(i) }, '切開'),
          h('button', { type: 'button', class: 'btn small table-tennis-danger', 'data-act': 'delete', onclick: () => { const mm = clone(st.match); mm.rallies.splice(i, 1); commit(mm); } }, '刪除'))));
    });
    put(review, h('div', { class: 'card' }, h('h3', { text: `回合（${m.rallies.length}）` }), ol));
    put(review, h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-auto-accept', onclick: () => { const mm = syncMatch(st.match); video.pause(); const f = st.file; o.onAccept?.(mm, f); } }, '接受，進入標記畫面'),
      h('button', { type: 'button', class: 'btn ghost', onclick: () => { release(); ctx.show('home'); } }, '放棄')));
    put(review, h('p', { class: 'fine', text: '自動填的欄位（起訖、拍數）在標記畫面標「自動」，你改過就拿掉標記。沒有填得分方的回合不改變比分。' }));
  }

  return {
    state: st, homeButton, levelNote: () => LEVEL_NOTE,
    onLeave() { st.abort?.abort(); st.quick = null; release(); },
  };
}
