// 射箭射擊（規劃中）。規格：docs/feasibility/PLAN.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 可行性研究（F1）通過才另寫 docs/archery/SPEC.md；射擊只在研究對射擊片段也成立時才包含。
// 上線前把 status 改成 'beta'，並補上 home 的文字。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'archery',
  name: '射箭射擊',
  group: 'other',
  order: 30,
  status: 'planned',
  home: {
    title: ['射箭射擊（開發中）'],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: false, personDetector: false, points: true, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/archery.css',
  load: () => import('../../app/archery-main.js'),
};
