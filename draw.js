// draw.js — Tough Blokes v2 renderer (Canvas 2D). API: see CONTRACT.md "draw.js API".
// Layers: painted map → persistent decals → zones/telegraphs → shadows → y-sorted players/enemies/barrels →
// projectiles → particles → light map + coloured glows → in-world UI → floating labels → screen flash.
import * as S from './sprites.js'

const { INK, rgba, glow, puff } = S
const TAU = Math.PI * 2
const TEAM = ['#ffb52e', '#3fd0ff']
const FEET = 14 // player feet sit this far below the collision centre
const DS = 0.75 // decal bitmap pixels per world unit (reduced: the world is 2048×1152)
const HUD = 84 // CSS px of the canvas top covered by the DOM HUD; the camera frames the band below it
const MAP_KEYS = ['beach', 'office', 'jungle', 'space', 'forest', 'city', 'desert', 'snow', 'square', 'west']

let W = 1280, H = 720, gates = [], REVIVE = 1.5, maps = null
let EL = ['#66e5ff', '#ff7a3c', '#ffe13c', '#a6f54a', '#a98bff', '#ff6fd8']
let cv, ctx, cw = 0, ch = 0, dpr = 1, scale = 1, ox = 0, oy = 0 // screen(CSS px) = world * scale + (ox, oy)
let viewL = 0, viewT = 0, viewR = 1280, viewB = 720 // world rect visible below the HUD (last frame)
const cam = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, on: false } // z = log(scale)
let REACT = {}
let AFF = [], FILLS = [], resOf = null, LASER = new Set() // engine v4 data: elite affixes, resistances, laser-sight upgrade ids
let curPs = [] // players of the frame being drawn (fx() looks up secondary weapons)
let uiK = 1 // in-world UI size boost when zoomed out (labels stay readable)
const k2 = (a, b) => (Math.random() < 0.5 ? a : b) // reaction key → [elemA, elemB] (from engine `reactions`)
let decalC, decalG, vignC, lightC, lightG
let t = 0, readyP, decalClock = 0, lastMap = -1
export const portraits = S.portraits

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const rnd = (a, b) => a + Math.random() * (b - a)
const col = e => EL[e] || '#ffffff'
const font = px => `${px}px "TB Bangers", Bangers, Impact, sans-serif`
const bfont = px => `800 ${px}px "TB Barlow", "Barlow Condensed", sans-serif`

// ============================================================ setup
// The canvas's CSS box (owned by the page) is the viewport; the 16:9 world is letterboxed inside it.
export function init(canvas) {
  cv = canvas
  ctx = cv.getContext('2d')
  addEventListener('resize', resize)
  resize()
  return ready()
}

export function ready() {
  return (readyP ??= boot())
}

async function boot() {
  let radii
  try {
    const E = await import('./engine.mjs')
    W = +E.W || W
    H = +E.H || H
    if (Array.isArray(E.gates)) gates = E.gates
    if (Array.isArray(E.elements)) EL = E.elements.map((e, i) => e?.color ?? e?.[4] ?? EL[i])
    if (+E.REVIVE_TIME) REVIVE = +E.REVIVE_TIME
    radii = E.enemyTypes
    for (const r of E.reactions || []) if (r && Number.isInteger(r.a) && Number.isInteger(r.b)) REACT[r.key] = [r.a, r.b]
    if (Array.isArray(E.affixes)) AFF = E.affixes
    if (Array.isArray(E.fills)) FILLS = E.fills
    if (typeof E.resOf === 'function') resOf = E.resOf
    if (Array.isArray(E.upgrades)) LASER = new Set(E.upgrades.filter(u => /laser/i.test(u?.key || '')).map(u => u.id))
  } catch (err) { console.warn('draw.js: engine.mjs not available', err) }
  try {
    const M = await import('./maps.js')
    if (Array.isArray(M.maps) && M.maps.length) maps = M.maps
    if (!gates.length && Array.isArray(M.layout?.gates)) gates = M.layout.gates.map(g => ({ ...g, x: g.x * W / 1280, y: g.y * H / 720 }))
  } catch { /* maps.js optional: fall back to the known keys */ }
  await Promise.all([fonts(), S.prepare(radii)])
  for (let i = 0; i < 2; i++) document.querySelectorAll('.face' + i).forEach(n => { if (portraits[i]) n.src = portraits[i] })
  dispatchEvent(new CustomEvent('tb-portraits'))
}

async function fonts() {
  const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
  const ext = 'U+0100-024F,U+0259,U+1E00-1EFF,U+2020,U+20A0-20AB,U+20AD-20CF,U+2113,U+2C60-2C7F,U+A720-A7FF'
  const list = [
    ['TB Bangers', 'bangers-latin-400-normal.woff2', latin, '400'],
    ['TB Bangers', 'bangers-latin-ext-400-normal.woff2', ext, '400'],
    ['TB Barlow', 'barlow-condensed-latin-800-normal.woff2', latin, '800'],
    ['TB Barlow', 'barlow-condensed-latin-ext-800-normal.woff2', ext, '800'],
  ]
  await Promise.all(list.map(([fam, file, range, weight]) => {
    try {
      return new FontFace(fam, `url(${S.asset(file)})`, { unicodeRange: range, weight }).load().then(f => document.fonts.add(f)).catch(() => {})
    } catch { return null }
  }))
}

function resize() {
  if (!cv) return
  const r = cv.getBoundingClientRect()
  cw = r.width
  ch = r.height
  dpr = Math.min(window.devicePixelRatio || 1, 3)
  if (!cw || !ch) return
  cv.width = Math.round(cw * dpr)
  cv.height = Math.round(ch * dpr)
}

// Uses the camera of the last drawn frame (screen shake excluded).
export function toWorld(clientX, clientY) {
  if (!cv) return { x: clientX, y: clientY }
  const r = cv.getBoundingClientRect()
  return { x: (clientX - r.left - ox) / scale, y: (clientY - r.top - oy) / scale }
}

// ============================================================ camera
// Solo/online (view.me ≥ 0): follow your own bloke at a fixed zoom (~VIEW_W×VIEW_H world units, ×p.view for the optics
// upgrade) with a slight look-ahead along the aim. Couch co-op (me = -1): frame every present player.
// Critically damped; never shows past the map; invalid targets (NaN, missing player) hold the last good camera.
const VIEW_W = 1100, VIEW_H = 620
const ok = p => p && !p.off && Number.isFinite(p.x) && Number.isFinite(p.y)
function camera(s, dt, me) {
  const top = Math.min(HUD, ch * 0.2), bw = cw, bh = ch - top
  const ps = Array.isArray(s.ps) ? s.ps : [], own = me >= 0 ? ps[me] : null
  const minS = Math.min(bw / W, bh / H)
  let tx, ty, sT, maxS
  if (own && !ok(own) && !own.off) return place(top, bw, bh, minS) // bad own data: hold the last good camera
  if (ok(own)) {
    const v = clamp(+own.view || 1, 1, 3), a = Number.isFinite(own.a) ? own.a : 0
    maxS = sT = Math.max(minS, Math.min(bw / (VIEW_W * v), bh / (VIEW_H * v)))
    tx = own.x + Math.cos(a) * 70
    ty = own.y - 20 + Math.sin(a) * 45
  } else {
    maxS = Math.max(minS, Math.min(bw / VIEW_W, bh / VIEW_H))
    const live = ps.filter(ok)
    let x0 = W / 2, x1 = W / 2, y0 = H / 2, y1 = H / 2
    if (live.length) {
      x0 = y0 = Infinity; x1 = y1 = -Infinity
      for (const p of live) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y) }
    } else if (cam.on) return place(top, bw, bh, minS)
    const padX = 300, padTop = 170, padBot = 150 // room to see what's coming; top pad covers heads + tags
    sT = clamp(Math.min(bw / (x1 - x0 + padX * 2), bh / (y1 - y0 + padTop + padBot)), minS, maxS)
    tx = (x0 + x1) / 2; ty = (y0 + y1) / 2 + (padBot - padTop) / 2
  }
  const tz = Math.log(sT)
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return place(top, bw, bh, minS)
  if (!cam.on || dt <= 0) Object.assign(cam, { x: tx, y: ty, z: tz, vx: 0, vy: 0, vz: 0, on: true })
  else {
    const spring = (k, v, target, w) => { cam[v] += ((target - cam[k]) * w * w - 2 * w * cam[v]) * dt; cam[k] += cam[v] * dt }
    spring('z', 'vz', tz, 3.2)
    spring('x', 'vx', tx, 6)
    spring('y', 'vy', ty, 6)
  }
  cam.z = clamp(cam.z, Math.log(minS), Math.log(maxS))
  place(top, bw, bh, minS)
}
const good = { x: 0, y: 0, z: 0 } // last finite camera
function place(top, bw, bh, minS) {
  if (![cam.x, cam.y, cam.z, cam.vx, cam.vy, cam.vz].every(Number.isFinite)) Object.assign(cam, good, { vx: 0, vy: 0, vz: 0 })
  if (!cam.on) Object.assign(cam, { x: W / 2, y: H / 2, z: Math.log(minS), on: true })
  scale = Math.exp(cam.z)
  const hw = bw / 2 / scale, hh = bh / 2 / scale
  const cx = hw * 2 >= W ? W / 2 : clamp(cam.x, hw, W - hw), cy = hh * 2 >= H ? H / 2 : clamp(cam.y, hh, H - hh)
  if (cx !== cam.x) { cam.x = cx; cam.vx = 0 }
  if (cy !== cam.y) { cam.y = cy; cam.vy = 0 }
  good.x = cam.x; good.y = cam.y; good.z = cam.z
  ox = bw / 2 - cx * scale
  oy = top + bh / 2 - cy * scale
  uiK = clamp(Math.min(bw / VIEW_W, bh / VIEW_H) / scale, 1, 2) ** 0.6
  viewL = -ox / scale; viewR = (cw - ox) / scale; viewT = (top - oy) / scale; viewB = (ch - oy) / scale
}

// ============================================================ map + static layers
const mapImgs = new Map()
function mapInfo(i) {
  const m = maps?.[i] ?? maps?.[0]
  const src = m?.img || `./maps/${MAP_KEYS[i] || 'space'}.jpg`
  let im = mapImgs.get(src)
  if (!im) {
    im = new Image()
    im.onerror = () => { if (!src.endsWith('space.jpg')) im.src = new URL('./maps/space.jpg', import.meta.url).href }
    im.src = new URL(src, import.meta.url).href
    mapImgs.set(src, im)
  }
  return { im, tint: m?.tint || '#8fb0ff' }
}

function buildStatic() {
  decalC = S.canvas(W * DS, H * DS)
  decalG = decalC.getContext('2d')
  decalG.scale(DS, DS)
  vignC = S.canvas(320, 180) // screen-space vignette, stretched over the canvas
  const g = vignC.getContext('2d'), gr = g.createRadialGradient(160, 90, 50, 160, 90, 205)
  gr.addColorStop(0, 'rgba(10,4,20,0)')
  gr.addColorStop(1, 'rgba(10,4,20,.42)')
  g.fillStyle = gr
  g.fillRect(0, 0, 320, 180)
  lightC = S.canvas(W / 4, H / 4)
  lightG = lightC.getContext('2d')
}

// ============================================================ particles, lights, texts, decals
const MAXP = 520, P = []
let pi = 0
for (let i = 0; i < MAXP; i++) P.push({ k: 0, life: 0 })
const K = { SPARK: 1, EMBER: 2, SMOKE: 3, SHARD: 4, GIB: 5, CASING: 6, RING: 7, DROP: 8, FIRE: 9, DUST: 10, STAR: 11, SNOW: 12, SWIRL: 13, CHUNK: 14 }
const ADD = new Set([K.SPARK, K.EMBER, K.STAR, K.SNOW, K.SWIRL])

function part(k, x, y, o = {}) {
  const p = P[pi]
  pi = (pi + 1) % MAXP
  p.k = k; p.x = x; p.y = y; p.z = o.z || 0
  p.vx = o.vx || 0; p.vy = o.vy || 0; p.vz = o.vz || 0
  p.life = p.max = o.life || 0.5
  p.s = o.s || 3; p.c = o.c || '#fff'; p.rot = o.rot ?? Math.random() * TAU; p.vr = o.vr || 0
  p.drag = o.drag ?? 3; p.g = o.g || 0; p.landed = false; p.tx = o.tx; p.ty = o.ty
  return p
}
function burst(k, x, y, n, sp, o = {}) {
  for (let i = 0; i < n; i++) {
    const a = o.dir !== undefined ? o.dir + (Math.random() - 0.5) * (o.spread ?? 1) : Math.random() * TAU
    const v = sp * (0.4 + Math.random() * 0.8)
    part(k, x, y, { ...o, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: (o.life || 0.5) * (0.6 + Math.random() * 0.6), rot: a })
  }
}

const LIGHTS = []
function light(x, y, r, c, life = 0.15, i = 1) {
  if (LIGHTS.length > 60) LIGHTS.shift()
  LIGHTS.push({ x, y, r, c, life, max: life, i })
}

const TEXTS = []
function text(str, x, y, o = {}) {
  if (o.merge) {
    const old = TEXTS.find(q => q.base === str && q.max - q.life < 0.9 && Math.hypot(q.x - x, q.y - y) < 160)
    if (old) { old.n++; old.str = `${str} ×${old.n}`; old.life = old.max; return }
  }
  if (TEXTS.length > 45) {
    const k = TEXTS.findIndex(q => q.small)
    TEXTS.splice(k < 0 ? 0 : k, 1)
  }
  TEXTS.push({ str, base: str, n: 1, x, y, life: o.life || 1.4, max: o.life || 1.4, size: o.size || 30, c: o.c || '#fff', c2: o.c2, small: !!o.small, rot: o.rot ?? (Math.random() - 0.5) * 0.12, tag: o.tag })
}

const BEAMS = [], ARCS = []
let shake = 0, flashA = 0, flashC = '#fff', stop = 0, alarm = 0
// Screen-wide intensity of shake, full-screen flashes and hit-stop (user: v3 was too harsh/epileptic → 20 %).
const CALM = 0.2
const gateFlash = new Map()
const ghosts = [[], []], fall = [{ v: 0, p: 0 }, { v: 0, p: 0 }], muzzle = [null, null], lastHurt = [0, 0]
const muzzle2 = [null, null], altT = [0, 0], altA = [-2.3, -2.3] // secondary weapon (v4 `w2`): muzzle, fire anim, mount angle
// blast fills (v4 `p.fill`): index into engine `fills` → its element (-1 = cluster/sticky: gold)
const fillE = f => (FILLS[f]?.e >= 0 ? FILLS[f].e : undefined)
const fillCol = f => (fillE(f) !== undefined ? col(fillE(f)) : FILLS[f] ? '#ffcb3d' : null)
const onScreen = (x, y, pad) => x > viewL - pad && x < viewR + pad && y > viewT - pad && y < viewB + pad
const under = m => !!m.under
const track = new Map() // per-enemy anim phase
const bmeta = new Map() // per-bullet spawn info

function kick(a) { shake = Math.min(1, shake + a) }

function scorch(x, y, r) {
  if (!decalG) return
  const g = decalG, gr = g.createRadialGradient(x, y, 0, x, y, r)
  gr.addColorStop(0, 'rgba(10,5,6,.42)')
  gr.addColorStop(0.6, 'rgba(20,10,10,.2)')
  gr.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = gr
  g.beginPath()
  for (let k = 0; k <= 16; k++) {
    const a = (k / 16) * TAU, rr = r * (k % 2 ? 0.75 : 1.05) * rnd(0.85, 1.1)
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
  }
  g.fill()
}
function splat(x, y, r, c, a = Math.random() * TAU) {
  if (!decalG) return
  const g = decalG
  g.fillStyle = c
  g.beginPath()
  g.ellipse(x, y, r, r * 0.7, a, 0, TAU)
  g.fill()
  for (let k = 0; k < 6; k++) {
    const d = r * rnd(0.8, 2.2), b = a + rnd(-0.7, 0.7)
    g.beginPath()
    g.arc(x + Math.cos(b) * d, y + Math.sin(b) * d, r * rnd(0.12, 0.3), 0, TAU)
    g.fill()
  }
}
function stain(x, y, r, c) {
  if (!decalG) return
  const gr = decalG.createRadialGradient(x, y, 0, x, y, r)
  gr.addColorStop(0, c)
  gr.addColorStop(1, 'rgba(0,0,0,0)')
  decalG.fillStyle = gr
  decalG.fillRect(x - r, y - r, r * 2, r * 2)
}

// element particle languages
function elemBurst(e, x, y, n, sp = 160) {
  const c = col(e)
  switch (e) {
    case 0: // ice: shards + frost dust
      burst(K.SHARD, x, y, n, sp, { c: '#dff9ff', s: 4, vz: 90, g: 300, life: 0.8, vr: 8 })
      burst(K.SNOW, x, y, n, sp * 0.6, { c, s: 2, life: 0.6 })
      break
    case 1: // fire: rising embers + flame puffs
      burst(K.EMBER, x, y, n, sp * 0.7, { c, s: 2.5, vz: 60, life: 0.9, drag: 2 })
      burst(K.FIRE, x, y, Math.ceil(n / 3), sp * 0.3, { c, s: 7, life: 0.4 })
      break
    case 2: // electricity: sparks + little arcs
      burst(K.SPARK, x, y, n, sp * 1.6, { c, s: 1.6, life: 0.3, drag: 5 })
      for (let k = 0; k < Math.min(3, n / 3); k++) {
        const a = Math.random() * TAU, d = rnd(20, 50)
        ARCS.push({ x, y, tx: x + Math.cos(a) * d, ty: y + Math.sin(a) * d, life: 0.12, max: 0.12, c })
      }
      break
    case 3: // acid: drips
      burst(K.DROP, x, y, n, sp * 0.8, { c, s: 3, vz: 80, g: 400, life: 0.7 })
      break
    case 4: // gravity: inward swirl
      for (let k = 0; k < n; k++) {
        const a = Math.random() * TAU, d = rnd(20, 45)
        part(K.SWIRL, x + Math.cos(a) * d, y + Math.sin(a) * d, { c, s: 2.5, life: 0.5, tx: x, ty: y })
      }
      break
    case 5: // crystal: faceted shards
      burst(K.SHARD, x, y, n, sp, { c, s: 5, vz: 110, g: 320, life: 0.9, vr: 10 })
      burst(K.SPARK, x, y, Math.ceil(n / 2), sp, { c: '#fff', s: 1.4, life: 0.25 })
      break
    default:
      burst(K.SPARK, x, y, n, sp, { c, s: 1.5, life: 0.3 })
  }
}

// ============================================================ events
let lastId = -1
export function fx(events) {
  if (!Array.isArray(events)) return
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (typeof ev.id === 'number') {
      if (ev.id <= lastId && lastId - ev.id < 400) continue
      lastId = ev.id
    }
    try { FX[ev.type]?.(ev) } catch (err) { console.warn('fx', ev.type, err) }
  }
}

// weapon ids: 0 pistol, 1 smg, 2 minigun, 3 plasma, 4 grenade, 5 rocket
const FX = {
  shot(ev) {
    const P = curPs.find(q => (q.i ?? 0) === ev.p), alt = ev.sec ?? (P && P.w2 >= 0 && ev.w === P.w2 && ev.w !== P.w)
    if (alt) altT[ev.p] = 0.35
    const m = (alt ? muzzle2[ev.p] : muzzle[ev.p]) || { x: ev.x, y: ev.y - 14 }, a = ev.a ?? 0, c = col(ev.e), w = ev.w | 0
    const x = m.x, y = m.y, big = w >= 4, energy = w === 3
    part(K.STAR, x, y, { c: energy ? c : '#fff3c4', s: big ? 15 : w === 2 ? 8 : 10, life: w === 2 ? 0.04 : 0.06, rot: a })
    light(x, y, big ? 150 : 80, energy ? c : '#ffc070', 0.08, big ? 1 : 0.6)
    burst(K.SPARK, x, y, big ? 8 : 3, big ? 420 : 280, { dir: a, spread: big ? 0.8 : 0.35, c: energy ? c : '#ffd27a', s: 1.4, life: 0.14, drag: 6 })
    if (w <= 2) { // brass casings out of the ejection port
      const side = a + (Math.cos(a) >= 0 ? -Math.PI / 2 : Math.PI / 2)
      part(K.CASING, ev.x ?? x, (ev.y ?? y) - 14, { vx: Math.cos(side) * rnd(50, 110), vy: Math.sin(side) * rnd(20, 60), vz: rnd(90, 150), g: 520, drag: 1.2, c: '#d9a640', s: w === 2 ? 2.2 : 2.6, life: 1.4, vr: rnd(-20, 20) })
    }
    if (w === 5) { // rocket back-blast
      burst(K.SMOKE, x - Math.cos(a) * 40, y - Math.sin(a) * 40, 6, 90, { dir: a + Math.PI, spread: 0.9, c: '#a09aa6', s: 9, life: 0.9, drag: 2 })
      burst(K.FIRE, x - Math.cos(a) * 36, y - Math.sin(a) * 36, 3, 80, { dir: a + Math.PI, spread: 0.6, c: '#ff8a2a', s: 6, life: 0.25 })
    } else if (w === 4) burst(K.SMOKE, x, y, 3, 60, { dir: a, spread: 1, c: '#8e8a96', s: 6, life: 0.6, drag: 3 })
    if (energy) burst(K.SNOW, x, y, 5, 90, { c, s: 2, life: 0.3 })
    else burst(K.SPARK, x, y, 2, 220, { dir: a, spread: 0.5, c, s: 1.8, life: 0.12, drag: 6 }) // element tint (alternates with e2)
    kick(w === 5 ? 0.22 : w === 4 ? 0.1 : w === 3 ? 0.08 : w === 2 ? 0.012 : 0.03)
  },
  hit(ev) {
    const c = col(ev.e), n = ev.heavy ? 8 : 4
    elemBurst(ev.e, ev.x, ev.y, n, ev.heavy ? 200 : 140)
    burst(K.CHUNK, ev.x, ev.y, ev.heavy ? 3 : 1, 120, { c: S.BUG.base, s: 2.4, vz: 80, g: 400, life: 0.6, vr: 12 })
    if (ev.heavy) { light(ev.x, ev.y, 70, c, 0.08, 0.8); kick(0.05) }
    if (ev.dmg >= 1) { // merged: hits landing close together in a short window add up in one small number
      const y = ev.y - 16, old = TEXTS.find(q => q.dmg !== undefined && q.max - q.life < 0.3 && Math.abs(q.x - ev.x) < 34 && Math.abs(q.y - y) < 34)
      if (old) {
        old.dmg += ev.dmg; old.crit ||= !!ev.crit
        old.str = Math.round(old.dmg) + (old.crit ? '!' : ''); old.c = old.crit ? '#ffe14d' : '#ffffff'; old.size = old.crit ? 13 : 11
        old.life = old.max
      } else {
        text(Math.round(ev.dmg) + (ev.crit ? '!' : ''), ev.x + rnd(-6, 6), y, { size: ev.crit ? 13 : 11, c: ev.crit ? '#ffe14d' : '#ffffff', life: 0.5, small: true, rot: 0 })
        TEXTS[TEXTS.length - 1].dmg = ev.dmg; TEXTS[TEXTS.length - 1].crit = !!ev.crit
      }
    }
  },
  beam(ev) {
    BEAMS.push({ p: ev.p, e: ev.e, x: ev.x, y: ev.y, tx: ev.tx, ty: ev.ty, life: 0.12, max: 0.12 })
    burst(K.SPARK, ev.tx, ev.ty, 4, 200, { c: col(ev.e), s: 1.6, life: 0.25 })
    light(ev.tx, ev.ty, 90, col(ev.e), 0.1, 0.8)
    kick(0.06)
  },
  arc(ev) {
    ARCS.push({ x: ev.x, y: ev.y, tx: ev.tx, ty: ev.ty, life: 0.16, max: 0.16, c: col(ev.e ?? 2) })
    light((ev.x + ev.tx) / 2, (ev.y + ev.ty) / 2, 70, col(ev.e ?? 2), 0.1, 0.7)
  },
  kill(ev) {
    const type = ev.enemy ?? ev.kind, a = ev.a ?? Math.random() * TAU
    const big = type === 'tank' || type === 'boss' ? 2 : ev.elite ? 1.5 : 1
    for (let k = 0; k < Math.round(7 * big); k++) {
      const b = a + rnd(-0.9, 0.9), v = rnd(80, 260)
      part(K.GIB, ev.x, ev.y, { vx: Math.cos(b) * v, vy: Math.sin(b) * v, vz: rnd(60, 180), g: 520, drag: 1.5, c: Math.random() < 0.25 ? '#ff8a24' : type === 'trumpet' ? '#f2d02a' : S.BUG.base, s: rnd(2.5, 5) * Math.sqrt(big), life: 2.2, vr: rnd(-14, 14) })
    }
    burst(K.SPARK, ev.x, ev.y, 6, 260, { dir: a, spread: 1.6, c: '#ffb347', s: 1.5, life: 0.25 })
    if (ev.e !== undefined) elemBurst(ev.e, ev.x, ev.y, 4, 180)
    part(K.RING, ev.x, ev.y, { c: ev.e !== undefined ? col(ev.e) : '#ffb347', s: 22 * big, life: 0.2 })
    light(ev.x, ev.y, 70 * big, '#ff9a4a', 0.1, 0.5)
    splat(ev.x + Math.cos(a) * 6, ev.y + Math.sin(a) * 6, 7 * Math.sqrt(big), type === 'trumpet' ? 'rgba(170,150,20,.55)' : 'rgba(50,14,70,.6)', a)
    if (ev.e === 3) stain(ev.x, ev.y, 22, 'rgba(120,200,40,.28)')
    if (ev.e === 1) scorch(ev.x, ev.y, 14)
    if (ev.elite) { stop = Math.max(stop, 0.05); kick(0.2); burst(K.SPARK, ev.x, ev.y, 12, 300, { c: '#ffcb3d', s: 1.6, life: 0.4 }) } else kick(0.035)
  },
  burrow(ev) { burst(K.DUST, ev.x, ev.y, 8, 90, { c: '#8a7058', s: 9, life: 0.6 }); burst(K.CHUNK, ev.x, ev.y, 5, 120, { c: '#6b4a2e', s: 2.5, vz: 90, g: 500, life: 0.7, vr: 10 }) },
  surface(ev) { burst(K.DUST, ev.x, ev.y, 10, 120, { c: '#8a7058', s: 10, life: 0.7 }); burst(K.CHUNK, ev.x, ev.y, 7, 160, { c: '#6b4a2e', s: 3, vz: 150, g: 500, life: 0.8, vr: 12 }); part(K.RING, ev.x, ev.y, { c: '#c09060', s: 30, life: 0.25 }) },
  fill(ev) { // blast fill burst on top of the boom: element ring + particles
    const e = ev.e >= 0 ? ev.e : undefined, c = e !== undefined ? col(e) : '#ffcb3d', r = ev.r || 60
    part(K.RING, ev.x, ev.y, { c, s: r * 1.1, life: 0.3 })
    if (e !== undefined) elemBurst(e, ev.x, ev.y, 8, r * 3)
    light(ev.x, ev.y, r * 1.5, c, 0.25, 0.6)
  },
  boom(ev) { // v4: short, thin, mostly transparent — it sits under the bugs and must not hide them
    const r = ev.r || 60, tinted = ev.e !== undefined && ev.kind !== 'barrel' && ev.kind !== 'bomber'
    const c = tinted ? col(ev.e) : '#ff8a2a', hot = tinted ? c : '#ffd34a'
    part(K.STAR, ev.x, ev.y, { c: '#fff7d6', s: r * 0.45, life: 0.06 })
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU + rnd(-0.3, 0.3), d = r * rnd(0.15, 0.4)
      part(K.FIRE, ev.x + Math.cos(a) * d, ev.y + Math.sin(a) * d, { vx: Math.cos(a) * r * 1.4, vy: Math.sin(a) * r * 1.4, s: r * rnd(0.12, 0.2), c: k % 2 ? hot : c, life: rnd(0.2, 0.3), drag: 6 })
    }
    part(K.RING, ev.x, ev.y, { c: tinted ? c : '#fff2c0', s: r, life: 0.22 })
    burst(K.SPARK, ev.x, ev.y, 8, r * 5, { c: hot, s: 1.6, life: 0.3, drag: 4 })
    burst(K.CHUNK, ev.x, ev.y, 4, r * 3, { c: '#5b5560', s: 2.6, vz: 140, g: 520, life: 0.9, vr: 14 })
    burst(K.SMOKE, ev.x, ev.y, 3, r * 0.9, { c: '#3a3440', s: r * 0.22, life: 0.7, drag: 3 })
    if (tinted) elemBurst(ev.e, ev.x, ev.y, 6, r * 3)
    light(ev.x, ev.y, r * 2, c, 0.2, 0.6)
    scorch(ev.x, ev.y, Math.min(40, r * 0.4))
    kick(Math.min(0.5, r / 180))
    if (ev.kind === 'boss' || r > 110) stop = Math.max(stop, 0.04)
  },
  reaction(ev) {
    // two-element reaction: colours of both marks (engine `reactions[key].a/b`), else the hit element + gold
    const duo = !!ev.duo, pair = REACT[ev.key], a = pair ? pair[0] : ev.e, b = pair ? pair[1] : ev.e
    const ca = col(a), cb = pair ? col(b) : '#ffcb3d', has = e => a === e || b === e, x = ev.x, y = ev.y
    const R = duo ? 1.15 : 1
    part(K.STAR, x, y, { c: '#ffffff', s: 30 * R, life: 0.06 })
    part(K.RING, x, y, { c: ca, s: 55 * R, life: 0.25 })
    part(K.RING, x, y, { c: cb, s: 85 * R, life: 0.3 })
    if (duo) part(K.RING, x, y, { c: '#ffcb3d', s: 110, life: 0.35 })
    elemBurst(a, x, y, 7, 240 * R)
    if (b !== a) elemBurst(b, x, y, 7, 240 * R)
    // cheap per-pair flavour, built from which elements are involved
    if (has(0) && has(1)) burst(K.SMOKE, x, y, 4, 140, { c: '#f2f6ff', s: 14, life: 0.7, drag: 2 }) // steam
    if (has(4)) for (let k = 0; k < 10; k++) { const q = (k / 16) * TAU; part(K.SWIRL, x + Math.cos(q) * 90 * R, y + Math.sin(q) * 90 * R, { c: k % 2 ? ca : cb, s: 3, life: 0.6, tx: x, ty: y }) }
    if (has(2)) for (let k = 0; k < 3; k++) { const q = Math.random() * TAU, d = rnd(60, 130) * R; ARCS.push({ x, y, tx: x + Math.cos(q) * d, ty: y + Math.sin(q) * d, life: 0.2, max: 0.2, c: k % 2 ? ca : cb }) }
    if (has(5)) burst(K.SHARD, x, y, 6, 380, { c: k2(ca, cb), s: 6, vz: 140, g: 320, life: 1, vr: 12 })
    if (has(1)) scorch(x, y, 40 * R)
    if (has(3)) stain(x, y, 60 * R, 'rgba(120,200,40,.3)')
    if (has(0)) stain(x, y, 55 * R, 'rgba(200,240,255,.3)')
    for (let k = 0; k < 2; k++) burst(K.SPARK, x, y, duo ? 6 : 4, 320, { c: duo ? TEAM[k] : k ? ca : cb, s: 1.6, life: 0.35 })
    light(x, y, 150 * R, ca, 0.2, 0.7)
    light(x, y, 100 * R, cb, 0.25, 0.6)
    if (ev.label) text(String(ev.label).toUpperCase(), clamp(x, viewL + 110, viewR - 110), clamp(y - 56, viewT + 40, viewB - 30),
      { size: Math.min(36, (duo ? 34 : 29) * uiK), c: cb, c2: ca, life: 0.9, merge: true, tag: duo ? 'DUO' : null })
    stop = Math.max(stop, duo ? 0.06 : 0.04)
    flashA = Math.max(flashA, duo ? 0.06 : 0.04)
    flashC = ca
    kick(duo ? 0.26 : 0.18)
  },
  ability(ev) {
    const c = col(ev.e), r = ev.r || 120
    part(K.RING, ev.x, ev.y, { c, s: r, life: 0.35 })
    part(K.RING, ev.x, ev.y, { c: '#ffffff', s: r * 0.6, life: 0.22 })
    elemBurst(ev.e, ev.x, ev.y, 12, r * 2.2)
    light(ev.x, ev.y, r * 1.6, c, 0.3, 0.7)
    if (ev.e === 1) scorch(ev.x, ev.y, r * 0.5)
    if (ev.e === 3) stain(ev.x, ev.y, r * 0.7, 'rgba(120,200,40,.25)')
    if (ev.e === 0) stain(ev.x, ev.y, r * 0.8, 'rgba(200,240,255,.3)')
    kick(0.18)
  },
  hurt(ev) {
    burst(K.SPARK, ev.x, ev.y - 20, 8, 220, { c: '#ff4a4a', s: 1.8, life: 0.3 })
    if (ev.dmg >= 1) text('-' + Math.round(ev.dmg), ev.x, ev.y - 70, { size: 16, c: '#ff5a5a', life: 0.8, small: true, rot: 0 })
    lastHurt[ev.p] = 0.35
    kick(0.22)
  },
  down(ev) {
    burst(K.DUST, ev.x, ev.y + FEET, 10, 120, { c: '#9a9aa8', s: 8, life: 0.8 })
    part(K.RING, ev.x, ev.y + FEET, { c: TEAM[ev.p] || '#fff', s: 60, life: 0.4 })
    text('PADL!', ev.x, Math.max(viewT + 30, ev.y - 86), { size: 26, c: TEAM[ev.p] || '#fff', life: 1.2 })
    if (fall[ev.p]) fall[ev.p].v = 4
    kick(0.4)
    flashA = 0.2
    flashC = '#ff3030'
  },
  revive(ev) {
    burst(K.EMBER, ev.x, ev.y, 22, 160, { c: '#9dff8a', s: 2.5, vz: 120, life: 1, drag: 2 })
    part(K.RING, ev.x, ev.y + FEET, { c: TEAM[ev.p] || '#fff', s: 80, life: 0.5 })
    light(ev.x, ev.y, 180, '#b8ffb0', 0.4, 1)
    text('OŽIVEN!', ev.x, Math.max(viewT + 30, ev.y - 86), { size: 28, c: '#9dff8a', life: 1.3 })
  },
  dash(ev) {
    burst(K.DUST, ev.x, ev.y + FEET, 5, 60, { dir: (ev.a ?? 0) + Math.PI, spread: 1.4, c: '#8f8f9c', s: 6, life: 0.5 })
    if (ghosts[ev.p]) ghosts[ev.p].t = 0.3
  },
  spawn(ev) {
    part(K.RING, ev.x, ev.y, { c: '#b46cff', s: 34, life: 0.5 })
    for (let k = 0; k < 8; k++) part(K.EMBER, ev.x + rnd(-14, 14), ev.y + rnd(-8, 8), { c: '#c07cff', s: 2, vz: rnd(40, 110), life: 0.8, drag: 2 })
    light(ev.x, ev.y, 80, '#a050ff', 0.4, 0.8)
    if (ev.gate !== undefined) gateFlash.set(ev.gate, 1)
  },
  telegraph(ev) { text('!', ev.x, ev.y - 30, { size: 24, c: '#ff4a3a', life: 0.5, small: true, rot: 0 }) },
  enemyShot(ev) {
    const c = ev.kind === 'sonic' ? '#ffe14d' : ev.kind === 'spit' ? '#9cff3a' : '#ff7a2a'
    part(K.RING, ev.x, ev.y, { c, s: 22, life: 0.2 })
    light(ev.x, ev.y, 60, c, 0.1, 0.7)
  },
  boss() { alarm = 3.5; kick(0.5); flashA = 0.25; flashC = '#ff2a2a' },
  bossPhase() { alarm = 2; kick(0.45); flashA = 0.35; flashC = '#ffffff'; stop = 0.1 },
  wave() { alarm = Math.max(alarm, 1) },
  clear() { flashA = 0.12; flashC = '#ffe7a0' },
}

// ============================================================ main draw
export function draw(s, dt = 1 / 60, view = {}) {
  if (!ctx || !s) return
  const r = cv.getBoundingClientRect()
  if (r.width !== cw || r.height !== ch || Math.round(cw * dpr) !== cv.width) resize()
  if (!cw || !ch) return
  if (!decalC || decalC.width !== Math.round(W * DS)) buildStatic()
  const mi = s.map | 0
  dt = clamp(+dt || 1 / 60, 0, 0.05)
  if (mi !== lastMap) { // new map → fresh decals, camera snaps
    decalG.clearRect(0, 0, W, H)
    lastMap = mi
    cam.on = false
  }
  camera(s, dt, Number.isInteger(view.me) ? view.me : -1)
  t += dt
  const pdt = stop > 0 ? dt * (1 - 0.88 * CALM) : dt
  stop = Math.max(0, stop - dt)
  update(pdt, dt)

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#05040a'
  ctx.fillRect(0, 0, cv.width, cv.height)
  const k = scale * dpr, mag = view.shake === false ? 0 : shake * shake * 16 * CALM
  const sx = mag * (Math.sin(t * 71) + Math.sin(t * 37) * 0.5) * 0.66, sy = mag * (Math.cos(t * 63) + Math.sin(t * 29) * 0.5) * 0.66
  ctx.setTransform(k, 0, 0, k, (ox + sx * scale) * dpr, (oy + sy * scale) * dpr)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, W, H)
  ctx.clip()
  const map = mapInfo(mi)
  if (map.im.complete && map.im.naturalWidth) ctx.drawImage(map.im, 0, 0, W, H)
  else { ctx.fillStyle = '#2a2632'; ctx.fillRect(0, 0, W, H) }
  ctx.drawImage(decalC, 0, 0, W, H)
  gateGlow()

  const fin = o => o && Number.isFinite(o.x) && Number.isFinite(o.y)
  const ms = (Array.isArray(s.ms) ? s.ms : []).filter(fin), ps = (Array.isArray(s.ps) ? s.ps : []).filter(fin)
  curPs = ps
  const byId = new Map()
  for (const m of ms) byId.set(m.id, m)
  for (const z of s.zones || []) zone(z)
  // v4 readability: every explosion / smoke / fire / glow layer sits UNDER the fighters, telegraphs and enemy UI
  drawParticles(false)
  beams()
  arcs()
  drawParticles(true)
  lightPass(s, map.tint)
  for (const w of s.warn || []) warn(w)
  links(s, byId)

  for (const m of ms) if (m.st !== 'dead' && !under(m) && onScreen(m.x, m.y, 40)) shadow(m.x + 3, m.y + (m.type === 'trumpet' ? m.r * 0.6 : 4), (m.r || 12) * 1.15, (m.r || 12) * 0.62, 0.5)
  for (const p of ps) {
    shadow(p.x + 4, p.y + FEET + 1, 20, 8, 0.5)
    if (!p.down && !p.off) teamRing(p)
  }
  for (const b of s.props || []) if (!(b.hp <= 0)) shadow(b.x + 4, b.y + (b.r || 14) * 0.5, (b.r || 14) * 1.1, (b.r || 14) * 0.5, 0.5)
  for (const p of ps) laser(p)

  const items = []
  for (const p of ps) items.push([p.y + (p.down ? -10 : 0), 1, p])
  for (const m of ms) items.push([m.y, 2, m])
  for (const b of s.props || []) if (!(b.hp <= 0)) items.push([b.y, 3, b])
  items.sort((a, b) => a[0] - b[0])
  for (const [, kind, o] of items) {
    if (kind === 1) player(o, s, dt)
    else if (kind === 2) enemy(o, s, dt)
    else barrel(o)
  }
  for (const [id, tr] of track) if (tr.seen !== t) track.delete(id)
  for (const m of ms) if (m.st !== 'dead' && onScreen(m.x, m.y, 60)) status(m.type === 'boss' ? { ...m, max: 0 } : m, m.r || 12) // marks, badges, HP above every body
  bullets(s)
  enemyShots(s)
  ctx.restore()

  worldUI(s, view)
  textsDraw(dt)

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(vignC, 0, 0, cv.width, cv.height)
  edgeArrows(ms, ps, Number.isInteger(view.me) ? view.me : -1)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (flashA > 0.01) {
    ctx.globalAlpha = flashA * CALM
    ctx.fillStyle = flashC
    ctx.fillRect(0, 0, cv.width, cv.height)
    ctx.globalAlpha = 1
  }
  const me = view.me ?? -1, hurtA = me >= 0 ? lastHurt[me] || 0 : Math.max(lastHurt[0], lastHurt[1])
  if (hurtA > 0.01) {
    const g = ctx.createRadialGradient(cv.width / 2, cv.height / 2, cv.height * 0.35, cv.width / 2, cv.height / 2, cv.width * 0.6)
    g.addColorStop(0, 'rgba(255,0,0,0)')
    g.addColorStop(1, `rgba(255,20,20,${hurtA * 0.8 * CALM * 2})`)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, cv.width, cv.height)
  }
}

function update(pdt, dt) {
  shake = Math.max(0, shake - dt * 1.8)
  flashA = Math.max(0, flashA - dt * 2.4)
  alarm = Math.max(0, alarm - dt)
  for (let i = 0; i < 2; i++) { lastHurt[i] = Math.max(0, lastHurt[i] - dt); altT[i] = Math.max(0, altT[i] - dt) }
  for (const [k, v] of gateFlash) v - dt * 0.8 <= 0 ? gateFlash.delete(k) : gateFlash.set(k, v - dt * 0.8)
  for (let i = LIGHTS.length - 1; i >= 0; i--) if ((LIGHTS[i].life -= dt) <= 0) LIGHTS.splice(i, 1)
  for (const L of [BEAMS, ARCS]) for (let i = L.length - 1; i >= 0; i--) if ((L[i].life -= dt) <= 0) L.splice(i, 1)
  decalClock += dt
  if (decalClock > 1.5 && decalG) { // persistent decals weather away over ~2 minutes
    decalClock = 0
    decalG.save()
    decalG.globalCompositeOperation = 'destination-out'
    decalG.fillStyle = 'rgba(0,0,0,.05)'
    decalG.fillRect(0, 0, W, H)
    decalG.restore()
  }
  for (const p of P) {
    if (p.life <= 0) continue
    p.life -= pdt
    const d = Math.max(0, 1 - p.drag * pdt)
    p.vx *= d
    p.vy *= d
    p.x += p.vx * pdt
    p.y += p.vy * pdt
    p.rot += p.vr * pdt
    if (p.g) {
      p.vz -= p.g * pdt
      p.z += p.vz * pdt
      if (p.z < 0) {
        p.z = 0
        if (!p.landed && p.k === K.GIB) splat(p.x, p.y, p.s * 0.7, p.c === '#ff8a24' ? 'rgba(255,120,30,.35)' : 'rgba(50,14,70,.55)')
        if (!p.landed && p.k === K.DROP) stain(p.x, p.y, p.s * 2.5, rgba(p.c, 0.3))
        p.landed = true
        p.vz = Math.abs(p.vz) > 40 ? -p.vz * 0.35 : 0
        p.vx *= 0.55
        p.vy *= 0.55
        p.vr *= 0.5
      }
    } else if (p.k === K.EMBER || p.k === K.SMOKE) p.z += (p.vz || 30) * pdt
    if (p.k === K.SWIRL) {
      const dx = p.tx - p.x, dy = p.ty - p.y
      p.x += (dx * 5 - dy * 6) * pdt
      p.y += (dy * 5 + dx * 6) * pdt
    }
  }
}

function gateGlow() {
  for (const [idx, f] of gateFlash) {
    const g = gates[idx]
    if (!g) continue
    const x = clamp(g.x, 20, W - 20), y = clamp(g.y, 20, H - 20), r = 60 + f * 60
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = f * 0.8
    ctx.drawImage(glow('#a050ff'), x - r, y - r, r * 2, r * 2)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }
}

function shadow(x, y, rx, ry, a) {
  ctx.globalAlpha = a
  ctx.drawImage(puff('#1a0820'), x - rx, y - ry, rx * 2, ry * 2)
  ctx.globalAlpha = 1
}

// ============================================================ zones + telegraphs + links
function zone(z) {
  const x = z.x, y = z.y, r = Math.max(4, z.r || 40), fade = z.max ? clamp((z.t ?? z.max) / Math.min(0.5, z.max), 0, 1) : 1
  const kind = z.kind || ['frost', 'fire', 'storm', 'acid', 'singularity', 'crystal'][z.e] || 'fire'
  const c = col(z.e)
  ctx.save()
  ctx.globalAlpha = fade
  switch (kind) {
    case 'mine': {
      const armed = z.armed !== false && z.armed !== 0
      ctx.fillStyle = INK
      ctx.beginPath()
      ctx.ellipse(x, y, 10, 7, 0, 0, TAU)
      ctx.fill()
      ctx.fillStyle = '#4a5160'
      ctx.beginPath()
      ctx.ellipse(x, y - 1.5, 8.5, 5.5, 0, 0, TAU)
      ctx.fill()
      const blink = armed ? (Math.sin(t * 10 + (z.id || 0)) > 0 ? 1 : 0.3) : 0.25
      ctx.fillStyle = armed ? c : '#666'
      ctx.beginPath()
      ctx.arc(x, y - 2, 2.6, 0, TAU)
      ctx.fill()
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = fade * blink * 0.8
      ctx.drawImage(glow(c), x - 16, y - 18, 32, 32)
      if (armed) {
        const q = (t * 0.8 + (z.id || 0) * 0.37) % 1
        ctx.globalAlpha = fade * (1 - q) * 0.5
        ctx.strokeStyle = c
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.ellipse(x, y, r * q, r * q * 0.85, 0, 0, TAU)
        ctx.stroke()
      }
      break
    }
    case 'fire': {
      ctx.fillStyle = 'rgba(255,90,20,.16)'
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,120,30,.7)'
      ctx.lineWidth = 2.5
      ctx.setLineDash([10, 8])
      ctx.lineDashOffset = -t * 20
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = fade * (0.5 + 0.1 * Math.sin(t * 9))
      ctx.drawImage(glow('#ff6a1a'), x - r * 1.3, y - r * 1.3, r * 2.6, r * 2.6)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = fade
      const n = Math.min(22, Math.ceil(r / 6))
      for (let k = 0; k < n; k++) {
        const a = k * 2.399 + (z.id || 0), d = r * Math.sqrt((k + 0.5) / n) * 0.9
        flame(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.8, 8 + 5 * Math.sin(t * 11 + k * 1.3), k)
      }
      if (Math.random() < 0.3) part(K.EMBER, x + rnd(-r, r) * 0.8, y + rnd(-r, r) * 0.6, { c: '#ff9a3a', s: 2, vz: 70, life: 0.8 })
      break
    }
    case 'acid': {
      ctx.beginPath()
      for (let k = 0; k <= 20; k++) {
        const a = (k / 20) * TAU, rr = r * (0.88 + 0.08 * Math.sin(a * 3 + (z.id || 0)) + 0.04 * Math.sin(t * 2 + a * 5))
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.8)
      }
      ctx.closePath()
      ctx.fillStyle = 'rgba(110,200,40,.55)'
      ctx.fill()
      ctx.lineWidth = 2.5
      ctx.strokeStyle = INK
      ctx.stroke()
      ctx.fillStyle = 'rgba(200,255,120,.45)'
      ctx.beginPath()
      ctx.ellipse(x - r * 0.2, y - r * 0.2, r * 0.45, r * 0.25, -0.3, 0, TAU)
      ctx.fill()
      for (let k = 0; k < 5; k++) {
        const q = (t * 0.9 + k * 0.21) % 1, a = k * 1.9 + (z.id || 0), d = r * 0.6 * ((k * 0.37) % 1)
        ctx.strokeStyle = `rgba(230,255,160,${1 - q})`
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.8, 2 + q * 4, 0, TAU)
        ctx.stroke()
      }
      break
    }
    case 'frost': {
      ctx.fillStyle = 'rgba(150,230,255,.3)'
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.fill()
      ctx.strokeStyle = 'rgba(230,250,255,.85)'
      ctx.lineWidth = 2
      ctx.stroke()
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * TAU + (z.id || 0)
        crystal(x + Math.cos(a) * r * 0.85, y + Math.sin(a) * r * 0.85, a, 9 + (k % 3) * 3, '#c8f4ff')
      }
      break
    }
    case 'singularity': {
      const gr = ctx.createRadialGradient(x, y, 0, x, y, r)
      gr.addColorStop(0, 'rgba(0,0,0,.95)')
      gr.addColorStop(0.35, 'rgba(40,10,80,.75)')
      gr.addColorStop(1, 'rgba(80,40,160,0)')
      ctx.fillStyle = gr
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.fill()
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = c
      ctx.lineWidth = 2.5
      ctx.globalAlpha = fade * 0.75
      for (let k = 0; k < 5; k++) {
        const a0 = -t * 4 + (k / 5) * TAU
        ctx.beginPath()
        for (let q = 0; q <= 1.001; q += 0.1) {
          const rr = r * (1 - q * 0.85), a = a0 + q * 3
          ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
        }
        ctx.stroke()
      }
      ctx.globalAlpha = fade * 0.6
      ctx.drawImage(glow(c), x - r * 0.5, y - r * 0.5, r, r)
      break
    }
    case 'steam': {
      for (let k = 0; k < 6; k++) {
        const q = (t * 0.4 + k / 6) % 1, a = k * 2.1, rr = r * (0.4 + q * 0.6)
        ctx.globalAlpha = fade * (1 - q) * 0.5
        ctx.drawImage(puff('#e8eef5'), x + Math.cos(a) * r * 0.3 - rr, y + Math.sin(a) * r * 0.3 - rr - q * 20, rr * 2, rr * 2)
      }
      break
    }
    case 'crystal': {
      ctx.fillStyle = rgba(c, 0.18)
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.fill()
      for (let k = 0; k < 9; k++) {
        const a = k * 2.399 + (z.id || 0), d = r * 0.8 * Math.sqrt((k + 0.5) / 9)
        crystal(x + Math.cos(a) * d, y + Math.sin(a) * d, -Math.PI / 2 + Math.sin(a) * 0.4, 10 + (k % 3) * 4, c)
      }
      break
    }
    default: { // storm / unknown: crackling ring
      ctx.strokeStyle = c
      ctx.lineWidth = 2
      ctx.fillStyle = rgba(c, 0.14)
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.fill()
      ctx.stroke()
      if (Math.random() < 0.25) {
        const a = Math.random() * TAU, b = a + rnd(0.5, 1.5)
        ARCS.push({ x: x + Math.cos(a) * r * 0.9, y: y + Math.sin(a) * r * 0.9, tx: x + Math.cos(b) * r * 0.5, ty: y + Math.sin(b) * r * 0.5, life: 0.1, max: 0.1, c })
      }
    }
  }
  ctx.restore()
}

function flame(x, y, h, k) {
  const w = h * 0.45, sway = Math.sin(t * 8 + k) * 2
  ctx.beginPath()
  ctx.moveTo(x - w, y)
  ctx.quadraticCurveTo(x - w, y - h * 0.6, x + sway, y - h)
  ctx.quadraticCurveTo(x + w, y - h * 0.6, x + w, y)
  ctx.closePath()
  ctx.fillStyle = '#ff5a14'
  ctx.fill()
  ctx.lineWidth = 1.2
  ctx.strokeStyle = INK
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x - w * 0.45, y)
  ctx.quadraticCurveTo(x - w * 0.4, y - h * 0.4, x + sway * 0.6, y - h * 0.65)
  ctx.quadraticCurveTo(x + w * 0.4, y - h * 0.4, x + w * 0.45, y)
  ctx.fillStyle = '#ffd23f'
  ctx.fill()
}

function crystal(x, y, a, l, c) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(a)
  ctx.beginPath()
  ctx.moveTo(0, -l * 0.22)
  ctx.lineTo(l * 0.7, -l * 0.18)
  ctx.lineTo(l, 0)
  ctx.lineTo(l * 0.7, l * 0.18)
  ctx.lineTo(0, l * 0.22)
  ctx.closePath()
  ctx.fillStyle = c
  ctx.fill()
  ctx.lineWidth = 1.2
  ctx.strokeStyle = INK
  ctx.stroke()
  ctx.fillStyle = 'rgba(255,255,255,.6)'
  ctx.beginPath()
  ctx.moveTo(l * 0.1, -l * 0.12)
  ctx.lineTo(l * 0.7, -l * 0.1)
  ctx.lineTo(l * 0.85, 0)
  ctx.lineTo(l * 0.1, 0)
  ctx.fill()
  ctx.restore()
}

const patterns = new Map()
function stripes(c) {
  let p = patterns.get(c)
  if (p) return p
  const s = S.canvas(16, 16), g = s.getContext('2d')
  g.fillStyle = rgba(c, 0.38)
  g.beginPath()
  g.moveTo(0, 16); g.lineTo(8, 16); g.lineTo(16, 8); g.lineTo(16, 0)
  g.closePath()
  g.fill()
  g.beginPath()
  g.moveTo(0, 8); g.lineTo(8, 0); g.lineTo(0, 0)
  g.fill()
  p = ctx.createPattern(s, 'repeat')
  patterns.set(c, p)
  return p
}

function warn(w) {
  const c = w.color || '#ff3b30', q = w.max ? clamp(1 - (w.t ?? 0) / w.max, 0, 1) : 0.5
  const pulse = 0.75 + 0.25 * Math.sin(t * (10 + q * 20))
  ctx.save()
  ctx.translate(w.x, w.y)
  const outline = path => {
    path()
    ctx.fillStyle = rgba(c, 0.14)
    ctx.fill()
    ctx.fillStyle = stripes(c)
    ctx.fill()
    ctx.lineWidth = 5
    ctx.strokeStyle = INK
    ctx.stroke()
    ctx.lineWidth = 3
    ctx.strokeStyle = q > 0.82 && Math.sin(t * 40) > 0 ? '#ffffff' : c
    ctx.globalAlpha = pulse
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  if (w.shape === 'line') {
    const len = w.len || 200, wd = w.width || 30
    ctx.rotate(w.a || 0)
    outline(() => { ctx.beginPath(); ctx.rect(0, -wd / 2, len, wd) })
    ctx.fillStyle = rgba(c, 0.5)
    ctx.fillRect(0, -wd / 2, len * q, wd)
    ctx.fillStyle = 'rgba(255,255,255,.6)'
    for (let d = 16; d < len - 10; d += 34) {
      ctx.beginPath()
      ctx.moveTo(d, -wd * 0.3); ctx.lineTo(d + 9, 0); ctx.lineTo(d, wd * 0.3); ctx.lineTo(d + 4, 0)
      ctx.fill()
    }
  } else if (w.shape === 'cone') {
    const R = w.len || w.r || 160
    let sp = w.width || 0.8
    if (sp > TAU) sp = sp / R // given as arc width in world units
    ctx.rotate(w.a || 0)
    const sector = rr => { ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, rr, -sp / 2, sp / 2); ctx.closePath() }
    outline(() => sector(R))
    sector(R * q)
    ctx.fillStyle = rgba(c, 0.5)
    ctx.fill()
  } else {
    const R = w.r || 60
    outline(() => { ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU) })
    ctx.beginPath()
    ctx.arc(0, 0, R * q, 0, TAU)
    ctx.fillStyle = rgba(c, 0.5)
    ctx.fill()
  }
  ctx.restore()
}

function links(s, byId) { // optional: shrapnel/overcharge network edges
  const L = Array.isArray(s.links) ? s.links : []
  if (!L.length) return
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(160,230,255,.4)'
  ctx.lineWidth = 3
  ctx.setLineDash([3, 6])
  ctx.lineDashOffset = -t * 30
  for (const [a, b] of L) {
    const A = byId.get(a), B = byId.get(b)
    if (!A || !B) continue
    ctx.beginPath()
    ctx.moveTo(A.x, A.y)
    ctx.lineTo(B.x, B.y)
    ctx.stroke()
  }
  ctx.restore()
}

// ============================================================ players
const LOOK = [
  { skin: '#f2b58c', top: '#7c4426', topD: '#4f2a16', topL: '#ad6a3f', fur: '#f1e4c4', furD: '#c9b285', pants: '#2d3350', pantsD: '#1c2036', boot: '#7d5a35', bootD: '#4c341d', belt: '#3d2412', collar: 'fur' },
  { skin: '#efb189', top: '#4d7fc0', topD: '#33588d', topL: '#82b0e6', fur: '#6f9cd8', furD: '#3f6aa5', pants: '#2a2f45', pantsD: '#1a1d2e', boot: '#7d5a35', bootD: '#4c341d', belt: '#4f3019', collar: 'shirt' },
]
const DOLL = { w: 150, h: 110, ax: 75, ay: 90, s: 0.95 }
const dollC = [null, null], silC = [null, null]

function teamRing(p) {
  const x = p.x, y = p.y + FEET, c = TEAM[p.i] || '#fff'
  ctx.save()
  ctx.lineWidth = 4.5
  ctx.strokeStyle = INK
  ctx.beginPath()
  ctx.ellipse(x, y, 21, 8.5, 0, 0, TAU)
  ctx.stroke()
  ctx.lineWidth = 2.5
  ctx.strokeStyle = c
  ctx.stroke()
  const cd = p.cdMax ? clamp(1 - (p.cd || 0) / p.cdMax, 0, 1) : 1
  ctx.lineWidth = 3
  ctx.strokeStyle = col(p.e)
  ctx.globalAlpha = cd >= 1 ? 0.6 + 0.4 * Math.sin(t * 6) : 0.85
  ctx.beginPath()
  ctx.ellipse(x, y, 25, 11, 0, -Math.PI / 2, -Math.PI / 2 + TAU * cd)
  ctx.stroke()
  if (p.e2 >= 0 && p.e2 < 6) { // second element (upgrade): outer ring in its colour, interleaved with the first
    ctx.globalAlpha = 0.95
    ctx.lineWidth = 5.5
    ctx.strokeStyle = INK
    ctx.beginPath()
    ctx.ellipse(x, y, 30, 13.5, 0, 0, TAU)
    ctx.stroke()
    ctx.lineWidth = 3
    ctx.lineDashOffset = -t * 14
    ctx.setLineDash([9, 9])
    ctx.strokeStyle = col(p.e)
    ctx.stroke()
    ctx.lineDashOffset = -t * 14 + 9
    ctx.strokeStyle = col(p.e2)
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.restore()
}

function player(p, s, dt) {
  const i = p.i ?? 0, F = fall[i] || (fall[i] = { v: 0, p: 0 })
  const target = p.down ? 1 - clamp((p.rev || 0) / REVIVE, 0, 1) * 0.3 : 0
  F.v += (target - F.p) * 260 * dt
  F.v *= Math.pow(0.0009, dt)
  F.p += F.v * dt
  const k = Math.ceil(scale * dpr * 4) / 4 * DOLL.s // bucketed so a smooth zoom doesn't rebuild the canvas every frame
  let c = dollC[i]
  if (!c || c.width !== Math.ceil(DOLL.w * k)) {
    c = dollC[i] = S.canvas(DOLL.w * k, DOLL.h * k)
    silC[i] = S.canvas(DOLL.w * k, DOLL.h * k)
  }
  const g = c.getContext('2d')
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, c.width, c.height)
  g.setTransform(k, 0, 0, k, DOLL.ax * k, DOLL.ay * k)
  const m = doll(g, i, p)
  const hurt = clamp(p.hurt || 0, 0, 1)
  if (hurt > 0.05 || (p.ability || 0) > 0.6) {
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalCompositeOperation = 'source-atop'
    g.fillStyle = hurt > 0.05 ? (hurt > 0.6 ? `rgba(255,255,255,${hurt * 0.9})` : `rgba(255,60,60,${hurt})`) : rgba(col(p.e), (p.ability - 0.6) * 1.5)
    g.fillRect(0, 0, c.width, c.height)
    g.globalCompositeOperation = 'source-over'
  }
  const gh = ghosts[i] || (ghosts[i] = [])
  if (gh.t > 0 || p.dashing > 0) { // dash afterimages
    gh.t = (gh.t || 0) - dt
    const sg = silC[i].getContext('2d')
    sg.globalCompositeOperation = 'copy'
    sg.drawImage(c, 0, 0)
    sg.globalCompositeOperation = 'source-in'
    sg.fillStyle = TEAM[i]
    sg.fillRect(0, 0, c.width, c.height)
    gh.push({ x: p.x, y: p.y, life: 0.25 })
  }
  for (let j = gh.length - 1; j >= 0; j--) {
    const q = gh[j]
    q.life -= dt
    if (q.life <= 0) { gh.splice(j, 1); continue }
    ctx.globalAlpha = q.life * 1.4
    ctx.globalCompositeOperation = 'lighter'
    ctx.drawImage(silC[i], q.x - DOLL.ax * DOLL.s, q.y + FEET - DOLL.ay * DOLL.s, DOLL.w * DOLL.s, DOLL.h * DOLL.s)
  }
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  if ((p.ability || 0) > 0) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = p.ability * 0.8
    ctx.drawImage(glow(col(p.e)), p.x - 50, p.y - 40, 100, 100)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }
  ctx.save()
  const fp = clamp(F.p, -0.2, 1.15), dir = Math.cos(p.a || 0) >= 0 ? -1 : 1
  ctx.translate(p.x + dir * fp * 26, p.y + FEET - fp * 6)
  ctx.rotate((dir * fp * Math.PI) / 2)
  if (p.off) ctx.globalAlpha = 0.4
  else if (p.inv > 0 && !(p.dashing > 0) && !p.down && Math.floor(t * 16) % 2) ctx.globalAlpha = 0.55
  if (p.down || s.phase === 'over') ctx.filter = 'saturate(.45) brightness(.8)'
  ctx.drawImage(c, -DOLL.ax * DOLL.s, -DOLL.ay * DOLL.s, DOLL.w * DOLL.s, DOLL.h * DOLL.s)
  ctx.filter = 'none'
  ctx.restore()
  if (!p.down) muzzle[i] = { x: p.x + m.x * DOLL.s, y: p.y + FEET + m.y * DOLL.s }
  const m2 = muzzle2[i]
  if (m2 && m2.u !== undefined) muzzle2[i] = { x: p.x + m2.u * DOLL.s, y: p.y + FEET + m2.v * DOLL.s }
}

function outlined(g, w, c, x0, y0, x1, y1, x2, y2) {
  g.beginPath()
  g.moveTo(x0, y0)
  g.lineTo(x1, y1)
  if (x2 !== undefined) g.lineTo(x2, y2)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.strokeStyle = INK
  g.lineWidth = w + 3
  g.stroke()
  g.strokeStyle = c
  g.lineWidth = w
  g.stroke()
}

function fillInk(g, c, lw = 1.6) {
  g.fillStyle = c
  g.fill()
  g.lineWidth = lw
  g.strokeStyle = INK
  g.lineJoin = 'round'
  g.stroke()
}

function doll(g, i, p) {
  const L = LOOK[i] || LOOK[0], a = p.a || 0, ca = Math.cos(a), sa = Math.sin(a)
  const face = sa < -0.55 ? 1 : sa > 0.55 ? 0 : ca < 0 ? 2 : 3
  const mv = clamp(Math.hypot(p.vx || 0, p.vy || 0) / 80, 0, 1)
  const st = p.step ?? t * 10
  const bob = -Math.abs(Math.sin(st)) * 2.4 * mv + Math.sin(t * 2.2 + i) * 0.6 * (1 - mv) - (p.ability || 0) * 3
  const dir = face === 2 ? -1 : 1, side = face >= 2
  const lean = p.dashing > 0 ? 0.18 * ((p.vx || 0) >= 0 ? 1 : -1) : clamp((p.vx || 0) / 900, -0.08, 0.08)
  g.translate((p.hurt || 0) * 3 * Math.sin(t * 60), 0)
  g.transform(1, 0, -lean, 1, 0, 0)

  let mz = { x: 0, y: -30 }
  const gun = () => { mz = armsGun(g, L, p, a, face, bob) }
  const two = p.w2 >= 0 && p.w2 < 6 && p.w2 !== p.w && S.GUNS[p.w2], top2 = two && (face === 1 || altT[i] > 0)
  muzzle2[i] = null
  if (two && !top2) backGun(g, p, i, bob)
  if (face === 1) gun()
  for (const k of side ? [0, 1] : [1, 0]) { // legs, far leg first
    const ph = st + k * Math.PI, lift = Math.max(0, Math.sin(ph)) * 4 * mv, sw = Math.cos(ph) * mv
    const hx = side ? (k ? 3 : -3) : k ? 6.5 : -6.5
    const fx = side ? hx + sw * 7 * dir : hx + sw * 1.5, fy = -lift
    g.beginPath()
    g.moveTo(hx - 5.5, -21 + bob * 0.4)
    g.lineTo(hx + 5.5, -21 + bob * 0.4)
    g.lineTo(fx + 4.8, fy - 5)
    g.lineTo(fx - 4.8, fy - 5)
    g.closePath()
    fillInk(g, side && !k ? L.pantsD : L.pants)
    g.fillStyle = L.pantsD
    g.fillRect(fx + 1, fy - 12, 3, 7)
    const bx = side ? fx - 5 - (dir < 0 ? 4 : 0) : fx - 6.2, bw = side ? 14 : 12.4
    g.beginPath()
    g.roundRect(bx, fy - 7.5, bw, 8.5, [4, 4, 2, 2])
    fillInk(g, L.boot)
    g.fillStyle = L.bootD
    g.fillRect(bx, fy - 1.8, bw, 2.6)
    g.fillStyle = 'rgba(255,230,180,.35)'
    g.fillRect(fx - 2.5, fy - 6, 4, 1.2)
  }
  // torso
  const y0 = -18 + bob * 0.3, y1 = -43 + bob, sw = side ? 13 : 18.5, ww = side ? 11 : 14
  g.beginPath()
  g.moveTo(-ww, y0)
  g.lineTo(-sw, y1 + 7)
  g.quadraticCurveTo(-sw, y1, -sw + 7, y1)
  g.lineTo(sw - 7, y1)
  g.quadraticCurveTo(sw, y1, sw, y1 + 7)
  g.lineTo(ww, y0)
  g.closePath()
  fillInk(g, L.top, 1.8)
  g.save()
  g.clip()
  g.fillStyle = L.topD
  g.fillRect(sw * 0.35, y1, sw, y0 - y1)
  g.fillStyle = L.topL
  g.fillRect(-sw, y1, sw * 0.35, y0 - y1)
  g.fillStyle = 'rgba(0,0,0,.18)'
  g.fillRect(-sw, y0 - 6, sw * 2, 6)
  g.restore()
  g.strokeStyle = 'rgba(20,10,20,.55)'
  g.lineWidth = 1
  if (face === 0) {
    g.beginPath()
    g.moveTo(0, y1 + 4)
    g.lineTo(0, y0 - 3)
    g.stroke()
    if (L.collar === 'shirt') for (let b = 0; b < 3; b++) { g.fillStyle = '#dfe8f5'; g.beginPath(); g.arc(1.6, y1 + 9 + b * 5, 0.9, 0, TAU); g.fill() }
    else { g.beginPath(); g.moveTo(-10, y1 + 14); g.lineTo(-5, y1 + 17); g.moveTo(10, y1 + 14); g.lineTo(5, y1 + 17); g.stroke() }
  } else if (face === 1) {
    g.beginPath()
    g.moveTo(-sw + 4, y1 + 8)
    g.quadraticCurveTo(0, y1 + 12, sw - 4, y1 + 8)
    g.stroke()
  }
  g.beginPath() // belt
  g.rect(-ww - 0.5, y0 - 4, ww * 2 + 1, 4.5)
  fillInk(g, L.belt, 1.4)
  if (face !== 1) {
    g.beginPath()
    g.rect(side ? dir * 5 - 2.5 : -3, y0 - 4.5, 5.5, 5.5)
    fillInk(g, '#e0b23c', 1.2)
  }
  if (L.collar === 'fur') {
    g.fillStyle = INK
    for (let k = -3; k <= 3; k++) { g.beginPath(); g.arc(k * (side ? 3 : 4.6), y1 + 1 + Math.abs(k) * 0.6, 4.6, 0, TAU); g.fill() }
    for (let k = -3; k <= 3; k++) {
      g.fillStyle = k > 1 ? L.furD : L.fur
      g.beginPath()
      g.arc(k * (side ? 3 : 4.6), y1 + 1 + Math.abs(k) * 0.6, 3.6, 0, TAU)
      g.fill()
    }
  } else if (face !== 1) {
    g.fillStyle = L.skin
    g.beginPath()
    g.moveTo(-5, y1); g.lineTo(5, y1); g.lineTo(0, y1 + 8)
    g.fill()
    for (const s2 of side ? [dir] : [-1, 1]) {
      g.beginPath()
      g.moveTo(s2 * 2, y1 - 1); g.lineTo(s2 * 11, y1 + 1); g.lineTo(s2 * 5, y1 + 7)
      g.closePath()
      fillInk(g, L.topL, 1.3)
    }
  }
  if (face !== 1 && sa < -0.15) gun()
  head(g, i, face, bob, a)
  if (face !== 1 && sa >= -0.15) gun()
  if (top2) backGun(g, p, i, bob)
  if ((p.ability || 0) > 0.05) { // ability: element orb above the head
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = p.ability
    g.drawImage(glow(col(p.e)), -16, -100, 32, 32)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-over'
  }
  return mz
}

// laser sight upgrade: thin red line from the muzzle along the aim
const upLv = (p, id) => (Array.isArray(p.up) ? (p.up.find(q => q?.[0] === id)?.[1] ?? +(p.up[id] > 0)) : +p.up?.[id] || 0)
function laser(p) {
  if (!LASER.size || !p.up || p.down || p.off) return
  let on = false
  for (const id of LASER) if (upLv(p, id) > 0) on = true
  if (!on) return
  const m = muzzle[p.i ?? 0] || { x: p.x, y: p.y - 14 }, a = p.a || 0, L = 620, ex = m.x + Math.cos(a) * L, ey = m.y + Math.sin(a) * L
  const gr = ctx.createLinearGradient(m.x, m.y, ex, ey)
  gr.addColorStop(0, 'rgba(255,40,40,.85)')
  gr.addColorStop(1, 'rgba(255,40,40,0)')
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.strokeStyle = gr
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(m.x, m.y)
  ctx.lineTo(ex, ey)
  ctx.stroke()
  ctx.restore()
}

// secondary weapon (v4 `w2`): rests diagonally across the back, swings over the shoulder to the aim while alt-firing
function backGun(g, p, i, bob) {
  const G = S.GUNS[p.w2], a = p.a || 0, right = Math.cos(a) >= 0
  let d = (altT[i] > 0 ? a : right ? -2.3 : -0.85) - altA[i]
  altA[i] += Math.atan2(Math.sin(d), Math.cos(d)) * 0.3
  const ga = altA[i], len = G.len * 0.62, h = (G.h || G.len * 0.4) * 0.62, gX = G.gx ?? 0.2, gY = G.gy ?? 0.6
  const sx = right ? -8 : 8, sy = -40 + bob, flip = Math.cos(ga) < 0 ? -1 : 1
  g.save()
  g.translate(sx, sy)
  g.rotate(ga)
  g.scale(1, flip)
  if (G.img) g.drawImage(G.img, -gX * len, -gY * h, len, h)
  else { g.beginPath(); g.roundRect(-3, -3, len, 6, 2); fillInk(g, '#4a505c') }
  g.restore()
  const u = ((G.mx ?? 1) - gX) * len
  muzzle2[i] = { u: sx + Math.cos(ga) * u, v: sy + Math.sin(ga) * u }
}

function head(g, i, face, bob, a) {
  const Hh = S.heads[i]?.[face]
  g.save()
  g.translate(0, -41 + bob)
  if (face >= 2) g.rotate(Math.sin(a) * 0.12 * (face === 2 ? -1 : 1))
  if (Hh) g.drawImage(Hh.img, -Hh.ax, -Hh.ay, Hh.w, Hh.h)
  else { // simple face until the sheets load
    g.beginPath()
    g.ellipse(0, -15, 13, 15, 0, 0, TAU)
    fillInk(g, LOOK[i].skin, 1.8)
    if (face !== 1) {
      g.fillStyle = INK
      g.fillRect(-7, -19, 4, 2)
      g.fillRect(3, -19, 4, 2)
      if (i === 0) { g.beginPath(); g.ellipse(0, -9, 8, 3, 0, 0, TAU); g.fill() }
    }
  }
  g.restore()
}

function armsGun(g, L, p, a, face, bob) {
  const ca = Math.cos(a), rec = clamp(p.recoil || 0, 0, 1), G = S.GUNS[p.w] || S.GUNS[0], sa = Math.sin(a)
  const gx = ca * 8 - ca * rec * 6, gy = -26 + bob + sa * 5 - sa * rec * 3
  const ga = a - rec * (p.w === 5 ? 0.45 : 0.25) * (ca >= 0 ? 1 : -1)
  const flip = ca < 0 ? -1 : 1, fs = 1 - 0.4 * sa * sa // foreshorten when pointing at/away from the camera
  const loc = (u, v) => ({ x: gx + Math.cos(ga) * u * fs - Math.sin(ga) * v * flip, y: gy + Math.sin(ga) * u * fs + Math.cos(ga) * v * flip })
  const h = G.h || G.len * 0.4, gX = G.gx ?? 0.2, gY = G.gy ?? 0.6
  const mx = ((G.mx ?? 1) - gX) * G.len, my = ((G.my ?? 0.3) - gY) * h
  const fore = loc(mx * G.fore, my * G.fore * 0.6)
  const side = face >= 2, dir = face === 2 ? -1 : 1
  const shA = { x: side ? -dir * 5 : ca >= 0 ? 14 : -14, y: -38 + bob }
  const shB = { x: side ? dir * 6 : ca >= 0 ? -14 : 14, y: -38 + bob }
  arm(g, L, shB, fore.x, fore.y)
  g.save()
  g.translate(gx, gy)
  g.rotate(ga)
  g.scale(fs, flip)
  if (G.img) g.drawImage(G.img, -gX * G.len, -gY * h, G.len, h)
  else { g.beginPath(); g.roundRect(-4, -4, G.len, 8, 2); fillInk(g, '#4a505c') }
  if (p.w === 2 && rec > 0.05) { // minigun barrel spin blur
    g.globalAlpha = 0.6
    g.strokeStyle = '#ffe0a0'
    g.lineWidth = 1
    for (let k = 0; k < 3; k++) {
      const yy = my + Math.sin(t * 60 + k * 2) * 2.5
      g.beginPath(); g.moveTo(mx * 0.55, yy); g.lineTo(mx * 0.92, yy); g.stroke()
    }
    g.globalAlpha = 1
  }
  if (p.w === 3) { // plasma coil glow
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = clamp(0.4 + rec * 0.6 + 0.15 * Math.sin(t * 8), 0, 1)
    g.drawImage(glow(col(p.e)), mx * 0.5 - 9, my - 9, 18, 18)
    g.globalCompositeOperation = 'source-over'
    g.globalAlpha = 1
  }
  if (rec > 0.5) { // muzzle bloom
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = (rec - 0.5) * 2
    g.drawImage(glow(p.w === 3 ? col(p.e) : '#fff0b0'), mx - 10, my - 10, 20, 20)
    g.globalCompositeOperation = 'source-over'
    g.globalAlpha = 1
  }
  g.restore()
  arm(g, L, shA, gx, gy)
  return loc(mx, my)
}

function arm(g, L, sh, hx, hy) {
  const mx = (sh.x + hx) / 2, my = (sh.y + hy) / 2, out = sh.x >= 0 ? 1 : -1
  const ex = mx + out * 3, ey = my + 2
  outlined(g, 6.5, L.top, sh.x, sh.y, ex, ey, hx, hy)
  if (L.collar === 'shirt') { // rolled sleeve + bare forearm
    outlined(g, 5, L.skin, ex, ey, hx, hy)
    g.beginPath()
    g.arc(ex, ey, 4, 0, TAU)
    fillInk(g, L.topL, 1.3)
  } else {
    g.beginPath()
    g.arc(ex + (hx - ex) * 0.7, ey + (hy - ey) * 0.7, 4.2, 0, TAU)
    fillInk(g, L.fur, 1.3)
  }
  g.beginPath()
  g.arc(hx, hy, 3.8, 0, TAU)
  fillInk(g, L.skin, 1.4)
}

// ============================================================ enemies
function enemy(m, s, dt) {
  let tr = track.get(m.id)
  if (!tr) { tr = { x: m.x, y: m.y, ph: Math.random() * 8 }; track.set(m.id, tr) }
  if (!(m.frozen > 0) && !(m.stun > 0)) tr.ph += Math.hypot(m.x - tr.x, m.y - tr.y) * 0.35 + dt * 2
  tr.x = m.x
  tr.y = m.y
  tr.seen = t
  if (!onScreen(m.x, m.y, (m.r || 12) * 3)) return
  if (under(m)) return mound(m, tr)
  if (m.type === 'trumpet') return worm(m, tr)
  if (m.type === 'boss') return boss(m, s)
  const B = S.bugs[m.type] || S.bugs.swarm
  if (!B) return
  const r = m.r || B.r, half = r * 1.5, st = m.st || 'move', stT = m.stT || 0
  const wind = st === 'windup' || st === 'attack'
  const fr = wind ? B.wind : B.walk[Math.floor(tr.ph) % B.walk.length]
  let sc = 1, alpha = 1
  if (st === 'spawn') { sc = clamp(stT / 0.7, 0.05, 1); alpha = sc }
  if (st === 'dead') { sc = Math.max(0.1, 1 - stT * 3); alpha = sc }
  ctx.save()
  ctx.translate(m.x, m.y)
  if (st === 'spawn') { // portal under the emerging bug
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 1 - sc * 0.6
    ctx.drawImage(glow('#a050ff'), -r * 2, -r * 2, r * 4, r * 4)
    ctx.globalCompositeOperation = 'source-over'
    ctx.strokeStyle = '#c07cff'
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.ellipse(0, 0, r * 1.5 * (1 - sc * 0.3), r * 1.1 * (1 - sc * 0.3), t * 3, 0, TAU)
    ctx.stroke()
  }
  if (m.elite) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t * 5 + m.id)
    ctx.drawImage(glow('#ffcb3d'), -r * 2, -r * 2, r * 4, r * 4)
    ctx.globalCompositeOperation = 'source-over'
  }
  ctx.globalAlpha = alpha
  ctx.rotate(m.a || 0)
  let sx = sc, sy = sc
  if (st === 'attack') { sx *= 1.18; sy *= 0.9 }
  if (st === 'windup') { const q = Math.sin(t * 30) * 0.04; sx *= 0.94 + q; sy *= 1.06 - q }
  if (m.type === 'bomber' && st === 'windup') { const q = 1 + 0.12 * Math.abs(Math.sin(t * (8 + stT * 20))); sx *= q; sy *= q }
  ctx.scale(sx, sy)
  ctx.drawImage(m.elite ? fr.e : fr.n, -half, -half, half * 2, half * 2)
  const fl = clamp((m.flash || 0) * 8, 0, 1)
  if (fl > 0) { ctx.globalAlpha = alpha * fl; ctx.drawImage(fr.w, -half, -half, half * 2, half * 2) }
  ctx.globalAlpha = 1
  if (wind || m.type === 'bomber') { // eye / sac glow
    ctx.globalCompositeOperation = 'lighter'
    const ex = m.type === 'bomber' ? -r * 0.38 : r * 0.6, gr = m.type === 'bomber' ? r * 1.8 : r * 1.1
    ctx.globalAlpha = wind ? 0.6 + 0.4 * Math.sin(t * 25) : 0.25 + 0.1 * Math.sin(t * 4 + m.id)
    ctx.drawImage(glow(m.type === 'bomber' && wind ? '#ff3a1a' : '#ff8a1e'), ex - gr, -gr, gr * 2, gr * 2)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }
  ctx.restore()
  // status: drawn in its own pass above everything (draw)
}

// burrowed enemy: a travelling dirt mound + dust; can't be hit, so no UI
function mound(m, tr) {
  const r = (m.r || 14) * 1.1, x = m.x, y = m.y + 4, wob = Math.sin(tr.ph * 1.5) * 0.08
  ctx.beginPath()
  ctx.ellipse(x, y, r * (1 + wob), r * (0.55 - wob), 0, Math.PI, 0)
  ctx.closePath()
  fillInk(ctx, '#6b4a2e', 2)
  ctx.fillStyle = 'rgba(255,220,170,.35)'
  ctx.beginPath()
  ctx.ellipse(x - r * 0.25, y - r * 0.3, r * 0.4, r * 0.15, -0.2, 0, TAU)
  ctx.fill()
  for (let k = 0; k < 4; k++) {
    ctx.beginPath()
    ctx.arc(x + Math.cos(k * 1.7 + m.id) * r * 1.05, y + Math.sin(k * 2.3) * 2, 2.2 + (k % 2), 0, TAU)
    fillInk(ctx, '#7d5a3a', 1)
  }
  if (Math.random() < 0.15) part(K.DUST, x + rnd(-r, r), y, { c: '#8a7058', s: 6, life: 0.6, vz: 20 })
}

// ---- resistance + elite affix badges (v4): pre-rendered strips, one drawImage per enemy
const TAGS = [['mech', '#c9ced8'], ['blast', '#ff9a3a'], ['energy', '#b07cff']]
const badgeC = new Map()
function tagIcon(g, k) { // tiny glyphs inside a 40-px badge: bullet / bomb / plasma ring
  g.fillStyle = g.strokeStyle = '#fff'
  g.lineWidth = 5
  g.beginPath()
  if (k === 'mech') { g.moveTo(-12, -7); g.lineTo(6, -7); g.quadraticCurveTo(16, 0, 6, 7); g.lineTo(-12, 7); g.closePath(); g.fill() }
  else if (k === 'blast') { for (let q = 0; q < 16; q++) { const a = (q / 16) * TAU, rr = q % 2 ? 7 : 16; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) } g.closePath(); g.fill() }
  else { g.arc(0, 0, 11, 0, TAU); g.stroke(); g.beginPath(); g.arc(0, 0, 4, 0, TAU); g.fill() }
}
function resInfo(m) {
  const r = m.res || (resOf ? resOf(m.type, m.af ?? -1) : null)
  if (!r) return null
  const imm = (Array.isArray(r.e) ? r.e : []).filter(e => e >= 0 && e < 6), tags = TAGS.filter(([k]) => +r[k] > 0 && +r[k] < 0.8).map(([k]) => k)
  return imm.length || tags.length ? imm.join(',') + '|' + tags.join(',') : null
}
function resBadge(key) { // immune elements: glyph with a red slash; tag resistances: grey shield with an icon
  let c = badgeC.get(key)
  if (c) return c
  const [es, ts] = key.split('|'), imm = es ? es.split(',').map(Number) : [], tags = ts ? ts.split(',') : [], n = imm.length + tags.length
  c = S.canvas(n * 48, 48)
  const g = c.getContext('2d')
  imm.forEach((e, k) => {
    g.drawImage(markSprite(e, true), k * 48 + 2, 2, 44, 44)
    g.lineCap = 'round'
    for (const [w, cc] of [[11, INK], [6, '#ff3b30']]) { g.lineWidth = w; g.strokeStyle = cc; g.beginPath(); g.moveTo(k * 48 + 10, 10); g.lineTo(k * 48 + 38, 38); g.stroke() }
  })
  tags.forEach((tg, j) => {
    const cx = (imm.length + j) * 48 + 24
    g.save()
    g.translate(cx, 24)
    g.beginPath()
    g.moveTo(-19, -18); g.lineTo(19, -18); g.lineTo(19, 2); g.quadraticCurveTo(19, 16, 0, 22); g.quadraticCurveTo(-19, 16, -19, 2); g.closePath()
    g.fillStyle = INK; g.fill()
    g.lineWidth = 4; g.strokeStyle = TAGS.find(q => q[0] === tg)[1]; g.stroke()
    g.translate(0, 1)
    g.scale(0.85, 0.85)
    tagIcon(g, tg)
    g.restore()
  })
  badgeC.set(key, c)
  return c
}
const AFF_GLYPH = { fire: 1, ice: 0, shock: 2, acid: 3, gravity: 4, mirror: 5 }
function affBadge(af) {
  const key = 'af' + af
  let c = badgeC.get(key)
  if (c) return c
  const A = AFF[af] || {}, ic = A.icon || A.key || ''
  c = S.canvas(48, 48)
  const g = c.getContext('2d')
  g.translate(24, 24)
  g.fillStyle = '#ffcb3d'
  g.beginPath(); g.arc(0, 0, 23, 0, TAU); g.fill()
  g.fillStyle = INK
  g.beginPath(); g.arc(0, 0, 18, 0, TAU); g.fill()
  g.fillStyle = g.strokeStyle = '#ffcb3d'
  g.lineWidth = 4.5; g.lineCap = g.lineJoin = 'round'
  g.beginPath()
  if (AFF_GLYPH[ic] !== undefined) { g.drawImage(markSprite(AFF_GLYPH[ic], true), -17, -17, 34, 34) }
  else if (ic === 'fast') { for (const x of [-8, 2]) { g.moveTo(x - 4, -9); g.lineTo(x + 5, 0); g.lineTo(x - 4, 9) } g.stroke() }
  else if (ic === 'regen') { g.moveTo(0, -10); g.lineTo(0, 10); g.moveTo(-10, 0); g.lineTo(10, 0); g.stroke() }
  else if (ic === 'split') { g.moveTo(0, 11); g.lineTo(0, 0); g.lineTo(-8, -10); g.moveTo(0, 0); g.lineTo(8, -10); g.stroke() }
  else if (ic === 'armor') { g.moveTo(-9, -9); g.lineTo(9, -9); g.lineTo(9, 1); g.quadraticCurveTo(9, 8, 0, 11); g.quadraticCurveTo(-9, 8, -9, 1); g.closePath(); g.fill() }
  else { g.font = font(22); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText((A.name || '?')[0], 0, 1) }
  badgeC.set(key, c)
  return c
}
const resKey = new Map() // per enemy id: cached badge key (resistances don't change mid-life)
function badges(m, r) {
  let k = resKey.get(m.id)
  if (k === undefined) { k = resInfo(m); resKey.set(m.id, k); if (resKey.size > 600) resKey.delete(resKey.keys().next().value) }
  const sz = 10 * uiK, y = m.y + r + 6
  let x = m.x - Math.max(8, r * 0.9) - 2 - sz
  if (m.elite && m.af >= 0) { ctx.drawImage(affBadge(m.af), x - sz, y - sz, sz * 2, sz * 2); x -= sz * 2 }
  if (k) { const c = resBadge(k), w = (c.width / 48) * sz * 2; ctx.drawImage(c, x - w + sz, y - sz, w, sz * 2) }
}

// ---- element marks (v3 combos): ring + glyph badge, pre-rendered per element
const markC = new Map()
function markSprite(e, badge) {
  const key = e * 2 + (badge ? 1 : 0)
  let c = markC.get(key)
  if (c) return c
  const n = 96, g = (c = S.canvas(n, n)).getContext('2d'), cc = col(e)
  g.translate(n / 2, n / 2)
  g.lineJoin = g.lineCap = 'round'
  if (!badge) { // ring, drawn for radius 40 (scaled to the enemy)
    g.lineWidth = 9; g.strokeStyle = INK
    g.beginPath(); g.arc(0, 0, 40, 0, TAU); g.stroke()
    g.lineWidth = 5; g.strokeStyle = cc
    g.setLineDash([16, 5]); g.stroke(); g.setLineDash([])
  } else { // round ink badge with the element glyph
    g.fillStyle = INK
    g.beginPath(); g.arc(0, 0, 44, 0, TAU); g.fill()
    g.lineWidth = 6; g.strokeStyle = cc
    g.beginPath(); g.arc(0, 0, 38, 0, TAU); g.stroke()
    g.fillStyle = g.strokeStyle = cc
    g.lineWidth = 7
    g.beginPath()
    if (e === 0) { // snowflake
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * TAU, cx = Math.cos(a), sy = Math.sin(a)
        g.moveTo(0, 0); g.lineTo(cx * 25, sy * 25)
        g.moveTo(cx * 15, sy * 15); g.lineTo(cx * 15 + Math.cos(a + 0.8) * 9, sy * 15 + Math.sin(a + 0.8) * 9)
        g.moveTo(cx * 15, sy * 15); g.lineTo(cx * 15 + Math.cos(a - 0.8) * 9, sy * 15 + Math.sin(a - 0.8) * 9)
      }
      g.stroke()
    } else if (e === 1) { // flame
      g.moveTo(0, -28); g.bezierCurveTo(18, -10, 22, 6, 14, 18); g.bezierCurveTo(8, 27, -8, 27, -14, 18)
      g.bezierCurveTo(-20, 8, -14, -4, -6, -10); g.bezierCurveTo(-4, -2, 2, 0, 2, 2); g.bezierCurveTo(6, -10, 4, -18, 0, -28)
      g.fill()
    } else if (e === 2) { // bolt
      g.moveTo(6, -28); g.lineTo(-14, 4); g.lineTo(-1, 4); g.lineTo(-7, 28); g.lineTo(15, -6); g.lineTo(2, -6); g.closePath()
      g.fill()
    } else if (e === 3) { // drop
      g.moveTo(0, -27); g.bezierCurveTo(6, -14, 18, -2, 18, 10); g.arc(0, 10, 18, 0, Math.PI); g.bezierCurveTo(-18, -2, -6, -14, 0, -27)
      g.fill()
    } else if (e === 4) { // swirl
      for (let q = 0; q < 2.6 * TAU; q += 0.2) { const rr = 3 + q * 1.5; g.lineTo(Math.cos(q) * rr, Math.sin(q) * rr) }
      g.stroke()
    } else { // diamond
      g.moveTo(0, -27); g.lineTo(18, 0); g.lineTo(0, 27); g.lineTo(-18, 0); g.closePath()
      g.fill()
      g.strokeStyle = '#fff'; g.lineWidth = 3
      g.beginPath(); g.moveTo(0, -27); g.lineTo(0, 27); g.moveTo(-18, 0); g.lineTo(18, 0); g.stroke()
    }
  }
  markC.set(key, c)
  return c
}

function mark(m, r) {
  const e = m.mk
  if (!(e >= 0 && e < 6)) return
  const tr = track.get(m.id)
  let pop = 0
  if (tr) {
    if (tr.mk !== e) { tr.mk = e; tr.mkPop = 1 }
    pop = tr.mkPop = Math.max(0, (tr.mkPop || 0) - 0.06)
  }
  const fade = m.mkT == null ? 1 : clamp(m.mkT / 1, 0, 1)
  if (fade <= 0) return
  const x = m.x, y = m.y, rr = r * 1.3 * (1 + pop * 0.5), b = (11 + pop * 6) * uiK
  ctx.globalAlpha = 0.35 + 0.65 * fade
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(t * 1.5 + m.id)
  ctx.drawImage(markSprite(e, false), -rr * 1.2, -rr * 1.2, rr * 2.4, rr * 2.4)
  ctx.restore()
  const by = y - r - b - 6 + Math.sin(t * 5 + m.id) * 1.5
  ctx.drawImage(markSprite(e, true), x - b, by - b, b * 2, b * 2)
  ctx.globalAlpha = 1
}

function status(m, r) {
  if (under(m)) return
  const x = m.x, y = m.y
  mark(m, r)
  if (m.type !== 'boss' && m.st !== 'spawn') badges(m, r)
  if (m.shield > 0) {
    ctx.save()
    ctx.strokeStyle = '#62ffd6'
    ctx.lineWidth = 2
    ctx.globalAlpha = 0.7 + 0.2 * Math.sin(t * 6)
    ctx.beginPath()
    for (let k = 0; k <= 6; k++) { const a = (k / 6) * TAU + t * 0.5; ctx.lineTo(x + Math.cos(a) * r * 1.4, y + Math.sin(a) * r * 1.4) }
    ctx.stroke()
    ctx.fillStyle = 'rgba(98,255,214,.12)'
    ctx.fill()
    ctx.restore()
  }
  if (m.frozen > 0) {
    ctx.beginPath()
    for (const [a, b] of [[-1.2, -0.3], [-0.6, -1.15], [0.5, -1.05], [1.25, -0.2], [0.9, 0.9], [-0.3, 1.15], [-1.05, 0.7]]) ctx.lineTo(x + a * r, y + b * r)
    ctx.closePath()
    ctx.fillStyle = 'rgba(140,225,255,.6)'
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#e6fbff'
    ctx.stroke()
    ctx.fillStyle = 'rgba(255,255,255,.65)'
    ctx.beginPath()
    ctx.moveTo(x - 0.8 * r, y - 0.4 * r); ctx.lineTo(x - 0.4 * r, y - 0.95 * r); ctx.lineTo(x - 0.2 * r, y - 0.8 * r); ctx.lineTo(x - 0.6 * r, y - 0.25 * r)
    ctx.fill()
  } else if (m.slow > 0) {
    ctx.strokeStyle = 'rgba(160,235,255,.9)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(x, y, r * 1.05, 0.3, 2.8)
    ctx.stroke()
    if (Math.random() < 0.05) part(K.SNOW, x + rnd(-r, r), y + rnd(-r, r), { c: '#cdf6ff', s: 1.6, life: 0.5 })
  }
  if (m.burn > 0) {
    for (let k = 0; k < Math.min(3, m.burn); k++) flame(x + (k - 1) * r * 0.5, y - r * 0.2 + (k % 2) * 4, 9 + 4 * Math.sin(t * 13 + k + m.id), k)
    if (Math.random() < 0.15 * m.burn) part(K.EMBER, x + rnd(-r, r) * 0.6, y, { c: '#ff8a2a', s: 2, vz: 60, life: 0.7 })
  }
  if (m.acid > 0) {
    ctx.fillStyle = 'rgba(160,240,60,.8)'
    for (let k = 0; k < 3; k++) {
      const a = k * 2.1 + m.id
      ctx.beginPath()
      ctx.arc(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.4, r * 0.18, 0, TAU)
      ctx.fill()
    }
    if (Math.random() < 0.08) part(K.DROP, x + rnd(-r, r) * 0.5, y, { c: '#adf54f', s: 2.2, vz: 10, g: 300, life: 0.6 })
  }
  if (m.crystal > 0) {
    for (let k = 0; k < Math.min(3, m.crystal) * 2; k++) {
      const a = k * 1.05 + m.id * 0.3
      crystal(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, a, r * 0.6, col(5))
    }
  }
  const shr = m.shrapnel ?? m.link ?? 0
  if (shr > 0) { // metal splinters stuck in the carapace
    for (let k = 0; k < Math.min(5, shr); k++) {
      const a = k * 2.4 + m.id, px = x + Math.cos(a) * r * 0.5, py = y + Math.sin(a) * r * 0.45
      ctx.save()
      ctx.translate(px, py)
      ctx.rotate(a + 0.6)
      ctx.beginPath()
      ctx.moveTo(-3, -1.3); ctx.lineTo(4, 0); ctx.lineTo(-3, 1.3)
      ctx.closePath()
      fillInk(ctx, '#d8dde6', 1)
      ctx.restore()
    }
  }
  if (m.pull > 0) {
    ctx.save()
    ctx.strokeStyle = col(4)
    ctx.lineWidth = 2
    ctx.globalCompositeOperation = 'lighter'
    for (let k = 0; k < 3; k++) {
      ctx.beginPath()
      ctx.arc(x, y, r * (1.2 + k * 0.25), -t * 6 + k * 2, -t * 6 + k * 2 + 1.4)
      ctx.stroke()
    }
    ctx.restore()
  }
  if (m.stun > 0) {
    ctx.save()
    ctx.translate(x, y - r - 6)
    ctx.strokeStyle = col(2)
    ctx.lineWidth = 2
    for (let k = 0; k < 3; k++) {
      const a = t * 8 + (k / 3) * TAU, px = Math.cos(a) * r * 0.7, py = Math.sin(a) * 4
      ctx.beginPath()
      ctx.moveTo(px - 3, py - 3); ctx.lineTo(px + 1, py); ctx.lineTo(px - 1, py + 1); ctx.lineTo(px + 3, py + 4)
      ctx.stroke()
    }
    ctx.restore()
  }
  if (m.max > 0 && m.hp < m.max && m.hp > 0 && m.st !== 'dead') {
    const w = Math.max(16, r * 1.8), q = clamp(m.hp / m.max, 0, 1)
    ctx.fillStyle = INK
    ctx.fillRect(x - w / 2 - 1, y + r + 4, w + 2, 4.5)
    ctx.fillStyle = m.elite ? '#ffcb3d' : '#ff4f5e'
    ctx.fillRect(x - w / 2, y + r + 5, w * q, 2.5)
    if (m.shield > 0) { ctx.fillStyle = '#62ffd6'; ctx.fillRect(x - w / 2, y + r + 5, w * clamp(m.shield / m.max, 0, 1), 1.2) }
  }
}

function worm(m, tr) {
  const a = m.a || 0, ca = Math.cos(a), sa = Math.sin(a)
  const v = Math.abs(ca) > 0.6 ? (ca < 0 ? 2 : 3) : sa > 0 ? 0 : 1
  const V = S.worm[v], r = m.r || 16
  if (!V) {
    ctx.beginPath()
    ctx.ellipse(m.x, m.y - r, r * 0.7, r * 1.4, 0, 0, TAU)
    fillInk(ctx, '#f2d02a', 2)

    return
  }
  const st = m.st || 'move', stT = m.stT || 0, h = r * 4.2, w = h * V.ratio
  let sx = 1 + Math.sin(tr.ph * 0.6 + m.id) * 0.05, sy = 2 - sx
  if (st === 'windup') { const q = clamp(stT / 0.9, 0, 1); sy = 1 + q * 0.16 + Math.sin(t * 40) * 0.02 * q; sx = 1 - q * 0.08 }
  if (st === 'attack') { sx = 1.22; sy = 0.82 }
  if (st === 'spawn') { const q = clamp(stT / 0.7, 0.05, 1); sx *= q; sy *= q }
  ctx.save()
  ctx.translate(m.x, m.y + r * 0.6)
  ctx.rotate(Math.sin(tr.ph * 0.4) * 0.05)
  ctx.scale(sx, sy)
  if (m.elite) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.4
    ctx.drawImage(glow('#ffcb3d'), -w * 0.8, -h * 1.1, w * 1.6, h * 1.3)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }
  ctx.drawImage(V.n, -w / 2, -h, w, h)
  const fl = clamp((m.flash || 0) * 8, 0, 1)
  if (fl > 0) { ctx.globalAlpha = fl; ctx.drawImage(V.w, -w / 2, -h, w, h); ctx.globalAlpha = 1 }
  const bx = -w / 2 + V.bell[0] * w, by = -h + V.bell[1] * h
  if (st === 'windup' || st === 'attack') { // trumpet bell inflating / blasting
    const q = st === 'attack' ? 1 : clamp(stT / 0.9, 0, 1)
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.5 + q * 0.5
    const gr = r * (0.8 + q * 1.6)
    ctx.drawImage(glow('#ffb03a'), bx - gr, by - gr, gr * 2, gr * 2)
    ctx.globalCompositeOperation = 'source-over'
    ctx.strokeStyle = '#ffe14d'
    ctx.lineWidth = 2
    for (let k = 0; k < 3; k++) {
      const rr = ((t * 2 + k / 3) % 1) * r * 1.4 * q
      ctx.globalAlpha = 1 - rr / (r * 1.4 + 0.01)
      ctx.beginPath()
      ctx.arc(bx, by, rr, 0, TAU)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  ctx.restore()

}

function boss(m, s) {
  const r = m.r || 44, ph = s.boss?.phase ?? m.phase ?? 1, st = m.st || 'move'
  const wind = st === 'windup' || st === 'attack', fl = clamp((m.flash || 0) * 8, 0, 1)
  const tr = track.get(m.id), wk = tr ? tr.ph * 0.5 : t * 4
  ctx.save()
  ctx.translate(m.x, m.y)
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = 0.35 + (wind ? 0.3 : 0)
  ctx.drawImage(glow(ph >= 3 ? '#ff3a1a' : '#a050ff'), -r * 2.5, -r * 2.5, r * 5, r * 5)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.rotate(m.a || 0)
  ctx.scale(r / 56, r / 56)
  const lw = 3
  const leg = (hx, hy, ang, l, phase) => {
    const sw = Math.sin(wk + phase) * 0.25, a1 = ang + sw, kx = hx + Math.cos(a1) * l, ky = hy + Math.sin(a1) * l
    const a2 = a1 + (hy > 0 ? 0.9 : -0.9)
    outlined(ctx, 9, S.BUG.leg, hx, hy, kx, ky, kx + Math.cos(a2) * l * 0.9, ky + Math.sin(a2) * l * 0.9)
    spikeAt(kx, ky, a1 - (hy > 0 ? 1 : -1), 8)
  }
  for (const s2 of [-1, 1]) for (let k = 0; k < 4; k++) leg(10 - k * 22, s2 * 26, s2 * (0.7 + k * 0.5), 40, k + (s2 > 0 ? Math.PI : 0))
  for (let k = 3; k >= 1; k--) {
    ctx.beginPath()
    ctx.ellipse(-30 - k * 24, Math.sin(t * 3 - k) * 4, 34 - k * 5, 30 - k * 4, 0, 0, TAU)
    bossFill(lw, ph, fl)
  }
  ctx.beginPath()
  ctx.ellipse(-6, 0, 52, 46, 0, 0, TAU)
  bossFill(lw, ph, fl)
  ctx.strokeStyle = S.BUG.dark
  ctx.lineWidth = 2
  for (const k of [-22, 4]) { ctx.beginPath(); ctx.ellipse(k, 0, 18, 40, 0, -1.3, 1.3); ctx.stroke() }
  for (let k = 0; k < 7; k++) spikeAt(-50 + k * 12, -40 + Math.abs(k - 3) * 3, -Math.PI / 2 - 0.3, 12)
  for (let k = 0; k < 7; k++) spikeAt(-50 + k * 12, 40 - Math.abs(k - 3) * 3, Math.PI / 2 + 0.3, 12)
  if (ph >= 2) { // glowing lava cracks
    ctx.globalCompositeOperation = 'lighter'
    ctx.strokeStyle = '#ff7a1a'
    ctx.lineWidth = 2.5
    ctx.globalAlpha = 0.7 + 0.3 * Math.sin(t * 6)
    for (const [x0, y0, x1, y1, x2, y2] of [[-40, -20, -20, -5, -5, -22], [-30, 25, -10, 10, 10, 26], [-70, -8, -58, 8, -72, 20]]) {
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke()
    }
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }
  if (ph >= 3) { // exposed core
    const pr = 14 + 3 * Math.sin(t * 8)
    ctx.beginPath()
    ctx.arc(-12, 0, pr, 0, TAU)
    const gr = ctx.createRadialGradient(-12, 0, 2, -12, 0, pr)
    gr.addColorStop(0, '#fff4b0')
    gr.addColorStop(0.5, '#ff7a1a')
    gr.addColorStop(1, '#b0201a')
    fillInk(ctx, gr, lw)
  }
  const raise = wind ? 1 : 0
  for (const s2 of [-1, 1]) { // claws
    const ex = 46 - raise * 10, ey = s2 * (40 + raise * 18), tx = 82 - raise * 16, ty = s2 * (16 + raise * 36)
    outlined(ctx, 10, S.BUG.base, 30, s2 * 28, ex, ey)
    ctx.beginPath()
    ctx.moveTo(ex - 4, ey)
    ctx.quadraticCurveTo(ex + 30, ey + s2 * 14, tx, ty)
    ctx.quadraticCurveTo(ex + 14, ey - s2 * 2, ex + 4, ey - s2 * 8)
    ctx.closePath()
    fillInk(ctx, ph >= 3 ? '#ff9a6a' : '#cfa6f5', lw)
  }
  const open = 0.25 + 0.2 * Math.sin(t * 5) + raise * 0.3
  for (const s2 of [-1, 1]) { // mandibles
    ctx.save()
    ctx.translate(66, s2 * 10)
    ctx.rotate(s2 * open)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.quadraticCurveTo(24, s2 * 10, 30, -s2 * 4)
    ctx.lineTo(22, s2 * 2)
    ctx.quadraticCurveTo(14, s2 * 6, 2, s2 * 8)
    ctx.closePath()
    fillInk(ctx, '#e6d6b8', lw)
    ctx.restore()
  }
  ctx.beginPath()
  ctx.ellipse(52, 0, 24, 26, 0, 0, TAU)
  bossFill(lw, ph, fl)
  for (const [x, y] of [[-6, -12], [-6, 12], [6, -24], [6, 24]]) spikeAt(50 + x, y, Math.atan2(y, -10), 14)
  for (const [x, y, rr] of [[64, -8, 5], [64, 8, 5], [58, -17, 3.6], [58, 17, 3.6], [70, 0, 3.2], [52, -8, 3], [52, 8, 3]]) {
    ctx.beginPath()
    ctx.arc(x, y, rr, 0, TAU)
    fillInk(ctx, wind ? '#ffe36b' : '#ff7b14', 1.5)
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.arc(x - rr * 0.3, y - rr * 0.3, rr * 0.3, 0, TAU)
    ctx.fill()
  }
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = wind ? 0.9 : 0.45
  ctx.drawImage(glow('#ff8a1e'), 36, -30, 60, 60)
  ctx.restore()
}

function bossFill(lw, ph, fl) {
  const gr = ctx.createLinearGradient(0, -50, 0, 50)
  gr.addColorStop(0, fl > 0.3 ? '#ffffff' : ph >= 3 ? '#b0507a' : S.BUG.light)
  gr.addColorStop(0.5, fl > 0.3 ? '#f0e0ff' : S.BUG.base)
  gr.addColorStop(1, S.BUG.dark)
  fillInk(ctx, gr, lw)
}

function spikeAt(x, y, a, l) {
  const w = l * 0.35
  ctx.beginPath()
  ctx.moveTo(x + Math.cos(a + 1.57) * w, y + Math.sin(a + 1.57) * w)
  ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l)
  ctx.lineTo(x - Math.cos(a + 1.57) * w, y - Math.sin(a + 1.57) * w)
  ctx.closePath()
  fillInk(ctx, S.BUG.rim, 1.8)
}

function barrel(b) {
  const r = b.r || 14, x = b.x, y = b.y, top = y - r * 1.5, bot = y + r * 0.45
  const low = b.max ? b.hp / b.max : b.hp < 15 ? 0.3 : 1
  ctx.save()
  const gr = ctx.createLinearGradient(x - r, 0, x + r, 0)
  gr.addColorStop(0, '#e2553e')
  gr.addColorStop(0.35, '#c8322a')
  gr.addColorStop(1, '#6e1512')
  ctx.beginPath()
  ctx.moveTo(x - r, top)
  ctx.lineTo(x - r, bot)
  ctx.ellipse(x, bot, r, r * 0.4, 0, Math.PI, 0, true)
  ctx.lineTo(x + r, top)
  ctx.closePath()
  fillInk(ctx, gr, 2)
  ctx.strokeStyle = 'rgba(20,0,0,.6)'
  ctx.lineWidth = 1.5
  for (const q of [0.3, 0.72]) {
    ctx.beginPath()
    ctx.ellipse(x, top + (bot - top) * q, r, r * 0.4, 0, 0, Math.PI)
    ctx.stroke()
  }
  const sy = top + (bot - top) * 0.52
  ctx.beginPath()
  ctx.moveTo(x - 1, sy - 7); ctx.lineTo(x + 6, sy + 5); ctx.lineTo(x - 8, sy + 5)
  ctx.closePath()
  fillInk(ctx, '#ffd23f', 1.2)
  ctx.fillStyle = INK
  ctx.fillRect(x - 1.8, sy - 2, 1.6, 4)
  ctx.beginPath()
  ctx.ellipse(x, top, r, r * 0.4, 0, 0, TAU)
  fillInk(ctx, '#a32a22', 2)
  ctx.beginPath()
  ctx.ellipse(x - r * 0.3, top, r * 0.22, r * 0.1, 0, 0, TAU)
  fillInk(ctx, '#7a1c16', 1)
  if (low < 0.6) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.4 + 0.4 * Math.sin(t * 14)
    ctx.drawImage(glow('#ff5a1a'), x - r * 2, top - r * 1.5, r * 4, r * 4)
    if (Math.random() < 0.1) part(K.SMOKE, x, top, { c: '#4a4450', s: 6, vz: 40, life: 1 })
  }
  ctx.restore()
}

// ============================================================ projectiles
function glowAt(x, y, r, c, a) {
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = a
  ctx.drawImage(glow(c), x - r, y - r, r * 2, r * 2)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
}

function streak(x, y, a, len, w, c) {
  ctx.lineCap = 'round'
  ctx.strokeStyle = INK
  ctx.globalAlpha = 0.5
  ctx.lineWidth = w + 2
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - Math.cos(a) * len, y - Math.sin(a) * len)
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.strokeStyle = c
  ctx.lineWidth = w
  ctx.stroke()
  ctx.strokeStyle = '#fffbe6'
  ctx.lineWidth = w * 0.45
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - Math.cos(a) * len * 0.5, y - Math.sin(a) * len * 0.5)
  ctx.stroke()
}

function bullets(s) {
  const seen = new Set()
  for (const b of s.bs || []) {
    seen.add(b.id)
    let mt = bmeta.get(b.id)
    if (!mt) { mt = { x: b.x, y: b.y, life: b.life || 1 }; bmeta.set(b.id, mt) }
    const blast = b.w === 4 || b.w === 5, fc = blast ? fillCol(b.fill ?? curPs.find(q => (q.i ?? 0) === b.i)?.fill) : null
    const c = fc || col(b.e), a = Math.atan2(b.dy || 0, b.dx || 1), sp = Math.hypot(b.dx || 0, b.dy || 0)
    const lift = 14 * clamp(1 - Math.hypot(b.x - mt.x, b.y - mt.y) / 70, 0, 1), w = b.w | 0
    if (w === 4) { // drum grenade: arcing shell with ground shadow
      const q = clamp(1 - (b.life ?? 0) / mt.life, 0, 1), z = Math.sin(q * Math.PI) * 55 + lift * (1 - q)
      shadow(b.x, b.y + 2, 7, 3.5, 0.55)
      ctx.save()
      ctx.translate(b.x, b.y - z)
      ctx.rotate(t * 12)
      ctx.beginPath()
      ctx.roundRect(-6, -4, 12, 8, 4)
      fillInk(ctx, '#6b7a3a', 1.6)
      ctx.fillStyle = '#e7b52c'
      ctx.fillRect(-1, -4, 2.5, 8)
      ctx.fillStyle = c
      ctx.fillRect(fc ? 2 : 4, fc ? -4 : -1.5, fc ? 4 : 2, fc ? 8 : 3)
      ctx.restore()
      if (Math.random() < 0.5) part(K.SMOKE, b.x, b.y - z, { c: '#8a8690', s: 3.5, life: 0.4, drag: 1 })
      glowAt(b.x, b.y - z, 22, c, 0.5)
      continue
    }
    const x = b.x, y = b.y - lift
    if (w === 5) { // rocket with smoke trail
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(a)
      ctx.globalCompositeOperation = 'lighter'
      ctx.drawImage(glow('#ffb040'), -26, -9, 18, 18)
      ctx.globalCompositeOperation = 'source-over'
      ctx.beginPath()
      ctx.moveTo(-10, -3.5); ctx.lineTo(4, -3.5); ctx.quadraticCurveTo(10, 0, 4, 3.5); ctx.lineTo(-10, 3.5)
      ctx.closePath()
      fillInk(ctx, '#8a9060', 1.5)
      ctx.beginPath()
      ctx.moveTo(-10, -3.5); ctx.lineTo(-14, -7); ctx.lineTo(-12, 0); ctx.lineTo(-14, 7); ctx.lineTo(-10, 3.5)
      fillInk(ctx, '#c8322a', 1.2)
      ctx.fillStyle = c
      ctx.fillRect(fc ? -4 : 1, -3.5, fc ? 6 : 2, 7)
      ctx.restore()
      part(K.SMOKE, x - Math.cos(a) * 12, y - Math.sin(a) * 12, { c: '#b0aab4', s: 5, life: 0.8, drag: 1, vx: rnd(-15, 15), vy: rnd(-15, 15) })
      if (Math.random() < 0.6) part(K.EMBER, x - Math.cos(a) * 12, y - Math.sin(a) * 12, { c: '#ff9a3a', s: 2, life: 0.25 })
      glowAt(x, y, 30, '#ffa040', 0.6)
      continue
    }
    if (w === 3) { // plasma bolt (if the engine sends one besides the beam event)
      streak(x, y, a, 26, 6, c)
      glowAt(x, y, 30, c, 0.8)
      continue
    }
    // ballistic tracers: pistol bright, smg short, minigun thin + dense
    const len = clamp(sp * (w === 2 ? 0.03 : 0.04), 8, w === 0 ? 36 : 26)
    streak(x, y, a, len, w === 0 ? 4 : w === 1 ? 3 : 2.4, w === 2 ? '#ffb347' : '#ffd36a')
    glowAt(x, y, w === 0 ? 18 : 12, c, w === 2 ? 0.35 : 0.5)
  }
  for (const id of bmeta.keys()) if (!seen.has(id)) bmeta.delete(id)
}

function enemyShots(s) {
  for (const b of s.es || []) {
    const r = b.r || 6, a = Math.atan2(b.dy || 0, b.dx || 1)
    if (b.kind === 'sonic') {
      ctx.save()
      ctx.translate(b.x, b.y)
      ctx.rotate(a)
      for (let k = 0; k < 3; k++) {
        ctx.strokeStyle = INK
        ctx.lineWidth = 5
        ctx.beginPath()
        ctx.arc(-k * 6, 0, r + k * 3, -0.9, 0.9)
        ctx.stroke()
        ctx.strokeStyle = k % 2 ? '#ff7fb0' : '#ffe14d'
        ctx.lineWidth = 3
        ctx.stroke()
      }
      ctx.restore()
      glowAt(b.x, b.y, r * 3, '#ffd03a', 0.5)
    } else if (b.kind === 'spit') {
      ctx.beginPath()
      ctx.ellipse(b.x, b.y, r * 1.3, r, a, 0, TAU)
      fillInk(ctx, '#8fe03a', 1.6)
      ctx.fillStyle = '#d8ff9a'
      ctx.beginPath()
      ctx.arc(b.x - r * 0.3, b.y - r * 0.3, r * 0.35, 0, TAU)
      ctx.fill()
      if (Math.random() < 0.3) part(K.DROP, b.x, b.y, { c: '#8fe03a', s: 2, g: 200, life: 0.4 })
      glowAt(b.x, b.y, r * 3, '#9cff3a', 0.4)
    } else {
      ctx.beginPath()
      ctx.arc(b.x, b.y, r, 0, TAU)
      const gr = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, r)
      gr.addColorStop(0, '#fff4c0')
      gr.addColorStop(0.5, b.kind === 'boss' ? '#ff6a1a' : '#ff3a5a')
      gr.addColorStop(1, '#6a1a8a')
      fillInk(ctx, gr, 2)
      glowAt(b.x, b.y, r * 3.5, '#ff6a1a', 0.6)
    }
  }
}

function beams() {
  for (const b of BEAMS) {
    const m = muzzle[b.p] || { x: b.x, y: b.y }, c = col(b.e), q = b.life / b.max
    const dx = b.tx - m.x, dy = b.ty - m.y, l = Math.hypot(dx, dy) || 1
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(m.x, m.y)
    for (let k = 1; k < 12; k++) {
      const u = k / 12, j = Math.sin(u * 30 - t * 50) * 2.5 * q
      ctx.lineTo(m.x + dx * u - (dy / l) * j, m.y + dy * u + (dx / l) * j)
    }
    ctx.lineTo(b.tx, b.ty)
    ctx.strokeStyle = INK
    ctx.lineWidth = 10 * q + 3
    ctx.stroke()
    ctx.globalCompositeOperation = 'lighter'
    ctx.strokeStyle = rgba(c, 0.35)
    ctx.lineWidth = 22 * q + 4
    ctx.stroke()
    ctx.strokeStyle = c
    ctx.lineWidth = 8 * q + 1
    ctx.stroke()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 3 * q + 0.5
    ctx.stroke()
    ctx.restore()
    glowAt(b.tx, b.ty, 30, c, 0.9 * q)
    glowAt(m.x, m.y, 24, c, 0.9 * q)
  }
}

function arcs() {
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineJoin = 'round'
  for (const A of ARCS) {
    const q = A.life / A.max, dx = A.tx - A.x, dy = A.ty - A.y, l = Math.hypot(dx, dy) || 1, n = Math.max(3, Math.ceil(l / 14))
    ctx.beginPath()
    ctx.moveTo(A.x, A.y)
    for (let k = 1; k < n; k++) {
      const u = k / n, j = rnd(-1, 1) * Math.min(12, l * 0.15)
      ctx.lineTo(A.x + dx * u - (dy / l) * j, A.y + dy * u + (dx / l) * j)
    }
    ctx.lineTo(A.tx, A.ty)
    ctx.strokeStyle = rgba(A.c || '#ffe13c', 0.55 * q)
    ctx.lineWidth = 7
    ctx.stroke()
    ctx.strokeStyle = `rgba(255,255,255,${q})`
    ctx.lineWidth = 2
    ctx.stroke()
  }
  ctx.restore()
}

function drawParticles(add) {
  ctx.save()
  if (add) ctx.globalCompositeOperation = 'lighter'
  for (const p of P) {
    if (p.life <= 0 || ADD.has(p.k) !== add) continue
    const q = p.life / p.max, y = p.y - p.z
    switch (p.k) {
      case K.SPARK:
        ctx.globalAlpha = q
        ctx.strokeStyle = p.c
        ctx.lineWidth = p.s
        ctx.beginPath()
        ctx.moveTo(p.x, y)
        ctx.lineTo(p.x - p.vx * 0.03, y - p.vy * 0.03)
        ctx.stroke()
        break
      case K.EMBER:
      case K.SNOW: {
        ctx.globalAlpha = q * (p.k === K.EMBER ? 0.6 + 0.4 * Math.sin(p.life * 40) : 1)
        const r = p.s * 2.5
        ctx.drawImage(glow(p.c), p.x - r, y - r, r * 2, r * 2)
        break
      }
      case K.STAR:
        ctx.globalAlpha = q
        ctx.fillStyle = p.c
        ctx.beginPath()
        for (let k = 0; k < 16; k++) {
          const a = p.rot + (k / 16) * TAU, r = p.s * (k % 2 ? 0.45 : 1) * (1.2 - q * 0.4)
          ctx.lineTo(p.x + Math.cos(a) * r, y + Math.sin(a) * r)
        }
        ctx.fill()
        break
      case K.SWIRL:
        ctx.globalAlpha = q
        ctx.drawImage(glow(p.c), p.x - 5, y - 5, 10, 10)
        break
      case K.SMOKE:
      case K.DUST: {
        const r = p.s * (1 + (1 - q) * 1.8)
        ctx.globalAlpha = q * (p.k === K.SMOKE ? 0.3 : 0.3)
        ctx.drawImage(puff(p.c), p.x - r, y - r, r * 2, r * 2)
        break
      }
      case K.FIRE: {
        const r = p.s * (0.6 + (1 - q) * 0.8)
        ctx.globalAlpha = Math.min(0.35, q * 0.7)
        ctx.beginPath()
        ctx.arc(p.x, y, r, 0, TAU)
        ctx.fillStyle = q > 0.5 ? '#ff7a1a' : '#5a3a3a'
        ctx.fill()
        if (q > 0.4) {
          ctx.beginPath()
          ctx.arc(p.x - r * 0.15, y - r * 0.15, r * 0.6, 0, TAU)
          ctx.fillStyle = p.c === '#ff8a2a' ? '#ffd34a' : p.c
          ctx.fill()
        }
        break
      }
      case K.RING: {
        const r = p.s * (1 - q * q) + 2
        ctx.globalAlpha = q
        ctx.globalAlpha = q * 0.7
        ctx.lineWidth = 2.5 * q + 1
        ctx.strokeStyle = INK
        ctx.beginPath()
        ctx.arc(p.x, y, r, 0, TAU)
        ctx.stroke()
        ctx.lineWidth = 1.6 * q + 0.5
        ctx.strokeStyle = p.c
        ctx.stroke()
        break
      }
      default: { // SHARD, GIB, CHUNK, CASING, DROP
        ctx.globalAlpha = Math.min(1, q * 3)
        ctx.save()
        ctx.translate(p.x, y)
        ctx.rotate(p.rot)
        ctx.beginPath()
        const s = p.s
        if (p.k === K.SHARD) { ctx.moveTo(-s, -s * 0.3); ctx.lineTo(s * 1.2, 0); ctx.lineTo(-s, s * 0.3) }
        else if (p.k === K.CASING) ctx.rect(-s, -s * 0.45, s * 2, s * 0.9)
        else if (p.k === K.DROP) ctx.arc(0, 0, s * 0.8, 0, TAU)
        else { ctx.moveTo(-s, -s * 0.6); ctx.lineTo(s * 0.8, -s * 0.8); ctx.lineTo(s, s * 0.5); ctx.lineTo(-s * 0.4, s * 0.8) }
        ctx.closePath()
        fillInk(ctx, p.c, 1.2)
        ctx.restore()
      }
    }
  }
  ctx.restore()
}

// ============================================================ lighting
// Ambient = the map's tint darkened, lightly laid over the painted art; players and blasts punch light into it.
function lightPass(s, tint) {
  const g = lightG, n = parseInt(String(tint || '#8fb0ff').slice(1, 7), 16) || 0x8fb0ff
  const ar = ((n >> 16) * 0.12) | 0, ag = (((n >> 8) & 255) * 0.1) | 0, ab = ((n & 255) * 0.16) | 0
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.globalCompositeOperation = 'source-over'
  g.globalAlpha = 1
  g.clearRect(0, 0, lightC.width, lightC.height)
  g.fillStyle = alarm > 0 ? `rgba(60,4,10,${0.2 + alarm * 0.04})` : `rgba(${ar},${ag},${ab},.22)`
  g.fillRect(0, 0, lightC.width, lightC.height)
  g.setTransform(lightC.width / W, 0, 0, lightC.height / H, 0, 0)
  g.globalCompositeOperation = 'destination-out'
  const white = glow('#ffffff'), hole = (x, y, r, a) => { g.globalAlpha = clamp(a, 0, 1); g.drawImage(white, x - r, y - r, r * 2, r * 2) }
  hole((viewL + viewR) / 2, (viewT + viewB) / 2, (viewR - viewL) * 0.42, 0.6)
  for (const p of s.ps || []) if (p && !p.off) hole(p.x, p.y, 150, 0.8)
  for (const L of LIGHTS) hole(L.x, L.y, L.r, L.i * (L.life / L.max) * 1.2)
  g.globalAlpha = 1
  ctx.drawImage(lightC, 0, 0, W, H)
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  for (const L of LIGHTS) {
    ctx.globalAlpha = clamp(L.i * (L.life / L.max) * 0.3, 0, 1)
    ctx.drawImage(glow(L.c), L.x - L.r * 0.6, L.y - L.r * 0.6, L.r * 1.2, L.r * 1.2)
  }
  ctx.restore()
}

// ============================================================ off-screen arrows (screen space)
const THREAT = ['#ff9a2a', '#ffcb3d', '#ff3b30', '#d14bff']
function edgeArrows(ms, ps, me) {
  const top = Math.min(HUD, ch * 0.2), cx = cw / 2, cy = (top + ch) / 2, hw = cw / 2 - 24, hh = (ch - top) / 2 - 24
  const inView = (x, y, pad) => x > -pad && x < cw + pad && y > top - pad && y < ch + pad
  const edge = a => { const c = Math.cos(a), sn = Math.sin(a), k = Math.min(hw / Math.abs(c || 1e-6), hh / Math.abs(sn || 1e-6)); return [cx + c * k, cy + sn * k] }
  const bins = new Map()
  for (const m of ms) {
    if (m.st === 'dead') continue
    const x = m.x * scale + ox, y = m.y * scale + oy
    if (inView(x, y, 10)) continue
    const k = ((Math.round((Math.atan2(y - cy, x - cx) / TAU) * 16) % 16) + 16) % 16
    const th = m.type === 'boss' ? 3 : m.st === 'windup' || m.st === 'attack' || m.type === 'bomber' ? 2 : m.elite || m.type === 'tank' ? 1 : 0
    const b = bins.get(k)
    if (b) { b.n++; b.th = Math.max(b.th, th) } else bins.set(k, { n: 1, th })
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.lineJoin = 'round'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const [k, b] of bins) {
    const a = (k / 16) * TAU, [x, y] = edge(a), sz = (b.th === 3 ? 20 : 12) * (1 + 0.12 * Math.sin(t * 8 + k))
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(a)
    ctx.beginPath()
    ctx.moveTo(sz, 0); ctx.lineTo(-sz * 0.7, -sz * 0.8); ctx.lineTo(-sz * 0.35, 0); ctx.lineTo(-sz * 0.7, sz * 0.8); ctx.closePath()
    fillInk(ctx, THREAT[b.th], 3)
    ctx.restore()
    if (b.n > 1) {
      const lx = x - Math.cos(a) * (sz + 12), ly = y - Math.sin(a) * (sz + 12)
      ctx.font = bfont(15); ctx.lineWidth = 4; ctx.strokeStyle = INK; ctx.strokeText(b.n, lx, ly); ctx.fillStyle = '#fff'; ctx.fillText(b.n, lx, ly)
    }
  }
  for (const p of ps) { // partner (or yourself, mid-transition) outside the frame: coloured portrait arrow
    if (!p || p.off) continue
    const x = p.x * scale + ox, y = (p.y - 20) * scale + oy
    if (inView(x, y, -10)) continue
    const a = Math.atan2(y - cy, x - cx), [ex, ey] = edge(a), c = TEAM[p.i ?? 0] || '#fff', R = 22
    const px = ex - Math.cos(a) * 14, py = ey - Math.sin(a) * 14
    ctx.save()
    ctx.translate(px, py)
    ctx.save()
    ctx.rotate(a)
    ctx.beginPath(); ctx.moveTo(R + 14, 0); ctx.lineTo(R - 2, -12); ctx.lineTo(R - 2, 12); ctx.closePath()
    fillInk(ctx, c, 3)
    ctx.restore()
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU)
    ctx.fillStyle = INK; ctx.fill()
    const hd = S.heads[p.i ?? 0]?.[0]
    if (hd) {
      ctx.save(); ctx.clip()
      const f = (R * 2.1) / Math.max(hd.w, hd.h)
      ctx.drawImage(hd.img, -hd.w * f / 2, -hd.h * f / 2 + 2, hd.w * f, hd.h * f)
      ctx.restore()
    }
    ctx.lineWidth = 4; ctx.strokeStyle = p.down ? (Math.sin(t * 10) > 0 ? '#ff4040' : c) : c
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke()
    const o = ps.find(q => (q.i ?? 0) === me && q !== p), d = o ? Math.hypot(p.x - o.x, p.y - o.y) : Math.hypot(p.x - cam.x, p.y - cam.y)
    const ly = py > ch - 60 ? -R - 12 : R + 13 // distance under the portrait (above it at the bottom edge)
    ctx.font = bfont(15); ctx.lineWidth = 4; ctx.strokeStyle = INK
    ctx.strokeText(Math.round(d / 25) + ' m', 0, ly); ctx.fillStyle = c; ctx.fillText(Math.round(d / 25) + ' m', 0, ly)
    if (p.down) { ctx.font = font(13); ctx.strokeText('OŽIV!', 0, -ly); ctx.fillStyle = '#ff5a5a'; ctx.fillText('OŽIV!', 0, -ly) }
    ctx.restore()
  }
}

// ============================================================ in-world UI
function worldUI(s, view) {
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  for (const p of s.ps || []) {
    if (!p) continue
    const i = p.i ?? 0, c = TEAM[i] || '#fff', x = p.x
    let top = p.y + FEET - 84
    if (top < viewT) top = p.y + FEET + 18 // under the DOM HUD → put the tag below the feet
    const aim = view.aim?.[i]
    if (aim && !p.down && !p.off) reticle(aim.x, aim.y, c, muzzle[i])
    if (p.down) {
      const q = clamp((p.rev || 0) / REVIVE, 0, 1), y = p.y + 4
      ctx.lineWidth = 6
      ctx.strokeStyle = INK
      ctx.beginPath()
      ctx.arc(x, y, 34, 0, TAU)
      ctx.stroke()
      ctx.setLineDash([6, 6])
      ctx.lineDashOffset = -t * 20
      ctx.lineWidth = 2.5
      ctx.strokeStyle = rgba(c, 0.8)
      ctx.stroke()
      ctx.setLineDash([])
      if (q > 0) {
        ctx.lineWidth = 5
        ctx.strokeStyle = '#9dff8a'
        ctx.beginPath()
        ctx.arc(x, y, 34, -Math.PI / 2, -Math.PI / 2 + TAU * q)
        ctx.stroke()
        if (Math.random() < 0.4) part(K.EMBER, x + rnd(-20, 20), y + rnd(-10, 10), { c: '#9dff8a', s: 2, vz: 80, life: 0.7 })
      }
      const ly = y - 50 < viewT ? y + 50 : y - 50
      if (s.phase !== 'over') label(q > 0 ? 'OŽIVUJI…' : 'OŽIV MĚ!', x, ly - Math.abs(Math.sin(t * 4)) * 4, 20, q > 0 ? '#9dff8a' : c)
      continue
    }
    if (p.off) { label('ODPOJENO', x, top, 14, '#9aa0ad', true); continue }
    label(view.me === i ? 'TY' : 'H' + (i + 1), x, top, 15 * uiK, c, true)
    const hp = p.maxHp ? clamp(p.hp / p.maxHp, 0, 1) : 1
    ctx.fillStyle = INK
    ctx.fillRect(x - 17, top + 8, 34, 5.5)
    ctx.fillStyle = hp < 0.3 ? (Math.sin(t * 12) > 0 ? '#ff4040' : '#ff9090') : c
    ctx.fillRect(x - 16, top + 9, 32 * hp, 3.5)
  }
  ctx.restore()
}

function reticle(x, y, c, from) {
  ctx.save()
  if (from) {
    ctx.strokeStyle = rgba(c, 0.22)
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 6])
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(x, y)
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.translate(x, y)
  ctx.rotate(t * 1.5)
  for (const [w, cc] of [[5, INK], [2.2, c]]) {
    ctx.strokeStyle = cc
    ctx.lineWidth = w
    ctx.beginPath()
    ctx.arc(0, 0, 10, 0, TAU)
    ctx.stroke()
    for (let k = 0; k < 4; k++) {
      ctx.rotate(Math.PI / 2)
      ctx.beginPath()
      ctx.moveTo(13, 0)
      ctx.lineTo(18, 0)
      ctx.stroke()
    }
  }
  ctx.fillStyle = c
  ctx.beginPath()
  ctx.arc(0, 0, 2, 0, TAU)
  ctx.fill()
  ctx.restore()
}

function label(str, x, y, size, c, barlow = false) {
  ctx.font = barlow ? bfont(size) : font(size)
  ctx.lineWidth = size * 0.28
  ctx.strokeStyle = INK
  ctx.strokeText(str, x, y)
  ctx.fillStyle = c
  ctx.fillText(str, x, y)
}

function textsDraw(dt) {
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  for (let i = TEXTS.length - 1; i >= 0; i--) {
    const q = TEXTS[i]
    q.life -= dt
    if (q.life <= 0) { TEXTS.splice(i, 1); continue }
    const age = q.max - q.life, pop = age < 0.12 ? 1.7 - (age / 0.12) * 0.7 : 1, rise = q.small ? age * 40 : age * 22
    ctx.globalAlpha = clamp(q.life / 0.35, 0, 1)
    ctx.save()
    ctx.translate(q.x, q.y - rise)
    ctx.rotate(q.rot)
    ctx.scale(pop, pop)
    if (q.small) {
      ctx.font = bfont(q.size)
      ctx.lineWidth = 3.5
      ctx.strokeStyle = INK
      ctx.strokeText(q.str, 0, 0)
      ctx.fillStyle = q.c
      ctx.fillText(q.str, 0, 0)
    } else {
      ctx.font = font(q.size)
      ctx.lineWidth = q.size * 0.3
      ctx.strokeStyle = INK
      ctx.strokeText(q.str, 3, 4)
      ctx.strokeText(q.str, 0, 0)
      ctx.fillStyle = q.c2 || q.c
      ctx.fillText(q.str, 0, 0)
      if (q.c2) { // two-tone: c2 top half, c bottom half
        ctx.save()
        ctx.beginPath()
        ctx.rect(-800, 0, 1600, q.size)
        ctx.clip()
        ctx.fillStyle = q.c
        ctx.fillText(q.str, 0, 0)
        ctx.restore()
      }
      if (q.tag) { // gold "DUO!" badge above the label
        const fs = q.size * 0.46, tw = ctx.measureText(q.str).width, bx = tw / 2 - fs * 0.6, by = -q.size * 0.78
        ctx.save()
        ctx.translate(bx, by)
        ctx.rotate(-0.12)
        ctx.font = font(fs)
        const w = ctx.measureText(q.tag + '!').width + fs * 0.7
        ctx.fillStyle = INK
        ctx.fillRect(-w / 2 + 3, -fs * 0.62 + 4, w, fs * 1.24)
        ctx.fillStyle = '#ffcb3d'
        ctx.fillRect(-w / 2, -fs * 0.62, w, fs * 1.24)
        ctx.lineWidth = 3
        ctx.strokeStyle = INK
        ctx.strokeRect(-w / 2, -fs * 0.62, w, fs * 1.24)
        ctx.fillStyle = INK
        ctx.fillText(q.tag + '!', 0, fs * 0.06)
        ctx.restore()
      }
    }
    ctx.restore()
  }
  ctx.restore()
}
