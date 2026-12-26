// 估計值與誤差（docs/SPORTS_SCIENCE_SPEC.md 0.3、D.0）。平台共用的純計算模組：不碰 DOM、不 import 任何東西，Node 可測。
//
//   est(value, err, { level, inputs, note, missing, maxRel, formula, refs })
//     → { value, err, rel, level, show, reason, inputs, missing, note, formula, refs }
//     level：'measure'（直接顯示）｜'estimate'（顯示「估計」與 ±）｜'hidden'（介面與 CSV 都不出現）
//     show：介面要不要顯示數字。estimate 時誤差超過數值的 maxRel（預設 30 %）、或必要輸入缺了、或數字不是有限值 → false，reason 說明原因。
//   propagate(fn, inputs, { extra, rel })：數值微分的誤差傳遞（一階、輸入彼此獨立）
//     inputs：{ 名稱: { value, sd } | 數字 }（fn 收到 { 名稱: 值 }）或 [{ value, sd } | 數字]（fn 收到展開的參數）
//     extra：另外要用平方和合併的獨立誤差（例如公式本身的估計標準誤）
//     → { value, err, partials, contrib }（contrib＝各輸入貢獻的標準差，同順序；extra 的放在 contrib.extra）
//   fmtEst(e, { unit, digits, tag })：'72 ± 9 W／kg（估計）'；measure 時 '72 W／kg'；不顯示時回傳原因（例如「這支影片估不準：…」）
//   gateOf(table, key)：閘門表（比照 js/sports/fitness/gates.js）裡這一項的等級；表裡沒有或值不認得 → 'hidden'（安全的預設）
//   gated(table, key, e)：e 的等級和閘門取比較嚴格的一個（hidden > estimate > measure），重算 show
//
// 「± 誤差」一律由誤差傳遞算出來，不寫死百分比（規格 0.3）。所有 ± 是 1 個標準差，除非呼叫端在 note 裡另外寫明。

export const LEVELS = ['measure', 'estimate', 'hidden'];
export const MAX_REL = 0.3;
export const LEVEL_NAME = { measure: '量測', estimate: '估計', hidden: '隱藏' };
const RANK = { measure: 0, estimate: 1, hidden: 2 };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** 一個輸入的值（{ value } 或數字）。 */
const valOf = (x) => (x != null && typeof x === 'object' ? x.value : x);
const sdOf = (x) => (x != null && typeof x === 'object' && fin(x.sd) ? Math.abs(x.sd) : 0);
const labelOf = (name, x) => (x != null && typeof x === 'object' && x.label ? x.label : name);

/**
 * 一個估計值。value、err：數字（err 是 1 個標準差，≥ 0）；o.inputs：{ 名稱: 數字 | { value, sd, label, unit } }（公式展開時列出）；
 * o.missing：缺的輸入名稱（陣列）——沒給時從 inputs 裡值是 null／NaN 的自動找；o.note：限制與說明；o.formula、o.refs：給「公式」展開處。
 */
export function est(value, err, o = {}) {
  const level = LEVELS.includes(o.level) ? o.level : 'estimate';
  const inputs = o.inputs || {};
  const missing = Array.isArray(o.missing) ? o.missing.slice()
    : Object.keys(inputs).filter(k => { const v = valOf(inputs[k]); return v == null || (typeof v === 'number' && !Number.isFinite(v)); }).map(k => labelOf(k, inputs[k]));
  const maxRel = fin(o.maxRel) ? o.maxRel : MAX_REL;
  const e = fin(err) ? Math.abs(err) : (level === 'measure' ? 0 : NaN);
  const rel = fin(value) && fin(e) ? (value !== 0 ? e / Math.abs(value) : (e === 0 ? 0 : Infinity)) : NaN;
  let show = true, reason = '';
  if (level === 'hidden') { show = false; reason = o.hiddenReason || '這一項還沒有驗證，不顯示'; }
  else if (missing.length) { show = false; reason = `填${missing.join('、')}後顯示`; }
  else if (!fin(value)) { show = false; reason = o.noValueReason || '這支影片量不到這一項'; }
  else if (level === 'estimate' && !fin(e)) { show = false; reason = '算不出誤差範圍'; }
  else if (level === 'estimate' && rel > maxRel) { show = false; reason = `這支影片估不準：誤差約 ±${Math.round(rel * 100)} %，超過 ${Math.round(maxRel * 100)} %`; }
  return {
    value: fin(value) ? value : null, err: fin(e) ? e : null, rel: fin(rel) ? rel : null, level, show, reason,
    inputs, missing, note: o.note || '', formula: o.formula || '', refs: o.refs || [],
  };
}

/** 數值微分的步長：相對 1e-6（最小 1e-9），中央差分。 */
const stepOf = (x, rel) => Math.max(Math.abs(x) * rel, 1e-9);

/**
 * 一階誤差傳遞：σ_f² = Σ (∂f/∂x_i · σ_i)² + Σ extra²。偏微分用中央差分。
 * inputs 是物件時 fn({ 名稱: 值 })；是陣列時 fn(...值)。σ 是 0 的輸入不微分（省時間），偏微分記成 0。
 */
export function propagate(fn, inputs, o = {}) {
  const isArr = Array.isArray(inputs);
  const keys = isArr ? inputs.map((_, i) => i) : Object.keys(inputs);
  const vals = keys.map(k => valOf(inputs[k]));
  const sds = keys.map(k => sdOf(inputs[k]));
  const call = (vs) => (isArr ? fn(...vs) : fn(Object.fromEntries(keys.map((k, i) => [k, vs[i]]))));
  const value = call(vals);
  const rel = fin(o.rel) ? o.rel : 1e-6;
  const partials = [], contrib = [];
  let s2 = 0;
  for (let i = 0; i < keys.length; i++) {
    if (!(sds[i] > 0) || !fin(vals[i])) { partials.push(0); contrib.push(0); continue; }
    const hh = stepOf(vals[i], rel);
    const up = vals.slice(), dn = vals.slice();
    up[i] += hh; dn[i] -= hh;
    const d = (call(up) - call(dn)) / (2 * hh);
    partials.push(d);
    const c = Math.abs(d * sds[i]);
    contrib.push(c);
    s2 += c * c;
  }
  const extra = (o.extra || []).filter(fin).map(Math.abs);
  for (const x of extra) s2 += x * x;
  const named = (arr) => (isArr ? arr : Object.fromEntries(keys.map((k, i) => [k, arr[i]])));
  const out = { value, err: Math.sqrt(s2), partials: named(partials), contrib: named(contrib) };
  out.contrib.extra = extra;
  return out;
}

/** 數字的字串：固定小數位數，負號用「−」。 */
export function fmtNum(v, digits = 0) {
  if (!fin(v)) return '—';
  const s = v.toFixed(Math.max(0, digits | 0));
  return (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s).replace('-', '−');
}

/**
 * 顯示用的字串。e：est() 的結果；o：{ unit（例如 'W／kg'）, digits（小數位數，預設 0）, tag（預設「估計」）, errDigits }。
 * estimate：'72 ± 9 W／kg（估計）'；measure：'72 W／kg'；不顯示：回傳 e.reason。
 */
export function fmtEst(e, o = {}) {
  if (!e || !e.show) return e?.reason || '—';
  const d = o.digits ?? 0, ed = o.errDigits ?? d;
  const u = o.unit ? ` ${o.unit}` : '';
  if (e.level === 'measure') return `${fmtNum(e.value, d)}${u}`;
  return `${fmtNum(e.value, d)} ± ${fmtNum(e.err, ed)}${u}（${o.tag || LEVEL_NAME.estimate}）`;
}

/** 閘門表裡這一項的等級。值可以是字串或 { level }；不認得 → 'hidden'。 */
export function gateOf(table, key) {
  const v = table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
  const lv = v != null && typeof v === 'object' ? v.level : v;
  return LEVELS.includes(lv) ? lv : 'hidden';
}

/** 等級取比較嚴格的一個，重算 show／reason。 */
export function gated(table, key, e) {
  const g = gateOf(table, key);
  const level = RANK[g] > RANK[e.level] ? g : e.level;
  if (level === e.level) return e;
  return est(e.value, e.err, { level, inputs: e.inputs, missing: e.missing, note: e.note, formula: e.formula, refs: e.refs });
}
