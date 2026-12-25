// 三個揮擊運動共用的影片分析流程（規格 4.3、第 7 節步驟 2–4、第 10 節）：
// 預覽（第一格＋偵測到的人）→ 確認畫面 → 粗掃（30 fps）找每一次動作 → 使用者勾選 → 細掃（原生幀率，只跑每一次的視窗）。
// 包一層平台的 runPosePass（js/app/shared/pose-pass.js，只用不改）。影片只在裝置上運算。
import { h } from './shared/dom.js';
import { runPosePass, resetPoseEngine } from './shared/pose-pass.js';
import { pickPoints } from './shared/point-picker.js';
import { summarizeCamera } from '../core/camera.js';

export const LIMITS = { maxDurSec: 90, maxReps: 10, maxFrames: 3000, coarseFps: 30, singlePassFps: 35, fallbackFps: 120 };
const abortErr = () => new DOMException('已取消', 'AbortError');

/** 把重疊的視窗合併（真實時間，秒）。 */
export function mergeWindows(ws) {
  const s = ws.slice().sort((a, b) => a.a - b.a), out = [];
  for (const w of s) { const last = out[out.length - 1]; if (last && w.a <= last.b + 0.05) last.b = Math.max(last.b, w.b); else out.push({ ...w }); }
  return out;
}
/**
 * 細掃的計畫（規格第 10 節）：每一次的視窗 [t − pre, t + post]（夾在影片範圍內）、合併、總格數超過上限時先降到 120 fps、再減少次數。
 * 回傳 { windows, fps, reps（實際要分析的那幾次）, reduced（降了幀率）, dropped（少分析的次數） }
 */
export function planFine(times, { pre, post, realFps, duration, maxFrames = LIMITS.maxFrames, maxReps = LIMITS.maxReps }) {
  let reps = times.slice(0, maxReps);
  const dropped0 = times.length - reps.length;
  const win = (rs) => mergeWindows(rs.map(t => ({ a: Math.max(0, t - pre), b: Math.min(duration, t + post) })));
  const frames = (ws, f) => ws.reduce((s, w) => s + (w.b - w.a) * f, 0);
  let fps = realFps, reduced = false;
  let ws = win(reps);
  if (frames(ws, fps) > maxFrames && fps > LIMITS.fallbackFps) { fps = LIMITS.fallbackFps; reduced = true; }
  while (reps.length > 1 && frames(ws, fps) > maxFrames) { reps = reps.slice(0, -1); ws = win(reps); }
  return { windows: ws, fps, reps, reduced, dropped: dropped0 + (times.slice(0, maxReps).length - reps.length) };
}

/** 一格裡人的外框（分析解析度）。 */
export function personBox(lm) {
  if (!lm) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { if (p[3] < 0.3) continue; x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/**
 * 確認畫面（規格第 7 節步驟 2）：第一格畫面與偵測到的人的外框、偵測到的幀率與提醒。
 * view：運動登記的 <id>-confirm 畫面；回傳 Promise<{ pick: null | { x, y } }>，取消時 reject(AbortError)。
 */
export function confirmPerson(ctx, view, { preview, notes = [], signal }) {
  return new Promise((resolve, reject) => {
    view.textContent = '';
    const W = preview.width, H = preview.height;
    const canvas = h('canvas', { class: 'swing-confirm-canvas', width: W, height: H, 'aria-label': '影片的第一格與偵測到的人' });
    const g = canvas.getContext('2d');
    g.drawImage(preview.firstFrame, 0, 0);
    const f0 = preview.frames.find(f => f.lm);
    const box = personBox(f0?.lm);
    if (box) { g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--cyan').trim() || '#5FE3F0'; g.lineWidth = Math.max(2, W / 320); g.strokeRect(box.x0 - 6, box.y0 - 6, box.x1 - box.x0 + 12, box.y1 - box.y0 + 12); }
    const host = h('div', { class: 'swing-confirm-pick' });
    const btnOk = h('button', { type: 'button', class: 'btn primary', 'data-swing': 'confirm-ok' }, box ? '就是這個人' : '照樣分析');
    const btnPick = h('button', { type: 'button', class: 'btn', 'data-swing': 'confirm-pick' }, '點選要分析的人');
    const btnCancel = h('button', { type: 'button', class: 'btn ghost', 'data-swing': 'confirm-cancel' }, '取消');
    const fps = preview.fpsNative * preview.slow;
    view.append(h('div', { class: 'card swing-confirm' },
      h('h2', {}, '確認要分析的人'),
      h('div', { class: 'swing-confirm-stage' }, canvas),
      h('p', { class: 'fine' }, box ? '框起來的是偵測到的人。畫面裡有別人、或框錯人時，按「點選要分析的人」。' : '第一格沒有偵測到人。請點選要分析的人；人晚一點才入鏡的話按「照樣分析」。'),
      h('dl', { class: 'kv swing-confirm-kv' },
        h('dt', {}, '影片幀率'), h('dd', {}, `每秒 ${Math.round(preview.fpsNative)} 格${preview.fpsMeasured ? '' : '（量不到，假設 30）'}`),
        h('dt', {}, '影片速度'), h('dd', {}, preview.slow > 1 ? `慢動作 ${preview.slow} 倍（實際每秒 ${Math.round(fps)} 格）` : '正常速度'),
        h('dt', {}, '長度'), h('dd', {}, `${(preview.duration / preview.slow).toFixed(1)} 秒（實際時間）`)),
      ...notes.map(t => h('p', { class: 'notice' }, t)),
      host,
      h('div', { class: 'actions' }, btnOk, btnPick, btnCancel)));
    const done = (v) => { signal?.removeEventListener('abort', onAbort); resolve(v); };
    const onAbort = () => reject(abortErr());
    signal?.addEventListener('abort', onAbort, { once: true });
    btnOk.addEventListener('click', () => done({ pick: null }));
    btnCancel.addEventListener('click', () => { signal?.removeEventListener('abort', onAbort); reject(abortErr()); });
    btnPick.addEventListener('click', async () => {
      btnOk.disabled = true; btnPick.disabled = true;
      try {
        const pts = await pickPoints(host, preview.firstFrame, { labels: ['要分析的人'], min: 1, max: 1, hint: '點一下要分析的人（身體中間）。', doneLabel: '分析這個人', signal });
        done({ pick: pts[0] });
      } catch (e) { if (e?.name === 'AbortError' && signal?.aborted) return; host.textContent = ''; btnOk.disabled = false; btnPick.disabled = false; }
    });
  });
}

/** 找到的動作清單：可取消勾選（規格第 7 節步驟 3）。回傳 Promise<[t…]>。 */
export function chooseReps(view, { times, label, maxReps = LIMITS.maxReps, note, signal }) {
  return new Promise((resolve, reject) => {
    view.textContent = '';
    const boxes = times.map((t, i) => h('input', { type: 'checkbox', checked: i < maxReps ? true : null, 'data-swing-rep': String(i) }));
    const btnGo = h('button', { type: 'button', class: 'btn primary', 'data-swing': 'reps-go' }, '分析勾選的動作');
    const btnCancel = h('button', { type: 'button', class: 'btn ghost', 'data-swing': 'reps-cancel' }, '取消');
    const msg = h('p', { class: 'fine', role: 'status' });
    view.append(h('div', { class: 'card swing-reps' },
      h('h2', {}, `找到 ${times.length} 次${label}`),
      h('p', { class: 'fine' }, `預設全部分析（最多 ${maxReps} 次）。不是${label}的可以取消勾選。漏掉的可以在結果頁「在目前時間補一次」（那附近要有完整的動作才補得上）。`),
      note ? h('p', { class: 'notice info' }, note) : null,
      h('ul', { class: 'swing-rep-check' }, times.map((t, i) => h('li', {}, h('label', { class: 'check' }, boxes[i], ` 第 ${i + 1} 次（${t.toFixed(1)} 秒）`)))),
      msg, h('div', { class: 'actions' }, btnGo, btnCancel)));
    const onAbort = () => reject(abortErr());
    signal?.addEventListener('abort', onAbort, { once: true });
    const count = () => { const n = boxes.filter(b => b.checked).length; msg.textContent = n > maxReps ? `勾了 ${n} 次：一次最多分析 ${maxReps} 次，只會分析勾選的前 ${maxReps} 次。` : n ? '' : '至少要勾一次。'; };
    for (const b of boxes) b.addEventListener('change', count);
    count();
    btnGo.addEventListener('click', () => {
      const pick = times.filter((_, i) => boxes[i].checked);
      if (!pick.length) { msg.textContent = '至少要勾一次。'; return; }
      signal?.removeEventListener('abort', onAbort);
      resolve(pick.slice(0, maxReps));
    });
    btnCancel.addEventListener('click', () => { signal?.removeEventListener('abort', onAbort); reject(abortErr()); });
  });
}

/**
 * 整個流程。cfg：{ sport, label（「揮桿」…）, slow, model, maxSide, pre, post（細掃視窗，秒）, detect(raw30) → [t…]（粗掃找動作）,
 *   confirmView、repsView（已登記的畫面元素）, onShow(name)（切畫面）, notesFor(preview) → [提醒文字], signal, meta（放進 raw 的欄位） }
 * 回傳 { raw, videoUrl, info: { reduced, dropped, singlePass } }；沒有姿勢模型時丟出 code='POSE_MODEL_MISSING' 的錯誤。
 */
export async function analyzeVideo(ctx, file, cfg) {
  const { signal } = cfg;
  const common = { model: cfg.model || 'full', slow: cfg.slow || 1, maxSide: cfg.maxSide || 960, signal };
  const passUrls = [];
  const cleanup = () => { for (const u of passUrls) URL.revokeObjectURL(u); passUrls.length = 0; };
  try {
    ctx.show('work'); ctx.setProgress(null); ctx.setStatus('讀取影片…');
    const preview = await runPosePass(file, { ...common, start: 0, end: 0.4, fpsCap: 10, onStatus: (t) => ctx.setStatus(t) });
    passUrls.push(preview.url);
    if (preview.poseUnavailable) { const e = new Error('沒有姿勢模型'); e.code = preview.poseUnavailable === 'missing' ? 'POSE_MODEL_MISSING' : 'POSE_FAILED'; throw e; }
    const realDur = preview.duration / common.slow;
    if (realDur > LIMITS.maxDurSec) { const e = new Error(`影片太長（實際時間 ${Math.round(realDur)} 秒）。請先剪成 ${LIMITS.maxDurSec} 秒以內，只留要分析的那幾次動作。`); e.code = 'TOO_LONG'; throw e; }
    cfg.onShow('confirm');
    const { pick } = await confirmPerson(ctx, cfg.confirmView, { preview, notes: cfg.notesFor ? cfg.notesFor(preview) : [], signal });
    const realFps = Math.min(240, preview.fpsNative * common.slow);
    const single = realFps <= LIMITS.singlePassFps;
    // 粗掃（影片本來就是 30 fps 以下時只做一次，也就是這一次）
    ctx.show('work'); ctx.setStatus(single ? `正在找每一次${cfg.label}…` : `正在找每一次${cfg.label}…（粗掃，每秒 30 格）`);
    const t0 = performance.now();
    const coarse = await runPosePass(file, { ...common, fpsCap: single ? null : LIMITS.coarseFps, pick, onStatus: () => {}, onProgress: (p) => { ctx.setProgress(p); const el = (performance.now() - t0) / 1000; if (p > 0.05) ctx.setStatus(`正在找每一次${cfg.label}…（約剩 ${ctx.fmtEta(el / p - el)}）`); } });
    passUrls.push(coarse.url);
    const meta = { sport: cfg.sport, source: 'file', ...cfg.meta, width: coarse.width, height: coarse.height, fileFps: coarse.fpsNative, fpsMeasured: !!(preview.fpsMeasured && coarse.fpsMeasured), slow: common.slow, settings: { ...(cfg.meta?.settings || {}), slow: common.slow } };
    const raw30 = { ...meta, fps: coarse.fps, frames: coarse.frames, windows: [{ a: 0, b: coarse.duration / common.slow }], cam: coarse.cam, timing: coarse.timing };
    if (!coarse.frames.some(f => f.lm)) { const e = new Error('no_person'); e.code = 'no_person'; throw e; }
    const found = cfg.detect(raw30);
    if (!found.length) { const e = new Error('no_rep'); e.code = 'no_rep'; e.raw = raw30; throw e; }
    let times = found;
    if (!single || found.length > 1) { cfg.onShow('reps'); times = await chooseReps(cfg.repsView, { times: found, label: cfg.label, signal }); }
    if (single) {
      return { raw: { ...raw30, fps: coarse.fps, coarse: { fps: coarse.fps, peaks: found }, camera: summarizeCamera(coarse.cam), timing: coarse.timing, track: { picked: coarse.picked }, chosen: times }, videoUrl: URL.createObjectURL(file), info: { singlePass: true, reduced: false, dropped: 0 } };
    }
    // 細掃：每一次的視窗以原生幀率（總格數超過上限時降到 120 fps，再不夠就減少次數）
    const plan = planFine(times, { pre: cfg.pre, post: cfg.post, realFps, duration: realDur });
    const frames = [], windows = [];
    let timing = null, done = 0;
    const totalSec = plan.windows.reduce((s, w) => s + (w.b - w.a), 0);
    for (const [k, w] of plan.windows.entries()) {
      if (signal?.aborted) throw abortErr();
      // 點選了人：用粗掃裡這個視窗開頭附近那一格的人（髖中點）當細掃的起點
      let wpick = null;
      if (pick) { const f = nearestFrame(coarse.frames, w.a); wpick = f?.lm ? { x: (f.lm[23][0] + f.lm[24][0]) / 2, y: (f.lm[23][1] + f.lm[24][1]) / 2 } : pick; }
      ctx.setStatus(`細部分析第 ${k + 1}／${plan.windows.length} 段…`);
      const r = await runPosePass(file, { ...common, start: w.a * common.slow, end: w.b * common.slow, fpsCap: plan.reduced ? plan.fps : null, pick: wpick, onStatus: () => {}, onProgress: (p) => ctx.setProgress((done + p * (w.b - w.a)) / totalSec) });
      passUrls.push(r.url);
      done += w.b - w.a;
      for (const f of r.frames) frames.push(f);
      windows.push({ a: r.frames[0]?.t ?? w.a, b: r.frames[r.frames.length - 1]?.t ?? w.b });
      timing = r.timing;
      meta.fps = r.fps;
    }
    frames.sort((a, b) => a.t - b.t);
    const raw = { ...meta, fps: meta.fps || realFps, frames, windows, coarse: { fps: coarse.fps, peaks: found }, camera: summarizeCamera(coarse.cam), timing, track: { picked: coarse.picked }, chosen: plan.reps };
    return { raw, videoUrl: URL.createObjectURL(file), info: { singlePass: false, reduced: plan.reduced, dropped: plan.dropped, fineFps: plan.fps } };
  } finally { cleanup(); }
}
function nearestFrame(frames, t) { let best = null, bd = Infinity; for (const f of frames) { const d = Math.abs(f.t - t); if (d < bd && f.lm) { bd = d; best = f; } } return best; }
export { resetPoseEngine };
