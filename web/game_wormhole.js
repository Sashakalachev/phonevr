/* «Червоточина» (мост Эллиса–Бронникова) на движке PhoneVR.
 *  Взгляд = гироскоп; ходьба определяется сама:
 *    • режим AR (6DoF): реальное смещение телефона в комнате двигает тебя по червоточине;
 *    • обычный режим (гироскоп): шаги ловятся по акселерометру — каждый шаг = рывок вперёд по взгляду.
 *  Луч для каждого пикселя интегрируется в метрике червоточины, на выходе берётся кубкарта мира A (лес) или B (пустыня). */
(() => {
'use strict';
const V = window.PhoneVR, THREE = V.THREE, R = V.renderer, st = V.state;
const D2R = Math.PI / 180;
const lin = c => new THREE.Color(c).convertSRGBToLinear();   // в r150 нет авто-перевода sRGB→linear
const Vc = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const C = Vc(0, 5.2, 0);          // центр горловины
const B = 3, A = 0.6;             // радиус горловины, длина тоннеля
const root = new THREE.Group(); root.visible = false; V.scene.add(root);

let seed = 7;
const rnd = (a = 0, b = 1) => a + (b - a) * ((seed = (seed * 16807) % 2147483647) / 2147483647);

// ---------- мир: общие помощники
const noiseGLSL = `
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*n2(p);p*=2.03;a*=.5;}return s;}`;
function sky(scene, body) {
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(900, 40, 20), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 d;${noiseGLSL}
    void main(){vec3 v=normalize(d);vec3 c;${body}
    gl_FragColor=vec4(c,1.);}` })));
}
function canvasTex(base, dots, rep) {
  const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) { g.fillStyle = dots[i % dots.length]; g.globalAlpha = rnd(.15, .6); g.fillRect(rnd(0, 512), rnd(0, 512), rnd(1, 5), rnd(1, 9)); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep);
  t.encoding = THREE.sRGBEncoding; t.anisotropy = 4; return t;
}
function ground(scene, tex, height) {
  const g = new THREE.PlaneGeometry(900, 900, 150, 150); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();
  scene.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: tex })));
}
const dummy = new THREE.Object3D();
function inst(scene, geo, mat, list) {
  const m = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((t, i) => {
    dummy.position.set(...t.p); dummy.scale.set(...t.s); dummy.rotation.set(...(t.r || [0, 0, 0])); dummy.updateMatrix();
    m.setMatrixAt(i, dummy.matrix);
    if (t.c) m.setColorAt(i, typeof t.c === 'string' ? lin(t.c) : t.c);
  });
  m.frustumCulled = false; scene.add(m); return m;
}
function bumpy(geo, k) {
  const p = geo.attributes.position, v = Vc();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const s = 1 + k * Math.sin(v.x * 17 + v.y * 11) * Math.sin(v.z * 13 - v.y * 19) + k * .6 * Math.sin(v.x * 31) * Math.sin(v.y * 29 + v.z * 23);
    v.multiplyScalar(s); p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals(); return geo;
}
// свет: в r150 «старые» единицы (×π), поэтому делим на π — как в новых версиях three
const PI = Math.PI;

function forest() {
  const s = new THREE.Scene(); s.fog = new THREE.Fog(lin(0xb9d3e6), 90, 420);
  sky(s, `float y=max(v.y,0.);c=mix(vec3(.55,.68,.78),vec3(.12,.3,.65),pow(y,.6));
    float cl=smoothstep(.48,.8,fbm(v.xz/(y+.18)*2.2));c=mix(c,vec3(.93),cl*smoothstep(0.,.12,v.y));
    float sn=max(dot(v,normalize(vec3(.5,.7,.3))),0.);c+=vec3(1.,.85,.6)*(pow(sn,900.)*4.+pow(sn,12.)*.15);`);
  s.add(new THREE.HemisphereLight(lin(0xcfe6ff), lin(0x3b4a22), 1.5 / PI));
  const sun = new THREE.DirectionalLight(lin(0xfff0d0), 2 / PI); sun.position.set(5, 7, 3); s.add(sun);
  const H = (x, z) => { const d = Math.hypot(x, z); return Math.max(0, d - 35) / 60 * (Math.sin(x * .035) * Math.cos(z * .028) + 1) * 3; };
  ground(s, canvasTex('#3f7a22', ['#2c5c18', '#5d9a2c', '#24480f', '#77a83a'], 70), H);
  const trunks = [], round = [], pine = [], shade = [], flowers = [], bush = [];
  for (let i = 0; i < 650; i++) {
    const a = rnd(0, 6.283), d = 14 + Math.pow(rnd(), .8) * 230, x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.abs(x) < 7 && Math.abs(z) < 40) continue;
    const y = H(x, z), k = rnd(.7, 1.5), col = new THREE.Color().setHSL(rnd(.22, .34), rnd(.5, .7), rnd(.15, .27));
    trunks.push({ p: [x, y + 2 * k, z], s: [k, k, k] });
    if (rnd() < .6) {
      round.push({ p: [x, y + 5.2 * k, z], s: [2.6 * k, 2.9 * k, 2.6 * k], r: [0, rnd(0, 6), 0], c: col });
      round.push({ p: [x + rnd(-1, 1) * k, y + 6.6 * k, z + rnd(-1, 1) * k], s: [1.8 * k, 1.8 * k, 1.8 * k], c: col });
    } else for (let j = 0; j < 3; j++) pine.push({ p: [x, y + (4 + j * 1.7) * k, z], s: [(2.5 - j * .6) * k, 3 * k, (2.5 - j * .6) * k], c: col.clone().offsetHSL(.04, 0, -.03) });
    shade.push({ p: [x - 1.6 * k, y + .04 + rnd(0, .02), z - 1 * k], s: [3 * k, 1, 2.6 * k] });
  }
  for (let i = 0; i < 2000; i++) { const x = rnd(-60, 60), z = rnd(-60, 60); flowers.push({ p: [x, H(x, z) + .12, z], s: [.09, .05, .09], c: ['#ffe14d', '#ffffff', '#d85cff', '#ff6a4d'][i % 7 % 4] }); }
  for (let i = 0; i < 260; i++) { const x = rnd(-70, 70), z = rnd(-70, 70); if (Math.hypot(x, z) < 8) continue; const k = rnd(.3, 1); bush.push({ p: [x, H(x, z) + k * .4, z], s: [k, k * .7, k], c: new THREE.Color().setHSL(rnd(.24, .33), .6, rnd(.14, .24)) }); }
  const lam = o => new THREE.MeshLambertMaterial(o);
  inst(s, new THREE.CylinderGeometry(.28, .45, 4.4, 8), lam({ color: lin(0x5d3b27) }), trunks);
  const crown = bumpy(new THREE.IcosahedronGeometry(1, 4), .07);
  inst(s, crown, lam({}), round); inst(s, crown, lam({}), bush);
  inst(s, bumpy(new THREE.ConeGeometry(1, 1, 20, 5), .08), lam({}), pine);
  const circle = new THREE.CircleGeometry(1, 16); circle.rotateX(-Math.PI / 2);
  inst(s, circle, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: .35, depthWrite: false }), shade);
  inst(s, new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial(), flowers);
  return s;
}
function desert() {
  const s = new THREE.Scene(); s.fog = new THREE.Fog(lin(0x8a4a48), 70, 430);
  sky(s, `float y=max(v.y,0.);c=mix(vec3(.55,.17,.1),vec3(.015,.01,.06),pow(y,.45));
    vec3 q=floor(v*260.);c+=step(.9975,h(q.xy+q.z*7.3))*smoothstep(.08,.4,v.y)*.9;
    c+=vec3(.22,.05,.3)*pow(fbm(v.xz/(y+.3)*1.6),3.)*2.;
    vec3 sd=normalize(vec3(-.25,.12,-1.));float sn=max(dot(v,sd),0.);
    c+=vec3(1.,.55,.2)*(smoothstep(.9990,.9993,sn)*3.+pow(sn,40.)*.6);
    vec3 pd=normalize(vec3(.55,.48,.7)),ax=normalize(cross(pd,vec3(0,1,0))),ay=cross(ax,pd);
    vec2 u=vec2(dot(v,ax),dot(v,ay))/.2;
    if(dot(v,pd)>0.){float r=length(u);
      if(r<1.){vec3 nn=vec3(u,sqrt(1.-r*r));float l=max(dot(nn,normalize(vec3(-.7,.3,.6))),0.);
        c=mix(vec3(.25,.45,.6),vec3(.75,.65,.55),fbm(vec2(u.y*7.,u.x*.6)))*(l+.06);}
      vec2 w=mat2(.95,-.3,.3,.95)*u;float e=length(vec2(w.x,w.y*4.));
      if(e>1.35&&e<2.1&&(w.y<0.||r>1.))c=mix(c,vec3(.85,.7,.55),.65*(.5+.5*sin(e*45.)));}`);
  s.add(new THREE.HemisphereLight(lin(0xb590ff), lin(0x5a2010), 1.3 / PI));
  const sun = new THREE.DirectionalLight(lin(0xffa060), 2.4 / PI); sun.position.set(-3, 2, -8); s.add(sun);
  const H = (x, z) => { const d = Math.hypot(x, z), k = Math.min(1, Math.max(0, d - 12) / 40); return k * (Math.abs(Math.sin(x * .06 + Math.sin(z * .04) * 2)) * 3 + Math.sin(z * .09) * .8); };
  ground(s, canvasTex('#a8572f', ['#7c3a20', '#cf7e48', '#5e2a1c', '#e09a62'], 60), H);
  const rocks = [], spires = [], mesas = [], crystals = [];
  for (let i = 0; i < 450; i++) { const x = rnd(-160, 160), z = rnd(-160, 160), k = Math.pow(rnd(), 3) * 3 + .2; if (Math.hypot(x, z) < 9) continue; rocks.push({ p: [x, H(x, z) + k * .2, z], s: [k, k * .6, k], r: [rnd(0, 3), rnd(0, 6), 0] }); }
  for (let i = 0; i < 70; i++) { const a = rnd(0, 6.283), d = rnd(25, 190), x = Math.cos(a) * d, z = Math.sin(a) * d, k = rnd(4, 16); spires.push({ p: [x, H(x, z) + k / 2 - 1, z], s: [rnd(1, 3), k, rnd(1, 3)], r: [rnd(-.1, .1), rnd(0, 6), rnd(-.1, .1)] }); }
  for (let i = 0; i < 45; i++) { const a = i / 45 * 6.283, d = rnd(230, 330), k = rnd(20, 55); mesas.push({ p: [Math.cos(a) * d, k / 2 - 3, Math.sin(a) * d], s: [rnd(18, 40), k, rnd(18, 40)], r: [0, rnd(0, 6), 0] }); }
  for (let i = 0; i < 34; i++) { const a = rnd(0, 6.283), d = rnd(10, 70), x = Math.cos(a) * d, z = Math.sin(a) * d, c = i % 2 ? '#35f0ff' : '#ff4fd8';
    for (let j = 0; j < 4; j++) { const k = rnd(.8, 3.5); crystals.push({ p: [x + rnd(-1, 1), H(x, z) + k * .4, z + rnd(-1, 1)], s: [k * .2, k, k * .2], r: [rnd(-.5, .5), 0, rnd(-.5, .5)], c }); } }
  const lam = c => new THREE.MeshLambertMaterial({ color: lin(c), flatShading: true });
  inst(s, bumpy(new THREE.IcosahedronGeometry(1, 1), .18), lam(0x6e3524), rocks);
  inst(s, new THREE.CylinderGeometry(.15, 1, 1, 6, 4), lam(0x7a3a2a), spires);
  inst(s, new THREE.CylinderGeometry(.6, 1, 1, 9), lam(0x6b2f2c), mesas);
  inst(s, new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial(), crystals);
  return s;
}

// ---------- метрика Эллиса (общая с оригиналом)
const rad = x => Math.hypot(Math.max(Math.abs(x) - A, 0), B);
let built = false, scenes, targets, cubes, mesh, U;
function build() {
  if (built) return; built = true;
  seed = 7;
  scenes = [forest(), desert()];
  const half = R.capabilities.isWebGL2 && (R.extensions.has('EXT_color_buffer_float') || R.extensions.has('EXT_color_buffer_half_float'));
  const SZ = 384;
  targets = [0, 1].map(() => new THREE.WebGLCubeRenderTarget(SZ, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType }));
  cubes = targets.map(t => new THREE.CubeCamera(.1, 1500, t));
  U = { envA: { value: targets[0].texture }, envB: { value: targets[1].texture }, l0: { value: 0 }, n: { value: Vc() },
    rot: { value: new THREE.Matrix3() }, tanF: { value: 1 }, asp: { value: 1 }, b: { value: B }, a: { value: A } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, depthTest: false, depthWrite: false,
    vertexShader: `varying vec2 q;void main(){q=position.xy;gl_Position=vec4(position.xy,.999,1.);}`,
    fragmentShader: `
precision highp float;
varying vec2 q;uniform samplerCube envA,envB;uniform float l0,tanF,asp,b,a;uniform vec3 n;uniform mat3 rot;
float rad(float l){float x=max(abs(l)-a,0.);return sqrt(x*x+b*b);}
void deriv(float l,float p,float L,out float dl,out float dphi,out float dp){
  float r=rad(l),x=max(abs(l)-a,0.)*sign(l);
  dl=p;dphi=L/(r*r);dp=L*L*x/(r*r*r*r);
}
void main(){
  vec3 d=normalize(rot*vec3(q.x*asp*tanF,q.y*tanF,-1.));
  float c=dot(d,n);
  vec3 t=d-c*n;float st=length(t);
  t= st>1e-5 ? t/st : normalize(cross(n,vec3(.3,.9,.1)));
  float l=l0,p=c,phi=0.,L=rad(l0)*st;
  float far=max(abs(l0),a)+b*14.;
  for(int i=0;i<110;i++){
    if(abs(l)>far && l*p>0.)break;
    float h=clamp(.12*(rad(l)+max(abs(l)-a-b*3.,0.)),.05*b,far*.2);
    float k1,m1,o1,k2,m2,o2;
    deriv(l,p,L,k1,m1,o1);
    deriv(l+.5*h*k1,p+.5*h*o1,L,k2,m2,o2);
    l+=h*k2;phi+=h*m2;p+=h*o2;
  }
  float r=rad(l);
  vec3 er=cos(phi)*n+sin(phi)*t, et=-sin(phi)*n+cos(phi)*t;
  float side=l>0.?1.:-1.;
  float al=atan(L/r,abs(p));
  vec3 o=normalize(er*cos(al)+et*sin(al));
  vec3 col;
  if(side>0.) col=textureCube(envA,o).rgb;
  else col=textureCube(envB,o*vec3(-1.,1.,1.)).rgb;
  col=clamp(col,0.,1.);
  col=mix(col*12.92,1.055*pow(col,vec3(1./2.4))-.055,step(.0031308,col));
  gl_FragColor=vec4(col,1.);
}` });
  mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.frustumCulled = false; mesh.renderOrder = -1000;
  mesh.onBeforeRender = (r, sc, cam) => {      // вызывается для каждого глаза
    _eo.copy(cam.position).sub(V.headPos).applyQuaternion(Qoff);
    stepS(l, n, _eo);
    U.l0.value = _sl; U.n.value.copy(_sn);
    _qq.copy(Qoff).multiply(V.headQ); _m4.makeRotationFromQuaternion(_qq); U.rot.value.setFromMatrix4(_m4);
    U.tanF.value = Math.tan(cam.fov * D2R / 2); U.asp.value = cam.aspect;
    mat.uniformsNeedUpdate = true;
  };
  root.add(mesh);
}

// ---------- состояние наблюдателя в мире червоточины
let l = 14; const n = Vc(0, -.04, 1).normalize();
const Qoff = new THREE.Quaternion();           // поворот «мир телефона → система червоточины»
const _eo = Vc(), _qq = new THREE.Quaternion(), _m4 = new THREE.Matrix4(), _sn = Vc(), _tg = Vc(), _n1 = Vc(), _ax = Vc(), _qt = new THREE.Quaternion(), _f = Vc();
let _sl = 0;
function stepS(l0, n0, v) {      // чистый шаг без переноса ориентации — для смещения глаза
  const vr = v.dot(n0); _tg.copy(v).addScaledVector(n0, -vr);
  const r = rad(l0); _sl = l0 + vr; const len = _tg.length();
  if (len > 1e-7) { const ang = len / r; _sn.copy(n0).multiplyScalar(Math.cos(ang)).addScaledVector(_tg, Math.sin(ang) / len).normalize(); } else _sn.copy(n0);
}
function move(v) {
  const vr = v.dot(n); _tg.copy(v).addScaledVector(n, -vr);
  const r = rad(l); l += vr; const len = _tg.length();
  if (len > 1e-7) {
    const ang = len / r;
    _n1.copy(n).multiplyScalar(Math.cos(ang)).addScaledVector(_tg, Math.sin(ang) / len).normalize();
    const w = .5 - .5 * l / Math.hypot(l, B);          // переносим ориентацию, чтобы на той стороне не крутило
    _ax.copy(n).cross(_n1);
    if (_ax.lengthSq() > 1e-14) { _ax.normalize(); Qoff.premultiply(_qt.setFromAxisAngle(_ax, ang * 2 * w)).normalize(); }
    n.copy(_n1);
  }
  l = THREE.MathUtils.clamp(l, -120, 120);
  const minY = (1.2 - C.y) / rad(l);                   // не проваливаемся под землю
  if (n.y < minY) { const hh = Math.hypot(n.x, n.z) || 1, k = Math.sqrt(Math.max(0, 1 - minY * minY)) / hh; n.set(n.x * k, minY, n.z * k).normalize(); }
}
function localUp() {
  const up = Vc(0, 1, 0);
  if (l < 0) { const w = THREE.MathUtils.smoothstep(-l, 0, B * 2); const r = up.clone().addScaledVector(n, -2 * n.y); up.lerp(r, w); }
  return up.normalize();
}
function aimToThroat() {     // развернуть систему так, чтобы взгляд сейчас смотрел на горловину
  _f.set(0, 0, -1).applyQuaternion(V.headQ); _f.y = 0;
  if (_f.lengthSq() < 1e-4) _f.set(0, 0, -1); _f.normalize();
  Qoff.setFromUnitVectors(_f, Vc(0, 0, -1));
}
function reset() { l = 14; n.set(0, -.04, 1).normalize(); aimToThroat(); pending = 0; flying = false; lastPos.copy(V.headPos); }

// ---------- откуда берём ходьбу
let pending = 0, flying = false, scale = 2, srcMode = 'pose', steps = 0, lastDir = Vc(0, 0, -1);
const SCALES = [1, 2, 3, 5, 8], lastPos = Vc();
const STRIDE = 0.7;                      // метров на шаг до масштаба
// шагомер по акселерометру: убираем гравитацию медленным фильтром, берём модуль остатка, ловим пики с адаптивным порогом
let gx = 0, gy = 0, gz = 0, haveG = false, sm = 0, prevSm = 0, lastStepT = 0, env = 0, thrNow = 0.6, sens = 2;
const SENS_THR = [0, 0.9, 0.6, 0.4];
function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  if (!haveG) { gx = a.x; gy = a.y; gz = a.z; haveG = true; return; }
  gx = gx * .98 + a.x * .02; gy = gy * .98 + a.y * .02; gz = gz * .98 + a.z * .02;
  const m = Math.hypot(a.x - gx, a.y - gy, a.z - gz);
  sm = sm * .55 + m * .45;
  env = Math.max(env * .997, sm);
  thrNow = Math.max(SENS_THR[sens], env * .35);
  const t = performance.now();
  if (prevSm <= thrNow && sm > thrNow && t - lastStepT > 260) { lastStepT = t; stepOnce(); }
  prevSm = sm;
}
function stepOnce() { steps++; pending += STRIDE * scale; }
let dbgPose = false;   // для тестов без реального ARCore
const poseMode = () => (st.xr || dbgPose) && srcMode === 'pose';

function update(dt, now) {
  if (!built) return;
  dt = Math.min(dt, .05);
  let move_w = Vc();
  if (poseMode()) {
    const d = V.headPos.clone().sub(lastPos); lastPos.copy(V.headPos);
    if (d.length() < .5) move_w.copy(d).multiplyScalar(scale);     // скачок позиции (потеря трекинга) игнорируем
  } else {
    const f = _f.set(0, 0, -1).applyQuaternion(V.headQ); f.y = 0;
    if (f.lengthSq() > .04) lastDir.copy(f).normalize();
    const k = 1 - Math.exp(-dt * 6), amt = pending * k; pending -= amt;
    move_w.copy(lastDir).multiplyScalar(amt);
  }
  if (flying) { _f.set(0, 0, -1).applyQuaternion(V.headQ); move_w.addScaledVector(_f, 3 * scale * .5 * dt); }
  if (move_w.lengthSq() > 0) { const v = move_w.applyQuaternion(Qoff); const k = Math.max(1, Math.ceil(v.length() / .15)); v.divideScalar(k); for (let i = 0; i < k; i++) move(v); }
  // держим «верх» мира: подкручиваем систему червоточины, а не голову
  _f.set(0, 1, 0).applyQuaternion(Qoff); const want = localUp();
  _qt.setFromUnitVectors(_f, want); _qq.identity().slerp(_qt, 1 - Math.exp(-dt * 1.5)); Qoff.premultiply(_qq).normalize();
  // зонды (кубкарты) стоят там, где мы; два мира обновляем через кадр
  const rA = l > 0 ? rad(l) : B, rB = l < 0 ? rad(l) : B;
  cubes[0].position.copy(n).multiplyScalar(rA).add(C);
  cubes[1].position.copy(n).multiply(_f.set(-1, 1, 1)).multiplyScalar(rB).add(C);
  cubes.forEach(c => { c.position.y = Math.max(c.position.y, 1); });
  const first = !update.i; update.i = (update.i || 0) + 1;
  const ac = R.autoClear; R.autoClear = true;
  if (first || update.i % 2 === 0) cubes[0].update(R, scenes[0]);
  if (first || update.i % 2 === 1) cubes[1].update(R, scenes[1]);
  R.autoClear = ac;
}
function where() { const x = Math.abs(l) - A; return x < B * .5 ? 'Внутри горловины' : l > 0 ? 'Мир A: лес' : 'Мир B: пустыня'; }
// ---- руки из камеры поверх червоточины: вырезаем по контуру пальцев и ладони
const BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [0, 17, 18, 19, 20]], PALM = [0, 1, 5, 9, 13, 17];
const mc = document.createElement('canvas'), mx = mc.getContext('2d');
function drawHands(ctx, ew, eh) {
  const vs = V.vid, src = vs.src, now = performance.now();
  if (!src || (src.readyState != null && src.readyState < 2)) return;
  const hs = V.slots.filter(h => h.present && h.lm && now - h.lastSeen < 400); if (!hs.length) return;
  const iw = Math.ceil(ew), ih = Math.ceil(eh);
  if (mc.width !== iw || mc.height !== ih) { mc.width = iw; mc.height = ih; }
  mx.globalCompositeOperation = 'source-over'; mx.clearRect(0, 0, iw, ih);
  const k = Math.max(ew / vs.w, eh / vs.h), dw = vs.w * k, dh = vs.h * k;
  mx.fillStyle = mx.strokeStyle = '#fff'; mx.lineCap = mx.lineJoin = 'round'; mx.shadowColor = '#fff'; mx.shadowBlur = Math.max(2, eh * .008);
  hs.forEach(h => {
    const P = h.lm.map(p => { const e = V.imgToEye(p.x, p.y, ew, eh); return [e[0] * ew, e[1] * eh]; });
    const fw = Math.max(6, h.palm * k * .3);
    mx.lineWidth = fw;
    BONES.forEach(ch => { mx.beginPath(); ch.forEach((id, i) => i ? mx.lineTo(P[id][0], P[id][1]) : mx.moveTo(P[id][0], P[id][1])); mx.stroke(); });
    mx.beginPath(); PALM.forEach((id, i) => i ? mx.lineTo(P[id][0], P[id][1]) : mx.moveTo(P[id][0], P[id][1])); mx.closePath(); mx.fill(); mx.lineWidth = fw * 1.1; mx.stroke();
  });
  mx.shadowBlur = 0; mx.globalCompositeOperation = 'source-in';
  try { mx.drawImage(src, (ew - dw) / 2, (eh - dh) / 2, dw, dh); } catch (e) { return; }
  ctx.drawImage(mc, 0, 0);
}
function hud(ctx, ew, eh) {
  if (!built) return;
  drawHands(ctx, ew, eh);
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.shadowColor = '#000'; ctx.shadowBlur = 6; ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(eh * .05)}px system-ui,sans-serif`; ctx.fillText(where(), ew / 2, eh * .03);
  ctx.font = `${Math.round(eh * .035)}px system-ui,sans-serif`; ctx.fillStyle = '#cfe9ff';
  const x = Math.max(0, Math.abs(l) - A);
  ctx.fillText(`до горловины ${x.toFixed(1)} м · шаг ×${scale}`, ew / 2, eh * .09);
  ctx.fillText(poseMode() ? 'иди по комнате — ты двигаешься' : (st.xr ? 'шаги по акселерометру' : `шагай на месте или вперёд · шагов ${steps}`), ew / 2, eh * .13);
  ctx.globalAlpha = .6; ctx.fillText(`акс ${sm.toFixed(2)} / порог ${thrNow.toFixed(2)} · чувств. ${sens}`, ew / 2, eh * .17); ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
}
let grids = [];
V.register({
  id: 'worm', label: 'Червоточ.',
  get buttons() { return [['reset', 'Заново'], ['fly', flying ? 'Стоп' : 'Лететь'], ['sm', 'Шаг −'], ['sp', 'Шаг +'], ['sens', 'Чувств. ' + sens], ['src', st.xr ? (srcMode === 'pose' ? 'Ход: поза' : 'Ход: шаги') : 'Ход: шаги']]; },
  enter() {
    build(); root.visible = true; reset();
    grids = []; V.scene.children.forEach(o => { if (o.isLineSegments && o.visible) { grids.push(o); o.visible = false; } });
    window.addEventListener('devicemotion', onMotion);
  },
  exit() { root.visible = false; grids.forEach(o => { o.visible = true; }); window.removeEventListener('devicemotion', onMotion); flying = false; },
  update, hud,
  onButton(id) {
    if (id === 'reset') reset();
    else if (id === 'sens') sens = sens % 3 + 1;
    else if (id === 'fly') flying = !flying;
    else if (id === 'sm') scale = SCALES[Math.max(0, SCALES.indexOf(scale) - 1)];
    else if (id === 'sp') scale = SCALES[Math.min(SCALES.length - 1, SCALES.indexOf(scale) + 1)];
    else if (id === 'src') { srcMode = srcMode === 'pose' ? 'steps' : 'pose'; lastPos.copy(V.headPos); }
  },
});
window.__wh = { stepOnce, onMotion, reset, move, get l() { return l; }, set l(v) { l = v; }, n, Qoff, get steps() { return steps; }, get scale() { return scale; }, get pending() { return pending; }, cubes: () => cubes, poseMode, lastPos, set dbgPose(v) { dbgPose = v; } };
})();
