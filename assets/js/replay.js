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

async function loadShow(THREE, name) {
  const [meta, bin] = await Promise.all([
    fetchRetry(`./assets/rollouts/${name}.json`, 'json'),
    readBin(`./assets/rollouts/${name}.bin.gz`),
  ]);
  const root = new THREE.Group();

  const mats = new Map();
  const material = (color) => {
    if (!mats.has(color)) mats.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.48, metalness: 0.05 }));
    return mats.get(color);
  };
  const painted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
  const geoms = meta.geoms.map((g) => {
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
  const getShow = (name) => {
    if (!cache.has(name)) cache.set(name, loadShow(THREE, name));
    return cache.get(name);
  };
  let show = await getShow('spot-quad');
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
  radio('[data-robot]', async (b) => {
    const name = b.dataset.robot;
    if (name === show.name) return;
    view.classList.add('is-swapping');
    const [next] = await Promise.all([getShow(name), new Promise((r) => setTimeout(r, 260))]);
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
    if (ui.fallback) ui.fallback.src = `./assets/img/${name.split('-')[0]}.webp`;
    requestAnimationFrame(() => view.classList.remove('is-swapping'));
  });
  // warm the other rollouts once the first is on screen
  setTimeout(() => { getShow('anymal-quad'); getShow('go1-quad'); }, 1500);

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
