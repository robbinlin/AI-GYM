// 跆拳道（對打）。規格：docs/taekwondo/SPEC.md；測試報告在 docs/taekwondo/。
// 已做好、但依規格的上線門檻先隱藏（status: 'planned'）：等使用者確認規則預設、並用有記分板的比賽影片核對過才改成 'beta'（docs/taekwondo/TEST_REPORT.md）。
// 內容：比賽標記（功能 A）；踢擊速度（功能 B）沒有過上線門檻，不出現。只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'taekwondo',
  name: '跆拳道',
  group: 'other',
  order: 10,
  status: 'planned',
  home: {
    title: ['照著記分板記', { em: '每一次得分與減分' }, '，程式算', { em: '回合與比賽勝負' }],
    lead: '跆拳道對打的比賽標記。本工具記錄的是你輸入的得分，不判定踢擊是否有效。',
    file: { label: '標記比賽（選影片）' },
    demo: true,
    backLabel: '回首頁',
  },
  uses: { pose: false, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: true, share: false },
  css: 'css/taekwondo.css',
  load: () => import('../../app/taekwondo-main.js'),
};
