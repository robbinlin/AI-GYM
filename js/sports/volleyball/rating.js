// 排球接發球評分（docs/SPORTS_SCIENCE_SPEC.md A.3）：教練對每一次接發球給 0–3 分並選一句原因；練習模式先自評、按揭曉才看教練的分數。
// 純計算，不碰 DOM，Node 可測。分數一律是人評的：這裡沒有、也不會有任何自動評分（閘門 gates.recvAutoGrade 是 hidden，沒有實作）。
// 評分存在 opts.recvRatings（{ [事件 key]: { s: 0–3, r: 原因 id } }），跟著修正紀錄（復原／重做）與分析檔（JSON）走；
// opts 裡的評分與回合確認不影響分析（ui-replay.js 的 analysisOpts 會先拿掉）。
import { isTouch } from './ui-values.js';

export const RECV_SCORES = [0, 1, 2, 3];
/** 原因的預設選項（規格 A.3 與 E.3 的暫擬說法；教練有慣用說法時改這裡）。 */
export const RECV_REASONS = [
  { id: 'good', name: '到位' },
  { id: 'off', name: '偏離舉球員' },
  { id: 'high', name: '只能高球處理' },
  { id: 'over', name: '直接過網' },
  { id: 'error', name: '直接失誤' },
];
export const REASON_NAME = Object.fromEntries(RECV_REASONS.map(r => [r.id, r.name]));
const okScore = (s) => Number.isInteger(s) && s >= 0 && s <= 3;

/** 接發球事件（依時間）。 */
export const receptions = (res) => (res?.events || []).filter(e => isTouch(e) && e.type === 'reception').sort((a, b) => a.t - b.t);

/** 整理評分：只留分數是 0–3 整數的；原因不認得的清成空字串。 */
export function cleanRatings(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (!v || !okScore(v.s)) continue;
    out[k] = { s: v.s, r: REASON_NAME[v.r] ? v.r : '' };
  }
  return out;
}

/**
 * 每位球員的平均分數表。ratings：教練的評分；o.only：只算這些事件 key（練習模式＝已揭曉的）；o.self：{ key: 自評分數 }。
 * 回傳 { rows: [{ player（追蹤 id 或 null）, team, n, mean, counts: [0 分, 1 分, 2 分, 3 分], selfN, selfMean, diffMean }], total: 同格式（player 是 'all'）, orphan, unrated }。
 * orphan：有評分、但事件已經不是接發球（類型改掉或刪掉）的數目；unrated：接發球裡教練還沒評的數目（只算 only 範圍內）。
 */
export function ratingRows(res, ratings = {}, o = {}) {
  const recv = receptions(res);
  const keys = new Set(recv.map(e => String(e.key)));
  const only = o.only ? new Set([...o.only].map(String)) : null;
  const self = o.self || {};
  const by = new Map();
  const row = (player, team) => ({ player, team, n: 0, sum: 0, counts: [0, 0, 0, 0], selfN: 0, selfSum: 0, diffN: 0, diffSum: 0 });
  const total = row('all', null);
  let unrated = 0;
  for (const e of recv) {
    const k = String(e.key);
    if (only && !only.has(k)) continue;
    const id = e.player ?? null;
    if (!by.has(id)) by.set(id, row(id, e.team || null));
    const R = by.get(id);
    const c = ratings[k], sv = self[k];
    if (c && okScore(c.s)) { for (const x of [R, total]) { x.n++; x.sum += c.s; x.counts[c.s]++; } } else unrated++;
    if (okScore(sv)) for (const x of [R, total]) { x.selfN++; x.selfSum += sv; }
    if (c && okScore(c.s) && okScore(sv)) for (const x of [R, total]) { x.diffN++; x.diffSum += Math.abs(sv - c.s); }
  }
  const fin = (x) => ({ player: x.player, team: x.team, n: x.n, mean: x.n ? x.sum / x.n : null, counts: x.counts, selfN: x.selfN, selfMean: x.selfN ? x.selfSum / x.selfN : null, diffMean: x.diffN ? x.diffSum / x.diffN : null });
  const rows = [...by.values()].map(fin).sort((a, b) => (a.team || '').localeCompare(b.team || '') || (a.player ?? 1e9) - (b.player ?? 1e9));
  const orphan = Object.keys(ratings || {}).filter(k => !keys.has(String(k))).length;
  return { rows, total: fin(total), orphan, unrated };
}

const csvCell = (v) => { if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return ''; const s = String(v); return /[",\n]/.test(s) || /^[=+\-@\s]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** 接發球評分 CSV：每一次接發球一列（教練沒評的分數欄留空）。 */
export function ratingsCsv(res, ratings = {}, nameOf = (id) => (id == null ? '' : `#${id}`)) {
  const rows = [['rally', 't_s', 'team', 'player', 'coach_score', 'coach_reason'].join(',')];
  for (const e of receptions(res)) {
    const c = ratings[String(e.key)];
    rows.push([e.rally + 1, e.t.toFixed(3), e.team, nameOf(e.player), c ? c.s : '', c ? REASON_NAME[c.r] || '' : ''].map(csvCell).join(','));
  }
  return rows.join('\n') + '\n';
}
