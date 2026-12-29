// 短跑（起跑與加速、飛行區計時、途中跑；暫不開放：沒有合用的真實影片，照規格 11.5 維持 planned；e2e 會在測試時把它改成 beta）。規格：docs/sprint/SPEC_V2.md、SPEC.md；驗證結果：docs/sprint/TEST_REPORT.md。
// 只有資料，不 import 任何會碰 DOM 的模組。
export default {
  id: 'sprint',
  name: '短跑',
  group: 'track',
  order: 10,
  status: 'planned',
  home: {
    title: ['固定鏡頭從側面拍一段短跑，看每一步的', { em: '步頻' }, '和', { em: '步長' }],
    lead: '短跑：地上放兩個以上量過距離的標記，分析畫面裡的幾步，每個數字都附誤差；不是電子計時。',
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: true, audio: false, viewer3d: true, camera: false, history: true, share: true },
  css: 'css/sprint.css',
  load: () => import('../../app/sprint-main.js'),
};
