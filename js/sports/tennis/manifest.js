// 網球（揮拍分析、我的進度、前後對照）。介面在 js/app/tennis-*.js；tennis-sport.js 把 createTennis 接成平台的介面。
export default {
  id: 'tennis',
  name: '網球',
  group: 'racket',
  order: 10,
  status: 'ready',
  home: {
    title: ['用手機拍一段網球，', { wbr: true }, '看', { em: '自己的動作' }, '和', { em: '矯正版' }, '疊在一起'],
    lead: '進度紀錄也只存在這台裝置上。',
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: true, camera: false, history: true, share: false },
  css: null,
  load: () => import('../../app/tennis-sport.js'),
};
