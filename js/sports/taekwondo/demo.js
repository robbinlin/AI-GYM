// 跆拳道的示範比賽（固定亂數種子；畫面上標「模擬資料」）：bo3 三回合，每回合 8–20 筆事件，包含各種分值、減分、一次比分修正、有填細節。
// 產生器每加一筆就用規則引擎檢查，回合一結束就停，所以不會產生「回合結束後還計分」的事件。
import { rng } from '../shared/rng.js';
import { createMatch, addEvent, updateRound } from './model.js';
import { scoreTimeline } from './rules.js';
import { QUICK, GAMJEOM_REASONS, SITUATIONS, other } from './vocab.js';

export const DEMO_SEED = 20261227;
const NOW = '2026-12-27T08:00:00.000Z';

export function makeDemoMatch(seed = DEMO_SEED) {
  const R = rng(seed);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const base = createMatch({ title: '示範比賽（模擬資料）', date: '2026-12-27', event: '區域錦標賽', division: '男子 -68 kg', chung: { name: '青選手', team: '甲道館' }, hong: { name: '紅選手', team: '乙道館' }, perspective: 'chung', id: 'tkd-demo-' + seed.toString(36), now: NOW, demo: true, trackAttempts: true });
  let m = base;
  const want = ['chung', 'hong', 'chung'];
  let t = 10;
  for (let no = 1; no <= 3; no++) {
    let best = null;
    for (let tries = 0; tries < 30 && !best; tries++) {
      let mm = updateRound(m, no, { tStart: Math.round(t * 10) / 10 }, { now: NOW });
      let tt = t;
      const n = 8 + Math.floor(R() * 13);
      let adjusted = no !== 2;
      for (let k = 0; k < n; k++) {
        tt += 3 + R() * 8;
        const side = R() < 0.58 ? want[no - 1] : other(want[no - 1]);
        const u = R();
        let ev;
        if (u < 0.12) ev = { kind: 'gamjeom', by: other(side), reason: pick(GAMJEOM_REASONS.slice(0, 6)) };
        else if (u < 0.22) ev = { kind: 'attempt', by: side, technique: pick(['旋踢', '後踢', '推踢']), target: 'trunk' };
        else if (!adjusted && u < 0.26) { ev = { kind: 'adjust', by: side, delta: 2, note: '影像重播後加分' }; adjusted = true; }
        else {
          const q = R() < 0.35 ? QUICK[1] : R() < 0.45 ? QUICK[0] : R() < 0.55 ? QUICK[3] : R() < 0.75 ? QUICK[2] : QUICK[4];
          ev = { kind: 'score', by: side, technique: q.technique, target: q.target, turning: q.turning, leg: R() < 0.7 ? pick(['L', 'R']) : null, stance: R() < 0.6 ? pick(['前腳', '後腳']) : null, situation: R() < 0.5 ? pick(SITUATIONS) : null };
        }
        const next = addEvent(mm, { ...ev, round: no, t: Math.round(tt * 10) / 10 }, { now: NOW });
        const tl = scoreTimeline(next);
        const x = tl.entries[next.events.length - 1];
        mm = next;
        if (x.roundOverAfter || x.matchOverAfter) break;
      }
      tt += 4;
      mm = updateRound(mm, no, { tEnd: Math.round(tt * 10) / 10, pauses: no === 1 ? [[Math.round((t + 20) * 10) / 10, Math.round((t + 35) * 10) / 10]] : [] }, { now: NOW });
      const r = scoreTimeline(mm).rounds.find(x => x.no === no);
      if (r.winner === want[no - 1] && !r.needsDecision) { best = mm; t = tt + 60; }
    }
    m = best || m;
  }
  return m;
}
