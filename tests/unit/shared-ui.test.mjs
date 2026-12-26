// 共用介面模組裡不碰 DOM 的部分（docs/SPORTS_SCIENCE_SPEC.md D.0）：播放標註「某一刻要顯示什麼」（overlay-state）、定格標註框的排版、
// 計數環的比例、兩次對照的同步、總結卡的版面、3D 人形的地面線。畫面本身在 tools/e2e_shared_ui.cjs 用瀏覽器檢查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayState, tally, rallySpan } from '../../js/sports/shared/overlay-state.js';
import { layoutCallouts } from '../../js/app/shared/freeze.js';
import { ringFraction } from '../../js/app/shared/ring.js';
import { framesAt } from '../../js/app/shared/compare-view.js';
import { cardLayout, CARD_H } from '../../js/app/shared/summary-card.js';
import { groundLine, poseOf } from '../../js/app/shared/figure3d.js';
import { rng } from './shared-synth.mjs';

const DATA = {
  teams: [{ id: 'A', name: '甲隊', color: '#EE6C4D' }, { id: 'B', name: '乙隊', color: '#2FAFC0' }],
  players: [{ code: 'A1', team: 'A', name: '一號' }, { code: 'B1', team: 'B', name: '二號' }],
  groups: [{ id: 'att', name: '攻擊' }, { id: 'def', name: '防守' }],
  rallies: [{ id: 'R1', tStart: 1, tEnd: 5, winner: 'A' }, { id: 'R2', tStart: 8, tEnd: 12, winner: null }, { id: 'R3', tStart: null, tEnd: null, winner: 'B' }],
  shots: [
    { t: 1.2, team: 'A', player: 'A1', text: '發球', group: 'att', rally: 0 },
    { t: 2.0, team: 'B', player: 'B1', text: '接發', group: 'def', rally: 0, suggested: true },
    { t: 3.1, team: 'A', player: 'A1', text: '攻擊', group: 'att', rally: 0 },
    { t: 8.5, team: 'B', player: 'B1', text: '發球', rally: 1 },
    { t: null, team: 'A', player: 'A1', text: '攻擊', group: 'att', rally: 2 },
  ],
  score: (t) => ({ game: 1, values: [t >= 5 ? 1 : 0, 0], known: true }),
};

test('overlay-state：回合、拍數、回合時間、最近一拍的標籤（淡出）、得分橫幅、累計只算到目前為止的拍', () => {
  let s = overlayState(DATA, 0.5);
  assert.equal(s.rally, null); assert.equal(s.label, null); assert.equal(s.players.A1.shots, 0);
  s = overlayState(DATA, 2.3);
  assert.equal(s.rally.no, 1); assert.equal(s.rally.shots, 2); assert.ok(Math.abs(s.rally.elapsed - 1.1) < 1e-9); assert.equal(s.rally.ended, false);
  assert.equal(s.label.text, '接發'); assert.equal(s.label.suggested, true); assert.equal(s.hitter, 'B1');
  assert.ok(Math.abs(s.label.alpha - 1) < 1e-9);
  assert.equal(s.players.B1.last, '接發'); assert.equal(s.players.B1.lastSuggested, true);
  assert.equal(s.teams.A.groups.att, 1); assert.equal(s.teams.B.groups.def, 1);
  s = overlayState(DATA, 2.75);   // 標籤 0.8 秒的最後 0.2 秒淡出
  assert.ok(s.label.alpha > 0 && s.label.alpha < 1);
  assert.equal(overlayState(DATA, 2.81).label, null);
  s = overlayState(DATA, 5.5);
  assert.equal(s.rally.ended, true); assert.equal(s.rally.winner, 'A'); assert.ok(Math.abs(s.rally.elapsed - 3.8) < 1e-9);
  assert.equal(s.banner.winner, 'A'); assert.deepEqual(s.score.values, [1, 0]);
  assert.equal(overlayState(DATA, 6.3).banner, null, '橫幅 1.2 秒後消失');
  s = overlayState(DATA, 9);
  assert.equal(s.rally.no, 2); assert.equal(s.banner, null, '得分方未知不畫橫幅');
  assert.equal(s.teams.B.untyped, 1, '沒有群組的拍算在未分類');
  assert.equal(tally(DATA).players.A1.shots, 3, '整場累計含沒有時刻的拍');
  assert.equal(overlayState(DATA, 100).players.A1.shots, 2, '沒有時刻的拍不出現在播放的累計');
  assert.deepEqual(rallySpan(DATA, 2), { t0: null, t1: null });
});

test('定格標註框：不重疊、不超出畫面（隨機 500 組，含沒有錨點的框、窄畫面）；框在錨點的同一側', () => {
  const R = rng(13);
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (let k = 0; k < 500; k++) {
    const W = R.u() < 0.3 ? 360 : 400 + R.u() * 900, H = 220 + R.u() * 500;
    const n = 1 + Math.floor(R.u() * 5);
    const items = Array.from({ length: n }, () => ({ ax: R.u() < 0.15 ? null : R.u() * W, ay: R.u() * H, w: 90 + R.u() * 70, h: 34 + R.u() * 20 }));
    const fits = items.reduce((s, it) => s + it.h + 6, 0) <= H - 12;
    const pos = layoutCallouts(items, { width: W, height: H });
    assert.equal(pos.length, n);
    if (!fits) continue;
    for (let a = 0; a < n; a++) {
      const p = pos[a];
      assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= W + 1e-9 && p.y + p.h <= H + 1e-9, `#${k} 超出畫面 ${JSON.stringify(p)}`);
      for (let b = a + 1; b < n; b++) assert.ok(!overlap(p, pos[b]), `#${k} 重疊 ${JSON.stringify([p, pos[b]])}`);
    }
  }
  const two = layoutCallouts([{ ax: 100, ay: 100, w: 80, h: 30 }, { ax: 700, ay: 100, w: 80, h: 30 }], { width: 800, height: 400 });
  assert.equal(two[0].side, 'L'); assert.ok(two[0].x + two[0].w <= 100);
  assert.equal(two[1].side, 'R'); assert.ok(two[1].x >= 700);
});

test('計數環：有目標時填滿 count／target（最多 1）；沒有目標時不填；負數與非數字當 0', () => {
  assert.equal(ringFraction(3, 10), 0.3); assert.equal(ringFraction(12, 10), 1); assert.equal(ringFraction(5, null), 0);
  assert.equal(ringFraction(-2, 10), 0); assert.equal(ringFraction(NaN, 10), 0);
});

test('兩次對照的同步：k 截在兩邊共同的範圍；兩邊的影格索引＝各自的錨點 + k', () => {
  const panes = [{ frames: new Array(40), anchors: { low: 10, lock: 30 } }, { frames: new Array(25), anchors: { low: 20, lock: 22 } }];
  let r = framesAt(panes, 'low', 0);
  assert.deepEqual(r.idx, [10, 20]); assert.equal(r.lo, -10); assert.equal(r.hi, 4);
  r = framesAt(panes, 'low', 9); assert.equal(r.k, 4); assert.deepEqual(r.idx, [14, 24]);
  r = framesAt(panes, 'low', -50); assert.equal(r.k, -10); assert.deepEqual(r.idx, [0, 10]);
  r = framesAt(panes, 'lock', 0); assert.deepEqual(r.idx, [30, 22]); assert.equal(r.hi, 2);
  assert.deepEqual(framesAt(panes, 'nope', 0).idx, [0, 0], '沒有這個錨點：兩邊都從第一格');
});

test('總結卡的版面：數字格、表格、長條、說明都在 1350 px 以內；長條撐滿剩下的高度', () => {
  const spec = { title: 'x', tiles: [{ k: 'a', v: 1 }], sections: [{ kind: 'table', rows: new Array(4).fill({}) }, { kind: 'bars', rows: [] }, { kind: 'text', lines: ['a', 'b'] }], footer: [['a'], ['b'], ['c']] };
  const L = cardLayout(spec);
  assert.equal(L.overflow, false);
  const last = L.blocks.at(-1);
  assert.ok(last.y + last.h <= L.footY, JSON.stringify(L));
  assert.ok(L.blocks.find(b => b.kind === 'bars').h >= 120);
  assert.ok(L.footY < CARD_H);
});

test('3D 人形：y 朝下的原始座標會翻過來；地面線是腳的最低點（9 格平滑）', () => {
  const pose = Array.from({ length: 33 }, (_, j) => [0, j >= 27 ? 0.05 : 1, 0]);
  assert.equal(poseOf(pose, true)[0][1], -1);
  assert.equal(poseOf({ world: pose })[27][1], 0.05);
  assert.equal(poseOf(null), null);
  const g = groundLine([pose, pose, pose]);
  assert.ok(g.every(v => Math.abs(v - 0.05) < 1e-12));
});
