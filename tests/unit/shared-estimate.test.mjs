// js/sports/shared/estimate.js（docs/SPORTS_SCIENCE_SPEC.md 0.3、D.0）：估計值、誤差傳遞、顯示格式、閘門表。
// 檢查寫在 shared-checks.mjs（同一組檢查也拿來抓故意改壞的版本，見 shared-mutation.test.mjs）。
import test from 'node:test';
import * as M from '../../js/sports/shared/estimate.js';
import { estimateChecks } from './shared-checks.mjs';

for (const [name, fn] of estimateChecks) test(`estimate：${name}`, () => fn(M));
