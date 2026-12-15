// 排球的 3D 重播：球場、場線、球網（依設定的網高）、網柱、標誌桿；球員是帶隊色與名稱的簡化人形；
// 球帶一段尾跡（依速度上色，信心低的段畫成半透明虛線）。
// 幾何只在每次分析後建一次（每段球軌跡一條線，播放時只改 drawRange），播放時只更新位置。
// 座標換算（只在這裡）：three.x = x、three.y = z、three.z = −y。
import * as THREE from '../../vendor/three/three.module.min.js';
import { HALF_LEN, HALF_WID, ANTENNA_ABOVE, BALL_R } from '../sports/volleyball/court.js';
import { indexAt } from '../sports/volleyball/ui-replay.js';
import { TEAM_HEX, SPEED_RAMP, rampColor, h } from './volleyball-dom.js';

const T = (x, y, z) => new THREE.Vector3(x, z, -y);
const TRAIL_SEC = 2.5;
export const PRESETS = { orbit: '自由旋轉', top: '俯視', end: '端線後方', side: '側面', follow: '跟球', camera: '原機位' };

/**
 * host：放 3D 畫面的元素。opts：{ netHeight, cam（校正相機，可為 null）, onPick(id|null), onPreset(name) }。
 * 回傳 { setData, setTime, setPreset, setSelected, setCamera, resize, render, dispose, info } ；沒有 WebGL 時回傳 null。
 */
export function createVbViewer(host, opts) {
  let renderer;
  try {
    const test = document.createElement('canvas');
    if (!(test.getContext('webgl2') || test.getContext('webgl'))) return null;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch { return null; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x070d13, 1);
  const dom = renderer.domElement;
  dom.className = 'vb-3d-canvas'; dom.style.touchAction = 'none';
  dom.setAttribute('role', 'img'); dom.setAttribute('aria-label', '3D 重播：拖曳旋轉、兩指或滾輪縮放、點球員選取');
  host.prepend(dom);
  const labels = h('div', { class: 'vb-3d-labels', 'aria-hidden': 'true' });
  host.append(labels);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  scene.add(new THREE.HemisphereLight(0xdce8ee, 0x0b1620, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-6, 14, 8); scene.add(sun);
  const owned = [];   // 要釋放的幾何與材質
  const own = (x) => { owned.push(x); return x; };

  // ---------- 球場 ----------
  const flatMat = (color, opacity = 1) => own(new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity >= 1 }));
  const plane = (w, l, mat, x, y, z = 0) => { const m = new THREE.Mesh(own(new THREE.PlaneGeometry(w, l)), mat); m.rotation.x = -Math.PI / 2; m.position.copy(T(x, y, z)); scene.add(m); return m; };
  plane(2 * HALF_LEN + 12, 2 * HALF_WID + 10, flatMat(0x0b1a24), 0, 0, -0.002);       // 無障礙區
  plane(HALF_LEN, 2 * HALF_WID, flatMat(0x1a3a4f), -HALF_LEN / 2, 0, 0);               // A 半場
  plane(HALF_LEN, 2 * HALF_WID, flatMat(0x183646), HALF_LEN / 2, 0, 0);                // B 半場
  const lineMat = flatMat(0xe8f1f5);
  const LW = 0.05;
  const lineX = (x) => plane(LW, 2 * HALF_WID, lineMat, x, 0, 0.003);
  const lineY = (y) => plane(2 * HALF_LEN, LW, lineMat, 0, y, 0.003);
  for (const x of [-HALF_LEN, 0, HALF_LEN, -3, 3]) lineX(x);
  for (const y of [-HALF_WID, HALF_WID]) lineY(y);
  const netGroup = new THREE.Group(); scene.add(netGroup);
  function buildNet(H) {
    for (const o of [...netGroup.children]) netGroup.remove(o);
    const netW = 2 * HALF_WID + 1;
    const mesh = new THREE.Mesh(own(new THREE.PlaneGeometry(netW, 1)), flatMat(0x9fb4c0, 0.18));
    mesh.position.copy(T(0, 0, H - 0.5)); mesh.rotation.y = Math.PI / 2; netGroup.add(mesh);
    const tape = new THREE.Mesh(own(new THREE.BoxGeometry(0.02, 0.07, netW)), own(new THREE.MeshBasicMaterial({ color: 0xffffff })));
    tape.position.copy(T(0, 0, H - 0.035)); netGroup.add(tape);
    const bottom = tape.clone(); bottom.position.copy(T(0, 0, H - 1 + 0.03)); netGroup.add(bottom);
    const postMat = own(new THREE.MeshLambertMaterial({ color: 0x8fa6b3 }));
    for (const y of [-HALF_WID - 1, HALF_WID + 1]) {
      const p = new THREE.Mesh(own(new THREE.CylinderGeometry(0.05, 0.05, H + 0.1, 12)), postMat);
      p.position.copy(T(0, y, (H + 0.1) / 2)); netGroup.add(p);
    }
    // 標誌桿：紅白相間，從網底到網頂上方 0.8 m
    const red = own(new THREE.MeshBasicMaterial({ color: 0xff4d6d })), white = own(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const len = 1 + ANTENNA_ABOVE, n = 9, seg = own(new THREE.CylinderGeometry(0.012, 0.012, len / n, 6));
    for (const y of [-HALF_WID, HALF_WID]) for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(seg, i % 2 ? white : red);
      m.position.copy(T(0, y, H - 1 + (i + 0.5) * len / n)); netGroup.add(m);
    }
  }
  buildNet(opts.netHeight);

  // ---------- 球員 ----------
  const geo = {
    body: own(new THREE.CylinderGeometry(0.2, 0.17, 0.85, 14)), legs: own(new THREE.CylinderGeometry(0.15, 0.11, 0.8, 12)),
    head: own(new THREE.SphereGeometry(0.13, 14, 10)), ring: own(new THREE.RingGeometry(0.42, 0.52, 32)), hit: own(new THREE.CylinderGeometry(0.45, 0.45, 2, 8)),
  };
  const teamMat = { A: own(new THREE.MeshLambertMaterial({ color: TEAM_HEX.A })), B: own(new THREE.MeshLambertMaterial({ color: TEAM_HEX.B })) };
  const legMat = own(new THREE.MeshLambertMaterial({ color: 0x2a3d4c }));
  const skinMat = own(new THREE.MeshLambertMaterial({ color: 0xc9b8a8 }));
  const ringMat = own(new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
  const hitMat = own(new THREE.MeshBasicMaterial({ visible: false }));
  const playersGroup = new THREE.Group(); scene.add(playersGroup);
  let figs = [];
  function makeFigure(p) {
    const g = new THREE.Group();
    const legs = new THREE.Mesh(geo.legs, legMat); legs.position.y = 0.4;
    const body = new THREE.Mesh(geo.body, teamMat[p.team] || teamMat.A); body.position.y = 1.22;
    const head = new THREE.Mesh(geo.head, skinMat); head.position.y = 1.78;
    const ring = new THREE.Mesh(geo.ring, ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.01; ring.visible = false;
    const hit = new THREE.Mesh(geo.hit, hitMat); hit.position.y = 1; hit.userData.id = p.id;
    g.add(legs, body, head, ring, hit);
    const label = h('span', { class: `vb-3d-label team-${p.team}` }, p.label);
    labels.append(label);
    return { p, g, ring, hit, label };
  }

  // ---------- 球與尾跡 ----------
  const ballMesh = new THREE.Mesh(own(new THREE.SphereGeometry(Math.max(BALL_R, 0.14), 16, 12)), own(new THREE.MeshLambertMaterial({ color: 0xfff3c4, emissive: 0x332a10 })));
  const shadow = new THREE.Mesh(own(new THREE.CircleGeometry(0.16, 20)), flatMat(0x000000, 0.45)); shadow.rotation.x = -Math.PI / 2;
  scene.add(ballMesh, shadow);
  const trailGroup = new THREE.Group(); scene.add(trailGroup);
  let trails = [], dataOwned = [];
  const solidMat = new THREE.LineBasicMaterial({ vertexColors: true });
  const dashMat = new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 0.25, gapSize: 0.2, transparent: true, opacity: 0.55 });
  own(solidMat); own(dashMat);

  let replay = null, selected = null, tNow = 0, preset = 'orbit', cam = opts.cam || null;
  function clearData() {
    for (const f of figs) { playersGroup.remove(f.g); f.label.remove(); }
    figs = [];
    for (const o of [...trailGroup.children]) trailGroup.remove(o);
    for (const d of dataOwned) d.dispose();
    dataOwned = []; trails = [];
  }
  function setData(rp) {
    clearData();
    replay = rp;
    for (const p of rp.players) { const f = makeFigure(p); playersGroup.add(f.g); figs.push(f); }
    const b = rp.ball;
    for (const s of rp.segments) {
      const n = s.i1 - s.i0 + 1;
      if (n < 2) continue;
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
      for (let j = 0; j < n; j++) {
        const i = s.i0 + j, v = T(b.x[i], b.y[i], b.z[i]);
        pos[j * 3] = v.x; pos[j * 3 + 1] = v.y; pos[j * 3 + 2] = v.z;
        const c = rampColor(SPEED_RAMP, b.speed[i] / rp.speedMax);
        col[j * 3] = c[0]; col[j * 3 + 1] = c[1]; col[j * 3 + 2] = c[2];
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const low = s.confidence === 'low';
      const line = new THREE.Line(g, low ? dashMat : solidMat);
      if (low) line.computeLineDistances();
      line.frustumCulled = false;
      trailGroup.add(line); dataOwned.push(g);
      trails.push({ s, line, n });
    }
    setTime(tNow);
  }

  // ---------- 視角 ----------
  const orbit = { az: -2.35, el: 0.55, dist: 26, target: new THREE.Vector3(0, 0.8, 0) };
  const follow = { target: new THREE.Vector3(0, 1, 0) };
  function applyOrbit() {
    const { az, el, dist, target } = orbit;
    camera.up.set(0, 1, 0);
    camera.position.set(target.x + dist * Math.cos(el) * Math.cos(az), target.y + dist * Math.sin(el), target.z + dist * Math.cos(el) * Math.sin(az));
    camera.lookAt(target);
  }
  function fitFov(baseVfov) { camera.fov = baseVfov; camera.updateProjectionMatrix(); }
  function applyPreset() {
    const w = host.clientWidth || 1, hh = host.clientHeight || 1, aspect = w / hh;
    camera.aspect = aspect;
    camera.up.set(0, 1, 0);
    if (preset === 'orbit') { fitFov(40); applyOrbit(); }
    else if (preset === 'top') {
      // 長邊順著畫面的長邊：橫向畫面左右是 A／B，直向畫面下方是 A 隊
      const landscape = aspect >= 1;
      camera.up.copy(landscape ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(1, 0, 0));
      const spanU = landscape ? 2 * HALF_LEN + 3 : 2 * HALF_WID + 3, spanV = landscape ? 2 * HALF_WID + 3 : 2 * HALF_LEN + 3;
      const fov = 40, d = Math.max(spanV / 2, spanU / 2 / aspect) / Math.tan(fov * Math.PI / 360);
      camera.position.set(0, d, 0.0001); camera.lookAt(0, 0, 0); fitFov(fov);
    } else if (preset === 'end') { camera.position.copy(T(-HALF_LEN - 8, 0, 4.2)); camera.lookAt(T(0, 0, 1)); fitFov(aspect < 0.9 ? 60 : 44); }
    else if (preset === 'side') { camera.position.copy(T(0, -HALF_WID - 11, 8.5)); camera.lookAt(T(0, 0, 0.4)); fitFov(aspect < 0.9 ? 72 : 46); }
    else if (preset === 'follow') {
      const t = follow.target;
      camera.position.set(t.x - 6.5, t.y + 3.2, t.z + 6.5); camera.lookAt(t); fitFov(aspect < 0.9 ? 62 : 46);
    } else if (preset === 'camera' && cam) {
      // 校正出來的相機：位置 C、旋轉 R（列向量是相機的右、下、前，在球場座標）
      const R = cam.R, r = (i) => T(R[i][0], R[i][1], R[i][2]);
      const xAxis = r(0), yAxis = r(1).negate(), zAxis = r(2).negate();
      camera.position.copy(T(cam.C[0], cam.C[1], cam.C[2]));
      camera.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
      // 和原影片同樣的視角；畫布比影片寬就上下對齊，比影片窄就左右對齊（整個影片畫面都看得到）
      // 像素不是正方形（cam.aspect ≠ 1）時，3D 畫面用真實的比例（把影片的橫向拉伸還原）
      const vAspect = cam.width / (cam.aspect || 1) / cam.height, vfov = 2 * Math.atan(cam.height / 2 / cam.f);
      camera.fov = (aspect >= vAspect ? vfov : 2 * Math.atan(Math.tan(vfov / 2) * vAspect / aspect)) * 180 / Math.PI;
      camera.updateProjectionMatrix();
    }
    camera.updateProjectionMatrix();
  }
  function setPreset(p) {
    if (p === 'camera' && !cam) p = 'orbit';
    preset = p;
    if (p === 'follow') { const bp = ballPos(); if (bp) follow.target.copy(bp); }
    applyPreset(); render();
    opts.onPreset?.(preset);
  }
  // 由目前的鏡頭轉成自由旋轉（使用者拖曳時）
  function toOrbitFromCamera() {
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
    const pos = camera.position.clone();
    // 注視點：視線和高度 0.8 m 平面的交點（找不到就用球場中心）
    let target = new THREE.Vector3(0, 0.8, 0);
    if (dir.y < -0.05) { const s = (0.8 - pos.y) / dir.y; if (s > 0 && s < 80) target = pos.clone().addScaledVector(dir, s); }
    const off = pos.clone().sub(target), dist = off.length();
    orbit.target.copy(target); orbit.dist = Math.max(3, Math.min(60, dist));
    orbit.el = Math.asin(Math.max(-0.2, Math.min(1.55, off.y / dist)));
    orbit.az = Math.atan2(off.z, off.x);
    preset = 'orbit'; opts.onPreset?.(preset);
  }

  // ---------- 每一格 ----------
  const v3 = new THREE.Vector3();
  function ballPos() {
    if (!replay || !replay.times.length) return null;
    const i = indexAt(replay.times, tNow), b = replay.ball;
    if (b.seg[i] < 0 || Math.abs(replay.times[i] - tNow) > 0.2) return null;
    return T(b.x[i], b.y[i], b.z[i]);
  }
  function setTime(t) {
    tNow = t;
    if (!replay || !replay.times.length) { ballMesh.visible = shadow.visible = false; render(); return; }
    const times = replay.times, i = indexAt(times, t), j = Math.min(times.length - 1, i + 1);
    const a = times[j] > times[i] ? Math.max(0, Math.min(1, (t - times[i]) / (times[j] - times[i]))) : 0;
    for (const f of figs) {
      const { x, y } = f.p;
      let px = x[i], py = y[i];
      if (Number.isFinite(x[j]) && Number.isFinite(px)) { px += (x[j] - px) * a; py += (y[j] - py) * a; }
      f.g.visible = Number.isFinite(px);
      if (f.g.visible) f.g.position.copy(T(px, py, 0));
      f.ring.visible = f.p.id === selected;
    }
    const b = replay.ball;
    const has = b.seg[i] >= 0 && (b.seg[j] === b.seg[i] || a < 0.5);
    ballMesh.visible = shadow.visible = has;
    if (has) {
      let bx = b.x[i], by = b.y[i], bz = b.z[i];
      if (b.seg[j] === b.seg[i]) { bx += (b.x[j] - bx) * a; by += (b.y[j] - by) * a; bz += (b.z[j] - bz) * a; }
      ballMesh.position.copy(T(bx, by, bz));
      shadow.position.copy(T(bx, by, 0.004));
      if (preset === 'follow') follow.target.lerp(ballMesh.position, 0.25);
    }
    const lo = indexAt(times, t - TRAIL_SEC);
    for (const tr of trails) {
      const s0 = Math.max(tr.s.i0, lo), s1 = Math.min(tr.s.i1, i);
      if (s1 <= s0) { tr.line.visible = false; continue; }
      tr.line.visible = true;
      tr.line.geometry.setDrawRange(s0 - tr.s.i0, s1 - s0 + 1);
    }
    if (preset === 'follow') applyPreset();
    render();
  }

  // ---------- 名稱標籤（不互相重疊） ----------
  function layoutLabels() {
    const w = host.clientWidth, hh = host.clientHeight, placed = [];
    const items = [];
    for (const f of figs) {
      if (!f.g.visible) { f.label.hidden = true; continue; }
      v3.copy(f.g.position); v3.y += 2.05; v3.project(camera);
      if (v3.z > 1 || v3.x < -1.1 || v3.x > 1.1 || v3.y < -1.1 || v3.y > 1.1) { f.label.hidden = true; continue; }
      f.label.hidden = false;
      items.push({ f, x: (v3.x + 1) / 2 * w, y: (1 - v3.y) / 2 * hh, depth: v3.z });
    }
    items.sort((p, q) => (p.f.p.id === selected ? -1 : q.f.p.id === selected ? 1 : p.depth - q.depth));
    for (const it of items) {
      const lw = it.f.label.offsetWidth || 60, lh = 20;
      let x = Math.max(2, Math.min(w - lw - 2, it.x - lw / 2)), y = it.y - lh;
      for (let k = 0; k < 6; k++) {
        const hit = placed.find(r => x < r.x + r.w && x + lw > r.x && y < r.y + r.h && y + lh > r.y);
        if (!hit) break;
        y = hit.y - lh - 1;
      }
      const hide = y < 0;
      it.f.label.style.visibility = hide ? 'hidden' : 'visible';
      it.f.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      it.f.label.classList.toggle('sel', it.f.p.id === selected);
      if (!hide) placed.push({ x, y, w: lw, h: lh });
    }
  }
  let frames = 0;
  function render() {
    renderer.render(scene, camera);
    frames++;
    layoutLabels();
  }
  function resize() {
    const w = host.clientWidth, hh = host.clientHeight;
    if (!w || !hh) return;
    renderer.setSize(w, hh, false);
    applyPreset(); render();
  }

  // ---------- 操作：拖曳旋轉、縮放、點選球員 ----------
  const pts = new Map(); let pinch = 0, downAt = null;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  dom.addEventListener('pointerdown', (e) => { dom.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); downAt = pts.size === 1 ? [e.clientX, e.clientY, false] : null; });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId);
    const dx = e.clientX - p[0], dy = e.clientY - p[1];
    if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) downAt[2] = true;
    if (downAt && !downAt[2]) return;
    if (preset !== 'orbit') toOrbitFromCamera();
    if (pts.size === 1) { orbit.az += dx * 0.008; orbit.el = Math.max(0.05, Math.min(1.53, orbit.el + dy * 0.006)); }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) orbit.dist = Math.max(3, Math.min(60, orbit.dist * pinch / d)); pinch = d; }
    applyPreset(); render();
  });
  const up = (e) => {
    if (downAt && !downAt[2] && pts.size === 1) pick(e.clientX, e.clientY);
    pts.delete(e.pointerId); pinch = 0; downAt = null;
  };
  dom.addEventListener('pointerup', up);
  dom.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); pinch = 0; downAt = null; });
  dom.addEventListener('wheel', (e) => { e.preventDefault(); if (preset !== 'orbit') toOrbitFromCamera(); orbit.dist = Math.max(3, Math.min(60, orbit.dist * (1 + e.deltaY * 0.001))); applyPreset(); render(); }, { passive: false });
  function pick(cx, cy) {
    const r = dom.getBoundingClientRect();
    ndc.set((cx - r.left) / r.width * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(figs.filter(f => f.g.visible).map(f => f.hit), false);
    opts.onPick?.(hits.length ? hits[0].object.userData.id : null);
  }
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();

  return {
    setData, setTime, setPreset, resize, render,
    setSelected(id) { selected = id; setTime(tNow); },
    setCamera(c) { cam = c; if (preset === 'camera') applyPreset(); render(); },
    setNetHeight(H) { buildNet(H); render(); },
    get preset() { return preset; },
    /** 測試用：目前畫面上球員標籤與畫格數。 */
    info() { return { frames, preset, players: figs.length, trails: trails.length, visiblePlayers: figs.filter(f => f.g.visible).length, ball: ballMesh.visible }; },
    /** 測試用：重畫一次並在同一個工作裡讀出畫面（不需要 preserveDrawingBuffer）。 */
    snapshot() { render(); return renderer.domElement.toDataURL('image/png'); },
    /** 測試用：把 3D 點投影到畫布像素（用目前的鏡頭）。 */
    projectToCanvas(x, y, z) { const p = T(x, y, z).project(camera); return [(p.x + 1) / 2 * host.clientWidth, (1 - p.y) / 2 * host.clientHeight]; },
    dispose() {
      ro.disconnect(); clearData();
      for (const o of owned) o.dispose?.();
      renderer.dispose(); renderer.forceContextLoss?.();
      dom.remove(); labels.remove();
    },
  };
}
