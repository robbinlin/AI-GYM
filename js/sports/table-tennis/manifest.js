// 桌球。規格：docs/table-tennis/SPEC.md。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'table-tennis',
  name: '桌球',
  group: 'racket',
  order: 30,
  status: 'beta',
  home: {
    title: ['桌球', { em: '比賽標記' }, '：比分、發球輪轉、雙打擊球順序自動推導'],
    lead: '旋轉、落點與技術是標記者的判讀，不是自動判定。',
    file: null,
    demo: true,
    backLabel: '回桌球首頁',
  },
  // 揮拍分析（姿勢）與自動找回合（聲音）沒有通過上線門檻，首頁不出現（見 docs/table-tennis/TEST_REPORT.md），所以 pose、audio 是 false
  uses: { pose: false, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/table-tennis.css',
  load: () => import('../../app/table-tennis-main.js'),
};
