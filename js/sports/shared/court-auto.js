// 場地型運動的自動分析（docs/SPORTS_SCIENCE_SPEC.md C、D.0）：校正、球員追蹤、回合切分——和球場尺寸無關的部分。
// 平台共用的純計算模組：不碰 DOM，Node 可測。
//
// 來源：羽球的 js/sports/badminton/auto/（court.js、track.js、hits.js、rally.js、index.js 的 mainViewSegments／聲音整理）。
// 這一輪是「複製並參數化」，羽球繼續用自己的檔案（羽球的行為一點都不變）；以羽球的球場參數呼叫時，輸出和羽球的版本逐項相同
// （tests/unit/shared-court-auto.test.mjs 用羽球的模擬器 sim.js 檢查）。紀錄在 docs/PLATFORM.md「D.0 實作紀錄」。
// 沒有複製的（羽球專用）：球種建議與比賽紀錄（shots.js）、換邊偵測（sides.js，用了羽球的局數規則）、排球場判斷、合併進羽球紀錄。
//
//   createCourtAuto(spec) → 把下面的函式都綁好這個球場：{ spec, calibrate, assess, projectLines, roi, track, rallies, analyze, … }
//   球場規格 spec：見 court-auto/court.js 的檔頭（halfW、halfLen、netHeight、landmarks、lines…）
//   analyzeCourt({ frames, cam, spec, meta: { doubles, nearTeam, sideChanges }, fps, audio }, params)
//     → { tracks, rallies, segments（主機位時段）, audio:{ used, onsets, offset, offsetPairs, offsetApplied }, warnings, timing }
//     frames：每格 { t, view, persons: [{ box, score, foot, lm, hist }] }（js/app/shared/court-observe.js 產生）
//     params：{ track, hits, rally }（各階段的可調參數；預設是羽球的，其他運動要依自己的動作調）
import { normalizeFrames, trackPlayers, TRACK_DEFAULTS } from './court-auto/track.js';
import { poseCandidates, estimateAudioOffset } from './court-auto/hits.js';
import { detectRallies } from './court-auto/rally.js';
import { calibrateCourt, assessCalibration, projectCourtLines, detectionRoi, courtSpec } from './court-auto/court.js';
import { audioOnsets } from './onsets.js';

export * from './court-auto/court.js';
export * from './court-auto/track.js';
export * from './court-auto/hits.js';
export * from './court-auto/rally.js';

const SOFT_DB = 8;
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/** 整理聲音輸入：回傳 onsets 陣列或 null（和羽球 index.js 的 onsetsOf 相同）。 */
export function onsetsOf(audio) {
  if (!audio) return null;
  if (Array.isArray(audio.onsets)) return audio.onsets.filter(o => Number.isFinite(o.t)).map(o => ({ t: o.t, strength: Number.isFinite(o.strength) ? o.strength : 15 })).sort((a, b) => a.t - b.t);
  if (audio.samples && audio.sampleRate) return audioOnsets(audio.samples, audio.sampleRate, { t0: audio.t0 || 0, thresholdDb: SOFT_DB });
  return null;
}

/** 主鏡頭的時段（和羽球 index.js 的 mainViewSegments 相同）：view ≥ viewThr 的格子連成的段落 [[t0, t1]…]。 */
export function mainViewSegments(frames, fps = 12.5, viewThr = TRACK_DEFAULTS.viewThr) {
  const half = 0.5 / (fps > 0 ? fps : 12.5);
  const out = [];
  let cur = null;
  for (const f of frames) {
    if (!Number.isFinite(f?.t)) continue;
    const good = (f.view ?? 1) >= viewThr;
    if (good) { if (!cur) cur = [f.t, f.t]; else cur[1] = f.t; }
    else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.map(([a, b]) => [+(a - half).toFixed(3), +(b + half).toFixed(3)]);
}

/** 見檔頭。換邊只用 meta.sideChanges（[{ t, nearTeam }]）；不自動偵測。 */
export function analyzeCourt({ frames, cam, spec, meta = {}, fps = 12.5, audio = null } = {}, params = {}) {
  const t0 = nowMs();
  const S = courtSpec(spec);
  const court = { halfW: S.halfW, halfLen: S.halfLen };
  const warnings = [];
  const F = normalizeFrames(frames);
  let camera = cam;
  if (cam && cam.points && !cam.P) camera = calibrateCourt(cam.points, S, { width: cam.width, height: cam.height });
  if (!camera || !camera.P) throw new Error('需要校正好的相機（calibrateCourt 的結果）');
  const nearTeam = meta.nearTeam === 'Opp' ? 'Opp' : 'Us';
  const sideChanges = (meta.sideChanges || []).filter(c => Number.isFinite(c?.t));
  const tracks = trackPlayers(F, camera, { court, doubles: meta.doubles !== false, nearTeam, sideChanges }, params.track);
  const onsets = onsetsOf(audio);
  let audioUse = null, audioReport = { used: false, onsets: 0, offset: 0, offsetPairs: 0, offsetApplied: false };
  if (onsets && onsets.length) {
    const peaks = tracks.segments.flatMap(seg => seg.slots.flatMap(s => poseCandidates(s, params.hits)));
    const est = estimateAudioOffset(onsets, peaks, params.hits);
    audioUse = { onsets, offset: est.n >= 5 ? est.offset : 0, correct: est.applied };
    audioReport = { used: true, onsets: onsets.length, offset: est.offset, offsetPairs: est.n, offsetApplied: est.applied };
    if (est.applied) warnings.push(`聲音和畫面差了 ${est.offset.toFixed(2)} 秒，已自動修正`);
    if (est.n < 5) warnings.push('聲音尖峰和揮拍對得上的太少，聲音和畫面的時間差無法估計');
  } else if (audio) warnings.push('沒有可用的聲音，只用姿勢判斷擊球');
  const rallies = detectRallies(tracks, audioUse, { court, nearTeam }, params);
  if (!tracks.segments.length) warnings.push('找不到和校正畫面相像的片段（主機位），請確認校正與影片');
  const segments = mainViewSegments(F, fps, params.track?.viewThr ?? TRACK_DEFAULTS.viewThr);
  const videoSec = F.length ? F.at(-1).t - F[0].t + 1 / fps : 0;
  const ms = nowMs() - t0;
  return {
    tracks, rallies, segments, camera, audio: audioReport, warnings,
    timing: { msTotal: Math.round(ms), videoSec: +videoSec.toFixed(2), msPerVideoSec: videoSec > 0 ? +(ms / videoSec).toFixed(1) : null, frames: F.length },
  };
}

/** 把一個球場的規格綁進所有函式。 */
export function createCourtAuto(spec) {
  const S = courtSpec(spec);
  const court = { halfW: S.halfW, halfLen: S.halfLen };
  return {
    spec: S, court,
    calibrate: (points, opts) => calibrateCourt(points, S, opts),
    assess: (points, opts) => assessCalibration(points, S, opts),
    projectLines: (cam, steps) => projectCourtLines(cam, S, steps),
    roi: (cam, o) => detectionRoi(cam, S, o),
    track: (frames, cam, opts = {}, params) => trackPlayers(normalizeFrames(frames), cam, { ...opts, court }, params),
    rallies: (tracks, audio, opts = {}, params) => detectRallies(tracks, audio, { ...opts, court }, params),
    analyze: (input, params) => analyzeCourt({ ...input, spec: S }, params),
  };
}
