// 單打的自動分析參數與球種建議（docs/badminton/SCIENCE_SPEC.md A.4）。不改 rally.js、shots.js：參數由 analyzeObservations 的 params 傳入，
// 球種在核心建好紀錄之後，用同一組特徵（擊球高度、擊球者所在排、下一拍擊球者所在排、飛行時間）依單打的表重新建議。純函式。
//
//   SINGLES_PARAMS：{ rally: { … } }。和雙打不同的只有：
//     - partnerWeight 0：沒有搭檔（formationScore 的搭檔項本來就只在兩人時算，這裡明寫）；
//     - serveDepth、recvDepth 放寬到單打常見的站位（發球站得比雙打深）。
//     formationScore 的「比對方更靠網」「站在 T 點旁」兩項保留：規格原本寫「不算 formationScore」，但在模擬單打
//     （調參種子 101–120）把它整個關掉，得分方正確率由 93.3 % 掉到 90.0 %（只關靠網那一項）、在驗收種子由 90.6 % 掉到 85 %，
//     所以只拿掉搭檔項（規格 A.4 已依此修改並寫明原因）。
//   suggestSinglesType(f)：單打球種建議（A.4 的表，由上而下第一個符合的；門檻沿用、暫定），一律只是「建議」。
//   analyzeSingles(input, params) → analyzeObservations 的結果，球種換成單打的建議（只換 auto.fields 含 'type' 或原本沒有球種的拍）。
import { analyzeObservations } from './index.js';
import { toMatchFrame, zoneAt } from './court.js';
import { validateMatch } from '../model.js';
import { isDoubles } from '../vocab.js';

export const SINGLES_PARAMS = {
  rally: { partnerWeight: 0, serveDepth: [0.2, 5.2], recvDepth: [1.5, 5.6] },
};
const SMASHY = ['重殺', '點殺', '撲球', '接發殺'];

/** f：{ no, overhead, low, row（0 前、1 中、2 後）, nextRow, flight（到下一拍的秒數）, prevType }。回傳球種或 null。 */
export function suggestSinglesType(f) {
  const { no, overhead, low, row, nextRow, flight, prevType } = f;
  const chest = !overhead && !low;
  const hasF = Number.isFinite(flight);
  if (no === 1) return nextRow === 2 ? '發高遠' : '發短';
  if (overhead && (row === 1 || row === 2) && hasF && flight < 0.55) return '重殺';
  if (overhead && nextRow === 0 && hasF && flight >= 0.7) return '吊球';
  if (overhead && nextRow === 2 && hasF && flight >= 1.0) return '高遠球';
  if (low && row === 0 && nextRow === 0) return '放網';
  if (low && row === 0 && nextRow === 2) return '挑球';
  if (low && (row === 1 || row === 2) && SMASHY.includes(prevType)) return nextRow === 0 ? '接殺擋網' : '接殺挑';
  if (chest && hasF && flight < 0.6) return '平抽';
  return null;
}

/** 單打的自動分析：單打參數＋單打球種表。雙打照原樣呼叫 analyzeObservations。 */
export function analyzeSingles(input, params = {}) {
  const disc = input.meta?.discipline || 'MS';
  if (isDoubles(disc)) return analyzeObservations(input, params);
  const P = { ...params, rally: { ...SINGLES_PARAMS.rally, ...(params.rally || {}) } };
  const out = analyzeObservations(input, P);
  const rs = out.analysis.rallies.filter(r => r.hits.length);
  const m = JSON.parse(JSON.stringify(out.match));
  m.rallies.forEach((r, i) => {
    const a = rs[i];
    if (!a || a.unreliable || a.hits.length !== r.shots.length) return;
    const feats = a.hits.map(h => {
      const p = h.pos ? toMatchFrame(h.pos, a.seg.nearTeam || input.meta?.nearTeam || 'Us') : null;
      const zone = p ? zoneAt(h.team, p.x, p.y, true) : null;
      return { h, row: zone ? Math.floor((zone - 1) / 3) : null };
    });
    let prev = null;
    r.shots.forEach((s, k) => {
      const f = feats[k], n = feats[k + 1];
      const type = suggestSinglesType({ no: a.served ? k + 1 : k + 3, overhead: !!f.h.pose?.overhead, low: !!f.h.pose?.low, row: f.row, nextRow: n ? n.row : null, flight: n ? n.h.t - f.h.t : null, prevType: prev });
      prev = type;
      const fields = s.auto?.fields || [];
      if (s.type && !fields.includes('type')) return;   // 人改過的不動
      s.type = type;
      if (s.auto) { s.auto.fields = fields.filter(x => x !== 'type'); if (type) s.auto.fields.push('type'); s.auto.typeSuggested = true; }
    });
  });
  const v = validateMatch(m);
  return { ...out, match: v.ok ? v.match : out.match, singles: true };
}
