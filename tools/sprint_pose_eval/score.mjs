// Research only. Usage: node score.mjs <labels.json> <labels_toe.json> <outdir> <stab.json> > result.json
// Implements the frozen protocol (docs/sprint/POSE_FEASIBILITY.md). No tuning here.
import fs from 'node:fs';
import { detectContacts } from '../../js/sports/sprint/contacts.js';
const [LF, TF, OUT, SF] = process.argv.slice(2), rd = (f) => JSON.parse(fs.readFileSync(f));
const labels = rd(LF).clips, toes = rd(TF).clips, stab = rd(SF);
const IDX = { mp: { hip: [23, 24], knee: [25, 26], ankle: [27, 28], heel: [29, 30], toe: [31, 32], thr: 0.5 }, rtm: { hip: [11, 12], knee: [13, 14], ankle: [15, 16], heel: [24, 25], toe: [20, 21], thr: 0.3 } };
const med = (a) => { const s = a.filter(Number.isFinite).sort((p, q) => p - q), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const lerp = (tab, x) => { if (x <= tab[0][0]) return tab[0][1]; for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [a, b] = [tab[i - 1], tab[i]]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); } return tab.at(-1)[1]; };
let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const boot = (n, fn, B = 4000) => { const v = []; for (let b = 0; b < B; b++) { const ix = Array.from({ length: n }, () => Math.floor(rnd() * n)); const x = fn(ix); if (Number.isFinite(x)) v.push(x); } v.sort((a, b) => a - b); return [v[Math.floor(v.length * 0.025)], v[Math.floor(v.length * 0.975)]]; };
const wilson = (k, n) => { if (!n) return [NaN, NaN]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - h) / d, (c + h) / d]; };
const lineRms = (P) => { const n = P.length, m = mean(P.map((p) => p[0])); let sxx = 0; const c = [1, 2].map((j) => { const y = mean(P.map((p) => p[j])); let sxy = 0; sxx = 0; for (const p of P) { sxx += (p[0] - m) ** 2; sxy += (p[0] - m) * (p[j] - y); } return [y, sxy / sxx]; }); let e = 0; for (const p of P) for (const j of [0, 1]) e += (p[j + 1] - c[j][0] - c[j][1] * (p[0] - m)) ** 2; return Math.sqrt(e / n); };

function analyse(clip, model) {
  const f = `${OUT}/${clip.id}_${model}.json`; if (!fs.existsSync(f)) return null;
  const r = rd(f), I = IDX[model.startsWith('rtm') ? 'rtm' : 'mp'], from = r.opts.from, T = toes[clip.id], sh = stab[clip.id];
  const off = (fr) => (sh ? sh[fr] ?? [0, 0] : [0, 0]), Hf = (fr) => lerp(T.H, fr);
  const K = r.frames.map((k, i) => k && k.map((p) => { const o = off(from + i); return [p[0] - o[0], p[1] - o[1], p[2]]; }));
  const at = (fr) => K[fr - from];
  const lowSide = (k) => (k[I.toe[0]][1] >= k[I.toe[1]][1] ? 0 : 1);
  const rs = clip.id === 'rs', stances = [];
  clip.contacts.forEach((c, i) => {
    if (c.touch == null || c.off == null) return;
    const a = c.touch + (rs ? 3 : 1), b = c.off - (rs ? 4 : 2), P = [], side = [0, 0];
    for (let fr = a; fr <= b; fr++) { const k = at(fr); if (!k) continue; const s = lowSide(k), t = k[I.toe[s]]; side[s]++; P.push([fr, t[0], t[1]]); }
    stances.push({ i, n: P.length, need: b - a + 1, jit: P.length >= 3 && P.length >= 0.8 * (b - a + 1) ? 100 * lineRms(P) / Hf((a + b) / 2) : NaN, side: side[0] === side[1] ? -1 : side[0] > side[1] ? 0 : 1, sideShare: Math.max(...side) / Math.max(1, P.length) });
  });
  const pts = [...'knee ankle heel toe'.split(' ')].map((n) => I[n]), swap = [];
  for (let i = 2; i < K.length; i++) { const [p, q, k] = [K[i - 2], K[i - 1], K[i]]; if (!p || !q || !k) continue; let keep = 0, ex = 0; for (const j of pts) for (const s of [0, 1]) { const pr = [2 * q[j[s]][0] - p[j[s]][0], 2 * q[j[s]][1] - p[j[s]][1]]; keep += Math.hypot(k[j[s]][0] - pr[0], k[j[s]][1] - pr[1]); ex += Math.hypot(k[j[1 - s]][0] - pr[0], k[j[1 - s]][1] - pr[1]); } swap.push([from + i, ex < 0.7 * keep && (keep - ex) / 8 > 0.03 * Hf(from + i) ? 1 : 0]); }
  let alt = [0, 0]; for (let i = 1; i < stances.length; i++) if (stances[i].i === stances[i - 1].i + 1) { alt[1]++; if (stances[i].side < 0 || stances[i].side === stances[i - 1].side) alt[0]++; }
  const found = [0, r.frames.length]; r.frames.forEach((k) => { if (k && [...I.ankle, ...I.toe].every((j) => k[j][2] >= I.thr)) found[0]++; });
  const toe = Object.entries(T.pts).map(([fr, p]) => { const k = r.frames[+fr - from]; return { fr: +fr, low: T.low.includes(+fr), e: k ? 100 * Math.min(...I.toe.map((j) => Math.hypot(k[j][0] - p[0], k[j][1] - p[1]))) / Hf(+fr) : NaN }; });
  // timing: the app's own contact rule, unchanged
  const gp = Object.entries(T.pts).map(([fr, p]) => { const o = off(+fr); return [p[0] - o[0], p[1] - o[1]]; }).sort((a, b) => a[0] - b[0]);
  const fps = clip.fpsTrue, map = [[23, I.hip[0]], [24, I.hip[1]], [25, I.knee[0]], [26, I.knee[1]], [27, I.ankle[0]], [28, I.ankle[1]], [29, I.heel[0]], [30, I.heel[1]], [31, I.toe[0]], [32, I.toe[1]]];
  const frames = K.map((k, i) => { if (!k) return { t: (from + i) / fps, lm: null }; const lm = Array.from({ length: 33 }, () => [0, 0, 0, 0]); for (const [d, s] of map) lm[d] = [k[s][0], k[s][1], 0, k[s][2]]; return { t: (from + i) / fps, lm }; });
  const D = detectContacts(frames, { fps, H: med(Object.keys(T.pts).map((x) => Hf(+x))), groundY: (x) => lerp(gp, x), dirSign: clip.dir, cameraMoving: false });
  const win = Math.max(0.06, 2.5 / fps), ev = [];
  const used = { touch: new Set(), off: new Set() };
  for (const [kind, key] of [['touch', 'tTouch'], ['off', 'tOff']]) {
    const lab = clip.contacts.map((c, i) => ({ i, kind, t: c[kind] == null ? null : c[kind] / fps })).filter((e) => e.t != null), pair = [];
    lab.forEach((e) => D.contacts.forEach((c, j) => { if (c[key] != null && Math.abs(c[key] - e.t) <= win) pair.push([Math.abs(c[key] - e.t), e, j]); }));
    pair.sort((a, b) => a[0] - b[0]); const done = new Map();
    for (const [, e, j] of pair) if (!done.has(e.i) && !used[kind].has(j)) { done.set(e.i, j); used[kind].add(j); }
    for (const e of lab) ev.push({ id: `${clip.id}:${kind}:${e.i}`, kind, err: done.has(e.i) ? 1000 * (D.contacts[done.get(e.i)][key] - e.t) : NaN });
  }
  const lo = Math.min(...clip.contacts.flatMap((c) => [c.touch, c.off]).filter((v) => v != null)) / fps - win, hi = Math.max(...clip.contacts.flatMap((c) => [c.touch, c.off]).filter((v) => v != null)) / fps + win;
  const inSeg = D.contacts.map((c, j) => ({ c, j })).filter(({ c }) => { const t = c.tTouch ?? c.tOff; return t != null && t >= lo && t <= hi; });
  const m = r.ms.slice(3).sort((a, b) => a - b);
  return { stances, swap, alt, found, poseFrames: r.frames.filter(Boolean).length, toe, ev, nDet: inSeg.length, nFalse: inSeg.filter(({ j }) => !used.touch.has(j) && !used.off.has(j)).length, ms: med(m), p90: m[Math.floor(m.length * 0.9)], rss: r.rssMB, loadMs: r.loadMs, reseeds: r.seeds?.length ?? null };
}
const MODELS = ['mp', 'mpcrop', 'rtms', 'rtmm'], R = {};
for (const c of labels) { R[c.id] = {}; for (const m of MODELS) R[c.id][m] = analyse(c, m); }
const groups = { all: ['sl', 'ex', 'rs'], bio: ['sl', 'ex'], sl: ['sl'], ex: ['ex'], rs: ['rs'] }, out = { perClip: {}, summary: {}, compare: {} };
const cat = (g, m, fn) => groups[g].flatMap((c) => (R[c][m] ? fn(R[c][m], c) : []));
for (const g in groups) {
  out.summary[g] = {}; for (const m of MODELS) {
    const st = cat(g, m, (r) => r.stances), sw = cat(g, m, (r) => r.swap), al = cat(g, m, (r) => [r.alt]), fo = cat(g, m, (r) => [r.found]), to = cat(g, m, (r) => r.toe), ev = cat(g, m, (r) => r.ev), ok = ev.filter((e) => Number.isFinite(e.err));
    const s2 = (a) => [a.reduce((s, v) => s + v[0], 0), a.reduce((s, v) => s + v[1], 0)], A = s2(al), F = s2(fo), S = [sw.reduce((s, v) => s + v[1], 0), sw.length];
    const part = (k) => { const q = ok.filter((e) => e.kind === k); return { n: q.length, of: ev.filter((e) => e.kind === k).length, mae: q.length ? mean(q.map((e) => Math.abs(e.err))) : null, bias: q.length ? mean(q.map((e) => e.err)) : null }; };
    out.summary[g][m] = { jitter: med(st.map((s) => s.jit)), jitterN: st.filter((s) => Number.isFinite(s.jit)).length, stances: st.length, swap: S, swapPct: 100 * S[0] / S[1], swapCI: wilson(...S).map((v) => 100 * v), alt: A, altCI: wilson(...A).map((v) => 100 * v), found: F, foundPct: 100 * F[0] / F[1], toeErr: med(to.map((t) => t.e)), toeN: to.length, mae: ok.length ? mean(ok.map((e) => Math.abs(e.err))) : null, recall: [ok.length, ev.length], touch: part('touch'), off: part('off'), detected: cat(g, m, (r) => [r.nDet]).reduce((a, b) => a + b, 0), falseContacts: cat(g, m, (r) => [r.nFalse]).reduce((a, b) => a + b, 0) };
  }
  out.compare[g] = {}; for (const m of ['rtms', 'rtmm', 'mpcrop']) {
    const pr = (get) => { const a = cat(g, 'mp', get), b = cat(g, m, get), o = []; for (let i = 0; i < a.length; i++) if (Number.isFinite(a[i]) && Number.isFinite(b[i])) o.push([a[i], b[i]]); return o; };
    const cmp = (o, st) => { if (o.length < 3) return { n: o.length }; const a = st(o.map((p) => p[0])), b = st(o.map((p) => p[1])); return { n: o.length, mp: a, rtm: b, changePct: 100 * (b - a) / a, diffCI: boot(o.length, (ix) => st(ix.map((i) => o[i][1])) - st(ix.map((i) => o[i][0]))) }; };
    const blocks = groups[g].flatMap((c) => { const a = R[c].mp?.swap, b = R[c][m]?.swap; if (!a || !b) return []; const bm = new Map(b), L = c === 'rs' ? 52 : 7, o = {}; for (const [fr, v] of a) if (bm.has(fr)) { const q = (o[Math.floor(fr / L)] ??= [0, 0, 0]); q[0] += v; q[1] += bm.get(fr); q[2]++; } return Object.values(o); });
    const sum = (ix, j) => ix.reduce((s, i) => s + blocks[i][j], 0), all = blocks.map((_, i) => i);
    const altP = groups[g].flatMap((c) => { const a = R[c].mp?.stances, b = R[c][m]?.stances; if (!a || !b) return []; const o = []; for (let i = 1; i < a.length; i++) if (a[i].i === a[i - 1].i + 1) o.push([a, b].map((x) => (x[i].side < 0 || x[i].side === x[i - 1].side ? 100 : 0))); return o; });
    out.compare[g][m] = { P1_jitter: cmp(pr((r) => r.stances.map((s) => s.jit)), med), P2_swap: blocks.length ? { n: blocks.length, mp: 100 * sum(all, 0) / sum(all, 2), rtm: 100 * sum(all, 1) / sum(all, 2), changePct: 100 * (sum(all, 1) - sum(all, 0)) / sum(all, 0), diffCI: boot(blocks.length, (ix) => 100 * (sum(ix, 1) - sum(ix, 0)) / sum(ix, 2)) } : null, P2b_alt: cmp(altP, mean), P4_mae: cmp(pr((r) => r.ev.map((e) => Math.abs(e.err))), mean), P5_toe: cmp(pr((r) => r.toe.map((t) => t.e)), med) };
  }
}
for (const c of labels) { out.perClip[c.id] = {}; for (const m of MODELS) { const r = R[c.id][m]; if (r) out.perClip[c.id][m] = { ms: r.ms, p90: r.p90, rss: r.rss, loadMs: r.loadMs, reseeds: r.reseeds, poseFrames: r.poseFrames, frames: r.found[1] }; } }
console.log(JSON.stringify(out, (k, v) => (typeof v === 'number' ? (Number.isFinite(v) ? +v.toFixed(2) : null) : v), 1));
