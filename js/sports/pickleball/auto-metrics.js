// 匹克球自動分析的數字（docs/SPORTS_SCIENCE_SPEC.md C.2、B.5）：進入非截擊區、到網前、搭檔間距、外部負荷、回合工作／休息。
// 純函式，不碰 DOM；只 import 平台共用的模組。所有 ± 都是由輸入的不確定度算出來的 1 個標準差（規格 0.3），算法寫在每個函式上面。
// **只描述位置，不判定違規**：進入非截擊區是「腳點的位置在區裡」，是不是截擊、腳有沒有踩線，單一鏡頭判斷不了（C.2）。
//
// 樣本（auto-analyze.js 的 players[].samples）：{ t, x, y（比賽座標，公尺）, sig, sx, sy（位置不確定度）, far（在遠端半場）, meas }；
// x 是 null 的樣本＝缺（軌跡在那裡斷開）。
import { externalLoad, temporalLoad, pairSpacing, splitRuns, LOAD_DEFAULTS } from '../shared/external-load.js';
import { est, propagate, gateOf } from '../shared/estimate.js';
import { KITCHEN } from './court.js';
import { rng } from '../shared/rng.js';
import { AUTO_GATES } from './auto-gates.js';
import { PLAYER_CODES, PLAYER_NAME, teamOfCode } from './auto-analyze.js';

/** 預設值（暫定，標在介面上）。 */
export const KITCHEN_HYST = 0.3;          // 非截擊區邊界的遲滯（C.2：±0.3 m）
export const TO_NET_BAND = 0.5;           // 「到網前」＝第一次到非截擊區線前 0.5 m 內（C.2）
export const TO_NET_HOLD = 0.24;          // 要停在那個範圍裡至少這麼久（秒；一個平滑後的樣本跳進去不算）
export const WIDE_GAP = 3.5;              // 搭檔間距 > 3.5 m（暫定，C.2）
export const TOGETHER_BAND = 1.0;         // 「一起上網」＝兩人都在非截擊區線後 1 m 內（含在區裡）
export const LOAD_ZONES = [1.0, 2.0, 3.5]; // 速度區間（B.5 的暫定值，m/s）
export const BOUNDARY_SD = 0.5;           // 自動回合邊界的不確定度（B.4：約 ±0.5 秒）
export const MAX_REST = 30;               // 回合間隔超過 30 秒不算休息（換局、長暫停）
export const REFS = { load: ['Phomsoupha & Laffaye 2015（羽球比賽特性回顧；區間切法沒有匹克球的共識，暫定）'], time: ['計時動作分析的標準描述量'] };

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
/** 標準常態分布的累積機率（Abramowitz–Stegun 7.1.26，誤差 < 1.5e-7）。 */
export function normCdf(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** 時間窗：自動（或人工）的回合 [{ tStart, tEnd }]；沒有回合時用整段（whole：true）。 */
export function windowsOf(rallies, span) {
  const w = (rallies || []).filter(r => fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart).map(r => [r.tStart, r.tEnd]);
  if (w.length) return { list: w, whole: false };
  return { list: span && fin(span.t0) && fin(span.t1) && span.t1 > span.t0 ? [[span.t0, span.t1]] : [], whole: true };
}
/** 樣本裡落在 [a, b] 的連續段落（缺的樣本、間隔 > maxGap 切開）。 */
function runsIn(samples, a, b, maxGap = LOAD_DEFAULTS.maxGap) {
  return splitRuns(samples.filter(s => s.t >= a - 1e-9 && s.t <= b + 1e-9), maxGap);
}
/** 兩個樣本之間，d(t)＝離網距離 穿過 level 的時刻（線性內插）。 */
const crossT = (p, q, level) => { const dp = Math.abs(p.y), dq = Math.abs(q.y); return dq === dp ? q.t : p.t + (q.t - p.t) * (level - dp) / (dq - dp); };
/** 在穿越 level 的時刻，時間的不確定度：位置的縱向不確定度 ÷ 縱向速度（下限是取樣間隔的均勻分布 Δt／√12；上限 1 秒）。 */
function crossSd(p, q) {
  const dt = Math.max(1e-3, q.t - p.t);
  const v = Math.abs(Math.abs(q.y) - Math.abs(p.y)) / dt;
  const sy = median([p.sy, q.sy]) ?? 0;
  const s = v > 1e-3 ? sy / v : 1;
  return Math.min(1, Math.hypot(s, dt / Math.sqrt(12)));
}

/**
 * 進入非截擊區（C.2）。只在時間窗（回合）裡算。遲滯：離網 < line − hyst 才算「進去了」，> line + hyst 才算「出來了」，
 * 所以在線上來回抖動只會算一次（或不算）。每次的停留時間＝從「穿過非截擊區線進去」到「穿過線出來」（線性內插）。
 * 一個時間窗開始時已經在區裡的不算一次進入；時間窗結束時還在區裡的那一次，停留時間截到結束（closed:false）。
 *
 * 次數的 ±（1 個標準差）：兩次「確定在外面」之間的每一段，最接近網的距離 m 和進入門檻 line − hyst 比，
 * 依那一刻的縱向位置不確定度 σ 算「真的進去了」的機率 p＝Φ((line − hyst − m)/σ)，次數的變異數＝Σ p(1 − p)（每一段各自獨立）。
 * 停留時間平均的 ±：每個穿越時刻的不確定度（crossSd）經 propagate 傳到平均。
 * 回傳 { count, entries:[{ tIn, tOut, dwell, closed, depth }], err, candidates, dwellMean:{ value, err } }。
 */
export function kitchenEntries(samples, windows, o = {}) {
  const line = o.line ?? KITCHEN, hyst = o.hyst ?? KITCHEN_HYST;
  const enter = line - hyst, exit = line + hyst;
  const entries = [], cands = [];
  for (const [a, b] of windows) for (const run of runsIn(samples, a, b)) {
    let inside = Math.abs(run[0].y) < line;    // 一開始就在區裡：不算一次進入
    let cur = null, seg = { m: Math.abs(run[0].y), sy: run[0].sy ?? 0 };
    let lastIn = null;                          // 最近一次「往裡面」穿過線的時刻與不確定度
    for (let i = 1; i < run.length; i++) {
      const p = run[i - 1], q = run[i], dp = Math.abs(p.y), dq = Math.abs(q.y);
      if (dp >= line && dq < line) lastIn = { t: crossT(p, q, line), sd: crossSd(p, q) };
      if (dq < seg.m) seg = { m: dq, sy: q.sy ?? 0 };
      if (!inside && dq < enter) {
        inside = true;
        cur = { tIn: lastIn ? lastIn.t : q.t, sdIn: lastIn ? lastIn.sd : crossSd(p, q), tOut: null, sdOut: null, closed: false, depth: line - dq };
        entries.push(cur);
      }
      if (inside && cur && line - dq > cur.depth) cur.depth = line - dq;
      if (inside && dp < line && dq >= line && cur) { cur.tOut = crossT(p, q, line); cur.sdOut = crossSd(p, q); }
      if (inside && dq > exit) {
        inside = false;
        if (cur) { if (cur.tOut == null) { cur.tOut = q.t; cur.sdOut = crossSd(p, q); } cur.closed = true; }
        cur = null;
        cands.push(seg); seg = { m: Infinity, sy: 0 };
      } else if (!inside && dq > exit) {
        if (fin(seg.m) && seg.m < exit) cands.push(seg);
        seg = { m: Infinity, sy: 0 };
      }
    }
    if (cur) { cur.tOut = run.at(-1).t; cur.sdOut = 0; cur.closed = false; }
    if (fin(seg.m) && seg.m < exit) cands.push(seg);
  }
  let v2 = 0;
  for (const c of cands) {
    const s = Math.max(1e-3, c.sy || 0);
    const p = normCdf((enter - c.m) / s);
    v2 += p * (1 - p);
  }
  for (const e of entries) e.dwell = e.tOut - e.tIn;
  const closed = entries.filter(e => e.closed);
  let dwellMean = { value: null, err: null, n: 0 };
  if (closed.length) {
    const inputs = closed.flatMap(e => [{ value: e.tIn, sd: e.sdIn }, { value: e.tOut, sd: e.sdOut }]);
    const pr = propagate((...ts) => { let s = 0; for (let k = 0; k < ts.length; k += 2) s += ts[k + 1] - ts[k]; return s / (ts.length / 2); }, inputs);
    dwellMean = { value: pr.value, err: pr.err, n: closed.length };
  }
  return { count: entries.length, entries: entries.map(e => ({ tIn: e.tIn, tOut: e.tOut, dwell: e.dwell, closed: e.closed, depth: e.depth })), err: Math.sqrt(v2), candidates: cands.length, dwellMean };
}

/**
 * 到網前（C.2）：每個回合裡，第一次到「非截擊區線前 band（0.5 m）以內」（離網 ≤ 2.63 m，含在區裡）並停留 ≥ hold 秒的時刻，
 * 相對於回合開始。回合開始時已經在那裡：at＝0、atStart：true。沒到：null。
 * 每一次的不確定度＝穿越時刻的不確定度（crossSd）與回合開始的不確定度（startSd，自動切分 ±0.5 秒）平方和。
 * 回傳 [{ tStart, at, sd, atStart }]（每個回合一筆）。
 */
export function toNetTimes(samples, rallies, o = {}) {
  const lim = (o.line ?? KITCHEN) + (o.band ?? TO_NET_BAND), hold = o.hold ?? TO_NET_HOLD, startSd = o.startSd ?? BOUNDARY_SD;
  return (rallies || []).filter(r => fin(r.tStart) && fin(r.tEnd)).map(r => {
    const s = samples.filter(q => q.x != null && q.t >= r.tStart - 1e-9 && q.t <= r.tEnd + 1e-9);
    if (!s.length) return { tStart: r.tStart, at: null, sd: null, atStart: false, seen: false };
    let k0 = -1, found = false;
    for (let k = 0; k < s.length; k++) {
      if (Math.abs(s[k].y) > lim) { k0 = -1; continue; }
      if (k0 < 0) k0 = k;
      if (s[k].t - s[k0].t >= hold - 1e-9) { found = true; break; }
    }
    if (!found) return { tStart: r.tStart, at: null, sd: null, atStart: false, seen: true };
    if (k0 === 0) return { tStart: r.tStart, at: 0, sd: 0, atStart: true, seen: true };
    const p = s[k0 - 1], q = s[k0];
    const t = crossT(p, q, lim);
    return { tStart: r.tStart, at: t - r.tStart, sd: Math.hypot(crossSd(p, q), startSd), atStart: false, seen: true };
  });
}

/** 中位數的 ±：每個值的不確定度經 propagate（數值微分）傳到中位數。 */
function medianEst(vals) {
  const v = vals.filter(x => fin(x.value));
  if (!v.length) return { value: null, err: null, n: 0 };
  // 有相同的值時中位數不可微：加一點點（遠小於誤差）的固定偏移讓順序穩定
  const inputs = v.map((x, k) => ({ value: x.value + k * 1e-9, sd: x.sd || 0 }));
  const pr = propagate((...a) => median(a), inputs);
  return { value: pr.value, err: pr.err, n: v.length };
}

/**
 * 同隊兩人的間距（C.2）：只在時間窗裡、兩人都有位置的時刻（共用的 pairSpacing）。
 * 橫向間距、縱向落差的中位數與第 10–90 百分位；間距 > wide（3.5 m，暫定）的時間比例；兩人都在非截擊區線後 1 m 內的時間比例。
 * ±：中位數用兩人該方向位置不確定度的平方和（中位數的時刻）；比例用「門檻往前、往後各移一個間距不確定度」時比例的變化的一半。
 */
export function partnerSpacing(a, b, windows, o = {}) {
  const wide = o.wide ?? WIDE_GAP, band = (o.line ?? KITCHEN) + (o.together ?? TOGETHER_BAND);
  const inW = (s) => s.x != null && windows.some(([p, q]) => s.t >= p - 1e-9 && s.t <= q + 1e-9);
  const A = a.filter(inW), B = b.filter(inW);
  const pairs = [];
  const sp = pairSpacing(A, B, { wide, both: (pa, pb) => { pairs.push([pa, pb]); return Math.abs(pa.y) <= band && Math.abs(pb.y) <= band; } });
  if (!sp.n) return { n: 0 };
  // 每一對的間距與不確定度（投影到兩人連線的方向）
  const near = (arr, t) => { let best = null; for (const s of arr) { if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s; if (s.t > t) break; } return best; };
  const sdLat = [], sdDep = [], dist = [], sdDist = [], sdY = [];
  for (const [pa, pb] of pairs) {
    const qa = pa.sx != null ? pa : near(A, pa.t), qb = pb.sx != null ? pb : near(B, pb.t);
    const sxa = qa?.sx ?? 0, sya = qa?.sy ?? 0, sxb = qb?.sx ?? 0, syb = qb?.sy ?? 0;
    const dx = pa.x - pb.x, dy = pa.y - pb.y, d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    dist.push(Math.hypot(dx, dy));
    sdLat.push(Math.hypot(sxa, sxb)); sdDep.push(Math.hypot(sya, syb));
    sdDist.push(Math.sqrt((ux * sxa) ** 2 + (uy * sya) ** 2 + (ux * sxb) ** 2 + (uy * syb) ** 2));
    sdY.push(Math.max(sya, syb));
  }
  const share = (f) => pairs.filter(f).length / pairs.length;
  const sdD = median(sdDist) ?? 0, sdYm = median(sdY) ?? 0;
  const wideHi = share((_, k) => dist[k] > wide - sdD), wideLo = share((_, k) => dist[k] > wide + sdD);
  const tog = (lim) => share(([pa, pb]) => Math.abs(pa.y) <= lim && Math.abs(pb.y) <= lim);
  return {
    n: sp.n, dist: sp.dist,
    lateral: { ...sp.lateral, err: median(sdLat) }, depth: { ...sp.depth, err: median(sdDep) },
    wideShare: { value: sp.wideShare, err: Math.abs(wideHi - wideLo) / 2 },
    together: { value: sp.bothShare, err: Math.abs(tog(band + sdYm) - tog(band - sdYm)) / 2 },
    frontBack: sp.frontBack,
  };
}

/**
 * 外部負荷（B.5：移動距離、速度區間）：共用的 externalLoad（0.4 秒低通、0.3 m/s 以下不計）。
 * 距離的 ±：比例尺與雜訊兩部分（propagate，第二部分當成 extra 用平方和合併）：
 *  1. 比例尺：校正誤差 δ（校正的重投影誤差 rmsPx 在這位球員的中位位置反投影成公尺）分布在球長 13.41 m 上，相對誤差 √2·δ／13.41；
 *  2. 雜訊：位置雜訊會讓距離偏高（站著不動也會累積）。在同一條軌跡上再加一次同樣大小（externalLoad 估的 noise）的白雜訊
 *     （固定種子，三組平均）重算距離，增加的量就是「這個雜訊水準造成的偏高量」（偏高量大約和 σ² 成正比，σ → √2·σ 時增加的量＝原本的偏高量）。
 *     距離本身不扣掉它（不猜真值），只放進 ±。
 * 速度區間的時間 ±：區間門檻依比例尺 ±1 個標準差縮放後，那一區時間變化的一半。
 * 回傳 { load（externalLoad 的輸出）, distErr, scaleRel, noiseDist, zoneErr:[…], lowConf, why:[] }。
 */
export function playerLoad(samples, o = {}) {
  const zones = o.zones ?? LOAD_ZONES;
  const s = samples.filter(q => q.x != null).map(q => ({ t: q.t, x: q.x, y: q.y }));
  const breaks = samples.filter(q => q.x == null).map(q => ({ t: q.t, x: null, y: null }));
  const all = [...s, ...breaks].sort((p, q) => p.t - q.t);
  const load = externalLoad(all, { zones });
  // 1. 比例尺
  const scaleRel = fin(o.calSig) ? Math.SQRT2 * o.calSig / 13.41 : 0;
  // 2. 雜訊：在同一條軌跡上再加一次同樣大小（load.noise）的白雜訊（固定種子、三組取平均），距離增加多少＝這個雜訊水準造成的偏高量
  const noiseDist = noiseInjection(all, load, zones);
  const pr = propagate(({ D, k }) => D * k, { D: load.distance, k: { value: 1, sd: scaleRel } }, { extra: [noiseDist] });
  const zoneErr = load.zones.map((z, i) => {
    if (!(scaleRel > 0)) return 0;
    const t = (f) => externalLoad(all, { zones: zones.map(e => e * f) }).zones[i].time;
    return Math.abs(t(1 + scaleRel) - t(1 - scaleRel)) / 2;
  });
  const far = samples.filter(q => q.x != null && q.far).length / Math.max(1, s.length);
  const why = [];
  if (far > 0.5) why.push('在遠端半場（離鏡頭遠，位置誤差大，距離常偏高）');
  if (load.flags.includes('noisy')) why.push(`位置雜訊約 ${(load.noise ?? 0).toFixed(2)} m，超過 0.15 m`);
  return { load, distErr: pr.err, scaleRel, noiseDist, zoneErr, lowConf: why.length > 0, why };
}

/** 雜訊注入（見 playerLoad 的第 2 點）。 */
export function noiseInjection(all, load, zones, seeds = [1, 2, 3]) {
  const sd = load.noise;
  if (!(sd > 0)) return 0;
  let sum = 0;
  for (const seed of seeds) {
    const R = rng(seed * 7919 + 17);
    const gauss = () => { const u = Math.max(1e-12, R()), v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const pert = all.map(p => (p.x == null ? p : { t: p.t, x: p.x + sd * gauss(), y: p.y + sd * gauss() }));
    sum += Math.max(0, externalLoad(pert, { zones }).distance - load.distance);
  }
  return sum / seeds.length;
}

/**
 * 回合工作／休息（B.4 workRest）：共用的 temporalLoad。自動切分的回合邊界各有 ±0.5 秒（BOUNDARY_SD）的不確定度，
 * 經 propagate（每一個邊界時刻都是一個輸入）傳到平均回合時間、平均休息、比值、有效比賽時間比例。人工標記的回合：sd＝0（量測）。
 */
export function workRest(rallies, o = {}) {
  const sd = o.sd ?? BOUNDARY_SD, maxRest = o.maxRest ?? MAX_REST;
  const list = (rallies || []).filter(r => fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart).sort((a, b) => a.tStart - b.tStart);
  const base = temporalLoad(list, { maxRest });
  if (base.n < 2) return { base, n: base.n };
  const inputs = list.flatMap(r => [{ value: r.tStart, sd }, { value: r.tEnd, sd }]);
  const rebuild = (ts) => { const rr = []; for (let k = 0; k < ts.length; k += 2) rr.push({ tStart: ts[k], tEnd: ts[k + 1] }); return temporalLoad(rr, { maxRest }); };
  const of = (key) => propagate((...ts) => rebuild(ts)[key] ?? NaN, inputs);
  return { base, n: base.n, meanRally: of('meanRally'), meanRest: of('meanRest'), ratio: of('ratio'), effectiveShare: of('effectiveShare'), density: of('density') };
}

// ---------- 估計值（estimate.js 的 est，等級由閘門表決定） ----------
const G = (key) => gateOf(AUTO_GATES, key);
/**
 * est() 的包裝：缺的輸入一律不自動找（這裡的 inputs 只是說明用的）；數值是 0 而誤差大於 0 時，比例算不出來，
 * 照規格 0.3「誤差超過數值的 30 % 不顯示」處理，原因寫成白話。
 */
export function estOf(value, err, o = {}) {
  const e = est(value, err, { missing: [], ...o });
  if (!e.show && e.level !== 'hidden' && value === 0 && err > 0) e.reason = `這支影片估不準：數值是 0、誤差 ± ${err.toFixed(1)}`;
  return e;
}

/**
 * 一場自動分析的全部數字。result：analyzePickleball 的輸出（或存在裝置上的紀錄，同樣的欄位）。
 * opts.rallies：改用這些回合（例如人工標記的回合時間；tagged：true 時工作／休息是量測）。
 * 回傳 { windows, perPlayer:{ code:{ name, team, posSig, far, kitchen, dwell, toNet, load, dist, zones } }, partners:{ Us, Opp }, workRest, notes }。
 * 每個數字都是 est() 的物件（介面用 estimate-view.js 的 estEl 顯示；level 'hidden' 的不出現）。
 */
export function autoMetrics(result, opts = {}) {
  const tagged = !!opts.tagged;
  const rallies = opts.rallies ?? result.rallies ?? [];
  const W = windowsOf(rallies, result.span);
  const notes = [];
  if (W.whole) notes.push('沒有回合：非截擊區與搭檔間距改用整段主機位畫面計算（含回合之間走動的時間）。');
  const perPlayer = {};
  for (const pl of result.players) {
    const ok = pl.samples.filter(q => q.x != null);
    const far = ok.length ? ok.filter(q => q.far).length / ok.length : null;
    const posSig = median(ok.map(q => q.sig));
    const k = kitchenEntries(pl.samples, W.list);
    const tn = toNetTimes(pl.samples, W.whole ? [] : rallies, { startSd: tagged ? 0 : BOUNDARY_SD });
    const arrived = tn.filter(x => fin(x.at));
    const tnMed = medianEst(arrived.filter(x => !x.atStart).map(x => ({ value: x.at, sd: x.sd })));
    const L = playerLoad(pl.samples, { calSig: pl.calSig });
    const lowNote = L.lowConf ? `信心低：${L.why.join('；')}。` : '';
    const posInputs = { sig: { value: posSig, label: '位置不確定度（中位數）', unit: 'm', digits: 2 } };
    perPlayer[pl.code] = {
      name: PLAYER_NAME[pl.code], team: pl.team, far, lowConf: L.lowConf, why: L.why, samples: ok.length,
      position: estOf(posSig, 0, { level: G('position'), inputs: posInputs, formula: '腳點像素誤差（追蹤的腳點雜訊與校正的重投影誤差）經「影像 → 地面」反投影傳遞', note: far > 0.5 ? '遠端半場：沿著鏡頭視線方向的誤差最大。' : '' }),
      kitchen: estOf(k.count, k.err, { level: G('kitchenEntries'), inputs: { n: { value: k.candidates, label: '靠近非截擊區線的段數', digits: 0 } },
        formula: `離網 < ${(KITCHEN - KITCHEN_HYST).toFixed(2)} m 算進去、> ${(KITCHEN + KITCHEN_HYST).toFixed(2)} m 才算出來（±${KITCHEN_HYST} m 遲滯）；± ＝ √Σ p(1 − p)，p 是每一段「真的進去了」的機率`,
        note: `只描述腳點的位置；是不是截擊、腳有沒有踩線，單一鏡頭判斷不了，這裡不做判斷。${lowNote}`, noValueReason: '這段影片沒有這位球員的位置' }),
      dwell: estOf(k.dwellMean.value, k.dwellMean.err, { level: G('kitchenDwell'), inputs: { n: { value: k.dwellMean.n, label: '進出都看到的次數', digits: 0 } },
        formula: '從穿過非截擊區線進去到穿過線出來（線性內插）的平均；± 由每個穿越時刻的不確定度（縱向位置不確定度 ÷ 縱向速度）傳遞',
        noValueReason: '沒有進出都看到的一次' }),
      toNet: estOf(tnMed.value, tnMed.err, { level: G('toNet'), inputs: { n: { value: tnMed.n, label: '有到網前的回合', digits: 0 } },
        formula: `回合開始到第一次離非截擊區線 ${TO_NET_BAND} m 以內（停留 ≥ ${TO_NET_HOLD} 秒）的時間，中位數；± 含回合開始的不確定度${tagged ? '' : '（自動切分 ±0.5 秒）'}`,
        note: `開始時就在網前的回合 ${tn.filter(x => x.atStart).length} 個、沒有到網前 ${tn.filter(x => x.seen && x.at == null).length} 個（不算在中位數裡）。`,
        noValueReason: W.whole ? '沒有回合，算不出到網前的時間' : '沒有從後面走到網前的回合' }),
      toNetList: tn,
      dist: estOf(L.load.distance, L.distErr, { level: G('dist'), inputs: { scale: { value: L.scaleRel * 100, label: '比例尺相對不確定度', unit: '%', digits: 1 }, noise: { value: L.noiseDist, label: '雜訊造成的偏高量', unit: 'm', digits: 1 } },
        formula: '0.4 秒低通後、速度 ≥ 0.3 m/s 的位移總和（共用 externalLoad）；± ＝ 比例尺與雜訊兩部分的平方和',
        note: `含回合之間的走動。${lowNote}`, refs: REFS.load }),
      zones: L.load.zones.map((z, i) => ({ from: z.from, to: z.to, time: estOf(z.time, L.zoneErr[i], { level: G('zones'), formula: '速度落在這一區的時間；± ＝ 區間門檻依比例尺 ±1 個標準差縮放時的變化的一半', refs: REFS.load }) })),
      noise: L.load.noise,
    };
  }
  const partners = {};
  for (const team of ['Us', 'Opp']) {
    const [a, b] = result.players.filter(p => p.team === team);
    if (!a || !b) continue;
    const ps = partnerSpacing(a.samples, b.samples, W.list);
    if (!ps.n) { partners[team] = null; continue; }
    const far = (perPlayer[a.code].far ?? 0) > 0.5 || (perPlayer[b.code].far ?? 0) > 0.5;
    const n = { n: { value: ps.n, label: '兩人都有位置的時刻', digits: 0 } };
    const farNote = far ? '遠端半場：位置誤差大，間距的誤差也大。' : '';
    partners[team] = {
      n: ps.n, far,
      lateral: estOf(ps.lateral.median, ps.lateral.err, { level: G('partnerLateral'), inputs: n, formula: '同隊兩人橫向距離 |Δx| 的中位數；± ＝ 兩人橫向位置不確定度的平方和', note: `第 10–90 百分位 ${fmt(ps.lateral.p10)}–${fmt(ps.lateral.p90)} m。${farNote}` }),
      depth: estOf(ps.depth.median, ps.depth.err, { level: G('partnerDepth'), inputs: n, formula: '同隊兩人縱向落差 |Δy| 的中位數；± ＝ 兩人縱向位置不確定度的平方和', note: `第 10–90 百分位 ${fmt(ps.depth.p10)}–${fmt(ps.depth.p90)} m。${farNote}` }),
      wide: estOf(ps.wideShare.value * 100, ps.wideShare.err * 100, { level: G('partnerWide'), inputs: n, formula: `兩人距離 > ${WIDE_GAP} m（暫定）的時間比例；± ＝ 門檻前後移一個間距不確定度時比例變化的一半`, note: farNote }),
      together: estOf(ps.together.value * 100, ps.together.err * 100, { level: G('partnerTogether'), inputs: n, formula: `兩人都在非截擊區線後 ${TOGETHER_BAND} m 以內（含在區裡）的時間比例；± 同上（門檻移一個縱向位置不確定度）`, note: farNote }),
    };
  }
  const wr = workRest(W.whole ? [] : rallies, { sd: tagged ? 0 : BOUNDARY_SD });
  const wrLevel = G(tagged ? 'workRestTagged' : 'workRestAuto');
  const wrOf = (k, scale = 1, unit = '') => (wr[k] ? estOf(wr[k].value * scale, wr[k].err * scale, { level: wrLevel, inputs: { n: { value: wr.n, label: '有時間的回合', digits: 0 } },
    formula: tagged ? '人工標記的回合開始與結束時間' : '自動切分的回合邊界（每個邊界 ±0.5 秒）經誤差傳遞', note: `超過 ${MAX_REST} 秒的間隔不算休息。`, refs: REFS.time, noValueReason: '回合太少' }) : null);
  return {
    windows: W, perPlayer, partners, notes,
    workRest: { n: wr.n, meanRally: wrOf('meanRally'), meanRest: wrOf('meanRest'), ratio: wrOf('ratio'), effective: wrOf('effectiveShare', 100), density: wrOf('density') },
  };
}
const fmt = (v) => (fin(v) ? v.toFixed(1) : '—');
export { PLAYER_CODES, teamOfCode };
