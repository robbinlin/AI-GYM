// 短跑的總結卡（docs/sprint/SPEC_V2.md 9.4）：版面用共用的 renderCard。只放有顯示的數字；一個都沒有時不能產生。
import { h } from './shared/dom.js';
import { renderCard, cardBlob } from './shared/summary-card.js';
import { saveBlob, canShareFile, shareFile } from './shared/share.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { MODES } from '../sports/sprint/modes.js';
import { NOTES, METRICS, SCALE_NAME, summaryTiles, errDigits, scalePct } from '../sports/sprint/export.js';

const SHORT = { meanSpeed: '均速 m/s', freq: '步頻 步/秒', length: '步長 m', contact: '觸地 毫秒', clearanceSec: '起跑離地 毫秒', lastSpeed: '末步 m/s', lastSplit: '分段 秒', flyTime: '區間 毫秒', flySpeed: '均速 m/s' };
/** renderCard 的內容（純函式）；沒有任何可以顯示的數字 → null。 */
export function cardSpec(r, o = {}) {
  if (!r?.ok) return null;
  const tiles = summaryTiles(r).filter(t => t.est.show);
  const cols = ['freq', 'length', 'stepSpeed'].filter(k => r.steps.some(s => s.m[k].show));
  const rows = r.steps.slice(0, r.summary.nSteps).slice(0, 6);
  if (!tiles.length && !cols.length) return null;
  const two = (e, m) => (e.show ? [fmtNum(e.value, m.digits), fmtNum(e.err ?? 0, errDigits(e.err, m.digits))] : ['—', '']);
  // 磚的寬度放不下「0.126 ±0.007」，三位小數的秒改寫成毫秒
  const d = o.at || new Date(), H = r.calib.kind === 'height' && r.quality.lengthOk;
  return {
    eyebrow: `短跑・${MODES[r.mode].name}・${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}${o.demo ? `・${NOTES.C11}` : ''}`,
    title: `畫面裡的 ${r.summary.nSteps} 步（估計值 ± 誤差）`,       // 磚裡放不下「估計」標籤，寫在磚的正上方
    tiles: tiles.slice(0, 4).map(t => { const ms = t.digits === 3 && t.unit === '秒', E = t.est, [v, e] = ms ? two({ ...E, value: E.value * 1000, err: (E.err ?? 0) * 1000 }, { digits: 0 }) : two(E, t); return { k: SHORT[t.key], v, u: `±${e}` }; }),
    sections: cols.length ? [{ kind: 'table', title: '每一步', columns: cols.flatMap(k => [`${{ freq: '步頻', length: '步長', stepSpeed: '速度' }[k]}`, '±']), rows: rows.map(s => ({ name: `第 ${s.index} 步`, color: s.foot === 'A' ? '#EE6C4D' : '#2FAFC0', cells: cols.flatMap(k => two(s.m[k], METRICS[k])) })) }] : [],
    footer: [[NOTES.C1, 'muted'], [H ? NOTES.C3(scalePct(r) ?? '—') : `比例尺來源：${r.quality.lengthOk ? `${SCALE_NAME[r.calib.kind]}${scalePct(r) != null ? `（±${scalePct(r)} %）` : ''}` : '沒有'}；± 是 1 個標準差。`, 'muted'], [NOTES.C12, 'warn']],
  };
}
/** 卡片面板。回傳 { sync(r, o) }：每次結果改變時呼叫，更新按鈕能不能按。 */
export function cardPanel(ctx, btn, host, msg) {
  let spec = null, name = 'sprint';
  btn.addEventListener('click', async () => {
    if (!spec) return;
    host.hidden = false; host.textContent = '';
    try { await document.fonts?.ready; } catch { /* 沒有字型也照畫 */ }
    const canvas = renderCard(spec, { canvas: h('canvas', { class: 'sprint-card-canvas', role: 'img', 'aria-label': '總結卡' }) });
    const blob = await cardBlob(canvas), file = new File([blob], `${name}.png`, { type: 'image/png' });
    host.append(canvas, h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', id: 'sprint-card-save', onclick: async () => { const s = await saveBlob(ctx.getDownloads, file.name, blob); if (s !== 'declined') msg('已存成圖片。'); } }, '存成圖片'),
      canShareFile(file) ? h('button', { type: 'button', class: 'btn', onclick: () => shareFile(file, '短跑總結') }, '分享') : null));
  });
  return { sync(r, o = {}) { spec = cardSpec(r, o); name = o.name || name; btn.disabled = !spec; host.hidden = true; host.textContent = ''; return !!spec; }, get spec() { return spec; } };
}
