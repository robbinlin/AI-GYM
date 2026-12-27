// 每回合「本回合量到的」（docs/badminton/SCIENCE_SPEC.md A.5）：用語規則逐條檢查全部模板與 200 個模擬回合的輸出；選句的規則；同一份紀錄永遠同一句。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../../js/sports/badminton/sci-facts.js';
import { simulateObservations } from '../../js/sports/badminton/auto/sim.js';
import { analyzeObservations } from '../../js/sports/badminton/auto/index.js';
import { calibrateBadminton } from '../../js/sports/badminton/auto/court.js';
import { validateMatch } from '../../js/sports/badminton/model.js';
import { trackLoadInfo } from '../../js/sports/badminton/load.js';
import { makeDemoMatch } from '../../js/sports/badminton/demo.js';
import { simDetail } from '../../js/sports/badminton/auto/sim-pose.js';
import { buildSci, applySci, setEventOk } from '../../js/sports/badminton/sci-events.js';
import { autoTimeSources } from '../../js/sports/badminton/sci-trail.js';
import { runMutants } from './badminton-sci-helpers.mjs';

const HIDDEN = ['firstAccel', 'splitStep', 'handSpeed', 'kneeAngle', 'hsr', 'accel'];
/** 規則 2：不推論原因、不預測、不比較誰比較好。 */
const CAUSAL = ['因為', '所以', '導致', '造成', '可能會', '將會', '預計', '比較好', '更好', '更差', '勝過', '輸給', '應'];

function checkSentence(f, M) {
  assert.deepEqual(M.bannedIn(f.text), [], `規則 1：「${f.text}」含禁用語`);
  for (const w of CAUSAL) assert.ok(!f.text.includes(w), `規則 2：「${f.text}」含「${w}」`);
  if (f.id !== 'none') {
    assert.match(f.text, /\d/, `每句至少一個數字：「${f.text}」`);
    if (f.auto) assert.ok(f.text.endsWith(`${M.AUTO_SUFFIX}。`), `規則 3：自動未確認要加「（自動，未確認）」：「${f.text}」`);
    if (f.level === 'estimate' && f.id !== 'shots') assert.match(f.text, /±/, `規則 3：估計值要保留 ±：「${f.text}」`);
    for (const h of HIDDEN) assert.ok(!f.metrics.includes(h), `引用了隱藏指標 ${h}`);
  } else assert.equal(f.text, M.NO_FACTS);
}

const checkTemplates = (M) => {
  const v = { n: 17, sec: 16.1, most: true, med: '0.98 ', min: '0.56 ', k: 16, name: '近端球員', d: 19.6, e: 2.4, j: 2, f: 1 };
  for (const t of M.FACT_TEMPLATES) {
    const s = t.text(v);
    assert.deepEqual(M.bannedIn(s), [], `模板 ${t.id}：「${s}」`);
    assert.deepEqual(M.bannedIn(s + M.AUTO_SUFFIX), []);
    for (const h of HIDDEN) assert.ok(!t.metrics.includes(h));
  }
  assert.equal(M.FACTS_TITLE, '本回合量到的');
  assert.ok(!M.FACTS_TITLE.includes('觀察重點'));
  // 清單本身（測試讀同一份）：規格 A.5 規則 1 的每一個字詞都在
  for (const w of ['好', '差', '太', '不足', '應該', '要', '需', '建議你', '失誤原因', '問題', '優', '劣', '懶', '慢了', '快了']) assert.ok(M.FACT_BANNED.includes(w), `清單少了「${w}」`);
};
test('用語：每一個模板（含句尾）都沒有評價或指示用語；不引用隱藏指標；標題是「本回合量到的」', () => checkTemplates(F));

function autoMatches(n) {
  const out = [];
  for (let seed = 1; seed <= n; seed++) {
    const disc = seed % 2 ? 'MD' : 'MS';
    const sim = simulateObservations({ seed, rallies: 10, discipline: disc });
    const cam = calibrateBadminton(sim.calibPoints, { width: 1280, height: 720 });
    const r = analyzeObservations({ frames: sim.frames, cam, meta: { discipline: disc, nearTeam: sim.meta.nearTeam }, audio: seed % 3 ? sim.audio : null });
    const m = autoTimeSources({ ...r.match, track: { ...r.match.track, load: trackLoadInfo(cam, sim.meta.nearTeam) } }, r.analysis.rallies);
    out.push(validateMatch(m).match);
  }
  return out;
}
let AUTO = null;
const autoSet = () => (AUTO ||= autoMatches(20));
const check200 = (M) => {
  let n = 0;
  for (const m of autoSet()) for (const r of m.rallies) {
    const fs = M.rallyFacts(m, r.id);
    assert.ok(fs.length >= 1 && fs.length <= 2);
    for (const f of fs) checkSentence(f, M);
    n++;
  }
  assert.ok(n >= 190, `模擬回合 ${n} 個`);
};
test('用語：200 個模擬回合（自動分析，有聲音與靜音、單打與雙打）的輸出逐句檢查四條規則', () => check200(F));

const checkSelect = (M) => {
  // 同一份紀錄永遠同一句
  const m = autoSet()[0];
  for (const r of m.rallies) assert.deepEqual(M.rallyFacts(m, r.id), M.rallyFacts(JSON.parse(JSON.stringify(m)), r.id));
  // 人工標記的示範比賽：沒有位置 → 只有拍數與間隔類；不加「（自動，未確認）」
  const d = makeDemoMatch({ seed: 2 });
  const fs = d.rallies.map(r => M.rallyFacts(d, r.id));
  assert.ok(fs.flat().every(f => !f.auto && !f.text.includes(M.AUTO_SUFFIX)));
  assert.ok(fs.flat().every(f => ['shots', 'interval', 'none'].includes(f.id)));
  // 拍數最多的回合（唯一）有「是這一局拍數最多的回合」
  const g1 = d.rallies.filter(r => r.game === 1);
  const maxN = Math.max(...g1.map(r => r.shots.length));
  const top = g1.filter(r => r.shots.length === maxN);
  if (top.length === 1) {
    const all = M.rallyFacts(d, top[0].id, { max: 10 });
    assert.ok(all.some(f => f.id === 'shots' && f.text.includes('拍數最多')), '拍數最多的回合');
  }
  // 選句：依百分位離 50 的距離排序（最極端的在前）
  const all = M.rallyFacts(d, top[0].id, { max: 10 });
  assert.equal(all[0].id, 'shots', '拍數最多（百分位最極端）排第一');
  // 拍數都一樣（百分位 50）、擊球間隔最長的回合：間隔句排第一（固定順序裡它排第二）
  const base = makeDemoMatch({ seed: 2 });
  const mk = (gap, t0) => ({ tStart: t0, tEnd: t0 + 4 * gap + 1, shots: [0, 1, 2, 3].map(k => ({ t: +(t0 + 0.2 + k * gap).toFixed(2), tSrc: 'frame' })), winner: 'Us' });
  const hm = validateMatch({ ...base, rallies: [mk(0.6, 10), mk(0.7, 20), mk(0.8, 30), mk(0.9, 40), mk(2.0, 50)] }).match;
  assert.equal(M.rallyFacts(hm, hm.rallies[4].id)[0].id, 'interval', '最極端的指標排第一');
  // 沒有任何可陳述的
  const empty = validateMatch({ ...d, rallies: [{ tStart: null, tEnd: null, shots: [], winner: 'Us' }] }).match;
  assert.equal(M.rallyFacts(empty, empty.rallies[0].id)[0].text, M.NO_FACTS);
};
test('選句：同一份紀錄永遠同一句；人工紀錄不加自動字樣；最極端的排前面；沒有合格句子時寫「這一回合沒有可陳述的量測」', () => checkSelect(F));

const checkFiltered = (M) => {
  // 估不準（± > 30 %）或隱藏的指標不引用：短回合的距離估不準 → 不出現距離句
  for (const m of autoSet().slice(0, 6)) for (const r of m.rallies) {
    for (const f of M.rallyFacts(m, r.id, { max: 10 })) {
      if (f.id === 'dist') { const [, d, e] = f.text.match(/移動 ([\d.]+) ± ([\d.]+) m/); assert.ok((+e - 0.05) / (+d + 0.05) <= 0.3, `估不準的距離被引用：「${f.text}」`); }   // 一位小數的四捨五入
    }
  }
  // 細看的跳躍：未確認的單次起跳 ± 1 次 → 次數估不準，不說「起跳 1 次」
  const D = simDetail({ seed: 3, fps: 25, camHeight: 1.6, px: 2, duration: 4, jumps: [{ t: 1.5, h: 0.3 }] });
  const m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
  m.track = { hz: 25, players: { Us_A: m.track?.hi?.players?.Us_A?.map(q => [q[0], q[1], q[2]]) || [] }, load: { nearTeam: 'Us', sigmaK: { near: 0.02, far: 0.05 } }, hi: m.track?.hi };
  const v = validateMatch(m).match;
  for (const f of M.rallyFacts(v, v.rallies[0].id, { max: 10 })) assert.ok(!/起跳 1 次/.test(f.text), `估不準的次數被引用：「${f.text}」`);
};
test('不引用估不準或隱藏的指標：± 超過 30 % 的距離、只有一次未確認的起跳都不說', () => checkFiltered(F));

const checkMixed = (M) => {
  // 三跳（都是自己的殺球）＋三次跨步，各只確認一筆：句子裡的次數、「其中」與「前場」都只算確認過的，子集不會比總數多
  const D = simDetail({ seed: 5, fps: 25, camHeight: 1.6, px: 1, duration: 10, jumps: [{ t: 1.5, h: 0.32 }, { t: 4.0, h: 0.3 }, { t: 6.5, h: 0.34 }], lunges: [{ t: 2.8, stride: 1.2, drop: 0.25, dir: [0, 1] }, { t: 5.3, stride: 1.15, drop: 0.25, dir: [0, 1] }, { t: 8.3, stride: 1.2, drop: 0.25, dir: [0, 1] }] });
  let m = applySci(D.match, buildSci(D.match, D.detail, D.cam));
  assert.ok(m.sci.jumps.length >= 2 && m.sci.lunges.length >= 2, `${m.sci.jumps.length} 跳、${m.sci.lunges.length} 跨步`);
  m = setEventOk(setEventOk(m, 'jumps', 0, true), 'lunges', 0, true);
  m = JSON.parse(JSON.stringify(m)); m.track.load.sigmaK.near = 0.45;   // 讓距離估不準，事實句改說起跳次數
  const v = validateMatch(m).match;
  const fs = M.rallyFacts(v, v.rallies[0].id, { max: 10 });
  const j = fs.find(f => f.id === 'jumps'), l = fs.find(f => f.id === 'lunges');
  assert.ok(j, JSON.stringify(fs.map(f => f.text)));
  const [, n, k] = j.text.match(/已確認起跳 (\d+) 次，其中起跳殺球 (\d+) 次/).map(Number);
  assert.equal(n, 1); assert.ok(k <= n, j.text);
  assert.ok(!j.text.includes(M.AUTO_SUFFIX), '只算確認過的：不加「自動，未確認」');
  if (l) { const [, ln, lf] = l.text.match(/已確認跨步 (\d+) 次（前場 (\d+) 次）/).map(Number); assert.equal(ln, 1); assert.ok(lf <= ln, l.text); assert.ok(!l.text.includes(M.AUTO_SUFFIX), l.text); }
  // 沒有確認：不說起跳、跨步
  const none = applySci(D.match, buildSci(D.match, D.detail, D.cam)); none.track.load.sigmaK.near = 0.45;
  const f0 = M.rallyFacts(validateMatch(none).match, 'R001', { max: 10 });
  assert.ok(!f0.some(f => f.id === 'jumps' || f.id === 'lunges'), JSON.stringify(f0.map(f => f.text)));
  // ± 不寫成 0
  assert.equal(M.pmStr(0.7, 0.03, 1), '0.7 ± 0.03');
};
test('混合狀態（各確認一筆）：次數、「其中起跳殺球」「前場」都只算確認過的；沒確認不說；± 不寫成 0', () => checkMixed(F));

test('sci-facts.js：故意改壞一行，檢查都會抓到', async () => {
  await runMutants('sci-facts.js', [
    ['清單少一個字', [["export const FACT_BANNED = ['好', '差',", "export const FACT_BANNED = ['差',"]]],
    ['模板加評價語', [['`本回合 ${v.n} 拍、${fmtNum(v.sec, 1)} 秒${v.most ? \'，是這一局拍數最多的回合\' : \'\'}。`', '`本回合 ${v.n} 拍、${fmtNum(v.sec, 1)} 秒${v.most ? \'，是這一局打得最好的回合\' : \'\'}。`']]],
    ['自動不加字樣', [['const suffix = (auto) => (auto ? AUTO_SUFFIX : \'\');', 'const suffix = (auto) => \'\';']]],
    ['估不準的距離也說', [['    if (d.show) {', '    if (d.value != null) {']]],
    ['選句不排序', [['cands.sort((a, b) => b.score - a.score || a.order - b.order);', 'cands.sort((a, b) => a.order - b.order);']]],
    ['距離沒有 ±', [['`${v.name} 移動 ${pmStr(v.d, v.e, 1)} m（估計）', '`${v.name} 移動 ${fmtNum(v.d, 1)} m']]],
      ['起跳殺球用全部事件', [['k: J.smash.show ? J.smash.value : 0 }', 'k: match.sci.jumps.filter(e => e.player === code && e.smash && e.ok !== false).length }']]],
    ['± 是 0 也照寫', [['while (de < d + 3 && Math.round(Math.abs(e) * 10 ** de) === 0) de++;', '']]],
  ], [['模板', checkTemplates], ['200 回合', check200], ['選句', checkSelect], ['過濾', checkFiltered], ['混合', checkMixed]]);
});
