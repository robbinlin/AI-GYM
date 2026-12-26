// 羽球的外部負荷（docs/SPORTS_SCIENCE_SPEC.md B.5、A.4）。純計算，不碰 DOM，Node 可測。
// 資料來源：自動分析的 match.track（主機位、信心高的樣本，比賽座標：我方 y<0），回合（match.rallies）。人工標記而沒有自動分析的比賽只有時間類指標。
// 計算用 js/sports/shared/external-load.js；誤差模型在 load-core.js（和排球逐字相同）；等級上限在 gates.js。
// stats.js 的 movementStats 不改、舊的「移動」表照舊；這裡是另外一組有誤差標示的估計值。
//
// 近端／遠端：track.load = { nearTeam（影片開始時靠近鏡頭的隊）, sigmaK: { near, far }（兩個半場的相對比例尺誤差）}，
//   自動分析接受結果時由介面依校正的相機寫進紀錄（trackLoadInfo）。舊紀錄沒有這一項時距離類顯示「重新自動分析後顯示」。
//   每一刻用 meta.sideChanges 推當時的近端（rules.js 的 nearTeamAt）。每位球員的樣本依「那一刻他在近端還是遠端」拆成兩段各自算：
//   遠端那段是估計但信心低、不列入全隊加總；遠端的高速移動不顯示。
//
//   badmintonLoad(match, { zones, hsr, rallyIds, upTo }) → { players: [...], teams, workRest, shotRate, partner, has, info, opts }
//   trackLoadInfo(cam, nearTeam) → track.load
import { loadWithError, sumDistance } from './load-core.js';
import { temporalLoad, pairSpacing } from '../shared/external-load.js';
import { est as est0, gated, propagate } from '../shared/estimate.js';

/** est 的包裝：數值是 0 而 ± 不是 0 時，30 % 的規則算出「±Infinity %」，原因改寫成白話（數字照樣不顯示）。 */
function est(value, err, o) {
  const e = est0(value, err, o);
  if (!e.show && /Infinity/.test(e.reason)) e.reason = `估不準：數值幾乎是 0（± ${Number(err).toFixed(1)}）`;
  return e;
}
import { GATES } from './gates.js';
import { COURT } from './replay.js';
import { nearTeamAt, sideChangesOf, isEdited } from './rules.js';
import { playersOf, isDoubles } from './vocab.js';
import { rallyStartTime, rallyEndTime } from './stats.js';
import { TRACK_SIGMA_K_MAX } from './model.js';

export { GATES };
export const BM_LOAD = { zones: [1.0, 2.0, 3.5], hsr: 3.5 };
/** 自動回合邊界的不確定度（秒，1 個標準差；規格 B.4／B.5「回合邊界約 ±0.5 秒」）。 */
export const BOUNDARY_SD = 0.5;
export const REFS = { load: ['Phomsoupha & Laffaye 2015（羽球比賽特性回顧）'], time: ['Cabello Manrique & González-Badillo 2003', 'Abián-Vicén et al. 2013'] };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
const NOTE_DIST = '由自動分析的地面位置（腳點，約每 0.24 秒一筆、只有主機位與信心高的樣本）算的移動距離：0.4 秒低通、速度低於 0.3 m/s 的不計，只算回合進行中。± 由校正的比例尺誤差、位置雜訊、低通與稀疏取樣少算的距離合成；在模擬比賽的真的自動分析上，數字比真值低 3–9 %（± 有涵蓋）。同隊兩人的身分可能對調，所以個人的數字要搭配身分檢查。';
const NOTE_FAR = '這段時間在離鏡頭遠的半場：位置誤差大、距離會偏高，信心低，不列入全隊加總。';

/**
 * 寫進 track.load 的資訊：相對比例尺誤差（相機位置的不確定 ÷ 相機到半場中心的距離，與重投影誤差 × 每像素公尺數 ÷ 球場長 13.4 m 的平方和）。
 * 球場座標裡近端是 y < 0。cam：校正的相機（calibrateBadminton）。算不出來、或任一半場 ≥ TRACK_SIGMA_K_MAX（0.5）時回傳 null。
 */
export function trackLoadInfo(cam, nearTeam = 'Us') {
  if (!cam?.C) return null;
  const sig = (p) => {
    const d = Math.hypot(cam.C[0] - p[0], cam.C[1] - p[1], cam.C[2]);
    const a = fin(cam.sigmaC) && d > 0 ? cam.sigmaC / d : NaN;
    let b = NaN;
    if (typeof cam.groundSigma === 'function' && fin(cam.rmsPx)) { const g = cam.groundSigma(p[0], p[1]); if (g && fin(g.major)) b = cam.rmsPx * g.major / COURT.length; }
    if (!fin(a) && !fin(b)) return NaN;
    return Math.hypot(fin(a) ? a : 0, fin(b) ? b : 0);
  };
  const near = sig([0, -COURT.halfLength / 2]), far = sig([0, COURT.halfLength / 2]);
  // 太大的（只用四個點在遠的半場校正時可能 > 1）不存：± 一定超過 30 %，數字本來就不會顯示；也和 validateMatch 的上限一致
  if (!fin(near) || !fin(far) || near >= TRACK_SIGMA_K_MAX || far >= TRACK_SIGMA_K_MAX) return null;
  return { nearTeam: nearTeam === 'Opp' ? 'Opp' : 'Us', sigmaK: { near: +near.toFixed(5), far: +far.toFixed(5) } };
}

/** 回合的時間窗（開始、結束都有的）：有 tStart／tEnd 就用（回合邊界），沒有時用第一拍與最後一拍（stats.js 的規則）。 */
function windows(match, want) {
  return (match.rallies || []).map((r, i) => ({ r, i, a: fin(r.tStart) ? r.tStart : rallyStartTime(r), b: rallyEndTime(r) }))
    .filter(x => (!want || want.has(x.r.id)) && fin(x.a) && fin(x.b) && x.b > x.a);
}

/**
 * 一位球員的樣本，依「那一刻在近端還是遠端」拆成兩條（不在的時刻放缺值，讓 externalLoad 在那裡斷開）。
 * 只留回合進行中的樣本（upTo：只到這一刻）。
 */
export function splitSamples(match, code, o = {}) {
  const arr = match.track?.players?.[code] || [];
  const team = code.split('_')[0];
  const info = match.track?.load;
  const sc = sideChangesOf(match);
  const wins = o.wins || windows(match, o.want);
  const inWin = (t) => wins.some(w => t >= w.a - 1e-6 && t <= w.b + 1e-6);
  const near = [], far = [];
  for (const q of arr) {
    const t = q[0];
    if (!fin(t) || (fin(o.upTo) && t > o.upTo + 1e-9)) continue;
    const ok = inWin(t);
    const isNear = info ? nearTeamAt(sc, t, info.nearTeam) === team : true;
    const p = { t, x: q[1], y: q[2] }, gap = { t, x: null, y: null };
    near.push(ok && isNear ? p : gap); far.push(ok && !isNear ? p : gap);
  }
  return { near, far, team };
}
const nValid = (s) => s.filter(p => fin(p.x)).length;

function distEst(r, low, info) {
  const e = est(r.distance.value, r.distance.err, {
    level: 'estimate', inputs: { sigmaK: { value: r.sigmaK, label: '比例尺相對誤差', digits: 3 }, noise: { value: r.noise ?? 0, label: '位置雜訊（m）', digits: 2 } },
    formula: 'Σ 平滑後位移（速度 ≥ 0.3 m/s）；± = √(比例尺項² + 雜訊項² + 平滑項² + 取樣項²)', note: low ? `${NOTE_DIST}${NOTE_FAR}` : NOTE_DIST, refs: REFS.load,
    missing: info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'],
  });
  if (!e.show && e.reason === '算不出誤差範圍') e.reason = '資料不足：樣本太少，估不到位置雜訊，算不出誤差範圍';
  return e;
}
/** 次數的估計值：0 次而 ± 不是 0 時改寫原因（30 % 的規則算不出比例）。 */
export function countEst(value, err, o) {
  const e = est(value, err, o);
  if (!e.show && value === 0 && fin(err) && err > 0 && !e.missing.length) e.reason = `估不準：次數太少（± ${err.toFixed(1)} 次）`;
  return e;
}
/** 比例 a ÷ n（n 是確切的次數）：誤差 = a 的誤差 ÷ n。 */
const perEst = (d, n, key, note) => gated(GATES, key, est(n > 0 && fin(d.value) ? d.value / n : null, n > 0 && fin(d.err) ? d.err / n : NaN, { level: 'estimate', note, missing: d.missing, noValueReason: '沒有可以算的回合' }));

/** 涵蓋面積（95 % 橢圓）與它的 ±：比例尺讓面積變 (1±σk)² 倍；位置雜訊讓每個方向的變異數多 σ²（偏大的幅度）。 */
export function coverWithError(samples, sigmaK, noise, p = 0.95) {
  const s = samples.filter(q => fin(q.x) && fin(q.y));
  if (s.length < 5) return { value: null, err: NaN };
  const mx = s.reduce((a, q) => a + q.x, 0) / s.length, my = s.reduce((a, q) => a + q.y, 0) / s.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const q of s) { sxx += (q.x - mx) ** 2; syy += (q.y - my) ** 2; sxy += (q.x - mx) * (q.y - my); }
  const k = s.length - 1; sxx /= k; syy /= k; sxy /= k;
  const area = (a, b, c) => Math.PI * (-2 * Math.log(1 - p)) * Math.sqrt(Math.max(0, a * b - c * c));
  const A = area(sxx, syy, sxy);
  const n2 = fin(noise) ? noise * noise : 0;
  const noiseTerm = Math.max(0, A - area(Math.max(0, sxx - n2), Math.max(0, syy - n2), sxy));
  const scaleTerm = fin(sigmaK) ? propagate(({ u }) => A * u * u, { u: { value: 1, sd: sigmaK } }).err : NaN;
  return { value: A, err: Math.hypot(scaleTerm, noiseTerm) };
}

/** 羽球的外部負荷。見檔頭。 */
export function badmintonLoad(match, o = {}) {
  const zones = Array.isArray(o.zones) && o.zones.length ? o.zones.slice().sort((a, b) => a - b) : BM_LOAD.zones;
  const hsrSpeed = fin(o.hsr) ? o.hsr : BM_LOAD.hsr;
  const opts = { zones, hsr: { speed: hsrSpeed } };
  const info = match.track?.load || null;
  const want = o.rallyIds ? new Set(o.rallyIds) : null;
  const wins = windows(match, want);
  const disc = match.meta?.discipline;
  const codes = ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => `${team}_${p}`));
  const sc = sideChangesOf(match);
  const nearOfWin = (w) => (info ? nearTeamAt(sc, (w.a + w.b) / 2, info.nearTeam) : null);
  const players = [];
  const has = !!match.track?.players && Object.keys(match.track.players).length > 0;
  const raw = [];
  if (has) {
    for (const code of codes) {
      if (!match.track.players[code]) continue;
      const { near, far, team } = splitSamples(match, code, { wins, upTo: o.upTo });
      const only = o.light ? 'distance' : undefined;
      const rN = loadWithError(near, { sigmaK: info ? info.sigmaK.near : NaN, opts, only });
      if (o.light) {
        const noNear = nValid(near) < 2, lowL = rN.flags.includes('noisy') || rN.flags.includes('correlated');
        players.push({ code, team, low: lowL, dist: noNear ? est(null, null, { level: 'estimate', noValueReason: '分析的片段裡一直在遠端，沒有近端的位置', missing: info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'] }) : gated(GATES, 'dist', distEst(rN, lowL, info)) });
        continue;
      }
      const rF = loadWithError(far, { sigmaK: info ? info.sigmaK.far : NaN, opts });
      const lowN = rN.flags.includes('noisy') || rN.flags.includes('correlated');
      const noNear = nValid(near) < 2;
      const dist = noNear ? est(null, null, { level: 'estimate', noValueReason: '分析的片段裡一直在遠端，沒有近端的位置', missing: info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'] }) : gated(GATES, 'dist', distEst(rN, lowN, info));
      const distFar = nValid(far) >= 2 ? gated(GATES, 'dist', distEst(rF, true, info)) : null;
      const hsr = gated(GATES, lowN || noNear ? 'hsrFar' : 'hsr', countEst(rN.hsr.value, rN.hsr.err, { level: 'estimate', formula: `速度 ≥ ${hsrSpeed} m/s 持續 ≥ 0.3 秒算一次（只算近端的時段）`, note: '門檻暫定。± 由速度門檻與持續時間的不確定算出。', refs: REFS.load, missing: info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'] }));
      const nearWins = wins.filter(w => nearOfWin(w) === team);
      const shotsNear = nearWins.reduce((a, w) => a + (w.r.shots || []).length, 0);
      const zs = rN.zones.map(z => ({
        from: z.from, to: z.to,
        time: gated(GATES, 'zones', est(z.time.value, z.time.err, { level: 'estimate', missing: dist.missing, note: '這一區的時間（近端的時段）' })),
        distance: gated(GATES, 'zones', est(z.distance.value, z.distance.err, { level: 'estimate', missing: dist.missing, note: '這一區的距離（近端的時段）' })),
      }));
      const cv = coverWithError(near, info ? info.sigmaK.near : NaN, rN.noise);
      players.push({
        code, team, nNear: nValid(near), nFar: nValid(far), low: lowN, inTotal: dist.show && !lowN,
        dist, distFar, hsr, zones: zs,
        distPerRally: perEst(dist, nearWins.length, 'distPerRally', `近端的移動距離 ÷ 他在近端的回合數（${nearWins.length}）`),
        distPerShot: perEst(dist, shotsNear, 'distPerShot', `近端的移動距離 ÷ 那些回合的總拍數（${shotsNear}）`),
        cover: gated(GATES, 'coverArea', est(cv.value, cv.err, { level: 'estimate', missing: dist.missing, formula: 'π · χ²₂(0.95) · √det(Σ)（近端的位置）', note: '每人位置的 95 % 橢圓面積；± 由比例尺與位置雜訊算出。', noValueReason: '位置樣本太少' })),
        noise: rN.noise,
      });
      raw.push({ code, team, r: rN, inTotal: dist.show && !lowN });
    }
  }
  if (o.light) return { has, info, players, light: true };
  const teams = {};
  for (const team of ['Us', 'Opp']) {
    const inc = raw.filter(x => x.team === team && x.inTotal);
    const s = sumDistance(inc.map(x => x.r));
    teams[team] = { n: inc.length, dist: inc.length ? gated(GATES, 'dist', est(s.value, s.err, { level: 'estimate', formula: 'Σ 這一隊球員在近端時段的距離；比例尺項、平滑項、取樣項相加，雜訊項平方和', note: '遠端的時段不列入加總。' })) : est(null, null, { level: 'estimate', noValueReason: '沒有可以加總的近端時段', missing: has && !info ? ['自動分析的校正資訊（重新自動分析後顯示）'] : [] }) };
  }
  return {
    has, info, players, teams, opts: { zones, hsr: hsrSpeed },
    workRest: badmintonWorkRest(match, want), shotRate: shotRateOf(match, wins),
    partner: isDoubles(disc) && has ? partnerOf(match, players, wins, info, o.upTo) : null,
  };
}

/**
 * 工作／休息（規格 B.5）：照比賽的順序列出**全部**回合，沒有時間的、和篩選沒選到的回合時間記成空的——
 * 所以只有「前後相鄰、兩個都選到、都有時間」的回合之間才算休息（沒選到的回合不會被當成休息）。每一局分開算（局間休息不算），再合計。
 * 有篩選（只選了一部分回合）時，有效比賽時間比例與回合密度不算（選到的回合之間夾著沒選的）；精華剪輯不算休息。
 * 全部人工標記：量測；有自動的回合：估計（propagate，每個自動邊界 ± BOUNDARY_SD 秒）。want：要算的回合 id（Set；null＝全部）。
 */
export function badmintonWorkRest(match, want = null) {
  const all = match.rallies || [];
  // 「有篩選」只在同一局裡、選到的回合之間夾著沒選到的回合時才算（局頭局尾沒選到的不影響，例如最後一個還沒記完的回合）
  const filtered = !!want && [...new Set(all.map(r => r.game ?? 1))].some(g => {
    const idx = all.map((r, i) => (((r.game ?? 1) === g) ? i : -1)).filter(i => i >= 0);
    const sel = idx.filter(i => want.has(all[i].id));
    return sel.length > 0 && idx.some(i => i > sel[0] && i < sel[sel.length - 1] && !want.has(all[i].id));
  });
  const list = all.map(r => {
    const a = fin(r.tStart) ? r.tStart : rallyStartTime(r), b = rallyEndTime(r);
    const ok = (!want || want.has(r.id)) && fin(a) && fin(b) && b > a;
    return { tStart: ok ? a : null, tEnd: ok ? b : null, game: r.game ?? 1, auto: !!r.auto, sel: !want || want.has(r.id) };
  });
  const edited = isEdited(match);
  const games = [...new Set(list.map(x => x.game))];
  const agg = (l) => {
    let work = 0, rest = 0, span = 0, n = 0, nr = 0;
    for (const g of games) {
      const T = temporalLoad(l.filter(x => x.game === g));
      work += T.work; rest += T.rest; span += T.span; n += T.n; nr += T.rests.length;
    }
    return {
      work: n ? work : null, rest: !edited && nr ? rest : null, n,
      ratio: !edited && nr && rest > 0 ? work / rest : null,
      effectiveShare: !edited && !filtered && n >= 2 && span > 0 ? work / span : null,
      density: !edited && !filtered && n >= 2 && span > 0 ? n / (span / 60) : null,
    };
  };
  const A = agg(list);
  const timedSel = list.filter(x => fin(x.tStart));
  const anyAuto = timedSel.some(x => x.auto);
  const untimed = list.filter(x => x.sel && !fin(x.tStart)).length;
  const inputs = [];
  list.forEach((x, i) => { if (fin(x.tStart)) { inputs.push({ i, k: 'tStart', value: x.tStart, sd: x.auto ? BOUNDARY_SD : 0 }); inputs.push({ i, k: 'tEnd', value: x.tEnd, sd: x.auto ? BOUNDARY_SD : 0 }); } });
  const rebuild = (vals) => { const l = list.map(x => ({ ...x })); inputs.forEach((p, j) => { l[p.i][p.k] = vals[j]; }); return agg(l); };
  const level = anyAuto ? 'estimate' : 'measure';
  const note = (anyAuto ? `回合邊界是自動分析找的（每個邊界 ± ${BOUNDARY_SD} 秒）。` : '回合邊界是人工標記的。')
    + (filtered ? '選到的回合之間夾著沒選到（篩選掉或還沒記完）的回合：只算選到的回合；休息只算前後相鄰、兩個都選到的回合之間。' : '')
    + (untimed ? `有 ${untimed} 個回合沒有時間：不當成 0 秒，它前後的休息也不算。` : '');
  const mk = (key, formula, why) => {
    const val = A[key];
    const err = level === 'measure' ? 0 : fin(val) ? propagate((...v) => { const x = rebuild(v)[key]; return fin(x) ? x : NaN; }, inputs.map(p => ({ value: p.value, sd: p.sd }))).err : NaN;
    return gated(GATES, 'workRest', est(val, err, { level, formula, note, refs: REFS.time, noValueReason: edited && key !== 'work' ? '精華剪輯：回合之間不連續，不算休息' : why }));
  };
  const few = filtered ? '不算：選到的回合之間夾著沒選到（篩選掉或還沒記完）的回合' : '資料不足：要至少 2 個有時間的回合';
  return {
    n: A.n, level, edited, filtered, untimed,
    work: mk('work', 'Σ 回合時間', '資料不足：沒有有時間的回合'), rest: mk('rest', 'Σ 同一局、前後相鄰的回合之間的休息', '資料不足：沒有前後相鄰、都有時間的回合'),
    ratio: mk('ratio', '工作 ÷ 休息', '資料不足：沒有回合間休息'), effectiveShare: mk('effectiveShare', '工作 ÷ 比賽時間（局間休息不算）', few), density: mk('density', '回合數 ÷ 分鐘', few),
  };
}

/**
 * 擊球頻率（拍／秒，回合內）：每個回合的拍數 ÷ 回合時間，再取平均。人工標記：量測；自動：估計並標「建議」（拍數本身沒有可靠驗證，± 只含回合邊界）。
 */
export function shotRateOf(match, wins = windows(match, null)) {
  const list = wins.filter(w => (w.r.shots || []).length > 0).map(w => ({ n: w.r.shots.length, a: w.a, b: w.b, auto: !!w.r.auto || (w.r.shots || []).some(s => s.auto) }));
  if (!list.length) return { value: est(null, null, { level: 'measure', noValueReason: '沒有逐拍的回合' }), suggested: false, n: 0 };
  const f = (...v) => { let s = 0; list.forEach((x, i) => { s += x.n / (v[2 * i + 1] - v[2 * i]); }); return s / list.length; };
  const auto = list.some(x => x.auto);
  const inputs = list.flatMap(x => [{ value: x.a, sd: x.auto ? BOUNDARY_SD : 0 }, { value: x.b, sd: x.auto ? BOUNDARY_SD : 0 }]);
  const p = propagate(f, inputs);
  const e = gated(GATES, 'shotRate', est(p.value, auto ? p.err : 0, { level: auto ? 'estimate' : 'measure', formula: '平均（拍數 ÷ 回合時間）', note: auto ? '自動分析的拍數與回合邊界都是建議值；± 只含回合邊界的不確定。' : '人工標記的拍數與時間。', refs: REFS.time }));
  return { value: e, suggested: auto, n: list.length };
}

/** 雙打兩人間距（近端時段、同隊兩人）：中位數 ± √((中位數·σk)² + 2·雜訊²)（估不到雜訊時 ± 是 NaN）；前後站位比例 ± 以回合為單位的二項標準誤（加半個）。 */
function partnerOf(match, players, wins, info, upTo) {
  const out = {};
  for (const team of ['Us', 'Opp']) {
    const [p1, p2] = playersOf(team, match.meta.discipline).map(p => `${team}_${p}`);
    if (!match.track.players[p1] || !match.track.players[p2]) { out[team] = null; continue; }
    const a = splitSamples(match, p1, { wins, upTo }).near.filter(q => fin(q.x)), b = splitSamples(match, p2, { wins, upTo }).near.filter(q => fin(q.x));
    const P = pairSpacing(a, b, { maxDt: 0.15 });
    const noise = median(players.filter(p => p.team === team).map(p => p.noise));
    const sk = info ? info.sigmaK.near : NaN;
    const nR = wins.filter(w => (info ? nearTeamAt(sideChangesOf(match), (w.a + w.b) / 2, info.nearTeam) === team : false)).length;
    const gapErr = P.n ? Math.hypot(fin(sk) ? P.dist.median * sk : NaN, fin(noise) ? Math.SQRT2 * noise : NaN) : NaN;
    const fb = P.frontBack;
    // 比例的 ±：以回合為單位的二項標準誤，用「加半個」的比例（(k + 0.5) ÷ (n + 1)）算，0 % 或 100 % 時也不會寫成 ± 0
    const pt = fin(fb) && nR > 0 ? (fb * nR + 0.5) / (nR + 1) : NaN;
    out[team] = {
      n: P.n,
      gap: gated(GATES, 'partnerGap', est(P.dist.median, gapErr, { level: 'estimate', missing: info ? [] : ['自動分析的校正資訊（重新自動分析後顯示）'], formula: '同隊兩人地面距離的中位數', note: `第 10–90 百分位 ${fin(P.dist.p10) ? P.dist.p10.toFixed(1) : '—'}–${fin(P.dist.p90) ? P.dist.p90.toFixed(1) : '—'} m；只算兩人都在近端的時刻。`, noValueReason: '兩人同時有位置的時刻太少' })),
      frontBack: gated(GATES, 'partnerGap', est(fb, fin(pt) ? Math.sqrt(pt * (1 - pt) / nR) : NaN, { level: 'estimate', formula: '縱向差 > 橫向差的時間比例', note: `± 以回合（${nR} 個）為單位的二項標準誤（加半個的比例）。`, noValueReason: '資料不足：兩人同時有位置的時刻太少' })),
    };
  }
  return out;
}
