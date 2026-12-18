// 球場校正介面：在一張靜止畫面上點出地標。
// - 畫面可以縮放、拖曳（觸控：兩指縮放／移動；滑鼠：滾輪縮放），放點或拖點時有放大鏡。
// - 旁邊的示意圖畫出全部 12 個地標：先點圖上的地標（或由程式依序自動選下一個），再點它在畫面上的位置。
//   示意圖的方向和畫面一致（下方＝靠近鏡頭），所以不需要分辨「左右」的名稱。
// - 有 4 個地面點以後立刻校正，把整個球場模型（場線、進攻線、網頂、網柱、標誌桿）疊回畫面，並用白話說明準不準。
import { NET_HEIGHT, HALF_LEN, HALF_WID, RELABELINGS } from '../sports/volleyball/court.js';
import { project, calibrate } from '../sports/volleyball/calib.js';
import { DIAGRAM_LAYOUTS, CLICK_ORDER, diagramPoints, nextLandmark, swapSides, assessCalibration, cameraSide, projectCourt, remainingLandmarks, countGround } from '../sports/volleyball/ui-calib.js';
import { h, svg, fmtTime } from './volleyball-dom.js';
import { volleyballLooksLikeBadminton } from '../sports/badminton/auto/court.js';

const HIT_PX = 22;          // 點中既有的點：螢幕上 22 px 內
const HIT_PX_PLACING = 8;   // 正在放新點時的判定範圍
const LOUPE = 132, LOUPE_ZOOM = 4;
const LINE_COLOR = { line: '#5FE3F0', net: '#FFC857', antenna: '#FF4D6D', post: '#DCE8EE' };

/** 依示意圖的位置描述一個地標（不用左右的名稱，用「圖上／畫面上的位置」）。 */
function describe(id, layout) {
  const D = diagramPoints(layout).find(p => p.id === id);
  if (!D) return id;
  const [x, y] = [D.p[0], D.p[1]];
  if (D.kind === 'net') return `網子上緣和標誌桿的交點（畫面${D.dx < 0 ? '左' : '右'}側那支）`;
  if (layout === 'side') {
    const col = { '-9': '左邊端線', '-3': '左邊進攻線', 0: '中線（網子正下方）', 3: '右邊進攻線', 9: '右邊端線' }[String(x)];
    return `${y < 0 ? '靠近鏡頭的邊線' : '遠處的邊線'}和${col}的交點`;
  }
  const row = { '-9': '靠近鏡頭的端線', '-3': '靠近鏡頭的進攻線', 0: '中線（網子正下方）', 3: '遠處的進攻線', 9: '遠處的端線' }[String(x)];
  return `${row}和${D.dx < 0 ? '左' : '右'}邊邊線的交點`;
}

/**
 * host：放介面的元素。opts：
 *   image：畫面（canvas，原始解析度）；width、height：原始解析度
 *   netHeight；points：初始點 [{id,u,v}]；layout：'endline'|'side'
 *   frame：{ t0, t1, t, load(t) → Promise<canvas> }（可選，讓使用者換一格畫面）
 *   onChange({ points, assessment, layout })
 * 回傳 { getState, setPoints, setLayout, dispose, imageToClient, el }。
 */
export function createCalibUI(host, opts) {
  const W = opts.width, H = opts.height, netHeight = opts.netHeight ?? NET_HEIGHT.men;
  const st = {
    points: (opts.points || []).map(p => ({ ...p })), layout: opts.layout || 'endline', active: null, img: opts.image,
    k: 0, ox: 0, oy: 0, cw: 0, ch: 0, panMode: false, drag: null, pointers: new Map(), pinch: null, assess: null, lines: [], skip: [], raf: 0,
  };
  st.active = nextLandmark(st.points, st.layout);

  // ---------- DOM ----------
  const help = h('p', { class: 'vb-calib-help', role: 'status', 'aria-live': 'polite' });
  const layoutSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '鏡頭在哪裡' },
    ...Object.entries(DIAGRAM_LAYOUTS).map(([k, L]) => h('button', { type: 'button', class: 'btn small', 'data-layout': k, onclick: () => setLayout(k) }, L.name)));
  const canvas = h('canvas', { class: 'vb-calib-canvas', tabindex: '0', 'aria-label': '校正畫面：點一下放置目前選取的地標' });
  const loupe = h('canvas', { class: 'vb-loupe', width: LOUPE, height: LOUPE, hidden: true, 'aria-hidden': 'true' });
  const stage = h('div', { class: 'vb-calib-stage' }, canvas, loupe);
  const zoomBtns = h('div', { class: 'seg', role: 'group', 'aria-label': '縮放' },
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'in', 'aria-label': '放大畫面', onclick: () => zoomBy(1.5) }, '＋ 放大'),
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'out', 'aria-label': '縮小畫面', onclick: () => zoomBy(1 / 1.5) }, '－ 縮小'),
    h('button', { type: 'button', class: 'btn small', 'data-zoom': 'reset', onclick: () => { st.k = 0; fit(); draw(); } }, '整個畫面'));
  const panBtn = h('button', { type: 'button', class: 'btn small toggle', 'aria-pressed': 'false', id: 'vb-calib-pan', onclick: () => { st.panMode = !st.panMode; panBtn.setAttribute('aria-pressed', String(st.panMode)); updateHelp(); } }, '拖曳移動畫面');
  const delBtn = h('button', { type: 'button', class: 'btn small', id: 'vb-calib-del', onclick: () => removePoint(st.active) }, '刪除這個點');
  const skipBtn = h('button', { type: 'button', class: 'btn small', id: 'vb-calib-skip', onclick: () => skipActive() }, '看不到，跳過');
  const swapBtn = h('button', { type: 'button', class: 'btn small', id: 'vb-calib-swap', onclick: () => { st.points = swapSides(st.points); if (st.active && /[+-]$/.test(st.active)) st.active = swapSides([{ id: st.active }])[0].id; st.justSwapped = true; recompute(); } }, '左右對調');
  const clearBtn = h('button', { type: 'button', class: 'btn small ghost', id: 'vb-calib-clear', onclick: () => { if (st.points.length && !confirmClear()) return; st.points = []; st.skip = []; st.active = nextLandmark(st.points, st.layout); recompute(); } }, '全部清除');
  const tools = h('div', { class: 'transport wrap vb-calib-tools' }, zoomBtns, panBtn, delBtn, skipBtn, swapBtn, clearBtn);
  let frameRow = null, frameInput = null, frameClock = null;
  if (opts.frame) {
    frameInput = h('input', { type: 'range', min: opts.frame.t0, max: opts.frame.t1, step: 0.04, value: opts.frame.t, 'aria-label': '換一格畫面' });
    frameClock = h('span', { class: 'mono clock' }, fmtTime(opts.frame.t));
    frameRow = h('div', { class: 'transport vb-calib-frame' }, h('span', { class: 'fine', text: '換一格看得清楚地板的畫面' }), frameInput, frameClock);
    let busy = false, want = null;
    const load = async (t) => {
      if (busy) { want = t; return; }
      busy = true;
      try { const c = await opts.frame.load(t); if (c) { st.img = c; draw(); } } catch (e) { console.error(e); }
      busy = false;
      if (want != null) { const w = want; want = null; load(w); }
    };
    frameInput.addEventListener('input', () => { const t = +frameInput.value; frameClock.textContent = fmtTime(t); load(t); });
  }
  const diagram = h('div', { class: 'vb-diagram', role: 'group', 'aria-label': '球場示意圖：點一個地標，再到畫面上點它的位置' });
  const diagramNote = h('p', { class: 'fine vb-diagram-note' });
  const verdict = h('div', { class: 'vb-verdict', role: 'status', 'aria-live': 'polite' });
  const side = h('div', { class: 'vb-calib-side' }, h('h3', { text: '球場示意圖' }), layoutSeg, diagram, diagramNote, verdict);
  const el = h('div', { class: 'vb-calib' }, help, h('div', { class: 'vb-calib-grid' }, h('div', { class: 'vb-calib-main' }, stage, tools, frameRow), side));
  host.replaceChildren(el);
  const ctx = canvas.getContext('2d');
  const lctx = loupe.getContext('2d');
  stage.style.aspectRatio = `${W} / ${H}`;
  stage.style.maxWidth = `calc(70vh * ${W / H})`;

  function confirmClear() { return typeof window.confirm !== 'function' || window.confirm('要清除全部已經點好的點嗎？'); }

  // ---------- 示意圖 ----------
  let diagBtns = new Map();
  function buildDiagram() {
    const L = DIAGRAM_LAYOUTS[st.layout];
    const pad = 2.8;                                    // 公尺：網頂點畫在邊線外面，留邊
    const padT = st.layout === 'endline' ? 1.2 : pad;   // 端線機位上方沒有東西，少留一點
    const padB = st.layout === 'endline' ? pad : 4.8;   // 邊線機位：下方的網頂點和「鏡頭這一側」要錯開
    const [sw, sh] = L.span, vw = sw + 2 * pad, vh = sh + padB + padT, top0 = sh / 2 + padT;
    const s = svg('svg', { viewBox: `${-vw / 2} ${-top0} ${vw} ${vh}`, class: 'vb-diagram-svg', 'aria-hidden': 'true' });
    const P = (x, y) => { const [dx, dy] = L.toDiagram(x, y); return [dx, -dy]; };
    const line = (a, b, cls) => { const [x1, y1] = P(...a), [x2, y2] = P(...b); s.append(svg('line', { x1, y1, x2, y2, class: cls })); };
    const [c0, c1] = [P(-HALF_LEN, -HALF_WID), P(HALF_LEN, HALF_WID)];
    s.append(svg('rect', { x: Math.min(c0[0], c1[0]), y: Math.min(c0[1], c1[1]), width: Math.abs(c1[0] - c0[0]), height: Math.abs(c1[1] - c0[1]), class: 'court' }));
    // 兩個半場的底色（A／B）
    for (const [sx, cls] of [[-1, 'half-a'], [1, 'half-b']]) {
      const a = P(0, -HALF_WID), b = P(sx * HALF_LEN, HALF_WID);
      s.append(svg('rect', { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]), class: cls }));
    }
    for (const x of [-3, 3]) line([x, -HALF_WID], [x, HALF_WID], 'attack');
    line([0, -HALF_WID - 1], [0, HALF_WID + 1], 'net');
    for (const [x, t] of [[-6, 'A'], [6, 'B']]) { const [px, py] = P(x, 0); s.append(svg('text', { x: px, y: py, class: 'team-label' }, `${t} 隊`)); }
    const camAt = st.layout === 'endline' ? P(-HALF_LEN - 1.9, 0) : P(0, -HALF_WID - 3.9);
    s.append(svg('text', { x: camAt[0], y: camAt[1], class: 'cam-label' }, '▼ 鏡頭這一側'));
    diagram.replaceChildren(s);
    diagBtns = new Map();
    for (const D of diagramPoints(st.layout, netHeight)) {
      let [dx, dy] = [D.dx, D.dy];
      if (D.kind === 'net') { if (st.layout === 'endline') dx += Math.sign(dx) * 1.9; else dy += Math.sign(dy) * 1.9; }
      const b = h('button', { type: 'button', class: `vb-lm ${D.kind}`, 'data-lm': D.id, 'aria-label': describe(D.id, st.layout), style: { left: `${(dx + vw / 2) / vw * 100}%`, top: `${(-dy + top0) / vh * 100}%` }, onclick: () => selectLandmark(D.id) },
        h('span', { class: 'mk', 'aria-hidden': 'true' }));
      diagram.append(b);
      diagBtns.set(D.id, b);
    }
    diagram.style.aspectRatio = `${vw} / ${vh}`;
    for (const b of layoutSeg.children) b.classList.toggle('on', b.dataset.layout === st.layout);
    diagramNote.textContent = `${L.near}。照圖上的位置點，不要管名稱裡的左右。▲ 是網頂點（標誌桿和網子上緣的交點），可提升球的高度準確度。`;
  }
  function refreshDiagram() {
    const placed = new Set(st.points.map(p => p.id));
    const rem = new Map(remainingLandmarks(st.points, st.assess?.cam || null, { width: W, height: H, netHeight }).map(r => [r.id, r]));
    for (const [id, b] of diagBtns) {
      b.classList.toggle('placed', placed.has(id));
      b.classList.toggle('active', id === st.active);
      const r = rem.get(id);
      b.classList.toggle('outside', !!r && r.inImage === false);
      b.classList.toggle('skipped', st.skip.includes(id) && !placed.has(id));
      b.title = describe(id, st.layout) + (placed.has(id) ? '（已放）' : r ? `（${r.why}）` : '');
      b.setAttribute('aria-pressed', String(id === st.active));
    }
  }

  // ---------- 畫面 ----------
  function fit() {
    // 畫布貼齊舞台的內框（不含邊框），座標換算以畫布實際大小為準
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
    // 有選取的點就以它為中心，否則以畫面中心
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
    // 誤差向量：點擊位置 → 模型投影位置（看出哪個點點錯）
    const cam = st.assess?.cam;
    if (cam) {
      g.lineWidth = lw * 1.2; g.strokeStyle = '#FFC857';
      for (const p of st.points) {
        const D = diagramPoints(st.layout, netHeight).find(d => d.id === p.id);
        const q = D && project(cam, D.p);
        if (q && Math.hypot(q[0] - p.u, q[1] - p.v) * st.k > 3) { g.beginPath(); g.moveTo(p.u, p.v); g.lineTo(q[0], q[1]); g.stroke(); }
      }
    }
    // 點
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const order = CLICK_ORDER[st.layout];
    for (const p of st.points) {
      const [x, y] = toCanvas(p.u, p.v), on = p.id === st.active, net = p.id.startsWith('net');
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(5,9,13,0.85)'; g.beginPath(); g.arc(x, y, on ? 10 : 8, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = on ? '#FF7A59' : net ? '#FFC857' : '#7BE0A8'; g.lineWidth = on ? 2.5 : 2;
      g.beginPath(); g.arc(x, y, on ? 10 : 8, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke();
      const label = String(order.indexOf(p.id) + 1);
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
    g.beginPath(); g.moveTo(LOUPE / 2, LOUPE / 2 - 14); g.lineTo(LOUPE / 2, LOUPE / 2 - 4); g.moveTo(LOUPE / 2, LOUPE / 2 + 4); g.lineTo(LOUPE / 2, LOUPE / 2 + 14);
    g.moveTo(LOUPE / 2 - 14, LOUPE / 2); g.lineTo(LOUPE / 2 - 4, LOUPE / 2); g.moveTo(LOUPE / 2 + 4, LOUPE / 2); g.lineTo(LOUPE / 2 + 14, LOUPE / 2); g.stroke();
  }

  // ---------- 點與校正 ----------
  function setPoint(id, u, v) {
    u = Math.max(0, Math.min(W, u)); v = Math.max(0, Math.min(H, v));
    const i = st.points.findIndex(p => p.id === id);
    if (i >= 0) st.points[i] = { id, u, v }; else st.points.push({ id, u, v });
  }
  function removePoint(id) {
    if (!id) return;
    st.points = st.points.filter(p => p.id !== id);
    recompute();
  }
  function skipActive() {
    if (!st.active) return;
    if (!st.skip.includes(st.active)) st.skip.push(st.active);
    st.active = nextLandmark(st.points, st.layout, st.skip);
    refreshDiagram(); updateHelp(); draw();
  }
  function selectLandmark(id, { reveal = true } = {}) {
    st.active = id; refreshDiagram(); updateHelp(); draw();
    // 手機上示意圖在畫面下方：選了地標後把影像捲回可見，才能接著點位置
    if (reveal) { const r = stage.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) stage.scrollIntoView({ block: r.height > window.innerHeight ? 'start' : 'nearest' }); }
  }
  function recompute({ quiet = false } = {}) {
    st.assess = assessCalibration(st.points, { width: W, height: H, netHeight });
    // 自動對調的說明一直留著（使用者可能正在點下一個點），直到按「知道了」、手動對調、清除或校正變成不能用
    if (st.justSwapped || !st.points.length || st.assess.level === 'bad') st.autoFix = null;
    // 核心發現點標反而自動換標：把畫面上的點也換成改好的標記（示意圖、儲存與匯出都用改好的點），並說明
    if (st.assess.fixedPoints) {
      const name = st.assess.relabeled;
      st.autoFix = st.justSwapped && name === 'mirrorY' ? '對調之後反而對不上（鏡頭會跑到地板下），已經自動改回原來的左右。' : st.assess.lines[0];
      st.autoFixName = name;
      st.points = st.assess.fixedPoints;
      if (st.active && RELABELINGS[name]) st.active = RELABELINGS[name](st.active);
      st.assess = assessCalibration(st.points, { width: W, height: H, netHeight });
      st.assess.lines = st.assess.lines.filter(l => l !== st.autoFix);
    }
    st.justSwapped = false;
    st.lines = st.assess.cam ? projectCourt(st.assess.cam, netHeight) : [];
    refreshDiagram(); updateHelp(); renderVerdict(); draw();
    if (!quiet) opts.onChange?.(getState());
  }
  function updateHelp() {
    const nG = countGround(st.points);
    const a = st.active;
    let t;
    if (st.panMode) t = '拖曳畫面可以移動；再按一次「拖曳移動畫面」回到放點。';
    else if (a) {
      const placed = st.points.some(p => p.id === a);
      t = `${placed ? '要調整：' : '請點：'}示意圖上閃爍的點──${describe(a, st.layout)}。${placed ? '在畫面上拖曳它，或直接點新的位置。' : '在畫面上點它的位置（按住可以看放大鏡、拖曳微調）。'}`;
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
    if (st.autoFix) kids.push(h('div', { class: 'vb-autofix', role: 'alert' }, h('p', { text: st.autoFix }),
      h('button', { type: 'button', class: 'btn small ghost', id: 'vb-autofix-ok', onclick: () => { st.autoFix = null; renderVerdict(); } }, '知道了')));
    for (const l of A.lines) kids.push(h('p', { class: 'fine', text: l }));
    // 同一組點換成羽球場對得好很多（不論排球的校正判定如何）：提醒改用羽球
    if (st.points.length >= 5) { let bd = null; try { bd = volleyballLooksLikeBadminton(st.points, { width: W, height: H, netHeight }); } catch { bd = null; } if (bd?.badmintonFits) kids.push(h('p', { class: 'fine vb-bd-hint', text: '這看起來是羽球場，請改用羽球的自動分析。' })); }
    if (A.cam && A.level !== 'bad') kids.push(h('p', { class: 'fine', text: cameraSide(A.cam).text }));
    if (A.cam) {
      const rem = remainingLandmarks(st.points, A.cam, { width: W, height: H, netHeight }).filter(r => r.inImage);
      if (rem.length) kids.push(h('p', { class: 'fine', text: `畫面裡還有 ${rem.length} 個點沒放（示意圖上的空心點），補上會更準；畫面外的（虛線）可以略過。` }));
      kids.push(h('p', { class: 'fine', text: '請看疊上去的青色線是否和地板上的線重合、黃線是否在網子上緣。' }));
    }
    verdict.className = `vb-verdict ${cls}`;
    verdict.replaceChildren(...kids);
  }

  // ---------- 指標事件 ----------
  const local = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  function hitPoint(cx, cy) {
    let best = null;
    // 正要放新的點時，只有幾乎點在既有點上才算「拖曳既有點」，避免遠處擠在一起的點被誤移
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
      // 兩指：取消正在進行的單指動作，改成縮放／移動
      if (st.drag?.kind === 'place' && !st.drag.existed) st.points = st.points.filter(p => p.id !== st.drag.id);
      st.drag = null; loupe.hidden = true;
      const [a, b] = [...st.pointers.values()];
      st.pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
      draw();
      return;
    }
    if (st.pointers.size > 2) return;
    const hit = st.panMode ? null : hitPoint(cx, cy);
    if (hit) {
      st.active = hit.id;
      const [x, y] = toCanvas(hit.u, hit.v);
      st.drag = { kind: 'move', id: hit.id, dx: x - cx, dy: y - cy, moved: false };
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
    D.moved = true;
    setPoint(D.id, u, v);
    drawLoupe(cx, cy, u, v);
    // 拖曳中即時更新疊圖（只校正一次，不做左右對調的比較）
    if (!st.raf) st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      if (countGround(st.points) >= 4) { const c = calibrate(st.points, { width: W, height: H, netHeight }); if (c.ok) st.lines = projectCourt(c, netHeight); }
      draw();
    });
  });
  const end = (ev) => {
    st.pointers.delete(ev.pointerId);
    if (st.pinch) { if (st.pointers.size < 2) st.pinch = null; return; }
    const D = st.drag; st.drag = null; loupe.hidden = true;
    if (!D || D.kind === 'pan') { draw(); return; }
    if (D.kind === 'place' && !D.existed) {
      st.skip = st.skip.filter(id => id !== D.id);
      st.active = nextLandmark(st.points, st.layout, st.skip);
    }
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
    const step = (ev.shiftKey ? 5 : 0.5);
    const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (m && p) { ev.preventDefault(); setPoint(p.id, p.u + m[0], p.v + m[1]); recompute(); }
    else if ((ev.key === 'Delete' || ev.key === 'Backspace') && p) { ev.preventDefault(); removePoint(p.id); }
  });
  const ro = new ResizeObserver(() => { const kRel = st.cw ? st.k / k0() : 1; st.k = 0; fit(); if (kRel > 1) st.k = k0() * kRel; clampView(); draw(); });
  ro.observe(stage);

  function setLayout(k) {
    st.layout = k;
    if (!st.points.some(p => p.id === st.active)) st.active = nextLandmark(st.points, st.layout, st.skip);
    buildDiagram(); refreshDiagram(); updateHelp(); draw();
  }
  function getState() { return { points: st.points.map(p => ({ ...p })), assessment: st.assess, layout: st.layout, autoFix: st.autoFix, relabeled: st.autoFix ? st.autoFixName : null }; }

  buildDiagram();
  recompute({ quiet: true });
  return {
    el, getState,
    setPoints(pts) { st.points = pts.map(p => ({ ...p })); st.active = nextLandmark(st.points, st.layout, st.skip); recompute(); },
    setLayout,
    /** 原始影像座標 → 螢幕座標（測試用）。 */
    imageToClient(u, v) { const r = canvas.getBoundingClientRect(); const [x, y] = toCanvas(u, v); return [r.left + x, r.top + y]; },
    get lines() { return st.lines; },
    dispose() { ro.disconnect(); cancelAnimationFrame(st.raf); host.replaceChildren(); },
  };
}
