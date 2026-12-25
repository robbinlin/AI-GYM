// 高爾夫揮桿。規格：docs/swing-sports/SPEC.md 9.7；測試報告：docs/swing-sports/TEST_REPORT.md。
// 已通過出貨門檻（只給數字），狀態為 beta
// 三個揮擊運動（棒壘球、籃球投籃、高爾夫）共用 js/sports/swing/、js/app/swing-*.js、css/swing.css。
// 只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'golf',
  name: '高爾夫',
  group: 'other',
  order: 10,
  status: 'beta',
  home: {
    title: ['用手機拍一段高爾夫揮桿，看', { em: '節奏' }, '和', { em: '身體的轉動與移動' }],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/golf.css',
  load: () => import('../../app/golf-main.js'),
};
