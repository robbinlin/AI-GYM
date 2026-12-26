// 匹克球自動分析：校正球場（docs/SPORTS_SCIENCE_SPEC.md C.2）。在影片的一格上點球場的地標（四角、非截擊區線與邊線的交點、
// 中線與底線及非截擊區線的交點、網柱），核心（js/sports/pickleball/auto-analyze.js 的 AUTO.assess）算出相機並用白話判定能不能用。
// 點標反了（左右、近遠）會自動對調並說明。DOM 一律用 h()；樣式是行內樣式（顏色用設計變數）——css/pickleball.css 和軟式網球那一份
// 必須只差前綴（tests/unit/pickleball-kit.test.mjs），這一輪不加樣式。
import { h } from './shared/dom.js';
import { AUTO } from '../sports/pickleball/auto-analyze.js';
import { landmarks, HALF_W, HALF_LEN, KITCHEN, POST_OUT } from '../sports/pickleball/court.js';

const LM = landmarks();
const NAME = Object.fromEntries(LM.map(l => [l.id, l.name]));
const LEVEL_COLOR = { good: 'var(--green, #4caf7d)', ok: 'var(--cyan, #2fafc0)', poor: 'var(--amber, #e0a93b)', bad: 'var(--red, #e0453a)', none: 'var(--muted, #8aa)' };

/** 示意圖（俯視，近端在下）：目前要點的地標亮起來。 */
function schematic(sel, placed) {
  const W = 120, H = 230, sx = (x) => W / 2 + x / (HALF_W + 0.6) * (W / 2 - 6), sy = (y) => H / 2 - y / (HALF_LEN + 0.4) * (H / 2 - 6);
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, a) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const s = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': '地標的位置示意圖（近端在下）' });
  s.append(el('rect', { x: sx(-HALF_W), y: sy(HALF_LEN), width: sx(HALF_W) - sx(-HALF_W), height: sy(-HALF_LEN) - sy(HALF_LEN), fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 }));
  for (const y of [-KITCHEN, KITCHEN]) s.append(el('line', { x1: sx(-HALF_W), x2: sx(HALF_W), y1: sy(y), y2: sy(y), stroke: 'currentColor', 'stroke-width': 1 }));
  s.append(el('rect', { x: sx(-HALF_W), y: sy(KITCHEN), width: sx(HALF_W) - sx(-HALF_W), height: sy(-KITCHEN) - sy(KITCHEN), fill: 'currentColor', opacity: 0.12 }));
  s.append(el('line', { x1: sx(0), x2: sx(0), y1: sy(KITCHEN), y2: sy(HALF_LEN), stroke: 'currentColor', 'stroke-width': 1 }));
  s.append(el('line', { x1: sx(0), x2: sx(0), y1: sy(-KITCHEN), y2: sy(-HALF_LEN), stroke: 'currentColor', 'stroke-width': 1 }));
  s.append(el('line', { x1: sx(-HALF_W - POST_OUT), x2: sx(HALF_W + POST_OUT), y1: sy(0), y2: sy(0), stroke: 'currentColor', 'stroke-dasharray': '3 2' }));
  for (const l of LM) {
    const on = l.id === sel, done = placed.has(l.id);
    const dx = l.kind === 'net' ? 7 : 0;
    s.append(el('circle', { cx: sx(l.p[0]) + (l.p[0] < 0 ? -dx : dx), cy: sy(l.p[1]) - (l.kind === 'net' ? 7 : 0), r: on ? 5 : 3, fill: on ? 'var(--amber, #e0a93b)' : done ? 'var(--cyan, #2fafc0)' : 'transparent', stroke: 'currentColor', 'stroke-width': 1 }));
  }
  s.append(el('text', { x: W / 2, y: H - 1, 'text-anchor': 'middle', 'font-size': 9, fill: 'currentColor' }, ));
  s.lastChild.textContent = '鏡頭這一側（近端）';
  return s;
}

/**
 * host：放校正畫面的元素。o：{ image（canvas，一格影片）, width, height, points, nearTeam, onChange(state) }。
 * 回傳 { getState, setPoints(points), setNearTeam(t), dispose }。state：{ points, nearTeam, assessment }。
 */
export function createCalibUI(host, o) {
  const W = o.width, H = o.height;
  let points = (o.points || []).filter(p => NAME[p.id]).map(p => ({ ...p }));
  let nearTeam = o.nearTeam === 'Opp' ? 'Opp' : 'Us';
  let sel = LM.find(l => !points.some(p => p.id === l.id))?.id || LM[0].id;
  let assessment = null, relabelMsg = '';
  const cv = h('canvas', { width: W, height: H, id: 'pickleball-calib-canvas', style: { width: '100%', height: 'auto', display: 'block', touchAction: 'none', cursor: 'crosshair', borderRadius: '8px' }, 'aria-label': '校正用的畫面：點目前選的地標的位置' });
  const loupe = h('canvas', { width: 140, height: 140, style: { position: 'absolute', right: '6px', top: '6px', width: '140px', height: '140px', border: '2px solid var(--amber, #e0a93b)', borderRadius: '50%', pointerEvents: 'none', display: 'none', background: '#000' } });
  const stage = h('div', { style: { position: 'relative', maxWidth: '100%' } }, cv, loupe);
  const list = h('div', { id: 'pickleball-calib-list', role: 'group', 'aria-label': '地標', style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
  const sch = h('div', { style: { color: 'var(--muted, #9ab)', flex: '0 0 auto' } });
  const verdict = h('div', { id: 'pickleball-calib-verdict', 'aria-live': 'polite', style: { padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--line, #345)' } });
  const nearSel = h('select', { id: 'pickleball-calib-near', onchange: (e) => { nearTeam = e.target.value; emit(); } },
    h('option', { value: 'Us' }, '我方在近端（靠鏡頭）'), h('option', { value: 'Opp' }, '對方在近端（靠鏡頭）'));
  nearSel.value = nearTeam;
  host.textContent = '';
  host.append(h('div', { style: { display: 'grid', gap: '10px' } },
    h('p', { class: 'fine' }, '在畫面上依序點出球場的地標：先選下面的名稱（或照順序），再點畫面上的那個位置；點錯可以拖曳調整。點在線的正中間（球場尺寸量到線的外緣，差約 2.5 cm，在這個精度下沒有影響）。至少 4 個地面點，點越多越準。看不到的點可以跳過。'),
    stage,
    h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' } }, sch, h('div', { style: { flex: '1 1 220px', display: 'grid', gap: '8px' } }, list,
      h('div', { class: 'transport wrap' },
        h('button', { type: 'button', class: 'btn small ghost', id: 'pickleball-calib-del', onclick: () => { points = points.filter(p => p.id !== sel); emit(); } }, '刪除這個點'),
        h('button', { type: 'button', class: 'btn small ghost', id: 'pickleball-calib-clear', onclick: () => { points = []; sel = LM[0].id; emit(); } }, '全部清除')),
      h('label', { class: 'field' }, h('span', {}, '哪一隊靠近鏡頭'), nearSel))),
    verdict));

  // ---------- 畫 ----------
  const g = cv.getContext('2d');
  function draw() {
    g.drawImage(o.image, 0, 0, W, H);
    const cam = assessment?.cam;
    const lw = Math.max(1.5, W / 640);
    if (cam) {
      g.lineWidth = lw; g.setLineDash([]);
      for (const s of AUTO.projectLines(cam, 4)) { g.strokeStyle = s.kind === 'net' ? 'rgba(255,220,120,0.85)' : 'rgba(80,230,255,0.85)'; g.beginPath(); g.moveTo(s.a[0], s.a[1]); g.lineTo(s.b[0], s.b[1]); g.stroke(); }
    }
    const r = Math.max(5, W / 200);
    for (const p of points) {
      g.beginPath(); g.arc(p.u, p.v, r, 0, Math.PI * 2);
      g.fillStyle = p.id === sel ? 'rgba(224,169,59,0.95)' : 'rgba(47,175,192,0.9)'; g.fill();
      g.lineWidth = lw; g.strokeStyle = '#000'; g.stroke();
    }
  }
  function drawList() {
    list.textContent = '';
    for (const l of LM) {
      const done = points.some(p => p.id === l.id);
      list.append(h('button', { type: 'button', class: `btn small ${l.id === sel ? 'primary' : done ? '' : 'ghost'}`, 'data-lm': l.id, 'aria-pressed': l.id === sel ? 'true' : 'false', onclick: () => { sel = l.id; emit(false); } }, `${done ? '✓ ' : ''}${l.name}`));
    }
    sch.textContent = '';
    sch.append(schematic(sel, new Set(points.map(p => p.id))));
  }
  function assess() {
    relabelMsg = '';
    assessment = AUTO.assess(points, { width: W, height: H });
    if (assessment.relabeled && assessment.fixedPoints) {
      // 點標反了：換成核心建議的對應（之後的點用新的名稱）
      points = assessment.fixedPoints.map(p => ({ ...p }));
      relabelMsg = assessment.lines[0];
      assessment = AUTO.assess(points, { width: W, height: H });
    }
  }
  function drawVerdict() {
    const a = assessment;
    verdict.textContent = '';
    verdict.style.borderColor = LEVEL_COLOR[a?.level] || 'var(--line, #345)';
    verdict.dataset.level = a?.level || 'none';
    verdict.append(h('b', {}, a?.title || '還沒有點'), ...(relabelMsg ? [h('p', { class: 'fine', id: 'pickleball-calib-relabel' }, relabelMsg)] : []), ...(a?.lines || []).map(t => h('p', { class: 'fine' }, t)));
  }
  function emit(reassess = true) {
    if (reassess) assess();
    draw(); drawList(); drawVerdict();
    o.onChange?.(getState());
  }
  const getState = () => ({ points: points.map(p => ({ ...p })), nearTeam, assessment, image: o.image, width: W, height: H });

  // ---------- 點與拖曳 ----------
  const toImg = (e) => { const b = cv.getBoundingClientRect(); return { u: (e.clientX - b.left) / b.width * W, v: (e.clientY - b.top) / b.height * H, k: W / b.width }; };
  let drag = null;
  const showLoupe = (u, v) => {
    const lg = loupe.getContext('2d'), z = 3, s = 140 / z;
    lg.imageSmoothingEnabled = false;
    lg.drawImage(cv, u - s / 2, v - s / 2, s, s, 0, 0, 140, 140);
    lg.strokeStyle = '#fff'; lg.lineWidth = 1; lg.beginPath(); lg.moveTo(70, 60); lg.lineTo(70, 80); lg.moveTo(60, 70); lg.lineTo(80, 70); lg.stroke();
    loupe.style.display = 'block';
  };
  cv.addEventListener('pointerdown', (e) => {
    const q = toImg(e);
    const near = points.map(p => ({ p, d: Math.hypot(p.u - q.u, p.v - q.v) })).sort((a, b) => a.d - b.d)[0];
    cv.setPointerCapture(e.pointerId);
    if (near && near.d < 14 * q.k) { drag = near.p; sel = drag.id; }
    else { points = points.filter(p => p.id !== sel); drag = { id: sel, u: q.u, v: q.v }; points.push(drag); }
    drag.u = Math.max(0, Math.min(W, drag.u)); drag.v = Math.max(0, Math.min(H, drag.v));
    draw(); showLoupe(drag.u, drag.v);
  });
  cv.addEventListener('pointermove', (e) => { if (!drag) return; const q = toImg(e); drag.u = Math.max(0, Math.min(W, q.u)); drag.v = Math.max(0, Math.min(H, q.v)); draw(); showLoupe(drag.u, drag.v); });
  const up = () => {
    if (!drag) return;
    loupe.style.display = 'none';
    const placed = drag.id;
    drag = null;
    // 放好一個點：自動跳到下一個還沒點的地標
    const next = LM.slice(LM.findIndex(l => l.id === placed) + 1).find(l => !points.some(p => p.id === l.id)) || LM.find(l => !points.some(p => p.id === l.id));
    if (next) sel = next.id;
    emit();
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);

  emit();
  return {
    getState,
    /** 測試用：直接給整組點。 */
    setPoints(pts) { points = pts.filter(p => NAME[p.id]).map(p => ({ id: p.id, u: p.u, v: p.v })); emit(); },
    setNearTeam(t) { nearTeam = t === 'Opp' ? 'Opp' : 'Us'; nearSel.value = nearTeam; emit(false); },
    dispose() { host.textContent = ''; },
  };
}
