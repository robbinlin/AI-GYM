// 棒壘球（規劃中）。規格：docs/swing-sports/SPEC.md。平台登記表的樁檔，之後歸這個運動的工程師（docs/PLATFORM.md 第 4 節）。
// 三個揮擊運動（棒壘球、籃球投籃、高爾夫）共用 js/sports/swing/、js/app/swing-*.js、css/swing.css。
// 上線前把 status 改成 'beta'，並補上 home 的文字。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'baseball',
  name: '棒壘球',
  group: 'team',
  order: 30,
  status: 'planned',
  home: {
    title: ['棒壘球（開發中）'],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/baseball.css',
  load: () => import('../../app/baseball-main.js'),
};
