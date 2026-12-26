// js/sports/shared/external-load.js（docs/SPORTS_SCIENCE_SPEC.md B.4、B.5、B.6、C.2；D.0）：移動距離、速度區間、高速移動、加減速、
// 回合的工作與休息、搭檔間距、涵蓋面積。真值是合成軌跡的解析解或 400 Hz 數值積分；雜訊 σ 與容許值照規格 B.4。
import test from 'node:test';
import * as M from '../../js/sports/shared/external-load.js';
import { loadChecks } from './shared-checks.mjs';

for (const [name, fn] of loadChecks) test(`external-load：${name}`, () => fn(M));
