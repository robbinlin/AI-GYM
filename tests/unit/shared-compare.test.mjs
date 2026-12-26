// js/sports/shared/compare.js（docs/SPORTS_SCIENCE_SPEC.md D.0）：結論、拍攝位置、算法版本、同步、動作片段。
// 參數化的複本以網球的參數呼叫時，和網球的 js/sports/tennis/compare.js 逐項相同（網球的檔案不改）。
import test from 'node:test';
import * as M from '../../js/sports/shared/compare.js';
import { compareChecks } from './shared-checks.mjs';
import { tennisRef } from './shared-tennis-ref.mjs';

for (const [name, fn] of compareChecks(tennisRef)) test(`compare：${name}`, () => fn(M));
