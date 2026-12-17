// 逐拍與回合層級的自動推導（規格 5.2）：隊伍交替、落點帶入、方向、主動性、隊形、時長、拍數、
// 攻守轉換、得分方與結局建議、責任人建議、主導態勢、被針對指標。
// 原則：手動填的值永遠優先；每個有效值都附上來源（'manual'｜'auto'｜null），介面用樣式區分。
import { isDoubles, other, hitterCode, playersOf, ACTIVE_TYPES, PASSIVE_TYPES, attackTypes, fastTypes, patternName, DEFAULTS } from './vocab.js';
import { isZone, directionOf } from './zones.js';
import { scoreTimeline } from './rules.js';

// 有效值與來源。手動值和自動建議相同時仍算 'auto'：介面只把「和程式建議不同」的值標成手動。
const pick = (manual, auto) => (manual != null && manual !== '' ? { v: manual, src: manual === auto ? 'auto' : 'manual' } : auto != null ? { v: auto, src: 'auto' } : { v: null, src: null });

/** 第 i 拍（從 0 起算）是哪一隊：第 1 拍是發球方，之後交替。 */
export const shotTeam = (serveTeam, i) => (i % 2 === 0 ? serveTeam : other(serveTeam));

/** 主動性建議（只看球種）。沒有球種 → null。 */
export function suggestInitiative(type) {
  if (!type) return null;
  if (ACTIVE_TYPES.includes(type)) return '主動';
  if (PASSIVE_TYPES.includes(type)) return '被動';
  return '相持';
}

/**
 * 推導一回合的每一拍。serveTeam 來自 scoreTimeline。回傳陣列，每拍：
 * { no, t, team, player, hitter, startZone, endZone, endZoneSrc, type, direction, directionSrc,
 *   initiative, initiativeSrc, formation, formationSrc }
 * 單打時 player 一律是該隊唯一的球員、formation 一律 null。
 */
export function deriveShots(match, rally, serveTeam) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const shots = rally.shots || [];
  const lastFormation = { Us: null, Opp: null };
  return shots.map((s, i) => {
    const team = shotTeam(serveTeam, i);
    const valid = playersOf(team, disc);
    const player = dbl ? (valid.includes(s.player) ? s.player : null) : valid[0];
    // 落點帶入：這一拍沒填、下一拍有起點 → 用下一拍的起點（同一個半場、同一隊視角）。最後一拍不帶入。
    const nextStart = shots[i + 1]?.startZone;
    const ez = pick(s.endZone, isZone(nextStart) ? nextStart : null);
    const dir = pick(s.direction, directionOf(s.startZone, ez.v));
    const ini = pick(s.initiative, suggestInitiative(s.type));
    let form = { v: null, src: null };
    if (dbl) {
      const auto = ini.v === '主動' ? '前後進攻' : ini.v === '被動' ? '左右平行防守' : ini.v === '相持' ? lastFormation[team] : null;
      form = pick(s.formation, auto);
      if (form.v) lastFormation[team] = form.v;
    }
    return {
      no: i + 1, t: Number.isFinite(s.t) ? s.t : null, team, player, hitter: player ? hitterCode(team, player) : team,
      startZone: isZone(s.startZone) ? s.startZone : null,
      endZone: ez.v, endZoneSrc: ez.src, type: s.type || null,
      direction: dir.v, directionSrc: dir.src, initiative: ini.v, initiativeSrc: ini.src, formation: form.v, formationSrc: form.src,
    };
  });
}

/** 回合時長：tEnd − 第一拍的 t（沒有就用 tStart）。缺資料 → null。 */
export function rallyDuration(rally) {
  const t0 = Number.isFinite(rally.shots?.[0]?.t) ? rally.shots[0].t : rally.tStart;
  return Number.isFinite(rally.tEnd) && Number.isFinite(t0) ? Math.max(0, rally.tEnd - t0) : null;
}

/** Total_Shots：有逐拍用拍數，否則用手填的 totalShots。 */
export const totalShotsOf = (rally) => (rally.shots?.length ? rally.shots.length : Number.isFinite(rally.totalShots) && rally.totalShots > 0 ? rally.totalShots : null);

/**
 * 從 from 狀態轉成 to 狀態的次數（每一隊各自看自己的序列，兩隊相加）。
 * neutral 是夾在中間不打斷的狀態（「輪轉過渡中」／「相持」）：from → neutral → to 也算一次。
 */
function countTransitions(seqByTeam, from, to, neutral) {
  let n = 0;
  for (const seq of Object.values(seqByTeam)) {
    let last = null;
    for (const v of seq) {
      if (v == null || v === neutral) continue;
      if (v === to && last === from) n++;
      last = v;
    }
  }
  return n;
}

/**
 * Transition_Cnt：雙打且有隊形資料時，數「左右平行防守 → 前後進攻」；
 * 單打或完全沒有隊形資料時，改數「被動 → 主動」。回傳 { count, basis:'formation'|'initiative' }。
 */
export function transitionCount(dshots, doubles) {
  const by = (key) => ({ Us: dshots.filter(s => s.team === 'Us').map(s => s[key]), Opp: dshots.filter(s => s.team === 'Opp').map(s => s[key]) });
  if (doubles && dshots.some(s => s.formation)) return { count: countTransitions(by('formation'), '左右平行防守', '前後進攻', '輪轉過渡中'), basis: 'formation' };
  return { count: countTransitions(by('initiative'), '被動', '主動', '相持'), basis: 'initiative' };
}

/**
 * 從最後一拍建議得分方與結局：
 *  落點 OUT／NET → 擊球方失誤，得分方是另一隊；Error_Reason 出界／下網（總拍數 ≤ 2 時改為發接發失誤）；End_Type 非受迫失誤。
 *  落點 1–9 → 擊球方得分，End_Type 主動得分。
 *  其他（沒有拍、最後一拍沒有落點）→ 全部 null。
 */
export function suggestOutcome(dshots) {
  const last = dshots.at(-1);
  if (!last) return { winner: null, endType: null, errorReason: null, error: null };
  if (last.endZone === 'OUT' || last.endZone === 'NET') {
    return {
      winner: other(last.team), endType: '非受迫失誤', error: true,
      errorReason: dshots.length <= 2 ? '發接發失誤' : last.endZone === 'OUT' ? '出界' : '下網',
    };
  }
  if (isZone(last.endZone)) return { winner: last.team, endType: '主動得分', errorReason: null, error: false };
  return { winner: null, endType: null, errorReason: null, error: null };
}

/** 一隊自己的擊球序列裡，同一位球員連續出現的最長一串。沒有 → null。 */
export function longestRun(dshots, team) {
  let best = null, cur = null, n = 0;
  for (const s of dshots) {
    if (s.team !== team) continue;
    if (s.player && s.player === cur) n++; else { cur = s.player; n = s.player ? 1 : 0; }
    if (cur && (!best || n > best.run)) best = { player: cur, run: n };
  }
  return best;
}

/**
 * 主導態勢建議（由上而下第一個符合的為準）：
 *  1 counter：得分方在這一回合曾經連續 2 拍以上「被動」（只看得分方自己的擊球），之後得分方至少有一拍「主動」，而且得分。
 *    （一直挨打、最後是對方自己失誤，不算逆轉。）
 *  2 press：得分方最後 3 次擊球裡至少 2 次是進攻類（進攻群組的球種）。
 *  3 fast：總拍數 ≥ 4，而且第 2 拍以後有填球種的擊球裡，平抽擋與網前球種佔一半以上（含一半）。不能只因為回合短就算。
 *  4 long：總拍數 ≥ 11。
 *  都不符合 → null。沒有得分方時跳過 1、2；只記回合（沒有逐拍）時只有第 4 條用得上。
 * 回傳 { pattern, rule }，rule 是 'counter'｜'press'｜'fast'｜'long'｜null。
 */
export function suggestPattern(discipline, dshots, total, winner) {
  const res = (rule) => ({ pattern: rule ? patternName(discipline, rule) : null, rule });
  if (winner && dshots.length) {
    const mine = dshots.filter(s => s.team === winner);
    let run = 0, hadRun = false, counter = false;
    for (const s of mine) {
      if (hadRun && s.initiative === '主動') { counter = true; break; }
      run = s.initiative === '被動' ? run + 1 : 0;
      if (run >= 2) hadRun = true;
    }
    if (counter) return res('counter');
    const atk = attackTypes(discipline);
    if (mine.slice(-3).filter(s => atk.includes(s.type)).length >= 2) return res('press');
  }
  const typed = dshots.slice(1).filter(s => s.type);
  const fast = fastTypes(discipline);
  if (Number.isFinite(total) && total >= 4 && typed.length > 0 && typed.filter(s => fast.includes(s.type)).length * 2 >= typed.length) return res('fast');
  if (Number.isFinite(total) && total >= 11) return res('long');
  return res(null);
}

/**
 * 「得分的那一拍」（規格 6.3）的索引，沒有就回傳 null：
 *  - 最後一拍是得分方打的、落在界內（1–9）→ 最後一拍。
 *  - 最後一拍是失分方的失誤（OUT／NET），而且 End_Type 是「受迫失誤」→ 得分方的前一拍（逼出失誤的那一拍）。
 *  - 最後一拍是失分方的「非受迫失誤」（或其他情形）→ null，對方自己送的分不算誰打出來的。
 * 標記的人把「沒接好的那一拍」記成一拍或不記，兩種記法得到同一個結果。
 * dshots 是 deriveShots 的結果；winner、endType 用有效值。
 */
export function winningShotIndex(dshots, winner, endType) {
  const k = dshots.length - 1;
  const last = dshots[k];
  if (!last || !winner) return null;
  if (last.team === winner) return isZone(last.endZone) ? k : null;
  if ((last.endZone === 'OUT' || last.endZone === 'NET') && endType === '受迫失誤' && k >= 1 && dshots[k - 1].team === winner) return k - 1;
  return null;
}

/**
 * 推導一整個回合。tl 是 scoreTimeline 這一回合的那一筆。
 * 回傳 { tl, shots（deriveShots 的結果）, total, duration, transitions:{count,basis},
 *   winner, endType, errorReason, keyPlayer, pattern（各為 { v, src }）, patternRule,
 *   targeted: { Us:{player,run,targeted}|null, Opp:… }（只有雙打）, lastShot, winShot（得分的那一拍的索引或 null） }
 */
export function deriveRally(match, i, tl, opts = {}) {
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc);
  const r = match.rallies[i];
  const shots = deriveShots(match, r, tl.serveTeam);
  const total = totalShotsOf(r);
  const sug = suggestOutcome(shots);
  const winner = pick(r.winner, sug.winner);
  // 結局與失分原因的建議只在「得分方和建議一致」時才帶，避免手動改了得分方後還留著不相符的建議
  const agree = sug.winner && winner.v === sug.winner;
  const endType = pick(r.endType, agree ? sug.endType : null);
  const errorReason = pick(r.errorReason, agree ? sug.errorReason : null);
  // 責任人：我方失誤（對方得分、而且最後一拍是我方打的失誤）時，預設最後擊球的那位
  const last = shots.at(-1);
  const usErr = winner.v === 'Opp' && last && last.team === 'Us' && (endType.v === '受迫失誤' || endType.v === '非受迫失誤');
  const keyPlayer = pick(r.keyPlayer, usErr ? last.player : null);
  const pat = suggestPattern(disc, shots, total, winner.v);
  const pattern = pick(r.pattern, pat.pattern);
  const thr = opts.targetedRun ?? DEFAULTS.targetedRun;
  const tg = (team) => { const x = longestRun(shots, team); return x ? { ...x, targeted: x.run >= thr } : null; };
  return {
    index: i, id: r.id, tl, shots, total, duration: rallyDuration(r), transitions: transitionCount(shots, dbl),
    winner, endType, errorReason, keyPlayer, pattern, patternRule: r.pattern ? null : pat.rule,
    targeted: dbl ? { Us: tg('Us'), Opp: tg('Opp') } : null, lastShot: last || null,
    winShot: winningShotIndex(shots, winner.v, endType.v),   // 「得分的那一拍」的索引（0 起算）或 null
  };
}

/** 整場一次推導（只算一次時間線）。回傳 deriveRally 結果的陣列。 */
export function deriveMatch(match, opts = {}) {
  const tl = scoreTimeline(match);
  return (match.rallies || []).map((r, i) => deriveRally(match, i, tl[i], opts));
}
