// Tough Blokes — UI glue: screens, input routing, fixed-step loop, online host/guest sync, HUD.
// Other modules (engine/draw/audio/net) are loaded defensively: a broken module must not kill the menu.
import { icon, hasIcon, deviceName, deviceIcon, hintFor, helpRows, fmtTime, fmtNum, esc } from './ui-data.js'
import * as I from './ui-input.js'

const $ = q => document.querySelector(q)
const root = $('#root'), canvas = $('#arena'), overlay = $('#overlay')
const STEP = 1 / 60, BUF = 8 /* guest interpolation delay in ticks (~130 ms) */
const PICK_LOCK = 800 /* ms after a wave clear: a held shoot button must not pick a card */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

// ---- assets (relative URLs: the artifact build is served under a sub-path) ----------------------
const asset = f => new URL(f, import.meta.url).href
document.documentElement.style.setProperty('--hero', `url("${asset('hero.png')}")`)
for (const [fam, file, w, latinExt] of [
  ['Bangers', 'bangers-latin-400-normal', 400], ['Bangers', 'bangers-latin-ext-400-normal', 400, 1],
  ...[600, 700, 800].flatMap(w => [['Barlow', `barlow-condensed-latin-${w}-normal`, w], ['Barlow', `barlow-condensed-latin-ext-${w}-normal`, w, 1]]),
]) {
  const f = new FontFace(fam, `url("${asset(file + '.woff2')}")`, { weight: String(w), ...(latinExt ? { unicodeRange: 'U+0100-024F' } : {}) })
  f.load().then(x => document.fonts.add(x)).catch(() => {})
}

// ---- modules -------------------------------------------------------------------------------------
const imp = async p => { try { return await import(p) } catch (e) { console.error('[TB] nelze načíst', p, e); return {} } }
const [E, R, A, N, M] = await Promise.all(['./engine.mjs', './draw.js', './audio.js', './net.js', './maps.js'].map(imp))
const warned = new Set()
function safe(name, fn) {
  try { return fn() } catch (e) { if (!warned.has(name)) { warned.add(name); console.error('[TB]', name, e) } }
}
const sfx = evs => safe('audio.play', () => A.play?.(evs))
const uiSound = k => safe('audio.ui', () => A.ui?.(k))

const WEAPONS = (E.weapons || []).map(w => Array.isArray(w) ? { name: w[0], desc: w[1] } : w)
// Weapon art: ./weapons/{key}.png (key from engine, else by index of the CONTRACT roster). Minigun art faces right → flipped in CSS.
const WKEYS = ['pistol', 'smg', 'minigun', 'plasma', 'grenade', 'rocket']
const wkey = w => WKEYS.includes(WEAPONS[w]?.key) ? WEAPONS[w].key : WKEYS[w] || 'pistol'
const wimg = w => `<img class="wimg w-${wkey(w)}" src="${asset('weapons/' + wkey(w) + '.png')}" alt="">`
const ELEMENTS = (E.elements || []).map(e => Array.isArray(e) ? { name: e[0], desc: e[1], ability: e[2], abilityDesc: e[3], color: e[4], cd: e[5] } : e)
const combos = loads => safe('engine.reactionsFor', () => E.reactionsFor?.(loads)) || []
// Upgrades (engine): [{id,key,name,desc,icon,max,kind,w?,e?,rare?}]. p.up = {id: level}, p.e2 = second element or -1.
const UPG = Array.isArray(E.upgrades) ? E.upgrades : []
const upg = id => UPG.find(u => u.id === id) || UPG.find(u => u.key === id)
const upLevel = (p, u) => +(p?.up?.[u.id] ?? p?.up?.[u.key] ?? 0) || 0
// v4 kinds: secondary (u.w2 = weapon id), fill (u.fill = index into E.fills, element colour), mod, synergy, curse (trade-off).
const FILLS = Array.isArray(E.fills) ? E.fills : []
const fillElem = f => Number.isInteger(FILLS[f]?.e) ? FILLS[f].e : -1
const upElem = u => Number.isInteger(u.e) ? u.e : Number.isInteger(u.fill) ? fillElem(u.fill) : -1
const KIND = {
  weapon: ['#ff9b3d', 'dmg', ''], element: ['#b48cff', 'combo', ''], body: ['#7dff9b', 'hp', ''], team: ['#63dcff', 'team', 'Tým'],
  secondary: ['#ffd23d', 'w2', 'Druhá zbraň'], fill: ['#ff9b3d', 'fill', 'Náplň'], mod: ['#9fe0ff', 'optics', 'Úprava'],
  synergy: ['#ff7de9', 'combo', 'Synergie'], curse: ['#ff3b4a', 'glass', 'Riziko'],
}
const upColor = u => u.kind === 'curse' ? KIND.curse[0] : upElem(u) >= 0 ? ELEMENTS[upElem(u)]?.color : u.rare ? '#ffcb33' : KIND[u.kind]?.[0] || '#c3d2ee'
const upIcon = u => Number.isInteger(u.w2) ? wimg(u.w2) : icon(upElem(u) >= 0 ? 'e' + upElem(u) : hasIcon(u.icon) ? u.icon : KIND[u.kind]?.[1] || 'power')
const ups = p => Object.entries(p?.up || {}).map(([id, lv]) => [upg(Number.isNaN(+id) ? id : +id), +lv]).filter(([u, lv]) => u && lv > 0)
const upChips = p => ups(p).map(([u, lv]) => `<span class="uchip" style="--c:${upColor(u)}" title="${esc(u.name)}${u.max > 1 ? ' ' + lv + '/' + u.max : ''}">${upIcon(u)}${u.max > 1 ? `<b>${lv}</b>` : ''}</span>`).join('')
const MAPS = Array.isArray(M.maps) ? M.maps : []
const backend = () => safe('net.backend', () => N.backend?.()) ?? (N.host ? 'sites' : 'none')

// ---- settings ------------------------------------------------------------------------------------
const settings = { assist: [true, true], shake: true }
try { Object.assign(settings, JSON.parse(localStorage.getItem('tb-settings') || '{}')) } catch {}
const saveSettings = () => { try { localStorage.setItem('tb-settings', JSON.stringify(settings)) } catch {} }

// ---- app state -----------------------------------------------------------------------------------
const S = {
  screen: 'menu',      // menu | join | local | online | play
  mode: 'local',       // local | host | guest
  modal: '',           // help | settings | pause | busy | error | conn
  load: [[0, 0], [5, 1]], ready: [false, false], cursor: [0, 0],
  devs: [I.isTouch() ? 'touch' : 'kbm', null],   // local seats
  link: null, peer: false, everPeer: false, net: {}, token: 0,
  s: null, phase: null, paused: false, feed: [], again: false, partnerAssist: true,
  games: [], err: null, busy: '', connMsg: '',
  map: -1,             // arena index, -1 = random
  chosen: [null, null], rerolled: [false, false], brkT: 0, wk: 0, wrx: {},   // break: picked upgrade ids, break start, wave-start kills, reactions this wave
}
{ const m = +localStorage.getItem('tb-map'); S.map = Number.isInteger(m) && m >= 0 && m < MAPS.length ? m : -1 }
const H = { k: 0, acc: 0, n: 0, recent: [], in: I.idle(), inT: 0, ack: 0 }   // host / local sim
let G = {}                                                                         // guest sync state
const resetGuest = () => { G = { snaps: [], lastN: -1, lastEv: -1, evq: [], rk: null, latestK: 0, acc: 0, seq: G.seq || 0, hist: [], pending: null, pred: null, err: { x: 0, y: 0 }, aim: null, lastT: 0, healT: 0 } }
resetGuest()
const me = () => S.mode === 'guest' ? 1 : 0
const online = () => S.mode !== 'local'
const validLoad = l => Array.isArray(l) && l.length === 2 && l.every(v => Number.isInteger(v) && v >= 0 && v < 6)

// ---- small DOM helpers ---------------------------------------------------------------------------
let toastT
function toast(msg) { const t = $('#toast'); if (!t) return; t.textContent = msg; clearTimeout(toastT); toastT = setTimeout(() => t.textContent = '', 3600) }
const btn = (a, label, ic = '', cls = '', off = false) => `<button data-a="${a}" class="${cls}"${off ? ' disabled' : ''}>${ic ? icon(ic) : ''}<span>${label}</span></button>`
const square = (a, label, ic) => `<button class="square" data-a="${a}" title="${label}" aria-label="${label}">${icon(ic)}</button>`
const face = i => { const src = R.portraits?.[i]; return `<span class="portrait p${i}">${src ? `<img src="${src}" alt="">` : `<img src="${asset(i ? '2.jpg' : '1.jpg')}" class="raw" alt="">`}</span>` }
const setText = (el, v) => { if (el && el._t !== v) { el._t = v; el.textContent = v } }
const setW = (el, f) => { const v = Math.round(clamp(f, 0, 1) * 1000) / 10 + '%'; if (el && el._w !== v) { el._w = v; el.style.width = v } }
function paint(html) {
  const f = document.activeElement?.dataset?.a
  root.innerHTML = html
  if (f) root.querySelector(`[data-a="${CSS.escape(f)}"]`)?.focus({ preventScroll: true })
}

// ==================================================================================================
// Screens
// ==================================================================================================
function render() {
  document.body.className = 'scr-' + S.screen
  canvas.classList.toggle('on', S.screen === 'play')
  if (S.screen === 'menu') paint(menuHTML())
  if (S.screen === 'join') paint(joinHTML())
  if (S.screen === 'local' || S.screen === 'online') paint(lobbyHTML())
  if (S.screen === 'play') renderPlay()
  dialog()
}
// re-render after state change without rebuilding the running arena
function refresh() {
  if (S.screen === 'play') renderPanel()
  else render()
}

function menuHTML() {
  const off = backend() === 'none'
  return `<div class="home"><aside>${square('mute', 'Zvuk', muted() ? 'mute' : 'sound')}${document.fullscreenEnabled ? square('full', 'Celá obrazovka', 'full') : ''}</aside>
  <div class="menu"><h1 aria-label="Tough Blokes"><span>TOUGH</span> <b>BLOKES</b></h1>
  <div class="options">${btn('host', 'Vytvořit online lobby', 'host', 'primary', off)}${btn('joinscreen', 'Připojit se', 'join', '', off)}${btn('local', 'Hrát na jedné obrazovce', 'local')}</div>
  ${off ? '<p class="note">Online hra tady není dostupná – chybí herní server. Hrajte na jedné obrazovce.</p>' : ''}
  <nav class="sub">${btn('help', 'Jak hrát', 'help', 'guide')}${btn('settings', 'Nastavení', 'gear', 'guide')}</nav></div></div>`
}

const header = title => `<header>${btn('exit', 'Zpět', 'back', 'minor')}<h2>${title}</h2>${btn('help', 'Ovládání', 'help', 'minor')}</header>`

function joinHTML() {
  return `<div class="shell narrow">${header('Připojit se')}
  <form class="codeform" id="codeform"><label for="code">Kód lobby od kamaráda</label>
  <div class="coderow"><input id="code" maxlength="7" placeholder="ABC1234" autocomplete="off" spellcheck="false" autocapitalize="characters" required>${btn('submit', 'Připojit', 'join', 'primary')}</div></form>
  <h4>Otevřené hry</h4><div id="games" class="games">${gamesHTML()}</div></div>`
}
function gamesHTML() {
  if (!N.lobbies) return '<p class="muted">Seznam her není k dispozici – použij kód nebo odkaz pozvánky.</p>'
  if (backend() === 'peer') return '<p class="muted">Na tomto serveru se hry nevypisují – zadej kód od kamaráda nebo otevři jeho odkaz pozvánky.</p>'
  if (!S.games.length) return '<p class="muted">Zatím nikdo nečeká. Až někdo vytvoří lobby, objeví se tady.</p>'
  return S.games.map(g => {
    const [w, e] = validLoad(g.load) ? g.load : [0, 0]
    return `<button class="game" data-a="joincode:${esc(g.code)}"><b>${esc(g.code)}</b><strong>${esc(g.name || 'Hráč')}</strong><span>${wimg(w)}${esc(WEAPONS[w]?.name || '')} · <i style="color:${ELEMENTS[e]?.color}">${icon('e' + e)}${esc(ELEMENTS[e]?.name || '')}</i></span><em>Připojit ${icon('join')}</em></button>`
  }).join('')
}

// ---- loadout panels ------------------------------------------------------------------------------
function canEdit(i) {
  if (S.screen === 'play') return S.mode === 'local' ? i < (S.s?.ps.length || 0) : i === me()
  return S.mode === 'local' ? !!S.devs[i] : i === me()
}
function playerTag(i) {
  if (online()) return i === me() ? 'Ty' : 'Spoluhráč'
  return deviceName(S.devs[i])
}
function panelHead(i, extra = '') {
  const status = S.ready[i] ? '<em class="ok">' + icon('check') + 'Připraven</em>' : '<em>Vybírá výbavu…</em>'
  return `<div class="profile">${face(i)}<div><h3>Hráč ${i + 1} <small>${esc(playerTag(i))}</small></h3>${status}</div>${extra}</div>`
}
function loadoutPanel(i) {
  const [w, e] = S.load[i], W = WEAPONS[w] || {}, El = ELEMENTS[e] || {}, edit = canEdit(i)
  const grid = (list, kind, sel) => `<div class="grid${kind ? '' : ' weapons'}${S.cursor[i] === kind && edit ? ' cur' : ''}">${list.map((it, j) =>
    `<button data-a="pick:${i}:${kind}:${j}" class="choice${j === sel ? ' sel' : ''}" style="--c:${kind ? it.color : 'var(--team)'}" aria-pressed="${j === sel}"${edit ? '' : ' disabled'} title="${esc(it.name)}">${kind ? icon('e' + j) : wimg(j)}<span>${esc(it.name)}</span></button>`).join('')}</div>`
  let extra = ''
  if (S.screen === 'local' && S.devs[i]) {
    extra = `<div class="seat">${S.devs[i] === 'kbm' || S.devs[i] === 'kl' ? `<button class="minor" data-a="swap:${i}" title="Přepnout ovládání">${icon(deviceIcon(S.devs[i]))}</button>` : ''}<button class="minor" data-a="drop:${i}" title="Uvolnit místo" aria-label="Uvolnit místo">${icon('close')}</button></div>`
  }
  return `<section class="panel p${i}">${panelHead(i, extra)}
  <h4>Zbraň</h4>${grid(WEAPONS, 0, w)}<p class="desc"><b>${esc(W.name)}</b> ${esc(W.desc)}</p>
  <h4>Živel</h4>${grid(ELEMENTS, 1, e)}<p class="desc">${esc(El.desc)}</p>
  <p class="abil" style="--c:${El.color}">${icon('e' + e)}<b>${esc(El.ability)}${El.cd ? ' · ' + El.cd + ' s' : ''}</b> ${esc(El.abilityDesc)}</p>
  ${edit ? `<button data-a="ready:${i}" class="readybtn${S.ready[i] ? ' on' : ''}">${icon('check')}<span>${S.ready[i] ? 'Připraven' : 'Jsem připraven'}</span></button>` : ''}
  ${S.mode === 'local' && S.devs[i] ? `<p class="keys">${esc(hintFor(S.devs[i]))}</p>` : ''}</section>`
}
function emptySeat(i) {
  return `<section class="panel p${i} empty"><div class="profile">${face(i)}<div><h3>Hráč ${i + 1}</h3><em>Volné místo</em></div></div>
  <div class="joinbox"><p class="big">Stiskni tlačítko a připoj se</p>
  <ul><li><kbd>A</kbd> ovladač</li><li><kbd>K</kbd> klávesnice vpravo · šipky</li><li><kbd>F</kbd> klávesnice vlevo · WASD</li></ul>
  ${btn('seat:' + i, I.isTouch() ? 'Dotykové ovládání' : 'Myš + klávesnice', I.isTouch() ? 'touch' : 'mouse', 'minor')}
  ${i === 1 ? '<p class="muted">Bez druhého hráče hraješ sólo.</p>' : ''}</div></section>`
}
function waitingSeat(i) {
  return `<section class="panel p${i} empty"><div class="profile">${face(i)}<div><h3>Hráč ${i + 1}</h3><em>Čeká se na spoluhráče…</em></div></div>
  <div class="joinbox"><div class="spinner"></div><p class="big">Pošli kamarádovi odkaz s pozvánkou</p><p class="muted">Jakmile se připojí, uvidíš tady jeho výbavu.</p></div></section>`
}
function activeLoads() {
  if (S.mode === 'local') return S.devs.map((d, i) => d && S.load[i]).filter(Boolean)
  return S.peer ? S.load : [S.load[me()]]
}
function combosHTML() {
  const loads = activeLoads(), list = loads.length ? combos(loads) : []
  return `<div class="combos"><b>${loads.length > 1 ? 'Vaše kombinace' : 'Tvoje reakce'}:</b> ${list.length
    ? list.map(c => `<span class="rx${c.duo ? ' duo' : ''}" title="${esc(c.desc)}">${esc(c.label)}${c.duo ? '<small>DUO</small>' : ''}</span>`).join('')
    : '<em>žádná přímá reakce – zkuste jiný živel nebo zbraň</em>'}</div>
  <p class="tip">${icon('combo')}Zasáhni nepřítele dvěma různými živly = reakce</p>`
}
function netBadge() {
  if (!S.link) return ''
  const st = S.net || {}, mode = st.mode || S.link.mode, rtt = st.rtt ?? S.link.rtt
  const cls = st.lost ? 'bad' : rtt > 150 ? 'mid' : 'good'
  return `<span class="net ${cls}"><i></i>${st.lost ? 'Spojení přerušeno' : (mode === 'p2p' ? 'Přímé spojení' : mode === 'relay' ? 'Přes server' : mode === 'room' ? 'Místnost' : 'Online') + (rtt ? ' · ' + Math.round(rtt) + ' ms' : '')}</span>`
}
function mapBar() {
  if (!MAPS.length) return ''
  const edit = S.mode !== 'guest', m = MAPS[S.map]
  const thumb = m ? `<img src="${asset(m.img)}" alt="">` : '<span class="rnd">?</span>'
  return `<div class="mapbar">${edit ? `<button class="mapthumb" data-a="maps" title="Vybrat arénu">${thumb}</button>` : `<span class="mapthumb">${thumb}</span>`}
  <div class="mapname"><small>Aréna</small><b>${esc(m?.name || 'Náhodná')}</b></div>
  ${edit ? `<button class="minor arrow" data-a="mapstep:-1" aria-label="Předchozí aréna">${icon('back')}</button><button class="minor arrow" data-a="mapstep:1" aria-label="Další aréna">${icon('next')}</button>` : '<span class="muted">vybírá hostitel</span>'}</div>`
}
function setMap(i) {
  if (S.mode === 'guest' || !MAPS.length) return
  S.map = ((i + 1) % (MAPS.length + 1) + MAPS.length + 1) % (MAPS.length + 1) - 1
  try { localStorage.setItem('tb-map', S.map) } catch {}
  uiSound('hover'); if (S.mode === 'host') sendLobby()
  if (S.modal === 'maps') { S.modal = ''; dialog() }
  refresh()
}
function inviteLink() { return location.origin + location.pathname + location.search + '#lobby=' + (S.link?.code || '') }

function lobbyHTML() {
  if (!WEAPONS.length) return `<div class="shell">${header('Lobby')}<p class="note">Herní jádro se nepodařilo načíst. Obnov stránku.</p></div>`
  if (S.mode === 'local') {
    const seated = S.devs.filter(Boolean).length
    return `<div class="shell">${header('Hra na jedné obrazovce')}
    <div class="pair">${[0, 1].map(i => S.devs[i] ? loadoutPanel(i) : emptySeat(i)).join('')}</div>${combosHTML()}
    <div class="actions">${mapBar()}${btn('start', seated === 1 ? 'Hrát sólo' : 'Spustit hru', '', 'primary big', !seated)}</div>
    <p class="hint">Vyber výbavu svým ovladačem: nahoru/dolů řádek, doleva/doprava volba, střelba = připraven. Až budou všichni připraveni, hra začne.</p></div>`
  }
  const m = me(), o = 1 - m, host = S.mode === 'host'
  const panels = [0, 1].map(i => i === m || S.peer ? loadoutPanel(i) : waitingSeat(i)).join('')
  const canStart = host && S.peer && S.ready[0] && S.ready[1]
  return `<div class="shell">${header('Online lobby')}
  <div class="invite"><span>Kód lobby</span><b>${esc(S.link?.code || '…')}</b>${btn('copy', 'Kopírovat pozvánku', 'copy', 'minor')}${navigator.share ? btn('share', 'Sdílet', 'share', 'minor') : ''}${netBadge()}</div>
  <div class="pair">${panels}</div>${combosHTML()}
  <div class="actions">${mapBar()}${host ? btn('start', canStart ? 'Spustit hru' : !S.peer ? 'Čeká se na spoluhráče' : !S.ready[o] ? 'Spoluhráč vybírá…' : 'Potvrď připravenost', '', 'primary big', !canStart) : `<p class="muted">${S.ready[m] ? 'Hru spustí hostitel.' : 'Potvrď připravenost, hru pak spustí hostitel.'}</p>`}</div>
  <p class="hint">${esc(hintFor('any'))}</p></div>`
}

// ---- play screen (HUD + panels over the canvas) ---------------------------------------------------
let hud = null
function renderPlay() {
  root.innerHTML = '<div id="hud"></div><div id="panel"></div><div id="touch"></div>'
  hud = null
  if (S.s) buildHud()
  if (I.isTouch()) I.mountTouch($('#touch'), () => openPause())
  renderPanel()
}
function buildHud() {
  const s = S.s, el = $('#hud'); if (!s || !el) return
  const card = (p, i) => {
    const W = WEAPONS[p.w] || {}, El = ELEMENTS[p.e] || {}, E2 = p.e2 >= 0 ? ELEMENTS[p.e2] : null
    const name = online() ? (i === me() ? 'Ty' : 'Spoluhráč') : 'Hráč ' + (i + 1)
    const w2 = p.w2 >= 0 ? p.w2 : -1, fe = fillElem(p.fill), F = FILLS[p.fill]
    const sec = w2 >= 0 ? `<span class="hsec" title="Druhá zbraň: ${esc(WEAPONS[w2]?.name)} (${esc(altKey(i))})">${wimg(w2)}<i></i><em></em><kbd>${esc(altKey(i))}</kbd></span>` : ''
    const fill = F ? `<span class="hfill" style="--c:${fe >= 0 ? ELEMENTS[fe]?.color : '#ff9b3d'}" title="${esc(F.name)}">${icon(fe >= 0 ? 'e' + fe : 'fill')}</span>` : ''
    const optic = p.view > 1.01 ? `<span class="hopt" title="Optika: vidíš o ${Math.round((p.view - 1) * 100)} % víc">${icon('optics')}+${Math.round((p.view - 1) * 100)} %</span>` : ''
    return `<div class="hcard p${i}" id="hc${i}">${face(i)}<div class="hinfo"><div class="hname">${name}${wimg(p.w)}${sec}${fill}${optic}<small>${esc(W.name)} · ${esc(El.name)}${E2 ? ' + ' + esc(E2.name) : ''}</small></div>
    <div class="hp"><i></i><span></span></div><div class="hdash"><i></i><span>Úskok</span><span class="hups">${upChips(p)}</span></div></div>
    ${E2 ? `<div class="hab2" style="--c:${E2.color}" title="Druhý živel: ${esc(E2.name)}">${icon('e' + p.e2)}</div>` : ''}
    <div class="hab" style="--c:${El.color || '#fff'}" title="${esc(El.ability)}">${icon('e' + p.e)}<span></span></div><div class="hstate"></div></div>`
  }
  el.innerHTML = `${card(s.ps[0], 0)}<div class="hmid"><div class="wave"></div><div class="left"></div>
    <div class="boss" hidden><span></span><div class="bar"><i></i></div></div></div>${s.ps[1] ? card(s.ps[1], 1) : '<div class="hcard ghost"></div>'}
    <div class="hcorner">${netBadge() ? '<span class="hnet"></span>' : ''}${square('pause', 'Pauza (Esc)', 'pause')}</div>
    <div class="feed"></div><div class="team"></div>`
  hud = {
    n: s.ps.length, w: s.ps.map(hudKey),
    cards: s.ps.map((_, i) => { const c = $('#hc' + i); return { c, sec: c.querySelector('.hsec'), secI: c.querySelector('.hsec i'), secT: c.querySelector('.hsec em'), hp: c.querySelector('.hp i'), hpt: c.querySelector('.hp span'), dash: c.querySelector('.hdash i'), ab: c.querySelector('.hab'), abt: c.querySelector('.hab span'), st: c.querySelector('.hstate') } }),
    wave: el.querySelector('.wave'), left: el.querySelector('.left'), boss: el.querySelector('.boss'), bossN: el.querySelector('.boss span'), bossB: el.querySelector('.boss i'),
    net: el.querySelector('.hnet'), feed: el.querySelector('.feed'), team: el.querySelector('.team'), feedKey: '',
  }
}
const hudKey = p => [p.w, p.e, p.e2, p.w2, p.fill, p.view, JSON.stringify(p.up || {})].join(':')
// Secondary-weapon readiness from the engine's per-weapon trigger slot p.s2 = {gun, ammo, reload, charge, spin}.
function secState(p) {
  const s2 = p.s2 || {}, W = WEAPONS[p.w2] || {}
  if (s2.reload > 0) return { f: 1 - clamp(s2.reload / (W.reload || 1.5), 0, 1), t: 'nabíjí' }
  const f = 1 - clamp((s2.gun || 0) / (W.rate || 0.5), 0, 1)
  return { f, t: W.drum ? String(s2.ammo ?? W.drum) : '' }
}
const altKey = i => { const d = S.mode === 'local' && S.s?.ps.length > 1 ? S.devs[i] : 'any'; return d === 'kl' ? 'T' : d === 'kr' ? 'U' : d?.startsWith('pad') ? 'LB' : d === 'touch' ? '2.' : 'G' }
function updateHud(s) {
  if (!s?.ps) return
  if (!hud || hud.n !== s.ps.length || s.ps.some((p, i) => hud.w[i] !== hudKey(p))) buildHud()
  if (!hud) return
  const rt = E.REVIVE_TIME || 1.5
  s.ps.forEach((p, i) => {
    const c = hud.cards[i]; if (!c) return
    setW(c.hp, p.hp / (p.maxHp || 100)); setText(c.hpt, String(Math.max(0, Math.ceil(p.hp))))
    setW(c.dash, 1 - clamp((p.dash || 0) / 1.1, 0, 1))
    if (c.sec) { const st = secState(p); setW(c.secI, st.f); setText(c.secT, st.t); c.sec.classList.toggle('ready', st.f >= 1) }
    const cdf = p.cdMax ? clamp(p.cd / p.cdMax, 0, 1) : (p.cd > 0 ? 1 : 0)
    const v = String(Math.round(cdf * 100)); if (c.ab._cd !== v) { c.ab._cd = v; c.ab.style.setProperty('--cd', cdf); c.ab.classList.toggle('ready', cdf <= 0) }
    setText(c.abt, p.cd > 0.05 ? String(Math.ceil(p.cd)) : '')
    const st = p.off ? 'ODPOJEN' : p.down ? (p.rev > 0 ? `OŽIVOVÁNÍ ${Math.round(p.rev / rt * 100)} %` : s.ps.length > 1 && s.phase === 'fight' ? 'PADL – OŽIV HO!' : 'PADL') : ''
    setText(c.st, st); c.c.classList.toggle('down', !!(p.down || p.off)); c.c.classList.toggle('hurt', (p.hurt || 0) > 0.3)
  })
  const alive = (s.ms || []).filter(m => m.st !== 'dead').length
  setText(hud.wave, 'Vlna ' + (s.wave || 1))
  setText(hud.left, s.phase === 'fight' ? (alive + (s.left || 0)) + ' nepřátel' : s.phase === 'break' ? 'Přestávka' : '')
  hud.boss.hidden = !s.boss
  if (s.boss) { setText(hud.bossN, (s.boss.name || 'Boss') + (s.boss.phase ? ' · fáze ' + s.boss.phase : '')); setW(hud.bossB, s.boss.hp / (s.boss.max || 1)) }
  if (hud.net) { const b = netBadge(); if (hud.net._b !== b) { hud.net._b = b; hud.net.innerHTML = b } }
  const now = performance.now()
  S.feed = S.feed.filter(f => now - f.t < 4500)
  const key = S.feed.map(f => f.t).join()
  if (key !== hud.feedKey) {
    hud.feedKey = key
    hud.feed.innerHTML = S.feed.map(f => `<div class="rx${f.duo ? ' duo' : ''}" style="--c:${ELEMENTS[f.e]?.color || '#ffcb33'}">${esc(f.label)}${f.duo ? '<small>DUO</small>' : ''}</div>`).join('')
  }
  setText(hud.team, s.team ? 'Týmové reakce: ' + s.team : '')
  syncBreak(s)
}

function renderPanel() {
  const el = $('#panel'); if (!el) return
  document.body.dataset.phase = S.phase || ''
  const s = S.s
  if (!s) { el.innerHTML = S.mode === 'guest' ? '<div class="sheet small"><div class="spinner"></div><h2>Načítám zápas…</h2></div>' : ''; return }
  if (S.phase === 'break') el.innerHTML = breakHTML(s)
  else if (S.phase === 'over') el.innerHTML = resultsHTML(s)
  else el.innerHTML = ''
}
// ---- break: upgrade pick ---------------------------------------------------------------------------
const hasPicked = i => S.chosen[i] != null || !!(S.s?.ps[i]?.picked || S.s?.picked?.[i])
const pname = i => online() ? (i === me() ? 'Ty' : 'Spoluhráč') : 'Hráč ' + (i + 1)
function upCard(i, p, id, j, small = false) {
  const u = upg(id) || { name: '?', desc: '', max: 1 }, lv = upLevel(p, u), max = u.max || 1, picked = hasPicked(i)
  const cls = [u.rare && 'rare', u.kind === 'curse' && 'curse', Number.isInteger(u.w2) && 'sec', S.chosen[i] === id && 'sel', picked && S.chosen[i] !== id && 'dim', !picked && canEdit(i) && S.cursor[i] === j && 'cur', small && 'small'].filter(Boolean).join(' ')
  const pips = Array.from({ length: max }, (_, k) => `<i class="${k < lv ? 'on' : k === lv ? 'new' : ''}"></i>`).join('')
  return `<button class="ucard ${cls}" data-a="card:${i}:${j}" style="--c:${upColor(u)}"${picked || !canEdit(i) ? ' disabled' : ''}>
    ${u.rare ? '<small class="tag">Vzácné</small>' : KIND[u.kind]?.[2] ? `<small class="tag k-${u.kind}">${KIND[u.kind][2]}</small>` : ''}<span class="uic">${upIcon(u)}</span><b>${esc(u.name)}</b>
    ${small ? '' : `<p>${esc(u.desc)}</p>`}<span class="pips">${pips}<em>${Math.min(lv + 1, max)}/${max}</em></span>
    ${S.chosen[i] === id ? `<span class="got">${icon('check')}Vybráno</span>` : ''}</button>`
}
function offerRow(s, i) {
  const p = s.ps[i], offers = s.offers?.[i] || [], picked = hasPicked(i)
  const status = p.off ? 'Odpojen' : picked ? 'Vybráno – čeká se' : canEdit(i) ? 'Vyber vylepšení' : 'Vybírá…'
  return `<section class="urow p${i}"><div class="profile">${face(i)}<div><h3>${pname(i)} ${!online() && S.devs[i] ? `<small>${esc(deviceName(S.devs[i]))}</small>` : ''}</h3><em class="${picked ? 'ok' : ''}">${picked ? icon('check') : ''}${status}</em></div>${upChips(p) ? `<div class="hups">${upChips(p)}</div>` : ''}</div>
  <div class="cards">${offers.length ? offers.map((id, j) => upCard(i, p, id, j)).join('') : '<p class="muted">Žádné nabídky.</p>'}</div>
  ${canEdit(i) && E.reroll ? `<button class="minor reroll" data-a="reroll:${i}"${picked || !rerollsLeft(i) ? ' disabled' : ''}>${icon('reroll')}<span>Přehodit ${rerollsLeft(i) ? '(' + rerollsLeft(i) + '×)' : '– použito'}</span><kbd>${esc(rerollKey(i))}</kbd></button>` : ''}</section>`
}
// Přehodit: one free reroll per break per player (engine s.rerolls). Guest asks the host and hides the button until the new offer arrives.
const rerollsLeft = i => S.rerolled[i] ? 0 : Math.max(0, S.s?.rerolls?.[i] ?? 1)
const rerollKey = i => { const d = online() || S.s?.ps.length === 1 ? 'any' : S.devs[i]; return d?.startsWith('pad') ? 'Y' : d === 'kr' ? 'I' : 'X' }
function reroll(i) {
  if (S.phase !== 'break' || hasPicked(i) || !canEdit(i) || !rerollsLeft(i)) return
  uiSound('click'); S.cursor[i] = 0
  if (S.mode === 'guest') { S.rerolled[i] = true; S.link?.send('reroll', {}); return renderPanel() }
  if (safe('engine.reroll', () => E.reroll?.(S.s, i))) renderPanel()
}
function partnerRow(s, i) {
  const p = s.ps[i]; if (!p) return ''
  const id = S.chosen[i], u = id != null ? upg(id) : null
  const st = p.off ? 'je odpojen' : u ? 'vybral:' : hasPicked(i) ? 'vybral' : 'vybírá…'
  return `<div class="partner p${i}">${face(i)}<span>Spoluhráč ${st}</span>${u ? `<span class="uchip" style="--c:${upColor(u)}">${upIcon(u)}</span><b>${esc(u.name)}</b>` : hasPicked(i) || p.off ? '' : '<span class="dots"></span>'}</div>`
}
function breakHTML(s) {
  const rows = online() ? [me()] : s.ps.map((_, i) => i)
  const kills = Math.max(0, (s.kills || 0) - S.wk), rx = Object.entries(S.wrx).sort((a, b) => b[1] - a[1]), nrx = rx.reduce((a, [, n]) => a + n, 0)
  const hint = online() ? 'Klikni, nebo ←/→ (A/D) a potvrď F / K / mezerníkem, případně ovladačem' : rows.length > 1 ? 'Každý vybírá svým ovladačem: ←/→ (A/D) a potvrzení (F / K / A na ovladači), nebo kliknutím' : 'Klikni, nebo ←/→ a potvrď'
  return `<div class="sheet brk${s.wave % 5 === 0 ? ' boss' : ''}"><div class="bhead"><h2>Vlna ${s.wave} přežita!</h2>
  <div class="wsum"><span><b>${fmtNum(kills)}</b>zabitých</span><span><b>${fmtNum(nrx)}</b>reakcí</span>${rx.slice(0, 3).map(([k, n]) => `<span class="rx">${esc(k)} <small>${n}×</small></span>`).join('')}</div>
  <div class="count">Další vlna za <b id="rest">${Math.ceil(s.rest || 0)}</b> s</div></div>
  <div class="urows n${rows.length}">${rows.map(i => offerRow(s, i)).join('')}</div>
  ${online() ? partnerRow(s, 1 - me()) : ''}<p class="hint">${hint}. Kdo nevybere, dostane první kartu.</p></div>`
}
const breakKey = s => JSON.stringify([s.offers, s.rerolls, S.rerolled, s.ps.map((p, i) => [hasPicked(i), !!p.off, JSON.stringify(p.up || {})]), S.chosen, S.cursor])
function syncBreak(s) {
  if (S.phase !== 'break' || !s) return
  setText($('#rest'), String(Math.ceil(s.rest || 0)))
  const k = breakKey(s); if (k !== S.bk) { S.bk = k; renderPanel() }
}
function cardNav(i, act) {
  const n = S.s?.offers?.[i]?.length || 0
  if (!n || hasPicked(i) || !canEdit(i)) return
  if (act === 'left' || act === 'right') { S.cursor[i] = ((S.cursor[i] || 0) + (act === 'right' ? 1 : -1) + n) % n; uiSound('hover'); return renderPanel() }
  if (act === 'ok') choose(i, S.cursor[i] || 0)
}
function choose(i, j) {
  const s = S.s, id = s?.offers?.[i]?.[j]
  if (S.phase !== 'break' || id == null || hasPicked(i) || !canEdit(i) || performance.now() - S.brkT < PICK_LOCK) return
  S.cursor[i] = j; uiSound('ready')
  if (S.mode === 'guest') { S.chosen[i] = id; S.link?.send('pick', { id }); return renderPanel() }
  applyPick(i, id)
}
// Host/local only. The engine's tick ends the break (everyone picked → 1.5 s, or timeout → first card).
function applyPick(i, id) {
  if (!S.s || !safe('engine.pick', () => E.pick?.(S.s, i, id))) return
  S.chosen[i] = id
  if (S.mode === 'host') S.link?.send('chosen', { i, id })
  renderPanel()
}
function resultsHTML(s) {
  const best = +(localStorage.getItem('tb-best') || 0)
  const reacts = Object.entries(s.reacts || {}).sort((a, b) => b[1] - a[1])
  const rows = s.ps.map((p, i) => `<tr class="p${i}"><td>${face(i)}${pname(i)}</td><td>${esc(WEAPONS[p.w]?.name)} · ${esc(ELEMENTS[p.e]?.name)}${p.e2 >= 0 ? ' + ' + esc(ELEMENTS[p.e2]?.name) : ''}</td><td>${fmtNum(p.stats?.dmg)}</td><td>${fmtNum(p.stats?.kills)}</td><td>${fmtNum(p.stats?.reactions)}</td></tr>
    <tr class="uprow p${i}"><td colspan="5">${ups(p).map(([u, lv]) => `<span class="upname" style="--c:${upColor(u)}">${upIcon(u)}${esc(u.name)}${u.max > 1 ? ` <small>${lv}/${u.max}</small>` : ''}</span>`).join('') || '<span class="muted">bez vylepšení</span>'}</td></tr>`).join('')
  const guestWait = S.mode === 'guest'
  return `<div class="sheet results"><h2>${s.ps.length > 1 ? 'Oba jste padli' : 'Padl jsi'}</h2>
  <div class="bigwave">Vlna ${s.wave}${S.newBest ? '<small>Nový rekord!</small>' : best ? `<small>Rekord: vlna ${best}</small>` : ''}</div>
  <div class="stats"><div><b>${fmtTime(s.clock)}</b><span>čas přežití</span></div><div><b>${fmtNum(s.kills)}</b><span>zabitých nepřátel</span></div><div><b>${fmtNum(s.team)}</b><span>týmových reakcí</span></div>
  <div><b>${reacts[0] ? esc(reacts[0][0]) : '–'}</b><span>${reacts[0] ? 'nejčastější reakce · ' + reacts[0][1] + '×' : 'žádná reakce'}</span></div></div>
  <table><tr><th></th><th>Výbava</th><th>Poškození</th><th>Zabití</th><th>Reakce</th></tr>${rows}</table>
  ${reacts.length > 1 ? `<p class="reactlist">${reacts.slice(0, 6).map(([k, v]) => `<span class="rx">${esc(k)} <small>${v}×</small></span>`).join('')}</p>` : ''}
  <div class="actions">${guestWait ? btn('again', S.again ? 'Čekám na hostitele…' : 'Hrát znovu', '', 'primary big', S.again) : btn('again', S.again ? 'Hrát znovu (spoluhráč čeká)' : 'Hrát znovu', '', 'primary big')}
  ${btn('relobby', 'Změnit výbavu')}${btn('exit', 'Hlavní nabídka')}</div></div>`
}

// ---- modals --------------------------------------------------------------------------------------
const TAGS = { heavy: 'těžký zásah', blast: 'výbuch', mech: 'kulky', shrapnel: 'střepiny v nepříteli', energy: 'energie', shock: 'elektřina' }
const side = x => Number.isInteger(x) ? ELEMENTS[x]?.name || '?' : TAGS[x] || x
function comboMatrix() {
  const R = Array.isArray(E.reactions) ? E.reactions : [], el = ELEMENTS.slice(0, 6)
  const pair = (a, b) => R.find(r => (r.a === a && r.b === b) || (r.a === b && r.b === a))
  const head = j => `<span style="color:${el[j].color}">${icon('e' + j)}${esc(el[j].name)}</span>`
  const cell = (a, b) => { const r = a === b ? null : pair(a, b); return a === b ? '<td class="same">—</td>' : `<td title="${esc(r?.desc || '')}">${r ? `<span class="rx">${esc(r.label)}</span>` : ''}</td>` }
  const bonus = R.filter(r => !Number.isInteger(r.a) || !Number.isInteger(r.b))
  return `<div class="tablewrap"><table class="matrix"><tr><th></th>${el.map((_, j) => `<th>${head(j)}</th>`).join('')}</tr>
    ${el.map((_, a) => `<tr><th>${head(a)}</th>${el.map((_, b) => cell(a, b)).join('')}</tr>`).join('')}</table></div>
    ${bonus.length ? `<p class="bonus"><b>Bonus zbraní:</b> ${bonus.map(r => `<span class="rx" title="${esc(r.desc || '')}">${esc(r.label)}</span> ${esc(side(r.a))} + ${esc(side(r.b))}`).join(' · ')}</p>` : ''}`
}
// Enemy roster with resistances (engine enemyTypes[t].res = {e:[immune element idx], mech, blast, energy}) + elite affixes.
const RES_TAG = { mech: 'Kulky', blast: 'Výbuchy', energy: 'Plazma' }
function resChips(res) {
  if (!res) return ''
  const imm = (res.e || []).map(e => `<span class="res imm" style="--c:${ELEMENTS[e]?.color}" title="Imunní: ${esc(ELEMENTS[e]?.name)} (bez značky, ¼ poškození)">${icon('e' + e)}imunní: ${esc(ELEMENTS[e]?.name)}</span>`)
  const tags = Object.keys(RES_TAG).filter(k => Number.isFinite(res[k]) && res[k] !== 1).map(k => {
    const d = Math.round((res[k] - 1) * 100)
    return `<span class="res ${d < 0 ? 'tough' : 'weak'}">${RES_TAG[k]} ${d > 0 ? '+' : '−'}${Math.abs(d)} %</span>`
  })
  return imm.concat(tags).join('')
}
function enemyTable() {
  const T = E.enemyTypes || {}, keys = Object.keys(T)
  if (!keys.length) return ''
  const rows = keys.map(k => `<tr><th>${esc(T[k].name || k)}</th><td>${esc(T[k].desc || '')}</td><td><div class="reslist">${resChips(T[k].res) || '<span class="muted">–</span>'}</div></td></tr>`).join('')
  const AF = Array.isArray(E.affixes) ? E.affixes : []
  return `<h3>Nepřátelé a odolnosti</h3><p class="muted">Imunní živel nepřítele neoznačí a dá jen čtvrtinu poškození – přepni na druhou zbraň nebo nech práci spoluhráči.</p>
    <div class="tablewrap"><table class="enemies"><tr><th>Nepřítel</th><th>Co dělá</th><th>Odolnosti</th></tr>${rows}</table></div>
    ${AF.length ? `<h3>Elitní vlastnosti</h3><p class="affixes">${AF.map(a => `<span class="affix" title="${esc(a.desc || '')}"><b>${esc(a.name)}</b> ${esc(a.desc || '')}</span>`).join('')}</p>` : ''}`
}
function dialog() {
  let c = '', closable = true
  if (S.modal === 'help') c = `<h2>Jak hrát</h2><p>Přežijte co nejvíc vln. Každý zásah živlem nepřítele <b>označí</b>. Zasáhni označeného nepřítele <b>jiným živlem</b> a spustíš <b>reakci</b>. Když značku dal spoluhráč, je to <b>DUO</b> reakce – silnější. Po každé vlně si každý vybere jedno <b>vylepšení</b>; karta <b>Druhý živel</b> ti dovolí kombinovat i sólo.</p>
    <div class="tablewrap"><table><tr><th></th><th>Pohyb</th><th>Míření</th><th>Střelba</th><th>Druhá zbraň</th><th>Schopnost</th><th>Úskok</th><th>Oživit</th><th>Přehodit karty</th></tr>${helpRows.map(r => `<tr>${r.map((v, i) => i ? `<td>${v}</td>` : `<th>${v}</th>`).join('')}</tr>`).join('')}</table></div>
    <p>Padlého spoluhráče oživíš, když u něj podržíš <b>oživit</b>. Zápas končí, až padnete oba. Pauza: <kbd>Esc</kbd> / <kbd>P</kbd> / Start.</p>
    <p><b>Druhá zbraň</b> (vylepšení) střílí samostatným tlačítkem a má vlastní nabíjení. <b>Náplně</b> mění výbuchy granátů a raket. Po vlně můžeš jednou zdarma <b>přehodit</b> nabídku karet.</p>
    <h3>Kombinace živlů</h3>${comboMatrix()}${enemyTable()}`
  if (S.modal === 'settings') {
    const vol = k => Math.round((safe('audio.getVolume', () => A.getVolume?.(k)) ?? 0.8) * 100)
    c = `<h2>Nastavení</h2><div class="form">
    <label class="row">Celkově<input type="range" min="0" max="100" value="${vol('master')}" data-vol="master"></label>
    <label class="row">Hudba<input type="range" min="0" max="100" value="${vol('music')}" data-vol="music"></label>
    <label class="row">Efekty<input type="range" min="0" max="100" value="${vol('sfx')}" data-vol="sfx"></label>
    <label class="row check"><input type="checkbox" data-set="assist0"${settings.assist[0] ? ' checked' : ''}>Pomoc s mířením – Hráč 1 (online: ty)</label>
    <label class="row check"><input type="checkbox" data-set="assist1"${settings.assist[1] ? ' checked' : ''}>Pomoc s mířením – Hráč 2</label>
    <label class="row check"><input type="checkbox" data-set="shake"${settings.shake ? ' checked' : ''}>Otřesy obrazovky</label></div>
    <p class="muted">Pomoc s mířením míří za tebe, když nemíříš myší ani pravou páčkou.</p>${btn('close', 'Hotovo', '', 'primary')}`
  }
  if (S.modal === 'maps') c = `<h2>Vyber arénu</h2><div class="mapgrid">${[-1, ...MAPS.keys()].map(i => `<button class="mapcard${i === S.map ? ' sel' : ''}" data-a="map:${i}">${i < 0 ? '<span class="rnd">?</span>' : `<img src="${asset(MAPS[i].img)}" alt="" loading="lazy">`}<span>${esc(i < 0 ? 'Náhodná' : MAPS[i].name)}</span></button>`).join('')}</div>`
  if (S.modal === 'pause') c = `<h2>${S.mode === 'local' ? 'Pauza' : 'Nabídka'}</h2>${online() ? '<p class="muted">Online zápas běží dál.</p>' : ''}
    ${btn('close', 'Pokračovat', '', 'primary')}${btn('settings', 'Nastavení', 'gear')}${btn('help', 'Ovládání', 'help')}${btn('exit', 'Opustit zápas', 'close')}`
  if (S.modal === 'busy') { c = `<div class="spinner"></div><h2>${esc(S.busy)}</h2>${btn('cancel', 'Zrušit')}`; closable = false }
  if (S.modal === 'error') c = `<h2>${esc(S.err?.title || 'Chyba')}</h2><p>${esc(S.err?.msg || '')}</p>${btn('close', 'Rozumím', '', 'primary')}`
  if (S.modal === 'conn') { c = `<div class="spinner"></div><h2>${esc(S.connMsg)}</h2><p class="muted">Kód lobby: <b>${esc(S.link?.code || '')}</b></p>${btn('exit', 'Hlavní nabídka')}`; closable = false }
  overlay.innerHTML = c ? `<div class="veil"><div class="dialog ${S.modal}" role="dialog" aria-modal="true">${closable ? square('close', 'Zavřít', 'close') : ''}${c}</div></div>` : ''
  if (c) (overlay.querySelector('.primary') || overlay.querySelector('button'))?.focus({ preventScroll: true })
}
function openModal(m) { S.modal = m; if (S.mode === 'local' && S.screen === 'play') S.paused = true; I.releaseAll(); dialog() }
function closeModal() {
  if (S.modal === 'busy') S.token++
  S.modal = (S.modal === 'help' || S.modal === 'settings') && S.screen === 'play' ? 'pause' : ''
  if (!S.modal) S.paused = false
  dialog()
}
const openPause = () => { if (S.screen === 'play' && !S.modal) openModal('pause') }
function showError(title, msg) { S.err = { title, msg }; S.modal = 'error'; uiSound('error'); dialog() }

// ==================================================================================================
// Actions
// ==================================================================================================
const muted = () => (safe('audio.getVolume', () => A.getVolume?.('master')) ?? 1) === 0
let unsubGames = null
function go(screen) {
  if (screen !== 'join') { safe('net.lobbies.off', () => unsubGames?.()); unsubGames = null }
  if (screen === 'join' && !unsubGames && N.lobbies) unsubGames = safe('net.lobbies', () => N.lobbies(list => { S.games = Array.isArray(list) ? list : []; const g = $('#games'); if (g) g.innerHTML = gamesHTML() }))
  S.screen = screen; render()
  if (screen === 'join') $('#code')?.focus()
}
function toMenu() { leaveOnline(); S.s = null; S.phase = null; S.modal = ''; S.paused = false; go('menu') }
function leaveOnline() {
  if (S.link) safe('link.close', () => S.link.close())
  S.link = null; S.peer = S.everPeer = false; S.mode = 'local'; S.ready = [false, false]; S.again = false
}

function action(a) {
  const [cmd, x, y, z] = a.split(':')
  switch (cmd) {
    case 'host': return createOnline()
    case 'joinscreen': return go('join')
    case 'joincode': return joinOnline(x)
    case 'submit': return joinOnline($('#code')?.value)
    case 'local': S.mode = 'local'; S.ready = [false, false]; if (!S.devs.some(Boolean)) S.devs[0] = I.isTouch() ? 'touch' : 'kbm'; return go('local')
    case 'help': case 'settings': return openModal(cmd)
    case 'pause': return openPause()
    case 'close': return closeModal()
    case 'cancel': S.token++; S.modal = ''; return dialog()
    case 'exit': return toMenu()
    case 'mute': { const m = muted(); safe('audio.setVolume', () => A.setVolume?.('master', m ? 1 : 0)); return render() }
    case 'full': return (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => toast('Celá obrazovka není dostupná.'))
    case 'pick': return pick(+x, +y, +z)
    case 'card': return choose(+x, +y)
    case 'reroll': return reroll(+x)
    case 'maps': return S.mode !== 'guest' && MAPS.length && openModal('maps')
    case 'map': return setMap(+x)
    case 'mapstep': return setMap(S.map + +x)
    case 'ready': return toggleReady(+x)
    case 'seat': return seat(I.isTouch() ? 'touch' : 'kbm', +x)
    case 'drop': S.devs[+x] = null; S.ready[+x] = false; return render()
    case 'swap': S.devs[+x] = S.devs[+x] === 'kbm' ? 'kl' : 'kbm'; toast(deviceName(S.devs[+x])); return render()
    case 'start': return S.mode !== 'guest' && startGame()
    case 'again': return rematch()
    case 'relobby': return backToLobby(true)
    case 'copy': return copyInvite()
    case 'share': return navigator.share?.({ title: 'Tough Blokes', text: 'Pojď si zahrát Tough Blokes!', url: inviteLink() }).catch(() => {})
  }
}
function copyInvite() {
  const link = inviteLink()
  const fallback = () => window.prompt('Zkopíruj pozvánku:', link)
  if (!navigator.clipboard) return fallback()
  navigator.clipboard.writeText(link).then(() => toast('Pozvánka zkopírována – pošli ji kamarádovi.')).catch(fallback)
}
function pick(i, k, j) {
  if (!canEdit(i) || !(k === 0 || k === 1)) return
  S.load[i] = [...S.load[i]]; S.load[i][k] = j; S.cursor[i] = k; S.ready[i] = false
  uiSound('hover'); if (online()) sendLobby(); refresh()
}
function toggleReady(i) {
  if (!canEdit(i)) return
  S.ready[i] = !S.ready[i]; uiSound(S.ready[i] ? 'ready' : 'click')
  if (online()) sendLobby()
  if (!checkAllReady()) refresh()
}
// Returns true if it started something (and so re-rendered already).
function checkAllReady() {
  if (S.screen === 'local') {
    const seats = [0, 1].filter(i => S.devs[i])
    if (seats.length && seats.every(i => S.ready[i])) { startGame(); return true }
  }
  return false
}
function seat(dev, at = -1) {
  if (S.screen !== 'local') return
  if (S.devs.includes(dev) || (dev === 'kl' && S.devs.includes('kbm'))) return
  const i = at >= 0 && !S.devs[at] ? at : S.devs.findIndex(d => !d)
  if (i < 0) return toast('Obě místa jsou obsazená.')
  S.devs[i] = dev; S.ready[i] = false; uiSound('join'); render()
}
const slotOf = dev => S.devs.findIndex(d => d === dev || (dev === 'kl' && d === 'kbm'))

function startGame() {
  if (!E.game) return showError('Hra se nepodařila načíst', 'Herní jádro chybí nebo obsahuje chybu. Obnov stránku.')
  let loads
  if (S.mode === 'local') {
    if (!S.devs[0] && S.devs[1]) { S.devs = [S.devs[1], null]; S.load = [S.load[1], S.load[0]] }
    loads = S.devs.filter(Boolean).map((_, i) => S.load[i])
  } else {
    if (!S.peer) return toast('Spoluhráč není připojen.')
    loads = [S.load[0], S.load[1]]
  }
  const assist = S.mode === 'host' ? [settings.assist[0], S.partnerAssist] : settings.assist.slice()
  const map = S.map >= 0 ? S.map : Math.floor(Math.random() * MAPS.length) || 0
  const s = safe('engine.game', () => E.game(loads.map(l => [...l]), { assist, map }))
  if (!s?.ps) return showError('Hra se nepodařila spustit', 'Herní jádro vrátilo chybu. Zkus to znovu.')
  Object.assign(H, { k: 0, acc: 0, recent: [], in: I.idle(), inT: 0, ack: 0 })
  S.s = s; S.phase = null; S.feed = []; S.paused = false; S.ready = [false, false]; S.again = false; S.newBest = false; S.modal = ''
  I.releaseAll(); uiSound('start')
  if (S.mode === 'host') S.link.send('start', { load: loads })
  S.screen = 'play'; render(); onPhase(s.phase || 'fight')
}
function rematch() {
  if (S.mode === 'guest') { S.again = true; S.link?.send('again', {}); return renderPanel() }
  if (S.mode === 'host' && !S.peer) return toast('Spoluhráč není připojen.')
  startGame()
}
function backToLobby(tell) {
  if (tell && S.link) S.link.send('phase', { phase: 'lobby' })
  S.s = null; S.phase = null; S.ready = [false, false]; S.again = false; S.modal = ''; S.paused = false
  go(S.mode === 'local' ? 'local' : 'online')
}

// Phase transitions (host/local from the live state, guest from snapshots / phase messages).
function onPhase(ph) {
  if (!ph || ph === S.phase) return
  S.phase = ph
  if (ph === 'break') {
    S.cursor = [0, 0]; S.chosen = [null, null]; S.rerolled = [false, false]; S.brkT = performance.now(); S.bk = ''
  }
  if (ph === 'fight') { S.wk = S.s?.kills || 0; S.wrx = {} }
  if (ph === 'over') {
    const best = +(localStorage.getItem('tb-best') || 0)
    S.newBest = (S.s?.wave || 0) > best
    if (S.newBest) try { localStorage.setItem('tb-best', S.s.wave) } catch {}
  }
  if (S.mode === 'host' && S.link) S.link.send('phase', { phase: ph, ...(ph === 'over' && E.encode ? { s: safe('engine.encode', () => E.encode(S.s)) } : {}) })
  I.releaseAll(); renderPanel()
}

// ==================================================================================================
// Online glue
// ==================================================================================================
async function createOnline() {
  if (backend() === 'none' || !N.host) return showError('Online hra není dostupná', 'Na této adrese chybí herní server. Zkus hru na jedné obrazovce.')
  const token = ++S.token; S.busy = 'Vytvářím lobby…'; S.modal = 'busy'; dialog()
  try {
    const link = await N.host()
    if (token !== S.token) return safe('link.close', () => link.close())
    enterOnline(link)
  } catch (e) { if (token === S.token) showError('Lobby se nepodařilo vytvořit', e?.message || 'Zkontroluj připojení a zkus to znovu.') }
}
async function joinOnline(code) {
  code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!/^[A-Z0-9]{7}$/.test(code)) { uiSound('error'); return toast('Kód lobby má 7 znaků – písmena a číslice.') }
  if (!N.join) return showError('Online hra není dostupná', 'Na této adrese chybí herní server.')
  const token = ++S.token; S.busy = 'Připojuji se do lobby ' + code + '…'; S.modal = 'busy'; dialog()
  try {
    const link = await N.join(code)
    if (token !== S.token) return safe('link.close', () => link.close())
    enterOnline(link)
  } catch (e) { if (token === S.token) showError('Nepodařilo se připojit', e?.message || 'Lobby neexistuje nebo už je plné.') }
}
function enterOnline(link) {
  S.link = link; S.mode = link.role === 'guest' ? 'guest' : 'host'
  S.peer = S.everPeer = !!link.peer; S.net = { mode: link.mode, rtt: link.rtt }
  S.ready = [false, false]; S.again = false; S.modal = ''; S.s = null; S.phase = null
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  link.onstatus?.(onStatus)
  link.on('lobby', d => {
    const o = 1 - me()
    if (validLoad(d?.load)) S.load[o] = d.load
    S.ready[o] = !!d?.ready
    if (S.mode === 'host') S.partnerAssist = d?.assist !== false
    else if (Number.isInteger(d?.map) && d.map >= -1 && d.map < MAPS.length) S.map = d.map
    if (!checkAllReady()) refresh()
  })
  link.on('start', d => {
    if (S.mode !== 'guest') return
    if (Array.isArray(d?.load)) d.load.forEach((l, i) => { if (validLoad(l)) S.load[i] = l })
    resetGuest(); S.s = null; S.phase = null; S.feed = []; S.again = false; S.modal = ''
    I.releaseAll(); uiSound('start'); S.screen = 'play'; render()
  })
  link.on('in', d => {
    if (S.mode !== 'host' || !d) return
    const n = (v, m = 1) => Number.isFinite(+v) ? clamp(+v, -m, m) : 0
    // aim is an unnormalized world vector (mouse) or a stick (≤1): clamping it to ±1 snapped shots to 8 directions
    H.in = { x: n(d.x), y: n(d.y), ax: n(d.ax, 4096), ay: n(d.ay, 4096), shoot: !!d.shoot, act: !!d.act, alt: !!d.alt, dash: !!d.dash, rev: !!d.rev }
    if (Number.isFinite(+d.seq)) H.ack = +d.seq
    H.inT = performance.now()
  })
  link.on('snap', onSnap)
  link.on('resync', () => { if (S.mode === 'host' && S.screen === 'play' && S.s) { sendSnap(backend() !== 'room'); S.link.send('phase', { phase: S.s.phase }) } })   // room presence can't hold a reliable 3 KB snap
  link.on('phase', d => {
    if (d?.phase === 'lobby') return S.screen === 'play' || S.screen === 'online' ? backToLobby(false) : null
    if (S.mode !== 'guest' || S.screen !== 'play') return
    if (d?.s && E.decode) { const s = safe('engine.decode', () => E.decode(d.s)); if (s?.ps) S.s = s }
    onPhase(d?.phase)
  })
  link.on('pick', d => { if (S.mode === 'host' && S.screen === 'play') applyPick(1, d?.id) })
  link.on('reroll', () => { if (S.mode === 'host' && S.screen === 'play' && S.s && safe('engine.reroll', () => E.reroll?.(S.s, 1))) renderPanel() })
  link.on('chosen', d => { if (S.mode === 'guest' && (d?.i === 0 || d?.i === 1) && S.phase === 'break') { S.chosen[d.i] = d.id; renderPanel() } })
  link.on('again', () => { if (S.mode === 'host') { S.again = true; toast('Spoluhráč chce hrát znovu.'); renderPanel() } })
  go('online'); sendLobby()
}
function sendLobby() {
  if (!S.link) return
  S.link.send('lobby', { load: S.load[me()], ready: S.ready[me()], assist: settings.assist[0], ...(S.mode === 'host' ? { map: S.map } : {}) })
  if (S.mode === 'host') safe('link.advertise', () => S.link.advertise?.({ load: S.load[0] }))
}
function onStatus(st) {
  if (st?.ended) { const msg = typeof st.ended === 'string' ? st.ended : 'Lobby skončilo.'; toMenu(); return showError('Online hra skončila', msg) }
  const was = S.peer
  S.net = st || {}; S.peer = !!st?.peer
  if (S.peer) S.everPeer = true
  if (S.mode === 'host') {
    if (!was && S.peer) {
      uiSound('join'); toast('Spoluhráč se připojil.'); sendLobby()
      if (S.screen === 'play' && S.s) {
        if (S.s.ps[1]) S.s.ps[1].off = false
        S.link.send('start', { load: S.s.ps.map((p, i) => [p.w ?? S.load[i][0], p.e ?? S.load[i][1]]), live: true })
      } else S.link.send('phase', { phase: 'lobby' })
    }
    if (was && !S.peer) {
      S.ready[1] = false
      if (S.screen === 'play' && S.s?.ps[1]) { S.s.ps[1].off = true; toast('Spoluhráč se odpojil. Hraješ dál – může se vrátit stejným odkazem.') }
      else toast('Spoluhráč odešel.')
    }
    if (st?.lost) toast('Spojení se serverem kolísá…')
  } else if (S.mode === 'guest') {
    const bad = st?.lost || (S.everPeer && !S.peer)
    S.connMsg = st?.lost ? 'Spojení se přerušilo. Obnovuji…' : 'Hostitel se odpojil. Čekám, jestli se vrátí…'
    if (bad && S.modal !== 'conn') { S.modal = 'conn'; dialog() } else if (!bad && S.modal === 'conn') { S.modal = ''; dialog(); sendLobby() }
    if (!was && S.peer) sendLobby()
  }
  if (S.screen === 'online') render()
}

function sendSnap(reliable = false) {
  if (!S.link || !S.peer || !E.encode) return
  let ev = H.recent.filter(r => r.k > H.k - 18).map(r => r.e)
  if (ev.length > 20) ev = ev.filter(e => e.type !== 'hit').slice(-20)
  const s = safe('engine.encode', () => E.encode(S.s)); if (!s) return
  const msg = { n: ++H.n, k: H.k, s, ev, ack: H.ack }
  // room presence is capped at ~4 KiB: trim the oldest events until the snapshot fits
  while (ev.length && JSON.stringify(msg).length > 3400) ev.shift()
  S.link.send('snap', msg, reliable)
}

function onSnap(d) {
  if (S.mode !== 'guest' || S.screen !== 'play' || !d?.s || !(d.n > G.lastN)) return
  G.lastN = d.n; G.lastT = performance.now()
  const s = E.decode ? safe('engine.decode', () => E.decode(d.s)) : d.s
  if (!s?.ps) return
  G.snaps.push({ k: d.k, s }); if (G.snaps.length > 12) G.snaps.shift()
  G.latestK = d.k; if (G.rk == null) G.rk = d.k - BUF
  for (const e of d.ev || []) if (e?.id > G.lastEv) { G.lastEv = e.id; G.evq.push({ k: d.k, e }) }
  reconcile(s, d.ack)
  const first = !S.s
  S.s = s
  if (s.phase !== S.phase) onPhase(s.phase)
  else if (first) renderPanel()   // the 'phase' message can beat the first snapshot: drop the loading sheet
}
function reconcile(s, ack) {
  const sp = s.ps[1]
  if (!E.movePlayer || !sp || sp.down || sp.off || s.phase !== 'fight') { G.pred = null; return }
  G.hist = G.hist.filter(h => h.seq > (ack || 0))
  const base = structuredClone(sp), scratch = { ...s, ev: [] }
  // Snapshots don't carry the dash direction (ddx/ddy). Replaying a mid-dash player without it made movePlayer
  // produce NaN → the guest's own bloke and the camera became NaN and draw() threw every frame (only the map showed).
  if (base.dashing > 0 && !Number.isFinite(base.ddx)) {
    const v = Math.hypot(base.vx, base.vy), a = Number.isFinite(base.a) ? base.a : 0
    base.ddx = v > 1 ? base.vx / v : Math.cos(a); base.ddy = v > 1 ? base.vy / v : Math.sin(a)
  }
  for (const h of G.hist) safe('engine.movePlayer', () => E.movePlayer(scratch, base, h.inp, STEP))
  if (!finiteP(base)) return heal()
  if (G.pred) {
    const ex = G.pred.x + G.err.x - base.x, ey = G.pred.y + G.err.y - base.y
    G.err = Math.hypot(ex, ey) < 120 ? { x: ex, y: ey } : { x: 0, y: 0 }
  }
  G.pred = base; G.scratch = scratch
}
function stepGuest(dt) {
  let steps = 0
  G.acc = Math.min(G.acc + dt, 0.25)
  while (G.acc >= STEP) {
    G.acc -= STEP; steps++
    const pos = G.pred || G.snaps.at(-1)?.s.ps[1]
    const inp = S.modal ? I.idle() : I.read('any', pos)
    G.seq++
    const p = G.pending
    G.pending = p ? { ...inp, shoot: p.shoot || inp.shoot, act: p.act || inp.act, alt: p.alt || inp.alt, dash: p.dash || inp.dash, rev: p.rev || inp.rev } : inp
    G.hist.push({ seq: G.seq, inp }); if (G.hist.length > 120) G.hist.shift()
    if (G.seq % 2 === 0 && S.link) { S.link.send('in', { ...G.pending, seq: G.seq }, false); G.pending = null }
    if (G.pred && G.scratch) { safe('engine.movePlayer', () => E.movePlayer(G.scratch, G.pred, inp, STEP)); if (!finiteP(G.pred)) heal() }
    if (Math.hypot(inp.ax, inp.ay) > 0.3) G.aim = Math.atan2(inp.ay, inp.ax); else if (Math.hypot(inp.x, inp.y) > 0.2 && !settings.assist[0]) G.aim = Math.atan2(inp.y, inp.x); else G.aim = null
  }
  if (!G.snaps.length) return steps
  if (performance.now() - G.lastT > 1000 && S.phase !== 'over') heal()   // snapshots stopped: ask the host for a full one
  if (!hud && S.s) buildHud()
  // render clock: chase (latest - buffer) smoothly
  G.rk += dt * 60
  const target = G.latestK - BUF
  if (Math.abs(target - G.rk) > 30) G.rk = target; else G.rk += (target - G.rk) * 0.06
  const due = []
  while (G.evq.length && G.evq[0].k <= G.rk + 1) due.push(G.evq.shift().e)
  if (G.evq.length > 200) G.evq.splice(0, G.evq.length - 200)
  handleEvents(due)
  const f = { ...interp(G.rk) }   // shallow copy: never mutate a buffered snapshot
  G.err.x *= Math.exp(-10 * dt); G.err.y *= Math.exp(-10 * dt)
  if (G.pred && f.ps[1]) {
    f.ps = f.ps.slice()
    f.ps[1] = { ...f.ps[1], x: G.pred.x + G.err.x, y: G.pred.y + G.err.y, vx: G.pred.vx, vy: G.pred.vy, dashing: G.pred.dashing, dash: G.pred.dash, step: G.pred.step ?? f.ps[1].step, ...(G.aim != null ? { a: G.aim } : {}) }
  }
  const own = f.ps?.[1]
  if (!own || (!own.off && !finiteP(own))) { heal(); return steps }   // never draw an invalid state
  drawState(f, dt); updateHud(S.s)
  return steps
}
const finiteP = p => Number.isFinite(p?.x) && Number.isFinite(p?.y)
// Guest self-heal: drop local prediction and request a full snapshot from the host (at most once per second).
function heal() {
  G.pred = null; G.err = { x: 0, y: 0 }
  const now = performance.now()
  if (now - G.healT < 1000) return
  G.healT = now; S.link?.send('resync', {})
}
function interp(rk) {
  const sn = G.snaps
  if (sn.length === 1 || rk <= sn[0].k) return sn[0].s
  for (let i = 0; i < sn.length - 1; i++) {
    const a = sn[i], b = sn[i + 1]
    if (rk >= a.k && rk <= b.k && b.k > a.k) return lerpState(a.s, b.s, (rk - a.k) / (b.k - a.k))
  }
  return sn.at(-1).s
}
function lerpAngle(a, b, u) { if (a == null || b == null) return b; let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * u }
function lerpState(a, b, u) {
  const out = { ...b }
  for (const key of ['ps', 'ms', 'bs', 'es']) {
    if (!Array.isArray(b[key])) continue
    const id = (o, i) => key === 'ps' ? i : o.id
    const prev = new Map((a[key] || []).map((o, i) => [id(o, i), o]))
    out[key] = b[key].map((o, i) => {
      const p = prev.get(id(o, i))
      if (!p || Math.abs(o.x - p.x) + Math.abs(o.y - p.y) > 200) return o
      return { ...o, x: p.x + (o.x - p.x) * u, y: p.y + (o.y - p.y) * u, a: lerpAngle(p.a, o.a, u) }
    })
  }
  return out
}

// ==================================================================================================
// Host / local simulation
// ==================================================================================================
function inputFor(i, p) {
  if (S.mode === 'host') {
    if (i === 0) return S.modal ? I.idle() : I.read('any', p)
    return S.peer && performance.now() - H.inT < 700 ? H.in : I.idle()
  }
  if (S.modal) return I.idle()
  return I.read(S.s.ps.length === 1 ? 'any' : S.devs[i], p)
}
// visible=false: tab hidden (rAF stopped) — keep the online match running from a timer, no drawing.
function stepHost(dt, visible = true) {
  const s = S.s; if (!s) return 0
  let steps = 0
  const max = visible ? 5 : 60
  const ph = s.phase
  if (!S.paused && (ph === 'fight' || ph === 'break')) {
    H.acc += dt
    while (H.acc >= STEP && steps < max) {
      H.acc -= STEP; steps++
      const inputs = s.ps.map((p, i) => inputFor(i, p))
      safe('engine.tick', () => E.tick(s, inputs, STEP))
      H.k++
      if (visible && S.mode === 'host' && H.k % 3 === 0) sendSnap()
      if (s.phase !== ph) break
    }
    if (steps === max) H.acc = 0
    if (!visible && steps) sendSnap()
  }
  const evs = Array.isArray(s.ev) && s.ev.length ? s.ev.splice(0) : []
  if (S.mode === 'host') {
    for (const e of evs) H.recent.push({ k: H.k, e })
    if (H.recent.length > 300) H.recent.splice(0, H.recent.length - 300)
  }
  if (visible) { handleEvents(evs); drawState(s, dt); updateHud(s) }
  if (s.phase !== S.phase) onPhase(s.phase)
  return steps
}
function handleEvents(evs) {
  if (!evs.length) return
  safe('draw.fx', () => R.fx?.(evs)); sfx(evs)
  for (const e of evs) if (e.type === 'reaction') {
    const label = e.label || e.key
    S.feed.unshift({ label, duo: !!e.duo, e: e.e, t: performance.now() + Math.random() })
    S.wrx[label] = (S.wrx[label] || 0) + 1
  }
  if (S.feed.length > 5) S.feed.length = 5
}
function drawState(s, dt) {
  const n = s.ps.length
  const viewMe = S.mode === 'host' ? 0 : S.mode === 'guest' ? 1 : n === 1 ? 0 : -1
  const mouseSeat = S.mode === 'local' ? (n === 1 ? 0 : S.devs.indexOf('kbm')) : me()
  const aim = s.ps.map((_, i) => i === mouseSeat && I.aimsWithMouse(S.mode === 'local' && n > 1 ? 'kbm' : 'any') ? I.mouseWorld() : null)
  safe('draw.draw', () => R.draw?.(s, dt, { me: viewMe, shake: settings.shake, aim }))
}
function music() {
  const s = S.s
  const scene = S.screen === 'play' ? (S.phase || 'fight') : S.screen === 'menu' || S.screen === 'join' ? 'menu' : 'lobby'
  const fight = scene === 'fight' && s
  const intensity = fight ? Math.min(1, (s.ms?.length || 0) / 40 + (s.boss ? 0.3 : 0)) : 0
  safe('audio.music', () => A.music?.({ scene, intensity, boss: !!(fight && s.boss) }))
}

// ==================================================================================================
// Events & loop
// ==================================================================================================
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b || b.disabled) return
  e.preventDefault(); uiSound('click'); action(b.dataset.a)
})
document.addEventListener('submit', e => { e.preventDefault(); joinOnline($('#code')?.value) })
let hoverT = 0
document.addEventListener('mouseover', e => { const b = e.target.closest?.('button:enabled'); if (b && performance.now() - hoverT > 70) { hoverT = performance.now(); uiSound('hover') } })
document.addEventListener('input', e => {
  const t = e.target
  if (t.dataset.vol) safe('audio.setVolume', () => A.setVolume?.(t.dataset.vol, t.value / 100))
  if (t.dataset.set) {
    const k = t.dataset.set
    if (k === 'shake') settings.shake = t.checked; else settings.assist[+k.slice(-1)] = t.checked
    saveSettings()
    if (S.s && Array.isArray(S.s.assist)) S.s.assist = S.mode === 'host' ? [settings.assist[0], S.partnerAssist] : settings.assist.slice()
    if (S.mode === 'guest' && k.startsWith('assist')) sendLobby()
  }
})
let unlocked = false
const unlock = () => { if (!unlocked) { unlocked = true; safe('audio.unlock', () => A.unlock?.()) } }
addEventListener('pointerdown', unlock, { capture: true }); addEventListener('keydown', unlock, { capture: true })
canvas.addEventListener('contextmenu', e => e.preventDefault())
addEventListener('blur', () => { I.releaseAll(); if (S.screen === 'play' && S.mode === 'local' && S.phase === 'fight') openPause() })
addEventListener('keydown', e => { if (S.screen === 'play' && !S.modal && /^(Arrow|Space)/.test(e.code)) e.preventDefault() })

function focusMove(act) {
  if (act === 'ok') return document.activeElement?.click?.()
  const scope = overlay.querySelector('.dialog') || root
  const list = [...scope.querySelectorAll('button:enabled, input')].filter(b => b.offsetParent)
  if (!list.length) return
  const i = list.indexOf(document.activeElement), d = act === 'down' || act === 'right' ? 1 : -1
  list[i < 0 ? 0 : (i + d + list.length) % list.length].focus()
}
function escape() {
  if (S.modal) return S.modal === 'busy' || S.modal === 'conn' ? null : closeModal()
  if (S.screen === 'play') return openPause()
  if (S.screen !== 'menu') toMenu()
}
function panelNav(i, act) {
  if (act === 'up' || act === 'down') { S.cursor[i] = act === 'up' ? 0 : 1; return refresh() }
  if (act === 'left' || act === 'right') {
    const k = S.cursor[i], n = (k ? ELEMENTS : WEAPONS).length || 6
    return pick(i, k, (S.load[i][k] + (act === 'right' ? 1 : -1) + n) % n)
  }
  if (act === 'ok') return toggleReady(i)
  if (act === 'back' && S.screen === 'local') { S.devs[i] = null; S.ready[i] = false; render() }
}
I.onNav((dev, act, ev) => {
  if (dev === 'key') return act === 'pause' ? (S.screen === 'play' ? (S.modal === 'pause' ? closeModal() : openPause()) : null) : escape()
  if (act === 'pause') return S.screen === 'play' && (S.modal === 'pause' ? closeModal() : openPause())
  const pad = dev.startsWith('pad')
  if (act === 'reroll') {   // X / I / pad Y: only means something on the upgrade screen
    if (S.modal || S.screen !== 'play' || S.phase !== 'break') return
    const i = online() ? me() : S.s?.ps.length === 1 ? 0 : slotOf(dev)
    return i >= 0 && reroll(i)
  }
  if (S.modal) return pad || dev === 'kr' ? (act === 'back' ? escape() : focusMove(act)) : null
  if (S.screen === 'play' && S.phase === 'break') {
    if (pad && act === 'back') return escape()
    const i = online() ? me() : S.s?.ps.length === 1 ? 0 : slotOf(dev)
    if (i < 0) return
    ev?.preventDefault(); document.activeElement?.blur?.()
    return cardNav(i, act)
  }
  if (S.screen === 'local') {
    const i = slotOf(dev)
    if (i < 0) { if (act === 'ok' && S.screen === 'local') seat(dev); else if (pad && act === 'back') escape(); return }
    ev?.preventDefault(); document.activeElement?.blur?.()
    return panelNav(i, act)
  }
  if (S.screen === 'online') {
    if (pad && act === 'back') return escape()
    ev?.preventDefault(); document.activeElement?.blur?.()
    return panelNav(me(), act)
  }
  if (S.screen === 'play' && S.phase === 'fight') return
  if (pad || dev === 'kr') act === 'back' ? escape() : focusMove(act)
})

let last = performance.now()
// Hidden host tab: rAF stops, timers run (≥1 Hz). Keep simulating so the guest isn't frozen.
setInterval(() => {
  const now = performance.now()
  if (now - last < 250 || S.screen !== 'play' || S.mode !== 'host') return
  stepHost(Math.min(1, (now - last) / 1000), false); last = now
}, 100)
function frame(t) {
  requestAnimationFrame(frame)
  const dt = Math.min(0.1, Math.max(0, (t - last) / 1000)); last = t
  I.pollPads()
  let steps = 1
  if (S.screen === 'play') steps = S.mode === 'guest' ? stepGuest(dt) : stepHost(dt)
  if (steps) I.endFrame()
  music()
}

// ---- boot ----------------------------------------------------------------------------------------
safe('draw.init', () => R.init?.(canvas))
I.setToWorld((x, y) => R.toWorld?.(x, y) ?? null)
Promise.resolve(safe('draw.ready', () => R.ready?.())).then(() => { if (S.screen === 'play') hud = null; else if (S.screen !== 'menu') render() }).catch(() => {})
render()
requestAnimationFrame(frame)
if (/[?&]debug\b/.test(location.search)) window.TB = { S, E, R, action, get G() { return G }, get H() { return H } }   // QA hook for headless tests
;(async () => {
  const invite = location.hash.match(/lobby=([A-Za-z0-9]+)/)?.[1]
  let link = null
  try { link = await N.resume?.() } catch {}
  if (link) return enterOnline(link)
  if (invite) joinOnline(invite)
})()
