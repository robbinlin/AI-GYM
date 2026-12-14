// 排球分析的總入口：analyzeVolleyball(raw, calib, opts) → result。純函式；修正任何東西只是改 opts 再呼叫一次。
import { calibrate, withGroundSigma } from './calib.js';
import { trackPlayers, playersAt, evidencePlayersAt } from './tracker.js';
import { solveBall } from './ball.js';
import { buildEvents } from './events.js';
import { playerStats, ballStats, rallyStats } from './stats.js';
import { NET_HEIGHT } from './court.js';

/**
 * raw：{ fps, width, height, netHeight?, frames: [{ t, persons: [{x,y,w,h,score,hist?}] | null, balls: [{u,v,r,score}] }] }
 * calib：calibrate() 的結果，或 { points: [{id,u,v}] }（在這裡校正）。
 * opts（使用者修正，全部可省略）：
 *   追蹤：hideTracks, mergeTracks, teamOf, names, restore
 *   球：ballPoints, contactsAdd, contactsRemove
 *   事件：labels, rallyEnds
 * params：各步驟的參數覆寫 { tracker, ball, events }（測試用）。
 */
export function analyzeVolleyball(raw, calib, opts = {}, params = {}) {
  try {
    return analyzeInner(raw, calib, opts || {}, params || {});
  } catch (err) {
    // 核心不應該丟例外給介面：任何意外都回傳 ok:false 與原因
    return { ok: false, reason: 'internal_error', message: String(err && err.message || err) };
  }
}

/**
 * 清理輸入：格子依時間排序、去掉時間不是有限值的格；人框座標或尺寸不是有限值、寬高 ≤ 0 的丟掉；
 * 球候選點座標不是有限值的丟掉。回傳 { frames, dropped }。
 */
export function sanitizeFrames(frames) {
  const dropped = { frames: 0, persons: 0, balls: 0 };
  const fin = Number.isFinite;
  const out = [];
  for (const fr of frames || []) {
    if (!fr || !fin(fr.t)) { dropped.frames++; continue; }
    let persons = null;
    if (Array.isArray(fr.persons)) {
      persons = fr.persons.filter(b => b && fin(b.x) && fin(b.y) && fin(b.w) && fin(b.h) && b.w > 0 && b.h > 0);
      dropped.persons += fr.persons.length - persons.length;
    }
    const src = Array.isArray(fr.balls) ? fr.balls : [];
    const balls = src.filter(b => b && fin(b.u) && fin(b.v) && (b.r == null || fin(b.r)));
    dropped.balls += src.length - balls.length;
    out.push(fr.balls === src && balls.length === src.length && persons === fr.persons ? fr : { ...fr, persons, balls });
  }
  out.sort((a, b) => a.t - b.t);
  return { frames: out, dropped };
}

function analyzeInner(raw, calib, opts, params) {
  if (!raw || !Array.isArray(raw.frames)) return { ok: false, reason: 'no_frames', message: 'raw.frames 不是陣列' };
  const netHeight = raw.netHeight ?? calib?.netHeight ?? NET_HEIGHT.men;
  let cam = calib;
  if (calib && calib.points && !calib.P) cam = calibrate(calib.points, { width: raw.width, height: raw.height, netHeight });
  if (!cam || cam.ok === false || !cam.P) return { ok: false, reason: cam && cam.reason ? cam.reason : 'no_calibration', calib: cam || null };
  if (!(cam.C && cam.C[2] > 0)) return { ok: false, reason: 'camera_below_floor', calib: cam };
  withGroundSigma(cam);
  const { frames, dropped } = sanitizeFrames(raw.frames);
  if (frames.length < 2) return { ok: false, reason: 'no_frames', message: '有效的格數少於 2', calib: cam };
  raw = { ...raw, frames };
  const fps = raw.fps > 0 ? raw.fps : 30;

  const { tracks } = trackPlayers(raw.frames, cam, opts, params.tracker);
  // 球候選點的位置雜訊：在縮小的影像（寬 ballWidth）上偵測時，原尺寸的雜訊約 1.25 × 縮放倍數 px（至少 1.5 px）
  const ballScale = raw.meta && raw.meta.ballWidth > 0 && raw.width > 0 ? raw.width / raw.meta.ballWidth : 1;
  const ctx = { fps, netHeight, playersAt: (t) => playersAt(tracks, t), evidencePlayersAt: (t) => evidencePlayersAt(tracks, t), cam, pxSigma: Math.max(1.5, 1.25 * ballScale), clipStart: frames[0].t, clipEnd: frames[frames.length - 1].t, width: raw.width || cam.width, height: raw.height || cam.height };
  const ball = solveBall(raw.frames, cam, ctx, opts, params.ball);
  const { rallies, events } = buildEvents(ball, opts, ctx, params.events);
  const stats = {
    players: playerStats(tracks, events),
    ball: ballStats(ball, events, netHeight),
    rallies: rallyStats(rallies, events, tracks),
  };
  const quality = {
    frames: raw.frames.length, fps, calibRmsPx: cam.rmsPx, calibQuality: cam.quality, focalFallback: cam.focalFallback,
    tracks: tracks.length, visibleTracks: tracks.filter(t => t.visible).length,
    segments: ball.segments.length, segmentsByConfidence: countBy(ball.segments, 'confidence'),
    events: events.length, eventsByConfidence: countBy(events, 'confidence'),
    dropped, personFrames: frames.filter(f => Array.isArray(f.persons)).length,
    ballCandidates: frames.reduce((a, f) => a + f.balls.length, 0),
    staticCandidates: ball.staticCandidates ?? 0,
  };
  return { ok: true, calib: cam, netHeight, tracks, ball, rallies, events, stats, quality, opts };
}

function countBy(list, key) { const o = {}; for (const x of list) o[x[key]] = (o[x[key]] || 0) + 1; return o; }
