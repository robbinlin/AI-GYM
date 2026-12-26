// 垂直跳結果頁：數據、逐格回放、手動修正起跳格／落地格、圖表、匯出。
import { computeJumpResults, jumpsToCsv, jumpSummaryText, CONF_WORD, NOTE_TEXT } from '../core/jump-session.js';
import { footLowY } from '../core/jump.js';
import { lineChart } from './charts.js';
import { renderJumpScience } from './lift-science-view.js';
import { jumpScienceCsv } from '../core/jump-science.js';

const $ = (s, r = document) => r.querySelector(s);
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]); else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]); }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
};
const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '–');
const cm = (m, d = 1) => fx(m * 100, d);
const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];

// ---------- 逐格回放 ----------
function createJumpPlayer(root, { raw, videoUrl, getRes }) {
  const stage = root.querySelector('[data-stage]');
  const canvas = root.querySelector('canvas[data-overlay]');
  const btn = root.querySelector('[data-play]');
  const seek = root.querySelector('[data-seek]');
  const clock = root.querySelector('[data-clock]');
  const speedSel = root.querySelector('[data-speed]');
  const skel = root.querySelector('[data-toggle="skeleton"]');
  const ctx = canvas.getContext('2d');
  const frames = raw.frames, n = frames.length;
  const slow = raw.slow || 1;
  const tv = frames.map(f => f.tv ?? f.t * slow); // 影片裡的時間
  const W = raw.width, H = raw.height;
  const colors = { near: css('--coral'), far: 'rgba(255,122,89,0.45)', mark: css('--cyan'), text: css('--text'), panel: 'rgba(8,16,23,0.8)', good: css('--good') };
  let video = null, playing = false, i = 0, raf = 0, lastWall = 0, tPlay = 0, disposed = false;
  const ac = new AbortController(), on = (el, ev, fn) => el.addEventListener(ev, fn, { signal: ac.signal });

  stage.style.aspectRatio = `${W} / ${H}`;
  stage.style.maxWidth = `calc(72vh * ${(W / H).toFixed(4)})`; // 直式影片：限制寬度，畫面比例才不會被最大高度壓扁
  if (videoUrl) {
    video = document.createElement('video');
    video.src = videoUrl; video.muted = true; video.playsInline = true; video.preload = 'auto';
    video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    video.className = 'stage-video';
    stage.insertBefore(video, canvas);
    on(video, 'ended', () => { playing = false; sync(); });
    on(video, 'seeked', () => draw());
  }
  seek.min = 0; seek.max = Math.max(0, n - 1); seek.step = 1; seek.value = 0;

  const indexAtVideoTime = (x) => {
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tv[m] <= x + 1e-4) lo = m; else hi = m - 1; }
    return lo;
  };
  const jumpAt = (k) => (getRes()?.jumps || []).find(j => k >= j.iTakeoff - 1 && k <= j.iLanding + Math.max(2, Math.round(1.2 / Math.max(1e-3, (frames[n - 1].t - frames[0].t) / n)))) || null;

  function label(x, y, text, color) {
    ctx.font = '600 12px "IBM Plex Mono", monospace';
    const w = ctx.measureText(text).width + 12, cw = stage.clientWidth;
    const bx = Math.max(2, Math.min(cw - w - 2, x));
    ctx.fillStyle = colors.panel; ctx.beginPath(); ctx.roundRect(bx, y - 11, w, 22, 5); ctx.fill();
    ctx.fillStyle = color || colors.text; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(text, bx + 6, y + 0.5);
  }

  function draw() {
    const cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const s = cw / W, res = getRes();
    const fr = frames[i], j = jumpAt(i);
    if (!video) {
      ctx.fillStyle = '#0B151D'; ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(29,50,67,0.7)'; ctx.lineWidth = 1;
      for (let x = 0; x < cw; x += 36) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, ch); ctx.stroke(); }
      for (let y = 0; y < ch; y += 36) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(cw, y + 0.5); ctx.stroke(); }
    }
    // 地面線：這一跳起跳前（落地後）腳站的高度
    if (j?.groundPx) {
      // 鏡頭的位移扣掉之後才量得到地面；畫回原影片上時要把這一格的位移加回來
      const camDy = getRes()?.camera?.offsets?.[i]?.[1] ?? 0;
      const gy = ((i < j.iLanding ? j.groundPx.before : j.groundPx.after) + camDy) * s;
      ctx.strokeStyle = colors.mark; ctx.globalAlpha = 0.8; ctx.lineWidth = 1.5; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(cw, gy); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (fr?.lm && (!skel || skel.checked)) {
      const lm = fr.lm; ctx.lineCap = 'round';
      for (const [a, b] of BONES) {
        if (lm[a][3] < 0.2 || lm[b][3] < 0.2) continue;
        const far = a % 2 === 0 && b % 2 === 0;
        ctx.strokeStyle = far ? colors.far : colors.near; ctx.lineWidth = far ? 2.5 : 3.5;
        ctx.beginPath(); ctx.moveTo(lm[a][0] * s, lm[a][1] * s); ctx.lineTo(lm[b][0] * s, lm[b][1] * s); ctx.stroke();
      }
      const fy = footLowY(lm);
      if (Number.isFinite(fy)) { // 腳的最低點
        const fxm = (lm[31][0] + lm[32][0]) / 2 * s;
        ctx.strokeStyle = colors.mark; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(fxm - 16, fy * s); ctx.lineTo(fxm + 16, fy * s); ctx.stroke();
      }
    }
    // 狀態文字
    const t = res?.frames?.[i]?.t ?? fr?.t ?? 0;
    let y = 18;
    label(8, y, `第 ${i} 格 · ${t.toFixed(3)} s`); y += 26;
    if (j) {
      if (i === j.iTakeoff) { label(8, y, `第 ${j.index} 跳 起跳格（空中的第一格）`, colors.mark); y += 26; }
      else if (i === j.iLanding) { label(8, y, `第 ${j.index} 跳 落地格（著地的第一格）`, colors.mark); y += 26; }
      else if (i > j.iTakeoff && i < j.iLanding) { label(8, y, `第 ${j.index} 跳 空中`, colors.near); y += 26; }
      if (i >= j.iLanding) label(8, y, `第 ${j.index} 跳 ${cm(j.heightM)} cm`, colors.good);
    }
    clock.textContent = `${i} / ${n - 1}`;
    seek.value = i;
  }

  function goto(k, { fromVideo = false } = {}) {
    i = Math.max(0, Math.min(n - 1, Math.round(k)));
    if (video && !fromVideo) { try { video.currentTime = tv[i] + 0.002; } catch { /* 還沒準備好 */ } }
    draw();
  }
  function sync() { btn.textContent = playing ? '暫停' : '播放'; }
  function tick(now) {
    if (disposed || !playing) return;
    if (video) {
      goto(indexAtVideoTime(video.currentTime), { fromVideo: true });
      if (video.ended || i >= n - 1) { playing = false; sync(); return; }
    } else {
      const rate = parseFloat(speedSel.value) || 1;
      tPlay += ((now - lastWall) / 1000) * rate; lastWall = now;
      let k = i; while (k < n - 1 && frames[k + 1].t <= tPlay) k++;
      goto(k);
      if (k >= n - 1) { playing = false; sync(); return; }
    }
    raf = requestAnimationFrame(tick);
  }
  function play() {
    if (i >= n - 1) goto(0);
    playing = true; sync();
    if (video) { video.playbackRate = parseFloat(speedSel.value) || 1; video.play().catch(() => { playing = false; sync(); }); }
    else { tPlay = frames[i].t; lastWall = performance.now(); }
    raf = requestAnimationFrame(tick);
  }
  function pause() { playing = false; sync(); cancelAnimationFrame(raf); if (video) video.pause(); }

  on(btn, 'click', () => (playing ? pause() : play()));
  on(seek, 'input', () => { pause(); goto(+seek.value); });
  on(speedSel, 'change', () => { if (video) video.playbackRate = parseFloat(speedSel.value) || 1; });
  if (skel) on(skel, 'change', draw);
  for (const b of root.querySelectorAll('[data-step]')) on(b, 'click', () => { pause(); goto(i + (+b.dataset.step)); });
  const ro = new ResizeObserver(() => draw()); ro.observe(stage);
  sync(); draw();
  return {
    goto: (k) => { pause(); goto(k); },
    gotoTime: (t) => { const fs = getRes()?.frames || frames; let k = 0; while (k < n - 1 && fs[k + 1].t <= t) k++; pause(); goto(k); },
    redraw: draw,
    get index() { return i; },
    dispose() { disposed = true; pause(); ac.abort(); ro.disconnect(); if (video) { video.removeAttribute('src'); video.load(); video.remove(); } },
  };
}

// ---------- 結果頁 ----------
export function createJumpView({ raw, videoUrl = null, demo = false, getDownloads = () => null, recordingFile = null, bodyMassKg = () => null, onBodyMass = null }) {
  const st = { res: null, overrides: new Map(), timeFactor: 1, sel: null, chart: null, sci: null };
  const player = createJumpPlayer($('#jp-player'), { raw, videoUrl, getRes: () => st.res });

  function compute() {
    st.res = computeJumpResults(raw, { timeFactor: st.timeFactor, overrides: [...st.overrides.entries()].map(([index, o]) => ({ index, ...o })) });
    return st.res;
  }

  function renderNotices(res) {
    const box = $('#jp-notices'); box.textContent = '';
    if (demo) box.append(h('div', { class: 'notice info' }, h('b', { text: '這是模擬資料，不是真人影片' }), '用簡化的人體模型產生 3 下反向動作跳（60 fps），用來示範結果頁長什麼樣子。'));
    if (!res.ok) { box.append(h('div', { class: 'notice bad' }, res.error)); return; }
    for (const p of res.problems) {
      const el = h('div', { class: 'notice' + (p.level === 'bad' ? ' bad' : p.level === 'info' ? ' info' : '') }, p.text);
      if (p.action?.type === 'timeFactor') el.append(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small primary', 'data-jp-refactor': p.action.factor, text: p.action.label, onclick: () => { st.timeFactor = p.action.factor; st.overrides.clear(); st.sel = null; render(); } })));
      box.append(el);
    }
    if (st.timeFactor !== 1) box.append(h('div', { class: 'notice info' }, `目前是用調整後的影片速度（原設定的 ${st.timeFactor} 倍）計算的。`, h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: '改回原本的設定', onclick: () => { st.timeFactor = 1; st.overrides.clear(); st.sel = null; render(); } }))));
  }

  function renderTiles(res) {
    const tiles = $('#jp-tiles'); tiles.textContent = '';
    const tile = (k, v, unit, note, cls = '') => tiles.append(h('div', { class: 'tile ' + cls }, h('div', { class: 'k', text: k }), h('div', { class: 'v' }, v, unit ? h('small', { text: unit }) : null), note ? h('div', { class: 'n' }, note) : null));
    if (!res.ok || !res.jumps.length) { tile('跳躍次數', '0', '跳', '沒有偵測到跳躍'); return; }
    const s = res.summary, best = res.jumps[s.bestIndex - 1];
    tile(s.count > 1 ? '最高的一跳' : '跳躍高度', cm(best.heightM), 'cm', `${s.count > 1 ? `第 ${best.index} 跳 · ` : ''}±${cm(best.heightErrM)} cm`, 'accent');
    if (s.count > 1) tile('平均高度', cm(s.meanM), 'cm', `共 ${s.count} 跳，標準差 ${cm(s.sdM)} cm`);
    else tile('跳躍次數', '1', '跳', '');
    tile('滯空時間', fx(best.flightS, 3), 's', `起跳速度 ${fx(best.vTakeoff, 2)} m/s`);
    if (best.cm) tile('下蹲深度', cm(best.cm.depthM, 0), 'cm', `動作時間 ${fx(best.cm.timeToTakeoffS, 2)} s · RSImod ${fx(best.cm.rsiMod, 2)}`);
    if (s.rsiCount) tile('RSI（連續跳）', fx(s.meanRsi, 2), '', `平均觸地 ${fx(s.meanContactS, 3)} s，${s.rsiCount} 跳`);
    const low = res.jumps.filter(j => j.confidence === 'low').length, med = res.jumps.filter(j => j.confidence === 'medium').length;
    const tone = low ? 'bad' : med ? 'warn' : 'good';
    tile('可信度', low ? '低' : med ? '中' : '高', '', h('span', { class: 'flag ' + tone, text: low ? `${low} 跳需要逐格確認` : med ? `影片 ${res.quality.fps.toFixed(0)} fps，時間解析度有限` : '離地與落地都很清楚' }));
  }

  function renderChips(res) {
    const chips = $('#jp-chips'); chips.textContent = '';
    if (!res.ok) return;
    if (st.sel == null || !res.jumps.some(j => j.index === st.sel)) st.sel = res.summary.bestIndex ?? null;
    for (const j of res.jumps) {
      chips.append(h('button', { type: 'button', class: 'chip' + (j.index === st.sel ? ' on' : '') + (j.index === res.summary.bestIndex ? ' best' : ''), 'data-jump': j.index, 'aria-pressed': j.index === st.sel ? 'true' : 'false', onclick: () => { st.sel = j.index; renderChips(st.res); renderAdjust(st.res); player.goto(j.iTakeoff); } },
        h('span', { class: 'dot ' + (j.confidence === 'low' ? 'bad' : j.confidence === 'medium' ? 'warn' : '') }), h('b', { text: `第 ${j.index} 跳` }), `${cm(j.heightM)} cm`));
    }
  }

  function renderAdjust(res) {
    const box = $('#jp-adjust'); box.textContent = '';
    const j = res.ok ? res.jumps.find(x => x.index === st.sel) : null;
    box.hidden = !j;
    if (!j) return;
    const set = (dTo, dLand) => {
      const iTakeoff = j.iTakeoff + dTo, iLanding = j.iLanding + dLand;
      if (iTakeoff < 1 || iLanding > raw.frames.length - 1 || iLanding - iTakeoff < 2) return;
      st.overrides.set(j.index, { iTakeoff, iLanding });
      render();
      player.goto(dTo ? iTakeoff : iLanding);
    };
    const row = (name, idx, what, d) => h('div', { class: 'jp-row' },
      h('span', { class: 'jp-name' }, h('b', { text: name }), h('span', { class: 'mono', text: `第 ${idx} 格` })),
      h('button', { type: 'button', class: 'btn small', 'data-jp-adj': `${what}-1`, text: '◀ 提早一格', onclick: () => set(...d(-1)) }),
      h('button', { type: 'button', class: 'btn small', 'data-jp-adj': `${what}+1`, text: '延後一格 ▶', onclick: () => set(...d(1)) }),
      h('button', { type: 'button', class: 'btn small ghost', 'data-jp-see': what, text: '看這一格', onclick: () => player.goto(idx) }));
    box.append(...[
      h('h3', { text: `第 ${j.index} 跳：逐格確認` }),
      row('起跳格', j.iTakeoff, 'takeoff', d => [d, 0]),
      row('落地格', j.iLanding, 'landing', d => [0, d]),
      h('p', { class: 'jp-sum mono', id: 'jp-adjust-sum', text: `滯空 ${fx(j.flightS, 3)} s → ${cm(j.heightM)} cm（${j.manual ? '手動指定' : '自動'}）` }),
      j.manual ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'jp-adjust-reset', text: '還原成自動結果', onclick: () => { st.overrides.delete(j.index); render(); } })) : null,
      h('p', { class: 'fine', text: '用「上一格／下一格」看影片：起跳格是雙腳都離開地面的第一格，落地格是腳碰到地面的第一格。和畫面不符時在這裡修正；被你改動的那一邊，時刻取相鄰兩格的中間。' }),
    ].filter(Boolean));
  }

  function renderTable(res) {
    const table = $('#jp-table'); table.textContent = '';
    const note = $('#jp-table-note'); note.textContent = '';
    if (!res.ok || !res.jumps.length) { $('#jp-card-table').hidden = true; return; }
    $('#jp-card-table').hidden = false;
    const hasCm = res.jumps.some(j => j.cm), hasRsi = res.jumps.some(j => j.rsi != null);
    const cols = [
      ['跳', j => String(j.index)],
      ['高度 cm', j => cm(j.heightM)],
      ['± cm', j => cm(j.heightErrM)],
      ['滯空 s', j => fx(j.flightS, 3)],
      ['起跳速度 m/s', j => fx(j.vTakeoff, 2)],
      ...(hasCm ? [['下蹲 cm', j => (j.cm ? cm(j.cm.depthM, 0) : '–')], ['動作時間 s', j => (j.cm ? fx(j.cm.timeToTakeoffS, 2) : '–')], ['RSImod', j => (j.cm ? fx(j.cm.rsiMod, 2) : '–')]] : []),
      ...(hasRsi ? [['觸地 s', j => (j.contactS != null ? fx(j.contactS, 3) : '–')], ['RSI', j => (j.rsi != null ? fx(j.rsi, 2) : '–')]] : []),
      ['可信度', j => CONF_WORD[j.confidence]],
      ['備註', j => [j.manual ? '手動' : '', ...j.notes.map(k => NOTE_TEXT[k] || k), j.afterDrop ? '落下後起跳' : ''].filter(Boolean).join('、') || '–'],
    ];
    table.append(h('thead', {}, h('tr', {}, cols.map(c => h('th', { text: c[0] })))));
    table.append(h('tbody', {}, res.jumps.map(j => h('tr', { class: j.index === res.summary.bestIndex ? 'best' : '' }, cols.map(c => h('td', { text: c[1](j) }))))));
    const bits = ['高度由滯空時間換算；「±」只反映影格與關節點抖動造成的時間誤差。'];
    if (hasCm) bits.push('RSImod = 高度（m）÷ 動作時間（s）。');
    if (hasRsi) bits.push('RSI = 高度（m）÷ 觸地時間（s），只有連續跳或落下後的那一跳才有。');
    note.textContent = bits.join('');
  }

  function renderChart(res) {
    const host = $('#jp-chart'); host.textContent = '';
    $('#jp-card-chart').hidden = !res.ok;
    if (!res.ok) return;
    const S = res.jump.series, step = Math.max(1, Math.ceil(S.t.length / 1500));
    const pick = a => a.filter((_, k) => k % step === 0);
    const t = pick(S.t);
    st.chart = lineChart(host, {
      height: 220,
      series: [{ name: '腳離地', color: css('--coral'), x: t, y: pick(S.footM).map(v => v * 100), width: 2 }, { name: '髖部', color: css('--cyan'), x: t, y: pick(S.hipM).map(v => v * 100), width: 2 }],
      bands: res.jumps.map(j => ({ x0: j.tTakeoff, x1: j.tLanding, label: String(j.index) })),
      zeroLine: true, unit: 'cm', xLabel: '秒', fmt: v => v.toFixed(0), onPick: x => player.gotoTime(x),
    });
  }

  function renderInfo(res) {
    const kv = $('#jp-info-kv'); kv.textContent = '';
    if (!res.ok) return;
    const add = (k, v) => kv.append(h('dt', { text: k }), h('dd', { text: v }));
    const q = res.quality;
    const rc = res.recording;
    if (rc) add('來源', `這裡錄的影片：相機 ${rc.camFps ? fx(rc.camFps, 0) : '?'} 格／秒、${rc.width}×${rc.height}，錄了 ${fx(rc.seconds, 1)} 秒${rc.mime ? `（${rc.mime.split(';')[0]}）` : ''}`);
    add('分析幀率', `${fx(q.fps, 1)} fps（真實時間）${q.declaredSlow !== 1 ? `，影片速度 ${q.declaredSlow} 倍已換算` : ''}`);
    add('影格', `${q.frames} 格，${(q.posePct * 100).toFixed(0)}% 抓到人`);
    add('離地門檻', `${fx(q.thrPx, 1)} 像素（約 ${cm(q.thrPx * res.jump.scale.mPerPx)} cm）`);
    add('關節點抖動', `${fx(q.sigmaPx, 2)} 像素`);
    if (res.jump.gravity.known) add('重力檢查', `滯空中量到 ${fx(res.jump.gravity.gMeasured, 1)} m/s²（應為 9.8；用身高換算，容許 ±40%）`);
    if (res.view) add('拍攝角度', `偏離正側面約 ${fx(res.view.yawDeg, 0)}°（高度只看時間，不受角度影響）`);
    if (q.msPerFrame) add('運算', `每格 ${fx(q.msPerFrame, 0)} ms${q.delegate ? `（${q.delegate}）` : ''}`);
    if (res.jump.rejected.length) add('沒有列入', res.jump.rejected.map(r => ({ cut: '影片頭尾沒拍完整', occluded: '人被擋住或沒抓到', low: '離地太低', short: '滯空太短', long: '滯空太長', no_rise: '身體沒有上升' }[r.reason] || r.reason) + `@${fx(r.t, 1)}s`).join('、'));
  }

  // 運科數據（docs/SPORTS_SCIENCE_SPEC.md B.2）：第一次用到時建立卡片，放在「每一跳的數據」後面
  function renderScience(res) {
    let card = $('#jp-card-science');
    if (!card) {
      card = h('div', { class: 'card lift-sci-card', id: 'jp-card-science' }, h('div', { class: 'card-head' }, h('h2', { text: '運科數據' }), h('span', { class: 'sub', text: '估計值，點「公式」看算法' })), h('div', { class: 'lift-sci-body' }));
      $('#jp-card-table').after(card);
    }
    card.hidden = !res.ok || !res.jumps.length;
    st.sci = null;
    if (card.hidden) return;
    st.sci = renderJumpScience(card.querySelector('.lift-sci-body'), { res, bodyMassKg: bodyMassKg(), onBodyMass: onBodyMass ? (kg) => { onBodyMass(kg); renderScience(st.res); renderExport(st.res); } : null });
  }

  function renderExport(res) {
    $('#jp-card-export').hidden = !res.ok || !res.jumps.length;
    if (!res.ok) return;
    const csv = jumpsToCsv(res, { science: st.sci?.ok ? jumpScienceCsv(st.sci) : null }), text = jumpSummaryText(res);
    const csvBox = $('#jp-csv-text'), csvMsg = $('#jp-csv-msg'), sumBox = $('#jp-summary-text'), sumMsg = $('#jp-summary-msg');
    csvBox.value = csv; csvBox.hidden = true; csvMsg.hidden = true; sumBox.value = text; sumBox.hidden = true; sumMsg.hidden = true;
    $('#jp-btn-csv').onclick = async () => {
      const filename = `motionlab_jump_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.csv`;
      const showText = (msg) => { csvBox.hidden = false; csvMsg.textContent = msg; csvMsg.hidden = false; };
      try {
        const dl = getDownloads();
        if (dl) { await dl.save({ filename, data: '﻿' + csv }); return; }
        if (window.claude?.use) { showText('這個檢視環境不能直接存檔，請複製下面的文字貼到試算表。'); return; }
        const a = h('a', { href: URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })), download: filename });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      } catch (e) { if (e?.code !== 'declined') showText('沒有存成檔案，請複製下面的文字貼到試算表。'); }
    };
    // 這裡錄的影片只在記憶體裡：想留著就要自己存
    const vbtn = $('#jp-btn-video');
    const canSave = !!(recordingFile && videoUrl) && !window.claude?.use;
    vbtn.hidden = !canSave;
    if (canSave) { vbtn.href = videoUrl; vbtn.download = recordingFile.name; }
    $('#jp-btn-csv-show').onclick = () => { csvBox.hidden = !csvBox.hidden; if (!csvBox.hidden) { csvBox.focus(); csvBox.select(); } };
    $('#jp-btn-summary').onclick = async () => {
      sumBox.hidden = false; sumMsg.hidden = false;
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch { /* 這個環境不能直接複製 */ }
      sumMsg.textContent = copied ? '已複製，可以直接貼到通訊軟體。' : '這個環境不能直接複製，請長按下面的文字全選後複製。';
      if (!copied) { sumBox.focus(); sumBox.select(); }
    };
  }

  function render() {
    const res = compute();
    renderNotices(res);
    renderTiles(res);
    $('#jp-player-sub').textContent = res.ok ? `${res.quality.fps.toFixed(0)} fps${videoUrl ? '' : ' · 模擬資料'}` : '';
    renderChips(res);
    renderAdjust(res);
    renderTable(res);
    renderScience(res);
    renderChart(res);
    renderInfo(res);
    renderExport(res);
    player.redraw();
  }

  render();
  const first = st.res.ok && st.res.jumps.find(j => j.index === st.sel);
  if (first) player.goto(first.iTakeoff);
  return {
    get res() { return st.res; },
    get state() { return st; },
    player,
    dispose() { player.dispose(); $('#jp-chart').textContent = ''; const sc = $('#jp-card-science .lift-sci-body'); if (sc) sc.textContent = ''; },
  };
}
