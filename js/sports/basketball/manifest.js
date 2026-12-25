// 籃球投籃。規格：docs/swing-sports/SPEC.md 9.4；測試報告：docs/swing-sports/TEST_REPORT.md。
// 程式完成，但還沒有照建議拍法的實拍影片可以驗證找投籃與出手時刻（出貨門檻 G2），維持 planned、選單裡看不到。
// 三個揮擊運動（棒壘球、籃球投籃、高爾夫）共用 js/sports/swing/、js/app/swing-*.js、css/swing.css。
// 只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'basketball',
  name: '籃球投籃',
  group: 'team',
  order: 40,
  status: 'planned',
  home: {
    title: ['用手機從側面拍一段投籃，看', { em: '出手時機' }, '和', { em: '每一球是不是一樣' }],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/basketball.css',
  load: () => import('../../app/basketball-main.js'),
};
