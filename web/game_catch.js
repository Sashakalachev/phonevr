/* Игра «Ловец искр» — первая игра на движке PhoneVR (через window.PhoneVR).
 *  синие искры  — коснись рукой, чтобы лопнули
 *  золотые      — схвати щипком и брось в портал (+5)
 *  красные      — открытой рукой НЕ трогать; схвати щипком и брось в портал (+3)
 * Что долетело до головы — минус сердце (золотые не считаются). */
(() => {
'use strict';
const V = window.PhoneVR, THREE = V.THREE, S = V.slots;
const root = new THREE.Group(); root.visible = false; V.scene.add(root);
const PORTAL = new THREE.Vector3(0, 0.1, -2.0), portalN = new THREE.Vector3(0, 0, 1);   // портал стоит в пространстве; нормаль смотрит на игрока

// ---- портал
const portal = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.04, 12, 48), new THREE.MeshBasicMaterial({ color: 0x7cf0ff }));
portal.position.copy(PORTAL); root.add(portal);
const glow = new THREE.Mesh(new THREE.CircleGeometry(0.52, 32), new THREE.MeshBasicMaterial({ color: 0x7cf0ff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }));
glow.position.copy(PORTAL); root.add(glow);

// ---- звук
let ac = null;
function beep(f, d, type, vol, f2) {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + d);
    g.gain.setValueAtTime(vol || 0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g).connect(ac.destination); o.start(t); o.stop(t + d);
  } catch (e) { /* звук не обязателен */ }
}

// ---- частицы
const parts = [];
const partGeo = new THREE.SphereGeometry(1, 6, 4);
for (let i = 0; i < 80; i++) { const m = new THREE.Mesh(partGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })); m.visible = false; root.add(m); parts.push({ m, v: new THREE.Vector3(), life: 0 }); }
function burst(p, color, n) {
  let k = 0;
  for (const q of parts) {
    if (q.life > 0) continue;
    q.m.position.copy(p); q.m.material.color.setHex(color); q.m.visible = true; q.life = 0.6;
    q.v.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).normalize().multiplyScalar(0.4 + Math.random() * 0.9);
    if (++k >= n) break;
  }
}

// ---- подписи-спрайты
function label(text, sub, w, h) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const tex = new THREE.CanvasTexture(c), spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(w || 0.6, (h || 0.3), 1); spr.renderOrder = 10;
  spr.userData.draw = (t, s) => {
    const x = c.getContext('2d'); x.clearRect(0, 0, 512, 256); x.textAlign = 'center'; x.fillStyle = '#fff'; x.shadowColor = '#000'; x.shadowBlur = 10;
    x.font = 'bold 84px system-ui,sans-serif'; x.fillText(t, 256, 120); x.font = '40px system-ui,sans-serif'; x.fillStyle = '#cfe9ff'; x.fillText(s || '', 256, 190); tex.needsUpdate = true;
  };
  spr.userData.draw(text, sub); return spr;
}

// ---- шарики
const TYPES = {
  blue: { col: 0x3aa0ff, r: 0.09, grab: false },
  gold: { col: 0xffc400, r: 0.10, grab: true },
  red:  { col: 0xff3b30, r: 0.10, grab: true },
  start: { col: 0x6cff8a, r: 0.1, grab: false },
};
const orbGeo = new THREE.SphereGeometry(1, 16, 12), redGeo = new THREE.IcosahedronGeometry(1, 1);
const orbs = [];
function spawnOrb(type, pos, vel) {
  const T = TYPES[type];
  const mesh = new THREE.Mesh(type === 'red' ? redGeo : orbGeo, new THREE.MeshLambertMaterial({ color: T.col, emissive: T.col, emissiveIntensity: 0.55, flatShading: type === 'red' }));
  mesh.scale.setScalar(T.r); mesh.position.copy(pos); root.add(mesh);
  const o = { type, T, mesh, baseY: pos.y, pos: mesh.position, vel: vel ? vel.clone() : new THREE.Vector3(), held: null, thrown: false, age: 0, spin: Math.random() * 2 };
  orbs.push(o); return o;
}
function killOrb(o) { root.remove(o.mesh); o.mesh.material.dispose(); const i = orbs.indexOf(o); if (i >= 0) orbs.splice(i, 1); }

// ---- состояние игры
let st = 'menu', score = 0, lives = 3, best = 0, t = 0, spawnT = 0, startOrb = null, startLbl = null, flashT = 0;
const fwd = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), eul = new THREE.Euler();
function headForward() { return fwd.set(0, 0, -1).applyQuaternion(V.headQ).setY(0).normalize(); }
function showStart(text, sub) {
  const f = headForward().clone();
  if (startOrb) killOrb(startOrb);
  startOrb = spawnOrb('start', tmp.copy(f).multiplyScalar(0.85).add(V.headPos).setY(V.headPos.y - 0.05));
  if (!startLbl) { startLbl = label(text, sub, 0.34, 0.17); root.add(startLbl); }
  startLbl.userData.draw(text, sub);
  startLbl.position.copy(startOrb.pos).add(tmp2.set(0, 0.2, 0));
}
function placePortal() {   // портал ставим перед игроком в момент входа в игру
  const f = headForward();
  PORTAL.copy(V.headPos).addScaledVector(f, 2.0); PORTAL.y += 0.1; portalN.copy(f).negate();
  portal.position.copy(PORTAL); glow.position.copy(PORTAL);
  portal.rotation.set(0, Math.atan2(portalN.x, portalN.z), 0); glow.rotation.copy(portal.rotation);
}
function reset() { orbs.slice().forEach(killOrb); score = 0; lives = 3; t = 0; spawnT = 1; startOrb = null; }
function startGame() { reset(); st = 'play'; if (startLbl) startLbl.visible = false; beep(520, 0.25, 'triangle', 0.18, 900); }
function gameOver() {
  st = 'over'; best = Math.max(best, score); beep(300, 0.6, 'sawtooth', 0.2, 80);
  orbs.slice().forEach(o => { if (o !== startOrb) killOrb(o); });
  showStart('ЕЩЁ РАЗ', 'счёт ' + score + ' · рекорд ' + best); startLbl.visible = true;
}
function hurt(p) { lives--; flashT = 0.35; burst(p, 0xff3b30, 14); beep(140, 0.35, 'sawtooth', 0.25, 70); if (lives <= 0) gameOver(); }

function spawnRandom() {
  const r = Math.random(), late = t > 10;
  const type = r < 0.68 ? 'blue' : (r < 0.84 ? 'gold' : (late ? 'red' : 'blue'));
  const f = headForward();
  eul.set((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 1.1, 0);
  const dir = tmp.copy(f).applyEuler(eul);
  const pos = dir.clone().multiplyScalar(2.2).add(V.headPos); pos.y += 0.1;
  const aim = new THREE.Vector3((Math.random() - .5) * 0.25, (Math.random() - .5) * 0.2, (Math.random() - .5) * 0.25);
  const speed = (0.42 + Math.min(0.5, t * 0.006)) * (type === 'gold' ? 0.8 : 1);
  spawnOrb(type, pos, aim.add(V.headPos).sub(pos).normalize().multiplyScalar(speed));
}

// ---- руки
const hs = [0, 1].map(() => ({ prev: new THREE.Vector3(), vel: new THREE.Vector3(), has: false, holding: null }));
const TIPJ = [4, 8, 12, 16, 20, 0, 5, 9, 13, 17];
function handPoints(s) { return s.w ? TIPJ.map(i => s.jp[i]) : [s.tip]; }
function nearest(s, p) { let d = 1e9; handPoints(s).forEach(q => { d = Math.min(d, q.distanceTo(p)); }); return d; }

function releaseOrb(s, h) {
  const o = h.holding; if (!o) return; h.holding = null; o.held = null; o.thrown = true;
  const v = h.vel.clone().multiplyScalar(1.5); if (v.length() > 6) v.setLength(6);
  const toP = PORTAL.clone().sub(o.pos).normalize();
  const sp = Math.max(v.length(), 2.2);
  o.vel.copy(v.length() > 0.5 ? v.normalize().lerp(toP, 0.5).normalize() : toP).multiplyScalar(sp);
  beep(380, 0.15, 'triangle', 0.12, 620);
}

function update(dt, now) {
  t += st === 'play' ? dt : 0; flashT = Math.max(0, flashT - dt);
  glow.material.opacity = 0.14 + 0.06 * Math.sin(now * 0.004);
  // скорость рук и хваты
  S.forEach((s, i) => {
    const h = hs[i];
    if (!s.present) { if (h.holding) releaseOrb(s, h); h.has = false; return; }
    if (h.has) h.vel.lerp(tmp.copy(s.tip).sub(h.prev).divideScalar(Math.max(dt, 1e-3)), 0.4); else h.vel.set(0, 0, 0);
    h.prev.copy(s.tip); h.has = true;
    if (h.holding && !s.pinch) releaseOrb(s, h);
    if (s.pinch && !h.holding) {
      for (const o of orbs) if (o.T.grab && !o.held && nearest(s, o.pos) < o.T.r + 0.07) { o.held = s; o.thrown = false; h.holding = o; beep(300, 0.08, 'square', 0.08); break; }
    }
    if (h.holding) { h.holding.pos.lerp(s.tip, 0.5); h.holding.vel.set(0, 0, 0); }
  });
  // спавн
  if (st === 'play') {
    spawnT -= dt;
    if (spawnT <= 0) { spawnRandom(); spawnT = Math.max(0.55, 1.7 - t * 0.02); }
  }
  // шарики
  orbs.slice().forEach(o => {
    o.age += dt; o.spin += dt * 2;
    o.mesh.rotation.y = o.spin; o.mesh.rotation.x = o.spin * 0.6;
    const pulse = 1 + 0.06 * Math.sin(o.age * 6 + o.spin);
    o.mesh.scale.setScalar(o.T.r * pulse * (o.type === 'start' ? 1 + 0.08 * Math.sin(now * 0.005) : 1));
    if (o === startOrb) { o.pos.y = o.baseY + 0.02 * Math.sin(now * 0.003); }
    else if (!o.held) o.pos.addScaledVector(o.vel, dt);
    // касание рукой
    if (!o.held && !o.thrown) {
      for (const s of S) {
        if (!s.present) continue;
        if (nearest(s, o.pos) < o.T.r + 0.025) {
          if (o.type === 'start') { startGame(); return; }
          if (o.type === 'blue') { score++; burst(o.pos, o.T.col, 10); beep(660 + Math.random() * 200, 0.12, 'sine', 0.14, 990); killOrb(o); return; }
          if (o.type === 'red' && !s.pinch) { hurt(o.pos); killOrb(o); return; }
        }
      }
    }
    // портал
    tmp.copy(o.pos).sub(PORTAL); const along = tmp.dot(portalN); tmp.addScaledVector(portalN, -along);
    if (o.thrown && along < 0.25 && tmp.length() < 0.7) {
      const pts = o.type === 'gold' ? 5 : 3; score += pts; burst(o.pos, o.T.col, 16);
      beep(523, 0.12, 'triangle', 0.16); setTimeout(() => beep(784, 0.2, 'triangle', 0.16), 90); killOrb(o); return;
    }
    if (o.thrown && (o.pos.distanceTo(V.headPos) > 5)) { killOrb(o); return; }
    // долетел до головы
    if (!o.thrown && !o.held && o !== startOrb && o.pos.distanceTo(V.headPos) < 0.2) {
      if (o.type === 'gold') { burst(o.pos, o.T.col, 6); killOrb(o); } else hurt(o.pos);
      if (o.type !== 'gold') killOrb(o);
    }
  });
  // частицы
  parts.forEach(q => { if (q.life <= 0) return; q.life -= dt; q.m.position.addScaledVector(q.v, dt); q.m.scale.setScalar(0.012 * Math.max(q.life, 0) / 0.6 + 0.002); q.m.material.opacity = Math.max(q.life / 0.6, 0); if (q.life <= 0) q.m.visible = false; });
  if (startLbl && startLbl.visible && startOrb) startLbl.position.copy(startOrb.pos).add(tmp2.set(0, 0.2, 0));
}

function hud(ctx, ew, eh) {
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
  if (flashT > 0) { ctx.fillStyle = `rgba(255,40,40,${flashT})`; ctx.fillRect(0, 0, ew, eh); }
  ctx.fillStyle = '#fff';
  if (st === 'play') {
    ctx.font = `bold ${Math.round(eh * 0.07)}px system-ui,sans-serif`; ctx.fillText('★ ' + score + '   ' + '♥'.repeat(Math.max(lives, 0)), ew / 2, eh * 0.03);
  } else {
    ctx.font = `bold ${Math.round(eh * 0.075)}px system-ui,sans-serif`; ctx.fillText('ЛОВЕЦ ИСКР', ew / 2, eh * 0.03);
    ctx.font = `${Math.round(eh * 0.036)}px system-ui,sans-serif`; ctx.fillStyle = '#cfe9ff';
    ['синие — коснись рукой', 'золотые и красные — схвати щипком и брось в портал', 'красные не трогай открытой рукой'].forEach((l, i) => ctx.fillText(l, ew / 2, eh * (0.12 + i * 0.05)));
  }
  ctx.shadowBlur = 0;
}

V.register({
  id: 'catch', label: 'Игра: искры', buttons: [['restart', 'Заново']],
  enter() { placePortal(); root.visible = true; reset(); st = 'menu'; showStart('СТАРТ', 'коснись шара рукой'); startLbl.visible = true; },
  exit() { root.visible = false; orbs.slice().forEach(killOrb); startOrb = null; hs.forEach(h => { h.holding = null; }); },
  update, hud,
  onButton(id) { if (id === 'restart') { reset(); st = 'menu'; showStart('СТАРТ', 'коснись шара рукой'); startLbl.visible = true; } },
});
window.__game = { orbs, spawnOrb, get st() { return st; }, get score() { return score; }, get lives() { return lives; }, hs, startGame };
})();
