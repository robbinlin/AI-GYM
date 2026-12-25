// 分析前的確認（規格 2.2）：「這是要分析的人嗎？」（可以點另一個人）、起身行走的兩個標記點、引體向上的單槓高度線。
// 畫面 view-fitness-confirm；每一步回傳 Promise，按「取消」時 reject(AbortError)。
import { h } from './shared/dom.js';
import { pickPoints } from './shared/point-picker.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
const abortErr = () => new DOMException('使用者取消了', 'AbortError');
const css = (n, fb) => { try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb; } catch { return fb; } };

export function createConfirmView(ctx) {
  const title = h('h2', { id: 'fitness-confirm-title', text: '確認' });
  const help = h('p', { class: 'help', id: 'fitness-confirm-help' });
  const body = h('div', { class: 'fitness-confirm-body', id: 'fitness-confirm-body' });
  const el = h('section', { id: 'view-fitness-confirm' }, h('div', { class: 'card fitness-card' }, title, help, body));
  ctx.registerView('fitness-confirm', el);

  function stageCanvas(frame) {
    const W = frame.width, H = frame.height;
    const canvas = h('canvas', { class: 'fitness-confirm-canvas', width: W, height: H });
    const wrap = h('div', { class: 'fitness-confirm-stage' }, canvas);
    wrap.style.aspectRatio = `${W} / ${H}`;
    return { canvas, wrap, g: canvas.getContext('2d'), W, H };
  }
  function drawSkeleton(g, lm, color) {
    if (!lm) return;
    g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = color;
    for (const [a, b] of BONES) { if (lm[a][3] < 0.3 || lm[b][3] < 0.3) continue; g.beginPath(); g.moveTo(lm[a][0], lm[a][1]); g.lineTo(lm[b][0], lm[b][1]); g.stroke(); }
    g.fillStyle = '#fff';
    for (const j of [0, 11, 12, 23, 24, 25, 26, 27, 28]) { if (lm[j][3] < 0.3) continue; g.beginPath(); g.arc(lm[j][0], lm[j][1], 3.5, 0, Math.PI * 2); g.fill(); }
  }

  /** 這是要分析的人嗎？回傳 { pick: null | { x, y } }。 */
  function person(frame, lm) {
    return new Promise((resolve, reject) => {
      ctx.show('fitness-confirm');
      title.textContent = '這是要分析的人嗎？';
      help.textContent = lm ? '第一格畫面裡找到的人畫上了骨架。是同一個人就按「是，開始分析」；不是的話，點一下畫面上要分析的人。' : '第一格畫面裡沒有找到人。請點一下畫面上要分析的人，或直接開始（之後的畫面裡找到人也可以）。';
      body.textContent = '';
      const s = stageCanvas(frame);
      let pick = null;
      const draw = () => {
        s.g.drawImage(frame, 0, 0, s.W, s.H);
        if (!pick) drawSkeleton(s.g, lm, css('--coral', '#FF7A59'));
        if (pick) { s.g.strokeStyle = css('--cyan', '#5FE3F0'); s.g.lineWidth = 3; s.g.beginPath(); s.g.arc(pick.x, pick.y, 16, 0, Math.PI * 2); s.g.stroke(); s.g.beginPath(); s.g.moveTo(pick.x - 8, pick.y); s.g.lineTo(pick.x + 8, pick.y); s.g.moveTo(pick.x, pick.y - 8); s.g.lineTo(pick.x, pick.y + 8); s.g.stroke(); }
      };
      s.canvas.addEventListener('pointerdown', (e) => {
        const r = s.canvas.getBoundingClientRect();
        pick = { x: (e.clientX - r.left) * s.W / r.width, y: (e.clientY - r.top) * s.H / r.height };
        btnYes.textContent = '用我點的人分析';
        state.textContent = '已選擇你點的人。分析時會從這個位置開始追蹤。';
        draw();
      });
      const state = h('p', { class: 'fine', role: 'status', id: 'fitness-confirm-state' });
      const btnYes = h('button', { type: 'button', class: 'btn primary', id: 'fitness-confirm-yes', onclick: () => resolve({ pick }) }, lm ? '是，開始分析' : '開始分析');
      const btnReset = h('button', { type: 'button', class: 'btn', onclick: () => { pick = null; btnYes.textContent = lm ? '是，開始分析' : '開始分析'; state.textContent = ''; draw(); } }, '用自動找到的人');
      const btnCancel = h('button', { type: 'button', class: 'btn ghost', id: 'fitness-confirm-cancel', onclick: () => reject(abortErr()) }, '取消');
      body.append(s.wrap, state, h('div', { class: 'actions' }, btnYes, btnReset, btnCancel));
      draw();
    });
  }

  /** 起身行走的兩個標記點：回傳 [{x,y},{x,y}] 或 null（沒有標記，只計時）。 */
  function markers(frame, L, initial) {
    ctx.show('fitness-confirm');
    title.textContent = '點兩個地面標記';
    help.textContent = `請依序點「椅子前緣的地面」與「${L} 公尺標記」（地上的膠帶或標記）。按住可以拖曳微調。沒有標記的話，按「沒有標記，只計時」：只給總時間，標示「距離未驗證」。`;
    body.textContent = '';
    const host = h('div', { class: 'fitness-ppick' });
    const ac = new AbortController();
    let skipped = false;
    const btnSkip = h('button', { type: 'button', class: 'btn', id: 'fitness-markers-skip', onclick: () => { skipped = true; ac.abort(); } }, '沒有標記，只計時');
    body.append(host, h('div', { class: 'actions' }, btnSkip));
    return pickPoints(host, frame, { labels: ['椅子前緣的地面', `${L} 公尺標記`], min: 2, max: 2, signal: ac.signal, doneLabel: '用這兩點', initial: initial || [] })
      .catch((e) => { if (skipped) return null; throw e; });
  }

  /** 引體向上的單槓高度：可上下拖曳的水平線。回傳 barY（分析解析度）。 */
  function bar(frame, barY, lm) {
    return new Promise((resolve, reject) => {
      ctx.show('fitness-confirm');
      title.textContent = '確認單槓的高度';
      help.textContent = '青色的線是從手腕位置自動估的單槓高度。不對的話，上下拖曳這條線（或用下面的按鈕微調）到單槓上緣。下巴高過這條線才算有效。';
      body.textContent = '';
      const s = stageCanvas(frame);
      let y = barY, drag = false;
      const draw = () => {
        s.g.drawImage(frame, 0, 0, s.W, s.H);
        drawSkeleton(s.g, lm, 'rgba(255,122,89,0.8)');
        s.g.strokeStyle = css('--cyan', '#5FE3F0'); s.g.lineWidth = 3; s.g.setLineDash([10, 6]);
        s.g.beginPath(); s.g.moveTo(0, y); s.g.lineTo(s.W, y); s.g.stroke(); s.g.setLineDash([]);
        s.g.fillStyle = 'rgba(8,16,23,0.8)'; s.g.fillRect(8, y - 26, 96, 22); s.g.fillStyle = '#fff'; s.g.font = '600 14px system-ui, sans-serif'; s.g.fillText('單槓', 16, y - 10);
        readout.textContent = `單槓的線在畫面高度 ${(y / s.H * 100).toFixed(1)}% 的位置。`;
      };
      const toY = (e) => { const r = s.canvas.getBoundingClientRect(); return Math.max(0, Math.min(s.H, (e.clientY - r.top) * s.H / r.height)); };
      s.canvas.addEventListener('pointerdown', (e) => { drag = true; y = toY(e); try { s.canvas.setPointerCapture(e.pointerId); } catch { /* 合成事件 */ } e.preventDefault(); draw(); });
      s.canvas.addEventListener('pointermove', (e) => { if (drag) { y = toY(e); draw(); } });
      s.canvas.addEventListener('pointerup', () => { drag = false; });
      const readout = h('p', { class: 'fine', role: 'status', id: 'fitness-bar-readout' });
      const nudge = (d) => { y = Math.max(0, Math.min(s.H, y + d)); draw(); };
      body.append(s.wrap, readout,
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn small', 'aria-label': '單槓的線往上', onclick: () => nudge(-2) }, '▲ 往上'),
          h('button', { type: 'button', class: 'btn small', 'aria-label': '單槓的線往下', onclick: () => nudge(2) }, '▼ 往下'),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => { y = barY; draw(); } }, '回到自動估的位置')),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn primary', id: 'fitness-bar-ok', onclick: () => resolve({ barY: y, adjusted: Math.abs(y - barY) > 0.5 }) }, '用這條線'),
          h('button', { type: 'button', class: 'btn ghost', onclick: () => reject(abortErr()) }, '取消')));
      draw();
    });
  }
  return { person, markers, bar, el };
}
