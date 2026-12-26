// 排球接發球評分（docs/SPORTS_SCIENCE_SPEC.md A.3）、回合確認、播放標註與總結卡的資料轉接。
// 評分是教練評的 0–3 分＋原因：可記、可改、可清除、可復原；修正紀錄的文字不帶分數（練習模式看得到修正紀錄）；
// 匯出再匯入保留評分；評分與確認不影響分析（analysisOpts）；平均分數表手算核對；沒有任何自動評分。
// 最後是「故意改壞」：rating.js、overlay-data.js 各改壞一處，檢查至少一項會失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as RATE from '../../js/sports/volleyball/rating.js';
import * as OD from '../../js/sports/volleyball/overlay-data.js';
import { applyEdit, createHistory, describeEdit, analysisOpts, makeExport, parseImport } from '../../js/sports/volleyball/ui-replay.js';

/** 手寫的分析結果：2 個回合、2 次接發球（球員 3、球員 4）＋其他事件。 */
function fakeRes() {
  const ev = (key, t, type, team, player, rally) => ({ key, t, type, name: type, team, player, rally, kind: 'contact', confidence: 'medium' });
  return {
    tracks: [3, 4, 7, 8].map(id => ({ id, team: id < 5 ? 'B' : 'A', visible: true, name: '' })),
    rallies: [
      { index: 0, start: 1, end: 6, eventKeys: ['s1', 'r1', 'x1', 'a1'], winner: 'B', winnerSource: 'landing', endReason: 'in' },
      { index: 1, start: 10, end: 14, eventKeys: ['s2', 'r2'], winner: 'A', winnerSource: 'landing', endReason: 'in' },
    ],
    events: [ev('s1', 1.2, 'serve', 'A', 7, 0), ev('r1', 2.0, 'reception', 'B', 3, 0), ev('x1', 2.8, 'set', 'B', 4, 0), ev('a1', 3.5, 'attack', 'B', 3, 0),
      ev('s2', 10.2, 'serve', 'B', 4, 1), ev('r2', 11.0, 'reception', 'A', 8, 1)],
  };
}

const checks = [
  ['平均分數表：教練分數的平均與各分數的次數（手算）；only＝只算已揭曉的；自評平均與平均差距；沒有評分時平均是 null（不是 0）', (R) => {
    const res = fakeRes();
    const ratings = { r1: { s: 3, r: 'good' }, r2: { s: 1, r: 'high' } };
    const t = R.ratingRows(res, ratings);
    assert.equal(t.total.n, 2); assert.equal(t.total.mean, 2); assert.deepEqual(t.total.counts, [0, 1, 0, 1]);
    const p3 = t.rows.find(r => r.player === 3), p8 = t.rows.find(r => r.player === 8);
    assert.equal(p3.mean, 3); assert.equal(p8.mean, 1); assert.equal(t.unrated, 0);
    const pr = R.ratingRows(res, ratings, { only: ['r2'], self: { r2: 2, r1: 0 } });
    assert.equal(pr.total.n, 1); assert.equal(pr.total.mean, 1); assert.equal(pr.total.selfMean, 2); assert.equal(pr.total.diffMean, 1);
    assert.equal(pr.rows.length, 1, '練習模式只列已揭曉的');
    const none = R.ratingRows(res, {});
    assert.equal(none.total.mean, null); assert.equal(none.unrated, 2);
    assert.ok(none.rows.every(r => r.mean === null), '沒有評分就沒有平均（程式不自動評分）');
  }],
  ['評分的事件已經不是接發球（類型改掉）：不列入表格、記成 orphan', (R) => {
    const res = fakeRes();
    res.events.find(e => e.key === 'r1').type = 'dig';
    const t = R.ratingRows(res, { r1: { s: 2, r: '' }, r2: { s: 0, r: 'error' } });
    assert.equal(t.total.n, 1); assert.equal(t.orphan, 1);
  }],
  ['整理評分：只留 0–3 的整數、原因不認得的清空', (R) => {
    assert.deepEqual(R.cleanRatings({ a: { s: 2, r: 'off' }, b: { s: 4 }, c: { s: 1.5 }, d: { s: 0, r: '亂寫' }, e: null }), { a: { s: 2, r: 'off' }, d: { s: 0, r: '' } });
    assert.deepEqual(R.cleanRatings([1, 2]), {});
  }],
  ['CSV：每一次接發球一列，教練沒評的分數欄留空', (R) => {
    const csv = R.ratingsCsv(fakeRes(), { r2: { s: 1, r: 'high' } }, (id) => `#${id}`).trim().split('\n');
    assert.equal(csv[0], 'rally,t_s,team,player,coach_score,coach_reason');
    assert.equal(csv[1], '1,2.000,B,#3,,');
    assert.equal(csv[2], '2,11.000,A,#8,1,只能高球處理');
  }],
];
const odChecks = [
  ['播放標註：未確認回合的事件標「建議」、得分寫「（建議）」；確認之後不標；角落一行草稿說明；比分照時間累計', (O) => {
    const res = fakeRes();
    const d0 = O.overlayData(res, {});
    assert.ok(d0.shots.every(s => s.suggested)); assert.equal(d0.notice, '自動結果是草稿，可能有誤');
    assert.equal(d0.rallies[0].winner, 'B?'); assert.equal(d0.winnerText('B?'), 'B 隊得分（建議）');
    const d1 = O.overlayData(res, { confirmed: new Set(['s1']) });
    assert.deepEqual(d1.shots.map(s => s.suggested), [false, false, false, false, true, true]);
    assert.equal(d1.rallies[0].winner, 'B'); assert.equal(d1.winnerText('B'), 'B 隊得分');
    assert.deepEqual(d1.score(5).values, [0, 0]); assert.deepEqual(d1.score(6).values, [0, 1]); assert.deepEqual(d1.score(20).values, [1, 1]);
    // 比分裡有沒確認的得分方時不當成事實（標頭寫「比分未記錄」）：第 1 回合確認了、第 2 回合沒有
    assert.equal(d1.score(6).known, true); assert.equal(d1.score(20).known, false);
    assert.equal(d0.score(6).known, false, '什麼都沒確認');
    const d2 = O.overlayData(res, { confirmed: ['s1', 's2'] });
    assert.notEqual(d2.notice, d0.notice);
    assert.equal(d0.shots.find(s => s.player === '3').group, 'reception');
  }],
  ['總結卡：一個回合都沒確認時不能產生（說明原因）；只算確認的回合；練習模式不放教練的接發平均', (O) => {
    const res = fakeRes();
    const no = O.summarySpec(res, {});
    assert.equal(no.ok, false); assert.match(no.reason, /還沒有確認任何回合/);
    const one = O.summarySpec(res, { confirmed: ['s2'], ratings: { r2: { s: 1, r: '' } }, showRatings: true });
    assert.equal(one.ok, true); assert.deepEqual(one.rallies, [1]);
    assert.equal(one.spec.tiles[0].v, '1'); assert.equal(one.spec.tiles[2].v, '2', '只有第 2 回合的 2 次觸球');
    assert.equal(one.spec.tiles[1].v, '1:0');
    assert.ok(one.spec.sections[0].columns.includes('接發平均'));
    const prac = O.summarySpec(res, { confirmed: ['s2'], ratings: { r2: { s: 1, r: '' } }, showRatings: false });
    assert.ok(!prac.spec.sections[0].columns.includes('接發平均'));
    assert.ok(!JSON.stringify(prac.spec).includes('教練評'), '練習模式的卡上沒有教練分數');
  }],
];
for (const [name, fn] of checks) test(`排球接發評分：${name}`, () => fn(RATE));
for (const [name, fn] of odChecks) test(`排球播放標註與總結卡：${name}`, () => fn(OD));

test('排球接發評分：記、改、清除都是修正紀錄的一步，可以復原與重做；分數只能是 0–3', () => {
  const H = createHistory({});
  H.push({ type: 'recvRate', key: 'r1', score: 2, reason: 'off' });
  H.push({ type: 'recvRate', key: 'r1', score: 3, reason: 'good' });
  assert.deepEqual(H.opts.recvRatings, { r1: { s: 3, r: 'good' } });
  H.undo(); assert.deepEqual(H.opts.recvRatings, { r1: { s: 2, r: 'off' } });
  H.redo(); H.push({ type: 'recvRateClear', key: 'r1' });
  assert.equal(H.opts.recvRatings, undefined, '清掉最後一個之後整個鍵拿掉');
  H.undo(); assert.equal(H.opts.recvRatings.r1.s, 3);
  assert.throws(() => applyEdit({}, { type: 'recvRate', key: 'r1', score: 4 }));
  assert.throws(() => applyEdit({}, { type: 'recvRate', key: 'r1', score: 1.5 }));
  const c = applyEdit(applyEdit({}, { type: 'rallyConfirm', key: 's1', fp: 'x' }), { type: 'rallyConfirm', key: 's1', fp: 'y' });
  assert.deepEqual(c.confirmed, { s1: 'y' }, '存指紋，再確認一次換成新的');
  assert.equal(applyEdit(c, { type: 'rallyUnconfirm', key: 's1' }).confirmed, undefined);
  assert.deepEqual(applyEdit({ confirmed: ['old'] }, { type: 'rallyConfirm', key: 's2', fp: 'z' }).confirmed, { s2: 'z' }, '舊版的鍵陣列換成新格式');
});
test('排球接發評分：修正紀錄的文字不帶分數（練習模式揭曉前不能從修正紀錄看到教練的分數）', () => {
  for (const s of [0, 1, 2, 3]) {
    const d = describeEdit({ type: 'recvRate', key: 'r1', score: s, reason: 'good' });
    assert.ok(!/[0-3]/.test(d) && !d.includes('到位'), d);
  }
});
test('排球接發評分：評分與回合確認不影響分析（analysisOpts 拿掉；其他修正照留）', () => {
  const o = { labels: { a: 'set' }, recvRatings: { r1: { s: 1, r: '' } }, confirmed: { s1: 'fp' } };
  assert.deepEqual(analysisOpts(o), { labels: { a: 'set' } });
  assert.deepEqual(o.confirmed, { s1: 'fp' }, '不改原本的');
});
test('排球接發評分：匯出分析檔再匯入，評分與確認都保留', () => {
  const raw = { width: 1280, height: 720, frames: [{ t: 0, persons: [], balls: [] }] };
  const opts = { recvRatings: { r1: { s: 3, r: 'good' } }, confirmed: { s1: 'fp' } };
  const imp = parseImport(JSON.stringify(makeExport({ raw, calibPoints: [{ id: 'p', u: 1, v: 2 }], netHeight: 2.43, opts })));
  assert.equal(imp.ok, true);
  assert.deepEqual(imp.data.opts, opts);
});
test('排球接發評分：程式裡沒有自動評分（rating.js 只匯出整理、加總與 CSV）', () => {
  assert.deepEqual(Object.keys(RATE).sort(), ['REASON_NAME', 'RECV_REASONS', 'RECV_SCORES', 'cleanRatings', 'ratingRows', 'ratingsCsv', 'receptions'].sort());
  assert.deepEqual(RATE.RECV_REASONS.map(r => r.name), ['到位', '偏離舉球員', '只能高球處理', '直接過網', '直接失誤']);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, '../../js/sports/volleyball');
const rewrite = (src) => src.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${pathToFileURL(path.join(DIR, rel)).href}'`);
const MUTANTS = [
  ['rating.js', checks, [
    ['平均多除一', [['mean: x.n ? x.sum / x.n : null', 'mean: x.n ? x.sum / (x.n + 1) : null']]],
    ['沒評分的當成 0 分', [['if (c && okScore(c.s)) { for (const x of [R, total]) { x.n++; x.sum += c.s; x.counts[c.s]++; } } else unrated++;', 'if (c && okScore(c.s)) { for (const x of [R, total]) { x.n++; x.sum += c.s; x.counts[c.s]++; } } else { unrated++; for (const x of [R, total]) x.n++; }']]],
    ['練習模式沒有只算已揭曉的', [['if (only && !only.has(k)) continue;', '']]],
    ['分數 4 也收', [['const okScore = (s) => Number.isInteger(s) && s >= 0 && s <= 3;', 'const okScore = (s) => Number.isInteger(s) && s >= 0 && s <= 4;']]],
  ]],
  ['overlay-data.js', odChecks, [
    ['未確認的事件不標建議', [['suggested: !sureOf[e.rally],', 'suggested: false,']]],
    ['總結卡沒確認也能產生', [['if (!sureIdx.length) return { ok: false,', 'if (false) return { ok: false,']]],
    ['練習模式照樣放教練分數', [['const ratings = o.showRatings ? (o.ratings || {}) : {};', 'const ratings = o.ratings || {};'], ['const anyRated = o.showRatings && ev.some(', 'const anyRated = ev.some(']]],
    ['比分不看時間', [['for (const x of ends) if (x.t <= t + 1e-9) { v[x.w]++; if (!x.sure) known = false; }', 'for (const x of ends) { v[x.w]++; if (!x.sure) known = false; }']]],
    ['沒確認的得分方也當成事實', [['if (!x.sure) known = false;', '']]],
  ]],
];
for (const [file, cs, mutants] of MUTANTS) {
  test(`排球 ${file}：故意改壞每一處，檢查都會抓到（${mutants.length} 處）`, async () => {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-rate-mut-'));
    try {
      for (const [k, [name, pairs]] of mutants.entries()) {
        let m = src;
        for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${file}：${name}）`); m = m.replace(from, to); }
        const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
        fs.writeFileSync(f, rewrite(m));
        const mod = await import(pathToFileURL(f).href);
        const failed = [];
        for (const [cname, fn] of cs) { try { fn(mod); } catch { failed.push(cname); } }
        assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
