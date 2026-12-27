import Peer from './peer.js';
import { QRCode, Level } from './vendor/qrcode.js';
import { createRenderer } from './render.js';
import { createGame, steer, SPEED, COUNTDOWN } from './game.js';
import { createFx } from './fx.js';
import { GOAL, REST } from './world.js';
import { play, prepareAudio, unlockAudio, audioBlocked, startEngine, engineLoad, stopEngine } from './audio.js';

const $ = (s) => document.querySelector(s);
const makeCode = () => Math.random().toString(36).slice(2, 7).toUpperCase();
const PLANES = ['vajra', 'player', 'delta'], PLANE_NAMES = { vajra: 'VAJRA (stealth)', player: 'FALCON (twin tail)', delta: 'RAPTOR-D (delta)' };
const keys = {};
const NONE = { x: 0, y: 0, fire: false, missile: false, flare: false, boost: false, gear: false, roll: 0, throttle: .5 };
// one seat per local pilot: the phone paired to it, camera and keyboard gear
const seats = [0, 1].map(() => ({ peer: null, conn: null, input: { ...NONE, at: 0 }, camera: 0, gear: false, ready: false, holdFire: false, shake: 0 }));
const COLORS = ['#16bce8', '#e85d37', '#41d16a', '#f4c430', '#b05cff', '#ff5fa2', '#f2f5f8', '#3b4654'];
const hex = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

let renderer, mode = 'menu', role = 'solo', plane = 'vajra', planeColor = '#16bce8', friendColor = '#e85d37';
let game, fx = createFx(), me = 0;
let snap, snapAt = 0, mine;                    // guest only
let peer, conn, friend, friendPlane = 'delta', friendInput = { ...NONE, at: 0 };
let events = [], frameDt = 0, lastNet = 0, lastHud = 0, last = performance.now(), frames = 0, spent = 0;

const send = (c, m) => { if (c?.open) c.send(m); };
function showPage(id) {
  document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
  $('#' + id).classList.add('active');
}
function overlay(id) {
  document.querySelectorAll('.overlay').forEach((o) => o.classList.remove('show'));
  if (id) $('#' + id).classList.add('show');
}
const lobbyText = (t) => { $('#lobby-message').textContent = t; };

// ---------- menu ----------
const rgb = (c) => { const n = parseInt(String(c).slice(1), 16); return Number.isFinite(n) ? [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255] : [1, 1, 1]; };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } };
const load = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
plane = PLANES.includes(load('bjet-plane1')) ? load('bjet-plane1') : plane;
planeColor = hex(load('bjet-color1'), planeColor);
friendPlane = PLANES.includes(load('bjet-plane2')) ? load('bjet-plane2') : friendPlane;
friendColor = hex(load('bjet-color2'), friendColor);
const loadout = (seat) => (seat ? { plane: friendPlane, color: friendColor } : { plane, color: planeColor });
function setLoadout(seat, p, c) {
  const old = loadout(seat), next = { plane: PLANES.includes(p) ? p : old.plane, color: hex(c, old.color) };
  if (seat) { friendPlane = next.plane; friendColor = next.color; } else { plane = next.plane; planeColor = next.color; }
  save('bjet-plane' + (seat + 1), next.plane); save('bjet-color' + (seat + 1), next.color);
  updateLoadout();
  if (!seat) send(conn, { type: 'custom', plane, color: planeColor });
}
function updateLoadout() {
  const label = (p, c) => `${PLANE_NAMES[p] || p} · ${String(c).toUpperCase()}`;
  $('#plane-select').value = $('#lobby-plane-select').value = plane;
  $('#paint-color').value = $('#lobby-paint-color').value = planeColor;
  document.querySelectorAll('[data-seat]').forEach((card) => {
    const { plane: p, color } = loadout(Number(card.dataset.seat));
    card.style.setProperty('--paint', color);
    card.querySelector('select').value = p;
    card.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', b.dataset.color === color));
  });
  if (role === 'guest') {
    $('#host-loadout').textContent = label(friendPlane, friendColor);
    $('#guest-loadout').textContent = label(plane, planeColor);
  } else {
    $('#host-loadout').textContent = label(plane, planeColor);
    $('#guest-loadout').textContent = friend ? label(friendPlane, friendColor) : 'WAITING FOR PILOT';
  }
}
document.querySelectorAll('[data-seat]').forEach((card) => {
  const seat = Number(card.dataset.seat);
  card.querySelector('select').onchange = (e) => setLoadout(seat, e.target.value);
  for (const color of COLORS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'swatch'; b.dataset.color = color; b.style.background = color; b.setAttribute('aria-label', 'Colour ' + color);
    b.onclick = () => setLoadout(seat, null, color);
    card.querySelector('.swatches').append(b);
  }
});
$('#plane-select').onchange = $('#lobby-plane-select').onchange = (e) => setLoadout(0, e.target.value);
$('#paint-color').oninput = $('#lobby-paint-color').oninput = (e) => setLoadout(0, null, e.target.value);

function toMenu(message = '') {
  mode = 'menu'; if (role === 'split') role = 'solo'; stopEngine(); overlay();
  showPage('home'); $('#notice').textContent = message;
}
updateLoadout();
$('#solo-btn').onclick = () => { leaveRoom(); begin('solo'); };
$('#duo-btn').onclick = () => openSplit();

// ---------- split screen: two jets on one screen, one phone each ----------
const inSplit = () => mode === 'menu' && $('#split').classList.contains('active');
function openSplit() {
  unlockAudio(); leaveRoom(); closePair(); showPage('split');
  seats.forEach((s) => { s.ready = false; });
  startRemote(0); startRemote(1); splitStatus();
}
function splitStatus() {
  seats.forEach((s, i) => {
    const on = !!s.conn?.open;
    $(`#status-${i}`).textContent = !on ? 'Phone se QR scan karo (ya keyboard)' : s.ready ? 'READY ✓' : 'Phone connected — jet chuno, READY dabao';
    $(`#qr-${i}`).classList.toggle('joined', on);
  });
}
// both phones ready -> take off
function checkReady() {
  splitStatus();
  if (inSplit() && seats.every((s) => s.conn?.open && s.ready)) begin('split');
}
$('#split-start').onclick = () => begin('split');
$('#split-back').onclick = () => toMenu();
$('#online-btn').onclick = () => { unlockAudio(); leaveRoom(); showPage('lobby'); lobbyText('Ek player CREATE kare, doosra code daal kar JOIN kare.'); };

// ---------- 2 player room ----------
function leaveRoom() {
  const old = peer;
  peer = conn = friend = null; role = 'solo';
  old?.destroy();
  $('#room-code').value = ''; $('#launch-btn').hidden = true; $('#invite-wrap').hidden = true;
}
$('#create-room').onclick = () => {
  unlockAudio(); leaveRoom(); role = 'host';
  const code = makeCode();
  const p = peer = new Peer('jetstrike-' + code);
  lobbyText('Room ban raha hai…');
  p.on('open', () => {
    $('#room-code').value = code; lobbyText('Invite QR scan karo ya room code share karo.');
    const invite = new URL(location.href); invite.searchParams.set('room', code);
    drawQR(invite.href, 'invite-qr'); $('#invite-wrap').hidden = false; updateLoadout();
  });
  p.on('connection', (c) => {
    if (conn?.open) { c.on('open', () => c.close()); return; } // room holds two pilots
    conn = c;
    c.on('data', (d) => {
      if (d.type === 'hello') {
        friendPlane = PLANES.includes(d.plane) ? d.plane : 'delta'; friendColor = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#e85d37'; friend = c;
        updateLoadout(); send(c, { type: 'custom', plane, color: planeColor }); $('#launch-btn').hidden = false; lobbyText('Dost jud gaya! Dono pilots ke loadouts ready. LAUNCH dabao.');
      } else if (d.type === 'custom') { friendPlane = PLANES.includes(d.plane) ? d.plane : friendPlane; friendColor = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : friendColor; updateLoadout();
      } else if (d.type === 'input') friendInput = { ...clean(d), at: performance.now() };
      else if (d.type === 'pause') togglePause();
    });
    c.on('close', () => {
      if (conn !== c) return;
      conn = friend = null; $('#launch-btn').hidden = true;
      lobbyText('Dost chala gaya. Naye player ka intezaar…');
      $('#net-status').textContent = 'WINGMAN LEFT';
    });
  });
  p.on('error', (e) => { if (peer === p) lobbyText('Room error: ' + e.type + '. Dobara try karo.'); });
};
$('#join-room').onclick = () => {
  unlockAudio();
  const code = $('#join-code').value.trim().toUpperCase();
  if (!code) return lobbyText('Pehle room code likho.');
  leaveRoom(); role = 'guest';
  const p = peer = new Peer();
  lobbyText('Connect ho raha hai…');
  p.on('open', () => {
    const c = conn = p.connect('jetstrike-' + code, { reliable: true });
    c.on('open', () => { send(c, { type: 'hello', plane, color: planeColor }); lobbyText('Jud gaye! Host ke LAUNCH ka intezaar…'); updateLoadout(); });
    c.on('data', (d) => { if (d.type === 'start') { friendPlane = PLANES.includes(d.plane) ? d.plane : 'vajra'; friendColor = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#16bce8'; begin('guest'); } else if (d.type === 'custom') { friendPlane = PLANES.includes(d.plane) ? d.plane : friendPlane; friendColor = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : friendColor; updateLoadout(); } else if (d.type === 'pause') setPaused(d.value); else onHost(d); });
    c.on('close', () => { if (conn === c) { leaveRoom(); toMenu('Host disconnected.'); } });
  });
  p.on('error', (e) => { if (peer === p) lobbyText('Join error: ' + e.type + '. Code check karo.'); });
};
$('#copy-code').onclick = () => navigator.clipboard?.writeText($('#room-code').value);
$('#launch-btn').onclick = () => begin('host');
$('#back-home').onclick = () => { leaveRoom(); toMenu(); };

function onHost(d) {
  if (d.type === 'start') { begin('guest'); return; }
  if (d.type === 'pause') { setPaused(d.value); return; }
  if (d.type !== 'snap' || mode === 'menu') return;
  const first = !snap;
  snap = d.state; snapAt = performance.now();
  if (first) mine = { pos: [...snap.players[1].pos], rot: [0, 0, 0] };
  d.events.forEach(([name, data]) => react(name, data));
  if (snap.over && mode === 'playing') finish(snap);
}

// ---------- phone remote ----------
const clean = (d) => {
  const axis = (v) => Math.max(-1, Math.min(1, Number(v) || 0));
  return {
    x: axis(d.x), y: axis(d.y), fire: !!d.fire, missile: !!d.missile, flare: !!d.flare,
    boost: !!d.boost, gear: !!d.gear, roll: axis(d.roll), throttle: Math.max(0, Math.min(1, Number(d.throttle ?? .5) || 0)),
  };
};
const remoteStatus = (t) => { $('#remote-status').textContent = t; $('#remote-mini').textContent = t; };
function drawQR(text, canvasId = 'remote-qr') {
  const qr = new QRCode(-1, Level.M); qr.addData(text); qr.make();
  const n = qr.getModuleCount(), k = 8, c = $('#' + canvasId), g = c.getContext('2d');
  c.width = c.height = (n + 8) * k;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + 4) * k, (y + 4) * k, k, k);
}
const pairing = () => !$('#pair-panel').hidden;
const closePair = () => { $('#pair-panel').hidden = true; };
function openPair() {
  if (location.protocol === 'file:') { $('#notice').textContent = 'Phone remote ke liye game ko online (GitHub Pages) se kholo.'; return; }
  $('#pair-panel').hidden = false;
  startRemote(0);
}
let baseCode;
function pairCode() {
  if (baseCode) return baseCode;
  // same code after a page refresh, so a paired phone reconnects by itself
  try { baseCode = sessionStorage.getItem('jetstrike-rc'); } catch { /* storage blocked */ }
  baseCode ||= makeCode();
  try { sessionStorage.setItem('jetstrike-rc', baseCode); } catch { /* storage blocked */ }
  return baseCode;
}
function startRemote(i) {
  const seat = seats[i];
  if (location.protocol === 'file:' || (seat.peer && !seat.peer.destroyed)) return;
  const code = pairCode() + (i ? '2' : '');
  const url = new URL('remote.html#' + code, location.href).href;
  if (!i) remoteStatus('REMOTE: CREATING…');
  const p = seat.peer = new Peer('jetstrike-rc-' + code);
  p.on('open', () => {
    drawQR(url, `qr-${i}`);
    $(`#code-${i}`).textContent = code;
    if (i) return;
    $('#remote-code').textContent = code;
    $('#remote-link').textContent = $('#remote-link').href = url;
    drawQR(url);
    remoteStatus('REMOTE: WAITING FOR PHONE');
    $('#pair-message').textContent = 'Phone ke camera se QR scan karo';
  });
  p.on('connection', (c) => {
    seat.conn?.close(); seat.conn = c;
    c.on('open', () => { if (!i) { remoteStatus('PHONE REMOTE ✓'); closePair(); } splitStatus(); });
    c.on('data', (d) => { if (seat.conn === c) onPhone(i, d); });
    c.on('close', () => { if (seat.conn !== c) return; seat.ready = false; if (!i) remoteStatus('REMOTE: PHONE DISCONNECTED'); splitStatus(); });
  });
  p.on('error', (e) => {
    if (!i) { remoteStatus('REMOTE ERROR: ' + e.type); $('#pair-message').textContent = 'QR nahi bana (' + e.type + '). × dabakar Connect phone phir dabao.'; }
    $(`#status-${i}`).textContent = 'QR error: ' + e.type + '. Back dabakar dobara kholo.';
    p.destroy();
    if (e.type === 'unavailable-id') { baseCode = null; try { sessionStorage.removeItem('jetstrike-rc'); } catch { /* storage blocked */ } }
  });
}
// a message from the phone in seat i
function onPhone(i, d) {
  const seat = seats[i];
  if (d.type === 'ctl') Object.assign(seat.input, clean(d), { at: performance.now() });
  else if (d.type === 'pause') togglePause();
  else if (d.type === 'camera') seat.camera = (seat.camera + 1) % 3;
  else if (d.type === 'pick') { if (mode === 'menu') { setLoadout(i, d.plane, d.color); seat.ready = false; splitStatus(); } }
  else if (d.type === 'ready') { if (inSplit()) { seat.ready = !seat.ready; checkReady(); } }
  else if (d.type === 'start') {
    if (role === 'guest' || (i && role !== 'split' && !inSplit())) return;
    closePair();
    if (mode === 'over') begin(role);
    else if (mode === 'menu') { if (inSplit()) begin('split'); else if (role === 'host' && friend) begin('host'); else if (role === 'solo') begin('solo'); }
  }
}
$('#remote-btn').onclick = () => { unlockAudio(); openPair(); };
$('#close-pair').onclick = closePair;
$('#copy-remote').onclick = () => navigator.clipboard?.writeText($('#remote-link').href);
const buzz = (ms, i = 0) => { send(seats[i]?.conn, { type: 'buzz', ms }); navigator.vibrate?.(ms); };

// ---------- game flow ----------
function begin(as) {
  unlockAudio();
  if (!renderer) return;
  role = as; me = as === 'guest' ? 1 : 0; mode = 'playing';
  fx = createFx(); events = []; snap = null; friendInput = { ...NONE, at: 0 };
  // a FIRE press that started the game must not also shoot
  seats.forEach((s) => { s.gear = false; s.shake = 0; s.ready = false; s.holdFire = s.input.fire; });
  Object.keys(keys).forEach((k) => { keys[k] = false; });
  renderer.resetTerrain(0);
  if (as !== 'guest') {
    game = createGame(as === 'solo' ? [plane] : [plane, friendPlane], (name, data) => {
      react(name, data);
      if (role === 'host') events.push([name, data]);
    });
    if (as === 'host') send(conn, { type: 'start', plane, color: planeColor });
  }
  $('#net-status').textContent = as === 'solo' ? 'SINGLE PLAYER' : as === 'host' ? '2 PLAYER · HOST' : '2 PLAYER · WINGMAN';
  $('#friend-card').hidden = as === 'solo';
  $('#game').classList.toggle('split', as === 'split');
  $('#split-hud').hidden = as !== 'split';
  if (as === 'split') { $('#tag').hidden = $('#lock').hidden = $('#down').hidden = $('#warning').hidden = $('#objective').hidden = true; $('#flash').style.opacity = 0; }
  $('#result-retry').hidden = as === 'guest';
  overlay(); showPage('game'); startEngine();
}
// sound, shake and vibration for one game event
function react(name, data) {
  const split = role === 'split';
  const own = split ? data.p !== undefined : data.p === me;
  const seat = split ? data.p : 0;
  const jolt = (amount) => { if (seats[seat]) seats[seat].shake = amount; };
  if (name === 'splash') {
    fx.splash(data.pos);
    if (own) { play('splash'); jolt(.8); buzz(200, seat); }
  } else if (name === 'explode') {
    fx.explode(data.pos, data.big);
    if (!data.quiet) play('explode', split ? 25 : distanceTo(data.pos));
    if (data.kill) { fx.shake = Math.max(fx.shake, .45); buzz(90, 0); if (split) buzz(90, 1); }
  } else if (name === 'playerHit') {
    fx.explode([data.pos[0], data.pos[1], -1], .28);
    if (own) { play('hit'); play('explode', 30); jolt(1); buzz(250, seat); }
  } else if (name === 'warn' || name === 'lock') { if (own) { play(name); if (name === 'warn') buzz(60, seat); } }
  else {
    if (name === 'missile') play(name, data.p === undefined ? 90 : own ? 0 : 25); // enemy launches sound far away
    else play(name, own || data.p === undefined ? 0 : 25);
    if (own && (name === 'missile' || name === 'flare')) buzz(45, seat);
  }
}
function distanceTo(pos) {
  const p = (role === 'guest' ? snap : game)?.players[me];
  return p && pos ? Math.hypot(pos[0] - p.pos[0], pos[1] - p.pos[1], pos[2] - p.pos[2]) : 0;
}
function finish(state) {
  mode = 'over'; stopEngine();
  $('#result-title').textContent = state.over[0];
  $('#result-copy').textContent = `${state.over[1]} Kills: ${state.kills}  Score: ${state.score}` + (role === 'guest' ? ' — host RETRY dabaye.' : '');
  if (role === 'split') {
    const [a, b] = game.players;
    const winner = a.score === b.score ? 'DRAW!' : `PLAYER ${a.score > b.score ? 1 : 2} WINS!`;
    $('#result-copy').textContent = `${winner}  P1: ${a.score} (${a.kills} kills)  ·  P2: ${b.score} (${b.kills} kills)`;
  }
  overlay('result');
}
function setPaused(value) {
  if (value && mode === 'playing') { mode = 'paused'; stopEngine(); overlay('pause-overlay'); }
  else if (!value && mode === 'paused') { mode = 'playing'; overlay(); startEngine(); }
}
function togglePause() {
  if (role === 'guest') { send(conn, { type: 'pause' }); return; } // the host decides
  setPaused(mode === 'playing');
  if (role === 'host') send(conn, { type: 'pause', value: mode === 'paused' });
}
function quit() { leaveRoom(); toMenu(); }
$('#pause-btn').onclick = togglePause;
$('#resume-btn').onclick = togglePause;
$('#menu-btn').onclick = quit;
$('#result-menu').onclick = quit;
$('#result-retry').onclick = () => begin(role === 'host' && !friend ? 'solo' : role);

// keyboard + the phone of one seat
const KEYMAPS = {
  solo: { left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'], up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'], fire: ['Space'], missile: ['KeyM'], flare: ['KeyF'], boost: ['ShiftLeft', 'ShiftRight'], rollL: ['KeyQ'], rollR: ['KeyE'], gear: ['KeyG'] },
  split: [
    { left: ['KeyA'], right: ['KeyD'], up: ['KeyW'], down: ['KeyS'], fire: ['Space'], missile: ['KeyE'], flare: ['KeyF'], boost: ['ShiftLeft'], rollL: ['KeyQ'], rollR: ['KeyR'], gear: ['KeyG'] },
    { left: ['ArrowLeft'], right: ['ArrowRight'], up: ['ArrowUp'], down: ['ArrowDown'], fire: ['Enter'], missile: ['Slash'], flare: ['Period'], boost: ['ShiftRight'], rollL: ['Comma'], rollR: ['Quote'], gear: ['KeyL'] },
  ],
};
const keymap = (i) => (role === 'split' ? KEYMAPS.split[i] : KEYMAPS.solo);
function controls(i = 0) {
  const seat = seats[i], phone = seat.input, map = keymap(i);
  const live = performance.now() - phone.at < 500; // ignore stale phone input
  const key = (name) => map[name].some((k) => keys[k]);
  const axis = (pos, neg, analog) => Math.max(-1, Math.min(1, (pos ? 1 : 0) - (neg ? 1 : 0) + (live ? analog : 0)));
  if (!phone.fire) seat.holdFire = false;
  return {
    x: axis(key('right'), key('left'), phone.x),
    y: axis(key('up'), key('down'), phone.y),
    fire: !!(key('fire') || (live && phone.fire && !seat.holdFire)),
    missile: !!(key('missile') || (live && phone.missile)),
    flare: !!(key('flare') || (live && phone.flare)),
    boost: !!(key('boost') || (live && phone.boost)),
    gear: seat.gear || (live && phone.gear),
    roll: key('rollL') ? -1 : key('rollR') ? 1 : live ? phone.roll : 0,
    throttle: live ? phone.throttle : .5,
  };
}

// phone joystick moves the highlight in any menu, FIRE = OK, MISSILE = back
let focus = 0, menuBox = null, navAt = 0, fireWas = true, backWas = true;
function remoteMenu(now) {
  const phone = seats[0].input;
  const live = now - phone.at < 500;
  const box = mode === 'playing' || inSplit() || !live ? null : pairing() ? $('#pair-panel') : document.querySelector('.overlay.show') || document.querySelector('.page.active');
  const list = box ? [...box.querySelectorAll('button')].filter((b) => b.getClientRects().length) : [];
  if (box !== menuBox) { menuBox = box; focus = 0; fireWas = backWas = true; }
  const step = phone.x > .5 || phone.y < -.5 ? 1 : phone.x < -.5 || phone.y > .5 ? -1 : 0;
  if (!step) navAt = 0;
  else if (list.length && now - navAt > 320) { navAt = now; focus = (focus + step + list.length) % list.length; }
  focus = Math.min(focus, Math.max(0, list.length - 1));
  document.querySelectorAll('.remote-focus').forEach((b) => { if (b !== list[focus]) b.classList.remove('remote-focus'); });
  list[focus]?.classList.add('remote-focus');
  const fire = phone.fire, back = phone.missile;
  if (list.length && fire && !fireWas) list[focus].click();
  else if (list.length && back && !backWas) {
    if (pairing()) closePair();
    else if (mode === 'paused') togglePause();
    else if (mode === 'over') quit();
    else if ($('#lobby').classList.contains('active')) $('#back-home').click();
  }
  fireWas = fire; backWas = back;
}

// state to draw: the live game, or on the guest the latest host snapshot moved forward
function view(input, dt) {
  if (role !== 'guest') return { ...game.snapshot() };
  if (!snap) return null;
  const age = mode === 'playing' ? Math.min(.25, (performance.now() - snapAt) / 1000) : 0;
  const ahead = (list) => list.map((o) => ({ ...o, pos: o.pos.map((v, i) => v + o.vel[i] * age) }));
  const players = snap.players.map((p) => ({ ...p }));
  if (mode === 'playing' && !players[1].down && snap.phase === 'flight') {
    steer(mine, input, dt); // react instantly, then ease towards the host's position
    const k = Math.min(1, 3 * dt);
    mine.pos = mine.pos.map((v, i) => v + (players[1].pos[i] - v) * k);
    Object.assign(players[1], { pos: mine.pos, rot: mine.rot });
  }
  else mine.pos = [...players[1].pos]; // takeoff and landing follow the host exactly
  return { ...snap, players, enemies: ahead(snap.enemies), missiles: ahead(snap.missiles), shots: ahead(snap.shots), decoys: ahead(snap.decoys), travelled: snap.travelled + (snap.speed || SPEED) * age };
}

const narrow = () => innerWidth < innerHeight;
addEventListener('pointerdown', unlockAudio);
addEventListener('keydown', unlockAudio);
function drawMenu(now) {
  const t = now / 1000, both = $('#lobby').classList.contains('active');
  const jets = both || $('#split').classList.contains('active') ? [[plane, -5, planeColor], [friendPlane, 5, friendColor]] : [[plane, narrow() ? 0 : -4.6, planeColor]];
  renderer.render({
    objects: jets.map(([mesh, x, color]) => ({ mesh, tint: rgb(color), pos: [x, Math.sin(t + x) * .3, 0], rot: [0, .6, Math.sin(t * .7 + x) * .18], scale: 1, vapor: { load: .5, boost: 0 } })),
    particles: [], travelled: 400 + t * 25, time: t,
    eye: [Math.sin(t * .25) * 3, 3.5, both || $('#split').classList.contains('active') ? 20 : 13], target: [0, narrow() ? -3 : 0, 0],
  });
}

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.max(0, Math.min((now - last) / 1000, .05)); last = now;
  phoneHud(now);
  remoteMenu(now);
  if (mode === 'menu') { drawMenu(now); return; }
  frames++; spent += dt;
  if (frames === 90) { if (spent / frames > 1 / 34) renderer.slowDown(); frames = spent = 0; }

  const input = controls(0);
  if (role !== 'guest' && mode === 'playing') {
    const other = role === 'split' ? controls(1) : friend && performance.now() - friendInput.at < 1000 ? friendInput : NONE;
    game.step(dt, [input, other]);
    if (role === 'host' && !friend && game.players[1]) game.players.length = 1; // wingman left
    if (game.over) finish(game);
  }
  if (role === 'guest' && now - lastNet > 33) { lastNet = now; send(conn, { type: 'input', ...input }); }
  const state = view(input, dt);
  if (role === 'host' && friend && now - lastNet > 50) { lastNet = now; send(conn, { type: 'snap', state, events }); events = []; }
  if (!state) return;
  frameDt = mode === 'paused' ? 0 : dt;
  seats.forEach((s) => { s.shake = Math.max(0, s.shake - dt * 2.2); });
  if (mode === 'playing') {
    fx.trails(state); fx.update(dt);
    const own = state.players[me] || state.players[0];
    engineLoad(Math.min(1, Math.abs(input.x) * .5 + Math.max(0, input.y)), own.boosting, state.speed);
  }
  paint(state, now);
}

function sceneObjects(state) {
  const objects = [];
  for (const q of state.players) {
    if (q.down) continue;
    const load = Math.min(1, Math.abs(q.rot[2]) / .85 * .7 + Math.abs(q.rot[0]) / .28 * .6); // how hard it is turning
    const rot = q.roll ? [q.rot[0], q.rot[1], q.rot[2] - q.rollDir * (1 - q.roll) * Math.PI * 2] : q.rot;
    const color = (role === 'guest' ? q.index === 0 : q.index === 1) ? friendColor : planeColor;
    objects.push({ mesh: q.plane, tint: rgb(color), pos: q.pos, rot, scale: 1, vapor: { load, boost: q.boosting ? 1.3 : Math.max(0, q.rot[0] / .28 - .25) * 1.3 } });
    if (q.gear) objects.push({ mesh: 'gear', pos: q.pos, rot, scale: 1 });
  }
  for (const e of state.enemies) objects.push({ mesh: 'enemy', pos: e.pos, rot: e.rot, scale: 1.15 });
  for (const m of state.missiles) objects.push({ mesh: 'missile', pos: m.pos, rot: m.rot, scale: 1.5 });
  return objects;
}
// chase camera of one jet. camera button: 0 chase, 1 far, 2 close
function chase(p, i, extra) {
  const c = seats[i].camera, shake = mode === 'playing' ? (seats[i].shake + fx.shake) * .9 : 0, jitter = () => (Math.random() - .5) * shake;
  return {
    damage: shake,
    eye: [p.pos[0] * [.82, .7, .97][c] + jitter(), p.pos[1] * [.9, .8, .98][c] + [3.8, 8, 2.1][c] + jitter(), [13, 23, 8.5][c] + extra],
    target: [p.pos[0] * .86, p.pos[1] * .92 + 1, -16],
  };
}
const place = (cam, el, pos) => { const at = pos && renderer.project(cam, pos); el.hidden = !at; if (at) el.style.transform = `translate(${at[0]}px,${at[1]}px)`; };

function paint(state, now) {
  const split = role === 'split';
  const p = state.players[me] || state.players[0], friendP = split ? null : state.players[1 - me];
  const scene = { objects: sceneObjects(state), particles: fx.drain(), travelled: state.travelled, time: state.time, dt: frameDt, wind: mode === 'over' ? 0 : 1 };
  if (split) scene.views = state.players.map((q, i) => chase(q, i, 2));
  else Object.assign(scene, chase(p, 0, (narrow() ? 5 : 0) + (friendP ? 3 : 0)));
  const cam = renderer.render(scene);

  $('#sound-hint').hidden = !audioBlocked();
  $('#score').textContent = state.score;
  $('#distance').textContent = Math.max(0, Math.round(GOAL - state.travelled)) + ' M';
  $('#progress').style.width = Math.min(100, state.travelled / GOAL * 100) + '%';
  if (split) { state.players.forEach((q, i) => paintHalf(state, q, i, cam[i])); return; }

  place(cam, $('#lock'), !p.down && state.enemies.find((e) => e.id === p.target)?.pos);
  place(cam, $('#aim'), !p.down && [p.pos[0], p.pos[1], -45]);
  place(cam, $('#tag'), friendP && !friendP.down && [friendP.pos[0], friendP.pos[1] + 2.4, friendP.pos[2]]);
  $('#warning').hidden = !(p.warn && !p.down);
  $('#down').hidden = !p.down;
  if (p.down) $('#down').textContent = `JET DOWN — respawn in ${Math.ceil(p.down)}s`;
  const tip = hint(state, p);
  $('#objective').hidden = !tip;
  $('#objective').textContent = tip;
  $('#flash').style.opacity = scene.damage * .3;
  $('#health-fill').style.width = p.health + '%';
  $('#health-fill').style.background = p.health > 35 ? '' : '#ff4b3a';
  if (friendP) $('#friend-fill').style.width = friendP.health + '%';
  $('#ammo').textContent = p.ammo;
  $('#missiles').textContent = p.rockets;
  $('#flares').textContent = p.flares;
  $('#altitude').textContent = Math.max(0, Math.round((p.pos[1] - REST) * 146)) + ' FT';
}
function paintHalf(state, p, i, cam) {
  const half = $('#split-hud').children[i], el = (name) => half.querySelector('.' + name);
  half.style.setProperty('--paint', loadout(i).color);
  el('h-score').textContent = p.score;
  el('h-ammo').textContent = `${p.ammo} · ${p.rockets} · ${p.flares}`;
  el('h-health').style.width = p.health + '%';
  const tip = p.down ? `JET DOWN — ${p.down > 20 ? 'crash' : 'respawn ' + Math.ceil(p.down) + 's'}` : p.warn ? '⚠ MISSILE! FLARE' : hint(state, p);
  el('h-tip').textContent = tip; el('h-tip').hidden = !tip;
  place(cam, el('h-aim'), !p.down && [p.pos[0], p.pos[1], -45]);
  place(cam, el('h-lock'), !p.down && state.enemies.find((e) => e.id === p.target)?.pos);
}

// what to do during takeoff and landing
function hint(state, p) {
  if (state.over || p.down) return '';
  if (state.phase === 'takeoff' && state.time < COUNTDOWN) return 'RUNWAY — ready… ' + Math.ceil(COUNTDOWN - state.time);
  if (p.low) return '⚠ PULL UP!';
  if (state.phase === 'takeoff') return p.pos[1] > REST + .05 ? 'TAKEOFF ✓' : state.speed < 40 ? 'TAKEOFF — speed ban rahi hai…' : 'UP dabao — udo!';
  if (state.phase === 'approach') return p.gear ? 'GEAR DOWN ✓ — runway par utro' : '⚠ LANDING: GEAR DOWN karo!';
  return state.phase === 'rollout' ? 'BRAKING…' : '';
}

// what each phone shows: works in the menu too, so its START button knows what to do
function phoneHud(now) {
  if (now - lastHud < 150) return;
  lastHud = now;
  seats.forEach((seat, i) => {
    if (!seat.conn?.open) return;
    const m = { type: 'hud', mode, seat: i + 1, lobby: inSplit(), ready: seat.ready, ...loadout(i) };
    const state = mode !== 'menu' && (role === 'guest' ? snap : game);
    const p = state && state.players[role === 'split' ? i : me];
    if (p && (role === 'split' || !i)) {
      const warn = !p.down && state.missiles.some((x) => x.hostile && (role === 'guest' ? p.warn : x.target === p));
      const blip = (o, missile) => [Math.round(o.pos[0] - p.pos[0]), Math.round(p.pos[2] - o.pos[2]), missile];
      Object.assign(m, { tip: hint(state, p), health: p.health, ammo: p.ammo, rockets: p.rockets, flares: p.flares, energy: p.energy, score: role === 'split' ? p.score : state.score, warn,
        blips: [...state.enemies.map((e) => blip(e, 0)), ...state.missiles.filter((x) => x.hostile).map((x) => blip(x, 1))] });
    }
    send(seat.conn, m);
  });
}

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  keys[e.code] = true;
  if (!e.repeat && mode === 'playing') {
    seats.forEach((s, i) => { if ((role === 'split' || !i) && keymap(i).gear.includes(e.code)) s.gear = !s.gear; });
    if (e.code === 'KeyC') seats.forEach((s) => { s.camera = (s.camera + 1) % 3; });
  }
  if (mode === 'playing' && (e.code === 'Space' || e.code === 'Enter' || e.code === 'Slash' || e.code === 'Quote' || e.code.startsWith('Arrow'))) e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => Object.keys(keys).forEach((k) => { keys[k] = false; }));
document.querySelectorAll('[data-key]').forEach((b) => {
  const set = (v) => (e) => { e.preventDefault(); keys[b.dataset.key] = v; };
  b.addEventListener('pointerdown', set(true));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, set(false)));
});

// graphics preset: remembered per device; phones start on the lighter one
let preset = matchMedia('(pointer:coarse)').matches ? 'low' : 'high';
try { preset = localStorage.getItem('jetstrike-gfx') === 'low' ? 'low' : localStorage.getItem('jetstrike-gfx') === 'high' ? 'high' : preset; } catch { /* storage blocked */ }
const gfxLabel = () => { $('#gfx-btn').textContent = 'GRAPHICS: ' + preset.toUpperCase(); };
$('#gfx-btn').onclick = () => {
  preset = preset === 'high' ? 'low' : 'high'; gfxLabel(); renderer?.setQuality(preset);
  try { localStorage.setItem('jetstrike-gfx', preset); } catch { /* storage blocked */ }
};
gfxLabel();
// ---------- loading: the menu opens only when everything is ready ----------
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let shown = 1;
async function progress(target, label) {
  $('#loading-status').textContent = label;
  while (shown < target) {
    shown++;
    $('#loading-percent').textContent = shown + '%';
    $('#loading-bar').style.width = shown + '%';
    await wait(14);
  }
  await wait(30); // let the screen paint before the next heavy step
}
async function boot() {
  try {
    await progress(20, 'Engine start');
    renderer = createRenderer($('#game-canvas'), preset);
    prepareAudio();
    await progress(40, 'Sound tayyar');
    await progress(55, 'Duniya ban rahi hai');
    renderer.resetTerrain(0);
    await progress(75, 'Jets tayyar');
    drawMenu(performance.now()); // first frame: uploads everything to the GPU
    await progress(90, 'Phone remote');
    startRemote(0);
    for (let i = 0; i < 40 && seats[0].peer && !seats[0].peer.open && !seats[0].peer.destroyed; i++) await wait(100);
    await progress(100, 'Ready');
    await wait(250);
    last = performance.now();
    requestAnimationFrame(loop);
    $('#loading').hidden = true;
    if (!matchMedia('(pointer:coarse)').matches && !seats[0].conn && !new URLSearchParams(location.search).has('room')) openPair();
    const room = new URLSearchParams(location.search).get('room');
    if (room) { $('#join-code').value = room.toUpperCase(); showPage('lobby'); $('#join-room').click(); history.replaceState({}, '', location.pathname); }
  } catch (e) { $('#loading-status').textContent = 'GRAPHICS ERROR: ' + e.message; }
}
boot();

// no key or button keeps focus, so SPACE / ENTER in a game never clicks the pause button
document.addEventListener('click', (e) => e.target.closest('button')?.blur());
