// 短跑的自動定格（docs/sprint/SPEC_V2.md 9.1 第 4 項）：每一步的著地與離地各停一次，標軀幹前傾、小腿角（沒有就大腿角）、著地距離。
// 隱藏的項目不標；沒有數字的標原因（估不準、看不清楚、量不到），不標數字。一個停格沒有任何可標的就不停。離地時刻不給的時候（tOff 是 null）沒有離地的停格。
import { createFreeze } from './shared/freeze.js';
import { ANGLES, METRICS, estText } from '../sports/sprint/export.js';

const mid = (lm, a, b) => [(lm[a][0] + lm[b][0]) / 2, (lm[a][1] + lm[b][1]) / 2];
const nearest = (frames, t) => { let k = -1; for (let i = 0; i < frames.length; i++) if (frames[i].lm && (k < 0 || Math.abs(frames[i].t - t) < Math.abs(frames[k].t - t))) k = i; return k; };

/** 停格清單（純函式）：[{ t, name, step, point, labels }]。 */
export function freezeStops(r, frames) {
  if (!r?.ok) return [];
  const out = [];
  // 「估計」寫在標題，數字才不會在手機上斷成兩行
  const label = (title, e, m, anchor) => (e?.show ? { title: `${title}${e.level === 'estimate' ? '（估計）' : ''}`, value: estText({ ...e, level: 'measure' }, m).replace(/ /g, '\u00a0'), anchor } : e?.level === 'estimate' ? { title, value: /估不準/.test(e.reason) ? '估不準' : /看不清楚/.test(e.reason) ? '看不清楚' : '量不到', anchor } : null);
  r.steps.forEach((s, i) => {
    for (const [point, t, pn] of [['td', s.tTouch, '著地'], ['to', s.tOff, '離地']]) {
      if (t == null) continue;
      const f = frames[nearest(frames, t)]; if (!f) continue;
      const lm = f.lm, x = r.base?.contacts?.[i]?.xPx, side = x != null && Math.abs(lm[32][0] - x) < Math.abs(lm[31][0] - x) ? 1 : 0;
      const A = s.angles[point], deg = { unit: '°', digits: 0 };
      const leg = label(ANGLES.shank, A.shank, deg, lm[27 + side].slice(0, 2)) || label(ANGLES.thigh, A.thigh, deg, lm[25 + side].slice(0, 2));
      const labels = [label(ANGLES.trunk, A.trunk, deg, mid(lm, 11, 12)), leg, point === 'td' ? label(METRICS.tdDist.name, s.m.tdDist, METRICS.tdDist, lm[31 + side].slice(0, 2)) : null].filter(Boolean);
      if (labels.length) out.push({ t, name: `第 ${s.index} 次${pn}`, step: s.index, point, labels });
    }
  });
  return out.sort((a, b) => a.t - b.t);
}
export const attachFreeze = (player, stops, o) => (stops.length ? createFreeze({ player, stops, holdSec: 2.5, ...o }) : null);
