// Tough Blokes netcode. One Link API, three backends chosen at runtime:
//
//  'room'  — claude.ai artifact: `claude.use('room')`. Each game is a named room `tb-<code>`; all traffic rides in
//            presence (≤ 4 KiB, ~30/s): reliable queue `r:[[seq,type,data]]` acked by the partner's `a`, unreliable
//            latest-per-type `u:{type:[n,data]}`, ping `p` / echo `q`. Hosts advertise in the lobby room's presence.
//  'sites' — ChatGPT Sites build: /api/room (D1) for lobby + signaling + HTTP relay, WebRTC DataChannels when possible.
//  'peer'  — static hosting (GitHub Pages, LAN): WebRTC DataChannels, signaling through the public PeerJS server
//            (hand-written client of its WebSocket protocol). Host id `toughblokes-<code>`. No lobby list, no relay.
//
// URL switches: `?peer` forces the peer backend; `?fakeroom` uses a BroadcastChannel fake of the room API (test in two tabs of one browser);
// `?forceRelay=1` disables WebRTC in the sites backend.
// Message types starting with `_` are internal.

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams()
const FAKE = PARAMS.has('fakeroom')
const FORCE_RELAY = PARAMS.get('forceRelay') === '1'
const STORE = 'tb-net'
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE = /^[A-HJ-NP-Z2-9]{7}$/
const LOSS_MS = 2500 // nothing heard from the partner this long → peer:false
const INVALID = 'Kód je neplatný nebo lobby vypršelo.'
const FULL = 'Lobby je plné.'
const HOST_LEFT = 'Hostitel se odpojil nebo lobby skončilo.'
const NETWORK = 'Server je nedostupný. Zkontroluj připojení.'
const NO_ONLINE = 'Online hra tady není dostupná.'

// ---------------------------------------------------------------- public API

// Same-origin /api/room present? (ChatGPT Sites build.) Probed once at import, ≤ 1.5 s; skipped in the artifact.
const SITES = FAKE || PARAMS.has('peer') || globalThis.claude?.use || typeof location === 'undefined' || !/^https?:$/.test(location.protocol)
  ? false
  : await fetch('/api/room', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"op":"probe"}', cache: 'no-store', signal: AbortSignal.timeout(1500),
  }).then((r) => r.json()).then((j) => j?.ok === true || typeof j?.error === 'string', () => false)

export function backend() {
  if (FAKE || globalThis.claude?.use) return 'room'
  if (SITES) return 'sites'
  if (typeof RTCPeerConnection !== 'undefined' && typeof WebSocket !== 'undefined') return 'peer'
  return 'none'
}

export async function host() {
  if (backend() === 'room') return roomLink('host', genCode(), uuid(), await roomNs())
  if (backend() === 'sites') return sitesHost()
  if (backend() === 'peer') return peerLink('host', genCode(), uuid(), false)
  throw new Error(NO_ONLINE)
}

export async function join(code) {
  code = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!CODE.test(code)) throw new Error(INVALID)
  if (backend() === 'room') return roomLink('guest', code, uuid(), await roomNs())
  if (backend() === 'sites') return sitesJoin(code)
  if (backend() === 'peer') return peerLink('guest', code, uuid(), false)
  throw new Error(NO_ONLINE)
}

export async function resume() {
  let saved
  try { saved = JSON.parse(sessionStorage.getItem(STORE)) } catch {}
  if (!saved || !CODE.test(saved.code) || typeof saved.key !== 'string') return null
  try {
    if (saved.b === 'room' && backend() === 'room') return await roomLink(saved.role === 'host' ? 'host' : 'guest', saved.code, saved.key, await roomNs())
    if (saved.b === 'sites' && backend() === 'sites') return await sitesResume(saved)
    if (saved.b === 'peer' && backend() === 'peer') return await peerLink(saved.role === 'host' ? 'host' : 'guest', saved.code, saved.key, true)
  } catch (e) {
    console.warn('net: resume failed:', e.message)
  }
  forget()
  return null
}

// fn([{code, host /*peer*/, name, load, age}]) whenever open games in the lobby change. Returns unsubscribe.
export function lobbies(fn) {
  let stopped = false
  let unsub = () => {}
  if (backend() !== 'room') {
    queueMicrotask(() => !stopped && fn([]))
    return () => { stopped = true }
  }
  const names = new Map() // by → name
  let users
  roomNs().then(async (ns) => {
    if (stopped) return
    users = await (FAKE ? null : globalThis.claude.use('user').catch(() => null))
    const emit = () => {
      if (stopped) return
      const now = Date.now()
      const list = []
      for (const p of ns.peers()) {
        const h = p.presence?.host
        if (p.sameTab || !h || typeof h.code !== 'string' || !CODE.test(h.code) || h.full) continue
        list.push({ code: h.code, host: p.peer, name: names.get(p.by) || 'Hráč', load: h.load ?? null, age: now - p.updatedAt })
      }
      fn(list)
      const unknown = ns.peers().filter((p) => p.presence?.host && p.by && !names.has(p.by)).map((p) => p.by)
      if (users && unknown.length) {
        for (const id of unknown) names.set(id, '') // in flight
        users.profiles(unknown).then((ps) => {
          for (const p of ps ?? []) if (p?.id) names.set(p.id, typeof p.name === 'string' ? p.name : '')
          emit()
        }, () => {})
      }
    }
    unsub = ns.onPeers(emit)
    emit()
  }, (e) => console.warn('net: lobby unavailable', e))
  return () => {
    stopped = true
    unsub()
  }
}

// ---------------------------------------------------------------- shared helpers

// randomUUID needs a secure context; LAN play is plain http, so fall back to getRandomValues.
const uuid = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
const genCode = () => Array.from(crypto.getRandomValues(new Uint8Array(7)), (n) => ALPHABET[n % 32]).join('')
const save = (o) => { try { sessionStorage.setItem(STORE, JSON.stringify(o)) } catch {} }
const forget = () => { try { sessionStorage.removeItem(STORE) } catch {} }
const enc = new TextEncoder()
const bytes = (o) => enc.encode(JSON.stringify(o)).length

// The Link object plus the event plumbing both backends share.
function core(role, code, mode) {
  const handlers = new Map()
  const statusFns = []
  let everPeer = false
  const link = {
    role, code, peer: false, mode, rtt: 0,
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, [])
      handlers.get(type).push(fn)
      return () => handlers.set(type, handlers.get(type).filter((f) => f !== fn))
    },
    onstatus(fn) {
      statusFns.push(fn)
      return () => { const i = statusFns.indexOf(fn); if (i >= 0) statusFns.splice(i, 1) }
    },
  }
  const status = (extra) => {
    const st = { peer: link.peer, mode: link.mode, rtt: link.rtt, lost: !link.peer && everPeer, ...extra }
    for (const fn of statusFns.slice()) {
      try { fn(st) } catch (e) { console.error(e) }
    }
  }
  return {
    link,
    status,
    dispatch(t, d) {
      for (const fn of handlers.get(t) ?? []) {
        try { fn(d) } catch (e) { console.error(e) }
      }
    },
    setPeer(v) {
      if (link.peer === v) return
      link.peer = v
      if (v) everPeer = true
      status()
    },
    setMode(m) {
      if (link.mode === m) return false
      link.mode = m
      status()
      return true
    },
    setRtt(sample) {
      if (!(sample >= 0 && sample < 60000)) return
      const rtt = Math.round(link.rtt ? link.rtt * 0.7 + sample * 0.3 : sample)
      if (rtt === link.rtt) return
      link.rtt = rtt
      status()
    },
  }
}

// ================================================================= ROOM BACKEND

const PRESENCE_LIMIT = 4000 // bytes; platform cap is 4096
const HOST_GONE_MS = 30000 // guest gives up when no host this long
const RESERVE_MS = 20000 // host keeps the slot for a reloading guest
const JOIN_WAIT_MS = 6000

let nsPromise
function roomNs() {
  nsPromise ??= (async () => {
    const ns = FAKE ? fakeRoom() : await globalThis.claude?.use?.('room')
    if (!ns) throw new Error(NO_ONLINE)
    return ns
  })()
  nsPromise.catch(() => { nsPromise = null })
  return nsPromise
}

async function roomLink(role, code, key, ns) {
  let r
  try {
    r = await ns.join('tb-' + code.toLowerCase())
  } catch (e) {
    throw new Error(e?.code === 'not_permitted' ? NO_ONLINE : 'Připojení k místnosti selhalo. Zkus to znovu.')
  }
  const c = core(role, code, 'room')
  const { link } = c
  let open = true
  let partner = null // partner's peer id
  let lastPresence = null // last partner presence object absorbed
  let rin = 0 // highest reliable seq delivered from partner
  const useen = new Map() // type → highest unreliable n delivered
  let seq = 0
  const queue = [] // outgoing reliable [seq, type, data]
  const latest = new Map() // outgoing unreliable type → {n, d, at}
  let un = 0
  let ping = 0, pingAt = 0, echo = 0, lastPing = 0
  let dirty = true, lastFlush = 0, flushTimer = 0
  // host: who is my guest; guest: assignment state
  let guestPeer = null, guestKey = null, reserved = null, reservedUntil = 0
  let joined = role === 'host', lastHost = Date.now()
  let joinDone
  const joinWait = new Promise((res, rej) => { joinDone = { res, rej } })

  let advert = { code, full: false }
  const advertise = (patch) => {
    advert = { ...advert, ...patch }
    ns.presence({ host: advert }).catch((e) => console.warn('net: advertise failed', e))
  }

  function update() {
    if (!open) return
    const now = Date.now()
    const peers = r.peers()
    const me = peers.find((p) => p.sameTab)
    let p = null
    if (role === 'host') {
      const guests = peers.filter((x) => !x.sameTab && x.kind === 'viewer' && x.presence?.role === 'guest')
      p = guests.find((x) => x.peer === guestPeer) ?? null
      if (!p) {
        if (guestPeer) { reserved = guestKey; reservedUntil = now + RESERVE_MS } // guest left: hold the slot for a reload
        const free = now > reservedUntil
        p = guests.find((x) => reserved && x.presence.k === reserved) ?? (free ? guests[0] : null) ?? null
        if ((p?.peer ?? null) !== guestPeer) {
          guestPeer = p?.peer ?? null
          guestKey = p?.presence.k ?? null
          dirty = true
          if (advert.full !== !!p) advertise({ full: !!p })
        }
      }
    } else {
      const h = peers.find((x) => !x.sameTab && x.presence?.role === 'host') ?? null
      if (h) lastHost = now
      if (h && me && h.presence.g === me.peer) {
        p = h
        if (!joined) { joined = true; joinDone.res() }
      } else if (!joined && h && h.presence.g && peers.some((x) => x.peer === h.presence.g)) {
        return fail(FULL)
      }
      if (joined && now - lastHost > HOST_GONE_MS) return end(HOST_LEFT)
    }
    if (p && p.peer !== partner) {
      partner = p.peer
      rin = 0
      useen.clear()
      lastPresence = null
    }
    if (p && p.presence !== lastPresence) {
      lastPresence = p.presence
      absorb(p.presence)
    }
    c.setPeer(!!p && now - p.updatedAt < LOSS_MS)
  }

  function absorb(pr) {
    if (Number.isInteger(pr.a)) {
      while (queue.length && queue[0][0] <= pr.a) { queue.shift(); dirty = true }
    }
    if (pr.p !== undefined && pr.p !== echo) { echo = pr.p; dirty = true }
    if (pingAt && pr.q === ping) {
      c.setRtt(performance.now() - pingAt)
      pingAt = 0
    }
    if (Array.isArray(pr.r)) {
      for (const m of pr.r) {
        if (!Array.isArray(m) || !(m[0] > rin) || typeof m[1] !== 'string') continue
        rin = m[0]
        dirty = true
        c.dispatch(m[1], m[2])
      }
    }
    if (pr.u && typeof pr.u === 'object') {
      for (const [t, v] of Object.entries(pr.u)) {
        if (!Array.isArray(v) || !(v[0] > (useen.get(t) ?? 0))) continue
        useen.set(t, v[0])
        c.dispatch(t, v[1])
      }
    }
  }

  function compose() {
    const now = Date.now()
    for (const [t, v] of latest) if (now - v.at > 1000) latest.delete(t) // stale unreliable state: stop resending
    const u = {}
    for (const [t, v] of latest) u[t] = [v.n, v.d]
    const o = { role, k: key, a: rin, p: ping, q: echo, g: role === 'host' ? guestPeer : null, r: queue.slice(0, 16), u }
    while (bytes(o) > PRESENCE_LIMIT) {
      if (o.r.length > 1) o.r.pop()
      else if (Object.keys(o.u).length) {
        const big = Object.keys(o.u).sort((x, y) => bytes(o.u[y]) - bytes(o.u[x]))[0]
        console.warn('net: unreliable message too big for presence, dropped:', big)
        delete o.u[big]
        latest.delete(big)
      } else if (o.r.length) {
        console.warn('net: reliable message too big for presence, dropped:', o.r[0][1])
        queue.shift()
        o.r = []
      } else break
    }
    return o
  }

  function flush() {
    clearTimeout(flushTimer)
    flushTimer = 0
    if (!open || !dirty) return
    dirty = false
    lastFlush = performance.now()
    r.presence(compose()).catch((e) => console.warn('net: presence failed', e?.code, e?.message))
  }
  function flushSoon() {
    dirty = true
    if (!flushTimer) flushTimer = setTimeout(flush, Math.max(0, 33 - (performance.now() - lastFlush)))
  }

  function tick() {
    if (!open) return
    update()
    const now = performance.now()
    if (now - lastPing >= 500) {
      lastPing = now
      ping = (ping % 1e6) + 1
      pingAt = now
      dirty = true
    }
    if (latest.size) dirty = true // lets compose() expire stale entries
    flush()
  }

  function fail(message) {
    stop()
    r.leave().catch(() => {})
    joinDone.rej(new Error(message))
  }
  function stop() {
    if (!open) return
    open = false
    clearInterval(timer)
    clearTimeout(flushTimer)
    unPeers()
    forget()
    if (role === 'host') ns.presence({ host: null }).catch(() => {})
  }
  function end(message) {
    stop()
    r.leave().catch(() => {})
    link.peer = false
    c.status({ lost: true, ended: message })
  }

  link.send = (type, data, reliable = true) => {
    if (!open) return
    if (reliable) queue.push([++seq, type, data])
    else latest.set(type, { n: ++un, d: data, at: Date.now() })
    flushSoon()
  }
  link.close = () => {
    if (!open) return
    stop()
    r.leave().catch(() => {})
  }
  link.advertise = (info) => role === 'host' && open && advertise({ ...info, code })

  const unPeers = r.onPeers(() => update())
  const timer = setInterval(tick, 33)
  save({ b: 'room', code, role, key })
  if (role === 'host') advertise({})
  flush()

  if (role === 'guest') {
    // No host after 3 s → bad code; a host that never assigns us the slot → full.
    const hasHost = () => r.peers().some((x) => !x.sameTab && x.presence?.role === 'host')
    const t1 = setTimeout(() => !joined && open && !hasHost() && fail(INVALID), JOIN_WAIT_MS / 2)
    const t2 = setTimeout(() => !joined && open && fail(hasHost() ? FULL : INVALID), JOIN_WAIT_MS)
    try {
      await joinWait
    } finally {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }
  return link
}

// BroadcastChannel stand-in for the room capability (same subset of the API), for local testing: `?fakeroom`.
function fakeRoom() {
  const self = Math.random().toString(36).slice(2, 12)
  function scope(name) {
    const bc = new BroadcastChannel('tb-fakeroom:' + name)
    const others = new Map() // peer → {peer: Peer, seen}
    const listeners = new Set()
    let mine = Object.freeze({})
    let myAt = Date.now()
    let snapshot = Object.freeze([])
    let change = { joined: [], left: [], updated: [] }
    let notify = 0
    let open = true
    let sendTimer = 0
    const meObj = () => Object.freeze({ peer: self, by: 'fake-' + self, isMe: true, sameTab: true, kind: 'viewer', guest: false, presence: mine, updatedAt: myAt })
    let me = meObj()
    const rebuild = () => { snapshot = Object.freeze([me, ...[...others.values()].map((o) => o.peer)]) }
    const changed = (kind, p) => {
      change[kind].push(p)
      rebuild()
      notify ||= setTimeout(() => {
        notify = 0
        const ch = { peers: snapshot, ...change }
        change = { joined: [], left: [], updated: [] }
        for (const fn of listeners) fn(ch)
      }, 16)
    }
    const post = (type) => open && bc.postMessage({ type, from: self, presence: mine })
    bc.onmessage = ({ data: m }) => {
      if (!m || m.from === self) return
      if (m.type === 'bye') {
        const o = others.get(m.from)
        if (o) { others.delete(m.from); changed('left', o.peer) }
        return
      }
      if (m.type === 'hello') post('state')
      const o = others.get(m.from)
      const json = JSON.stringify(m.presence)
      if (o) {
        o.seen = Date.now()
        if (o.json === json) return
        o.json = json
        o.peer = Object.freeze({ ...o.peer, presence: Object.freeze(m.presence), updatedAt: Date.now() })
        changed('updated', o.peer)
      } else {
        const peer = Object.freeze({ peer: m.from, by: 'fake-' + m.from, isMe: false, sameTab: false, kind: 'viewer', guest: false, presence: Object.freeze(m.presence ?? {}), updatedAt: Date.now() })
        others.set(m.from, { peer, json, seen: Date.now() })
        changed('joined', peer)
      }
    }
    const alive = setInterval(() => {
      post('alive')
      for (const [id, o] of others) if (Date.now() - o.seen > 4000) { others.delete(id); changed('left', o.peer) }
    }, 1000)
    addEventListener('pagehide', () => post('bye'))
    rebuild()
    queueMicrotask(() => { changed('joined', me); post('hello') })
    return {
      name,
      presence(patch) {
        if (!open) return Promise.reject(Object.assign(new Error('left'), { code: 'invalid_argument' }))
        const next = { ...mine }
        for (const [k, v] of Object.entries(patch)) v === null ? delete next[k] : (next[k] = v)
        if (bytes(next) > 4096) return Promise.reject(Object.assign(new Error('presence over 4 KiB'), { code: 'invalid_argument' }))
        mine = Object.freeze(JSON.parse(JSON.stringify(next)))
        myAt = Date.now()
        me = meObj()
        changed('updated', me)
        sendTimer ||= setTimeout(() => { sendTimer = 0; post('state') }, 33) // ~30/s coalesced, like the platform
        return Promise.resolve()
      },
      peers: () => snapshot,
      onPeers(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      connected: () => open,
      onConnection(fn) {
        setTimeout(() => fn(open))
        return () => {}
      },
      async leave() {
        if (!open) return
        post('bye')
        open = false
        clearInterval(alive)
        listeners.clear()
        bc.close()
      },
    }
  }
  const lobby = scope('lobby')
  const rooms = new Map()
  return {
    ...lobby,
    async join(name) {
      if (!/^[a-z0-9][a-z0-9_.-]{0,47}$/.test(name)) throw Object.assign(new Error('bad name'), { code: 'invalid_argument' })
      if (!rooms.has(name)) {
        const s = scope(name)
        const leave = s.leave
        s.leave = async () => { rooms.delete(name); return leave() }
        rooms.set(name, s)
      }
      return rooms.get(name)
    },
  }
}

// ================================================================= SITES BACKEND (D1 + WebRTC)

const STUN = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }]
const P2P_SILENT_MS = 2000 // nothing on the DataChannels this long → back to relay
const P2P_WAIT_MS = 6000 // a P2P attempt gets this long before the guest retries
const RELAY_LIMIT = 60000 // chars per relayed batch (server caps at 64000)
const DC_BUFFER_LIMIT = 256 * 1024 // unreliable sends are dropped while the channel is this congested

async function api(body, keepalive = false) {
  let out
  try {
    const res = await fetch('/api/room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      keepalive,
    })
    out = await res.json()
  } catch {
    throw new Error(NETWORK)
  }
  if (out?.error) throw Object.assign(new Error(out.error), { server: true, gone: !!out.gone })
  return out
}

async function sitesHost() {
  const r = await api({ op: 'new' })
  return sitesLink('host', r.code, r.key, 0, false)
}
async function sitesJoin(code) {
  const r = await api({ op: 'join', code })
  return sitesLink('guest', code, r.key, r.cursor, false)
}
async function sitesResume(saved) {
  const r = await api({ op: 'rejoin', code: saved.code, key: saved.key })
  return sitesLink(r.role, saved.code, saved.key, r.cursor, true)
}

// Always runs the mailbox poll loop (heartbeat + signaling + relay). Messages go over P2P when both DataChannels are
// open, otherwise through the relay. The host is always the WebRTC offerer; the guest asks for (re)negotiation with
// `_hello`.
function sitesLink(role, code, key, cursor, resumed) {
  save({ b: 'sites', code, key, role })
  const c = core(role, code, 'relay')
  const { link } = c
  let open = true
  let lastHeard = 0

  // relay state
  let ack = cursor // highest mailbox row id processed
  let seq = Date.now() // our batch counter (server dedupes retried batches by it)
  let pending = null // batch sent but not confirmed: {seq, batch}
  const reliableQ = []
  const latest = new Map() // unreliable messages coalesced: type → data
  let lastGameTraffic = -1e9
  let wake = null

  // p2p state
  let pc = null, dcR = null, dcU = null
  let nego = (Math.random() * 1e9) | 0 // current negotiation id
  let iceQ = []
  let lastP2P = 0
  let nextHello = 0
  let helloDelay = P2P_WAIT_MS
  let lastPing = 0

  const setMode = (m) => {
    if (m === 'p2p') helloDelay = P2P_WAIT_MS
    if (c.setMode(m)) wake?.()
  }

  link.send = send
  link.close = () => {
    if (!open) return
    try { dcR?.readyState === 'open' && dcR.send(JSON.stringify({ t: '_bye' })) } catch {}
    api({ op: 'leave', code, key }, true).catch(() => {})
    stop()
  }
  link.advertise = () => {}

  function send(type, data, reliable = true) {
    if (!open) return
    const dc = reliable ? dcR : dcU
    if (link.mode === 'p2p' && dc?.readyState === 'open') {
      if (!reliable && dc.bufferedAmount > DC_BUFFER_LIMIT) return
      try {
        dc.send(JSON.stringify({ t: type, d: data }))
        return
      } catch {}
    }
    relay(type, data, reliable)
  }
  function stop() {
    open = false
    clearInterval(timer)
    closePC()
    forget()
    wake?.()
  }
  function end(message) {
    if (!open) return
    stop()
    link.peer = false
    c.status({ lost: true, ended: message })
  }

  function receive(t, d) {
    if (typeof t !== 'string') return
    lastHeard = performance.now()
    c.setPeer(true)
    if (t[0] === '_') internal(t, d)
    else c.dispatch(t, d)
  }
  function internal(t, d) {
    if (t === '_ping') return send('_pong', { t: d?.t }, false)
    if (t === '_pong') return c.setRtt(performance.now() - d?.t)
    if (t === '_bye') {
      lastHeard = -1e9
      closePC()
      setMode('relay')
      return c.setPeer(false)
    }
    if (t === '_hi' && role === 'guest') {
      // host came back after a reload: its old connection is gone
      closePC()
      setMode('relay')
      nextHello = 0
      return
    }
    if (t === '_hello' && role === 'host') {
      send('_ping', { t: performance.now() }, false) // answer right away so the guest sees us
      if (FORCE_RELAY || !d?.p2p || !Number.isInteger(d.n)) return dropP2P()
      return offer(d.n)
    }
    if (t === '_sdp' && d?.n === nego && (d.sdp?.type === 'offer' || d.sdp?.type === 'answer') && typeof d.sdp.sdp === 'string') {
      if (d.sdp.type === 'offer' && role === 'guest') answer(d.n, d.sdp)
      else if (d.sdp.type === 'answer' && role === 'host') accept(d.sdp)
      return
    }
    if (t === '_ice' && d?.n === nego && d.c && typeof d.c === 'object') {
      if (pc?.remoteDescription) pc.addIceCandidate(d.c).catch(() => {})
      else iceQ.push(d.c)
    }
  }

  // ---- WebRTC ----
  function newPC(n) {
    closePC()
    setMode('relay')
    nego = n
    const mine = (pc = new RTCPeerConnection({ iceServers: STUN }))
    dcR = pc.createDataChannel('r', { negotiated: true, id: 0 })
    dcU = pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 })
    pc.onicecandidate = (e) => {
      if (pc === mine && e.candidate) relay('_ice', { n, c: e.candidate.toJSON() }, true)
    }
    pc.onconnectionstatechange = () => {
      if (pc === mine && (mine.connectionState === 'failed' || mine.connectionState === 'closed')) dropP2P()
    }
    for (const dc of [dcR, dcU]) {
      dc.onopen = () => {
        if (pc === mine && dcR.readyState === 'open' && dcU.readyState === 'open') {
          lastP2P = performance.now()
          setMode('p2p')
        }
      }
      dc.onclose = () => pc === mine && dropP2P()
      dc.onmessage = (e) => {
        if (pc !== mine || typeof e.data !== 'string') return
        lastP2P = performance.now()
        let m
        try { m = JSON.parse(e.data) } catch { return }
        receive(m?.t, m?.d)
      }
    }
    return mine
  }
  function closePC() {
    const p = pc
    pc = dcR = dcU = null
    iceQ = []
    try { p?.close() } catch {}
  }
  function dropP2P() {
    closePC()
    setMode('relay')
    if (role === 'guest') {
      nextHello = performance.now() + 1000
      helloDelay = P2P_WAIT_MS
    }
  }
  async function flushIce(p) {
    const q = iceQ
    iceQ = []
    for (const cand of q) await p.addIceCandidate(cand).catch(() => {})
  }
  async function offer(n) {
    const p = newPC(n)
    try {
      await p.setLocalDescription(await p.createOffer())
      if (pc === p) relay('_sdp', { n, sdp: p.localDescription.toJSON() }, true)
    } catch (e) {
      console.warn('net: offer failed', e)
    }
  }
  async function answer(n, sdp) {
    const p = newPC(n)
    try {
      await p.setRemoteDescription(sdp)
      await flushIce(p)
      await p.setLocalDescription(await p.createAnswer())
      if (pc === p) relay('_sdp', { n, sdp: p.localDescription.toJSON() }, true)
    } catch (e) {
      console.warn('net: answer failed', e)
    }
  }
  async function accept(sdp) {
    const p = pc
    if (!p || p.signalingState !== 'have-local-offer') return
    try {
      await p.setRemoteDescription(sdp)
      await flushIce(p)
    } catch (e) {
      console.warn('net: accept failed', e)
    }
  }
  function hello() {
    closePC()
    nego = (nego + 1) | 0
    relay('_hello', { n: nego, p2p: !FORCE_RELAY }, true)
    nextHello = performance.now() + helloDelay
    helloDelay = Math.min(helloDelay * 2, 30000)
  }

  // ---- relay ----
  function relay(type, data, reliable) {
    if (reliable) {
      reliableQ.push([type, data])
      wake?.()
    } else {
      latest.delete(type) // keep insertion order = recency
      latest.set(type, data)
      if (type[0] !== '_') lastGameTraffic = performance.now()
    }
  }
  function takeBatch() {
    const out = []
    let size = 2
    const fits = (m) => {
      const s = JSON.stringify(m).length + 1
      if (s > RELAY_LIMIT) {
        console.warn('net: message too big for relay, dropped:', m[0], s)
        return true
      }
      if (size + s > RELAY_LIMIT) return false
      out.push(m)
      size += s
      return true
    }
    while (reliableQ.length && fits(reliableQ[0])) reliableQ.shift()
    for (const [t, d] of latest) {
      if (!fits([t, d])) break
      latest.delete(t)
    }
    return out.length ? out : null
  }
  function interval() {
    if (link.mode === 'p2p') return 1000
    if (pc) return 100 // negotiating: move ICE candidates quickly
    if (performance.now() - lastGameTraffic < 1500) return 50
    return 250
  }
  const sleep = (ms) => new Promise((res) => {
    wake = res
    setTimeout(res, ms)
  })
  async function loop() {
    let fails = 0
    while (open) {
      const started = performance.now()
      if (!pending) {
        const batch = takeBatch()
        if (batch) pending = { seq: ++seq, batch }
      }
      let more = false
      try {
        const r = await api({ op: 'poll', code, key, ack, ...(pending ?? {}) })
        pending = null
        fails = 0
        if (!open) return
        for (const row of Array.isArray(r.m) ? r.m : []) {
          if (!Array.isArray(row) || !(row[0] > ack)) continue
          ack = row[0]
          for (const m of Array.isArray(row[1]) ? row[1] : []) if (Array.isArray(m)) receive(m[0], m[1])
        }
        more = r.m?.length >= 40 || reliableQ.length > 0
      } catch (e) {
        if (e.gone) return end(e.message)
        if (e.server) pending = null // rejected (e.g. too big): don't resend forever
        fails++
      }
      const wait = fails ? Math.min(250 * fails, 2000) : more ? 0 : interval() - (performance.now() - started)
      if (wait > 0) await sleep(wait)
    }
  }

  // ---- heartbeat, loss detection, P2P retries ----
  function tick() {
    if (!open) return
    const now = performance.now()
    if (now - lastPing >= (link.mode === 'p2p' ? 500 : 1000)) {
      lastPing = now
      send('_ping', { t: now }, false)
    }
    if (link.mode === 'p2p' && now - lastP2P > P2P_SILENT_MS) dropP2P()
    if (link.peer && now - lastHeard > LOSS_MS) c.setPeer(false)
    if (role === 'guest' && !FORCE_RELAY && link.mode !== 'p2p' && link.peer && now >= nextHello) hello()
  }
  const timer = setInterval(tick, 250)

  if (role === 'guest') hello() // announce ourselves (also asks the host for P2P)
  else if (resumed) relay('_hi', {}, true) // host reloaded: tell the guest to renegotiate
  loop()
  return link
}

// ================================================================= PEER BACKEND (PeerJS cloud signaling + WebRTC)

// The public PeerJS server relays OFFER/ANSWER/CANDIDATE between ids and answers EXPIRE when `dst` is not connected.
// It drops connections that send payloads not shaped like the PeerJS client's, so ours mimic them.
const PEERJS = 'wss://0.peerjs.com/peerjs?key=peerjs&version=1.5.4'
const PEER_JOIN_MS = 15000
const rand = () => Math.random().toString(36).slice(2, 10)
const peerId = (code) => 'toughblokes-' + code.toLowerCase()
const P2P_FAILED = 'Nepodařilo se navázat přímé spojení. Zkuste stejnou Wi-Fi nebo jinou síť.'

// Resolves with the socket once the server says OPEN; rejects {taken} on ID-TAKEN.
function signal(id, onMsg) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${PEERJS}&id=${id}&token=${rand()}`)
    let opened = false
    const hb = setInterval(() => ws.readyState === 1 && ws.send('{"type":"HEARTBEAT"}'), 5000)
    const timeout = setTimeout(() => { ws.close(); reject(new Error(NETWORK)) }, 8000)
    ws.onmessage = (e) => {
      let m
      try { m = JSON.parse(e.data) } catch { return }
      if (opened) return onMsg(m)
      clearTimeout(timeout)
      if (m?.type === 'OPEN') {
        opened = true
        return resolve(ws)
      }
      ws.close()
      reject(Object.assign(new Error(NETWORK), { taken: m?.type === 'ID-TAKEN' }))
    }
    ws.onclose = () => {
      clearInterval(hb)
      clearTimeout(timeout)
      if (opened) onMsg({ type: 'CLOSED', ws })
      else reject(new Error(NETWORK))
    }
  })
}

async function peerLink(role, code, key, resumed) {
  const c = core(role, code, 'p2p')
  const { link } = c
  let open = true
  let ws = null
  let pc = null, dcR = null, dcU = null
  let cid = null // current negotiation (PeerJS connectionId)
  let remote = null // partner's PeerJS id
  let iceQ = []
  const outQ = [] // reliable messages waiting for the channel
  let lastHeard = 0, lastPing = 0
  let gkey = null, lostAt = 0 // host: whose slot it is
  let retryAt = 0, retryDelay = 3000, hostMissingSince = 0 // guest
  let joinDone = null

  const sig = (type, payload, dst = remote) => ws?.readyState === 1 && ws.send(JSON.stringify({ type, dst, payload }))

  async function connectSignal(first) {
    for (let i = 0; open; i++) {
      try {
        ws = await signal(role === 'host' ? peerId(code) : 'tbg-' + rand() + rand(), onSignal)
        return
      } catch (e) {
        if (first && e.taken && role === 'host' && !resumed) {
          code = link.code = genCode() // somebody has this code: pick another
          continue
        }
        if (first && i >= (resumed ? 6 : 2)) throw e // resumed host: its old socket may linger a few seconds
        await sleep(Math.min(1000 * (i + 1), 5000))
      }
    }
  }

  function onSignal(m) {
    if (!open) return
    const p = m?.payload
    if (m?.type === 'CLOSED') {
      if (m.ws === ws) {
        ws = null
        connectSignal(false).catch(() => {}) // network blip: get back on the signaling server
      }
      return
    }
    if (m?.type === 'EXPIRE') {
      if (role !== 'guest' || m.src !== peerId(code)) return
      if (joinDone) return joinDone.rej(new Error(INVALID))
      hostMissingSince ||= Date.now()
      return
    }
    if (!p || typeof p !== 'object' || typeof p.connectionId !== 'string') return
    if (m.type === 'OFFER' && role === 'host' && p.sdp?.type === 'offer' && typeof m.src === 'string') {
      const k = typeof p.metadata?.k === 'string' ? p.metadata.k.slice(0, 64) : ''
      const free = !gkey || gkey === k || (!link.peer && Date.now() - lostAt > RESERVE_MS)
      if (!free) {
        return sig('ANSWER', { sdp: { type: 'answer', sdp: 'v=0\r\n' }, type: 'data', connectionId: p.connectionId, browser: 'chrome', metadata: { full: 1 } }, m.src)
      }
      remote = m.src
      gkey = k
      cid = p.connectionId
      return answer(p.sdp)
    }
    if (p.connectionId !== cid) return
    if (m.type === 'ANSWER' && role === 'guest') {
      hostMissingSince = 0
      if (p.metadata?.full) {
        if (joinDone) return joinDone.rej(new Error(FULL))
        return end(FULL)
      }
      if (p.sdp?.type === 'answer' && pc?.signalingState === 'have-local-offer') {
        pc.setRemoteDescription(p.sdp).then(() => flushIce(pc), (e) => console.warn('net: answer rejected', e))
      }
      return
    }
    if (m.type === 'CANDIDATE' && p.candidate && typeof p.candidate === 'object') {
      if (pc?.remoteDescription) pc.addIceCandidate(p.candidate).catch(() => {})
      else iceQ.push(p.candidate)
    }
  }

  function newPC() {
    closePC()
    const mine = (pc = new RTCPeerConnection({ iceServers: STUN }))
    const id = cid
    dcR = pc.createDataChannel('r', { negotiated: true, id: 0 })
    dcU = pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 })
    pc.onicecandidate = (e) => {
      if (pc === mine && e.candidate?.candidate) sig('CANDIDATE', { candidate: e.candidate.toJSON(), type: 'data', connectionId: id })
    }
    pc.onconnectionstatechange = () => pc === mine && mine.connectionState === 'failed' && lost()
    for (const dc of [dcR, dcU]) {
      dc.onopen = () => {
        if (pc !== mine || dcR.readyState !== 'open' || dcU.readyState !== 'open') return
        lastHeard = performance.now()
        retryDelay = 3000
        while (outQ.length) dcR.send(outQ.shift())
        c.setPeer(true)
        joinDone?.res()
      }
      dc.onclose = () => pc === mine && lost()
      dc.onmessage = (e) => {
        if (pc !== mine || typeof e.data !== 'string') return
        lastHeard = performance.now()
        let msg
        try { msg = JSON.parse(e.data) } catch { return }
        receive(msg?.t, msg?.d)
      }
    }
    return mine
  }
  function closePC() {
    const p = pc
    pc = dcR = dcU = null
    iceQ = []
    try { p?.close() } catch {}
  }
  function lost() {
    closePC()
    if (link.peer) lostAt = Date.now()
    c.setPeer(false)
    retryAt = performance.now() + 1000
  }
  async function flushIce(p) {
    const q = iceQ
    iceQ = []
    for (const cand of q) await p.addIceCandidate(cand).catch(() => {})
  }
  async function offer() {
    cid = 'dc_' + rand() + rand()
    remote = peerId(code)
    const p = newPC()
    try {
      await p.setLocalDescription(await p.createOffer())
      if (pc === p) sig('OFFER', { sdp: p.localDescription.toJSON(), type: 'data', connectionId: cid, label: cid, reliable: true, serialization: 'json', metadata: { k: key }, browser: 'chrome' })
    } catch (e) {
      console.warn('net: offer failed', e)
    }
  }
  async function answer(sdp) {
    const id = cid
    const p = newPC()
    try {
      await p.setRemoteDescription(sdp)
      await flushIce(p)
      await p.setLocalDescription(await p.createAnswer())
      if (pc === p) sig('ANSWER', { sdp: p.localDescription.toJSON(), type: 'data', connectionId: id, browser: 'chrome', metadata: { ok: 1 } })
    } catch (e) {
      console.warn('net: answer failed', e)
    }
  }

  function receive(t, d) {
    if (typeof t !== 'string') return
    c.setPeer(true)
    if (t === '_ping') return send('_pong', { t: d?.t }, false)
    if (t === '_pong') return c.setRtt(performance.now() - d?.t)
    if (t === '_bye') {
      if (role === 'guest') return end(HOST_LEFT)
      gkey = null // guest left for good: slot is free
      closePC()
      return c.setPeer(false)
    }
    if (t[0] !== '_') c.dispatch(t, d)
  }
  function send(type, data, reliable = true) {
    if (!open) return
    const dc = reliable ? dcR : dcU
    const msg = JSON.stringify({ t: type, d: data })
    if (dc?.readyState === 'open') {
      if (!reliable && dc.bufferedAmount > DC_BUFFER_LIMIT) return
      try { return dc.send(msg) } catch {}
    }
    if (reliable && type[0] !== '_') {
      outQ.push(msg)
      if (outQ.length > 50) outQ.shift()
    }
  }
  function stop() {
    if (!open) return
    open = false
    clearInterval(timer)
    closePC()
    try { ws?.close() } catch {}
    forget()
  }
  function end(message) {
    if (!open) return
    stop()
    link.peer = false
    c.status({ lost: true, ended: message })
  }

  function tick() {
    if (!open) return
    const now = performance.now()
    if (link.peer && now - lastPing >= 500) {
      lastPing = now
      send('_ping', { t: now }, false)
    }
    if (link.peer && now - lastHeard > LOSS_MS) lost()
    if (role === 'guest' && !joinDone && !link.peer && ws && now >= retryAt) {
      retryAt = now + retryDelay
      retryDelay = Math.min(retryDelay * 2, 10000)
      offer()
    }
    if (hostMissingSince && Date.now() - hostMissingSince > HOST_GONE_MS) end(HOST_LEFT)
  }

  link.send = send
  link.close = () => {
    if (!open) return
    try { dcR?.readyState === 'open' && dcR.send('{"t":"_bye"}') } catch {}
    setTimeout(stop, 100) // let the bye leave
  }
  link.advertise = () => {}

  let timer = 0
  try {
    await connectSignal(true)
    if (role === 'guest') {
      await new Promise((res, rej) => {
        joinDone = { res, rej }
        setTimeout(() => rej(new Error(P2P_FAILED)), PEER_JOIN_MS)
        offer()
      })
      joinDone = null
    }
  } catch (e) {
    stop()
    throw e
  }
  save({ b: 'peer', code, key, role })
  timer = setInterval(tick, 250)
  return link
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
