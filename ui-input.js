// Input: keyboard (3 layouts), mouse aim, gamepads, touch twin sticks → CONTRACT Input objects,
// plus edge "nav" events (up/down/left/right/ok/back/pause) per device for menus and lobbies.

const held = new Set(), taps = new Set()
const mouse = { cx: 0, cy: 0, last: 0 }
let lastKeyAim = 0, toWorld = null, sawTouch = false
const navFns = []
export const onNav = fn => navFns.push(fn)
const nav = (dev, act, ev) => navFns.forEach(f => f(dev, act, ev))
export const setToWorld = fn => { toWorld = fn }

const L = {
  kbm: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], shoot: ['M0'], act: ['M2', 'KeyQ'], alt: ['KeyG', 'M1'], dash: ['ShiftLeft', 'Space'], rev: ['KeyE'], ok: ['Space', 'KeyF'], reroll: ['KeyX'] },
  kl: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], shoot: ['KeyF'], act: ['KeyG'], alt: ['KeyT'], dash: ['Space'], rev: ['KeyR'], ok: ['KeyF', 'Space'], reroll: ['KeyX'] },
  kr: { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'], shoot: ['KeyK'], act: ['KeyL'], alt: ['KeyU'], dash: ['KeyJ', 'ShiftRight'], rev: ['KeyO'], ok: ['KeyK'], reroll: ['KeyI'] },
}
const BTN = ['shoot', 'act', 'alt', 'dash', 'rev']
const gameKeys = new Set(Object.values(L).flatMap(l => Object.values(l).flat()))
const typing = e => /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName)

addEventListener('keydown', e => {
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.code === 'Escape' || e.code === 'KeyP') { if (!e.repeat) nav('key', e.code === 'Escape' ? 'back' : 'pause', e); return }
  if (!gameKeys.has(e.code)) return
  if (!held.has(e.code)) taps.add(e.code)
  held.add(e.code)
  if (e.code === 'KeyF' || e.code === 'KeyK') lastKeyAim = performance.now()
  if (e.repeat) return
  for (const dev of ['kl', 'kr']) for (const act of ['up', 'down', 'left', 'right', 'ok', 'reroll']) if (L[dev][act].includes(e.code)) nav(dev, act, e)
})
addEventListener('keyup', e => held.delete(e.code))
addEventListener('blur', () => held.clear())
addEventListener('pointermove', e => { if (e.pointerType === 'mouse') { mouse.cx = e.clientX; mouse.cy = e.clientY; mouse.last = performance.now() } })
addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse') { sawTouch = true; return }
  mouse.last = performance.now()
  if (e.target?.closest?.('button,input,a,label,.panel,.dialog')) return
  const c = 'M' + e.button; held.add(c); taps.add(c)
})
addEventListener('mousedown', e => { if (e.button === 1 && !e.target?.closest?.('button,input,a')) e.preventDefault() })   // no autoscroll on middle-click fire
addEventListener('pointerup', e => { if (e.pointerType === 'mouse') held.delete('M' + e.button) })
export const isTouch = () => sawTouch || matchMedia('(pointer: coarse)').matches

const k = c => held.has(c) || taps.has(c)
const any = list => list.some(k)
const norm = (x, y) => { const m = Math.hypot(x, y); return m > 1 ? [x / m, y / m] : [x, y] }
const dead = (x, y, d) => { const m = Math.hypot(x, y); if (m < d) return [0, 0]; const f = Math.min(1, (m - d) / (1 - d)) / m; return [x * f, y * f] }

/** World point under the mouse (or null if mouse never used / toWorld missing). */
export function mouseWorld() {
  if (!mouse.last || !toWorld) return null
  try { return toWorld(mouse.cx, mouse.cy) } catch { return null }
}
const mouseMode = () => mouse.last > lastKeyAim

function readKeys(dev, pos, useMouse = false, l = L[dev]) {
  const [x, y] = norm(any(l.right) - any(l.left), any(l.down) - any(l.up))
  const inp = { x, y, ax: 0, ay: 0, shoot: any(l.shoot), act: any(l.act), alt: any(l.alt), dash: any(l.dash), rev: any(l.rev) }
  if (useMouse && pos) {
    const w = mouseWorld()
    if (w) { inp.ax = w.x - pos.x; inp.ay = w.y - pos.y }   // unnormalized: engine uses the distance for ability/grenade range
  }
  return inp
}

function readPad(i) {
  const p = navigator.getGamepads?.()[i]
  if (!p) return null
  const b = j => !!p.buttons[j]?.pressed, v = j => p.buttons[j]?.value || 0
  let [x, y] = dead(p.axes[0] || 0, p.axes[1] || 0, 0.2)
  if (b(14)) x = -1; if (b(15)) x = 1; if (b(12)) y = -1; if (b(13)) y = 1
  const [ax, ay] = dead(p.axes[2] || 0, p.axes[3] || 0, 0.25)
  return { x, y, ax, ay, shoot: v(7) > 0.3 || Math.hypot(ax, ay) > 0.6, act: v(6) > 0.3 || b(0), alt: b(4) || b(3), dash: b(1) || b(5), rev: b(2) }
}

// --- touch twin sticks ---------------------------------------------------------------------------
const touch = { x: 0, y: 0, ax: 0, ay: 0, act: false, alt: false, dash: false, rev: false }
/** Builds the touch layer inside `el`. Returns nothing; state is read via read('touch'). */
export function mountTouch(el, onPause) {
  el.innerHTML = '<div class="tz tl"><i></i><b></b></div><div class="tz tr"><i></i><b></b></div>' +
    '<button class="tb" data-t="act">Schopnost</button><button class="tb" data-t="alt">Druhá zbraň</button><button class="tb" data-t="dash">Úskok</button><button class="tb" data-t="rev">Oživit</button>'
  for (const z of el.querySelectorAll('.tz')) {
    const left = z.classList.contains('tl'), base = z.querySelector('i'), knob = z.querySelector('b')
    let o = null
    const set = (dx, dy) => {
      const [nx, ny] = norm(dx / 60, dy / 60)
      if (left) { touch.x = nx; touch.y = ny } else { touch.ax = nx; touch.ay = ny }
      knob.style.translate = nx * 60 + 'px ' + ny * 60 + 'px'
    }
    z.onpointerdown = e => {
      z.setPointerCapture(e.pointerId); o = { x: e.clientX, y: e.clientY }
      const r = z.getBoundingClientRect()
      base.style.left = knob.style.left = e.clientX - r.left + 'px'; base.style.top = knob.style.top = e.clientY - r.top + 'px'
      z.classList.add('on'); set(0, 0)
    }
    z.onpointermove = e => { if (o) set(e.clientX - o.x, e.clientY - o.y) }
    z.onlostpointercapture = () => { o = null; z.classList.remove('on'); set(0, 0) }
  }
  for (const b of el.querySelectorAll('.tb')) {
    const t = b.dataset.t
    b.onpointerdown = e => { e.preventDefault(); if (t === 'pause') onPause?.(); else touch[t] = true }
    b.onpointerup = b.onpointercancel = b.onpointerleave = () => { touch[t] = false }
  }
}
const readTouch = () => ({ ...touch, shoot: Math.hypot(touch.ax, touch.ay) > 0.35 })

/** dev: 'kbm'|'kl'|'kr'|'padN'|'touch'|'any'; pos: {x,y} of the player for mouse aim. */
export function read(dev, pos) {
  if (dev === 'any') {
    // kl's G (ability) is skipped here: in merged mode G is the mouse+keyboard secondary fire (ability = Q / right mouse)
    const list = [readPad(0), readPad(1), readTouch(), readKeys('kbm', pos, mouseMode()), readKeys('kl', null, false, { ...L.kl, act: [] }), readKeys('kr')].filter(Boolean)
    const out = idle()
    for (const r of list) {
      out.x += r.x; out.y += r.y
      if (!out.ax && !out.ay && Math.hypot(r.ax, r.ay) > 0.3) { out.ax = r.ax; out.ay = r.ay }
      for (const b of BTN) out[b] ||= !!r[b]
    }
    [out.x, out.y] = norm(out.x, out.y)
    return out
  }
  if (L[dev]) return readKeys(dev, pos, dev === 'kbm' && mouse.last > 0)
  if (dev === 'touch') return readTouch()
  if (dev?.startsWith('pad')) return readPad(+dev.slice(3)) || idle()
  return idle()
}
export const idle = () => ({ x: 0, y: 0, ax: 0, ay: 0, shoot: false, act: false, alt: false, dash: false, rev: false })
/** Call once per frame after inputs were consumed: clears short key taps. */
export const endFrame = () => taps.clear()
export const releaseAll = () => { held.clear(); taps.clear(); Object.assign(touch, { x: 0, y: 0, ax: 0, ay: 0, act: false, alt: false, dash: false, rev: false }) }
/** True if the device is mouse-aiming right now (for reticle drawing). */
export const aimsWithMouse = dev => dev === 'kbm' ? mouse.last > 0 : dev === 'any' && mouseMode()

// --- gamepad edge polling (nav events) -----------------------------------------------------------
const prev = {}
export function pollPads() {
  for (const p of navigator.getGamepads?.() || []) {
    if (!p) continue
    const dev = 'pad' + p.index, b = j => !!p.buttons[j]?.pressed
    const st = {
      up: b(12) || p.axes[1] < -0.6, down: b(13) || p.axes[1] > 0.6, left: b(14) || p.axes[0] < -0.6, right: b(15) || p.axes[0] > 0.6,
      ok: b(0), back: b(1), pause: b(9), reroll: b(3),
    }
    const was = prev[dev] || st
    for (const a in st) if (st[a] && !was[a]) nav(dev, a)
    prev[dev] = st
  }
}
