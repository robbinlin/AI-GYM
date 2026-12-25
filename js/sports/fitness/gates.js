// 上線分級（規格第 9.2 節、docs/PLATFORM.md 11.4）：依公開影片驗證的結果決定每個測驗顯示什麼。
// 結果與數字寫在 docs/fitness/TEST_REPORT.md；這裡只放結論。改分級要同時改報告。
//   full     完整上線：數字＋有效性判定（計次類）／分段與速度（計時類）
//   numbers  只給數字：計次類只顯示嘗試次數，不顯示有效／無效；計時類顯示時間並標「±1 秒，請拖曳起訖點確認」，不顯示分段與步行速度
//   hidden   不上線：不出現在測驗選單
// live：即時模式只有在離線分析完整上線的測驗才開放（規格 9.2）。
// window30：sts30 的「30 秒成績」要完整上線，合用影片至少 3 支要拍滿 30 秒；不然只上線計次，30 秒窗標「尚未用真實影片驗證」。
export const GATES = {
  // 公開影片沒有合用的：全部有旁人陪同或長裙蓋住髖部、或沒有拍滿 30 秒（報告「30 秒椅子坐站」一節）
  sts30: { level: 'hidden', window30: false, note: '' },
  // 唯一的公開影片有人陪走並擋住受測者（報告「起身行走」一節）
  tug: { level: 'hidden', note: '' },
  // 沒有合用的正面單腳站立影片（報告「單腳站立」一節）
  sls: { level: 'hidden', note: '' },
  // 嘗試次數：32 支合用影片 23 支完全相同、其餘差 1；有效性 56/58 一致，但合計只有 67 次嘗試（< 80）→ 只給數字
  pushup: { level: 'numbers', note: '目前只顯示「嘗試次數」：在公開影片上約四分之三的影片完全正確，其餘差 1 次（多在影片開頭或結尾）。請看回放確認每一下。' },
  // 嘗試次數：7 支有給數字的影片 5 支完全相同、其餘差 1；下巴過槓的判定在手持或背面拍的影片上不可靠 → 只給數字
  pullup: { level: 'numbers', note: '目前只顯示「嘗試次數」：在公開影片上約七成的影片完全正確，其餘差 1 次。下巴有沒有過槓還沒有通過真實影片的驗證，請看回放自己判斷。' },
};
export const liveAllowed = (test) => GATES[test]?.level === 'full' && test !== 'tug';
/** all＝true（網址 ?fitnessTests=all，只給開發與 e2e 用）時連「不上線」的測驗也列出，畫面上標「未驗證」。 */
export const visibleTests = (order, all = false) => order.filter(t => GATES[t] && (all || GATES[t].level !== 'hidden'));
