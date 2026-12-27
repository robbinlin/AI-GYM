// 移動距離（每回合、每局、整場）、每局拆開的速度區間與工作／休息、每場負荷摘要（docs/badminton/SCIENCE_SPEC.md B.2、B.4）。
// 純計算，不碰 DOM，Node 可測。load.js 的 badmintonLoad 與 stats.js 的 movementStats 不改，這裡是另外加的。
// 位置來源：有 match.track.hi（細看的原始幀率腳點）而且那個回合裡有樣本就用它；沒有就退回 match.track（約每 0.24 秒一筆，± 會比較大，照算）。
// 誤差模型和既有的 dist 相同（load-core.js 的 loadWithError：0.4 秒低通、< 0.3 m/s 不計、比例尺／雜訊／平滑／取樣四項）。
//
//   distRally(match, code, rallyId, { upTo }) → { near: est, far: est|null, src, raw }
//   distGames(match, code, { upTo }) → { games:[{ game, n, dist: est }], match: est, perRallyMedian: est }
//     加總：比例尺項線性相加（同一台相機）、其餘（雜訊、平滑、取樣）平方和；只加近端時段（遠端信心低，不加總）。
//   gameSplits(match, code) → 每局的速度區間（近端）
//   workRestByGame(match) → 每局的工作／休息（load.js 的 badmintonWorkRest，回合篩成那一局）
//   loadSummary(match, o) → 每場負荷摘要的列（每格都帶等級）；不合成單一「負荷分數」
//   rpeLoad(rpe, minutes) → 自覺強度負荷（RPE × 分鐘，Foster et al. 2001）：量測（自填），主觀量表
import { loadWithError } from './load-core.js';
import { externalLoad } from '../shared/external-load.js';
import { est, gated } from '../shared/estimate.js';
import { GATES } from './gates.js';
import { BM_LOAD, BOUNDARY_SD, badmintonWorkRest, shotRateOf, countEst } from './load.js';
import { nearTeamAt, sideChangesOf } from './rules.js';
import { playersOf } from './vocab.js';
import { rallyWindows, jumpSummary } from './sci-jump.js';
import { lungeSummary, startDelaySummary, backToBaseSummary } from './sci-footwork.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
export const REFS_DIST = ['Phomsoupha & Laffaye 2015', 'Cabello Manrique & González-Badillo 2003'];
const OPTS = { zones: BM_LOAD.zones, hsr: { speed: BM_LOAD.hsr } };
const NOTE_HI = '用細看的原始幀率腳點（每秒 25–60 筆）。';
const NOTE_LO = '用自動分析的位置（約每 0.24 秒一筆、追蹤器平滑過；沒有細看），± 比較大。';
const NOTE_FAR = '這段時間在離鏡頭遠的半場：位置誤差大、距離會偏高，信心低，不列入加總。';
const MEDK = 1.25;
const missingInfo = (match) => (match.track?.load ? [] : ['自動分析的校正資訊（重新自動分析後顯示）']);

/** 一位球員在一個回合的樣本（比賽座標 { t, x, y }），依「那一刻在近端還是遠端」拆成兩條（不在的時刻放缺值，讓距離在那裡斷開）。 */
export function rallySamples(match, code, rallyId, o = {}) {
  const w = rallyWindows(match, [rallyId])[0];
  const info = match.track?.load;
  const team = code.split('_')[0];
  if (!w) return { near: [], far: [], src: null };
  const inW = (q) => q[0] >= w.a - 1e-6 && q[0] <= w.b + 1e-6 && (!fin(o.upTo) || q[0] <= o.upTo + 1e-9);
  const hi = (match.track?.hi?.players?.[code] || []).filter(inW);
  const useHi = hi.length >= 3;
  const arr = useHi ? hi : (match.track?.players?.[code] || []).filter(inW);
  const sc = sideChangesOf(match);
  const near = [], far = [];
  for (const q of arr) {
    const isNear = info ? nearTeamAt(sc, q[0], info.nearTeam) === team : true;
    const p = { t: q[0], x: q[1], y: q[2] }, gap = { t: q[0], x: null, y: null };
    near.push(isNear ? p : gap); far.push(isNear ? gap : p);
  }
  return { near, far, src: arr.length ? (useHi ? 'hi' : 'track') : null };
}
const nValid = (s) => s.filter(p => fin(p.x)).length;

function distOf(r, low, src, match, key = 'distRally') {
  const e = est(r.distance.value, r.distance.err, {
    level: 'estimate', missing: missingInfo(match),
    inputs: { sigmaK: { value: r.sigmaK, label: '比例尺相對誤差', digits: 3 }, noise: { value: r.noise ?? 0, label: '位置雜訊（m）', digits: 2 } },
    formula: 'Σ 平滑後位移（速度 ≥ 0.3 m/s）；± = √(比例尺項² + 雜訊項² + 平滑項² + 取樣項² + 靜止門檻項² + 低通抄捷徑項²)',
    note: `${src === 'hi' ? NOTE_HI : NOTE_LO}${low ? NOTE_FAR : ''}短回合（< 4 秒）的 ± 常超過 30 %，那時寫「估不準」。`, refs: REFS_DIST,
    noValueReason: '這個回合沒有位置',
  });
  if (!e.show && /Infinity/.test(e.reason)) e.reason = '估不準：這個回合幾乎沒有移動';
  if (!e.show && e.reason === '算不出誤差範圍') e.reason = '資料不足：樣本太少，估不到位置雜訊';
  if (e.show && !(r.distance.err > 0)) { e.show = false; e.reason = '資料不足：樣本太少，算不出誤差範圍'; }
  return gated(GATES, key, e);
}

/**
 * 靜止門檻項（這個檔自己加的，load-core.js 不改）：0.3 m/s 以下的慢速移動不計，模擬真值裡的慢速晃動因此被去掉、距離偏低。
 * 門檻降到三分之一（0.1 m/s）再算一次，兩者的差當成 1 個標準差，和其他四項平方和（併進 bias，加總時平方和）。
 */
export const DEADBAND_LOW = 0.1;
function withDeadband(r, samples) {
  if (!r || !fin(r.distance.err)) return r;
  const lo = externalLoad(samples, { ...OPTS, deadband: DEADBAND_LOW }).distance;
  const db = Math.abs(lo - r.distance.value);
  // 低通的「抄捷徑」：取樣密（track.hi 每秒 25 筆以上）、雜訊小時，0.4 秒低通切掉的轉彎比 load-core 的平滑項估的多。窗寬減半（0.2 秒）再算一次，差當成 1 個標準差
  const half = externalLoad(samples, { ...OPTS, smoothSec: SMOOTH_HALF }).distance;
  const sh = Math.abs(half - r.distance.value);
  const d = r.distance;
  // 一個方向的偏差（每回合都偏短）：比例尺、平滑、靜止門檻、低通抄捷徑。加總與中位數時這幾項線性相加、不除以 √N
  const systematic = (d.scale || 0) + Math.hypot(d.smooth || 0, sh) + db;
  const random = Math.hypot(d.bias || 0, d.sampling || 0);
  return { ...r, distance: { ...d, deadband: db, smoothHalf: sh, systematic, random, err: Math.hypot(d.err, db, sh) } };
}
/** 低通抄捷徑項用的半寬窗（秒）。 */
export const SMOOTH_HALF = 0.2;
/** 每回合距離（這一回合到 upTo 為止）。 */
export function distRally(match, code, rallyId, o = {}) {
  const S = rallySamples(match, code, rallyId, o);
  const info = match.track?.load;
  // 樣本太少（< 5 筆，例如回合只有一小段在近端）不算：± 會是 0 或算不出來
  const rN = nValid(S.near) >= 5 ? withDeadband(loadWithError(S.near, { sigmaK: info ? info.sigmaK.near : NaN, opts: OPTS, only: 'distance' }), S.near) : null;
  const rF = nValid(S.far) >= 5 ? withDeadband(loadWithError(S.far, { sigmaK: info ? info.sigmaK.far : NaN, opts: OPTS, only: 'distance' }), S.far) : null;
  const near = rN ? distOf(rN, false, S.src, match) : gated(GATES, 'distRally', est(null, null, { level: 'estimate', missing: missingInfo(match), noValueReason: nValid(S.far) ? '這個回合在遠端' : '這個回合沒有位置' }));
  const far = rF ? { ...distOf(rF, true, S.src, match), low: true } : null;
  return { near, far, src: S.src, raw: rN, rawFar: rF };
}

/** 加總：比例尺項線性相加、其餘平方和。items：loadWithError 的結果。 */
export function sumNear(items) {
  // 系統項（比例尺、平滑、靜止門檻、低通抄捷徑：每回合都偏同一個方向）線性相加；雜訊項與取樣項彼此獨立，平方和
  let v = 0, sys = 0, r2 = 0;
  for (const it of items) {
    const d = it.distance;
    v += d.value;
    sys += fin(d.systematic) ? d.systematic : (d.scale || 0) + (d.smooth || 0);
    r2 += fin(d.random) ? d.random ** 2 : (d.bias || 0) ** 2 + (d.sampling || 0) ** 2;
  }
  return { value: v, err: sys + Math.sqrt(r2), n: items.length };
}

/** 每局、整場的距離（只加近端時段），以及每回合距離的中位數。 */
export function distGames(match, code, o = {}) {
  const wins = rallyWindows(match, o.rallyIds);
  const per = wins.map(w => ({ w, d: distRally(match, code, w.id, o) }));
  const games = [...new Set(wins.map(w => w.r.game ?? 1))].sort((a, b) => a - b);
  const mk = (list, key, what) => {
    const items = list.map(x => x.d.raw).filter(r => r && fin(r.distance.err));
    if (!items.length) return gated(GATES, key, est(null, null, { level: 'estimate', missing: missingInfo(match), noValueReason: '沒有近端時段' }));
    const s = sumNear(items);
    return gated(GATES, key, est(s.value, s.err, { level: 'estimate', missing: missingInfo(match), formula: `Σ 每回合近端時段的距離（${what}）；系統項（比例尺、平滑、靜止門檻、低通抄捷徑）線性相加，雜訊與取樣項平方和`, note: `近端時段（${items.length} 個回合）；遠端的時段信心低、不加總。`, refs: REFS_DIST }));
  };
  const shownR = per.filter(x => x.d.near.show && x.d.raw);
  const nearVals = shownR.map(x => x.d.near);
  // 中位數的 ±：隨機的部分 ÷ √N（1.25 倍），系統的部分（每回合都偏同一個方向）不除以 √N
  const medErr = nearVals.length ? (nearVals.length > 1 ? MEDK : 1) * median(shownR.map(x => x.d.raw.distance.random ?? 0)) / Math.sqrt(nearVals.length) + median(shownR.map(x => x.d.raw.distance.systematic ?? x.d.near.err)) : NaN;
  const med = nearVals.length ? gated(GATES, 'distRally', est(median(nearVals.map(e => e.value)), medErr, { level: 'estimate', formula: '中位數（估得準的回合的近端距離）；± ＝ 1.25 × 隨機項的中位數 ÷ √N ＋ 系統項（比例尺、平滑、靜止門檻）的中位數', note: `估得準的 ${nearVals.length} 個回合（共 ${per.length} 個）。每回合都偏短一點（低通與靜止門檻），這一部分不會因為回合多而變小。` })) : gated(GATES, 'distRally', est(null, null, { level: 'estimate', missing: missingInfo(match), noValueReason: '每個回合都估不準或在遠端' }));
  return {
    perRally: per.map(x => ({ id: x.w.id, game: x.w.r.game ?? 1, ...x.d })),
    games: games.map(g => ({ game: g, n: per.filter(x => (x.w.r.game ?? 1) === g).length, dist: mk(per.filter(x => (x.w.r.game ?? 1) === g), 'distGame', `第 ${g} 局`) })),
    match: mk(per, 'distMatch', '整場'), perRallyMedian: med,
  };
}

/** 每局的速度區間（近端）：每一局的近端樣本串起來（回合之間斷開）算一次。 */
export function gameSplits(match, code) {
  const info = match.track?.load;
  const wins = rallyWindows(match);
  const games = [...new Set(wins.map(w => w.r.game ?? 1))].sort((a, b) => a - b);
  return games.map(g => {
    const s = [];
    for (const w of wins.filter(x => (x.r.game ?? 1) === g)) { const S = rallySamples(match, code, w.id); s.push(...S.near, { t: (S.near.at(-1)?.t ?? w.b) + 1e-3, x: null, y: null }); }
    if (nValid(s) < 2) return { game: g, zones: [] };
    const r = loadWithError(s, { sigmaK: info ? info.sigmaK.near : NaN, opts: OPTS });
    return { game: g, zones: r.zones.map(z => ({ from: z.from, to: z.to, time: gated(GATES, 'zones', est(z.time.value, z.time.err, { level: 'estimate', missing: missingInfo(match) })), distance: gated(GATES, 'zones', est(z.distance.value, z.distance.err, { level: 'estimate', missing: missingInfo(match) })) })) };
  });
}

/** 每局的工作／休息（load.js 的 badmintonWorkRest，只選那一局的回合；局間休息本來就不算）。 */
export function workRestByGame(match) {
  const games = [...new Set((match.rallies || []).map(r => r.game ?? 1))].sort((a, b) => a - b);
  return games.map(g => ({ game: g, wr: badmintonWorkRest(match, new Set(match.rallies.filter(r => (r.game ?? 1) === g).map(r => r.id))) }));
}

/** 自覺強度負荷（Foster et al. 2001）：RPE（0–10）× 時間（分鐘）。使用者自填＝量測，但是主觀量表、不是影片算的。 */
export function rpeLoad(rpe, minutes) {
  const ok = fin(rpe) && rpe >= 0 && rpe <= 10 && fin(minutes) && minutes > 0;
  return gated(GATES, 'rpeLoad', est(ok ? rpe * minutes : null, 0, {
    level: 'measure', missing: ok ? [] : ['自覺強度（RPE 0–10）與時間（分鐘）'],
    formula: 'RPE × 分鐘（AU）', note: '主觀量表（使用者自填），不是影片算的。', refs: ['Foster et al. 2001'],
  }));
}

/** 這場的近端球員代碼（有近端位置或細看事件的）。 */
export function nearCodes(match) {
  const disc = match.meta.discipline;
  const all = ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => `${team}_${p}`));
  return all.filter(c => (match.track?.players?.[c] && match.track?.load) || (match.sci?.meta?.coverage?.[c] || []).length);
}

/**
 * 每場負荷摘要。o：{ rpe, minutes, bodyMass:{ 代碼: kg } }。回傳 { rows:[{ key, label, cells:[{ code|null, value: est, unit, digits, sub? }], note }], players }。
 * 每格都帶等級（est 的 level）；自動未確認的回合時間與拍數是建議值。
 */
export function loadSummary(match, o = {}) {
  const wr = badmintonWorkRest(match);
  const wins = rallyWindows(match);
  const sr = shotRateOf(match);
  const auto = (match.rallies || []).some(r => r.auto || r.shots.some(s => s.auto));
  const nShots = (match.rallies || []).reduce((a, r) => a + r.shots.length, 0);
  const tag = auto ? '（自動，建議）' : '';
  const meas = (v, note) => est(v, 0, { level: 'measure', note });
  const span = wins.length ? wins.at(-1).b - wins[0].a : null;
  // 自動、未確認的回合邊界：總時間是估計 ±（兩個邊界各 ± BOUNDARY_SD）；回合數、拍數沒有誤差模型，標「自動，未確認」（不是量測）
  const autoFirst = wins.length && !!wins[0].r.auto, autoLast = wins.length && !!wins.at(-1).r.auto;
  const spanEst = autoFirst || autoLast ? est(span, Math.hypot(autoFirst ? BOUNDARY_SD : 0, autoLast ? BOUNDARY_SD : 0), { level: 'estimate', note: `自動分析找的回合邊界（每個 ± ${BOUNDARY_SD} 秒）` }) : meas(span, '影片上的時間');
  const rows = [
    { key: 'time', label: '總時間（第一回合開始到最後一回合結束）', cells: [{ value: spanEst, unit: '秒', digits: 0 }] },
    { key: 'work', label: `有效比賽時間${tag}`, cells: [{ value: wr.work, unit: '秒', digits: 0 }] },
    { key: 'ratio', label: `工作：休息${tag}`, cells: [{ value: wr.ratio, unit: '', digits: 2 }] },
    { key: 'density', label: `回合密度${tag}`, cells: [{ value: wr.density, unit: '回合／分鐘', digits: 2 }] },
    { key: 'rallies', label: `回合數${tag}`, cells: [{ value: meas((match.rallies || []).length, auto ? '自動分析找到的回合（建議）' : '人工標記'), unit: '', digits: 0, suggested: auto }] },
    { key: 'shots', label: `總拍數${tag}`, cells: [{ value: meas(nShots, auto ? '自動分析的拍數（建議）' : '人工標記'), unit: '', digits: 0, suggested: auto }] },
    { key: 'shotRate', label: `擊球頻率（回合內）${tag}`, cells: [{ value: sr.value, unit: '拍／秒', digits: 2 }] },
  ];
  const codes = nearCodes(match);
  const examinedOf = (c) => (match.sci?.meta?.coverage?.[c] || []).length > 0 || (match.sci?.jumps || []).some(e => e.player === c);
  for (const c of codes) {
    const D = distGames(match, c);
    const J = jumpSummary(match, c, { bodyMassKg: o.bodyMass?.[c] });
    const L = lungeSummary(match, c);
    const S = startDelaySummary(match, c);
    const B = backToBaseSummary(match, c);
    rows.push(
      { key: `dist:${c}`, code: c, label: '移動距離（近端時段，整場）', cells: [{ code: c, value: D.match, unit: 'm', digits: 0 }] },
      ...D.games.map(g => ({ key: `distG${g.game}:${c}`, code: c, label: `　第 ${g.game} 局`, cells: [{ code: c, value: g.dist, unit: 'm', digits: 0 }] })),
      { key: `distR:${c}`, code: c, label: '　每回合（中位數）', cells: [{ code: c, value: D.perRallyMedian, unit: 'm', digits: 1 }] },
      // 姿勢類（起跳、跨步、啟動）只給細看過的近端球員；遠端或沒看過的不列（不寫 0、不寫「資料不足」）
      ...(examinedOf(c) ? [
        { key: `jumps:${c}`, code: c, label: '起跳次數（已確認，下限）', cells: [{ code: c, value: J.count, unit: '次', digits: 0 }] },
        { key: `jsm:${c}`, code: c, label: '　其中起跳殺球', cells: [{ code: c, value: J.smash, unit: '次', digits: 0 }] },
        { key: `jh:${c}`, code: c, label: '　跳躍高度（中位數）', cells: [{ code: c, value: J.median, unit: 'cm', digits: 0, scale: 100 }] },
        { key: `jmax:${c}`, code: c, label: '　跳躍高度（最高）', cells: [{ code: c, value: J.max, unit: 'cm', digits: 0, scale: 100 }] },
        { key: `lunge:${c}`, code: c, label: '跨步次數（已確認，下限；前場）', cells: [{ code: c, value: L.count, unit: '次', digits: 0 }, { code: c, value: L.front, unit: '次', digits: 0 }] },
        { key: `start:${c}`, code: c, label: '啟動延遲（中位數）', cells: [{ code: c, value: S.value, unit: '秒', digits: 2 }] },
      ] : []),
      { key: `base:${c}`, code: c, label: '回位比例（對方擊球時離中心 ≤ 1.0 m）', cells: [{ code: c, value: B.ratio, unit: '', digits: 2 }] },
    );
  }
  rows.push({ key: 'rpe', label: '自覺強度負荷（選填，主觀量表，不是影片算的）', cells: [{ value: rpeLoad(o.rpe, o.minutes), unit: 'AU', digits: 0 }] });
  return { rows, players: codes, note: '每一格都標了等級（量測／估計 ±）；不合成單一的「負荷分數」：沒有依據把距離、跳躍、跨步加權成一個數。' };
}
export { countEst };
