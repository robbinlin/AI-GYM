// 重量訓練與垂直跳的運科數據畫面（docs/SPORTS_SCIENCE_SPEC.md A.1、B.1、B.2）。
// 數字都由 js/core/lift-science.js、jump-science.js 算好；這裡只排版。估計值一律用平台的 estEl（「估計」標籤＋±＋可展開的公式）。
// 規則：沒填的輸入顯示「填…後顯示」，不顯示 0 或 NaN；閘門是 hidden 的不出現；硬舉與其他只給數字的動作不加任何評語或建議。
import { h } from './shared/dom.js';
import { estEl } from './shared/estimate-view.js';
import { createRing } from './shared/ring.js';
import { fmtNum } from '../sports/shared/estimate.js';
import { liftScience, HOLD_TEXT } from '../core/lift-science.js';
import { jumpScience } from '../core/jump-science.js';
import { pointsUpTo } from '../core/rep-score.js';
import { SYSTEM_POWER, E1RM_NOTE } from '../core/science-gates.js';

const fx = (v, d = 2) => (Number.isFinite(v) ? fmtNum(v, d) : '–');
const TONE = { perfect: 'good', good: 'warn', fix: 'bad' };

/** 體重欄（選填，只存在這台裝置）。onChange(kg | null)。 */
export function bodyMassField({ value, onChange, id = 'lift-bm-inline' }) {
  const input = h('input', { type: 'number', inputmode: 'decimal', min: '25', max: '250', step: '0.5', id, placeholder: '例如 70', value: Number(value) > 0 ? String(value) : '' });
  input.addEventListener('change', () => { const v = parseFloat(input.value); onChange?.(Number.isFinite(v) && v >= 25 && v <= 250 ? v : null); });
  return h('label', { class: 'field lift-sci-bm', for: id }, h('span', { text: '體重（kg，選填）' }), input, h('small', { text: '只存在這台裝置；需要體重的項目填了才顯示。匯出 CSV 時是獨立一欄，文字摘要不帶。' }));
}

/** 一個估計值（或「—」）。 */
const ev = (e, unit, digits = 0, name) => estEl(e, { unit, digits, name }) ?? h('span', { class: 'est est-na', text: '—' });
/** 表格裡的精簡寫法：「749 ± 34」（表頭標「估計 ±」；公式在上面的大卡片展開）；顯示不出來時寫原因。 */
const cell = (e, digits = 0) => {
  if (!e || e.level === 'hidden') return h('span', { class: 'est est-na', text: '—' });
  if (!e.show) return h('span', { class: 'est est-na', text: e.reason });
  return h('span', { class: `est est-${e.level}`, 'data-level': e.level }, h('span', { class: 'est-v', text: fmtNum(e.value, digits) }), e.level === 'estimate' ? h('span', { class: 'est-pm', text: `± ${fmtNum(e.err, digits)}` }) : null);
};

/**
 * 計數環（A.1）：環上是「已完成／目標下數」；深蹲（有逐下評語）中間是這一下的評語與累計分數，
 * 其他動作（硬舉、只有速度的動作）只有計數與這一下的平均速度，不給評語、不給分數。
 */
export function createLiftRing(host, { res, target }) {
  const scores = res.setScore ? res.repScores : null;
  const ring = createRing(host, { target: Number(target) > 0 ? Number(target) : null, size: 148, title: '完成的下數' });
  let last = -2;
  function setTime(t) {
    const done = res.reps.filter(r => t >= r.tEnd).length;
    if (done === last) return;
    last = done;
    const r = done ? res.reps[done - 1] : null;
    const sc = scores && r ? scores[done - 1] : null;
    if (scores) ring.set(done, { label: sc?.grade ? sc.word : '', tone: sc?.grade ? TONE[sc.grade] : null, points: pointsUpTo(scores, done - 1), sub: r ? `${fx(r.mv)} m/s` : '' });
    else ring.set(done, { sub: r ? `這一下 ${fx(r.mv)} m/s` : '' });
  }
  setTime(-Infinity);
  return { setTime, ring, destroy: () => ring.destroy() };
}

/**
 * 重量訓練的運科數據卡（B.1）。host：卡片的內容區；ctx：{ res, raw, settings, onBodyMass(kg) }。
 * 回傳 liftScience 的結果（給 CSV 用）。
 */
export function renderLiftScience(host, { res, raw, settings, onBodyMass }) {
  host.textContent = '';
  const sci = liftScience(res, raw, { loadKg: settings.loadKg, bodyMassKg: settings.bodyMassKg, plateM: settings.plateM, vlThresholdPct: settings.vlThresholdPct, v1rm: settings.v1rm, v1rmSd: settings.v1rmSd });
  if (!sci.ok || !res.reps.length) { host.append(h('p', { class: 'fine', text: '沒有逐下的數據，算不出這一節的估計值。' })); return sci; }
  const exm = res.module;
  const numbersOnly = !exm?.capabilities?.poseDiag || exm.release === 'numbers';
  const best = sci.set.best;
  const items = [];
  const item = (k, v, note) => items.push(h('div', { class: 'lift-sci-item' }, h('div', { class: 'lift-sci-k', text: k }), h('div', { class: 'lift-sci-v' }, v), note ? h('div', { class: 'lift-sci-n fine' }, note) : null));
  item(`平均功率（槓鈴，第 ${best.index} 下）`, ev(best.pMean, 'W', 0, '平均功率'), '最快那一下的向心期平均；只算槓鈴，不含身體。');
  if (best.pPeak.level !== 'hidden') item('峰值功率（槓鈴）', ev(best.pPeak, 'W', 0, '峰值功率'), '二次微分放大雜訊，誤差比平均功率大。');
  if (best.pSys) item('系統平均功率（含體重，係數暫定）', ev(best.pSys, 'W', 0, '系統功率'), '槓鈴＋0.9 × 體重；0.9 是暫定的係數。');
  const rir = sci.set.rir;
  if (rir?.ok && rir.e.level !== 'hidden') item('保留次數（估計，個人差異大）', rir.e.show ? rirEl(rir) : h('span', { class: 'est est-na', text: rir.e.reason }), `依這一組速度變慢的趨勢外推到 1RM 時的速度 ${fx(Number(settings.v1rm) > 0 ? Number(settings.v1rm) : res.module?.v1rm)} m/s；不是建議要做幾下。`);
  const tut = sci.set.tut;
  item('整組受力時間', h('span', { class: 'est est-measure' }, h('span', { class: 'est-v', text: fx(tut.total, 1) }), h('span', { class: 'est-unit', text: 's' })), tut.complete ? '離心＋底部停頓＋向心（±1 格）。' : '有幾下量不到離心，只算了向心。');
  const vl = sci.set.vlMarks.map(m => `${m.pct} %：${m.rep ? `第 ${m.rep} 下` : '沒有超過'}`).join('；');
  item('速度流失超過 10／20／30 % 的那一下', h('span', { class: 'lift-sci-marks', text: vl }), '和到那一下為止最快的一下比。');
  host.append(h('div', { class: 'lift-sci-grid' }, items));

  // 沒填的輸入：在這裡就可以填
  if (!(Number(settings.bodyMassKg) > 0) && SYSTEM_POWER[res.exercise]) host.append(bodyMassField({ value: settings.bodyMassKg, onChange: onBodyMass }));
  if (!(Number(settings.loadKg) > 0)) host.append(h('p', { class: 'notice info lift-sci-need', text: '功率要知道槓鈴的重量：在首頁或下面「負荷–速度曲線」填這組重量後顯示。' }));

  // 每一下
  const hasPeak = sci.reps.some(r => r.pPeak.level !== 'hidden'), hasSys = sci.reps.some(r => r.pSys);
  const head = ['下', '平均速度 m/s', '平均功率 W（估計 ±）', ...(hasPeak ? ['峰值功率 W（估計 ±）'] : []), ...(hasSys ? ['系統功率 W（估計 ±）'] : []), '離心 s', '停頓 s', '向心 s', '合計 s'];
  const rows = sci.reps.map((r, i) => {
    const t = tut.per[i];
    const mv = res.reps[i].mv;
    return h('tr', r.hold.flag ? { class: 'lift-sci-hold', 'data-hold': '1' } : {}, h('td', { text: `#${r.index}` }),
      h('td', {}, fx(mv), r.hold.flag ? h('small', { class: 'lift-sci-holdmark', text: ` ${HOLD_TEXT}` }) : null), h('td', {}, cell(r.pMean)), hasPeak ? h('td', {}, cell(r.pPeak)) : null, hasSys ? h('td', {}, cell(r.pSys)) : null,
      h('td', { text: fx(t.ecc) }), h('td', { text: fx(t.pause) }), h('td', { text: fx(t.con) }), h('td', { text: fx(t.total) }));
  });
  host.append(h('div', { class: 'table-wrap' }, h('table', { class: 'lift-rep-table lift-sci-table' }, h('thead', {}, h('tr', {}, head.map(c => h('th', { scope: 'col', text: c })))), h('tbody', {}, rows))));
  const notes = [];
  if (sci.holdReps.length) notes.push(`第 ${sci.holdReps.join('、')} 下：向心期中間有一段速度幾乎是 0（超過 0.08 秒），逐下切分可能把停留算進了這一下，平均速度與平均功率可能偏低；這幾下的功率不給數字，速度流失與保留次數也跟著受影響。真的在中途卡住、速度幾乎停下的那一下也會被標（那時平均速度本身是對的），只是保守地不給功率。`);
  if (sci.bar) notes.push('峰值功率這一版不顯示：加速度峰值短於約 0.25 秒時會低估（合成的急轉角剖面低 10–30 %），誤差範圍涵蓋不到。');
  if (rir && !rir.ok) notes.push(rir.pause ? `保留次數沒有顯示：${rir.reason}，組內的速度趨勢不可靠。` : `保留次數沒有顯示：${rir.reason}。四個條件（至少 4 下、速度逐下變慢、直線 R² ≥ 0.7、最快的一下不在最後兩下）都成立才估計。`);
  notes.push('功率由槓片追蹤的速度與加速度換算，沒有和線性位置感測器比對過；「±」是誤差傳遞算出的 1 個標準差，點「公式」看輸入與限制。');
  notes.push('不提供：力—速度曲線的最大力（外推太遠）、左右不對稱、熱量消耗（單一鏡頭量不到）。');
  if (numbersOnly) notes.push(`${exm?.name || '這個動作'}只給數字，這裡沒有好壞的判讀。`);
  host.append(h('ul', { class: 'fine lift-sci-notes' }, notes.map(n => h('li', { text: n }))));
  return sci;
}

/** 保留次數（B.1）：整數 ± 下數；說明裡的百分比是相對於「外推到 1RM 速度的下數」（RIR 常是 0，不能用它當分母）。 */
function rirEl(rir) {
  const e = rir.e;
  return h('span', { class: 'est est-estimate lift-sci-rir', 'data-level': 'estimate' },
    h('span', { class: 'est-v', text: String(e.value) }), h('span', { class: 'est-pm', text: `± ${fmtNum(e.err, 1)}` }), h('span', { class: 'est-unit', text: '下' }), h('span', { class: 'est-tag', text: '估計' }),
    h('details', { class: 'est-detail' }, h('summary', { 'aria-label': '保留次數的公式與限制' }, '公式'),
      h('p', { class: 'est-formula', text: `公式：${e.formula}` }),
      h('p', { text: `輸入：這一組 ${e.inputs['下數'].value} 下；組內直線 v = ${fmtNum(rir.fit.a, 3)} ${rir.fit.b < 0 ? '−' : '+'} ${fmtNum(Math.abs(rir.fit.b), 3)} × 下數（R² ${fmtNum(rir.fit.r2, 2)}）；1RM 時的速度 ${fmtNum(e.inputs.v1RM.value, 2)} ± ${fmtNum(e.inputs.v1RM.sd, 2)} m/s` }),
      h('p', { text: `外推到第 ${fmtNum(rir.nFail, 1)} 下；± 是校正問題的 delta 法算出的 1 個標準差（約外推下數的 ${Math.round(rir.sd / rir.nFail * 100)} %）。` }),
      h('p', { class: 'est-note', text: e.note }),
      h('p', { class: 'est-refs', text: `依據：${e.refs.join('；')}` })));
}

/** 1RM 的信心帶（B.1）：三個重量以上 ±1.96σ；兩個重量只給點估計。band：lvp.js 的 e1rmBand。 */
export function e1rmBandEl(band, { exercise } = {}) {
  if (!band) return null;
  if (band.twoPoint) return h('p', { class: 'fine lift-e1rm-band', text: '兩點推估，無法給誤差範圍。' });
  if (band.narrow) return h('p', { class: 'fine lift-e1rm-band', text: '重量的跨距不到推估 1RM 的 30 %，外推太遠，不給誤差範圍。' });
  const rel = band.half95 / Math.abs(band.e1rm);
  if (!(rel <= 0.3)) return h('p', { class: 'fine lift-e1rm-band', text: `這組資料估不準：95 % 信心帶約 ±${Math.round(rel * 100)} %，超過 30 %。` });
  return h('div', { class: 'lift-e1rm-band' },
    h('span', { class: 'est est-estimate', 'data-level': 'estimate' },
      h('span', { class: 'est-v', text: fx(band.e1rm, 0) }), h('span', { class: 'est-pm', text: `± ${fx(band.half95, 0)}` }), h('span', { class: 'est-unit', text: 'kg' }), h('span', { class: 'est-tag', text: '估計' }),
      h('details', { class: 'est-detail' }, h('summary', { 'aria-label': '1RM 信心帶的公式與限制' }, '公式'),
        h('p', { class: 'est-formula', text: '公式：σ² = (s²/b²)·(1/n + (e1RM − L̄)²/Sxx) + (σ_v1RM/b)²，顯示 ±t·σ' }),
        h('p', { text: `輸入：${band.n} 個重量；直線的殘差 s = ${fx(band.s, 3)} m/s${band.floored ? '（小於每下速度本身的誤差，改用 0.030）' : ''}；1RM 速度的不確定度 ${fx(band.sigmaV1rm, 2)} m/s（暫定）` }),
        h('p', { text: `± 是 95 % 信心帶：${fx(band.t, 2)} 個標準差（Student t，自由度 ${Number.isFinite(band.df) ? fx(band.df, 1) : '∞'}；重量少時殘差估不準，所以比 1.96 寬）。只有三、四個重量、而且各點離直線很遠時，實際涵蓋率可能低於 95 %。` }),
        E1RM_NOTE[exercise] ? h('p', { class: 'est-note', text: E1RM_NOTE[exercise] }) : null,
        h('p', { class: 'est-refs', text: '依據：Jidovtseff et al. 2011；González-Badillo & Sánchez-Medina 2010；Banyard et al. 2017' }))));
}

/** 負荷–速度直線的品質（量測，只把既有的點數、R²、跨距寫成文字）。 */
export function lvQualityText(fit) {
  if (!fit || fit.invalid) return '';
  return `直線的品質：${fit.n} 個重量、R² = ${fx(fit.r2, 2)}、最輕到最重跨了推估 1RM 的 ${fx(fit.span * 100, 0)} %。`;
}

/** 垂直跳的運科數據卡（B.2）。ctx：{ res, bodyMassKg, onBodyMass(kg) }。回傳 jumpScience 的結果（給 CSV 用）。 */
export function renderJumpScience(host, { res, bodyMassKg, onBodyMass }) {
  host.textContent = '';
  const sci = jumpScience(res, { bodyMassKg });
  if (!sci.ok || !res.jumps.length) { host.append(h('p', { class: 'fine', text: '沒有偵測到跳躍。' })); return sci; }
  if (!(Number(bodyMassKg) > 0)) host.append(bodyMassField({ value: bodyMassKg, onChange: onBodyMass, id: 'jp-bm-inline' }));
  const anyRsi = sci.jumps.some(j => j.rsi), anyEcc = sci.jumps.some(j => j.eccRatio);
  // 最高的一跳：大卡片（含「公式」展開）；每一跳：精簡的表
  const bj = sci.jumps[(res.summary?.bestIndex ?? 1) - 1] || sci.jumps[0];
  const items = [];
  const item = (k, v, note) => items.push(h('div', { class: 'lift-sci-item' }, h('div', { class: 'lift-sci-k', text: k }), h('div', { class: 'lift-sci-v' }, v), note ? h('div', { class: 'lift-sci-n fine' }, note) : null));
  item(`峰值功率（第 ${bj.index} 跳）`, ev(bj.ppSayers, 'W', 0, '峰值功率'), bj.ppSayersWkg.show ? `每公斤體重 ${fmtNum(bj.ppSayersWkg.value, 1)} ± ${fmtNum(bj.ppSayersWkg.err, 1)} W／kg（估計）。由高度與體重推估。` : '由高度與體重推估（Sayers 公式）。');
  item('淨衝量', ev(bj.impulse, 'N·s', 0, '淨衝量'), '由起跳速度換算，不是量到的力。');
  item('推蹬期平均力', bj.fMean.level === 'hidden' ? h('span', { class: 'est est-na', text: bj.samozinoHidden || '不顯示' }) : ev(bj.fMean, 'N', 0, '推蹬期平均力'), '由高度、體重與下蹲深度推估（Samozino 的方法）。');
  if (bj.pMeanJump.level !== 'hidden') item('推蹬期平均功率', ev(bj.pMeanJump, 'W', 0, '推蹬期平均功率'));
  if (bj.eccRatio) item('下蹲時間 ÷ 推蹬時間', ev(bj.eccRatio, '', 2, '下蹲：推蹬時間比'), '反向跳分期的描述量（各 ±1 格）。');
  if (bj.downV) item('下蹲速度峰值', ev(bj.downV, 'm/s', 2, '下蹲速度峰值'), '髖部往下最快的速度；用身高換算比例尺。');
  host.append(h('div', { class: 'lift-sci-grid' }, items));
  const head = ['跳', '起跳速度 m/s', '峰值功率 W（估計 ±）', 'W／kg', '淨衝量 N·s', '推蹬平均力 N', '推蹬平均功率 W', ...(anyRsi ? ['RSI'] : []), ...(anyEcc ? ['下蹲：推蹬', '下蹲速度峰值 m/s'] : [])];
  const rows = sci.jumps.map(j => h('tr', {},
    h('td', { text: String(j.index) }), h('td', {}, cell(j.vTo, 2)), h('td', {}, cell(j.ppSayers)), h('td', {}, cell(j.ppSayersWkg, 1)), h('td', {}, cell(j.impulse)),
    h('td', {}, j.fMean.level === 'hidden' ? h('span', { class: 'est est-na', text: '不顯示' }) : cell(j.fMean)),
    h('td', {}, j.pMeanJump.level === 'hidden' ? h('span', { class: 'est est-na', text: '不顯示' }) : cell(j.pMeanJump)),
    anyRsi ? h('td', {}, j.rsi ? cell(j.rsi, 2) : '–') : null,
    anyEcc ? h('td', {}, j.eccRatio ? cell(j.eccRatio, 2) : '–') : null,
    anyEcc ? h('td', {}, j.downV ? cell(j.downV, 2) : '–') : null));
  host.append(h('div', { class: 'table-wrap' }, h('table', { class: 'lift-rep-table lift-sci-table', id: 'jp-sci-table' }, h('thead', {}, h('tr', {}, head.map(c => h('th', { scope: 'col', text: c })))), h('tbody', {}, rows))));
  const hidden = sci.jumps.filter(j => j.samozinoHidden).map(j => `第 ${j.index} 跳：${j.samozinoHidden}`);
  const notes = [
    '峰值功率用 Sayers et al. 1999 的公式由跳躍高度與體重推估。這個公式是用「蹲跳」（沒有反向動作）的資料推得的；這裡量的是反向跳，原文指出套用在反向跳資料時約高估 2.7 %。原公式的高度是摸高法量的；這裡用滯空時間法，高度通常較低，功率可能偏低。',
    '淨衝量、推蹬期的平均力與功率都是由起跳速度、下蹲深度換算的（Samozino et al. 2008 的方法，推蹬距離用下蹲深度代替），不是量到的力。',
    '左右不對稱：單一鏡頭量不到兩腳各自的力；需要雙測力板。',
    '這些數字還沒有和測力板比對過；「±」是誤差傳遞算出的 1 個標準差，點「公式」看輸入與限制。',
  ];
  if (hidden.length) notes.push(`推蹬期的平均力與功率不顯示的跳：${hidden.join('；')}。`);
  if (Number.isFinite(sci.fps) && sci.fps < 59 && anyRsi) notes.push(`每秒只有 ${fx(sci.fps, 0)} 格，RSI 的觸地時間只準到一格左右，標成估計。`);
  host.append(h('ul', { class: 'fine lift-sci-notes' }, notes.map(n => h('li', { text: n }))));
  return sci;
}
