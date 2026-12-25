// 否決條件、信心等級、幀率需求表（規格 6.2、6.3）。純函式，不碰 DOM。門檻都是暫定值。
import { clampI } from './events.js';
import { fsGrade } from './plane.js';

/** 幀率需求表：[低於就拒絕, 「中」的下限（null＝沒有中）, 可得「高」的下限]（實際幀率，每秒格數）。 */
export const FPS_NEED = {
  still: [24, null, 24],         // 準備姿勢、站姿、頭部與重心位移（慢的部分）
  batStride: [24, 24, 60],       // 打擊：步幅、跨步時間
  batSep: [60, 60, 120],         // 打擊：前腳落地時的肩髖分離
  batSeq: [120, 120, 240],       // 打擊：動力鏈順序、揮棒時間
  batCT: [60, 60, 120],          // 打擊：估計擊球時刻的各項
  pitFS: [30, 30, 60],           // 投球：步幅、前腳落地時的膝蓋、肩外展、手肘高度
  pitREL: [60, 60, 120],         // 投球：出手時的軀幹傾斜、出手角度、出手時的膝蓋
  bkAngle: [24, 24, 50],         // 投籃：角度與高度
  bkTime: [24, 24, 60],          // 投籃：出手相對最高點的時間
  gfStatic: [24, null, 24],      // 高爾夫：準備與上桿頂點的各項
  // 高爾夫：節奏、上桿與下桿時間。規格原本是 24／24／60；公開影片 30 fps 上下桿只有 7–9 格，頂點差到 4 格，
  // 下桿時間差 50–160 毫秒、超出顯示的 ±（TEST_REPORT R2），所以提高到 60 fps 以下拒絕（寧可多拒絕）
  gfTempo: [60, 60, 120],
  gfImpact: [24, 24, 60],        // 高爾夫：擊球時的身體姿勢
};
/** 幀率對應的等級：'reject'｜'mid'｜'high'。容許 0.5 fps 的量測誤差（29.97 當 30）。 */
export function fpsGrade(group, fps) {
  const need = FPS_NEED[group];
  if (!need) return 'high';
  const f = fps + 0.5;
  if (f < need[0]) return 'reject';
  return f >= need[2] ? 'high' : 'mid';
}
/** 某個指標群最少要多少幀率（顯示用）。 */
export const fpsMin = (group) => FPS_NEED[group]?.[0] ?? 0;

/** 否決原因（規格 6.3；順序就是顯示的順序）。 */
export const REASON = {
  fps: '影片幀率不夠，請用慢動作拍',
  small: '人在畫面裡太小',
  hidden: '被擋住或太模糊',
  gap: '前後有畫面沒偵測到人',
  partial: '動作沒有完整拍到',
  view: '這個拍攝角度量不到',
  plane: '動作不在畫面平面內',
  camera: '鏡頭在動',
  event: '找不到這個時刻',
  range: '數值不合理',
  noStride: '沒有跨步',
  noJump: '沒有離地',
  turnSmall: '轉角小於 25°，畫面量不準',
  manualTA: '起桿時刻要手動確認（自動找的起桿在實拍影片上不準）',
};
/** 不否決、但把信心壓到「中」的原因。 */
export const CAP = {
  scale: '比例尺不確定（兩種身高算法差太多）',
  oblique: '拍攝角度有點斜',
  fs: '肢段有點轉出畫面平面',
  plane3d: '3D 估計和畫面差 15° 以上',
  sideTilt: '軀幹側傾超過 15°',
  event: '依賴的時刻不夠確定',
  world: '用到 3D 深度（參考值）',
  stance: '找不到靜止的準備姿勢',
  camera: '鏡頭在動，已扣掉背景位移',
  fps: '幀率只到「中」',
  size: '人在畫面裡不夠大',
  noise: '重跑測試的差異偏大',
  viewMismatch: '看起來不是從選的角度拍的，時刻是用選的角度的做法找的',
  added: '這一次是手動補的',
  fpsUnknown: '量不到影片的幀率（用影格間隔估計）',
};
/** 身高像素的下限（分析解析度）。 */
export const MIN_U_PX = 150;
export const CONF_NAME = { high: '高', mid: '中', low: '低' };
export const KIND_NAME = { measure: '量測', estimate: '估計', ref: '參考' };
const RANK = { low: 0, mid: 1, high: 2 };
export const minConf = (...cs) => cs.filter(Boolean).reduce((a, b) => (RANK[b] < RANK[a] ? b : a), 'high');

/** 共用的拍攝條件（每一段影片一次）：{ sizeFrac（U ÷ 畫面高度）, view（'front'｜'side'｜'oblique'）, declared, camera（summarizeCamera 的輸出）, scale } */
/**
 * 評一個指標（規格 6.3）。
 * def：{ key, group（FPS_NEED 的鍵）, views（適用的視角）, joints（用到的關節）, events（依賴的事件名稱）, range: [lo, hi],
 *        kind（'measure'｜'estimate'｜'ref'）, space（'plane'｜'world'）, disp（位移類：受比例尺、鏡頭影響）, maxConf（最多到哪一級） }
 * c：{ S, fps, sizeFrac, view, declared, camera, scale, partial, events: { 名稱: ev } }
 * out：compute 的回傳 { v, frame（量測格）, fs（用到的肢段最小的縮短比）, reasons, caps, pm, display }
 * 回傳 mq：{ value（信心低時是 null）, raw, conf, reasons, caps, pm, frame, kind, space, display }
 */
export function evaluate(def, c, out) {
  const reasons = [...(out?.reasons || [])], caps = [...(out?.caps || [])];
  const S = c.S;
  const v = out?.v;
  if (def.views && !def.views.includes(c.declared)) reasons.push('view');
  else if (def.views && c.view !== 'oblique' && c.view !== c.declared && !(def.views.includes(c.view))) reasons.push('view');
  const fg = fpsGrade(def.group, c.fps);
  if (fg === 'reject') reasons.push('fps');
  else if (fg === 'mid') caps.push('fps');
  // 人在畫面裡太小：佔畫面高度不到 1/4，或身高不到 150 像素（分析解析度；公開影片 320×240、160×160 的檔就是這樣，姿勢模型的關節點已經不可靠）
  if (c.sizeFrac < 0.25 || (c.U != null && c.U < MIN_U_PX)) reasons.push('small');
  else if (c.sizeFrac < 0.40) caps.push('size');
  let evConf = 'high';
  for (const name of def.events || []) {
    const ev = c.events[name];
    if (!ev || ev.conf === 'low') { if (!reasons.includes('event') && !(out?.reasons || []).some(r => r === 'noStride' || r === 'noJump')) reasons.push('event'); evConf = 'low'; }
    else evConf = minConf(evConf, ev.conf);
  }
  if (evConf === 'mid') caps.push('event');
  const frame = out?.frame;
  if (S && Number.isFinite(frame)) {
    const f = Math.round(frame);
    let hidden = false, gap = false;
    for (let i = f - 1; i <= f + 1; i++) { const p = S.img[clampI(S, i)]; for (const j of def.joints || []) if (!(p[j][3] >= 0.5)) hidden = true; }
    for (let i = f - 2; i <= f + 2; i++) if (S.gap[clampI(S, i)]) gap = true;
    if (hidden) reasons.push('hidden');
    if (gap) reasons.push('gap');
  }
  if (c.partial) reasons.push('partial');
  if (Number.isFinite(out?.fs)) { const g = fsGrade(out.fs); if (g === 'low') reasons.push('plane'); else if (g === 'mid') caps.push('fs'); }
  // 鏡頭在動：位移類量不準就否決；量得準時（compute 已經用 c.camAt 扣掉背景位移）信心最多「中」
  if (def.disp && c.camera?.moving) { if (!c.camera.reliable) reasons.push('camera'); else caps.push('camera'); }
  if (c.viewMismatch && def.views && def.views.length > 1) caps.push('viewMismatch');
  if (c.added) caps.push('added');
  if (c.fpsUnknown) caps.push('fpsUnknown');
  if (def.disp && c.scale) caps.push('scale');
  if ((c.viewCap || c.view === 'oblique') && def.views && def.views.length === 1) caps.push('oblique');
  if (def.space === 'world') caps.push('world');
  if (v == null || !Number.isFinite(v)) { if (!reasons.length) reasons.push('event'); }
  else if (def.range && (v < def.range[0] || v > def.range[1])) reasons.push('range');
  const uniq = [...new Set(reasons)];
  let conf = uniq.length ? 'low' : caps.length ? 'mid' : fg === 'high' ? 'high' : 'mid';
  if (conf === 'high' && def.maxConf === 'mid') conf = 'mid';
  return {
    value: conf === 'low' ? null : v, raw: Number.isFinite(v) ? v : null, conf, reasons: uniq, caps: conf === 'low' ? [] : [...new Set(caps)],
    pm: out?.pm ?? null, frame: Number.isFinite(frame) ? frame : null, kind: def.kind || 'measure', space: def.space || 'plane', display: out?.display || null,
  };
}
/** 指標的顯示文字：量不到時是「量不到：原因」。 */
export function reasonText(mq) {
  if (!mq) return '量不到';
  return mq.reasons.map(r => REASON[r] || r).join('；');
}
