// The landing page's 3D model: a few hundred chrome pixels that rearrange into the shapes in pixels.jsx.
// Drag turns it, the pointer pushes pixels aside, a click asks for the next shape. Loaded only on the landing page.
import { ACESFilmicToneMapping, Color, Group, InstancedMesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Plane, PMREMGenerator, Raycaster, Scene, Vector2, Vector3, WebGLRenderer } from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const CHROME = new Color("#e4e3da"), CARBON = new Color("#2c2c26"), YELLOW = new Color("#ffe900");

/** Rows of characters to pixels in space: the filing is a flat page with raised lines, the rest are puffed up. */
export function voxels(rows, flat) {
  const w = rows[0].length, h = rows.length, out = [];
  const solid = (x, y) => (rows[y]?.[x] ?? ".") !== ".";
  const depth = (x, y) => { // steps to the nearest edge, so the middle is thickest
    for (let r = 1; r < 3; r++) if (!solid(x - r, y) || !solid(x + r, y) || !solid(x, y - r) || !solid(x, y + r)) return r - 1;
    return 2;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!solid(x, y)) continue;
    const at = (z, ink = CHROME) => out.push({ x: x - (w - 1) / 2, y: (h - 1) / 2 - y, z, ink });
    if (flat) { at(-0.5); at(0.5, { "-": CARBON, "=": YELLOW }[rows[y][x]]); continue; }
    const d = depth(x, y);
    for (let z = -d; z <= d; z++) at(z);
  }
  return out;
}

export function start(canvas, shapes, { still, onClick }) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true }); // throws without WebGL: the caller keeps the flat shape
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  const scene = new Scene(), camera = new PerspectiveCamera(30, 1, 1, 100), group = new Group();
  const env = new PMREMGenerator(renderer);
  scene.environment = env.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.add(group);

  const targets = Object.fromEntries(Object.entries(shapes).map(([k, rows]) => [k, voxels(rows, k === "filing")]));
  const count = Math.max(...Object.values(targets).map((t) => t.length));
  const material = new MeshStandardMaterial({ metalness: 1, roughness: 0.12, envMapIntensity: 1.7 });
  const geometry = new RoundedBoxGeometry(0.97, 0.97, 0.97, 3, 0.16);
  const mesh = new InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;
  group.add(mesh);
  const bits = Array.from({ length: count }, () => {
    const p = new Vector3().randomDirection().multiplyScalar(4 + Math.random() * 5);
    return { p, v: new Vector3(), to: p.clone(), size: 0, toSize: 1, spin: 0, wait: 0, ink: CHROME.clone(), toInk: CHROME };
  });

  let clock = 0;
  function show(name) {
    const t = targets[name];
    bits.forEach((b, i) => {
      const v = t[i % t.length], spare = i >= t.length; // spare pixels shrink into place behind the others
      b.to.set(v.x, v.y, v.z); b.toInk = v.ink; b.toSize = spare ? 0 : 1;
      b.wait = clock + (still ? 0 : Math.random() * 0.35); b.spin = still ? 0 : (Math.random() - 0.5) * 5;
    });
  }

  const turn = { x: 0.12, y: -0.5, vx: 0, vy: 0 }, pointer = new Vector2(), ray = new Raycaster(), plane = new Plane(), hit = new Vector3(), away = new Vector3(), dummy = new Object3D();
  let over = false, down = null, moved = 0, last = performance.now(), frame = 0, visible = true;
  const place = (e) => { const r = canvas.getBoundingClientRect(); pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2); };
  const on = {
    pointermove(e) {
      place(e); over = true;
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      down = { x: e.clientX, y: e.clientY }; moved += Math.abs(dx) + Math.abs(dy);
      turn.vy = dx * 0.008; turn.vx = dy * 0.005; turn.y += turn.vy; turn.x += turn.vx;
    },
    pointerdown(e) { place(e); down = { x: e.clientX, y: e.clientY }; moved = 0; canvas.setPointerCapture(e.pointerId); },
    pointerup(e) { if (down && moved < 6) onClick(); down = null; if (e.pointerType !== "mouse") over = false; },
    pointercancel() { down = null; over = false; },
    pointerleave() { over = false; },
  };
  for (const [type, fn] of Object.entries(on)) canvas.addEventListener(type, fn);

  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.position.z = 17 / Math.min(1, camera.aspect) / Math.tan((15 * Math.PI) / 180) / 2 + 2; camera.updateProjectionMatrix();
  });
  resize.observe(canvas);
  const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) { last = performance.now(); cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); } });
  seen.observe(canvas);

  function draw(now) {
    if (!visible) return;
    const dt = Math.min(0.033, (now - last) / 1000); last = now; clock += dt;
    if (!down) { turn.y += turn.vy; turn.x += turn.vx; turn.vx *= 0.94; turn.vy *= 0.94; turn.x += (0.12 - turn.x) * 0.02; }
    turn.x = Math.max(-1, Math.min(1, turn.x));
    group.rotation.set(turn.x, turn.y + (still ? 0 : Math.sin(clock * 0.5) * 0.35), 0);
    group.updateMatrixWorld();
    let push = false;
    if (over && !down) { // where the pointer meets the model's middle plane, in the model's own space
      ray.setFromCamera(pointer, camera);
      plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(away).negate(), group.position);
      push = !!ray.ray.intersectPlane(plane, hit);
      if (push) group.worldToLocal(hit);
    }
    for (let i = 0; i < count; i++) {
      const b = bits[i];
      if (clock >= b.wait) {
        away.copy(b.to);
        if (push) {
          const d = b.to.distanceTo(hit), near = Math.max(0, 1 - d / 3.4);
          if (near) away.addScaledVector(away.clone().sub(hit).normalize(), near * near * 2.6);
        }
        if (still) b.p.copy(away);
        else { b.v.addScaledVector(away.sub(b.p), 70 * dt).multiplyScalar(Math.exp(-11 * dt)); b.p.addScaledVector(b.v, dt); }
        b.size += (b.toSize - b.size) * (still ? 1 : 1 - Math.exp(-7 * dt));
        b.ink.lerp(b.toInk, still ? 1 : 1 - Math.exp(-6 * dt));
        b.spin *= Math.exp(-5 * dt);
      }
      dummy.position.copy(b.p); dummy.rotation.set(b.spin, b.spin * 0.7, 0); dummy.scale.setScalar(Math.max(b.size, 0.0001)); dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix); mesh.setColorAt(i, b.ink);
    }
    mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
    renderer.render(scene, camera);
    frame = requestAnimationFrame(draw);
  }

  return {
    show,
    stop() {
      visible = false; cancelAnimationFrame(frame); resize.disconnect(); seen.disconnect();
      for (const [type, fn] of Object.entries(on)) canvas.removeEventListener(type, fn);
      geometry.dispose(); material.dispose(); scene.environment.dispose(); env.dispose(); renderer.dispose();
    },
  };
}
