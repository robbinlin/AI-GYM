// 體能檢測。規格：docs/fitness/SPEC.md；驗證與上線分級：docs/fitness/TEST_REPORT.md。只有資料，不 import 任何會碰 DOM 的模組。
// 首頁的選檔與示範按鈕由這個運動自己畫（home.file、home.demo 都關掉）：要依選的測驗換設定，沒有姿勢模型時不讓選檔（規格第 6 節）。
export default {
  id: 'fitness',
  name: '體能檢測',
  group: 'strength',
  order: 20,
  status: 'beta',   // 只有伏地挺身上線（只給嘗試次數）；其他四項隱藏（gates.js）
  home: {
    // 標題只寫已上線的測驗（gates.js）：現在只有伏地挺身、只給嘗試次數。改分級時一起改（tests/unit/fitness-records.test.mjs 會檢查）
    title: ['用手機拍一段', { em: '伏地挺身' }, '，數嘗試次數'],
    lead: '只給量到的數字與量法，不做醫療判讀。',
    file: null,
    demo: false,
    backLabel: '回到體能檢測',
  },
  uses: { pose: true, personDetector: false, points: true, audio: false, viewer3d: false, camera: true, history: true, share: false },
  css: 'css/fitness.css',
  load: () => import('../../app/fitness-main.js'),
};
