// 排球影片的觀測層：一次走過片段的每一格，輸出 raw（逐格的球員框與球候選點），交給核心（js/sports/volleyball/）。
//   raw = { fps, width, height, frames: [{ t, persons: [...] | null, balls: [...] }], meta }
// - 球候選點：每一個「不重複」的格都做（三格差分在寬約 640 的灰階上；學習式偵測載得到就一起做，兩者聯集）。
// - 球員：約每秒 personFps 格（預設 10），其他格 persons = null，中間由追蹤器內插。
// - 座標一律是影片原始解析度的像素、左上角為原點。
// - 不保留畫面：只留下候選點、框與幾張計算用的灰階緩衝，記憶體和片段長度無關（除了每格幾十個數字）。
import { estimateFps, forEachFrame } from './frames.js';
import { createPersonDetector } from './volleyball-detect.js';
import { createBallNet, NET_W, NET_H, NET_SEQ } from './volleyball-ballnet.js';
import { chooseTiling, makeTiles } from '../sports/volleyball/tiling.js';
import { greyFromRGBA, createBallCandidateExtractor, radiusRangeFrom, isDuplicate, createStaticCameraMeter, createCutDetector, mergeCandidates, suppressStationary } from '../sports/volleyball/ballcand.js';

export const MAX_SEGMENT_SEC = 60;
export const BALL_WIDTH = 640;     // 找球用的影像寬度（評估時的設定：約 6–7 ms／格）
export const MAX_BALLS = 10;

const abortErr = () => new DOMException('已取消', 'AbortError');
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * video：已載入的 <video>（見 frames.js 的 loadVideo）。
 * opts：
 *   t0, t1        片段（秒），長度上限 60 秒
 *   roi           [x,y,w,h] 球員偵測範圍（原始像素），預設整個畫面；之後由校正的球場投影外擴而來
 *   ballRadiusPx  球的半徑（原始像素）：數字（預期值）或 [最小, 最大]；沒給就依畫面大小用預設範圍
 *   personFps     每秒做幾格球員偵測（預設 10）
 *   model         'lite2'（預設）或 'lite0'（快約一倍、召回率低一些）
 *   delegate      'GPU'（預設，失敗自動改 CPU）或 'CPU'
 *   ballNet       false 時不載入學習式球偵測（只用三格差分）；ballNetUrl 可換模型位置
 *   fps           影片幀率；沒給就量
 *   onProgress({ stage, fraction, etaSec, message })；signal：AbortSignal
 */
export async function observeVideo(video, opts = {}) {
  const { roi: roiIn, ballRadiusPx, personFps = 10, model = 'lite2', delegate = 'GPU', onProgress, signal } = opts;
  const W = video.videoWidth, H = video.videoHeight;
  if (!W || !H) throw new Error('讀不到影片的畫面大小。');
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  const t0 = Math.max(0, opts.t0 ?? 0), t1 = Math.min(dur || Infinity, opts.t1 ?? dur);
  if (!(t1 > t0)) throw new Error('分析片段的起點必須早於終點。');
  if (t1 - t0 > MAX_SEGMENT_SEC + 1e-3) {
    throw Object.assign(new Error(`分析片段最長 ${MAX_SEGMENT_SEC} 秒，目前選了 ${(t1 - t0).toFixed(1)} 秒。請先把起點和終點之間縮短到 ${MAX_SEGMENT_SEC} 秒以內。`), { code: 'SEGMENT_TOO_LONG' });
  }
  if (signal?.aborted) throw abortErr();
  const roi = roiIn ? roiIn.map(Math.round) : [0, 0, W, H];
  const tAll = performance.now();
  const status = (message) => onProgress?.({ stage: 'load', fraction: 0, etaSec: null, message });

  status('量測影片幀率…');
  const fps = opts.fps ?? (await estimateFps(video)) ?? 30;
  if (signal?.aborted) throw abortErr();

  const tLoad = performance.now();
  const detector = await createPersonDetector({ model, delegate, onStatus: status });
  let net = null, netError = null;
  if (opts.ballNet !== false) {
    net = await createBallNet({ onStatus: status, modelUrl: opts.ballNetUrl });
    if (!net) netError = '模型或執行環境載入失敗';
  }
  const loadMs = performance.now() - tLoad;

  // 找球用的縮小影像
  const bw = Math.min(BALL_WIDTH, W), bh = Math.max(2, Math.round(H * bw / W));
  const sc = bw / W;
  const bcv = document.createElement('canvas'); bcv.width = bw; bcv.height = bh;
  const bctx = bcv.getContext('2d', { willReadFrequently: true });
  const ncv = net ? document.createElement('canvas') : null;
  const nctx = ncv ? (ncv.width = NET_W, ncv.height = NET_H, ncv.getContext('2d', { willReadFrequently: true })) : null;
  const rr = radiusRangeFrom(ballRadiusPx, sc, bw);
  const ex = createBallCandidateExtractor(bw, bh, rr);
  const meter = createStaticCameraMeter();
  const cutDet = createCutDetector();
  const tiling = chooseTiling(roi, { inputSize: detector.info.inputSize });
  const grey = new Float32Array(bw * bh);
  let prevGrey = null;

  const frames = [];            // 輸出的格（不含重複格）
  const diffC = [], netC = [];  // 各格的兩種候選點（原始像素），最後再合併
  // 學習式偵測一次吃 9 格：留最近 9 格的灰階（用固定的 10 個緩衝輪流，不每格配置）
  const pool = net ? Array.from({ length: NET_SEQ + 1 }, () => new Float32Array(NET_W * NET_H)) : [];
  let poolI = 0; const recent = []; let pending = 0;
  const tm = { draw: 0, ballClassical: 0, persons: 0, ballNet: 0 };
  let decoded = 0, dups = 0, personFrames = 0, lastBucket = -1;
  const kx = W / bw, nkx = W / NET_W, nky = H / NET_H;
  const toFullDiff = (c) => ({ u: (c.u + 0.5) * kx - 0.5, v: (c.v + 0.5) * kx - 0.5, r: c.r * kx, score: c.score });
  const toFullNet = (c) => ({ u: (c.u + 0.5) * nkx - 0.5, v: (c.v + 0.5) * nky - 0.5, r: c.r * Math.sqrt(nkx * nky), score: c.score });

  async function runNet(list, assignFrom) {
    const ta = performance.now();
    const res = await net.run(list.map(x => x.g));
    for (let k = assignFrom; k < list.length; k++) netC[list[k].idx] = res[k].map(toFullNet);
    tm.ballNet += performance.now() - ta;
  }

  const tFrames = performance.now();
  let lastFrac = 0;
  const progress = (frac) => {
    lastFrac = Math.max(lastFrac, Math.min(1, frac));
    const el = (performance.now() - tFrames) / 1000;
    onProgress?.({ stage: 'frames', fraction: lastFrac, etaSec: lastFrac > 0.02 ? el / lastFrac * (1 - lastFrac) : null, message: '分析影片中…' });
  };
  let frameStats;
  try {
    frameStats = await forEachFrame(video, { fps, start: t0, end: t1, signal, onProgress: (f) => progress(f) }, async (fr) => {
      // 第一件事就同步把畫面畫下來（順序播放模式靠這點保證畫面和時間是同一格）
      let ta = performance.now();
      bctx.drawImage(video, 0, 0, bw, bh);
      greyFromRGBA(bctx.getImageData(0, 0, bw, bh).data, bw, bh, grey);
      if (nctx) nctx.drawImage(video, 0, 0, NET_W, NET_H);
      decoded++;
      tm.draw += performance.now() - ta;
      if (signal?.aborted) throw abortErr();
      ta = performance.now();
      if (isDuplicate(prevGrey, grey)) { dups++; tm.ballClassical += performance.now() - ta; return; }
      prevGrey = prevGrey ? (prevGrey.set(grey), prevGrey) : Float32Array.from(grey);
      const idx = frames.length;
      frames.push({ t: fr.t, persons: null, balls: [] });
      const r = ex.push(grey);  // 結果是上一格的（三格差分要用到下一格）
      if (r && idx > 0) diffC[idx - 1] = r.cands.map(toFullDiff);
      meter.push(grey, bw, bh, fr.t);
      cutDet.push(grey, bw, bh, fr.t);
      tm.ballClassical += performance.now() - ta;
      // 球員：依格號分組，每 fps/personFps 格做一次（25 fps、每秒 10 格 → 每 2、3 格交替）。片段第一格一定做。
      // 該做的格剛好是重複格時，順延到下一個不重複的格
      const bucket = Math.floor((decoded - 1) * personFps / fps + 1e-6);
      if (bucket !== lastBucket) {
        ta = performance.now();
        frames[idx].persons = detector.detect(video, { roi, tiling });
        personFrames++;
        lastBucket = bucket;
        tm.persons += performance.now() - ta;
      }
      if (net) {
        ta = performance.now();
        const g = pool[poolI]; poolI = (poolI + 1) % pool.length;
        const px = nctx.getImageData(0, 0, NET_W, NET_H).data;
        for (let p = 0, j = 0; p < g.length; p++, j += 4) g[p] = (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
        recent.push({ idx, g }); if (recent.length > NET_SEQ) recent.shift();
        pending++;
        tm.ballNet += performance.now() - ta;
        if (pending === NET_SEQ) { pending = 0; await runNet(recent.slice(), 0); }
      }
    });
    if (signal?.aborted) throw abortErr();
    // 最後不滿 9 格：用最後 9 格跑一次，只取還沒有結果的那幾格；整段不到 9 格就重複最後一格補滿
    if (net && pending > 0) {
      const list = recent.slice();
      while (list.length < NET_SEQ) list.push(list[list.length - 1]);
      await runNet(list, Math.max(0, recent.length - pending));
    }
  } finally {
    detector.close();
    net?.close();
  }

  // 不動的候選點（計分板上閃的數字、燈、反光）不是飛行中的球：合併前先從兩種來源各自去掉，讓出前 10 名的位置
  const rPriorFull = rr.rPrior / sc;
  const sNet = suppressStationary(frames.map((_, i) => netC[i] || []), { rPrior: rPriorFull });
  const sDiff = suppressStationary(frames.map((_, i) => diffC[i] || []), { rPrior: rPriorFull });
  let nNet = 0, nDiff = 0;
  for (let i = 0; i < frames.length; i++) {
    const balls = mergeCandidates(sNet.frames[i], sDiff.frames[i], { K: MAX_BALLS });
    frames[i].balls = balls.map(b => ({ u: r1(b.u), v: r1(b.v), r: Math.round(b.r * 100) / 100, score: Math.round(b.score * 1000) / 1000, src: b.src }));
    for (const b of balls) b.src === 'net' ? nNet++ : nDiff++;
  }
  const totalMs = performance.now() - tAll;
  const work = tm.ballClassical + tm.persons + tm.ballNet;
  const statics = meter.result();
  const cuts = cutDet.result();
  const warnings = [];
  if (statics.ok === false) warnings.push('畫面看起來不是固定機位（鏡頭在移動、變焦或有剪接）。球員位置與球的軌跡都會不可靠，建議改用腳架固定拍攝的影片。');
  if (cuts.count) warnings.push(`影片裡有 ${cuts.count} 處剪接（第 ${cuts.cuts.slice(0, 5).map(c => c.t.toFixed(1)).join('、')}${cuts.count > 5 ? '…' : ''} 秒）。剪接前後的畫面不能接在一起分析，請只選同一個鏡頭的片段。`);
  if (!net && opts.ballNet !== false) warnings.push('學習式球偵測沒有載入，只用傳統方法找球，找到的球會少一些。');
  return {
    // 重複格很多（例如 15 fps 的內容放在 30 fps 的容器）時，實際的取樣率是內容的幀率；原始幀率記在 meta.videoFps
    fps: dups > decoded * 0.3 ? fps * frames.length / decoded : fps,
    width: W, height: H, frames,
    meta: {
      segment: { t0, t1 },
      videoFps: fps,
      detector: { ...detector.info, tiling: tiling.mode, tiles: makeTiles(W, H, roi, tiling) },
      roi, personFps,
      ballWidth: bw,
      ballRadiusPx: { min: r1(rr.rMin / sc), max: r1(rr.rMax / sc), prior: r1(rr.rPrior / sc) },
      counts: { framesDecoded: decoded, duplicatesSkipped: dups, frames: frames.length, personFrames, ballsFromNet: nNet, ballsFromDiff: nDiff,
        stationarySuppressed: { net: sNet.removed, diff: sDiff.removed, byRule: { run: sNet.byRule.run + sDiff.byRule.run, recur: sNet.byRule.recur + sDiff.byRule.recur }, rescued: sNet.rescued + sDiff.rescued } },
      ballNet: net ? { loaded: true, ...net.info } : { loaded: false, reason: opts.ballNet === false ? '已關閉' : netError },
      staticCamera: statics,
      cuts,
      frameStats,
      warnings,
      timing: {
        totalMs: Math.round(totalMs), loadMs: Math.round(loadMs),
        decodeMs: Math.round(performance.now() - tFrames - work), // 取格（seek／播放、畫到畫布、讀像素）
        personsMs: Math.round(tm.persons), ballClassicalMs: Math.round(tm.ballClassical), ballNetMs: Math.round(tm.ballNet),
        msPerFrame: r1(totalMs / Math.max(1, decoded)),
        personsMsPerPersonFrame: r1(tm.persons / Math.max(1, personFrames)),
        ballClassicalMsPerFrame: r1(tm.ballClassical / Math.max(1, decoded)),
        ballNetMsPerFrame: r1(tm.ballNet / Math.max(1, frames.length)),
      },
    },
  };
}
