// 排球分析的總入口：analyzeVolleyball(raw, calib, opts) → result。純函式；修正任何東西只是改 opts 再呼叫一次。
import { calibrate, withGroundSigma } from './calib.js';
import { trackPlayers, playersAt } from './tracker.js';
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
  const netHeight = raw.netHeight ?? calib?.netHeight ?? NET_HEIGHT.men;
  let cam = calib;
  if (calib && calib.points && !calib.P) cam = calibrate(calib.points, { width: raw.width, height: raw.height, netHeight });
  if (!cam || cam.ok === false || !cam.P) return { ok: false, reason: 'no_calibration', calib: cam || null };
  withGroundSigma(cam);
  const fps = raw.fps || 30;

  const { tracks } = trackPlayers(raw.frames, cam, opts, params.tracker);
  const ctx = { fps, netHeight, playersAt: (t) => playersAt(tracks, t) };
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
  };
  return { ok: true, calib: cam, netHeight, tracks, ball, rallies, events, stats, quality, opts };
}

function countBy(list, key) { const o = {}; for (const x of list) o[x[key]] = (o[x[key]] || 0) + 1; return o; }
