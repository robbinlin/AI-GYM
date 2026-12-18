// 羽球自動分析的球場校正畫面（規格 11.3、11.7 第 3 項）：在一張靜止畫面上點出球場的地標。
// 寫法沿用排球的校正畫面（volleyball-calib-ui.js），但地標、示意圖、判定都換成羽球的（核心 auto/court.js），
// 排球的檔案完全不動。
// - 畫面可以縮放、拖曳（觸控：兩指縮放／移動；滑鼠：滾輪縮放），放點或拖點時有放大鏡。
// - 示意圖畫出全部地標，方向和畫面一致（下方＝靠近鏡頭的半場，左右＝畫面的左右），所以照圖上的位置點就好。
// - 有 4 個地面點以後立刻校正，把推算的球場線（雙打與單打邊線、發球線、中線、網、網柱）疊回畫面，並用白話說明準不準。
// - 「近端是哪一隊」在這裡選（預設我方）：近端＝球場座標 y < 0 的半場。
import { landmarks, CLICK_ORDER, RELABELINGS, assessBadmintonCalibration, calibrateBadminton, projectCourtLines, countGround, HALF_W, HALF_LEN, SHORT_Y, LONG_Y } from '../sports/badminton/auto/court.js';
import { project } from '../sports/volleyball/calib.js';
import { h, svg } from './badminton-dom.js';
import { clock } from './badminton-dom.js';

const HIT_PX = 22, HIT_PX_PLACING = 8;
const LOUPE = 132, LOUPE_ZOOM = 4;
const LINE_COLOR = { line: '#5FE3F0', singles: '#9BD9E3', net: '#FFC857', post: '#DCE8EE' };

/** 地標的白話說明（照畫面上的位置，不用 x±）。近端＝N（靠近鏡頭），x− 在畫面左邊。 */
export function describeLandmark(id) {
  const end = /N[+-]?$/.test(id) ? '靠近鏡頭的' : '遠處的';
  const side = id.endsWith('-') ? '左' : '右';
  if (id.startsWith('corner')) return `${end}底線和${side}邊外側邊線的角`;
  if (id.startsWith('short')) return `${end}前發球線（離網最近的橫線）和${side}邊外側邊線的交點`;
  if (id.startsWith('long')) return `${end}雙打後發球線（底線前面那條橫線）和${side}邊外側邊線的交點`;
  if (id.startsWith('centerShort')) return `${end}中線和前發球線的交點（T 字）`;
  if (id.startsWith('centerBack')) return `${end}中線和底線的交點`;
  if (id.startsWith('postTop')) return `${side}邊網柱的頂端`;
  if (id.startsWith('post')) return `${side}邊網柱的底部（網柱和地面的交點）`;
  return id;
}

/** 下一個要點的地標：照建議順序，第一個還沒放、也沒跳過的。 */
export function nextLandmark(points, skip = []) {
  const have = new Set(points.map(p => p.id));
  for (const id of CLICK_ORDER) if (!have.has(id) && !skip.includes(id)) return id;
  return null;
}

/**
 * host：放介面的元素。opts：
 *   image：畫面（canvas，原始解析度）；width、height：原始解析度
 *   points：初始點 [{id,u,v}]；nearTeam：'Us'|'Opp'；names：{ Us, Opp }（顯示用）
 *   frame：{ t0, t1, t, load(t) → Promise<canvas> }（可選，讓使用者換一格畫面）
 *   onChange({ points, assessment, nearTeam, frameT })
 * 回傳 { el, getState, setPoints, setNearTeam, imageToClient, lines, dispose }。
 */
export function createBadmintonCalibUI(host, opts) {
  const W = opts.width, H = opts.height;
  const LMS = landmarks();
  const st = {
    points: (opts.points || []).map(p => ({ ...p })), nearTeam: opts.nearTeam === 'Opp' ? 'Opp' : 'Us', active: null, img: opts.image, frameT: opts.frame?.t ?? null,
    k: 0, ox: 0, oy: 0, cw: 0, ch: 0, panMode: false, drag: null, pointers: new Map(), pinch: null, assess: null, lines: [], skip: [], raf: 0,
  };
  st.active = nextLandmark(st.points);
  const names = opts.names || { Us: '我方', Opp: '對方' };

  // ---------- DOM ----------
  const help = h('p', { class: 'vb-calib-help', role: 'status', 'aria-live': 'polite' });
  const nearSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '靠近鏡頭的是哪一隊', id: 'bma-near' },
    ...['Us', 'Opp'].map(t => h('button', { type: 'button', class: 'btn small', 'data-near': t, onclick: () => setNearTeam(t) }, `${t === 'Us' ? '我方' : '對方'}在近端`)));
  const canvas = h('canvas', { class: 'vb-calib-canvas', tabindex: '0', 'aria-label': '校正畫面：點一下放置目前選取的地標' });
  const loupe = h('canvas', { class: 'vb-loupe', width: LOUPE, height: LOUPE, hidden: true, 'aria-hidden': 'true' });
  const stage = h('div', { class: 'vb-calib-stage' }, canvas, loupe);
  const zoomBtns = h('div', { class: 'seg', role: 'group', 'aria-label': '縮放' },
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'in', 'aria-label': '放大畫面', onclick: () => zoomBy(1.5) }, '＋ 放大'),
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'out', 'aria-label': '縮小畫面', onclick: () => zoomBy(1 / 1.5) }, '－ 縮小'),
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'reset', onclick: () => { st.k = 0; fit(); draw(); } }, '整個畫面'));
  const panBtn = h('button', { type: 'button', class: 'btn small toggle', 'aria-pressed': 'false', id: 'bma-calib-pan', onclick: () => { st.panMode = !st.panMode; panBtn.setAttribute('aria-pressed', String(st.panMode)); updateHelp(); } }, '拖曳移動畫面');
  const delBtn = h('button', { type: 'button', class: 'btn small', id: 'bma-calib-del', onclick: () => removePoint(st.active) }, '刪除這個點');
  const skipBtn = h('button', { type: 'button', class: 'btn small', id: 'bma-calib-skip', onclick: () => skipActive() }, '看不到，跳過');
  const swapBtn = h('button', { type: 'button', class: 'btn small', id: 'bma-calib-swap', onclick: () => { st.points = st.points.map(p => ({ ...p, id: RELABELINGS.mirrorX(p.id) })); if (st.active) st.active = RELABELINGS.mirrorX(st.active); recompute(); } }, '左右對調');
  const clearBtn = h('button', { type: 'button', class: 'btn small ghost', id: 'bma-calib-clear', onclick: () => { if (st.points.length && typeof window.confirm === 'function' && !window.confirm('要清除全部已經點好的點嗎？')) return; st.points = []; st.skip = []; st.active = nextLandmark(st.points); recompute(); } }, '全部清除');
  const tools = h('div', { class: 'transport wrap vb-calib-tools' }, zoomBtns, panBtn, delBtn, skipBtn, swapBtn, clearBtn);
  let frameRow = null;
  if (opts.frame) {
    const input = h('input', { type: 'range', min: opts.frame.t0, max: opts.frame.t1, step: 0.04, value: opts.frame.t, 'aria-label': '換一格畫面', id: 'bma-calib-frame' });
    const fclock = h('span', { class: 'mono clock' }, clock(opts.frame.t));
    frameRow = h('div', { class: 'transport vb-calib-frame' }, h('span', { class: 'fine' }, '換一格看得清楚球場線的主鏡頭畫面'), input, fclock);
    let busy = false, want = null;
    const load = async (t) => {
      if (busy) { want = t; return; }
      busy = true;
      try { const c = await opts.frame.load(t); if (c) { st.img = c; st.frameT = t; draw(); opts.onChange?.(getState()); } } catch (e) { console.error(e); }
      busy = false;
      if (want != null) { const w = want; want = null; load(w); }
    };
    input.addEventListener('input', () => { const t = +input.value; fclock.textContent = clock(t); load(t); });
  }
  const diagram = h('div', { class: 'vb-diagram bma-diagram', role: 'group', 'aria-label': '球場示意圖：點一個地標，再到畫面上點它的位置' });
  const diagramNote = h('p', { class: 'fine vb-diagram-note' });
  const verdict = h('div', { class: 'vb-verdict', role: 'status', 'aria-live': 'polite', id: 'bma-verdict' });
  const side = h('div', { class: 'vb-calib-side' }, h('h3', {}, '球場示意圖'), nearSeg, diagram, diagramNote, verdict);
  const el = h('div', { class: 'vb-calib' }, help, h('div', { class: 'vb-calib-grid' }, h('div', { class: 'vb-calib-main' }, stage, tools, frameRow), side));
  host.replaceChildren(el);
  const ctx = canvas.getContext('2d');
  const lctx = loupe.getContext('2d');
  stage.style.aspectRatio = `${W} / ${H}`;
  stage.style.maxWidth = `calc(70vh * ${W / H})`;

  // ---------- 示意圖 ----------
  let diagBtns = new Map();
  function buildDiagram() {
    const padX = 1.6, padT = 0.9, padB = 1.9;
    const vw = 2 * HALF_W + 2 * padX, vh = 2 * HALF_LEN + padT + padB, top0 = HALF_LEN + padT;
    const s = svg('svg', { viewBox: `${-vw / 2} ${-top0} ${vw} ${vh}`, class: 'vb-diagram-svg', 'aria-hidden': 'true' });
    const P = (x, y) => [x, -y];
    const line = (a, b, cls) => { const [x1, y1] = P(...a), [x2, y2] = P(...b); s.append(svg('line', { x1, y1, x2, y2, class: cls })); };
    // 兩個半場的底色：近端（下）是 nearTeam
    const nearCls = st.nearTeam === 'Us' ? 'half-a' : 'half-b', farCls = st.nearTeam === 'Us' ? 'half-b' : 'half-a';
    s.append(svg('rect', { x: -HALF_W, y: 0, width: 2 * HALF_W, height: HALF_LEN, class: nearCls }));
    s.append(svg('rect', { x: -HALF_W, y: -HALF_LEN, width: 2 * HALF_W, height: HALF_LEN, class: farCls }));
    s.append(svg('rect', { x: -HALF_W, y: -HALF_LEN, width: 2 * HALF_W, height: 2 * HALF_LEN, class: 'court' }));
    for (const y of [-SHORT_Y, SHORT_Y, -LONG_Y, LONG_Y]) line([-HALF_W, y], [HALF_W, y], 'attack');
    for (const x of [-2.59, 2.59]) line([x, -HALF_LEN], [x, HALF_LEN], 'attack');
    line([0, SHORT_Y], [0, HALF_LEN], 'attack'); line([0, -SHORT_Y], [0, -HALF_LEN], 'attack');
    line([-HALF_W - 0.3, 0], [HALF_W + 0.3, 0], 'net');
    const lbl = (y, team) => { const [px, py] = P(0, y); s.append(svg('text', { x: px, y: py, class: 'team-label' }, team === 'Us' ? '我方' : '對方')); };
    lbl(-4, st.nearTeam); lbl(4, st.nearTeam === 'Us' ? 'Opp' : 'Us');
    const [cx, cy] = P(0, -HALF_LEN - 1.2);
    s.append(svg('text', { x: cx, y: cy, class: 'cam-label' }, '▼ 鏡頭這一側'));
    diagram.replaceChildren(s);
    diagBtns = new Map();
    for (const L of LMS) {
      let [dx, dy] = [L.p[0], L.p[1]];
      if (L.kind === 'net') { dx += Math.sign(dx) * 1.0; dy += 0.6; }
      const b = h('button', { type: 'button', class: `vb-lm ${L.kind === 'net' ? 'net' : 'ground'}`, 'data-lm': L.id, 'aria-label': describeLandmark(L.id), style: { left: `${(dx + vw / 2) / vw * 100}%`, top: `${(-dy + top0) / vh * 100}%` }, onclick: () => selectLandmark(L.id) },
        h('span', { class: 'mk', 'aria-hidden': 'true' }));
      diagram.append(b);
      diagBtns.set(L.id, b);
    }
    diagram.style.aspectRatio = `${vw} / ${vh}`;
    for (const b of nearSeg.children) { const on = b.dataset.near === st.nearTeam; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    diagramNote.textContent = `圖的下方是靠近鏡頭的半場（${names[st.nearTeam] || (st.nearTeam === 'Us' ? '我方' : '對方')}），左右和畫面一致；照圖上的位置點就好。▲ 是網柱頂，可以不點。看不到的點按「看不到，跳過」。`;
  }
  function refreshDiagram() {
    const placed = new Set(st.points.map(p => p.id));
    const cam = st.assess?.cam;
    for (const [id, b] of diagBtns) {
      b.classList.toggle('placed', placed.has(id));
      b.classList.toggle('active', id === st.active);
      let outside = false;
      if (cam && !placed.has(id)) { const L = LMS.find(l => l.id === id); const q = project(cam, L.p); outside = !q || q[0] < 0 || q[0] > W || q[1] < 0 || q[1] > H; }
      b.classList.toggle('outside', outside);
      b.classList.toggle('skipped', st.skip.includes(id) && !placed.has(id));
      b.title = describeLandmark(id) + (placed.has(id) ? '（已放）' : outside ? '（不在畫面裡，可以略過）' : '');
      b.setAttribute('aria-pressed', String(id === st.active));
    }
  }

  // ---------- 畫面 ----------
  function fit() {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    st.cw = r.width; st.ch = r.height;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    st.dpr = dpr;
    const k0 = r.width / W;
    if (!st.k || st.k < k0) { st.k = k0; st.ox = 0; st.oy = 0; }
    clampView();
  }
  const k0 = () => st.cw / W;
  function clampView() {
    const iw = W * st.k, ih = H * st.k;
    st.ox = Math.min(0, Math.max(st.cw - iw, st.ox));
    st.oy = Math.min(0, Math.max(st.ch - ih, st.oy));
  }
  function zoomAt(f, cx, cy) {
    const k = Math.max(k0(), Math.min(k0() * 12, st.k * f));
    const u = (cx - st.ox) / st.k, v = (cy - st.oy) / st.k;
    st.k = k; st.ox = cx - u * k; st.oy = cy - v * k;
    clampView(); draw();
  }
  function zoomBy(f) {
    const p = st.points.find(q => q.id === st.active);
    if (p && f > 1) { const k = Math.min(k0() * 12, st.k * f); st.k = k; st.ox = st.cw / 2 - p.u * k; st.oy = st.ch / 2 - p.v * k; clampView(); draw(); }
    else zoomAt(f, st.cw / 2, st.ch / 2);
  }
  const toImage = (cx, cy) => [(cx - st.ox) / st.k, (cy - st.oy) / st.k];
  const toCanvas = (u, v) => [st.ox + u * st.k, st.oy + v * st.k];

  function drawLines(g, lw) {
    for (const L of st.lines) {
      g.beginPath(); g.moveTo(L.a[0], L.a[1]); g.lineTo(L.b[0], L.b[1]);
      g.lineWidth = lw * 3; g.strokeStyle = 'rgba(5,9,13,0.55)'; g.stroke();
      g.lineWidth = lw * (L.kind === 'net' ? 1.6 : 1.1); g.strokeStyle = LINE_COLOR[L.kind] || LINE_COLOR.line; g.stroke();
    }
  }
  function draw() {
    if (!st.cw) fit();
    if (!st.cw) return;
    const g = ctx, dpr = st.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#05090D'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.setTransform(dpr * st.k, 0, 0, dpr * st.k, dpr * st.ox, dpr * st.oy);
    if (st.img) g.drawImage(st.img, 0, 0, W, H);
    const lw = 1.4 / st.k;
    drawLines(g, lw);
    // 誤差向量：點的位置 → 模型投影的位置（看出哪個點點錯）
    const cam = st.assess?.cam;
    if (cam) {
      g.lineWidth = lw * 1.2; g.strokeStyle = '#FFC857';
      for (const p of st.points) {
        const L = LMS.find(l => l.id === p.id);
        const q = L && project(cam, L.p);
        if (q && Math.hypot(q[0] - p.u, q[1] - p.v) * st.k > 3) { g.beginPath(); g.moveTo(p.u, p.v); g.lineTo(q[0], q[1]); g.stroke(); }
      }
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const p of st.points) {
      const [x, y] = toCanvas(p.u, p.v), on = p.id === st.active, net = p.id.startsWith('postTop');
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(5,9,13,0.85)'; g.beginPath(); g.arc(x, y, on ? 10 : 8, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = on ? '#FF7A59' : net ? '#FFC857' : '#7BE0A8'; g.lineWidth = on ? 2.5 : 2;
      g.beginPath(); g.arc(x, y, on ? 10 : 8, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke();
      const label = String(CLICK_ORDER.indexOf(p.id) + 1);
      g.font = '600 11px "IBM Plex Mono", monospace';
      const tw = g.measureText(label).width + 8;
      g.fillStyle = 'rgba(8,16,23,0.85)'; g.fillRect(x + 9, y - 21, tw, 15);
      g.fillStyle = '#DCE8EE'; g.fillText(label, x + 13, y - 10);
    }
  }
  function drawLoupe(cx, cy, u, v) {
    loupe.hidden = false;
    const above = cy - LOUPE - 30 > 0;
    loupe.style.left = `${Math.max(0, Math.min(st.cw - LOUPE, cx - LOUPE / 2))}px`;
    loupe.style.top = `${above ? cy - LOUPE - 30 : cy + 30}px`;
    const g = lctx, z = Math.max(LOUPE_ZOOM, st.k * 2), half = LOUPE / 2 / z;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#05090D'; g.fillRect(0, 0, LOUPE, LOUPE);
    g.setTransform(z, 0, 0, z, -(u - half) * z, -(v - half) * z);
    if (st.img) g.drawImage(st.img, 0, 0, W, H);
    drawLines(g, 1 / z);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.strokeStyle = '#FF7A59'; g.lineWidth = 1.5;
    const c = LOUPE / 2;
    g.beginPath(); g.moveTo(c, c - 14); g.lineTo(c, c - 4); g.moveTo(c, c + 4); g.lineTo(c, c + 14);
    g.moveTo(c - 14, c); g.lineTo(c - 4, c); g.moveTo(c + 4, c); g.lineTo(c + 14, c); g.stroke();
  }

  // ---------- 點與校正 ----------
  function setPoint(id, u, v) {
    u = Math.max(0, Math.min(W, u)); v = Math.max(0, Math.min(H, v));
    const i = st.points.findIndex(p => p.id === id);
    if (i >= 0) st.points[i] = { id, u, v }; else st.points.push({ id, u, v });
  }
  function removePoint(id) { if (!id) return; st.points = st.points.filter(p => p.id !== id); recompute(); }
  function skipActive() {
    if (!st.active) return;
    if (!st.skip.includes(st.active)) st.skip.push(st.active);
    st.active = nextLandmark(st.points, st.skip);
    refreshDiagram(); updateHelp(); draw();
  }
  function selectLandmark(id, { reveal = true } = {}) {
    st.active = id; refreshDiagram(); updateHelp(); draw();
    if (reveal) { const r = stage.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) stage.scrollIntoView({ block: r.height > window.innerHeight ? 'start' : 'nearest' }); }
  }
  function recompute({ quiet = false } = {}) {
    st.assess = assessBadmintonCalibration(st.points, { width: W, height: H });
    if (!st.points.length || st.assess.level === 'bad') st.autoFix = null;
    // 核心發現點標反而自動換標：畫面上的點也換成改好的標記，並說明
    if (st.assess.fixedPoints) {
      const name = st.assess.relabeled;
      st.autoFix = st.assess.lines[0];
      st.points = st.assess.fixedPoints;
      if (st.active && RELABELINGS[name]) st.active = RELABELINGS[name](st.active);
      st.assess = assessBadmintonCalibration(st.points, { width: W, height: H });
      st.assess.lines = st.assess.lines.filter(l => l !== st.autoFix);
    }
    st.lines = st.assess.cam ? projectCourtLines(st.assess.cam) : [];
    refreshDiagram(); updateHelp(); renderVerdict(); draw();
    if (!quiet) opts.onChange?.(getState());
  }
  function updateHelp() {
    const nG = countGround(st.points), a = st.active;
    let t;
    if (st.panMode) t = '拖曳畫面可以移動；再按一次「拖曳移動畫面」回到放點。';
    else if (a) {
      const placed = st.points.some(p => p.id === a);
      t = `${placed ? '要調整：' : '請點：'}示意圖上閃爍的點──${describeLandmark(a)}。${placed ? '在畫面上拖曳它，或直接點新的位置。' : '在畫面上點它的位置（按住可以看放大鏡、拖曳微調）。'}`;
    } else t = nG >= 4 ? '點完了。要調整哪個點，就在示意圖或畫面上點它再拖曳。' : '在示意圖上選一個點。';
    if (nG < 4) t += ` 還需要 ${4 - nG} 個地面點。`;
    help.textContent = t;
    delBtn.disabled = !a || !st.points.some(p => p.id === a);
    skipBtn.disabled = !a || st.points.some(p => p.id === a);
    swapBtn.disabled = st.points.length < 2;
    swapBtn.classList.toggle('primary', st.assess?.level === 'bad');
    clearBtn.disabled = !st.points.length;
  }
  function renderVerdict() {
    const A = st.assess;
    const cls = { none: '', bad: 'bad', poor: 'warn', ok: 'good', good: 'good' }[A.level];
    const kids = [h('p', { class: 'vb-verdict-title' }, h('span', { class: `flag ${cls}` }, A.title))];
    if (st.autoFix) kids.push(h('div', { class: 'vb-autofix', role: 'alert' }, h('p', {}, st.autoFix),
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => { st.autoFix = null; renderVerdict(); } }, '知道了')));
    for (const l of A.lines) kids.push(h('p', { class: 'fine' }, l));
    if (A.cam && A.level !== 'bad') {
      const C = A.cam.C;
      kids.push(h('p', { class: 'fine' }, `鏡頭在靠近鏡頭的那條底線後方約 ${Math.max(0, -C[1] - HALF_LEN).toFixed(1)} m、離地 ${C[2].toFixed(1)} m。`));
      kids.push(h('p', { class: 'fine' }, '請看疊上去的青色線是否和地板上的線重合、黃線是否在網子上緣。'));
    }
    verdict.className = `vb-verdict ${cls}`;
    verdict.replaceChildren(...kids);
  }

  // ---------- 指標事件 ----------
  const local = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  function hitPoint(cx, cy) {
    let best = null;
    const placing = st.active && !st.points.some(p => p.id === st.active);
    const R = placing ? HIT_PX_PLACING : HIT_PX;
    for (const p of st.points) { const [x, y] = toCanvas(p.u, p.v), d = Math.hypot(x - cx, y - cy); if (d < R && (!best || d < best.d)) best = { p, d }; }
    return best?.p || null;
  }
  canvas.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    canvas.setPointerCapture?.(ev.pointerId);
    const [cx, cy] = local(ev);
    st.pointers.set(ev.pointerId, [cx, cy]);
    if (st.pointers.size === 2) {
      if (st.drag?.kind === 'place' && !st.drag.existed) st.points = st.points.filter(p => p.id !== st.drag.id);
      st.drag = null; loupe.hidden = true;
      const [a, b] = [...st.pointers.values()];
      st.pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
      draw(); return;
    }
    if (st.pointers.size > 2) return;
    const hit = st.panMode ? null : hitPoint(cx, cy);
    if (hit) {
      st.active = hit.id;
      const [x, y] = toCanvas(hit.u, hit.v);
      st.drag = { kind: 'move', id: hit.id, dx: x - cx, dy: y - cy };
      refreshDiagram(); updateHelp();
      drawLoupe(cx, cy, hit.u, hit.v);
    } else if (!st.panMode && st.active) {
      const [u, v] = toImage(cx, cy);
      const existed = st.points.some(p => p.id === st.active);
      st.drag = { kind: 'place', id: st.active, existed, prev: existed ? { ...st.points.find(p => p.id === st.active) } : null };
      setPoint(st.active, u, v);
      drawLoupe(cx, cy, u, v);
    } else st.drag = { kind: 'pan', x: cx, y: cy, ox: st.ox, oy: st.oy };
    draw();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!st.pointers.has(ev.pointerId)) return;
    const [cx, cy] = local(ev);
    st.pointers.set(ev.pointerId, [cx, cy]);
    if (st.pinch && st.pointers.size === 2) {
      const [a, b] = [...st.pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      st.ox += mx - st.pinch.mx; st.oy += my - st.pinch.my;
      zoomAt(d / (st.pinch.d || d), mx, my);
      st.pinch = { d, mx, my };
      return;
    }
    const D = st.drag;
    if (!D) return;
    if (D.kind === 'pan') { st.ox = D.ox + cx - D.x; st.oy = D.oy + cy - D.y; clampView(); draw(); return; }
    const [u, v] = toImage(cx + (D.dx || 0), cy + (D.dy || 0));
    setPoint(D.id, u, v);
    drawLoupe(cx, cy, u, v);
    // 拖曳中即時更新疊圖（只校正一次）
    if (!st.raf) st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      if (countGround(st.points) >= 4) { const c = calibrateBadminton(st.points, { width: W, height: H }); if (c.ok) st.lines = projectCourtLines(c); }
      draw();
    });
  });
  const end = (ev) => {
    st.pointers.delete(ev.pointerId);
    if (st.pinch) { if (st.pointers.size < 2) st.pinch = null; return; }
    const D = st.drag; st.drag = null; loupe.hidden = true;
    if (!D || D.kind === 'pan') { draw(); return; }
    if (D.kind === 'place' && !D.existed) { st.skip = st.skip.filter(id => id !== D.id); st.active = nextLandmark(st.points, st.skip); }
    recompute();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', (ev) => {
    st.pointers.delete(ev.pointerId);
    const D = st.drag; st.drag = null; st.pinch = null; loupe.hidden = true;
    if (D?.kind === 'place') { if (D.prev) setPoint(D.id, D.prev.u, D.prev.v); else st.points = st.points.filter(p => p.id !== D.id); }
    recompute({ quiet: true });
  });
  canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); const [cx, cy] = local(ev); zoomAt(ev.deltaY < 0 ? 1.25 : 0.8, cx, cy); }, { passive: false });
  canvas.addEventListener('keydown', (ev) => {
    const p = st.points.find(q => q.id === st.active);
    const step = ev.shiftKey ? 5 : 0.5;
    const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (m && p) { ev.preventDefault(); setPoint(p.id, p.u + m[0], p.v + m[1]); recompute(); }
    else if ((ev.key === 'Delete' || ev.key === 'Backspace') && p) { ev.preventDefault(); removePoint(p.id); }
  });
  const ro = new ResizeObserver(() => { const kRel = st.cw ? st.k / k0() : 1; st.k = 0; fit(); if (kRel > 1) st.k = k0() * kRel; clampView(); draw(); });
  ro.observe(stage);

  function setNearTeam(t) { st.nearTeam = t; buildDiagram(); refreshDiagram(); opts.onChange?.(getState()); }
  function getState() { return { points: st.points.map(p => ({ ...p })), assessment: st.assess, nearTeam: st.nearTeam, frameT: st.frameT, image: st.img }; }

  buildDiagram();
  recompute({ quiet: true });
  return {
    el, getState, setNearTeam,
    setPoints(pts) { st.points = pts.map(p => ({ ...p })); st.active = nextLandmark(st.points, st.skip); recompute(); },
    /** 原始影像座標 → 螢幕座標（測試用）。 */
    imageToClient(u, v) { const r = canvas.getBoundingClientRect(); const [x, y] = toCanvas(u, v); return [r.left + x, r.top + y]; },
    get lines() { return st.lines; },
    dispose() { ro.disconnect(); cancelAnimationFrame(st.raf); host.replaceChildren(); },
  };
}
