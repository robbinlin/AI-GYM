// 高爾夫結果頁的新呈現（docs/SPORTS_SCIENCE_SPEC.md A.7、B.3）：掛在共用的揮擊結果頁（swing-result.js）上。
//   - 數字總表與一行中性摘要（指標卡片前面）
//   - 3D 人形（共用的 figure3d：四個視角、可拖曳）與示意球桿（虛線、半透明、可以關掉；不拿來算任何數字）
//   - 自動定格：播到上桿頂點與估計擊球各停一次，標出該事件適用的數字（共用的 freeze）
//   - 下桿的動力鏈時間條與引導手的峰值速度（共用的 kinseq-bar、estimate-view）
//   - 紀錄（共用的 createStore，只存數字與骨架片段）與兩次對照（共用的 compare-view；結論只有四種中性用語）
// 高爾夫是「只給數字」：參考骨架與總評一句話的閘門關閉（golf/gates.js），這裡只在閘門打開時才會畫。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { createFigureViewer, viewButtons } from './shared/figure3d.js';
import { createFreeze } from './shared/freeze.js';
import { createCompareView } from './shared/compare-view.js';
import { kinseqBar } from './shared/kinseq-bar.js';
import { estEl } from './shared/estimate-view.js';
import { createStore } from './shared/progress-store.js';
import { CONF_NAME } from '../sports/swing/confidence.js';
import { gateOf } from '../sports/shared/estimate.js';
import { KINSEQ_DEFAULTS } from '../sports/shared/kinseq.js';
import { GOLF_GATES } from '../sports/golf/gates.js';
import { golfScience, HAND_TITLE, HAND_MIN_FPS } from '../sports/golf/science.js';
import { golfTableRows, golfOneLine, golfFreezeStops, clubSegment, CLUB_LEGEND, UNVERIFIED_NOTE, golfRecord, validateRecord, summarizeRecord, golfCompare, clipPane, COMPARE_ANCHORS, VIEW_NAME } from '../sports/golf/view.js';
import { golfReference, golfVerdict } from '../sports/golf/correct.js';

export const HISTORY_PREFIX = 'motionlab.golf.history.';
let storeSingleton = null;
/** 紀錄庫（整個頁面共用一個）。 */
export function golfStore() {
  storeSingleton ??= createStore({ prefix: HISTORY_PREFIX, version: 1, limits: { records: 60, bytes: 1_500_000 }, validate: validateRecord, summarize: summarizeRecord });
  return storeSingleton;
}
const fmtDate = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '—'; };
const num = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '—');

/** 見檔頭。o：{ id, view, page, res, raw, demo, heightM, state }。回傳 { select(i), destroy() }。 */
export function attachGolfView(o) {
  const { id, view, page, res, raw } = o;
  const heightM = o.heightM ?? null;
  const sci = golfScience(res, { heightM });
  const refOn = gateOf(GOLF_GATES, 'refSkeleton') !== 'hidden', verdictOn = gateOf(GOLF_GATES, 'verdict') !== 'hidden';
  const pub = { sci, viewer: null, freeze: null, compare: null, store: golfStore() };
  if (o.state) o.state.golfView = pub;
  const cleanups = [];
  let cur = 0;

  // ---------- 數字總表（指標卡片前面） ----------
  const numbers = h('section', { class: 'card golf-numbers', id: `${id}-numbers` });
  view.querySelector(`#${id}-metrics`)?.before(numbers);
  function renderNumbers(i) {
    const rep = res.reps[i];
    numbers.textContent = '';
    const rows = golfTableRows(rep, res, { heightM });
    const tb = h('tbody');
    for (const r of rows) {
      const cm = r.cm ? estEl(r.cm, { unit: 'cm', digits: 0, name: `${r.name}的公分數` }) : null;
      tb.append(h('tr', { 'data-golf-num': r.key, class: r.ok ? 'swing-ok' : 'swing-na' },
        h('th', { scope: 'row' }, r.name, r.unverified ? h('small', { class: 'swing-unv' }, UNVERIFIED_NOTE) : null),
        h('td', { class: 'mono' }, r.text), h('td', {}, cm || (r.cm ? '—' : '')), h('td', {}, r.kind), h('td', {}, r.conf)));
    }
    numbers.append(...[
      h('div', { class: 'card-head' }, h('h2', {}, '這一桿的數字'), h('span', { class: 'sub' }, `第 ${i + 1} 次・只顯示數字`)),
      h('p', { class: 'golf-oneline', 'data-golf': 'oneline' }, golfOneLine(rep, res, { heightM })),
      verdictOn ? h('p', { class: 'golf-verdict', 'data-golf': 'verdict' }, golfVerdict(rep, res)) : null,
      h('div', { class: 'table-wrap' }, h('table', { class: 'swing-table golf-numtable' },
        h('thead', {}, h('tr', {}, h('th', {}, '項目'), h('th', {}, '數值'), h('th', {}, '約略公分'), h('th', {}, '種類'), h('th', {}, '信心'))), tb)),
      h('p', { class: 'fine' }, `「約略公分」是倍身高 × 你填的身高，標「估計」與 ±；沒填身高時不顯示。節奏要每秒 60 格以上，而且起桿要在逐格檢視確認過。${heightM ? '' : '身高在首頁設定裡填。'}`)].filter(Boolean));
  }

  // ---------- 3D 人形與示意球桿（逐格檢視後面） ----------
  const fig = h('section', { class: 'card golf-fig', id: `${id}-3d` });
  view.querySelector(`#${id}-viewer`)?.after(fig);
  const stage = h('div', { class: 'golf-fig-stage', id: `${id}-3d-stage` });
  const clubBox = h('input', { type: 'checkbox', checked: true, 'data-golf': 'club-toggle' });
  const legend = h('p', { class: 'fine golf-club-legend', 'data-golf': 'club-legend' }, CLUB_LEGEND, '（虛線、半透明；不拿來算任何數字）');
  const viewsHost = h('div', { class: 'golf-fig-views' });
  const msg = h('p', { class: 'notice', hidden: true, 'data-golf': 'no-webgl' }, '這個瀏覽器沒有開啟 WebGL，無法顯示 3D 人形。其他數字不受影響。');
  fig.append(h('div', { class: 'card-head' }, h('h2', {}, '3D 人形'), h('span', { class: 'sub' }, '拖曳旋轉、兩指或滾輪縮放')),
    stage, msg, h('div', { class: 'actions golf-fig-ctl' }, viewsHost, h('label', { class: 'check' }, clubBox, ' 顯示示意球桿')), legend,
    h('p', { class: 'fine' }, '深度是模型從單一鏡頭推估的：3D 人形用來看形狀，不適合拿來量角度。'));
  let viewer = null, seg0 = null;
  function buildViewer(i) {
    viewer?.dispose(); viewer = null; pub.viewer = null; viewsHost.textContent = '';
    const rep = res.reps[i], S = res.segments[rep.seg].S;
    const a = Math.max(0, rep.a ?? 0), b = Math.min(S.n - 1, rep.b ?? S.n - 1);
    seg0 = { S, a };
    const frames = S.world.slice(a, b + 1);
    const ref = refOn ? golfReference(res, rep)?.frames || null : null;   // 閘門關閉時不給參考骨架
    viewer = createFigureViewer(stage, {
      frames, ref, label: '高爾夫揮桿的 3D 人形',
      props: [{ id: 'club', name: '示意球桿', color: 0xffc857, dashed: true, opacity: 0.5, of: 'you', visible: clubBox.checked, segment: (pose) => clubSegment(pose) }],
    });
    msg.hidden = !!viewer;
    if (!viewer) return;
    pub.viewer = viewer;
    if (!refOn) viewer.setMode('you');
    viewsHost.append(viewButtons(viewer));
    syncViewer(page.player?.time ?? rep.t);
  }
  function syncViewer(t) { if (viewer && seg0) viewer.setFrame(Math.round((t - seg0.S.t0) * seg0.S.fps) - seg0.a); }
  clubBox.addEventListener('change', () => { viewer?.setProp('club', clubBox.checked); legend.style.opacity = clubBox.checked ? '1' : '0.55'; });
  if (page.player) cleanups.push(page.player.onTime((t) => syncViewer(t)));

  // ---------- 自動定格（逐格檢視卡片裡的開關） ----------
  const freezeBox = h('input', { type: 'checkbox', checked: true, 'data-golf': 'freeze-toggle' });
  const freezeCtl = [h('div', { class: 'actions golf-freeze-ctl' }, h('label', { class: 'check' }, freezeBox, ' 播到上桿頂點與擊球時自動定格')),
    h('p', { class: 'fine golf-freeze-note' }, '定格上只標信心「中」以上的數字；還沒有用實拍影片檢查過的項目會寫出來。')];
  view.querySelector(`#${id}-viewer`)?.append(...freezeCtl);
  let freeze = null;
  function buildFreeze(i) {
    freeze?.destroy(); freeze = null; pub.freeze = null;
    if (!page.player) return;
    const stops = golfFreezeStops(res.reps[i], res, { heightM }).map(s => ({ t: s.t, name: s.name, labels: s.labels.map(L => ({ title: L.title, value: L.value, note: L.note, anchor: L.anchor })) }));
    freeze = createFreeze({ player: page.player, stops, holdSec: 2.5, width: raw.width || 1, height: raw.height || 1, enabled: freezeBox.checked });
    pub.freeze = freeze;
  }
  freezeBox.addEventListener('change', () => freeze?.setEnabled(freezeBox.checked));

  // ---------- 下桿的動力鏈與手速（3D 人形後面） ----------
  const kin = h('section', { class: 'card golf-kinseq', id: `${id}-kinseq` });
  fig.after(kin);
  function renderKin(i) {
    const r = sci.reps[i];
    kin.textContent = '';
    const kinShown = r.seq && !r.seq.gapsShown ? { ...r.kin, gaps: [] } : r.kin;   // seqGap 的閘門關掉時不畫間隔
    const bar = r.seq ? kinseqBar(kinShown, { t0: r.window?.t0, t1: r.window?.t1, title: '下桿的動力鏈順序' }) : null;
    const gapPm = r.seq?.gapsShown && r.kin.resolvable ? h('p', { class: 'fine', 'data-golf': 'gap-pm' }, `間隔與時刻都是估計，誤差約 ±1 格（這段影片 ±${Math.round(1000 / r.fps)} 毫秒）；信心${CONF_NAME[r.conf] || '—'}。`) : null;
    const demoNote = o.demo && r.kin.resolvable ? h('p', { class: 'fine', 'data-golf': 'demo-seq' }, '模擬資料：示範的合成動作裡骨盆和軀幹是同時轉的，所以順序不代表真人的揮桿。') : null;
    const hand = estEl(r.handSpeed, { unit: 'm/s', digits: 1, name: HAND_TITLE });
    kin.append(...[h('div', { class: 'card-head' }, h('h2', {}, '下桿的動力鏈與手速'), h('span', { class: 'sub' }, '運科估計，只供參考')),
      h('p', { class: 'fine' }, `從上桿頂點到估計擊球，骨盆、軀幹、引導手的上臂、引導手各自最快的時刻。相鄰兩段常只差 20–50 毫秒，要每秒 ${KINSEQ_DEFAULTS.minFps} 格以上的慢動作才分得出先後。`),
      bar || h('p', { class: 'fine' }, '—'), gapPm, demoNote,
      hand ? h('p', { class: 'golf-hand', 'data-golf': 'hand-speed' }, `${HAND_TITLE}：`, hand) : null,
      h('p', { class: 'fine' }, `手的峰值速度要每秒 ${HAND_MIN_FPS} 格以上與身高。球桿、球都沒有被偵測：桿頭速度、桿面、擊球點、球速與轉速這裡都不估。`)].filter(Boolean));
  }

  // ---------- 紀錄與兩次對照（匯出前面） ----------
  const hist = h('section', { class: 'card golf-history', id: `${id}-history` });
  (view.querySelector(`#${id}-export`) || view.lastElementChild)?.before(hist);
  const store = pub.store;
  const saveMsg = h('span', { class: 'fine', role: 'status', 'data-golf': 'save-msg' });
  const btnSave = h('button', { type: 'button', class: 'btn', 'data-golf': 'save' }, '存到這台裝置的紀錄');
  const listHost = h('div', { class: 'golf-hist-list' });
  const cmpHost = h('div', { class: 'golf-cmp', 'data-golf': 'compare' });
  hist.append(h('div', { class: 'card-head' }, h('h2', {}, '紀錄與兩次對照'), h('span', { class: 'sub' }, '只存在這台裝置')),
    h('div', { class: 'actions' }, btnSave, saveMsg),
    h('p', { class: 'fine' }, '存的是每一次的數字和選中那一次的骨架（畫面座標），不存影片、不存身高，也不會上傳。對照時兩邊停在同一個動作階段（準備、上桿頂點、估計擊球），可以一起逐格。'),
    listHost, cmpHost);
  const curRecord = () => golfRecord(res, { demo: o.demo, clipRep: cur, width: raw.width, height: raw.height });
  btnSave.addEventListener('click', () => {
    const r = store.save(curRecord());
    saveMsg.textContent = r.ok ? `已存（第 ${cur + 1} 次的骨架）。` : r.reason === 'limit' ? '紀錄已滿，請先刪掉幾筆。' : r.reason === 'readonly' ? '這是新版程式存的紀錄，這一版不能改。' : '沒有存成功。';
    renderList();
  });
  function renderList() {
    listHost.textContent = '';
    const rows = store.list();
    if (!rows.length) { listHost.append(h('p', { class: 'fine', 'data-golf': 'hist-empty' }, '還沒有紀錄。')); return; }
    const tb = h('tbody');
    for (const r of rows) {
      const bCmp = h('button', { type: 'button', class: 'btn small', 'data-golf-cmp': r.id }, '和這次對照');
      const bDel = h('button', { type: 'button', class: 'btn small ghost', 'data-golf-del': r.id }, '刪除');
      bCmp.addEventListener('click', () => openCompare(r.id));
      bDel.addEventListener('click', () => { store.remove(r.id); if (pub.compare?.id === r.id) closeCompare(); renderList(); });
      tb.append(h('tr', { 'data-golf-hist': r.id },
        h('td', {}, fmtDate(r.at), r.demo ? h('small', { class: 'swing-unv' }, '模擬資料') : null), h('td', {}, VIEW_NAME[r.view] || r.view), h('td', { class: 'num' }, `${r.n ?? '—'} 次`),
        h('td', { class: 'num' }, Number.isFinite(r.shTurn) ? `${Math.round(r.shTurn)}°` : '—'), h('td', { class: 'num' }, Number.isFinite(r.tempo) ? `${num(r.tempo, 1)} : 1` : '—'),
        h('td', {}, h('div', { class: 'actions' }, bCmp, bDel))));
    }
    listHost.append(h('div', { class: 'table-wrap' }, h('table', { class: 'swing-table golf-histtable' },
      h('thead', {}, h('tr', {}, h('th', {}, '時間'), h('th', {}, '角度'), h('th', {}, '次數'), h('th', {}, '轉肩（中位數）'), h('th', {}, '節奏（中位數）'), h('th', {}, ''))), tb)));
  }
  function closeCompare() { pub.compare?.view?.destroy(); pub.compare = null; cmpHost.textContent = ''; }
  function openCompare(recId) {
    closeCompare();
    const g = store.get(recId);
    if (!g.ok) { cmpHost.append(h('p', { class: 'notice' }, '讀不到這筆紀錄。')); return; }
    const a = g.record, b = curRecord();
    const cmp = golfCompare(a, b);
    cmpHost.append(h('h3', {}, `之前（${fmtDate(a.at)}）和這次`), h('p', { class: 'fine' }, `數字是兩段各自所有揮桿的中位數；骨架是之前存的那一次和這次的第 ${cur + 1} 次。`));
    if (!cmp.ok) { cmpHost.append(h('p', { class: 'notice', 'data-golf': 'cmp-why' }, cmp.why)); pub.compare = { id: recId, cmp }; return; }
    const host = h('div', { class: 'golf-cmp-view' });
    const close = h('button', { type: 'button', class: 'btn small ghost', 'data-golf': 'cmp-close' }, '關閉對照');
    close.addEventListener('click', closeCompare);
    cmpHost.append(host, h('div', { class: 'actions' }, close));
    let cv = null;
    if (a.clip && b.clip) {
      const pa = clipPane(a.clip, '之前'), pb = clipPane(b.clip, '這次');
      const anchors = COMPARE_ANCHORS.filter(x => Number.isInteger(pa.anchors[x.key]) && Number.isInteger(pb.anchors[x.key]));
      cv = createCompareView(host, { panes: [pa, pb], anchors, anchor: anchors.find(x => x.key === 'TOP')?.key, rows: cmp.rows.map(r => ({ name: r.name, a: r.a, b: r.b, verdict: r.verdict, note: r.note })),
        note: '結論只說「數字變大、數字變小、差不多、無法判定」，不說進步或退步：高爾夫還沒有好壞的門檻。只用信心「中」以上的那幾次；差異要超過該項的量測雜訊才算變大或變小。' });
    } else host.append(h('p', { class: 'fine' }, '這筆紀錄沒有骨架片段，只列數字。'));
    pub.compare = { id: recId, cmp, view: cv };
  }

  function select(i) {
    cur = Math.max(0, Math.min(res.reps.length - 1, i | 0));
    renderNumbers(cur); buildViewer(cur); buildFreeze(cur); renderKin(cur);
    if (pub.compare) openCompare(pub.compare.id);
  }
  renderList();
  return {
    select,
    destroy() {
      for (const f of cleanups) { try { f?.(); } catch { /* 忽略 */ } }
      freeze?.destroy(); viewer?.dispose(); closeCompare();
      for (const el of [numbers, fig, kin, hist, ...freezeCtl]) el.remove();
      if (o.state?.golfView === pub) o.state.golfView = null;
    },
  };
}
