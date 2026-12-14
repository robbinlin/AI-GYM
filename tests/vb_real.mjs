// 實拍回歸：tekma 片段（CC BY 3.0，見 tests/fixtures/volleyball/README.md）的偵測結果 → analyzeVolleyball → 和目視標註比對。
// 只在 Node 用（讀檔、解壓縮）；核心本身不依賴這些。
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { analyzeVolleyball } from '../js/sports/volleyball/session.js';

const DIR = fileURLToPath(new URL('./fixtures/volleyball/', import.meta.url));
export const REAL_DUMPS = ['tekma_lite2', 'tekma_lite2_v2'];
export function loadReal(name) {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(DIR + name + '.json.gz')).toString('utf8'));
  const pts = JSON.parse(fs.readFileSync(DIR + 'tekma_points.json', 'utf8'));
  const truth = JSON.parse(fs.readFileSync(DIR + 'tekma_truth.json', 'utf8'));
  return { raw: { ...raw, netHeight: pts.netHeight ?? 2.43 }, points: pts.points, truth };
}

// 同一場比賽的 4 個短片段（各從發球前 2–5 s 開始）。沒有 _v2 的是舊版觀測層的偵測結果，_v2 是最終版觀測層。網頁每次實跑的偵測結果都會和這些檔案差一點（影片解碼的時間點、裁切範圍），
// 而分析結果對這種小差異很敏感，見 tests/vb_robust.mjs。
// 這些片段在調整發球與段尾觸球規則時都用過，不是盲測。
export const DEV_CLIPS = ['tekma_r2', 'tekma_r3', 'tekma_r4', 'tekma_r5', 'tekma_r2_v2', 'tekma_r3_v2', 'tekma_r4_v2', 'tekma_r5_v2'];
/** 短片段：raw、標點、標註。 */
export function loadDev(name) {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(DIR + name + '.json.gz')).toString('utf8'));
  const pts = JSON.parse(fs.readFileSync(DIR + 'tekma_points.json', 'utf8'));
  const truth = JSON.parse(fs.readFileSync(DIR + 'tekma_dev_truth.json', 'utf8')).clips[name.replace(/_v2$/, '')];
  return { raw: { ...raw, netHeight: pts.netHeight ?? 2.43 }, points: pts.points, truth };
}
/** 短片段評分：發球（時間 ±0.35 s、隊伍）、接發球（±0.4 s）、回合數、得分方（標註有而且程式有判時）。時間都相對於片段開頭。 */
export function scoreDev(name, { opts = {}, params = {} } = {}) {
  const { raw, points, truth } = loadDev(name);
  const res = analyzeVolleyball(raw, { points }, opts, params);
  const serves = res.events.filter(e => e.type === 'serve');
  const s0 = truth.serve;
  const t0 = raw.frames[0].t;
  const serveHit = serves.find(e => Math.abs(e.t - t0 - s0.t) <= 0.35);
  const recv = truth.contacts.find(c => c.kind === 'reception');
  const recvHit = recv ? res.events.find(e => e.type !== 'serve' && e.type !== 'toss' && Math.abs(e.t - t0 - recv.t) <= 0.4) : null;
  const winner = res.rallies[0] ? res.rallies[0].winner : null;
  return { res, truth, rallies: res.rallies.length, serves: serves.length, serveFound: !!serveHit, serveTeamOk: !!serveHit && serveHit.team === s0.side,
    serveDt: serveHit ? serveHit.t - t0 - s0.t : null, hasReception: !!recv, receiveFound: !!recvHit, receiveTeamOk: !!recvHit && recvHit.team === recv.side,
    receiveTypeOk: !!recvHit && recvHit.type === 'reception', winner, winnerTruth: truth.end ? truth.end.winner : null,
    extra: truth.contactsComplete ? res.events.filter(e => e !== serveHit && e !== recvHit && e.type !== 'toss').length : null, events: res.events.map(e => `${(e.t - t0).toFixed(2)}${e.team ?? '?'}:${e.type}`) };
}

/**
 * 評分。真值的觸球和程式的事件一對一配對（時間差 ≤ TOL，最近的優先）；真值標為 unknown 的時段裡，程式的事件不算多、也不拿來配對。
 * sideOk／sideN：配到的裡面隊伍正確的；typeOk／typeN：配到的裡面事件類型也正確的（reception 和 receive 視為同一類）。
 */
export function scoreReal(name, { opts = {}, params = {}, mapFrames = null } = {}) {
  const L = loadReal(name);
  const { points, truth } = L;
  const raw = mapFrames ? { ...L.raw, frames: mapFrames(L.raw.frames) } : L.raw;   // mapFrames：穩定性測試用（對偵測結果做小擾動）
  const t0 = Date.now();
  const res = analyzeVolleyball(raw, { points }, opts, params);
  const ms = Date.now() - t0;
  const ev = res.events.filter(e => !['landing', 'out', 'floor'].includes(e.type));
  const tr0 = raw.frames[0].t;
  const unknown = (truth.unknown || []).map(u => [u.from + tr0, u.to + tr0]);
  const inUnknown = (t) => unknown.some(([a, b]) => t >= a && t <= b);
  const TOL = 0.4, used = new Set();
  const norm = (k) => (k === 'receive' ? 'reception' : k);
  let hit = 0, hitHM = 0, nHM = 0, sideOk = 0, sideN = 0, typeOk = 0, typeN = 0;
  const miss = [];
  for (const c of truth.contacts) {
    const hm = c.conf !== 'low';
    if (hm) nHM++;
    let best = -1, bd = TOL;
    ev.forEach((e, i) => { if (used.has(i) || inUnknown(e.t)) return; const d = Math.abs(e.t - (c.t + tr0)); if (d <= bd) { bd = d; best = i; } });
    if (best >= 0) {
      used.add(best); hit++; if (hm) hitHM++;
      if (c.side !== '?' && ev[best].team) { sideN++; if (ev[best].team === c.side) sideOk++; }
      if (c.kind && c.kind !== '?') { typeN++; if (norm(ev[best].type) === norm(c.kind)) typeOk++; }
    } else miss.push(c.t);
  }
  const extra = ev.filter((e, i) => !used.has(i) && !inUnknown(e.t));
  const vis = res.tracks.filter(t => t.visible);
  const dur = raw.frames.at(-1).t - raw.frames[0].t;
  const cover = vis.reduce((a, t) => a + (t.end - t.start), 0) / (12 * dur);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const offCourt = vis.filter(t => !(Math.abs(mean(t.x)) < 11 && Math.abs(mean(t.y)) < 6.5)).length;
  const bad = res.events.filter(e => e.p && (e.p[2] > 3.8 || e.p[2] < -0.3 || Math.abs(e.p[0]) > 13 || Math.abs(e.p[1]) > 9));
  return {
    ms, res, rallies: res.rallies.length, serves: res.events.filter(e => e.type === 'serve').length,
    recall: hit, nTruth: truth.contacts.length, recallHM: hitHM, nHM, extra: extra.length, sideOk, sideN, typeOk, typeN,
    serveOk: !!truth.facts.serveSide && res.events.some(e => e.type === 'serve' && e.team === truth.facts.serveSide && Math.abs(e.t - tr0 - truth.contacts[0].t) <= TOL),
    implausible: bad.length, visibleTracks: vis.length, offCourtTracks: offCourt, coverage: cover,
    segments: res.ball.segments.length, missedAt: miss, extraAt: extra.map(e => +(e.t - tr0).toFixed(2)),
  };
}
