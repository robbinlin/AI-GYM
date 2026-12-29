// 短跑 v2：v1 寫的說明文字（資料品質、標記的警告）換成和 v2 實際顯示的一致。純函式。v1 的檔案不改（黃金快照）。
//   problemText(p, full) → { id, text, level } 或 null（這一則不顯示）。full：測試入口（tier: 'full'）
//     1. 任何分級：文字裡不可以有 v1 自己算的指標（步頻），也不寫和 v2 算出來的 ± 對不上的誤差（「3–5%」）。
//     2. 上線分級：這一版不顯示任何數字，所以不說「只有時間類的數字」「步長信心為中」這種話。
//   refusalText(refused, full) → 同一個物件，text 換成這個分級說得通的（上線分級沒有步長與步頻，不說「不夠算步長與步頻」）
const FREQ = '著地的間隔超出一般短跑會出現的範圍，請確認「影片速度」有沒有選對。';
const NO_MARKERS = '沒有地面標記：地面線是由腳的位置推估的。';
const RELEASE = {
  small: '跑者在畫面裡太小，腳的位置誤差大，著地可能判斷錯。',
  camera: '鏡頭有移動，請固定後重拍：著地改成只用腳的高度判斷，可能不準。',
  feet: '腳常常看不清楚，著地可能判斷錯。',
  no_markers: NO_MARKERS, ground_no_markers: NO_MARKERS,
  fps_step: '這支影片的幀率低，著地的那一格比較粗。用慢動作（120 或 240 fps）拍比較準。',
  contact_hidden: null, fps_contact: null,           // 「不顯示數字」整頁只說一次
};
/** 句子裡關於信心與誤差大小的那一段。 */
const CONF = [/；步長可能有 3–5% 的誤差（步長信心最高為中）/g, /，步長信心(最高)?為[高中低]/g, /步長信心(最高)?為[高中低]。/g];

export function problemText(p, full) {
  if (!p?.text) return null;
  if (p.id === 'freq') return { ...p, text: FREQ };
  if (full) return { ...p, text: p.text.replace(/；步長可能有 3–5% 的誤差/, '') };
  if (Object.hasOwn(RELEASE, p.id)) return RELEASE[p.id] && { ...p, text: RELEASE[p.id] };
  return { ...p, text: CONF.reduce((t, re) => t.replace(re, ''), p.text) };
}
export function refusalText(refused, full) {
  if (full || refused?.id !== 'few_contacts') return refused;
  return { ...refused, text: refused.text.replace('不夠算步長與步頻', '次數太少') };
}
export const problemTexts = (list, full) => (list || []).map(p => problemText(p, full)).filter(Boolean);
