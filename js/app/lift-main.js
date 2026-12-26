// 重量訓練（深蹲、臥推、硬舉、其他槓鈴動作、垂直跳）：首頁設定 → 對位 → 分析 → 結果、負荷速度、即時深蹲、開相機錄垂直跳。
// 平台重構 R7：原本寫在 main.js 的重量訓練程式原封不動搬到這裡，匯出 createSport(ctx)（docs/PLATFORM.md 5.1）。
// 演算法與字串都沒有改；改的只有「平台的東西改從 ctx 拿」（畫面切換、首頁錯誤訊息、準備中畫面、下載、姿勢模型狀態）。
import { computeResults, repsToCsv, summaryText } from '../core/session.js';
import { makeDemoRaw, DEMO_HISTORY } from '../core/demo.js';
import { fitLoadVelocity, V1RM_DEFAULT, e1rmBand, V1RM_SD_DEFAULT } from '../core/lvp.js';
import { wristCenter } from '../core/pose-metrics.js';
import { lineChart, barChart, pathChart, scatterFit } from './charts.js';
import { createPlayer } from './player.js';
import { loadSettings, saveSettings, loadHistory, addHistory, isPersistent, loadPrefs, savePrefs } from './store.js';
import { createLiftHistory, makeRepClip, repValues } from './lift-history.js';
import { createLiftRing, renderLiftScience, e1rmBandEl, lvQualityText } from './lift-science-view.js';
import { renderLiftCompare } from './lift-compare.js';
import { scienceCsv } from '../core/lift-science.js';
import { modelStatus } from './model-store.js';
import { getExercise, menuOptions, JUMP_ID } from '../core/exercises/index.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]); }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '–');

const DEMO_TEXT = {
  squat: '用一個簡化的人體模型產生 5 下背蹲舉（100 kg），後兩下刻意加入「臀部先抬、槓鈴前飄」和疲勞。數據走的是和真實影片相同的計算流程，用來示範結果畫面。',
  deadlift: '用一個簡化的人體模型產生 5 下硬舉（140 kg），第 3、4 下刻意加入「髖先起、槓鈴飄離」，最後一下中途停住再拉（在「硬舉的指標」表裡看得到這些數字變大）。數據走的是和真實影片相同的計算流程，用來示範結果畫面。',
  bench: '用合成的槓鈴軌跡產生 5 下臥推（80 kg，含出槓與回槓），越做越慢、碰胸位置略往腳的方向移。數據走的是和真實影片相同的計算流程，用來示範結果畫面。',
  snatch: '用合成的槓鈴軌跡與簡化的人體模型產生 1 次抓舉（70 kg，60 fps）：峰值速度 2.0 m/s、S 形路徑、下落 15 cm。數據走的是和真實影片相同的計算流程，用來示範結果畫面。',
  cnj: '用合成的槓鈴軌跡與簡化的人體模型產生 1 次挺舉（90 kg，60 fps）：上膊之後架槓、預蹲 12 cm 再上挺。數據走的是和真實影片相同的計算流程，用來示範結果畫面。',
};

export function createSport(ctx) {
const { show, homeError, setStatus, setProgress, fmtEta, workCanvas } = ctx;
const hostDownloadsOf = () => ctx.getDownloads();
const state = { prep: null, abort: null, player: null, viewer: null, raw: null, res: null, circle: null, sampleIndex: 0, analyzeMod: null, charts: {}, demo: false, jumpView: null };
const views = { result: $('#view-result') };
// 個人歷史（A.1）：舊的負荷–速度紀錄照舊，新的一組另外存完整摘要與骨架片段（js/app/lift-history.js）
const history = createLiftHistory();
// 離開即時模式就關相機；離開錄影畫面就關錄影（重構前寫在 main.js 的 show() 裡）
window.addEventListener('motionlab:view', (e) => { const name = e.detail; if (name !== 'live') liveView?.stop(); if (name !== 'jumprec') jumpRec?.close(); });

// ---------- 動作選單、拍攝指引、樣式（docs/lifts/SPEC.md 2.1） ----------
const form = $('#settings');
// 重量訓練是啟動時就建立的運動（manifest.preload），平台不會替它插入樣式檔：自己插一次
if (!document.querySelector('link[data-sport-css="lift"]')) document.head.append(h('link', { rel: 'stylesheet', href: 'css/lift.css', 'data-sport-css': 'lift' }));
(function buildExerciseMenu() {
  const sel = form.elements.exercise;
  if (!sel) return;
  // 選項由動作模組產生（value 和舊設定相同）；上線分級為「不上線」的動作不出現
  sel.textContent = '';
  for (const o of menuOptions()) sel.append(h('option', { value: o.value, text: o.text }));
  const field = sel.closest('label');
  // 拍攝指引（垂直跳另有 #jump-hint）
  const guide = h('div', { class: 'notice info field-wide lift-guide', id: 'lift-guide', 'aria-live': 'polite' });
  // 相撲站姿（硬舉）：姿勢診斷不適用
  const sumo = h('label', { class: 'check field-wide lift-sumo', id: 'lift-sumo', hidden: true }, h('input', { type: 'checkbox', name: 'sumo' }), ' 相撲站姿（側面看不到髖的外展：只給槓鈴速度與路徑，不評姿勢）');
  field?.after(guide, sumo);
})();
function renderGuide(exId) {
  const box = $('#lift-guide'); if (!box) return;
  box.textContent = '';
  if (exId === JUMP_ID) { box.hidden = true; return; }
  const ex = getExercise(exId);
  box.hidden = false;
  box.append(h('b', { text: `${ex.name}怎麼拍` }), h('ul', { class: 'lift-guide-list' }, ex.guide.map(g => h('li', { text: g }))));
  if (ex.fpsNote) box.append(h('p', { class: 'lift-guide-fps', text: ex.fpsNote }));
}

// ---------- 設定 ----------
function readSettings() {
  const f = new FormData(form);
  const num = (k, d) => { const v = parseFloat(f.get(k)); return Number.isFinite(v) ? v : d; };
  return {
    exercise: f.get('exercise') || 'squat',
    loadKg: num('loadKg', 0),
    plateM: Math.min(0.6, Math.max(0.1, num('plateCm', 45) / 100)),
    heightM: Math.min(2.2, Math.max(1.2, num('heightCm', 170) / 100)),
    slow: num('slow', 1),
    model: f.get('model') || 'full',
    // 運科數據（docs/SPORTS_SCIENCE_SPEC.md B.8）：體重選填、只存在這台裝置；目標下數選填；速度流失門檻預設 20 %
    bodyMassKg: (() => { const v = num('bodyMassKg', NaN); return v >= 25 && v <= 250 ? v : null; })(),
    targetReps: (() => { const v = Math.round(num('targetReps', NaN)); return v >= 1 && v <= 50 ? v : null; })(),
    vlThresholdPct: Math.min(60, Math.max(5, num('vlThresholdPct', 20))),
    ...(f.get('exercise') === 'deadlift' && f.get('sumo') ? { sumo: true } : {}),
  };
}
(function restoreSettings() {
  const s = loadSettings();
  for (const [k, v] of Object.entries(s)) { const elx = form.elements[k]; if (elx && v != null && v !== '' && elx.type !== 'checkbox') elx.value = v; }
  // 相撲站姿不從存檔還原：每一支新影片預設不勾（第 2 輪審查 R2-5），要用時再勾
  if (form.elements.sumo) form.elements.sumo.checked = false;
  // 舊設定裡的動作如果已經不在選單上（例如上線分級改成不上線），退回背蹲舉
  const sel = form.elements.exercise;
  if (sel && s.exercise && ![...sel.options].some(o => o.value === s.exercise)) sel.value = 'squat';
  form.addEventListener('change', () => { const f = new FormData(form); const o = {}; for (const [k, v] of f.entries()) if (k !== 'loadKg' && k !== 'sumo') o[k] = v; saveSettings(o); });
  form.addEventListener('submit', e => e.preventDefault());
})();
// 垂直跳不用槓鈴：收起重量與槓片欄位，換成拍攝提示
function applyExercise() {
  const ex = form.elements.exercise?.value || 'squat';
  for (const elx of $$('[data-ex-hide]')) elx.hidden = elx.dataset.exHide.split(' ').includes(ex);
  for (const elx of $$('[data-ex-show]')) elx.hidden = !elx.dataset.exShow.split(' ').includes(ex);
  const hint = $('#jump-hint'); if (hint) hint.hidden = ex !== 'cmj';
  renderGuide(ex);
  const sumo = $('#lift-sumo'); if (sumo) sumo.hidden = !getExercise(ex).capabilities.sumo || ex === JUMP_ID;
  const rb = $('#btn-jump-rec'); if (rb) rb.hidden = ex !== 'cmj' || ctx.currentSport() !== 'lift';
}
form.addEventListener('change', applyExercise);

function currentSettings() { return { ...readSettings(), ...(state.sumoThis ? { sumo: true } : {}), ...(state.override || {}) }; }
window.addEventListener('motionlab:sport', applyExercise);   // 換運動時：錄垂直跳的按鈕只在重量訓練出現

// ---------- 上傳與對位 ----------
const wctx = workCanvas.getContext('2d');

async function loadAnalyze() {
  if (!state.analyzeMod) state.analyzeMod = await import('./analyze.js');
  return state.analyzeMod;
}

/** 重量訓練／垂直跳：從一支影片開始分析。over：這一次要蓋掉的設定（App 自己錄的影片固定是垂直跳、正常速度）。 */
async function analyzeLiftFile(file, over = null, recording = null) {
  state.demo = false;
  state.override = over; state.recording = recording; state.recordingFile = recording ? file : null;
  // 相撲站姿只用在這一支影片：記下來給這次分析用，然後取消勾選，下一支影片要再勾
  state.sumoThis = !!readSettings().sumo;
  if (form.elements.sumo) form.elements.sumo.checked = false;
  const settings = currentSettings();
  show('work');
  $('#work-title').textContent = '準備中';
  $('#align-panel').hidden = true;
  setProgress(null);
  setStatus(poseMissing() ? '載入影片…（沒有姿勢模型，這次只分析槓鈴）' : '載入影片與姿勢模型…（第一次需要下載模型，約 10 MB）');
  workCanvas.width = 16; workCanvas.height = 9;
  try {
    const A = await loadAnalyze();
    state.prep = await A.prepare(file, settings, setStatus);
    if (settings.exercise === 'cmj') {
      // 垂直跳只看人，不用確認槓片
      if (state.prep.poseUnavailable) throw new Error(state.prep.poseUnavailable === 'failed' ? '這個瀏覽器跑不動姿勢偵測（可能沒有 WebGL），垂直跳需要它才能分析。' : '垂直跳需要姿勢模型才能分析。請先依首頁的說明載入模型檔。');
      workCanvas.width = state.prep.W; workCanvas.height = state.prep.H;
      await startRun(false);
      return;
    }
    enterAlign(settings);
  } catch (e) {
    console.error(e);
    cleanup();
    show('home');
    homeError(e?.message || '影片處理失敗。');
  }
}
function poseMissing() { const p = ctx.poseModel(); return p.known && !p.ready; }

function enterAlign(settings) {
  const prep = state.prep;
  workCanvas.width = prep.W; workCanvas.height = prep.H;
  $('#work-title').textContent = '確認槓片位置';
  const slider = $('#align-sample');
  slider.max = prep.samples.length - 1;
  const poseOnlyBtn = $('#btn-poseonly');
  poseOnlyBtn.hidden = !getExercise(settings.exercise).capabilities.poseOnly || prep.poseSamples < 3;
  let help;
  if (prep.auto) {
    state.sampleIndex = prep.auto.sampleIndex;
    state.circle = { cx: prep.auto.cx, cy: prep.auto.cy, r: prep.auto.r, rings: prep.auto.rings, auto: true, ellipse: prep.auto.ellipse ?? null };
    help = `青色圓圈是自動偵測的建議位置（${prep.auto.sampled} 格抽樣畫面中有 ${prep.auto.support} 格一致）。請確認它和槓片外緣重合再開始；不對的話，點一下槓片的中心重新找，或直接拖曳圓圈調整。`;
  } else {
    state.sampleIndex = 0;
    const s0 = prep.samples.find(s => s.lm) || null;
    if (s0) { state.sampleIndex = prep.samples.indexOf(s0); const w = wristCenter(s0.lm); state.circle = { cx: w.x, cy: w.y, r: Math.max(18, prep.bodyH * 0.19) }; }
    else state.circle = { cx: prep.W / 2, cy: prep.H / 2, r: Math.min(prep.W, prep.H) * 0.12 };
    help = prep.poseSamples >= 3
      ? '沒有自動找到槓片。請點一下槓片的中心，程式會試著找出它的外緣；也可以直接把圓圈拖到槓片上，調整到和外緣一樣大。圓圈對得越準，速度越準。'
      : prep.poseUnavailable
        ? (prep.poseUnavailable === 'failed' ? '這個瀏覽器跑不動姿勢偵測（可能沒有 WebGL），這次只追蹤槓片。' : '這次沒有姿勢模型，只追蹤槓片（也不會自動找槓片）。') + '請用下方的滑桿選一格看得清楚槓片的畫面，點一下槓片的中心，程式會試著找出它的外緣；也可以直接拖曳圓圈，調整到和槓片外緣一樣大。'
        : '畫面裡找不到完整的人體，只能追蹤槓片。請點一下槓片的中心，或把圓圈拖到槓片上，調整到和槓片外緣一樣大。';
  }
  slider.value = state.sampleIndex;
  $('#align-help').textContent = help;
  setStatus(`影片 ${prep.duration.toFixed(1)} 秒，${prep.fps.toFixed(prep.fps % 1 ? 2 : 0)} fps${prep.fpsMeasured ? '' : '（量不到，先假設 30）'}，分析解析度 ${prep.W}×${prep.H}。`);
  $('#align-panel').hidden = false;
  drawAlign();
}

/** 對位畫面的檢視範圍：拉近時以圓圈為中心放大，方便在手機上對準邊緣。canvas 座標 =（影像座標 − x0,y0）× k */
function alignView(recenter) {
  const prep = state.prep, c = state.circle;
  if (!state.zoom || !prep || !c) { state.view = { x0: 0, y0: 0, k: 1 }; return state.view; }
  if (state.view && state.view.k > 1 && !recenter) return state.view;
  const k = Math.max(1.5, Math.min(4, Math.min(prep.W / (c.r * 3.6), prep.H / (c.r * 2.9))));
  const vw = prep.W / k, vh = prep.H / k;
  state.view = { k, x0: Math.max(0, Math.min(prep.W - vw, c.cx - vw / 2)), y0: Math.max(0, Math.min(prep.H - vh, c.cy - vh / 2)) };
  return state.view;
}

function drawAlign(recenter = false) {
  const prep = state.prep; if (!prep) return;
  const s = prep.samples[state.sampleIndex];
  const v = alignView(recenter);
  wctx.setTransform(1, 0, 0, 1, 0, 0);
  wctx.clearRect(0, 0, prep.W, prep.H);
  wctx.setTransform(v.k, 0, 0, v.k, -v.x0 * v.k, -v.y0 * v.k);
  wctx.drawImage(s.canvas, 0, 0);
  const c = state.circle;
  const lw = Math.max(2, prep.W / 320) / v.k;
  const el = c.ellipse;
  const outline = () => { wctx.beginPath(); if (el) wctx.ellipse(el.cx, el.cy, el.a, el.b, 0, 0, Math.PI * 2); else wctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2); wctx.stroke(); };
  wctx.lineWidth = lw * 2.2; wctx.strokeStyle = 'rgba(5,9,13,0.7)'; outline();
  wctx.lineWidth = lw; wctx.strokeStyle = css('--cyan'); outline();
  const tick = 8 / v.k;
  wctx.beginPath(); wctx.moveTo(c.cx - tick, c.cy); wctx.lineTo(c.cx + tick, c.cy); wctx.moveTo(c.cx, c.cy - tick); wctx.lineTo(c.cx, c.cy + tick); wctx.stroke();
  // 調整大小的把手
  wctx.fillStyle = css('--coral');
  wctx.beginPath(); wctx.arc(el ? el.cx + el.a : c.cx + c.r, el ? el.cy : c.cy, Math.max(7 / v.k, lw * 3.5), 0, Math.PI * 2); wctx.fill();
  wctx.setTransform(1, 0, 0, 1, 0, 0);
  const st = $('#align-state');
  const ellNote = el ? `槓片在畫面上是橢圓（寬是高的 ${(el.q * 100).toFixed(0)}%），表示鏡頭沒有在正側面。已改用垂直直徑當比例尺來換算上下方向的距離；前後方向的偏移量和關節角度仍會失真。` : '';
  if (c.auto) { st.className = 'flag warn'; st.textContent = '自動偵測的建議位置，請目視確認。' + ellNote; }
  else if (c.snapped === true && c.tapped) { st.className = 'flag warn'; st.textContent = '在你點的位置找到這個圓，請確認它和槓片外緣重合；不對的話再點一次槓片中心，或直接拖曳調整。' + ellNote; }
  else if (c.snapped === true) { st.className = el ? 'flag warn' : 'flag good'; st.textContent = el ? '已貼齊槓片邊緣。' + ellNote : '已貼齊圓形邊緣'; }
  else if (c.snapped === false) { st.className = 'flag warn'; st.textContent = '這個位置找不到清楚的圓形邊緣。請確認圓圈和槓片外緣重合；大小不準，速度就不準。'; }
  else { st.className = 'flag'; st.textContent = '點一下槓片中心，或拖曳圓圈到槓片上'; }
  $('#align-note').textContent = `分析會從這一格（${s.t.toFixed(2)} 秒）開始。${el ? `槓片垂直半徑 ${el.b.toFixed(0)}` : `圓圈半徑 ${c.r.toFixed(0)}`} 像素${(el ? el.b : c.r) < 24 ? '，偏小，建議站近一點拍' : ''}。橘色圓點可以拖曳改變大小。`;
}

/** 放開手指後，試著把圓圈貼齊附近的圓形邊緣，並告訴使用者有沒有對上。 */
function trySnap() {
  const prep = state.prep, c = state.circle;
  if (!prep || !c || !state.analyzeMod) return;
  const r = state.analyzeMod.snapManual(prep, state.sampleIndex, c);
  if (r.snapped) state.circle = { cx: r.cx, cy: r.cy, r: r.r, rings: r.rings, snapped: true, auto: false, ellipse: r.ellipse ?? null };
  else { c.snapped = false; c.rings = null; c.ellipse = null; }
  drawAlign(true);
}

/** 手指點一下（沒有拖曳）：在點的位置找圓。找到就直接套用，找不到就照原本的方式貼齊。 */
function tapFind(pt) {
  const prep = state.prep;
  if (!prep || !state.analyzeMod) return false;
  const r = state.analyzeMod.findAtTap(prep, state.sampleIndex, pt);
  if (!r) return false;
  state.circle = { cx: r.cx, cy: r.cy, r: r.r, rings: r.rings, snapped: true, tapped: true, auto: false, ellipse: r.ellipse ?? null };
  drawAlign(true);
  return true;
}

(function alignPointer() {
  let mode = null, last = null, down = null, dragged = false;
  // 回傳影像座標；k = 每個螢幕像素等於幾個影像像素（拉近時變小，手指的容許範圍也跟著變小）
  const pos = (e) => { const r = workCanvas.getBoundingClientRect(); const v = state.view ?? { x0: 0, y0: 0, k: 1 }; const k = workCanvas.width / r.width / v.k; return { x: (e.clientX - r.left) * k + v.x0, y: (e.clientY - r.top) * k + v.y0, k }; };
  workCanvas.addEventListener('pointerdown', (e) => {
    if ($('#align-panel').hidden || !state.circle) return;
    const p = pos(e), c = state.circle;
    const hx = c.ellipse ? c.ellipse.cx + c.ellipse.a : c.cx + c.r, hy = c.ellipse ? c.ellipse.cy : c.cy;
    const dHandle = Math.hypot(p.x - hx, p.y - hy);
    const d = Math.hypot(p.x - c.cx, p.y - c.cy);
    if (dHandle < 22 * p.k || Math.abs(d - c.r) < 10 * p.k) mode = 'resize';
    else if (d < c.r) mode = 'move';
    else { mode = 'move'; c.cx = p.x; c.cy = p.y; }
    c.auto = false; c.rings = null; c.snapped = null; c.ellipse = null; c.tapped = false;
    last = p; down = { x: e.clientX, y: e.clientY, p }; dragged = false;
    workCanvas.setPointerCapture(e.pointerId); drawAlign(); e.preventDefault();
  });
  workCanvas.addEventListener('pointermove', (e) => {
    if (!mode) return;
    if (!dragged && down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) return; // 手指的小抖動不算拖曳
    dragged = true;
    const p = pos(e), c = state.circle;
    if (mode === 'move') { c.cx += p.x - last.x; c.cy += p.y - last.y; }
    else c.r = Math.max(10, Math.hypot(p.x - c.cx, p.y - c.cy));
    last = p; drawAlign();
  });
  const end = () => { if (!mode) return; const wasTap = mode === 'move' && !dragged && down; mode = null; if (!(wasTap && tapFind(down.p))) trySnap(); };
  workCanvas.addEventListener('pointerup', end); workCanvas.addEventListener('pointercancel', end);
  $$('#align-panel [data-r]').forEach(b => b.addEventListener('click', () => { const c = state.circle; c.r = Math.max(10, c.r + Number(b.dataset.r) / (state.zoom ? 2 : 1)); c.auto = false; c.rings = null; c.snapped = null; c.ellipse = null; drawAlign(); }));
  $('#btn-zoom').addEventListener('click', (e) => { state.zoom = !state.zoom; e.currentTarget.setAttribute('aria-pressed', String(state.zoom)); e.currentTarget.textContent = state.zoom ? '回到全畫面' : '拉近畫面'; state.view = null; drawAlign(true); });
  $('#align-sample').addEventListener('input', (e) => {
    const i = Number(e.target.value); state.sampleIndex = i;
    const per = state.prep?.auto?.perSample?.[i];
    if (per) { state.circle = { cx: per.cx, cy: per.cy, r: per.r, rings: per.rings, auto: true }; state.circle.ellipse = state.analyzeMod?.plateEllipse(state.prep, i, state.circle) ?? null; drawAlign(true); }
    else { state.circle.auto = false; state.circle.rings = null; trySnap(); }
  });
})();

$('#btn-start').addEventListener('click', () => startRun(true));
$('#btn-poseonly').addEventListener('click', () => startRun(false));

async function startRun(withBar) {
  const prep = state.prep; if (!prep) return;
  const settings = currentSettings();
  const A = await loadAnalyze();
  let init = null;
  if (withBar) {
    const c = state.circle;
    const snapped = c.rings ? { cx: c.cx, cy: c.cy, r: c.r, rings: c.rings, snapped: true, ellipse: c.ellipse ?? null } : A.snapManual(prep, state.sampleIndex, c);
    init = { ...snapped, sampleIndex: state.sampleIndex, verified: !!(c.auto || snapped.snapped) };
  }
  $('#align-panel').hidden = true;
  $('#work-title').textContent = '分析中';
  setProgress(0);
  state.abort = new AbortController();
  const t0 = performance.now();
  const trail = [];
  try {
    const raw = await A.run(prep, init, settings, {
      signal: state.abort.signal,
      onStatus: setStatus,
      onProgress: (p, st) => {
        setProgress(p);
        const el = (performance.now() - t0) / 1000;
        const eta = p > 0.03 ? el / p * (1 - p) : NaN;
        // 每跳一格都很久：多半是剪輯或轉檔過、關鍵格間隔很長的影片。先告訴使用者原因，不要讓人以為當掉了。
        const slow = st && !st.played && st.seeks >= 20 && st.seekMs / st.seeks > 180;
        setStatus(`逐格分析中… ${(p * 100).toFixed(0)}%${Number.isFinite(eta) ? `，大約還要 ${fmtEta(eta)}` : ''}${slow ? '。這支影片讀取比較慢（常見於剪輯或轉檔過的影片），用手機拍的原始檔會快很多' : ''}`);
      },
      onFrame: (f) => {
        if (f.index % 2) return;
        wctx.drawImage(f.canvas, 0, 0);
        if (f.lm) {
          wctx.strokeStyle = css('--coral'); wctx.lineWidth = Math.max(2, prep.W / 300); wctx.lineCap = 'round';
          for (const [a, b] of [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]) { wctx.beginPath(); wctx.moveTo(f.lm[a][0], f.lm[a][1]); wctx.lineTo(f.lm[b][0], f.lm[b][1]); wctx.stroke(); }
        }
        if (f.bar?.found) {
          trail.push([f.bar.x, f.bar.y]); if (trail.length > 90) trail.shift();
          wctx.strokeStyle = css('--cyan'); wctx.lineWidth = Math.max(2, prep.W / 360);
          wctx.beginPath(); trail.forEach((q, i) => (i ? wctx.lineTo(q[0], q[1]) : wctx.moveTo(q[0], q[1]))); wctx.stroke();
          wctx.beginPath(); wctx.arc(f.bar.x, f.bar.y, f.r, 0, Math.PI * 2); wctx.stroke();
        }
      },
    });
    setStatus('計算結果…');
    await new Promise(r => setTimeout(r, 30));
    if (settings.exercise === 'cmj') {
      const { computeJumpResults } = await import('../core/jump-session.js');
      const jr = computeJumpResults(raw);
      if (!jr.ok) throw new Error(jr.error);
      if (state.recording) { raw.recording = state.recording; }
      state.raw = raw;
      await showJump({ raw, videoUrl: prep.url, demo: false, recordingFile: state.recordingFile });
      return;
    }
    const res = computeResults(raw);
    if (!res.ok) throw new Error(res.error);
    state.raw = raw; state.res = res;
    renderResults({ videoUrl: prep.url, settings });
  } catch (e) {
    if (e?.name === 'AbortError') return;
    console.error(e);
    if (settings.exercise === 'cmj') { cleanup(); show('home'); homeError(e?.message || '分析失敗。'); return; }
    $('#work-title').textContent = '分析沒有完成';
    setProgress(null);
    setStatus(e?.message || '分析失敗。');
    $('#align-panel').hidden = false;
    drawAlign();
  }
}

// ---------- 示範 ----------
async function startDemo() {
  state.demo = true;
  if (readSettings().exercise === 'cmj') {
    try {
      const { makeJumpDemoRaw } = await import('../core/jump-demo.js');
      const jraw = makeJumpDemoRaw();
      state.raw = jraw;
      await showJump({ raw: jraw, videoUrl: null, demo: true });
    } catch (e) { console.error(e); show('home'); homeError('垂直跳模組載入失敗，請重新整理頁面再試一次。'); }
    return;
  }
  // 示範：目前選的動作的 demo，沒有就用深蹲的
  const cur = getExercise(readSettings().exercise);
  const own = cur.demo && cur.id === readSettings().exercise;
  const raw = own ? cur.demo() : makeDemoRaw();
  state.demoFallbackFrom = !own && !['squat'].includes(readSettings().exercise) ? readSettings().exercise : null;
  const res = computeResults(raw);
  state.raw = raw; state.res = res;
  renderResults({ videoUrl: null, settings: { ...readSettings(), exercise: raw.settings.exercise, loadKg: raw.settings.loadKg } });
}

// ---------- 即時深蹲回饋 ----------
let liveView = null;
$('#btn-live').addEventListener('click', async () => {
  homeError('');
  cleanup();
  try {
    if (!liveView) {
      const { createLiveView } = await import('./live.js');
      // 即時要快：有內建的快速模型就用它，否則用設定裡選的（或使用者自己載入的）
      const pick = async () => ((await modelStatus('lite')).builtin ? 'lite' : readSettings().model);
      let model = await pick();
      liveView = createLiveView($('#view-live'), { model: () => model, onEnd: finishLive, target: () => readSettings().targetReps });
    }
    state.demo = false;
    show('live');
  } catch (e) { console.error(e); show('home'); homeError('即時模式載入失敗，請重新整理頁面再試一次。'); }
});
function finishLive(raw, info) {
  const settings = { ...readSettings(), exercise: 'squat', loadKg: 0 };
  raw.settings = { exercise: 'squat', heightM: settings.heightM, plateM: settings.plateM, loadKg: 0 };
  if (!info.reps.length) { show('home'); homeError('這次沒有數到完整的一下。請確認頭到腳都入鏡、側身對著鏡頭，每一下都站直。'); return; }
  let res = null;
  try { res = computeResults(raw); } catch (e) { console.error(e); }
  if (!res || !res.ok) { show('home'); homeError(`即時模式數到 ${info.reps.length} 下，但整段重新分析失敗${res?.error ? '：' + res.error : ''}。`); return; }
  state.raw = raw; state.res = res; state.live = info;
  renderResults({ videoUrl: null, settings });
}

// ---------- 垂直跳 ----------
async function showJump({ raw, videoUrl, demo, recordingFile = null }) {
  const { createJumpView } = await import('./jump-view.js');
  show('jump'); // 先顯示，回放區才量得到寬度
  state.jumpView?.dispose();
  state.jumpView = createJumpView({ raw, videoUrl, demo, recordingFile, getDownloads: hostDownloadsOf, bodyMassKg: () => readSettings().bodyMassKg, onBodyMass: setBodyMass });
}

// 開相機錄垂直跳：用相機給得出的最高幀率錄，錄完走和選影片一樣的分析
let jumpRec = null;
$('#btn-jump-rec').addEventListener('click', async () => {
  homeError('');
  cleanup();
  try {
    if (!jumpRec) {
      const { createJumpRecorder } = await import('./jump-record.js');
      let mime = ''; try { mime = new URLSearchParams(location.search).get('recmime') || ''; } catch { /* 用預設 */ }
      jumpRec = createJumpRecorder($('#view-jumprec'), { mime, onDone: (file, info) => { state.lastRecording = info; analyzeLiftFile(file, { exercise: 'cmj', slow: 1 }, info); } });
    }
    show('jumprec');
  } catch (e) { console.error(e); show('home'); homeError('錄影畫面載入失敗，請重新整理頁面再試一次。'); }
});

/** 在結果頁填的體重：寫回首頁的設定欄（只存在這台裝置的瀏覽器裡）。 */
function setBodyMass(kg) {
  const el = form.elements.bodyMassKg;
  if (!el) return;
  el.value = kg ? String(kg) : '';
  form.dispatchEvent(new Event('change'));
}

/** 清掉所有運動的狀態（等同重構前的 cleanup()：平台會呼叫每個已載入運動的 onLeave，包含下面的 leave()）。 */
function cleanup() { ctx.resetAll(); }
/** 重量訓練自己的部分（重構前 cleanup() 裡屬於重量訓練的幾行）。 */
function leave() {
  state.jumpView?.dispose(); state.jumpView = null;
  state.override = null; state.recording = null; state.recordingFile = null;
  state.player?.dispose(); state.player = null;
  state.viewer?.dispose(); state.viewer = null;
  state.ring?.destroy(); state.ring = null;
  state.compare?.destroy(); state.compare = null;
  if (state.prep && state.analyzeMod) state.analyzeMod.disposePrep(state.prep);
  state.prep = null; state.raw = null; state.res = null; state.abort = null;
  state.zoom = false; state.view = null;
  const zb = $('#btn-zoom'); if (zb) { zb.setAttribute('aria-pressed', 'false'); zb.textContent = '拉近畫面'; }
}

// ---------- 結果 ----------
function renderResults({ videoUrl, settings }) {
  const { raw, res } = state;
  show('result');
  const exm = getExercise(res.exercise);
  const ex = exm.name;
  const olympic = exm.kind === 'olympic';
  // 提醒
  const notices = $('#result-notices'); notices.textContent = '';
  if (state.demo) notices.append(h('div', { class: 'notice info' }, h('b', { text: '這是模擬資料，不是真人影片' }), DEMO_TEXT[res.exercise] ?? DEMO_TEXT.squat));
  // 選的動作沒有自己的示範（例如「其他槓鈴動作」）：說清楚這裡顯示的是背蹲舉的示範
  if (state.demo && state.demoFallbackFrom) notices.append(h('div', { class: 'notice info' }, `「${getExercise(state.demoFallbackFrom).name}」沒有自己的示範，這裡顯示的是背蹲舉的示範。`));
  if (raw.source === 'live') {
    const n = raw.live?.reps?.length ?? 0;
    notices.append(h('div', { class: 'notice info' }, h('b', { text: '這是即時模式的紀錄' }), `沒有錄影，回放只有骨架；速度是用肩膀的移動和身高估計的。即時計數 ${n} 下，這裡是整段重新分析的結果${n !== res.reps.length ? `（${res.reps.length} 下，兩邊切分方式不同，可能差一兩下）` : ''}。`));
  }
  for (const p of res.problems) notices.append(h('div', { class: 'notice' }, p.text));
  for (const w of res.diag.warnings) notices.append(h('div', { class: 'notice' }, h('b', { text: w.title }), w.text));

  // 摘要
  const tiles = $('#tiles'); tiles.textContent = '';
  const sum = res.summary;
  const tile = (k, v, unit, note, cls = '') => tiles.append(h('div', { class: 'tile ' + cls }, h('div', { class: 'k', text: k }), h('div', { class: 'v' }, v, unit ? h('small', { text: unit }) : null), note ? h('div', { class: 'n' }, note) : null));
  const approx = res.scaleSource === 'height' ? '（估計值）' : '';
  if (olympic) {
    const L = res.lifts?.[0];
    tile('試舉', String(res.lifts?.length ?? 0), '次', ex + (settings.loadKg ? ` · ${settings.loadKg} kg` : ''));
    if (L) {
      tile('峰值速度' + (res.quality.fps < 50 ? '（可能偏低）' : ''), fx(L.metrics.PV), 'm/s', res.lifts.length > 1 ? '第 1 次試舉' : '第二拉結束時', 'accent');
      tile('最高點離地', fx(L.metrics.hMaxAbs), 'm', `身高的 ${fx(L.metrics.hMaxPct, 0)}%（槓鈴中心）`);
      tile('槓鈴下落', fx(L.metrics.dropCm, 0), 'cm', '最高點到接槓');
    }
  } else if (sum) {
    tile('次數', String(sum.count), '下', ex + (settings.loadKg ? ` · ${settings.loadKg} kg` : ''));
    tile('最快的一下' + approx, fx(sum.best), 'm/s', `第 ${sum.bestRep} 下的平均速度`, 'accent');
    const loss = Math.max(0, sum.lossFromBestPct);
    const tone = loss >= 35 ? 'bad' : loss >= 20 ? 'warn' : 'good';
    const word = loss >= 35 ? '很大' : loss >= 20 ? '偏大' : '不大';
    tile('速度流失', fx(loss, 0), '%', h('span', { class: 'flag ' + tone, text: `${word}：最後一下比最快慢這麼多` }));
    tile('平均行程', fx(sum.meanRom * 100, 0), 'cm', `每下差異 ${fx(sum.romCv, 1)}%`);
    const P = (res.poseReps || []).filter(Boolean);
    if (P.length && exm.capabilities.poseTable === 'depth') {
      const a = P.reduce((s, p) => s + p.thighAtBottom, 0) / P.length;
      const t2 = a > 12 ? 'bad' : a > 4 ? 'warn' : 'good';
      const w2 = a > 12 ? '高於平行' : a > 4 ? '接近平行' : '平行或更低';
      tile('最低點大腿角', fx(a, 0), '°', h('span', { class: 'flag ' + t2, text: w2 + '（0° = 髖膝同高）' }));
    }
    if (res.setScore) {
      const q = res.setScore, c = q.count;
      const tone = c.fix ? (c.fix * 2 >= q.graded ? 'bad' : 'warn') : c.good ? 'warn' : 'good';
      const parts = [c.perfect ? `做得好 ${c.perfect}` : '', c.good ? `差一點 ${c.good}` : '', c.fix ? `再調整 ${c.fix}` : ''].filter(Boolean).join('・');
      tile('動作分數', fx(q.avg, 0), '分', h('span', { class: 'flag ' + tone, text: parts + (q.top ? `；最常見：${q.top.cue}` : '') }));
    }
  } else {
    tile('次數', '0', '下', '沒有偵測到完整的一下');
  }

  // 回放
  $('#player-sub').textContent = res.hasBar ? (res.hasPose ? '槓片追蹤＋姿勢' : '只有槓片追蹤') : '只有姿勢（速度為估計值）';
  for (const k of ['skeleton', 'angles']) { const lab = $(`#player [data-toggle="${k}"]`)?.closest('label'); if (lab) lab.hidden = !res.hasPose; }
  state.player = createPlayer($('#player'), { raw, res, videoUrl, onTime: onTime });
  renderRing(res, settings);
  const chips = $('#rep-chips'); chips.textContent = '';
  $('#rep-chips').hidden = olympic;
  res.reps.forEach((r) => {
    chips.append(h('button', { type: 'button', class: 'chip' + (sum.bestRep === r.index ? ' best' : ''), 'data-rep': r.index, title: `第 ${r.index} 下` + (res.repScores?.[r.index - 1]?.grade ? `：${res.repScores[r.index - 1].word}` : ''), onclick: () => state.player.seek(r.ecc ? r.ecc.tStart : r.tStart, true) }, res.repScores?.[r.index - 1]?.grade ? h('span', { class: 'dot g-' + res.repScores[r.index - 1].grade, 'aria-hidden': 'true' }) : null, h('b', { text: '#' + r.index }), fx(r.mv)));
  });

  renderDiag(res);
  renderVelocity(res, settings);
  renderPath(res);
  renderAngles(res);
  renderTable(res);
  renderLvp(res, settings);
  renderInfo(raw, res, settings);
  renderExtra(res, settings);
  const sci = renderScience(raw, res, settings);
  renderTimeline(res);
  renderCompare(raw, res, settings);
  // CSV（運科欄位接在最後；隱藏的項目不出現）
  const csv = repsToCsv(res, { loadKg: settings.loadKg || '', science: sci?.ok ? scienceCsv(sci) : null });
  $('#csv-text').value = csv; $('#csv-text').hidden = true;
  state.csv = csv;
  $('#btn-csv').onclick = async () => {
    const filename = `motionlab_${res.exercise}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.csv`;
    const showText = (msg) => { const t = $('#csv-text'); t.hidden = false; $('#csv-msg').textContent = msg; $('#csv-msg').hidden = false; };
    try {
      const hostDownloads = hostDownloadsOf();
      if (hostDownloads) {
        // 嵌在 Claude 頁面裡時，檔案要交給平台存檔（使用者會看到確認）
        await hostDownloads.save({ filename, data: '﻿' + state.csv });
        return;
      }
      if (window.claude?.use) { showText('這個檢視環境不能直接存檔，請複製下面的文字貼到試算表。'); return; }
      const blob = new Blob(['﻿' + state.csv], { type: 'text/csv;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: filename });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      if (e?.code === 'declined') return;
      showText('沒有存成檔案，請複製下面的文字貼到試算表。');
    }
  };
  // 文字摘要：先試著直接複製；不行就把文字顯示出來讓使用者自己複製
  const sumText = summaryText(res, { loadKg: settings.loadKg });
  const sumBox = $('#summary-text'), sumMsg = $('#summary-msg');
  sumBox.value = sumText; sumBox.hidden = true; sumMsg.hidden = true;
  $('#btn-summary').onclick = async () => {
    sumBox.hidden = false; sumMsg.hidden = false;
    let copied = false;
    try { await navigator.clipboard.writeText(sumText); copied = true; } catch { /* 這個環境不能直接複製 */ }
    sumMsg.textContent = copied ? '已複製，可以直接貼到通訊軟體。' : '這個環境不能直接複製，請長按下面的文字全選後複製。';
    if (!copied) { sumBox.focus(); sumBox.select(); }
  };
  $('#btn-csv-show').onclick = () => { const t = $('#csv-text'); t.hidden = !t.hidden; if (!t.hidden) { t.focus(); t.select(); } };

  // 3D（延後載入，失敗不影響其他部分）
  const card3d = $('#card-3d');
  card3d.hidden = !res.hasPose;
  if (res.hasPose) {
    import('./viewer3d.js').then(({ createViewer3D }) => {
      if (state.res !== res) return;
      const v = createViewer3D($('#viewer3d'), { raw, res });
      if (!v) { card3d.hidden = true; return; }
      state.viewer = v;
      $('#ghost-toggle').hidden = !v.hasGhost;
      if (!v.hasGhost) $('#viewer-note').textContent = '3D 深度由單一鏡頭推估，用來看動作形狀，不適合量角度。';
      $$('#card-3d [data-view]').forEach(b => { b.onclick = () => v.setView(b.dataset.view); });
      $('#ghost-check').onchange = (e) => v.setGhost(e.target.checked);
      v.setTime(state.player?.time ?? 0);
    }).catch((e) => { console.warn('3D viewer unavailable', e); card3d.hidden = true; });
  }
}


// ---------- 運科數據（docs/SPORTS_SCIENCE_SPEC.md A.1、B.1） ----------
/** 結果頁的卡片：第一次用到時建立，插在 afterSel 後面。 */
function sciCard(id, title, sub, afterSel) {
  let card = $('#' + id);
  if (!card) {
    card = h('div', { class: 'card lift-sci-card', id }, h('div', { class: 'card-head' }, h('h2', { text: title }), h('span', { class: 'sub', text: sub })), h('div', { class: 'lift-sci-body' }));
    $(afterSel).after(card);
  }
  return card;
}
/** 計數環（A.1）：放在回放下面，隨播放更新。 */
function renderRing(res, settings) {
  state.ring?.destroy(); state.ring = null;
  let host = $('#lift-ring');
  if (!host) { host = h('div', { id: 'lift-ring', class: 'lift-ring-wrap' }); $('#player').after(host); }
  host.textContent = '';
  host.hidden = res.kind === 'olympic' || !res.reps.length;
  if (host.hidden) return;
  state.ring = createLiftRing(host, { res, target: settings.targetReps });
  const exm = getExercise(res.exercise);
  host.append(h('p', { class: 'fine lift-ring-note', text: res.setScore
    ? `環上是完成的下數${settings.targetReps ? `／目標 ${settings.targetReps} 下` : '（首頁可以填目標下數）'}；中間是剛完成那一下的評語與累計分數（門檻暫定）。`
    : `環上是完成的下數${settings.targetReps ? `／目標 ${settings.targetReps} 下` : '（首頁可以填目標下數）'}與那一下的平均速度。${exm.release === 'numbers' || !exm.capabilities.repScore ? `${exm.name}只給數字，不給評語與分數。` : '這次沒有姿勢資料，不給評語。'}` }));
  state.ring.setTime(state.player?.time ?? -Infinity);
}
function renderScience(raw, res, settings) {
  const card = sciCard('card-science', '運科數據', '估計值，點「公式」看算法', '#card-table');
  card.hidden = res.kind === 'olympic' || !res.reps.length;
  if (card.hidden) return null;
  const body = card.querySelector('.lift-sci-body');
  // 負荷–速度卡片裡改的重量、1RM 時的速度與它的不確定度，都會傳到這裡（保留次數用同一組數字）
  const sd0 = Number(loadPrefs().v1rmSd);
  state.sciIn = { loadKg: settings.loadKg, v1rm: getExercise(res.exercise).v1rm, v1rmSd: Number.isFinite(sd0) && sd0 >= 0 ? sd0 : undefined };
  const draw = () => renderLiftScience(body, { res, raw, settings: { ...settings, ...state.sciIn }, onBodyMass: (kg) => { setBodyMass(kg); settings.bodyMassKg = kg; state.sci = draw(); refreshCsv(); } });
  state.sciLoad = settings.loadKg;
  state.redrawScience = (patch = {}) => { state.sciIn = { ...state.sciIn, ...patch }; state.sciLoad = state.sciIn.loadKg; state.sci = draw(); refreshCsv(); };
  state.sci = draw();
  return state.sci;
}
/** 運科數字改了（補填重量或體重）：CSV 文字跟著更新。 */
function refreshCsv() {
  const res = state.res; if (!res) return;
  const csv = repsToCsv(res, { loadKg: state.sciLoad || '', science: state.sci?.ok ? scienceCsv(state.sci) : null });
  $('#csv-text').value = csv;
  state.csv = csv;
}
/** 個人歷史的時間線（A.1）：同一個動作存過的每一組，依日期排。只存數字（與最近 20 組的骨架），不存影片。 */
function renderTimeline(res) {
  const card = sciCard('card-lift-history', '這個動作的紀錄', '時間線', '#card-lvp');
  card.hidden = res.kind === 'olympic' || !getExercise(res.exercise).capabilities.lvp;
  if (card.hidden) return;
  const body = card.querySelector('.lift-sci-body');
  const draw = () => {
    body.textContent = '';
    const list = state.demo ? [] : history.list(res.exercise);
    if (state.demo) { body.append(h('p', { class: 'fine', text: '示範模式不讀也不存紀錄。' })); return; }
    if (!list.length) { body.append(h('p', { class: 'fine', text: '還沒有紀錄。在「負荷–速度曲線」填重量後按「存下這一組」，這裡就會依日期列出每一組的重量、最快速度、速度流失、推估 1RM 與功率。' })); return; }
    const rows = list.map(e => {
      const r = e.rich ? history.get(e.id) : null;
      const s = r?.sci || {};
      return h('tr', { 'data-id': e.id },
        h('td', { text: new Date(e.ts).toLocaleDateString('zh-TW') }), h('td', { text: `${e.loadKg}` }), h('td', { text: fx(e.bestMv) }), h('td', { text: Number.isFinite(e.lossPct) ? fx(e.lossPct, 0) : '–' }), h('td', { text: String(e.reps ?? '–') }),
        h('td', { text: Number.isFinite(s.e1rm) ? `${fx(s.e1rm, 0)}${Number.isFinite(s.e1rmHalf95) ? ` ± ${fx(s.e1rmHalf95, 0)}` : ''}` : '–' }),
        h('td', { text: Number.isFinite(s.pMean) ? `${fx(s.pMean, 0)}${Number.isFinite(s.pMeanErr) ? ` ± ${fx(s.pMeanErr, 0)}` : ''}` : '–' }));
    });
    body.append(h('div', { class: 'table-wrap' }, h('table', { class: 'lift-rep-table lift-hist-table' },
      h('thead', {}, h('tr', {}, ['日期', '重量 kg', '最快 m/s', '流失 %', '下數', '推估 1RM kg（估計）', '平均功率 W（估計）'].map(c => h('th', { scope: 'col', text: c })))), h('tbody', {}, rows))));
    body.append(h('p', { class: 'fine', text: '推估 1RM 與功率是存檔當時的估計值（± 是當時算出的範圍）；舊版存的紀錄只有重量、速度與流失。紀錄只存在這台裝置的瀏覽器裡，刪除請到「負荷–速度曲線」的列表。' }));
  };
  draw(); state.charts.redrawTimeline = draw;
}
/** 兩次訓練並排對照（A.1）：同一動作、同一重量、存了骨架的上一組。 */
function renderCompare(raw, res, settings) {
  state.compare?.destroy(); state.compare = null;
  const card = sciCard('card-lift-compare', '和之前同一重量的一組並排', '停在同一個動作階段', '#card-lift-history');
  const body = card.querySelector('.lift-sci-body');
  state.redrawCompare = (loadKg) => {
    state.compare?.destroy(); state.compare = null;
    card.hidden = res.kind === 'olympic' || !res.reps.length || state.demo;   // 示範資料不讀紀錄
    if (card.hidden) { body.textContent = ''; return; }
    state.compare = renderLiftCompare(body, { res, raw, loadKg, history });
  };
  state.redrawCompare(settings.loadKg);
}

let lastRep = -1;
function onTime(t) {
  state.ring?.setTime(t);
  state.charts.vel?.setCursor(t);
  state.oly?.setTime(t);
  state.charts.angles?.setCursor(t);
  state.viewer?.setTime(t);
  const res = state.res; if (!res) return;
  const cur = res.reps.find(r => t >= (r.ecc ? r.ecc.tStart : r.tStart) - 0.05 && t <= r.tEnd + 0.05);
  const idx = cur ? cur.index : -1;
  if (idx !== lastRep) {
    lastRep = idx;
    $$('#rep-chips .chip').forEach(c => c.classList.toggle('on', Number(c.dataset.rep) === idx));
    $$('#rep-table tbody tr').forEach(r => r.classList.toggle('on', Number(r.dataset.rep) === idx));
  }
}

function renderDiag(res) {
  const box = $('#diag'); box.textContent = '';
  const d = res.diag;
  const lvl = { high: '主要', mid: '留意', info: '觀察' };
  const card = (i) => h('div', { class: 'issue ' + i.severity },
    h('h3', {}, i.title, h('span', { class: 'lvl', text: lvl[i.severity] }), i.reps?.length ? h('span', { class: 'reps', text: '第 ' + i.reps.join('、') + ' 下' }) : null),
    h('dl', {},
      h('dt', { text: '數據' }), h('dd', { text: i.data }),
      h('dt', { text: '為什麼重要' }), h('dd', { text: i.why }),
      h('dt', { text: '怎麼改' }), h('dd', { text: i.fix }),
      i.drills?.length ? h('dt', { text: '練習' }) : null,
      i.drills?.length ? h('dd', {}, h('ul', {}, i.drills.map(x => h('li', { text: x })))) : null));
  const exm = getExercise(res.exercise);
  if (exm.kind === 'olympic') {
    $('#card-diag').querySelector('h2').textContent = '判讀';
    $('#diag-sub').textContent = exm.release === 'full' ? '觀察（門檻暫定）' : '只給數字';
    if (!res.lifts?.length) { box.append(h('p', { class: 'fine', text: '沒有偵測到完整的試舉，無法判讀。' })); return; }
    if (exm.release !== 'full') { box.append(h('p', { class: 'fine', text: '抓舉、挺舉的判讀還沒有用足夠的真實影片驗證，這一版只給分期時間、速度與路徑的數字，不給好壞判讀。' })); return; }
    if (d.notes.length) { box.append(h('div', { class: 'group-label', text: '觀察（門檻暫定，不是診斷）' })); d.notes.forEach(i => box.append(card(i))); }
    else box.append(h('p', { text: '這次試舉沒有超過觀察門檻的項目。' }));
    return;
  }
  $('#card-diag').querySelector('h2').textContent = '診斷';
  $('#diag-sub').textContent = exm.capabilities.poseDiag ? `${d.main.length} 個主要問題` : '只有速度相關';
  if (!res.reps.length) { box.append(h('p', { class: 'fine', text: '沒有偵測到完整的一下，無法診斷。' })); return; }
  if (d.main.length) { box.append(h('div', { class: 'group-label', text: '主要問題' })); d.main.forEach(i => box.append(card(i))); }
  else box.append(h('p', { text: exm.capabilities.poseDiag ? '這一組沒有發現需要優先處理的問題。' : '這一組的速度數據沒有發現需要留意的地方。' }));
  if (d.notes.length) { box.append(h('div', { class: 'group-label', text: '其他觀察' })); d.notes.forEach(i => box.append(card(i))); }
  if (d.good.length) { box.append(h('div', { class: 'group-label', text: '做得好的地方' })); box.append(h('ul', { class: 'good-list' }, d.good.map(g => h('li', {}, h('span', {}, h('b', { text: g.title + '：' }), g.text))))); }
  if (res.reps.length < 2 && exm.capabilities.poseDiag) box.append(h('p', { class: 'fine', text: '這段影片只有 1 下。同一個問題至少出現 2 下才會列為主要問題，建議拍完整的一組。' }));
}

function renderVelocity(res, settings = {}) {
  const sum = res.summary;
  // 速度流失條（A.1）：比最快的一下慢超過使用者設定的門檻（預設 20 %，和以前的「最快的 80 %」相同）那一格換顏色
  const thr = Number(settings.vlThresholdPct) > 0 ? Number(settings.vlThresholdPct) : 20;
  const over = (i) => sum.pctOfBest[i] < 100 - thr;
  const card = $('#card-velocity');
  card.hidden = !res.reps.length || res.kind === 'olympic';
  if (!res.reps.length) return;
  const draw = () => {
    barChart($('#chart-reps'), {
      height: 190, yLabel: '平均速度（m/s）', unit: 'm/s', color: css('--s2'),
      items: res.reps.map((r, i) => ({ label: String(r.index), tipTitle: `第 ${r.index} 下`, value: r.mv, tone: over(i) ? 'warn' : undefined, note: `最快的 ${fx(sum.pctOfBest[i], 0)}% · 峰值 ${fx(r.pv)} m/s${over(i) ? ' · 已達設定的流失門檻' : ''}` })),
      refLines: res.reps.length >= 2 ? [{ value: sum.best * (1 - thr / 100), label: `流失門檻 ${fx(thr, 0)}%` }] : [],
      onPick: (i) => state.player?.seek(res.reps[i].ecc ? res.reps[i].ecc.tStart : res.reps[i].tStart, true),
    });
    state.charts.vel = lineChart($('#chart-vel'), {
      height: 200, yLabel: '速度（m/s）', xLabel: '時間（秒）', unit: 'm/s', zeroLine: true, yMin: 0,
      series: [{ name: '垂直速度', color: css('--s2'), x: res.kin.t, y: res.kin.vy }],
      bands: res.reps.map(r => ({ x0: r.tStart, x1: r.tEnd, label: String(r.index) })),
      onPick: (x) => state.player?.seek(x),
    });
  };
  draw(); state.charts.redrawVel = draw;
  const slow = res.reps.filter((r, i) => over(i)).length;
  $('#reps-note').textContent = res.reps.length >= 2
    ? (slow ? `黃色的 ${slow} 下已達設定的流失門檻（比最快的一下慢 ${fx(thr, 0)}% 以上）。` : `每一下都在設定的流失門檻以內（比最快的一下慢不到 ${fx(thr, 0)}%）。`) + ' 門檻可以在首頁的設定改。點長條可以跳到那一下。'
    : '';
}

function renderPath(res) {
  const card = $('#card-path');
  card.hidden = !res.hasBar || !res.reps.length;
  if (card.hidden) return;
  const k = res.kin;
  const facing = res.view?.facing ?? 1;
  const reps = res.reps.map((r) => {
    const a = r.iEccStart ?? r.iStart;
    const x0 = k.x[a];
    const pt = i => [(k.x[i] - x0) * 100 * facing, (k.y[i] - k.y[r.iStart]) * 100];
    const down = [], up = [];
    for (let i = a; i <= r.iStart; i++) down.push(pt(i));
    for (let i = r.iStart; i <= r.iEnd; i++) up.push(pt(i));
    return { index: r.index, down, up, range: r.xRange * 100 };
  });
  const draw = () => pathChart($('#chart-path'), { height: 300, reps, colors: { down: css('--s3'), up: css('--s1') }, onPick: (idx) => { const r = res.reps[idx - 1]; state.player?.seek(r.ecc ? r.ecc.tStart : r.tStart, true); } });
  draw(); state.charts.redrawPath = draw;
  const avg = res.reps.reduce((s, r) => s + r.xRange, 0) / res.reps.length * 100;
  $('#path-note').textContent = `每一下的前後擺幅平均 ${fx(avg, 1)} cm。${res.view ? '「前」是身體面對的方向。' : ''}垂直線是每一下開始下降時的位置。`;
}

function renderAngles(res) {
  const card = $('#card-angles');
  card.hidden = !res.series;
  if (card.hidden) return;
  const s = res.series;
  const draw = () => {
    state.charts.angles = lineChart($('#chart-angles'), {
      height: 210, yLabel: '角度（°）', xLabel: '時間（秒）', unit: '°', fmt: v => v.toFixed(0),
      series: [
        { name: '膝', color: css('--s1'), x: s.t, y: s.knee },
        { name: '髖', color: css('--s2'), x: s.t, y: s.hip },
        { name: '軀幹前傾', color: css('--s3'), x: s.t, y: s.trunk },
      ],
      bands: res.kind === 'olympic' ? (res.lifts || []).flatMap(L => L.phases.map(p => ({ x0: p.t0, x1: p.t1, label: p.name.slice(0, 2) }))) : res.reps.map(r => ({ x0: r.tStart, x1: r.tEnd, label: String(r.index) })),
      onPick: (x) => state.player?.seek(x),
    });
  };
  draw(); state.charts.redrawAngles = draw;
}

function renderTable(res) {
  const t = $('#rep-table'); t.textContent = '';
  $('#card-table').hidden = !res.reps.length;
  if (!res.reps.length) return;
  const pose = res.poseReps && getExercise(res.exercise).capabilities.poseTable === 'depth';
  const cols = [['下', r => '#' + r.index], ['平均速度', r => fx(r.mv), 'm/s'], ['峰值速度', r => fx(r.pv), 'm/s'], ['行程', r => fx(r.rom * 100, 0), 'cm'], ['起身', r => fx(r.duration), 's'], ['下降', r => fx(r.ecc?.duration), 's']];
  if (res.hasBar) cols.push(['槓鈴擺幅', r => fx(r.xRange * 100, 1), 'cm']);
  if (pose) cols.push(['大腿角', (r, p) => fx(p?.thighAtBottom, 0), '°'], ['膝最小', (r, p) => fx(p?.kneeMin, 0), '°'], ['軀幹前傾', (r, p) => fx(p?.trunkAtBottom, 0), '°']);
  if (pose && res.hasBar) cols.push(['槓超出足中', (r, p) => fx(p?.barVsFootMaxFwd * 100, 1), 'cm']);
  const sc = res.repScores && res.setScore ? res.repScores : null;
  const head = cols.map(c => h('th', { scope: 'col' }, c[0], c[2] ? h('span', { class: 'unit', text: ' ' + c[2] }) : null));
  if (sc) head.splice(1, 0, h('th', { scope: 'col', text: '評語' }));
  t.append(h('thead', {}, h('tr', {}, head)));
  t.append(h('tbody', {}, res.reps.map((r, i) => {
    const cells = cols.map(c => h('td', { text: c[1](r, res.poseReps?.[i]) }));
    if (sc) { const x = sc[i]; cells.splice(1, 0, h('td', { class: 'grade' }, x?.grade ? [h('span', { class: 'flag ' + ({ perfect: 'good', good: 'warn', fix: 'bad' })[x.grade], text: `${x.word} ${x.score}` }), x.cue ? h('small', { text: x.cue }) : null] : '–')); }
    return h('tr', { 'data-rep': r.index, onclick: () => state.player?.seek(r.ecc ? r.ecc.tStart : r.tStart, true) }, cells);
  })));
}

function renderLvp(res, settings) {
  const body = $('#lvp-body'); body.textContent = '';
  const card = $('#card-lvp');
  card.hidden = !res.reps.length || !getExercise(res.exercise).capabilities.lvp;
  if (card.hidden) return;
  if (res.scaleSource !== 'plate') { body.append(h('p', { class: 'fine', text: '負荷–速度曲線需要追蹤槓片得到的速度。這次的速度是由身高估計的，不列入紀錄。' })); return; }
  const ex = res.exercise;
  let load = settings.loadKg || 0;
  let v1rm = getExercise(ex).v1rm ?? V1RM_DEFAULT[ex] ?? 0.3;
  const sdPref = Number(loadPrefs().v1rmSd);
  let v1rmSd = Number.isFinite(sdPref) && sdPref >= 0 ? sdPref : V1RM_SD_DEFAULT;
  const draw = () => {
    body.textContent = '';
    const hist = (state.demo ? DEMO_HISTORY : loadHistory()).filter(e => e.exercise === ex);
    const pts = hist.map(e => ({ x: e.loadKg, y: e.bestMv, label: e.demo ? '示範紀錄' : new Date(e.ts).toLocaleDateString('zh-TW'), id: e.id }));
    const cur = load > 0 ? { x: load, y: res.summary.best, current: true, label: '這一組最快的一下' } : null;
    const all = cur ? [...pts, cur] : pts;
    const fit = fitLoadVelocity(all.map(p => ({ load: p.x, v: p.y })), v1rm);
    const loadIn = h('input', { type: 'number', inputmode: 'decimal', min: '0', max: '500', step: '0.5', value: load || '', placeholder: 'kg' });
    const vIn = h('input', { type: 'number', inputmode: 'decimal', min: '0.05', max: '1', step: '0.01', value: v1rm });
    loadIn.addEventListener('change', () => { load = parseFloat(loadIn.value) || 0; draw(); state.redrawScience?.({ loadKg: load }); state.redrawCompare?.(load); });
    vIn.addEventListener('change', () => { const v = parseFloat(vIn.value); if (v > 0) { v1rm = v; draw(); state.redrawScience?.({ v1rm: v }); } });
    const sdIn = h('input', { type: 'number', inputmode: 'decimal', min: '0', max: '0.3', step: '0.01', value: v1rmSd, id: 'lvp-v1rm-sd' });
    sdIn.addEventListener('change', () => { const v = parseFloat(sdIn.value); if (v >= 0 && v <= 0.3) { v1rmSd = v; savePrefs({ ...loadPrefs(), v1rmSd: v }); draw(); state.redrawScience?.({ v1rmSd: v }); } });
    const saveBtn = h('button', { type: 'button', class: 'btn small', text: '存下這一組', disabled: !(load > 0) || state.demo });
    saveBtn.addEventListener('click', () => {
      // 舊格式照寫（曲線用）；完整摘要與最快那一下的骨架另存（時間線與兩次對照用）
      const band = fit && !fit.invalid ? e1rmBand(fit, v1rmSd) : null;
      const bestPm = state.sci?.ok ? state.sci.set.best?.pMean : null;
      const bestRep = res.reps[(res.summary.bestRep ?? 1) - 1];
      history.save({
        exercise: ex, loadKg: load, bestMv: +res.summary.best.toFixed(3), reps: res.summary.count, lossPct: +res.summary.lossFromBestPct.toFixed(1),
        repVals: repValues(res), view: res.view ? { yawDeg: res.view.yawDeg, side: res.view.side } : null,
        sci: { e1rm: fit && !fit.invalid ? +fit.e1rm.toFixed(1) : null, e1rmHalf95: band && !band.twoPoint && !band.narrow && band.half95 / Math.abs(band.e1rm) <= 0.3 ? +band.half95.toFixed(1) : null, pMean: bestPm?.show && state.sciLoad === load ? Math.round(bestPm.value) : null, pMeanErr: bestPm?.show && state.sciLoad === load ? Math.round(bestPm.err) : null },
        clip: res.hasPose ? makeRepClip(state.raw, res, bestRep) : null,
      });
      load = 0; draw(); state.charts.redrawTimeline?.(); state.redrawCompare?.(settings.loadKg);
    });
    body.append(h('div', { class: 'lvp-form' },
      h('label', { class: 'field' }, h('span', { text: '這組重量（kg）' }), loadIn),
      h('label', { class: 'field' }, h('span', { text: '1RM 時的速度（m/s）' }), vIn),
      saveBtn),
      h('details', { class: 'lift-lvp-adv' }, h('summary', { text: '進階：1RM 速度的不確定度' }),
        h('label', { class: 'field' }, h('span', { text: '1RM 時的速度的不確定度（m/s，暫定 0.05）' }), sdIn, h('small', { text: '推估 1RM 的信心帶會把它算進去。個人的 1RM 速度和預設值差多少，這裡就填多少。只存在這台裝置。' }))));
    if (fit && !fit.invalid) {
      const q = { good: ['good', '資料足夠'], ok: ['warn', '資料偏少'], low: ['warn', '資料太少，僅供參考'] }[fit.quality];
      body.append(h('div', { class: 'lvp-result' },
        h('div', {}, h('div', { class: 'k fine', text: '推估 1RM' }), h('div', { class: 'big' }, fx(fit.e1rm, 0), h('small', { text: 'kg' }))),
        h('div', { class: 'fine' }, h('span', { class: 'flag ' + q[0], text: `${q[1]}：${fit.n} 個重量，R² = ${fx(fit.r2, 2)}` }))));
      body.append(h('div', { class: 'lift-lvp-band' }, h('span', { class: 'fine', text: '95 % 信心帶：' }), e1rmBandEl(e1rmBand(fit, v1rmSd), { exercise: ex })), h('p', { class: 'fine lift-lvq', text: lvQualityText(fit) }));
      const chart = h('div', {});
      body.append(chart);
      scatterFit(chart, { height: 230, points: all, fit: { a: fit.intercept, b: fit.slope }, xLabel: '重量（kg）', yLabel: '平均速度（m/s）', hline: { y: v1rm, label: `1RM 速度 ${v1rm}` }, vline: { x: fit.e1rm, label: `≈ ${fx(fit.e1rm, 0)} kg` }, xMax: fit.e1rm });
      body.append(h('p', { class: 'fine', text: `做法：每個重量取最快一下的平均速度，畫一條直線，延伸到「1RM 時的速度」所對應的重量。${fit.n < 3 ? '目前只有 2 個重量，直線一定通過兩點，R² 沒有意義；建議至少記錄 3–4 個重量（例如 40%、60%、80% 左右）。' : ''}1RM 時的速度因人而異，預設值只是一般參考。` }));
    } else if (fit?.invalid) {
      body.append(h('p', { class: 'notice', text: fit.reason }));
    } else {
      body.append(h('p', { class: 'fine', text: `需要至少 2 個不同重量的紀錄才能畫曲線，目前有 ${new Set(all.map(p => p.x)).size} 個。填入這組的重量後按「存下這一組」，下次換一個重量再拍一組。每一下都要盡全力推起，速度才有意義。` }));
    }
    if (hist.length) {
      body.append(h('ul', { class: 'history' }, hist.slice().sort((a, b) => a.loadKg - b.loadKg).map(e => h('li', {},
        h('span', { text: `${e.loadKg} kg · ${fx(e.bestMv)} m/s · ${e.reps} 下${e.demo ? '（示範）' : ' · ' + new Date(e.ts).toLocaleDateString('zh-TW')}` }),
        e.demo ? null : h('button', { type: 'button', class: 'del', 'aria-label': `刪除 ${e.loadKg} kg 的紀錄`, text: '刪除', onclick: () => { history.remove(e.id); draw(); state.charts.redrawTimeline?.(); state.redrawCompare?.(settings.loadKg); } })))));
    }
    if (state.demo) body.append(h('p', { class: 'fine', text: '示範模式不會儲存紀錄；圖上的「先前紀錄」也是模擬的。' }));
    else if (!isPersistent()) body.append(h('p', { class: 'fine', text: '這個瀏覽器環境不允許儲存資料，紀錄在重新整理後會消失。' }));
    else body.append(h('p', { class: 'fine', text: '紀錄只存在這台裝置的瀏覽器裡。' }));
  };
  draw(); state.charts.redrawLvp = draw;
}

/** lift-extra：各動作多出來的卡片（奧舉分期、硬舉指標、臥推停頓）。 */
function extraHost() {
  let box = $('#lift-extra');
  if (!box) { box = h('div', { id: 'lift-extra', class: 'lift-extra' }); $('#card-player').after(box); }
  return box;
}
function renderExtra(res, settings) {
  const box = extraHost(); box.textContent = '';
  state.oly = null;
  const exm = getExercise(res.exercise);
  // 點分期、點表格：跳到那個時刻並停住（使用者自己按播放）
  const seek = (t) => state.player?.seek(Math.max(0, t), false);
  if (exm.kind === 'olympic') {
    import('./lift-olympic.js').then(({ renderOlympic }) => {
      if (state.res !== res) return;
      state.oly = renderOlympic(box, { res, seek, release: exm.release, loadKg: settings.loadKg, demo: state.demo, history: loadHistory, onSaveHistory: (e) => addHistory(e) });
      state.charts.redrawOly = () => state.oly?.redraw();
    }).catch((e) => { console.error(e); box.append(h('p', { class: 'notice', text: '分期卡片載入失敗，請重新整理頁面再試一次。' })); });
  } else if (res.reps.length && exm.capabilities.extraCard) {
    import('./lift-cards.js').then(({ renderDeadliftCard, renderBenchCard }) => {
      if (state.res !== res) return;
      if (exm.capabilities.extraCard === 'deadlift') renderDeadliftCard(box, { res, seek }); else renderBenchCard(box, { res, seek });
    }).catch((e) => { console.error(e); });
  }
}

function renderInfo(raw, res, settings) {
  const kv = $('#info-kv'); kv.textContent = '';
  const add = (k, v) => kv.append(h('dt', { text: k }), h('dd', { text: v }));
  add('資料來源', raw.source === 'demo' ? '模擬資料' : '上傳的影片');
  add('分析幀率', `${fx(res.quality.fps, 1)} fps${raw.slow > 1 ? `（慢動作 ${raw.slow} 倍已換算）` : ''}`);
  add('影格數', String(res.quality.frames));
  add('找到人體的影格', `${fx(res.quality.posePct * 100, 0)}%`);
  if (res.quality.track) { const m = res.quality.track.modes; add('槓片追蹤', `${fx(res.quality.track.trackedPct * 100, 0)}%（邊緣確認 ${m.rim || 0}、樣板確認 ${m.anchor || 0}、僅外觀 ${m.flow || 0}、追丟 ${m.lost || 0}）`); }
  add('比例尺', res.scaleSource === 'plate' ? `槓片直徑 ${fx(settings.plateM * 100, 1)} cm＝${fx(raw.bar.r * 2, 1)} 像素（1 像素 ≈ ${fx(res.mPerPx * 1000, 2)} mm）` : `由身高估計（1 像素 ≈ ${fx(res.mPerPx * 1000, 2)} mm）`);
  if (res.view) add('拍攝角度', `${res.view.side === 'L' ? '左' : '右'}側靠近鏡頭，估計偏離正側面 ${fx(res.view.yawDeg, 0)}°`);
  if (raw.timing) add('運算', raw.timing.model === 'none' ? `${fx(raw.timing.msPerFrame, 0)} ms／格，未載入姿勢模型` : `${fx(raw.timing.msPerFrame, 0)} ms／格，${raw.timing.delegate}，模型 ${raw.timing.model === 'custom' ? '自行載入' : raw.timing.model}`);
}

let rz = 0;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (!state.res || views.result.hidden) return; for (const k of ['redrawVel', 'redrawPath', 'redrawAngles', 'redrawLvp', 'redrawOly', 'redrawTimeline']) state.charts[k]?.(); onTime(state.player?.time ?? 0); }, 200); });

applyExercise();

return {
  state,
  get live() { return liveView; },
  get jumpRec() { return jumpRec; },
  renderHome() { /* 重量訓練的首頁區塊寫在 index.html（sport:lift 區塊） */ },
  startFromFile: (file) => analyzeLiftFile(file),
  startDemo,
  onLeave() { state.abort?.abort(); leave(); },
  resetEngine() { state.analyzeMod?.resetEngine(); liveView?.resetEngine(); },
};
}
