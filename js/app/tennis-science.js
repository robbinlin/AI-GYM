// 網球結果頁的「揮擊時序與手速」卡片（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3）：每一拍一條動力鏈時間條（畫在逐拍數據表上方）、
// 手的峰值速度（估計 ±）、擊球密度（量測）、同一拍型的一致性（估計 ±，≥ 5 拍）。純計算在 js/sports/tennis/science.js；閘門在 gates.js。
// 網球沒有自己的樣式檔：只用共用的類別（card、fine、table-wrap、.est-、.kinseq-）。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { kinseqBar } from './shared/kinseq-bar.js';
import { estEl } from './shared/estimate-view.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { tennisScience, HAND_TITLE, HAND_MIN_FPS, CONSIST_MIN, FPS_TOL, SEQ_MIN_FPS } from '../sports/tennis/science.js';

/** 畫卡片內容。host：#tn-science。回傳 tennisScience 的結果（e2e 與測試用）。 */
export function renderTennisScience(host, raw, res, { heightM = null, onPick = null } = {}) {
  host.textContent = '';
  const sci = tennisScience(raw, res, { heightM });
  const fps = Number.isFinite(sci.fps) ? Math.round(sci.fps) : null;
  host.append(
    h('div', { class: 'card-head' }, h('h2', {}, '揮擊時序與手速'), h('span', { class: 'sub' }, '運科估計，只供參考')),
    h('p', { class: 'tn-sci-rate', 'data-tn-sci': 'rate' }, '擊球密度：', estEl(sci.strokeRate, { unit: '拍／分', digits: 1, name: '擊球密度' }) || '—',
      sci.strokeRate.show ? h('span', { class: 'fine' }, `（${sci.strokeRate.n} 拍、${fmtNum(sci.strokeRate.span, 1)} 秒；漏找或多找一拍都會讓它變）`) : null));
  // 這一版網球每秒只取 30 格分析：動力鏈與手速都不可能有數字。整張卡片說一次就好，不逐拍重複，也不叫人改拍慢動作（拍了也一樣）
  const off = !(sci.fps >= HAND_MIN_FPS - FPS_TOL);
  if (off) {
    host.append(h('p', { class: 'notice', 'data-tn-sci': 'off' }, `動力鏈順序要每秒 ${SEQ_MIN_FPS} 格以上、手的峰值速度要每秒 ${HAND_MIN_FPS} 格以上的分析；這一版網球不論影片幀率，都是每秒取 30 格分析${fps ? `（這段是每秒 ${fps} 格）` : ''}，所以這兩項還不能顯示。`));
  } else {
    host.append(h('p', { class: 'fine' }, `動力鏈時間條：骨盆、軀幹、上臂、手各自轉得（手是移動得）最快的時刻，範圍是前揮開始到擊球。相鄰兩段常只差 20–50 毫秒，要每秒 ${SEQ_MIN_FPS} 格以上才列順序；間隔與時刻的誤差約 ±1 格（這段 ±${Math.round(1000 / sci.fps)} 毫秒）。`));
    const list = h('div', { class: 'tn-sci-list' });
    for (const s of sci.strokes) {
      const st = res.strokes[s.index];
      const head = h('button', { type: 'button', class: 'btn small ghost', 'data-tn-sci-pick': String(s.index), onclick: () => onPick?.(s.index) }, `第 ${s.index + 1} 拍・${st?.typeName || ''}`);
      const kinShown = s.seq && !s.seq.gapsShown ? { ...s.kin, gaps: [] } : s.kin;   // seqGap 的閘門關掉時不畫間隔
      const bar = s.seq ? kinseqBar(kinShown, { t0: s.window.t0, t1: s.window.t1, title: `第 ${s.index + 1} 拍的動力鏈順序` }) : null;
      const hand = estEl(s.handSpeed, { unit: 'm/s', digits: 1, name: HAND_TITLE });
      list.append(h('div', { class: 'tn-sci-row', 'data-tn-sci-stroke': String(s.index), style: { borderTop: '1px solid var(--line)', padding: '8px 0' } },
        head, bar,
        hand ? h('p', { class: 'tn-sci-hand', 'data-tn-sci': 'hand', style: { margin: '4px 0 0', fontSize: '13px' } }, `${HAND_TITLE}：`, hand) : null));
    }
    host.append(list, h('p', { class: 'fine' }, `手的峰值速度要每秒 ${HAND_MIN_FPS} 格以上與身高；量的是手腕（相對骨盆），不是拍頭。`));
  }
  host.append(h('p', { class: 'fine' }, '球拍、球、擊球點、轉速都沒有被偵測，這裡不估。'));
  const rows = sci.consist.filter(r => r.e.level !== 'hidden');
  const shown = rows.filter(r => r.e.show), withheld = rows.filter(r => !r.e.show);
  const cons = h('div', { 'data-tn-sci': 'consist' }, h('h3', {}, '每一拍之間的差異（同一拍型）'));
  if (!rows.length) cons.append(h('p', { class: 'fine' }, `同一種拍型要有 ${CONSIST_MIN} 拍以上（不算不完整的拍）才算。`));
  if (shown.length) {
    const tb = h('tbody');
    for (const r of shown) tb.append(h('tr', { 'data-tn-cons': `${r.type}.${r.key}` }, h('td', {}, r.typeName), h('td', {}, r.name), h('td', { class: 'num' }, String(r.n)), h('td', {}, estEl(r.e, { unit: r.unit, digits: 1, name: r.name }))));
    cons.append(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, '拍型'), h('th', {}, '項目'), h('th', {}, '拍數'), h('th', {}, '每拍差異（扣掉量測雜訊的標準差）'))), tb)));
  }
  if (withheld.length) cons.append(h('p', { class: 'fine', 'data-tn-sci': 'consist-withheld' }, `${withheld.map(r => `${r.typeName}${r.name}`).join('、')}：拍數還不夠多或差異在量測雜訊以內，估不準，不列數字（標準差本身的誤差要在 30 % 以內，通常要十幾拍）。`));
  if (rows.length) cons.append(h('p', { class: 'fine' }, '扣掉的是單一拍的量測雜訊（暫定值），用的拍子和指標和「兩次對照」相同。'));
  host.append(cons);
  return sci;
}
