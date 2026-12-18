/* PhoneVR debug — passthrough-ВР на одном телефоне.
 * камера (фон) + гироскоп (поворот головы) + MediaPipe Hands (скелет рук) + three.js (стерео, кубики).
 * Управление: щипок большим+указательным = клик по меню / взять кубик.
 */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const D2R = Math.PI / 180;
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- состояние
const state = {
  stereo: true,
  ipd: 0.064,        // м
  fov: 62,           // вертикальный FOV виртуальной камеры, °
  debug: true,
  menuOpen: true,
  mock: params.has('mock'),
  started: false,
};
const orient = { a: 0, b: 0, g: 0, has: false, lastT: 0 };
let yawOffset = 0, needRecenter = true;
const manual = { yaw: 0, pitch: 0 };
let vidW = 640, vidH = 480, camOK = false;
const stats = { fps: 0, handFps: 0, handCount: 0, _hf: 0, _ht: 0 };
const logLines = [];
function log(s) { logLines.push(s); if (logLines.length > 4) logLines.shift(); console.log(s); }

// ---------------------------------------------------------------- three.js
const glCanvas = $('gl'), hudCanvas = $('hud'), video = $('cam');
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.autoClear = false;
renderer.setClearColor(0x05070c, 1);
let PR = Math.min(window.devicePixelRatio || 1, 2);
const hud = hudCanvas.getContext('2d');

// фон: видео с камеры (ортокамера, размер в CSS-пикселях)
const bgScene = new THREE.Scene();
const bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
const bgMat = new THREE.MeshBasicMaterial({ color: 0x151b26, depthTest: false, depthWrite: false });
const bgPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), bgMat);
bgPlane.position.z = -5;
bgScene.add(bgPlane);
let videoTex = null;

// мир
const world = new THREE.Scene();
world.add(new THREE.AmbientLight(0xffffff, 0.75));
const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(1, 2, 1); world.add(sun);
const FLOOR_Y = -1.4;
const grid = new THREE.GridHelper(12, 24, 0x66ccff, 0x2f6f99);
grid.position.y = FLOOR_Y; grid.material.transparent = true; grid.material.opacity = 0.55; world.add(grid);

const camL = new THREE.PerspectiveCamera(62, 1, 0.05, 60);
const camR = new THREE.PerspectiveCamera(62, 1, 0.05, 60);
const headCam = new THREE.PerspectiveCamera(62, 1, 0.05, 60);
const headQ = new THREE.Quaternion();
const raycaster = new THREE.Raycaster();

// кубики
const COLORS = [0xff5a5f, 0xffb703, 0x8ecae6, 0x06d6a0, 0xc77dff, 0xf72585, 0x4cc9f0];
const cubes = [];
const CUBE = 0.28;
COLORS.forEach((c, i) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(CUBE, CUBE, CUBE),
    new THREE.MeshLambertMaterial({ color: c, emissive: 0x000000 }));
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0xffffff }));
  mesh.add(edges);
  const ang = (i - 3) * 20 * D2R, R = 1.5, h = (i % 3 - 1) * 0.35;
  const home = new THREE.Vector3(Math.sin(ang) * R, h, -Math.cos(ang) * R);
  world.add(mesh);
  cubes.push({ mesh, home, vel: new THREE.Vector3(), floating: true, grabbedBy: null, phase: i * 1.7, spin: new THREE.Vector3() });
});
function resetCubes() {
  cubes.forEach(c => { c.mesh.position.copy(c.home); c.mesh.rotation.set(0, 0, 0); c.vel.set(0, 0, 0); c.floating = true; c.grabbedBy = null; });
  slots.forEach(s => { s.grab = null; });
}

// ---------------------------------------------------------------- гироскоп
const zee = new THREE.Vector3(0, 0, 1), yAxis = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler(), _q0 = new THREE.Quaternion(), _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
const rawQ = new THREE.Quaternion(), yawQ = new THREE.Quaternion();
function screenAngle() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle * D2R;
  return (window.orientation || 0) * D2R;
}
function onOrient(e) {
  if (e.alpha === null || e.alpha === undefined) return;
  orient.a = e.alpha * D2R; orient.b = (e.beta || 0) * D2R; orient.g = (e.gamma || 0) * D2R;
  orient.has = true; orient.lastT = performance.now();
}
window.addEventListener('deviceorientation', onOrient, true);
function updateHead() {
  if (orient.has) {
    _e.set(orient.b, orient.a, -orient.g, 'YXZ');
    rawQ.setFromEuler(_e);
    rawQ.multiply(_q1);
    rawQ.multiply(_q0.setFromAxisAngle(zee, -screenAngle()));
  } else {
    _e.set(manual.pitch, manual.yaw, 0, 'YXZ'); rawQ.setFromEuler(_e);
  }
  if (needRecenter && (orient.has || performance.now() > 1500)) { recenter(); needRecenter = false; }
  yawQ.setFromAxisAngle(yAxis, yawOffset);
  headQ.copy(yawQ).multiply(rawQ);
}
function recenter() {
  if (orient.has) {
    _e.setFromQuaternion(rawQ, 'YXZ');
    yawOffset = -_e.y;
  } else { manual.yaw = 0; manual.pitch = 0; yawOffset = 0; }
}
// мышь/тач-перетаскивание, если гироскопа нет (отладка на компьютере)
let drag = null;
glCanvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY }; });
window.addEventListener('pointerup', () => { drag = null; });
window.addEventListener('pointermove', e => {
  if (!drag || orient.has) return;
  manual.yaw += (e.clientX - drag.x) * -0.005; manual.pitch = Math.max(-1.4, Math.min(1.4, manual.pitch + (e.clientY - drag.y) * -0.005));
  drag = { x: e.clientX, y: e.clientY };
});
// двойной тап — стерео/моно
let lastTap = 0;
glCanvas.addEventListener('pointerup', () => { const n = performance.now(); if (n - lastTap < 350) state.stereo = !state.stereo; lastTap = n; });

// ---------------------------------------------------------------- раскладка глаз
function layout() {
  const W = window.innerWidth, H = window.innerHeight;
  if (state.stereo) { const w = W / 2; return [{ x: 0, y: 0, w, h: H }, { x: w, y: 0, w, h: H }]; }
  return [{ x: 0, y: 0, w: W, h: H }];
}
// нормализованные координаты кадра камеры -> доля области глаза (видео «cover»)
function imgToEye(nx, ny, ew, eh) {
  const va = vidW / vidH, ea = ew / eh;
  let dw, dh;
  if (ea < va) { dh = eh; dw = eh * va; } else { dw = ew; dh = ew / va; }
  return [(nx * dw + (ew - dw) / 2) / ew, (ny * dh + (eh - dh) / 2) / eh];
}
function resize() {
  PR = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth, H = window.innerHeight;
  renderer.setPixelRatio(PR); renderer.setSize(W, H, false);
  hudCanvas.width = Math.round(W * PR); hudCanvas.height = Math.round(H * PR);
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------- камера
async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    await new Promise(r => { if (video.videoWidth) r(); else video.onloadedmetadata = r; });
    vidW = video.videoWidth; vidH = video.videoHeight;
    videoTex = new THREE.VideoTexture(video);
    videoTex.minFilter = THREE.LinearFilter; videoTex.magFilter = THREE.LinearFilter; videoTex.generateMipmaps = false;
    bgMat.map = videoTex; bgMat.color.set(0xffffff); bgMat.needsUpdate = true;
    camOK = true; log('камера ' + vidW + 'x' + vidH);
  } catch (err) {
    log('камера: ' + (err && err.message || err));
    $('msg').textContent = 'Камера недоступна: ' + (err && err.message || err) + '. Продолжаю без видео.';
  }
}

// ---------------------------------------------------------------- руки
const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[0,17],[17,18],[18,19],[19,20]];
const TIPS = [4, 8, 12, 16, 20];
const slots = [0, 1].map(i => ({
  i, present: false, lastSeen: 0, lm: null, img: [0.5, 0.5], pinch: false, ratio: 1, palm: 0.1,
  downEdge: false, upEdge: false, grab: null, hoverBtn: null, hoverCube: null, color: i ? '#ffa24a' : '#4ad8ff',
}));
const PINCH_ON = 0.32, PINCH_OFF = 0.5;
let handsObj = null, handsReady = false, handsBusy = false;

function onHandResults(res) {
  const now = performance.now();
  stats._hf++; if (now - stats._ht > 1000) { stats.handFps = stats._hf * 1000 / (now - stats._ht); stats._hf = 0; stats._ht = now; }
  const list = res.multiHandLandmarks || [];
  stats.handCount = list.length;
  const used = new Set();
  list.forEach(lm => {
    const c = [(lm[4].x + lm[8].x) / 2, (lm[4].y + lm[8].y) / 2];
    // сопоставляем с ближайшим слотом
    let best = null, bd = 1e9;
    slots.forEach(s => { if (used.has(s.i)) return; const d = s.present ? Math.hypot(s.img[0] - c[0], s.img[1] - c[1]) : 0.35; if (d < bd) { bd = d; best = s; } });
    if (!best) return;
    used.add(best.i);
    const wasPresent = best.present;
    best.lm = lm; best.present = true; best.lastSeen = now;
    const k = wasPresent ? 0.55 : 1;
    best.img = [best.img[0] + (c[0] - best.img[0]) * k, best.img[1] + (c[1] - best.img[1]) * k];
    const palm = Math.hypot((lm[9].x - lm[0].x) * vidW, (lm[9].y - lm[0].y) * vidH);
    const pd = Math.hypot((lm[4].x - lm[8].x) * vidW, (lm[4].y - lm[8].y) * vidH);
    best.palm = best.palm * 0.6 + palm * 0.4; if (!wasPresent) best.palm = palm;
    best.ratio = pd / Math.max(palm, 1);
    const np = best.pinch ? best.ratio < PINCH_OFF : best.ratio < PINCH_ON;
    if (np && !best.pinch) best.downEdge = true;
    if (!np && best.pinch) best.upEdge = true;
    best.pinch = np;
  });
}
async function initHands() {
  if (typeof Hands === 'undefined') { log('Hands не загружен'); return; }
  handsObj = new Hands({ locateFile: f => 'lib/hands/' + f });
  handsObj.setOptions({ maxNumHands: 2, modelComplexity: 0, minDetectionConfidence: 0.6, minTrackingConfidence: 0.5, selfieMode: false });
  handsObj.onResults(onHandResults);
  await handsObj.initialize();
  handsReady = true; log('модель рук готова');
}
function pumpHands() {
  if (handsReady && camOK && !handsBusy && video.readyState >= 2 && !state.mock) {
    handsBusy = true;
    handsObj.send({ image: video }).catch(e => log('hands: ' + e)).finally(() => { handsBusy = false; });
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(pumpHands); else setTimeout(pumpHands, 33);
}

// синтетическая рука для отладки без камеры/рук (window.__mock управляется тестами)
const T = [[0,0],[-.35,-.15],[-.55,-.4],[-.7,-.6],[-.85,-.78],[-.25,-.75],[-.28,-1.05],[-.3,-1.25],[-.31,-1.45],[0,-.8],[0,-1.15],[0,-1.38],[0,-1.6],[.22,-.75],[.25,-1.05],[.27,-1.25],[.28,-1.42],[.42,-.65],[.5,-.9],[.54,-1.05],[.57,-1.2]];
window.__mock = { auto: true, cx: 0.5, cy: 0.6, s: 0.12, pinch: 0 };
function mockHand(t) {
  const m = window.__mock;
  if (m.auto) { m.cx = 0.5 + 0.18 * Math.sin(t * 0.0007); m.cy = 0.62 + 0.1 * Math.sin(t * 0.0011); m.pinch = (Math.floor(t / 2500) % 2) ? 1 : 0; }
  const k = vidH / vidW, p = m.pinch;
  const pts = T.map(([x, y]) => [x, y]);
  // большой палец тянем к кончику указательного
  const tip = pts[8];
  pts[4] = [pts[4][0] + (tip[0] + 0.03 - pts[4][0]) * p, pts[4][1] + (tip[1] + 0.03 - pts[4][1]) * p];
  pts[3] = [pts[3][0] + (tip[0] - 0.12 - pts[3][0]) * p * 0.8, pts[3][1] + (tip[1] + 0.2 - pts[3][1]) * p * 0.8];
  const lm = pts.map(([x, y]) => ({ x: m.cx + x * m.s * k, y: m.cy + y * m.s, z: 0 }));
  onHandResults({ multiHandLandmarks: [lm] });
}

// ---------------------------------------------------------------- меню
const BUTTONS = [
  ['center', () => 'Центр'], ['reset', () => 'Сброс'], ['stereo', () => state.stereo ? 'Моно' : 'Стерео'], ['debug', () => 'Дебаг'], ['hide', () => 'Скрыть ▾'],
  ['ipdm', () => 'IPD −'], ['ipdp', () => 'IPD +'], ['fovm', () => 'FOV −'], ['fovp', () => 'FOV +'], ['mock', () => state.mock ? 'Мок: вкл' : 'Мок: выкл'],
];
function menuRects(ew, eh) {
  if (!state.menuOpen) { const w = Math.min(150, ew * 0.3), h = Math.min(64, eh * 0.07); return [{ id: 'show', label: '☰ Меню', x: ew / 2 - w / 2, y: eh - h - eh * 0.03, w, h }]; }
  const cols = 5, rows = 2, gap = 8;
  const bh = Math.min(84, eh * 0.085), tw = ew * 0.94, bw = (tw - gap * (cols - 1)) / cols;
  const x0 = (ew - tw) / 2, y0 = eh - eh * 0.03 - rows * bh - (rows - 1) * gap;
  return BUTTONS.map(([id, lab], i) => ({ id, label: lab(), x: x0 + (i % cols) * (bw + gap), y: y0 + Math.floor(i / cols) * (bh + gap), w: bw, h: bh }));
}
const flash = {};
function activate(id) {
  flash[id] = performance.now();
  switch (id) {
    case 'center': recenter(); break;
    case 'reset': resetCubes(); break;
    case 'stereo': state.stereo = !state.stereo; break;
    case 'debug': state.debug = !state.debug; break;
    case 'hide': state.menuOpen = false; break;
    case 'show': state.menuOpen = true; break;
    case 'ipdm': state.ipd = Math.max(0.03, state.ipd - 0.004); break;
    case 'ipdp': state.ipd = Math.min(0.09, state.ipd + 0.004); break;
    case 'fovm': state.fov = Math.max(35, state.fov - 3); break;
    case 'fovp': state.fov = Math.min(100, state.fov + 3); break;
    case 'mock': state.mock = !state.mock; if (!state.mock) slots.forEach(s => { s.present = false; s.pinch = false; }); break;
  }
}

// ---------------------------------------------------------------- взаимодействие
function rayFromUV(u, v, ew, eh) {
  headCam.fov = state.fov; headCam.aspect = ew / eh; headCam.updateProjectionMatrix();
  headCam.position.set(0, 0, 0); headCam.quaternion.copy(headQ); headCam.updateMatrixWorld(true);
  raycaster.setFromCamera({ x: u * 2 - 1, y: -(v * 2 - 1) }, headCam);
  return raycaster.ray;
}
function pickCube(ray) {
  let best = null, bt = 1e9;
  cubes.forEach(c => {
    const p = c.mesh.position, t = p.clone().sub(ray.origin).dot(ray.direction);
    if (t < 0.1) return;
    if (ray.distanceToPoint(p) < CUBE * 0.95 && t < bt) { bt = t; best = c; }
  });
  return best ? { cube: best, t: bt } : null;
}
function release(slot) {
  if (!slot.grab) return;
  const c = slot.grab.cube;
  c.grabbedBy = null; c.floating = false;
  c.vel.copy(slot.grab.vel).clampLength(0, 6);
  c.spin.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).multiplyScalar(3);
  slot.grab = null;
}
const _tmp = new THREE.Vector3();
function processHands(now, dt, ew, eh) {
  const rects = menuRects(ew, eh);
  slots.forEach(s => {
    if (s.present && now - s.lastSeen > 400) { s.present = false; s.pinch = false; s.downEdge = s.upEdge = false; }
    if (!s.present) { release(s); s.hoverBtn = null; s.hoverCube = null; return; }
    const [u, v] = imgToEye(s.img[0], s.img[1], ew, eh); s.uv = [u, v];
    const px = u * ew, py = v * eh;
    s.hoverBtn = null;
    for (const r of rects) if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) { s.hoverBtn = r.id; break; }
    if (s.downEdge) {
      s.downEdge = false;
      if (s.hoverBtn) activate(s.hoverBtn);
      else {
        const hit = pickCube(rayFromUV(u, v, ew, eh));
        if (hit && !hit.cube.grabbedBy) {
          hit.cube.grabbedBy = s; hit.cube.floating = false; hit.cube.vel.set(0, 0, 0);
          s.grab = { cube: hit.cube, dist: hit.t, palm0: s.palm, vel: new THREE.Vector3(), last: hit.cube.mesh.position.clone() };
        }
      }
    }
    if (s.upEdge) { s.upEdge = false; release(s); }
    if (s.grab) {
      const ray = rayFromUV(u, v, ew, eh), g = s.grab;
      const k = Math.max(0.45, Math.min(2.4, g.palm0 / Math.max(s.palm, 1)));   // ближе рука = ближе кубик
      _tmp.copy(ray.direction).multiplyScalar(g.dist * k).add(ray.origin);
      g.cube.mesh.position.lerp(_tmp, 1 - Math.pow(0.001, dt));
      const inst = _tmp.clone().sub(g.last).divideScalar(Math.max(dt, 1e-3));
      g.vel.lerp(inst, 0.25); g.last.copy(g.cube.mesh.position);
      g.cube.mesh.rotation.y += dt * 0.8;
      s.hoverCube = g.cube;
    } else {
      const hit = pickCube(rayFromUV(u, v, ew, eh)); s.hoverCube = hit ? hit.cube : null;
    }
  });
}
function stepCubes(now, dt) {
  cubes.forEach(c => {
    const m = c.mesh;
    if (c.grabbedBy) { /* позицию ведёт рука */ }
    else if (c.floating) { m.position.y = c.home.y + Math.sin(now * 0.0016 + c.phase) * 0.04; m.rotation.y += dt * 0.35; }
    else {
      c.vel.y -= 9.8 * dt; m.position.addScaledVector(c.vel, dt);
      m.rotation.x += c.spin.x * dt; m.rotation.y += c.spin.y * dt; m.rotation.z += c.spin.z * dt;
      const floor = FLOOR_Y + CUBE / 2;
      if (m.position.y < floor) {
        m.position.y = floor; c.vel.y *= -0.35; c.vel.x *= 0.8; c.vel.z *= 0.8; c.spin.multiplyScalar(0.7);
        if (Math.abs(c.vel.y) < 0.4) { c.vel.y = 0; }
      }
    }
    const hov = slots.some(s => s.present && s.hoverCube === c);
    m.material.emissive.setHex(c.grabbedBy ? 0x555555 : hov ? 0x333333 : 0x000000);
  });
}

// ---------------------------------------------------------------- HUD
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function drawEyeHud(ew, eh, now) {
  const ctx = hud;
  // меню
  menuRects(ew, eh).forEach(r => {
    const hov = slots.some(s => s.present && s.hoverBtn === r.id), fl = flash[r.id] && now - flash[r.id] < 250;
    const on = (r.id === 'debug' && state.debug) || (r.id === 'mock' && state.mock);
    ctx.fillStyle = fl ? 'rgba(120,255,140,.95)' : hov ? 'rgba(62,166,255,.92)' : on ? 'rgba(40,110,70,.8)' : 'rgba(12,18,30,.72)';
    rr(ctx, r.x, r.y, r.w, r.h, 12); ctx.fill();
    ctx.strokeStyle = hov ? '#fff' : 'rgba(255,255,255,.45)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = fl || hov ? '#001' : '#fff'; ctx.font = `bold ${Math.round(Math.min(26, r.h * 0.34))}px system-ui,sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(r.label, r.x + r.w / 2, r.y + r.h / 2);
  });
  // скелеты рук
  slots.forEach(s => {
    if (!s.present || !s.lm) return;
    const P = s.lm.map(p => { const [u, v] = imgToEye(p.x, p.y, ew, eh); return [u * ew, v * eh]; });
    const col = s.pinch ? '#7dff6a' : s.color;
    ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 8;
    ctx.beginPath(); CONN.forEach(([a, b]) => { ctx.moveTo(P[a][0], P[a][1]); ctx.lineTo(P[b][0], P[b][1]); }); ctx.stroke();
    ctx.shadowBlur = 0;
    P.forEach((p, i) => { ctx.fillStyle = TIPS.includes(i) ? '#fff' : col; ctx.beginPath(); ctx.arc(p[0], p[1], TIPS.includes(i) ? 7 : 4.5, 0, 7); ctx.fill(); });
    // курсор щипка
    const [u, v] = s.uv || imgToEye(s.img[0], s.img[1], ew, eh), cx = u * ew, cy = v * eh;
    ctx.strokeStyle = s.pinch ? '#7dff6a' : '#fff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, s.pinch ? 12 : 22, 0, 7); ctx.stroke();
    if (s.grab) { ctx.fillStyle = 'rgba(125,255,106,.35)'; ctx.beginPath(); ctx.arc(cx, cy, 30, 0, 7); ctx.fill(); }
  });
  // центр взгляда
  ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.beginPath(); ctx.arc(ew / 2, eh / 2, 3, 0, 7); ctx.fill();
  if (!slots.some(s => s.present) && state.started) {
    ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.font = '20px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText('покажи руки в камеру', ew / 2, eh * 0.06 + (state.debug ? 96 : 0));
  }
  if (state.debug) {
    const L = [
      `FPS ${stats.fps.toFixed(0)} · руки ${stats.handCount} (${stats.handFps.toFixed(0)}/с) · ${state.stereo ? 'стерео' : 'моно'}`,
      orient.has ? `гиро a${(orient.a / D2R).toFixed(0)} b${(orient.b / D2R).toFixed(0)} g${(orient.g / D2R).toFixed(0)}` : 'гиро: нет (тяни мышью/пальцем)',
      `IPD ${(state.ipd * 1000).toFixed(0)}мм · FOV ${state.fov.toFixed(0)}° · видео ${camOK ? vidW + '×' + vidH : 'нет'}`,
      'щипок: ' + slots.map(s => s.present ? `${s.i ? 'B' : 'A'} ${s.ratio.toFixed(2)}${s.pinch ? '●' : '○'}` : `${s.i ? 'B' : 'A'} —`).join('  '),
    ].concat(logLines.slice(-1));
    ctx.font = '16px ui-monospace,monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    const x = ew * 0.1, y = eh * 0.04;
    ctx.fillStyle = 'rgba(0,0,0,.55)'; rr(ctx, x - 8, y - 6, Math.min(ew * 0.8, 520), L.length * 22 + 10, 8); ctx.fill();
    ctx.fillStyle = '#9dffb0'; L.forEach((t, i) => ctx.fillText(t, x, y + i * 22));
  }
}

// ---------------------------------------------------------------- главный цикл
let lastT = performance.now(), fpsAcc = 0, fpsN = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  fpsAcc += dt; fpsN++; if (fpsAcc > 0.5) { stats.fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
  if (state.mock) mockHand(now);
  updateHead();
  const eyes = layout(), ew = eyes[0].w, eh = eyes[0].h;
  processHands(now, dt, ew, eh);
  stepCubes(now, dt);

  // камеры глаз
  const half = state.ipd / 2;
  const off = new THREE.Vector3(1, 0, 0).applyQuaternion(headQ);
  [camL, camR, headCam].forEach(c => { c.fov = state.fov; c.aspect = ew / eh; c.updateProjectionMatrix(); c.quaternion.copy(headQ); });
  camL.position.copy(off).multiplyScalar(-half); camR.position.copy(off).multiplyScalar(half);

  // фон: размер видео «cover» в CSS-пикселях
  const va = vidW / vidH, ea = ew / eh;
  let dw, dh; if (ea < va) { dh = eh; dw = eh * va; } else { dw = ew; dh = ew / va; }
  bgCam.left = -ew / 2; bgCam.right = ew / 2; bgCam.top = eh / 2; bgCam.bottom = -eh / 2; bgCam.updateProjectionMatrix();
  bgPlane.scale.set(dw, dh, 1);

  renderer.setScissorTest(false); renderer.setViewport(0, 0, window.innerWidth, window.innerHeight); renderer.clear();
  renderer.setScissorTest(true);
  eyes.forEach((e, i) => {
    renderer.setViewport(e.x, e.y, e.w, e.h); renderer.setScissor(e.x, e.y, e.w, e.h);
    renderer.render(bgScene, bgCam);
    renderer.clearDepth();
    renderer.render(world, state.stereo ? (i ? camR : camL) : headCam);
  });

  hud.setTransform(PR, 0, 0, PR, 0, 0); hud.clearRect(0, 0, window.innerWidth, window.innerHeight);
  eyes.forEach(e => {
    hud.save(); hud.translate(e.x, e.y); hud.beginPath(); hud.rect(0, 0, e.w, e.h); hud.clip();
    drawEyeHud(e.w, e.h, now); hud.restore();
  });
  if (state.stereo) { hud.fillStyle = '#000'; hud.fillRect(window.innerWidth / 2 - 2, 0, 4, window.innerHeight); }
}

// ---------------------------------------------------------------- старт
async function start() {
  $('go').disabled = true; $('msg').textContent = 'Запуск…';
  try { if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') await DeviceOrientationEvent.requestPermission(); } catch (e) { log('гиро: ' + e); }
  try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { /* не страшно */ }
  try { await screen.orientation.lock('landscape'); } catch (e) { /* не страшно */ }
  resize();
  await startCamera();
  $('msg').textContent = 'Загружаю модель рук…';
  try { await initHands(); } catch (e) { log('hands init: ' + e); $('msg').textContent = 'Руки не загрузились: ' + e; }
  state.started = true; $('start').style.display = 'none';
  pumpHands();
}
$('go').addEventListener('click', start);
resetCubes(); resize(); requestAnimationFrame(frame);
window.__vr = {
  state, cubes, slots, recenter, resetCubes, start, orient,
  uvOfCube(i) { // где кубик на экране (доля глаза)
    const e = layout()[0], v = cubes[i].mesh.position.clone().applyQuaternion(headQ.clone().invert());
    if (v.z >= 0) return null;
    const f = 1 / Math.tan(state.fov * D2R / 2), asp = e.w / e.h;
    return [0.5 + (v.x / -v.z) * f / asp * 0.5, 0.5 - (v.y / -v.z) * f * 0.5];
  },
  eyeUvToImg(u, v) { // обратное к imgToEye
    const e = layout()[0], va = vidW / vidH, ea = e.w / e.h; let dw, dh;
    if (ea < va) { dh = e.h; dw = e.h * va; } else { dw = e.w; dh = e.w / va; }
    return [(u * e.w - (e.w - dw) / 2) / dw, (v * e.h - (e.h - dh) / 2) / dh];
  },
};
})();
