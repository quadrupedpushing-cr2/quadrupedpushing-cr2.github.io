// Whole-Body Quadrupedal Pushing: interactive 3D replay of recorded Isaac Lab rollouts.
// Each rollout stores every robot link pose and the object pose at 25 fps (int16, gzip), plus the goal pose.
// Nothing is animated by hand: the viewer interpolates the recorded poses and computes the goal errors live.

const host = document.querySelector('[data-replay]');
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const C1 = { pos: 0.15, yaw: 15 }; // success criterion 1: 15 cm and 15 degrees

function webglOk() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (e) {
    return false;
  }
}

const q = (s) => host.querySelector(s);
const qa = (s) => Array.from(host.querySelectorAll(s));

function fail(msg) {
  const t = q('[data-loading-text]');
  if (t) t.textContent = msg;
  const sp = q('.spinner');
  if (sp) sp.remove();
}

if (host) {
  if (!webglOk() || !('DecompressionStream' in window)) {
    fail('3D replay needs WebGL. Watch the video above instead.');
  } else {
    const near = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      near.disconnect();
      start().catch((err) => {
        console.error(err);
        fail('The 3D replay could not load. Watch the video above instead.');
      });
    }, { rootMargin: '500px 0px' });
    near.observe(host);
  }
}

// A request can be cancelled by the browser (seen while a smooth scroll is still running), so retry a few times.
async function fetchRetry(url, as) {
  let err;
  for (let k = 0; k < 4; k += 1) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return as === 'json' ? await res.json() : await res.arrayBuffer();
    } catch (e) {
      err = e;
      await new Promise((r) => setTimeout(r, 300 * (k + 1)));
    }
  }
  throw err;
}

async function readBin(url) {
  const buf = await fetchRetry(url, 'buffer');
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] === 0x1f && head[1] === 0x8b) {
    // gzip bytes as served by GitHub Pages; inflate in the browser
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }
  return buf; // already inflated by the server
}

// light studio floor with small registration crosses, as in the rendered videos
function floorTexture(THREE) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f3f2ee';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(17,19,22,0.20)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(116, 128); g.lineTo(140, 128);
  g.moveTo(128, 116); g.lineTo(128, 140);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// The episode picker: the recorded objects in 3D, to scale, standing on a thumbwheel. The object at the front is the
// episode on show. Drag to spin (it snaps to the nearest object), click an object or use the arrows to bring it round.
function makeWheel(THREE, el, { onPreview, onPick }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0xffffff, 0);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.className = 'wheel__canvas';
  el.prepend(canvas);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd6d1c6, 1.9));
  const key = new THREE.DirectionalLight(0xffffff, 1.7);
  key.position.set(-2.5, -4, 5);
  const rim = new THREE.DirectionalLight(0xe8efff, 0.7);
  rim.position.set(3, 2, 2.5);
  scene.add(key, rim);
  const camera = new THREE.PerspectiveCamera(26, 3, 0.1, 60);
  camera.up.set(0, 0, 1);
  const S = 0.46; // radians between neighbouring objects
  const R = 3.1; // wheel radius, in units of the largest object's footprint
  const ring = new THREE.Group();
  scene.add(ring);
  // a soft contact shadow under each object
  const sc = document.createElement('canvas');
  sc.width = sc.height = 64;
  const g = sc.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(17,19,22,.34)');
  grad.addColorStop(1, 'rgba(17,19,22,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const shadowMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false });
  const neutral = new THREE.Color('#cfccc5');
  let items = [];
  let angle = 0;
  let vel = 0;
  let target = null;
  let front = 0;
  let chosen = 0;
  let dirty = true;

  function resize() {
    const w = el.clientWidth; const h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep three or four objects in view, whatever the width
    const d = Math.max(3.4, 2.45 / (Math.tan(THREE.MathUtils.degToRad(13)) * camera.aspect));
    camera.position.set(0, -R - d, 0.42 + 0.27 * d);
    camera.lookAt(0, -R, 0.42);
    camera.updateProjectionMatrix();
    dirty = true;
  }
  new ResizeObserver(resize).observe(el);

  function set(list, color, sel) {
    items.forEach((it) => { it.mesh.geometry.dispose(); it.mat.dispose(); });
    ring.clear();
    const base = new THREE.Color(color).offsetHSL(0, 0, 0.06);
    const max = Math.max(...list.map((e) => Math.max(e.size[0], e.size[1])));
    items = list.map((e, i) => {
      const k = 1 / max;
      let geo;
      if (e.shape === 'cuboid') geo = new THREE.BoxGeometry(e.size[0] * k, e.size[1] * k, e.size[2] * k);
      else { geo = new THREE.CylinderGeometry(e.size[0] * k / 2, e.size[0] * k / 2, e.size[2] * k, 48); geo.rotateX(Math.PI / 2); }
      const mat = new THREE.MeshStandardMaterial({ color: base.clone(), roughness: 0.32, metalness: 0.04 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.z = (e.size[2] * k) / 2;
      mesh.userData.index = i;
      const holder = new THREE.Group();
      holder.rotation.z = 0.55;
      holder.add(mesh);
      const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5 * Math.max(e.size[0], e.size[1]) * k + 0.2, 1.5 * Math.max(e.size[0], e.size[1]) * k + 0.2), shadowMat);
      shadow.position.z = 0.002;
      const slot = new THREE.Group();
      slot.position.set(R * Math.sin(i * S), -R * Math.cos(i * S), 0);
      slot.rotation.z = i * S;
      slot.add(shadow, holder);
      ring.add(slot);
      return { slot, holder, mesh, mat, base };
    });
    angle = sel * S;
    front = chosen = sel;
    target = null;
    vel = 0;
    dirty = true;
  }

  const clampIndex = (i) => Math.min(Math.max(i, 0), items.length - 1);
  function select(i, animate = true) {
    if (!items.length) return;
    chosen = clampIndex(i);
    if (animate) target = chosen * S;
    else { angle = chosen * S; target = null; }
    dirty = true;
  }
  function settle() {
    const i = clampIndex(Math.round(angle / S));
    if (i !== chosen) { chosen = i; onPick(i); }
  }

  // drag to spin, with a little momentum; a tap picks the object under the pointer
  const ray = new THREE.Raycaster();
  let drag = null;
  canvas.style.touchAction = 'pan-y';
  canvas.addEventListener('pointerdown', (e) => {
    if (!items.length) return;
    drag = { x: e.clientX, last: e.clientX, t: performance.now(), moved: 0 };
    vel = 0;
    target = null;
    canvas.setPointerCapture(e.pointerId);
    el.classList.add('is-grabbing');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.last;
    const now = performance.now();
    const perPx = S / Math.max(50, el.clientWidth / 3.2);
    angle = Math.min(Math.max(angle - dx * perPx, -0.35 * S), (items.length - 0.65) * S);
    vel = (-dx * perPx) / Math.max(0.008, (now - drag.t) / 1000);
    drag.last = e.clientX;
    drag.t = now;
    drag.moved += Math.abs(dx);
    dirty = true;
  });
  const end = (e) => {
    if (!drag) return;
    el.classList.remove('is-grabbing');
    const tap = drag.moved < 6;
    drag = null;
    if (tap) {
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects(items.map((it) => it.mesh))[0];
      target = (hit ? hit.object.userData.index : clampIndex(Math.round(angle / S))) * S;
    } else {
      target = clampIndex(Math.round((angle + vel * 0.18) / S)) * S;
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointermove', (e) => {
    if (drag || !items.length) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    canvas.style.cursor = ray.intersectObjects(items.map((it) => it.mesh)).length ? 'pointer' : 'grab';
  });

  function tick(dt) {
    if (!items.length) return;
    if (target !== null && !drag) {
      angle += (target - angle) * Math.min(1, dt * 9);
      if (Math.abs(target - angle) < 1e-3) { angle = target; target = null; settle(); }
      dirty = true;
    }
    const f = clampIndex(Math.round(angle / S));
    if (f !== front) { front = f; onPreview(f); }
    // the object at the front turns slowly, so it reads as 3D
    if (!reduce) { items[front].holder.rotation.z += dt * 0.45; dirty = true; }
    if (!dirty) return;
    dirty = false;
    ring.rotation.z = -angle;
    items.forEach((it, i) => {
      const a = Math.abs(i * S - angle);
      it.slot.visible = a < 1.5;
      const k = Math.min(1, a / (1.4 * S));
      it.mat.color.copy(it.base).lerp(neutral, 0.78 * k);
      it.holder.scale.setScalar(1 - 0.12 * k);
    });
    renderer.render(scene, camera);
  }
  // its own loop, running only while the wheel is on screen
  let visible = false;
  let raf = 0;
  let last = 0;
  const loop = (now) => {
    raf = 0;
    if (!visible) return;
    tick(Math.min((now - (last || now)) / 1000, 0.05));
    last = now;
    raf = requestAnimationFrame(loop);
  };
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !raf) { last = 0; raf = requestAnimationFrame(loop); }
  }).observe(el);

  return { set, select, step(dir) { select(chosen + dir); } };
}

// Each robot's first rollout (<robot>-quad) carries its meshes and the film episode. The other recorded episodes
// (<robot>-eps.json, <robot>-eNN.bin.gz from tools/site_episodes.py) carry only motion, on the same links.
const bases = new Map();
function getBase(robot) {
  if (!bases.has(robot)) {
    bases.set(robot, Promise.all([
      fetchRetry(`./assets/rollouts/${robot}-quad.json`, 'json'),
      readBin(`./assets/rollouts/${robot}-quad.bin.gz`),
    ]).then(([meta, bin]) => ({ meta, bin, geoms: null })).catch((err) => { bases.delete(robot); throw err; }));
  }
  return bases.get(robot);
}

function robotGeoms(THREE, base) {
  if (base.geoms) return base.geoms;
  const { meta, bin } = base;
  const mats = new Map();
  const material = (color) => {
    if (!mats.has(color)) mats.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.48, metalness: 0.05 }));
    return mats.get(color);
  };
  const painted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
  base.geoms = meta.geoms.map((g) => {
    const qv = new Int16Array(bin, g.pos, g.vcount * 3);
    const pos = new Float32Array(qv.length);
    for (let i = 0; i < qv.length; i += 1) pos[i] = qv[i] * g.scale;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const Index = g.wide ? Uint32Array : Uint16Array;
    geo.setIndex(new THREE.BufferAttribute(new Index(bin, g.idx, g.icount), 1));
    if (g.nrm !== undefined) geo.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bin, g.nrm, g.vcount * 3), 3, true));
    else geo.computeVertexNormals();
    if (g.col !== undefined) {
      const c8 = new Uint8Array(bin, g.col, g.vcount * 3);
      const c = new Float32Array(c8.length);
      const tmp = new THREE.Color();
      for (let i = 0; i < c8.length; i += 3) {
        tmp.setRGB(c8[i] / 255, c8[i + 1] / 255, c8[i + 2] / 255, THREE.SRGBColorSpace);
        c[i] = tmp.r; c[i + 1] = tmp.g; c[i + 2] = tmp.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return { geo, mats: painted };
    }
    (g.groups || []).forEach((gr, k) => geo.addGroup(gr.start, gr.count, k));
    return { geo, mats: (g.groups || [{ color: '#888888' }]).map((gr) => material(gr.color)) };
  });
  return base.geoms;
}

async function loadShow(THREE, robot, info) {
  const base = await getBase(robot);
  let meta = base.meta;
  let bin = base.bin;
  if (info && info.file !== `${robot}-quad`) {
    bin = await readBin(`./assets/rollouts/${info.file}.bin.gz`);
    const color = base.meta.object.color;
    meta = {
      meshes: base.meta.meshes,
      motion: { fps: 25, frames: info.frames, bodies: info.bodies, pscale: info.pscale, pos: info.pos, quat: info.quat },
      object: info.shape === 'cuboid' ? { shape: 'cuboid', size: info.size, color } : { shape: 'cylinder', radius: info.size[0] / 2, height: info.size[2], color },
      goal: info.goal,
      start: info.start,
    };
  }
  const name = `${robot}:${info ? info.env : 'film'}`;
  const root = new THREE.Group();
  const geoms = robotGeoms(THREE, base);

  const M = meta.motion;
  const B = M.bodies;
  const F = M.frames;
  const nodes = Array.from({ length: B }, () => {
    const n = new THREE.Object3D();
    root.add(n);
    return n;
  });
  meta.meshes.forEach((mm) => {
    const mesh = new THREE.Mesh(geoms[mm.geom].geo, geoms[mm.geom].mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    nodes[mm.link].add(mesh);
  });

  // the pushed object (last body) and its goal: a translucent green copy with crisp edges
  const goalMat = new THREE.MeshStandardMaterial({ color: 0x4fbf7f, transparent: true, opacity: 0.28, roughness: 0.4, depthWrite: false });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x2f9e5f, transparent: true, opacity: 0.9 });
  const goal = new THREE.Object3D();
  let shape;
  if (meta.object.shape === 'cuboid') {
    shape = new THREE.BoxGeometry(...meta.object.size);
  } else {
    shape = new THREE.CylinderGeometry(meta.object.radius, meta.object.radius, meta.object.height, 72);
    shape.rotateX(Math.PI / 2);
  }
  const objColor = new THREE.Color(meta.object.color || '#4f9fc2').offsetHSL(0, 0, 0.1);
  const obj = new THREE.Mesh(shape, new THREE.MeshStandardMaterial({ color: objColor, roughness: 0.25, metalness: 0.05 }));
  obj.castShadow = true;
  obj.receiveShadow = true;
  nodes[B - 1].add(obj);
  const goalBody = new THREE.Mesh(shape, goalMat);
  goalBody.renderOrder = 2;
  goal.add(goalBody);
  goal.add(new THREE.LineSegments(new THREE.EdgesGeometry(shape, 25), edgeMat));
  goal.position.fromArray(meta.goal.pos);
  const [gw, gx, gy, gz] = meta.goal.quat;
  goal.quaternion.set(gx, gy, gz, gw);
  root.add(goal);

  // decode the recorded poses once
  const P = new Int16Array(bin, M.pos, F * B * 3);
  const Q = new Int16Array(bin, M.quat, F * B * 4);
  const ps = M.pscale;

  // per-frame object pose, robot centroid and goal errors
  const goalYaw = 2 * Math.atan2(gz, gw);
  const objXY = new Float32Array(F * 2);
  const robotXY = new Float32Array(F * 2);
  const ep = new Float32Array(F);
  const eyaw = new Float32Array(F);
  for (let f = 0; f < F; f += 1) {
    const o = (f * B + B - 1) * 3;
    const x = P[o] * ps;
    const y = P[o + 1] * ps;
    objXY[f * 2] = x;
    objXY[f * 2 + 1] = y;
    const k = (f * B + B - 1) * 4;
    const w = Q[k] / 32767; const qx = Q[k + 1] / 32767; const qy = Q[k + 2] / 32767; const qz = Q[k + 3] / 32767;
    const yaw = Math.atan2(2 * (w * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
    let d = yaw - goalYaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    ep[f] = Math.hypot(x - meta.goal.pos[0], y - meta.goal.pos[1]);
    eyaw[f] = Math.abs(d) * 180 / Math.PI;
    let sx = 0; let sy = 0;
    for (let b = 0; b < B - 1; b += 1) { sx += P[(f * B + b) * 3]; sy += P[(f * B + b) * 3 + 1]; }
    robotXY[f * 2] = (sx / (B - 1)) * ps;
    robotXY[f * 2 + 1] = (sy / (B - 1)) * ps;
  }
  // phases: approach until the object first moves 3 cm; placed once it stays within 15 cm and 15 degrees
  let pushStart = F - 1;
  for (let f = 0; f < F; f += 1) {
    if (Math.hypot(objXY[f * 2] - objXY[0], objXY[f * 2 + 1] - objXY[1]) > 0.03) { pushStart = f; break; }
  }
  let placedAt = null;
  for (let f = F - 1; f >= 0; f -= 1) {
    if (ep[f] < C1.pos && eyaw[f] < C1.yaw) placedAt = f;
    else break;
  }

  // the object's path on the floor, revealed as it is travelled
  const trailPos = new Float32Array(F * 3);
  for (let f = 0; f < F; f += 1) {
    trailPos[f * 3] = objXY[f * 2];
    trailPos[f * 3 + 1] = objXY[f * 2 + 1];
    trailPos[f * 3 + 2] = 0.004;
  }
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0x111316, transparent: true, opacity: 0.55 }));
  trail.renderOrder = 1;
  root.add(trail);
  const startRing = new THREE.Mesh(
    new THREE.RingGeometry(0.05, 0.075, 40),
    new THREE.MeshBasicMaterial({ color: 0x111316, transparent: true, opacity: 0.45 }),
  );
  startRing.position.set(objXY[0], objXY[1], 0.005);
  root.add(startRing);

  const qa1 = new THREE.Quaternion();
  const qb1 = new THREE.Quaternion();
  function pose(t) {
    const fr = Math.min(Math.max(t, 0) * M.fps, F - 1);
    const i = Math.floor(fr);
    const j = Math.min(i + 1, F - 1);
    const a = fr - i;
    for (let b = 0; b < B; b += 1) {
      const pi = (i * B + b) * 3;
      const pj = (j * B + b) * 3;
      nodes[b].position.set(
        (P[pi] + (P[pj] - P[pi]) * a) * ps,
        (P[pi + 1] + (P[pj + 1] - P[pi + 1]) * a) * ps,
        (P[pi + 2] + (P[pj + 2] - P[pi + 2]) * a) * ps,
      );
      const qi = (i * B + b) * 4;
      const qj = (j * B + b) * 4;
      qa1.set(Q[qi + 1], Q[qi + 2], Q[qi + 3], Q[qi]).normalize();
      qb1.set(Q[qj + 1], Q[qj + 2], Q[qj + 3], Q[qj]).normalize();
      nodes[b].quaternion.slerpQuaternions(qa1, qb1, a);
    }
    trailGeo.setDrawRange(0, i + 1);
    return { i, a };
  }
  const lerpAt = (arr, t, stride = 1, off = 0) => {
    const fr = Math.min(Math.max(t, 0) * M.fps, F - 1);
    const i = Math.floor(fr);
    const j = Math.min(i + 1, F - 1);
    const a = fr - i;
    return arr[i * stride + off] + (arr[j * stride + off] - arr[i * stride + off]) * a;
  };

  const startV = new THREE.Vector3().fromArray(meta.start);
  const goalV = new THREE.Vector3().fromArray(meta.goal.pos);
  const dir = goalV.clone().sub(startV).setZ(0).normalize();
  const span = goalV.clone().sub(startV).setZ(0).length();
  return {
    name,
    robot,
    info,
    root,
    trail,
    startRing,
    pose,
    lerpAt,
    ep, eyaw, objXY, robotXY,
    F, fps: M.fps,
    dur: (F - 1) / M.fps,
    pushStart, placedAt,
    title: meta.title || '',
    baseAz: Math.atan2(-dir.x, dir.y) - Math.PI / 2,
    reach: Math.max(2.0, 0.55 * span + 1.0),
  };
}

async function start() {
  const THREE = await import('three');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');

  const view = q('[data-view]');
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');

  const BG = 0xf3f2ee;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.Fog(BG, 10, 26);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d4ca, 1.55));
  const key = new THREE.DirectionalLight(0xffffff, 2.3);
  key.position.set(-3.5, -4.5, 8);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 25 });
  key.shadow.radius = 5;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xe4ecff, 0.55);
  fill.position.set(5, 4, 3);
  scene.add(fill);
  const tex = floorTexture(THREE);
  tex.repeat.set(70, 70);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0 }));
  floor.receiveShadow = true;
  scene.add(floor);

  const camera = new THREE.PerspectiveCamera(32, 16 / 10, 0.05, 120);
  camera.up.set(0, 0, 1);
  view.prepend(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 1.6;
  controls.maxDistance = 16;
  controls.maxPolarAngle = Math.PI / 2 - 0.06;
  controls.enableZoom = false; // enabled after the visitor engages, so the page still scrolls
  canvas.style.touchAction = 'pan-y'; // horizontal drags orbit, vertical swipes scroll the page

  // ---- UI handles
  const ui = {
    ep: q('[data-ep]'), eyaw: q('[data-eyaw]'), time: q('[data-time]'), dur: q('[data-dur]'),
    scrub: q('[data-scrub]'), play: q('[data-playpause]'), phase: q('[data-phase]'),
    verdict: q('[data-verdict]'), verdictText: q('[data-verdict-text]'), spark: q('[data-spark]'),
    trail: q('[data-trail]'), fallback: q('[data-fallback]'),
  };

  // ---- state
  const cache = new Map();
  const getShow = (robot, ep = null) => {
    const key = `${robot}:${ep ? ep.env : 'film'}`;
    if (!cache.has(key)) {
      cache.set(key, loadShow(THREE, robot, ep).catch((err) => { cache.delete(key); throw err; }));
    }
    return cache.get(key);
  };
  const episodeLists = new Map();
  const getEpisodes = (robot) => {
    if (!episodeLists.has(robot)) {
      episodeLists.set(robot, fetchRetry(`./assets/rollouts/${robot}-eps.json`, 'json').catch((err) => { episodeLists.delete(robot); throw err; }));
    }
    return episodeLists.get(robot);
  };
  let show = await getShow('spot');
  scene.add(show.root);
  let t = 0;
  let playing = !reduce;
  let speed = 1;
  let hold = 0;
  let scrubbing = false;
  let camMode = 'orbit';
  let tween = null;
  let visible = true;
  let lastStamp = 0;
  const center = new THREE.Vector3(0, 0, 0.32);

  function frameDistance() {
    const v = THREE.MathUtils.degToRad(camera.fov / 2);
    const h = Math.atan(Math.tan(v) * camera.aspect);
    return show.reach / Math.sin(Math.min(v, h));
  }
  function homePose() {
    const a = show.baseAz - 0.35;
    const el = 0.52;
    const d = frameDistance();
    return {
      pos: new THREE.Vector3(center.x + Math.sin(a) * Math.cos(el) * d, center.y - Math.cos(a) * Math.cos(el) * d, center.z + Math.sin(el) * d),
      target: center.clone(),
    };
  }
  function topPose() {
    const d = frameDistance() * 1.02;
    const a = show.baseAz;
    return { pos: new THREE.Vector3(center.x + Math.sin(a) * 0.02, center.y - Math.cos(a) * 0.02, center.z + d), target: center.clone() };
  }
  function goTo(p, ms = 700) {
    if (reduce || ms === 0) {
      camera.position.copy(p.pos);
      controls.target.copy(p.target);
      tween = null;
      return;
    }
    tween = { p0: camera.position.clone(), t0: controls.target.clone(), p1: p.pos, t1: p.target, s: performance.now(), ms };
  }
  function resize() {
    const w = view.clientWidth;
    const h = view.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  goTo(homePose(), 0);
  new ResizeObserver(resize).observe(view);

  // ---- sparkline and scrub track for the current rollout
  const SW = 280; const SH = 84; const pad = 6;
  function buildSpark() {
    const max = Math.max(0.3, ...show.ep) * 1.05;
    const X = (f) => (f / (show.F - 1)) * SW;
    const Y = (v) => SH - pad - (v / max) * (SH - 2 * pad);
    let d = '';
    for (let f = 0; f < show.F; f += 1) d += `${f ? 'L' : 'M'}${X(f).toFixed(1)},${Y(show.ep[f]).toFixed(1)}`;
    const area = `${d}L${SW},${SH - pad}L0,${SH - pad}Z`;
    const yRef = Y(C1.pos).toFixed(1);
    ui.spark.innerHTML = `
      <line x1="0" x2="${SW}" y1="${SH - pad}" y2="${SH - pad}" stroke="#e2dfd8" stroke-width="1" vector-effect="non-scaling-stroke"/>
      <path d="${area}" fill="rgba(17,19,22,0.07)"/>
      <line x1="0" x2="${SW}" y1="${yRef}" y2="${yRef}" stroke="#2f9e5f" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
      <path d="${d}" fill="none" stroke="#111316" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
      <line data-cursor x1="0" x2="0" y1="${pad}" y2="${SH - pad}" stroke="#111316" stroke-opacity="0.35" stroke-width="1" vector-effect="non-scaling-stroke"/>
    `;
    show.sparkX = X;
    show.sparkY = Y;
    // dot drawn in HTML so it stays round when the SVG stretches
    let dot = ui.spark.parentNode.querySelector('.spark-dot');
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'spark-dot';
      dot.style.cssText = 'position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:#111316;box-shadow:0 0 0 2px #fff;pointer-events:none';
      ui.spark.parentNode.style.position = 'relative';
      ui.spark.parentNode.appendChild(dot);
    }
    show.dot = dot;
    const pA = (show.pushStart / (show.F - 1)) * 100;
    const pB = show.placedAt === null ? 100 : (show.placedAt / (show.F - 1)) * 100;
    ui.scrub.style.setProperty('--track', `linear-gradient(90deg, #cfcbc2 0 ${pA}%, #5d636c ${pA}% ${pB}%, #2f9e5f ${pB}% 100%)`);
    ui.scrub.max = show.dur.toFixed(2);
    ui.dur.textContent = show.dur.toFixed(1);
  }
  buildSpark();

  let lastPhase = '';
  let lastOk = null;
  function updateUI() {
    const e = show.lerpAt(show.ep, t);
    const y = show.lerpAt(show.eyaw, t);
    ui.ep.textContent = e.toFixed(2);
    ui.eyaw.textContent = y.toFixed(1);
    ui.time.textContent = t.toFixed(1);
    if (!scrubbing) ui.scrub.value = t.toFixed(2);
    const f = t * show.fps;
    const phase = f < show.pushStart ? 'approach' : (show.placedAt !== null && f >= show.placedAt ? 'placed' : 'push');
    if (phase !== lastPhase) {
      lastPhase = phase;
      ui.phase.dataset.state = phase;
      ui.phase.textContent = phase === 'approach' ? 'Approach' : phase === 'push' ? 'Pushing' : 'Placed';
    }
    const ok = e < C1.pos && y < C1.yaw;
    const say = ok ? 'Within 15 cm and 15° of the goal' : phase === 'approach' ? 'Walking to a pushing side' : 'Pushing toward the goal';
    if (say !== lastOk) {
      lastOk = say;
      ui.verdict.classList.toggle('is-ok', ok);
      ui.verdictText.textContent = say;
    }
    if (show.sparkX) {
      const fr = Math.min(f, show.F - 1);
      const cx = show.sparkX(fr);
      const cursor = ui.spark.querySelector('[data-cursor]');
      if (cursor) { cursor.setAttribute('x1', cx); cursor.setAttribute('x2', cx); }
      const r = ui.spark.getBoundingClientRect();
      const pr = ui.spark.parentNode.getBoundingClientRect();
      show.dot.style.left = `${r.left - pr.left + (cx / SW) * r.width}px`;
      show.dot.style.top = `${r.top - pr.top + (show.sparkY(e) / SH) * r.height}px`;
    }
  }

  function setPlaying(on) {
    playing = on;
    ui.play.classList.toggle('is-paused', !on);
    ui.play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    if (on && t >= show.dur) { t = 0; hold = 0; }
  }
  setPlaying(playing);

  // ---- render loop (only while on screen)
  const focus = new THREE.Vector3();
  function loop(now) {
    if (!visible) { lastStamp = 0; return; }
    const dt = Math.min((now - (lastStamp || now)) / 1000, 0.05);
    lastStamp = now;
    if (playing && !scrubbing) {
      if (t < show.dur) t = Math.min(show.dur, t + dt * speed);
      else {
        hold += dt;
        if (hold > 2.2) { t = 0; hold = 0; }
      }
    }
    show.pose(t);
    if (tween) {
      const k = Math.min(1, (now - tween.s) / tween.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      camera.position.lerpVectors(tween.p0, tween.p1, e);
      controls.target.lerpVectors(tween.t0, tween.t1, e);
      if (k >= 1) tween = null;
    } else if (camMode === 'follow') {
      const ox = show.lerpAt(show.objXY, t, 2, 0); const oy = show.lerpAt(show.objXY, t, 2, 1);
      const rx = show.lerpAt(show.robotXY, t, 2, 0); const ry = show.lerpAt(show.robotXY, t, 2, 1);
      focus.set((ox + rx) / 2, (oy + ry) / 2, center.z);
      const delta = focus.sub(controls.target).multiplyScalar(0.06);
      controls.target.add(delta);
      camera.position.add(delta);
    }
    controls.update();
    renderer.render(scene, camera);
    updateUI();
    requestAnimationFrame(loop);
  }
  new IntersectionObserver(([e]) => {
    const was = visible;
    visible = e.isIntersecting && !document.hidden;
    if (visible && !was) requestAnimationFrame(loop);
  }, { threshold: 0.02 }).observe(view);
  document.addEventListener('visibilitychange', () => {
    const was = visible;
    visible = !document.hidden && view.getBoundingClientRect().bottom > 0 && view.getBoundingClientRect().top < window.innerHeight;
    if (visible && !was) requestAnimationFrame(loop);
  });
  requestAnimationFrame(loop);
  host.classList.add('is-live');

  // ---- controls
  ui.play.addEventListener('click', () => setPlaying(!playing));
  q('[data-restart]').addEventListener('click', () => { t = 0; hold = 0; setPlaying(true); });
  ui.scrub.addEventListener('pointerdown', () => { scrubbing = true; });
  ui.scrub.addEventListener('input', () => { t = Number(ui.scrub.value); hold = 0; });
  const endScrub = () => { scrubbing = false; };
  ui.scrub.addEventListener('pointerup', endScrub);
  ui.scrub.addEventListener('pointercancel', endScrub);
  ui.scrub.addEventListener('change', endScrub);
  ui.trail.addEventListener('change', () => {
    cache.forEach((p) => p.then((s) => { s.trail.visible = ui.trail.checked; s.startRing.visible = ui.trail.checked; }));
  });

  const radio = (sel, fn) => {
    const btns = qa(sel);
    btns.forEach((b) => b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      fn(b);
    }));
    if (window.__radioKeys) window.__radioKeys(btns[0].parentNode);
  };
  radio('[data-speed]', (b) => { speed = Number(b.dataset.speed); });
  radio('[data-cam]', (b) => {
    camMode = b.dataset.cam;
    if (camMode === 'orbit') goTo(homePose());
    if (camMode === 'top') goTo(topPose());
    if (camMode === 'follow') {
      const hp = homePose();
      const d = hp.pos.clone().sub(hp.target).multiplyScalar(0.72);
      const ox = show.lerpAt(show.objXY, t, 2, 0); const oy = show.lerpAt(show.objXY, t, 2, 1);
      const tg = new THREE.Vector3(ox, oy, center.z);
      goTo({ pos: tg.clone().add(d), target: tg });
    }
  });
  // ---- episodes: the robot's recorded episodes that end on the goal, each drawn as its object's footprint
  const epsGrid = q('[data-eps]');
  const epsFacts = q('[data-eps-facts]');
  const epsCount = q('[data-eps-count]');
  let wanted = 'spot:film';
  const describe = (e) => {
    const s = e.size.map((v) => v.toFixed(2));
    const what = e.shape === 'cuboid' ? `Box ${s[0]} × ${s[1]} × ${s[2]} m` : `Cylinder ⌀ ${s[0]} m, ${s[2]} m tall`;
    return `${what} · ${e.mass.toFixed(1)} kg · friction ${e.mu.toFixed(2)}`;
  };
  const outcome = (e) => `ends ${Math.round(100 * e.e_pos)} cm and ${Math.round(e.e_yaw)}° from the goal`;
  function showFacts(e) {
    epsFacts.textContent = '';
    if (!e) return;
    const b = document.createElement('b');
    b.textContent = describe(e);
    epsFacts.append(b, document.createTextNode(`. ${outcome(e).charAt(0).toUpperCase()}${outcome(e).slice(1)}.`));
  }
  // the wheel shows the objects; the buttons below it stay as the keyboard and screen-reader control
  let current = { robot: null, eps: [], film: null };
  const steps = qa('[data-wheel-step]');
  const counter = (i) => {
    epsCount.textContent = current.eps.length ? `${i + 1} / ${current.eps.length}` : '';
    steps.forEach((b) => { b.disabled = Number(b.dataset.wheelStep) < 0 ? i <= 0 : i >= current.eps.length - 1; });
  };
  let wheel = null;
  const wheelEl = q('[data-wheel]');
  try {
    wheel = makeWheel(THREE, wheelEl, {
      onPreview: (i) => { showFacts(current.eps[i]); counter(i); },
      onPick: (i) => { if (current.eps[i]) pick(current.robot, current.eps[i]); },
    });
    q('.eps').classList.add('is-wheel');
    steps.forEach((b) => b.addEventListener('click', () => wheel.step(Number(b.dataset.wheelStep))));
  } catch (err) {
    console.warn('Episode wheel unavailable; showing the buttons.', err);
  }
  async function buildEpisodes(robot) {
    let list;
    try { list = await getEpisodes(robot); } catch (err) { console.warn(err); epsGrid.textContent = ''; showFacts(null); return; }
    if (!wanted.startsWith(`${robot}:`)) return;
    const eps = list.episodes.filter((e) => e.success);
    const film = eps.find((e) => e.file === `${robot}-quad`);
    current = { robot, eps, film: film ? film.env : null };
    const max = Math.max(...eps.map((e) => Math.max(e.size[0], e.size[1])));
    epsGrid.textContent = '';
    if (wheel) {
      const base = await getBase(robot);
      if (current.robot !== robot) return;
      const env = wanted === `${robot}:film` ? current.film : Number(wanted.split(':')[1]);
      wheel.set(eps, base.meta.object.color, Math.max(0, eps.findIndex((e) => e.env === env)));
    }
    eps.forEach((e, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.className = 'ep';
      btn.dataset.env = e.env;
      const w = 6 + 16 * (e.size[0] / max);
      const h = 6 + 16 * (e.size[1] / max);
      const glyph = e.shape === 'cuboid'
        ? `<rect x="${14 - w / 2}" y="${14 - h / 2}" width="${w}" height="${h}" rx="1.6"/>`
        : `<circle cx="14" cy="14" r="${w / 2}"/>`;
      btn.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${glyph}</svg>`;
      btn.setAttribute('aria-label', `Episode ${i + 1}: ${describe(e)}; ${outcome(e)}.`);
      btn.title = `${describe(e)}\n${outcome(e)}`;
      btn.addEventListener('click', () => pick(robot, e));
      btn.addEventListener('pointerenter', () => { getShow(robot, e).catch(() => {}); }); // start loading on hover
      epsGrid.appendChild(btn);
    });
    markEpisode();
  }
  function markEpisode() {
    if (current.robot !== show.robot) return;
    const env = show.info ? show.info.env : current.film;
    const i = current.eps.findIndex((e) => e.env === env);
    qa('[data-eps] .ep').forEach((b) => {
      const on = Number(b.dataset.env) === env;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    if (i < 0) return;
    showFacts(current.eps[i]);
    counter(i);
    if (wheel) wheel.select(i);
  }
  if (window.__radioKeys) window.__radioKeys(epsGrid);

  async function swapTo(robot, ep) {
    const key = `${robot}:${ep ? ep.env : 'film'}`;
    wanted = key;
    if (key === show.name) return;
    view.classList.add('is-swapping');
    let next;
    try {
      [next] = await Promise.all([getShow(robot, ep), new Promise((r) => setTimeout(r, 220))]);
    } catch (err) {
      console.error(err);
      view.classList.remove('is-swapping');
      return;
    }
    if (wanted !== key) return;
    scene.remove(show.root);
    show = next;
    show.trail.visible = ui.trail.checked;
    show.startRing.visible = ui.trail.checked;
    scene.add(show.root);
    t = 0;
    hold = 0;
    lastPhase = '';
    lastOk = null;
    buildSpark();
    const cam = qa('[data-cam]').find((x) => x.getAttribute('aria-checked') === 'true');
    camMode = cam ? cam.dataset.cam : 'orbit';
    goTo(camMode === 'top' ? topPose() : homePose(), 0);
    setPlaying(!reduce || playing);
    if (ui.fallback) ui.fallback.src = `./assets/img/${robot}.webp`;
    markEpisode();
    requestAnimationFrame(() => view.classList.remove('is-swapping'));
  }
  // the film episode is the robot's first rollout, which is already loaded with its meshes
  const pick = (robot, e) => swapTo(robot, e.file === `${robot}-quad` ? null : e);
  buildEpisodes('spot');

  radio('[data-robot]', async (b) => {
    const robot = b.dataset.robot.split('-')[0];
    if (robot === show.robot) return;
    wanted = `${robot}:film`;
    buildEpisodes(robot);
    await swapTo(robot, null);
  });
  // warm the other rollouts once the first is on screen
  setTimeout(() => { getShow('anymal'); getShow('go1'); }, 1500);

  // engage: allow wheel zoom after a click inside the view, drop it when the pointer leaves
  canvas.addEventListener('pointerdown', () => {
    host.classList.add('was-dragged');
    controls.enableZoom = true;
    tween = null;
  });
  view.addEventListener('pointerleave', () => { controls.enableZoom = false; });
  view.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); setPlaying(!playing); }
    if (e.key === 'ArrowRight') { e.preventDefault(); t = Math.min(show.dur, t + 0.5); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); t = Math.max(0, t - 0.5); hold = 0; }
    if (e.key === 'Home' || e.key === '0') { t = 0; hold = 0; }
  });
  canvas.addEventListener('dblclick', () => { t = 0; hold = 0; setPlaying(true); });
}
