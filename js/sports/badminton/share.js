// 觀看與分享（播放時的標註、總結卡、匯出標註影片）用到的純函式：不碰 DOM，Node 可測。
// 畫面上的排版在 js/app/badminton-share*.js；這裡只決定「某一刻要顯示什麼」。
import { DISCIPLINES } from './vocab.js';
import { scoreTimeline, gameScores, startScoreOf, gamesWon } from './rules.js';
import { totalShotsOf } from './derive.js';
import { statsUpTo, shotTally, isSuggestedType, rallyStartTime, rallyEndTime, SHOT_GROUPS } from './stats.js';

/** 標註顯示多久（秒）：擊球的球種標籤、回合結束的得分橫幅。 */
export const LABEL_SEC = 0.8;
export const BANNER_SEC = 1.2;
/** 匯出單一回合時，前後多錄幾秒（讓第一拍的標籤與最後的得分橫幅完整出現）。 */
export const RALLY_PAD = { before: 1.0, after: BANNER_SEC + 0.4 };

/**
 * 影片時間 t 要疊在畫面上的東西。純函式。
 * 回傳 {
 *   stats：statsUpTo(match, t)（標頭的回合、拍數、回合時間、比分；即時數據）,
 *   label：t 前 LABEL_SEC 秒內最近的一拍 { rallyIndex, k, no, t, team, player, code, type, text（球種，沒有時「擊球」）, suggested, age, alpha } 或 null,
 *   banner：t 前 BANNER_SEC 秒內結束、得分方已知的回合 { rallyIndex, id, winner, tEnd, age, alpha } 或 null,
 *   hitter：目前擊球者的代碼（label 有球員時）或 null,
 * }
 * alpha：最後 0.2 秒淡出（0–1）。
 */
export function overlayAt(match, t, opts = {}) {
  const labelSec = opts.labelSec ?? LABEL_SEC, bannerSec = opts.bannerSec ?? BANNER_SEC;
  const tl = opts.tl || scoreTimeline(match);
  const T = Number(t);
  const stats = statsUpTo(match, T, tl);
  const fade = (age, dur) => Math.max(0, Math.min(1, (dur - age) / 0.2));
  let label = null;
  (match.rallies || []).forEach((r, i) => {
    (r.shots || []).forEach((s, k) => {
      if (!Number.isFinite(s.t) || s.t > T + 1e-9 || T - s.t >= labelSec) return;
      if (label && s.t < label.t) return;
      const team = s.team || null, player = s.player || null;
      label = {
        rallyIndex: i, k, no: s.no || k + 1, t: s.t, team, player, code: team && player ? `${team}_${player}` : null,
        type: s.type || null, text: s.type || '擊球', suggested: isSuggestedType(s), age: T - s.t, alpha: fade(T - s.t, labelSec),
      };
    });
  });
  let banner = null;
  (match.rallies || []).forEach((r, i) => {
    if (r.winner !== 'Us' && r.winner !== 'Opp') return;
    const te = rallyEndTime(r);
    if (!Number.isFinite(te) || te > T + 1e-9 || T - te >= bannerSec) return;
    if (banner && te < banner.tEnd) return;
    banner = { rallyIndex: i, id: r.id, winner: r.winner, tEnd: te, age: T - te, alpha: fade(T - te, bannerSec) };
  });
  return { stats, label, banner, hitter: label?.code || null };
}

/**
 * 影片時間 t 是不是主鏡頭的畫面（match.track.segments，自動分析才有）。沒有這項資料（手動標記、舊紀錄）一律當成是。
 * 轉播切到特寫或重播時，量到的位置對不到畫面上的人：球場線、球員代號與球種標籤都不畫，標頭與得分橫幅照常。
 */
export function inMainView(match, t, tol = 0.02) {
  const segs = match?.track?.segments;
  if (!Array.isArray(segs)) return true;
  return segs.some(([a, b]) => t >= a - tol && t <= b + tol);
}

/** 得分橫幅的文字：「<隊名>得分」（沒有填隊名時是「我方得分」「對方得分」）。 */
export function winnerText(match, winner) {
  const n = winner === 'Us' ? match.meta.us?.name || '我方' : match.meta.opp?.name || '對方';
  return `${n}得分`;
}

/**
 * 總結卡的內容（純資料）。回傳 {
 *   title, date, event, discipline（名稱）, doubles, us, opp（隊名）,
 *   games：[{ game, us, opp, complete, known }]（有回合的局；精華剪輯時 known＝false：比分未記錄）, edited（精華剪輯）, gamesWon：{ us, opp }（含影片開始前已經贏的局）,
 *   startScore：影片不是從第 1 局 0-0 開始時 { game, us, opp, gamesUs, gamesOpp }，否則 null,
 *   rallies（已記完的回合數）, totalRallies, longest：{ shots, id } | null,
 *   players：[{ code, team, player, name, shots, smashes, groups, untyped }], teams：{ Us, Opp }（shots, groups, untyped）,
 *   hasAuto（有自動分析的資料）, suggested（球種是建議值的拍數）, groups：SHOT_GROUPS（id、name）
 * }
 */
export function summaryCardData(match) {
  const tl = scoreTimeline(match);
  const edited = match.meta?.edited === true;
  const games = gameScores(match, tl).map(g => ({ game: g.game, us: g.us, opp: g.opp, complete: g.complete, ...(edited ? { known: false } : {}) }));
  // 局數：影片開始前已經贏的局，加上影片裡打到局分結束的局（和標記畫面的比分列同一個算法；換邊開新局時沒打完的局不算）
  const s0 = startScoreOf(match);
  const won = gamesWon(match, gameScores(match, tl));
  const gamesWon_ = { us: won.Us, opp: won.Opp };
  const startScore = s0.isDefault ? null : { game: s0.game, us: s0.points.Us, opp: s0.points.Opp, gamesUs: s0.games.Us, gamesOpp: s0.games.Opp };
  const done = (match.rallies || []).filter(r => r.winner === 'Us' || r.winner === 'Opp');
  let longest = null;
  for (const r of done) { const n = totalShotsOf(r); if (Number.isFinite(n) && (!longest || n > longest.shots)) longest = { shots: n, id: r.id }; }
  const { players, teams } = shotTally(match, tl);
  const nameOf = (team, id) => { const p = (team === 'Us' ? match.meta.us : match.meta.opp)?.players?.find(x => x.id === id); return p?.name || ''; };
  const allShots = (match.rallies || []).flatMap(r => r.shots || []);
  return {
    title: match.meta.title || '', date: match.meta.date || '', event: match.meta.event || '',
    discipline: DISCIPLINES.find(d => d.id === match.meta.discipline)?.name || match.meta.discipline,
    doubles: !!DISCIPLINES.find(d => d.id === match.meta.discipline)?.doubles,
    us: match.meta.us?.name || '我方', opp: match.meta.opp?.name || '對方',
    games, gamesWon: gamesWon_, startScore, ...(edited ? { edited: true } : {}), rallies: done.length, totalRallies: (match.rallies || []).length, longest,
    players: Object.entries(players).map(([code, p]) => ({ code, team: p.team, player: p.player, name: nameOf(p.team, p.player), shots: p.shots, smashes: p.smashes, groups: p.groups, untyped: p.untyped })),
    teams,
    hasAuto: (match.rallies || []).some(r => r.auto) || allShots.some(s => s.auto),
    suggested: allShots.filter(isSuggestedType).length,
    groups: SHOT_GROUPS.map(g => ({ id: g.id, name: g.name })),
  };
}

/**
 * 匯出影片可以選的範圍。opts：{ duration（影片長度）, segment：{ t0, t1 }（自動分析的片段，可省略）}。
 * 回傳 [{ id, kind: 'all'|'segment'|'rally', label, t0, t1, rallyIndex? }]，都已經夾在 0–duration 裡、t1 > t0。
 * 沒有 segment 時，用第一個回合開始到最後一個回合結束當成「有標記的部分」。
 */
export function exportRanges(match, opts = {}) {
  const D = Number.isFinite(opts.duration) && opts.duration > 0 ? opts.duration : null;
  const clip = (a, b) => { const t0 = Math.max(0, a), t1 = D != null ? Math.min(D, b) : b; return t1 - t0 > 0.05 ? [t0, t1] : null; };
  const out = [];
  if (D != null) out.push({ id: 'all', kind: 'all', label: '整段影片', t0: 0, t1: D });
  const rs = (match.rallies || []).map((r, i) => ({ r, i, a: rallyStartTime(r), b: rallyEndTime(r) })).filter(x => Number.isFinite(x.a));
  if (opts.segment && Number.isFinite(opts.segment.t0) && Number.isFinite(opts.segment.t1)) {
    const c = clip(opts.segment.t0, opts.segment.t1);
    if (c) out.push({ id: 'segment', kind: 'segment', label: '分析的片段', t0: c[0], t1: c[1] });
  } else if (rs.length) {
    const a = Math.min(...rs.map(x => x.a)), b = Math.max(...rs.map(x => (Number.isFinite(x.b) ? x.b : x.a)));
    const c = clip(a - RALLY_PAD.before, b + RALLY_PAD.after);
    if (c) out.push({ id: 'segment', kind: 'segment', label: '有標記的部分', t0: c[0], t1: c[1] });
  }
  for (const x of rs) {
    const b = Number.isFinite(x.b) ? x.b : x.a + 2;
    const c = clip(x.a - RALLY_PAD.before, b + RALLY_PAD.after);
    if (c) out.push({ id: `rally:${x.r.id}`, kind: 'rally', label: `回合 ${x.r.id}`, t0: c[0], t1: c[1], rallyIndex: x.i });
  }
  return out;
}

/** 依 MediaRecorder 支援的格式選一個：優先 MP4（H.264），其次 WebM。isSupported：MediaRecorder.isTypeSupported。回傳 { mime, ext } 或 null。 */
export const RECORD_MIMES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,opus', 'video/mp4;codecs=avc1,opus', 'video/mp4;codecs=avc1', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
];
export function pickRecordMime(isSupported, order = RECORD_MIMES) {
  for (const m of order) { try { if (isSupported(m)) return { mime: m, ext: m.startsWith('video/mp4') ? 'mp4' : 'webm' }; } catch { /* 試下一個 */ } }
  return null;
}

/**
 * 檔名用的字串：只留英數、底線與連字號（有些瀏覽器在下載時會把非英文的檔名整個換成 download），最多 40 字；沒有剩下的字時用 fallback。
 */
export function safeFileStem(s, fallback = 'match') {
  const t = String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return t || fallback;
}
/** 匯出檔名的開頭：badminton_<日期或比賽編號>。 */
export function fileBase(match) {
  const d = safeFileStem(match?.meta?.date, '');
  return `badminton_${d || safeFileStem(match?.id, 'match')}`;
}
