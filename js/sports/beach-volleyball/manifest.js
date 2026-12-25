// 沙灘排球（規劃中）。規格：docs/beach-volleyball/SPEC.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 狀態維持 planned：功能 A（記分表）只做了「不用影片，直接記錄」，對著影片標記還沒做；功能 B 沒過 M0（docs/beach-volleyball/TEST_REPORT.md）。
// home 的文字已經寫好（e2e 會用 page.route 暫時改成 beta 來測真正的介面）。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'beach-volleyball',
  name: '沙灘排球',
  group: 'team',
  order: 20,
  status: 'planned',
  home: {
    title: ['記下每一分，自動算出', { em: '比分與發球順序' }, '和', { em: '接發球輪得分率' }],
    lead: '只需要點按，不分析影片。',
    file: null,            // 這一版沒有對著影片標記；首頁的按鈕由 renderHome 自己畫
    demo: true,
    backLabel: '回首頁',
  },
  uses: { pose: false, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/beach-volleyball.css',
  load: () => import('../../app/beach-volleyball-main.js'),
};
