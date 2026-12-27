// All sounds are made in code (no audio files): each effect is built sample by sample
// from layers like a real recording (crack, body, low thump, debris, echo tail).
const SR = 44100;
let ac, out, verb, data, buffers, engine;

// ---------- synthesis tools ----------
const rand = () => Math.random() * 2 - 1;
const make = (seconds, fn) => { const a = new Float32Array(Math.ceil(seconds * SR)); for (let i = 0; i < a.length; i++) a[i] = fn(i / SR, i); return a; };
const decay = (t, tau, attack = .002) => Math.min(1, t / attack) * Math.exp(-t / tau);
function lowpass(cutoff) { // one-pole; cutoff may change over time
  let y = 0;
  return (x, hz = cutoff) => (y += (1 - Math.exp(-2 * Math.PI * hz / SR)) * (x - y));
}
const highpass = (hz) => { const lp = lowpass(hz); return (x) => x - lp(x); };
function resonator(hz, q) { // band-pass
  const w = 2 * Math.PI * hz / SR, al = Math.sin(w) / (2 * q), c = Math.cos(w);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = (al * (x - x2) + 2 * c * y1 - (1 - al) * y2) / (1 + al); x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
const sweep = (from, to, tau) => { let phase = 0; return (t) => { phase += 2 * Math.PI * (to + (from - to) * Math.exp(-t / tau)) / SR; return Math.sin(phase); }; };
function level(a, peak = .95) {
  let max = 0;
  for (const v of a) max = Math.max(max, Math.abs(v));
  if (max) for (let i = 0; i < a.length; i++) a[i] *= peak / max;
  const fade = Math.min(a.length >> 1, SR * .02 | 0);
  for (let i = 0; i < fade; i++) a[a.length - 1 - i] *= i / fade;
  return a;
}
// make a buffer loop without a click: blend its tail into its head
function seamless(a, overlap = SR / 2 | 0) {
  const n = a.length - overlap, b = a.slice(0, n);
  for (let i = 0; i < overlap; i++) { const k = i / overlap; b[i] = a[i] * Math.sqrt(k) + a[n + i] * Math.sqrt(1 - k); }
  return b;
}

// ---------- the effects ----------
function cannon() {
  const hp = highpass(1800), body = lowpass(900), thump = sweep(170, 55, .02);
  return level(make(.32, (t) => Math.tanh(2.6 * (hp(rand()) * decay(t, .006, .0003) * 1.2 + body(rand()) * decay(t, .045) * 2.4 + thump(t) * decay(t, .05)
    + rand() * .12 * decay(Math.max(0, t - .03), .09)))));
}
function rocket() {
  const roar = lowpass(1800), hiss = resonator(3200, .8), crack = highpass(1200), thump = sweep(120, 40, .1);
  return level(make(2.4, (t) => {
    const burn = Math.min(1, t / .12) * Math.exp(-Math.max(0, t - .5) / .55), n = rand();
    return Math.tanh(1.8 * (roar(n, 2600 - 1900 * Math.min(1, t / 2)) * burn * 2.2 * (1 + .25 * rand()) + hiss(n) * burn * 1.1
      + crack(rand()) * decay(t, .02) + thump(t) * decay(t, .18)));
  }));
}
function explosion() {
  const body = lowpass(2000), rumble = lowpass(110), crack = highpass(900), debris = resonator(2400, 1.5), sub = sweep(90, 26, .35);
  let spark = 0;
  return level(make(3.6, (t) => {
    if (Math.random() < 38 / SR * Math.exp(-t / .9) && t > .08) spark = .5 + Math.random(); // falling debris
    spark *= .992;
    const roll = 1 + .5 * Math.sin(t * 23) * Math.sin(t * 7.3); // rolling thunder
    return Math.tanh(2.2 * (crack(rand()) * decay(t, .018, .0004) * 1.3 + body(rand(), 120 + 5000 * Math.exp(-t / .18)) * decay(t, .42) * 2
      + rumble(rand()) * decay(t, 1.1, .03) * 7 * roll + sub(t) * decay(t, .7, .006) * 1.1 + debris(rand()) * spark * .7));
  }));
}
function metal() { // bullet or shrapnel on an airframe
  const hp = highpass(2500), partials = [523, 1187, 1873, 2741, 4120].map((f) => ({ f: f * (.96 + Math.random() * .08), p: Math.random() * 6 }));
  return level(make(.5, (t) => hp(rand()) * decay(t, .008, .0003) * 1.4 + partials.reduce((s, m, i) => s + Math.sin(2 * Math.PI * m.f * t + m.p) * decay(t, .14 / (i + 1)) * .3, 0)), .8);
}
function flares() {
  const hiss = resonator(4200, .9), pop = lowpass(1400);
  return level(make(1.5, (t) => {
    let s = 0;
    for (let k = 0; k < 4; k++) { const d = t - k * .11; if (d > 0) s += pop(rand()) * decay(d, .025) * 2 + hiss(rand()) * decay(d, .3, .03) * .6 * (Math.random() < .5 ? 1.5 : .4); }
    return Math.tanh(s);
  }), .8);
}
function splash() {
  const low = lowpass(600), spray = highpass(1500), soft = lowpass(5000), thump = sweep(140, 45, .08);
  return level(make(2.2, (t) => Math.tanh(1.6 * (thump(t) * decay(t, .12) + low(rand()) * decay(t, .25) * 3
    + soft(spray(rand())) * (decay(t, .35, .06) + .35 * decay(Math.max(0, t - .35), .6, .2)) * (.7 + .6 * Math.random())))));
}
function tyres() { // touchdown: thud and rubber screech
  const thump = sweep(95, 38, .06), squeal = resonator(1350, 14), rough = lowpass(500);
  return level(make(1.3, (t) => Math.tanh(1.5 * (thump(t) * decay(t, .1) * 1.4 + squeal(rand()) * decay(t, .25, .02) * 5 + rough(rand()) * decay(t, .5, .05) * 2))));
}
function beeps(freq, count, gap, on) { // cockpit tones
  return make(count * gap, (t) => {
    const d = t % gap;
    return d < on ? Math.min(1, d / .004, (on - d) / .004) * (Math.sin(2 * Math.PI * freq * t) * .7 + Math.sin(4 * Math.PI * freq * t) * .2) : 0;
  });
}
function jetRoar() {
  const low = lowpass(260), mid = resonator(520, .7), crackle = highpass(2000);
  let brown = 0, pop = 0;
  return level(seamless(make(5, () => {
    brown = (brown + rand() * .06) * .995;
    if (Math.random() < 90 / SR) pop = Math.random();
    pop *= .985;
    return low(brown) * 2.2 + mid(rand()) * .55 + crackle(rand()) * pop * .12;
  })), .8);
}
function burner() {
  const low = lowpass(900), sub = lowpass(90);
  let gate = 1, want = 1;
  return level(seamless(make(4, (t, i) => {
    if (i % 700 === 0) want = .5 + Math.random();
    gate += (want - gate) * .01;
    return Math.tanh(3 * (low(rand()) * gate + sub(rand()) * 6));
  })), .8);
}
function wind() {
  const a = resonator(900, .5), b = lowpass(2200);
  return level(seamless(make(5, (t) => (a(rand()) + b(rand()) * .25) * (1 + .2 * Math.sin(t * 2 * Math.PI * .4)))), .6);
}

// build everything once; called while the loading screen is up
export function prepareAudio() {
  data ||= {
    gun: [cannon(), cannon(), cannon()], missile: [rocket(), rocket()], explode: [explosion(), explosion(), explosion()],
    hit: [metal(), metal()], flare: [flares()], splash: [splash(), splash()], land: [tyres()],
    warn: [level(beeps(1400, 4, .14, .08), .5)], lock: [level(beeps(2100, 3, .07, .045), .35)],
    roar: [jetRoar()], burner: [burner()], wind: [wind()],
  };
}
// volume, random pitch spread, echo amount
const MIX = {
  gun: [.5, .08, .1], missile: [.7, .06, .25], explode: [1, .15, .5], hit: [.45, .12, .1], flare: [.5, .05, .15],
  splash: [.8, .1, .25], land: [.8, .04, .15], warn: [.5, 0, 0], lock: [.4, 0, 0],
};

export function unlockAudio() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    prepareAudio();
    buffers = Object.fromEntries(Object.entries(data).map(([name, list]) => [name, list.map((a) => {
      const b = ac.createBuffer(1, a.length, SR); b.getChannelData(0).set(a); return b;
    })]));
    out = ac.createDynamicsCompressor(); out.threshold.value = -14; out.ratio.value = 6; out.connect(ac.destination);
    // open-air echo, as from mountains
    const n = ac.sampleRate * 2.2 | 0, ir = ac.createBuffer(2, n, ac.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c), lp = lowpass(1800); for (let i = 0; i < n; i++) d[i] = lp(rand()) * Math.exp(-i / ac.sampleRate / .55); }
    verb = ac.createConvolver(); verb.buffer = ir;
    const wet = ac.createGain(); wet.gain.value = .5; verb.connect(wet).connect(out);
  }
  ac.resume();
}

export const audioBlocked = () => !!ac && ac.state !== 'running';

// distance 0 = own jet; further away is quieter and duller
export function play(name, distance = 0) {
  if (ac?.state !== 'running') return;
  const [volume, spread, echo] = MIX[name], list = buffers[name];
  const src = ac.createBufferSource(), gain = ac.createGain(), air = ac.createBiquadFilter();
  src.buffer = list[Math.random() * list.length | 0];
  src.playbackRate.value = 1 + rand() * spread;
  air.type = 'lowpass'; air.frequency.value = Math.max(700, 18000 / (1 + distance / 25));
  gain.gain.value = volume / (1 + distance / 70);
  src.connect(air).connect(gain).connect(out);
  if (echo) { const send = ac.createGain(); send.gain.value = echo; gain.connect(send).connect(verb); }
  src.start();
}

export function startEngine() {
  if (!ac || engine) return;
  const master = ac.createGain();
  master.gain.setValueAtTime(.0001, ac.currentTime); master.gain.exponentialRampToValueAtTime(1, ac.currentTime + .8);
  master.connect(out);
  const nodes = [];
  const channel = (source, volume) => {
    const gain = ac.createGain(); gain.gain.value = volume;
    source.connect(gain).connect(master); source.start(); nodes.push(source);
    return gain;
  };
  const loop = (name) => { const s = ac.createBufferSource(); s.buffer = buffers[name][0]; s.loop = true; return s; };
  const turbine = (hz) => { const o = ac.createOscillator(); o.frequency.value = hz; return o; };
  const roar = loop('roar'), fire = loop('burner'), air = loop('wind'), whine = turbine(1180), whine2 = turbine(1780);
  engine = { master, nodes, roar, whine, whine2, roarGain: channel(roar, .35), fireGain: channel(fire, 0), windGain: channel(air, 0), whineGain: channel(whine, .012), whine2Gain: channel(whine2, .006) };
}
// load 0..1 = how hard the jet is working, speed in m/s
export function engineLoad(load, boost = false, speed = 55) {
  if (!engine) return;
  const t = ac.currentTime, to = (param, v) => param.setTargetAtTime(v, t, .25), spool = Math.min(1.4, speed / 70);
  to(engine.roar.playbackRate, .75 + spool * .3 + load * .15 + (boost ? .15 : 0));
  to(engine.roarGain.gain, .2 + spool * .2 + load * .12);
  to(engine.fireGain.gain, boost ? .5 : 0);
  to(engine.windGain.gain, Math.min(.3, (speed / 100) ** 2 * .25 + load * .08));
  to(engine.whine.frequency, 700 + spool * 600 + load * 150); to(engine.whine2.frequency, 1060 + spool * 900 + load * 230);
}
export function stopEngine() {
  if (!engine) return;
  const { master, nodes } = engine;
  engine = null;
  master.gain.setTargetAtTime(.0001, ac.currentTime, .12);
  nodes.forEach((n) => n.stop(ac.currentTime + .6));
}
