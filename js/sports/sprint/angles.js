// 【樁檔】短跑 v2：著地、觸地中點、離地三個時刻的 2D 角度。歸屬：P1（docs/sprint/SPEC_V2.md 6.3）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變；session-v2.js 已經接好（每次觸地呼叫三次），等級與 8° 上限也由它遮蔽。
//   anglesAt(frames, tracks, t, o) → { trunk, thigh, shank, knee, hip }，每個都是 est()，單位是度。
//     frames：正規化後的影格；tracks：v1 trackFeet 的兩條腳軌跡（tracks[track].src[i]＝第 i 格這隻腳是模型標的左 0／右 1）；t：秒，可以落在兩格之間。
//     o：{ calib, sigmaKpPx（可以是 null）, width, track（0｜1；手動加的觸地是 null → 只有 trunk 算得出來）, dirSign, fps, point（'td'|'mid'|'to'） }
import { hiddenEst } from './gates.js';

export const ANGLE_KEYS = ['trunk', 'thigh', 'shank', 'knee', 'hip'];
export function anglesAt(frames, tracks, t, { calib, sigmaKpPx, width, track, dirSign, fps, point } = {}) { return Object.fromEntries(ANGLE_KEYS.map(k => [k, hiddenEst()])); }
