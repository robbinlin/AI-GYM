// 畫面差分（固定機位）。平台共用的純計算模組：實作在排球的 ballcand.js，這裡只重新匯出。
//   greyFromRGBA、shrinkGrey：灰階與縮小
//   createBallCandidateExtractor(W, H, opts)：三格差分＋背景模型＋區塊篩選（目標大小用 rMin／rMax 調）
//   createStaticCameraMeter：鏡頭是不是固定；STATIC_THRESHOLD
//   createCutDetector：鏡頭切換
//   isDuplicate：重複的格
export {
  greyFromRGBA, shrinkGrey, createBallCandidateExtractor, BALL_DEFAULTS, createStaticCameraMeter, STATIC_THRESHOLD,
  createCutDetector, isDuplicate, radiusRangeFrom, defaultRadiusRange,
} from '../volleyball/ballcand.js';
