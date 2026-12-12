// 3D 人形：用姿勢模型的 3D 關節點畫出發光骨架。珊瑚色＝目前這一下；青色＝最快的一下在同一階段的姿勢。
// 單一鏡頭推出來的 3D 深度有誤差，這個視圖用來理解動作形狀，不用來量角度。
import * as THREE from '../../vendor/three/three.module.min.js';

const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const UP = new THREE.Vector3(0, 1, 0);

function makeFigure(color, opacity) {
  const g = new THREE.Group();
  const core = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity });
  const glow = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16 * opacity, blending: THREE.AdditiveBlending, depthWrite: false });
  const cyl = new THREE.CylinderGeometry(1, 1, 1, 10, 1);
  const sph = new THREE.SphereGeometry(1, 14, 10);
  const bones = BONES.map(() => {
    const m = new THREE.Mesh(cyl, core), h = new THREE.Mesh(cyl, glow);
    g.add(m, h); return [m, h];
  });
  const joints = JOINTS.map(() => { const m = new THREE.Mesh(sph, core); m.scale.setScalar(0.028); g.add(m); return m; });
  const head = new THREE.Mesh(sph, core), headGlow = new THREE.Mesh(sph, glow);
  head.scale.setScalar(0.095); headGlow.scale.setScalar(0.14);
  g.add(head, headGlow);
  // 槓鈴
  const barMat = new THREE.MeshBasicMaterial({ color: 0xdce8ee, transparent: true, opacity: 0.85 * opacity });
  const bar = new THREE.Mesh(cyl, barMat);
  const plateGeo = new THREE.CylinderGeometry(0.225, 0.225, 0.04, 28);
  const plateMat = new THREE.MeshBasicMaterial({ color: 0x5fe3f0, transparent: true, opacity: 0.22 * opacity, depthWrite: false });
  const pl = new THREE.Mesh(plateGeo, plateMat), pr = new THREE.Mesh(plateGeo, plateMat);
  const barGroup = new THREE.Group(); barGroup.add(bar, pl, pr); g.add(barGroup);
  const v = Array.from({ length: 33 }, () => new THREE.Vector3());
  const tmp = new THREE.Vector3(), q = new THREE.Quaternion();
  return {
    group: g,
    /** world: [[x,y,z]×33]（MediaPipe 世界座標，y 向下）。showBar 決定是否畫槓鈴。 */
    update(world, showBar) {
      if (!world) { g.visible = false; return; }
      g.visible = true;
      let floor = -Infinity;
      for (const i of [27, 28, 29, 30, 31, 32]) floor = Math.max(floor, world[i][1]);
      for (let i = 0; i < 33; i++) v[i].set(world[i][0], floor - world[i][1], -world[i][2]);
      BONES.forEach(([a, b], i) => {
        const [m, h] = bones[i];
        tmp.subVectors(v[b], v[a]);
        const len = tmp.length() || 1e-6;
        q.setFromUnitVectors(UP, tmp.normalize());
        for (const [mesh, rad] of [[m, 0.02], [h, 0.05]]) {
          mesh.position.copy(v[a]).addScaledVector(tmp, len / 2);
          mesh.quaternion.copy(q);
          mesh.scale.set(rad, len, rad);
        }
      });
      JOINTS.forEach((j, i) => joints[i].position.copy(v[j]));
      head.position.copy(v[7]).add(v[8]).multiplyScalar(0.5);
      head.position.lerp(v[0], 0.25);
      headGlow.position.copy(head.position);
      barGroup.visible = !!showBar;
      if (showBar) {
        const mid = tmp.copy(v[15]).add(v[16]).multiplyScalar(0.5);
        // 槓鈴方向：左右手腕的連線（深度估計不穩，只取水平分量）
        const dir = new THREE.Vector3().subVectors(v[15], v[16]); dir.y = 0;
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize();
        q.setFromUnitVectors(UP, dir);
        bar.position.copy(mid); bar.quaternion.copy(q); bar.scale.set(0.014, 2.0, 0.014);
        pl.position.copy(mid).addScaledVector(dir, 0.82); pl.quaternion.copy(q);
        pr.position.copy(mid).addScaledVector(dir, -0.82); pr.quaternion.copy(q);
      }
    },
  };
}

export function createViewer3D(host, { raw, res }) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
  catch { return null; }
  const frames = raw.frames;
  if (!frames.some(f => f.world)) { renderer.dispose(); return null; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  host.textContent = '';
  host.appendChild(renderer.domElement);
  renderer.domElement.style.touchAction = 'none';
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
  const grid = new THREE.GridHelper(6, 24, 0x2a4a60, 0x16293a);
  scene.add(grid);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.57, 48), new THREE.MeshBasicMaterial({ color: 0x1d3243, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.002; scene.add(ring);
  const me = makeFigure(0xff7a59, 1), ghost = makeFigure(0x5fe3f0, 0.5);
  scene.add(ghost.group, me.group);
  ghost.group.visible = false;

  // 最快的一下，當作對照的影子
  const best = res.reps.length >= 2 ? res.reps[res.summary.bestRep - 1] : null;
  const span = r => ({ a: r.ecc ? r.ecc.tStart : r.tStart, b: r.tStart, c: r.tEnd });
  const idx = (time) => { let lo = 0, hi = frames.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t < time) lo = m + 1; else hi = m; } return lo; };
  // 世界座標逐格抖動明顯，做 5 格移動平均
  const smooth = (i) => {
    const out = Array.from({ length: 33 }, () => [0, 0, 0]); let n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(frames.length - 1, i + 2); k++) {
      const w = frames[k].world; if (!w) continue; n++;
      for (let j = 0; j < 33; j++) { out[j][0] += w[j][0]; out[j][1] += w[j][1]; out[j][2] += w[j][2]; }
    }
    if (!n) return null;
    for (let j = 0; j < 33; j++) { out[j][0] /= n; out[j][1] /= n; out[j][2] /= n; }
    return out;
  };

  let az = res.view && res.view.facing < 0 ? -0.6 : 0.6, elv = 0.16, dist = 4.3, showGhost = true, t = 0;
  const target = new THREE.Vector3(0, 0.85, 0);
  function place() {
    camera.position.set(target.x + dist * Math.sin(az) * Math.cos(elv), target.y + dist * Math.sin(elv), target.z + dist * Math.cos(az) * Math.cos(elv));
    camera.lookAt(target);
  }
  function render() {
    const i = idx(t);
    me.update(smooth(i), res.hasBar);
    let g = null;
    if (best && showGhost) {
      const cur = res.reps.find(r => { const s = span(r); return t >= s.a && t <= s.c; });
      if (cur && cur !== best) {
        const s = span(cur), bs = span(best);
        const tb = t < s.b ? bs.a + (t - s.a) / Math.max(1e-3, s.b - s.a) * (bs.b - bs.a) : bs.b + (t - s.b) / Math.max(1e-3, s.c - s.b) * (bs.c - bs.b);
        g = smooth(idx(tb));
      }
    }
    ghost.update(g, false);
    place();
    renderer.render(scene, camera);
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
    camera.aspect = w / h; camera.updateProjectionMatrix();
    render();
  }
  // 拖曳旋轉、滾輪或雙指縮放
  const pts = new Map(); let pinch = 0;
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', (e) => { dom.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId);
    if (pts.size === 1) { az -= (e.clientX - p[0]) * 0.008; elv = Math.max(-0.2, Math.min(1.3, elv + (e.clientY - p[1]) * 0.006)); }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) dist = Math.max(2, Math.min(9, dist * pinch / d)); pinch = d; }
    render();
  });
  const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
  dom.addEventListener('pointerup', up); dom.addEventListener('pointercancel', up);
  dom.addEventListener('wheel', (e) => { e.preventDefault(); dist = Math.max(2, Math.min(9, dist * (1 + Math.sign(e.deltaY) * 0.08))); render(); }, { passive: false });
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();
  return {
    hasGhost: !!best,
    setTime(time) { t = time; render(); },
    setView(name) { const f = res.view?.facing ?? 1; if (name === 'side') { az = 0; elv = 0.05; } else if (name === 'front') { az = f * Math.PI / 2; elv = 0.05; } else if (name === 'top') { az = 0; elv = 1.25; } else { az = f * 0.6; elv = 0.16; } render(); },
    setGhost(on) { showGhost = on; render(); },
    dispose() { ro.disconnect(); renderer.dispose(); dom.remove(); },
  };
}
