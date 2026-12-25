// 沙灘排球的記分表資料模型（docs/beach-volleyball/SPEC.md 4.1、5.4）。純函式，Node 可直接測。
// 比分、發球者、換邊不存，由 rules.js 重算。這裡只管資料的形狀、驗證與編輯（每個編輯都回傳新的 match，不改原物件）。
import { DEFAULT_SCORING, other, scoreTimeline } from './rules.js';

export const SPORT = 'beach-volleyball';
export const VERSION = 1;

/** 回合怎麼結束的（5.4）。who：得分方是誰——'serve' 發球隊、'receive' 接發隊、'attack' 進攻方、'defend' 防守方、'any' 都可以。 */
export const END_TYPES = [
  { id: '發球得分', who: 'serve', extra: ['receiver'] },
  { id: '發球失誤', who: 'receive', extra: [] },
  { id: '攻擊得分', who: 'any', extra: ['attacker', 'attackKind', 'attackDir'] },
  { id: '攻擊失誤', who: 'any', extra: ['attacker'] },
  { id: '攔網得分', who: 'any', extra: ['attacker'] },
  { id: '對方失誤', who: 'any', extra: [] },
  { id: '犯規', who: 'any', extra: [] },
  { id: '其他', who: 'any', extra: [] },
];
export const END_TYPE_IDS = END_TYPES.map(e => e.id);
export const ATTACK_KINDS = ['扣球', '吊球', '二次進攻'];
export const ATTACK_DIRS = ['直線', '斜線', '中路'];
export const SERVE_KINDS = ['跳發', '跳飄', '站飄', '下手'];
export const SIDES = ['left', 'right', 'near', 'far'];

/** 依得分方與這一分的發球隊過濾結束方式：得分方是接發隊時不顯示「發球得分」，是發球隊時不顯示「發球失誤」。 */
export function endTypeOptions(winner, serveTeam) {
  if (!winner || !serveTeam) return END_TYPE_IDS.slice();
  const isServe = winner === serveTeam;
  return END_TYPES.filter(e => e.who === 'any' || (e.who === 'serve' ? isServe : !isServe)).map(e => e.id);
}

let seq = 0;
const newId = (n) => `R${String(n).padStart(3, '0')}`;

export function createMatch(opts = {}) {
  const now = opts.now ?? Date.now();
  return {
    sport: SPORT, version: VERSION,
    id: opts.id ?? `bv-${now.toString(36)}-${(seq++).toString(36)}`, createdAt: now, updatedAt: now,
    meta: {
      title: opts.title ?? '', date: opts.date ?? '', event: opts.event ?? '', venue: opts.venue ?? '',
      scoring: { ...DEFAULT_SCORING, ...(opts.scoring || {}) },
      netHeight: opts.netHeight ?? 2.43,
      us: { name: opts.usName ?? '我方', players: [{ id: 'A', name: opts.usPlayers?.[0] ?? '甲' }, { id: 'B', name: opts.usPlayers?.[1] ?? '乙' }] },
      opp: { name: opts.oppName ?? '對方', players: [{ id: '1', name: opts.oppPlayers?.[0] ?? '1 號' }, { id: '2', name: opts.oppPlayers?.[1] ?? '2 號' }] },
      video: opts.video ?? null,
      usSideAtStart: opts.usSideAtStart ?? null,
      ...(opts.startScore ? { startScore: opts.startScore } : {}),
      ...(opts.edited ? { edited: true } : {}),
    },
    sets: [{ no: 1, serveTeam: opts.serveTeam ?? 'Us', serveOrder: { Us: opts.usOrder ?? ['A', 'B'], Opp: opts.oppOrder ?? ['1', '2'] } }],
    rallies: [],
  };
}

export function blankRally(match, fields = {}) {
  const n = (match.rallies ?? []).reduce((m, r) => Math.max(m, +String(r.id).replace(/\D/g, '') || 0), 0) + 1;
  return {
    id: newId(n), set: fields.set ?? 1, kind: 'point', tStart: null, tEnd: null, winner: null, endType: null,
    receiver: null, attacker: null, attackKind: null, attackDir: null, serveKind: null, touches: null, override: null, note: '',
    ...fields,
  };
}

const touch = (m, now) => ({ ...m, updatedAt: now ?? Date.now() });
export function addRally(match, fields = {}, now) { return touch({ ...match, rallies: [...match.rallies, blankRally(match, fields)] }, now); }
export function insertRally(match, index, fields = {}, now) { const r = [...match.rallies]; r.splice(index, 0, blankRally(match, fields)); return touch({ ...match, rallies: r }, now); }
export function updateRally(match, id, patch, now) { return touch({ ...match, rallies: match.rallies.map(r => (r.id === id ? { ...r, ...patch } : r)) }, now); }
export function deleteRally(match, id, now) { return touch({ ...match, rallies: match.rallies.filter(r => r.id !== id) }, now); }
/** 設定或改某一局的資訊（發球隊、發球順序、起始邊）。 */
export function setSetInfo(match, no, patch, now) {
  const sets = [...(match.sets ?? [])];
  const i = sets.findIndex(s => s.no === no);
  if (i >= 0) sets[i] = { ...sets[i], ...patch }; else sets.push({ no, ...patch });
  sets.sort((a, b) => a.no - b.no);
  return touch({ ...match, sets }, now);
}

const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const nullable = (v, f) => v == null || f(v);

/** 驗證匯入或讀回來的紀錄：{ ok, errors, match }。錯的 sport、較新的 version、壞資料都拒絕。 */
export function validateMatch(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['不是一份紀錄。'], match: null };
  if (obj.sport !== SPORT) errors.push(`這不是沙灘排球的紀錄（sport＝${String(obj.sport)}）。`);
  if (!isNum(obj.version)) errors.push('缺少版本號。');
  else if (obj.version > VERSION) errors.push(`紀錄的版本（${obj.version}）比這個程式新，請更新後再開。`);
  const m = obj.meta;
  const ids = { Us: [], Opp: [] };
  const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!m || typeof m !== 'object') errors.push('缺少比賽資訊（meta）。');
  else {
    for (const k of ['title', 'date', 'event', 'venue']) if (!nullable(m[k], isStr)) errors.push(`比賽資訊 ${k} 要是文字。`);
    for (const [t, T] of [['us', 'Us'], ['opp', 'Opp']]) {
      const team = m[t];
      if (!team || !nullable(team.name, isStr) || !Array.isArray(team.players) || team.players.length !== 2 || !team.players.every(p => p && isStr(p.id) && p.id && nullable(p.name, isStr))) errors.push(`${t === 'us' ? '我方' : '對方'}要剛好兩位球員。`);
      else ids[T] = team.players.map(p => p.id);
    }
    const all = [...ids.Us, ...ids.Opp];
    if (new Set(all).size !== all.length) errors.push('四位球員的代號不能重複。');
    if (m.scoring != null) {
      const s = m.scoring;
      if (typeof s !== 'object') errors.push('計分設定不對。');
      else {
        // 有寫就要是數字（null、文字都不收；沒寫才用預設值）。cap、ttoAt 的 null 是「沒有」的意思，可以
        for (const k of ['setPoints', 'finalSetPoints', 'switchEvery', 'finalSwitchEvery']) if (k in s && !intIn(s[k], 1, 99)) errors.push(`計分設定 ${k} 不對。`);
        if ('bestOf' in s && !(intIn(s.bestOf, 1, 9) && s.bestOf % 2 === 1)) errors.push('局數要是 1、3、5 這類奇數。');
        const sp = Math.max(s.setPoints ?? 21, s.finalSetPoints ?? 15);
        if (s.cap != null && !(intIn(s.cap, 1, 199) && s.cap >= sp)) errors.push('計分設定 cap（封頂）要是不小於局分的整數。');
        if (s.ttoAt != null && !intIn(s.ttoAt, 1, 199)) errors.push('計分設定 ttoAt 不對。');
      }
    }
    if (m.usSideAtStart != null && !SIDES.includes(m.usSideAtStart)) errors.push('我方一開始的位置不對。');
    if (m.startScore != null) {
      const ss = m.startScore;
      const ok = ss && typeof ss === 'object' && intIn(ss.set, 1, 9) && ss.sets && intIn(ss.sets.us ?? 0, 0, 9) && intIn(ss.sets.opp ?? 0, 0, 9) && ss.points && intIn(ss.points.us ?? 0, 0, 199) && intIn(ss.points.opp ?? 0, 0, 199);
      if (!ok) errors.push('開始時的比分（startScore）不對。');
    }
    if (m.edited != null && typeof m.edited !== 'boolean') errors.push('精華剪輯的標記不對。');
  }
  const okId = (team, v) => ids[team].includes(v);
  const goodTeamOrder = (t, o) => o == null || (Array.isArray(o) && o.length === 2 && o.every(v => okId(t, v)) && o[0] !== o[1]);
  const goodOrder = (so) => typeof so === 'object' && goodTeamOrder('Us', so.Us) && goodTeamOrder('Opp', so.Opp);
  if (!Array.isArray(obj.sets)) errors.push('缺少各局資訊（sets）。');
  else for (const s of obj.sets) {
    const bad = !s || typeof s !== 'object' || !intIn(s.no, 1, 9) || (s.serveTeam != null && !['Us', 'Opp'].includes(s.serveTeam))
      || (s.usSideAtStart != null && !SIDES.includes(s.usSideAtStart))
      || (s.serveOrder != null && !goodOrder(s.serveOrder));
    if (bad) { errors.push('各局資訊（發球隊、發球順序、起始邊）有誤。'); break; }
  }
  if (!Array.isArray(obj.rallies)) errors.push('缺少回合（rallies）。');
  else {
    const rid = new Set();
    obj.rallies.forEach((r, i) => {
      const where = `第 ${i + 1} 個回合`;
      if (!r || typeof r !== 'object') { errors.push(`${where}不是物件。`); return; }
      if (!isStr(r.id) || rid.has(r.id)) errors.push(`${where}的編號重複或缺少。`); rid.add(r.id);
      if (!intIn(r.set, 1, 9)) errors.push(`${where}的局數不對。`);
      if (!['point', 'replay'].includes(r.kind ?? 'point')) errors.push(`${where}的種類不對。`);
      if (!nullable(r.winner, v => v === 'Us' || v === 'Opp')) errors.push(`${where}的得分方不對。`);
      if (!nullable(r.endType, v => END_TYPE_IDS.includes(v))) errors.push(`${where}的結束方式不對。`);
      if (!nullable(r.attackKind, v => ATTACK_KINDS.includes(v))) errors.push(`${where}的攻擊方式不對。`);
      if (!nullable(r.attackDir, v => ATTACK_DIRS.includes(v))) errors.push(`${where}的攻擊方向不對。`);
      if (!nullable(r.serveKind, v => SERVE_KINDS.includes(v))) errors.push(`${where}的發球方式不對。`);
      if (!nullable(r.tStart, isNum) || !nullable(r.tEnd, isNum)) errors.push(`${where}的時間不對。`);
      if (!nullable(r.note, isStr)) errors.push(`${where}的備註不對。`);
      if (!nullable(r.touches, v => intIn(v, 0, 99))) errors.push(`${where}的觸球數不對。`);
      for (const k of ['receiver', 'attacker']) if (r[k] != null && !(okId('Us', r[k]) || okId('Opp', r[k]))) errors.push(`${where}的 ${k} 不是這場的球員。`);
      if (r.override != null && !(typeof r.override === 'object' && ['Us', 'Opp'].includes(r.override.serveTeam) && (r.override.server == null || okId(r.override.serveTeam, r.override.server)))) errors.push(`${where}的發球修正不對。`);
    });
  }
  if (!errors.length) {
    // 最後一關：真的算一次，算不出來的檔案不收（避免載入後畫面壞掉）
    try { scoreTimeline(obj); } catch (e) { errors.push(`這份紀錄算不出比分：${e.message}`); }
  }
  return errors.length ? { ok: false, errors, match: null } : { ok: true, errors: [], match: obj };
}

/** 紀錄的 id 不是可用的字串（沒有、數字、空字串、怪字元）或已經被用掉時，換一個新的；其他不動。存檔以 id 當鍵，沒有 id 的紀錄存了會找不回來。 */
export function withValidId(match, taken = [], now = Date.now()) {
  const ok = typeof match.id === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(match.id);
  if (ok && !taken.includes(match.id)) return match;
  let id = ok ? `${match.id}-${now.toString(36)}` : `bv-${now.toString(36)}-${(seq++).toString(36)}`;
  while (taken.includes(id)) id += 'x';
  return { ...match, id };
}

/** 讓每個回合存的局數和依比分推出的一致（改了前面的回合之後呼叫）。回傳 { match, moved }：moved＝改了幾個回合的局數。 */
export function normalizeSets(match) {
  const tl = scoreTimeline(match);
  let moved = 0;
  const rallies = match.rallies.map((r, i) => { if (tl[i].scoreKnown && tl[i].set !== r.set) { moved++; return { ...r, set: tl[i].set }; } return r; });
  return { match: moved ? { ...match, rallies } : match, moved };
}

/** 球員顯示名稱 */
export function playerName(match, pid) {
  for (const t of ['us', 'opp']) { const p = match?.meta?.[t]?.players?.find(x => x.id === pid); if (p) return p.name || pid; }
  return pid ?? '';
}
export const teamName = (match, team) => (team === 'Us' ? match?.meta?.us?.name || '我方' : team === 'Opp' ? match?.meta?.opp?.name || '對方' : '');
export { other };
