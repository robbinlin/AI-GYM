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

/** 評分（和審查者的 real_score.mjs 同一套定義）。 */
export function scoreReal(name, { opts = {}, params = {} } = {}) {
  const { raw, points, truth } = loadReal(name);
  const t0 = Date.now();
  const res = analyzeVolleyball(raw, { points }, opts, params);
  const ms = Date.now() - t0;
  const ev = res.events.filter(e => !['landing', 'out', 'floor'].includes(e.type));
  const TOL = 0.35, used = new Set();
  let hit = 0, hitHM = 0, nHM = 0, sideOk = 0, sideN = 0;
  const miss = [];
  for (const c of truth.contacts) {
    const hm = c.conf !== 'low';
    if (hm) nHM++;
    let best = -1, bd = TOL;
    ev.forEach((e, i) => { if (used.has(i)) return; const d = Math.abs(e.t - c.t); if (d <= bd) { bd = d; best = i; } });
    if (best >= 0) { used.add(best); hit++; if (hm) hitHM++; if (c.side !== '?' && ev[best].team) { sideN++; if (ev[best].team === c.side) sideOk++; } } else miss.push(c.t);
  }
  const extra = ev.filter((_, i) => !used.has(i));
  const vis = res.tracks.filter(t => t.visible);
  const dur = raw.frames.at(-1).t - raw.frames[0].t;
  const cover = vis.reduce((a, t) => a + (t.end - t.start), 0) / (12 * dur);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const offCourt = vis.filter(t => !(Math.abs(mean(t.x)) < 11 && Math.abs(mean(t.y)) < 6.5)).length;
  const bad = res.events.filter(e => e.p && (e.p[2] > 3.8 || e.p[2] < -0.3 || Math.abs(e.p[0]) > 13 || Math.abs(e.p[1]) > 9));
  return {
    ms, res, rallies: res.rallies.length, serves: res.events.filter(e => e.type === 'serve').length,
    recall: hit, nTruth: truth.contacts.length, recallHM: hitHM, nHM, extra: extra.length, sideOk, sideN,
    implausible: bad.length, visibleTracks: vis.length, offCourtTracks: offCourt, coverage: cover,
    segments: res.ball.segments.length, missedAt: miss, extraAt: extra.map(e => +e.t.toFixed(2)),
  };
}
