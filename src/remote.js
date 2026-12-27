import Peer from './peer.js';

const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const $ = (s) => document.querySelector(s);
const PLANES = [['vajra', 'VAJRA · STEALTH'], ['player', 'FALCON · TWIN TAIL'], ['delta', 'RAPTOR · DELTA']];
const COLORS = ['#16bce8', '#e85d37', '#41d16a', '#f4c430', '#b05cff', '#ff5fa2', '#f2f5f8', '#3b4654'];
const load = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } };

const input = { x: 0, y: 0, fire: false, missile: false, flare: false, boost: false, gear: false, roll: 0, throttle: .5 };
let peer, conn, retry, auto = false, tilt = false, zero = null, sense = 1, hud = null, blips = [];
let locked = load('jetstrike-lock') === '1', sound = load('bjet-sound') !== 'off';
let code = location.hash.slice(1).toUpperCase();

document.body.innerHTML = `
<main id="pad">
  <header>
    <div class="who"><span id="dot"></span><b id="seat">BJET</b><div class="armor"><i id="armor"></i></div></div>
    <button id="hangar">✈ JET</button>
    <button id="camera">📷</button>
    <button id="lock">🔓</button>
    <button id="setup">⚙</button>
    <button id="start" class="go">▶</button>
  </header>
  <p id="state">CONNECTING…</p>
  <section class="controls">
    <div class="left">
      <div id="stick" aria-label="Joystick"><span>▲</span><span>▼</span><span>◀</span><span>▶</span><i id="knob"></i></div>
      <div class="rolls"><button id="rollL">⟲ ROLL</button><button id="rollR">ROLL ⟳</button></div>
    </div>
    <div class="middle">
      <div id="throttle" aria-label="Speed"><i id="level"></i><b id="handle"></b></div>
      <small>SPEED</small>
      <svg id="radar" viewBox="-50 -50 100 100"><circle r="48"/><circle r="25"/><g id="blips"></g><path d="M0-6 5 5h-10z"/></svg>
    </div>
    <div class="buttons">
      <button id="missile">🚀<b>MISSILE</b><em id="rockets"></em></button>
      <button id="flare">🛡<b>FLARE</b><em id="flares"></em></button>
      <button id="boost">⏫<b>BOOST</b><em id="energy"></em></button>
      <button id="gear">🛬<b>GEAR</b><em id="gearText"></em></button>
      <button id="auto">🎯<b>AUTO</b><em id="autoText"></em></button>
      <button id="fire">🔥<b>FIRE</b><em id="ammo"></em></button>
    </div>
  </section>
</main>
<div id="hangarBox" class="sheet" hidden>
  <div class="box">
    <h2 id="hangarTitle">APNA JET CHUNO</h2>
    <div class="pick"><button id="prev">‹</button><strong id="jetName"></strong><button id="next">›</button></div>
    <div id="swatches"></div>
    <button id="ready" class="go">READY</button>
    <button id="hangarClose">CLOSE</button>
  </div>
</div>
<div id="panel" class="sheet" hidden>
  <div class="box">
    <h2>SETTINGS</h2>
    <div class="row"><input id="code" maxlength="6" placeholder="CODE"><button id="connect">CONNECT</button></div>
    <div class="row"><button id="tilt">TILT: OFF</button><button id="centre">RE-CENTRE</button></div>
    <div class="row"><button id="sound">SOUND: ON</button><button id="full">FULL SCREEN</button></div>
    <label>JOYSTICK SPEED <input id="sense" type="range" min="0.5" max="1.8" step="0.1" value="1"></label>
    <button id="close">CLOSE</button>
  </div>
</div>`;

// ---------- feel: vibration (Android) and click sound (all phones) ----------
let ac;
function audio() {
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return null;
  ac ||= new C();
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
function blip(freq, length = .05, volume = .25, type = 'square') {
  const a = sound && audio();
  if (!a) return;
  const o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
  o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * .5, t + length);
  g.gain.setValueAtTime(volume, t); g.gain.exponentialRampToValueAtTime(.001, t + length);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + length + .02);
}
const vibrate = (pattern) => { try { navigator.vibrate?.(pattern); } catch { /* blocked until first touch */ } };
const FEEL = {
  fire: [[30], 220, .06, 'sawtooth'], missile: [[60, 30, 60], 140, .25, 'sawtooth'], flare: [[25, 25, 25, 25, 25], 900, .15],
  boost: [[90], 90, .3, 'sawtooth'], gear: [[50, 40, 50], 330, .12], start: [[70], 660, .15, 'sine'],
  ready: [[40, 40, 80], 880, .2, 'sine'],
};
function feel(id) {
  const [pattern, freq, length, type] = FEEL[id] || [[25], 520, .04];
  vibrate(pattern); blip(freq, length, .25, type);
}

const send = (m) => { if (conn?.open) conn.send(m); };
const stayAwake = () => navigator.wakeLock?.request('screen').catch(() => {});
const state = (text) => { $('#state').textContent = text; };
const linked = (ok) => $('#dot').classList.toggle('on', ok);

function connect() {
  if (!code) return state('⚙ dabakar CODE likho ya QR scan karo');
  clearTimeout(retry);
  const old = peer; peer = null; old?.destroy();
  linked(false); state('CONNECTING…');
  const p = peer = new Peer();
  const again = (why) => { if (peer !== p) return; linked(false); state(why + ' — RETRY…'); clearTimeout(retry); retry = setTimeout(connect, 3000); };
  p.on('open', () => {
    conn = p.connect('jetstrike-rc-' + code);
    conn.on('open', () => { linked(true); state('CONNECTED ✓'); vibrate([40, 40, 80]); blip(880, .15, .25, 'sine'); stayAwake(); });
    conn.on('data', onGame);
    conn.on('close', () => again('DISCONNECTED'));
  });
  p.on('error', (e) => again(e.type.toUpperCase()));
}

function onGame(d) {
  if (d.type === 'buzz') { const ms = Number(d.ms) || 50; vibrate(ms); if (ms >= 90) blip(80, ms / 500, .5, 'sawtooth'); return; }
  if (d.type !== 'hud') return;
  const wasLobby = hud?.lobby, wasWarn = hud?.warn;
  hud = d; blips = d.blips || [];
  const live = d.health !== undefined;
  $('#seat').textContent = 'PLAYER ' + d.seat;
  $('#pad').style.setProperty('--paint', d.color);
  for (const id of ['ammo', 'rockets', 'flares']) $('#' + id).textContent = live ? d[id] : '';
  $('#energy').textContent = live ? Math.round(d.energy * 100) + '%' : '';
  $('#armor').style.width = (live ? d.health : 100) + '%';
  $('#armor').classList.toggle('low', live && d.health <= 35);
  $('#start').textContent = d.mode === 'playing' ? '❚❚' : '▶';
  state(d.warn ? '⚠ MISSILE! FLARE DABAO' : d.mode === 'playing' ? d.tip || (live ? 'SCORE ' + d.score : '') : d.mode === 'paused' ? 'PAUSED — ▶ dabao' : d.mode === 'over' ? '▶ dabao — dobara khelo' : d.lobby ? 'Jet chuno aur READY dabao' : 'Joystick se chuno · FIRE = OK · MISSILE = BACK');
  document.body.classList.toggle('danger', !!d.warn);
  if (d.warn && !wasWarn) { vibrate([80, 60, 80, 60, 80]); blip(1400, .3, .3); }
  if (d.lobby && !wasLobby) openHangar();
  if (!d.lobby && wasLobby) $('#hangarBox').hidden = true;
  if (!$('#hangarBox').hidden) drawHangar();
}

// ---------- jet and colour ----------
function drawHangar() {
  const plane = hud?.plane || 'vajra', color = hud?.color || COLORS[0];
  $('#jetName').textContent = PLANES.find(([id]) => id === plane)?.[1] || plane;
  $('#hangarBox .box').style.setProperty('--paint', color);
  document.querySelectorAll('#swatches button').forEach((b) => b.classList.toggle('on', b.dataset.color === color));
  $('#ready').hidden = !hud?.lobby;
  $('#ready').textContent = hud?.ready ? 'READY ✓ (dobara dabao to cancel)' : 'READY';
}
const openHangar = () => { $('#hangarBox').hidden = false; drawHangar(); };
function pick(plane, color) {
  if (!hud) return;
  hud.plane = plane; hud.color = color; hud.ready = false;
  send({ type: 'pick', plane, color }); drawHangar();
}
for (const color of COLORS) {
  const b = document.createElement('button');
  b.dataset.color = color; b.style.background = color; b.setAttribute('aria-label', 'Colour ' + color);
  b.onclick = () => pick(hud?.plane || 'vajra', color);
  $('#swatches').append(b);
}
const turnJet = (by) => {
  const at = PLANES.findIndex(([id]) => id === (hud?.plane || 'vajra'));
  pick(PLANES[(at + by + PLANES.length) % PLANES.length][0], hud?.color || COLORS[0]);
};
$('#prev').onclick = () => turnJet(-1);
$('#next').onclick = () => turnJet(1);
$('#ready').onclick = () => send({ type: 'ready' });
$('#hangarClose').onclick = () => { $('#hangarBox').hidden = true; };

// every button in every panel clicks and vibrates
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button');
  if (b) feel(b.id);
}, true);

// ---------- joystick and speed ----------
// an upright phone shows the pad turned 90°, so screen directions turn with it
const turned = () => innerHeight > innerWidth;
function offset(e, el) {
  const r = el.getBoundingClientRect();
  const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
  return turned() ? { x: dy, y: -dx, w: r.height, h: r.width } : { x: dx, y: dy, w: r.width, h: r.height };
}
const drawStick = () => { $('#knob').style.transform = `translate(${input.x * 75}%, ${-input.y * 75}%)`; };
let notch = '';
function moveStick(e) {
  const p = offset(e, $('#stick'));
  let x = p.x / (p.w * .36), y = p.y / (p.h * .36);
  const length = Math.hypot(x, y);
  if (length > 1) { x /= length; y /= length; }
  input.x = x; input.y = -y; drawStick();
  const now = Math.round(x * 2) + ',' + Math.round(y * 2);
  if (now !== notch) { notch = now; vibrate(12); blip(600, .02, .1, 'sine'); }
}
function drawThrottle() {
  $('#level').style.height = input.throttle * 100 + '%';
  $('#handle').style.bottom = input.throttle * 86 + '%';
}
let step = 5;
function moveThrottle(e) {
  const p = offset(e, $('#throttle'));
  input.throttle = clamp(.5 - p.y / (p.h * .86), 0, 1); drawThrottle();
  const now = Math.round(input.throttle * 10);
  if (now !== step) { step = now; vibrate(12); blip(300 + now * 60, .03, .15, 'sine'); }
}
function drag(el, move, end) {
  let id = null;
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); id = e.pointerId; try { el.setPointerCapture(id); } catch { /* gone */ } vibrate(20); blip(480, .03, .15, 'sine'); move(e); });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  const up = (e) => { if (e.pointerId !== id) return; id = null; end?.(); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}
let stickHeld = false;
drag($('#stick'), (e) => { stickHeld = true; moveStick(e); }, () => { stickHeld = false; input.x = input.y = 0; notch = ''; drawStick(); });
drag($('#throttle'), moveThrottle);

// ---------- action buttons ----------
const HOLD = { fire: ['fire', true], missile: ['missile', true], flare: ['flare', true], boost: ['boost', true], rollL: ['roll', -1], rollR: ['roll', 1] };
const released = [];
for (const [id, [key, value]] of Object.entries(HOLD)) {
  const el = $('#' + id);
  let pointer = null;
  const off = () => { pointer = null; input[key] = key === 'roll' ? 0 : false; el.classList.remove('press'); };
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); pointer = e.pointerId; try { el.setPointerCapture(pointer); } catch { /* gone */ } input[key] = value; el.classList.add('press'); });
  const up = (e) => { if (e.pointerId === pointer) off(); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
  released.push(off);
}
$('#gear').onclick = () => { input.gear = !input.gear; $('#gear').classList.toggle('on', input.gear); $('#gearText').textContent = input.gear ? 'DOWN' : ''; };
$('#auto').onclick = () => { auto = !auto; $('#auto').classList.toggle('on', auto); $('#autoText').textContent = auto ? 'ON' : ''; };
$('#camera').onclick = () => send({ type: 'camera' });
$('#hangar').onclick = openHangar;
$('#start').onclick = () => send({ type: !hud || hud.mode === 'menu' || hud.mode === 'over' ? 'start' : 'pause' });
$('#setup').onclick = () => { $('#panel').hidden = false; $('#code').value = code; };
// the guns keep rattling in your hand while firing
setInterval(() => {
  if (document.hidden) return;
  if (hud?.mode === 'playing' && (input.fire || auto) && hud.ammo > 0) { vibrate(18); blip(170, .05, .12, 'sawtooth'); } else if (input.boost && hud?.mode === 'playing') vibrate(35);
}, 130);

// ---------- settings ----------
$('#close').onclick = () => { $('#panel').hidden = true; };
$('#connect').onclick = () => { code = $('#code').value.trim().toUpperCase(); $('#panel').hidden = true; connect(); };
$('#sense').oninput = (e) => { sense = Number(e.target.value); };
const soundLabel = () => { $('#sound').textContent = 'SOUND: ' + (sound ? 'ON' : 'OFF'); };
$('#sound').onclick = () => { sound = !sound; save('bjet-sound', sound ? 'on' : 'off'); soundLabel(); blip(660); };
async function fullScreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await screen.orientation.lock('landscape');
  } catch { /* not supported on every phone (iPhone: use Add to Home Screen) */ }
  stayAwake();
}
$('#full').onclick = fullScreen;
addEventListener('pointerup', () => { if (!document.fullscreenElement) fullScreen(); });
// lock: the screen stays in landscape and moving the phone does nothing
function setLock(value) {
  locked = value;
  save('jetstrike-lock', locked ? '1' : '0');
  if (locked && tilt) { tilt = false; input.x = input.y = 0; drawStick(); $('#tilt').textContent = 'TILT: OFF'; }
  $('#lock').classList.toggle('on', locked);
  $('#lock').textContent = locked ? '🔒' : '🔓';
  $('#tilt').disabled = locked;
}
$('#lock').onclick = () => setLock(!locked);
$('#tilt').onclick = async () => {
  if (!tilt && typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function') {
    if (await DeviceOrientationEvent.requestPermission() !== 'granted') return state('TILT DENIED');
  }
  tilt = !tilt; zero = null; input.x = input.y = 0; drawStick();
  $('#tilt').textContent = 'TILT: ' + (tilt ? 'ON' : 'OFF');
};
$('#centre').onclick = () => { zero = null; };
addEventListener('deviceorientation', (e) => {
  if (locked || !tilt || e.beta === null || stickHeld) return;
  const angle = screen.orientation?.angle ?? window.orientation ?? 0;
  let roll = e.gamma, pitch = e.beta;
  if (angle === 90) { roll = e.beta; pitch = -e.gamma; }
  else if (angle === 270 || angle === -90) { roll = -e.beta; pitch = e.gamma; }
  zero ||= { roll, pitch };
  input.x = clamp((roll - zero.roll) / 25);
  input.y = clamp((pitch - zero.pitch) / 20);
  drawStick();
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('visibilitychange', () => {
  if (!document.hidden) return stayAwake();
  released.forEach((off) => off());
  input.x = input.y = 0; drawStick();
});
setInterval(() => send({ type: 'ctl', ...input, x: clamp(input.x * sense), y: clamp(input.y * sense), fire: input.fire || auto }), 33);
setInterval(() => {
  $('#blips').innerHTML = blips.map(([x, z, missile]) => {
    let dx = x, dy = -z * .2;
    const length = Math.hypot(dx, dy);
    if (length > 44) { dx *= 44 / length; dy *= 44 / length; }
    return `<circle cx="${dx}" cy="${dy}" r="${missile ? 3 : 5}" fill="${missile ? '#ffe13d' : '#ff5a4a'}"/>`;
  }).join('');
}, 100);

drawThrottle(); soundLabel(); setLock(locked);
if (code) connect(); else { state('CODE chahiye'); $('#panel').hidden = false; }
