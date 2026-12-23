// 前後對照（規格第 8 節、4.5、9.2）：代表拍、拍攝角度、相容檢查、有沒有進步、停格點與同步、
// 把 3D 投回畫面的弱透視參數、動作片段（關節點座標）的編碼與還原。
// 這個檔案不碰 DOM，可以在 node 裡測。輸入的「紀錄」一律是存檔格式（history.js 的 sessionFromResult 產生）。
import { J, sides } from './series.js';
import { sub, horiz, dot, norm, mid } from './vec.js';
import { METRIC, fmtValue, strokeMetrics, gapOf, goalText, issueText, bandSide } from './metrics.js';
import { TYPE_NAME } from './strokes.js';
import { isBad } from './history.js';
import { makeCorrected, CORRECTABLE } from './correct.js';

/** 對拍攝角度敏感的指標：拍攝位置不同時結論改為「無法判定」（規格 4.5）。 */
export const ANGLE_SENSITIVE = ['turn', 'xfactor', 'offImpact', 'space'];
/** 擊球方向分量的中位數要有多遠離 0，才算「確定朝向（背向）鏡頭」（規格 8.2 的補充，見 TEST_REPORT 的實拍重跑）。 */
export const DIR_SURE = 0.3;
/** 球員面向（整段影片的平均，見 session.js 的 facingOf）差多少度就算拍攝位置不同；r 小於 FACE_MIN_R 時不用（面向太分散）。 */
export const FACE_DIFF = 25, FACE_MIN_R = 0.5;
const wrap180 = (d) => { let x = ((d % 360) + 360) % 360; return x > 180 ? 360 - x : x; };
/** 雜訊門檻的底限（暫定，規格 8.3.4）。 */
// M6 的實拍重跑（兩支影片各分析 3 次，兩兩比較中位數）：轉肩最大差 11.4°、膝蓋 5.4°，超過原本的底限 10°、4°，所以調成 12°、6°；
// 其他指標的最大差都在原本的底限以內（前傾 3.4°、收拍 1.6 cm、非持拍手 3.5 cm 與 3.1 cm），不動。見 TEST_REPORT 7h。
export const NOISE_FLOOR = { turn: 12, knee: 6, lean: 4, finish: 5, offImpact: 6, offPrep: 6, space: 0.12, xfactor: 10 };
/**
 * 單一拍的量測雜訊（標準差的下限，暫定）。拍數很少時 MAD 是 0（只有一拍就沒有離散程度可言），
 * 不能因此把雜訊門檻壓到底限：實拍的同一拍重跑三次，轉肩是 30.9°、32.9°、45.3°（標準差約 8°，TEST_REPORT 的 M6 重跑）。
 * 轉肩與肩髖扭轉用 8°；其他指標先用底限的 0.8 倍。拍數多時底限主導，這個值不影響結論。
 */
export const SIGMA0 = { turn: 8, xfactor: 8, knee: 4.8, lean: 3.2, finish: 4, offImpact: 4.8, offPrep: 4.8, space: 0.1 };
/** 目標與離目標的差距搬到 metrics.js（時間線、結論卡、表格共用同一個定義）；這裡照舊匯出。 */
export { GOAL, gapOf, goalText, issueText } from './metrics.js';
/** 每個算法版本裡各指標的定義版本。兩筆的版本不同、而且這個指標的定義版本不同（或不認得的版本）就不能比。 */
export const ALGO_DEFS = {
  'tn-1': { turn: 1, knee: 1, lean: 1, finish: 1, offImpact: 1, offPrep: 1, xfactor: 1, elbow: 1 },
  'tn-2': { turn: 1, knee: 1, lean: 1, finish: 1, offImpact: 1, offPrep: 1, xfactor: 1, elbow: 1, space: 1 },
};
export const VERDICT_NAME = { better: '進步', same: '差不多', worse: '退步', bothOk: '兩次都在建議範圍內', crossed: '從建議範圍的一邊跑到另一邊', unknown: '無法判定' };
/** 結論的文字：拍數少時「進步」「退步」前面加「可能」；stale＝存起來之後拍子改過、還沒重算。 */
export function verdictLabel(code, maybe, stale) {
  const name = VERDICT_NAME[code] || '—';
  return `${maybe && (code === 'better' || code === 'worse') ? '可能' : ''}${name}${stale ? '（拍子改過，結論可能過時）' : ''}`;
}
export const ANCHORS = [
  { key: 'metric', name: '量測的那一格' },
  { key: 'back', name: '引拍到底' },
  { key: 'hit', name: '擊球' },
  { key: 'finish', name: '收拍最高點' },
];
export const ANCHOR_NAME = Object.fromEntries(ANCHORS.map(a => [a.key, a.name]));
export const CLIP_V = 1, CLIP_MAX_STROKES = 8;
/** 弱透視投影用的 12 個點：肩、肘、腕、髖、膝、踝。 */
export const FIT_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const median = (a) => { const b = a.filter(fin).slice().sort((x, y) => x - y); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

/** 這一拍的這個指標能不能用來比較：拍型相符、有數值、不是不完整的一拍；揮拍空間還要信心不是低。 */
export function usable(s, type, key) {
  if (!s || s.type !== type || s.partial || !fin(s.m?.[key])) return false;
  if (key === 'space' && (!s.sp || s.sp.conf === 'low')) return false;
  return true;
}
export const usableStrokes = (session, type, key) => (session?.strokes || []).filter(s => usable(s, type, key));
/** 這一拍目前超標的項目數（用目前的門檻從數值重算）。 */
const badItems = (s) => Object.keys(s.m || {}).filter(k => isBad(k, s.m[k], s)).length;

/**
 * 代表拍（規格 8.1）：最接近中位數的那一拍；同距離取超標項目較少的，再取時間較早的。
 * 回傳那一拍（存檔格式），沒有可用的拍子時回傳 null。
 */
export function representative(session, type, key) {
  const ss = usableStrokes(session, type, key);
  if (!ss.length) return null;
  const md = median(ss.map(s => s.m[key]));
  return ss.slice().sort((a, b) => (Math.abs(a.m[key] - md) - Math.abs(b.m[key] - md)) || (badItems(a) - badItems(b)) || (a.t - b.t) || (a.c - b.c))[0];
}

/**
 * 拍攝位置是否不同（規格 8.2）。a、b：紀錄的 cam[拍型]（{ angle, toward, right }）。
 * fa、fb：紀錄的 face（球員面向，{ deg, r }）。兩邊都有而且夠集中時只看它：差超過 FACE_DIFF 度就是位置不同。
 * 回傳 { differs, deg, known, why（'face'｜'angle'｜'toward'｜'right'｜null） }；任一邊沒有角度資料時 known:false、differs:false。
 */
export function camDiff(a, b, fa, fb) {
  // 兩邊都有夠集中的「球員面向」時以它為準（比每拍的擊球方向穩定得多）
  if (fa && fb && fin(fa.deg) && fin(fb.deg) && fa.r >= FACE_MIN_R && fb.r >= FACE_MIN_R) {
    const deg = wrap180(fa.deg - fb.deg);
    return { differs: deg > FACE_DIFF, deg, known: true, why: deg > FACE_DIFF ? 'face' : null };
  }
  if (!a || !b || !fin(a.angle) || !fin(b.angle)) return { differs: false, deg: null, known: false };
  const deg = Math.abs(a.angle - b.angle);
  // 朝向／背向（左右）只有在方向夠一致時才比：tz（tx）是各拍擊球方向分量的中位數，絕對值小於 DIR_SURE 表示每拍一下朝鏡頭、一下背向，
  // 這時 toward（right）的正負只是雜訊（同一支影片分析兩次就會翻過來）。較早的紀錄沒有 tz、tx，照原本的規則。
  const sure = (x) => x == null || Math.abs(x) >= DIR_SURE;
  const towardDiff = a.toward !== b.toward && sure(a.tz) && sure(b.tz);
  const rightDiff = a.right !== b.right && sure(a.tx) && sure(b.tx);
  const why = deg > 20 ? 'angle' : a.angle < 60 && b.angle < 60 && towardDiff ? 'toward' : a.angle > 30 && b.angle > 30 && rightDiff ? 'right' : null;
  return { differs: !!why, deg, known: true, why };
}

/** 這個指標的定義在兩個算法版本之間有沒有改過（不認得的版本一律當成改過）。 */
export function metricChanged(algoA, algoB, key) {
  if (algoA === algoB) return false;
  const a = ALGO_DEFS[algoA], b = ALGO_DEFS[algoB];
  if (!a || !b) return true;
  return a[key] == null || a[key] !== b[key];
}

const handName = (h) => (h === 'L' ? '左手' : '右手');
function typeCounts(session) {
  const out = {};
  for (const s of session.strokes || []) out[s.type] = (out[s.type] || 0) + 1;
  return out;
}
/** 量不到這個指標的原因（拒絕訊息用）。 */
function missingReason(session, type, key) {
  const ss = (session.strokes || []).filter(s => s.type === type);
  if (!ss.length) return `沒有${TYPE_NAME[type] || type}`;
  if (!METRIC[key].types.includes(type)) return `${TYPE_NAME[type]}不看這一項`;
  if (ss.every(s => s.partial)) return '動作沒有完整拍到';
  if (key === 'space') return '這段影片的角度或畫面條件量不到揮拍空間（請從正後方拍）';
  return '這幾拍都量不到這一項';
}

/**
 * 相容檢查（規格 4.5）。A＝之前、B＝之後（存檔格式的紀錄）。
 * 回傳 { ok, code?, message?, warnings: [{ code, text }], nA, nB, cam }；code：'profile'｜'hand'｜'type'｜'algo'｜'nometric'。
 */
export function checkCompat(A, B, { metric, type }) {
  const name = METRIC[metric]?.name || metric, tname = TYPE_NAME[type] || type;
  const out = (code, message) => ({ ok: false, code, message, warnings: [] });
  if (!A || !B) return out('missing', '找不到要比較的紀錄。');
  if (A.profileId !== B.profileId) return out('profile', '這兩筆紀錄屬於不同的球員，不能比較。');
  if (A.hand !== B.hand) return out('hand', `兩段影片的慣用手不同（之前${handName(A.hand)}、這次${handName(B.hand)}），不能比較。如果是判斷錯了，請在首頁的設定指定慣用手後重新分析。`);
  for (const [S, which] of [[B, '這段影片'], [A, '之前那段影片']]) {
    const tc = typeCounts(S);
    if (!tc[type]) {
      const found = Object.entries(tc).map(([k, n]) => `${TYPE_NAME[k] || k} ${n} 拍`).join('、') || '沒有揮拍';
      return out('type', `${which}裡沒有找到${tname}（找到：${found}）。如果拍型判斷錯了，可以在逐拍數據表改，改完再按「看前後對照」。`);
    }
  }
  if (metricChanged(A.algo, B.algo, metric)) return out('algo', '這兩筆是用不同版本的算法量的，數字不能直接比。請重新分析舊影片。');
  const nA = usableStrokes(A, type, metric).length, nB = usableStrokes(B, type, metric).length;
  if (!nB) return out('nometric', `這段影片量不到「${name}」，原因：${missingReason(B, type, metric)}。`);
  if (!nA) return out('nometric', `之前那段影片量不到「${name}」，原因：${missingReason(A, type, metric)}。`);
  const warnings = [];
  const cam = camDiff(A.cam?.[type], B.cam?.[type], A.face, B.face);
  if (!cam.known) warnings.push({ code: 'angleUnknown', text: `${!A.cam?.[type] && !B.cam?.[type] ? '兩筆紀錄' : !A.cam?.[type] ? '之前那筆' : '這次這筆'}沒有拍攝角度的資料（例如匯入的紀錄），沒辦法確認兩段影片是從同一個位置拍的。${ANGLE_SENSITIVE.includes(metric) ? '這個指標受拍攝角度影響，結論前面加了「可能」。' : ''}` });
  const camWhy = cam.why === 'face' ? `兩段影片裡球員面向鏡頭的角度差了約 ${Math.round(cam.deg)}°（鏡頭可能換了位置）` : cam.why === 'toward' ? `一段大多是朝鏡頭打、另一段大多是背對鏡頭打（鏡頭可能一次在球員前方、一次在後方）` : cam.why === 'right' ? '一段大多是往畫面右邊打、另一段往左邊（鏡頭可能換到另一側）' : `兩段影片的拍攝角度差了約 ${Math.round(cam.deg)}°`;
  if (cam.differs) warnings.push({ code: 'angle', text: `${camWhy}。${ANGLE_SENSITIVE.includes(metric) ? '這個指標受拍攝角度影響，所以不下結論。' : '這個指標受角度的影響比較小，結論照常，但請當成參考。'}` });
  if (nA < 3 || nB < 3) warnings.push({ code: 'few', text: `拍數太少（${[nA < 3 ? `之前 ${nA} 拍` : '', nB < 3 ? `這次 ${nB} 拍` : ''].filter(Boolean).join('、')}），結論前面加了「可能」。` });
  const fA = A.source?.fps, fB = B.source?.fps;
  if ((fin(fA) && fA < 24) || (fin(fB) && fB < 24)) warnings.push({ code: 'fps', text: '幀率偏低，逐格移動時相鄰兩格可能是同一個畫面，擊球的那一格也比較不準。' });
  const pA = A.quality?.playerFrac, pB = B.quality?.playerFrac;
  if (fin(pA) && fin(pB) && pA > 0 && pB > 0 && Math.max(pA / pB, pB / pA) >= 2) warnings.push({ code: 'size', text: `這次球員在畫面裡比較${pB < pA ? '小' : '大'}，數字的雜訊不同。` });
  return { ok: true, warnings, nA, nB, cam };
}

const amount = (key, v) => fmtValue(key, Math.abs(v));
const robustSigma = (vals, md) => 1.4826 * median(vals.map(v => Math.abs(v - md)));
/**
 * 有沒有進步（規格 8.3）。回傳
 * { code, maybe, label, why, facts, mA, mB, nA, nB, badA, badB, issueA, issueB, delta, M, SE, valsA, valsB }。
 * badA／badB＝未達標（離目標還有差距）的拍數；issueA／issueB＝超過問題門檻的拍數。
 * 雜訊門檻用兩邊各自的離散程度：SE＝√(σA²／nA＋σB²／nB)，σ＝max(1.4826 × 各自的 MAD, SIGMA0)（一邊很穩、一邊很亂時，不會被穩的那邊蓋掉；
 * 只有一兩拍時也不會因為 MAD＝0 而把門檻壓到底限）。
 * 這是暫定的啟發式規則，不是假設檢定。
 */
export function verdict(A, B, { metric, type }) {
  const sA = usableStrokes(A, type, metric), sB = usableStrokes(B, type, metric);
  const valsA = sA.map(s => s.m[metric]), valsB = sB.map(s => s.m[metric]);
  const nA = valsA.length, nB = valsB.length;
  const mA = median(valsA), mB = median(valsB);
  const badA = valsA.filter(v => gapOf(metric, v) > 0).length, badB = valsB.filter(v => gapOf(metric, v) > 0).length;
  const issueA = sA.filter(s => isBad(metric, s.m[metric], s)).length, issueB = sB.filter(s => isBad(metric, s.m[metric], s)).length;
  const base = { metric, type, nA, nB, mA, mB, badA, badB, issueA, issueB, valsA, valsB, keysA: sA.map(s => s.key), keysB: sB.map(s => s.key), maybe: false, delta: null, M: null, SE: null };
  const it = issueText(metric);
  base.facts = nA && nB ? `中位數 ${fmtValue(metric, mA)} → ${fmtValue(metric, mB)}（目標 ${goalText(metric)}）；未達標 ${badA}／${nA} 拍 → ${badB}／${nB} 拍${it ? `，其中超過問題門檻（${it}）${issueA} → ${issueB} 拍` : ''}` : '';
  const done = (code, why, extra = {}) => { const r = { ...base, ...extra, code, why }; r.label = verdictLabel(code, r.maybe); return r; };
  if (!nA || !nB) return done('unknown', !nA && !nB ? '兩段影片都量不到這一項。' : !nA ? '之前那段影片量不到這一項。' : '這段影片量不到這一項。');
  const cam = camDiff(A.cam?.[type], B.cam?.[type], A.face, B.face);
  const sensitive = ANGLE_SENSITIVE.includes(metric);
  if (sensitive && cam.differs) return done('unknown', '兩段影片的拍攝角度不同，這個指標不能直接比。');
  if (metric === 'space' && (!sA.some(s => s.sp?.conf === 'high') || !sB.some(s => s.sp?.conf === 'high'))) return done('unknown', '揮拍空間要兩邊都有信心高的拍子才能比較。');
  const gA = gapOf(metric, mA), gB = gapOf(metric, mB);
  if (gA === 0 && gB === 0) return done('bothOk', '兩次的中位數都有達標。');
  const sideA = bandSide(metric, mA), sideB = bandSide(metric, mB);
  if (sideA && sideB && sideA !== sideB) return done('crossed', `之前在建議範圍的${sideA < 0 ? '下方' : '上方'}、這次在${sideB < 0 ? '下方' : '上方'}：離範圍 ${amount(metric, gA)} → ${amount(metric, gB)}，方向相反，不能說差不多，也不能說進步。`);
  const delta = gA - gB;
  const s0 = SIGMA0[metric] ?? 0, sgA = Math.max(robustSigma(valsA, mA), s0), sgB = Math.max(robustSigma(valsB, mB), s0);
  const SE = Math.sqrt(sgA ** 2 / nA + sgB ** 2 / nB);
  const M = Math.max(NOISE_FLOOR[metric] ?? 0, 1.5 * SE);
  const few = nA < 3 || nB < 3, camUnknown = sensitive && !cam.known;
  const maybe = few || camUnknown;
  const notes = [few ? `拍數少：之前 ${nA} 拍、這次 ${nB} 拍` : '', camUnknown ? '其中一筆沒有拍攝角度的資料' : ''].filter(Boolean).join('；');
  const tail = notes ? `（${notes}）` : '';
  const noise = `這個指標的量測雜訊（約 ${amount(metric, M)}${M > (NOISE_FLOOR[metric] ?? 0) ? '，這兩次每拍之間差很多，所以比平常大' : ''}）`;
  if (delta >= M) return done('better', `離目標的差距少了 ${amount(metric, delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
  if (delta <= -M) return done('worse', `離目標的差距多了 ${amount(metric, delta)}，超過${noise}。${tail}`, { delta, M, SE, maybe });
  return done('same', `差了 ${amount(metric, delta)}，在${noise}以內，看不出差別。${tail}`, { delta, M, SE });
}
export const VERDICT_NOTE = '這是同一台裝置、單一鏡頭估計的結果；數字適合看方向，不是精確量測。結論是暫定的啟發式規則，不是統計檢定。';

// ---------- 動作片段：一拍前 32 格到後 18 格的關節點 ----------
/** 「動作」的共同介面：本地格數 0…len−1（第 0 格＝這一拍的 a），c＝擊球格。at(i)：3D（y 朝上）；img(i)：畫面像素 [[x,y]]；tv(i)：影片時間（秒）。 */
const clampTo = (n) => (i) => Math.max(0, Math.min(n - 1, Math.round(i)));

/** 從分析結果的一拍做出「動作」（同一次開啟期間，記憶體裡的資料）。 */
export function motionFromRes(res, stroke) {
  const a = stroke.a, n = stroke.b - stroke.a + 1, ci = clampTo(n);
  return {
    kind: 'res', key: stroke.key, n, c: stroke.c - a, offset: a, hand: res.hand, dir: stroke.dir, turnSign: stroke.metrics?.turnSign || 0,
    at: (i) => res.S.world[a + ci(i)], img: (i) => res.S.img[a + ci(i)], tv: (i) => res.S.tv[a + ci(i)],
  };
}

/**
 * 從分析結果做動作片段（存進 IndexedDB 的格式，規格 5.4）。keys：要存的拍子（stroke.key）。
 * world：毫米、16 位元整數；img：佔畫面寬高的萬分比、16 位元整數；tv：毫秒整數。
 */
export function makeClip(sessionId, res, keys, { width, height } = {}) {
  const W = width || res.S?.width || 1, H = height || 1;
  const strokes = [];
  for (const key of keys) {
    const s = res.strokes.find(x => x.key === key); if (!s) continue;
    const n = s.b - s.a + 1;
    const world = new Int16Array(n * 99), img = new Int16Array(n * 66), tv = new Int32Array(n);
    const q16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));
    for (let k = 0; k < n; k++) {
      const p = res.S.world[s.a + k], q = res.S.img[s.a + k];
      for (let j = 0; j < 33; j++) {
        world[k * 99 + j * 3] = q16(p[j][0] * 1000); world[k * 99 + j * 3 + 1] = q16(p[j][1] * 1000); world[k * 99 + j * 3 + 2] = q16(p[j][2] * 1000);
        img[k * 66 + j * 2] = q16(q[j][0] / W * 10000); img[k * 66 + j * 2 + 1] = q16(q[j][1] / H * 10000);
      }
      tv[k] = Math.round(res.S.tv[s.a + k] * 1000);
    }
    strokes.push({ key: s.key, a: s.a, b: s.b, c: s.c, dir: s.dir.map(v => Math.round(v * 1e4) / 1e4), turnSign: s.metrics?.turnSign || 0, tv, world, img });
  }
  return { sessionId, v: CLIP_V, fps: 30, width: W, height: H, hand: res.hand, savedAt: new Date().toISOString(), strokes };
}
/** 驗證從 IndexedDB 讀回來的片段（當成不可信）。不合格回傳 null。 */
export function validateClip(c) {
  if (!c || typeof c !== 'object' || c.v !== CLIP_V || !Array.isArray(c.strokes) || c.strokes.length > 60) return null;
  if (!(c.width > 0) || !(c.height > 0)) return null;
  for (const s of c.strokes) {
    if (!s || !Number.isInteger(s.key) || !Number.isInteger(s.a) || !Number.isInteger(s.b) || !Number.isInteger(s.c) || s.b < s.a || s.c < s.a || s.c > s.b) return null;
    const n = s.b - s.a + 1;
    if (!(s.world instanceof Int16Array) || s.world.length !== n * 99 || !(s.img instanceof Int16Array) || s.img.length !== n * 66 || !(s.tv instanceof Int32Array) || s.tv.length !== n) return null;
    if (!Array.isArray(s.dir) || s.dir.length !== 3 || !s.dir.every(fin)) return null;
  }
  return c;
}
/** 從動作片段的一拍做出「動作」。 */
export function motionFromClip(clip, cs) {
  const n = cs.b - cs.a + 1, ci = clampTo(n), W = clip.width, H = clip.height;
  const cacheW = new Array(n), cacheI = new Array(n);
  const at = (i) => { const k = ci(i); if (!cacheW[k]) { const p = new Array(33); for (let j = 0; j < 33; j++) p[j] = [cs.world[k * 99 + j * 3] / 1000, cs.world[k * 99 + j * 3 + 1] / 1000, cs.world[k * 99 + j * 3 + 2] / 1000]; cacheW[k] = p; } return cacheW[k]; };
  const img = (i) => { const k = ci(i); if (!cacheI[k]) { const p = new Array(33); for (let j = 0; j < 33; j++) p[j] = [cs.img[k * 66 + j * 2] / 10000 * W, cs.img[k * 66 + j * 2 + 1] / 10000 * H, 0, 1]; cacheI[k] = p; } return cacheI[k]; };
  return { kind: 'clip', key: cs.key, n, c: cs.c - cs.a, offset: cs.a, hand: clip.hand, dir: cs.dir, turnSign: cs.turnSign || 0, at, img, tv: (i) => cs.tv[ci(i)] / 1000 };
}
/**
 * 要存進片段的拍子（規格 5.4）：練習重點拍型的拍子，最多 8 拍；代表拍優先，其餘依離中位數的遠近。must：一定要放的（對照組選的那一拍）。
 */
export function clipKeys(session, type, metric, must = []) {
  const ss = session.strokes.filter(s => s.type === type);
  const rep = representative(session, type, metric);
  const md = median(ss.map(s => s.m?.[metric]));
  const dist = (s) => (fin(s.m?.[metric]) && md != null ? Math.abs(s.m[metric] - md) : Infinity);
  const order = ss.slice().sort((a, b) => dist(a) - dist(b) || a.c - b.c).map(s => s.key);
  const out = [];
  for (const k of [...must, rep?.key, ...order]) if (k != null && !out.includes(k) && ss.some(s => s.key === k)) out.push(k);
  return out.slice(0, CLIP_MAX_STROKES);
}

// ---------- 停格點與同步（規格 8.4） ----------
/** 引拍到底：c−25…c−3 中，手腕沿揮拍方向退到最後面的那一格（本地格數）。 */
export function backFrame(motion) {
  const { hit } = sides(motion.hand);
  const c = motion.c, f = norm(horiz(motion.dir));
  let best = Math.max(0, c - 3), lo = Infinity;
  for (let i = Math.max(0, c - 25); i <= c - 3; i++) {
    const p = motion.at(i), C = mid(mid(p[J.lSh], p[J.rSh]), mid(p[J.lHip], p[J.rHip]));
    const v = dot(horiz(sub(p[hit.wr], C)), f);
    if (v < lo) { lo = v; best = i; }
  }
  return best;
}
/** 停格點（本地格數）。stroke：存檔格式（f＝各指標的量測格相對於 c）。 */
export function anchorFrame(motion, stroke, anchor, metric) {
  const c = motion.c, f = stroke?.f || {};
  const clampL = (i) => Math.max(0, Math.min(motion.n - 1, i));
  if (anchor === 'hit') return clampL(c);
  if (anchor === 'finish') return clampL(c + (f.finish ?? 10));
  if (anchor === 'back') return clampL(backFrame(motion));
  return clampL(c + (f[metric] ?? 0));
}
/** 兩邊共用的「相對於停格點的格數」k 的範圍：各自 [0, n−1] 換算後的交集。 */
export function syncRange(panes) {
  let lo = -Infinity, hi = Infinity;
  for (const p of panes) { lo = Math.max(lo, -p.anchor); hi = Math.min(hi, p.n - 1 - p.anchor); }
  if (!(lo <= hi)) return { lo: 0, hi: 0 };
  return { lo, hi };
}

// ---------- 把 3D 投回畫面（規格 8.5） ----------
/** 求一組弱透視參數（等比縮放 s＋平移，y 軸反向），讓 [s·X + tx, −s·Y + ty] 最接近畫面上的點（最小平方）。 */
export function fitWeak(pose3, img2, joints = FIT_JOINTS) {
  let ux = 0, uy = 0, px = 0, py = 0;
  const n = joints.length;
  for (const j of joints) { ux += pose3[j][0]; uy += -pose3[j][1]; px += img2[j][0]; py += img2[j][1]; }
  ux /= n; uy /= n; px /= n; py /= n;
  let num = 0, den = 0;
  for (const j of joints) { const a = pose3[j][0] - ux, b = -pose3[j][1] - uy; num += a * (img2[j][0] - px) + b * (img2[j][1] - py); den += a * a + b * b; }
  const s = den > 1e-12 ? num / den : 0;
  return { s, tx: px - s * ux, ty: py - s * uy };
}
export const project = (fit, p) => [fit.s * p[0] + fit.tx, -fit.s * p[1] + fit.ty];

/** 矯正版（從這一拍的 3D 重算，規格 5.4：矯正版不存）。stroke：存檔格式。回傳 at(i)（本地格數）。 */
export function correctedMotion(motion, stroke) {
  const fix = new Set(Object.keys(stroke.m || {}).filter(k => isBad(k, stroke.m[k], stroke) && (CORRECTABLE[stroke.type] || []).includes(k)));
  const metrics = { ...stroke.m, turnSign: motion.turnSign };
  return { fix, at: makeCorrected(motion.at, motion.c, { hand: motion.hand, type: stroke.type, fix, metrics, dir: motion.dir }) };
}

/** 給 3D 視窗用的「分析結果」：只有這一拍（本地格數）。 */
export function viewerRes(motion, stroke, T) {
  const n = motion.n, world = Array.from({ length: n }, (_, i) => motion.at(i));
  const cor = correctedMotion(motion, stroke);
  const metrics = { ...stroke.m, turnSign: motion.turnSign };
  const { frames: _f, ...corMetrics } = strokeMetrics(cor.at, motion.c, motion.hand, stroke.type);
  if ('space' in metrics) corMetrics.space = metrics.space;
  const flags = Object.keys(stroke.m || {}).filter(k => isBad(k, stroke.m[k], stroke));
  const sp = stroke.sp && fin(stroke.m?.space) ? { ...stroke.sp, space: stroke.m.space, dir: motion.dir } : null;
  const vs = { index: stroke.i, key: stroke.key, a: 0, b: n - 1, c: motion.c, type: stroke.type, typeName: TYPE_NAME[stroke.type], dir: motion.dir, metrics, flags, fix: [...cor.fix], cor: cor.at, corMetrics, sp, mf: stroke.f || {} };
  return { S: { n, world, fps: 30 }, at: (i) => world[Math.max(0, Math.min(n - 1, Math.round(i)))], hand: motion.hand, T, strokes: [vs] };
}
/** 身體高度（畫面像素）：鼻子到較低的腳踝。 */
export function bodyHeightPx(img) { return Math.max(img[J.lAnk][1], img[J.rAnk][1]) - img[J.nose][1]; }
