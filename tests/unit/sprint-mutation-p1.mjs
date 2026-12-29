// 短跑 v2 的「故意改壞」清單：P1（uncert.js、stride.js、angles.js、asym.js、sanity.js）。由 sprint-mutation.test.mjs 執行；P0 先放空清單。
//   MUTANTS：[{ file: 'xxx.js'（js/sports/sprint/ 底下）, name: '改壞了什麼', pairs: [[原來的字串, 改成], …] }]
//   CHECKS：[[名稱, async (copy) => { const M = await copy.load('xxx.js'); assert.…; }]]
//     一律用 copy.load 載入要檢查的模組（直接 import 會拿到沒有改壞的原檔）。沒有改壞時每一項都要通過；每一處改壞至少讓一項失敗。
export const MUTANTS = [];
export const CHECKS = [];
