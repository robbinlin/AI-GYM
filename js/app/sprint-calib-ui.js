// 短跑的首頁設定與「標記地面」畫面（docs/sprint/SPEC_V2.md 第 2 節、4.1、4.4、4.7）。
// 設定只存在這台裝置（localStorage），體重與身高不進紀錄、不匯出。
import { h } from './shared/dom.js';
import { pickPoints } from './shared/point-picker.js';
import { buildGround } from '../sports/sprint/ground.js';
import { buildCalib } from '../sports/sprint/calib.js';
import { TRACK_PRESETS } from '../sports/sprint/presets.js';
import { MODES } from '../sports/sprint/modes.js';
import { levelFor, gateInfo, anyOpen } from '../sports/sprint/gates.js';
import { problemTexts } from '../sports/sprint/texts.js';
import { RELEASE } from '../sports/sprint/session.js';

const fin = Number.isFinite;
const PLACES = [['a', '在跑者腳踩的線上'], ['b', '橫跨跑道的線（點兩端）'], ['c', '在分道線上（角錐）']];
const ZONES = [5, 10, 20];
/** 目前開放的模式：還沒有真實影片證據的不出現在選單（測試入口全部打開）。表單值沿用 v1 的 'fly'＝途中跑。 */
export function openModes(tier) {
  const full = tier === 'full', out = [];
  if (full || RELEASE.startCard) out.push('start');
  if (full || levelFor('flyTime', { fps: 240, mode: 'flyzone', scaleKind: 'markers', scaleRel: 0 }) !== 'hidden') out.push('flyzone');
  return [...out, 'fly'];
}
export const heightOpen = (tier) => gateInfo('heightScale', { tier }).level !== 'hidden';
/** 這個分級會不會顯示任何數字；不會的時候，設定與標記畫面都不提「數字」。 */
export const givesNumbers = (tier) => tier === 'full' || anyOpen();
/** 跑道畫線的距離還沒有對過現行規則的原文（15.2）：只在測試入口。 */
const presetsOpen = (tier) => tier === 'full';
const modeName = (v) => MODES[v === 'fly' ? 'pass' : v].name;
/** 飛行區要離多遠（1 倍鏡頭水平視角約 65°）：D ≥ (區長 + 2) ÷ 1.27。 */
export const zoneDistance = (L) => Math.round((L + 2) / 1.27 * 2) / 2;
export function defaultDists(s) {
  const n = Number(s.nMarkers) || 2;
  if (s.mode === 'flyzone') { const L = Number(s.zone) || 10; return Array.from({ length: n }, (_, i) => +(L * i / (n - 1)).toFixed(2)); }
  return { 2: [0, 5], 3: [0, 2.5, 5], 4: [0, 2.5, 5, 7.5] }[n] || [0, 5];
}
const presetOf = (id) => TRACK_PRESETS.find(p => p.id === id) || null;

/** 表單資料 → 分析用的設定。 */
export function readSettings(s, tier) {
  const cm = Number(s.height), kg = Number(s.mass), D = Number(s.camD), modes = openModes(tier);
  const n = Math.max(2, Math.min(4, Number(s.nMarkers) || 2)), def = defaultDists({ ...s, nMarkers: n });
  const markers = def.map((d, i) => {
    const v = s['m' + i], place = ['a', 'b', 'c'].includes(s['p' + i]) ? s['p' + i] : 'a', off = Number(s['o' + i]), lane = Number(s.lane);
    return { m: v === '' || v == null || !fin(Number(v)) ? d : Number(v), place, ...(place === 'b' ? { laneWidthM: lane > 0.5 && lane < 3 ? lane : 1.22 } : {}), ...(place === 'c' ? { side: s['s' + i] === 'far' ? 'far' : 'near', offsetM: s['o' + i] !== '' && s['o' + i] != null && off >= 0 ? off : 0.61 } : {}) };
  });
  const mode = modes.includes(s.mode) ? s.mode : 'fly';
  return {
    mode: mode === 'fly' ? 'pass' : mode, slow: Number(s.slow) || 1, model: ['lite', 'full', 'heavy'].includes(s.model) ? s.model : 'heavy',
    heightM: cm >= 100 && cm <= 230 ? cm / 100 : null, massKg: kg >= 20 && kg <= 200 ? kg : null,
    scale: s.scale === 'height' && heightOpen(tier) && mode !== 'flyzone' ? 'height' : 'markers',
    markers, numbers: givesNumbers(tier), preset: presetsOpen(tier) && presetOf(s.preset) ? s.preset : null, D: D >= 2 && D <= 60 ? { value: D, sd: D * 0.1 } : null, wide: s.wide === 'on', foot: s.foot === 'L' || s.foot === 'R' ? s.foot : null, zone: Number(s.zone) || 10,
  };
}
/** 設定有沒有問題（分析之前就說，不要讓使用者白等）；沒有問題 → null。 */
export function settingsProblem(s) {
  if (s.scale === 'height') return s.heightM ? null : '用身高換算比例尺要先填身高。';
  const m = s.markers.map(p => p.m);
  if (m.some((v, i) => i && !(v > m[i - 1]))) return '標記的距離要由小到大，而且不能相同。';
  return null;
}

/** 首頁的設定表單。S：設定（會就地更新）；onSave()。回傳 { form, redraw }。 */
export function settingsForm(S, { tier, onSave }) {
  const opt = (v, label, cur) => h('option', { value: v, selected: String(cur) === String(v) ? true : null }, label);
  const field = (label, ctl, small) => h('label', { class: 'field' }, h('span', {}, label), ctl, small ? h('small', {}, small) : null);
  const modes = openModes(tier), useH = heightOpen(tier), numbers = givesNumbers(tier), usePre = presetsOpen(tier), useMass = gateInfo('fvSplits', { tier }).level !== 'hidden';
  if (!usePre) S.preset = '';
  if (!modes.includes(S.mode)) S.mode = 'fly';
  const input = (name, o = {}) => h('input', { name, type: 'number', inputmode: 'decimal', value: S[name] ?? null, ...o });
  const zoneF = field('飛行區的長度', h('select', { name: 'zone' }, ZONES.map(z => opt(z, `${z} m`, S.zone ?? 10))));
  const scaleF = useH ? field('比例尺', h('select', { name: 'scale' }, opt('markers', '地面標記', S.scale ?? 'markers'), opt('height', '身高換算（沒有標記）', S.scale)), '身高換算的誤差比標記大很多，而且沒有分段時間。') : null;
  const nSel = h('select', { name: 'nMarkers' }, opt('2', '2 個', S.nMarkers ?? '2'), opt('3', '3 個（建議）', S.nMarkers), opt('4', '4 個以上（用前 4 個）', S.nMarkers));
  const preSel = h('select', { name: 'preset' }, opt('', '自訂距離', S.preset ?? ''), TRACK_PRESETS.map(p => opt(p.id, p.name, S.preset)));
  const dists = h('div', { class: 'sprint-dists', id: 'sprint-dists' }), preNote = h('p', { class: 'fine', id: 'sprint-preset-note', hidden: true }), modeNote = h('p', { class: 'fine', id: 'sprint-mode-note' });
  const markBox = h('div', { id: 'sprint-markers' },
    h('div', { class: 'fields' }, field('地上的標記數', nSel), usePre ? field('跑道上的畫線', preSel, '選了會帶出距離與放法；點還是要自己點。') : null), preNote, dists);
  const form = h('form', { id: 'sprint-settings', class: 'card sprint-settings', autocomplete: 'off' },
    h('h2', {}, '這段影片的設定'),
    h('div', { class: 'fields' },
      field('模式', h('select', { name: 'mode' }, modes.map(m => opt(m, modeName(m), S.mode ?? 'fly'))), modes.length < 3 ? '「起跑與加速」「飛行區計時」還沒有用真實影片驗證，暫時不開放。' : null),
      zoneF,
      field('影片速度', h('select', { name: 'slow' }, opt('1', '正常速度', S.slow ?? '1'), opt('2', '慢動作 2 倍', S.slow), opt('4', '慢動作 4 倍', S.slow), opt('8', '慢動作 8 倍', S.slow)), '慢動作模式拍的請選對倍率，所有時間都靠它換算。'),
      field('姿勢模型', h('select', { name: 'model' }, opt('lite', '快速', S.model ?? 'heavy'), opt('full', '標準', S.model ?? 'heavy'), opt('heavy', '精準（建議：人在畫面裡小）', S.model ?? 'heavy'))),
      scaleF),
    modeNote, markBox,
    h('details', { class: 'sprint-more', id: 'sprint-more' }, h('summary', {}, '更多設定（選填）'),
      h('div', { class: 'fields' },
        field(useH ? '身高（公分）' : '身高（公分，做合理性檢查用）', input('height', { min: '100', max: '230', step: '1', placeholder: '例如 175' })),
        useMass ? field('體重（公斤，只給力—速度計算用）', input('mass', { min: '20', max: '200', step: '0.5', placeholder: '例如 65' })) : null,
        field('鏡頭離跑道（公尺）', input('camD', { min: '2', max: '60', step: '0.5', placeholder: '步測的距離' }), '標記不在跑者那條線上時用來修正。'),
        field('第一步是哪一隻腳', h('select', { name: 'foot' }, opt('', '不填（稱奇數步／偶數步）', S.foot ?? ''), opt('L', '左腳', S.foot), opt('R', '右腳', S.foot))),
        h('label', { class: 'sprint-check' }, h('input', { type: 'checkbox', name: 'wide', checked: S.wide === 'on' ? true : null }), h('span', {}, numbers ? '用了超廣角（0.5×）鏡頭：不給長度與速度' : '用了超廣角（0.5×）鏡頭'))),
      h('p', { class: 'fine' }, `${useMass ? '身高與體重' : '身高'}只存在這台裝置上，不會寫進紀錄或 CSV。`)));

  function redraw() {
    const n = Number(S.nMarkers) || 2, def = defaultDists(S), P = presetOf(S.preset);
    zoneF.hidden = S.mode !== 'flyzone';
    if (scaleF) scaleF.hidden = S.mode === 'flyzone';
    markBox.hidden = S.scale === 'height' && useH && S.mode !== 'flyzone';
    preNote.hidden = !P; preNote.textContent = P ? P.note : '';
    const L = Number(S.zone) || 10;
    modeNote.textContent = S.mode === 'flyzone' ? `兩個標記放在區的兩端，都要在畫面內、外側各留 1 公尺以上；鏡頭離跑道至少 ${zoneDistance(L)} 公尺${L >= 20 ? '，而且要用 4K 拍' : ''}。先助跑，等速通過。`
      : S.mode === 'start' ? '從預備不動開始拍，拍到跑出畫面。' : '任何速度通過畫面都可以；分析畫面裡的幾步。';
    dists.textContent = '';
    for (let i = 0; i < n; i++) {
      const pl = S['p' + i] || 'a';
      dists.append(h('fieldset', { class: 'sprint-marker', 'data-marker': String(i) }, h('legend', {}, `第 ${i + 1} 個標記`),
        field(S.mode === 'start' ? '離起跑線（公尺）' : '離第一個標記（公尺）', input('m' + i, { step: '0.01', min: '-5', max: '60', value: S['m' + i] ?? String(def[i]) })),
        field('放在哪裡', h('select', { name: 'p' + i }, PLACES.map(([v, t]) => opt(v, t, pl)))),
        pl === 'c' ? field('在跑者的哪一邊', h('select', { name: 's' + i }, opt('near', '靠鏡頭這邊', S['s' + i] ?? 'near'), opt('far', '遠離鏡頭那邊', S['s' + i]))) : null,
        pl === 'c' ? field('離跑者的線（公尺）', input('o' + i, { step: '0.01', min: '0', max: '3', value: S['o' + i] ?? '0.61' })) : null));
    }
    if (Array.from({ length: n }, (_, i) => S['p' + i]).includes('c') && !S.camD) dists.append(h('p', { class: 'fine sprint-wide-note', id: 'sprint-needs-d' }, '標記在分道線上時，請在「更多設定」填鏡頭離跑道的距離，修正才準。'));
  }
  function pull() { for (const [k, v] of new FormData(form).entries()) S[k] = v; S.wide = form.elements.wide.checked ? 'on' : ''; }
  form.addEventListener('change', (e) => {
    pull();
    const k = e.target.name, clear = () => { for (let i = 0; i < 4; i++) delete S['m' + i]; };
    if (k === 'preset') {
      const P = presetOf(S.preset);
      if (P) { const m = P.marks.slice(0, 4); S.nMarkers = String(m.length); m.forEach((v, i) => { S['m' + i] = String(v); S['p' + i] = P.place; }); nSel.value = S.nMarkers; } else clear();
    } else if (k === 'nMarkers' || k === 'zone' || k === 'mode') { clear(); S.preset = ''; preSel.value = ''; }
    else if (/^m\d$/.test(k) && S.preset) { S.preset = ''; preSel.value = ''; }
    if (/^(preset|nMarkers|zone|mode|scale|camD|p\d|m\d)$/.test(k)) redraw();
    onSave();
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  redraw();
  return form;
}

// ---------- 標記地面 ----------
export function createCalibView(ctx) {
  const E = {};
  const view = h('section', { id: 'view-sprint-calib', class: 'view', 'aria-labelledby': 'sprint-calib-title' },
    h('h1', { id: 'sprint-calib-title', tabindex: '-1' }, '標記地面'), E.hint = h('p', { class: 'fine' }),
    E.host = h('div', { class: 'card', id: 'sprint-calib-host' }), E.info = h('div', { class: 'card', id: 'sprint-calib-info', hidden: true }));
  ctx.registerView('sprint-calib', view);
  const ask = (...btns) => new Promise((res) => { E.info.append(h('div', { class: 'actions' }, btns.map(([id, text, v, cls]) => h('button', { type: 'button', class: 'btn ' + (cls || ''), id, onclick: () => res(v) }, text)))); });
  const skipText = (s) => (s.mode === 'flyzone' ? '沒有標記，改用途中跑' : s.numbers ? '跳過，只看時間' : '跳過，只看回放');

  async function pick(canvas, s, initial) {
    ctx.show('sprint-calib');
    view.querySelector('#sprint-calib-title').focus({ preventScroll: true });
    let skipped = false; const ac = new AbortController(), lines = s.markers.filter(p => p.place === 'b').length;
    E.info.hidden = false; E.info.textContent = '';
    E.info.append(h('p', { class: 'fine' }, s.mode === 'flyzone' ? '飛行區計時一定要有區兩端的標記。' : s.numbers ? '沒有標記時沒有步長、速度與分段，只有時間類的數字。' : '這一版還不顯示數字，跳過標記也可以看回放（地面線改由腳的位置推估）。'), h('button', { type: 'button', class: 'btn ghost', id: 'sprint-skip', onclick: () => { skipped = true; ac.abort(); } }, skipText(s)));
    const ask1 = async (frame, labels, hint, init) => { E.hint.textContent = `${hint}按住可以放大、拖曳微調。`; return pickPoints(E.host, frame, { labels, min: labels.length, max: labels.length, hint: '點下面說的那一點', doneLabel: '完成標記', signal: ac.signal, initial: init }); };
    // 共用的點選元件會在前面加序號，名稱不能用數字開頭（「1 0 m」會看成 10 m）
    const name = (p, i, end) => (p.place === 'b' ? `線（${p.m} m）${end}` : `標記（${p.m} m）`);
    try {
      // 線的近端與遠端在手機畫面上常常只差幾個像素，會被當成拖曳同一個點：分兩輪點，第一輪近端（與其他標記）、第二輪遠端
      const near = await ask1(canvas, s.markers.map((p, i) => name(p, i, '近端')), lines ? `${lines === s.markers.length ? '' : '標記點貼地的那一點；'}橫跨跑道的線先點靠鏡頭的那一端，等一下再點遠的那一端。` : '依序點每個標記貼地的那一點。', initial?.near);
      if (!lines) return { pts: { near }, markers: s.markers.map((p, i) => ({ ...p, ...near[i] })) };
      const f2 = document.createElement('canvas'); f2.width = canvas.width; f2.height = canvas.height;
      const g = f2.getContext('2d'); g.drawImage(canvas, 0, 0); g.strokeStyle = '#FFC857'; g.lineWidth = Math.max(2, canvas.width / 640);
      s.markers.forEach((p, i) => { if (p.place === 'b') { g.beginPath(); g.moveTo(near[i].x - 12, near[i].y); g.lineTo(near[i].x + 12, near[i].y); g.moveTo(near[i].x, near[i].y - 6); g.lineTo(near[i].x, near[i].y + 6); g.stroke(); } });
      const idx = s.markers.flatMap((p, i) => (p.place === 'b' ? [i] : []));
      const far = await ask1(f2, idx.map(i => name(s.markers[i], i, '遠端')), '現在點每條線離鏡頭遠的那一端（黃色十字是剛才點的近端）。', initial?.far);
      return { pts: { near, far }, markers: s.markers.map((p, i) => { const k = idx.indexOf(i); return { ...p, ...near[i], ...(k >= 0 ? { xFar: far[k].x, yFar: far[k].y } : {}) }; }) };
    } catch (e) { if (skipped) return null; throw e; }
  }
  /** 標記完的檢查：像素與公尺、角度、一致性、比例尺的誤差。 */
  function report(markers, s, width) {
    const mid = markers.map(m => (m.place === 'b' ? { ...m, x: (m.x + m.xFar) / 2, y: (m.y + m.yFar) / 2 } : m));
    const G = buildGround(mid, width), C = buildCalib({ markers, preset: s.preset, heightM: s.heightM, frames: [], det: null, width, D: s.D, wide: s.wide });
    E.info.hidden = false; E.info.textContent = '';
    const kv = h('dl', { class: 'kv' }), add = (k, v) => kv.append(h('dt', {}, k), h('dd', {}, v));
    for (let i = 1; i < mid.length; i++) { const a = mid[i - 1], b = mid[i], px = Math.hypot(b.x - a.x, b.y - a.y); add(`第 ${i}→${i + 1} 段`, `${px.toFixed(0)} 像素 ＝ ${(b.m - a.m).toFixed(2)} m（每像素 ${((b.m - a.m) / px * 100).toFixed(2)} 公分）`); }
    if (fin(G.angleDeg)) add('連線相對水平', `${G.angleDeg.toFixed(1)}°`);
    if (G.kind === 'proj3') add('各段比例尺', G.consistent ? '一致' : `相差 ${(G.segDiff * 100).toFixed(0)}%（已用近大遠小修正）`);
    const rel = C.ok ? C.scaleRel(width / 2) : NaN;
    if (fin(rel)) add('比例尺的誤差（畫面中央）', `±${(rel * 100).toFixed(1)} %`);
    const seen = new Set(), notes = problemTexts([...G.warnings, ...(C.warnings || []), ...(C.noLength ? [{ ...C.noLength, level: 'bad' }] : [])], s.numbers).filter(w => w.text && !seen.has(w.text) && seen.add(w.text));
    const edge = s.mode === 'flyzone' && mid.some(m => m.x < width * 0.05 || m.x > width * 0.95);
    if (edge) notes.push({ id: 'edge', level: 'bad', text: '有標記太靠近畫面邊緣（要離邊緣 5 % 以上），飛行區計時不能用。' });
    E.info.append(h('h2', {}, '比例尺'), kv, ...notes.map(w => h('p', { class: 'notice' + (w.level === 'bad' ? ' bad' : w.level === 'info' ? ' info' : ''), 'data-ground': w.id }, w.text)));
    return { ok: G.ok && !edge, needsConfirm: G.needsConfirm };
  }
  /** 點標記 → 檢查 → 重點／確認／跳過。回傳標記、或 null（跳過）；取消時丟 AbortError。 */
  async function run(canvas, s) {
    let initial;
    for (;;) {
      const p = await pick(canvas, s, initial);
      if (!p) return null;
      const g = report(p.markers, s, canvas.width);
      if (g.ok && !g.needsConfirm) return p.markers;
      // 3 個標記、隱含鏡頭偏轉：分不出是鏡頭真的偏了還是距離填錯，要使用者確認（v1 第一輪審查第 4 項）
      if (g.ok) { if (await ask(['sprint-confirm', '鏡頭確實偏了，繼續', true, 'primary'], ['sprint-redo', '重新點標記', false])) return p.markers; }
      else if (!(await ask(['sprint-redo', '重新點標記', true, 'primary'], ['sprint-skip2', skipText(s), false, 'ghost']))) return null;
      initial = p.pts;
    }
  }
  return { view, run };
}
