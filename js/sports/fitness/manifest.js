// 體能檢測。規格：docs/fitness/SPEC.md；驗證與上線分級：docs/fitness/TEST_REPORT.md。只有資料，不 import 任何會碰 DOM 的模組。
// 首頁的選檔與示範按鈕由這個運動自己畫（home.file、home.demo 都關掉）：要依選的測驗換設定，沒有姿勢模型時不讓選檔（規格第 6 節）。
export default {
  id: 'fitness',
  name: '體能檢測',
  group: 'strength',
  order: 20,
  status: 'planned',   // 可以端到端使用；改成 'beta' 之前要先套用 docs/fitness/PLATFORM_REQUESTS.md 第 1 項（共用測試寫死了規劃中的清單）
  home: {
    title: ['用手機拍一段', { em: '坐站、起身行走、單腳站立' }, '或', { em: '伏地挺身、引體向上' }, '，數次數、量秒數'],
    lead: '只給量到的數字與量法，不做醫療判讀。',
    file: null,
    demo: false,
    backLabel: '回到體能檢測',
  },
  uses: { pose: true, personDetector: false, points: true, audio: false, viewer3d: false, camera: true, history: true, share: false },
  css: 'css/fitness.css',
  load: () => import('../../app/fitness-main.js'),
};
