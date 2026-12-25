// 抓舉（kind: 'olympic'）：分期、槓鈴路徑、各期速度、接槓深度。共用的部分在 olympic.js。
// release：上線分級（docs/lifts/SPEC.md 9.3）。公開影片裡找不到合用（正側面、槓片全程入鏡）的試舉 → 不上線，選單不出現（docs/lifts/TEST_REPORT.md）。
import { makeOlympicExercise } from './olympic.js';
import { snatchDemoRaw } from './synth.js';

export default makeOlympicExercise('snatch', { release: 'off', demo: () => snatchDemoRaw() });
