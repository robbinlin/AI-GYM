// 從 <video> 逐格取出影像。用 seek 取格，結果可重現；時間戳取自瀏覽器回報的實際呈現時間。

const hasRVFC = typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
// 取格方式：預設順序播放（播不動時自動退回逐格 seek）。網址加 ?frames=seek 可以強制逐格 seek（比較、除錯用）
const FRAME_MODE = (() => { try { const m = new URLSearchParams(location.search).get('frames'); return m === 'seek' ? 'seek' : 'play'; } catch { return 'play'; } })();
const DEAD_SEEKS = 5; // 連續這麼多格 seek 完全沒回應（每格等 1.5 秒），就當成後面讀不到

const MSG_DECODE = '這支影片無法在此瀏覽器解碼。請改用 MP4（H.264）格式，或用手機內建相機重新錄製（iPhone 可在「設定 › 相機 › 格式」選「最相容」）。';

/**
 * 載入影片，等到可以取畫面為止。
 * - 解不開、沒有影像軌（有些瀏覽器對不支援的編碼只給聲音）→ 丟出說明。
 * - 有些手機瀏覽器（尤其 iOS Safari）不會主動載入影格資料，loadeddata 等不到：
 *   拿到影片資訊後先靜音播放一下再暫停，把解碼器叫起來；再等不到也繼續，之後 seek 時會再抓畫面。
 * - 影片元素不放進頁面（不需要顯示它，畫面都畫到 canvas 上）。
 * - 一直沒有回應就逾時，不會卡在「載入影片…」。
 */
export function loadVideo(src, { timeout = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.setAttribute('muted', '');
    let done = false, nudge = null;
    const finish = (err) => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(nudge);
      if (err) { v.removeAttribute('src'); try { v.load(); } catch { /* 忽略 */ } reject(new Error(err)); }
      else resolve(v);
    };
    const ok = () => {
      if (!v.videoWidth || !v.videoHeight) { finish(MSG_DECODE); return; }
      if (Number.isFinite(v.duration) && v.duration > 0) { finish(null); return; }
      // 瀏覽器自己錄的影片（MediaRecorder）常常沒有寫長度：先把長度找出來，後面逐格取畫面才知道要走到哪裡
      fixDuration(v).then((good) => finish(good ? null : '這支影片沒有長度資訊，沒辦法逐格分析。請用手機內建相機重新錄一次。'));
    };
    const timer = setTimeout(() => { if (v.readyState >= 1 && v.videoWidth) finish(null); else finish('影片載入太久沒有回應。請確認檔案完整，或換一支影片再試。'); }, timeout);
    v.addEventListener('error', () => finish(MSG_DECODE), { once: true });
    v.addEventListener('loadeddata', ok, { once: true });
    v.addEventListener('loadedmetadata', () => {
      if (!v.videoWidth) { nudge = setTimeout(() => { if (!v.videoWidth) finish(MSG_DECODE); else ok(); }, 1500); return; }
      if (v.readyState >= 2) return; // loadeddata 會接著來
      const pr = v.play?.();
      if (pr && pr.then) pr.then(() => { v.pause(); }, () => {});
      nudge = setTimeout(ok, 3000);
    }, { once: true });
    v.src = src;
    v.load();
  });
}

/** 長度是 Infinity 的影片：跳到很後面，瀏覽器掃到檔尾就會算出真正的長度；再跳回開頭。 */
function fixDuration(v, timeout = 10000) {
  const good = () => Number.isFinite(v.duration) && v.duration > 0;
  if (good()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const fin = (r) => { if (done) return; done = true; clearTimeout(to); for (const ev of ['durationchange', 'timeupdate', 'seeked']) v.removeEventListener(ev, on); resolve(r); };
    const on = () => { if (good()) fin(true); };
    const to = setTimeout(() => fin(good()), timeout);
    for (const ev of ['durationchange', 'timeupdate', 'seeked']) v.addEventListener(ev, on);
    try { v.currentTime = 1e101; } catch { fin(false); }
  }).then(async (r) => { if (r) await seekFrame(v, 0, { frameDur: 1 }); return r; });
}

/**
 * seek 到 t，等到那一格真的呈現出來。
 * 回傳 { t, sure }。sure = true：瀏覽器回報了實際呈現的影格時間，畫面和時間對得上。
 * sure = false：沒等到回報（seek 到和現在同一格，或瀏覽器一時沒更新畫面），這時畫面可能還是上一格，
 * 不能拿來量位置：把舊畫面配上新時間，速度會出現假的尖峰。
 */
export function seekFrame(video, t, { frameDur = 1 / 30, timeout = 1500, settle = 250 } = {}) {
  return new Promise((resolve) => {
    let done = false, handle = 0, soft = 0;
    const finish = (res) => {
      if (done) return;
      done = true; clearTimeout(timer); clearTimeout(soft);
      if (handle && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(handle);
      video.removeEventListener('seeked', onSeeked);
      resolve(res);
    };
    const timer = setTimeout(() => finish({ t: video.currentTime, sure: false, timedOut: true }), timeout); // 連 seeked 都沒等到：這個位置讀不到
    const onSeeked = () => {
      if (!hasRVFC) { requestAnimationFrame(() => requestAnimationFrame(() => finish({ t: video.currentTime, sure: false }))); return; }
      soft = setTimeout(() => finish({ t: video.currentTime, sure: false }), settle);
    };
    video.addEventListener('seeked', onSeeked);
    if (hasRVFC) {
      const onFrame = (_now, meta) => {
        handle = 0;
        // 上一次 seek 的畫面晚到時，時間會差很多：不是這次要的，繼續等
        if (Math.abs(meta.mediaTime - t) > frameDur * 1.6 + 0.004) { handle = video.requestVideoFrameCallback(onFrame); return; }
        finish({ t: meta.mediaTime, sure: true });
      };
      handle = video.requestVideoFrameCallback(onFrame);
    }
    video.currentTime = t;
  });
}

function seekTo(video, t) { return seekFrame(video, t, { frameDur: 1 }).then(r => r.t); }

/**
 * 估計影片原生幀率：靜音播放一小段，量相鄰影格的呈現時間差。
 * 量不到時回傳 null（呼叫端改用預設 30）。
 */
export async function estimateFps(video, { sampleSec = 0.8 } = {}) {
  if (!hasRVFC) return null;
  const rate0 = video.playbackRate;
  // 用 rate 倍速播 wallMs 毫秒，回傳量到的格距（秒）；量不到回傳 null
  const measure = async (rate, wallMs) => {
    const times = [];
    const media = (wallMs / 1000) * rate;
    const startAt = Math.min(Math.max(0, video.duration * 0.1), Math.max(0, video.duration - media - 0.1));
    await seekTo(video, startAt);
    let stop = false;
    const onFrame = (_n, meta) => { times.push(meta.mediaTime); if (!stop) video.requestVideoFrameCallback(onFrame); };
    video.requestVideoFrameCallback(onFrame);
    try {
      video.playbackRate = rate; // 放慢一點，減少掉格
      await video.play();
      await new Promise(r => setTimeout(r, wallMs));
    } catch { /* 自動播放被擋，或這個瀏覽器不能放這麼慢：放棄這一次 */ }
    stop = true;
    video.pause();
    const deltas = [];
    for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 1e-4) deltas.push(d); }
    if (deltas.length < 5) return null;
    deltas.sort((x, y) => x - y);
    // 取偏小的分位數：掉格會讓間隔變成 2 倍、3 倍，最小的那群才是真正的格距
    return deltas[Math.floor(deltas.length * 0.25)];
  };
  let d = await measure(0.5, sampleSec * 2 * 1000);
  // 高幀率影片（慢動作原檔）：每秒要呈現的格數超過螢幕更新率時，只看得到一部分的格，240 fps 會被量成 120。
  // 量到的「幀率 × 播放速度」接近螢幕更新率就放更慢再量一次，格距比較小（幀率比較高）就採用它。
  let prev = 0.5;
  for (const rate of [0.2, 0.1, 0.0625]) {
    if (!(d > 0) || prev / d <= 45) break; // 每秒呈現的格數還遠低於螢幕更新率：量到的就是真的
    const d2 = await measure(rate, 1400);
    prev = rate;
    if (d2 > 0 && d2 < d * 0.9) d = d2; else break;
  }
  try { video.playbackRate = rate0; } catch { /* 忽略 */ }
  if (!(d > 0)) return null;
  const fps = 1 / d;
  const common = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 100, 120, 240];
  // 取最接近的常見幀率（差 4% 以內才算）。不能取「第一個符合的」：30 會被當成 29.97
  let best = fps, bd = Infinity;
  for (const c of common) { const dd = Math.abs(c - fps) / c; if (dd < 0.04 && dd < bd) { bd = dd; best = c; } }
  return best;
}

/**
 * 順序播放取格：播放到下一格就暫停，處理完再繼續播。
 * 逐格 seek 時，瀏覽器每一格都要從上一個關鍵格重新解碼；關鍵格間隔長的影片（剪輯、轉檔過的）會很慢、還會掉格。
 * 順序播放時解碼器一路往下解，不受關鍵格間隔影響。
 * 回傳 { lastT, index, ended, stalled }。stalled：等不到下一格（自動播放被擋等），呼叫端改回逐格 seek。
 */
async function playFrames(video, o, callback) {
  const { fps, end, start, total, stats } = o;
  let { lastT, index } = o;
  const minGap = 0.6 / fps;
  const rate0 = video.playbackRate;
  // 放慢到每格至少隔約 50 毫秒，暫停才來得及落在下一格之前
  // 高幀率的慢動作原檔（120、240 fps）要放得更慢才不會漏格；瀏覽器不接受這麼慢的速度時退回 0.25
  const MIN_RATE = 0.0625;
  try { video.playbackRate = Math.min(1, Math.max(MIN_RATE, 20 / fps)); } catch { video.playbackRate = Math.min(1, Math.max(0.25, 20 / fps)); }
  const next = () => new Promise((resolve) => {
    let h = 0, to = 0, done = false;
    const fin = (v) => {
      if (done) return; done = true;
      clearTimeout(to); if (h) video.cancelVideoFrameCallback(h);
      video.removeEventListener('ended', onEnd);
      resolve(v);
    };
    const onEnd = () => fin({ ended: true });
    const onF = (_n, meta) => {
      h = 0;
      if (meta.mediaTime <= lastT + minGap) { h = video.requestVideoFrameCallback(onF); return; } // 同一格又送來一次，或比分析幀率還密的格
      video.pause();
      if (meta.mediaTime > end + 0.5 / fps) { fin({ ended: true }); return; }
      const k = Math.max(0, Math.round((meta.mediaTime - start) * fps - 0.35));
      // callback 一進去就同步把畫面畫下來，所以要在這個回呼裡呼叫：畫面和 mediaTime 才保證是同一格
      let p = null, err = null;
      try { p = callback({ index, t: meta.mediaTime, k, total, video }); } catch (e) { err = e; }
      fin({ t: meta.mediaTime, k, p, err });
    };
    video.addEventListener('ended', onEnd, { once: true });
    h = video.requestVideoFrameCallback(onF);
    to = setTimeout(() => fin({ stalled: true }), 2500);
    const pr = video.play();
    if (pr && pr.catch) pr.catch(() => fin({ stalled: true }));
  });
  let out = { ended: true };
  try {
    for (;;) {
      if (o.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      if (lastT >= end - 0.5 / fps) break;
      const r = await next();
      if (r.stalled) { out = { stalled: true }; break; }
      if (r.ended) break;
      if (r.err) throw r.err;
      if (r.p) await r.p;
      const missed = Math.round((r.t - lastT) * fps) - 1;
      if (index > 0 && missed > 0) {
        stats.dropped += missed; // 暫停慢了一步，中間的格沒拿到（或影片本身在這裡沒有畫面）
        // 漏格了就再放慢一點，給暫停多一點時間（慢的手機）。最慢到 MIN_RATE
        if (video.playbackRate > MIN_RATE) { try { video.playbackRate = Math.max(MIN_RATE, video.playbackRate * 0.6); stats.slowed = (stats.slowed || 0) + 1; } catch { /* 不能再慢了 */ } }
      }
      lastT = r.t; index++; stats.played++;
      o.onProgress?.(Math.min(1, (r.k + 1) / total), stats);
    }
  } finally {
    video.pause();
    video.playbackRate = rate0;
  }
  return { ...out, lastT, index };
}

/**
 * 逐格走訪影片。callback(frame) 會收到 { index, t, video }，可直接把 video 畫到 canvas。
 * callback 一進去就要同步把畫面畫下來（第一行就 drawImage），之後才能 await：順序播放模式靠這點保證畫面和時間對得上。
 * opts: { fps, start, end, signal, onProgress, mode }
 * mode：'play'（預設）第一格用 seek 定位，之後順序播放、每格暫停；播不動（自動播放被擋等）就退回逐格 seek。'seek'：一律逐格 seek。
 * 兩種方式在合成影片上量到的速度誤差相同；順序播放不受關鍵格間隔影響、拿得到最後一格、遇到時間不均勻的影片不會漏格。
 */
export async function forEachFrame(video, opts, callback) {
  const fps = opts.fps ?? 30;
  const start = Math.max(0, opts.start ?? 0);
  const end = Math.min(video.duration || 0, opts.end ?? video.duration);
  const total = Math.max(1, Math.floor((end - start) * fps));
  const mode = opts.mode ?? FRAME_MODE;
  // seekMs：花在「跳到下一格」的時間。關鍵格間隔很長的影片（剪輯、轉檔過的）會特別慢
  const stats = { frames: 0, duplicates: 0, dropped: 0, unsure: 0, seekMs: 0, seeks: 0, played: 0, mode: 'seek' };
  let lastT = -1, index = 0, sureSeen = 0, deadSeeks = 0, canPlay = hasRVFC && mode !== 'seek';
  for (let k = 0; k < total; k++) {
    if (opts.signal?.aborted) throw new DOMException('已取消', 'AbortError');
    if (canPlay && index > 0) {
      stats.mode = 'play';
      const r = await playFrames(video, { fps, end, start, total, stats, lastT, index, signal: opts.signal, onProgress: opts.onProgress }, callback);
      lastT = r.lastT; index = r.index;
      if (!r.stalled) break;
      canPlay = false; stats.mode = 'seek'; stats.playStalled = true; // 播不動：回到逐格 seek，從剛才的位置接下去
      k = Math.max(k, Math.round((lastT - start) * fps - 0.35) + 1);
      if (k >= total) break;
    }
    const want = start + (k + 0.35) / fps;
    const ts = performance.now();
    const got = await seekFrame(video, want, { frameDur: 1 / fps });
    stats.seekMs += performance.now() - ts; stats.seeks++;
    // 連續好幾格都完全沒回應：檔案後段讀不到（不完整或損壞）。停在這裡，分析已經讀到的部分，不要空轉到結束
    if (got.timedOut) {
      if (++deadSeeks >= DEAD_SEEKS) { stats.truncated = true; stats.readUntil = lastT; stats.dropped = Math.max(0, stats.dropped - (DEAD_SEEKS - 1)); break; }
    } else deadSeeks = 0;
    let t = Number.isFinite(got.t) ? got.t : want;
    if (got.sure) sureSeen++;
    else if (sureSeen >= 3) { stats.dropped++; opts.onProgress?.((k + 1) / total, stats); continue; } // 畫面沒更新：寧可少一格，也不要舊畫面配新時間
    else if (got.timedOut) { stats.dropped++; continue; } // 沒回應：這一格不要
    else { stats.unsure++; t = want; } // 這個瀏覽器不回報呈現時間，只能相信 seek
    if (t <= lastT + 1e-5) { stats.duplicates++; continue; } // 同一格，跳過
    lastT = t;
    await callback({ index, t, k, total, video });
    index++;
    opts.onProgress?.((k + 1) / total, stats);
  }
  stats.frames = index;
  return stats;
}
