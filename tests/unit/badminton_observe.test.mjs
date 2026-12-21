// 羽球觀測層（js/app/badminton-auto-observe.js）的純函式：姿勢裁切的遮罩範圍、形狀檢查、遠端的再試一次、
// 追蹤格的接受條件、邊線外沒有姿勢的人、legacy 設定。不跑偵測器與姿勢模型（run 用假的函式代替）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cropOf, poseMaskRect, poseShapeOk, poseFitsBox, poseSettings, poseForDetection, poseForTracking, shouldTrackPose, dropUnposedOffSide,
  POSE_MASK, TRACK_MASK, CROP_SCALE, FAR_CROP_SCALE, FAR_RETRY, UNPOSED_SIDE_MAX,
} from '../../js/app/badminton-auto-observe.js';
import { COURT } from '../../js/sports/badminton/replay.js';

const BOX = [100, 50, 40, 120];
/** 33 個關鍵點（MediaPipe 的編號），可見度都是 1。y：{ head, sh, hip, knee, ank }；dx：整個人水平平移。 */
function pose({ head = 60, sh = 80, hip = 110, knee = 140, ank = 165 } = {}, dx = 0) {
  const lm = Array.from({ length: 33 }, () => [120 + dx, head, 1]);
  const set = (i, x, y) => { lm[i] = [x + dx, y, 1]; };
  for (let i = 0; i <= 10; i++) set(i, 116 + (i % 3) * 4, head);
  set(11, 110, sh); set(12, 130, sh); set(13, 108, (sh + hip) / 2); set(14, 132, (sh + hip) / 2); set(15, 108, hip); set(16, 132, hip);
  for (const i of [17, 19, 21]) set(i, 108, hip + 2);
  for (const i of [18, 20, 22]) set(i, 132, hip + 2);
  set(23, 114, hip); set(24, 126, hip); set(25, 113, knee); set(26, 127, knee); set(27, 112, ank); set(28, 128, ank);
  set(29, 111, ank + 2); set(30, 129, ank + 2); set(31, 114, ank + 3); set(32, 126, ank + 3);
  return lm;
}
const STAND = pose();
const SQUASHED = pose({ head: 90, sh: 100, hip: 140, knee: 145, ank: 135 });   // 腳踝跑到髖部上面（姿勢模型硬擠出來的）

test('姿勢裁切的遮罩：只留外框（外擴 margin）裡的畫面，夾在裁切範圍與畫面內；沒有 margin 時是整個裁切；沒有交集回傳 null', () => {
  const c = cropOf(BOX);
  assert.deepEqual(c, { x: 30, y: 20, side: 180 });
  assert.deepEqual(poseMaskRect(BOX, c, null, 640, 360), [30, 20, 210, 200]);
  assert.deepEqual(poseMaskRect(BOX, c, POSE_MASK, 640, 360), [96, 38, 144, 182]);
  assert.deepEqual(poseMaskRect(BOX, c, TRACK_MASK, 640, 360), [90, 20, 150, 200], '外擴超出裁切範圍時夾在裁切裡');
  // 畫面邊緣
  const edge = [-10, 300, 40, 80];
  assert.deepEqual(poseMaskRect(edge, cropOf(edge), null, 640, 360), [0, 280, 70, 360]);
  assert.deepEqual(poseMaskRect(edge, cropOf(edge), 0.1, 640, 360), [0, 292, 34, 360]);
  // 完全在畫面外
  const out = [700, 10, 20, 40];
  assert.equal(poseMaskRect(out, cropOf(out), 0.1, 640, 360), null);
  assert.equal(poseMaskRect(out, cropOf(out), null, 640, 360), null);
  // 遠端的大裁切
  assert.equal(cropOf(BOX, FAR_CROP_SCALE).side, 240);
});

test('姿勢形狀檢查：站著的人通過；腳踝跑到髖部上面、整個人在外框上半部、肩到腳踝太短的不通過；追蹤格放寬腳踝的要求', () => {
  assert.equal(poseFitsBox(STAND, BOX), true);
  assert.equal(poseShapeOk(STAND, BOX), true);
  assert.equal(poseFitsBox(SQUASHED, BOX), true, '前提：外框對得上，只有形狀檢查會擋');
  assert.equal(poseShapeOk(SQUASHED, BOX), false);
  // 腳踝在外框高 0.625 的位置：偵測格（0.75）不行、追蹤格（0.6）可以
  const high = pose({ head: 52, sh: 60, hip: 95, knee: 112, ank: 125 });
  assert.equal(poseShapeOk(high, BOX), false);
  assert.equal(poseShapeOk(high, BOX, { foot: 0.6 }), true);
  // 肩到腳踝只有外框高的 0.3（縮成一團）
  const short = pose({ head: 120, sh: 125, hip: 140, knee: 150, ank: 161 });
  assert.equal(poseShapeOk(short, BOX), false);
  assert.equal(poseShapeOk(short, BOX, { span: 0.25 }), true);
});

test('姿勢設定：預設＝原本的作法（legacy）；farEnhance＝遠端加強；legacy 可以直接指定；個別選項可以覆寫', () => {
  assert.equal(poseSettings({}).legacy, true, '預設不開遠端加強');
  assert.deepEqual(poseSettings({}), poseSettings({ legacy: true }));
  assert.deepEqual(poseSettings({ legacy: false }), poseSettings({ farEnhance: true }));
  assert.deepEqual(poseSettings({ farEnhance: true }), { legacy: false, poseMask: POSE_MASK, trackMask: TRACK_MASK, shape: true, farCrop: FAR_CROP_SCALE, farRetry: FAR_RETRY, retryUnposed: true });
  assert.deepEqual(poseSettings({ legacy: true }), { legacy: true, poseMask: null, trackMask: null, shape: false, farCrop: CROP_SCALE, farRetry: null, retryUnposed: false });
  const o = poseSettings({ legacy: true, poseMask: 0.2, poseCheck: true, farRetry: { scale: 3, mask: 0.3 } });
  assert.equal(o.poseMask, 0.2); assert.equal(o.shape, true); assert.deepEqual(o.farRetry, { scale: 3, mask: 0.3 }); assert.equal(o.trackMask, null);
  assert.equal(poseSettings({ poseMask: null }).poseMask, null, 'null＝不遮');
});

/** 假的姿勢：依序回傳 answers，並記下每次的 (margin, scale)。 */
const fakeRun = (answers) => { const calls = []; const run = (box, margin, scale) => { calls.push([margin, scale]); return answers[calls.length - 1] ?? null; }; return { run, calls }; };
const counts = () => ({ poseRejected: 0, farRetries: 0, retried: 0 });

test('偵測格的姿勢：近端用一般裁切、不再試；遠端用大裁切，找不到或形狀不合格時用更大的裁切再試一次；legacy 不檢查形狀', () => {
  const S = poseSettings({ farEnhance: true });
  const near = { box: BOX, ground: [0, -3] }, far = { box: BOX, ground: [0, 4] };
  let f = fakeRun([STAND]), c = counts();
  assert.equal(poseForDetection(f.run, near, S, c), STAND);
  assert.deepEqual(f.calls, [[POSE_MASK, CROP_SCALE]]);
  f = fakeRun([SQUASHED]); c = counts();
  assert.equal(poseForDetection(f.run, near, S, c), null, '近端形狀不合格：不再試');
  assert.equal(f.calls.length, 1); assert.equal(c.poseRejected, 1);
  f = fakeRun([null, STAND]); c = counts();
  assert.equal(poseForDetection(f.run, far, S, c), STAND);
  assert.deepEqual(f.calls, [[POSE_MASK, FAR_CROP_SCALE], [FAR_RETRY.mask, FAR_RETRY.scale]]);
  assert.deepEqual(c, { poseRejected: 0, farRetries: 1, retried: 0 });
  f = fakeRun([SQUASHED, SQUASHED]); c = counts();
  assert.equal(poseForDetection(f.run, far, S, c), null);
  assert.deepEqual(c, { poseRejected: 2, farRetries: 1, retried: 0 });
  // legacy：不遮、一般裁切、不再試、不檢查形狀（外框對得上就收）
  const L = poseSettings({ legacy: true });
  f = fakeRun([SQUASHED]); c = counts();
  assert.equal(poseForDetection(f.run, far, L, c), SQUASHED);
  assert.deepEqual(f.calls, [[null, CROP_SCALE]]);
});

test('追蹤格的姿勢：上一格有姿勢的都做；沒有姿勢的只再試遠端、偵測器剛找到的；跳到別人身上的不收；遠端再試一次', () => {
  const S = poseSettings({ farEnhance: true }), L = poseSettings({ legacy: true });
  assert.equal(shouldTrackPose({ lm: STAND, far: false }, S), true);
  assert.equal(shouldTrackPose({ lm: null, far: true, carried: false }, S), true);
  assert.equal(shouldTrackPose({ lm: null, far: true, carried: true }, S), false, '已經沿用過一格的不再試');
  assert.equal(shouldTrackPose({ lm: null, far: false, carried: false }, S), false);
  assert.equal(shouldTrackPose({ lm: null, far: true, carried: false }, L), false, 'legacy 不再試');
  // 上一格有姿勢的人移動了一點：收下，外框由關鍵點推
  const moved = pose({}, 3);
  let f = fakeRun([moved]), c = counts();
  const q = { box: BOX, lm: STAND, far: false };
  const got = poseForTracking(f.run, q, S, [], c);
  assert.ok(got && got.lm === moved && got.box.length === 4);
  assert.deepEqual(f.calls, [[TRACK_MASK, CROP_SCALE]]);
  // 和已經追到的人重疊（姿勢跳到別人身上）：不收
  f = fakeRun([moved]); c = counts();
  assert.equal(poseForTracking(f.run, q, S, [{ box: got.box }], c), null);
  assert.equal(c.poseRejected, 1);
  // 遠端、上一格沒有姿勢：第一次找不到，用大裁切再試成功 → retried、farRetries 各加 1
  f = fakeRun([null, STAND]); c = counts();
  const qf = { box: BOX, lm: null, far: true, carried: false };
  assert.ok(poseForTracking(f.run, qf, S, [], c));
  assert.deepEqual(f.calls, [[TRACK_MASK, FAR_CROP_SCALE], [Math.max(TRACK_MASK, FAR_RETRY.mask), FAR_RETRY.scale]]);
  assert.deepEqual(c, { poseRejected: 0, farRetries: 1, retried: 1 });
  // 上一格沒有姿勢的人，姿勢的形狀要合格（追蹤格的腳踝要求放寬到 0.6）
  f = fakeRun([SQUASHED, SQUASHED]); c = counts();
  assert.equal(poseForTracking(f.run, qf, S, [], c), null);
  assert.equal(c.poseRejected, 2);
});

test('邊線外沒有姿勢的人：腳點在雙打邊線外超過 1 m 才丟；有姿勢的人不管多遠都留；legacy 不丟', () => {
  const HW = COURT.widthDoubles / 2;
  const ps = [
    { id: 'in', lm: null, ground: [HW - 1, 0] },
    { id: 'near-line', lm: null, ground: [HW + UNPOSED_SIDE_MAX - 0.05, 2] },
    { id: 'umpire', lm: null, ground: [-(HW + 1.5), 0.3] },
    { id: 'posed-far-out', lm: STAND, ground: [HW + 3, 0] },
    { id: 'end-line', lm: null, ground: [0, 8.5] },
  ];
  assert.deepEqual(dropUnposedOffSide(ps).map(p => p.id), ['in', 'near-line', 'posed-far-out', 'end-line']);
  assert.equal(dropUnposedOffSide(ps, true).length, ps.length);
});
