// 「運科細看」（docs/badminton/SCIENCE_SPEC.md A.6）：近端球員的原始幀率姿勢。自動分析的檢查畫面裡選用的第二遍分析。
// - 範圍：只有回合進行中；每一刻只處理在近端半場的球員（單打 1 人、雙打 2 人）；幀率＝影片原始幀率，上限 60（120 fps 以上取每 2 格）。
// - 做法：用第一遍（每秒 12.5 格）的外框內插出每一格的裁切（外框長邊 × 1.5），跑姿勢（full 模型）；沿用 poseFitsBox、poseShapeOk。
//   哪個外框是哪位球員：那一刻用紀錄裡的球員位置（match.track）投影到影像，挑腳點最近的外框。
// - 輸出 detail（不存進紀錄，只在記憶體）交給核心（sci-events.js 的 buildSci／applySci），事件才存進紀錄。
// - 介面先估時間再跑、可中止（保留已完成的回合）；最低條件：近端球員身高像素中位數 ≥ 140 px，否則不跑並說明「球員在畫面裡太小」。
// 純函式（Node 可測）：nearPlayersOf、boxTrack、interpBox、detailPlan。瀏覽器才用的：runDetail（載入姿勢模型、逐格處理）。
import { project } from '../sports/volleyball/calib.js';
import { fromMatchFrame } from '../sports/badminton/auto/court.js';
import { nearTeamAt, sideChangesOf } from '../sports/badminton/rules.js';
import { playersOf } from '../sports/badminton/vocab.js';
import { detailFps, detailCost, MIN_BODY_PX } from '../sports/badminton/sci-events.js';
import { cropOf, poseFitsBox, poseShapeOk, poseMaskRect, POSE_CROP, CROP_SCALE } from './badminton-auto-observe.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
export const MS_PER_POSE = 70;      // 測試機（無顯示卡）姿勢約 70 ms／次；跑過之後用量到的

/** 這一回合的近端球員代碼。 */
export function nearPlayersOf(match, r) {
  const info = match.track?.load;
  const t = fin(r.tStart) && fin(r.tEnd) ? (r.tStart + r.tEnd) / 2 : r.shots.find(s => fin(s.t))?.t ?? 0;
  const near = nearTeamAt(sideChangesOf(match), t, info?.nearTeam || 'Us');
  return playersOf(near, match.meta.discipline).map(p => `${near}_${p}`);
}
/** 紀錄裡這位球員在時刻 t 的位置（比賽座標，前後兩筆內插；離最近的樣本超過 0.4 秒回傳 null）。 */
function trackAtT(arr, t) {
  let a = null, b = null;
  for (const q of arr) { if (q[0] <= t) a = q; if (q[0] >= t) { b = q; break; } }
  if (a && b) { if (b[0] - a[0] > 0.8) return null; const w = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]); return { x: a[1] + (b[1] - a[1]) * w, y: a[2] + (b[2] - a[2]) * w }; }
  const c = a || b; return c && Math.abs(c[0] - t) <= 0.4 ? { x: c[1], y: c[2] } : null;
}
/**
 * 一位近端球員在回合裡的外框序列（第一遍的觀測格）：每一格挑腳點最接近「紀錄裡的位置投影到影像」的人（距離 ≤ 外框高的 0.6）。
 * 回傳 [{ t, box }]。frames：第一遍的觀測（{ t, persons:[{ box, foot }] }）；cam：校正的相機（球場座標）。
 */
export function boxTrack(match, code, r, frames, cam) {
  const arr = match.track?.players?.[code] || [];
  const out = [];
  for (const f of frames) {
    if (!(f.t >= r.tStart - 0.3 && f.t <= r.tEnd + 0.3) || !f.persons?.length) continue;
    const p = trackAtT(arr, f.t);
    if (!p) continue;
    // 比賽座標 → 球場座標（相機的座標，近端 y < 0）：看那一刻哪一隊在近端
    const g = fromMatchFrame(p, nearTeamAt(sideChangesOf(match), f.t, match.track?.load?.nearTeam || 'Us'));
    const q = project(cam, [g.x, g.y, 0]);
    if (!q) continue;
    let best = null, bd = Infinity;
    for (const ps of f.persons) {
      const foot = ps.foot || [ps.box[0] + ps.box[2] / 2, ps.box[1] + ps.box[3]];
      const d = Math.hypot(foot[0] - q[0], foot[1] - q[1]);
      if (d < bd && d <= 0.6 * ps.box[3]) { bd = d; best = ps; }
    }
    if (best) out.push({ t: f.t, box: best.box.slice() });
  }
  return out;
}
/** 外框在時刻 t（前後兩格線性內插；只有一邊、而且在 0.3 秒內時沿用）。 */
export function interpBox(track, t) {
  let a = null, b = null;
  for (const q of track) { if (q.t <= t) a = q; if (q.t >= t) { b = q; break; } }
  if (a && b) { if (b.t - a.t > 0.6) return null; const w = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t); return a.box.map((v, i) => v + (b.box[i] - v) * w); }
  const c = a || b; return c && Math.abs(c.t - t) <= 0.3 ? c.box.slice() : null;
}
/**
 * 細看的計畫：每一回合的近端球員與外框、身高像素（外框高的中位數）、估計的時間。
 * 回傳 { fps, rallies:[{ id, tStart, tEnd, codes, tracks:{ 代碼: [{ t, box }] } }], bodyPx, tooSmall, cost:{ sec, poses }, perRallySec }。
 */
export function detailPlan(match, frames, cam, videoFps, msPerPose = MS_PER_POSE) {
  const fps = detailFps(videoFps);
  const rallies = [];
  const heights = [];
  for (const r of match.rallies) {
    if (!fin(r.tStart) || !fin(r.tEnd) || !(r.tEnd > r.tStart)) continue;
    const codes = nearPlayersOf(match, r);
    const tracks = {};
    for (const c of codes) { const tr = boxTrack(match, c, r, frames, cam); if (tr.length >= 2) { tracks[c] = tr; for (const q of tr) heights.push(q.box[3]); } }
    if (Object.keys(tracks).length) rallies.push({ id: r.id, tStart: r.tStart, tEnd: r.tEnd, codes: Object.keys(tracks), tracks });
  }
  const bodyPx = median(heights);
  const cost = detailCost(rallies.map(r => ({ tStart: r.tStart, tEnd: r.tEnd, nNear: r.codes.length })), fps, msPerPose);
  const rallySec = rallies.reduce((a, r) => a + (r.tEnd - r.tStart), 0);
  return { fps, rallies, bodyPx, tooSmall: fin(bodyPx) && bodyPx < MIN_BODY_PX, cost, perRallySec: rallySec > 0 ? cost.sec / rallySec : null };
}

/**
 * 跑細看（瀏覽器）。o：{ video, plan（detailPlan）, signal, onProgress({ fraction, rally, done, total, etaSec, msPerPose }), engine（測試注入）}。
 * 中止時回傳已完成的回合（aborted: true）。回傳 { detail, done:[回合 id], aborted, ms, poses, msPerPose }。
 */
export async function runDetail(o) {
  const { video, plan, signal } = o;
  const W = video.videoWidth, H = video.videoHeight;
  const { forEachFrame } = await import('./frames.js');
  let pose = o.engine, own = false;
  if (!pose) {
    const { createPoseEngine } = await import('./pose-engine.js');
    const { softwareGL } = await import('./volleyball-detect.js');
    pose = await createPoseEngine({ model: 'full', delegate: softwareGL() ? 'CPU' : 'GPU', mode: 'IMAGE' });
    own = true;
  }
  const full = document.createElement('canvas'); full.width = W; full.height = H;
  const fctx = full.getContext('2d', { willReadFrequently: true });
  const crop = document.createElement('canvas'); crop.width = POSE_CROP; crop.height = POSE_CROP;
  const cctx = crop.getContext('2d');
  const detail = { fps: plan.fps, rallies: {} };
  const done = [];
  const totalFrames = plan.rallies.reduce((a, r) => a + Math.ceil((r.tEnd - r.tStart) * plan.fps), 0);
  let framesDone = 0, poses = 0, poseMs = 0, aborted = false;
  const t0 = performance.now();
  const runPose = (box) => {
    const c = cropOf(box, CROP_SCALE), k = POSE_CROP / c.side;
    cctx.fillStyle = '#000'; cctx.fillRect(0, 0, POSE_CROP, POSE_CROP);
    const m = poseMaskRect(box, c, 0.25, W, H);
    if (!m) return null;
    cctx.drawImage(full, m[0], m[1], m[2] - m[0], m[3] - m[1], (m[0] - c.x) * k, (m[1] - c.y) * k, (m[2] - m[0]) * k, (m[3] - m[1]) * k);
    const ta = performance.now();
    let r = null; try { r = pose.detect(crop, 0); } catch { r = null; }
    poseMs += performance.now() - ta; poses++;
    if (!r) return null;
    const lm = r.lm.map(q => [Math.round((c.x + q.x * c.side) * 10) / 10, Math.round((c.y + q.y * c.side) * 10) / 10, Math.round((q.v ?? 0) * 100) / 100]);
    return poseFitsBox(lm, box) && poseShapeOk(lm, box, { foot: 0.6 }) ? lm : null;
  };
  try {
    for (const [ri, r] of plan.rallies.entries()) {
      const out = Object.fromEntries(r.codes.map(c => [c, { t: [], lm: [] }]));
      await forEachFrame(video, { fps: plan.fps, start: r.tStart, end: r.tEnd, signal }, async (fr) => {
        fctx.drawImage(video, 0, 0, W, H);
        const t = Math.round(fr.t * 1000) / 1000;
        for (const c of r.codes) {
          const box = interpBox(r.tracks[c], t);
          out[c].t.push(t); out[c].lm.push(box ? runPose(box) : null);
        }
        framesDone++;
        const msPer = poses ? poseMs / poses : MS_PER_POSE;
        const left = (totalFrames - framesDone) * msPer * (r.codes.length || 1) / 1000;
        o.onProgress?.({ fraction: framesDone / Math.max(1, totalFrames), rally: r.id, done: ri, total: plan.rallies.length, etaSec: left, msPerPose: msPer });
      });
      detail.rallies[r.id] = out;
      done.push(r.id);
    }
  } catch (e) {
    if (e?.name !== 'AbortError') { if (own) try { pose.close(); } catch { /* 已關閉 */ } throw e; }
    aborted = true;
  }
  if (own) try { pose.close(); } catch { /* 已關閉 */ }
  return { detail, done, aborted, ms: performance.now() - t0, poses, msPerPose: poses ? poseMs / poses : null };
}

/**
 * 測試與示範用：把事先準備好的 detail（例如 auto/sim-pose.js 產生的）分回合送出，每個回合之間停 delayMs 毫秒，可以中止（保留已完成的回合）。
 */
export async function runSimulatedDetail({ detail, signal, delayMs = 150, onProgress }) {
  const ids = Object.keys(detail.rallies);
  const out = { fps: detail.fps, rallies: {} };
  const done = [];
  let aborted = false;
  for (const [k, id] of ids.entries()) {
    await new Promise(r => setTimeout(r, delayMs));
    if (signal?.aborted) { aborted = true; break; }
    out.rallies[id] = detail.rallies[id]; done.push(id);
    onProgress?.({ fraction: (k + 1) / ids.length, rally: id, done: k + 1, total: ids.length, etaSec: (ids.length - k - 1) * delayMs / 1000, msPerPose: MS_PER_POSE });
  }
  return { detail: out, done, aborted, ms: 0, poses: 0, msPerPose: null };
}

// ---------- 檢查畫面的「運科細看」卡片 ----------
/**
 * o：{ host, video（檢查畫面的影片）, onApplied(match)（結果放進紀錄之後，例如重畫回合面板）}。
 * 回傳 { open(data)（data：檢查畫面的資料，data.result 有 match、frames、cam）, simulate(detail, { delayMs })（測試入口）, get state }。
 * 結果直接寫回 data.result.match（之後「接受」就帶著細看的事件與 track.hi）。
 */
export function createDetailCard(o) {
  const { h } = o;
  const S = { data: null, plan: null, abort: null, running: false, last: null };
  const host = o.host;
  function render(msg = '') {
    host.textContent = '';
    const D = S.data;
    if (!D?.result?.match) return;
    const m = D.result.match;
    const plan = S.plan;
    const rallies = m.rallies.filter(r => Number.isFinite(r.tStart) && Number.isFinite(r.tEnd));
    host.append(h('p', { class: 'fine' }, '用影片原始幀率（上限每秒 60 格）再看一次回合中的近端球員，找起跳（滯空、高度）、跨步與啟動的候選。遠端球員畫面裡太小，不細看。找到的起跳與跨步只是候選（實拍檢查的誤報多），要在分析頁的事件清單確認後才計入次數、高度與功率。'));
    if (!plan) { host.append(h('p', { class: 'status' }, '還沒有可以細看的回合。')); return; }
    const covered = Object.values(m.sci?.meta?.coverage || {}).flat();
    if (plan.tooSmall) host.append(h('p', { class: 'status', id: 'bma-detail-small' }, `球員在畫面裡太小（近端身高約 ${Math.round(plan.bodyPx)} px，要至少 ${MIN_BODY_PX} px），不細看。`));
    else if (!plan.rallies.length) host.append(h('p', { class: 'status' }, '找不到近端球員的外框，不能細看。'));
    else host.append(h('p', { id: 'bma-detail-est' }, `${plan.rallies.length} 個回合、每秒 ${plan.fps} 格、約 ${Math.round(plan.cost.poses)} 次姿勢：估計約 ${fmtSec(plan.cost.sec)}（每 1 秒回合約多 ${plan.perRallySec != null ? plan.perRallySec.toFixed(1) : '—'} 秒）。`));
    const bar = h('div', { class: 'progress', id: 'bma-detail-progress' }, h('i', { style: 'width:0%' }));
    const status = h('p', { class: 'status', id: 'bma-detail-status', role: 'status' }, msg || (covered.length ? `已細看 ${new Set(covered).size} 個回合：起跳候選 ${m.sci.jumps.length} 個、跨步候選 ${m.sci.lunges.length} 個、啟動 ${m.sci.starts.length} 次（候選確認後才計入）。` : ''));
    // 重新細看：時間重疊的事件會沿用之前的確認／否決與人工修正（sci-events.js 的 applySci），其餘重新找
    const start = h('button', { type: 'button', class: 'btn primary', id: 'bma-detail-start', disabled: plan.tooSmall || !plan.rallies.length || S.running || !D.url ? true : null, onclick: () => { if (covered.length && !window.confirm('重新細看：時間對得上的事件會保留確認、否決與修正，其餘的候選會重新找。要繼續嗎？')) return; run(); } }, covered.length ? '重新細看' : '開始細看');
    const stop = h('button', { type: 'button', class: 'btn', id: 'bma-detail-stop', disabled: S.running ? null : true, onclick: () => { S.abort?.abort(); status.textContent = '停止中，保留已完成的回合…'; } }, '停止（保留已完成的回合）');
    host.append(bar, status, h('div', { class: 'actions' }, start, stop));
    if (!D.url) host.append(h('p', { class: 'fine' }, '這次的結果沒有對應的影片（模擬資料），不能細看。'));
    S.ui = { bar, status, start, stop };
  }
  const fmtSec = (s) => (s < 90 ? `${Math.round(s)} 秒` : `${Math.round(s / 60)} 分鐘`);
  async function finish(res) {
    const D = S.data; const { buildSci, applySci } = await import('../sports/badminton/sci-events.js');
    const built = buildSci(D.result.match, res.detail, D.result.cam);
    let m;
    try { m = applySci(D.result.match, built); }
    catch { m = applySci(D.result.match, built, { maxHz: 6.25 }); }
    D.result.match = m;
    S.last = { ...res, built: { jumps: built.sci.jumps.length, lunges: built.sci.lunges.length, starts: built.sci.starts.length, tooSmall: built.tooSmall.length, warnings: built.warnings } };
    S.running = false; S.abort = null;
    render(`${res.aborted ? '已停止。' : '完成。'}細看了 ${res.done.length}／${S.plan.rallies.length} 個回合：起跳候選 ${built.sci.jumps.length} 個、跨步候選 ${built.sci.lunges.length} 個、啟動 ${built.sci.starts.length} 次（候選要在分析頁的事件清單確認後才計入）${res.msPerPose ? `（每次姿勢約 ${Math.round(res.msPerPose)} ms）` : ''}。`);
    o.onApplied?.(m);
  }
  const progress = (p) => { if (!S.ui) return; S.ui.bar.firstChild.style.width = `${(p.fraction * 100).toFixed(1)}%`; S.ui.status.textContent = `細看中… 第 ${Math.min(p.total, p.done + 1)}／${p.total} 個回合，剩約 ${fmtSec(p.etaSec)}`; };
  async function run() {
    if (S.running || !S.plan) return;
    S.running = true; S.abort = new AbortController();
    render('量影片的幀率…');
    try {
      const { estimateFps } = await import('./frames.js');
      const f = await estimateFps(o.video).catch(() => null);
      if (f) S.plan = detailPlan(S.data.result.match, S.data.result.frames, S.data.result.cam, f);
      render(`影片每秒 ${f || '（量不到，假設 30）'} 格，細看用每秒 ${S.plan.fps} 格。載入姿勢模型…`);
      await finish(await runDetail({ video: o.video, plan: S.plan, signal: S.abort.signal, onProgress: progress }));
    }
    catch (e) { console.error(e); S.running = false; S.abort = null; render(`細看沒有完成：${e?.message || e}`); }
  }
  return {
    open(data, videoFps = 30) {
      S.data = data; S.last = null;
      S.plan = data?.result?.cam && data.result.frames ? detailPlan(data.result.match, data.result.frames, data.result.cam, videoFps) : null;
      render();
    },
    async simulate(detail, { delayMs = 150 } = {}) {
      if (S.running) return;
      S.plan ||= { fps: detail.fps, rallies: Object.keys(detail.rallies).map(id => ({ id })), cost: { sec: 0, poses: 0 }, perRallySec: null, bodyPx: null, tooSmall: false };
      S.running = true; S.abort = new AbortController();
      render('細看中（模擬資料）…');
      await finish(await runSimulatedDetail({ detail, signal: S.abort.signal, delayMs, onProgress: progress }));
    },
    stop() { S.abort?.abort(); },
    get state() { return S; },
  };
}
