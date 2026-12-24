// 跆拳道（規劃中）。規格：docs/taekwondo/SPEC.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 排序 10 和高爾夫相同；同排序時依 id 排（golf 在前）。
// 上線前把 status 改成 'beta'，並補上 home 的文字。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'taekwondo',
  name: '跆拳道',
  group: 'other',
  order: 10,
  status: 'planned',
  home: {
    title: ['跆拳道（開發中）'],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/taekwondo.css',
  load: () => import('../../app/taekwondo-main.js'),
};
