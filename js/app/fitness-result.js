// 體能檢測的結果頁（規格 2.3）：大數字＋信心、影片回放與時間軸刻度、每一下的清單（可手動改判）、計時類的起訖標記、
// 資料品質、存到紀錄／下載 CSV／複製摘要文字。畫面 view-fitness-result；DOM 一律用 h()。
import { h } from './shared/dom.js';
import { createPosePlayer } from './shared/pose-player.js';
import { saveFile } from './shared/share.js';
import { applyEdits, emptyEdits, repKey, addRepAt } from '../sports/fitness/edit.js';
import { TEST_NAME, REASON_TEXT, FLAG_TEXT, STOP_TEXT, keyValuesText, resultCsv, summaryText } from '../sports/fitness/records.js';
import { CONF_TEXT, VIEW_NAME, idxAt } from '../sports/fitness/common.js';
import { NOTES, ATTEMPT_EXPLAIN, NOTES_NUMBERS } from '../sports/fitness/text.js';
import { GATES } from '../sports/fitness/gates.js';
import { createPushupExtras, renderPushupScience } from './fitness-science-view.js';

const css = (n, fb) => { try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb; } catch { return fb; } };
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');
const COUNT = new Set(['sts30', 'pushup', 'pullup']);

/**
 * deps：{ history, onSaved(), reanalyze(extraOpts) → 新的自動結果（sts30 拖曳起點時用） }
 */
export function createResultView(ctx, deps) {
  const el = h('section', { id: 'view-fitness-result' });
  ctx.registerView('fitness-result', el);
  let S = null, player = null, unTime = null, extras = null;

  const gate = () => GATES[S.test] || { level: 'full' };
  const numbersOnly = () => gate().level === 'numbers';
  const times = () => S.frames.map(f => f.t);
  const fps = () => S.auto.quality?.fps || 30;

  function show(o) {
    destroy();
    S = { ...o, edits: o.edits || emptyEdits(), saved: null, msg: '' };
    S.frames = o.raw.frames;
    S.view = applyEdits(S.auto, S.edits);
    ctx.show('fitness-result');
    build();
  }
  function recompute() {
    S.view = applyEdits(S.auto, S.edits);
    S.saved = null;
    renderHead(); renderTimeline(); renderTiming(); renderList(); renderActions(); renderScience();
    player?.redraw?.();
  }

  // ---------- 版面 ----------
  const parts = {};
  function build() {
    el.textContent = '';
    parts.head = h('div', { class: 'card fitness-card fitness-head', id: 'fitness-head' });
    parts.playerHost = h('div', { class: 'fitness-player', id: 'fitness-player' });
    parts.timeline = h('div', { class: 'fitness-tl', id: 'fitness-timeline', role: 'group', 'aria-label': '時間軸：每一下一個刻度' });
    parts.timing = h('div', { class: 'fitness-timing', id: 'fitness-timing' });
    parts.addBtn = COUNT.has(S.test) ? h('button', { type: 'button', class: 'btn small', id: 'fitness-add', onclick: addHere }, '在目前時間新增一下') : null;
    parts.list = h('div', { class: 'card fitness-card', id: 'fitness-list' });
    parts.quality = h('div', { class: 'card fitness-card', id: 'fitness-quality' });
    parts.actions = h('div', { class: 'card fitness-card', id: 'fitness-actions' });
    // 伏地挺身（docs/SPORTS_SCIENCE_SPEC.md A.5、B.7）：計數環、60 秒倒數、節奏條、節奏與時間的數據
    parts.extras = S.test === 'pushup' ? h('div', { class: 'fitness-extras', id: 'fitness-extras' }) : null;
    parts.science = S.test === 'pushup' ? h('div', { class: 'card fitness-card', id: 'fitness-science' }) : null;
    el.append(parts.head,
      h('div', { class: 'card fitness-card' }, h('h2', { text: S.demo ? '回放（模擬資料，沒有影片）' : '影片回放' }), parts.playerHost, parts.timeline, parts.timing, parts.addBtn ? h('div', { class: 'actions' }, parts.addBtn) : null, parts.extras),
      parts.list, parts.science, parts.quality, parts.actions, notesCard());
    player = createPosePlayer(parts.playerHost, { videoUrl: S.raw.url || null, width: S.raw.width, height: S.raw.height, frames: S.frames, slow: S.raw.slow || 1, draw: overlay, label: '回放' });
    if (parts.extras) extras = createPushupExtras(parts.extras, { view: S.view, frames: S.frames, fps: fps(), seek: (t) => player.seek(t) });
    unTime = player.onTime(() => { markCurrent(); extras?.setTime(player.time); });
    renderHead(); renderTimeline(); renderTiming(); renderList(); renderQuality(); renderActions(); renderScience();
    extras?.setTime(player.time);
  }

  // ---------- 大數字 ----------
  function renderHead() {
    const v = S.view, hl = v.headline, p = parts.head;
    p.textContent = '';
    p.append(h('p', { class: 'eyebrow', text: TEST_NAME[S.test] + (S.demo ? '・模擬資料' : '') }));
    if (!hl) {
      p.append(h('p', { class: 'notice bad', id: 'fitness-refused', role: 'alert', text: v.refused?.text || '沒有結果。' }));
      if (v.reps?.length && COUNT.has(S.test)) p.append(h('p', { class: 'fine', text: `下面列出偵測到的 ${v.reps.filter(r => !r.deleted).length} 下，供參考。` }));
      return;
    }
    let value = hl.value, label = hl.label, unit = hl.unit;
    const count = COUNT.has(S.test);
    if (count && numbersOnly() && !hl.attemptsOnly) { value = hl.attempts; label = '嘗試次數'; }
    const num = h('p', { class: 'fitness-big', id: 'fitness-headline' }, h('span', { class: 'fitness-big-num', 'data-value': String(value), text: hl.atLeast ? `≥ ${value}` : String(value) }), h('span', { class: 'fitness-big-unit', text: unit }));
    const meta = h('p', { class: 'fitness-head-meta' },
      h('span', { class: 'fitness-head-label', text: label }),
      count && !hl.attemptsOnly && !numbersOnly() ? h('span', { class: 'fitness-attempts', id: 'fitness-attempts', text: `共嘗試 ${hl.attempts} 次` }) : null,
      h('span', { class: `chip fitness-conf fitness-conf-${v.conf}`, id: 'fitness-conf', text: `信心${CONF_TEXT[v.conf]}` }),
      v.edited ? h('span', { class: 'chip fitness-edited', id: 'fitness-edited', text: '已手動修改' }) : null);
    p.append(num, meta);
    // 自動分析被拒絕、數字是使用者手動補的：拒絕的原因照樣留著（審查第一輪 5）
    if (hl.manual) p.append(h('p', { class: 'notice info', id: 'fitness-manual-note', text: `這是你手動補上的次數，不是自動分析的結果。自動分析沒有給數字的原因：${v.refused?.text || '—'}` }));
    if (v.edited && v.autoHeadline) p.append(h('p', { class: 'fine', id: 'fitness-auto', text: `自動判斷的結果：${v.autoHeadline.atLeast ? '≥ ' : ''}${count && numbersOnly() ? v.autoHeadline.attempts : v.autoHeadline.value} ${v.autoHeadline.unit}` }));
    if (hl.note) p.append(h('p', { class: 'fine', text: hl.note }));
    if (S.test === 'tug' || S.test === 'sls') p.append(h('p', { class: 'fine', text: `格與格之間不內插：±${f2(1 / fps())} 秒。${numbersOnly() ? '±1 秒，請拖曳起訖點確認。' : ''}` }));
    if (count && numbersOnly()) p.append(h('p', { class: 'notice info', text: '這個測驗目前只顯示嘗試次數：每一下有沒有做到位，還沒有通過真實影片的驗證，所以不判定。這不是測驗成績，請不要拿去和常模表比較；可以看影片自己確認每一下。' }));
    if (S.test === 'sts30' && !gate().window30) p.append(h('p', { class: 'notice info', id: 'fitness-window-note', text: '30 秒窗的起點與「最後一下」的規則尚未用真實影片驗證（公開影片裡拍滿 30 秒的不夠多），請拖曳起點確認。' }));
    p.append(h('p', { class: 'fitness-explain', id: 'fitness-explain', text: (count && numbersOnly() && ATTEMPT_EXPLAIN[S.test]) || v.explain || '' }));
    if (v.refused && hl && !hl.manual) p.append(h('p', { class: 'notice bad', text: v.refused.text }));
  }

  // ---------- 回放的疊圖 ----------
  function overlay(g, fi, t, s) {
    const v = S.view;
    g.font = '600 13px "Noto Sans TC", system-ui, sans-serif';
    const tag = (text, x, y, color) => { const w = g.measureText(text).width + 12; g.fillStyle = 'rgba(8,16,23,0.82)'; g.fillRect(x, y, w, 22); g.fillStyle = color || '#fff'; g.fillText(text, x + 6, y + 15); };
    if (S.test === 'pullup' && Number.isFinite(v.bar?.barY)) { g.strokeStyle = css('--cyan', '#5FE3F0'); g.lineWidth = 2; g.setLineDash([8, 5]); g.beginPath(); g.moveTo(0, v.bar.barY * s); g.lineTo(S.raw.width * s, v.bar.barY * s); g.stroke(); g.setLineDash([]); }
    if (S.test === 'tug' && v.settings?.markers) { g.fillStyle = css('--cyan', '#5FE3F0'); for (const m of v.settings.markers) { g.beginPath(); g.arc(m.x * s, m.y * s, 6, 0, Math.PI * 2); g.fill(); } }
    const r = (v.reps || []).find(x => !x.deleted && t >= x.tStart - 0.05 && t <= (x.tEnd ?? x.tStop ?? x.tStart) + 0.05);
    if (r && S.test !== 'sls') tag(`第 ${r.index} 下${numbersOnly() || r.valid === null ? '' : r.valid ? '・有效' : '・無效'}`, 8, 8, numbersOnly() || r.valid === null ? '#fff' : r.valid ? css('--good', '#7BE0A8') : css('--coral', '#FF7A59'));
    if (S.test === 'sls' && r) tag(`站立 ${f1(Math.min(t, r.tStop) - r.tStart)} 秒`, 8, 8);
    if ((S.test === 'sts30' || S.test === 'tug') && v.timing) { const el2 = t - v.timing.tStart; if (el2 >= 0 && t <= v.timing.tStop) tag(`計時 ${f1(el2)} 秒`, 8, 34, css('--cyan', '#5FE3F0')); }
    if (S.test === 'tug' && v.phases?.length) { const ph = v.phases.find(p => t >= p.t0 && t < p.t1); if (ph && !numbersOnly()) tag(ph.name, 8, 60); }
  }

  // ---------- 時間軸 ----------
  function tRange() { const fr = S.frames; return [fr[0]?.t ?? 0, Math.max((fr[0]?.t ?? 0) + 0.1, fr[fr.length - 1]?.t ?? 1)]; }
  const pct = (t) => { const [a, b] = tRange(); return `${Math.max(0, Math.min(100, (t - a) / (b - a) * 100))}%`; };
  function renderTimeline() {
    const tl = parts.timeline, v = S.view;
    tl.textContent = '';
    tl.append(h('div', { class: 'fitness-tl-track' }));
    if (v.timing && Number.isFinite(v.timing.tStart) && Number.isFinite(v.timing.tStop)) {
      const band = h('div', { class: 'fitness-tl-band', 'aria-hidden': 'true' });
      band.style.left = pct(v.timing.tStart); band.style.width = `calc(${pct(v.timing.tStop)} - ${pct(v.timing.tStart)})`;
      tl.append(band);
    }
    if (S.test === 'tug' && !numbersOnly()) for (const p of v.phases || []) { const b = h('div', { class: 'fitness-tl-phase', title: p.name }); b.style.left = pct(p.t0); tl.append(b); }
    const color = (r) => (numbersOnly() || r.valid === null ? 'n' : r.valid ? 'v' : 'x');
    for (const r of v.reps || []) {
      if (r.deleted) continue;
      const t = S.test === 'sls' ? r.tStart : (r.tPeak ?? r.tStart);
      const label = S.test === 'sls' ? `第 ${r.index} 次，${f1(r.hold)} 秒` : [`第 ${r.index} 下`, r.valid === null || numbersOnly() ? '' : r.valid ? '有效' : '無效', `${f2(t)} 秒`].filter(Boolean).join('，');
      const b = h('button', { type: 'button', class: `fitness-tick fitness-tick-${color(r)}${r.inWindow === false ? ' out' : ''}`, 'data-fitness-tick': String(repKey(r)), 'data-state': color(r), 'aria-label': label, title: label, onclick: () => player.seek(t) });
      b.style.left = pct(t);
      tl.append(b);
    }
    // 計時類的起訖標記（可拖曳）
    if (v.timing && ['sts30', 'tug', 'sls'].includes(S.test) && Number.isFinite(v.timing.tStart)) {
      const line = (t) => { const l = h('span', { class: 'fitness-tl-line', 'aria-hidden': 'true' }); l.style.left = pct(t); return l; };
      tl.append(line(v.timing.tStart), line(v.timing.tStop), marker('start', v.timing.tStart));
      if (S.test !== 'sts30') tl.append(marker('stop', v.timing.tStop));
      else { const m = h('span', { class: 'fitness-tl-marker fixed', 'data-fitness-marker': 'stop', 'aria-hidden': 'true' }); m.style.left = pct(v.timing.tStop); tl.append(m); }
    }
    tl.append(h('span', { class: 'fitness-tl-now', id: 'fitness-tl-now', 'aria-hidden': 'true' }));
    markCurrent();
  }
  function marker(which, t) {
    const m = h('button', { type: 'button', class: `fitness-tl-marker ${which}`, 'data-fitness-marker': which, 'aria-label': `${which === 'start' ? '起點' : '終點'} ${f2(t)} 秒，拖曳或用方向鍵調整` });
    m.style.left = pct(t);
    let drag = null;
    const tAt = (e) => { const r = parts.timeline.getBoundingClientRect(); const [a, b] = tRange(); return a + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (b - a); };
    m.addEventListener('pointerdown', (e) => { drag = { id: e.pointerId, t }; try { m.setPointerCapture(e.pointerId); } catch { /* 合成事件 */ } e.preventDefault(); });
    m.addEventListener('pointermove', (e) => { if (!drag) return; drag.t = snap(tAt(e)); m.style.left = pct(drag.t); const ln = parts.timeline.querySelectorAll('.fitness-tl-line')[which === 'start' ? 0 : 1]; if (ln) ln.style.left = pct(drag.t); player.seek(drag.t); });
    const end = () => { if (!drag) return; const nt = drag.t; drag = null; setTiming(which, nt); };
    m.addEventListener('pointerup', end); m.addEventListener('pointercancel', end);
    m.addEventListener('keydown', (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!d) return; e.preventDefault(); nudge(which, d); });
    return m;
  }
  function markCurrent() {
    const now = parts.timeline?.querySelector('#fitness-tl-now');
    if (now && player) now.style.left = pct(player.time);
    if (!player || !parts.list) return;
    const t = player.time;
    for (const row of parts.list.querySelectorAll('[data-fitness-rep]')) {
      const r = S.view.reps.find(x => String(repKey(x)) === row.dataset.fitnessRep);
      row.classList.toggle('fitness-row-on', !!r && t >= r.tStart - 0.05 && t <= (r.tEnd ?? r.tStop ?? r.tStart) + 0.05);
    }
  }
  const snap = (t) => { const ts = times(); const i = idxAt(ts, t); return ts[i] ?? t; };

  // ---------- 計時類：起訖點 ----------
  function selAttempt() { return S.test === 'sls' ? (S.view.reps.find(a => String(repKey(a)) === S.selAttempt) || S.view.reps.find(a => a.best)) : null; }
  function curTiming() {
    if (S.test === 'sls') { const a = selAttempt(); return a ? { tStart: a.tStart, tStop: a.tStop } : null; }
    return S.view.timing;
  }
  function setTiming(which, t) {
    if (S.test === 'sts30') {
      if (which !== 'start') return;
      S.auto = deps.reanalyze({ tStart: t });
      recompute(); return;
    }
    if (S.test === 'tug') { S.edits.timing = { ...S.edits.timing, [which === 'start' ? 'tStart' : 'tStop']: t }; recompute(); return; }
    if (S.test === 'sls') {
      const a = selAttempt(); if (!a) return;
      const k = String(repKey(a));
      S.edits.reps[k] = { ...(S.edits.reps[k] || {}), [which === 'start' ? 'tStart' : 'tStop']: t };
      recompute();
    }
  }
  function nudge(which, d) {
    const tm = curTiming(); if (!tm) return;
    const ts = times(), cur = which === 'start' ? tm.tStart : tm.tStop;
    const i = Math.max(0, Math.min(ts.length - 1, idxAt(ts, cur) + d));
    setTiming(which, ts[i]);
    player.seek(ts[i]);
  }
  function renderTiming() {
    const p = parts.timing; p.textContent = '';
    if (!['sts30', 'tug', 'sls'].includes(S.test)) return;
    const tm = curTiming(); if (!tm || !Number.isFinite(tm.tStart)) return;
    const row = (which, label, t, fixed) => h('div', { class: 'fitness-timing-row', 'data-fitness-timing': which },
      h('span', { class: 'fitness-timing-label', text: `${label}：` }), h('b', { class: 'mono', id: `fitness-${which}-time`, text: `${f2(t)} 秒` }),
      fixed ? h('span', { class: 'fine', text: '（起點 + 30 秒）' }) : [
        h('button', { type: 'button', class: 'btn small', 'data-fitness-nudge': `${which}-1`, 'aria-label': `${label}往前 1 格`, onclick: () => nudge(which, -1) }, '◀ 1 格'),
        h('button', { type: 'button', class: 'btn small', 'data-fitness-nudge': `${which}+1`, 'aria-label': `${label}往後 1 格`, onclick: () => nudge(which, 1) }, '1 格 ▶'),
        h('button', { type: 'button', class: 'btn small ghost', 'data-fitness-here': which, onclick: () => setTiming(which, snap(player.time)) }, '設為目前時間')]);
    p.append(row('start', S.test === 'sts30' ? '30 秒窗的起點' : '起點', tm.tStart, false), row('stop', S.test === 'sts30' ? '終點' : '終點', tm.tStop, S.test === 'sts30'));
    if (S.test === 'sls') { const a = selAttempt(); p.append(h('p', { class: 'fine', text: `調整的是第 ${a.index} 次（${a.side === 'L' ? '左腳' : '右腳'}）。在下面的清單可以選別的一次。` })); }
    if (S.test === 'sts30' && S.view.timing?.startAdjusted) p.append(h('p', { class: 'fine', text: `自動判斷的起點：${f2(S.view.timing.autoStart)} 秒。` }));
  }

  // ---------- 清單 ----------
  function renderList() {
    const p = parts.list, v = S.view; p.textContent = '';
    if (S.test === 'tug') return renderPhases(p, v);
    if (S.test === 'sls') return renderAttempts(p, v);
    p.append(h('h2', { text: '每一下' }));
    const reps = (v.reps || []).filter(r => !r.deleted);
    if (!reps.length) { p.append(h('p', { class: 'fine', text: '沒有偵測到。可以用「在目前時間新增一下」手動補上。' })); return; }
    const ul = h('ol', { class: 'fitness-reps', id: 'fitness-reps' });
    for (const r of reps) {
      const t = r.tPeak ?? r.tStart, key = String(repKey(r));
      const judged = !numbersOnly() && r.valid !== null;
      const reasons = (r.reasons || []).map(x => REASON_TEXT[x] || x).join('、');
      const flags = (r.flags || []).map(x => FLAG_TEXT[x]).filter(Boolean);
      ul.append(h('li', { class: `fitness-rep${r.inWindow === false ? ' out' : ''}`, 'data-fitness-rep': key, 'data-valid': numbersOnly() ? null : r.valid === null ? 'na' : String(r.valid) },
        h('button', { type: 'button', class: 'linkish fitness-rep-t', onclick: () => player.seek(t) }, h('b', { text: `${r.index}` }), ` ${f2(t)} 秒`),
        judged ? h('span', { class: `chip fitness-chip-${r.valid ? 'v' : 'x'}`, text: r.valid ? '有效' : '無效' }) : null,
        judged && !r.valid && reasons ? h('span', { class: 'fitness-reason', text: reasons }) : null,
        r.rule === 'last_half' ? h('span', { class: 'fine fitness-rule', text: '30 秒到時已站起超過一半，依一般的測驗手冊算一次' }) : null,
        r.inWindow === false ? h('span', { class: 'fine', text: S.test === 'sts30' ? '不在 30 秒內' : '不在 60 秒內' }) : null,
        flags.length && !numbersOnly() ? h('span', { class: 'fine fitness-flags', text: flags.join('；') }) : null,
        r.borderline && !numbersOnly() ? h('span', { class: 'fine fitness-border', text: '接近門檻，請看畫面確認' }) : null,
        numbersOnly() ? null : h('span', { class: 'fine fitness-vals', text: keyValuesText(S.test, r) }),
        r.edited ? h('span', { class: 'chip fitness-edited-tag', text: r.added ? '手動新增' : '已手動修改' }) : null,
        h('span', { class: 'fitness-rep-acts' },
          judged ? h('button', { type: 'button', class: 'btn small', 'data-act': 'toggle', onclick: () => toggle(r) }, r.valid ? '改成無效' : '改成有效') : null,
          h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'del', onclick: () => del(r) }, '刪除'))));
    }
    p.append(ul);
    const dels = (S.view.reps || []).filter(r => r.deleted).length;
    if (dels) p.append(h('p', { class: 'fine', text: `已刪除 ${dels} 下。`, }), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { for (const k of Object.keys(S.edits.reps)) if (S.edits.reps[k].deleted) delete S.edits.reps[k]; recompute(); } }, '復原刪除'));
    if (S.view.edited) p.append(h('button', { type: 'button', class: 'btn small ghost', id: 'fitness-reset-edits', onclick: () => { S.edits = emptyEdits(); recompute(); } }, '回到自動判斷'));
  }
  function toggle(r) {
    if (r.added) { const a = S.edits.added[r.addedIndex]; if (a) a.valid = !r.valid; recompute(); return; }
    const k = String(repKey(r)), auto = S.auto.reps.find(x => String(repKey(x)) === k);
    const nv = !r.valid;
    if (auto && auto.valid === nv) delete S.edits.reps[k]; else S.edits.reps[k] = { valid: nv };
    recompute();
  }
  function del(r) {
    if (r.added) S.edits.added = S.edits.added.filter((_, i) => i !== r.addedIndex);
    else S.edits.reps[String(repKey(r))] = { deleted: true };
    recompute();
  }
  function addHere() {
    const t = snap(player.time);
    // 同一格已經手動加過就不重複加（手機上很容易連點兩下）
    if (!addRepAt(S.edits, t, 1 / fps())) { S.msg = '這個時間已經手動加過一下了。'; renderActions(); return; }
    recompute();
  }
  function renderPhases(p, v) {
    p.append(h('h2', { text: '各段時間' }));
    if (!v.timing) { p.append(h('p', { class: 'fine', text: '沒有結果。' })); return; }
    if (numbersOnly()) { p.append(h('p', { class: 'notice info', text: '分段與步行速度還沒有通過真實影片的驗證，只顯示總時間。' })); return; }
    const ul = h('ol', { class: 'fitness-reps fitness-phases', id: 'fitness-phases' });
    for (const ph of v.phases || []) ul.append(h('li', { class: 'fitness-rep', 'data-phase': ph.id }, h('button', { type: 'button', class: 'linkish', onclick: () => player.seek(ph.t0) }, h('b', { text: ph.name })), h('span', { class: 'mono', text: ` ${f2(ph.t0)}–${f2(ph.t1)} 秒` }), h('span', { class: 'fitness-vals', text: `${f1(ph.t1 - ph.t0)} 秒` })));
    p.append(ul);
    const w = v.walk || {};
    if (w.noMarkers) p.append(h('p', { class: 'notice info', id: 'fitness-unverified', text: '距離未驗證：沒有點地面標記，只給總時間與「起身／其餘」兩段，沒有步行速度。' }));
    else if (w.verified) {
      p.append(h('dl', { class: 'kv fitness-walk', id: 'fitness-walk' },
        h('dt', { text: '去程步行速度' }), h('dd', { id: 'fitness-speed-out', text: `${f2(w.speedOut)} m/s` }),
        h('dt', { text: '回程步行速度' }), h('dd', { id: 'fitness-speed-back', text: `${f2(w.speedBack)} m/s` }),
        h('dt', { text: `有沒有走到 ${v.settings.L} 公尺` }), h('dd', { text: w.reached ? `有（腳尖最遠約 ${f2(w.toeMaxM)} 公尺）` : `沒有（最遠約 ${f1(w.toeMaxM)} 公尺）` })));
      p.append(h('p', { class: 'fine', text: NOTES.tug }));
    }
  }
  function renderAttempts(p, v) {
    p.append(h('h2', { text: '每一次嘗試' }));
    const atts = (v.reps || []).filter(a => !a.deleted);
    if (!atts.length) { p.append(h('p', { class: 'fine', text: '沒有找到抬腳站立超過 1 秒的動作。' })); return; }
    const ul = h('ol', { class: 'fitness-reps', id: 'fitness-attempts-list' });
    const sel = selAttempt();
    for (const a of atts) {
      const key = String(repKey(a));
      ul.append(h('li', { class: `fitness-rep${sel === a ? ' fitness-row-sel' : ''}`, 'data-fitness-rep': key },
        h('button', { type: 'button', class: 'linkish fitness-rep-t', onclick: () => player.seek(a.tStart) }, h('b', { text: `${a.index}` }), ` ${a.side === 'L' ? '左腳' : '右腳'}`),
        h('span', { class: 'fitness-vals', text: `${a.stopReason === 'video_end' && !a.stopAdjusted ? '≥ ' : ''}${f1(a.hold)} 秒` }),
        h('span', { class: 'fine', text: `${f2(a.tStart)}–${f2(a.tStop)} 秒・${STOP_TEXT[a.stopReason] || a.stopReason}` }),
        Number.isFinite(a.sway) ? h('span', { class: 'fine', text: `身體晃動（參考）${a.sway.toFixed(1)}%` }) : null,
        a.best ? h('span', { class: 'chip fitness-chip-v', text: '最長' }) : null,
        a.edited ? h('span', { class: 'chip fitness-edited-tag', text: '已手動修改' }) : null,
        h('span', { class: 'fitness-rep-acts' },
          h('button', { type: 'button', class: 'btn small', onclick: () => { S.selAttempt = key; renderTimingOnly(); renderList(); } }, '調整這一次的起訖點'),
          h('button', { type: 'button', class: 'btn small ghost', 'data-act': 'del', onclick: () => { S.edits.reps[key] = { ...(S.edits.reps[key] || {}), deleted: true }; recompute(); } }, '刪除'))));
    }
    p.append(ul,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'fitness-swap', onclick: () => { S.edits.swapSides = !S.edits.swapSides; recompute(); } }, '左右腳對調（鏡像的影片）')),
      h('p', { class: 'fine', text: NOTES.sls }));
    if (S.view.edited) p.append(h('button', { type: 'button', class: 'btn small ghost', id: 'fitness-reset-edits', onclick: () => { S.edits = emptyEdits(); recompute(); } }, '回到自動判斷'));
  }
  function renderTimingOnly() { renderTiming(); renderTimeline(); }
  function renderScience() {
    if (!parts.science) return;
    extras?.update(S.view);
    extras?.setTime(player?.time ?? 0);
    renderPushupScience(parts.science, { view: S.view, frames: S.frames, fps: fps() });
  }

  // ---------- 資料品質 ----------
  function renderQuality() {
    const p = parts.quality, q = S.view.quality || {}; p.textContent = '';
    p.append(h('h2', { text: '資料品質' }));
    const vw = q.view;
    p.append(h('dl', { class: 'kv fitness-q' },
      h('dt', { text: '幀率' }), h('dd', { text: q.fps ? `每秒 ${q.fps} 格` : '—' }),
      h('dt', { text: '找到人的影格' }), h('dd', { text: q.posePct != null ? `${(q.posePct * 100).toFixed(0)}%` : '—' }),
      h('dt', { text: '拍攝角度' }), h('dd', { text: vw ? `${VIEW_NAME[vw.level] || vw.level}（偏離側面約 ${vw.yawDeg}°）` : '—' }),
      S.raw.fpsMeasured === false ? [h('dt', { text: '注意' }), h('dd', { text: '量不到影片的幀率，假設每秒 30 格。' })] : null));
    const HIDE_NUMBERS = ['not_reached', 'chin_limit', 'kip', 'bar_manual', 'head_cropped', 'back_view'];
    const ws = (q.warnings || []).filter(w => !(numbersOnly() && HIDE_NUMBERS.includes(w.id)));
    if (ws.length) p.append(h('ul', { class: 'fitness-warn', id: 'fitness-warnings' }, ws.map(w => h('li', { 'data-warn': w.id, text: w.text }))));
    else p.append(h('p', { class: 'fine', text: '沒有警告。' }));
  }

  // ---------- 存檔 ----------
  function renderActions() {
    const p = parts.actions; p.textContent = '';
    const msg = h('p', { class: 'fine', id: 'fitness-action-msg', role: 'status', text: S.msg || '' });
    const out = h('textarea', { class: 'fitness-copybox', id: 'fitness-copybox', readonly: true, hidden: true, rows: '6', 'aria-label': '可以複製的文字' });
    const hist = deps.history;
    const canSave = !!S.view.headline && !hist.readonly && !S.demo;
    p.append(h('h2', { text: '存檔' }),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'fitness-save', disabled: canSave && !S.saved ? null : true, onclick: () => {
          const r = hist.save(saveView(), S.settings);
          if (r.ok) { S.saved = r.id; S.msg = '已存到這台裝置的紀錄（只存數字，不存影片）。'; deps.onSaved?.(); }
          else S.msg = r.reason === 'limit' && r.what === 'perTest' ? '這個測驗的紀錄已經 200 筆了，請在首頁匯出 CSV 後刪掉舊的。' : r.reason === 'limit' ? '裝置上的紀錄空間滿了，請在首頁匯出 CSV 後刪掉舊的。' : r.reason === 'readonly' ? '紀錄是較新版本的程式存的，這一版不能寫入。' : '存不進去（裝置的空間可能滿了）。';
          renderActions();
        } }, S.saved ? '已存到紀錄' : '存到紀錄'),
        h('button', { type: 'button', class: 'btn', id: 'fitness-csv', onclick: async () => {
          const text = resultCsv(saveView(), { numbersOnly: COUNT.has(S.test) && numbersOnly() });
          const name = `fitness-${S.test}-${new Date().toISOString().slice(0, 10)}.csv`;
          const how = await saveFile(ctx.getDownloads, name, text, 'text/csv', (m) => { out.hidden = false; out.value = text; msg.textContent = m; });
          if (how === 'saved' || how === 'downloaded') { S.msg = '已下載 CSV。'; msg.textContent = S.msg; }
        } }, '下載 CSV'),
        h('button', { type: 'button', class: 'btn', id: 'fitness-copy', onclick: async () => {
          const text = summaryText(saveView());
          try { await navigator.clipboard.writeText(text); msg.textContent = '已複製摘要文字。'; } catch { out.hidden = false; out.value = text; out.select(); msg.textContent = '這個瀏覽器不讓網頁直接複製，請自己複製下面的文字。'; }
        } }, '複製摘要文字')),
      msg, out);
    if (S.demo) p.append(h('p', { class: 'fine', id: 'fitness-demo-nosave', text: '模擬資料不能存到紀錄（紀錄裡只放真的影片量到的數字）。' }));
    else if (!S.view.headline) p.append(h('p', { class: 'fine', text: '沒有成績的結果不能存到紀錄。可以看回放，用「在目前時間新增一下」手動補上每一下，就能存成「手動計數」。' }));
  }
  /** 存檔用的結果：只給數字時，計次類存嘗試次數。 */
  function saveView() {
    const v = structuredClone(S.view);
    if (COUNT.has(S.test) && numbersOnly()) {
      if (v.headline && !v.headline.attemptsOnly) { v.headline.value = v.headline.attempts; v.headline.label = '嘗試次數'; v.headline.attemptsOnly = true; }
      // 有效性沒有通過驗證：存檔與匯出都不帶判定、原因、旗標與下巴的位置
      for (const r of v.reps || []) { r.valid = null; r.reasons = []; r.flags = []; if (r.values) { delete r.values.chinRel; delete r.values.sagMax; delete r.values.sagMin; } r.auto = null; }
      if (v.summary) { delete v.summary.valid; delete v.summary.borderline; }
    }
    if (S.demo) v.demo = true;
    return v;
  }

  function notesCard() {
    const numbersMode = COUNT.has(S.test) && numbersOnly();
    const lines = [numbersMode ? NOTES_NUMBERS : NOTES.all];
    if (NOTES[S.test] && !(numbersMode && S.test === 'pullup')) lines.push(NOTES[S.test]);
    if (S.test === 'tug' || S.test === 'sts30' || S.test === 'sls') lines.push(NOTES.timer);
    return h('div', { class: 'card fitness-card plain fitness-notes' }, h('ul', { class: 'fine' }, lines.map(x => h('li', { text: x }))));
  }

  function destroy() { try { unTime?.(); } catch { /* 忽略 */ } unTime = null; try { extras?.destroy(); } catch { /* 忽略 */ } extras = null; try { player?.destroy(); } catch { /* 忽略 */ } player = null; }
  return {
    show, destroy, el,
    get state() { return S ? { test: S.test, headline: S.view.headline, conf: S.view.conf, edited: S.view.edited, reps: S.view.reps?.filter(r => !r.deleted).length ?? 0, timing: S.view.timing, saved: S.saved, view: S.view, demo: !!S.demo } : null; },
    get player() { return player; },
  };
}
