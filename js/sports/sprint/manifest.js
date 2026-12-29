// 短跑（起跑與加速、飛行區計時、途中跑；暫不開放：沒有合用的真實影片，照規格 11.5 維持 planned；e2e 會在測試時把它改成 beta）。規格：docs/sprint/SPEC_V2.md、SPEC.md；驗證結果：docs/sprint/TEST_REPORT.md。
// 只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'sprint',
  name: '短跑',
  group: 'track',
  order: 10,
  status: 'planned',
  home: {
    // 只寫現在真的給的東西；步頻、步長等 gates.js 的 GATES 打開之後再寫回來
    title: ['固定鏡頭從側面拍一段短跑，', { em: '逐格' }, '看每一次', { em: '著地' }],
    lead: '短跑：放慢、逐格看畫面裡的幾步，直接跳到每一次著地；不是電子計時。',
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: true, audio: false, viewer3d: true, camera: false, history: true, share: true },
  css: 'css/sprint.css',
  load: () => import('../../app/sprint-main.js'),
};
