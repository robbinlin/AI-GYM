// 桌球（規劃中）。規格：docs/table-tennis/SPEC.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 上線前把 status 改成 'beta'，並補上 home 的文字。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'table-tennis',
  name: '桌球',
  group: 'racket',
  order: 30,
  status: 'planned',
  home: {
    title: ['桌球（開發中）'],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: true, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/table-tennis.css',
  load: () => import('../../app/table-tennis-main.js'),
};
