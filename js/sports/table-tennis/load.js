// 桌球的時間結構（docs/SPORTS_SCIENCE_SPEC.md B.6）。純計算，不碰 DOM，Node 可測。
// 桌球沒有球員位置、也沒有球的軌跡：移動距離、速度、加減速一律不做（分析頁寫明原因，見 NO_DISTANCE_NOTE）。能給的是時間結構：
//   rallyDur、restDur、workRest、有效比賽時間、回合密度：由回合的開始與結束時間（影片模式按鍵記的）。估計 ±：每個按鍵時刻 ± PRESS_SD 秒（規格「±0.3–0.5 秒」取中間）
//   shotsPerRally、shotRate：拍數、拍數 ÷ 回合時間（量測；「只記回合」模式的拍數是使用者填的）
//   phaseLoad：發球輪／接發輪、各拍數區間的回合數與時間（量測）
//   serveGap：上一回合結束到下一回合第一拍（發球）的時間（估計 ±）
// 沒有時間的回合不顯示、不當成 0 秒；判罰一分（沒有打）不算；每一局分開算，局間休息不算進回合間休息。
//
//   tableTennisLoad(match) → { hasTimes, n, untimed, rallyDur, restDur, ratio, effectiveShare, density, shotsPerRally, shotRate, serveGap, phase, bins, work, rest }
import { temporalLoad } from '../shared/external-load.js';
import { est as est0, gated, propagate } from '../shared/estimate.js';

/** est 的包裝：數值是 0 而 ± 不是 0 時，30 % 的規則算出「±Infinity %」，原因改寫成白話（數字照樣不顯示）。 */
function est(value, err, o) {
  const e = est0(value, err, o);
  if (!e.show && /Infinity/.test(e.reason)) e.reason = `估不準：數值幾乎是 0（± ${Number(err).toFixed(1)}）`;
  return e;
}
import { GATES } from './gates.js';
import { scoreTimeline } from './rules.js';
import { SHOT_BINS, shotBin } from './vocab.js';

export { GATES };
/** 人工按鍵時刻的不確定度（秒，1 個標準差）。 */
export const PRESS_SD = 0.4;
export const REFS = ['Zagatto et al. 2010'];
export const NO_DISTANCE_NOTE = '桌球的分析沒有移動距離、速度與加減速：影片只用來記時間，程式沒有追蹤球員的位置，也沒有球的軌跡；單一鏡頭要量出球員在球桌兩側的前後左右移動，需要能分辨兩位球員的腳點與球桌的校正，這一版還沒有做，也沒有驗證。下面只有回合的時間結構。';
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

/** 有時間的回合（判罰不算）。回傳 [{ i, r, game, tStart, tEnd, shots, first, serveTeam }]；沒時間的 tStart／tEnd 是 null。 */
export function timedRallies(match, tl = scoreTimeline(match)) {
  return (match.rallies || []).map((r, i) => ({ r, i, e: tl[i] })).filter(x => x.r.kind !== 'penalty').map(({ r, i, e }) => {
    const ok = fin(r.tStart) && fin(r.tEnd) && r.tEnd > r.tStart;
    const shots = Array.isArray(r.shots) && r.shots.length ? r.shots.length : fin(r.totalShots) ? r.totalShots : null;
    const first = Array.isArray(r.shots) && r.shots.length && fin(r.shots[0].t) ? r.shots[0].t : null;
    return { i, r, game: e?.game ?? r.game ?? 1, tStart: ok ? r.tStart : null, tEnd: ok ? r.tEnd : null, shots, first, serveTeam: e?.serveTeam ?? null, kind: r.kind || 'point' };
  });
}

/** 每一局分開的 temporalLoad，合計。list：timedRallies 的結果（可以改過時間）。 */
function aggregate(list) {
  const games = [...new Set(list.map(x => x.game))];
  let work = 0, rest = 0, span = 0, n = 0, nRest = 0, untimed = 0;
  const durs = [], rests = [];
  for (const g of games) {
    const T = temporalLoad(list.filter(x => x.game === g));
    work += T.work; rest += T.rest; span += T.span; n += T.n; nRest += T.rests.length; untimed += T.untimed;
    durs.push(...T.durations); rests.push(...T.rests);
  }
  // 沒有東西可以算的不顯示成 0：少於 2 個有時間的回合時有效比例與密度不算（一個回合的有效比例一定是 1）
  return { work, rest, span, n, nRest, untimed, meanRally: mean(durs), meanRest: mean(rests), ratio: nRest && rest > 0 ? work / rest : null, effectiveShare: n >= 2 && span > 0 ? work / span : null, density: n >= 2 && span > 0 ? n / (span / 60) : null };
}

/** 發球前準備時間：同一局上一回合結束到這一回合第一拍（都有時間才算）。 */
function serveGaps(list) {
  const out = [];
  for (let k = 1; k < list.length; k++) {
    const a = list[k - 1], b = list[k];
    if (a.game !== b.game || !fin(a.tEnd) || !fin(b.first) || !(b.first >= a.tEnd)) continue;
    out.push({ a: k - 1, b: k, gap: b.first - a.tEnd });
  }
  return out;
}

export function tableTennisLoad(match) {
  const tl = scoreTimeline(match);
  const list = timedRallies(match, tl);
  const A = aggregate(list);
  const hasTimes = A.n > 0;
  // 誤差傳遞：每個有時間的回合的開始、結束各是一個輸入（σ＝PRESS_SD）
  const inputs = [];
  list.forEach((x, k) => { if (fin(x.tStart)) { inputs.push({ k, f: 'tStart', value: x.tStart }); inputs.push({ k, f: 'tEnd', value: x.tEnd }); } });
  const rebuild = (vals) => { const l = list.map(x => ({ ...x })); inputs.forEach((p, j) => { l[p.k][p.f] = vals[j]; }); return aggregate(l); };
  const errOf = (key) => propagate((...v) => { const x = rebuild(v)[key]; return fin(x) ? x : NaN; }, inputs.map(p => ({ value: p.value, sd: PRESS_SD }))).err;
  const untimedN = list.length - A.n;
  const note = `回合的開始與結束是看影片按鍵記的，每個時刻 ± ${PRESS_SD} 秒；回合很短（3–4 秒）時比值的誤差會比較大。每一局分開算，局間休息不算。`
    + (untimedN ? `有 ${untimedN} 個回合沒有時間：不當成 0 秒，但它在比賽時間的範圍裡，有效比賽時間比例會偏低。` : '');
  const timeEst = (key, formula) => gated(GATES, key === 'meanRally' ? 'rallyDur' : key === 'meanRest' ? 'restDur' : key === 'ratio' ? 'workRest' : key === 'effectiveShare' ? 'effective' : 'density',
    est(A[key], fin(A[key]) ? errOf(key) : NaN, { level: 'estimate', formula, note, refs: REFS, noValueReason: hasTimes ? '資料不足：有時間的回合不夠（休息要相鄰兩個都有時間；有效比例與密度要至少 2 個）' : '沒有回合時間（要用影片模式記）' }));
  // 擊球：拍數（量測）、拍數 ÷ 回合時間（量測；時間由按鍵記）
  const withShots = list.filter(x => fin(x.shots) && x.shots > 0);
  const rate = withShots.filter(x => fin(x.tStart)).map(x => x.shots / (x.tEnd - x.tStart));
  const spr = gated(GATES, 'shotsPerRally', est(mean(withShots.map(x => x.shots)), 0, { level: 'measure', noValueReason: '沒有拍數' }));
  const sr = gated(GATES, 'shotRate', est(mean(rate), 0, { level: 'measure', noValueReason: hasTimes ? '沒有拍數' : '沒有回合時間（要用影片模式記）' }));
  // 發球前準備時間
  const G = serveGaps(list);
  let serveGap;
  if (G.length) {
    const gi = G.flatMap(g => [{ value: list[g.a].tEnd, sd: PRESS_SD }, { value: list[g.b].first, sd: PRESS_SD }]);
    const p = propagate((...v) => mean(G.map((_, j) => v[2 * j + 1] - v[2 * j])), gi);
    serveGap = gated(GATES, 'serveGap', est(p.value, p.err, { level: 'estimate', formula: '平均（這一回合第一拍 − 上一回合結束）', note: `同一局相鄰回合才算（${G.length} 次）；每個時刻 ± ${PRESS_SD} 秒。`, refs: ['描述量'] }));
  } else serveGap = est(null, null, { level: 'estimate', noValueReason: '沒有可以算的相鄰回合（要有上一回合的結束與這一回合第一拍的時間）' });
  // 分段：發球輪／接發輪、拍數區間（量測：回合數、時間合計與平均）
  const group = (pred) => {
    const xs = list.filter(pred);
    const t = xs.filter(x => fin(x.tStart)).map(x => x.tEnd - x.tStart);
    return { n: xs.length, timed: t.length, total: t.reduce((a, b) => a + b, 0), mean: mean(t) };
  };
  const phase = { Us: group(x => x.serveTeam === 'Us' && x.kind === 'point'), Opp: group(x => x.serveTeam === 'Opp' && x.kind === 'point') };
  const bins = SHOT_BINS.map(b => ({ id: b.id, ...group(x => x.kind === 'point' && shotBin(x.shots) === b.id) }));
  return {
    hasTimes, n: A.n, untimed: list.length - A.n, total: list.length,
    work: A.work, rest: A.rest,
    rallyDur: timeEst('meanRally', '平均（回合結束 − 開始）'), restDur: timeEst('meanRest', '平均（下一回合開始 − 這一回合結束），同一局'),
    ratio: timeEst('ratio', '回合時間合計 ÷ 回合間休息合計'), effectiveShare: timeEst('effectiveShare', '回合時間合計 ÷ 比賽時間（局間休息不算）'), density: timeEst('density', '回合數 ÷ 分鐘'),
    shotsPerRally: spr, shotRate: sr, serveGap, phase, bins,
  };
}
