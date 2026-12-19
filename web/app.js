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
  debug: false,
  turn: false, seen: false,
  menuOpen: true,
  mock: params.has('mock'),
  started: false,
  mode: 'cubes',      // cubes | draw3d | board
  page: 'main',       // main | settings
  q: 1, qAuto: true,  // качество 0..2, авто-подстройка по FPS
  color: 0, size: 2,
};
const QSCALE = [0.5, 0.75, 1.0];
const PALETTE = ['#ff3b30', '#ff9f0a', '#ffd60a', '#30d158', '#0a84ff', '#bf5af2', '#ffffff', 'rainbow'];
const SIZES = [0.003, 0.005, 0.008, 0.012, 0.018];   // радиус кисти, м

// One Euro filter: гладко в покое, без задержки в движении
class OneEuro {
  constructor(mc, b) { this.mc = mc; this.b = b; this.x = null; this.dx = 0; this.t = 0; }
  reset(x, t) { this.x = x; this.dx = 0; this.t = t; }
  al(c, dt) { const r = 2 * Math.PI * c * dt; return r / (r + 1); }
  f(x, t) {
    if (this.x === null) { this.reset(x, t); return x; }
    const dt = Math.max((t - this.t) / 1000, 1e-3), dx = (x - this.x) / dt;
    this.dx += (dx - this.dx) * this.al(1, dt);
    this.x += (x - this.x) * this.al(this.mc + this.b * Math.abs(this.dx), dt); this.t = t; return this.x;
  }
}
const orient = { a: 0, b: 0, g: 0, has: false, lastT: 0 };
let yawOffset = 0, needRecenter = true;
const manual = { yaw: 0, pitch: 0 };
let vidW = 640, vidH = 480, camOK = false;
const stats = { infMs: 0, fps: 0, handFps: 0, handCount: 0, _hf: 0, _ht: 0 };
const logLines = [];
function log(s) { logLines.push(s); if (logLines.length > 4) logLines.shift(); console.log(s); }

// ---------------------------------------------------------------- three.js
const glCanvas = $('gl'), hudCanvas = $('hud'), video = $('cam');
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.autoClear = false;
renderer.setClearColor(0x05070c, 1);
let PR = 1;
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
  const W = window.innerWidth, H = window.innerHeight;
  const rpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, 1.5) * QSCALE[state.q]);
  PR = Math.min(rpr, 1.25);   // HUD дешевле, чем 3D
  renderer.setPixelRatio(rpr); renderer.setSize(W, H, false);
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
const SEG = [[0, 5], [0, 17], [5, 17], [0, 9], [9, 13], [13, 17], [5, 9]];   // кости ладони: по ним считаем расстояние до руки
const FOCAL_PX = 502;   // фокус камеры телефона в пикселях при ширине 640 (≈65° по горизонтали)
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
  list.forEach((lm, idx) => {
    const c = [(lm[4].x + lm[8].x) / 2, (lm[4].y + lm[8].y) / 2];
    // сопоставляем с ближайшим слотом
    let best = null, bd = 1e9;
    slots.forEach(s => { if (used.has(s.i)) return; const d = s.present ? Math.hypot(s.img[0] - c[0], s.img[1] - c[1]) : 0.35; if (d < bd) { bd = d; best = s; } });
    if (!best) return;
    used.add(best.i);
    const wasPresent = best.present;
    best.lm = lm; best.present = true; best.lastSeen = now;
    if (!wasPresent || !best.fx) { best.fx = new OneEuro(1.5, 12); best.fy = new OneEuro(1.5, 12); best.fp = new OneEuro(0.6, 0.05); best.fd = new OneEuro(0.8, 1.5); best.fx.reset(c[0], now); best.fy.reset(c[1], now); best.img = c.slice(); }
    else best.img = [best.fx.f(c[0], now), best.fy.f(c[1], now)];
    const palm = Math.hypot((lm[9].x - lm[0].x) * vidW, (lm[9].y - lm[0].y) * vidH);
    const pd = Math.hypot((lm[4].x - lm[8].x) * vidW, (lm[4].y - lm[8].y) * vidH);
    if (!wasPresent) { best.fp.reset(palm, now); best.palm = palm; } else best.palm = best.fp.f(palm, now);
    const wl = (res.multiHandWorldLandmarks || [])[idx];
    if (wl && wl.length === 21) {
      if (!best.w || !wasPresent) best.w = wl.map(p => ({ x: p.x, y: p.y, z: p.z }));
      else best.w.forEach((p, i) => { const q = wl[i]; p.x += (q.x - p.x) * 0.55; p.y += (q.y - p.y) * 0.55; p.z += (q.z - p.z) * 0.55; });
      // расстояние до руки: метрическая длина костей / их длина на кадре в пикселях
      let sw = 0, si = 0;
      SEG.forEach(([a, b]) => { sw += Math.hypot(wl[a].x - wl[b].x, wl[a].y - wl[b].y); si += Math.hypot((lm[a].x - lm[b].x) * vidW, (lm[a].y - lm[b].y) * vidH); });
      const d = Math.max(0.2, Math.min(1.6, FOCAL_PX * (vidW / 640) * sw / Math.max(si, 1)));
      if (!wasPresent) { best.fd.reset(d, now); best.dist = d; } else best.dist = best.fd.f(d, now);
    } else best.w = null;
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
let lastSend = 0;
function pumpHands() {
  const t0 = performance.now();
  if (handsReady && camOK && !handsBusy && video.readyState >= 2 && !state.mock && t0 - lastSend > (state.q === 0 ? 50 : 25)) {
    handsBusy = true; lastSend = t0;
    handsObj.send({ image: video }).catch(e => log('hands: ' + e)).finally(() => { handsBusy = false; stats.infMs = stats.infMs * 0.8 + (performance.now() - t0) * 0.2; });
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
  const world = pts.map(([x, y], i) => ({ x: x * 0.1125, y: y * 0.1125, z: (i === 3 || i === 4) ? -0.03 : 0.004 * (i % 4) }));
  onHandResults({ multiHandLandmarks: [lm], multiHandWorldLandmarks: [world] });
}

// ---------------------------------------------------------------- меню
const MODES = ['cubes', 'draw3d', 'board'];
const MODE_LABEL = { cubes: 'Кубики', draw3d: '3D кисть', board: 'Холст' };
function menuButtons() {
  const row1 = [['mode', MODE_LABEL[state.mode]], ['center', 'Центр'], ['stereo', state.stereo ? 'Моно' : 'Стерео'],
    ['quality', 'Гр.: ' + (state.qAuto ? 'авто' : ['низк', 'сред', 'выс'][state.q])], ['page', state.page === 'main' ? 'Ещё' : 'Назад'], ['hide', 'Скрыть']];
  let row2;
  if (state.page === 'settings') row2 = [['ipdm', 'IPD −'], ['ipdp', 'IPD +'], ['fovm', 'FOV −'], ['fovp', 'FOV +'], ['debug', 'Дебаг'], ['mock', 'Мок']];
  else if (state.mode === 'cubes') row2 = [['reset', 'Сброс']];
  else { row2 = [['color', ''], ['thin', 'Тоньше'], ['thick', 'Толще'], ['undo', 'Отмена'], ['clear', 'Очистить']]; if (state.mode === 'draw3d') row2.push(['turn', 'Крутить']); }
  return [row1, row2];
}
function menuRects(ew, eh) {
  if (!state.menuOpen) { const w = Math.min(150, ew * 0.3), h = Math.min(64, eh * 0.09); return [{ id: 'show', label: '☰ Меню', x: ew / 2 - w / 2, y: eh - h - eh * 0.03, w, h }]; }
  const rows = menuButtons(), cols = 6, gap = 6;
  const bh = Math.min(84, eh * 0.1), tw = ew * 0.95, bw = (tw - gap * (cols - 1)) / cols;
  const x0 = (ew - tw) / 2, y0 = eh - eh * 0.03 - 2 * bh - gap, out = [];
  rows.forEach((row, ri) => row.forEach(([id, label], ci) => out.push({ id, label, x: x0 + ci * (bw + gap), y: y0 + ri * (bh + gap), w: bw, h: bh })));
  return out;
}
const flash = {};
function onModeChange() {
  slots.forEach(s => { release(s); endStroke(s); });
  cubes.forEach(c => { c.mesh.visible = state.mode === 'cubes'; });
  board.visible = state.mode === 'board';
  state.page = 'main'; state.turn = false;
  if (state.mode === 'board') figure.rotation.set(0, 0, 0);   // холст всегда лицом к тебе
}
function activate(id) {
  flash[id] = performance.now();
  switch (id) {
    case 'mode': state.mode = MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]; onModeChange(); break;
    case 'page': state.page = state.page === 'main' ? 'settings' : 'main'; break;
    case 'center': recenter(); break;
    case 'reset': resetCubes(); break;
    case 'stereo': state.stereo = !state.stereo; break;
    case 'quality':
      if (state.qAuto) { state.qAuto = false; state.q = 0; } else if (state.q < 2) state.q++; else state.qAuto = true;
      resize(); break;
    case 'debug': state.debug = !state.debug; break;
    case 'hide': state.menuOpen = false; break;
    case 'show': state.menuOpen = true; break;
    case 'ipdm': state.ipd = Math.max(0.03, state.ipd - 0.004); break;
    case 'ipdp': state.ipd = Math.min(0.09, state.ipd + 0.004); break;
    case 'fovm': state.fov = Math.max(35, state.fov - 3); break;
    case 'fovp': state.fov = Math.min(100, state.fov + 3); break;
    case 'mock': state.mock = !state.mock; if (!state.mock) slots.forEach(s => { s.present = false; s.pinch = false; }); break;
    case 'color': state.color = (state.color + 1) % PALETTE.length; break;
    case 'thin': state.size = Math.max(0, state.size - 1); break;
    case 'thick': state.size = Math.min(SIZES.length - 1, state.size + 1); break;
    case 'turn': state.turn = !state.turn; break;
    case 'undo': undoStroke(); break;
    case 'clear': clearStrokes(); break;
  }
}

// ---------------------------------------------------------------- рисование: настоящая 3D-геометрия (шары + трубки)
const MAXP = 12000, PIVOT_Z = -0.7;
const figure = new THREE.Group(); figure.position.set(0, 0, PIVOT_Z); world.add(figure);   // фигуру можно крутить вокруг этой точки
const penMat = new THREE.MeshLambertMaterial();
const ballMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), penMat, MAXP);
const tubeMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true), penMat, MAXP);
[ballMesh, tubeMesh].forEach(m => {
  m.setColorAt(0, new THREE.Color(1, 1, 1));   // создаёт instanceColor (пока count == MAXP)
  m.count = 0; m.frustumCulled = false;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
  figure.add(m);
});
const BOARD_Z = -0.9, BW = 1.3, BH = 0.8;
const board = new THREE.Group();
board.add(new THREE.Mesh(new THREE.PlaneGeometry(BW, BH), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide })));
board.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(BW, BH)), new THREE.LineBasicMaterial({ color: 0xffffff })));
board.position.set(0, 0, BOARD_Z); board.visible = false; world.add(board);
const strokes = [];
const _m4 = new THREE.Matrix4(), _col = new THREE.Color(), _sc = new THREE.Vector3(), _qI = new THREE.Quaternion();
const _loc = new THREE.Vector3(), _dirv = new THREE.Vector3(), _upv = new THREE.Vector3(0, 1, 0), _qt = new THREE.Quaternion(), _mid = new THREE.Vector3();
let rainbowH = 0;
function penColor() {
  if (PALETTE[state.color] === 'rainbow') { rainbowH = (rainbowH + 0.004) % 1; return _col.setHSL(rainbowH, 1, 0.55); }
  return _col.set(PALETTE[state.color]);
}
function addPoint(pen, pw) {
  if (ballMesh.count >= MAXP || tubeMesh.count >= MAXP) return false;
  _loc.copy(pw); figure.worldToLocal(_loc);
  const col = penColor(), r = pen.r, i = ballMesh.count++;
  _sc.set(r, r, r); _m4.compose(_loc, _qI, _sc); ballMesh.setMatrixAt(i, _m4); ballMesh.setColorAt(i, col);
  if (pen.lastL) {
    _dirv.copy(_loc).sub(pen.lastL); const len = _dirv.length();
    if (len > 1e-5) {
      _dirv.divideScalar(len); _qt.setFromUnitVectors(_upv, _dirv); _mid.copy(_loc).add(pen.lastL).multiplyScalar(0.5);
      _sc.set(r, len, r); _m4.compose(_mid, _qt, _sc);
      const j = tubeMesh.count++; tubeMesh.setMatrixAt(j, _m4); tubeMesh.setColorAt(j, col);
    }
  } else pen.lastL = new THREE.Vector3();
  pen.lastL.copy(_loc);
  [ballMesh, tubeMesh].forEach(m => { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; });
  return true;
}
function undoStroke() { const s = strokes.pop(); if (s) { ballMesh.count = s.b0; tubeMesh.count = s.t0; } }
function clearStrokes() { strokes.length = 0; ballMesh.count = 0; tubeMesh.count = 0; }
function beginStroke(s) { s.pen = { b0: ballMesh.count, t0: tubeMesh.count, last: null, lastL: null, r: SIZES[state.size] }; }
function endStroke(s) {
  if (s.pen && s.pen.b0 < ballMesh.count) strokes.push({ b0: s.pen.b0, t0: s.pen.t0 });
  s.pen = null;
}
const _pp = new THREE.Vector3();
function penPoint(s, ray) {
  if (state.mode === 'board') {
    if (ray.direction.z > -0.05) return null;
    const t = (BOARD_Z - ray.origin.z) / ray.direction.z;
    _pp.copy(ray.direction).multiplyScalar(t).add(ray.origin);
    if (Math.abs(_pp.x) > BW / 2 || Math.abs(_pp.y) > BH / 2) return null;
    _pp.z = BOARD_Z + 0.003; return _pp;
  }
  return s.tip;   // настоящая 3D-точка щипка
}
function extendStroke(s, ray) {
  const pen = s.pen, p = penPoint(s, ray);
  if (!p) { pen.last = null; return; }
  const step = Math.max(pen.r * 1.3, 0.006);
  if (!pen.last) { if (addPoint(pen, p)) pen.last = p.clone(); return; }
  if (p.distanceTo(pen.last) < step) return;
  if (addPoint(pen, p)) pen.last.copy(p);
}

// ---------------------------------------------------------------- 3D-рука (скелет из метрических точек MediaPipe)
const handMat = [0x9fe0ff, 0xffc27a].map(c => new THREE.MeshLambertMaterial({ color: c, transparent: true, opacity: 0.92 }));
const jointGeo = new THREE.SphereGeometry(1, 8, 6), boneGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
slots.forEach(s => {
  const g = new THREE.Group(); g.visible = false; s.joints = []; s.bones = []; s.tip = new THREE.Vector3(); s.jp = [];
  for (let i = 0; i < 21; i++) { const m = new THREE.Mesh(jointGeo, handMat[s.i]); m.scale.setScalar(TIPS.includes(i) ? 0.0095 : 0.0072); g.add(m); s.joints.push(m); s.jp.push(new THREE.Vector3()); }
  CONN.forEach(() => { const m = new THREE.Mesh(boneGeo, handMat[s.i]); g.add(m); s.bones.push(m); });
  world.add(g); s.g3 = g;
});
const _bv = new THREE.Vector3(), _bq = new THREE.Quaternion();
function update3D(s, u, v, ew, eh) {
  const ray = rayFromUV(u, v, ew, eh);
  const dist = s.w ? s.dist : Math.max(0.25, Math.min(2.5, 45 / Math.max(s.palm, 20)));
  s.tip.copy(ray.direction).multiplyScalar(dist);   // точка щипка в мире: луч через курсор × расстояние до руки
  if (!s.w) { s.g3.visible = false; return; }
  const w = s.w, mx = (w[4].x + w[8].x) / 2, my = (w[4].y + w[8].y) / 2, mz = (w[4].z + w[8].z) / 2;
  for (let i = 0; i < 21; i++) {
    // камера MediaPipe: x вправо, y вниз, z от камеры -> мир three: x вправо, y вверх, z к зрителю
    s.jp[i].set(w[i].x - mx, -(w[i].y - my), -(w[i].z - mz)).applyQuaternion(headQ).add(s.tip);
    s.joints[i].position.copy(s.jp[i]);
  }
  CONN.forEach(([a, b], k) => {
    const A = s.jp[a], B = s.jp[b], m = s.bones[k];
    _bv.copy(B).sub(A); const len = _bv.length(); if (len < 1e-5) return;
    m.position.copy(A).add(B).multiplyScalar(0.5); m.quaternion.copy(_bq.setFromUnitVectors(_upv, _bv.divideScalar(len)));
    m.scale.set(0.0042, len, 0.0042);
  });
  handMat[s.i].emissive.setHex(s.pinch ? 0x1f6b1f : 0x000000);
  s.g3.visible = true;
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
  figure.updateMatrixWorld(true);
  const rects = menuRects(ew, eh);
  slots.forEach(s => {
    if (s.present && now - s.lastSeen > 400) { s.present = false; s.pinch = false; s.downEdge = s.upEdge = false; }
    if (!s.present) { release(s); endStroke(s); s.turnRef = null; s.g3.visible = false; s.hoverBtn = null; s.hoverCube = null; return; }
    const [u, v] = imgToEye(s.img[0], s.img[1], ew, eh); s.uv = [u, v];
    const px = u * ew, py = v * eh;
    update3D(s, u, v, ew, eh);
    s.hoverBtn = null;
    for (const r of rects) if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) { s.hoverBtn = r.id; break; }
    if (s.downEdge) {
      s.downEdge = false;
      if (s.hoverBtn) { activate(s.hoverBtn); s.blocked = true; }
      else {
        s.blocked = false;
        if (state.mode === 'cubes') {
          const hit = pickCube(rayFromUV(u, v, ew, eh));
          if (hit && !hit.cube.grabbedBy) {
            hit.cube.grabbedBy = s; hit.cube.floating = false; hit.cube.vel.set(0, 0, 0);
            s.grab = { cube: hit.cube, dist: hit.t, palm0: s.palm, vel: new THREE.Vector3(), last: hit.cube.mesh.position.clone() };
          }
        } else if (state.turn && state.mode === 'draw3d') s.turnRef = { u0: u, v0: v, ry: figure.rotation.y, rx: figure.rotation.x };
        else beginStroke(s);
      }
    }
    if (s.upEdge) { s.upEdge = false; release(s); endStroke(s); s.turnRef = null; s.blocked = false; }
    if (state.mode !== 'cubes') {
      s.hoverCube = null;
      if (s.turnRef && s.pinch && !s.blocked) {
        figure.rotation.y = s.turnRef.ry + (u - s.turnRef.u0) * 6;
        figure.rotation.x = Math.max(-1.2, Math.min(1.2, s.turnRef.rx + (v - s.turnRef.v0) * 4));
      } else if (s.pen && s.pinch && !s.blocked) extendStroke(s, rayFromUV(u, v, ew, eh));
    } else if (s.grab) {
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
  if (state.mode !== 'cubes') return;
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
function penCss() {
  if (PALETTE[state.color] === 'rainbow') return `hsl(${Math.round(rainbowH * 360)},100%,55%)`;
  return PALETTE[state.color];
}
function drawEyeHud(ew, eh, now) {
  const ctx = hud;
  menuRects(ew, eh).forEach(r => {
    const hov = slots.some(s => s.present && s.hoverBtn === r.id), fl = flash[r.id] && now - flash[r.id] < 250;
    const on = (r.id === 'debug' && state.debug) || (r.id === 'mock' && state.mock) || (r.id === 'turn' && state.turn);
    ctx.fillStyle = fl ? 'rgba(120,255,140,.95)' : hov ? 'rgba(62,166,255,.92)' : on ? 'rgba(40,110,70,.8)' : 'rgba(12,18,30,.72)';
    rr(ctx, r.x, r.y, r.w, r.h, 12); ctx.fill();
    ctx.strokeStyle = hov ? '#fff' : 'rgba(255,255,255,.45)'; ctx.lineWidth = 2; ctx.stroke();
    if (r.id === 'color') {
      ctx.fillStyle = penCss(); rr(ctx, r.x + 8, r.y + 8, r.w - 16, r.h - 16, 8); ctx.fill();
      return;
    }
    ctx.fillStyle = fl || hov ? '#001' : '#fff';
    let fs = Math.round(Math.min(24, r.h * 0.4));
    ctx.font = `bold ${fs}px system-ui,sans-serif`;
    while (fs > 9 && ctx.measureText(r.label).width > r.w - 8) { fs--; ctx.font = `bold ${fs}px system-ui,sans-serif`; }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(r.label, r.x + r.w / 2, r.y + r.h / 2);
  });
  slots.forEach(s => {
    if (!s.present || !s.lm) return;
    const P = s.lm.map(p => { const [u, v] = imgToEye(p.x, p.y, ew, eh); return [u * ew, v * eh]; });
    const col = s.pinch ? '#7dff6a' : s.color;
    if (!s.w) {   // запасной 2D-скелет, если нет метрических точек
    ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.strokeStyle = col;
    ctx.beginPath(); CONN.forEach(([a, b]) => { ctx.moveTo(P[a][0], P[a][1]); ctx.lineTo(P[b][0], P[b][1]); }); ctx.stroke();
    P.forEach((p, i) => { ctx.fillStyle = TIPS.includes(i) ? '#fff' : col; ctx.beginPath(); ctx.arc(p[0], p[1], TIPS.includes(i) ? 7 : 4.5, 0, 7); ctx.fill(); });
    }
    const [u, v] = s.uv || imgToEye(s.img[0], s.img[1], ew, eh), cx = u * ew, cy = v * eh;
    ctx.strokeStyle = s.pinch ? 'rgba(125,255,106,.9)' : 'rgba(255,255,255,.5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, s.pinch ? 8 : 14, 0, 7); ctx.stroke();
    if (!s.w && state.mode !== 'cubes' && !s.hoverBtn) { ctx.fillStyle = penCss(); ctx.beginPath(); ctx.arc(cx, cy, s.pinch ? 7 : 5, 0, 7); ctx.fill(); }
    if (s.grab) { ctx.fillStyle = 'rgba(125,255,106,.35)'; ctx.beginPath(); ctx.arc(cx, cy, 30, 0, 7); ctx.fill(); }
  });
  if (!slots.some(s => s.present) && state.started && !state.seen) {
    ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.font = '20px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText('покажи руки в камеру', ew / 2, eh * 0.06 + (state.debug ? 118 : 0));
  }
  if (state.debug) {
    const L = [
      `FPS ${stats.fps.toFixed(0)} · руки ${stats.handCount} (${stats.handFps.toFixed(0)}/с, ${stats.infMs.toFixed(0)}мс) · ${state.stereo ? 'стерео' : 'моно'}`,
      orient.has ? `гиро a${(orient.a / D2R).toFixed(0)} b${(orient.b / D2R).toFixed(0)} g${(orient.g / D2R).toFixed(0)}` : 'гиро: нет (тяни мышью/пальцем)',
      `IPD ${(state.ipd * 1000).toFixed(0)}мм · FOV ${state.fov.toFixed(0)}° · видео ${camOK ? vidW + '×' + vidH : 'нет'} · гр ${state.qAuto ? 'авто' : ''}${state.q}`,
      'щипок: ' + slots.map(s => s.present ? `${s.i ? 'B' : 'A'} ${s.ratio.toFixed(2)}${s.pinch ? '●' : '○'}` : `${s.i ? 'B' : 'A'} —`).join('  '),
      `${MODE_LABEL[state.mode]} · кисть ${(SIZES[state.size] * 2000).toFixed(0)}мм · мазков ${strokes.length} · точек ${ballMesh.count}`,
    ];
    ctx.font = '16px ui-monospace,monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    const x = ew * 0.05, y = eh * 0.03;
    ctx.fillStyle = 'rgba(0,0,0,.55)'; rr(ctx, x - 8, y - 6, Math.min(ew * 0.9, 560), L.length * 22 + 10, 8); ctx.fill();
    ctx.fillStyle = '#9dffb0'; L.forEach((t, i) => ctx.fillText(t, x, y + i * 22));
  }
}

// ---------------------------------------------------------------- главный цикл
let lastT = performance.now(), fpsAcc = 0, fpsN = 0, qLow = 0, qHigh = 0;
const _off = new THREE.Vector3(), _xAxis = new THREE.Vector3(1, 0, 0);
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) {
    stats.fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
    if (state.qAuto && state.started) {   // авто-качество: подстраиваем разрешение под FPS
      if (stats.fps < 38) { qLow++; qHigh = 0; } else if (stats.fps > 56) { qHigh++; qLow = 0; } else { qLow = 0; qHigh = 0; }
      if (qLow >= 3 && state.q > 0) { state.q--; qLow = 0; resize(); }
      if (qHigh >= 12 && state.q < 2) { state.q++; qHigh = 0; resize(); }
    }
  }
  if (state.mock) mockHand(now);
  updateHead();
  const eyes = layout(), ew = eyes[0].w, eh = eyes[0].h;
  processHands(now, dt, ew, eh);
  if (!state.seen && slots.some(s => s.present)) state.seen = true;
  stepCubes(now, dt);

  const half = state.ipd / 2;
  _off.copy(_xAxis).applyQuaternion(headQ);
  [camL, camR, headCam].forEach(c => { c.fov = state.fov; c.aspect = ew / eh; c.updateProjectionMatrix(); c.quaternion.copy(headQ); });
  camL.position.copy(_off).multiplyScalar(-half); camR.position.copy(_off).multiplyScalar(half);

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
  state, cubes, slots, strokes, strokeMesh: ballMesh, tubeMesh, figure, recenter, resetCubes, start, orient,
  setMode(m) { state.mode = m; onModeChange(); },
  uvOfCube(i) {
    const e = layout()[0], v = cubes[i].mesh.position.clone().applyQuaternion(headQ.clone().invert());
    if (v.z >= 0) return null;
    const f = 1 / Math.tan(state.fov * D2R / 2), asp = e.w / e.h;
    return [0.5 + (v.x / -v.z) * f / asp * 0.5, 0.5 - (v.y / -v.z) * f * 0.5];
  },
  eyeUvToImg(u, v) {
    const e = layout()[0], va = vidW / vidH, ea = e.w / e.h; let dw, dh;
    if (ea < va) { dh = e.h; dw = e.h * va; } else { dw = e.w; dh = e.w / va; }
    return [(u * e.w - (e.w - dw) / 2) / dw, (v * e.h - (e.h - dh) / 2) / dh];
  },
};
})();
