// 從 <video> 逐格取出影像。用 seek 取格，結果可重現；時間戳取自瀏覽器回報的實際呈現時間。

const hasRVFC = typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

export function loadVideo(src) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
    const fail = () => reject(new Error('這支影片無法在此瀏覽器解碼。請改用 MP4（H.264）格式，或用手機內建相機重新錄製。'));
    v.addEventListener('error', fail, { once: true });
    v.addEventListener('loadeddata', () => resolve(v), { once: true });
    v.src = src;
    v.load();
  });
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
    const timer = setTimeout(() => finish({ t: video.currentTime, sure: false }), timeout);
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
  const times = [];
  const startAt = Math.min(Math.max(0, video.duration * 0.1), Math.max(0, video.duration - sampleSec - 0.1));
  await seekTo(video, startAt);
  let stop = false;
  const onFrame = (_n, meta) => { times.push(meta.mediaTime); if (!stop) video.requestVideoFrameCallback(onFrame); };
  video.requestVideoFrameCallback(onFrame);
  const rate = video.playbackRate;
  try {
    video.playbackRate = 0.5; // 放慢一點，減少掉格
    await video.play();
    await new Promise(r => setTimeout(r, sampleSec * 2 * 1000));
  } catch { /* 自動播放被擋就放棄估計 */ }
  stop = true;
  video.pause();
  video.playbackRate = rate;
  const deltas = [];
  for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 1e-4) deltas.push(d); }
  if (deltas.length < 5) return null;
  deltas.sort((a, b) => a - b);
  // 取偏小的分位數：掉格會讓間隔變成 2 倍、3 倍，最小的那群才是真正的格距
  const d = deltas[Math.floor(deltas.length * 0.25)];
  const fps = 1 / d;
  const common = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 100, 120, 240];
  let best = fps;
  for (const c of common) if (Math.abs(c - fps) / c < 0.04) { best = c; break; }
  return best;
}

/**
 * 逐格走訪影片。callback(frame) 會收到 { index, t, video }，可直接把 video 畫到 canvas。
 * opts: { fps, start, end, signal, onProgress }
 */
export async function forEachFrame(video, opts, callback) {
  const fps = opts.fps ?? 30;
  const start = Math.max(0, opts.start ?? 0);
  const end = Math.min(video.duration || 0, opts.end ?? video.duration);
  const total = Math.max(1, Math.floor((end - start) * fps));
  const stats = { frames: 0, duplicates: 0, dropped: 0, unsure: 0 };
  let lastT = -1, index = 0, sureSeen = 0;
  for (let k = 0; k < total; k++) {
    if (opts.signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const want = start + (k + 0.35) / fps;
    const got = await seekFrame(video, want, { frameDur: 1 / fps });
    let t = Number.isFinite(got.t) ? got.t : want;
    if (got.sure) sureSeen++;
    else if (sureSeen >= 3) { stats.dropped++; opts.onProgress?.((k + 1) / total); continue; } // 畫面沒更新：寧可少一格，也不要舊畫面配新時間
    else { stats.unsure++; t = want; } // 這個瀏覽器不回報呈現時間，只能相信 seek
    if (t <= lastT + 1e-5) { stats.duplicates++; continue; } // 同一格，跳過
    lastT = t;
    await callback({ index, t, k, total, video });
    index++;
    opts.onProgress?.((k + 1) / total);
  }
  stats.frames = index;
  return stats;
}
