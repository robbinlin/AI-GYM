// 網球流程：選影片 → 確認球員 → 逐格偵測 → 結果頁（3D 對照、定格標註、問題卡、逐拍表）。
import { analyzeTennis, tennisCsv, PHASES, phaseAt, TYPE_NAME, metricsFor, spaceCell, spaceConfText } from '../sports/tennis/session.js';
import { demoTennisRaw } from '../sports/tennis/demo.js';
import { METRIC, shMid, forward, trunkLean, kneeAngles, fmtValue, fmtNum, unitLabel, thresholds, applies } from '../sports/tennis/metrics.js';
import { SPACE_REASON, SPACE_CAP, CONF_NAME, CLS_NAME, SPACE_GOAL, spaceCm } from '../sports/tennis/spacing.js';
import { shoulderHeading } from '../sports/tennis/strokes.js';
import { sides } from '../sports/tennis/series.js';
import { sub, dot, wrapDeg } from '../sports/tennis/vec.js';
import { createTennisViewer, PART_WINDOW } from './tennis-viewer3d.js';
import { getTennisProgress } from './tennis-history.js';
import { getTennisCompare, headHash } from './tennis-compare.js';
import { renderTennisScience } from './tennis-science.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]); }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const svgEl = (tag, attrs = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
const fmt = fmtValue;
const FREEZE_MS = 2600;
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
const VIEW_FOR = { turn: 'top', knee: 'side', lean: 'side', finish: 'front', offImpact: 'front', offPrep: 'front' };
const FIX_TEXT = {
  turn: '引拍時把上半身多轉到約 65°（髖跟著轉 40%、膝 20%）', lean: '上身前傾超過 8° 的部分扶正到 8°', knee: '引拍到擊球之間髖部最多下降 10 cm，腳踝不動，大腿與小腿長度不變',
  offPrep: '引拍時把非持拍手抬到胸口高度、指向來球', offImpact: '擊球前後把非持拍手收回胸前', finish: '擊球後把持拍手帶到另一側肩膀上方',
};
// 即時數值：這一格的姿勢對應到各個指標
const LIVE_NAME = { turn: '肩膀離擊球還差', knee: '膝蓋角度', lean: '上身前傾', finish: '持拍手比肩膀高', offImpact: '非持拍手在身前', offPrep: '非持拍手低於肩' };
const LIVE = {
  turn: (p, pc) => Math.abs(wrapDeg(shoulderHeading(p) - shoulderHeading(pc))),
  knee: (p) => Math.min(...kneeAngles(p)),
  lean: (p) => trunkLean(p),
  finish: (p, pc, sd) => (p[sd.hit.wr][1] - shMid(p)[1]) * 100,
  offImpact: (p, pc, sd) => dot(sub(p[sd.off.wr], shMid(p)), forward(p)) * 100,
  offPrep: (p, pc, sd) => (p[sd.off.sh][1] - p[sd.off.wr][1]) * 100,
};

export function createTennis(ctx) {
  const st = { prep: null, abort: null, raw: null, res: null, opts: { hand: '', types: {}, shift: {}, skip: [], add: [] }, cur: 0, frame: 0, tv: 0, playing: false, rate: 0.5, mode: 'overlay', view: 'cam', freeze: true, frozen: null, fired: false, viewer: null, video: null, raf: 0, last: 0, mod: null, crop: null, demo: false, fileName: '', pick: null };
  const form = $('#tennis-settings');
  const readSettings = () => { const f = new FormData(form); return { hand: f.get('hand') || '', slow: parseFloat(f.get('slow')) || 1, model: f.get('model') || 'full' }; };
  // 身高（選填，100–230 公分；其餘當沒填）：只給「手的峰值速度」換算比例尺用（tennis-science.js），不存、不傳給分析
  const readHeightM = () => { const v = Number(new FormData(form).get('heightCm')); return v >= 100 && v <= 230 ? v / 100 : null; };
  const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const loadMod = async () => (st.mod ??= await import('./tennis-analyze.js'));
  const progress = getTennisProgress({ show: ctx.show, getDownloads: ctx.getDownloads });
  progress.setHooks({ hasResult: () => !!st.res, showResult });
  const compare = getTennisCompare({ show: ctx.show, progress, main: { startCompareFile: (f) => startFromFile(f, { compare: true }), releaseViewer, showResult, hasResult: () => !!st.res } });
  const editsOf = () => JSON.parse(JSON.stringify(st.opts));

  // ---------- 選影片、確認球員 ----------
  /** o.compare：「再拍一段來比較」選的影片（慣用手沿用基準的，不再自動判斷）。 */
  async function startFromFile(file, o = {}) {
    if (!o.compare) compare.disarm();
    cleanup();
    st.demo = false; st.fileName = file.name || ''; st.source = null; st.file = file; st.compareNext = !!o.compare; st.head = null; st.heightM = readHeightM();
    headHash(file).then((hh) => { if (st.file === file) st.head = hh; });
    const settings = readSettings();
    st.opts = { hand: (o.compare && compare.armedHand()) || settings.hand, types: {}, shift: {}, skip: [], add: [] };
    ctx.show('work');
    $('#work-title').textContent = '準備中';
    $('#align-panel').hidden = true; $('#tn-confirm').hidden = true;
    ctx.setProgress(null);
    ctx.setStatus('載入影片與姿勢模型…（第一次需要下載模型，約 10–30 MB）');
    ctx.workCanvas.width = 16; ctx.workCanvas.height = 9;
    try {
      const A = await loadMod();
      st.prep = await A.prepareTennis(file, settings, ctx.setStatus);
      enterConfirm(settings);
    } catch (e) {
      console.error(e);
      cleanup(); ctx.show('home'); ctx.homeError(e?.message || '影片處理失敗。');
    }
  }
  function drawConfirm() {
    const { first, vw } = st.prep, cv = ctx.workCanvas, g = cv.getContext('2d');
    cv.width = first.canvas.width; cv.height = first.canvas.height;
    cv.parentElement.style.aspectRatio = `${cv.width} / ${cv.height}`;
    g.drawImage(first.canvas, 0, 0);
    const k = cv.width / vw, box = st.pick || first.box;
    if (!box) return;
    const side = Math.max(box.w, box.h) * 1.25, lw = Math.max(2, cv.width / 300);
    g.lineWidth = lw; g.strokeStyle = '#5FE3F0'; g.setLineDash(st.pick && !st.pick.found ? [8, 6] : []);
    g.strokeRect((box.cx - side / 2) * k, (box.cy - side / 2) * k, side * k, side * k);
    g.setLineDash([]);
    const lm = st.pick ? st.pick.lm : first.lm;
    if (lm) { g.strokeStyle = '#FF7A59'; g.lineWidth = lw; g.beginPath(); for (const [a, b] of BONES) { g.moveTo(lm[a][0] * k, lm[a][1] * k); g.lineTo(lm[b][0] * k, lm[b][1] * k); } g.stroke(); }
  }
  function enterConfirm(settings) {
    const { first, duration } = st.prep;
    st.pick = null;
    $('#work-title').textContent = '確認要分析的球員';
    ctx.setStatus(`影片長 ${duration.toFixed(1)} 秒。`);
    $('#tn-confirm').hidden = false;
    $('#tn-confirm-help').textContent = first.box
      ? '青色框是偵測到的球員。確認是你要分析的人，就按「開始分析」；不是的話，在畫面上點一下要分析的球員。'
      : '開頭的畫面沒有自動找到人。請在畫面上點一下要分析的球員；也可以直接開始，讓程式邊播邊找。';
    drawConfirm();
    ctx.workCanvas.onclick = async (ev) => {
      if (!st.prep || $('#tn-confirm').hidden) return;
      const r = ctx.workCanvas.getBoundingClientRect(), { vw, vh } = st.prep;
      const x = (ev.clientX - r.left) / r.width * vw, y = (ev.clientY - r.top) / r.height * vh;
      const guess = { cx: x, cy: y, w: vh * 0.12, h: vh * 0.3 };
      let hit = null;
      try { hit = await st.mod.detectAround(st.prep, guess, settings); } catch { hit = null; }
      if (!st.prep) return;
      st.pick = hit ? { ...hit.box, lm: hit.lm, found: true } : { ...guess, lm: null, found: false };
      $('#tn-confirm-help').textContent = hit ? '已改成你點選的球員。確認後按「開始分析」。' : '這個位置沒有偵測到人，仍會從這裡開始找。可以再點一次，或直接開始。';
      drawConfirm();
    };
    $('#tn-btn-start').onclick = () => run(settings);
  }
  async function run(settings) {
    const prep = st.prep; if (!prep) return;
    $('#tn-confirm').hidden = true; ctx.workCanvas.onclick = null;
    $('#work-title').textContent = '分析中';
    ctx.setStatus('逐格偵測姿勢…'); ctx.setProgress(0);
    st.abort = new AbortController();
    const cv = ctx.workCanvas, g = cv.getContext('2d');
    const t0 = performance.now();
    try {
      const A = await loadMod();
      const start = st.pick ? { cx: st.pick.cx, cy: st.pick.cy, w: st.pick.w, h: st.pick.h } : prep.first.box;
      const raw = await A.runTennis(prep, start, settings, {
        signal: st.abort.signal, onStatus: ctx.setStatus,
        onProgress: (p) => { ctx.setProgress(p); if (p > 0.03) { const el = (performance.now() - t0) / 1000; ctx.setStatus(`逐格偵測姿勢… ${Math.round(p * 100)}%（大約還要 ${ctx.fmtEta(el / p * (1 - p))}）`); } },
        onFrame: (f) => {
          if (f.index % 2) return;
          if (cv.width !== f.canvas.width || cv.height !== f.canvas.height) { cv.width = f.canvas.width; cv.height = f.canvas.height; cv.parentElement.style.aspectRatio = `${cv.width} / ${cv.height}`; }
          g.drawImage(f.canvas, 0, 0);
          if (f.lm && f.region) { const k = cv.width / f.region.w; g.strokeStyle = '#FF7A59'; g.lineWidth = 3; g.beginPath(); for (const [a, b] of BONES) { g.moveTo((f.lm[a][0] - f.region.x) * k, (f.lm[a][1] - f.region.y) * k); g.lineTo((f.lm[b][0] - f.region.x) * k, (f.lm[b][1] - f.region.y) * k); } g.stroke(); }
        },
      });
      st.raw = raw;
      finish();
    } catch (e) {
      if (e?.name === 'AbortError') return;
      console.error(e);
      cleanup(); ctx.show('home'); ctx.homeError(e?.message || '分析失敗。');
    }
  }
  function finish() {
    const res = analyzeTennis(st.raw, st.opts);
    if (!res.ok) {
      const q = res.quality;
      const msg = res.reason === 'no_person'
        ? `畫面裡沒有穩定偵測到人（${q.total} 格裡只有 ${q.detected} 格偵測到）。請確認全身入鏡、光線足夠，球員不要太小。`
        : `偵測到人了，但沒有找到揮拍動作（手腕速度沒有超過門檻）。${st.raw.slow === 1 ? '如果是慢動作影片，請在設定裡選對倍率。' : ''}也請確認影片裡有完整的揮拍，而且揮拍的那隻手沒有被擋住。`;
      cleanup(); ctx.show('home'); ctx.homeError(msg);
      return;
    }
    st.res = res; st.cur = 0;
    st.video = st.demo ? null : st.prep?.video || null;
    if (st.video) { st.video.muted = true; st.video.playsInline = true; st.video.loop = false; }
    ctx.show('tennis');
    renderAll();
    selectStroke(0, !reduceMotion());
    startLoop();
    // 我的進度：示範資料不存；其餘依設定提示第一次儲存或自動儲存
    const p = st.prep, raw = st.raw;
    const source = st.demo ? null : (st.source || { name: st.fileName, head: st.head || null, size: p?.file?.size ?? null, lastModified: p?.file?.lastModified ?? null, duration: p?.duration ?? null, width: raw.width ?? p?.vw ?? null, height: raw.height ?? p?.vh ?? null, fps: raw.fps ?? null, slow: raw.slow ?? 1 });
    progress.onResult(res, { demo: st.demo, fileName: st.fileName, source, edits: editsOf(), file: st.demo ? null : st.file || null });
    const cmp = st.compareNext; st.compareNext = false;
    compare.onResult(res, { demo: st.demo, compare: cmp });
  }
  /** 測試掛鉤：把一段逐格資料當成真的影片分析結果（端對端測試用；不經過影片）。 */
  function startFromRaw(raw, info = {}) {
    if (!info.compare) compare.disarm();
    cleanup();
    st.demo = false; st.fileName = info.fileName || 'test.mp4'; st.source = info.source || null; st.file = info.file || null; st.compareNext = !!info.compare; st.heightM = info.heightM ?? readHeightM();
    st.opts = { hand: info.hand || (info.compare ? compare.armedHand() : '') || '', types: {}, shift: {}, skip: [], add: [] };
    st.raw = raw;
    finish();
  }
  function startDemo() {
    compare.disarm();
    cleanup();
    st.demo = true; st.fileName = '模擬資料'; st.source = null; st.file = null; st.compareNext = false; st.heightM = readHeightM();
    st.opts = { hand: '', types: {}, shift: {}, skip: [], add: [] };
    st.raw = demoTennisRaw();
    finish();
  }

  // ---------- 結果頁 ----------
  const stroke = () => st.res.strokes[st.cur];
  function buildCrop() {
    // 影片小窗：以髖中點為中心裁切（31 格平滑），邊長＝身體高度 × 2.3
    const S = st.res.S, n = S.n, cx = new Float32Array(n), cy = new Float32Array(n), sz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = S.img[i]; let y0 = Infinity, y1 = -Infinity;
      for (const j of [0, 11, 12, 23, 24, 25, 26, 27, 28]) { y0 = Math.min(y0, p[j][1]); y1 = Math.max(y1, p[j][1]); }
      cx[i] = (p[23][0] + p[24][0]) / 2; cy[i] = (p[23][1] + p[24][1]) / 2; sz[i] = (y1 - y0) * 1.12 * 2.3;
    }
    const sm = (a) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - 15); k <= Math.min(n - 1, i + 15); k++) { s += a[k]; c++; } o[i] = s / c; } return o; };
    st.crop = { cx: sm(cx), cy: sm(cy), sz: sm(sz) };
  }
  function notices() {
    const res = st.res, q = res.quality, box = $('#tn-notices'); box.textContent = '';
    const add = (cls, title, text) => box.append(h('div', { class: 'notice ' + cls }, h('b', { text: title }), text));
    if (st.demo) add('info', '這是模擬資料，不是真人影片', '用一個簡化的人體模型產生 5 拍正拍，其中幾拍刻意加入「沒轉身、腿太直、收拍太低」等問題，用來示範結果畫面。');
    if (res.strokes.length < 2) add('', '只找到 1 拍', '同一個問題至少出現 2 拍才會列為主要問題。建議拍連續 3 球以上。');
    if (res.view === 'frontback') add('', '這段影片是從正面或背後拍的', '轉肩、肩髖扭轉這類「水平轉動」的數字誤差比較大，請當成參考。從側面或斜後方拍會比較準。');
    if (q.total && q.detected / q.total < 0.85) add('', '有些畫面沒有偵測到人', `${q.total} 格裡有 ${q.total - q.detected} 格沒抓到，已用前後格內插補上。這些時段的數字比較不可靠。`);
    if (res.strokes.some(s => s.partial)) add('info', '有幾拍太靠近影片開頭或結尾', '引拍或收拍沒有完整拍到，那幾拍的數字可能不完整。');
    if (q.sourceFps && q.sourceFps < 24) add('', '影片幀率偏低', `大約 ${q.sourceFps.toFixed(0)} fps。揮拍很快，幀率低時擊球的那一格容易抓不準。`);
    // 揮拍空間：這段影片所有正拍的信心都低
    const fhs = res.strokes.filter(s => s.type === 'forehand' && s.sp);
    if (fhs.length && fhs.every(s => s.sp.conf === 'low')) {
      if (fhs.every(s => s.sp.reasons.includes('angle'))) add('info', '這段影片的角度量不到揮拍空間', '要看這一項，請從球員的正後方或正前方拍。');
      else {
        const why = [...new Set(fhs.flatMap(s => s.sp.reasons))].map(k => SPACE_REASON[k]).filter(Boolean);
        add('info', '這段影片量不到揮拍空間', `原因：${why.join('；')}。要看這一項，請從球員的正後方或正前方拍，球員不要太小、手臂不要被擋住。`);
      }
    }
  }
  function renderHead() {
    const res = st.res, n = res.strokes.length;
    const kinds = {}; for (const s of res.strokes) kinds[s.typeName] = (kinds[s.typeName] || 0) + 1;
    const eb = $('#tn-eyebrow'); eb.textContent = '';
    const dur = res.S.n / res.S.fps;
    for (const [t, strong] of [['MOTION LAB', false], [Object.entries(kinds).map(([k, c]) => `${k} ${c}`).join('・'), true], [st.fileName, false], [`${dur.toFixed(1)} 秒`, false], [`${res.S.n} 格`, false], ['33 關節點 3D 重建', false]]) if (t) eb.append(h(strong ? 'b' : 'span', { text: t }));
    const sum = $('#tn-summary'); sum.textContent = ''; for (const line of res.summary) sum.append(h('p', { text: line }));
    const tags = $('#tn-tags'); tags.textContent = '';
    for (const i of res.diag.main) tags.append(h('span', { class: 'tn-tag bad' }, i.title, h('i', { text: `${i.strokes.length} / ${i.n} 球` })));
    for (const i of res.diag.minor) tags.append(h('span', { class: 'tn-tag ref' }, i.title, h('i', { text: `參考 ${i.strokes.length} / ${i.n} 球` })));
    for (const g of res.diag.good) tags.append(h('span', { class: 'tn-tag good' }, g.text, h('i', { text: `${g.n} / ${g.n} 球` })));
    void n;
  }
  function renderChips() {
    const box = $('#tn-strokes'); box.textContent = '';
    st.res.strokes.forEach((s, i) => {
      const nf = s.flags.length;
      box.append(h('button', { type: 'button', class: 'chip' + (i === st.cur ? ' on' : ''), 'aria-pressed': i === st.cur ? 'true' : 'false', title: nf ? `${nf} 個項目超出建議範圍` : '沒有超出建議範圍的項目', onclick: () => selectStroke(i, true) },
        h('span', { class: 'dot' + (nf >= 3 ? ' bad' : nf ? ' warn' : '') }), h('b', { text: `第 ${i + 1} 拍` }), s.typeName));
    });
  }
  function renderCheck() {
    const s = stroke(), body = $('#tn-check-body'); body.textContent = '';
    $('#tn-check-sub').textContent = `第 ${s.index + 1} 拍 · ${s.typeName} · ${s.time.toFixed(2)} 秒`;
    const ul = h('ul', { class: 'tn-check-list' });
    for (const m of metricsFor(st.res)) {
      if (m.spacing) { ul.append(spaceRow(s)); continue; }
      const v = s.metrics[m.key];
      const cls = v == null ? 'na' : s.flags.includes(m.key) ? 'bad' : m.refOnly ? 'ref' : 'ok';
      const state = v == null ? '不適用' : cls === 'bad' ? `${fmt(m.key, v)}（超標）` : fmt(m.key, v);
      ul.append(h('li', { class: cls }, h('span', {}, m.name, h('small', { text: `目標 ${m.target}` })), h('span', { class: 'val', text: state })));
    }
    body.append(ul);
  }
  /** 「這一拍的體檢」裡的揮拍空間：數值（約略公分數）、信心、分類（分類模式才有）；信心低時寫原因。 */
  function spaceRow(s) {
    const m = METRIC.space, sp = s.sp;
    const name = h('span', {}, m.name, h('small', { text: `建議範圍 ${m.target}` }));
    if (!applies('space', s.type)) return h('li', { class: 'na', 'data-k': 'space' }, name, h('span', { class: 'val', text: '不適用' }));
    if (s.metrics.space == null) {
      const why = (sp?.reasons || []).map(k => SPACE_REASON[k]).filter(Boolean);
      return h('li', { class: 'na', 'data-k': 'space' }, h('span', {}, m.name, h('small', { text: `量不到：${why.join('；') || '資料不足'}` })), h('span', { class: 'val', text: '量不到' }));
    }
    const cm = spaceCm(s.metrics.space, st.res.T);
    const bad = s.flags.includes('space');
    const caps = (sp.caps || []).map(k => SPACE_CAP[k]).filter(Boolean);
    const tail = [cm != null ? `約 ${Math.round(cm)} cm` : null, `信心${CONF_NAME[sp.conf]}${sp.conf === 'mid' ? '（僅供參考）' : ''}`, ...caps, sp.cls ? CLS_NAME[sp.cls] + (sp.near ? '・接近門檻' : '') : null].filter(Boolean);
    return h('li', { class: bad ? 'bad' : 'ref', 'data-k': 'space' }, h('span', {}, m.name, h('small', { text: `${tail.join('・')}・建議範圍 ${m.target}` })), h('span', { class: 'val', text: `${fmtNum('space', s.metrics.space)} 倍軀幹長` }));
  }
  function miniBars(issue) {
    const key = issue.metric || issue.key, m = METRIC[key], rows = st.res.strokes.map((s, i) => ({ i, v: s.metrics[key] }));
    const bad = (v) => (issue.bad || m.bad)(v);
    const vals = rows.filter(r => r.v != null).map(r => r.v), lines = thresholds(key);
    const lo = Math.min(0, ...lines, ...vals), hi = Math.max(0, ...lines, ...vals), span = hi - lo || 1;
    const W = 320, H = 96, padL = 4, padR = 4, top = 16, bot = 18, plotH = H - top - bot;
    const y = (v) => top + (hi - v) / span * plotH;
    const slot = (W - padL - padR) / rows.length, bw = Math.min(26, slot * 0.6);
    const lineText = lines.length === 2 ? `兩條虛線是 ${fmt(key, lines[0])} 與 ${fmt(key, lines[1])}` : `虛線是門檻 ${fmt(key, lines[0])}`;
    const svg = svgEl('svg', { class: 'tn-bars', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${m.name}：每一拍的數值，${lineText}` });
    svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: y(0), y2: y(0), stroke: '#2A4A60', 'stroke-width': 1 }));
    rows.forEach((r, k) => {
      const cx = padL + slot * (k + 0.5);
      if (r.v == null) { svg.append(svgEl('text', { x: cx, y: top + plotH / 2, 'text-anchor': 'middle' }, '不適用')); }
      else {
        const isBad = bad(r.v), y0 = y(0), y1 = y(r.v), hgt = Math.max(2, Math.abs(y1 - y0));
        const bar = svgEl('rect', { x: cx - bw / 2, y: Math.min(y0, y1), width: bw, height: hgt, rx: Math.min(4, hgt / 2), fill: isBad ? '#FF4D6D' : '#5B7486' });
        bar.append(svgEl('title', {}, `第 ${r.i + 1} 拍：${fmt(key, r.v)}${isBad ? '（超標）' : ''}`));
        svg.append(bar);
        if (rows.length <= 10) svg.append(svgEl('text', { class: 'val', x: cx, y: (r.v >= 0 ? Math.min(y0, y1) - 3 : Math.max(y0, y1) + 11), 'text-anchor': 'middle' }, fmtNum(key, r.v)));
      }
      svg.append(svgEl('text', { x: cx, y: H - 4, 'text-anchor': 'middle' }, `${r.i + 1}`));
    });
    for (const L of lines) svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: y(L), y2: y(L), stroke: '#FFC857', 'stroke-width': 1.2, 'stroke-dasharray': '5 4' }));
    return [svg, h('p', { class: 'fine tn-bars-note', text: lines.length === 2 ? `橫軸是第幾拍；兩條虛線是 ${fmt(key, lines[0])} 與 ${fmt(key, lines[1])}，紅色是落在這個範圍外的拍子。` : `橫軸是第幾拍；虛線是門檻 ${fmt(key, lines[0])}，紅色是超過門檻的拍子。` })];
  }
  function renderIssues() {
    const box = $('#tn-issues'); box.textContent = '';
    const all = [...st.res.diag.main, ...st.res.diag.minor];
    for (const i of all) {
      const main = i.severity === 'main';
      box.append(h('article', { class: 'tn-issue' + (main ? '' : ' ref') },
        h('h3', {}, i.title, h('span', { class: 'lvl', text: main ? '主要問題' : '參考（只出現 1 拍）' })),
        h('p', { text: i.text }),
        miniBars(i),
        h('dl', {}, h('dt', { text: '為什麼重要' }), h('dd', { text: i.why }), h('dt', { text: '怎麼改' }), h('dd', { text: i.fix }), h('dt', { text: '練習' }), h('dd', { text: i.drill })),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', onclick: () => { setView(VIEW_FOR[i.key] || 'cam'); selectStroke(i.demo, true); $('#tn-3d').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' }); } }, `看示範（第 ${i.demo + 1} 拍）`),
          focusBtn(i))));
    }
    if (!all.length) box.append(h('article', { class: 'tn-issue ref', style: 'border-top-color: var(--good)' }, h('h3', { text: '沒有發現需要優先處理的問題' }), h('p', { text: '量得到的項目都在建議範圍內。可以換個角度再拍一段，或看下面的逐拍數據。' })));
    const good = $('#tn-good'); good.textContent = '';
    for (const g of st.res.diag.good) good.append(h('div', { class: 'tn-good-item' }, g.text, h('small', { text: `${g.n} 拍都有做到` })));
    $('#tn-good-card').hidden = !st.res.diag.good.length;
  }
  /** 問題卡上的「設為練習重點」（示範資料、只是參考值的指標、揮拍空間的數字模式不顯示）。 */
  function focusBtn(issue) {
    const k = issue.metric || issue.key;
    if (st.demo || progress.store.readonly || METRIC[k]?.refOnly || (k === 'space' && st.res.spacingMode !== 'classify')) return null;
    const tc = {}; for (const si of issue.strokes) { const t = st.res.strokes[si]?.type; if (t) tc[t] = (tc[t] || 0) + 1; }
    const type = Object.keys(tc).sort((a, b) => tc[b] - tc[a])[0];
    if (!type) return null;
    return h('button', { type: 'button', class: 'btn small ghost', 'data-focus': k, onclick: async () => { await compare.setFocusHere(k, type); $('#tn-focus')?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'nearest' }); } }, '設為練習重點');
  }
  function renderTable() {
    const t = $('#tn-table'); t.textContent = '';
    const ms = metricsFor(st.res);
    t.append(h('thead', {}, h('tr', {}, h('th', { text: '拍' }), h('th', { text: '時間' }), h('th', { text: '拍型' }), h('th', { text: '擊球格' }), ...ms.flatMap(m => (m.spacing ? [h('th', { text: `${m.short} ${m.unit}` }), h('th', { text: '揮拍空間信心' })] : [h('th', { text: `${m.name} ${unitLabel(m.key)}` })])), h('th', { text: '操作' }))));
    const tb = h('tbody');
    st.res.strokes.forEach((s, i) => {
      const sel = h('select', { 'aria-label': `第 ${i + 1} 拍的拍型`, onchange: (e) => { st.opts.types[s.key] = e.target.value; recompute(); } }, ...Object.entries(TYPE_NAME).filter(([k]) => k !== 'unknown').map(([k, nm]) => h('option', { value: k, selected: k === s.type }, nm)));
      const nudge = h('span', { class: 'nudge' },
        h('button', { type: 'button', class: 'btn small', 'aria-label': '擊球格往前一格', onclick: () => { st.opts.shift[s.key] = (st.opts.shift[s.key] || 0) - 1; recompute(); } }, '−'),
        h('span', { text: `${s.c}` }),
        h('button', { type: 'button', class: 'btn small', 'aria-label': '擊球格往後一格', onclick: () => { st.opts.shift[s.key] = (st.opts.shift[s.key] || 0) + 1; recompute(); } }, '＋'));
      const tr = h('tr', { class: i === st.cur ? 'on' : '', onclick: (e) => { if (e.target.closest('select,button')) return; selectStroke(i, true); } },
        h('td', { text: `${i + 1}${s.manual ? '＊' : ''}` }), h('td', { text: `${s.time.toFixed(2)} s` }), h('td', {}, sel), h('td', {}, nudge),
        ...ms.flatMap(m => {
          if (m.spacing) { const txt = spaceCell(s); return [h('td', { class: s.metrics.space == null ? 'na' : s.flags.includes('space') ? 'bad' : '', text: txt }), h('td', { class: s.metrics.space == null ? 'na' : '', text: spaceConfText(s) })]; }
          const v = s.metrics[m.key]; return [h('td', { class: v == null ? 'na' : s.flags.includes(m.key) ? 'bad' : '', text: v == null ? '不適用' : fmtNum(m.key, v) })];
        }),
        h('td', { class: 'rm' }, h('button', { type: 'button', class: 'btn ghost small', disabled: st.res.strokes.length < 2, 'aria-label': `移除第 ${i + 1} 拍`, title: st.res.strokes.length < 2 ? '至少要留一拍' : '這不是揮拍，移除它', onclick: () => removeStroke(s) }, '移除')));
      tb.append(tr);
    });
    t.append(tb);
    $('#tn-csv-text').value = tennisCsv(st.res);
  }
  /** 揮擊時序與手速（A.2、B.3）：畫在逐拍數據表上方。 */
  function renderScience() {
    const host = $('#tn-science'); if (!host) return;
    st.sci = renderTennisScience(host, st.raw, st.res, { heightM: st.heightM ?? null, onPick: (i) => selectStroke(i, true) });
  }
  function renderMethod() {
    const res = st.res, q = res.quality, kv = $('#tn-kv'); kv.textContent = '';
    const row = (k, v) => kv.append(h('dt', { text: k }), h('dd', { text: v }));
    row('偵測', `${q.total} 格裡 ${q.detected} 格偵測到人；整理成每秒 ${q.fps} 格共 ${q.frames} 格，其中 ${q.filled} 格是內插補上的`);
    if (!st.demo) {
      row('影片', `${st.raw.width}×${st.raw.height}，約 ${q.sourceFps?.toFixed(1)} fps${st.raw.slow > 1 ? `（慢動作 ${st.raw.slow} 倍）` : ''}`);
      row('姿勢模型', `${q.model}（${q.delegate}），每格約 ${Math.round(q.msPerFrame)} 毫秒`);
      const tr = st.raw.track; if (tr) row('追蹤', `跟丟 ${tr.lostFrames} 格，重新找到 ${tr.refinds} 次，排除疑似追到別人 ${tr.jumps} 次`);
      const fs = st.raw.frameStats; if (fs) row('取格', `${fs.mode === 'play' ? '順序播放' : '逐格跳轉'}，漏 ${fs.dropped} 格`);
    }
    row('慣用手', `${res.hand === 'R' ? '右手' : '左手'}（${res.handAuto ? '自動判斷' : '你指定的'}）`);
    row('拍攝角度', { side: '側面', diagonal: '斜角', frontback: '正面或背後', unknown: '無法判斷' }[res.view]);
    const fixes = [...new Set(res.strokes.flatMap(s => s.fix))];
    const m = $('#tn-method'); m.textContent = '';
    m.append(h('ul', {},
      h('li', { text: '每一格以上一格的球員位置為中心裁切、放大後偵測 33 個關節點，得到畫面上的 2D 位置和以骨盆為原點的 3D 位置。' }),
      h('li', { text: '揮拍用持拍手腕的速度峰值找（相對骨盆、超過約 2.5 公尺／秒，而且至少有這段影片裡較快幾拍的一半左右；間隔不到 1 秒的只留最快的那一個）。速度峰值通常很接近擊球瞬間，但不一定剛好是球碰到拍面的那一格，可以在逐拍數據表裡微調。' }),
      h('li', { text: '3D 是用單一鏡頭估計的，角度整體誤差大約 ±5–10°；深度方向的誤差最大。這些數字適合看方向和前後比較，不適合當成精確量測。' }),
      h('li', { text: '球拍沒有被偵測，畫面上的球拍是用前臂和手掌的方向推估的位置。' }),
      h('li', { text: '建議範圍主要是依右手正拍的常見教學標準訂的暫定值，還沒有用實驗資料校正；反拍和發球只看適用的項目。' }),
      h('li', { text: fixes.length ? `矯正版是拿你自己的動作，只修改超標的項目：${fixes.map(k => FIX_TEXT[k]).join('；')}。它是依規則推算的示意，不是真人示範。` : '這段影片沒有需要修改的項目，所以沒有產生矯正版。' })));
    if (res.spacingMode !== 'off') {
      m.append(h('h3', { text: '揮拍空間（手腕離身體）怎麼算、有什麼限制' }), h('ul', {},
        h('li', { text: `擊球的那一格前後各一格，持拍手腕在水平面上離軀幹中心（肩中點與髖中點的中點）多遠，只取垂直於揮拍方向的分量，再除以軀幹長（肩中點到髖中點，這段影片是 ${Number.isFinite(res.T) ? res.T.toFixed(2) + ' 公尺' : '—'}）。公分數是乘回軀幹長的約略值。` }),
        h('li', { text: '量的是手腕，不是擊球點：球拍和球都沒有被偵測，握把到甜區大約還有 50 公分，方向看不到。' }),
        h('li', { text: '「擊球的那一格」是手腕最快的那一格，通常比球碰到拍面早一點；所以前後位置只供參考，也不拿來判斷。' }),
        h('li', { text: '單一鏡頭的深度誤差最大；只有從正後方或正前方拍，橫向距離才在畫面平面內。側面拍時不回報。' }),
        h('li', { text: `建議範圍 ${SPACE_GOAL[0]}–${SPACE_GOAL[1]} 倍軀幹長是用人體比例推導的暫定值，沒有用教練判讀或動作捕捉資料校正過${res.spacingMode === 'classify' ? '' : '，所以這一版只顯示數字，不判斷太擠或太遠'}。` }),
        h('li', { text: '寬鏡頭或魚眼鏡頭、球員在畫面裡很小、幀率低於每秒 24 格、手臂被擋住、擊球前後有畫面沒偵測到人時，這一項不回報。' }),
        h('li', { text: '鏡頭太高（往下拍）會讓「水平」方向混入畫面的上下方向；程式不偵測俯角，請把鏡頭放在大約胸口到頭頂的高度。' }),
        h('li', { text: '信心：高＝正後方或正前方拍、擊球前後手腕位置穩定、3D 估計和畫面一致；中＝其餘可以量的情況（數字僅供參考）；低＝不回報，並寫出原因。' })));
    }
  }
  function renderHud() {
    const s = stroke(), res = st.res;
    const wanted = [...res.diag.main, ...res.diag.minor].map(i => i.key).concat(['lean', 'knee', 'turn', 'finish']);
    st.hudKeys = [...new Set(wanted)].filter(k => s.metrics[k] != null && LIVE[k]).slice(0, 4);
    const hud = $('#tn-hud'); hud.textContent = '';
    const tb = h('tbody');
    for (const k of st.hudKeys) tb.append(h('tr', { 'data-k': k }, h('td', { text: LIVE_NAME[k] }), h('td', { class: 'you', text: '—' }), h('td', { class: 'fix', text: '—' })));
    hud.append(h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: '這一格' }), h('th', { class: 'you', text: '球員' }), h('th', { class: 'fix', text: '矯正' }))), tb));
  }
  function renderPhases() {
    const s = stroke(), box = $('#tn-phases'); box.textContent = '';
    const len = s.b - s.a, cut = [s.a, Math.max(s.a, s.c - 25), s.c - 4, s.c + 3, s.b];
    PHASES.forEach((p, k) => { const w = Math.max(0, cut[k + 1] - cut[k]); if (w > 0) box.append(h('span', { class: 'p' + k, style: `flex: ${w} 0 0`, text: w / len > 0.12 ? p.name : '' })); });
    box.append(h('i', { class: 'mark', style: `left: ${(s.c - s.a) / len * 100}%` }));
    const seek = $('#tn-seek'); seek.min = s.a; seek.max = s.b; seek.value = st.frame;
  }
  function renderAll() {
    $('#tn-3d-msg').hidden = true;
    buildCrop(); notices(); renderHead(); renderChips(); renderIssues(); renderScience(); renderTable(); renderSpeed(); renderMethod();
    st.viewer?.dispose();
    st.viewer = createTennisViewer($('#tn-3d'), st.res);
    if (!st.viewer) { const m = $('#tn-3d-msg'); m.hidden = false; m.textContent = '這個瀏覽器沒有開啟 WebGL，無法顯示 3D 人形。其他數據不受影響。'; }
    else { st.viewer.setMode(st.mode); }
    $('#tn-video-sub').textContent = st.demo ? '模擬資料（沒有影片）' : '疊上骨架';
  }
  function recompute(focusKey) {
    const keepKey = focusKey ?? stroke()?.key, wasPlaying = st.playing;
    const res = analyzeTennis(st.raw, st.opts);
    if (!res.ok) return false; // 例如把拍子全部移除：維持原來的結果
    st.res = res;
    const idx = res.strokes.findIndex(s => s.key === keepKey);
    st.cur = idx >= 0 ? idx : Math.min(st.cur, res.strokes.length - 1);
    renderAll();
    selectStroke(st.cur, focusKey != null ? false : wasPlaying);
    progress.onEdit(res, editsOf());
    compare.renderFocus();
    return true;
  }
  function removeStroke(s) {
    if (st.res.strokes.length < 2) return;
    const before = JSON.stringify(st.opts);
    if (s.manual) st.opts.add = st.opts.add.filter(f => Math.round(f) !== s.key); else st.opts.skip = [...st.opts.skip, s.key];
    delete st.opts.types[s.key]; delete st.opts.shift[s.key];
    if (!recompute()) st.opts = JSON.parse(before);
  }
  function addStrokeAt(frame) {
    const before = JSON.stringify(st.opts);
    st.opts.skip = st.opts.skip.filter(k => Math.abs(k - frame) >= 10); // 之前移除過的同一拍：恢復它
    const had = analyzeTennis(st.raw, st.opts).strokes.find(s => Math.abs(s.key - frame) < 10);
    if (!had) st.opts.add = [...st.opts.add, frame];
    const key = had ? had.key : Math.max(8, Math.min(st.res.S.n - 5, Math.round(frame)));
    if (!recompute(key)) st.opts = JSON.parse(before);
  }
  /** 整段影片的手腕速度曲線：看找到了哪些拍子，也用來補漏掉的。 */
  function renderSpeed() {
    const res = st.res, sp = res.speed, n = sp.length, box = $('#tn-wrist'); box.textContent = '';
    // 畫布寬度跟著版面走（座標就是螢幕像素），手機上的字才不會被縮到看不清楚
    const W = Math.max(280, Math.round(box.clientWidth || 640)), H = 150, L = 30, R = 8, T = 22, B = 22, pw = W - L - R, ph = H - T - B;
    let vmax = 4; for (let i = 0; i < n; i++) if (sp[i] > vmax) vmax = sp[i];
    vmax = Math.ceil(vmax);
    const dur = (n - 1) / res.S.fps, x = (i) => L + (i / Math.max(1, n - 1)) * pw, y = (v) => T + ph - Math.min(v, vmax) / vmax * ph;
    const svg = svgEl('svg', { class: 'tn-speed-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `整段影片的持拍手腕速度，共 ${res.strokes.length} 拍，最快 ${vmax} 公尺每秒以內` });
    for (const v of [0, vmax / 2, vmax]) { svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: '#1B3142', 'stroke-width': 1 })); svg.append(svgEl('text', { x: L - 5, y: y(v) + 3.5, 'text-anchor': 'end' }, `${+v.toFixed(1)}`)); }
    const stepT = [1, 2, 5, 10, 20, 30, 60].find(v => dur / v <= Math.max(3, pw / 60)) || 60;
    for (let t = 0; t <= dur + 1e-6; t += stepT) svg.append(svgEl('text', { x: x(t * res.S.fps), y: H - 6, 'text-anchor': 'middle' }, `${t} s`));
    let d = ''; const stride = Math.max(1, Math.floor(n / 600));
    for (let i = 0; i < n; i += stride) { let v = 0; for (let k = i; k < Math.min(n, i + stride); k++) v = Math.max(v, sp[k]); d += `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; }
    svg.append(svgEl('path', { d, fill: 'none', stroke: '#5FE3F0', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    res.strokes.forEach((s, i) => {
      const cx = x(s.c), on = i === st.cur;
      svg.append(svgEl('line', { x1: cx, x2: cx, y1: T - 4, y2: T + ph, stroke: on ? '#FF7A59' : '#6F8799', 'stroke-width': on ? 2 : 1, 'stroke-dasharray': s.manual ? '3 3' : '' }));
      svg.append(svgEl('circle', { cx, cy: y(sp[s.c] || 0), r: 4, fill: on ? '#FF7A59' : '#5FE3F0', stroke: '#081017', 'stroke-width': 2 }));
      svg.append(svgEl('text', { class: 'num', x: cx, y: T - 8, 'text-anchor': 'middle' }, `${i + 1}`));
    });
    const cursor = svgEl('line', { x1: 0, x2: 0, y1: T, y2: T + ph, stroke: '#EAF2F7', 'stroke-width': 1, opacity: 0 });
    svg.append(cursor);
    const frameAt = (ev) => { const r = svg.getBoundingClientRect(); const fx = ((ev.clientX - r.left) / r.width * W - L) / pw; return Math.max(0, Math.min(n - 1, Math.round(fx * (n - 1)))); };
    const read = $('#tn-speed-read');
    const peakNear = (f) => { let b = f; for (let k = Math.max(0, f - 12); k <= Math.min(n - 1, f + 12); k++) if (sp[k] > sp[b]) b = k; return b; };
    svg.addEventListener('pointermove', (ev) => { const f = frameAt(ev); cursor.setAttribute('x1', x(f)); cursor.setAttribute('x2', x(f)); cursor.setAttribute('opacity', 0.5); read.textContent = `${(f / res.S.fps).toFixed(2)} 秒：${sp[f].toFixed(1)} 公尺／秒`; });
    svg.addEventListener('pointerleave', () => cursor.setAttribute('opacity', 0));
    svg.addEventListener('click', (ev) => {
      const f = peakNear(frameAt(ev));
      const near = res.strokes.findIndex(s => Math.abs(s.c - f) < 16);
      if (near >= 0) { selectStroke(near, false); renderSpeedMarks(); return; }
      if (f < 8 || f > n - 5) { read.textContent = '太靠近影片的開頭或結尾，前後動作不完整，沒辦法加成一拍。'; return; }
      addStrokeAt(f);
      read.textContent = `已在 ${(f / res.S.fps).toFixed(2)} 秒加一拍（表格裡有＊的是手動加的）。拍型不對可以在表格裡改。`;
    });
    box.append(svg);
    const o = st.opts;
    $('#tn-speed-actions').hidden = !(o.skip.length || o.add.length || Object.keys(o.types).length || Object.keys(o.shift).length);
  }
  const renderSpeedMarks = () => renderSpeed();

  // ---------- 播放與同步 ----------
  const tvOf = (f) => { const S = st.res.S, i = Math.max(0, Math.min(S.n - 1, Math.floor(f))), j = Math.min(S.n - 1, i + 1); return S.tv[i] + (S.tv[j] - S.tv[i]) * Math.max(0, Math.min(1, f - i)); };
  function frameOf(t) {
    const tv = st.res.S.tv; let lo = 0, hi = tv.length - 1;
    if (t <= tv[0]) return 0; if (t >= tv[hi]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tv[m] <= t) lo = m; else hi = m; }
    return lo + (t - tv[lo]) / Math.max(1e-6, tv[hi] - tv[lo]);
  }
  function seekTo(f) {
    st.frame = f; st.tv = tvOf(f);
    if (st.video) { try { st.video.currentTime = st.tv; } catch { /* 忽略 */ } }
  }
  function setPlaying(on) {
    st.playing = on;
    $('#tn-play').textContent = on ? '暫停' : '播放';
    if (st.video) { if (on && !st.frozen) { st.video.playbackRate = st.rate; st.video.play().catch(() => { st.videoStuck = true; }); } else st.video.pause(); }
    st.last = performance.now();
  }
  function selectStroke(i, play) {
    st.cur = i; st.frozen = null; st.fired = false;
    $('#tn-impact').hidden = true;
    const s = stroke();
    $$('#tn-strokes .chip').forEach((c, k) => { c.classList.toggle('on', k === i); c.setAttribute('aria-pressed', k === i ? 'true' : 'false'); });
    $$('#tn-table tbody tr').forEach((r, k) => r.classList.toggle('on', k === i));
    renderCheck(); renderHud(); renderPhases(); renderSpeed();
    st.viewer?.setStroke(s);
    seekTo(play ? s.a : s.c);
    setPlaying(!!play);
    draw();
  }
  function setView(v) { st.view = v; $$('#tn-view .btn').forEach(b => b.classList.toggle('on', b.dataset.view === v)); st.viewer?.setView(v); }
  function startFreeze(now) {
    const s = stroke();
    st.frozen = { start: now, until: now + FREEZE_MS }; st.fired = true;
    st.frame = s.c; st.tv = tvOf(s.c);
    if (st.video) { st.video.pause(); try { st.video.currentTime = st.tv; } catch { /* 忽略 */ } }
    $('#tn-impact').hidden = false;
    const fl = $('#tn-flash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
  }
  function endFreeze() {
    st.frozen = null; $('#tn-impact').hidden = true;
    if (st.playing && st.video) { st.video.playbackRate = st.rate; st.video.play().catch(() => { st.videoStuck = true; }); }
    st.last = performance.now();
  }
  function loop(now) {
    st.raf = requestAnimationFrame(loop);
    if (!st.res || $('#view-tennis').hidden) return;
    const s = stroke();
    if (st.frozen) {
      $('#tn-impact .bar i').style.width = `${Math.min(100, (now - st.frozen.start) / FREEZE_MS * 100)}%`;
      if (now >= st.frozen.until) endFreeze();
    } else if (st.playing) {
      const dt = Math.min(0.1, (now - st.last) / 1000);
      const prev = st.frame;
      st.tv += dt * st.rate;
      // 以影片的時間為準；差太多就對回去
      if (st.video && !st.videoStuck && !st.video.paused && Math.abs(st.video.currentTime - st.tv) > 0.1) st.tv = st.video.currentTime;
      let f = frameOf(st.tv);
      if (st.freeze && !st.fired && prev < s.c && f >= s.c) { st.frame = s.c; startFreeze(now); }
      else if (f >= s.b || f < s.a - 1) { st.fired = false; seekTo(s.a); if (st.video && !st.videoStuck) st.video.play().catch(() => { st.videoStuck = true; }); }
      else { st.frame = f; if (st.video && st.videoStuck && !st.video.seeking) { try { st.video.currentTime = st.tv; } catch { /* 忽略 */ } } }
    }
    st.last = now;
    draw();
  }
  function startLoop() { cancelAnimationFrame(st.raf); st.last = performance.now(); st.raf = requestAnimationFrame(loop); }

  function drawVideo() {
    const cv = $('#tn-video-canvas'), g = cv.getContext('2d'), S = st.res.S, W = cv.width;
    const i = Math.max(0, Math.min(S.n - 1, Math.round(st.frame)));
    const c = st.crop, side = Math.max(40, c.sz[i]), x0 = c.cx[i] - side / 2, y0 = c.cy[i] - side / 2, k = W / side;
    g.fillStyle = '#05090D'; g.fillRect(0, 0, W, W);
    if (st.video && st.video.readyState >= 2) {
      const vw = st.video.videoWidth, vh = st.video.videoHeight;
      const sx0 = Math.max(0, x0), sy0 = Math.max(0, y0), sx1 = Math.min(vw, x0 + side), sy1 = Math.min(vh, y0 + side);
      if (sx1 > sx0 && sy1 > sy0) g.drawImage(st.video, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - x0) * k, (sy0 - y0) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
      g.fillStyle = 'rgba(5,9,13,0.28)'; g.fillRect(0, 0, W, W);
    } else {
      g.strokeStyle = '#16293A'; g.lineWidth = 1; g.beginPath();
      for (let q = 0; q <= W; q += W / 12) { g.moveTo(q, 0); g.lineTo(q, W); g.moveTo(0, q); g.lineTo(W, q); }
      g.stroke();
    }
    const i0 = Math.max(0, Math.min(S.n - 1, Math.floor(st.frame))), i1 = Math.min(S.n - 1, i0 + 1), u = st.frame - i0;
    const pt = (j) => { const a = S.img[i0][j], b = S.img[i1][j]; return [((a[0] + (b[0] - a[0]) * u) - x0) * k, ((a[1] + (b[1] - a[1]) * u) - y0) * k]; };
    g.lineCap = 'round';
    for (const [lw, col] of [[11, 'rgba(255,122,89,0.22)'], [4, '#FF7A59']]) {
      g.lineWidth = lw; g.strokeStyle = col; g.beginPath();
      for (const [a, b] of BONES) { const p = pt(a), q2 = pt(b); g.moveTo(p[0], p[1]); g.lineTo(q2[0], q2[1]); }
      g.stroke();
    }
    g.fillStyle = '#fff';
    for (const j of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const p = pt(j); g.beginPath(); g.arc(p[0], p[1], 4.5, 0, Math.PI * 2); g.fill(); }
    // 揮拍空間（只在信心高、停在擊球附近時畫）：軀幹中心的垂直線，到手腕的水平線段
    const s = stroke();
    if (s.sp && s.sp.conf === 'high' && s.metrics.space != null && Math.abs(st.frame - s.c) <= 1.5) {
      const wr = sides(st.res.hand).hit.wr, c2 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const sh = c2(pt(11), pt(12)), hp = c2(pt(23), pt(24)), cc = c2(sh, hp), w = pt(wr);
      g.save(); g.lineWidth = 2.5; g.strokeStyle = '#FFC857'; g.setLineDash([7, 6]);
      g.beginPath(); g.moveTo(cc[0], sh[1] - 20); g.lineTo(cc[0], hp[1] + 20); g.stroke();
      g.setLineDash([]); g.beginPath(); g.moveTo(cc[0], w[1]); g.lineTo(w[0], w[1]); g.stroke();
      g.font = '600 16px "IBM Plex Mono", monospace'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = 'rgba(5,9,13,0.9)'; g.fillStyle = '#FFC857';
      const tx = (cc[0] + w[0]) / 2, ty = Math.max(18, Math.min(hp[1], w[1]) - 26);
      g.strokeText(`${fmtNum('space', s.metrics.space)} 倍軀幹長`, tx, ty); g.fillText(`${fmtNum('space', s.metrics.space)} 倍軀幹長`, tx, ty);
      g.restore();
    }
  }
  function draw() {
    if (!st.res) return;
    const s = stroke(), t = st.frame - s.c;
    const nearImpact = Math.abs(t) <= 1.5;
    st.viewer?.setAnnot(!!st.frozen || (!st.playing && nearImpact));
    st.viewer?.setFrame(st.frame);
    drawVideo();
    $('#tn-phase').textContent = PHASES[phaseAt(t)].name;
    $('#tn-clock').textContent = `${st.tv.toFixed(2)} s · 第 ${Math.round(st.frame)} 格`;
    const seek = $('#tn-seek'); if (document.activeElement !== seek || st.playing) seek.value = st.frame;
    // 即時數據
    const i = Math.max(0, Math.min(st.res.S.n - 1, Math.round(st.frame))), sd = sides(st.res.hand);
    const p = st.res.at(i), pc = st.res.at(s.c), q = s.cor(i), qc = s.cor(s.c);
    for (const k of st.hudKeys || []) {
      const tr = $(`#tn-hud tr[data-k="${k}"]`); if (!tr) continue;
      const w = PART_WINDOW[k], hot = s.flags.includes(k) && w && t >= w[1] && t <= w[2];
      tr.children[1].textContent = fmt(k, LIVE[k](p, pc, sd)); tr.children[1].classList.toggle('hot', !!hot);
      tr.children[2].textContent = s.fix.length ? fmt(k, LIVE[k](q, qc, sd)) : '—';
    }
  }

  // ---------- 控制列 ----------
  $('#tn-play').addEventListener('click', () => { if (st.frozen) endFreeze(); setPlaying(!st.playing); draw(); });
  $('#tn-speed').addEventListener('change', (e) => { st.rate = parseFloat(e.target.value) || 0.5; if (st.video) st.video.playbackRate = st.rate; });
  $('#tn-freeze').addEventListener('change', (e) => { st.freeze = e.target.checked; if (!st.freeze && st.frozen) endFreeze(); });
  $('#tn-seek').addEventListener('input', (e) => { if (st.frozen) endFreeze(); setPlaying(false); st.fired = false; seekTo(parseFloat(e.target.value)); draw(); });
  $('#tn-mode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (!b) return; st.mode = b.dataset.mode; $$('#tn-mode .btn').forEach(x => x.classList.toggle('on', x === b)); st.viewer?.setMode(st.mode); });
  $('#tn-view').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
  $('#tn-undo').addEventListener('click', () => { st.opts = { hand: st.opts.hand, types: {}, shift: {}, skip: [], add: [] }; recompute(); });
  $('#tn-csv-show').addEventListener('click', () => { const t = $('#tn-csv-text'); t.hidden = !t.hidden; if (!t.hidden) t.select(); });
  $('#tn-csv').addEventListener('click', async () => {
    const csv = tennisCsv(st.res), filename = `motionlab_tennis_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.csv`;
    try {
      const host = ctx.getDownloads?.();
      if (host) { await host.save({ filename, data: '﻿' + csv }); return; }
      if (window.claude?.use) { $('#tn-csv-text').hidden = false; return; }
      const a = h('a', { href: URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })), download: filename });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { if (e?.code !== 'declined') $('#tn-csv-text').hidden = false; }
  });

  /** 進入前後對照時釋放結果頁的 3D 視窗（同時最多兩個 WebGL）；回到結果頁時重建。 */
  function releaseViewer() {
    cancelAnimationFrame(st.raf); st.raf = 0;
    st.viewer?.dispose(); st.viewer = null;
    if (st.video) { try { st.video.pause(); } catch { /* 忽略 */ } }
    st.playing = false;
  }
  function showResult() {
    if (!st.res) return;
    ctx.show('tennis');
    if (!st.viewer) { renderAll(); selectStroke(st.cur, false); }
    compare.renderFocus();
    startLoop();
  }
  function cleanup() {
    progress.onLeave();
    cancelAnimationFrame(st.raf); st.raf = 0;
    st.abort?.abort(); st.abort = null;
    st.viewer?.dispose(); st.viewer = null;
    if (st.prep) { st.mod?.disposeTennisPrep(st.prep); try { URL.revokeObjectURL(st.prep.url); } catch { /* 忽略 */ } }
    st.prep = null; st.raw = null; st.res = null; st.video = null; st.frozen = null; st.videoStuck = false; st.pick = null;
    ctx.workCanvas.onclick = null;
    const c = $('#tn-confirm'); if (c) c.hidden = true;
  }
  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (st.res && !$('#view-tennis').hidden) renderSpeed(); }, 150); });
  $('#tn-history-btn').addEventListener('click', () => progress.open());
  return { startFromFile, startDemo, startFromRaw, cleanup, resetEngine: () => st.mod?.resetTennisEngine(), state: st, progress, compare };
}
