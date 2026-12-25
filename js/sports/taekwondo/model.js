// 跆拳道比賽紀錄的資料模型（規格 5.1）：建立、驗證與補預設、增刪改事件與回合。所有修改函式都回傳新的 match（不改傳進來的那份）。
import { SIDES, KINDS, TECH_NAMES, TARGETS, LEGS, STANCES, SITUATIONS, GAMJEOM_REASONS, METHODS, EARLY_METHODS, POINT_KEYS, TIE_BREAK, ROUND_SEC, defaultRules } from './vocab.js';

export const VERSION = 1;
const clone = (o) => JSON.parse(JSON.stringify(o));
const nowIso = () => new Date().toISOString();
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const nullOr = (v, ok) => v === null || v === undefined || ok(v);
export const cleanText = (v, max = 200) => (isStr(v) ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max) : '');
const eid = (n) => `E${String(n).padStart(3, '0')}`;

export function makeMatchId(t = nowIso(), random = Math.random) {
  let suf = '';
  for (let k = 0; k < 4; k++) suf += Math.floor(random() * 36).toString(36);
  return `tkd-${(Date.parse(t) || Date.now()).toString(36)}-${suf}`;
}

/** 一筆空事件（id 由 addEvent 決定）。 */
export function newEvent(o = {}) {
  return {
    id: o.id ?? '', round: o.round ?? 1, t: isNum(o.t) ? o.t : null, kind: o.kind ?? 'score', by: o.by ?? 'chung',
    technique: o.technique ?? null, target: o.target ?? null, turning: o.turning ?? null, points: isNum(o.points) ? o.points : null,
    delta: isNum(o.delta) ? o.delta : 0, leg: o.leg ?? null, stance: o.stance ?? null, situation: o.situation ?? null, reason: o.reason ?? null, note: o.note ?? '',
  };
}
const newRound = (no, golden = false) => ({ no, golden, tStart: null, tEnd: null, pauses: [], decision: null });

/** 事件排序：依回合（穩定）；同一回合裡全部都有時間時依時間（相同時間保持輸入順序）。 */
export function sortEvents(events) {
  const byR = new Map();
  events.forEach((e, i) => { if (!byR.has(e.round)) byR.set(e.round, []); byR.get(e.round).push([e, i]); });
  const out = [];
  for (const r of [...byR.keys()].sort((a, b) => a - b)) {
    const list = byR.get(r);
    if (list.every(([e]) => isNum(e.t))) list.sort((a, b) => a[0].t - b[0].t || a[1] - b[1]);
    out.push(...list.map(x => x[0]));
  }
  return out;
}

/**
 * 建立新比賽。opts：{ title, date, event, division, chung:{name,team}, hong, perspective, format, rules（覆蓋）, video, trackAttempts, id, now, random, demo, events, rounds }
 */
export function createMatch(opts = {}) {
  const t = opts.now || nowIso();
  const rules = { ...defaultRules(opts.format || opts.rules?.format || 'bo3'), ...(opts.rules || {}) };
  rules.points = { ...defaultRules().points, ...(opts.rules?.points || {}) };
  const raw = {
    sport: 'taekwondo', version: VERSION, id: opts.id || makeMatchId(t, opts.random), createdAt: t, updatedAt: t,
    meta: {
      title: opts.title || '', date: opts.date || '', event: opts.event || '', division: opts.division || '',
      chung: { name: opts.chung?.name || '', team: opts.chung?.team || '' }, hong: { name: opts.hong?.name || '', team: opts.hong?.team || '' },
      perspective: opts.perspective ?? null, rules, video: opts.video || null, trackAttempts: !!opts.trackAttempts, ...(opts.demo ? { demo: true } : {}),
    },
    rounds: opts.rounds || [newRound(1)],
    events: (opts.events || []).map((e, i) => newEvent({ ...e, id: e.id || eid(i + 1) })),
    ended: opts.ended ?? null,
  };
  const r = validateMatch(raw);
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r.match;
}

// ---------- 修改 ----------
const touch = (m, opts) => { m.events = sortEvents(m.events); m.rounds.sort((a, b) => a.no - b.no); if (opts?.touch !== false) m.updatedAt = opts?.now || nowIso(); return m; };
const nextId = (m) => eid(1 + Math.max(0, ...m.events.map(e => Number(String(e.id).slice(1)) || 0)));
export function addEvent(match, ev, opts) { const m = clone(match); const e = newEvent({ ...ev, id: nextId(m) }); m.events.push(e); ensureRound(m, e.round); return touch(m, opts); }
export function updateEvent(match, id, patch, opts) { const m = clone(match); const e = m.events.find(x => x.id === id); if (!e) return match; Object.assign(e, clone(patch)); ensureRound(m, e.round); return touch(m, opts); }
export function removeEvent(match, id, opts) { const m = clone(match); m.events = m.events.filter(x => x.id !== id); return touch(m, opts); }
function ensureRound(m, no) { if (Number.isInteger(no) && no >= 1 && !m.rounds.some(r => r.no === no)) m.rounds.push(newRound(no, m.meta.rules.format === 'cumulative' && !!m.meta.rules.golden && no === m.meta.rules.rounds + 1)); }
/** 改一個回合（沒有就建立）。 */
export function updateRound(match, no, patch, opts) { const m = clone(match); ensureRound(m, no); Object.assign(m.rounds.find(r => r.no === no), clone(patch)); return touch(m, opts); }
export function updateMeta(match, patch, opts) { const m = clone(match); Object.assign(m.meta, clone(patch)); return touch(m, opts); }
export function setEnded(match, ended, opts) { const m = clone(match); m.ended = ended ? clone(ended) : null; return touch(m, opts); }

// ---------- 驗證 ----------
function checkRules(r, errors) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push('缺少規則設定（rules）'); return null; }
  const out = defaultRules(r.format === 'cumulative' ? 'cumulative' : 'bo3');
  if (r.format != null && !['bo3', 'cumulative'].includes(r.format)) errors.push(`賽制只能是 bo3 或 cumulative：${r.format}`);
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (r.rounds != null) { if (int(r.rounds, 1, 5)) out.rounds = r.rounds; else errors.push(`回合數不正確：${r.rounds}`); }
  // 每回合獨立計分要分得出勝負：回合數只能是奇數（2 或 4 回合會出現第 1 回合就決定比賽，或 2-2 沒有勝方）
  if (out.format === 'bo3' && out.rounds % 2 === 0) errors.push(`每回合獨立計分的回合數要是奇數（1、3、5）：${out.rounds}`);
  if (r.roundSec != null) { if (ROUND_SEC.includes(r.roundSec) || int(r.roundSec, 10, 600)) out.roundSec = r.roundSec; else errors.push(`每回合秒數不正確：${r.roundSec}`); }
  if (r.restSec != null) { if (int(r.restSec, 0, 600)) out.restSec = r.restSec; else errors.push(`休息秒數不正確：${r.restSec}`); }
  if (r.gap !== undefined) { if (r.gap === null || int(r.gap, 1, 200)) out.gap = r.gap; else errors.push(`分差勝不正確：${r.gap}`); }
  if (r.gamjeomLimit !== undefined) { if (r.gamjeomLimit === null || int(r.gamjeomLimit, 1, 50)) out.gamjeomLimit = r.gamjeomLimit; else errors.push(`減分上限不正確：${r.gamjeomLimit}`); }
  if (r.tieBreak != null) { if (Array.isArray(r.tieBreak) && r.tieBreak.every(x => TIE_BREAK.includes(x)) && new Set(r.tieBreak).size === r.tieBreak.length) out.tieBreak = [...r.tieBreak]; else errors.push('平分比較項目不正確'); }
  if (r.golden !== undefined) {
    if (r.golden === null) out.golden = null;
    else if (r.golden && int(r.golden.sec, 10, 600) && int(r.golden.winPoints, 1, 100) && int(r.golden.loseGamjeom, 1, 50)) out.golden = { sec: r.golden.sec, winPoints: r.golden.winPoints, loseGamjeom: r.golden.loseGamjeom };
    else errors.push('黃金回合設定不正確');
  }
  if (r.points != null) {
    if (typeof r.points !== 'object') errors.push('分值表不正確');
    else for (const k of POINT_KEYS) if (r.points[k] != null) { if (int(r.points[k], 0, 100)) out.points[k] = r.points[k]; else errors.push(`分值表的 ${k} 不正確：${r.points[k]}`); }
  }
  return out;
}

/** 驗證並補預設：{ ok, errors, match }。拒絕壞資料、錯的 sport、較新的 version，給中文原因。 */
export function validateMatch(obj) {
  const errors = [];
  const fail = () => ({ ok: false, errors, match: null });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { errors.push('不是比賽紀錄（應該是一個物件）'); return fail(); }
  if (obj.sport !== 'taekwondo') { errors.push(`這不是跆拳道的紀錄（sport 是「${cleanText(String(obj.sport ?? '未填'), 40)}」）`); return fail(); }
  const version = obj.version ?? 1;
  if (!Number.isInteger(version) || version < 1) { errors.push(`版本號不正確：${obj.version}`); return fail(); }
  if (version > VERSION) { errors.push(`這份紀錄是較新的版本（第 ${version} 版），這個程式只認得到第 ${VERSION} 版，請更新程式後再匯入`); return fail(); }
  const meta = obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta) ? obj.meta : null;
  if (!meta) { errors.push('缺少比賽資訊（meta）'); return fail(); }
  const rules = checkRules(meta.rules, errors);
  if (!rules) return fail();
  const side = (k) => ({ name: cleanText(meta[k]?.name, 60), team: cleanText(meta[k]?.team, 60) });
  if (!nullOr(meta.perspective, v => SIDES.includes(v))) errors.push(`「我方」只能是 chung、hong 或不指定：${meta.perspective}`);
  const out = {
    sport: 'taekwondo', version: VERSION,
    id: isStr(obj.id) && /^[A-Za-z0-9_-]{4,40}$/.test(obj.id) ? obj.id : makeMatchId(),
    createdAt: isStr(obj.createdAt) ? obj.createdAt : nowIso(), updatedAt: isStr(obj.updatedAt) ? obj.updatedAt : nowIso(),
    meta: {
      title: cleanText(meta.title, 120), date: cleanText(meta.date, 20), event: cleanText(meta.event, 120), division: cleanText(meta.division, 60),
      chung: side('chung'), hong: side('hong'), perspective: meta.perspective ?? null, rules,
      video: meta.video && typeof meta.video === 'object' ? { name: cleanText(meta.video.name, 200), duration: isNum(meta.video.duration) ? meta.video.duration : null } : null,
      trackAttempts: meta.trackAttempts === true, ...(meta.demo === true ? { demo: true } : {}),
    },
    rounds: [], events: [], ended: null,
  };
  const maxNo = rules.rounds + 1;
  if (obj.rounds !== undefined && !Array.isArray(obj.rounds)) { errors.push('rounds 應該是陣列'); return fail(); }
  for (const r of obj.rounds || []) {
    if (!r || typeof r !== 'object' || !Number.isInteger(r.no) || r.no < 1 || r.no > maxNo) { errors.push(`回合編號不正確：${r?.no}`); continue; }
    if (out.rounds.some(x => x.no === r.no)) { errors.push(`第 ${r.no} 回合重複`); continue; }
    if (!nullOr(r.tStart, isNum) || !nullOr(r.tEnd, isNum)) { errors.push(`第 ${r.no} 回合的時間不是數字`); continue; }
    if (isNum(r.tStart) && isNum(r.tEnd) && r.tEnd < r.tStart) { errors.push(`第 ${r.no} 回合結束早於開始`); continue; }
    const pauses = Array.isArray(r.pauses) ? r.pauses : [];
    if (pauses.some(p => !Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !nullOr(p[1], isNum) || (isNum(p[1]) && p[1] < p[0]))) { errors.push(`第 ${r.no} 回合的暫停不正確`); continue; }
    if (r.decision != null && !(SIDES.includes(r.decision.winner) && nullOr(r.decision.method, v => METHODS.includes(v)))) { errors.push(`第 ${r.no} 回合的判定不正確`); continue; }
    out.rounds.push({ no: r.no, golden: r.golden === true, tStart: r.tStart ?? null, tEnd: r.tEnd ?? null, pauses: pauses.map(p => [p[0], p[1] ?? null]), decision: r.decision ? { winner: r.decision.winner, method: r.decision.method || 'SUP' } : null });
  }
  if (!out.rounds.length) out.rounds.push(newRound(1));
  out.rounds.sort((a, b) => a.no - b.no);
  if (obj.events !== undefined && !Array.isArray(obj.events)) { errors.push('events 應該是陣列'); return fail(); }
  if ((obj.events || []).length > 3000) { errors.push('事件超過 3000 筆'); return fail(); }
  const ids = new Set();
  (obj.events || []).forEach((e, i) => {
    const tag = `第 ${i + 1} 筆事件`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) { errors.push(`${tag} 不是物件`); return; }
    const e0 = errors.length;
    if (!KINDS.includes(e.kind)) errors.push(`${tag} 的種類不正確：${cleanText(String(e.kind), 20)}`);
    if (!SIDES.includes(e.by)) errors.push(`${tag} 的一方不正確：${cleanText(String(e.by), 20)}`);
    if (!Number.isInteger(e.round) || e.round < 1 || e.round > maxNo) errors.push(`${tag} 的回合不正確：${e.round}`);
    if (!nullOr(e.t, isNum)) errors.push(`${tag} 的時間不是數字`);
    if (!nullOr(e.technique, v => TECH_NAMES.includes(v))) errors.push(`${tag} 的技術不認得：${cleanText(String(e.technique), 20)}`);
    if (!nullOr(e.target, v => TARGETS.includes(v))) errors.push(`${tag} 的部位不正確：${e.target}`);
    if (!nullOr(e.turning, v => typeof v === 'boolean')) errors.push(`${tag} 的轉身只能是 true／false`);
    if (!nullOr(e.points, v => Number.isInteger(v) && v >= 0 && v <= 100)) errors.push(`${tag} 的分數不正確：${e.points}`);
    if (!nullOr(e.delta, v => Number.isInteger(v) && Math.abs(v) <= 100)) errors.push(`${tag} 的修正分數不正確：${e.delta}`);
    if (!nullOr(e.leg, v => LEGS.includes(v))) errors.push(`${tag} 的腳不正確：${e.leg}`);
    if (!nullOr(e.stance, v => STANCES.includes(v))) errors.push(`${tag} 的前後腳不正確`);
    if (!nullOr(e.situation, v => SITUATIONS.includes(v))) errors.push(`${tag} 的情境不正確`);
    if (!nullOr(e.reason, v => GAMJEOM_REASONS.includes(v))) errors.push(`${tag} 的減分原因不正確`);
    if (e.note != null && !isStr(e.note)) errors.push(`${tag} 的備註不是文字`);
    if (errors.length > e0) return;
    let id = isStr(e.id) && /^E\d{1,5}$/.test(e.id) && !ids.has(e.id) ? e.id : null;
    out.events.push({ ...newEvent({ ...e, note: cleanText(e.note, 300) }), id });
    if (id) ids.add(id);
  });
  // 沒有 id（或重複）的補上
  let n = Math.max(0, ...[...ids].map(x => Number(x.slice(1))));
  for (const e of out.events) if (!e.id) e.id = eid(++n);
  if (obj.ended != null) {
    const x = obj.ended;
    if (!x || typeof x !== 'object' || !Number.isInteger(x.round) || x.round < 1 || x.round > maxNo || !SIDES.includes(x.winner) || !EARLY_METHODS.includes(x.method) || !nullOr(x.t, isNum)) errors.push('比賽提前結束的資料不正確');
    else out.ended = { round: x.round, t: x.t ?? null, winner: x.winner, method: x.method };
  }
  if (errors.length) return fail();
  out.events = sortEvents(out.events);
  return { ok: true, errors: [], match: out };
}

export function parseMatchJson(text) {
  if (String(text).length > 5_000_000) return { ok: false, errors: ['檔案太大（超過 5 MB）'], match: null };
  let obj;
  try { obj = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`不是有效的 JSON：${e.message}`], match: null }; }
  return validateMatch(obj);
}
export const matchJson = (m) => JSON.stringify(m, null, 2);

/** 介面用的復原步數（規格：至少 30 步）。 */
export const UNDO_LIMIT = 100;
/** 復原／重做（每一步存整份 match）。介面（taekwondo-tag.js）用的就是這一個。 */
export function createUndo(limit = UNDO_LIMIT) {
  let past = [], future = [];
  return {
    push(prev) { past.push(prev); if (past.length > limit) past.shift(); future = []; },
    undo(cur) { if (!past.length) return null; future.push(cur); return past.pop(); },
    redo(cur) { if (!future.length) return null; past.push(cur); return future.pop(); },
    get canUndo() { return past.length > 0; }, get canRedo() { return future.length > 0; }, get depth() { return past.length; },
    clear() { past = []; future = []; },
  };
}
/** 這場比賽已知最晚的時間（事件、回合開始與結束、暫停）：沒有影片時，重新打開比賽後碼表從這裡接著走。 */
export function latestTime(m) {
  let t = 0;
  for (const e of m.events) if (isNum(e.t)) t = Math.max(t, e.t);
  for (const r of m.rounds) { for (const v of [r.tStart, r.tEnd]) if (isNum(v)) t = Math.max(t, v); for (const p of r.pauses) for (const v of p) if (isNum(v)) t = Math.max(t, v); }
  return t;
}
/** 某一回合計分事件的最晚時間（回合結束不能早於它）。 */
export const latestEventTime = (m, no) => Math.max(-Infinity, ...m.events.filter(e => e.round === no && isNum(e.t)).map(e => e.t));
