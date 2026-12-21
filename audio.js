// Tough Blokes — procedural audio. Web Audio only: every sound is synthesised at runtime, no files.
// API (CONTRACT.md): unlock(), play(events), ui(kind), music(state), setVolume(kind, v), getVolume(kind).
// Nothing is created until unlock() runs from a user gesture; every call is a safe no-op before that
// or when Web Audio / localStorage are unavailable (sandboxed frames).
//
// Graph:  voices → sfx ─┐
//         ambience ─────┤→ mix → compressor → soft clip (0.97·tanh) → master volume → speakers
//         music layers → duck ─┘
// The tanh shaper after the compressor guarantees the output never exceeds ±0.97.

const STORE = 'tb-audio'
const DEFAULT_VOL = { master: 0.8, music: 0.6, sfx: 0.9 }
const vol = { ...DEFAULT_VOL }
try { Object.assign(vol, JSON.parse(globalThis.localStorage?.getItem(STORE))) } catch {}
for (const k in DEFAULT_VOL) if (!(vol[k] >= 0 && vol[k] <= 1)) vol[k] = DEFAULT_VOL[k]

const MAX_VOICES = 24
const W = 1280

let A = null // live audio state (graph, voices, music sequencer); swapped out during offline renders
let want = { scene: 'menu', intensity: 0, boss: false } // last music() request, kept even before unlock

// ---------- small helpers ----------
const R = (a, b) => a + Math.random() * (b - a)
const pick = a => a[(Math.random() * a.length) | 0]
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const semi = n => 2 ** (n / 12)
const vary = (n = 1) => semi(R(-n, n)) // random pitch ratio within ±n semitones
const mtof = m => 440 * semi(m - 69)
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const now = () => A.simT ?? A.ctx.currentTime
const live = () => A && (A.simT != null || A.ctx.state === 'running')

// Engine sends element/weapon as an index (0..5); accept keys/names too, defensively.
const ELEMENT_KEYS = [['ice', 'led', 'fro', 'col'], ['fir', 'ohe', 'hea', 'bur'], ['ele', 'lig', 'sho', 'zap', 'vol'],
  ['aci', 'kys', 'poi', 'cor'], ['gra', 'vor', 'sin'], ['cry', 'kry', 'gem']]
const WEAPON_KEYS = [['pis', 'han'], ['smg', 'sam', 'sub'], ['min', 'kul', 'gat'],
  ['pla', 'las', 'bea'], ['gre', 'gran'], ['roc', 'rak', 'rpg', 'mis']]
function idx(v, table) {
  if (typeof v === 'number') return v >= 0 && v < 6 ? v | 0 : -1
  if (typeof v !== 'string') return -1
  const s = v.toLowerCase()
  return table.findIndex(keys => keys.some(k => s.startsWith(k)))
}
const elIdx = v => idx(v, ELEMENT_KEYS)
const wpIdx = v => idx(v, WEAPON_KEYS)

// ---------- graph ----------
function softClipCurve() {
  const n = 2048, c = new Float32Array(n)
  for (let i = 0; i < n; i++) c[i] = 0.97 * Math.tanh(4 * (i / (n - 1) * 2 - 1)) // input pre-scaled by 1/4
  return c
}
function driveCurve(k) {
  const n = 1024, c = new Float32Array(n)
  for (let i = 0; i < n; i++) c[i] = Math.tanh(k * (i / (n - 1) * 2 - 1)) / Math.tanh(k)
  return c
}
function gainNode(v, to) { const g = A.ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g }

function build(ctx) {
  A = { ctx, simT: null, voices: [], last: {}, lastId: -1, layer: {}, gren: {}, mini: {},
    stats: { played: 0, limited: 0, dropped: 0, stolen: 0, maxVoices: 0 },
    m: { scene: null, step: 0, bar: 0, next: 0, bpm: 120, alive: {}, tg: {}, mixed: '' } }
  const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = nb.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  A.noise = nb

  A.master = gainNode(vol.master ** 2)
  A.master.connect(ctx.destination)
  const clip = ctx.createWaveShaper(); clip.curve = softClipCurve(); clip.oversample = '2x'
  clip.connect(A.master)
  const pre = gainNode(0.25, clip)
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 8; comp.attack.value = 0.003; comp.release.value = 0.2
  comp.connect(pre)
  const mix = gainNode(1, comp)
  A.sfxVol = gainNode(vol.sfx ** 2, mix)
  A.sfx = gainNode(1.3, A.sfxVol)
  A.musicVol = gainNode(vol.music ** 2, mix)
  A.duck = gainNode(1, A.musicVol)

  for (const k of ['drums', 'bass', 'riff', 'lead', 'pad', 'boss']) A.layer[k] = gainNode(0, A.duck)
  // riff: power chords through one shared distortion so root+fifth intermodulate like a real amp
  A.riffIn = gainNode(1)
  const drive = ctx.createWaveShaper(); drive.curve = driveCurve(3.5); drive.oversample = '2x'
  const cab = ctx.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = 3200; cab.Q.value = 0.9
  A.riffIn.connect(drive).connect(cab).connect(A.layer.riff)
  // lead: dotted-eighth echo
  A.delay = ctx.createDelay(1.5); A.delay.delayTime.value = 0.32
  const fb = gainNode(0.33), damp = ctx.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2400
  A.layer.lead.connect(gainNode(0.35, A.delay))
  A.delay.connect(damp).connect(fb).connect(A.delay)
  damp.connect(A.duck)

  // ambience: 50 Hz mains hum with harmonics + vent air + a slowly wandering vent whistle
  A.layer.amb = gainNode(0, A.sfxVol)
  const hum = ctx.createOscillator(); hum.type = 'sawtooth'; hum.frequency.value = 50
  const humLp = ctx.createBiquadFilter(); humLp.type = 'lowpass'; humLp.frequency.value = 240; humLp.Q.value = 1.5
  hum.connect(humLp).connect(gainNode(0.05, A.layer.amb)); hum.start()
  const air = ctx.createBufferSource(); air.buffer = nb; air.loop = true
  const airLp = ctx.createBiquadFilter(); airLp.type = 'lowpass'; airLp.frequency.value = 520
  air.connect(airLp).connect(gainNode(0.09, A.layer.amb))
  const whistle = ctx.createBiquadFilter(); whistle.type = 'bandpass'; whistle.frequency.value = 1700; whistle.Q.value = 9
  const wob = ctx.createOscillator(); wob.frequency.value = 0.07; wob.connect(gainNode(300, whistle.frequency)); wob.start()
  air.connect(whistle).connect(gainNode(0.03, A.layer.amb)); air.start()
}

// ---------- synthesis primitives (t = absolute start time) ----------
function osc(type, f, t, d) {
  const o = A.ctx.createOscillator()
  o.type = type; o.frequency.setValueAtTime(f, t); o.start(t); o.stop(t + d + 0.05)
  return o
}
function amp(t, a, d, v) { // click-free attack, exponential decay to silence at t+d
  const g = A.ctx.createGain(), p = g.gain
  a = Math.min(a, d * 0.5); v = Math.max(v, 1e-4)
  p.setValueAtTime(0, t); p.linearRampToValueAtTime(v, t + a)
  p.exponentialRampToValueAtTime(1e-4, t + d); p.setValueAtTime(0, t + d + 0.01)
  return g
}
function filt(type, f, q = 0.7) {
  const b = A.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b
}
function noiseSrc(t, d) {
  const s = A.ctx.createBufferSource(); s.buffer = A.noise; s.loop = true
  s.start(t, Math.random() * 1.8); s.stop(t + d + 0.05)
  return s
}
function tone(out, { type = 'sine', f, f2, sw, t, d, v = 0.3, a = 0.003, det = 0 }) {
  const o = osc(type, f, t, d)
  if (det) o.detune.value = det
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + (sw || d))
  o.connect(amp(t, a, d, v)).connect(out)
  return o
}
function hiss(out, { t, d, v = 0.3, a = 0.002, type = 'bandpass', f = 1000, f2, sw, q = 0.7 }) {
  const b = filt(type, f, q)
  b.frequency.setValueAtTime(f, t)
  if (f2) b.frequency.exponentialRampToValueAtTime(f2, t + (sw || d))
  noiseSrc(t, d).connect(b).connect(amp(t, a, d, v)).connect(out)
}
// inharmonic partials → bells, metal, glass
function bell(out, t, f, d, v, ratios = [1, 2.76, 5.4, 8.93]) {
  ratios.forEach((r, i) => {
    if (f * r < 15000) tone(out, { f: f * r, t, d: d / (1 + i * 0.5), v: v / (1 + i * 0.7), a: 0.001 })
  })
}
// many tiny noise clicks from ONE source (crackle, debris, chitter): 3 nodes regardless of count
function grains(out, t, span, n, { type = 'bandpass', f = 3000, q = 1, v = 0.2, d = 0.012 } = {}) {
  const ts = Array.from({ length: n }, () => t + Math.random() * span).sort((a, b) => a - b)
  const g = A.ctx.createGain(), p = g.gain
  p.setValueAtTime(0, t)
  let end = t
  for (const x of ts) {
    const x0 = Math.max(x, end + 0.002)
    p.setValueAtTime(0, x0); p.linearRampToValueAtTime(v * R(0.4, 1), x0 + 0.001)
    p.exponentialRampToValueAtTime(1e-4, x0 + d)
    end = x0 + d
  }
  p.setValueAtTime(0, end + 0.001)
  noiseSrc(t, end - t + 0.02).connect(filt(type, f, q)).connect(g).connect(out)
}
// electric buzz: square wave whose pitch jumps randomly every few ms
function buzz(out, t, d, v, f = 90) {
  const o = osc('square', f, t, d)
  for (let x = t + 0.01; x < t + d; x += R(0.008, 0.025)) o.frequency.setValueAtTime(f * R(0.6, 4), x)
  o.connect(filt('bandpass', 1700, 1.1)).connect(amp(t, 0.003, d, v)).connect(out)
}
// brass / horn: detuned saws + square, scooped pitch, opening filter "blat", optional kazoo formant & vibrato
function brass(out, t, f, d, v, { scoop = 0.8, end = 1, nasal = false, vib = 0, bright = 2600 } = {}) {
  const lp = filt('lowpass', 300, 3)
  lp.frequency.setValueAtTime(300, t)
  lp.frequency.exponentialRampToValueAtTime(bright, t + 0.07)
  lp.frequency.exponentialRampToValueAtTime(bright * 0.35, t + d)
  let vibGain = null
  if (vib) {
    const lfo = osc('sine', 5.5, t, d)
    vibGain = A.ctx.createGain()
    vibGain.gain.setValueAtTime(0, t); vibGain.gain.linearRampToValueAtTime(f * vib, t + d)
    lfo.connect(vibGain)
  }
  for (const [type, det] of [['sawtooth', -9], ['sawtooth', 8], ['square', 0]]) {
    const o = osc(type, f * scoop, t, d)
    o.detune.value = det
    o.frequency.exponentialRampToValueAtTime(f, t + 0.06)
    if (end !== 1) o.frequency.exponentialRampToValueAtTime(f * end, t + d)
    if (vibGain) vibGain.connect(o.frequency)
    o.connect(lp)
  }
  let tail = lp
  if (nasal) { const pk = filt('peaking', 1150, 3); pk.gain.value = 12; lp.connect(pk); tail = pk }
  tail.connect(amp(t, 0.025, d, v)).connect(out)
}
// animal-ish growl: detuned saws, 28 Hz amplitude flutter, formant sweep, breath noise
function roar(out, t, f, d, v, rise = 1.3) {
  const lp = filt('lowpass', 400, 2.5)
  lp.frequency.setValueAtTime(400, t)
  lp.frequency.exponentialRampToValueAtTime(2000, t + d * 0.35)
  lp.frequency.exponentialRampToValueAtTime(350, t + d)
  const flutter = gainNode(0.6), lfo = osc('sine', 28, t, d)
  lfo.connect(gainNode(0.4, flutter.gain))
  for (const det of [-18, 0, 14]) {
    const o = osc('sawtooth', f, t, d)
    o.detune.value = det
    o.frequency.exponentialRampToValueAtTime(f * rise, t + d * 0.35)
    o.frequency.exponentialRampToValueAtTime(f * 0.75, t + d)
    o.connect(lp)
  }
  lp.connect(flutter).connect(amp(t, 0.06, d, v)).connect(out)
  hiss(out, { t, d, v: v * 0.45, a: 0.05, type: 'bandpass', f: 900, f2: 500, q: 1.2 })
}
function wobble(out, t, d, v) { // gravity: falling tone with 9 Hz tremolo and a closing low-pass "wub"
  const lp = filt('lowpass', 900, 6)
  lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(120, t + d)
  const trem = gainNode(0.55), lfo = osc('sine', R(7, 10), t, d)
  lfo.connect(gainNode(0.45, trem.gain))
  const o = osc('sawtooth', 110, t, d); o.frequency.exponentialRampToValueAtTime(32, t + d); o.connect(lp)
  const s = osc('sine', 90, t, d); s.frequency.exponentialRampToValueAtTime(28, t + d); s.connect(lp)
  lp.connect(trem).connect(amp(t, 0.02, d, v)).connect(out)
}
function click(out, t, f, v) {
  tone(out, { type: 'square', f, f2: f * 0.6, t, d: 0.02, v, a: 0.001 })
  hiss(out, { t, d: 0.02, v: v * 1.2, type: 'highpass', f: 3000 })
}
function explosion(out, t, s) { // s ≈ 0.5 (small) .. 1.6 (boss)
  hiss(out, { t, d: 0.05, v: 0.6, type: 'highpass', f: 1800 }) // crack
  hiss(out, { t, d: 0.5 + 0.5 * s, v: 0.9, type: 'lowpass', f: 3800, f2: 160, sw: 0.45 + 0.3 * s, q: 1 }) // body
  tone(out, { f: 100 / (0.7 + 0.3 * s), f2: 30, sw: 0.5, t, d: 0.5 + 0.4 * s, v: 0.9 }) // sub
  tone(out, { type: 'triangle', f: 190, f2: 45, t, d: 0.25, v: 0.45 }) // punch that laptop speakers can play
  grains(out, t + 0.08, 0.5 + 0.4 * s, Math.round(4 + 6 * s), { type: 'bandpass', f: 2200, q: 1.5, v: 0.25, d: 0.02 }) // debris
  hiss(out, { t: t + 0.05, d: 1 + s, v: 0.25, a: 0.08, type: 'lowpass', f: 380, q: 0.5 }) // rumble tail
}
function glass(out, t, v, n = 7) {
  hiss(out, { t, d: 0.3, v: 0.6 * v, type: 'highpass', f: 3000 })
  for (let i = 0; i < n; i++) bell(out, t + R(0, 0.25), R(2000, 5200), R(0.25, 0.6), 0.09 * v, [1, 2.32, 4.25])
}
function splat(out, t, size, k) { // wet alien death: resonant squelch + body thump + droplets
  hiss(out, { t, d: 0.12 + 0.15 * size, v: 0.55, type: 'lowpass', f: 2600 * k, f2: 180, q: 5, sw: 0.1 + 0.1 * size })
  tone(out, { f: (320 * k) / (1 + size), f2: 55, t, d: 0.12 + 0.12 * size, v: 0.5 })
  grains(out, t + 0.02, 0.15 + 0.2 * size, Math.round(3 + 4 * size), { type: 'bandpass', f: 1300 * k, q: 3, v: 0.22, d: 0.025 })
}
function grunt(out, t, f, d, v) { // "uh!" — saw through two vowel formants, pitch falling
  const g = amp(t, 0.01, d, v)
  const o = osc('sawtooth', f, t, d); o.frequency.exponentialRampToValueAtTime(f * 0.72, t + d)
  const f1 = filt('bandpass', 650, 4), f2 = filt('bandpass', 1150, 5)
  o.connect(f1).connect(g); o.connect(f2).connect(gainNode(0.6, g))
  g.connect(out)
}

// ---------- element colouration: ELEM[e](out, t, strength 0..1) ----------
const ELEM = [
  (o, t, s) => { // ice: crisp crackle + crystalline chime
    grains(o, t, 0.08 + 0.25 * s, Math.round(3 + 7 * s), { type: 'highpass', f: 6500, v: 0.35 * s, d: 0.01 })
    bell(o, t + 0.01, pick([2637, 2960, 3136, 3520, 3951]) * vary(0.2), 0.3 + 0.5 * s, 0.14 * s, [1, 2.76, 5.4])
  },
  (o, t, s) => { // fire: whoosh + crackle
    hiss(o, { t, d: 0.2 + 0.45 * s, v: 0.4 * s, a: 0.04, type: 'bandpass', f: 300, f2: 1700, q: 1.1 })
    grains(o, t + 0.03, 0.25 + 0.45 * s, Math.round(3 + 7 * s), { type: 'lowpass', f: 2800, v: 0.35 * s, d: 0.008 })
  },
  (o, t, s) => { // electric: buzz + zap crack
    buzz(o, t, 0.08 + 0.2 * s, 0.25 * s, R(70, 120))
    hiss(o, { t, d: 0.05, v: 0.35 * s, type: 'highpass', f: 5000 })
  },
  (o, t, s) => { // acid: fizz + rising bubble blips
    hiss(o, { t, d: 0.2 + 0.45 * s, v: 0.2 * s, a: 0.02, type: 'highpass', f: 4200 })
    for (let i = 0, n = Math.round(2 + 4 * s); i < n; i++) {
      tone(o, { f: R(250, 500), f2: R(700, 1500), t: t + R(0, 0.1 + 0.3 * s), d: 0.05, v: 0.16 * s })
    }
  },
  (o, t, s) => wobble(o, t, 0.25 + 0.5 * s, 0.5 * s), // gravity: sub-drop wobble
  (o, t, s) => { // crystal: glassy chime cluster
    const base = pick([1760, 1976, 2349, 2637])
    for (let i = 0, n = Math.round(2 + 3 * s); i < n; i++) {
      bell(o, t + i * 0.045, base * pick([1, 1.25, 1.5, 2]), 0.45 + 0.5 * s, 0.1 * s, [1, 2.32, 4.25, 6.63])
    }
  },
]

// ---------- weapons (roster: 0 Pistole, 1 Samopal, 2 Kulomet, 3 Plazmomet, 4 Granátomet, 5 Raketomet) ----------
const SHOT = [
  (o, t, k) => { // Pistole: sharp crack + short room slap-back
    hiss(o, { t, d: 0.03, v: 0.7, type: 'highpass', f: 2000 })
    tone(o, { type: 'triangle', f: 320 * k, f2: 90, t, d: 0.08, v: 0.5 })
    tone(o, { f: 150 * k, f2: 55, t, d: 0.1, v: 0.45 })
    hiss(o, { t: t + 0.07, d: 0.25, v: 0.12, a: 0.01, type: 'bandpass', f: 1200, q: 0.8 })
    hiss(o, { t: t + 0.15, d: 0.3, v: 0.06, a: 0.01, type: 'bandpass', f: 900, q: 0.8 })
  },
  (o, t, k) => { // Samopal: light, quiet rattle (fires ~12/s)
    hiss(o, { t, d: 0.03, v: 0.35, type: 'highpass', f: 2500 * k })
    tone(o, { type: 'square', f: 900 * k, f2: 400, t, d: 0.03, v: 0.06 })
    tone(o, { f: 180 * k, f2: 80, t, d: 0.05, v: 0.25 })
  },
  null, // Kulomet: sustained loop, see minigun()
  (o, t, k) => { // Plazmomet: charge chirp → electric zap body → sizzle
    tone(o, { type: 'sawtooth', f: 220 * k, f2: 2400 * k, sw: 0.06, t, d: 0.07, v: 0.2 })
    buzz(o, t + 0.05, 0.22, 0.28, 110 * k)
    hiss(o, { t: t + 0.04, d: 0.3, v: 0.24, a: 0.01, type: 'highpass', f: 6000 })
    tone(o, { f: 1760 * k, f2: 880, t: t + 0.05, d: 0.25, v: 0.12 })
  },
  (o, t, k) => { // Granátomet: hollow drum-launcher thunk + drum index click
    tone(o, { f: 260 * k, f2: 90, sw: 0.1, t, d: 0.14, v: 0.7 })
    tone(o, { type: 'triangle', f: 520 * k, f2: 150, t, d: 0.08, v: 0.25 })
    hiss(o, { t, d: 0.13, v: 0.5, type: 'bandpass', f: 320, q: 6 }) // tube resonance
    hiss(o, { t, d: 0.02, v: 0.2, type: 'highpass', f: 3000 })
    click(o, t + 0.13, 1200, 0.08)
  },
  (o, t, k) => { // Raketomet: ignition thump, launch whoosh, hissing trail
    tone(o, { f: 95 * k, f2: 45, t, d: 0.22, v: 0.7 })
    hiss(o, { t, d: 0.5, v: 0.6, a: 0.02, type: 'bandpass', f: 400, f2: 2600, sw: 0.3, q: 1.2 })
    hiss(o, { t: t + 0.05, d: 1, v: 0.22, a: 0.05, type: 'highpass', f: 3000 })
    grains(o, t, 0.3, 8, { type: 'lowpass', f: 2500, v: 0.3, d: 0.01 })
  },
]
function reload(o, t) { // grenade drum: open, insert, slam shut
  click(o, t, 1100, 0.15); click(o, t + 0.25, 700, 0.18); click(o, t + 0.5, 1500, 0.2)
  tone(o, { f: 140, f2: 70, t: t + 0.5, d: 0.08, v: 0.35 })
}
// Kulomet: one sustained voice per player — a 20 Hz-gated buzz-saw roar that lives while shots keep coming
function minigun(e) {
  const p = e.p ?? 0, t = now(), L = (A.mini ??= {})[p]
  if (L && t < L.end && t < L.hard) { // still firing: push the release back
    L.end = t + 0.15; L.rec.end = t + 0.3
    L.g.gain.cancelScheduledValues(t); L.g.gain.setValueAtTime(L.g.gain.value, t); L.g.gain.setTargetAtTime(0, t + 0.15, 0.04)
    return
  }
  const v = voice('mini' + p, 0.02, 1, 0.3, e.x)
  if (!v) return
  const { o } = v, T = v.t, life = 8 // oscillators run at most 8 s; a longer burst starts a fresh loop
  const g = A.ctx.createGain()
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(0.32, T + 0.02); g.gain.setTargetAtTime(0, T + 0.15, 0.04)
  const gate = gainNode(0.25), rat = osc('square', 20, T, life) // ratatat: amplitude gated at the fire rate
  rat.connect(gainNode(0.75, gate.gain))
  const lp = filt('lowpass', 1800, 1.5)
  osc('sawtooth', 82 * vary(0.5), T, life).connect(lp)
  osc('square', 164, T, life).connect(gainNode(0.4, lp))
  noiseSrc(T, life).connect(filt('bandpass', 1500, 0.8)).connect(gainNode(0.8, lp))
  lp.connect(gate).connect(g).connect(o)
  osc('sine', 1350, T, life).connect(gainNode(0.03, g)) // barrel whine
  A.mini[p] = { g, rec: v.rec, end: T + 0.15, hard: T + life - 0.3 }
}
const HIT = [
  (o, t, k) => { // pistol: solid thwack
    hiss(o, { t, d: 0.06, v: 0.4, type: 'lowpass', f: 1500 * k })
    tone(o, { f: 220 * k, f2: 80, t, d: 0.07, v: 0.4 })
  },
  (o, t, k) => tone(o, { type: 'square', f: 2600 * k, f2: 1900, t, d: 0.025, v: 0.06 }), // smg: light tick
  (o, t, k) => hiss(o, { t, d: 0.035, v: 0.25, type: 'bandpass', f: 1600 * k, q: 1.2 }), // minigun: chewing tick
  (o, t, k) => { // plasma: searing tick
    hiss(o, { t, d: 0.05, v: 0.25, type: 'highpass', f: 5000 })
    tone(o, { f: 2800 * k, f2: 1900, t, d: 0.05, v: 0.07 })
  },
  (o, t, k) => { // grenade shrapnel
    hiss(o, { t, d: 0.05, v: 0.3, type: 'bandpass', f: 1800 * k, q: 1.5 })
    tone(o, { f: 180 * k, f2: 70, t, d: 0.07, v: 0.3 })
  },
  (o, t, k) => { // rocket direct hit: heavy crunch
    tone(o, { f: 140 * k, f2: 45, t, d: 0.15, v: 0.6 })
    hiss(o, { t, d: 0.08, v: 0.45, type: 'bandpass', f: 900, q: 1 })
  },
]

// ---------- reaction stingers: texture + a short pitched motif so each is learnable ----------
const motif = (o, t, notes, v = 0.11) => notes.forEach((m, i) =>
  brass(o, t + i * 0.085, mtof(m), i === notes.length - 1 ? 0.34 : 0.1, v, { scoop: 0.95, bright: 3200 }))
const STING = {
  ROZTRISTENI(o, t) { // shatter
    glass(o, t, 1, 8)
    for (let i = 0; i < 6; i++) bell(o, t + 0.03 + i * 0.035, mtof([100, 96, 93, 88, 84, 81][i]), 0.4, 0.08, [1, 2.32, 4.25])
    tone(o, { f: 130, f2: 40, t, d: 0.25, v: 0.6 })
    motif(o, t + 0.05, [88, 83])
  },
  PREPETI(o, t) { // overvoltage: power-up whine → crack → sparks
    const sweep = osc('sawtooth', 80, t, 0.32)
    sweep.frequency.exponentialRampToValueAtTime(1600, t + 0.3)
    sweep.connect(filt('bandpass', 900, 3)).connect(amp(t, 0.25, 0.32, 0.3)).connect(o)
    buzz(o, t + 0.28, 0.35, 0.35, 70)
    hiss(o, { t: t + 0.28, d: 0.08, v: 0.6, type: 'highpass', f: 2500 })
    grains(o, t + 0.3, 0.45, 12, { type: 'highpass', f: 5000, v: 0.3, d: 0.008 })
    motif(o, t + 0.3, [76, 82])
  },
  IMPLOZE(o, t) { // implosion: reverse swell sucks in, cut, sub boom
    hiss(o, { t, d: 0.4, v: 0.5, a: 0.34, type: 'bandpass', f: 300, f2: 2200, q: 1.5 })
    tone(o, { f: 600, f2: 70, t, d: 0.38, v: 0.35, a: 0.3 })
    tone(o, { f: 75, f2: 24, t: t + 0.38, d: 0.8, v: 1 })
    tone(o, { type: 'triangle', f: 150, f2: 40, t: t + 0.38, d: 0.35, v: 0.5 })
    hiss(o, { t: t + 0.38, d: 0.5, v: 0.5, type: 'lowpass', f: 700 })
    motif(o, t + 0.4, [52, 51], 0.14)
  },
  POZAR(o, t) { // blaze: whoomp + long roaring crackle
    hiss(o, { t, d: 1.1, v: 0.8, a: 0.03, type: 'lowpass', f: 150, f2: 3200, sw: 0.2 })
    grains(o, t + 0.05, 1.1, 16, { type: 'lowpass', f: 2600, v: 0.35, d: 0.01 })
    tone(o, { f: 95, f2: 45, t, d: 0.5, v: 0.6 })
    motif(o, t + 0.05, [64, 67, 71])
  },
  PRURAZ(o, t) { // armour breach: metal crunch, punch-through, acid fizz
    bell(o, t, 280, 0.45, 0.3, [1, 1.33, 1.98, 2.71, 3.6])
    hiss(o, { t, d: 0.12, v: 0.6, type: 'bandpass', f: 2000, q: 3 })
    tone(o, { f: 220, f2: 50, t, d: 0.22, v: 0.6 })
    hiss(o, { t: t + 0.08, d: 0.6, v: 0.25, a: 0.03, type: 'highpass', f: 3800 })
    ELEM[3](o, t + 0.1, 0.7)
    motif(o, t + 0.05, [71, 76])
  },
  STREPINY(o, t) { // shards: glass burst + ricochet "pyoo"s
    glass(o, t, 0.8, 5)
    explosion(o, t, 0.4)
    for (let i = 0; i < 6; i++) tone(o, { f: R(2600, 4200), f2: R(800, 1400), t: t + R(0.03, 0.45), d: 0.13, v: 0.12 })
    motif(o, t + 0.05, [84, 91])
  },
  PARA(o, t) { // steam: hiss burst + kettle whistle
    hiss(o, { t, d: 1, v: 0.5, a: 0.04, type: 'bandpass', f: 3600, f2: 2600, q: 2 })
    tone(o, { f: 2400, f2: 2950, t: t + 0.1, d: 0.8, v: 0.1, a: 0.2 })
    motif(o, t + 0.05, [79, 74])
  },
  'TEPELNY SOK'(o, t) { // thermal shock: sharp crack + sizzle on cold metal
    hiss(o, { t, d: 0.04, v: 0.8, type: 'highpass', f: 3000 })
    hiss(o, { t: t + 0.02, d: 0.7, v: 0.32, a: 0.02, type: 'highpass', f: 5000 })
    ELEM[0](o, t + 0.05, 0.7)
    tone(o, { f: 160, f2: 45, t, d: 0.25, v: 0.6 })
    motif(o, t + 0.05, [81, 75])
  },
}
// v1 label + likely English keys → canonical stinger
const STING_ALIAS = { TRIST: 'ROZTRISTENI', SHATTER: 'ROZTRISTENI', OVERLOAD: 'PREPETI', SURGE: 'PREPETI',
  IMPLOSION: 'IMPLOZE', BLAZE: 'POZAR', WILDFIRE: 'POZAR', BREACH: 'PRURAZ', PIERCE: 'PRURAZ',
  SHARDS: 'STREPINY', STEAM: 'PARA', THERMAL: 'TEPELNY SOK', THERMALSHOCK: 'TEPELNY SOK' }
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
const ELEMENT_MOTIF = [[83, 90, 95], [64, 71, 76], [76, 82, 88], [69, 76, 81], [52, 47, 40], [84, 91, 96]]
function genericSting(o, t, e) {
  if (e >= 0) ELEM[e](o, t, 1)
  explosion(o, t, 0.35)
  motif(o, t + 0.04, ELEMENT_MOTIF[e] ?? [76, 83, 88])
}

// ---------- enemy cues ----------
function telegraphKind(k) {
  const s = String(k ?? '').toLowerCase()
  if (/hunt|lunge|pounce|leap/.test(s)) return 'hunter'
  if (/tank|charge|ram/.test(s)) return 'tank'
  if (/trump|sonic|horn|worm|blast|ring|cone/.test(s)) return 'trumpet'
  if (/bomb|fuse/.test(s)) return 'bomber'
  if (/boss|slam|nova/.test(s)) return 'boss'
  return 'generic'
}
const TELEGRAPH = {
  hunter(o, t) { // insect screech, rising
    for (const det of [-20, 20]) {
      const s = osc('sawtooth', 900, t, 0.4); s.detune.value = det
      s.frequency.exponentialRampToValueAtTime(2600, t + 0.38)
      const vib = osc('sine', 32, t, 0.4); vib.connect(gainNode(120, s.frequency))
      s.connect(filt('bandpass', 2200, 3)).connect(amp(t, 0.05, 0.4, 0.22)).connect(o)
    }
    hiss(o, { t, d: 0.35, v: 0.15, a: 0.1, type: 'highpass', f: 5000 })
  },
  tank(o, t) { roar(o, t, 65 * vary(1), 0.75, 0.55, 1.6) },
  trumpet(o, t) { // the cyclops trumpet-worm: "honk… HOOONK" up a tritone, kazoo-nasal, wobbling
    const f = 147 * vary(0.5)
    brass(o, t, f, 0.16, 0.35, { nasal: true, scoop: 0.7 })
    brass(o, t + 0.2, f * Math.SQRT2, 0.6, 0.42, { nasal: true, scoop: 0.7, end: 1.08, vib: 0.03 })
    hiss(o, { t: t + 0.2, d: 0.6, v: 0.2, a: 0.4, type: 'lowpass', f: 220 })
  },
  bomber(o, t) { // fuse hiss + accelerating beeps
    hiss(o, { t, d: 0.85, v: 0.28, a: 0.02, type: 'highpass', f: 4500 })
    grains(o, t, 0.8, 10, { type: 'highpass', f: 3000, v: 0.3, d: 0.006 })
    let x = t
    for (const gap of [0.16, 0.13, 0.1, 0.08, 0.06, 0.05, 0.04]) { tone(o, { type: 'square', f: 1760, t: x, d: 0.035, v: 0.08 }); x += gap }
  },
  boss(o, t) { roar(o, t, 45, 1.3, 0.75, 1.5); tone(o, { f: 60, f2: 30, t, d: 1.2, v: 0.6, a: 0.3 }) },
  generic(o, t) { tone(o, { type: 'triangle', f: 600, f2: 1300, t, d: 0.25, v: 0.5 }) },
}
// kill/spawn: the event's own `type` is 'kill'/'spawn', so the enemy type must arrive in another field
const enemyOf = e => e.enemy ?? e.kind ?? e.m ?? e.etype
const KILL_SIZE = { swarm: 0, hunter: 0.4, bomber: 0.4, medic: 0.4, trumpet: 0.7, tank: 1, boss: 2 }

// ---------- voice pool: rate limits + max 24 voices with priority stealing ----------
function ready(key, gap) { return !key || now() - (A.last[key] ?? -1e9) >= gap }
function voice(key, gap, pri, dur, x, lvl = 1) {
  const t = now()
  if (!ready(key, gap)) { A.stats.limited++; return null }
  const vs = A.voices
  for (let i = vs.length; i--;) if (vs[i].end <= t) vs.splice(i, 1)
  if (vs.length >= MAX_VOICES) {
    let w = vs[0]
    for (const v of vs) if (v.pri < w.pri || (v.pri === w.pri && v.t < w.t)) w = v
    if (w.pri > pri || (w.pri === pri && pri < 2)) { A.stats.dropped++; return null }
    w.g.gain.cancelScheduledValues(t); w.g.gain.setValueAtTime(w.g.gain.value, t); w.g.gain.setTargetAtTime(0, t, 0.012)
    vs.splice(vs.indexOf(w), 1); A.stats.stolen++
  }
  const g = gainNode(lvl)
  if (x != null && A.ctx.createStereoPanner) {
    const p = A.ctx.createStereoPanner(); p.pan.value = clamp((x / (W / 2) - 1) * 0.7, -0.7, 0.7)
    g.connect(p).connect(A.sfx)
  } else g.connect(A.sfx)
  vs.push({ g, t, end: t + dur, pri })
  if (key) A.last[key] = t
  A.stats.played++; A.stats.maxVoices = Math.max(A.stats.maxVoices, vs.length)
  return { o: g, t: t + 0.01, rec: vs[vs.length - 1] }
}
function duck(depth, hold) {
  const p = A.duck.gain, t = now()
  p.cancelScheduledValues(t); p.setTargetAtTime(1 - depth, t, 0.01); p.setTargetAtTime(1, t + hold, 0.3)
}

// ---------- event → sound ----------
const SFX = {
  shot(e) {
    const w = wpIdx(e.w), p = e.p ?? 0
    if (w === 2) return minigun(e)
    const v = voice('shot' + p + w, [0.08, 0.06, 0, 0.1, 0.12, 0.3][w] ?? 0.05, 1, w === 4 ? 1.3 : w === 5 ? 1.1 : 0.4, e.x, w === 1 ? 0.6 : 1)
    if (!v) return
    ;(SHOT[w] ?? SHOT[0])(v.o, v.t, vary(w === 1 ? 1 : 0.6))
    if (w === 4) { // reload clack after every 6th grenade (drum)
      const n = A.gren[p] = ((A.gren[p] ?? 0) + 1) % 6
      if (n === 0) reload(v.o, v.t + 0.45)
    }
  },
  spin(e) { // Kulomet spin-up: whine rising over ~0.6 s with a mechanical rattle
    const v = voice('spin' + (e.p ?? 0), 0.3, 1, 0.8, e.x)
    if (!v) return
    const o = osc('sawtooth', 120, v.t, 0.65); o.frequency.exponentialRampToValueAtTime(1350, v.t + 0.6)
    o.connect(filt('bandpass', 1400, 2)).connect(amp(v.t, 0.3, 0.65, 0.25)).connect(v.o)
    grains(v.o, v.t, 0.6, 14, { type: 'bandpass', f: 2500, q: 2, v: 0.2, d: 0.01 })
  },
  hit(e) {
    const big = e.heavy || e.crit, w = wpIdx(e.w), el = elIdx(e.e)
    const v = voice(big ? 'hitH' : 'hit', big ? 0.05 : 0.025, 0, 0.35, e.x, 1.6)
    if (!v) return
    const k = vary(1.5)
    if (w >= 0) HIT[w](v.o, v.t, k)
    else hiss(v.o, { t: v.t, d: 0.05, v: 0.3, type: 'lowpass', f: 1500 * k })
    if (big) tone(v.o, { f: 120 * k, f2: 45, t: v.t, d: 0.13, v: 0.55 })
    if (e.crit) bell(v.o, v.t, 3500 * k, 0.15, 0.07, [1, 2.76])
    if (el >= 0 && ready('he' + el, 0.09)) { A.last['he' + el] = now(); ELEM[el](v.o, v.t, big ? 0.45 : 0.3) }
  },
  bounce(e) { // optional engine event: grenade bounce / ricochet
    const v = voice('bounce', 0.05, 0, 0.4, e.x)
    if (v) { bell(v.o, v.t, 1900 * vary(1), 0.3, 0.15); hiss(v.o, { t: v.t, d: 0.03, v: 0.25, type: 'highpass', f: 4000 }) }
  },
  beam(e) {
    const v = voice('beam' + (e.p ?? 0), 0.07, 0, 0.14, e.x)
    if (!v) return
    hiss(v.o, { t: v.t, d: 0.13, v: 0.12, a: 0.02, type: 'highpass', f: 6500 })
    tone(v.o, { type: 'sawtooth', f: 110 * vary(0.3), t: v.t, d: 0.13, v: 0.05, a: 0.02 })
  },
  arc(e) {
    const v = voice('arc', 0.05, 0, 0.2, e.x)
    if (v) { buzz(v.o, v.t, 0.1, 0.2, R(80, 140)); hiss(v.o, { t: v.t, d: 0.04, v: 0.3, type: 'highpass', f: 4500 }) }
  },
  kill(e) {
    const who = enemyOf(e), size = KILL_SIZE[who] ?? 0.3
    const v = voice(size > 0.5 ? 'killB' : 'kill', size > 0.5 ? 0.08 : 0.035, 1, 1, e.x)
    if (!v) return
    splat(v.o, v.t, size, vary(2))
    if (who === 'trumpet') brass(v.o, v.t + 0.05, 196 * vary(1), 0.5, 0.3, { nasal: true, end: 0.35, vib: 0.05 }) // deflating honk
    if (who === 'tank' || who === 'boss') explosion(v.o, v.t, 0.6)
    if (e.elite) bell(v.o, v.t + 0.06, 2637, 0.4, 0.12, [1, 1.5, 2.76])
  },
  boom(e) {
    const kind = e.kind, s = clamp((e.r ?? 90) / 90, 0.5, 1.6)
    const v = voice('boom' + kind, 0.06, 2, 2.6, e.x)
    if (!v) return
    const { o, t } = v
    if (kind === 'mine') { // thumping pulse
      tone(o, { f: 85 * vary(1), f2: 40, t, d: 0.3, v: 0.9 })
      tone(o, { type: 'triangle', f: 170, f2: 60, t, d: 0.15, v: 0.4 })
      hiss(o, { t, d: 0.2, v: 0.35, type: 'lowpass', f: 900, f2: 200 })
      tone(o, { type: 'square', f: 880, t, d: 0.04, v: 0.05 })
      return
    }
    explosion(o, t, kind === 'boss' || kind === 'rocket' ? 1.6 : kind === 'reaction' ? 0.6 * s : s)
    if (kind === 'rocket') tone(o, { f: 60, f2: 22, t, d: 1.2, v: 0.8 }) // the biggest one: extra sub
    if (kind === 'barrel') bell(o, t, 190, 0.8, 0.25, [1, 1.47, 2.09, 2.56, 3.2]) // steel drum clang
    if (kind === 'bomber') splat(o, t, 0.8, 0.8)
    if (elIdx(e.e) >= 0) ELEM[elIdx(e.e)](o, t, 0.6)
    if (kind !== 'reaction') duck(0.3 * Math.min(s, 1), 0.25)
  },
  reaction(e) {
    const key = norm(e.label)
    const canon = STING[key] ? key : STING_ALIAS[key] ?? STING_ALIAS[norm(e.key).replace(/[\s_-]/g, '')]
    const v = voice('rx' + (canon ?? key), 0.15, 3, 1.6, e.x)
    if (!v) return
    if (canon) STING[canon](v.o, v.t)
    else genericSting(v.o, v.t, elIdx(e.e))
    if (e.duo) { // team bonus sparkle: rising fifth, high and bright
      bell(v.o, v.t + 0.12, mtof(88), 0.5, 0.1, [1, 2, 3]); bell(v.o, v.t + 0.2, mtof(95), 0.7, 0.1, [1, 2, 3])
    }
    duck(0.35, 0.4)
  },
  ability(e) {
    const el = elIdx(e.e)
    if (el < 0) return
    const v = voice('ab' + (e.p ?? 0), 0.1, 2, 1.8, e.x)
    if (!v) return
    const { o, t } = v
    ;[
      () => { // Mrazivá vlna: expanding frosty whoosh + chime cascade
        hiss(o, { t, d: 0.6, v: 0.5, type: 'highpass', f: 8000, f2: 1500 })
        for (let i = 0; i < 5; i++) bell(o, t + i * 0.05, mtof([100, 95, 91, 88, 83][i]), 0.5, 0.08, [1, 2.76])
        tone(o, { f: 110, f2: 50, t, d: 0.2, v: 0.4 })
      },
      () => { hiss(o, { t, d: 0.9, v: 0.7, a: 0.03, type: 'lowpass', f: 200, f2: 3000, sw: 0.15 }); tone(o, { f: 90, f2: 50, t, d: 0.5, v: 0.5 }) }, // Ohnivé pole
      () => { // Řetězový blesk: thunder crack + staggered zaps
        hiss(o, { t, d: 0.06, v: 0.8, type: 'highpass', f: 1500 })
        for (let i = 0; i < 3; i++) tone(o, { type: 'sawtooth', f: 3000, f2: 300, t: t + i * 0.07, d: 0.08, v: 0.2 })
        hiss(o, { t: t + 0.05, d: 0.8, v: 0.3, a: 0.05, type: 'lowpass', f: 300 })
      },
      () => hiss(o, { t, d: 0.4, v: 0.55, type: 'bandpass', f: 1200, f2: 300, q: 1.5 }), // Kaluž žíraviny: splash
      () => { // Singularita: reverse swell, then the drop
        hiss(o, { t, d: 0.5, v: 0.45, a: 0.4, type: 'bandpass', f: 200, f2: 1400, q: 1.2 })
        tone(o, { f: 420, f2: 60, t, d: 0.5, v: 0.3, a: 0.35 })
      },
      () => { glass(o, t, 1, 8); tone(o, { f: 140, f2: 45, t, d: 0.25, v: 0.5 }) }, // Krystalická exploze
    ][el]()
    ELEM[el](o, t + (el === 4 ? 0.4 : 0), 1)
  },
  hurt(e) {
    const p = e.p ?? 0, v = voice('hurt' + p, 0.15, 2, 0.4, e.x)
    if (!v) return
    tone(v.o, { f: 150, f2: 60, t: v.t, d: 0.14, v: 0.7 })
    hiss(v.o, { t: v.t, d: 0.06, v: 0.4, type: 'lowpass', f: 1500 })
    grunt(v.o, v.t + 0.01, (p ? 135 : 105) * vary(1), 0.17, 0.4)
  },
  down(e) {
    const v = voice('down' + (e.p ?? 0), 0.5, 3, 1.6, e.x)
    if (!v) return
    tone(v.o, { f: 110, f2: 40, t: v.t, d: 0.35, v: 0.9 })
    grunt(v.o, v.t, e.p ? 130 : 100, 0.4, 0.45)
    ;[64, 60, 57].forEach((m, i) => brass(v.o, v.t + 0.15 + i * 0.22, mtof(m), i === 2 ? 0.7 : 0.2, 0.18,
      { end: i === 2 ? 0.94 : 1, vib: i === 2 ? 0.02 : 0 }))
    duck(0.4, 0.8)
  },
  revive(e) {
    const v = voice('rev' + (e.p ?? 0), 0.5, 3, 1.2, e.x)
    if (!v) return
    ;[76, 80, 83, 88].forEach((m, i) => tone(v.o, { type: 'triangle', f: mtof(m), t: v.t + i * 0.07, d: 0.35, v: 0.22 }))
    hiss(v.o, { t: v.t, d: 0.5, v: 0.2, a: 0.1, type: 'highpass', f: 3000, f2: 9000 })
  },
  dash(e) {
    const v = voice('dash' + (e.p ?? 0), 0.1, 1, 0.3, e.x)
    if (!v) return
    hiss(v.o, { t: v.t, d: 0.2, v: 0.4, a: 0.03, type: 'bandpass', f: 600 * vary(1), f2: 2600, sw: 0.1, q: 1.5 })
    tone(v.o, { f: 200, f2: 90, t: v.t, d: 0.12, v: 0.15 })
  },
  spawn(e) {
    if (enemyOf(e) === 'boss') return // the 'boss' event has its own intro
    const v = voice('spawn', 0.1, 0, 0.35, e.x)
    if (!v) return
    grains(v.o, v.t, 0.22, Math.round(R(6, 10)), { type: 'bandpass', f: R(3000, 5000), q: 8, v: 0.4, d: 0.012 }) // chitter
    tone(v.o, { f: R(1500, 2000), f2: R(2400, 3000), t: v.t + 0.05, d: 0.08, v: 0.05 })
  },
  telegraph(e) {
    const k = telegraphKind(e.kind)
    const v = voice('tg' + k, k === 'generic' ? 0.12 : 0.2, 2, 1.4, e.x)
    if (v) TELEGRAPH[k](v.o, v.t)
  },
  enemyShot(e) {
    const k = String(e.kind ?? '')
    const v = voice('es' + k, 0.06, 1, 0.8, e.x, k === 'sonic' ? 1 : 2)
    if (!v) return
    if (k === 'sonic') { // worm's trumpet blast "BWAAMP"
      brass(v.o, v.t, 110 * vary(1), 0.35, 0.35, { nasal: true, end: 0.75 })
      hiss(v.o, { t: v.t, d: 0.3, v: 0.35, type: 'bandpass', f: 400, f2: 150, q: 1 })
    } else if (k === 'boss') {
      buzz(v.o, v.t, 0.2, 0.2, 55); tone(v.o, { type: 'sawtooth', f: 300, f2: 80, t: v.t, d: 0.25, v: 0.2 })
    } else { // spit: wet "ptoo"
      hiss(v.o, { t: v.t, d: 0.09, v: 0.35, type: 'bandpass', f: 1200, f2: 500, q: 3 })
      tone(v.o, { f: 500 * vary(2), f2: 180, t: v.t, d: 0.08, v: 0.25 })
    }
  },
  wave() { // factory horn: E power chord swelling
    const v = voice('wave', 1, 3, 2, null)
    if (!v) return
    for (const m of [40, 47, 52]) brass(v.o, v.t + 0.05, mtof(m), 1.5, 0.22, { scoop: 0.85, bright: 1800 })
    tone(v.o, { f: 120, f2: 40, t: v.t, d: 0.4, v: 0.7 })
    duck(0.3, 1)
  },
  clear() { // fanfare: E major arpeggio + held chord + cymbal
    const v = voice('clear', 1, 3, 2.2, null)
    if (!v) return
    ;[64, 68, 71].forEach((m, i) => brass(v.o, v.t + i * 0.11, mtof(m), 0.13, 0.2))
    for (const m of [64, 68, 71, 76]) brass(v.o, v.t + 0.33, mtof(m), 1.1, 0.13, { vib: 0.01 })
    hiss(v.o, { t: v.t + 0.33, d: 1.4, v: 0.2, type: 'highpass', f: 6000 })
    duck(0.5, 1.2)
  },
  boss() {
    const v = voice('bossIn', 2, 3, 2.6, null)
    if (!v) return
    roar(v.o, v.t + 0.2, 42, 1.8, 0.8, 1.6)
    brass(v.o, v.t, mtof(28), 1.8, 0.3, { bright: 900 })
    explosion(v.o, v.t, 1.2)
    duck(0.6, 1.5)
  },
  bossPhase() {
    const v = voice('bossPh', 0.5, 3, 2, null)
    if (!v) return
    roar(v.o, v.t, 50, 1.1, 0.75, 1.8)
    glass(v.o, v.t, 0.7, 5)
    bell(v.o, v.t, 150, 1.2, 0.3, [1, 1.47, 2.09, 2.56])
    duck(0.5, 1)
  },
  over() { // tape-stop death chord + low gong
    const v = voice('over', 2, 3, 3.5, null)
    if (!v) return
    const lp = filt('lowpass', 2500, 1)
    lp.frequency.setValueAtTime(2500, v.t); lp.frequency.exponentialRampToValueAtTime(150, v.t + 2.2)
    for (const m of [52, 55, 59, 64]) {
      const o = osc('sawtooth', mtof(m), v.t, 2.4); o.frequency.exponentialRampToValueAtTime(mtof(m) * 0.25, v.t + 2.2); o.connect(lp)
    }
    lp.connect(amp(v.t, 0.01, 2.4, 0.3)).connect(v.o)
    bell(v.o, v.t + 0.3, 98, 3, 0.4, [1, 2, 2.76, 4.1])
    tone(v.o, { f: 90, f2: 30, t: v.t, d: 0.8, v: 0.8 })
    duck(0.8, 2.5)
  },
}

// ---------- music: 16th-note lookahead sequencer, layers faded by intensity ----------
const BPM = { menu: 92, lobby: 120, break: 140, fight: 140, over: 70 }
const LEVEL = { drums: 0.7, bass: 0.4, riff: 0.26, lead: 0.16, pad: 0.18, boss: 0.4, amb: 0.5 }
const FIGHT_ROOT = [0, 0, -4, -2, 0, 0, -4, -5], FIGHT_Q = [3, 3, 4, 4, 3, 3, 4, 4] // Em Em C D Em Em C B
const BOSS_ROOT = [0, 0, 1, 0, 0, 0, 1, -6] // E phrygian + tritone
const CHILL_ROOT = [0, -4, 3, -2], CHILL_Q = [3, 4, 4, 4] // Em C G D
const MENU_ROOT = [0, -4, 5, -5], MENU_Q = [3, 4, 3, 4] // Em C Am B
const RIFF = [2, 0, 1, 1, 1, 0, 1, 0, 2, 0, 1, 1, 1, 0, 1, 1] // 2 open, 1 palm-muted chug
const ARP = [0, 1, 2, 3, 2, 1, 0, 1, 0, 1, 2, 3, 4, 3, 2, 1]
const THEME = [ // menu melody per bar: [step, midi, length in 16ths]
  [[0, 76, 4], [4, 79, 2], [6, 78, 2], [8, 76, 4], [12, 71, 4]],
  [[0, 72, 4], [4, 76, 4], [8, 79, 6], [14, 78, 2]],
  [[0, 81, 4], [4, 79, 2], [6, 76, 2], [8, 72, 4], [12, 76, 4]],
  [[0, 75, 6], [6, 78, 2], [8, 83, 8]],
]
const chord = (m, q) => [m, m + q, m + 7]

function targets(scene, i, boss) {
  if (scene === 'fight') return { drums: 1, bass: 1, riff: smooth(0.2, 0.45, i), lead: smooth(0.5, 0.75, i),
    pad: 0.6 * (1 - smooth(0.3, 0.6, i)), boss: boss ? 1 : 0, amb: 0.8 }
  if (scene === 'break' || scene === 'lobby') return { drums: 0.65, bass: 0.8, riff: 0, lead: 0.55, pad: 1, boss: 0, amb: 0.6 }
  if (scene === 'over') return { drums: 0, bass: 0.6, riff: 0, lead: 0.9, pad: 1, boss: 0, amb: 0.15 }
  return { drums: 0.6, bass: 0.9, riff: 0, lead: 1, pad: 1, boss: 0, amb: 0.25 } // menu
}
function mix() {
  const sig = want.scene + (want.intensity * 50 | 0) + want.boss
  if (A.m.mixed === sig) return // music() runs every frame; only touch automation on change
  A.m.mixed = sig
  const tg = targets(want.scene, want.intensity, want.boss), m = A.m, t = now()
  for (const k in tg) {
    if (Math.abs((m.tg[k] ?? -1) - tg[k]) < 0.02) continue
    if (tg[k] >= 0.02) m.alive[k] = Infinity
    else if (!(m.tg[k] < 0.02)) m.alive[k] = t + 2.5 // keep scheduling notes while the layer fades out
    m.tg[k] = tg[k]
    A.layer[k].gain.setTargetAtTime(tg[k] * LEVEL[k], t, k === 'boss' ? 0.3 : 0.7)
  }
}
const on = (layer, t) => t < (A.m.alive[layer] ?? 0)

function pump(until) {
  if (!live()) return
  const m = A.m, t = now()
  if (m.next < t) m.next = t + 0.03 // first run, or the tab was throttled: resync instead of bursting
  const end = until ?? t + 0.2
  while (m.next < end) { step(m.next); m.next += 15 / m.bpm }
}
function step(t) {
  const m = A.m
  if (m.step % 4 === 0 && m.scene !== want.scene) { // scene changes land on a beat
    m.scene = want.scene; m.bpm = BPM[m.scene] ?? 120; m.step = 0; m.bar = 0
    A.delay.delayTime.setTargetAtTime(45 / m.bpm, t, 0.05)
  }
  ;({ fight, break: chill, lobby: chill, menu, over })[m.scene]?.(t, m.step, m.bar)
  if (m.scene !== 'over' && m.scene !== 'menu' && Math.random() < 15 / m.bpm / 6) distant(t) // ambience event every ~6 s
  if (++m.step === 16) { m.step = 0; m.bar++ }
}

// instruments (write into music layers)
function kick(t, v) {
  tone(A.layer.drums, { f: 150, f2: 45, sw: 0.1, t, d: 0.35, v: 0.9 * v })
  tone(A.layer.drums, { type: 'triangle', f: 320, f2: 70, sw: 0.04, t, d: 0.06, v: 0.35 * v })
}
function snare(t, v, big = false) {
  hiss(A.layer.drums, { t, d: big ? 0.45 : 0.18, v: 0.5 * v, type: 'highpass', f: 1300 })
  tone(A.layer.drums, { type: 'triangle', f: 210, f2: 160, t, d: 0.1, v: 0.35 * v })
}
function hat(t, v, open = false) { hiss(A.layer.drums, { t, d: open ? 0.25 : 0.04, v: 0.16 * v, type: 'highpass', f: 8000 }) }
function crash(t) { hiss(A.layer.drums, { t, d: 1.6, v: 0.22, a: 0.005, type: 'highpass', f: 4500 }) }
function clank(t, v) { bell(A.layer.drums, t, pick([523, 587, 659, 466]), 0.3, 0.09 * v, [1, 1.47, 2.09, 2.56]) }
function tom(t, v) {
  tone(A.layer.boss, { f: 150, f2: 75, t, d: 0.3, v: 0.6 * v })
  hiss(A.layer.boss, { t, d: 0.05, v: 0.2 * v, type: 'lowpass', f: 1500 })
}
function bassNote(t, m, d, v = 1) {
  const f = mtof(m), lp = filt('lowpass', 1400, 2)
  lp.frequency.setValueAtTime(1400, t); lp.frequency.exponentialRampToValueAtTime(260, t + Math.min(d, 0.3))
  osc('sawtooth', f, t, d).connect(lp)
  osc('square', f / 2, t, d).connect(gainNode(0.5, lp))
  lp.connect(amp(t, 0.005, d, 0.5 * v)).connect(A.layer.bass)
}
function riff(t, m, open) {
  const d = open ? 0.28 : 0.09, lp = filt('lowpass', open ? 2600 : 750, 1.2)
  for (const n of open ? [0, 7, 12] : [0, 7]) { const o = osc('sawtooth', mtof(m + n), t, d); o.detune.value = R(-6, 6); o.connect(lp) }
  lp.connect(amp(t, 0.003, d, open ? 0.5 : 0.4)).connect(A.riffIn)
}
function lead(t, m, d, v, vib = false) {
  const f = mtof(m), lp = filt('lowpass', 3000, 1)
  const a = osc('square', f, t, d), b = osc('sawtooth', f, t, d); b.detune.value = 7
  if (vib) { const lg = gainNode(f * 0.006); osc('sine', 5.5, t, d).connect(lg); lg.connect(a.frequency); lg.connect(b.frequency) }
  a.connect(lp); b.connect(lp)
  lp.connect(amp(t, 0.005, d, 0.3 * v)).connect(A.layer.lead)
}
function pad(t, notes, d, v = 1) {
  const lp = filt('lowpass', 1100, 0.5), g = A.ctx.createGain()
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16 * v, t + d * 0.3); g.gain.linearRampToValueAtTime(0, t + d * 1.08)
  for (const n of notes) for (const det of [-8, 8]) { const o = osc('sawtooth', mtof(n), t, d * 1.1); o.detune.value = det; o.connect(lp) }
  lp.connect(g).connect(A.layer.pad)
}
function distant(t) { // far-off factory noises on the ambience bus
  if (Math.random() < 0.6) bell(A.layer.amb, t, R(120, 260), 1.2, 0.05, [1, 1.47, 2.09, 2.56, 3.2])
  else hiss(A.layer.amb, { t, d: 1.2, v: 0.05, a: 0.1, type: 'bandpass', f: 3000, q: 1.5 })
}

function fight(t, s, bar) {
  const i = want.intensity, boss = want.boss, ph = bar % 4, b8 = bar % 8
  const r = (boss ? BOSS_ROOT : FIGHT_ROOT)[b8], q = boss ? 3 : FIGHT_Q[b8], beat = 60 / A.m.bpm
  if (on('drums', t)) {
    if (s % 4 === 0 || (i > 0.85 && (s === 3 || s === 11)) || (i > 0.65 && ph === 3 && s >= 14)) kick(t, s % 4 ? 0.7 : 1)
    if (s === 4 || s === 12) snare(t, 1)
    else if (ph === 3 && i > 0.4 && s >= 13) snare(t, 0.4 + (s - 13) * 0.2)
    if (s % 2 === 0) hat(t, s % 4 ? 0.7 : 1); else if (i > 0.5) hat(t, 0.35)
    if (s === 14 && i > 0.3) hat(t, 0.6, true)
    if ((s === 6 || s === 14) && i > 0.35) clank(t, 0.7)
    if (s === 0 && ph === 0 && (i > 0.6 || boss)) crash(t)
  }
  const gallop = boss ? s % 4 !== 1 : s % 2 === 0
  if (on('bass', t) && gallop && (i > 0.15 || s % 4 === 0)) bassNote(t, 40 + r + (s === 6 || s === 14 ? 12 : 0), 0.12, s % 4 ? 0.75 : 1)
  if (on('riff', t)) {
    let k = RIFF[s], m = 40 + r
    if (ph === 3 && s >= 12) { k = 2; m += s - 11 } // chromatic climb into the next phrase
    if (k) riff(t, m, k === 2)
  }
  if (on('lead', t)) lead(t, 64 + r + [0, q, 7, 12, 12 + q][ARP[s]], 0.11, s % 4 ? 0.6 : 1)
  if (on('pad', t) && s === 0) pad(t, chord(52 + r, q), beat * 4)
  if (on('boss', t)) {
    if (s === 0 || s === 10) { // low brass stabs: root + tritone
      brass(A.layer.boss, t, mtof(40 + r), 0.3, 0.3, { bright: 1500 })
      brass(A.layer.boss, t, mtof(46 + r), 0.3, 0.22, { bright: 1500 })
    }
    if (bar % 2 && s >= 12) tom(t, 1 - (s - 12) * 0.15)
    if (s === 0) tone(A.layer.boss, { f: 82, f2: 41, t, d: 0.5, v: 0.6 })
  }
}
function chill(t, s, bar) { // lobby & break: half-time groove, same key, room to breathe
  const r = CHILL_ROOT[bar % 4], q = CHILL_Q[bar % 4], len = 240 / A.m.bpm
  if (on('drums', t)) {
    if (s === 0 || s === 10) kick(t, 0.8)
    if (s === 8) snare(t, 0.7)
    if (s % 2 === 0) hat(t, 0.45)
    if (s === 14 && bar % 2) clank(t, 0.5)
  }
  if (on('bass', t) && s === 0) bassNote(t, 40 + r, len * 0.55, 0.8)
  if (on('bass', t) && s === 10) bassNote(t, 40 + r, len * 0.3, 0.6)
  if (on('pad', t) && s === 0) pad(t, chord(52 + r, q), len)
  if (on('lead', t) && s % 4 === 2) lead(t, 76 + r + [0, q, 7, 12][s >> 2], 0.18, 0.45)
}
function menu(t, s, bar) {
  const b = bar % 4, r = MENU_ROOT[b], q = MENU_Q[b], sd = 15 / A.m.bpm, len = sd * 16
  if (on('drums', t)) {
    if (s === 0 || s === 10 || (s === 7 && bar % 2)) kick(t, 0.8)
    if (s === 8) snare(t, 0.8, true)
    if (s % 2 === 0) hat(t, 0.3)
    if (s === 14) clank(t, 0.4)
  }
  if (on('bass', t) && s === 0) bassNote(t, 40 + r, len * 0.45)
  if (on('bass', t) && s === 10) bassNote(t, 40 + r, len * 0.3, 0.7)
  if (on('pad', t) && s === 0) pad(t, chord(52 + r, q), len)
  if (on('lead', t) && bar >= 4) for (const [st, m, n] of THEME[b]) if (st === s) lead(t, m, n * sd * 0.95, 0.9, true)
}
function over(t, s, bar) {
  const b = bar % 4, r = MENU_ROOT[b], q = MENU_Q[b], len = 240 / A.m.bpm
  if (s !== 0) return
  if (on('pad', t)) pad(t, chord(52 + r, q), len, 2.2)
  if (on('bass', t)) bassNote(t, 40 + r, len * 0.9, 0.6)
  if (on('lead', t)) bell(A.layer.lead, t, mtof([83, 79, 76, 75][b]), len * 0.6, 0.25, [1, 2, 3.01])
}

// ---------- public API (every entry point is a safe no-op when audio is unavailable) ----------
// Automated test browsers (and ?mute) never make sound.
const silent = globalThis.navigator?.webdriver || /[?&]mute\b/.test(globalThis.location?.search || '')

export function unlock() {
  if (silent) return
  try {
    if (!A) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext
      if (!AC) return
      build(new AC({ latencyHint: 'interactive' }))
      setInterval(() => { try { pump() } catch (err) { console.warn('audio', err) } }, 25)
      mix()
    }
    if (A.ctx.state !== 'running') A.ctx.resume?.()?.catch?.(() => {})
  } catch (err) { A = null; console.warn('audio unavailable', err) }
}

export function play(events) {
  if (!events?.length || !live()) return
  for (const e of events) {
    if (!e) continue
    if (e.id != null) { // drop duplicates (guest may receive the same event twice); ids restart on a new game
      if (e.id <= A.lastId && A.lastId - e.id < 500) continue
      A.lastId = e.id
    }
    try { SFX[e.type]?.(e) } catch (err) { console.warn('audio', e.type, err) } // sound must never break the game
  }
}

export function ui(kind) {
  if (kind !== 'hover') unlock() // hover is not a user activation; never create the context from it
  if (!live()) return
  try {
    const v = voice('ui' + kind, kind === 'hover' ? 0.05 : 0.03, 1, 0.8, null)
    if (!v) return
    const { o, t } = v
    if (kind === 'hover') tone(o, { f: 2600, t, d: 0.025, v: 0.05 })
    else if (kind === 'click') { tone(o, { f: 1800, f2: 1200, t, d: 0.035, v: 0.2 }); hiss(o, { t, d: 0.015, v: 0.15, type: 'highpass', f: 4000 }) }
    else if (kind === 'ready') { tone(o, { type: 'square', f: mtof(76), t, d: 0.09, v: 0.1 }); tone(o, { type: 'square', f: mtof(83), t: t + 0.09, d: 0.18, v: 0.1 }) }
    else if (kind === 'start') {
      hiss(o, { t, d: 0.5, v: 0.3, a: 0.3, type: 'bandpass', f: 400, f2: 4000, q: 1.5 })
      for (const m of [52, 59, 64]) brass(o, t + 0.35, mtof(m), 0.6, 0.15)
      tone(o, { f: 120, f2: 40, t: t + 0.35, d: 0.4, v: 0.6 })
    } else if (kind === 'error') { tone(o, { type: 'square', f: 220, t, d: 0.09, v: 0.1 }); tone(o, { type: 'square', f: 180, t: t + 0.12, d: 0.16, v: 0.1 }) }
    else if (kind === 'join') [79, 84, 88].forEach((m, i) => bell(o, t + i * 0.08, mtof(m), 0.5, 0.12, [1, 2, 3]))
    else tone(o, { f: 1500, t, d: 0.04, v: 0.12 })
  } catch (err) { console.warn('audio ui', err) }
}

export function music(state) {
  if (!state) return
  want.scene = BPM[state.scene] ? state.scene : 'menu'
  want.intensity = clamp(+state.intensity || 0)
  want.boss = !!state.boss
  if (A) try { mix() } catch (err) { console.warn('audio music', err) }
}

export function setVolume(kind, v) {
  if (!(kind in vol)) return
  vol[kind] = clamp(+v || 0)
  try { globalThis.localStorage?.setItem(STORE, JSON.stringify(vol)) } catch {}
  const node = A && { master: A.master, music: A.musicVol, sfx: A.sfxVol }[kind]
  node?.gain.setTargetAtTime(vol[kind] ** 2, now(), 0.03) // squared: perceptual taper
}

export function getVolume(kind) { return vol[kind] }

// ---------- test hooks (not part of the game API) ----------
export function _stats() { return A && { ...A.stats, voices: A.voices.length, state: A.ctx.state } }

// Render a script offline: script({at(t), pump(t)}) calls play/music/ui after at(t); resolves to the AudioBuffer.
export async function _offline(seconds, script, rate = 44100) {
  const prev = A, prevWant = { ...want }
  const oc = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate)
  build(oc)
  A.simT = 0
  const state = A
  try {
    script({ at: t => { state.simT = t }, pump: t => { state.simT = t; mix(); pump(t + 0.2) } })
  } finally { A = prev; want = prevWant }
  const buf = await oc.startRendering()
  buf.stats = { ...state.stats }
  return buf
}
