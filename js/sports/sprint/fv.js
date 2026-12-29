// 【樁檔】短跑 v2：力—速度曲線。歸屬：P3（docs/sprint/SPEC_V2.md 第 7 節）。
// 怎麼接：把函式換成真的，簽名與回傳的形狀不變。analyzeSprintV2 不呼叫這個檔：由影片推的 fvVideo 一律隱藏；
// 介面（P4 的 sprint-fv-ui.js）只呼叫 fvFromSplits，等級用 gates 的 fvSplits（由 fvFromSplits 的呼叫端套 gateEst）。
//   fitMonoExp(ts, xs, { delay: true | false }) → { vmax, tau, d, rms } | null
//   fvProfile(fit, { massKg, heightM, tempC = 20, pressTorr = 760 }) → { F0（N）, V0（m/s）, Pmax（W）, Sfv（N·s/m）, RFmax, DRF } | null：沒有遮蔽的計算值，不可以直接給介面
//   fvFromSplits(splits, anthro) → { ok, reason, F0, V0, Pmax, Sfv, RFmax, DRF }，六項都是 est()，F0、Pmax、Sfv 除以體重（N/kg、W/kg、N·s/m/kg）
//     splits：[{ m, t, sd（預設 0.01 秒） }]；anthro：{ massKg, heightM, tempC, pressTorr, startSd（預設 0.02 秒） }；沒填體重、身高 → est 的 missing 是「體重」「身高」
import { hiddenEst } from './gates.js';

export const FV_KEYS = ['F0', 'V0', 'Pmax', 'Sfv', 'RFmax', 'DRF'];
export function fitMonoExp(ts, xs, { delay } = {}) { return null; }
export function fvProfile(fit, { massKg, heightM, tempC, pressTorr } = {}) { return null; }
export function fvFromSplits(splits, { massKg, heightM, tempC, pressTorr, startSd } = {}) { return { ok: false, reason: '這一項還沒有實作', ...Object.fromEntries(FV_KEYS.map(k => [k, hiddenEst()])) }; }
