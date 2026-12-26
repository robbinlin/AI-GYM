// 共用介面模組的測試頁：每個模組用合成的示範資料掛起來（tools/e2e_shared_ui.cjs 用）。示範資料不是任何真實影片。
import { est } from '../../js/sports/shared/estimate.js';
import { kinematicSequence } from '../../js/sports/shared/kinseq.js';
import { verdict } from '../../js/sports/shared/compare.js';
import { estEl } from '../../js/app/shared/estimate-view.js';
import { createRing } from '../../js/app/shared/ring.js';
import { kinseqBar } from '../../js/app/shared/kinseq-bar.js';
import { createFigureViewer, viewButtons } from '../../js/app/shared/figure3d.js';
import { createPosePlayer } from '../../js/app/shared/pose-player.js';
import { createFreeze } from '../../js/app/shared/freeze.js';
import { createCompareView } from '../../js/app/shared/compare-view.js';
import { createPlaybackOverlay, drawPanel } from '../../js/app/shared/match-overlay.js';
import { overlayState } from '../../js/sports/shared/overlay-state.js';
import { renderCard } from '../../js/app/shared/summary-card.js';
import { createCourtViewer, createCourt2d } from '../../js/app/shared/court-viewer3d.js';
import { synthSwing } from '../unit/shared-synth.mjs';

const $ = (s) => document.querySelector(s);
const out = { ready: false, errors: [] };
window.__sharedUi = out;

// ---------- 估計值 ----------
const estHost = $('#est-host');
const items = [
  ['平均功率', est(412.3, 31.8, { inputs: { m: { value: 100, sd: 0, label: '槓鈴', unit: 'kg' }, v: { value: 0.52, sd: 0.03, label: '平均速度', unit: 'm/s', digits: 2 } }, formula: 'P = m·(g + a)·v', note: '示範資料', refs: ['González-Badillo & Sánchez-Medina 2010'] }), { unit: 'W' }],
  ['起跳速度', est(2.61, 0, { level: 'measure' }), { unit: 'm/s', digits: 2 }],
  ['峰值功率', est(null, null, { inputs: { BM: { value: null, label: '體重' } } }), { unit: 'W' }],
  ['RSImod', est(0.41, 0.2), { digits: 2 }],
];
for (const [name, e, o] of items) { const p = document.createElement('p'); p.className = 'sui-est'; p.append(`${name}：`, estEl(e, { ...o, name }) || ''); estHost.append(p); }

// ---------- 計數環 ----------
const r1 = createRing($('#ring-host'), { target: 8, title: '深蹲計數' });
r1.set(5, { label: '做得好', tone: 'good', points: 42 });
const r2 = createRing($('#ring-host'), { title: '伏地挺身（只計數）', size: 140 });
r2.set(17);
out.ring = [r1, r2];

// ---------- 動力鏈 ----------
const S240 = synthSwing({ fps: 240, noise: 0.001, seed: 2 });
const S60 = synthSwing({ fps: 60, noise: 0.001, seed: 2 });
const k240 = kinematicSequence(S240.frames, { fps: 240, window: { t0: 0.3, t1: 0.8 } });
const k60 = kinematicSequence(S60.frames, { fps: 60, window: { t0: 0.3, t1: 0.8 } });
$('#kinseq-host').append(kinseqBar(k240, { t0: 0.4, t1: 0.7 }), kinseqBar(k60));
out.kinseq = { order: k240.order, resolvable60: k60.resolvable };

// ---------- 3D 人形 ----------
const S = synthSwing({ fps: 60, dur: 1.2, noise: 0, seed: 1 });
const ref = synthSwing({ fps: 60, dur: 1.2, noise: 0, seed: 1, trunk: { w: 1100 } });
const club = { id: 'club', name: '示意球桿', color: 0xffc857, dashed: true, opacity: 0.6, segment: (p) => { const a = [(p[15][0] + p[16][0]) / 2, (p[15][1] + p[16][1]) / 2, (p[15][2] + p[16][2]) / 2]; const d = [p[16][0] - p[14][0], p[16][1] - p[14][1], p[16][2] - p[14][2]]; const n = Math.hypot(...d) || 1; return [a, a.map((v, i) => v + d[i] / n * 1.0)]; } };
const fig = createFigureViewer($('#fig-host'), { frames: S.frames, ref: ref.frames, props: [club], label: '示範的 3D 人形' });
if (fig) { fig.setFrame(36); $('#fig-ctl').append(viewButtons(fig)); }
else $('#fig-ctl').textContent = '這個瀏覽器不能畫 3D（沒有 WebGL）。';
out.fig = fig;

// ---------- 定格（影片＋骨架回放，沒有影片時是空白舞台） ----------
const W = 1280, H = 720;
const toImg = (w) => w.map(p => [640 + 330 * p[0] + 120 * p[2], 690 - 330 * p[1], 0, 1]);
const playFrames = S.frames.map(f => ({ t: f.t, lm: toImg(f.world) }));
const player = createPosePlayer($('#freeze-host'), { videoUrl: null, width: W, height: H, frames: playFrames, label: '示範' });
const iTop = 30, iImp = 38;
const fz = createFreeze({ player, width: W, height: H, holdSec: 1.2, stops: [
  { t: playFrames[iTop].t, name: '上桿頂點', labels: [{ title: '轉肩', value: '88°', anchor: playFrames[iTop].lm[12].slice(0, 2), note: '還沒有用實拍影片檢查過' }, { title: '轉髖', value: '45°', anchor: playFrames[iTop].lm[24].slice(0, 2) }, { title: '頭部位移', value: '約 3 cm（估計）', anchor: playFrames[iTop].lm[0].slice(0, 2) }] },
  { t: playFrames[iImp].t, name: '擊球', labels: [{ title: '軀幹前傾變化', value: '+4°', anchor: playFrames[iImp].lm[11].slice(0, 2) }] },
] });
out.player = player; out.freeze = fz;

// ---------- 兩次對照 ----------
const A = synthSwing({ fps: 60, dur: 1.2, seed: 3 }), B = synthSwing({ fps: 60, dur: 1.2, seed: 4, pelvis: { t: 0.45 }, trunk: { t: 0.5 }, arm: { t: 0.55 }, hand: { t: 0.6 } });
const pane = (Sx, label, shift) => ({ label, width: W, height: H, frames: Sx.frames.map(f => ({ t: f.t, lm: toImg(f.world) })), anchors: { top: 30 - shift, imp: 38 - shift } });
const vd = verdict([88, 90, 86], [95, 97, 93, 96], { noiseFloor: 5, sigma0: 3, fmt: (v) => `${Math.round(v)}°` });
const cmp = createCompareView($('#cmp-host'), { panes: [pane(A, '之前（示範）', 0), pane(B, '這次（示範）', 3)], anchors: [{ key: 'top', name: '上桿頂點' }, { key: 'imp', name: '擊球' }], rows: [{ name: '轉肩', a: '88°', b: '95°', verdict: vd.label, note: vd.why }], note: '示範資料；結論只有「數字變大／變小／差不多／無法判定」。' });
out.cmp = cmp;

// ---------- 播放時的標註 ----------
const DATA = {
  teams: [{ id: 'A', name: '甲隊', color: '#EE6C4D' }, { id: 'B', name: '乙隊', color: '#2FAFC0' }],
  players: [{ code: 'A1', team: 'A', name: '甲一', color: '#EE6C4D' }, { code: 'A2', team: 'A', name: '甲二', color: '#F6A58F' }, { code: 'B1', team: 'B', name: '乙一', color: '#2FAFC0' }, { code: 'B2', team: 'B', name: '乙二', color: '#8ED9E3' }],
  groups: [{ id: 'serve', name: '發球' }, { id: 'att', name: '攻擊' }, { id: 'def', name: '防守' }],
  rallies: [{ id: 'R1', tStart: 0.5, tEnd: 6, winner: 'A' }, { id: 'R2', tStart: 9, tEnd: 14, winner: null }],
  shots: [
    { t: 0.8, team: 'A', player: 'A1', text: '發球', group: 'serve', rally: 0 }, { t: 1.9, team: 'B', player: 'B2', text: '接發', group: 'def', rally: 0, suggested: true },
    { t: 2.6, team: 'B', player: 'B1', text: '攻擊', group: 'att', rally: 0 }, { t: 3.4, team: 'A', player: 'A2', text: '防守', group: 'def', rally: 0, suggested: true },
    { t: 9.3, team: 'B', player: 'B1', text: '發球', group: 'serve', rally: 1 },
  ],
  score: (t) => ({ game: 1, values: [t >= 6 ? 1 : 0, 0], known: true }),
  pos: (code, t, view) => { const k = { A1: [0.3, 0.75], A2: [0.65, 0.8], B1: [0.4, 0.3], B2: [0.6, 0.28] }[code]; if (!k) return null; const u = view.x + view.w * k[0], v = view.y + view.h * k[1]; return { foot: [u, v], head: [u, v - view.h * 0.18] }; },
  notice: '自動結果為估計，可能有誤',
  panelColumns: [{ name: '移動', value: (st, code) => `${({ A1: 31, A2: 28, B1: 35, B2: 30 })[code]} m` }],
};
let T = 2.0;
const ov = createPlaybackOverlay({ stage: $('#ov-stage'), video: null, getData: () => DATA, timeOf: () => T, panelHost: $('#ov-panel') });
out.overlay = { ov, setT: (t) => { T = t; ov.draw(); return ov.last; } };

// ---------- 總結卡 ----------
const st = overlayState(DATA, 100);
const card = renderCard({
  eyebrow: '雙打・示範資料', title: '示範比賽的總結卡', tiles: [{ k: '回合數', v: 2, u: '回合' }, { k: '最長回合', v: 4, u: '拍' }, { k: '有效比賽', v: '38', u: '%' }],
  sections: [
    { kind: 'table', title: '每位球員', columns: ['擊球', '發球', '攻擊', '移動'], rows: DATA.players.map(p => ({ name: p.name, color: p.color, cells: [st.players[p.code].shots, st.players[p.code].groups.serve, st.players[p.code].groups.att, '30 m'] })) },
    { kind: 'bars', title: '兩隊的分布', a: DATA.teams[0], b: DATA.teams[1], rows: DATA.groups.map(g => ({ name: g.name, a: st.teams.A.groups[g.id], b: st.teams.B.groups[g.id] })) },
  ],
  footer: [['統計來自示範資料，不是真實比賽。', 'muted'], ['自動分析的結果是建議值，可能有誤。', 'warn']],
});
const exp = document.createElement('canvas'); exp.width = 720; exp.height = 480;
drawPanel(exp.getContext('2d'), DATA, overlayState(DATA, 4), { x: 20, y: 20, w: 680, h: 440 }, 18);   // 匯出影片用的面板畫法（確認不會丟錯）
$('#card-img').src = renderCard({ title: '示範比賽的總結卡', eyebrow: '雙打・示範資料', tiles: [{ k: '回合數', v: 2, u: '回合' }], sections: [{ kind: 'bars', title: '分布', a: DATA.teams[0], b: DATA.teams[1], rows: DATA.groups.map(g => ({ name: g.name, a: st.teams.A.groups[g.id], b: st.teams.B.groups[g.id] })) }], footer: [['示範資料。', 'muted']] }).toDataURL('image/png');
out.card = { w: card.width, h: card.height };

// ---------- 3D 球場 ----------
const bmCourt = (() => {
  const L = 6.7, wd = 3.05, ws = 2.59, ss = 1.98, ls = L - 0.76, lines = [];
  for (const s of [-1, 1]) lines.push([-wd, s * L, wd, s * L, 'b'], [-wd, s * ls, wd, s * ls, 'd'], [-wd, s * ss, wd, s * ss, 'b'], [0, s * ss, 0, s * L, 'b']);
  for (const x of [-wd, wd]) lines.push([x, -L, x, L, 'd']);
  for (const x of [-ws, ws]) lines.push([x, -L, x, L, 's']);
  return { halfLen: L, halfW: wd, netCenter: 1.524, netPost: 1.55, netDepth: 0.76, lines };
})();
const pbCourt = (() => {
  const L = 6.705, W2 = 3.05, K = 2.13, lines = [];
  for (const s of [-1, 1]) lines.push([-W2, s * L, W2, s * L, 'b'], [-W2, s * K, W2, s * K, 'b'], [0, s * K, 0, s * L, 'b']);
  for (const x of [-W2, W2]) lines.push([x, -L, x, L, 'b']);
  return { halfLen: L, halfW: W2, netCenter: 0.864, netPost: 0.914, netDepth: 0.8, lines, fills: [{ x0: -W2, y0: -K, x1: W2, y1: 0, color: 0x2f5a4a, opacity: 0.7 }, { x0: -W2, y0: 0, x1: W2, y1: K, color: 0x2f5a4a, opacity: 0.7 }] };
})();
const lerp = (a, b, u) => a + (b - a) * u;
const ballOn = (seg, t) => { const u = Math.max(0, Math.min(1, (t - seg.t0) / (seg.t1 - seg.t0))); return { x: lerp(seg.from.x, seg.to.x, u), y: lerp(seg.from.y, seg.to.y, u), z: 1 + 2.5 * 4 * u * (1 - u) * (1 - u * 0.6) }; };
const rp = {
  ok: true, duration: 4, court: { singles: false },
  players: [{ id: 'A1', team: 'Us' }, { id: 'A2', team: 'Us' }, { id: 'B1', team: 'Opp' }, { id: 'B2', team: 'Opp' }],
  shots: [{ no: 1, t0: 0.5, t1: 1.6, hitter: 'A1', end: 'none', from: { x: -1, y: -3 }, to: { x: 1, y: 3.5 } }, { no: 2, t0: 1.6, t1: 2.8, hitter: 'B1', end: 'in', from: { x: 1, y: 3.5 }, to: { x: -1.5, y: -4.5 } }],
};
const home = { A1: [-1, -3], A2: [1.2, -4.5], B1: [1, 3.5], B2: [-1.2, 4.5] };
const sample = (r, t) => {
  let cur = null; for (const s of r.shots) if (t >= s.t0) cur = s;
  return { t, players: r.players.map(p => ({ id: p.id, x: home[p.id][0] + 0.3 * Math.sin(t * 2 + p.id.length), y: home[p.id][1] })), ball: cur && t <= cur.t1 ? ballOn(cur, t) : null, shotNo: cur?.no ?? null };
};
const colors = { A1: 0xEE6C4D, A2: 0xF6A58F, B1: 0x2FAFC0, B2: 0x8ED9E3 };
const mkCourt = (host, court) => { const o = { court, sample, ballOn, colors, names: { A1: '甲一', A2: '甲二', B1: '乙一', B2: '乙二' } }; const v = createCourtViewer(host, o) || createCourt2d(host, o); v.setReplay(rp); v.setTime(1.1); return v; };
out.courtA = mkCourt($('#court-a'), bmCourt);
out.courtB = mkCourt($('#court-b'), pbCourt);
out.ready = true;
