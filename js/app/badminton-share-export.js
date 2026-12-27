// 匯出標註影片：把選定範圍的影片在 canvas 上和標註（回合、拍數、回合時間、比分、球種標籤、球員代號、得分橫幅）、
// 即時數據（直式才有）合成，用 canvas.captureStream() ＋ MediaRecorder 錄下來，再下載。
// 錄製是「即時」的：影片會從選定的起點播到終點，所以 8 秒的回合要錄 8 秒。可以中途取消。
// 聲音：優先用 Web Audio 把影片的聲音接進錄影（使用者聽不到，也不受靜音影響）；不行時改用 video.captureStream()；都不行就沒有聲音。
import { exportRanges, pickRecordMime, fileBase } from '../sports/badminton/share.js';
import { h, clock, num } from './badminton-dom.js';
import { drawOverlay, drawHeader, drawPanel, overlayStateAt, FONT_BODY } from './badminton-share.js';
import { saveBlob, canShareFile, shareFile } from './badminton-share-card.js';
import { drawRallyPanel } from './badminton-rally-panel.js';

export const LAYOUTS = {
  portrait: { id: 'portrait', name: '直式（手機）', w: 1080, h: 1920, desc: '1080×1920：上面是影片與標註，下面是即時數據' },
  landscape: { id: 'landscape', name: '橫式', w: 1280, h: 720, desc: '和影片同比例：只有疊在影片上的標註' },
};
const FPS = 30;

/** 這個瀏覽器能不能錄：{ ok, mime, ext, reason }。 */
export function exportSupport() {
  if (typeof MediaRecorder === 'undefined') return { ok: false, reason: '這個瀏覽器不能錄製影片（不支援 MediaRecorder），所以不能匯出標註影片。可以改用電腦上的 Chrome、Edge 或 Firefox，或較新的 Safari。' };
  const c = document.createElement('canvas');
  if (typeof c.captureStream !== 'function') return { ok: false, reason: '這個瀏覽器不能把畫面錄成影片（不支援 canvas.captureStream），所以不能匯出標註影片。' };
  const pick = pickRecordMime((m) => MediaRecorder.isTypeSupported(m));
  if (!pick) return { ok: false, reason: '這個瀏覽器的錄影功能不支援 MP4 或 WebM，所以不能匯出標註影片。' };
  return { ok: true, ...pick };
}
/** 匯出按鈕的狀態：沒有影片或不能錄時停用並說明。 */
export function exportButtonState({ hasVideo, hasTimes }) {
  const sup = exportSupport();
  if (!sup.ok) return { disabled: true, note: sup.reason };
  if (!hasVideo) return { disabled: true, note: '要先在標記畫面選擇這場比賽的影片，才能匯出標註影片。' };
  if (!hasTimes) return { disabled: true, note: '這場比賽的擊球還沒有影片時間，沒有東西可以疊在影片上。' };
  return { disabled: false, note: '' };
}

/** 版面：影片在畫布上的位置。portrait：上方留標頭、下方放即時數據；landscape：滿版。 */
export function layoutFor(kind, vw, vh) {
  const aspect = vw > 0 && vh > 0 ? vw / vh : 16 / 9;
  if (kind === 'portrait') {
    const W = 1080, H = 1920, top = 190;
    let w = W, hh = Math.round(W / aspect);
    if (hh > 1000) { hh = 1000; w = Math.round(hh * aspect); }
    return { W, H, video: { x: Math.round((W - w) / 2), y: top, w, h: hh }, header: { x: 40, y: 88, w: W - 80 }, panel: { x: 48, y: top + hh + 56, w: W - 96, h: H - (top + hh + 56) - 110 } };
  }
  const W = 1280, H = Math.round(W / aspect / 2) * 2;
  return { W, H, video: { x: 0, y: 0, w: W, h: H } };
}

/** 一格合成畫面。o：{ match, cam, nearTeam, layout（layoutFor 的結果）, kind }。回傳 drawOverlay 的結果（測試用）。 */
export function drawComposite(g, video, t, o) {
  const L = o.layout;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#081017'; g.fillRect(0, 0, L.W, L.H);
  try { if (video.readyState >= 2) g.drawImage(video, L.video.x, L.video.y, L.video.w, L.video.h); } catch { /* 還沒有畫面 */ }
  const view = { ...L.video, cam: o.cam || null, nearTeam: o.nearTeam || 'Us' };
  if (o.kind === 'portrait') {
    const st = overlayStateAt(o.match, t).stats;
    g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.font = `600 30px ${FONT_BODY}`; g.fillStyle = '#8FA6B3';
    const title = [o.match.meta.title, o.match.meta.date].filter(Boolean).join('・') || '羽球比賽';
    g.fillText([...title].length > 30 ? [...title].slice(0, 30).join('') + '…' : title, 44, 60);
    drawHeader(g, o.match, st, L.header, 40);
    const r = drawOverlay(g, o.match, t, view, { header: false, scale: 30 });
    if (o.rallyPanel) {
      // 回合面板（SCIENCE_SPEC A.2、A.3、A.5、A.8）：即時數據縮到上半，下半畫回合面板；示意連線打開時圖例一起燒進去
      const top = { ...L.panel, h: Math.round(L.panel.h * 0.5) };
      drawPanel(g, o.match, st, top, 32, t);
      r.rallyPanel = drawRallyPanel(g, o.match, t, { x: L.panel.x, y: L.panel.y + top.h + 24, w: L.panel.w, h: L.panel.h - top.h - 24 }, 30, { links: !!o.links });
    } else drawPanel(g, o.match, st, L.panel, 36, t);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = `500 24px ${FONT_BODY}`; g.fillStyle = '#8FA6B3';
    g.fillText(o.note || '標註依這場比賽的紀錄畫上；數據只算播放到目前為止的擊球。', 44, L.H - 52);
    g.textAlign = 'right'; g.fillText(clock(t), L.W - 44, L.H - 52);
    return r;
  }
  return drawOverlay(g, o.match, t, view, { header: true, scale: Math.max(18, L.W * 0.022) });
}

const waitEvent = (el, ev, ms = 15000) => new Promise((res, rej) => {
  const to = setTimeout(() => { el.removeEventListener(ev, ok); rej(new Error(`等待 ${ev} 逾時`)); }, ms);
  function ok() { clearTimeout(to); res(); }
  el.addEventListener(ev, ok, { once: true });
});

/**
 * 錄一段：video 從 t0 播到 t1，每一格畫到 canvas，錄成 Blob。
 * o：{ video, canvas, draw(t), t0, t1, mime, audioContext（在使用者點按時建立的）, signal, onProgress(fraction, t) }
 * 回傳 { blob, mime, audio: 'webaudio'|'capture'|null, frames }；取消時丟出 AbortError。
 */
export async function recordRange(o) {
  const { video, canvas } = o;
  video.pause();
  if (video.readyState < 1) await waitEvent(video, 'loadedmetadata');
  if (Math.abs(video.currentTime - o.t0) > 0.01) { video.currentTime = o.t0; await waitEvent(video, 'seeked'); }
  if (video.readyState < 2) await waitEvent(video, 'loadeddata');
  o.draw(video.currentTime);
  const vstream = canvas.captureStream(FPS);
  let audioTracks = [], audio = null;
  const ac = o.audioContext;
  if (ac) {
    try {
      const src = ac.createMediaElementSource(video), dst = ac.createMediaStreamDestination();
      src.connect(dst); video.muted = false; video.volume = 1;
      if (ac.state !== 'running') await ac.resume();
      audioTracks = dst.stream.getAudioTracks(); audio = 'webaudio';
    } catch { audioTracks = []; }
  }
  if (!audioTracks.length) {
    try { const s = (video.captureStream || video.mozCaptureStream)?.call(video); audioTracks = s ? s.getAudioTracks() : []; if (audioTracks.length) audio = 'capture'; } catch { audioTracks = []; }
  }
  const stream = new MediaStream([...vstream.getVideoTracks(), ...audioTracks]);
  const rec = new MediaRecorder(stream, { mimeType: o.mime, videoBitsPerSecond: canvas.height > 1000 ? 6_000_000 : 4_000_000, audioBitsPerSecond: 128_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });
  let frames = 0, aborted = false;
  const onAbort = () => { aborted = true; };
  o.signal?.addEventListener('abort', onAbort, { once: true });
  rec.start(1000);
  try {
    await video.play();
    await new Promise((resolve, reject) => {
      const rvfc = typeof video.requestVideoFrameCallback === 'function';
      let raf = 0;
      const step = (now, meta) => {
        if (aborted) { resolve(); return; }
        const t = Math.min(o.t1, meta?.mediaTime ?? video.currentTime);
        o.draw(t); frames++;
        o.onProgress?.(Math.max(0, Math.min(1, (t - o.t0) / Math.max(1e-6, o.t1 - o.t0))), t);
        if (video.currentTime >= o.t1 - 1e-3 || video.ended) { resolve(); return; }
        if (rvfc) video.requestVideoFrameCallback(step); else raf = requestAnimationFrame(() => step());
      };
      // requestVideoFrameCallback 只在有新畫面時呼叫；保險起見另外用計時器檢查是否到終點
      const guard = setInterval(() => { if (aborted || video.currentTime >= o.t1 - 1e-3 || video.ended) { clearInterval(guard); if (!rvfc) cancelAnimationFrame(raf); o.draw(Math.min(o.t1, video.currentTime)); resolve(); } }, 100);
      video.addEventListener('error', () => { clearInterval(guard); reject(new Error('影片播放失敗')); }, { once: true });
      if (rvfc) video.requestVideoFrameCallback(step); else step();
    });
  } finally {
    video.pause();
    if (rec.state !== 'inactive') { try { rec.requestData(); } catch { /* 忽略 */ } rec.stop(); }
    await stopped;
    for (const tr of stream.getTracks()) tr.stop();
    o.signal?.removeEventListener('abort', onAbort);
  }
  if (aborted) throw new DOMException('已取消', 'AbortError');
  return { blob: new Blob(chunks, { type: o.mime.split(';')[0] }), mime: o.mime, audio, frames };
}

/**
 * 匯出的對話框。o：{ match, videoUrl, cam, nearTeam, segment, rallyIndex（預設選這一回合）, getDownloads, onClose }
 * 回傳 { el, close(), state }（state 給測試用）。
 */
export function openExportDialog(o) {
  const sup = exportSupport();
  const st = { phase: 'setup', ranges: [], range: null, layout: 'portrait', abort: null, result: null, error: null, progress: 0, filename: null, rallyPanel: true, links: !!o.links };
  const dlg = h('dialog', { class: 'bm-xp card', id: 'bm-xp', 'aria-labelledby': 'bm-xp-title' });
  const makeVideo = () => { const v = h('video', { class: 'bm-xp-src', playsinline: true, preload: 'auto', 'aria-hidden': 'true' }); v.playsInline = true; v.muted = true; v.src = o.videoUrl; return v; };
  let video = makeVideo();
  const preview = h('canvas', { class: 'bm-xp-preview', 'aria-label': '錄製中的畫面' });
  const g = preview.getContext('2d');
  const body = h('div', { class: 'bm-xp-body' });
  dlg.append(h('div', { class: 'card-head' }, h('h2', { id: 'bm-xp-title' }, '匯出標註影片'), h('button', { type: 'button', class: 'btn small ghost', id: 'bm-xp-close', onclick: () => close() }, '關閉')), body, video);
  document.body.append(dlg);
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  dlg.addEventListener('cancel', (e) => { if (st.phase === 'recording') e.preventDefault(); });

  const fmtSec = (s) => (s < 90 ? `${num(s, s < 10 ? 1 : 0)} 秒` : `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`);
  const sel = () => st.ranges.find(r => r.id === st.range) || st.ranges[0];
  function setupView() {
    body.textContent = '';
    if (!sup.ok) { body.append(h('p', { class: 'notice bad', id: 'bm-xp-unsupported' }, sup.reason)); return; }
    if (!st.ranges.length) { body.append(h('p', { class: 'fine' }, '載入影片中…')); return; }
    const r = sel();
    const select = h('select', { id: 'bm-xp-range', 'aria-label': '範圍', onchange: (e) => { st.range = e.target.value; setupView(); } },
      ...st.ranges.map(x => h('option', { value: x.id, selected: x.id === r.id ? true : null }, `${x.label}（${clock(x.t0)}–${clock(x.t1)}，${fmtSec(x.t1 - x.t0)}）`)));
    const lay = h('div', { class: 'seg', role: 'group', 'aria-label': '版面', id: 'bm-xp-layout' },
      ...Object.values(LAYOUTS).map(L => h('button', { type: 'button', class: `btn small${st.layout === L.id ? ' on' : ''}`, 'data-layout': L.id, 'aria-pressed': st.layout === L.id ? 'true' : 'false', onclick: () => { st.layout = L.id; setupView(); } }, L.name)));
    const len = r.t1 - r.t0;
    body.append(
      h('label', { class: 'bm-xp-field' }, h('span', {}, '範圍'), select),
      h('div', { class: 'bm-xp-field' }, h('span', {}, '版面'), lay),
      h('p', { class: 'fine' }, LAYOUTS[st.layout].desc),
      st.layout === 'portrait' ? h('div', { class: 'bm-xp-field' }, h('span', {}, '面板'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'bm-xp-rally', checked: st.rallyPanel ? true : null, onchange: (e) => { st.rallyPanel = e.target.checked; } }), ' 回合面板（跑位軌跡、計時、量到的事實）'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'bm-xp-links', checked: st.links ? true : null, onchange: (e) => { st.links = e.target.checked; } }), ' 擊球位置連線（示意，圖例一起錄進去）')) : null,
      h('p', { class: 'notice info', id: 'bm-xp-eta' }, h('b', {}, `錄製約需 ${fmtSec(len)}`), '錄製是即時的：影片會從起點播到終點，邊播邊錄。錄製期間請留在這個畫面，不要切到其他分頁或關掉螢幕，否則畫面可能會停住。'),
      h('p', { class: 'fine', id: 'bm-xp-format' }, sup.ext === 'mp4' ? '格式：MP4（H.264），手機相簿與通訊軟體大多可以直接播放。' : '格式：WebM。這個瀏覽器不能直接錄 MP4；有些手機相簿不能播 WebM，可以用電腦轉檔，或改用支援 MP4 錄製的瀏覽器。', ' 會盡量把影片原本的聲音一起錄進去。'),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', id: 'bm-xp-start', onclick: start }, '開始錄製')));
  }
  function runView() {
    body.textContent = '';
    body.append(h('div', { class: 'bm-xp-stage' }, preview),
      h('div', { class: 'progress', id: 'bm-xp-progress' }, h('i', {})),
      h('p', { class: 'status mono', id: 'bm-xp-status', role: 'status', 'aria-live': 'polite' }, '準備中…'),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'bm-xp-cancel', onclick: () => st.abort?.abort() }, '取消錄製')));
  }
  function doneView() {
    body.textContent = '';
    const R = st.result;
    const file = R ? new File([R.blob], st.filename, { type: R.blob.type }) : null;
    if (st.error) body.append(h('p', { class: 'notice bad', id: 'bm-xp-error' }, st.error));
    else if (st.phase === 'cancelled') body.append(h('p', { class: 'notice', id: 'bm-xp-cancelled' }, '已取消，沒有存檔。'));
    else if (R) {
      body.append(h('p', { class: 'notice info', id: 'bm-xp-done' }, h('b', {}, '已錄好'), `${st.filename}（${fmtSec(R.duration)}，${num(R.blob.size / 1048576, 1)} MB${R.audio ? '，含聲音' : '，沒有聲音'}）。${st.saved === 'saved' ? '已交給平台存檔。' : '已下載。'}`));
      if (file && canShareFile(file)) body.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'bm-xp-share', onclick: () => shareFile(file, o.match.meta.title || '羽球比賽') }, '分享')));
    }
    body.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'bm-xp-again', onclick: () => { st.phase = 'setup'; st.error = null; st.result = null; setupView(); } }, '再錄一段'), h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, '完成')));
  }

  async function start() {
    const r = sel(); if (!r || !sup.ok) return;
    // AudioContext 要在使用者點按的當下建立（之後才有權限播放聲音）
    let ac = null; try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { ac = null; }
    st.phase = 'recording'; st.error = null; st.result = null; st.progress = 0;
    st.abort = new AbortController();
    runView();
    const L = layoutFor(st.layout, video.videoWidth, video.videoHeight);
    preview.width = L.W; preview.height = L.H;
    preview.style.aspectRatio = `${L.W} / ${L.H}`;
    const ctx = { match: o.match, cam: o.cam, nearTeam: o.nearTeam, layout: L, kind: st.layout, rallyPanel: st.layout === 'portrait' && st.rallyPanel, links: st.rallyPanel && st.links };
    const bar = body.querySelector('#bm-xp-progress i'), status = body.querySelector('#bm-xp-status');
    const len = r.t1 - r.t0;
    try {
      const out = await recordRange({
        video, canvas: preview, t0: r.t0, t1: r.t1, mime: sup.mime, audioContext: ac, signal: st.abort.signal,
        draw: (t) => drawComposite(g, video, t, ctx),
        onProgress: (f, t) => { st.progress = f; bar.style.width = `${(f * 100).toFixed(1)}%`; status.textContent = `錄製中 ${clock(t - r.t0)} / ${clock(len)}`; },
      });
      st.filename = `${fileBase(o.match)}_${r.kind === 'rally' ? r.id.replace(':', '_') : r.id}_${st.layout}.${sup.ext}`;
      st.result = { ...out, duration: len };
      st.saved = await saveBlob(o.getDownloads, st.filename, out.blob, dlg);
      st.phase = 'done';
    } catch (e) {
      if (e?.name === 'AbortError') st.phase = 'cancelled';
      else { console.error(e); st.phase = 'done'; st.error = `錄製失敗：${e?.message || e}。可以再試一次，或改選較短的範圍。`; }
    } finally {
      st.abort = null;
      try { await ac?.close(); } catch { /* 忽略 */ }
      // 用過 createMediaElementSource 的影片不能再接一次：換一個新的影片元素
      if (st.phase !== 'recording') resetVideo();
    }
    doneView();
  }
  function resetVideo() {
    const nv = makeVideo();
    video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ }
    video.replaceWith(nv);
    video = nv;
  }
  Object.defineProperty(st, 'video', { get: () => video });

  function close() {
    st.abort?.abort();
    video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ }
    if (dlg.open && typeof dlg.close === 'function') dlg.close();
    dlg.remove();
    o.onClose?.();
  }

  video.addEventListener('loadedmetadata', () => {
    st.ranges = exportRanges(o.match, { duration: video.duration, segment: o.segment });
    const pref = o.rallyIndex != null ? st.ranges.find(x => x.rallyIndex === o.rallyIndex) : null;
    st.range = (pref || st.ranges.find(x => x.kind === 'segment') || st.ranges[0])?.id ?? null;
    if (st.phase === 'setup') setupView();
  }, { once: true });
  video.addEventListener('error', () => { if (st.phase === 'setup') { body.textContent = ''; body.append(h('p', { class: 'notice bad' }, '這支影片無法在這個瀏覽器播放，所以不能匯出。')); } }, { once: true });
  setupView();
  return { el: dlg, close, state: st };
}
