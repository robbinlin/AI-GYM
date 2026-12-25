// 硬舉與臥推多出來的結果卡片（掛在 lift-extra 容器；docs/lifts/SPEC.md 2.2）。
import { h } from './shared/dom.js';
import { benchSetStats } from '../core/exercises/bench.js';
import { shownPose } from '../core/exercises/deadlift.js';

const fin = Number.isFinite;
const fx = (v, d = 2) => (fin(v) ? v.toFixed(d).replace('-', '−') : '—');

function table(cols, rows, onRow) {
  return h('div', { class: 'table-wrap' }, h('table', { class: 'lift-rep-table' },
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { scope: 'col' }, c[0], c[2] ? h('span', { class: 'unit', text: ' ' + c[2] }) : null)))),
    h('tbody', {}, rows.map((r, i) => h('tr', { 'data-rep': r.index, onclick: () => onRow?.(i) }, cols.map(c => h('td', { text: c[1](r, i) })))))));
}

/** 硬舉：起槓姿勢、髖先起、過膝、飄離、鎖定、中途停住。 */
export function renderDeadliftCard(host, { res, seek }) {
  const P = res.poseReps || [];
  const card = h('div', { class: 'card lift-dl-card', id: 'lift-deadlift' });
  card.append(h('div', { class: 'card-head' }, h('h2', { text: '硬舉的指標' }), h('span', { class: 'sub', text: '每一下，數字，參考值' })));
  const judged = res.diag?.judged;
  // 拒絕規則（看不清楚、角度偏、相撲站姿、鏡頭在動）不通過時，對應的數字拿掉（顯示「—」）
  const p = (i) => shownPose(P[i], judged);
  const cols = [
    ['下', r => '#' + r.index],
    ['起槓 髖／膝／軀幹', (r, i) => `${fx(p(i).hipStart, 0)}／${fx(p(i).kneeStart, 0)}／${fx(p(i).trunkStart, 0)}`, '°'],
    ['槓鈴相對足中', (r, i) => fx(p(i).barVsFootStartCm, 1), 'cm'],
    ['髖先起', (r, i) => fx(p(i).hipLead, 2), ''],
    ['過膝位置', (r, i) => fx(p(i).romAtKneePct, 0), '% 行程'],
    ['往前飄離', (r, i) => fx(p(i).barDriftCm, 1), 'cm'],
    ['鎖定 髖／膝', (r, i) => `${fx(p(i).lockHip, 0)}／${fx(p(i).lockKnee, 0)}`, '°'],
    ['鎖定軀幹', (r, i) => fx(p(i).lockLean, 0), '°'],
    ['中途停頓', r => (r.hitchWhole ? `停 ${fx(r.hitchSec, 2)} s` : '—')],
    ['地上停留', r => fx(r.floorPause, 1), 's'],
  ];
  card.append(table(cols, res.reps, (i) => seek?.(res.reps[i].tStart - 0.2)));
  const notes = [];
  notes.push('起槓姿勢取離地前 0.1 秒的中位數；髖先起＝起槓前 40% 時間內，髖上升占全程的比例減去肩上升的比例。鎖定取到頂後 0.3 秒內的最大值，軀幹負值是後仰。');
  notes.push('這些數字還沒有參考範圍，不要拿來判斷動作好壞：公開影片裡動作看起來正常的示範者，髖先起也有 0.4–0.6，站直時的 2D 膝角也只有 162–171°。');
  if (judged && !judged.pose) notes.push('這次姿勢的數字拿掉了（「—」）：拍攝角度偏離側面、靠鏡頭那側的腿看不清楚、沒有姿勢資料，或勾選了相撲站姿，原因寫在最上面的提醒。');
  if (judged && judged.pose && !judged.path) notes.push(res.hasBar ? '鏡頭的移動無法補償，往前飄離的數字拿掉了（「—」）。' : '這次沒有追蹤到槓片，往前飄離的數字拿掉了（「—」）。');
  const hit = res.reps.filter(r => r.hitchWhole);
  if (hit.length) notes.push(`第 ${hit.map(r => r.index).join('、')} 下中途停頓：和舊版相同，平均速度與時間只算停住之後那一段；整下的數字在 CSV（hitch_whole_*），不進負荷–速度曲線。`);
  card.append(h('p', { class: 'fine', text: notes.join(' ') }));
  host.append(card);
}

/** 臥推：停頓與節奏、路徑、一致性、手肘角（看得清楚時）。 */
export function renderBenchCard(host, { res, seek }) {
  const P = res.poseReps || [];
  const st = benchSetStats(res);
  const card = h('div', { class: 'card lift-bench-card', id: 'lift-bench' });
  card.append(h('div', { class: 'card-head' }, h('h2', { text: '停頓與節奏' }), h('span', { class: 'sub', text: '數字，參考值' })));
  const elbow = P.some(p => p?.elbowOk);
  const cols = [
    ['下', r => '#' + r.index],
    ['下放', r => fx(r.ecc?.duration, 2), 's'],
    ['胸口停頓', r => fx(r.pauseSec, 2), 's'],
    ['推起', r => fx(r.duration, 2), 's'],
    ['反彈', r => (r.bounce ? '是' : '否')],
    [st.headKnown ? '推起往頭的方向' : '推起水平位移', r => fx(r.dxUpCm, 1), 'cm'],
    ['下放／推起差', r => fx(r.dxLoopCm, 1), 'cm'],
  ];
  if (elbow) cols.push(['手肘 最低點／鎖定', (r, i) => `${fx(P[i]?.elbowBottom, 0)}／${fx(P[i]?.elbowLock, 0)}`, '°']);
  card.append(table(cols, res.reps, (i) => seek?.((res.reps[i].ecc?.tStart ?? res.reps[i].tStart) - 0.2)));
  card.append(h('dl', { class: 'kv lift-kv' },
    h('dt', { text: '碰胸位置（最低點高度）的標準差' }), h('dd', { text: `${fx(st.touchSdCm, 1)} cm` }),
    h('dt', { text: '鎖定高度的標準差' }), h('dd', { text: `${fx(st.lockSdCm, 1)} cm` }),
    h('dt', { text: '反彈的下數' }), h('dd', { text: `${st.bounceN}／${res.reps.length}` })));
  const notes = ['臥推這一版只給數字：躺姿的姿勢模型沒有驗證過，路徑的好壞也沒有公認門檻。', '胸口停頓：下放最後 2 cm 以等減速外推到停住、推起最初 2 cm 以等加速外推到起動，兩者之間的時間（合成資料上誤差約 ±0.07 秒）。'];
  if (!st.headKnown) notes.push('判斷不出頭在哪一邊（影片沒有拍到出槓），水平位移只給絕對值。');
  if (!elbow && P.length) notes.push('躺著的姿勢模型常常抓不準，這次只給槓鈴的數字，不顯示手肘角度。');
  card.append(h('p', { class: 'fine', text: notes.join(' ') }));
  host.append(card);
}
