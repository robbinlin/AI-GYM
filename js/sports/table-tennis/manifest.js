// 桌球。規格：docs/table-tennis/SPEC.md。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'table-tennis',
  name: '桌球',
  group: 'racket',
  order: 30,
  status: 'beta',
  home: {
    title: ['桌球：', { em: '比賽標記' }, '自動推比分與發球輪轉，', { em: '揮拍分析' }, '看手腕速度與穩定度'],
    lead: '旋轉、落點與技術是標記者的判讀，不是自動判定。',
    file: null,
    demo: true,
    backLabel: '回桌球首頁',
  },
  uses: { pose: true, personDetector: false, points: true, audio: true, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/table-tennis.css',
  load: () => import('../../app/table-tennis-main.js'),
};
