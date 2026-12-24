// 沙灘排球（規劃中）。規格：docs/beach-volleyball/SPEC.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 上線前把 status 改成 'beta'，並補上 home 的文字。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'beach-volleyball',
  name: '沙灘排球',
  group: 'team',
  order: 20,
  status: 'planned',
  home: {
    title: ['沙灘排球（開發中）'],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: true, points: false, audio: false, viewer3d: true, camera: false, history: true, share: false },
  css: 'css/beach-volleyball.css',
  load: () => import('../../app/beach-volleyball-main.js'),
};
