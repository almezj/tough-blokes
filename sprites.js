// sprites.js — every bitmap the renderer needs, prepared once at boot:
// heads cut from the character sheets, HUD portraits, trumpet-worm views,
// pre-rendered alien-bug animation frames, glow / soft stamps.
// Assets resolve relative to this module (works under any sub-path).

export const INK = '#140b1f'
export const PR = 3 // pre-render resolution: bitmap pixels per world unit
export const asset = name => new URL('./' + name, import.meta.url).href

export function canvas(w, h) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w))
  c.height = Math.max(1, Math.ceil(h))
  return c
}

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function rgba(hex, a) {
  if (typeof hex !== 'string' || hex[0] !== '#' || hex.length !== 7) return hex || '#fff'
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`
}

// ---------- glow + soft stamps (cached per colour) ----------
const glows = new Map()
export function glow(color) {
  let c = glows.get(color)
  if (c) return c
  c = canvas(128, 128)
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  gr.addColorStop(0, rgba(color, 1))
  gr.addColorStop(0.2, rgba(color, 0.7))
  gr.addColorStop(0.5, rgba(color, 0.22))
  gr.addColorStop(1, rgba(color, 0))
  g.fillStyle = gr
  g.fillRect(0, 0, 128, 128)
  glows.set(color, c)
  return c
}

const puffs = new Map()
export function puff(color) { // soft coloured disc: shadows, smoke, steam, dust
  let c = puffs.get(color)
  if (c) return c
  c = canvas(64, 64)
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  gr.addColorStop(0, rgba(color, 1))
  gr.addColorStop(0.55, rgba(color, 0.7))
  gr.addColorStop(1, rgba(color, 0))
  g.fillStyle = gr
  g.fillRect(0, 0, 64, 64)
  puffs.set(color, c)
  return c
}

// ---------- image helpers ----------
function load(name) {
  return new Promise(res => {
    const im = new Image()
    im.onload = () => res(im)
    im.onerror = () => res(null)
    im.src = asset(name)
  })
}

// Flood-fill the near-white sheet background to transparent (from the borders + extra seeds),
// then turn the anti-aliased fringe into ink with alpha so no white halo remains.
function knockout(g, w, h, seeds = []) {
  const img = g.getImageData(0, 0, w, h), a = img.data, seen = new Uint8Array(w * h), st = []
  for (let x = 0; x < w; x++) st.push(x, (h - 1) * w + x)
  for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1)
  for (const [x, y] of seeds) st.push((y | 0) * w + (x | 0))
  while (st.length) {
    const p = st.pop()
    if (p < 0 || p >= w * h || seen[p]) continue
    seen[p] = 1
    const k = p * 4
    if (Math.min(a[k], a[k + 1], a[k + 2]) < 205) continue
    a[k + 3] = 0
    const x = p % w
    if (x > 0) st.push(p - 1)
    if (x < w - 1) st.push(p + 1)
    st.push(p - w, p + w)
  }
  const edge = []
  for (let p = 0; p < w * h; p++) {
    const k = p * 4
    if (!a[k + 3]) continue
    const x = p % w
    if ((x > 0 && !a[k - 1]) || (x < w - 1 && !a[k + 7]) || (p >= w && !a[k - 4 * w + 3]) || (p < w * (h - 1) && !a[k + 4 * w + 3])) edge.push(p)
  }
  for (const p of edge) {
    const k = p * 4, m = Math.min(a[k], a[k + 1], a[k + 2])
    a[k + 3] = Math.max(0, Math.min(255, (255 - m) * 2))
    a[k] = 20; a[k + 1] = 11; a[k + 2] = 31
  }
  g.putImageData(img, 0, 0)
}

function shrink(src, tw) { // good-quality downscale by repeated halving
  let c = src
  while (c.width / 2 >= tw * 1.05) {
    const n = canvas(c.width / 2, c.height / 2), g = n.getContext('2d')
    g.imageSmoothingQuality = 'high'
    g.drawImage(c, 0, 0, n.width, n.height)
    c = n
  }
  const n = canvas(tw, (c.height * tw) / c.width), g = n.getContext('2d')
  g.imageSmoothingQuality = 'high'
  g.drawImage(c, 0, 0, n.width, n.height)
  return n
}

function bbox(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    if (d[(y * c.width + x) * 4 + 3] > 40) {
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return { x: x0, y: y0, w: Math.max(1, x1 - x0 + 1), h: Math.max(1, y1 - y0 + 1) }
}

function whiten(c) {
  const n = canvas(c.width, c.height), g = n.getContext('2d')
  g.drawImage(c, 0, 0)
  g.globalCompositeOperation = 'source-atop'
  g.fillStyle = '#fff'
  g.fillRect(0, 0, n.width, n.height)
  return n
}

// ---------- heads ----------
// Sheets are 2×2 (front, back, facing-left, facing-right). Boxes are in pixels of a 1024-px
// quadrant; (nx, ny) is the neck point that sits on the paper-doll's collar.
const BOX = [
  { x: 330, y: 85, w: 440, h: 470, nx: 548, ny: 470 },
  { x: 270, y: 85, w: 420, h: 380, nx: 476, ny: 440 },
  { x: 335, y: 35, w: 420, h: 440, nx: 560, ny: 400 },
  { x: 270, y: 35, w: 420, h: 440, nx: 464, ny: 400 },
]
export const HEAD_W = 30 // world width of the front head (ears included)
export const heads = [[], []]
export const portraits = []

async function prepHeads(i) {
  const im = await load(i + 1 + '.jpg')
  if (!im) return
  const q = im.width / 2, sc = q / 1024, f = HEAD_W / 377 // world units per quadrant pixel
  for (let v = 0; v < 4; v++) {
    const b = BOX[v], c = canvas(b.w, b.h), g = c.getContext('2d', { willReadFrequently: true })
    g.drawImage(im, (v % 2) * q + b.x * sc, (v >> 1) * q + b.y * sc, b.w * sc, b.h * sc, 0, 0, b.w, b.h)
    knockout(g, b.w, b.h)
    if (v === 0) { // HUD portrait: square, transparent background
      const s = Math.max(b.w, b.h), pc = canvas(s, s)
      pc.getContext('2d').drawImage(c, (s - b.w) / 2, s - b.h)
      portraits[i] = shrink(pc, 192).toDataURL()
    }
    // fade the bottom edge so the cut through the collar blends into the doll's collar
    g.globalCompositeOperation = 'destination-in'
    const gr = g.createLinearGradient(0, 0, 0, b.h)
    gr.addColorStop(0, '#000')
    gr.addColorStop(0.84, '#000')
    gr.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = gr
    g.fillRect(0, 0, b.w, b.h)
    const img = shrink(c, Math.round(b.w * f * PR * 1.4))
    heads[i][v] = { img, w: b.w * f, h: b.h * f, ax: (b.nx - b.x) * f, ay: (b.ny - b.y) * f }
  }
}

// ---------- trumpet worm ----------
// views: 0 front (horn toward camera), 1 back, 2 facing left, 3 facing right
export const worm = []
const BELL = [[0.47, 0.5], [0.5, 0.4], [0.1, 0.6], [0.9, 0.6]]
async function prepWorm() {
  const im = await load('worm.webp')
  if (!im) return
  const q = im.width / 2, S = 500
  for (let v = 0; v < 4; v++) {
    const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true })
    g.drawImage(im, (v % 2) * q, (v >> 1) * q, q, q, 0, 0, S, S)
    knockout(g, S, S, v === 0 ? [[197, 352], [316, 414]] : [])
    const b = bbox(c), crop = canvas(b.w, b.h)
    crop.getContext('2d').drawImage(c, -b.x, -b.y)
    const n = shrink(crop, Math.min(b.w, 240))
    worm[v] = { n, w: whiten(n), ratio: b.w / b.h, bell: BELL[v] }
  }
}

// ---------- alien bugs (pre-rendered frames, facing +x) ----------
export const BUG = {
  base: '#5e2b91', dark: '#36125a', light: '#9a5fdc', rim: '#cf9fff', leg: '#4a1f73', legL: '#8550c0',
  eye: '#ff7b14', hot: '#ffe36b', gold: '#ffcb3d', goldD: '#9b6a12',
}
export const FRAMES = 8
export const bugs = {}
const DEFAULT_R = { swarm: 11, hunter: 14, tank: 24, bomber: 15, medic: 14 }

function ink(g, lw) {
  g.lineWidth = lw
  g.strokeStyle = INK
  g.lineJoin = 'round'
  g.lineCap = 'round'
  g.stroke()
}
function ell(g, x, y, rx, ry, rot = 0) {
  g.beginPath()
  g.ellipse(x, y, Math.max(0.001, rx), Math.max(0.001, ry), rot, 0, Math.PI * 2)
}
function shell(g, x, y, rx, ry, lw, el) {
  ell(g, x, y, rx, ry)
  const gr = g.createRadialGradient(x + rx * 0.2, y - ry * 0.3, rx * 0.05, x, y, Math.max(rx, ry) * 1.05)
  gr.addColorStop(0, BUG.light)
  gr.addColorStop(0.5, BUG.base)
  gr.addColorStop(1, BUG.dark)
  g.fillStyle = gr
  g.fill()
  ink(g, lw)
  if (el) {
    ell(g, x, y, rx - lw * 1.1, ry - lw * 1.1)
    g.lineWidth = lw * 0.9
    g.strokeStyle = BUG.gold
    g.stroke()
  }
}
function legSet(g, list, ph, amp, th, lw) {
  g.lineCap = 'round'
  g.lineJoin = 'round'
  for (const s of [-1, 1]) {
    list.forEach((L, j) => {
      const sw = Math.sin(ph + (j % 2 ? Math.PI : 0) + (s > 0 ? Math.PI : 0)) * amp
      const a1 = s * (L.a + sw), hx = L.x, hy = s * L.y
      const kx = hx + Math.cos(a1) * L.l1, ky = hy + Math.sin(a1) * L.l1
      const a2 = a1 + s * L.bend, fx = kx + Math.cos(a2) * L.l2, fy = ky + Math.sin(a2) * L.l2
      g.beginPath()
      g.moveTo(hx, hy)
      g.lineTo(kx, ky)
      g.lineTo(fx, fy)
      g.strokeStyle = INK
      g.lineWidth = th + lw * 2
      g.stroke()
      g.strokeStyle = BUG.leg
      g.lineWidth = th
      g.stroke()
      g.beginPath()
      g.moveTo(hx, hy)
      g.lineTo(kx, ky)
      g.strokeStyle = BUG.legL
      g.lineWidth = th * 0.35
      g.stroke()
    })
  }
}
function eye(g, x, y, r, lw, big = 1) {
  ell(g, x, y, r, r * 0.85)
  g.fillStyle = BUG.eye
  g.fill()
  ink(g, lw * 0.7)
  ell(g, x + r * 0.15, y, r * 0.55 * big, r * 0.45 * big)
  g.fillStyle = BUG.hot
  g.fill()
  ell(g, x - r * 0.25, y - r * 0.3, r * 0.22, r * 0.22)
  g.fillStyle = '#fff'
  g.fill()
}
function spikes(g, pts, lw, col = BUG.rim) {
  for (const [x, y, a, l] of pts) {
    const w = l * 0.45
    g.beginPath()
    g.moveTo(x + Math.cos(a + 1.57) * w, y + Math.sin(a + 1.57) * w)
    g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l)
    g.lineTo(x - Math.cos(a + 1.57) * w, y - Math.sin(a + 1.57) * w)
    g.closePath()
    g.fillStyle = col
    g.fill()
    ink(g, lw * 0.8)
  }
}
function segs(g, x, y, rx, ry, n, lw) {
  g.strokeStyle = BUG.dark
  g.lineWidth = lw * 0.9
  for (let k = 1; k <= n; k++) {
    const sx = x + rx - (2 * rx * k) / (n + 1)
    const h = ry * Math.sqrt(Math.max(0, 1 - ((sx - x) / rx) ** 2)) * 0.9
    g.beginPath()
    g.moveTo(sx - h * 0.25, y - h)
    g.quadraticCurveTo(sx + h * 0.25, y, sx - h * 0.25, y + h)
    g.stroke()
  }
}

const DRAW = {
  swarm(g, ph, w, el, lw) {
    legSet(g, [
      { x: 0.25, y: 0.2, a: 0.8, l1: 0.5, l2: 0.5, bend: 0.5 },
      { x: 0.05, y: 0.24, a: 1.55, l1: 0.52, l2: 0.5, bend: 0.3 },
      { x: -0.15, y: 0.2, a: 2.35, l1: 0.5, l2: 0.55, bend: -0.35 },
    ], ph, 0.3, 0.11, lw)
    spikes(g, [[-1.05, 0, Math.PI, 0.22], [-0.85, -0.38, -2.4, 0.18], [-0.85, 0.38, 2.4, 0.18]], lw)
    shell(g, -0.5, 0, 0.62, 0.5, lw, el)
    segs(g, -0.5, 0, 0.62, 0.5, 3, lw)
    shell(g, 0.08, 0, 0.34, 0.33, lw, el)
    shell(g, 0.5, 0, 0.3, 0.3, lw, false)
    const open = w ? 0.16 : 0
    for (const s of [-1, 1]) {
      g.beginPath()
      g.moveTo(0.68, s * 0.12)
      g.quadraticCurveTo(1.02, s * (0.38 + open), 1.04, s * (0.04 + open))
      g.lineTo(0.92, s * (0.1 + open * 0.6))
      g.quadraticCurveTo(0.88, s * 0.2, 0.72, s * 0.2)
      g.closePath()
      g.fillStyle = el ? BUG.gold : BUG.rim
      g.fill()
      ink(g, lw * 0.8)
    }
    eye(g, 0.6, -0.15, 0.1, lw, w ? 1.4 : 1)
    eye(g, 0.6, 0.15, 0.1, lw, w ? 1.4 : 1)
  },
  hunter(g, ph, w, el, lw) {
    legSet(g, [
      { x: -0.05, y: 0.18, a: 1.75, l1: 0.6, l2: 0.6, bend: -0.2 },
      { x: -0.3, y: 0.15, a: 2.45, l1: 0.6, l2: 0.7, bend: -0.35 },
    ], ph, 0.32, 0.09, lw)
    spikes(g, [[-1.25, 0, Math.PI, 0.3]], lw)
    shell(g, -0.65, 0, 0.58, 0.3, lw, el)
    segs(g, -0.65, 0, 0.58, 0.3, 4, lw)
    shell(g, 0, 0, 0.34, 0.26, lw, el)
    for (const s of [-1, 1]) { // scythe arms
      const ex = w ? 0.12 : 0.42, ey = w ? 0.9 : 0.6, tx = w ? 0.62 : 1.12, ty = w ? 1.12 : 0.34
      g.beginPath()
      g.moveTo(0.08, s * 0.2)
      g.lineTo(ex, s * ey)
      g.strokeStyle = INK
      g.lineWidth = 0.15 + lw * 2
      g.stroke()
      g.strokeStyle = BUG.leg
      g.lineWidth = 0.15
      g.stroke()
      g.beginPath()
      g.moveTo(ex - 0.06, s * (ey + 0.04))
      g.quadraticCurveTo((ex + tx) / 2 + 0.1, s * (Math.max(ey, ty) + 0.22), tx, s * ty)
      g.quadraticCurveTo((ex + tx) / 2, s * ((ey + ty) / 2 + 0.02), ex + 0.06, s * (ey - 0.08))
      g.closePath()
      g.fillStyle = el ? BUG.gold : '#c9a2f2'
      g.fill()
      ink(g, lw * 0.9)
    }
    g.beginPath()
    g.moveTo(0.28, -0.22)
    g.quadraticCurveTo(0.7, -0.16, 0.9, 0)
    g.quadraticCurveTo(0.7, 0.16, 0.28, 0.22)
    g.quadraticCurveTo(0.36, 0, 0.28, -0.22)
    g.fillStyle = BUG.base
    g.fill()
    ink(g, lw)
    for (const s of [-1, 1]) {
      eye(g, 0.56, s * 0.09, 0.065, lw, w ? 1.5 : 1)
      eye(g, 0.44, s * 0.15, 0.05, lw, w ? 1.5 : 1)
    }
  },
  tank(g, ph, w, el, lw) {
    legSet(g, [
      { x: 0.35, y: 0.5, a: 0.9, l1: 0.38, l2: 0.32, bend: 0.4 },
      { x: 0, y: 0.6, a: 1.6, l1: 0.38, l2: 0.3, bend: 0.2 },
      { x: -0.4, y: 0.5, a: 2.3, l1: 0.38, l2: 0.34, bend: -0.3 },
    ], ph, 0.22, 0.2, lw)
    shell(g, -0.12, 0, 0.98, 0.86, lw, el)
    g.strokeStyle = BUG.dark
    g.lineWidth = lw
    for (const k of [-0.5, -0.05]) {
      g.beginPath()
      g.ellipse(k - 0.4, 0, 0.55, 0.78, 0, -1.1, 1.1)
      g.stroke()
    }
    spikes(g, [[-0.55, 0, Math.PI, 0.2], [-0.15, 0, Math.PI, 0.16]], lw)
    const push = w ? 0.08 : 0 // frontal armour crescent
    g.beginPath()
    g.arc(-0.05 + push, 0, 1.13, -1.15, 1.15)
    g.arc(-0.05 + push, 0, 0.74, 1.05, -1.05, true)
    g.closePath()
    const gr = g.createLinearGradient(0.4, -1, 1.1, 1)
    gr.addColorStop(0, el ? '#ffe9a6' : '#cdbdf0')
    gr.addColorStop(0.5, el ? BUG.gold : '#8a78b8')
    gr.addColorStop(1, el ? BUG.goldD : '#4c3c78')
    g.fillStyle = gr
    g.fill()
    ink(g, lw * 1.1)
    for (const a of [-0.8, -0.27, 0.27, 0.8]) {
      ell(g, -0.05 + push + Math.cos(a) * 0.94, Math.sin(a) * 0.94, 0.05, 0.05)
      g.fillStyle = INK
      g.fill()
    }
    spikes(g, [[1.08 + push, 0, 0, 0.32], [0.98 + push, -0.42, -0.4, 0.26], [0.98 + push, 0.42, 0.4, 0.26]], lw, '#efe2c4')
    for (const s of [-1, 1]) {
      ell(g, 0.82 + push, s * 0.2, 0.1, 0.05, s * 0.5)
      g.fillStyle = w ? BUG.hot : BUG.eye
      g.fill()
      ink(g, lw * 0.6)
    }
  },
  bomber(g, ph, w, el, lw) {
    legSet(g, [
      { x: 0.35, y: 0.2, a: 0.9, l1: 0.42, l2: 0.42, bend: 0.4 },
      { x: 0.15, y: 0.25, a: 1.6, l1: 0.44, l2: 0.4, bend: 0.2 },
      { x: -0.05, y: 0.22, a: 2.3, l1: 0.42, l2: 0.42, bend: -0.3 },
    ], ph, 0.35, 0.09, lw)
    const R = w ? 0.92 : 0.78
    ell(g, -0.38, 0, R, R * 0.95)
    const gr = g.createRadialGradient(-0.42, -0.1, 0.05, -0.38, 0, R)
    gr.addColorStop(0, w ? '#fff6b8' : '#ffc860')
    gr.addColorStop(0.45, w ? '#ff5a2a' : '#f06a28')
    gr.addColorStop(0.8, '#8c2a6a')
    gr.addColorStop(1, BUG.dark)
    g.fillStyle = gr
    g.fill()
    ink(g, lw * 1.1)
    if (el) {
      ell(g, -0.38, 0, R - lw, R * 0.95 - lw)
      g.strokeStyle = BUG.gold
      g.lineWidth = lw
      g.stroke()
    }
    g.strokeStyle = 'rgba(60,10,50,.75)'
    g.lineWidth = lw * 0.8
    for (const a of [-2.4, -1.2, 0.2, 1.4, 2.6]) {
      g.beginPath()
      g.moveTo(-0.38 + Math.cos(a) * R * 0.15, Math.sin(a) * R * 0.15)
      g.quadraticCurveTo(-0.38 + Math.cos(a + 0.4) * R * 0.6, Math.sin(a + 0.4) * R * 0.6, -0.38 + Math.cos(a) * R * 0.92, Math.sin(a) * R * 0.92)
      g.stroke()
    }
    for (const [x, y, r] of [[-0.7, -0.35, 0.09], [-0.15, 0.45, 0.07], [-0.65, 0.4, 0.06]]) {
      ell(g, x, y, r, r)
      g.fillStyle = 'rgba(255,240,180,.7)'
      g.fill()
    }
    shell(g, 0.42, 0, 0.27, 0.27, lw, false)
    shell(g, 0.7, 0, 0.2, 0.22, lw, false)
    eye(g, 0.78, -0.1, 0.075, lw)
    eye(g, 0.78, 0.1, 0.075, lw)
  },
  medic(g, ph, w, el, lw) {
    const flap = Math.sin(ph * 2) * 0.25
    for (const s of [-1, 1]) {
      for (const [x, a, rx, ry] of [[0.05, 1.0, 0.62, 0.32], [-0.35, 2.2, 0.48, 0.26]]) {
        const ang = s * (a + flap * (x > 0 ? 1 : -1))
        ell(g, x + Math.cos(ang) * rx * 0.85, s * 0.1 + Math.sin(ang) * rx * 0.85, rx, ry, ang)
        g.fillStyle = 'rgba(110,240,215,.5)'
        g.fill()
        ink(g, lw * 0.8)
        ell(g, x + Math.cos(ang) * rx * 0.95, s * 0.1 + Math.sin(ang) * rx * 0.95, rx * 0.3, ry * 0.4, ang)
        g.fillStyle = 'rgba(255,140,40,.85)'
        g.fill()
      }
    }
    shell(g, -0.45, 0, 0.52, 0.25, lw, el)
    segs(g, -0.45, 0, 0.52, 0.25, 4, lw)
    shell(g, 0.08, 0, 0.27, 0.27, lw, el)
    shell(g, 0.45, 0, 0.2, 0.2, lw, false)
    for (const s of [-1, 1]) {
      g.beginPath()
      g.moveTo(0.55, s * 0.08)
      g.quadraticCurveTo(0.85, s * 0.1, 0.95, s * 0.35)
      g.strokeStyle = INK
      g.lineWidth = lw * 1.6
      g.stroke()
      ell(g, 0.95, s * 0.35, 0.06, 0.06)
      g.fillStyle = '#62ffd6'
      g.fill()
      ink(g, lw * 0.6)
    }
    ell(g, 0.02, 0, 0.17, 0.17)
    const gr = g.createRadialGradient(-0.02, -0.04, 0.01, 0.02, 0, 0.17)
    gr.addColorStop(0, '#f0fff9')
    gr.addColorStop(0.5, '#62ffd6')
    gr.addColorStop(1, '#16967e')
    g.fillStyle = gr
    g.fill()
    ink(g, lw * 0.8)
    eye(g, 0.53, -0.1, 0.06, lw)
    eye(g, 0.53, 0.1, 0.06, lw)
  },
}

// ---- v4 enemy variants: palette swap of a base bug + a signature overlay (silhouette cue). Matched by the engine's
// type key or Czech name, so new engine types get a look without a shared enum. Unknown types: base by size,
// tinted by their immune element (res.e[0]) or a hue from the key.
const STEEL = (g, x0, x1) => { const gr = g.createLinearGradient(x0, -1, x1, 1); gr.addColorStop(0, '#eef3fa'); gr.addColorStop(0.45, '#9aa7ba'); gr.addColorStop(1, '#4a5466'); return gr }
const VARIANTS = [
  { re: /shield|stit|štít/i, base: 'swarm', pal: { base: '#3d4c9a', dark: '#1d2556', light: '#7d8fe0', rim: '#b9c6ff' },
    extra(g, ph, w, el, lw) { // big riveted steel slab in front
      const p = w ? 0.1 : 0
      g.beginPath(); g.arc(-0.1 + p, 0, 1.28, -1.05, 1.05); g.arc(-0.1 + p, 0, 0.98, 0.95, -0.95, true); g.closePath()
      g.fillStyle = el ? '#ffd86a' : STEEL(g, 0.8, 1.3); g.fill(); ink(g, lw * 1.2)
      for (const a of [-0.7, 0, 0.7]) { ell(g, -0.1 + p + Math.cos(a) * 1.13, Math.sin(a) * 1.13, 0.05, 0.05); g.fillStyle = INK; g.fill() }
    } },
  { re: /magma|lava|ohniv/i, base: 'hunter', pal: { base: '#3a2228', dark: '#1a0c10', light: '#6b3a3a', rim: '#ff9a3a', leg: '#2a1418', legL: '#a0502a', eye: '#ffd23f', hot: '#fff6c0' },
    extra(g, ph, w, el, lw) { // glowing lava cracks over the carapace
      g.strokeStyle = '#ff7a1a'; g.lineWidth = lw * 1.6; g.lineCap = 'round'
      for (const [a, b, c, d, e, f] of [[-1.05, -0.12, -0.8, 0.08, -0.55, -0.14], [-0.5, 0.16, -0.3, -0.06, -0.05, 0.12], [-0.85, -0.2, -0.65, -0.05, -0.4, 0.2]]) {
        g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.lineTo(e, f); g.stroke()
      }
      g.strokeStyle = '#ffe08a'; g.lineWidth = lw * 0.6; g.stroke()
    } },
  { re: /frost|mraz|chill/i, base: 'swarm', pal: { base: '#4f9cc8', dark: '#1d4a6e', light: '#d8f6ff', rim: '#ffffff', leg: '#2f6d94', legL: '#9fe2ff', eye: '#7ff0ff', hot: '#ffffff' },
    extra(g, ph, w, el, lw) { // ice crystals growing from the back
      for (const [x, y, a, l] of [[-0.85, -0.3, -2.4, 0.45], [-0.5, -0.4, -1.8, 0.5], [-0.15, -0.28, -1.4, 0.36], [-0.85, 0.3, 2.4, 0.45], [-0.5, 0.4, 1.8, 0.5]]) {
        g.beginPath(); g.moveTo(x + Math.cos(a + 1.57) * 0.07, y + Math.sin(a + 1.57) * 0.07); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.lineTo(x - Math.cos(a + 1.57) * 0.07, y - Math.sin(a + 1.57) * 0.07); g.closePath()
        g.fillStyle = '#e6fbff'; g.fill(); ink(g, lw * 0.8)
      }
    } },
  { re: /mirror|zrcad|reflect/i, base: 'medic', pal: { base: '#8a6fae', dark: '#3e2c5e', light: '#e9dcff', rim: '#ffffff' },
    extra(g, ph, w, el, lw) { // chrome mirror disc on the back
      ell(g, -0.4, 0, 0.42, 0.42)
      const gr = g.createLinearGradient(-0.8, -0.4, 0, 0.4); gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.35, '#c7d0e8'); gr.addColorStop(0.5, '#ff9ee8'); gr.addColorStop(0.65, '#9ee8ff'); gr.addColorStop(1, '#5a6080')
      g.fillStyle = gr; g.fill(); ink(g, lw * 1.2)
      g.beginPath(); g.moveTo(-0.62, -0.18); g.lineTo(-0.3, -0.34); g.strokeStyle = '#fff'; g.lineWidth = lw * 1.4; g.stroke()
    } },
  { re: /ground|uzem/i, base: 'swarm', pal: { base: '#4a3a2a', dark: '#221a12', light: '#8a7050', rim: '#ffd23f', eye: '#ffe13c' },
    extra(g, ph, w, el, lw) { // copper lightning rods
      for (const sy of [-1, 1]) {
        g.beginPath(); g.moveTo(-0.45, sy * 0.15); g.lineTo(-0.95, sy * 0.78); g.strokeStyle = INK; g.lineWidth = 0.13 + lw * 2; g.stroke()
        g.strokeStyle = '#d98a3a'; g.lineWidth = 0.13; g.stroke()
        ell(g, -0.97, sy * 0.8, 0.12, 0.12); g.fillStyle = '#ffe13c'; g.fill(); ink(g, lw * 0.8)
      }
      g.strokeStyle = '#ffe13c'; g.lineWidth = lw * 1.2
      g.beginPath(); g.moveTo(-0.75, -0.12); g.lineTo(-0.55, 0.05); g.lineTo(-0.45, -0.08); g.lineTo(-0.25, 0.1); g.stroke()
    } },
  { re: /split|dělič|delic|divid/i, base: 'swarm', pal: { base: '#9a2f7a', dark: '#4e1240', light: '#e27ac2', rim: '#ffb0e6' },
    extra(g, ph, w, el, lw) { // zip seam down the middle + second pair of eyes: "this one comes apart"
      g.beginPath(); g.moveTo(-1.1, 0); g.lineTo(0.3, 0); g.strokeStyle = '#ffe36b'; g.lineWidth = lw * 1.4; g.setLineDash([0.08, 0.06]); g.stroke(); g.setLineDash([])
      for (const x of [-0.9, -0.6, -0.3]) { g.beginPath(); g.moveTo(x, -0.1); g.lineTo(x, 0.1); g.strokeStyle = INK; g.lineWidth = lw; g.stroke() }
      eye(g, 0.35, -0.24, 0.08, lw); eye(g, 0.35, 0.24, 0.08, lw)
    } },
  { re: /spit|pliv|artil|mortar/i, base: 'hunter', pal: { base: '#4a5a2a', dark: '#24301a', light: '#a6c45a', rim: '#d8ff9a' },
    extra(g, ph, w, el, lw) { // swollen acid sac + raised nozzle
      const R = w ? 0.62 : 0.52
      ell(g, -0.62, 0, R, R * 0.85)
      const gr = g.createRadialGradient(-0.7, -0.15, 0.03, -0.62, 0, R); gr.addColorStop(0, '#f0ffb0'); gr.addColorStop(0.5, '#9cff3a'); gr.addColorStop(1, '#2f6a10')
      g.fillStyle = gr; g.fill(); ink(g, lw * 1.1)
      for (const [x, y, r] of [[-0.8, -0.2, 0.08], [-0.45, 0.2, 0.06]]) { ell(g, x, y, r, r); g.fillStyle = 'rgba(255,255,220,.75)'; g.fill() }
      g.beginPath(); g.moveTo(-0.2, 0); g.lineTo(0.15, 0); g.strokeStyle = INK; g.lineWidth = 0.2 + lw * 2; g.stroke(); g.strokeStyle = '#6a8a2a'; g.lineWidth = 0.2; g.stroke()
    } },
  { re: /burrow|zahrab|dig|mole/i, base: 'tank', pal: { base: '#7a4e2a', dark: '#3a2210', light: '#c08a50', rim: '#f0c890', leg: '#4a2e14', legL: '#a07040' },
    extra(g, ph, w, el, lw) { // spade digging claws
      for (const sy of [-1, 1]) {
        g.beginPath(); g.moveTo(0.8, sy * 0.55); g.quadraticCurveTo(1.45, sy * 0.95, 1.4, sy * 0.45); g.quadraticCurveTo(1.2, sy * 0.6, 0.9, sy * 0.4); g.closePath()
        g.fillStyle = '#d8c8a8'; g.fill(); ink(g, lw)
      }
    } },
]
const ELC = ['#66e5ff', '#ff7a3c', '#ffe13c', '#a6f54a', '#a98bff', '#ff6fd8']
const mix = (a, b, q) => '#' + [0, 8, 16].map(k => Math.round(((parseInt(a.slice(1), 16) >> (16 - k)) & 255) * (1 - q) + ((parseInt(b.slice(1), 16) >> (16 - k)) & 255) * q).toString(16).padStart(2, '0')).join('')
function variantOf(type, info) {
  const v = VARIANTS.find(v => v.re.test(type) || v.re.test(info?.name || ''))
  if (v) return v
  let h = 0
  for (const ch of type) h = (h * 31 + ch.charCodeAt(0)) | 0
  const r = +info?.r || 12, imm = info?.res?.e?.[0], tint = imm >= 0 && imm < 6 ? ELC[imm] : `#${(((h >>> 0) % 0xffffff) | 0x404040).toString(16).padStart(6, '0')}`
  return { base: r <= 13 ? 'swarm' : r <= 18 ? 'hunter' : 'tank', pal: { base: mix(BUG.base, tint, 0.5), dark: mix(BUG.dark, tint, 0.3), light: mix(BUG.light, tint, 0.55), rim: mix(BUG.rim, tint, 0.6) } }
}

// thin dark rim around a sprite so bugs pop on every map (v4 readability)
function rimmed(c, px) {
  const sil = canvas(c.width, c.height), sg = sil.getContext('2d')
  sg.drawImage(c, 0, 0)
  sg.globalCompositeOperation = 'source-in'
  sg.fillStyle = '#05020a'
  sg.fillRect(0, 0, c.width, c.height)
  const o = canvas(c.width, c.height), g = o.getContext('2d')
  g.globalAlpha = 0.8
  for (let k = 0; k < 8; k++) g.drawImage(sil, Math.cos(k * Math.PI / 4) * px, Math.sin(k * Math.PI / 4) * px)
  g.globalAlpha = 1
  g.drawImage(c, 0, 0)
  return o
}

function prepBugs(radii) {
  const keys = new Set([...Object.keys(DRAW), ...Object.keys(radii || {}).filter(k => k !== 'boss' && k !== 'trumpet')])
  for (const type of keys) {
    const info = radii?.[type], V = DRAW[type] ? null : variantOf(type, info), base = V ? V.base : type
    const r = Math.max(6, +info?.r || DEFAULT_R[base] || 12), size = Math.ceil(r * 3 * PR), lw = 2 / r
    const make = (ph, w, el) => {
      const c = canvas(size, size), g = c.getContext('2d'), saved = { ...BUG }
      if (V) Object.assign(BUG, V.pal)
      g.setTransform(PR * r, 0, 0, PR * r, size / 2, size / 2)
      DRAW[base](g, ph, w, el, lw)
      V?.extra?.(g, ph, w, el, lw)
      Object.assign(BUG, saved)
      return rimmed(c, 1.4 * PR)
    }
    const set = { r, walk: [], wind: null, tint: V?.pal.rim }
    for (let f = 0; f < FRAMES; f++) {
      const ph = (f / FRAMES) * Math.PI * 2, n = make(ph, 0, false)
      set.walk.push({ n, e: make(ph, 0, true), w: whiten(n) })
    }
    const n = make(0.6, 1, false)
    set.wind = { n, e: make(0.6, 1, true), w: whiten(n) }
    bugs[type] = set
  }
}

// ---------- guns (user art, side view) ----------
// Normalised so every gun points RIGHT; muzzle/grip are fractions of the image (CONTRACT "new weapon roster").
// len = world length of the drawn gun, fore = where the support hand sits (0 grip → 1 muzzle).
export const GUNS = [
  { key: 'pistol', faces: 'left', muzzle: [0, 0.17], grip: [0.78, 0.6], len: 21, fore: 0.12 },
  { key: 'smg', faces: 'left', muzzle: [0, 0.17], grip: [0.78, 0.6], len: 30, fore: 0.5 },
  { key: 'minigun', faces: 'right', muzzle: [1, 0.4], grip: [0.17, 0.6], len: 46, fore: 0.5 },
  { key: 'plasma', faces: 'left', muzzle: [0, 0.4], grip: [0.72, 0.65], len: 38, fore: 0.45 },
  { key: 'grenade', faces: 'left', muzzle: [0, 0.25], grip: [0.78, 0.7], len: 38, fore: 0.45 },
  { key: 'rocket', faces: 'left', muzzle: [0, 0.4], grip: [0.45, 0.75], len: 48, fore: 0.6 },
]
async function prepGun(G) {
  const im = await load('weapons/' + G.key + '.png')
  if (!im) return
  const c = canvas(im.width, im.height), g = c.getContext('2d')
  if (G.faces === 'left') { g.translate(im.width, 0); g.scale(-1, 1) }
  g.drawImage(im, 0, 0)
  const fx = x => (G.faces === 'left' ? 1 - x : x)
  G.img = shrink(c, Math.round(G.len * PR * 1.5))
  G.h = (G.len * im.height) / im.width
  G.mx = fx(G.muzzle[0]); G.my = G.muzzle[1]
  G.gx = fx(G.grip[0]); G.gy = G.grip[1]
}

let prepared
export function prepare(radii) {
  if (!Object.keys(bugs).length) prepBugs(radii)
  return (prepared ??= Promise.all([prepHeads(0), prepHeads(1), prepWorm(), ...GUNS.map(prepGun)]).catch(err => console.warn('sprites', err)))
}
