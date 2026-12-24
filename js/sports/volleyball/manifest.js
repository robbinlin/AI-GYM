// 排球（固定機位、整個回合的 3D 重播與數據）。介面在 js/app/volleyball-*.js；volleyball-sport.js 把 createVolleyball 接成平台的介面。
export default {
  id: 'volleyball',
  name: '排球',
  group: 'team',
  order: 10,
  status: 'ready',
  home: {
    title: ['用固定機位拍一段排球，', { wbr: true }, '看整個回合的', { em: '3D 重播' }, '和', { em: '數據' }],
    lead: null,
    file: { label: '選擇或拍攝影片' },
    demo: true,
    backLabel: '分析另一支影片',
  },
  uses: { pose: false, personDetector: true, points: true, audio: false, viewer3d: true, camera: false, history: false, share: false },
  css: null,
  load: () => import('../../app/volleyball-sport.js'),
};
