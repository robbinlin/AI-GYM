// 重量訓練（深蹲、臥推、硬舉、垂直跳…）。檔案沿用既有位置（js/core/*、js/app/lift-*.js），見 docs/lifts/SPEC.md。
export default {
  id: 'lift',
  name: '重量訓練',
  group: 'strength',
  order: 10,
  status: 'ready',
  home: {
    title: ['用手機拍一段深蹲，', { wbr: true }, '同時看', { em: '槓鈴速度' }, '和', { em: '身體姿勢' }],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: true, camera: true, history: true, share: false },
  css: 'css/lift.css',
  // 啟動時就建立（不等切換）：重量訓練的設定表單也是「姿勢模型」卡片讀模型選項的地方，而且是預設的運動。
  preload: true,
  load: () => import('../../app/lift-main.js'),
};
