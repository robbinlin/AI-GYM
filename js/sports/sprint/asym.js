// 短跑 v2：兩腳差。歸屬：P1（docs/sprint/SPEC_V2.md 6.1 的 asym）。純函式。
//   asymmetry(steps, o) → null（start 模式）或 { contact, flight, stepTime, length }，每項 { est（百分比，A 比 B 大為正）, verdict }
//     verdict：'A'｜'B'（哪一隻腳的數字比較大）｜'none'（分不出差異）｜'few'（每隻腳不到 minPerFoot 次）；沒有結論 → null
//     steps：[{ foot: 'A'（奇數步的腳）| 'B', m }]，m 是 strideMetrics 還沒有遮蔽的 est
//     o：{ mode, minPerFoot, D（{ value, sd } 公尺 | null，步長的深度差那一項要用） }
// 公式：ASI ＝ (A − B) ÷ ((A ＋ B) ÷ 2) × 100（指數的形式常引 Robinson et al. 1987；「待核對」：摘要裡沒有寫式子，還沒有對過全文，見規格 15.2）。
// 去趨勢：速度還在變時，步序的趨勢會漏進兩腳差（A 永遠先踩）。用最小平方一起解「截距＋斜率 × 步序 ± 半個兩腳差」，不是先去趨勢再平均——
//   交替的序列先去趨勢會把一部分真正的差異一起去掉。
// 差異要超過同一隻腳自己的步間變異才有意義（Exell et al. 2012）：標準誤＝步間離散 ⊕ 每一步各自獨立的量測誤差；全片共用的形狀偏差與比例尺在差值裡抵消。
import { est, propagate } from '../shared/estimate.js';
import { UNCERT_DEFAULTS } from './uncert.js';

export const ASYM_KEYS = ['contact', 'flight', 'stepTime', 'length'];
export const SE_FACTOR = 2;                 // 差異 ≤ 2 倍標準誤 → 分不出差異
const fin = Number.isFinite;
// feet（uncert.feetGap）＝步的時間的奇偶差本身，就是這裡要量的東西，不是每步獨立的誤差。所以時間的兩腳差分不出是跑者還是兩腳著地的方式不同（不是候選，見 gates.js）
const SHARED = ['bTD', 'bTO', 'scale', 'feet'];

/** 解對稱正定的 n×n 正規方程的反矩陣（這裡 n ＝ 3）。 */
function inv3(M) {
  const [[a, b, c], [d, e, f], [g, h, i]] = M, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  return Math.abs(det) < 1e-9 ? null : [[A, c * h - b * i, b * f - c * e], [B, a * i - c * g, c * d - a * f], [C, b * g - a * h, a * e - b * d]].map(r => r.map(x => x / det));
}

export function asymmetry(steps, { mode, minPerFoot = 3, D } = {}) {
  if (mode === 'start') return null;
  return Object.fromEntries(ASYM_KEYS.map(k => {
    const v = steps.map((s, i) => ({ i, a: s.foot === 'A' ? 1 : -1, y: s.m[k]?.value, e: s.m[k] })).filter(x => fin(x.y));
    const count = (a) => v.filter(x => x.a === a).length;
    if (Math.min(count(1), count(-1)) < minPerFoot) return [k, { est: est(null, null, { noValueReason: `資料不足（每隻腳至少 ${minPerFoot} 次著地）` }), verdict: 'few' }];
    // y ＝ β0 ＋ β1·(步序 − 平均) ＋ β2·(±1)；A 的平均＝β0 ＋ β2、B 的平均＝β0 − β2
    const im = v.reduce((s, x) => s + x.i, 0) / v.length, X = v.map(x => [1, x.i - im, x.a]);
    const N = inv3([0, 1, 2].map(p => [0, 1, 2].map(q => X.reduce((s, r) => s + r[p] * r[q], 0))));
    if (!N) return [k, { est: est(null, null, { noValueReason: '步與步之間沒有交替，分不開兩隻腳' }), verdict: null }];
    const xy = [0, 1, 2].map(p => X.reduce((s, r, j) => s + r[p] * v[j].y, 0)), b = N.map(r => r.reduce((s, x, j) => s + x * xy[j], 0));
    const s2 = v.reduce((s, x, j) => s + (x.y - X[j].reduce((q, c, p) => q + c * b[p], 0)) ** 2, 0) / Math.max(1, v.length - 3);
    // 每一步各自獨立的量測誤差（事件的量化、著地點）；共用的不算
    const own = v.reduce((s, x) => s + Object.entries(x.e.inputs).reduce((q, [n, p]) => q + (SHARED.includes(n) || !fin(p.own ?? p.sd) ? 0 : (p.own ?? p.sd) ** 2), 0), 0) / v.length;
    const se = (vv) => Math.sqrt(vv * (s2 + own)), extra = k !== 'length' ? [] : [D?.value > 0 ? 100 * UNCERT_DEFAULTS.feetDepthM / D.value : NaN];
    const inputs = { mean: { value: b[0], sd: se(N[0][0]) }, half: { value: b[2], sd: se(N[2][2]) } };
    const p = propagate((x) => 100 * 2 * x.half / x.mean, inputs, { extra });
    const e = est(p.value, extra.every(fin) ? p.err : NaN, { inputs, formula: '(奇數步的腳 − 偶數步的腳) ÷ 兩腳平均 × 100 %（已扣掉隨步序的趨勢）' });
    return [k, { est: e, verdict: e.err == null || e.value == null ? null : Math.abs(e.value) <= SE_FACTOR * e.err ? 'none' : e.value > 0 ? 'A' : 'B' }];
  }));
}
