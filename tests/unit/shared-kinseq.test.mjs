// js/sports/shared/kinseq.js（docs/SPORTS_SCIENCE_SPEC.md B.3；D.0）：動力鏈順序、相鄰間隔、手速、各段峰值角速度。
// 真值：合成揮擊（shared-synth.mjs 的 synthSwing）給定各段峰值的時刻與大小。
import test from 'node:test';
import * as M from '../../js/sports/shared/kinseq.js';
import { kinseqChecks } from './shared-checks.mjs';

for (const [name, fn] of kinseqChecks) test(`kinseq：${name}`, () => fn(M));
