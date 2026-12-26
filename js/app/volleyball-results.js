// 排球結果頁：影片（或模擬的示意畫面）＋疊圖、3D 重播、事件時間軸、修正工具（復原／重做）、統計、匯出。
// 所有修正都只是改 opts 再呼叫一次 analyzeVolleyball（不重跑影片），結果用 opts 當鍵快取，復原是即時的。
import { analyzeVolleyball } from '../sports/volleyball/session.js';
import { EVENT_NAME, EVENT_TYPES } from '../sports/volleyball/events.js';
import { HALF_LEN, HALF_WID } from '../sports/volleyball/court.js';
import { cameraSide } from '../sports/volleyball/ui-calib.js';
import { buildReplay, createHistory, describeEdit, resultFingerprint, makeExport, positionsCsv, eventsCsv, indexAt, playerLabel, analysisOpts } from '../sports/volleyball/ui-replay.js';
import { createVbViewer, PRESETS } from './volleyball-viewer3d.js';
import { prepareOverlay, drawOverlay, pickPlayer, drawSimFrame } from './volleyball-overlay.js';
import { finite, nonNeg, summarize, touches, rallyOutcome, scoreOf, trackReason, winnerBasis } from '../sports/volleyball/ui-values.js';
import { $, $$, h, svg, fx, fmtTime, TEAM_COLOR, EVENT_GLYPH, CONF_NAME, SPEED_RAMP, downloadText, scrollCues } from './volleyball-dom.js';
import { createScience } from './volleyball-science.js';

const APP_VERSION = 'vb-ui-1';
const CACHE_MAX = 12;
const END_REASON = { in: '球落在界內', out: '球出界', manual: '手動結束', lost: '球的軌跡中斷', clip_end: '片段結束時回合仍在進行（沒有結果、不計分）' };
const LOW_REASON = '信心低：飛行段太短、深度不確定或靠先驗推估，不列入平均';

export function createResults(ctx) {
  const st = {
    session: null, res: null, replay: null, ov: null, history: null, cache: new Map(),
    t: 0, playing: false, rate: 0.5, sel: null, tool: null, viewer: null, raf: 0, last: 0, hits: [], busy: false, ac: null,
    simCanvas: null, lastDraw: -1, videoReady: false,
  };
  const video = $('#vb-video'), overlay = $('#vb-overlay'), stage = $('#vb-video-stage');
  const og = overlay.getContext('2d');
  // 運科規格 A.3、B.4 的新區塊（事件軸、播放標註、接發評分、外部負荷、總結卡）。評分與確認是 opts 裡的標註：分析時拿掉（analysisOpts）
  const sci = createScience({
    get res() { return st.res; }, get session() { return st.session; }, get replay() { return st.replay; }, get opts() { return st.history?.opts || {}; }, get t() { return st.t; },
    seek: (t) => seek(t), pause: () => pause(), edit: (e) => edit(e), nameOf: (id) => nameOf(id), getDownloads: () => ctx.getDownloads?.() || null,
    base: () => safeBase(st.session), prepared: () => st.ov,
  });

  // ---------- 開啟 ----------
  function open(session) {
    close();
    st.session = session;
    st.ac = new AbortController();
    const sig = { signal: st.ac.signal };
    const { raw } = session;
    st.fps = raw.fps || 30;
    st.history = createHistory(session.opts || {});
    st.cache = new Map();
    st.sel = null; st.tool = null; st.playing = false;
    ctx.show('volleyball');
    // 媒體區：影片，或（示範）模擬的示意畫面，或（匯入而沒有影片）只畫分析結果
    stage.style.aspectRatio = `${raw.width} / ${raw.height}`;
    overlay.width = raw.width; overlay.height = raw.height;
    const sim = !!session.truth;
    $('#vb-video-badge').hidden = !session.simulated;
    $('#vb-3d-badge').hidden = !session.simulated;
    $('#vb-video-title').textContent = session.videoUrl ? '原始影片' : sim ? '模擬的鏡頭畫面（示意）' : '分析結果（沒有影片）';
    video.hidden = !session.videoUrl;
    if (session.videoUrl) {
      st.videoReady = false;
      video.src = session.videoUrl;
      video.playbackRate = st.rate;
      video.addEventListener('loadeddata', () => { st.videoReady = true; seek(st.t); }, sig);
      video.addEventListener('seeked', () => drawFrame(true), sig);
      video.addEventListener('ended', () => pause(), sig);
    } else {
      video.removeAttribute('src');
      st.simCanvas = h('canvas', { class: 'vb-sim-canvas', width: raw.width, height: raw.height, 'aria-hidden': 'true' });
      stage.insertBefore(st.simCanvas, overlay);
    }
    overlay.addEventListener('click', onOverlayClick, sig);
    sci.open();
    // 3D
    const v3host = $('#vb-3d');
    $('#vb-3d-msg').hidden = true;
    st.viewer = createVbViewer(v3host, { netHeight: session.netHeight, cam: null, onPick: (id) => select(id), onPreset: (p) => markPreset(p) });
    if (!st.viewer) { const m = $('#vb-3d-msg'); m.hidden = false; m.textContent = '這個瀏覽器無法顯示 3D（沒有 WebGL）。影片疊圖、時間軸與數據仍可使用。'; }
    $$('#vb-presets [data-preset]').forEach(b => b.addEventListener('click', () => { st.viewer?.setPreset(b.dataset.preset); }, sig));
    // 播放控制
    $('#vb-play').addEventListener('click', () => (st.playing ? pause() : play()), sig);
    $('#vb-seek').addEventListener('input', (e) => { pause(); seek(+e.target.value); }, sig);
    $$('#vb-speed [data-rate]').forEach(b => b.addEventListener('click', () => setRate(+b.dataset.rate), sig));
    $('#vb-step-back').addEventListener('click', () => step(-1), sig);
    $('#vb-step-fwd').addEventListener('click', () => step(1), sig);
    $('#vb-overlay-on').addEventListener('change', () => drawFrame(true), sig);
    window.addEventListener('keydown', onKey, sig);
    window.addEventListener('resize', () => { clearTimeout(st.rzT); st.rzT = setTimeout(() => { if (st.res?.ok) { renderTimeline(); scrollCues(); } drawFrame(true); }, 120); }, sig);
    compute(st.history.opts);
    if (!st.res.ok) return;
    st.t = st.replay.t0;
    seek(st.t);
    st.viewer?.setPreset(window.innerWidth < 700 ? 'top' : 'orbit');
    renderStatic();
    st.raf = requestAnimationFrame(loop);
  }

  function close() {
    sci.close();
    pause();
    cancelAnimationFrame(st.raf); st.raf = 0;
    st.ac?.abort(); st.ac = null;
    st.viewer?.dispose(); st.viewer = null;
    st.simCanvas?.remove(); st.simCanvas = null;
    video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ }
    og.clearRect(0, 0, overlay.width, overlay.height);
    for (const id of ['vb-notices', 'vb-tags', 'vb-timeline', 'vb-timeline-legend', 'vb-edit', 'vb-events', 'vb-players', 'vb-ball', 'vb-heat', 'vb-recv', 'vb-export', 'vb-info', 'vb-3d-legend']) $('#' + id)?.replaceChildren();
    st.res = null; st.replay = null; st.ov = null; st.session = null; st.cache = new Map();
  }

  // ---------- 計算 ----------
  function analyze(opts0) {
    const opts = analysisOpts(opts0);
    const key = JSON.stringify(opts);
    let res = st.cache.get(key);
    if (!res) {
      const s = st.session;
      res = analyzeVolleyball(s.raw, s.cam || { points: s.calibPoints }, opts);
      st.cache.set(key, res);
      if (st.cache.size > CACHE_MAX) st.cache.delete(st.cache.keys().next().value);
    }
    return res;
  }
  function compute(opts) { show(analyze(opts)); }
  function show(res) {
    st.res = res;
    if (!res.ok) { renderFailure(res); return; }
    if (!st.session.cam) st.session.cam = res.calib;
    st.replay = buildReplay(res, st.session.raw);
    st.ov = prepareOverlay(res.calib, st.replay, st.session.netHeight);
    if (st.sel != null && !st.replay.players.some(p => p.id === st.sel)) st.sel = null;
    if (st.viewer) { st.viewer.setCamera(res.calib); st.viewer.setData(st.replay); st.viewer.setSelected(st.sel); }
    renderDynamic();
    sci.afterCompute();
    drawFrame(true);
  }
  const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  async function rerun(getOpts) {
    if (st.busy) return;
    st.busy = true;
    document.body.classList.add('vb-busy');
    $('#vb-edit-sub').textContent = '重新計算中…';
    await nextPaint();
    try { compute(getOpts()); }
    catch (e) { console.error(e); notice('bad', '重新計算失敗', String(e?.message || e)); }
    finally { st.busy = false; document.body.classList.remove('vb-busy'); }
  }
  const edit = (e) => rerun(() => st.history.push(e));
  const undo = () => st.history.canUndo && rerun(() => st.history.undo());
  const redo = () => st.history.canRedo && rerun(() => st.history.redo());

  // ---------- 播放 ----------
  function play() {
    if (!st.replay) return;
    if (st.t >= st.replay.t1 - 1e-3) seek(st.replay.t0);
    st.playing = true; st.last = performance.now();
    $('#vb-play').textContent = '暫停';
    if (st.session.videoUrl) { video.playbackRate = st.rate; const p = video.play(); p?.catch?.(() => { /* 無法自動播放：改用內部時鐘 */ st.videoBlocked = true; }); }
  }
  function pause() {
    st.playing = false;
    $('#vb-play') && ($('#vb-play').textContent = '播放');
    if (st.session?.videoUrl && !video.paused) video.pause();
  }
  function setRate(r) {
    st.rate = r;
    $$('#vb-speed [data-rate]').forEach(b => b.classList.toggle('on', +b.dataset.rate === r));
    if (st.session?.videoUrl) video.playbackRate = r;
  }
  function seek(t) {
    if (!st.replay) return;
    st.t = Math.max(st.replay.t0, Math.min(st.replay.t1, t));
    if (st.session.videoUrl && st.videoReady && Math.abs(video.currentTime - st.t) > 1e-3) video.currentTime = st.t;
    drawFrame(true);
  }
  function step(d) {
    pause();
    const T = st.replay.times, i = indexAt(T, st.t + 1e-6);
    const j = Math.max(0, Math.min(T.length - 1, d > 0 ? (T[i] > st.t + 1e-6 ? i : i + 1) : (Math.abs(T[i] - st.t) < 1e-6 ? i - 1 : i)));
    seek(T[j]);
  }
  function loop(now) {
    st.raf = requestAnimationFrame(loop);
    if (!st.playing) return;
    const dt = Math.min(0.1, (now - st.last) / 1000); st.last = now;
    if (st.session.videoUrl && !st.videoBlocked && !video.paused) st.t = video.currentTime;
    else st.t += dt * st.rate;
    if (st.t >= st.replay.t1) { st.t = st.replay.t1; pause(); }
    drawFrame();
  }
  function onKey(e) {
    if (!st.replay || e.target.closest?.('input, select, textarea')) return;
    if (e.key === ' ' && document.activeElement === document.body) { e.preventDefault(); st.playing ? pause() : play(); }
    else if (e.key === ',' ) step(-1);
    else if (e.key === '.') step(1);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  }

  // ---------- 每一格的畫面 ----------
  function frameIndex() { return indexAt(st.replay.times, st.t + 1e-6); }
  function drawFrame(force = false) {
    if (!st.replay) return;
    const t = st.t;
    if (!force && Math.abs(t - st.lastDraw) < 1e-4) return;
    st.lastDraw = t;
    if (st.simCanvas && st.session.truth) drawSimFrame(st.simCanvas.getContext('2d'), st.session.truth, t);
    else if (st.simCanvas) { const g = st.simCanvas.getContext('2d'); g.fillStyle = '#0b1219'; g.fillRect(0, 0, st.simCanvas.width, st.simCanvas.height); }
    const show = $('#vb-overlay-on').checked || !st.session.videoUrl;
    if (show) {
      const raw = st.session.raw, fr = raw.frames[frameIndex()];
      st.hits = drawOverlay(og, st.ov, st.replay, { t, selected: st.sel, tool: st.tool, candidates: st.tool === 'ball' ? fr?.balls : null, ballPoints: st.history.opts.ballPoints, fps: st.fps, pxPerCss: overlay.width / Math.max(1, overlay.clientWidth) });
    } else { og.clearRect(0, 0, overlay.width, overlay.height); st.hits = []; }
    st.viewer?.setTime(t);
    const T0 = st.replay.t0, T1 = st.replay.t1;
    const sk = $('#vb-seek'); sk.min = T0; sk.max = T1; sk.value = t;
    $('#vb-clock').textContent = `${fmtTime(t)} / ${fmtTime(T1)}`;
    const cur = $('#vb-timeline .vb-tl-cursor');
    if (cur) {
      const x = tlX(t); cur.style.left = `${x}px`;
      const sc = $('#vb-timeline');
      if (st.playing && (x < sc.scrollLeft + 20 || x > sc.scrollLeft + sc.clientWidth - 20)) sc.scrollLeft = x - sc.clientWidth * 0.3;
    }
    $('#vb-tool-time') && ($('#vb-tool-time').textContent = fmtTime(t));
    sci.onFrame(t);
  }

  function onOverlayClick(ev) {
    if (!st.replay) return;
    const r = overlay.getBoundingClientRect(), W = overlay.width, Hh = overlay.height;
    const u = (ev.clientX - r.left) / r.width * W, v = (ev.clientY - r.top) / r.height * Hh;
    if (st.tool === 'ball') {
      pause();
      const T = st.replay.times, i = indexAt(T, st.t + 1e-6), j = Math.min(T.length - 1, i + 1);
      const tf = Math.abs(T[j] - st.t) < Math.abs(T[i] - st.t) ? T[j] : T[i];
      st.t = tf;
      edit({ type: 'ballPoint', t: tf, u, v });
      return;
    }
    select(pickPlayer(st.hits, u, v, 24 * W / Math.max(1, r.width)));
  }

  // ---------- 選取 ----------
  function select(id) {
    st.sel = id ?? null;
    st.viewer?.setSelected(st.sel);
    $$('#vb-players tbody tr').forEach(tr => tr.classList.toggle('on', +tr.dataset.id === st.sel));
    renderEdit();
    drawFrame(true);
  }
  function markPreset(p) { $$('#vb-presets [data-preset]').forEach(b => { b.classList.toggle('on', b.dataset.preset === p); b.setAttribute('aria-pressed', String(b.dataset.preset === p)); }); }
  const trackById = (id) => st.res.tracks.find(t => t.id === id);
  const nameOf = (id) => { if (id == null) return '—'; const t = trackById(id); return t ? playerLabel(t) : `#${id}`; };

  // ---------- 畫面：只在開啟時畫一次的 ----------
  function renderStatic() {
    const s = st.session;
    const eb = $('#vb-eyebrow');
    eb.replaceChildren(h('b', { text: s.simulated ? '模擬資料' : 'VOLLEYBALL' }), h('span', { text: s.source || '' }), h('span', { text: `${fmtTime(st.replay.t0)}–${fmtTime(st.replay.t1)}` }));
    const lg = $('#vb-3d-legend');
    lg.replaceChildren(
      ...['A', 'B'].map(t => h('span', { class: 'key' }, h('i', { style: { background: TEAM_COLOR[t], height: '10px', width: '10px', borderRadius: '50%' } }), `${t} 隊`)),
      h('span', { class: 'key' }, h('i', { style: { background: `linear-gradient(90deg, ${SPEED_RAMP[0]}, ${SPEED_RAMP[SPEED_RAMP.length - 1]})`, width: '36px' } }), `球速 慢 → 快（0–${fx(st.replay.speedMax * 3.6, 0)} km/h）`),
      h('span', { class: 'key' }, h('i', { class: 'dash' }), '虛線＝信心低'),
    );
    renderExport(); renderInfo();
  }

  // ---------- 畫面：每次重算後 ----------
  function renderDynamic() {
    renderNotices(); renderTags(); renderTimeline(); renderEdit(); renderEvents(); renderPlayers(); renderBall(); renderHeat(); renderRecv();
    scrollCues();
    $('#vb-3d-sub').textContent = st.viewer ? '拖曳旋轉・點球員選取' : '';
    $('#vb-events-sub').textContent = `${touches(st.res).length} 個觸球・${st.res.rallies.length} 個回合`;
  }
  function notice(kind, title, text, ...extra) { $('#vb-notices').append(h('div', { class: `notice ${kind}` }, h('b', { text: title }), text ? h('span', { text }) : null, ...extra)); }
  function renderNotices() {
    const s = st.session, res = st.res;
    $('#vb-notices').replaceChildren();
    if (s.simulated) {
      notice('info', '模擬資料', '這是用模擬器產生的回合（球員、球、鏡頭都是算出來的），不是真的影片；左邊是模擬鏡頭看到的示意畫面。用來看功能和介面，數字不代表真實比賽。',
        s.truth ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'vb-practice', onclick: () => ctx.onPracticeCalib?.(s) }, '用示範畫面練習校正')) : null);
    }
    if (s.practice) notice(s.practice.ok ? 'info' : 'bad', '練習校正的結果', s.practice.text);
    for (const w of s.warnings || []) notice('', '注意', w);
    const q = res.quality;
    if (q.calibQuality === 'poor') notice('', '校正誤差偏大', `點和球場模型平均差 ${fx(q.calibRmsPx, 1)} px。位置與球速的誤差會比較大；可以回到校正畫面檢查點的位置。`);
    if (!touches(res).length) notice('', '沒有找到觸球', '可能是球太小、被擋住，或片段裡沒有完整的來回。可以在下方「修正」用「點球的位置」標出幾格球的位置，或在觸球的時間「新增觸球」。');
    if (!st.replay.players.length) notice('', '沒有追蹤到球員', '畫面裡沒有穩定偵測到人。若有被隱藏或判為場外的追蹤，可以在「球員」表下方把他們顯示回來。');
  }
  function renderTags() {
    const res = st.res, tags = $('#vb-tags');
    const tag = (k, v, cls = '') => h('span', { class: `tn-tag ${cls}` }, k, h('i', { text: v }));
    const rs = res.rallies;
    const score = scoreOf(rs), open = rs.filter(r => rallyOutcome(r).open).length;
    tags.replaceChildren(
      tag('回合', String(rs.length)), tag('觸球', String(touches(res).length)), tag('球員', String(st.replay.players.length)),
      tag(`得分 A : B${rs.some(r => winnerBasis(r)?.estimated) ? '（含推估）' : ''}`, `${score.A} : ${score.B}`),
      ...(open ? [tag('未完', `${open} 回合`, 'open')] : []),
      tag('校正誤差', `${fx(res.quality.calibRmsPx, 1)} px`, res.quality.calibQuality === 'poor' ? 'bad' : 'good'),
    );
  }

  // ---------- 時間軸 ----------
  let tlScale = 60, tlPad = 16;
  const tlX = (t) => tlPad + (t - st.replay.t0) * tlScale;
  function renderTimeline() {
    const host = $('#vb-timeline'), { t0, t1 } = st.replay, dur = Math.max(0.1, t1 - t0);
    const avail = Math.max(240, host.clientWidth || 600) - 2 * tlPad;
    tlScale = Math.max(avail / dur, 46);
    const width = dur * tlScale + 2 * tlPad;
    const inner = h('div', { class: 'vb-tl', style: { width: `${width}px` } });
    // 回合
    st.res.rallies.forEach((r) => {
      const x0 = tlX(r.start), x1 = tlX(Math.max(r.end, r.start + 0.05)), o = rallyOutcome(r);
      const wb = winnerBasis(r);
      const status = o.open ? '・未完' : o.winner ? `・${o.winner} 得分${wb && wb.estimated ? '？' : ''}` : '';
      inner.append(h('div', { class: `vb-tl-rally${o.open ? ' open' : ''}`, 'data-rally': r.index, style: { left: `${x0}px`, width: `${Math.max(3, x1 - x0)}px` }, title: `第 ${r.index + 1} 回合：${o.startedBefore ? '片段開始時已在進行（沒看到發球）；' : ''}${END_REASON[r.endReason] || '未知'}${o.winner ? `，${o.winner} 隊得分${wb ? `（${wb.text}）` : ''}` : ''}` },
        h('span', { text: `第 ${r.index + 1} 回合${status}` })));
      if (!o.open) inner.append(h('div', { class: `vb-tl-end ${r.endReason === 'manual' ? 'manual' : ''}`, style: { left: `${x1}px` }, 'aria-hidden': 'true' }));
    });
    // 時間刻度
    const stepS = tlScale > 100 ? 1 : tlScale > 40 ? 2 : 5;
    for (let s = Math.ceil(t0 / stepS) * stepS; s <= t1; s += stepS) inner.append(h('span', { class: 'vb-tl-tick', style: { left: `${tlX(s)}px` }, text: fmtTime(s).replace(/\.\d+$/, '') }));
    // 事件標記：A 隊在上排、B 隊在下排；同一排太近時往外錯開
    const lanes = { A: [], B: [] };
    const tev = touches(st.res);
    for (const e of tev) {
      const x = tlX(e.t), team = e.team === 'B' ? 'B' : 'A';
      let k = 0; while (lanes[team][k] != null && x - lanes[team][k] < 34) k++;
      lanes[team][k] = x; k = Math.min(k, 2);
      const b = h('button', { type: 'button', class: `vb-tl-ev team-${team} conf-${e.confidence} lane-${team}${k}`, style: { left: `${x}px` }, 'data-key': e.key, 'aria-label': `${fmtTime(e.t)} ${e.team} 隊 ${e.name}，信心${CONF_NAME[e.confidence]}`, title: `${fmtTime(e.t)}・${e.team} 隊${e.name}・${nameOf(e.player)}・信心${CONF_NAME[e.confidence]}`, onclick: () => { pause(); seek(e.t); } },
        h('span', { text: EVENT_GLYPH[e.type] || '?' }));
      inner.append(b);
    }
    if (!tev.length) inner.append(h('p', { class: 'vb-tl-empty', text: '沒有找到觸球' }));
    inner.append(h('div', { class: 'vb-tl-cursor', 'aria-hidden': 'true' }));
    inner.addEventListener('click', (e) => { if (e.target.closest('.vb-tl-ev')) return; const r = inner.getBoundingClientRect(); pause(); seek(st.replay.t0 + (e.clientX - r.left - tlPad) / tlScale); });
    host.replaceChildren(inner);
    const lg = $('#vb-timeline-legend');
    lg.replaceChildren(
      ...['A', 'B'].map(t => h('span', { class: 'key' }, h('i', { style: { background: TEAM_COLOR[t], height: '10px', width: '10px', borderRadius: '50%' } }), `${t} 隊（${t === 'A' ? '上' : '下'}排）`)),
      h('span', { text: '字：發＝發球　接＝接發球／接球　防＝防守　舉＝舉球　攻＝攻擊　攔＝攔網　拋＝拋球　虛線框＝信心低' }),
    );
  }

  // 點球工具打開時，把影片捲到看得到的位置（手機上修正面板在影片下方很遠）
  function revealStage() { const r = stage.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) stage.scrollIntoView({ block: r.height > window.innerHeight ? 'start' : 'center' }); }
  // ---------- 修正 ----------
  function renderEdit() {
    if (!st.res?.ok) return;
    const H0 = st.history, o = H0.opts, host = $('#vb-edit');
    $('#vb-edit-sub').textContent = H0.position ? `${H0.position} 個修正` : '還沒有修正';
    const top = h('div', { class: 'transport wrap' },
      h('button', { type: 'button', class: 'btn small', id: 'vb-undo', disabled: !H0.canUndo, onclick: undo }, '↶ 復原'),
      h('button', { type: 'button', class: 'btn small', id: 'vb-redo', disabled: !H0.canRedo, onclick: redo }, '↷ 重做'),
      H0.size > 1 ? h('details', { class: 'vb-hist' }, h('summary', { text: `修正紀錄（${H0.size - 1}）` }), h('ol', {}, ...H0.entries().map(e => h('li', { class: e.done ? '' : 'undone', text: describeEdit(e.edit, nameOf) + (e.done ? '' : '（已復原）') })))) : null);
    // 選取的球員
    let selBox;
    const tr = st.sel != null ? trackById(st.sel) : null;
    if (tr) {
      const name = h('input', { type: 'text', id: 'vb-name', value: tr.name || '', maxlength: '40', placeholder: '例如 7 號', 'aria-label': '名稱或背號' });
      const others = st.replay.players.filter(p => p.id !== tr.id);
      const mergeSel = h('select', { id: 'vb-merge-target', 'aria-label': '合併到哪一位' }, h('option', { value: '' }, '選一位…'), ...others.map(p => h('option', { value: p.id }, p.label)));
      selBox = h('div', { class: 'vb-sel', style: { borderLeftColor: TEAM_COLOR[tr.team] } },
        h('p', { class: 'vb-sel-title' }, h('b', { text: playerLabel(tr) }), h('span', { class: 'sub', text: ` 追蹤 #${tr.id}・${fx(tr.start, 1)}–${fx(tr.end, 1)} 秒` })),
        h('div', { class: 'vb-sel-row' }, h('label', { class: 'field' }, h('span', { text: '名稱或背號' }), name),
          h('button', { type: 'button', class: 'btn small', id: 'vb-rename', onclick: () => edit({ type: 'name', id: tr.id, name: name.value }) }, '改名')),
        h('div', { class: 'vb-sel-row' },
          h('div', { class: 'seg', role: 'group', 'aria-label': '隊別' }, ...['A', 'B'].map(t => h('button', { type: 'button', class: `btn small ${tr.team === t ? 'on' : ''}`, 'data-team': t, 'aria-pressed': String(tr.team === t), onclick: () => tr.team !== t && edit({ type: 'team', id: tr.id, team: t }) }, `${t} 隊`))),
          h('button', { type: 'button', class: 'btn small', id: 'vb-hide', onclick: () => edit({ type: 'hide', id: tr.id }) }, '隱藏這個追蹤'),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => select(null) }, '取消選取')),
        others.length ? h('div', { class: 'vb-sel-row' }, h('label', { class: 'field' }, h('span', { text: '同一個人被拆成兩段？合併到' }), mergeSel),
          h('button', { type: 'button', class: 'btn small', id: 'vb-merge', onclick: () => { const v = +mergeSel.value; if (v) edit({ type: 'merge', into: v, from: tr.id }); } }, '合併')) : null);
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') edit({ type: 'name', id: tr.id, name: name.value }); });
    } else selBox = h('p', { class: 'fine', text: '在影片、3D 畫面或下方的球員表點一位球員，就可以改名、換隊、隱藏或合併他的追蹤。' });
    // 依目前時間的工具
    const winner = h('select', { id: 'vb-end-winner', 'aria-label': '得分方' }, h('option', { value: '' }, '不指定得分方'), h('option', { value: 'A' }, 'A 隊得分'), h('option', { value: 'B' }, 'B 隊得分'));
    const timeTools = h('div', { class: 'vb-tools' },
      h('p', { class: 'vb-tools-head' }, '在目前時間 ', h('b', { class: 'mono', id: 'vb-tool-time', text: fmtTime(st.t) })),
      h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small', id: 'vb-add-contact', onclick: () => edit({ type: 'contactAdd', t: st.t }) }, '新增觸球'),
        h('button', { type: 'button', class: `btn small toggle`, id: 'vb-ball-tool', 'aria-pressed': String(st.tool === 'ball'), onclick: () => { st.tool = st.tool === 'ball' ? null : 'ball'; pause(); renderEdit(); drawFrame(true); if (st.tool) revealStage(); } }, st.tool === 'ball' ? '結束點球' : '在影片上點球的位置'),
        h('span', { class: 'vb-inline' }, winner, h('button', { type: 'button', class: 'btn small', id: 'vb-rally-end', onclick: () => edit({ type: 'rallyEnd', t: st.t, winner: winner.value || undefined }) }, '在這裡結束回合'))),
      st.tool === 'ball' ? h('p', { class: 'fine vb-tool-hint', text: '點影片上球的中心（紫色圈是自動找到的候選點）。每點一次會重新計算；用「下一格」換格繼續點。' }) : null);
    // 手動加入的東西（可清除）
    const manual = [];
    for (const bp of o.ballPoints || []) manual.push(h('li', {}, h('button', { type: 'button', class: 'linkish', onclick: () => seek(bp.t) }, `${fmtTime(bp.t)} 球的位置`), h('button', { type: 'button', class: 'btn small ghost', 'aria-label': `清除 ${fmtTime(bp.t)} 的球位置`, onclick: () => edit({ type: 'ballPointClear', t: bp.t }) }, '清除')));
    for (const re of o.rallyEnds || []) { const t = typeof re === 'number' ? re : re.t; manual.push(h('li', {}, h('button', { type: 'button', class: 'linkish', onclick: () => seek(t) }, `${fmtTime(t)} 結束回合${re.winner ? `（${re.winner} 得分）` : ''}`), h('button', { type: 'button', class: 'btn small ghost', 'aria-label': `取消 ${fmtTime(t)} 的回合結束`, onclick: () => edit({ type: 'rallyEndClear', t }) }, '取消'))); }
    for (const t of o.contactsAdd || []) manual.push(h('li', {}, h('button', { type: 'button', class: 'linkish', onclick: () => seek(t) }, `${fmtTime(t)} 新增的觸球`), h('span', { class: 'fine', text: '（用復原取消）' })));
    host.replaceChildren(top, h('h3', { text: '選取的球員' }), selBox, h('h3', { text: '時間點的修正' }), timeTools, ...(manual.length ? [h('ul', { class: 'vb-manual' }, ...manual)] : []));
  }

  // ---------- 事件表 ----------
  function renderEvents() {
    const host = $('#vb-events'), ev = touches(st.res);
    if (!ev.length) { host.replaceChildren(h('p', { class: 'fine', text: '沒有找到觸球。可以在「修正」裡新增觸球或標出球的位置。' })); return; }
    const segBy = new Map(st.res.ball.segments.map(s => [s.key, s]));
    const rows = ev.map(e => {
      const sel = h('select', { 'aria-label': '事件類型', 'data-key': e.key }, ...EVENT_TYPES.filter(k => k !== 'receive' || e.type === 'receive').map(k => h('option', { value: k, selected: k === e.type }, EVENT_NAME[k])));
      sel.addEventListener('change', () => edit({ type: 'label', key: e.key, value: sel.value }));
      const so = segBy.get(e.segOut), vo = finite(e.vOut ? Math.hypot(...e.vOut) : null), z = nonNeg(e.p?.[2]), low = e.confidence === 'low';
      return h('tr', { class: low || z == null ? 'low' : '', 'data-key': e.key, title: z == null ? '量不到觸球高度' : '' },
        h('td', {}, h('button', { type: 'button', class: 'linkish mono', onclick: () => { pause(); seek(e.t); } }, fmtTime(e.t))),
        h('td', { text: String(e.rally + 1) }),
        h('td', {}, h('span', { class: `vb-glyph team-${e.team}`, 'aria-hidden': 'true', text: EVENT_GLYPH[e.type] }), sel, st.history.opts.labels?.[e.key] ? h('span', { class: 'unit', text: ' 已改', title: '你改過這個事件的類型' }) : null),
        h('td', { text: `${e.team} 隊` }),
        h('td', { class: 'name', text: nameOf(e.player) }),
        h('td', { text: z == null ? '—' : `${fx(z, 2)} m` }),
        h('td', { text: so && vo != null ? `${fx(vo * 3.6, 0)} km/h` : '—' }),
        h('td', {}, h('span', { class: `conf conf-${e.confidence}`, text: CONF_NAME[e.confidence] })),
        h('td', { class: 'reason', title: e.reason, text: e.reason }),
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', 'data-del': e.key, 'aria-label': `刪除 ${fmtTime(e.t)} 的觸球`, onclick: () => edit({ type: 'contactRemove', key: e.key }) }, '刪除')));
    });
    host.replaceChildren(h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-events-table' },
      h('thead', {}, h('tr', {}, ...['時間', '回合', '類型', '隊', '觸球者', '高度', '出手球速', '信心', '判斷依據', ''].map(t => h('th', { text: t })))),
      h('tbody', {}, ...rows))),
    h('p', { class: 'fine', text: '類型判斷錯了可以直接改；不是觸球的按「刪除」（前後兩段軌跡會合併重算）。灰色列是信心低的事件。刪除第一次觸球沒有作用（前面沒有軌跡可以合併）。球速欄是「—」的觸球，是球在球員手邊不見、之後沒再被偵測到的地方：多半是真的觸球，但類型比較容易判錯。' }));
  }

  // ---------- 球員表 ----------
  function renderPlayers() {
    const host = $('#vb-players'), stats = st.res.stats.players;
    const types = ['serve', 'reception', 'dig', 'set', 'attack', 'block'];
    const rows = stats.map(p => {
      const c = p.contacts || {}, tr = trackById(p.id);
      const dist = nonNeg(p.distance), avg = nonNeg(p.avgSpeed), vmax = nonNeg(p.maxSpeed), zc = nonNeg(p.contactHeightMean);
      const miss = dist == null || avg == null || vmax == null;
      return h('tr', { 'data-id': p.id, class: `${p.id === st.sel ? 'on' : ''}${miss ? ' low' : ''}`, title: miss ? '這位球員有量不到的數值' : '', onclick: (e) => { if (!e.target.closest('button')) select(p.id); } },
        h('td', { class: 'name' }, h('i', { class: 'sw', style: { background: TEAM_COLOR[p.team] } }), h('span', { text: playerLabel(tr || p) })),
        h('td', { text: `${p.team}` }),
        h('td', { text: fx(dist, 0) }), h('td', { text: fx(avg, 1) }), h('td', { text: fx(vmax, 1) }),
        ...types.map(k => h('td', { text: String((c[k] || 0) + (k === 'reception' ? (c.receive || 0) : 0)) || '0' })),
        h('td', { text: fx(zc, 2) }));
    });
    const hidden = st.res.tracks.filter(t => !t.visible);
    const hiddenList = hidden.length ? h('details', { class: 'vb-hidden' }, h('summary', { text: `沒有顯示的追蹤（${hidden.length}）` }),
      h('ul', {}, ...hidden.map(t => h('li', {}, h('div', {}, h('span', { text: `#${t.id}${t.name ? ` ${t.name}` : ''}・${t.team} 隊側・${fx(t.end - t.start, 1)} 秒` }), h('span', { class: 'why', text: trackReason(t) })),
        h('button', { type: 'button', class: 'btn small', 'data-restore': t.id, onclick: () => edit({ type: 'restore', id: t.id }) }, '顯示'))))) : null;
    host.replaceChildren(
      stats.length ? h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-players-table' },
        h('thead', {}, h('tr', {}, ...['球員', '隊', '移動 m', '平均 m/s', '最高 m/s', '發', '接', '防', '舉', '攻', '攔', '觸球高 m'].map(t => h('th', { text: t })))),
        h('tbody', {}, ...rows))) : h('p', { class: 'fine', text: '沒有顯示中的球員。' }),
      h('p', { class: 'fine', text: '移動距離與速度來自地面追蹤（腳點）。跳起來時腳點會往遠處滑，速度可能偏高。觸球高度只算信心不低的觸球。「接」包含接發球與一般接球。' }),
      hiddenList);
  }

  // ---------- 球速與高度 ----------
  function renderBall() {
    const host = $('#vb-ball'), b = st.res.stats.ball;
    const kmh = (v) => (v == null ? '—' : fx(v * 3.6, 0));
    // 平均自己算：只算信心不低而且有值的（null、負的高度不列入）
    const tile = (k, sum, fmt, unit) => h('div', { class: 'tile' }, h('div', { class: 'k', text: k }), h('div', { class: 'v' }, fmt(sum.mean), h('small', { text: unit })),
      h('div', { class: 'n', text: sum.used + sum.low + sum.missing ? `平均 ${sum.used} 筆${sum.low ? `，${sum.low} 筆信心低未計入` : ''}${sum.missing ? `，${sum.missing} 筆量不到` : ''}` : '沒有資料' }));
    const m2 = (v) => (v == null ? '—' : fx(v, 2));
    const tiles = h('div', { class: 'tiles' },
      tile('發球球速', summarize(b.serves, 'speed', { nonNegative: true }), kmh, 'km/h'),
      tile('攻擊球速', summarize(b.attacks, 'speed', { nonNegative: true }), kmh, 'km/h'),
      tile('舉球最高點', summarize(b.setApex, 'apex', { nonNegative: true }), m2, 'm'),
      tile('過網淨空', summarize(b.netCrossings, 'clearance', { nonNegative: true }), m2, 'm'));
    const item = (kind, x, v, fmt, extra = '') => ({ kind, t: x.t, team: x.team, player: x.player, v, val: v == null ? '—' : `${fmt(v)}${extra}`, c: x.confidence });
    const items = [
      ...(b.serves || []).map(x => item('發球', x, nonNeg(x.speed), v => `${kmh(v)} km/h`)),
      ...(b.attacks || []).map(x => item('攻擊', x, nonNeg(x.speed), v => `${kmh(v)} km/h`)),
      ...(b.setApex || []).map(x => item('舉球最高點', x, nonNeg(x.apex), v => `${fx(v, 2)} m`)),
      ...(b.netCrossings || []).map(x => ({ ...item('過網淨空', x, nonNeg(x.clearance), v => `${fx(v, 2)} m`, x.outsideAntenna ? '（標誌桿外）' : ''), team: x.toward === 'A' ? 'B' : 'A', player: null })),
    ].sort((p, q) => p.t - q.t);
    const why = (x) => (x.v == null ? '量不到（或算出不合理的值），不列入平均' : x.c === 'low' ? LOW_REASON : '');
    const table = items.length ? h('div', { class: 'table-wrap vb-scroll' }, h('table', { class: 'vb-table', id: 'vb-ball-table' },
      h('thead', {}, h('tr', {}, ...['時間', '項目', '隊', '球員', '數值', '信心'].map(t => h('th', { text: t })))),
      h('tbody', {}, ...items.map(x => h('tr', { class: x.c === 'low' || x.v == null ? 'low' : '', title: why(x) },
        h('td', {}, h('button', { type: 'button', class: 'linkish mono', onclick: () => { pause(); seek(x.t); } }, fmtTime(x.t))),
        h('td', { text: x.kind }), h('td', { text: x.team || '—' }), h('td', { class: 'name', text: nameOf(x.player) }), h('td', { text: x.val }),
        h('td', {}, h('span', { class: `conf conf-${x.c}`, text: CONF_NAME[x.c] || '—' }))))))) : h('p', { class: 'fine', text: '沒有可量的球速或高度。' });
    host.replaceChildren(tiles, table, h('p', { class: 'fine', text: `${LOW_REASON}；「—」是量不到（灰色列都不列入平均）。球速是觸球後 0.03 秒的瞬間速度，由含空氣阻力的彈道擬合推算；單一鏡頭看不到深度，遠處與朝鏡頭飛的球誤差較大。` }));
  }

  // ---------- 熱區 ----------
  function courtSvg(cls) {
    const s = svg('svg', { viewBox: `${-HALF_LEN - 2} ${-HALF_WID - 2} ${2 * HALF_LEN + 4} ${2 * HALF_WID + 4}`, class: cls, role: 'img' });
    s.append(svg('rect', { x: -HALF_LEN, y: -HALF_WID, width: 2 * HALF_LEN, height: 2 * HALF_WID, class: 'court' }));
    for (const x of [-3, 3]) s.append(svg('line', { x1: x, y1: -HALF_WID, x2: x, y2: HALF_WID, class: 'attack' }));
    s.append(svg('line', { x1: 0, y1: -HALF_WID - 0.6, x2: 0, y2: HALF_WID + 0.6, class: 'net' }));
    return s;
  }
  // SVG 的 y 向下；球場的 y 向上：畫的時候用 −y（從 A 隊端線看過去，A 在左邊）
  function renderHeat() {
    const host = $('#vb-heat'), ps = st.res.stats.players;
    if (!ps.length) { host.replaceChildren(h('p', { class: 'fine', text: '沒有球員資料。' })); return; }
    const panels = [];
    for (const team of ['A', 'B']) {
      const mine = ps.filter(p => p.team === team);
      if (!mine.length) continue;
      const { nx, ny, x0, y0, cell } = mine[0].heat;
      const sum = new Float32Array(nx * ny);
      for (const p of mine) { const v = p.heat.values; for (let i = 0; i < v.length; i++) sum[i] += v[i]; }
      let max = 0; for (const v of sum) max = Math.max(max, v);
      const s = courtSvg('vb-heat-svg');
      s.setAttribute('aria-label', `${team} 隊站位熱區`);
      const g = svg('g');
      for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
        const v = sum[iy * nx + ix];
        if (!(v > 0)) continue;
        const r = svg('rect', { x: x0 + ix * cell + 0.02, y: -(y0 + (iy + 1) * cell) + 0.02, width: cell - 0.04, height: cell - 0.04, fill: TEAM_COLOR[team], 'fill-opacity': (0.12 + 0.88 * Math.sqrt(v / max)).toFixed(3) });
        r.append(svg('title', {}, `${fx(v, 1)} 秒（x ${fx(x0 + (ix + 0.5) * cell, 1)} m, y ${fx(y0 + (iy + 0.5) * cell, 1)} m）`));
        g.append(r);
      }
      s.insertBefore(g, s.children[1]);
      panels.push(h('figure', { class: 'vb-heat-fig' }, s, h('figcaption', {}, h('i', { class: 'sw', style: { background: TEAM_COLOR[team] } }), `${team} 隊・${mine.length} 人・最深的格子 ${fx(max, 1)} 秒`)));
    }
    host.replaceChildren(h('div', { class: 'vb-heat-grid' }, ...panels),
      h('p', { class: 'fine', text: '俯視，A 隊半場在左、球網在中間。顏色越深＝在那一格停留越久（同一隊所有球員加總；顏色深淺取平方根，讓少量停留也看得見）。把滑鼠移到格子上可以看秒數。' }));
  }

  // ---------- 接發球站位 ----------
  function renderRecv() {
    const host = $('#vb-recv'), rs = st.res.stats.rallies.filter(r => r.formation && r.formation.players.length);
    if (!rs.length) { host.replaceChildren(h('p', { class: 'fine', text: '沒有找到發球，所以沒有接發球站位。' })); return; }
    const figs = rs.map(r => {
      const f = r.formation, s = courtSvg('vb-recv-svg');
      s.setAttribute('aria-label', `第 ${r.index + 1} 回合接發球站位`);
      // 標籤避開彼此和點：依序試上、下、右、左，都撞到就放上方
      const FS = 0.95, boxes = f.players.map(p => ({ x: p.x - 0.45, y: -p.y - 0.45, w: 0.9, h: 0.9 }));
      const hits = (b) => boxes.filter(r => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y).length;
      for (const p of f.players) s.append(svg('circle', { cx: p.x, cy: -p.y, r: 0.42, fill: TEAM_COLOR[f.team], stroke: '#0E1A24', 'stroke-width': 0.12 }));
      for (const p of f.players) {
        const tr = trackById(p.id), text = tr ? playerLabel(tr) : `#${p.id}`;
        const w = [...text].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? FS : FS * 0.58), 0), x = p.x, y = -p.y;
        const cands = [[x - w / 2, y - 0.6 - FS, 'middle', x, y - 0.6], [x - w / 2, y + 0.6, 'middle', x, y + 0.6 + FS * 0.8], [x + 0.6, y - FS / 2, 'start', x + 0.6, y + FS * 0.35], [x - 0.6 - w, y - FS / 2, 'end', x - 0.6, y + FS * 0.35], [x + 0.3, y - 0.6 - FS, 'start', x + 0.3, y - 0.6], [x - 0.3 - w, y - 0.6 - FS, 'end', x - 0.3, y - 0.6], [x + 0.3, y + 0.6, 'start', x + 0.3, y + 0.6 + FS * 0.8], [x - 0.3 - w, y + 0.6, 'end', x - 0.3, y + 0.6 + FS * 0.8]];
        const c = cands.map(k => [hits({ x: k[0], y: k[1], w, h: FS }), k]).reduce((m, q) => (q[0] < m[0] ? q : m))[1];
        boxes.push({ x: c[0], y: c[1], w, h: FS });
        s.append(svg('text', { x: c[3], y: c[4], class: 'lbl', 'text-anchor': c[2] }, text));
      }
      return h('figure', { class: 'vb-recv-fig' }, s, h('figcaption', {}, h('button', { type: 'button', class: 'linkish', onclick: () => { pause(); seek(f.t); } }, `第 ${r.index + 1} 回合・${fmtTime(f.t)}`), `・${f.team} 隊接發（${f.players.length} 人）`));
    });
    host.replaceChildren(h('div', { class: 'vb-recv-grid' }, ...figs), h('p', { class: 'fine', text: '發球那一刻接發隊每位球員的地面位置（俯視，A 隊在左）。' }));
  }

  // ---------- 匯出 ----------
  // 下載檔名只用 ASCII：部分瀏覽器遇到非 ASCII 檔名會改成「download」而沒有副檔名
  function safeBase(s) {
    if (s.simulated) return 'volleyball-demo';
    const b = (s.source || '').replace(/（.*$/, '').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
    return b ? `volleyball-${b}` : 'volleyball';
  }
  function exportJson() {
    const s = st.session;
    return JSON.stringify(makeExport({ raw: s.raw, calibPoints: s.calibPoints, netHeight: s.netHeight, opts: st.history.opts, appVersion: APP_VERSION, simulated: s.simulated, source: s.source }));
  }
  function renderExport() {
    const host = $('#vb-export'), base = safeBase(st.session);
    const text = h('textarea', { class: 'mono', rows: '7', readonly: true, hidden: true, 'aria-label': '匯出內容', id: 'vb-export-text' });
    const show = (s) => { text.hidden = false; text.value = s; };
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', id: 'vb-import2' });
    file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; if (f) ctx.onImportFile?.(f); });
    host.replaceChildren(
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn', id: 'vb-dl-json', onclick: () => downloadText(`${base}-analysis.json`, exportJson(), 'application/json') }, '下載分析檔（JSON）'),
        h('button', { type: 'button', class: 'btn', id: 'vb-dl-pos', onclick: () => downloadText(`${base}-positions.csv`, '﻿' + positionsCsv(st.replay), 'text/csv') }, '逐格位置 CSV'),
        h('button', { type: 'button', class: 'btn', id: 'vb-dl-ev', onclick: () => downloadText(`${base}-events.csv`, '﻿' + eventsCsv(st.res, (id) => (id == null ? '' : nameOf(id))), 'text/csv') }, '事件表 CSV'),
        h('label', { class: 'btn ghost', for: 'vb-import2' }, '載入分析檔'), file),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => show(eventsCsv(st.res, (id) => (id == null ? '' : nameOf(id)))) }, '顯示事件表文字'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => show(positionsCsv(st.replay)) }, '顯示逐格位置文字')),
      text,
      h('p', { class: 'fine', text: '分析檔包含逐格的偵測結果、校正點和你做的所有修正（不含影片），之後載入可以完全重現這個結果並繼續修正。座標是球場座標（公尺）：原點在球網正下方，x 沿長邊（A 隊為負），y 沿寬邊，z 向上。' }));
  }
  function renderInfo() {
    const s = st.session, res = st.res, q = res.quality, cam = res.calib, m = s.raw.meta || {};
    const kv = [
      ['來源', s.simulated ? '模擬資料' : (s.source || '—')],
      ['片段', `${fmtTime(st.replay.t0)}–${fmtTime(st.replay.t1)}（${q.frames} 格、${fx(q.fps, 1)} fps）`],
      ['解析度', `${s.raw.width}×${s.raw.height}`],
      ['網高', `${fx(s.netHeight, 2)} m`],
      ['校正', `${cam.nGround} 個地面點、${cam.nNet} 個網頂點；誤差 ${fx(q.calibRmsPx, 2)} px${q.focalFallback ? '；視角為推估值' : ''}`],
      ['鏡頭', cameraSide(cam).text],
      ['追蹤', `${q.tracks} 條，顯示 ${q.visibleTracks} 條`],
      ['球的飛行段', `${q.segments} 段（高 ${q.segmentsByConfidence.high || 0}、中 ${q.segmentsByConfidence.medium || 0}、低 ${q.segmentsByConfidence.low || 0}）`],
      ['事件', `${q.events} 個（高 ${q.eventsByConfidence.high || 0}、中 ${q.eventsByConfidence.medium || 0}、低 ${q.eventsByConfidence.low || 0}）`],
    ];
    if (m.detector) kv.push(['球員偵測', `${m.detector.model || ''}・每秒 ${m.personFps} 格`]);
    if (m.timing) kv.push(['影片分析時間', `${fx(m.timing.totalMs / 1000, 0)} 秒`]);
    $('#vb-info').replaceChildren(h('dl', { class: 'kv' }, ...kv.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
      h('div', { class: 'prose' },
        h('h3', { text: '數字是怎麼來的' }),
        h('ul', {},
          h('li', { text: '球員位置：偵測框的底邊中點（腳）經校正相機投影到地面，再做多目標追蹤與平滑。' }),
          h('li', { text: '球的 3D 軌跡：飛行中的球只受重力和空氣阻力，用這個物理模型擬合影像上的軌跡，所以單一鏡頭也能推出深度；飛行段太短或朝鏡頭飛時深度不確定，信心會標低。' }),
          h('li', { text: '觸球與事件：相鄰兩段軌跡的交接處是觸球；軌跡在球員手邊中斷、之後球沒再被偵測到的地方也算觸球。再依排球規則（三次觸球、過網）判斷類型；每個事件都附判斷依據。球沒被偵測到的地方不會有事件。' })),
        h('h3', { text: '準確度' }),
        h('p', { text: '用模擬資料（已知真值）測得的誤差寫在測試報告。實拍影片只評估過一場比賽、一個機位（端線後方）：大約七成的觸球找得到，找到的裡面隊伍約八成正確，類型（接發、舉球、攻擊…）只有約一半正確，而且同一段影片重跑的結果會有出入。請把自動結果當成草稿：用「疊上分析結果」對照影片，檢查球員腳下的圈是否在腳上、球的圈是否在球上，再用修正工具改。換場地或機位的表現沒有資料，球速也沒有和測速槍比對過。' })));
  }

  function renderFailure(res) {
    $('#vb-notices').replaceChildren(h('div', { class: 'notice bad' }, h('b', { text: '分析沒有完成' }), h('span', { text: res.reason === 'no_calibration' ? '校正失敗，無法計算。請回到校正畫面重新點地標。' : `原因：${res.reason}` })));
  }

  return {
    open, close, select, seek, edit, undo, redo,
    get state() { return st; },
    get science() { return sci; },
    fingerprint: () => (st.res ? resultFingerprint(st.res) : ''),
    exportJson,
    /** 測試用：直接顯示一個結果（不重算），用來檢查空值、未完回合這些核心少見的情況。 */
    showResult: (res) => show(res),
  };
}
