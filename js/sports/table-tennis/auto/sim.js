// 聲音的模擬器（規格 10.2）：由示範比賽的回合出發，產生 (a) 尖峰清單（含特徵）與 (b) 合成波形
// （球拍與球桌用兩種不同頻率與衰減的阻尼正弦，加粉紅雜訊），用來連 audioOnsets 一起測。
// 干擾：漏聲、假尖峰、時間抖動、發球前拍球、回合後地上彈跳、鄰桌（另一串獨立的回合，小 6–12 dB）、整段增益變化。
// 不用 Node 專屬 API（瀏覽器端的 e2e 也可以拿來產生合成影片的聲音）。這是模擬，不是實錄。
import { rng } from '../../shared/rng.js';
import { demoMatch } from '../demo.js';

export const SIM_DEFAULTS = {
  rallies: 24, miss: 0.15, falseRate: 0.2, jitter: 0.005, preBounce: 0.35, postBounce: 0.5,
  neighbor: null,            // null 或 { db: −6～−12 }
  gainSteps: true, sameSound: false, rate: 22050, noiseDb: -46,
};

const gauss = (rand) => { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const U = (rand, a, b) => a + (b - a) * rand();

/**
 * 一串回合的真值事件。回傳 { truth: [{ tStart, tEnd, shots, onsets:[{t,kind}] }], events: [{ t, kind:'racket'|'table'|'floor'|'other', db, src }] }。
 * src：'main'（這一桌的回合）、'pre'（發球前拍球）、'post'（回合後彈跳）、'false'（假尖峰）、'nb'（鄰桌）。
 */
export function simulateEvents(seed, opts = {}) {
  const o = { ...SIM_DEFAULTS, ...opts };
  const rand = rng(seed * 7919 + 17);
  const m = demoMatch({ seed, discipline: 'MS', bestOf: 5 });
  const src = m.rallies.filter(r => r.kind === 'point' && r.shots.length).slice(0, o.rallies);
  const truth = [], events = [];
  let t = 2 + rand() * 2;
  const near = (k) => (k % 2 === 1 ? 0 : -3 - rand() * 3);   // 遠端球員的聲音小一點
  for (const r of src) {
    const n = r.shots.length;
    const lastIn = typeof r.shots[n - 1].endZone === 'number';
    // 發球前拍球：2–4 聲、間隔約 0.35 秒逐漸變短、強度逐漸變小，之後拋球停頓 0.6–1.0 秒
    if (rand() < o.preBounce) {
      const k = 2 + Math.floor(rand() * 3);
      let tt = t, iv = U(rand, 0.32, 0.42);
      for (let j = 0; j < k; j++) { events.push({ t: tt, kind: 'table', db: -4 - 2 * j, src: 'pre' }); tt += iv; iv *= 0.92; }
      t = tt - iv / 0.92 + U(rand, 0.65, 1.0);
    }
    const ons = [];
    const add = (tt, kind, db) => { ons.push({ t: tt, kind }); events.push({ t: tt, kind, db, src: 'main' }); };
    let tt = t;
    add(tt, 'racket', near(1));                       // 發球
    tt += U(rand, 0.12, 0.2); add(tt, 'table', near(1) - 1);       // 自己桌面
    tt += U(rand, 0.25, 0.38); add(tt, 'table', near(2) - 1);      // 對方桌面
    for (let s = 2; s <= n; s++) {
      tt += U(rand, 0.15, 0.3); add(tt, 'racket', near(s));
      const last = s === n;
      if (!last || lastIn) { tt += U(rand, 0.3, 0.48); add(tt, 'table', near(s + 1) - 1); }
    }
    if (n === 1 && !lastIn) { ons.splice(2); events.splice(events.length - 1, 1); }   // 發球失誤：拍聲＋自己桌面（之後下網或出界）
    const tEnd = ons[ons.length - 1].t;
    truth.push({ tStart: t, tEnd, shots: n, onsets: ons });
    // 回合後球在地上彈跳：間隔約 0.45 秒、每次 ×0.75
    if (rand() < o.postBounce) {
      let iv = U(rand, 0.4, 0.5), tb = tEnd + U(rand, 0.35, 0.6), db = -6;
      for (let j = 0; j < 4 + Math.floor(rand() * 3); j++) { events.push({ t: tb, kind: 'floor', db, src: 'post' }); iv *= 0.75; tb += iv; db -= 2; }
    }
    t = tEnd + U(rand, 3.5, 11);
  }
  const duration = t + 2;
  // 假尖峰（每秒 falseRate 個）
  const nf = Math.round(duration * o.falseRate);
  for (let k = 0; k < nf; k++) events.push({ t: rand() * duration, kind: 'other', db: -4 - rand() * 8, src: 'false' });
  // 鄰桌：另一串獨立的回合，小 6–12 dB
  if (o.neighbor) {
    const nb = simulateEvents(seed + 1000, { ...o, neighbor: null, falseRate: 0, rallies: Math.ceil(o.rallies * 1.2), miss: 0 });
    const shift = rand() * 3;
    for (const e of nb.events) if (e.t + shift < duration) events.push({ ...e, t: e.t + shift, db: e.db + o.neighbor.db, src: 'nb' });
  }
  // 漏聲、抖動
  const kept = [];
  for (const e of events) {
    if (e.src === 'main' && rand() < o.miss) { e.missed = true; continue; }
    kept.push({ ...e, t: e.t + gauss(rand) * o.jitter / 2 });
  }
  kept.sort((a, b) => a.t - b.t);
  return { truth, events: kept, duration, match: m };
}

/** 尖峰清單（a）：每個事件一個尖峰，特徵取自兩種聲音的分佈（sameSound＝兩種做成一樣）。 */
export function simulateOnsets(seed, opts = {}) {
  const o = { ...SIM_DEFAULTS, ...opts };
  const sim = simulateEvents(seed, o);
  const rand = rng(seed * 31 + 5);
  const C = { racket: [-0.9, -0.35, -0.7, 3.4, 0.6], table: [-0.25, -0.6, -1.4, 1.6, 1.05], floor: [-0.2, -0.7, -1.5, 1.4, 1.1], other: [-0.5, -0.5, -0.9, 2.4, 0.8] };
  const onsets = sim.events.map(e => {
    const mu = o.sameSound ? C.racket : C[e.kind];
    return { t: +e.t.toFixed(4), strength: 24 + e.db + gauss(rand) * 2, feat: mu.map(v => v + gauss(rand) * 0.12), truthKind: e.kind, src: e.src };
  });
  return { ...sim, onsets };
}

/** 粉紅雜訊（Voss–McCartney 的簡化：幾個不同更新頻率的白雜訊相加）。 */
function pink(n, rand) {
  const out = new Float32Array(n);
  const rows = new Float64Array(8);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let k = 0, c = i;
    while (k < 7 && (c & 1)) { c >>= 1; k++; }
    sum -= rows[k]; rows[k] = rand() * 2 - 1; sum += rows[k];
    out[i] = (sum + rand() * 2 - 1) / 9;
  }
  return out;
}

/**
 * 合成波形（b）。回傳 { samples: Float32Array, sampleRate, duration, truth, events }。
 * 球拍：3.2 kHz＋6.5 kHz、衰減 2.5 ms；球桌：1.1 kHz＋2.4 kHz、衰減 9 ms；地上彈跳：0.8 kHz、衰減 12 ms。sameSound 時全部用球拍的參數。
 * gainSteps：每 40 秒左右整段增益變化 ±6 dB（雜訊一起變，等於麥克風增益改變）。
 */
export function synthWave(seed, opts = {}) {
  const o = { ...SIM_DEFAULTS, ...opts };
  const sim = simulateEvents(seed, o);
  const rate = o.rate;
  const n = Math.ceil(sim.duration * rate);
  const rand = rng(seed * 131 + 7);
  const x = pink(n, rand);
  const noiseAmp = 10 ** (o.noiseDb / 20) * 3;
  for (let i = 0; i < n; i++) x[i] *= noiseAmp;
  const SOUND = {
    racket: [[3200, 0.0025, 1], [6500, 0.0015, 0.5]],
    table: [[1100, 0.009, 1], [2400, 0.006, 0.4]],
    floor: [[800, 0.012, 1]],
    other: [[1800, 0.004, 1], [4200, 0.003, 0.6]],
  };
  for (const e of sim.events) {
    const parts = o.sameSound ? SOUND.racket : SOUND[e.kind];
    const amp = 0.25 * 10 ** (e.db / 20);
    const i0 = Math.round(e.t * rate);
    const len = Math.round(0.06 * rate);
    const ph = rand() * 2 * Math.PI;
    for (let k = 0; k < len && i0 + k < n; k++) {
      const tt = k / rate;
      let v = 0;
      for (const [f, tau, a] of parts) v += a * Math.exp(-tt / tau) * Math.sin(2 * Math.PI * f * tt + ph);
      if (k < 3) v += (rand() * 2 - 1) * 0.5;   // 起音的喀嚓聲
      if (i0 + k >= 0) x[i0 + k] += amp * v;
    }
  }
  if (o.gainSteps) {
    let g = 1, next = 0;
    for (let i = 0; i < n; i++) { if (i >= next) { g = 10 ** ((rand() * 12 - 6) / 20); next = i + Math.round(U(rand, 30, 50) * rate); } x[i] *= g; }
  }
  return { samples: x, sampleRate: rate, duration: sim.duration, truth: sim.truth, events: sim.events };
}

/**
 * 評分：真值回合 vs 找到的回合。對到＝時間重疊 ≥ 真值回合時長的 50%（一對一，先對重疊最多的）。
 * 回傳 { recall, precision, matched, truthN, detN, split, merged, startOk（起點誤差 ≤ startTol 的比例）, exact, within1, within2, pairs }。
 * 拍數只在 shotsApprox 為 false 時算進 exact／within1（另給 approx 的分佈）。
 */
export function scoreRallies(truth, det, { startTol = 0.3, minOverlap = 0.5 } = {}) {
  const ov = (a, b) => Math.max(0, Math.min(a.tEnd, b.tEnd) - Math.max(a.tStart, b.tStart));
  const cand = [];
  truth.forEach((tr, i) => det.forEach((d, j) => { const o = ov(tr, d); const need = Math.max(0.05, (tr.tEnd - tr.tStart)) * minOverlap; if (o > 0 && o >= need) cand.push([o, i, j]); }));
  cand.sort((a, b) => b[0] - a[0]);
  const ti = new Map(), dj = new Set();
  for (const [, i, j] of cand) { if (ti.has(i) || dj.has(j)) continue; ti.set(i, j); dj.add(j); }
  let split = 0, merged = 0;
  truth.forEach((tr) => { if (det.filter(d => ov(tr, d) > 0.15).length >= 2) split++; });
  det.forEach((d) => { if (truth.filter(tr => ov(tr, d) > 0.15 && ov(tr, d) >= 0.3 * (tr.tEnd - tr.tStart)).length >= 2) merged++; });
  const pairs = [...ti.entries()].map(([i, j]) => ({ truth: truth[i], det: det[j] }));
  const startOk = pairs.filter(p => Math.abs(p.det.tStart - p.truth.tStart) <= startTol).length;
  const counted = pairs.filter(p => p.det.shots != null && !p.det.shotsApprox && p.truth.shots != null);
  const exact = counted.filter(p => p.det.shots === p.truth.shots).length;
  const w1 = counted.filter(p => Math.abs(p.det.shots - p.truth.shots) <= 1).length;
  const w2 = counted.filter(p => Math.abs(p.det.shots - p.truth.shots) <= 2).length;
  const approx = pairs.filter(p => p.det.shots != null && p.truth.shots != null);
  return {
    truthN: truth.length, detN: det.length, matched: pairs.length,
    recall: truth.length ? pairs.length / truth.length : 0, precision: det.length ? pairs.length / det.length : 0,
    split, merged, splitMergeFrac: truth.length ? (split + merged) / truth.length : 0,
    startOk: pairs.length ? startOk / pairs.length : 0, counted: counted.length,
    exact: counted.length ? exact / counted.length : null, within1: counted.length ? w1 / counted.length : null, within2: counted.length ? w2 / counted.length : null,
    approxWithin1: approx.length ? approx.filter(p => Math.abs(p.det.shots - p.truth.shots) <= 1).length / approx.length : null,
    approxWithin2: approx.length ? approx.filter(p => Math.abs(p.det.shots - p.truth.shots) <= 2).length / approx.length : null,
    pairs,
  };
}

/** 尖峰分類正確率：真值事件（球拍／球桌）配對到最近的尖峰（±15 ms），比較 kind。 */
export function scoreKinds(events, onsets, kinds, tol = 0.015) {
  let n = 0, ok = 0;
  let j = 0;
  for (const e of events) {
    if (e.src !== 'main' || (e.kind !== 'racket' && e.kind !== 'table')) continue;
    while (j < onsets.length - 1 && onsets[j + 1].t <= e.t) j++;
    let best = -1, bd = tol;
    for (const k of [j - 1, j, j + 1]) { if (k < 0 || k >= onsets.length) continue; const d = Math.abs(onsets[k].t - e.t); if (d <= bd) { bd = d; best = k; } }
    if (best < 0 || kinds[best] == null) continue;
    n++; if (kinds[best] === e.kind) ok++;
  }
  return { n, ok, acc: n ? ok / n : null };
}
