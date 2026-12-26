// 排球 → 平台共用的播放標註與總結卡（docs/SPORTS_SCIENCE_SPEC.md A.3；D.0 的 match-overlay、summary-card）。純計算，不碰 DOM，Node 可測。
// match-overlay 不認識排球的資料結構，這裡把分析結果轉成它吃的通用資料：
//   overlayData(res, { confirmed, label, colors }) → { teams, players, rallies, shots, groups, score(t), notice, winnerText, groupTitle }
//   summarySpec(res, { confirmed, label, colors, ratings, showRatings, source, simulated }) → { ok, spec } 或 { ok:false, reason }
// 規則：
//   - 自動判斷而還沒有人工確認的事件標「建議」（shots[].suggested）；得分橫幅在未確認的回合寫「（建議）」；角落常駐一行「自動結果是草稿」。
//   - 總結卡只放人工確認過的回合；一個都沒確認時不能產生（reason 說明原因）。
import { EVENT_NAME } from './events.js';
import { touches, rallyOutcome } from './ui-values.js';
import { rallyKey, confirmState } from './load.js';

export const VB_GROUPS = [
  { id: 'serve', name: '發球' }, { id: 'reception', name: '接發／接球' }, { id: 'dig', name: '防守' },
  { id: 'set', name: '舉球' }, { id: 'attack', name: '攻擊' }, { id: 'block', name: '攔網' },
];
export const DRAFT_NOTICE = '自動結果是草稿，可能有誤';
export const SURE_NOTICE = '回合已人工確認；位置與球速仍是估計';
const groupOf = (type) => (type === 'receive' ? 'reception' : VB_GROUPS.some(g => g.id === type) ? type : null);
const defaultLabel = (tr) => (tr.name ? tr.name : `${tr.team}隊 #${tr.id}`);
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** 已確認、而且內容沒變的回合鍵（Set）。res：分析結果；opts：history 的 opts。 */
export const confirmedSet = (res, opts) => confirmState(res, opts?.confirmed).sure;

/** 回合是否算「已確認」：使用者按過確認。 */
export function rallySure(r, conf) { return conf.has(rallyKey(r)); }

export function overlayData(res, o = {}) {
  const conf = o.confirmed instanceof Set ? o.confirmed : new Set(o.confirmed || []);
  const label = o.label || defaultLabel;
  const colors = o.colors || {};
  const rs = res?.rallies || [];
  const sureOf = rs.map(r => rallySure(r, conf));
  const teams = ['A', 'B'].map(id => ({ id, name: `${id} 隊`, color: colors[id] }));
  const players = (res?.tracks || []).filter(t => t.visible).sort((p, q) => (p.team < q.team ? -1 : p.team > q.team ? 1 : p.id - q.id)).map(t => ({ code: String(t.id), team: t.team, name: label(t), short: label(t), color: colors[t.team] }));
  const rallies = rs.map((r, i) => {
    const w = rallyOutcome(r).winner;
    const sure = sureOf[i] || r.winnerSource === 'manual';
    return { id: rallyKey(r), tStart: r.start, tEnd: r.end, winner: w ? (sure ? w : `${w}?`) : null, confirmed: sureOf[i] };
  });
  const shots = touches(res).map(e => ({
    t: e.t, team: e.team || null, player: e.player != null ? String(e.player) : null, text: EVENT_NAME[e.type] || '觸球',
    suggested: !sureOf[e.rally], group: groupOf(e.type), rally: e.rally,
  }));
  const ends = rs.map((r, i) => ({ t: r.end, w: rallyOutcome(r).winner, i, sure: sureOf[i] || r.winnerSource === 'manual' })).filter(x => x.w && fin(x.t));
  const all = rs.length > 0 && sureOf.every(Boolean);
  return {
    teams, players, rallies, shots, groups: VB_GROUPS, groupTitle: '事件',
    // 比分：t 以前結束的回合裡有自動判斷、沒確認的得分方時，比分不當成事實（標頭寫「比分未記錄」，橫幅不帶比分）
    score: (t) => { const v = { A: 0, B: 0 }; let known = true; for (const x of ends) if (x.t <= t + 1e-9) { v[x.w]++; if (!x.sure) known = false; } return { game: null, values: [v.A, v.B], known }; },
    winnerText: (w) => (String(w).endsWith('?') ? `${String(w)[0]} 隊得分（建議）` : `${w} 隊得分`),
    notice: all ? SURE_NOTICE : DRAFT_NOTICE,
    suggestText: '建議',
  };
}

/**
 * 總結卡的內容（給 js/app/shared/summary-card.js 的 renderCard）。只放已確認的回合。
 * o.showRatings：放教練的接發球平均（練習模式時呼叫端要傳 false，卡片上不能先看到教練的分數）。
 */
export function summarySpec(res, o = {}) {
  const conf = o.confirmed instanceof Set ? o.confirmed : new Set(o.confirmed || []);
  const label = o.label || defaultLabel;
  const colors = o.colors || {};
  const rs = res?.rallies || [];
  const sureIdx = rs.map((r, i) => (rallySure(r, conf) ? i : -1)).filter(i => i >= 0);
  if (!sureIdx.length) return { ok: false, reason: '還沒有確認任何回合：在「回合事件軸」檢查並按「確認這個回合」之後，才能產生總結卡（卡上只放人工確認過的回合）。' };
  const inSet = new Set(sureIdx);
  const ev = touches(res).filter(e => inSet.has(e.rally));
  const score = { A: 0, B: 0 };
  for (const i of sureIdx) { const w = rallyOutcome(rs[i]).winner; if (w) score[w]++; }
  const durs = sureIdx.map(i => rs[i]).filter(r => !r.inProgress && r.endReason !== 'clip_end').map(r => r.end - r.start).filter(d => d > 0);
  const meanDur = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null;
  const types = ['serve', 'reception', 'set', 'attack', 'block'];
  const byP = new Map();
  for (const e of ev) {
    if (e.player == null) continue;
    if (!byP.has(e.player)) byP.set(e.player, { n: 0, c: {} });
    const p = byP.get(e.player); p.n++; const g = groupOf(e.type); if (g) p.c[g] = (p.c[g] || 0) + 1;
  }
  const trOf = (id) => (res.tracks || []).find(t => t.id === id);
  const ratings = o.showRatings ? (o.ratings || {}) : {};
  const recvMean = (id) => { const ks = ev.filter(e => e.player === id && e.type === 'reception' && ratings[String(e.key)]).map(e => ratings[String(e.key)].s); return ks.length ? (ks.reduce((a, b) => a + b, 0) / ks.length).toFixed(1) : '—'; };
  const anyRated = o.showRatings && ev.some(e => e.type === 'reception' && ratings[String(e.key)]);
  const rows = [...byP.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8).map(([id, p]) => {
    const tr = trOf(id);
    return { name: tr ? label(tr) : `#${id}`, color: colors[tr?.team] || null, cells: [p.n, ...types.map(t => p.c[t] || 0), ...(anyRated ? [recvMean(id)] : [])] };
  });
  const dist = VB_GROUPS.map(g => ({ name: g.name, a: ev.filter(e => e.team === 'A' && groupOf(e.type) === g.id).length, b: ev.filter(e => e.team === 'B' && groupOf(e.type) === g.id).length }));
  const ratedN = anyRated ? ev.filter(e => e.type === 'reception' && ratings[String(e.key)]).length : 0;
  const footer = [
    [`只含人工確認過的 ${sureIdx.length} 個回合（這段分析共 ${rs.length} 個）。`, 'muted'],
    ['事件類型、觸球者與得分方由程式判斷、再經人工確認；位置與球速是估計，不放在卡上。', 'muted'],
    anyRated ? [`接發平均是教練評的 0–3 分（${ratedN} 球），不是程式評分。`, 'muted'] : null,
    o.simulated ? ['模擬資料：示範用，不是真實比賽。', 'warn'] : null,
  ].filter(Boolean);
  return {
    ok: true,
    spec: {
      eyebrow: ['排球', o.simulated ? '模擬資料' : '', o.source || ''].filter(Boolean).join('・'),
      title: '排球回合總結',
      accents: [colors.A ? 'rgba(238,108,77,0.12)' : undefined, colors.B ? 'rgba(47,175,192,0.12)' : undefined].map((c, i) => c || ['rgba(255,122,89,0.10)', 'rgba(95,227,240,0.10)'][i]),
      tiles: [
        { k: '已確認回合', v: String(sureIdx.length), u: `／${rs.length}` },
        { k: '得分 A : B', v: `${score.A}:${score.B}`, u: '' },
        { k: '觸球', v: String(ev.length), u: '次' },
        { k: '平均回合', v: meanDur != null ? meanDur.toFixed(1) : '—', u: meanDur != null ? '秒' : '' },
      ],
      sections: [
        { kind: 'table', title: '每位球員（觸球次數）', columns: ['觸球', '發', '接', '舉', '攻', '攔', ...(anyRated ? ['接發平均'] : [])], rows },
        { kind: 'bars', title: '兩隊的事件分布', groupTitle: '事件', a: { name: 'A 隊', color: colors.A }, b: { name: 'B 隊', color: colors.B }, rows: dist },
      ],
      footer,
    },
    rallies: sureIdx,
  };
}
