// 桌球 → 平台共用的播放標註與總結卡（docs/SPORTS_SCIENCE_SPEC.md A.6；D.0 的 match-overlay、summary-card）。純計算，不碰 DOM，Node 可測。
//   overlayData(match, { colors }) → { teams, players, rallies, shots, groups, score(t), edgeOf, groupTitle }
//   summarySpec(match, { colors, load }) → renderCard 的 spec
// 桌球沒有球員位置：球種（技術）標籤固定放在畫面上下兩側（我方在下、對方在上；edgeOf），不貼在人旁邊。
// 標記都是人工的；自動找回合（table-tennis-auto）來的回合沒有人工確認之前，它的拍子標「建議」。
import { scoreTimeline, gameScores } from './rules.js';
import { deriveMatch, totalShotsOf, durationOf } from './derive.js';
import { SHOT_GROUPS, groupOf, playersOf, TEAM_NAME } from './vocab.js';
import { PRESS_SD } from './load.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const nameOf = (match, code) => {
  const [team, player] = String(code).split('_');
  const t = team === 'Us' ? match.meta.us : match.meta.opp;
  return t?.players?.find(p => p.id === player)?.name || `${TEAM_NAME[team]} ${player}`;
};

export function overlayData(match, o = {}) {
  const colors = o.colors || {};
  const tl = scoreTimeline(match);
  const dm = deriveMatch(match, tl);
  const disc = match.meta.discipline;
  const teams = ['Us', 'Opp'].map(id => ({ id, name: (id === 'Us' ? match.meta.us?.name : match.meta.opp?.name) || TEAM_NAME[id], color: colors[id] }));
  const players = ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => { const code = `${team}_${p}`; return { code, team, name: nameOf(match, code), short: nameOf(match, code), color: colors[code] || colors[team] }; }));
  const rallies = (match.rallies || []).map((r, i) => ({ id: r.id, tStart: fin(r.tStart) ? r.tStart : null, tEnd: fin(r.tEnd) ? r.tEnd : null, winner: r.kind === 'let' ? null : r.winner || null }));
  const shots = [];
  (match.rallies || []).forEach((r, i) => {
    (dm[i]?.shots || []).forEach((s) => {
      if (!fin(s.t)) return;
      shots.push({ t: s.t, team: s.hitter?.team || null, player: s.hitterCode, text: s.type || '擊球', suggested: !!r.auto, group: s.type ? groupOf(s.type, s.no) : null, rally: i });
    });
  });
  // 比分：t 以前最後一個結束的回合之後的比分（精華剪輯：比分未知）
  const ends = (match.rallies || []).map((r, i) => ({ i, t: fin(r.tEnd) ? r.tEnd : null, e: tl[i] })).filter(x => x.t != null);
  return {
    teams, players, rallies, shots, groups: SHOT_GROUPS.map(g => ({ id: g.id, name: g.name })), groupTitle: '技術',
    edgeOf: (team) => (team === 'Us' ? 'bottom' : 'top'),
    score: (t) => {
      let last = null;
      for (const x of ends) if (x.t <= t + 1e-9) last = x;
      const e = last ? last.e : tl[0];
      if (!e) return { game: 1, values: [0, 0], known: true };
      const sc = last ? e.scoreAfter : e.scoreBefore;
      const game = last && e.gameOver ? e.game + 1 : e.game;
      return { game, values: last && e.gameOver ? [0, 0] : [sc.us, sc.opp], known: e.scoreKnown !== false };
    },
    suggestText: '建議',
  };
}

/** 總結卡的內容（給 renderCard）。load：tableTennisLoad 的結果（時間結構）。 */
export function summarySpec(match, o = {}) {
  const colors = o.colors || {};
  const tl = scoreTimeline(match);
  const dm = deriveMatch(match, tl);
  const disc = match.meta.discipline;
  const games = gameScores(match, tl);
  const pts = (match.rallies || []).filter(r => r.kind === 'point' && (r.winner === 'Us' || r.winner === 'Opp'));
  const counts = {};
  const groupsOf = {};
  (match.rallies || []).forEach((r, i) => (dm[i]?.shots || []).forEach(s => {
    if (!s.hitterCode) return;
    counts[s.hitterCode] = (counts[s.hitterCode] || 0) + 1;
    const g = s.type ? groupOf(s.type, s.no) : null;
    if (g) ((groupsOf[s.hitterCode] ||= {})[g] = (groupsOf[s.hitterCode][g] || 0) + 1);
  }));
  const cols = SHOT_GROUPS.filter(g => g.id !== 'other');
  const rows = ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => { const c = `${team}_${p}`; return { name: nameOf(match, c), color: colors[c] || colors[team], cells: [counts[c] || 0, ...cols.map(g => groupsOf[c]?.[g.id] || 0)] }; }));
  const teamMix = (team) => cols.map(g => ['Us', 'Opp'].includes(team) ? Object.entries(groupsOf).filter(([c]) => c.startsWith(team + '_')).reduce((a, [, v]) => a + (v[g.id] || 0), 0) : 0);
  const mu = teamMix('Us'), mo = teamMix('Opp');
  const longest = pts.reduce((m, r) => Math.max(m, totalShotsOf(r) || 0), 0);
  const L = o.load;
  const fmt = (e, d) => (e && e.show && fin(e.value) ? (e.level === 'estimate' && fin(e.err) ? `${e.value.toFixed(d)} ± ${e.err.toFixed(d)}` : e.value.toFixed(d)) : '—');
  const durs = pts.map(durationOf).filter(fin);
  const footer = [
    ['數字來自人工標記；旋轉、技術、落點是標記者的判讀。', 'muted'],
    L && L.hasTimes ? [`時間是看影片按鍵記的（每個時刻 ±${PRESS_SD} 秒）；工作：休息 ${fmt(L.ratio, 2)}（估計）。`, 'muted'] : ['沒有回合時間（不是用影片記的），所以沒有時間結構。', 'muted'],
    ['沒有移動距離：程式沒有追蹤球員的位置。', 'muted'],
    match.meta.demo ? ['模擬資料：示範用，不是真實比賽。', 'warn'] : null,
  ].filter(Boolean);
  return {
    eyebrow: ['桌球', match.meta.date || '', match.meta.event || ''].filter(Boolean).join('・'),
    title: match.meta.title || '比賽總結',
    tiles: [
      { k: '各局比分', v: match.meta.edited ? '—' : games.map(g => `${g.us}-${g.opp}`).join(' ') || '—', u: '' },
      { k: '回合數', v: String(pts.length), u: '回合' },
      { k: '最長回合', v: longest ? String(longest) : '—', u: longest ? '拍' : '' },
      { k: '平均時長', v: durs.length ? (durs.reduce((a, b) => a + b, 0) / durs.length).toFixed(1) : '—', u: durs.length ? '秒' : '' },
    ],
    sections: [
      { kind: 'table', title: '每位球員的擊球', columns: ['擊球', ...cols.map(g => g.name)], rows },
      { kind: 'bars', title: '兩隊的技術分布', groupTitle: '技術', a: { name: (match.meta.us?.name || '我方'), color: colors.Us }, b: { name: (match.meta.opp?.name || '對方'), color: colors.Opp }, rows: cols.map((g, k) => ({ name: g.name, a: mu[k], b: mo[k] })) },
    ],
    footer,
  };
}
