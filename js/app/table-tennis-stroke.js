// 桌球功能 C 的介面（規格 3.4、8.5）：選影片 → 確認要分析的人（多人時點選）→ 持拍手（自動／右／左）、慢動作倍率 → 分析 →
// 結果頁（每一拍的清單、手腕速度曲線上補拍、移除、改拍型、骨架回放、指標表、穩定度、各指標隨拍序的折線圖、匯出 CSV）。
// 數值是描述性的（refOnly），不出問題卡、不標紅。影片只在本機運算。DOM 一律用 h()。
import { h, fmtTime } from './shared/dom.js';
import { runPosePass, resetPoseEngine } from './shared/pose-pass.js';
import { createPosePlayer } from './shared/pose-player.js';
import { pickPoints } from './shared/point-picker.js';
import { saveFile } from './shared/share.js';
import { loadVideo, seekFrame } from './frames.js';
import { lineChart } from './charts.js';
import { analyzeSession, recompute, addStrokeAt, sessionCsv, UNDER_FPS } from '../sports/table-tennis/stroke/session.js';
import { METRICS_TT, fmtMetric, appliesTo } from '../sports/table-tennis/stroke/metrics.js';
import { TYPE_NAME, STYLE_NAME, SHOW_DRIVE_LOOP } from '../sports/table-tennis/stroke/classify.js';
import { demoSession } from '../sports/table-tennis/stroke/demo.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const LIMITS_TEXT = '數值來自單一鏡頭的姿勢估計，沒有和動作捕捉比對；手腕不是球拍；參考範圍未經校正。角度的絕對準確度沒有真值可比（未驗證）。';
const MAX_SIDE = 960;
/**
 * 功能 C 的上線等級（規格 10.4，第 1 輪審查第 5 項重新判定）：公開影片只有一段練習（1 位球員、20 拍、只有正手、和調整參數的是同一段不同鏡頭），
 * 遠低於規格要的 4 支、≥ 120 拍、2 位球員，找拍的召回／精確也沒有獨立的盲測 → 不能評分 → 不上線。
 * 程式保留；網址加 ?tt-stroke=1 才出現（開發與端對端測試用，不在介面上提供）。
 */
export const STROKE_LEVEL = 'off';
export function strokeEnabled() {
  try { return STROKE_LEVEL !== 'off' || new URLSearchParams(location.search).get('tt-stroke') === '1'; } catch { return STROKE_LEVEL !== 'off'; }
}
const FIND_NOTE = '開發中的功能，還沒有驗證：自動找拍只在一段公開的練習影片上試過（同一位球員 20 拍正手；和調整參數用的是同一段、不同鏡頭），召回 75–85%、精確 71–81%（跑兩次）。正手／反手是自動猜的：那段影片只有正手，分不分得出反手沒有測過，穩定度只用你確認過拍型的拍分正反手。標「不穩定」的指標重跑一次可能差到 6–10°。多出來的拍請按「移除」，漏掉的在速度曲線上點一下補回。';
const cssVar = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;

export function createStrokeFlow(o) {
  const ctx = o.ctx;
  const st = { file: null, raw: null, res: null, S: null, speed: null, demo: false, abort: null, hand: '', slow: 1, url: null, msg: '' };
  const pickView = h('section', { id: 'view-table-tennis-pick', class: 'view table-tennis-view' });
  const view = h('section', { id: 'view-table-tennis-stroke', class: 'view table-tennis-view' });
  ctx.registerView('table-tennis-pick', pickView);
  ctx.registerView('table-tennis-stroke', view);
  let player = null;
  const fileIn = h('input', { type: 'file', accept: 'video/*', id: 'table-tennis-file-stroke', hidden: true });
  fileIn.addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { ctx.homeError(''); ctx.resetAll(); choose(f); } });
  function release() { player?.destroy(); player = null; if (st.url) { URL.revokeObjectURL(st.url); st.url = null; } }

  function homeButtons() {
    if (!strokeEnabled()) return null;
    return h('div', { class: 'table-tennis-ctlrow' }, fileIn,
      h('button', { type: 'button', class: 'btn', id: 'table-tennis-stroke-btn', onclick: () => fileIn.click() }, '分析揮拍（選單人練習影片）'),
      h('button', { type: 'button', class: 'btn ghost', id: 'table-tennis-stroke-demo', onclick: () => { ctx.homeError(''); ctx.resetAll(); demo(); } }, '揮拍示範（模擬資料）'));
  }

  // ---------- 選人、持拍手、慢動作 ----------
  async function choose(file) {
    const pm = ctx.poseModel();
    if (pm.known && !pm.ready) { ctx.homeError('揮拍分析需要姿勢模型：請先在首頁的「姿勢模型」卡片載入模型檔（只需一次）。'); return; }
    release();
    st.file = file; st.demo = false;
    pickView.textContent = '';
    const handSel = h('select', { id: 'table-tennis-stroke-hand' }, h('option', { value: '' }, '自動判斷'), h('option', { value: 'R' }, '右手'), h('option', { value: 'L' }, '左手'));
    const slowSel = h('select', { id: 'table-tennis-stroke-slow' }, [1, 2, 4, 8].map(s => h('option', { value: String(s) }, s === 1 ? '不是慢動作' : `慢動作 ${s} 倍（例如 ${30 * s} fps 用 30 fps 播放）`)));
    const stage = h('div', { class: 'table-tennis-pickhost' });
    const go = (pick) => run({ pick, hand: handSel.value || null, slow: Number(slowSel.value) });
    put(pickView, h('h2', { text: '分析揮拍' }),
      h('p', { class: 'fine', text: `影片：${file.name}。畫面裡只有一個人就直接分析；有好幾個人（例如對打或比賽）就先點選要分析的人。` }),
      h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', { text: '持拍手' }), handSel), h('label', { class: 'field' }, h('span', { text: '慢動作' }), slowSel)),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'table-tennis-stroke-go', onclick: () => go(null) }, '直接分析（畫面只有一個人）'),
        h('button', { type: 'button', class: 'btn', id: 'table-tennis-stroke-pick', onclick: () => pickPerson(file, stage).then(p => { if (p) go(p); }) }, '點選要分析的人'),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => ctx.show('home') }, '取消')),
      stage);
    ctx.show('table-tennis-pick');
  }
  async function pickPerson(file, host) {
    const url = URL.createObjectURL(file);
    try {
      const v = await loadVideo(url);
      await seekFrame(v, Math.min(0.5, (v.duration || 1) / 2));
      const k = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
      const c = h('canvas', { width: Math.round(v.videoWidth * k / 2) * 2, height: Math.round(v.videoHeight * k / 2) * 2 });
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const pts = await pickPoints(host, c, { labels: ['要分析的人'], min: 1, max: 1, hint: '點一下要分析的球員（身體中間）', doneLabel: '分析這個人' });
      return pts[0];
    } catch (e) { if (e?.name !== 'AbortError') put(host, h('p', { class: 'err', text: e?.message || '讀不到影片的畫面。' })); return null; }
    finally { URL.revokeObjectURL(url); }
  }

  // ---------- 分析 ----------
  async function run({ pick, hand, slow }) {
    ctx.show('work');
    ctx.setStatus('準備分析…'); ctx.setProgress(0);
    const ac = new AbortController(); st.abort = ac;
    let raw;
    try {
      raw = await runPosePass(st.file, { model: 'full', slow, pick, maxSide: MAX_SIDE, signal: ac.signal, onStatus: ctx.setStatus, onProgress: (p) => ctx.setProgress(p) });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      ctx.setProgress(null); ctx.show('home'); ctx.homeError(e?.message || '影片讀取失敗。'); return;
    }
    ctx.setProgress(null);
    if (raw.poseUnavailable) { URL.revokeObjectURL(raw.url); ctx.show('home'); ctx.homeError(raw.poseUnavailable === 'missing' ? '沒有姿勢模型，量不到揮拍。請先在首頁載入姿勢模型。' : '姿勢模型啟動失敗，請重新整理頁面再試一次。'); return; }
    st.url = raw.url;
    finish(raw, { hand, fpsSource: raw.fpsNative * (raw.slow || 1), fpsMeasured: raw.fpsMeasured });
  }
  function finish(raw, { hand = null, fpsSource, fpsMeasured = true } = {}) {
    const a = analyzeSession(raw, { hand, fpsSource });
    if (!a.ok) { if (st.url) { URL.revokeObjectURL(st.url); st.url = null; } ctx.show('home'); ctx.homeError(a.message); return; }
    st.raw = raw; st.res = a.result; st.S = a.S; st.speed = a.speed; st.fpsMeasured = fpsMeasured;
    render();
    ctx.show('table-tennis-stroke');
  }
  function demo() {
    release();
    st.demo = true; st.file = null;
    const { raw } = demoSession({ seed: 3, plan: [{ kind: 'FH', style: 'loop', n: 10 }, { kind: 'BH', style: 'drive', n: 10 }] });
    finish(raw, { fpsSource: 120 });
  }

  // ---------- 結果頁 ----------
  function render() {
    const r = st.res, S = st.S;
    player?.destroy(); player = null;
    view.textContent = '';
    put(view, h('h2', { text: st.demo ? '揮拍分析（模擬資料）' : '揮拍分析' }));
    if (st.demo) put(view, h('p', { class: 'notice', text: '這是合成的模擬動作，不是真人資料。' }));
    put(view, h('p', { class: 'notice table-tennis-limits', text: LIMITS_TEXT }));
    put(view, h('p', { class: 'notice', id: 'table-tennis-stroke-findnote', text: FIND_NOTE }));
    if (r.underestimate) put(view, h('p', { class: 'notice', id: 'table-tennis-stroke-under', text: `拍攝幀率約每秒 ${Math.round(r.fpsSource)} 格（低於 ${UNDER_FPS}）：手腕速度會被低估，標「低估」。` }));
    if (!r.underestimate && r.fpsSource && r.fpsSource < 120) put(view, h('p', { class: 'fine', id: 'table-tennis-stroke-fpsnote', text: `每秒 ${Math.round(r.fpsSource)} 格沒有標「低估」：60 和 120 格的比較只有一段 20 秒的公開影片、5 拍（平均差 11.8%），證據很弱。` }));
    if (st.fpsMeasured === false) put(view, h('p', { class: 'notice', text: '量不到這支影片的幀率，以每秒 30 格計算；手腕速度可能不準。' }));
    put(view, h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('div', { class: 'k', text: '找到的拍' }), h('div', { class: 'v', id: 'table-tennis-stroke-count', text: String(r.count) })),
      h('div', { class: 'tile' }, h('div', { class: 'k', text: '持拍手' }), h('div', { class: 'v', text: r.hand === 'L' ? '左手' : '右手' }), h('div', { class: 'n', text: r.handAuto ? '自動判斷' : '你選的' })),
      h('div', { class: 'tile' }, h('div', { class: 'k', text: '正手／反手（自動猜）' }), h('div', { class: 'v', text: `${r.strokes.filter(s => !s.removed && s.strokeHand === 'FH').length}／${r.strokes.filter(s => !s.removed && s.strokeHand === 'BH').length}` })),
      h('div', { class: 'tile' }, h('div', { class: 'k', text: '幀率' }), h('div', { class: 'v', text: `${r.fpsSource ? Math.round(r.fpsSource) : '?'}` }, h('small', { text: 'fps' })), h('div', { class: 'n', text: `分析時重取樣成每秒 ${r.fpsSeries} 格` }))));
    // 速度曲線（點一下補拍）
    const sp = h('div', { class: 'card' }, h('h3', { text: '持拍手腕速度（點曲線補一拍）' }));
    const chartHost = h('div', { id: 'table-tennis-speed' });
    put(sp, chartHost);
    put(view, sp);
    const xs = Array.from(st.speed, (_, i) => +(S.t0 + i / S.fps).toFixed(3));
    lineChart(chartHost, {
      height: 180, series: [{ name: '手腕速度（m/s）', color: cssVar('--s2', '#2FAFC0'), x: xs, y: Array.from(st.speed) }],
      bands: r.strokes.filter(s => !s.removed).map(s => ({ x0: s.t - 0.06, x1: s.t + 0.06, label: String(s.no) })), xLabel: '秒', yLabel: 'm/s', yMin: 0,
      onPick: (x) => { const s = addStrokeAt(r, S, x); st.msg = s ? `在 ${x.toFixed(2)} 秒附近補了一拍。` : '那附近已經有一拍了。'; render(); },
    });
    if (st.msg) put(view, h('p', { class: 'fine', role: 'status', text: st.msg }));
    // 回放
    const pp = h('div', { class: 'card' }, h('h3', { text: '骨架回放' }));
    const ph = h('div', { class: 'table-tennis-replay' });
    put(pp, ph);
    put(view, pp);
    player = createPosePlayer(ph, { videoUrl: st.url, width: st.raw.width, height: st.raw.height, frames: st.raw.frames, slow: st.raw.slow || 1, label: '揮拍回放' });
    // 每一拍
    const cols = METRICS_TT;
    const tbl = h('table', { class: 'table-tennis-stats', id: 'table-tennis-strokes' }, h('thead', {}, h('tr', {}, ['#', '時間', '拍型', ...cols.map(m => `${m.name}${m.unit ? `（${m.unit}）` : ''}${m.unstable ? '（不穩定）' : ''}`), ''].map(x => h('th', { text: x })))));
    const tb = h('tbody');
    for (const s of r.strokes) {
      if (s.removed) continue;
      put(tb, h('tr', { 'data-stroke': s.no },
        h('td', { text: String(s.no) }),
        h('td', {}, h('button', { type: 'button', class: 'linkish', onclick: () => player?.seek(s.t) }, fmtTime(s.t))),
        h('td', {}, h('select', { 'aria-label': `第 ${s.no} 拍的拍型`, 'data-f': 'type', onchange: (e) => { s.handOverride = e.target.value || null; recompute(r, S); render(); } },
          h('option', { value: '', selected: s.handOverride ? null : true }, `自動猜：${TYPE_NAME[s.handAuto]}${SHOW_DRIVE_LOOP && s.style !== 'none' ? STYLE_NAME[s.style] : ''}`),
          ['FH', 'BH'].map(x => h('option', { value: x, selected: s.handOverride === x ? true : null }, TYPE_NAME[x])))),
        cols.map(m => h('td', { class: 'mono', text: appliesTo(m.key, s.strokeHand) ? fmtMetric(m.key, s.metrics[m.key]) + (m.key === 'wristPeak' && r.underestimate && s.metrics[m.key] != null ? '（低估）' : '') : '—' })),
        h('td', {}, h('button', { type: 'button', class: 'btn small table-tennis-danger', 'data-act': 'remove', onclick: () => { s.removed = true; recompute(r, S); st.msg = `已移除一拍（${fmtTime(s.t)}）。`; render(); } }, '移除'))));
    }
    put(tbl, tb);
    put(view, h('div', { class: 'card' }, h('h3', { text: '每一拍' }), h('div', { class: 'table-wrap' }, tbl),
      h('p', { class: 'fine', text: `拍型由引拍時手腕在身體哪一側判斷（靠近中線時看肩膀轉動方向）。這是自動猜的：公開影片只有正手，分不分得出反手沒有測過，請逐拍確認。${SHOW_DRIVE_LOOP ? '' : '攻球／拉球的自動分類沒有通過公開影片驗證，只列出「揮拍軌跡仰角」數值，不貼標籤。'}膝蓋角度在髖、膝、踝看不清楚（例如球桌擋住）時不回報。` })));
    // 穩定度
    const stab = h('div', { class: 'card', id: 'table-tennis-stability' }, h('h3', { text: '穩定度（≥ 8 拍）' }));
    const unst = (m) => (m.unstable ? '（不穩定）' : '');
    const GROUP_NAME = { ALL: '全部拍（不分正反手）', FH: '正手（你確認過的拍）', BH: '反手（你確認過的拍）' };
    for (const g of ['ALL', 'FH', 'BH']) {
      const sb = r.stability[g];
      if (!sb.enough) { put(stab, h('p', { class: 'fine', text: `${GROUP_NAME[g]}：${sb.n} 拍，不到 8 拍，不算穩定度。` })); continue; }
      put(stab, h('h4', { text: `${GROUP_NAME[g]}（${sb.n} 拍）` }), h('div', { class: 'table-wrap' }, h('table', { class: 'table-tennis-stats', 'data-group': g },
        h('thead', {}, h('tr', {}, ['指標', '平均', '標準差', '變異係數', '後三分之一 − 前三分之一'].map(x => h('th', { text: x })))),
        h('tbody', {}, cols.filter(m => g === 'ALL' || appliesTo(m.key, g)).map(m => { const v = sb.metrics[m.key]; return h('tr', {}, h('td', { text: m.name + unst(m) }), h('td', { class: 'mono', text: v?.mean != null ? fmtMetric(m.key, v.mean) : '—' }), h('td', { class: 'mono', text: v?.sd != null ? fmtMetric(m.key, v.sd) : '—' }), h('td', { class: 'mono', text: v?.cv != null ? `${(v.cv * 100).toFixed(0)}%` : '—' }), h('td', { class: 'mono', text: v?.drift != null ? fmtMetric(m.key, v.drift) : '—（兩段各要 5 拍）' })); })))),
        h('p', { class: 'fine', text: `節奏穩定度（間隔的變異係數）：${sb.rhythmCv != null ? `${(sb.rhythmCv * 100).toFixed(0)}%` : '—'}。` }));
    }
    put(stab, h('p', { class: 'fine', text: '引拍轉肩、肩髖扭轉只在正手量；「全部拍」裡這兩項依自動猜的拍型取值。' }));
    put(view, stab);
    // 指標隨拍序
    const lc = h('div', { class: 'card' }, h('h3', { text: '指標隨拍序' }));
    const metricSel = h('select', { id: 'table-tennis-metric', 'aria-label': '指標' }, cols.map(m => h('option', { value: m.key }, m.name + (m.unstable ? '（不穩定）' : ''))));
    const lch = h('div');
    const s0 = (ss) => (ss.every(s => s.typeSource === 'manual') && ss.length ? '你確認的' : '含自動猜');
    const drawLine = () => {
      lch.textContent = '';
      const key = metricSel.value;
      const live = r.strokes.filter(s => !s.removed);
      lineChart(lch, { height: 170, series: ['FH', 'BH'].map((hd, k) => { const ss = live.filter(s => s.strokeHand === hd); return { name: `${TYPE_NAME[hd]}（${s0(ss)}）`, color: k ? cssVar('--s1', '#EE6C4D') : cssVar('--s2', '#2FAFC0'), x: ss.map(s => s.no), y: ss.map(s => s.metrics[key] ?? NaN) }; }), xLabel: '第幾拍' });
      lch.prepend(h('p', { class: 'fine', text: `${METRICS_TT.find(m => m.key === key).name}${METRICS_TT.find(m => m.key === key).unstable ? '（不穩定：重跑一次可能差到 6–10°）' : ''}` }));
    };
    metricSel.addEventListener('change', drawLine);
    put(lc, metricSel, lch);
    put(view, lc);
    drawLine();
    // 匯出
    const out = h('pre', { class: 'table-tennis-exporttext', hidden: true });
    put(view, h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', id: 'table-tennis-stroke-csv', onclick: async () => { const text = sessionCsv(r, { model: 'full', fileName: st.file?.name || '模擬資料' }); await saveFile(ctx.getDownloads, 'table-tennis-strokes.csv', text, 'text/csv', (msg) => { out.hidden = false; out.textContent = `${msg}\n\n${text}`; }); } }, '匯出 CSV'),
      h('button', { type: 'button', class: 'btn ghost', onclick: () => { release(); ctx.show('home'); } }, '回首頁')), out);
  }

  return {
    state: st, homeButtons, enabled: strokeEnabled,
    onLeave() { st.abort?.abort(); release(); },
    resetEngine() { resetPoseEngine(); },
    /** e2e 用：注入姿勢序列（照網球示範的做法，不依賴模型檔）。 */
    inject(raw, opts = {}) { release(); st.demo = !!opts.demo; st.file = null; finish(raw, opts); },
  };
}
