// 【樁檔】短跑 v2：兩腳差。歸屬：P1（docs/sprint/SPEC_V2.md 6.1 的 asym）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好，等級與 5 個百分點的上限也由它遮蔽。
//   asymmetry(steps, o) → null（start 模式）或 { contact, flight, stepTime, length }，每項 { est（百分比，A 比 B 大為正）, verdict }
//     verdict：'A'｜'B'（哪一隻腳的數字比較大）｜'none'（分不出差異）｜'few'（每隻腳不到 minPerFoot 次）；沒有結論 → null
//     steps：[{ foot: 'A'（奇數步的腳）| 'B', m }]，m 是 strideMetrics 還沒有遮蔽的 est
//     o：{ mode, minPerFoot, D（{ value, sd } 公尺 | null，步長的深度差那一項要用） }
import { hiddenEst } from './gates.js';

export const ASYM_KEYS = ['contact', 'flight', 'stepTime', 'length'];
export function asymmetry(steps, { mode, minPerFoot, D } = {}) {
  if (mode === 'start') return null;
  return Object.fromEntries(ASYM_KEYS.map(k => [k, { est: hiddenEst(), verdict: null }]));
}
