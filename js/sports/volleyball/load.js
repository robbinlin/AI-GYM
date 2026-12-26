// 排球的外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.4）。純計算，不碰 DOM，Node 可測。
// 資料來源：分析結果裡每一條顯示中的追蹤的「原始地面量測」（腳點投影，tr.meas；沒有時用平滑後的軌跡），回合（res.rallies）。
// 計算用 js/sports/shared/external-load.js；誤差模型在 load-core.js；每一項的等級由 gates.js 的閘門表決定上限。
//
//   volleyballLoad(res, { zones, hsr, confirmed }) → {
//     players: [{ id, team, name, side: 'near'|'far'|'mid', low（信心低）, lowWhy[], inTotal, n,
//                 dist: est, hsr: est, zones: [{ from, to, time: est, distance: est }], noise, flags }],
//     teams: { A: { dist: est, n, excluded }, B: … },
//     workRest: { work: est, rest: est, ratio: est, effectiveShare: est, density: est, n, untimed, confirmed, total, level },
//     touches: { [id]: 次數 }（既有的事件；草稿）,
//     opts: { zones, hsr }, sigmaK(全場的中位數), camera: { side }
//   }
// 遠端的規則（規格 B.4、平台 14.3）：
//   - 球員大部分時間在離相機遠的那個半場（兩個半場到相機的距離差 > FAR_MARGIN）→ side 'far'
//   - 校正判定 poor、或 externalLoad 回報 'noisy'（位置雜訊估計 > 0.15 m：站著不動也會累積距離）→ 信心低
//   - 遠端或信心低：距離照樣是估計，但標信心低、不列入全隊加總；遠端的高速移動次數隱藏（gates.hsrFar）
import { loadWithError, sumDistance } from './load-core.js';
import { temporalLoad } from '../shared/external-load.js';
import { est as est0, gated, propagate } from '../shared/estimate.js';

/** est 的包裝：數值是 0 而 ± 不是 0 時，30 % 的規則算出「±Infinity %」，原因改寫成白話（數字照樣不顯示）。 */
function est(value, err, o) {
  const e = est0(value, err, o);
  if (!e.show && /Infinity/.test(e.reason)) e.reason = `估不準：數值幾乎是 0（± ${Number(err).toFixed(1)}）`;
  return e;
}
import { GATES } from './gates.js';
import { HALF_LEN } from './court.js';

export { GATES };

export const VB_LOAD = { zones: [1.0, 2.5, 4.0], hsr: 4.0 };
/** 兩個半場的中心到相機的地面距離差超過這個（公尺）才分近端／遠端（側面機位兩邊差不多遠：都算「中間」）。 */
export const FAR_MARGIN = 2;
/** 自動回合邊界的不確定度（秒，1 個標準差；規格 B.4「回合邊界約 ±0.5 秒」）。 */
export const BOUNDARY_SD = 0.5;
export const REFS = { load: ['團隊運動外部負荷的通用做法（0.4 秒低通、0.3 m/s 不計）'], zones: ['速度區間沒有排球的共識，門檻暫定'], workRest: ['計時動作分析的標準描述量'] };

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

/** 回合的鍵（確認狀態用；第一個觸球的 key，沒有時用開始時刻）。 */
export const rallyKey = (r) => (r?.eventKeys?.length ? String(r.eventKeys[0]) : `t${fin(r?.start) ? r.start.toFixed(2) : '?'}`);

/**
 * 回合內容的指紋：開始、結束、得分方、結束原因，以及每一個觸球（key、類型、隊、觸球者）。
 * 確認時把指紋一起存（opts.confirmed = { 回合鍵: 指紋 }）；之後任何修正讓這個回合的內容變了（類型重判、觸球被刪、邊界改了…），
 * 指紋就對不上，回合回到「未確認」並提示「內容已變，請重新確認」。
 */
export function rallyFingerprint(res, r) {
  const f2 = (v) => (fin(v) ? v.toFixed(2) : '?');
  const ev = (res?.events || []).filter(e => e.rally === r.index && e.kind !== 'entry' && e.type !== 'entry').sort((a, b) => a.t - b.t)
    .map(e => `${e.key}:${e.type}:${e.team ?? '-'}:${e.player ?? '-'}`);
  return [f2(r.start), f2(r.end), r.inProgress ? 'p' : '', r.winner ?? '-', r.endReason ?? '-', ...ev].join('|');
}

/**
 * 確認狀態。stored：opts.confirmed（{ 回合鍵: 指紋 }；舊版存的是鍵的陣列，沒有指紋，一律當成「內容已變」）。
 * 回傳 { sure: Set（確認而且內容沒變）, changed: Set（確認過、但內容已經變了） }。
 */
export function confirmState(res, stored) {
  const sure = new Set(), changed = new Set();
  const map = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null;
  const legacy = Array.isArray(stored) ? new Set(stored.map(String)) : null;
  for (const r of res?.rallies || []) {
    const k = rallyKey(r);
    if (map && Object.prototype.hasOwnProperty.call(map, k)) (map[k] === rallyFingerprint(res, r) ? sure : changed).add(k);
    else if (legacy?.has(k)) changed.add(k);
  }
  return { sure, changed };
}

/** 一條追蹤的地面樣本 [{ t, x, y }]：優先用原始量測（腳點投影）；落在 holes（和別人重疊被剪掉的區段）裡的當成缺。 */
export function trackSamples(tr) {
  const holes = tr.holes || [];
  const inHole = (t) => holes.some(h => t > h[0] && t < h[1]);
  let out;
  if (Array.isArray(tr.meas) && tr.meas.length) out = tr.meas.filter(m => m && fin(m.t) && m.z).map(m => ({ t: m.t, x: m.z[0], y: m.z[1] }));
  else out = Array.from({ length: tr.n || 0 }, (_, i) => ({ t: tr.t[i], x: tr.x[i], y: tr.y[i] }));
  out.sort((a, b) => a.t - b.t);
  return out.map(p => (inHole(p.t) ? { t: p.t, x: null, y: null } : p));
}

/** 相機在地面上的位置離兩個半場中心多遠 → 哪一個半場是遠端（'A'／'B'／null＝差不多遠）。 */
export function farHalf(cam) {
  const C = cam?.C;
  if (!C || !fin(C[0]) || !fin(C[1])) return null;
  const dA = Math.hypot(C[0] + HALF_LEN / 2, C[1]), dB = Math.hypot(C[0] - HALF_LEN / 2, C[1]);
  if (Math.abs(dA - dB) <= FAR_MARGIN) return null;
  return dA > dB ? 'A' : 'B';
}

/**
 * 相對比例尺誤差 σk（在地面位置 p）：相機位置的不確定（sigmaC ÷ 相機到 p 的距離）與重投影誤差（rmsPx × 每像素公尺數 ÷ 球場長 18 m）的平方和。
 * 兩項都算不出來時回傳 NaN。
 */
export function scaleSigma(cam, p) {
  if (!cam || !p) return NaN;
  const C = cam.C;
  const d = C ? Math.hypot(C[0] - p[0], C[1] - p[1], C[2]) : NaN;
  const a = fin(cam.sigmaC) && d > 0 ? cam.sigmaC / d : NaN;
  let b = NaN;
  if (typeof cam.groundSigma === 'function' && fin(cam.rmsPx)) { const g = cam.groundSigma(p[0], p[1]); if (g && fin(g.major)) b = cam.rmsPx * g.major / (2 * HALF_LEN); }
  if (!fin(a) && !fin(b)) return NaN;
  return Math.hypot(fin(a) ? a : 0, fin(b) ? b : 0);
}

const NOTE_DIST = '由地面追蹤（腳點）算的移動距離：0.4 秒低通、速度低於 0.3 m/s 的不計。跳起來時腳點會往遠處滑，可能偏高。± 由校正的比例尺誤差、位置雜訊（站著不動也會被算出的距離；相鄰格的誤差相關時用一階自迴歸近似）、低通削掉的與取樣抄捷徑少算的距離合成。';
const NOTE_FAR = '這位球員在離鏡頭遠的半場，或位置雜訊、校正誤差偏大：位置誤差可到 1 m 以上，距離會偏高，信心低，不列入全隊加總。';

function distEst(r, low) {
  return noErrReason(est(r.distance.value, r.distance.err, {
    level: 'estimate', inputs: { sigmaK: { value: r.sigmaK, label: '比例尺相對誤差', digits: 3 }, noise: { value: r.noise ?? 0, label: '位置雜訊（m）', digits: 2 } },
    formula: 'Σ 平滑後位移（速度 ≥ 0.3 m/s）；± = √(比例尺項² + 雜訊項² + 平滑項² + 取樣項²)', note: low ? `${NOTE_DIST}${NOTE_FAR}` : NOTE_DIST, refs: REFS.load,
    missing: fin(r.sigmaK) ? [] : ['校正資料'],
  }));
}
/** 估不到誤差（樣本太少、估不到位置雜訊）時的白話原因。 */
export function noErrReason(e) {
  if (!e.show && e.reason === '算不出誤差範圍') e.reason = '資料不足：樣本太少，估不到位置雜訊，算不出誤差範圍';
  return e;
}

/** 次數的估計值：0 次而 ± 不是 0 時，30 % 的規則算不出比例，原因改寫成白話（不顯示數字）。 */
export function countEst(value, err, o) {
  const e = est(value, err, o);
  if (!e.show && value === 0 && fin(err) && err > 0 && !e.missing.length) e.reason = `這支影片估不準：次數太少（± ${err.toFixed(1)} 次）`;
  return e;
}

/** 排球的外部負荷。見檔頭。 */
export function volleyballLoad(res, o = {}) {
  const zones = Array.isArray(o.zones) && o.zones.length ? o.zones.slice().sort((a, b) => a - b) : VB_LOAD.zones;
  const hsrSpeed = fin(o.hsr) ? o.hsr : VB_LOAD.hsr;
  const opts = { zones, hsr: { speed: hsrSpeed } };
  const cam = res?.calib || null;
  const far = farHalf(cam);
  const poorCalib = res?.quality?.calibQuality === 'poor';
  const players = [];
  const raw = [];
  for (const tr of res?.tracks || []) {
    if (!tr.visible) continue;
    const samples = trackSamples(tr);
    const xs = samples.filter(p => fin(p.x)).map(p => p.x), ys = samples.filter(p => fin(p.y)).map(p => p.y);
    const mx = median(xs), my = median(ys);
    const sigmaK = mx != null ? scaleSigma(cam, [mx, my]) : NaN;
    const r = loadWithError(samples, { sigmaK, opts });
    const half = mx == null ? null : mx < 0 ? 'A' : 'B';
    const side = far == null || half == null ? 'mid' : half === far ? 'far' : 'near';
    const lowWhy = [];
    if (side === 'far') lowWhy.push('在離鏡頭遠的半場');
    if (r.flags.includes('noisy')) lowWhy.push(`位置雜訊約 ${(r.noise ?? 0).toFixed(2)} m（超過 0.15 m，站著不動也會累積距離）`);
    if (poorCalib) lowWhy.push('校正誤差偏大');
    if (r.flags.includes('noData')) lowWhy.push('沒有足夠的位置樣本');
    if (r.flags.includes('correlated')) lowWhy.push(`位置誤差在相鄰格之間相關（相關係數約 ${(r.rho ?? 0).toFixed(2)}；偵測框會偏一陣子），± 只是近似`);
    if (r.flags.includes('noNoise')) lowWhy.push('樣本太少，估不到位置雜訊');
    const low = lowWhy.length > 0;
    const dist = gated(GATES, 'dist', distEst(r, low));
    const hsrKey = side === 'far' || low ? 'hsrFar' : 'hsr';
    const hsr = gated(GATES, hsrKey, countEst(r.hsr.value, r.hsr.err, {
      level: 'estimate', formula: `速度 ≥ ${hsrSpeed} m/s 持續 ≥ 0.3 秒算一次；± 由速度門檻與持續時間的不確定算出`,
      inputs: { thr: { value: hsrSpeed, label: '門檻（m/s）', digits: 1 } }, note: '門檻暫定；排球沒有高速移動的共識切法。', refs: REFS.zones, missing: fin(r.sigmaK) ? [] : ['校正資料'],
    }));
    const zs = r.zones.map(z => ({
      from: z.from, to: z.to,
      time: gated(GATES, 'zones', est(z.time.value, z.time.err, { level: 'estimate', missing: fin(r.sigmaK) ? [] : ['校正資料'], note: '這一區的時間；± 由比例尺誤差算出' })),
      distance: gated(GATES, 'zones', est(z.distance.value, z.distance.err, { level: 'estimate', missing: fin(r.sigmaK) ? [] : ['校正資料'], note: '這一區的距離；± 由比例尺誤差與位置雜訊算出' })),
    }));
    const inTotal = !low && side !== 'far' && dist.show;
    players.push({ id: tr.id, team: tr.team, name: tr.name || '', side, low, lowWhy, inTotal, n: r.L.n, dist, hsr, zones: zs, noise: r.noise, flags: r.flags, sigmaK });
    raw.push({ id: tr.id, team: tr.team, r, inTotal });
  }
  const teams = {};
  for (const team of ['A', 'B']) {
    const mine = raw.filter(x => x.team === team);
    const inc = mine.filter(x => x.inTotal);
    const s = sumDistance(inc.map(x => x.r));
    teams[team] = {
      n: inc.length, excluded: mine.length - inc.length,
      dist: inc.length ? gated(GATES, 'dist', est(s.value, s.err, { level: 'estimate', formula: 'Σ 近端、信心不低的球員；比例尺項、平滑項、取樣項相加，雜訊項平方和', note: '遠端、信心低的球員不列入。' })) : est(null, null, { level: 'estimate', noValueReason: '沒有可以加總的近端球員' }),
    };
  }
  const touches = {};
  for (const e of res?.events || []) if (e.kind !== 'entry' && e.type !== 'entry' && e.player != null) touches[e.player] = (touches[e.player] || 0) + 1;
  return {
    players, teams, workRest: volleyballWorkRest(res, o.confirmed), touches,
    opts: { zones, hsr: hsrSpeed }, sigmaK: median(players.map(p => p.sigmaK)), camera: { far },
  };
}

/**
 * 回合的工作／休息（規格 B.4 workRest）。回合在片段開始時已經在進行（沒看到發球）的沒有開始時間；
 * 片段結束時還在進行的沒有結束時間 → 這兩種都不算（不當成 0 秒，前後的休息也不算）。
 * confirmed：已人工確認的回合鍵（Set 或陣列）。全部確認：量測；有未確認的：估計，每個未確認的邊界 ± BOUNDARY_SD 秒（propagate）。
 */
export function volleyballWorkRest(res, confirmed) {
  const conf = confirmed instanceof Set ? confirmed : new Set(confirmed || []);
  const list = (res?.rallies || []).map(r => ({
    tStart: r.inProgress ? null : r.start, tEnd: r.endReason === 'clip_end' ? null : r.end, sure: conf.has(rallyKey(r)),
  }));
  const T = temporalLoad(list);
  // 沒有東西可以算的不顯示成 0：沒有有時間的回合→工作不算；沒有回合間休息→休息不算；少於 2 個有時間的回合→有效比例與密度不算
  if (T.n === 0) T.work = null;
  if (!T.rests.length) T.rest = null;
  if (T.n < 2) { T.effectiveShare = null; T.density = null; }
  const nConf = list.filter(x => x.sure).length;
  const allSure = list.length > 0 && nConf === list.length;
  // 誤差傳遞：每個未確認回合的開始與結束時間各是一個輸入（σ = BOUNDARY_SD）
  const inputs = [];
  list.forEach((x, i) => {
    if (fin(x.tStart)) inputs.push({ i, k: 'tStart', value: x.tStart, sd: x.sure ? 0 : BOUNDARY_SD });
    if (fin(x.tEnd)) inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: x.sure ? 0 : BOUNDARY_SD });
  });
  const rebuild = (vals) => { const l = list.map(x => ({ tStart: x.tStart, tEnd: x.tEnd })); inputs.forEach((p, j) => { l[p.i][p.k] = vals[j]; }); return temporalLoad(l); };
  const prop = (key) => propagate((...vals) => { const v = rebuild(vals)[key]; return fin(v) ? v : NaN; }, inputs.map(p => ({ value: p.value, sd: p.sd })));
  const level = allSure ? 'measure' : 'estimate';
  const note = (allSure ? '回合邊界都經過人工確認。' : `有 ${list.length - nConf} 個回合的邊界是自動判斷、還沒確認（每個邊界 ± ${BOUNDARY_SD} 秒）。`)
    + (T.untimed ? `有 ${T.untimed} 個回合沒有完整的時間：不當成 0 秒，但它在比賽時間的範圍裡，有效比賽時間比例會偏低。` : '');
  const mk = (key, formula, why) => {
    const p = fin(T[key]) ? prop(key) : { err: NaN };
    return gated(GATES, 'workRest', est(T[key], level === 'measure' ? 0 : p.err, { level, formula, note, refs: REFS.workRest, noValueReason: why }));
  };
  const few = '資料不足：要至少 2 個有完整時間的回合';
  return {
    n: T.n, untimed: T.untimed, total: list.length, confirmed: nConf, level,
    work: mk('work', 'Σ 回合時間', '資料不足：沒有開始與結束都看得到的回合'), rest: mk('rest', 'Σ 相鄰回合之間的休息', '資料不足：沒有兩個相鄰、都有時間的回合'), ratio: mk('ratio', '工作 ÷ 休息', '資料不足：沒有回合間休息'),
    effectiveShare: mk('effectiveShare', '工作 ÷（第一回合開始到最後回合結束）', few), density: mk('density', '回合數 ÷ 分鐘', few),
    meanRally: T.meanRally, meanRest: T.meanRest,
  };
}

/**
 * 跳躍次數（規格 B.4 jumpCount；閘門隱藏，只有介面與合成測試）。lift：[{ t, h }]，h＝腳離地高度（公尺，需要每位球員的離地偵測；目前沒有）。
 * h ≥ minLift 持續 ≥ minSec 算一次。回傳次數；資料不夠回傳 null。
 */
export function countJumps(lift, { minLift = 0.15, minSec = 0.2 } = {}) {
  const s = (lift || []).filter(p => p && fin(p.t) && fin(p.h)).sort((a, b) => a.t - b.t);
  if (s.length < 3) return null;
  let n = 0, start = null, last = null;
  for (const p of s) {
    if (p.h >= minLift) { if (start == null) start = p.t; last = p.t; }
    else if (start != null) { if (last - start >= minSec - 1e-9) n++; start = null; }
  }
  if (start != null && last - start >= minSec - 1e-9) n++;
  return n;
}
