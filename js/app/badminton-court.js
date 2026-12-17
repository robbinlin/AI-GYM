// 球場圖點選器：固定「我方在下、對方在上」（規格 2.3），6 列 × 3 欄，加上「出界」「掛網」。
// 區域與畫面格子的對應只用 zones.js 的 zoneToScreen／screenToZone，這裡不自己算左右，免得和 3D 重播相反。
// 擊球方的半場點的是「起點」，接球方的半場點的是「落點」；一個畫面兩種用途，點哪一邊就是哪一個，不用切換模式。
import { zoneToScreen, screenToZone, ZONE_NAME } from '../sports/badminton/zones.js';
import { h } from './badminton-dom.js';

/**
 * o：{ hitTeam:'Us'|'Opp', startZone, startSrc, endZone, endSrc, onStart(z|null), onEnd(z), names:{Us,Opp}, compact }
 * 回傳一個元素。
 */
export function courtPicker(o) {
  const wrap = h('div', { class: 'bm-court-wrap' });
  const grid = h('div', { class: 'bm-court', role: 'grid', 'aria-label': '球場圖：上面是對方半場，下面是我方半場' });
  const recvTeam = o.hitTeam === 'Us' ? 'Opp' : 'Us';
  const cells = [];
  for (let r = 0; r < 6; r++) {
    if (r === 3) grid.append(h('div', { class: 'bm-net', 'aria-hidden': 'true' }, h('span', {}, '球網')));
    for (let c = 0; c < 3; c++) {
      const { team, zone } = screenToZone(r, c);
      const isHit = team === o.hitTeam;
      const isStart = isHit && o.startZone === zone;
      const isEnd = !isHit && o.endZone === zone;
      const cls = ['bm-cell', team === 'Us' ? 'us' : 'opp', isHit ? 'hit' : 'recv', zone % 3 === 2 ? 'mid' : ''];
      if (isStart) cls.push('start', o.startSrc || 'manual');
      if (isEnd) cls.push('end', o.endSrc || 'manual');
      const label = isHit ? `起點 ${zone} ${ZONE_NAME[zone]}` : `落點 ${zone} ${ZONE_NAME[zone]}`;
      const b = h('button', {
        type: 'button', class: cls.join(' '), 'data-team': team, 'data-zone': String(zone), 'aria-label': `${team === 'Us' ? '我方' : '對方'}半場 ${label}`,
        'aria-pressed': isStart || isEnd ? 'true' : 'false',
        onclick: () => (isHit ? o.onStart(isStart && o.startSrc === 'manual' ? null : zone) : o.onEnd(zone)),
      }, h('b', {}, String(zone)), h('small', {}, ZONE_NAME[zone]),
      isStart ? h('i', { class: 'bm-cell-tag' }, o.startSrc === 'auto' ? '起・自動' : '起') : null,
      isEnd ? h('i', { class: 'bm-cell-tag' }, o.endSrc === 'auto' ? '落・自動' : '落') : null);
      cells.push(b);
      grid.append(b);
    }
  }
  // 半場標示：誰在擊球、誰在接球
  const side = (team) => h('span', { class: `bm-court-side ${team === o.hitTeam ? 'hit' : 'recv'}` }, `${o.names?.[team] || (team === 'Us' ? '我方' : '對方')}・${team === o.hitTeam ? '擊球方（點起點）' : '接球方（點落點）'}`);
  wrap.append(side('Opp'), grid, side('Us'));
  const special = h('div', { class: 'bm-court-special' });
  for (const [z, label] of [['OUT', '出界'], ['NET', '掛網']]) {
    const on = o.endZone === z;
    special.append(h('button', { type: 'button', class: `bm-choice big${on ? ' on ' + (o.endSrc || 'manual') : ''}`, 'data-zone': z, 'aria-pressed': on ? 'true' : 'false', onclick: () => o.onEnd(z) }, label, h('kbd', { class: 'bm-key' }, z === 'OUT' ? 'O' : 'N')));
  }
  wrap.append(special);
  return wrap;
}

/** 測試與鍵盤用：某隊某區在畫面上的位置（列、欄）。 */
export const cellOf = (team, zone) => zoneToScreen(team, zone);
