// 每回合「本回合量到的」（docs/badminton/SCIENCE_SPEC.md A.5）：只陳述量到的事實，不下教練式的判斷。純計算，不碰 DOM，Node 可測。
//
//   rallyFacts(match, rallyId, o) → [{ id, text, metrics:[代碼…], level, auto }]，最多 2 句；沒有合格的句子時回傳 [NO_FACTS 那一句]。
//   句子都來自固定模板（FACT_TEMPLATES），每句至少含一個具名指標的數字。
//   選句：先濾掉來源指標是隱藏或估不準（show 為 false）的句子；其餘依「這一回合的值在整場分布裡多極端」（百分位離 50 的距離）排序，
//   同分用模板的固定順序。同一份紀錄永遠產生同一句。
//   用語規則（tests/unit/badminton-sci-facts.test.mjs 逐條檢查全部模板與模擬回合的輸出）：
//     1. 不含 FACT_BANNED 裡的評價或指示用語（清單寫在這裡，測試讀同一份）。
//     2. 不推論原因、不預測、不比較兩位球員誰「比較好」；可以並列兩人的數字。
//     3. 用到自動未確認的資料時句尾加「（自動，未確認）」；用到估計值時保留 ±。
//     4. 沒有任何合格句子時顯示 NO_FACTS。
import { fmtNum } from '../shared/estimate.js';
import { shotIntervals } from './sci-trail.js';
import { distRally } from './sci-load.js';
import { baseDistSummary, lungeSummary } from './sci-footwork.js';
import { jumpSummary, rallyWindows } from './sci-jump.js';
import { rallyDuration } from './derive.js';
import { nearTeamAt, sideChangesOf } from './rules.js';
import { playersOf, TEAM_NAME } from './vocab.js';

export const FACT_BANNED = ['好', '差', '太', '不足', '應該', '要', '需', '建議你', '失誤原因', '問題', '優', '劣', '懶', '慢了', '快了'];
export const NO_FACTS = '這一回合沒有可陳述的量測';
export const AUTO_SUFFIX = '（自動，未確認）';
export const FACTS_TITLE = '本回合量到的';
/** 模板（固定順序＝同分時的順序）。text(v) 只用數字與名稱組句子。 */
export const FACT_TEMPLATES = [
  { id: 'shots', metrics: ['shots', 'duration'], text: (v) => `本回合 ${v.n} 拍、${fmtNum(v.sec, 1)} 秒${v.most ? '，是這一局拍數最多的回合' : ''}。` },
  { id: 'interval', metrics: ['interval'], text: (v) => `擊球間隔中位數 ${v.med}秒；最短 ${v.min}秒（第 ${v.k} 拍）。` },
  { id: 'dist', metrics: ['distRally', 'jumpCount'], text: (v) => `${v.name} 移動 ${fmtNum(v.d, 1)} ± ${fmtNum(v.e, 1)} m（估計）${v.j != null ? `；起跳 ${v.j} 次` : ''}。` },
  { id: 'base', metrics: ['baseDist'], text: (v) => `對方擊球時，${v.name} 離場地中心的距離中位數 ${fmtNum(v.d, 1)} ± ${fmtNum(v.e, 1)} m（估計）。` },
  { id: 'jumps', metrics: ['jumpCount'], text: (v) => `${v.name} 起跳 ${v.n} 次，其中起跳殺球 ${v.k} 次。` },
  { id: 'lunges', metrics: ['lungeCount'], text: (v) => `${v.name} 跨步 ${v.n} 次（前場 ${v.f} 次）。` },
];
const T = Object.fromEntries(FACT_TEMPLATES.map((t, i) => [t.id, { ...t, order: i }]));
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
/** 百分位（0–100）：比它小的比例＋一半的同值。 */
export function percentile(all, v) {
  const a = all.filter(fin);
  if (!a.length || !fin(v)) return 50;
  const lt = a.filter(x => x < v).length, eq = a.filter(x => x === v).length;
  return 100 * (lt + eq / 2) / a.length;
}
const isAutoShot = (s) => (s.auto?.fields || []).includes('t');

/** 一位球員的名稱：設定裡的名字，沒有就「我方 A」「對方 1」。 */
export function playerName(match, code) {
  const [team, id] = code.split('_');
  const m = (team === 'Us' ? match.meta.us : match.meta.opp).players.find(p => p.id === id);
  return m?.name ? m.name : `${TEAM_NAME[team]} ${id}`;
}

/** 每個回合各模板的主要數值（給百分位用）。快取在 o.cache（同一份紀錄重算時用）。 */
function rallyValues(match, w, o) {
  const r = w.r;
  const i = match.rallies.indexOf(r);
  const v = {};
  const shots = r.shots.filter(s => fin(s.t));
  v.shots = r.shots.length || null;
  const iv = shotIntervals(match, i).map(x => x.interval).filter(e => e && e.show);
  v.interval = iv.length >= 2 ? median(iv.map(e => e.value)) : null;
  v.auto = r.shots.some(isAutoShot) || !!r.auto;
  v.ivs = iv;
  void shots;
  return v;
}

/** 這一回合的近端球員代碼（回合中間那一刻）。 */
function nearOf(match, w) {
  const info = match.track?.load;
  if (!info) return [];
  const team = nearTeamAt(sideChangesOf(match), (w.a + w.b) / 2, info.nearTeam);
  return playersOf(team, match.meta.discipline).map(p => `${team}_${p}`);
}

/**
 * 見檔頭。o：{ max（最多幾句，預設 2）}。回傳句子陣列。
 */
export function rallyFacts(match, rallyId, o = {}) {
  const max = o.max ?? 2;
  const all = rallyWindows(match);
  const w = all.find(x => x.id === rallyId);
  if (!w) return [{ id: 'none', text: NO_FACTS, metrics: [], level: null, auto: false }];
  const r = w.r;
  const sameGame = all.filter(x => (x.r.game ?? 1) === (r.game ?? 1));
  const vals = new Map(all.map(x => [x.id, rallyValues(match, x, o)]));
  const me = vals.get(rallyId);
  const cands = [];
  const suffix = (auto) => (auto ? AUTO_SUFFIX : '');
  const add = (id, v, primary, pool, auto, level) => {
    const text = T[id].text(v).replace(/。$/, `${suffix(auto)}。`);
    cands.push({ id, text, metrics: T[id].metrics, level, auto, score: Math.abs(percentile(pool, primary) - 50), order: T[id].order });
  };
  // 1. 拍數與時長
  const sec = rallyDuration(r);
  if (me.shots && fin(sec)) {
    const ns = sameGame.map(x => vals.get(x.id).shots).filter(fin);
    const most = ns.length >= 2 && me.shots === Math.max(...ns) && ns.filter(n => n === me.shots).length === 1;
    add('shots', { n: me.shots, sec, most }, me.shots, all.map(x => vals.get(x.id).shots), me.auto, me.auto ? 'estimate' : 'measure');
  }
  // 2. 擊球間隔
  if (fin(me.interval)) {
    const ivRows = shotIntervals(match, match.rallies.indexOf(r)).filter(x => x.interval?.show);
    const minRow = ivRows.reduce((a, b) => (b.interval.value < a.interval.value ? b : a));
    const est0 = ivRows.some(x => x.interval.level === 'estimate');
    const dg = Math.min(...ivRows.map(x => x.digits));
    const fmtI = (e, err) => (est0 ? `${fmtNum(e, dg)} ± ${fmtNum(err, dg === 1 ? 1 : 2)} ` : `${fmtNum(e, dg)} `);
    const mErr = 1.25 * median(ivRows.map(x => x.interval.err)) / Math.sqrt(ivRows.length);
    const v = { med: fmtI(me.interval, mErr), min: fmtI(minRow.interval.value, minRow.interval.err), k: minRow.no };
    add('interval', v, me.interval, all.map(x => vals.get(x.id).interval), ivRows.some(x => x.suggested), est0 ? 'estimate' : 'measure');
  }
  // 3–6. 近端球員（遠端的姿勢類一律不說；距離只說近端）
  for (const code of nearOf(match, w)) {
    const name = playerName(match, code);
    const d = distRally(match, code, rallyId).near;
    const J = match.sci ? jumpSummary(match, code, { rallyIds: [rallyId] }) : null;
    const jOk = J && J.has && J.count.show;
    if (d.show) {
      const pool = all.map(x => { const e = distRally(match, code, x.id).near; return e.show ? e.value : null; });
      add('dist', { name, d: d.value, e: d.err, j: jOk ? J.n : null }, d.value, pool, me.auto || (jOk && J.unconfirmed > 0), 'estimate');
    } else if (jOk && J.n > 0) {
      add('jumps', { name, n: J.n, k: J.smash.show ? match.sci.jumps.filter(e => e.player === code && e.smash && e.ok !== false && e.tTo >= w.a - 0.5 && e.tTo <= w.b + 0.5).length : 0 }, J.n, all.map(x => jumpSummary(match, code, { rallyIds: [x.id] }).n), J.unconfirmed > 0, J.count.level);
    }
    const B = baseDistSummary(match, code, { rallyIds: [rallyId] });
    if (B.n >= 3 && B.value.show) {
      const pool = all.map(x => { const e = baseDistSummary(match, code, { rallyIds: [x.id] }); return e.n >= 3 && e.value.show ? e.value.value : null; });
      add('base', { name, d: B.value.value, e: B.value.err }, B.value.value, pool, B.suggested || me.auto, 'estimate');
    }
    if (match.sci) {
      const L = lungeSummary(match, code, { rallyIds: [rallyId] });
      if (L.n > 0 && L.count.show) add('lunges', { name, n: L.n, f: match.sci.lunges.filter(e => e.player === code && e.ok !== false && e.t >= w.a - 0.5 && e.t <= w.b + 0.5 && e.netDist <= 3).length }, L.n, all.map(x => lungeSummary(match, code, { rallyIds: [x.id] }).n), match.sci.lunges.some(e => e.player === code && e.ok !== true && e.t >= w.a - 0.5 && e.t <= w.b + 0.5), L.count.level);
    }
  }
  if (!cands.length) return [{ id: 'none', text: NO_FACTS, metrics: [], level: null, auto: false }];
  cands.sort((a, b) => b.score - a.score || a.order - b.order);
  return cands.slice(0, max).map(({ id, text, metrics, level, auto }) => ({ id, text, metrics, level, auto }));
}

/** 用語檢查：回傳文字裡出現的禁用語（空陣列＝沒有）。 */
export const bannedIn = (text) => FACT_BANNED.filter(w => text.includes(w));
