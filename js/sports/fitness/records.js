// 紀錄、CSV 與摘要文字（規格 2.1、2.3、4）。純計算；儲存由 js/app/fitness-store.js 用共用的 createStore 處理。
// 只存數字，不存影片。
import { toCsv } from '../shared/csv.js';
import { isNum, CONF_TEXT } from './common.js';

export const TESTS = ['sts30', 'tug', 'sls', 'pushup', 'pullup'];
export const TEST_NAME = { sts30: '30 秒椅子坐站', tug: '起身行走', sls: '單腳站立', pushup: '伏地挺身', pullup: '引體向上' };
export const TEST_SHORT = { sts30: '椅子坐站', tug: '起身行走', sls: '單腳站立', pushup: '伏地挺身', pullup: '引體向上' };
export const RECORD_VERSION = 1;
export const PER_TEST_LIMIT = 200;

export const REASON_TEXT = {
  not_upright: '沒站直', no_sit: '沒坐回去', shallow: '不夠低', no_lockout: '沒撐直', sag: '塌腰', pike: '翹臀',
  chin_low: '下巴沒過槓', no_hang: '沒放到底', not_high: '拉得不夠高', manual: '手動改成無效',
};
export const FLAG_TEXT = { borderline: '接近槓的高度，請看畫面確認', chin_unverified: '下巴過槓未驗證', kip: '擺盪借力（提醒）' };
export const STOP_TEXT = { foot_down: '抬起的腳放下', support_moved: '支撐腳移動', hands_off: '手離開腰', time_limit: '到達時間上限', video_end: '影片結束', window: '時間到', sat_down: '坐回椅子' };

/** 由結果（已套用手動修改）做一筆紀錄。 */
export function buildRecord(res, { settings = {}, now = Date.now() } = {}) {
  const hl = res.headline;
  const s = res.summary || {};
  const summary = {};
  for (const [k, v] of Object.entries(s)) if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') summary[k] = v;
  return {
    v: RECORD_VERSION,
    at: new Date(now).toISOString(),
    date: new Date(now).toISOString(),
    test: res.test,
    headline: hl ? { value: hl.value, unit: hl.unit, label: hl.label, attempts: hl.attempts ?? null, atLeast: !!hl.atLeast } : null,
    conf: res.conf,
    settings: { ...settings },
    edited: !!res.edited,
    demo: !!res.demo,
    summary,
  };
}
export function validateRecord(r) {
  const errors = [];
  if (!TESTS.includes(r.test)) errors.push('測驗代號不對');
  if (r.headline && !isNum(r.headline.value)) errors.push('結果不是數字');
  if (!['high', 'medium', 'low'].includes(r.conf)) errors.push('信心不對');
  return errors.length ? { ok: false, errors } : { ok: true, record: r };
}
export const summarizeRecord = (r) => ({ test: r.test, value: r.headline?.value ?? null, unit: r.headline?.unit ?? '', label: r.headline?.label ?? '', attempts: r.headline?.attempts ?? null, atLeast: !!r.headline?.atLeast, conf: r.conf, edited: !!r.edited, demo: !!r.demo });

/** 紀錄列表的 CSV（Excel 打得開的 UTF-8）。 */
export const HISTORY_FIELDS = ['日期', '測驗', '結果', '單位', '結果的意思', '嘗試次數', '信心', '已手動修改', '設定'];
export function historyCsv(records) {
  const rows = records.map(r => ({
    日期: r.at, 測驗: TEST_NAME[r.test] || r.test,
    結果: r.headline ? (r.headline.atLeast ? `≥${r.headline.value}` : r.headline.value) : '',
    單位: r.headline?.unit || '', 結果的意思: r.headline?.label || '', 嘗試次數: r.headline?.attempts ?? '', 信心: CONF_TEXT[r.conf] || r.conf, 已手動修改: r.edited ? '是' : '否',
    設定: Object.entries(r.settings || {}).map(([k, v]) => `${k}=${v}`).join('; '),
  }));
  return toCsv(HISTORY_FIELDS, rows);
}

/**
 * 一次分析的 CSV：每一下（或每一次嘗試）一列。
 * numbersOnly（上線分級為「只給數字」）：不輸出判定、無效原因與跟有效性有關的數值（例如下巴與槓的距離）。
 */
export function resultCsv(res, { numbersOnly = false } = {}) {
  if (res.test === 'tug') {
    const fields = ['段落', '開始（秒）', '結束（秒）', '長度（秒）'];
    const rows = (res.phases || []).map(p => ({ 段落: p.name, '開始（秒）': p.t0.toFixed(2), '結束（秒）': p.t1.toFixed(2), '長度（秒）': (p.t1 - p.t0).toFixed(2) }));
    rows.push({ 段落: '總時間', '開始（秒）': res.timing?.tStart?.toFixed(2) ?? '', '結束（秒）': res.timing?.tStop?.toFixed(2) ?? '', '長度（秒）': res.timing ? (res.timing.tStop - res.timing.tStart).toFixed(2) : '' });
    return toCsv(fields, rows);
  }
  if (res.test === 'sls') {
    const fields = ['序號', '腳', '開始（秒）', '結束（秒）', '站立（秒）', '結束原因', '晃動（%）', '最長', '已手動修改'];
    const rows = (res.attempts || []).filter(a => !a.deleted).map((a, i) => ({ 序號: i + 1, 腳: a.side === 'L' ? '左' : '右', '開始（秒）': a.tStart.toFixed(2), '結束（秒）': a.tStop.toFixed(2), '站立（秒）': a.hold.toFixed(2), 結束原因: STOP_TEXT[a.stopReason] || a.stopReason, '晃動（%）': a.sway ?? '', 最長: a.best ? '是' : '', 已手動修改: a.edited ? '是' : '' }));
    return toCsv(fields, rows);
  }
  if (numbersOnly) {
    const fields = ['序號', '時間（秒）', '在計時內', '關鍵數值', '已手動修改'];
    const rows = (res.reps || []).filter(r => !r.deleted).map(r => ({
      序號: r.index, '時間（秒）': (r.tPeak ?? r.tStart).toFixed(2), 在計時內: r.inWindow === false ? '否' : '是',
      關鍵數值: keyValuesText(res.test, r, { numbersOnly: true }), 已手動修改: r.edited ? (r.added ? '手動新增' : '是') : '',
    }));
    return toCsv(fields, rows);
  }
  const fields = ['序號', '時間（秒）', '判定', '無效原因', '在計時內', '關鍵數值', '已手動修改'];
  const rows = (res.reps || []).filter(r => !r.deleted).map(r => ({
    序號: r.index, '時間（秒）': (r.tPeak ?? r.tStart).toFixed(2),
    判定: r.valid === null ? '—' : r.valid ? '有效' : '無效',
    無效原因: (r.reasons || []).map(x => REASON_TEXT[x] || x).join('、'),
    在計時內: r.inWindow === false ? '否' : '是',
    關鍵數值: keyValuesText(res.test, r),
    已手動修改: r.edited ? (r.added ? '手動新增' : '是') : '',
  }));
  return toCsv(fields, rows);
}

/** 每一下的關鍵數值（白話）。numbersOnly：不給跟有效性判定有關的數值（下巴與槓的距離、身體線）。 */
export function keyValuesText(test, r, { numbersOnly = false } = {}) {
  const v = r.values || {};
  if (numbersOnly) {
    if (test === 'pushup') return isNum(v.bottom) ? `最低點手肘 ${v.bottom}°` : '';
    if (test === 'pullup') return isNum(v.elbowTop) ? `最高點手肘 ${v.elbowTop}°` : '';
    if (test === 'sts30') return isNum(v.uPeak) ? `站到 ${(v.uPeak * 100).toFixed(0)}%` : '';
    return '';
  }
  if (test === 'sts30') return [isNum(v.uPeak) ? `站到 ${(v.uPeak * 100).toFixed(0)}%` : null, isNum(v.knee) ? `膝 ${v.knee}°` : null, isNum(v.hip) ? `髖 ${v.hip}°` : null].filter(Boolean).join('，');
  if (test === 'pushup') return [isNum(v.bottom) ? `最低點手肘 ${v.bottom}°` : null, isNum(v.top) ? `撐直 ${v.top}°` : null, isNum(v.sagMax) && Math.abs(v.sagMax) > 0.05 ? `髖偏移 ${(v.sagMax * 100).toFixed(0)}%` : null].filter(Boolean).join('，');
  if (test === 'pullup') return [isNum(v.chinRel) ? (v.chinRel <= 0 ? `下巴高過槓 ${(-v.chinRel * 100).toFixed(0)}% 身高` : `下巴低於槓 ${(v.chinRel * 100).toFixed(0)}% 身高`) : null, isNum(v.elbowTop) ? `最高點手肘 ${v.elbowTop}°` : null].filter(Boolean).join('，');
  return '';
}

/** 複製用的摘要文字。 */
export function summaryText(res, { date = new Date() } = {}) {
  const lines = [`${TEST_NAME[res.test]}${res.demo ? '（模擬資料，不是真的測驗）' : ''}（動析 Motion Lab，${date.toLocaleDateString('zh-TW')}）`];
  const hl = res.headline;
  if (!hl) lines.push(res.refused ? `沒有成績：${res.refused.text}` : '沒有成績。');
  else {
    const val = hl.atLeast ? `≥ ${hl.value}` : hl.value;
    lines.push(`${hl.label}：${val} ${hl.unit}${isNum(hl.attempts) && hl.unit === '次' && !hl.attemptsOnly ? `（共嘗試 ${hl.attempts} 次）` : ''}`);
  }
  lines.push(`信心：${CONF_TEXT[res.conf] || res.conf}${res.edited ? '；已手動修改' : ''}`);
  if (res.test === 'tug' && res.walk && !res.walk.noMarkers && res.walk.verified) lines.push(`步行速度：去程 ${res.walk.speedOut} m/s、回程 ${res.walk.speedBack} m/s${res.walk.reached === false ? `；最遠約 ${res.walk.toeMaxM} m，沒有到標記` : ''}`);
  if (res.test === 'tug' && res.walk?.noMarkers) lines.push('距離未驗證（沒有點標記）');
  if (res.test === 'sls' && res.summary) lines.push(`結束原因：${STOP_TEXT[res.summary.stopReason] || res.summary.stopReason}；共 ${res.summary.attempts} 次嘗試`);
  if (res.headline?.attemptsOnly) lines.push('這是「嘗試次數」（每一下有沒有做到位沒有判定），不是測驗成績，不要拿去和常模表比較；只是量到的數字，不是醫療判讀。');
  else lines.push('只是量到的數字，不是醫療判讀；常模因族群與測驗手冊而異，請對照你使用的手冊。');
  return lines.join('\n');
}
