// 匹克球。規格：docs/racket-variants/SPEC.md（和軟式網球合寫）；測試報告與備註在 docs/pickleball/。
// 已做好、但依規格的上線門檻先隱藏（status: 'planned'）：等使用者確認規則預設、並用有記分板的比賽影片核對過才改成 'beta'（docs/pickleball/TEST_REPORT.md）。
// 內容：比賽標記；單人揮拍分析等平台的共用網球核心（docs/pickleball/PLATFORM_REQUESTS.md）。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'pickleball',
  name: '匹克球',
  group: 'racket',
  order: 50,
  status: 'planned',
  home: {
    title: ['邊看影片邊記', { em: '每一分' }, '，程式推出', { em: '報分與發球順序' }],
    lead: '匹克球的比賽標記：報分、第幾發球員、發球區與接發者由規則自動推出。',
    file: { label: '標記比賽（選影片）' },
    demo: true,
    backLabel: '回首頁',
  },
  uses: { pose: false, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/pickleball.css',
  load: () => import('../../app/pickleball-main.js'),
};
