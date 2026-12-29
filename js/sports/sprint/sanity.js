// 短跑 v2：合理性檢查（抓設定或偵測的錯誤，不評價跑者）。歸屬：P1（docs/sprint/SPEC_V2.md 第 8 節）。純函式。
//   sanityCheck(result, { heightM }) → [{ id, metric, step（步序；整段的檢查是 null）, text }]
//     result 是 analyzeSprintV2 已經遮蔽過的結果：隱藏的數字是 null，要跳過（不可以從 result.base 另外找，也不可以寫進文字）。
//     有 step 的項目，session-v2 會把 id 加進那一步的 flags。heightM 沒有給時不做身高比例那一條。
//   SANITY_RANGES：{ 指標: [下限, 上限] }，單位和 est 相同（秒、步／秒、公尺、m/s、m/s²、倍）。
// 範圍是我們訂的（暫定），故意寬到不會擋掉正常的短跑；確認時參考 Mero et al. 1992、Weyand et al. 2000、Nagahara et al. 2014a、2014b、Slawinski et al. 2017。
// 速度上限 12.5 m/s 高於已知的人類短跑峰值（數字的出處待核對，見規格 15.2）。
import { median } from '../../core/signal.js';
import { MIN_MEAN } from './gates.js';
export const SANITY_RANGES = {
  contact: [0.07, 0.35], flight: [-0.05, 0.20], freq: [2.0, 6.5], length: [0.4, 2.9], lengthPerHeight: [0.3, 1.6],
  stepSpeed: [0, 12.5], accel: [-12, 12], tdDist: [-0.5, 0.8], meanSpeedGap: [0, 0.10], flyGap: [0, 0.05],
};
const WHY = {
  contact: '影片速度選錯，或兩步被併成一步', flight: '漏掉一次著地', freq: '影片速度選錯，或漏步、多步', length: '標記的距離或位置填錯，或漏步',
  lengthPerHeight: '標記的距離或位置填錯，或漏步', stepSpeed: '比例尺或影片速度設錯', accel: '漏步，或比例尺設錯', tdDist: '左右腳對調，或比例尺設錯',
  meanSpeedGap: '漏步，或質心估不準', flyGap: '標記點錯，或質心估不準',
};
const NAME = { contact: ['觸地時間', '秒', 3], flight: ['騰空時間', '秒', 3], freq: ['步頻', '步／秒', 1], length: ['步長', '公尺', 2], lengthPerHeight: ['步長', '公尺', 2], stepSpeed: ['速度', 'm/s', 1], accel: ['速度變化', 'm/s²', 1], tdDist: ['著地距離', '公尺', 2] };
const fin = Number.isFinite;
const val = (e) => (e && e.show && fin(e.value) ? e.value : NaN);
const num = (v, d) => v.toFixed(d).replace('-', '−');
const out = (v, [lo, hi]) => v < lo - 1e-9 || v > hi + 1e-9;

/** 沿線位置第一次通過 m 的時刻（線性內插）。 */
function crossT(t, x, m) {
  for (let i = 1; i < t.length; i++) if (fin(x[i - 1]) && fin(x[i]) && x[i - 1] !== x[i] && (x[i - 1] - m) * (x[i] - m) <= 0) return t[i - 1] + (t[i] - t[i - 1]) * (m - x[i - 1]) / (x[i] - x[i - 1]);
  return NaN;
}
/** v 對 t 從 a 積分到 b（梯形，兩端內插）；中間有缺值 → NaN。 */
function integral(t, v, a, b) {
  if (!(b > a) || !(a >= t[0]) || !(b <= t[t.length - 1])) return NaN;
  let s = 0;
  for (let i = 1; i < t.length; i++) {
    const p = Math.max(a, t[i - 1]), q = Math.min(b, t[i]); if (!(q > p)) continue;
    const at = (x) => v[i - 1] + (v[i] - v[i - 1]) * (x - t[i - 1]) / (t[i] - t[i - 1]);
    s += (at(p) + at(q)) / 2 * (q - p);
  }
  return s;
}

export function sanityCheck(result, { heightM } = {}) {
  const R = SANITY_RANGES, list = [], steps = result?.steps ?? [];
  const flag = (metric, v, step, who) => {
    const [name, unit, d] = NAME[metric];
    list.push({ id: `sanity_${metric}`, metric: metric === 'lengthPerHeight' ? 'length' : metric === 'accel' ? 'stepSpeed' : metric, step, text: `${who}的${name}是 ${num(v, d)} ${unit}，超出一般短跑會出現的範圍。多半是${WHY[metric]}，請檢查。` });
  };
  const seen = new Set();
  steps.forEach((s, i) => {
    const who = `第 ${s.index} 步`;
    for (const k of ['contact', 'flight', 'freq', 'length', 'stepSpeed', 'tdDist']) {
      const v = val(s.m[k]); if (!fin(v)) continue;
      seen.add(k);
      // 負的騰空（兩腳同時在地上）只有起跑的前兩步會有
      const range = k === 'flight' && !(result.mode === 'start' && s.index <= 2) ? [0, R.flight[1]] : R[k];
      if (out(v, range)) flag(k, v, s.index, who);
      else if (k === 'length' && heightM > 0 && out(v / heightM, R.lengthPerHeight)) flag('lengthPerHeight', v, s.index, who);
    }
    // 相鄰兩步：速度差 ÷ 兩步中點的時間差
    const n = steps[i + 1], n2 = steps[i + 2], dv = n ? val(n.m.stepSpeed) - val(s.m.stepSpeed) : NaN;
    if (fin(dv) && n2) { const a = dv / ((n2.tTouch - s.tTouch) / 2); if (out(a, R.accel)) flag('accel', a, n.index, `第 ${s.index} 步到第 ${n.index} 步`); }
  });
  // 這個幀率只給平均的項目
  for (const k of ['contact', 'flight', 'freq', 'length', 'stepSpeed']) { const v = val(result?.summary?.[k]); if (!seen.has(k) && fin(v) && out(v, k === 'flight' && result.mode !== 'start' ? [0, R.flight[1]] : R[k])) flag(k, v, null, '平均'); }

  // 步頻一個數字都沒有時（影片速度差 4 倍，每一步都被當成可疑的步；或這個分級不給步頻），改看著地時刻的間隔：抓得到最常見的設定錯誤，文字裡不寫隱藏的數字
  if (!seen.has('freq') && !fin(val(result?.summary?.freq)) && steps.length > MIN_MEAN) {
    const d = median(steps.slice(1).map((s, i) => s.tTouch - steps[i].tTouch));
    if (d > 0 && out(1 / d, R.freq)) list.push({ id: 'sanity_freq', metric: 'freq', step: null, text: `著地的間隔超出一般短跑會出現的範圍。多半是${WHY.freq}，請檢查。` });
  }

  const com = result?.com, gap = (a, b) => Math.abs(a - b) / b;
  const say = (metric, text) => list.push({ id: `sanity_${metric}`, metric, step: null, text: `${text}。多半是${WHY[metric]}，請檢查。` });
  if (com?.v && com.t && steps.length > 1) {
    const a = steps[0].tTouch, b = steps[steps.length - 1].tTouch;
    const byStep = val(result.summary?.length) * val(result.summary?.freq), byCom = integral(com.t, com.v, a, b) / (b - a);
    if (byCom > 0 && fin(byStep) && out(gap(byStep, byCom), R.meanSpeedGap)) say('meanSpeedGap', `平均步長 × 平均步頻是 ${num(byStep, 1)} m/s，和同一段的質心平均速度 ${num(byCom, 1)} m/s 相差 ${Math.round(100 * gap(byStep, byCom))} %`);
    const L = result.fly?.lengthM, ms = (result.splits ?? []).map(s => s.m);
    if (result.mode === 'flyzone' && L > 0 && com.xM && ms.length > 1) {
      const c = [Math.min(...ms), Math.max(...ms)].map(m => crossT(com.t, com.xM, m)).sort((p, q) => p - q), d = integral(com.t, com.v, c[0], c[1]);
      if (fin(d) && out(gap(d, L), R.flyGap)) say('flyGap', `由速度累加的距離是 ${num(d, 2)} 公尺，和區長 ${num(L, 2)} 公尺相差 ${Math.round(100 * gap(d, L))} %`);
    }
  }
  return list;
}
