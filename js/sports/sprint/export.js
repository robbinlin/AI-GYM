// 短跑 v2 的輸出：指標的名稱與單位、固定說明文字、摘要磚、CSV、摘要文字、紀錄。純函式，不碰 DOM。
// 規格：docs/sprint/SPEC_V2.md 9.1（摘要磚）、9.2（C1–C14，逐字）、9.4（紀錄）、9.5（CSV）。歸屬：P4。
//
// 規則：數字一律從 session-v2 遮蔽過的 est 拿；show 是 false 的不輸出（CSV 是空格、摘要文字不寫那一項、紀錄裡沒有那個鍵），不可以改拿 result.base 的同名數字。
import { fmtNum, LEVEL_NAME } from '../shared/estimate.js';
import { sprintCsv } from './session.js';
import { C12, hiddenEst, gateInfo, GATES, GATES_VALIDATED, FPS_BANDS, fpsBand } from './gates.js';
import { MODES } from './modes.js';

/** 固定說明文字（9.2；e2e 直接讀規格的表逐字比對）。C2 是「估計」標籤與 ±，不是文字。 */
export const NOTES = {
  C1: '這些數字是用單一手機鏡頭的姿勢估計算出來的，不是電子計時、測力板或動作捕捉的量測。',
  C3: (n) => `比例尺是用身高換算的（沒有地面標記），距離和速度的誤差約 ±${n} %。`,
  C4: '起點是影片裡第一個看得到的動作，不是鳴槍；這個時間不能和電子計時的成績直接比較。',
  C5: '飛行區時間是估計的身體質心通過兩個標記的時間差。光柵量的是胸或髖遮斷光束的時刻，兩者可能差 0.01–0.02 秒。',
  C6: '這是側面畫面上的 2D 角度。跑者離畫面中央越遠、或沒有沿著畫面平面跑，誤差越大；它不是真實的 3D 關節角。',
  C7: '深度是模型推估的：用來看形狀，不適合量角度。',
  C8: '這只是這支影片裡量到的兩腳差異。遠離鏡頭的那隻腳常被擋住，差異可能來自鏡頭而不是跑者；它不代表受傷風險，也不是要你改變跑法的依據。',
  C9: '這些檢查只用來找出設定或偵測的錯誤（影片速度、標記距離、漏步），不是對跑者的評價。',
  C10: '力—速度曲線是用模型由分段時間反推的估計值，不是量到的力；它由你輸入的分段時間算出，不是從影片量的。',
  C11: '模擬資料',
  C12,
  C13: '有人把這個比值稱為短跑的 RSI；它不是落下跳的反應肌力指數（跳躍高度 ÷ 觸地時間）。',
  C14: '質心是用人體節段比例由關節點估計的。',
};

/** 指標：name、unit、digits（小數位數）；kind：'time'（和幀率有關）｜'len'（和比例尺有關）；gate：gates.js 的鍵。 */
export const METRICS = {
  contact: { name: '觸地時間', unit: '秒', digits: 3, kind: 'time', gate: 'contact' },
  flight: { name: '騰空時間', unit: '秒', digits: 3, kind: 'time', gate: 'flight' },
  stepTime: { name: '步的時間', unit: '秒', digits: 3, kind: 'time', gate: 'stepTime' },
  freq: { name: '步頻', unit: '步／秒', digits: 2, kind: 'time', gate: 'freq' },
  length: { name: '步長', unit: 'm', digits: 2, kind: 'len', gate: 'length' },
  stepSpeed: { name: '這一步的速度', unit: 'm/s', digits: 2, kind: 'len', gate: 'stepSpeed' },
  tdDist: { name: '著地距離', unit: 'm', digits: 2, kind: 'len', gate: 'tdDist' },
  duty: { name: '支撐比例', unit: '', digits: 2, kind: 'time', gate: 'duty' },
  fcRatio: { name: '騰空÷觸地', unit: '', digits: 2, kind: 'time', gate: 'fcRatio' },
  meanSpeed: { name: '畫面內平均速度', unit: 'm/s', digits: 2, kind: 'len', gate: 'stepSpeed' },
  lastSpeed: { name: '最後一步的速度', unit: 'm/s', digits: 2, kind: 'len', gate: 'stepSpeed' },
  clearanceSec: { name: '起跑離地時間', unit: '秒', digits: 3, kind: 'time', gate: 'startClear' },
  lastSplit: { name: '到最後一個標記', unit: '秒', digits: 2, kind: 'time', gate: 'splitStart' },
  flyTime: { name: '飛行區時間', unit: '秒', digits: 3, kind: 'time', gate: 'flyTime' },
  flySpeed: { name: '飛行區平均速度', unit: 'm/s', digits: 2, kind: 'len', gate: 'flySpeed' },
};
export const STEP_KEYS = ['contact', 'flight', 'length', 'freq', 'stepSpeed', 'tdDist', 'duty', 'fcRatio'];
export const ANGLES = { trunk: '軀幹前傾', thigh: '大腿角', shank: '小腿角', knee: '膝角', hip: '髖角' };
export const POINTS = { td: '著地', mid: '觸地中點', to: '離地' };
export const SCALE_NAME = { markers: '標記', preset: '跑道畫線', height: '身高換算', none: '沒有' };
export const FOOT_NAME = { A: '奇數步的腳', B: '偶數步的腳' };
const CONF = { high: '高', medium: '中', low: '低' };
const fin = Number.isFinite;

/** ± 的小數位數：至少看得到一位有效數字（± 不會顯示成 0.00）。 */
export function errDigits(err, digits) {
  let d = digits;
  while (fin(err) && err > 0 && d < 5 && Number(err.toFixed(d)) === 0) d++;
  return d;
}
/** 一個 est 的文字：'2.01 ± 0.05 m（估計）'；量測也附 ±；不顯示 → null。 */
export function estText(e, m = {}) {
  if (!e?.show) return null;
  const pm = e.err != null ? ` ± ${fmtNum(e.err, errDigits(e.err, m.digits ?? 0))}` : '';
  return `${fmtNum(e.value, m.digits ?? 0)}${pm}${m.unit ? (m.unit === '°' ? '°' : ` ${m.unit}`) : ''}${e.level === 'estimate' ? `（${LEVEL_NAME.estimate}）` : ''}`;
}
/** 把 C12 從 est 的 note 拿掉：C12 由各區塊自己寫一次，不在每個數字裡重複。 */
export const withoutC12 = (e) => (e?.note?.includes(C12) ? { ...e, note: e.note.split('；').filter(x => x !== C12).join('；') } : e);
const IN = { td: ['著地時刻', '秒'], to: ['離地時刻', '秒'], x: ['著地位置', 'm'], bTD: ['著地判定的偏差', '秒'], bTO: ['離地判定的偏差', '秒'], feet: ['兩腳著地方式不同', '秒'], scale: ['比例尺（相對值）', ''], body: ['質心位置', 'm'], ta: ['第一次著地', '秒'], tb: ['最後一次著地', '秒'], xa: ['第一次著地位置', 'm'], xb: ['最後一次著地位置', 'm'], first: ['第一個動作', '秒'], off: ['前腳離地', '秒'], mean: ['兩腳的平均', ''], half: ['兩腳差的一半', ''], t: ['時刻', '秒'], v: ['質心速度', 'm/s'], elev: ['軀幹離水平的角度', '°'], a: ['起點的位置', 'm'], b: ['著地點的位置', 'm'] };
const sdDigits = (sd) => { let d = 2; while (fin(sd) && sd > 0 && d < 5 && Math.abs(Number(sd.toFixed(d)) - sd) > 0.2 * sd) d++; return d; };
const NEXT = { 1: '下一次', 2: '再下一次' };
/**
 * 「公式」展開處的輸入：計算模組的輸入名稱是程式用的（td、x1、bTD…），這裡換成看得懂的名稱，並給夠多的小數位數（不然 ± 0.002 會顯示成 0.0）。
 * 模組自己有給 label、digits 的照用。同一種輸入很多個（平均、關節點座標）時不一一列出，寫成一句放進 note。
 */
export function readableInputs(e) {
  const I = Object.entries(e?.inputs || {}); if (!e?.show || !I.length) return e;
  const rel = ['td', 'to', 'x'].some(k => k in e.inputs), out = {}, many = new Map();
  for (const [k, v] of I) {
    const o = v != null && typeof v === 'object' ? v : { value: v }, m = /^(td|to|x)(\d+)$/.exec(k), digits = o.digits ?? sdDigits(o.sd);
    const kind = o.label ? null : m && !rel ? m[1] : !m && !IN[k] && /[xy]$/.test(k) ? 'joint' : null;
    if (kind) { if (!many.has(kind)) many.set(kind, []); many.get(kind).push([k, o, digits, m ? Number(m[2]) + 1 : 0]); continue; }
    const [name, unit] = m ? [NEXT[m[2]] ? `${NEXT[m[2]]}${IN[m[1]][0]}` : `${IN[m[1]][0]} ${m[2]}`, IN[m[1]][1]] : IN[k] || [k, ''];
    out[k] = { ...o, label: o.label || name, unit: o.unit ?? unit, digits };
  }
  const notes = [];
  for (const [kind, L] of many) {
    if (kind !== 'joint' && L.length <= 2) { for (const [k, o, digits, n] of L) out[k] = { ...o, label: `第 ${n} 次${IN[kind][0]}`, unit: IN[kind][1], digits }; continue; }
    const sd = Math.max(...L.map(([, o]) => o.sd || 0));
    notes.push(`另外用到 ${L.length} 個${kind === 'joint' ? '關節點座標' : IN[kind][0]}（各 ± ${fmtNum(sd, kind === 'joint' ? 1 : sdDigits(sd))} ${kind === 'joint' ? '像素' : IN[kind][1]}）`);
  }
  return { ...e, inputs: out, note: [e.note, ...notes].filter(Boolean).join('；') };
}
/** 比例尺的誤差（整數百分比，C3 與徽章用）；算不出來 → null。 */
export const scalePct = (r) => (fin(r?.quality?.scaleRel) ? Math.round(r.quality.scaleRel * 100) : null);

const UNPROVEN = gateInfo('angAnkle', { fps: 240 }).reason;     // 閘門表「還沒有用真實影片驗證過」的說明
const NO_SCALE = gateInfo('length', { tier: 'full', fps: 240, scaleKind: 'none' }).reason;     // 閘門表「沒有可用的比例尺」的說明
/** 上線分級還不顯示的項目（首頁與結果頁的「測試版」說明；由閘門表查出來，閘門改了文字跟著改）。 */
export function notShownText(source = 'mediapipe') {
  const g = GATES[source] ?? {}, off = (k) => (g[k] ?? 'hidden') === 'hidden';
  return [['freq', '步頻'], ['length', '步長'], ['stepSpeed', '速度'], ['contact', '觸地與騰空時間'], ['angTrunk', '角度'], ['startClear', '起跑卡']].filter(([k]) => off(k)).map(([, n]) => n).join('、');
}
/** 為什麼不顯示：幀率不夠時補上實際的幀率與需要的幀率（由閘門表查出來，不另外寫死）。 */
export function whyHidden(e, gateKey, r) {
  const row = GATES_VALIDATED[gateKey], fps = r?.quality?.fpsEff, band = fpsBand(fps);
  if (e?.level === 'hidden' && row && !row.anyFps && band != null) {
    const ok = (c) => c === 'measure' || c === 'estimate';
    const last = row.fps.reduce((a, c, i) => (ok(c) ? i : a), -1);
    if (last >= 0 && band > last && e.reason === gateInfo(gateKey, { tier: 'full', fps, mode: r.mode, feetOk: true, scaleKind: 'markers', scaleRel: 0, durSec: 9, nPerFoot: 9 }).reason) return `有效幀率 ${fps.toFixed(0)} fps：單步的這一項要 ${FPS_BANDS[last]} fps 以上才給。`;
  }
  if (e?.reason === NO_SCALE) return r?.quality?.cameraMoving ? '鏡頭有移動，不給步長、速度與距離。' : r?.calib?.noLength?.text || e.reason;
  if ((gateKey === 'contact' || gateKey === 'flight') && e?.reason === UNPROVEN) return '觸地與騰空時間還沒有用真實高幀率影片驗證，暫時不顯示。';
  return e?.reason || '這支影片量不到這一項';
}

/** 摘要磚（9.1 第 2 項）：四格 [{ key, est, …METRICS }]，依模式。畫面、總結卡、摘要文字、紀錄都用這一份。 */
export function summaryTiles(r) {
  const s = r.summary, none = hiddenEst('這支影片量不到這一項');
  const T = (key, e, name) => ({ key, ...METRICS[key], ...(name ? { name } : {}), est: e ?? none });
  if (r.mode === 'start') {
    const sp = s.lastSplit, last = r.splits[r.splits.length - 1];
    return [T('clearanceSec', r.start?.clearanceSec), T('freq', s.freq, '平均步頻'), T('lastSpeed', s.lastSpeed), T('lastSplit', sp?.fromStart ?? last?.fromStart, sp ? `到 ${sp.m} m 標記` : undefined)];
  }
  if (r.mode === 'flyzone') return [T('flyTime', r.fly?.time), T('flySpeed', r.fly?.speed), T('freq', s.freq, '平均步頻'), T('length', s.length, '平均步長')];
  return [T('meanSpeed', s.meanSpeed), T('freq', s.freq, '平均步頻'), T('length', s.length, '平均步長'), T('contact', s.contact, '平均觸地時間')];
}
/** 第 i 步的信心：v1 的時間信心；被合理性檢查標出的那一步降為低。 */
export function stepConf(r, i) {
  if (r.sanity.some(s => s.step === i + 1)) return 'low';
  return r.base?.steps?.[i]?.conf?.time ?? r.base?.quality?.timeConf ?? null;
}
/** 結果裡有沒有任何一個會顯示的數字。 */
export const hasNumbers = (r) => { const any = (v) => !!v && typeof v === 'object' && ('level' in v && 'show' in v ? v.show : Object.values(v).some(any)); return !!r?.ok && [r.steps.map(s => [s.m, s.angles, s.td, s.to]), r.splits, r.fly, r.start, r.asym, r.summary].some(any); };
/** 備註說到哪一項數字；那一項這一步沒有顯示時，備註也不寫（「騰空是負的」等於說出隱藏數字的正負）。 */
const NOTE_NEEDS = { extrapolated: 'length', double_support: 'flight' };
const NOTE_TEXT = { swap_or_miss: '可能左右腳對調或漏了一步，請看回放確認', extrapolated: '著地點在標記範圍外很遠（外插），步長信心低', double_support: '騰空時間是負的：兩腳同時在地上', order: '著地位置沒有沿跑的方向前進' };
/** 第 i 步的備註（文字）。逐步表與 CSV 共用。 */
export function stepNotes(r, i) {
  const s = r.steps[i];
  return [...new Set([...s.flags, ...(r.base?.steps?.[i]?.notes || [])].filter(n => !NOTE_NEEDS[n] || s.m[NOTE_NEEDS[n]].show).map(n => NOTE_TEXT[n]).filter(Boolean))];
}
/** 下面的按鈕為什麼不能按（結果頁的說明）；都能按 → ''。bare：這個分級一個數字都不顯示；card：有沒有東西可以做總結卡。 */
export function actionsWhy(r, { bare, card }) {
  if (!r.ok) return '這支影片沒有分析結果，所以上面的按鈕都不能用。';
  if (bare) return '還沒有任何數字可以顯示，所以不能存到紀錄、對照、做總結卡或複製摘要。CSV 只有設定、每一步是哪一隻腳與備註。';
  return card ? '' : '這次沒有可以顯示的數字，不能做總結卡。';
}
export const confName = (c) => CONF[c] || '—';

// ---------- CSV ----------
const parseLine = (l) => { const out = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (q) { if (c === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const num = (e, d) => (e?.show ? String(Number(e.value.toFixed(d))) : '');
const errOf = (e, d) => (e?.show && e.err != null ? String(Number(e.err.toFixed(d + 1))) : '');
const lvl = (e) => (e?.show ? LEVEL_NAME[e.level] : '');
/** v1 的欄位 → v2 的指標：值用 v2 遮蔽過的（v2 不顯示的，v1 那一欄也是空的）。 */
const V1_COLS = { '觸地_秒': ['contact', 3], '騰空_秒': ['flight', 3], '步的時間_秒': ['stepTime', 3], '步頻_步每秒': ['freq', 2], '步長_公尺': ['length', 3], '速度_公尺每秒': ['stepSpeed', 2] };
const V1_ANG = { '著地小腿角': 'shank', '著地軀幹角': 'trunk' };
const NEW_COLS = { '著地距離_公尺': ['tdDist', 3], '支撐比例': ['duty', 3], '騰空觸地比': ['fcRatio', 3] };
const angCols = Object.entries(POINTS).flatMap(([p, pn]) => Object.entries(ANGLES).map(([k, kn]) => [`${pn}_${kn}_度`, p, k])).filter(([, p, k]) => !(p === 'td' && (k === 'shank' || k === 'trunk')));   // 著地的小腿角、軀幹角已經是 v1 的欄位
const trio = (n) => [n + '_誤差', n + '_等級'];
export const CSV_V2_EXTRA = ['腳', ...Object.keys(V1_COLS).flatMap(trio), ...Object.keys(V1_ANG).flatMap(trio), ...Object.keys(NEW_COLS).flatMap(n => [n, ...trio(n)]), ...angCols.flatMap(([n]) => [n, ...trio(n)]), ...trio('著地_秒'), ...trio('離地_秒'), '合理性記號'];

/** 檔頭的註解列（9.5）。 */
export function csvHeader(r, o = {}) {
  const p = r.calib.parts || {}, pc = (x) => (fin(x) ? `${(x * 100).toFixed(1)} %` : '—');
  const any = hasNumbers(r);                          // 沒有數字時不寫 C1（「這些數字是…」）與 C12
  return [any ? NOTES.C1 : '這次沒有可以顯示的數字：數字的格子都是空的', o.demo ? NOTES.C11 : null, any ? NOTES.C12 : null, `模式：${MODES[r.mode].name}`, `有效幀率：${fin(r.quality.fpsEff) ? r.quality.fpsEff.toFixed(0) : '—'} fps`, `姿勢來源：${r.pose.source}${r.pose.model ? `（${r.pose.model}）` : ''}`,
    `比例尺：${r.quality.lengthOk ? SCALE_NAME[r.calib.kind] : '沒有採用'}；整體 ±${pc(r.quality.scaleRel)}；標記 ${pc(p.marker)}；平面 ${pc(p.plane)}；透視 ${pc(p.persp)}；身高 ${pc(p.height)}`,
    `算法版本：${r.quality.algo}`, '誤差是 1 個標準差；空格＝沒有顯示的數字；「通過 N m」的列：著地_秒＝從第一個動作起算，步的時間_秒＝和前一個標記之間'].filter(Boolean).map(t => `# ${t.replace(/[\r\n]+/g, ' ')}`);
}
/** v1 的欄位與順序不變，往後加（9.5）。 */
export function sprintCsvV2(r, o = {}) {
  if (!r.ok || !r.base) return csvHeader(r, o).join('\r\n') + '\r\n';
  const text = sprintCsv(r.base), bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r\n/).map(parseLine);
  const head = lines[0], at = (n) => head.indexOf(n), rows = [];
  const row = (kind) => { const c = Object.fromEntries([...head, ...CSV_V2_EXTRA].map(n => [n, ''])); c['種類'] = kind; return c; };
  const put = (c, n, e, d) => { c[n] = num(e, d); c[n + '_誤差'] = errOf(e, d); c[n + '_等級'] = lvl(e); };
  if (r.start) {
    const s = r.start;
    for (const [n, k] of [['第一個動作', 'tFirstMove'], ['後腳離地', 'tRearOff'], ['前腳離地（起跑離地）', 'tFrontOff']]) { const c = row(n); put(c, '著地_秒', s[k], 3); rows.push(c); }
    const c = row('起跑離地時間'); put(c, '步的時間_秒', s.clearanceSec, 3); put(c, '速度_公尺每秒', s.vAtClear, 2); put(c, '步長_公尺', s.firstStepM, 3); rows.push(c);
  }
  r.steps.forEach((s, i) => {
    const v1 = lines.find(l => l[at('種類')] === '步' && l[at('步')] === String(i + 1));
    const all = [...Object.values(s.m), ...Object.values(s.angles).flatMap(a => Object.values(a))];
    if (!v1 && !all.some(e => e.show)) return;                             // 最後一次著地：有數字才多一列
    const c = row(v1 ? '步' : '最後一次著地');
    c['步'] = String(s.index); put(c, '著地_秒', s.td, 3); put(c, '離地_秒', s.m.contact.show ? s.to : null, 3);
    for (const [n, [k, d]] of Object.entries({ ...V1_COLS, ...NEW_COLS })) put(c, n, s.m[k], d);
    for (const [n, k] of Object.entries(V1_ANG)) put(c, n, s.angles.td[k], 1);
    for (const [n, p, k] of angCols) put(c, n, s.angles[p][k], 1);
    c['時間信心'] = CONF[stepConf(r, i)] || ''; c['步長信心'] = v1 && s.m.length.show ? (r.sanity.some(x => x.step === s.index) ? CONF.low : v1[at('步長信心')]) : ''; c['備註'] = stepNotes(r, i).join('；');
    c['腳'] = s.foot === 'A' ? '奇' : '偶'; c['合理性記號'] = r.sanity.filter(x => x.step === s.index).map(x => x.id).join(' ');
    rows.push(c);
  });
  for (const s of r.splits) { const c = row(`通過 ${s.m} m`); put(c, '著地_秒', s.fromStart, 3); put(c, '步的時間_秒', s.segment, 3); rows.push(c); }
  if (r.fly) { const c = row(`飛行區 ${r.fly.lengthM} m`); put(c, '步的時間_秒', r.fly.time, 3); put(c, '速度_公尺每秒', r.fly.speed, 2); rows.push(c); }
  rows.forEach((c, i) => { c['列'] = String(i + 1); });
  const cols = [...head, ...CSV_V2_EXTRA];
  return bom + [...csvHeader(r, o), cols.map(cell).join(','), ...rows.map(c => cols.map(n => cell(c[n])).join(','))].join('\r\n') + '\r\n';
}

// ---------- 摘要文字 ----------
export function summaryTextV2(r, o = {}) {
  if (!r.ok) return `短跑分析：${r.refused?.text || '沒有結果'}`;
  const L = [`短跑分析${o.demo ? `（${NOTES.C11}）` : ''}${r.base?.edited ? '（已手動修改）' : ''}：${MODES[r.mode].name}，${r.summary.nSteps} 步`];
  const shown = summaryTiles(r).filter(t => t.est.show);
  for (const t of shown) L.push(`${t.name}：${estText(t.est, t)}`);
  if (!shown.length) L.push('這次沒有可以顯示的數字。');
  L.push(`有效幀率 ${r.quality.fpsEff.toFixed(0)} fps｜比例尺：${r.quality.lengthOk ? SCALE_NAME[r.calib.kind] : '沒有'}`);
  if (r.calib.kind === 'height' && r.quality.lengthOk) L.push(NOTES.C3(scalePct(r) ?? '—'));
  if (r.mode === 'start' && shown.some(t => t.key === 'lastSplit')) L.push(NOTES.C4);
  if (r.mode === 'flyzone' && shown.length) L.push(NOTES.C5);
  if (shown.length) L.push(NOTES.C12, NOTES.C1);
  return L.join('\n');
}

// ---------- 紀錄 ----------
export const RECORD_V = 2;
const pack = (e) => ({ value: e.value, err: e.err, level: e.level });
/** 只存數字；體重與身高不進紀錄。o：{ demo, settings }。沒有顯示的指標不存。 */
export function historyRecordV2(r, o = {}) {
  const metrics = {}, steps = {};
  for (const t of summaryTiles(r)) if (t.est.show) metrics[t.key] = pack(t.est);
  for (const k of ['stepTime', ...STEP_KEYS]) {
    const es = r.steps.map(s => s.m[k]).filter(e => e?.show);
    if (es.length) steps[k] = { v: es.map(e => e.value), e: es.map(e => e.err ?? 0) };
    if (!metrics[k] && r.summary[k]?.show) metrics[k] = pack(r.summary[k]);
  }
  const { heightM, height, massKg, mass, ...settings } = o.settings || {};
  return { v: RECORD_V, mode: r.mode, demo: !!o.demo, edited: !!r.base?.edited, nSteps: r.summary.nSteps, source: r.pose.source, model: r.pose.model ?? null, fps: r.quality.fpsEff, fpsBand: r.quality.fpsBand, scale: { kind: r.quality.lengthOk ? r.calib.kind : 'none', rel: r.quality.scaleRel }, metrics, steps, settings };
}
/** v1 的紀錄（從來沒有上線過）→ v2：模式 'fly' 讀成 'pass'；舊的數字沒有 ±，只留在 old，不拿來顯示或比較。 */
export function migrateRecordV1(rec) {
  const { heightM, height, ...settings } = rec.settings || {};
  return { id: rec.id, at: rec.at, v: 2, mode: rec.mode === 'start' ? 'start' : 'pass', demo: !!settings.demo, edited: !!rec.edited, nSteps: rec.summary?.nSteps ?? null, source: 'mediapipe', model: settings.model ?? null, fps: null, fpsBand: null, scale: { kind: 'none', rel: null }, metrics: {}, steps: {}, settings, old: rec.summary ?? null };
}
export function validateRecord(r) {
  const bad = [], okNum = (x) => typeof x === 'number' && fin(x);
  if (!Object.prototype.hasOwnProperty.call(MODES, r.mode)) bad.push('模式不對');
  if (!r.metrics || typeof r.metrics !== 'object') bad.push('沒有指標');
  else for (const [k, m] of Object.entries(r.metrics)) if (!METRICS[k] || !okNum(m?.value) || !(m.err === null || okNum(m.err)) || !(m.level in LEVEL_NAME)) bad.push(`指標 ${k} 不對`);
  if (!r.steps || typeof r.steps !== 'object') bad.push('沒有逐步數字');
  else for (const [k, s] of Object.entries(r.steps)) if (!METRICS[k] || !Array.isArray(s?.v) || !Array.isArray(s?.e) || s.v.length !== s.e.length || s.v.length > 200 || ![...s.v, ...s.e].every(okNum)) bad.push(`逐步 ${k} 不對`);
  if (!r.scale || !(r.scale.kind in SCALE_NAME)) bad.push('比例尺不對');
  return bad.length ? { ok: false, errors: bad } : { ok: true, record: r };
}
