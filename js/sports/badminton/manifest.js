// 羽球（比賽標記、自動分析、分享）。介面在 js/app/badminton-*.js；badminton-sport.js 把 createBadminton 接成平台的介面。
export default {
  id: 'badminton',
  name: '羽球',
  group: 'racket',
  order: 20,
  status: 'ready',
  home: {
    title: ['邊看比賽邊標記，', { wbr: true }, '每一拍點三下，自動算出', { em: '戰術統計' }, '和', { em: '3D 重播' }],
    lead: null,
    file: null,            // 羽球有自己的選影片按鈕（index.html 的 sport:badminton 區塊）
    demo: true,
    backLabel: '回首頁',   // 羽球不是「分析影片」
    modelBox: false,       // 既有行為：羽球首頁不顯示「姿勢模型」卡片（自動分析用內建模型，沒有時另外說明）
  },
  uses: { pose: true, personDetector: true, points: true, audio: true, viewer3d: true, camera: false, history: true, share: true },
  css: null,
  load: () => import('../../app/badminton-sport.js'),
};
