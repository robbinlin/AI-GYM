// 划船機（已完成、暫不開放：沒有合用的真實影片，照規格 9.3 維持 planned；e2e 會在測試時把它改成 beta）。規格：docs/rowing/SPEC.md；驗證結果：docs/rowing/TEST_REPORT.md（只給數字，順序與觀察不顯示）。
// 只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'rowing',
  name: '划船機',
  group: 'track',
  order: 20,
  status: 'planned',
  home: {
    title: ['用手機從側面拍一段划船機，看', { em: '槳頻' }, '、', { em: '拉回比' }, '和每一槳的變化'],
    lead: '划船機：量槳數、槳頻、拉槳與回槳的時間比和行程；功率與配速請看機器的螢幕。',
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/rowing.css',
  load: () => import('../../app/rowing-main.js'),
};
