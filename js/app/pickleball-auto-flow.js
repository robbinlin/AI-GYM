// 匹克球「自動分析雙打影片」的流程（docs/SPORTS_SCIENCE_SPEC.md C）：選影片 → 選片段 → 校正球場 → 分析（進度、可停止）→ 結果 → 併入標記。
// 觀測用平台共用的 js/app/shared/court-observe.js（observeCourt），判斷全在核心（js/sports/pickleball/auto-*.js）；這裡只管畫面與資料的接力。
// 入口由 auto-gates.js 的 AUTO_ENTRY 決定（C.3 第 3 點：自動分析自己的門檻沒過之前，就算運動打開了也不顯示）。
// 自動分析的結果存在這台裝置上（motionlab.pickleball.auto.），和標記紀錄分開；影片不上傳、不存。
import { h } from './shared/dom.js';
import { createStore } from './shared/progress-store.js';
import { loadVideo, seekFrame } from './frames.js';
import { observeCourt, makeViewRef, decodeSegmentAudio, DEFAULT_FPS } from './shared/court-observe.js';
import { createCalibUI } from './pickleball-auto-calib.js';
import { renderResults, taggedSection } from './pickleball-auto-view.js';
import { analyzePickleball } from '../sports/pickleball/auto-analyze.js';
import { toRecord, fromRecord, validateRecord, mergeAutoIntoMatch } from '../sports/pickleball/auto-merge.js';
import { OBSERVE_COURT } from '../sports/pickleball/court.js';
import { AUTO_ENTRY } from '../sports/pickleball/auto-gates.js';
import { createMatch } from '../sports/pickleball/model.js';

export const MAX_SEGMENT_SEC = 300;
export const DEFAULT_MS_PER_SEC = 6000;
const clock = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
const fmtDur = (sec) => (!Number.isFinite(sec) ? '—' : sec < 90 ? `${Math.round(sec)} 秒` : `${Math.round(sec / 60)} 分鐘`);
const STEPS = [['file', '選片段'], ['calib', '校正球場'], ['run', '分析'], ['results', '結果']];

/**
 * ctx：平台的 ctx；tag：pickleball-tagui.js 的 createTagApp 回傳值（store、open）。
 * 回傳 { enabled, renderEntry(host), startFile(file), analysisSection(body, m, H), inject(o), openRecord(id), onLeave(), state }。
 */
export function createAutoFlow(ctx, tag, o = {}) {
  const enabled = o.enabled ?? AUTO_ENTRY;
  const st = { step: null, file: null, url: null, video: null, duration: 0, t0: 0, t1: 0, calibUI: null, calib: null, abort: null, result: null, recordId: null, view: null, simulated: false, merged: null };
  const store = createStore({
    prefix: 'motionlab.pickleball.auto.', limits: { records: 20 },
    validate: (rec) => validateRecord(rec),
    summarize: (rec) => ({ video: rec.video?.name || null, rallies: rec.rallies.length, matchId: rec.matchId || null, simulated: !!rec.simulated }),
  });
  const view = ctx.registerView('pickleball-auto', h('section', { class: 'pickleball-view' }));
  const steps = h('ol', { id: 'pickleball-auto-steps', class: 'fine', style: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px', listStyle: 'none', padding: 0, margin: '0 0 8px' } });
  const body = h('div', { id: 'pickleball-auto-body', style: { display: 'grid', gap: '12px', maxWidth: '100%' } });
  view.append(h('div', { style: { display: 'grid', gap: '8px', padding: '8px 0', maxWidth: '100%' } }, h('h2', {}, '自動分析雙打影片（測試中）'), steps, body));
  function stepTo(name) {
    st.step = name;
    steps.textContent = '';
    const k = STEPS.findIndex(s => s[0] === name);
    STEPS.forEach(([id, label], i) => steps.append(h('li', { 'data-step': id, style: { fontWeight: i === k ? '700' : '400', opacity: i < k ? 0.7 : 1 } }, `${i + 1}. ${label}${i < k ? ' ✓' : ''}`)));
    ctx.show('pickleball-auto');
  }

  // ---------- 首頁入口 ----------
  function renderEntry(host) {
    if (!enabled) return;
    const input = h('input', { type: 'file', accept: 'video/*', id: 'pickleball-auto-input', class: 'visually-hidden', onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) startFile(f); } });
    const list = store.list();
    host.append(h('section', { class: 'card', id: 'pickleball-auto-entry', style: { display: 'grid', gap: '8px', marginTop: '12px' } },
      h('h3', {}, '自動分析雙打影片（測試中）'),
      h('p', { class: 'fine' }, '固定機位、拍到整個球場的雙打影片：校正球場之後，程式追蹤四位球員的腳點位置，算出進入非截擊區、到網前、搭檔間距、移動距離與回合工作／休息（都是估計，有誤差範圍）。球沒有被偵測，也不判斷誰擊球、球種或是否截擊。影片只在這台裝置上分析，不會上傳。'),
      h('div', { class: 'transport wrap' }, h('label', { class: 'btn', for: 'pickleball-auto-input' }, '選影片自動分析'), input),
      list.length ? h('ul', { id: 'pickleball-auto-saved', class: 'fine' }, list.map(s => h('li', {}, `${s.video || '（沒有影片名稱）'}${s.simulated ? '（模擬資料）' : ''}　${new Date(s.at).toLocaleDateString()}　${s.rallies} 回合${s.matchId ? '　已併入標記' : ''}　`,
        h('button', { type: 'button', class: 'btn small', 'data-auto-open': s.id, onclick: () => openRecord(s.id) }, '打開'),
        h('button', { type: 'button', class: 'btn small ghost', 'data-auto-del': s.id, onclick: () => { if (confirm('刪除這份自動分析？標記紀錄不會被刪掉。')) { store.remove(s.id); host.querySelector('#pickleball-auto-entry')?.remove(); renderEntry(host); } } }, '刪除')))) : null));
  }

  // ---------- 1. 選片段 ----------
  async function startFile(file) {
    cleanup();
    ctx.homeError('');
    st.file = file; st.url = URL.createObjectURL(file); st.simulated = false;
    stepTo('file');
    body.textContent = '';
    body.append(h('p', {}, '載入影片…'));
    try { st.video = await loadVideo(st.url); } catch (e) { fail(e.message || '這支影片無法在此瀏覽器解碼。請改用 MP4（H.264）格式。'); return; }
    st.duration = st.video.duration;
    st.t0 = 0; st.t1 = Math.min(st.duration, MAX_SEGMENT_SEC);
    const num = (id, val) => h('input', { type: 'number', id, min: '0', max: String(Math.floor(st.duration)), step: '0.1', value: String(+val.toFixed(1)), style: { width: '7em' } });
    const a = num('pickleball-auto-t0', st.t0), b = num('pickleball-auto-t1', st.t1);
    const msg = h('p', { class: 'fine', id: 'pickleball-auto-seg-msg' });
    const next = h('button', { type: 'button', class: 'btn primary', id: 'pickleball-auto-seg-next', onclick: () => enterCalib() }, '下一步：校正球場');
    const upd = () => {
      st.t0 = Math.max(0, +a.value || 0); st.t1 = Math.min(st.duration, +b.value || 0);
      const len = st.t1 - st.t0, bad = !(len >= 1) || len > MAX_SEGMENT_SEC + 1e-3;
      msg.textContent = bad ? (len > MAX_SEGMENT_SEC ? '一次最多分析 5 分鐘，請把片段改短（較長的比賽請分段分析）。' : '終點要在起點之後至少 1 秒。')
        : `分析 ${clock(st.t0)}–${clock(st.t1)}（${fmtDur(len)}）。粗估分析時間約 ${fmtDur(len * DEFAULT_MS_PER_SEC / 1000)}（依裝置而不同）。切鏡頭、平移的畫面會略過。`;
      next.disabled = bad;
    };
    a.addEventListener('input', upd); b.addEventListener('input', upd);
    body.textContent = '';
    body.append(h('section', { class: 'card', style: { display: 'grid', gap: '8px' } }, h('h3', {}, file.name || '影片'),
      h('p', { class: 'fine' }, `影片長度 ${clock(st.duration)}。鏡頭要固定、拍到整個球場（四個角）；平移或切換鏡頭的時段不會分析。`),
      h('div', { class: 'transport wrap' }, h('label', { class: 'field inline' }, h('span', {}, '起點（秒）'), a), h('label', { class: 'field inline' }, h('span', {}, '終點（秒）'), b)),
      msg, h('div', { class: 'transport wrap' }, next, h('button', { type: 'button', class: 'btn ghost', onclick: () => { cleanup(); ctx.show('home'); } }, '取消'))));
    upd();
  }
  function fail(msg) { cleanup(); ctx.show('home'); ctx.homeError(msg); }

  // ---------- 2. 校正 ----------
  async function grabFrame(t) {
    const v = st.video, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    await seekFrame(v, t);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c;
  }
  async function enterCalib() {
    stepTo('calib');
    body.textContent = '';
    const host = h('div', { id: 'pickleball-auto-calib' }, '取出畫面中…');
    const go = h('button', { type: 'button', class: 'btn primary', id: 'pickleball-auto-calib-go', disabled: true, onclick: () => run() }, '開始分析');
    body.append(h('section', { class: 'card', style: { display: 'grid', gap: '8px' } }, h('h3', {}, `校正球場（${clock(st.t0 + 0.2)} 的畫面）`), host,
      h('div', { class: 'transport wrap' }, go, h('button', { type: 'button', class: 'btn ghost', onclick: () => { cleanup(); ctx.show('home'); } }, '取消'))));
    try {
      const img = await grabFrame(Math.min(st.t1, st.t0 + 0.2));
      st.calibUI = createCalibUI(host, { image: img, width: img.width, height: img.height, points: st.calib?.points || [], nearTeam: st.calib?.nearTeam || 'Us',
        onChange: (s) => { st.calib = s; const lv = s.assessment?.level; go.disabled = !(lv === 'good' || lv === 'ok' || lv === 'poor'); go.textContent = lv === 'poor' ? '誤差偏大，仍然開始分析' : '開始分析'; } });
    } catch (e) { console.error(e); fail(e?.message || '取出畫面失敗。'); }
  }

  // ---------- 3. 分析 ----------
  async function run() {
    const cam = st.calib?.assessment?.cam;
    if (!cam) return;
    stepTo('run');
    body.textContent = '';
    const status = h('p', { id: 'pickleball-auto-status', 'aria-live': 'polite' }, '讀取聲音…');
    const bar = h('div', { style: { height: '8px', background: 'var(--line, #234)', borderRadius: '4px', overflow: 'hidden' } }, h('i', { style: { display: 'block', height: '100%', width: '0%', background: 'var(--cyan, #2fafc0)' } }));
    st.abort = new AbortController();
    const stop = h('button', { type: 'button', class: 'btn', id: 'pickleball-auto-stop', onclick: () => { st.abort?.abort(); status.textContent = '停止中，整理已分析的部分…'; } }, '停止（保留已分析的部分）');
    body.append(h('section', { class: 'card', style: { display: 'grid', gap: '8px' } }, h('h3', {}, `分析 ${clock(st.t0)}–${clock(st.t1)}`), bar, status, h('div', { class: 'transport' }, stop)));
    const setBar = (f) => { bar.firstChild.style.width = `${(Math.max(0, Math.min(1, f)) * 100).toFixed(1)}%`; };
    try {
      const a = await decodeSegmentAudio(st.file, st.t0, st.t1, { signal: st.abort.signal, duration: st.duration });
      setBar(0.03);
      const ref = makeViewRef(st.calib.image, cam, OBSERVE_COURT);
      const obs = await observeCourt(st.video, { court: OBSERVE_COURT, cam, ref, t0: st.t0, t1: st.t1, fps: DEFAULT_FPS, players: 4, signal: st.abort.signal,
        onProgress: (p) => { if (p.message) { status.textContent = p.message; return; } setBar(0.03 + 0.95 * p.fraction); status.textContent = `逐格分析中… ${Math.round(p.fraction * 100)}%${p.etaSec != null ? `（約剩 ${fmtDur(p.etaSec)}）` : ''}`; } });
      stop.disabled = true;
      status.textContent = '整理球員位置與回合…';
      await new Promise(r => setTimeout(r, 30));
      const audio = a.ok ? { samples: a.samples, sampleRate: a.sampleRate, t0: a.t0 } : null;
      finish(analyzePickleball({ frames: obs.frames, cam, fps: obs.fps, audio, nearTeam: st.calib.nearTeam }), { aborted: obs.aborted, noAudio: !a.ok });
    } catch (e) {
      if (e?.name === 'AbortError') { enterCalib(); return; }
      console.error(e);
      status.textContent = `${e?.message || '分析失敗。'} 可以回到校正，或換一段影片再試。`;
      body.append(h('button', { type: 'button', class: 'btn', onclick: () => enterCalib() }, '回到校正'));
    } finally { st.abort = null; }
  }
  /** 分析完：存成紀錄、打開結果。 */
  function finish(result, info = {}) {
    if (!result.ok) { fail(result.reason); return; }
    if (info.aborted) result.warnings.unshift('分析中途停止：只有停止前的部分。');
    if (info.noAudio) result.warnings.push('這段影片讀不到聲音，擊球時刻只用動作判斷，回合切分會比較不準。');
    const id = store.newId();
    const rec = toRecord(result, { id, at: new Date().toISOString(), video: st.file ? { name: st.file.name, duration: Math.round(st.duration * 100) / 100 } : { name: '模擬資料', duration: null },
      segment: { t0: st.t0, t1: st.t1 }, simulated: st.simulated, calib: st.calib ? { points: st.calib.points, width: st.calib.width, height: st.calib.height } : null });
    const sv = store.save(rec);
    if (!sv.ok) result.warnings.push(sv.reason === 'limit' || sv.reason === 'quota' ? '裝置上的空間不夠，這次的自動分析沒有存起來（請刪掉舊的自動分析）。' : '這次的自動分析沒有存起來（瀏覽器不讓存）。');
    st.result = result; st.recordId = sv.ok ? id : null; st.record = rec;
    showResults(fromRecord(rec), rec, null);
  }

  // ---------- 4. 結果 ----------
  function showResults(result, rec, match) {
    stepTo('results');
    st.view?.dispose();
    body.textContent = '';
    const host = h('div', {});
    body.append(host);
    const matches = tag.store.list().map(s => ({ id: s.id, title: s.title, date: s.date }));
    st.view = renderResults(host, {
      result, record: rec, match, url: st.url, videoName: rec.video?.name, simulated: rec.simulated, matches,
      onMerge: (target) => merge(rec, target), onClose: () => { cleanup(); ctx.show('home'); },
    });
  }
  /** 併入標記：新的或指定的那一場；存好以後打開標記畫面。 */
  function merge(rec, targetId) {
    let base;
    if (targetId) { const r = tag.store.get(targetId); if (!r.ok) { alert('這場標記紀錄讀不出來。'); return; } base = r.record.match; }
    else base = createMatch({ discipline: 'XD', title: `自動分析：${rec.video?.name || ''}`.slice(0, 120), mode: 'shot', video: rec.video?.name ? { name: rec.video.name, duration: rec.video.duration ?? null } : null });
    const out = mergeAutoIntoMatch(base, rec.rallies);
    const m = out.match;
    const sv = tag.store.save({ id: m.id, at: m.updatedAt, v: 1, match: m });
    if (!sv.ok) { alert('裝置上的空間不夠，沒有併入。請先匯出、刪掉舊的紀錄。'); return; }
    rec.matchId = m.id;
    // 由自動切分補上的回合邊界（標記分析頁把它們當成估計）；併到同一場時累加
    const prev = rec.merged?.matchId === m.id ? rec.merged.times : [];
    rec.merged = { matchId: m.id, times: [...prev, ...out.times.map(x => ({ kind: x.kind, t: Math.round(x.t * 1000) / 1000 }))] };
    if (st.recordId) store.save(rec);
    st.merged = { added: out.added, filled: out.filled, kept: out.kept, matchId: m.id };
    st.view?.dispose(); st.view = null;
    const keepUrl = st.url;
    st.url = null;   // 影片交給標記畫面（它自己會建立網址）
    if (keepUrl) URL.revokeObjectURL(keepUrl);
    cleanup();
    tag.open(m, false);   // 影片要在標記畫面再選一次（標記紀錄只記影片的名稱）
  }
  function openRecord(id) {
    const r = store.get(id);
    if (!r.ok) { ctx.homeError('這份自動分析讀不出來（可能已損壞）。'); return; }
    cleanup();
    st.recordId = id; st.record = r.record; st.simulated = r.record.simulated;
    let match = null;
    if (r.record.matchId) { const g = tag.store.get(r.record.matchId); if (g.ok) match = g.record.match; }
    showResults(fromRecord(r.record), r.record, match);
  }

  /** 標記分析頁：這場比賽有併入的自動分析時，加一區「自動分析（位置）」。 */
  function analysisSection(sectionsHost, m, H) {
    // 同一場比賽可能併過好幾份自動分析（長的影片分段分析）：自動補上的回合邊界取全部的聯集；位置用最新的一份（store.list 新的在前）
    const recs = store.list().filter(x => x.matchId === m.id).map(x => store.get(x.id)).filter(r => r.ok).map(r => r.record);
    if (!recs.length) return;
    const latest = recs[0];
    const anyUnknown = recs.some(r => !r.merged || !Array.isArray(r.merged.times));
    const merged = anyUnknown ? null : { matchId: m.id, times: recs.flatMap(r => r.merged.times) };
    const result = { ...fromRecord(latest), merged };
    sectionsHost.append(taggedSection(m, result, H, () => openRecord(latest.id), recs.length));
  }

  /**
   * 測試用：跳過影片觀測，直接把模擬的觀測交給核心（e2e 用羽球的模擬器產生觀測）。
   * o：{ frames, calibPoints, width, height, fps, audio:{ onsets }|null, nearTeam, cam? }
   */
  function inject(o) {
    cleanup();
    st.simulated = true; st.file = null; st.url = null;
    st.t0 = o.frames[0]?.t ?? 0; st.t1 = o.frames.at(-1)?.t ?? 0;
    const pts = st.calib?.points?.length ? st.calib.points : o.calibPoints;
    st.calib = { points: pts, nearTeam: o.nearTeam || 'Us', width: o.width || 1280, height: o.height || 720 };
    finish(analyzePickleball({ frames: o.frames, calibPoints: pts, cam: o.cam, width: st.calib.width, height: st.calib.height, fps: o.fps || DEFAULT_FPS, audio: o.audio ? { onsets: o.audio.onsets } : null, nearTeam: st.calib.nearTeam }));
  }
  /** 測試用：在校正畫面直接給一張畫面（不用影片）。 */
  function calibrateImage(canvas, points = [], nearTeam = 'Us') {
    cleanup();
    stepTo('calib');
    body.textContent = '';
    const host = h('div', { id: 'pickleball-auto-calib' });
    body.append(h('section', { class: 'card' }, h('h3', {}, '校正球場'), host));
    st.calibUI = createCalibUI(host, { image: canvas, width: canvas.width, height: canvas.height, points, nearTeam, onChange: (s) => { st.calib = s; } });
    return st.calibUI;
  }

  function cleanup() {
    st.abort?.abort(); st.abort = null;
    st.view?.dispose(); st.view = null;
    st.calibUI?.dispose(); st.calibUI = null;
    if (st.video) { st.video.pause(); st.video.removeAttribute('src'); try { st.video.load(); } catch { /* 忽略 */ } st.video = null; }
    if (st.url) URL.revokeObjectURL(st.url);
    Object.assign(st, { file: null, url: null, duration: 0, result: null, recordId: null, record: null, simulated: false, step: null });
  }
  /** 離開這個運動：整個清掉（校正點也不留）。 */
  function onLeave() { cleanup(); st.calib = null; }

  return {
    enabled, renderEntry, startFile, analysisSection, openRecord, onLeave, store,
    test: { inject, calibrateImage, get calibUI() { return st.calibUI; }, get view() { return st.view; }, state: st, merge: (target) => st.record && merge(st.record, target) },
  };
}
