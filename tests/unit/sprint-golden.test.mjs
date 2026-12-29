// 短跑 v1 的黃金快照（docs/sprint/SPEC_V2.md 11.1 第一點、T-V1）：合成器的影格與 analyzeSprint 的結果逐位不變。
//
// golden.json 由「改動之前」的提交 d477b75 產生，不是由現在的程式產生。寫入模式會核對來源資料夾的 js/sports/sprint/*.js
// 和 git 裡 d477b75 的 blob 相同，不同就拒絕寫入：
//   git archive d477b75 js package.json | tar x -C <暫存資料夾>
//   SPRINT_GOLDEN_WRITE=<暫存資料夾> node --test tests/unit/sprint-golden.test.mjs
// 測試失敗表示 v1 的行為變了：修程式，不要重新產生快照。
// 每個組合存：影格與真值的 SHA-256（所有數字的完整精度）、四種分析的 SHA-256、看得懂的幾個數字（指出是哪裡變了）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'tests/fixtures/sprint/golden.json');
const COMMIT = 'd477b75';
const V1_FILES = ['contacts.js', 'ground.js', 'session.js', 'start.js', 'steps.js', 'synth.js'];
const WRITE = process.env.SPRINT_GOLDEN_WRITE || '';
const SRC = WRITE ? path.resolve(WRITE) : ROOT;
const load = (f) => import(pathToFileURL(path.join(SRC, 'js/sports/sprint', f)).href);
const { synthSprint, demoSprint, STATURE_M } = await load('synth.js');
const { analyzeSprint, sprintCsv, summaryText, historyRecord } = await load('session.js');

/** 有正規順序的字串：數字用最短可還原的寫法（NaN、±Infinity、−0 分得出來）；函式換成固定幾點的值；鍵值的有無也算在內。 */
const PROBE = [-40, 0, 0.3, 1.1, 2.5, 320, 640.5, 960, 1280];
function canon(v) {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'function') return `fn[${PROBE.map(x => canon(v(x))).join()}]`;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return `${v.constructor.name}[${Array.from(v, canon).join()}]`;
  return `{${Object.keys(v).sort().map(k => `${k}:${canon(v[k])}`).join()}}`;
}
const sha = (v) => createHash('sha256').update(canon(v)).digest('hex');
const pickKeys = (o, ks) => (o ? Object.fromEntries(ks.map(k => [k, o[k]])) : o);

const SEEDS = [3, 4, 5, 9, 12, 13, 14, 21], FPS = [240, 120, 60, 30];
const CASES = [];
for (const fps of FPS) CASES.push([`demo-${fps}`, { fps }, demoSprint]);
for (const mode of ['start', 'fly']) for (const seed of SEEDS) for (const fps of FPS) CASES.push([`${mode}-s${seed}-${fps}`, { mode, seed, fps }]);
// 合成器與分析的其他分支（每個既有參數至少一次）
for (const [name, o, a] of [
  ['yaw', { yawDeg: 10 }], ['two-markers', { markers: [0, 5] }], ['off-line', { runnerZ: 0.3 }], ['dir', { dir: -1, mode: 'fly' }],
  ['curv', { landingCurv: 0.5, accelRamp: 0.1, swingScale: 0.4 }], ['swap', { swapFrac: 0.1, seed: 9 }], ['drop', { dropFrac: 0.1 }],
  ['miss', { liftContact: 3 }], ['toward', { towardCam: true, yawDeg: 60 }], ['small', { camDist: 18 }], ['slow', { slow: 8, fps: 120 }],
  ['pan', { panAt: 1.2, panPx: 60 }, { cam: { known: true, moving: true } }],
  ['bad-marker', {}, { badMarker: true }],
  ['edits', {}, { edits: { shift: { 2: { dTouch: 1, dOff: -1 } }, remove: [4], add: [{ tTouch: 2.2, tOff: 2.3, xPx: 700 }] } }],
]) CASES.push([`x-${name}`, o, null, a]);

function snapshot([, o, make, a = {}]) {
  const d = (make || synthSprint)(o), T = d.truth;
  // 只取既有的欄位：之後新增的回傳值（例如 project）不影響快照
  const frames = sha(d.frames.map(f => pickKeys(f, ['t', 'tv', 'lm', 'world'])));
  const truth = sha({
    ...pickKeys(d, ['markers', 'cam', 'width', 'height', 'fps', 'dir']), H: T.H, start: T.start, hipX: T.hipX, hipV: T.hipV,
    splits: T.splits.map(s => pickKeys(s, ['m', 't', 'tAbs'])),
    contacts: T.contacts.map(c => pickKeys(c, ['index', 'foot', 'tTouch', 'tOff', 'toe', 'lifted', 'xM', 'shinDeg', 'trunkDeg'])),
  });
  const { badMarker, ...ao } = a;
  const markers = badMarker ? d.markers.map((p, i) => (i === 2 ? { ...p, m: 4 } : p)) : d.markers;
  const base = { mode: o.mode ?? 'start', width: d.width, heightM: STATURE_M, ...ao };
  const run = (x) => analyzeSprint(d.frames, { ...base, ...x });
  const res = { full: run({ markers, tier: 'full' }), release: run({ markers }), fullNoMarkers: run({ markers: null, tier: 'full' }), releaseNoHeight: run({ markers, heightM: undefined }) };
  const hashes = {};
  for (const [k, r] of Object.entries(res)) hashes[k] = sha({ r, text: summaryText(r), ...(r.ok ? { csv: sprintCsv(r), record: historyRecord(r, { a: 1 }) } : {}) });
  const f = res.full, n = (v) => (Number.isFinite(v) ? v : null);
  return {
    frames, truth, ...hashes,
    numbers: {
      refused: f.refused?.id ?? null, contacts: f.contacts.map(c => [n(c.tTouch), n(c.tOff), n(c.xM)]),
      freq: n(f.summary?.freqMean), length: n(f.summary?.lengthMean), firstMove: n(f.start?.tFirstMove), splits: f.splits.map(s => n(s.t)),
    },
  };
}

if (WRITE) {
  test('寫入黃金快照（來源必須是 d477b75）', () => {
    const blobs = {};
    for (const f of V1_FILES) {
      const p = `js/sports/sprint/${f}`;
      const want = execFileSync('git', ['rev-parse', `${COMMIT}:${p}`], { cwd: ROOT, encoding: 'utf8' }).trim();
      const got = execFileSync('git', ['hash-object', path.join(SRC, p)], { cwd: ROOT, encoding: 'utf8' }).trim();
      assert.equal(got, want, `${p} 不是 ${COMMIT} 的版本，不寫入`);
      blobs[f] = want;
    }
    const cases = Object.fromEntries(CASES.map(c => [c[0], snapshot(c)]));
    const head = { commit: COMMIT, note: '全部是合成資料；由 sprint-golden.test.mjs 的寫入模式從這個提交產生', node: process.version, blobs };
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, `${JSON.stringify(head, null, 1).slice(0, -2)},\n "cases": {\n${Object.entries(cases).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n }\n}\n`);
  });
} else {
  const G = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const hint = `（快照用 Node ${G.node} 產生，現在是 ${process.version}）`;
  test('sprint 黃金快照：涵蓋的組合沒有少', () => {
    assert.equal(G.commit, COMMIT);
    assert.deepEqual(Object.keys(G.cases), CASES.map(c => c[0]));
  });
  for (const group of ['demo', 'start', 'fly', 'x']) {
    test(`sprint 黃金快照：${group} 的影格與 analyzeSprint 結果逐位不變`, () => {
      for (const c of CASES.filter(x => x[0].startsWith(`${group}-`))) {
        const got = snapshot(c), want = G.cases[c[0]];
        assert.deepEqual(got.numbers, want.numbers, `${c[0]} 的數字變了${hint}`);
        for (const k of Object.keys(want)) if (k !== 'numbers') assert.equal(got[k], want[k], `${c[0]} 的 ${k} 變了${hint}`);
      }
    });
  }
}
