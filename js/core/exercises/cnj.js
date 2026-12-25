// 挺舉（kind: 'olympic'）：上膊（同抓舉的分期）＋上挺（預蹲、發力、接槓、站起）。共用的部分在 olympic.js。
// release：上線分級（docs/lifts/SPEC.md 9.3）。公開影片裡找不到合用（正側面、槓片全程入鏡）的試舉 → 不上線，選單不出現（docs/lifts/TEST_REPORT.md）。
import { makeOlympicExercise } from './olympic.js';
import { cnjDemoRaw } from './synth.js';

export default makeOlympicExercise('cnj', { release: 'off', demo: () => cnjDemoRaw() });
