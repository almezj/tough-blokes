// Tough Blokes — game simulation. Pure ES module, no DOM: runs in the browser and in Node.
// The host runs tick() at a fixed 60 Hz; the guest draws decode(snapshot) and predicts itself with movePlayer().

export const W = 2048, H = 1152, S = W / 1280   // world is 1.6× the 1280×720 painting coordinates of maps.js
export const REVIVE_TIME = 1.5
const REVIVE_RANGE = 76, PLAYER_SPEED = 228, DASH_TIME = 0.17, DASH_CD = 1.1, DASH_SPEED = 650
const MAX_ENEMIES = 120, EV_CAP = 200, BREAK_TIME = 25, MARK_T = 3, REACT_LOCK = 0.35
const TAU = Math.PI * 2

export const clamp = (n, a, b) => Math.max(a, Math.min(n, b))
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const ang = (a, b) => Math.atan2(b.y - a.y, b.x - a.x)
const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))
const rep = (type, n) => Array.from({ length: Math.max(0, Math.round(n)) }, () => type)

import * as MAPS from './maps.js'

// ───────────────────────── arena ─────────────────────────
// maps.js is in 1280×720 image coords; everything is scaled by S here. Collision differs per map
// (blocksFor(i) drops blocks a painting doesn't have), so the active arena is switched by use(s).
// low=1 blocks movement but not projectiles / line of sight (water, low rubble).
const L0 = MAPS.layout
const sp = ({ x, y, ...o }) => ({ ...o, x: x * S, y: y * S })
export const bounds = L0.bounds.map(v => v * S)
const [BX, BY, BW, BH] = bounds
export const gates = L0.gates.map(sp)
const SPAWNS = L0.spawns.map(sp)
const MID = { x: BX + BW / 2, y: BY + BH / 2 }
const inX = (x, pad) => clamp(x, BX + pad, BX + BW - pad), inY = (y, pad) => clamp(y, BY + pad, BY + BH - pad)
export const props = L0.barrels.map(({ x, y }, k) => ({ id: k + 1, kind: 'barrel', x: x * S, y: y * S, r: 14, hp: 30 }))

const arenas = new Map()
export function arena(i = 0) {   // { blocks, walls } for map i, cached
  let a = arenas.get(i)
  if (!a) {
    const raw = MAPS.blocksFor ? MAPS.blocksFor(i) : L0.blocks
    const blocks = raw.map(b => [b[0] * S, b[1] * S, b[2] * S, b[3] * S, b[4] ? 1 : 0])
    a = { blocks, walls: blocks.filter(b => !b[4]), graphs: new Map() }
    arenas.set(i, a)
  }
  return a
}
let AR = arena(0)
const use = s => { AR = arena(s.map ?? 0) }
export const blocks = arena(0).blocks   // map-0 default (compat); per game use s.blocks

// ───────────────────────── weapons ─────────────────────────
// Hit tags: heavy (shatters/splinters), mech (mechanical: breaches acid-weakened armour), blast (explosion).
// Bullets (pistol/smg/minigun) leave shrapnel stacks; electricity on shrapnel → PŘEPĚTÍ.
// proc = element status built per hit (≈ fire interval, so every gun builds status at a similar rate).
export const weapons = [
  { key: 'pistol', name: 'Pistole', desc: 'Přesná a spolehlivá. Zásah do nepřítele pod vlivem živlu je kritický – těžký a tříští.',
    traits: ['mechanický', 'kritické zásahy', 'přesnost'],
    rate: 0.25, dmg: 23, speed: 1050, life: 0.62, spread: 0.02, knock: 34, mech: true, shrapnel: true, range: 600, r: 4, proc: 0.3 },
  { key: 'smg', name: 'Samopal', desc: 'Dvanáct ran za sekundu. Nejrychleji nabíjí živel a plní nepřátele šrapnely.',
    traits: ['mechanický', 'rozptyl', 'šrapnely'],
    rate: 0.083, dmg: 7, speed: 900, life: 0.5, spread: 0.2, knock: 10, mech: true, shrapnel: true, range: 430, r: 4, proc: 0.13 },
  { key: 'minigun', name: 'Kulomet', desc: 'Roztočí se (0,6 s), pak chrlí 20 ran za sekundu a prostřelí jednoho nepřítele. Při střelbě zpomalíš.',
    traits: ['mechanický', 'roztočení', 'průstřel', 'šrapnely'],
    rate: 0.05, dmg: 6.5, speed: 1000, life: 0.6, spread: 0.13, knock: 12, mech: true, shrapnel: true, pierce: 1,
    spinUp: 0.6, slow: 0.55, range: 560, r: 4, proc: 0.06 },
  { key: 'plasma', name: 'Plazmomet', desc: 'Krátké nabití, pak paprsek plazmy propálí celou linii až ke zdi. Těžký energetický zásah.',
    traits: ['těžký', 'energie', 'průraz', 'nabití'],
    rate: 0.6, charge: 0.25, dmg: 46, len: 820, width: 10, knock: 30, heavy: true, range: 780, proc: 0.85 },
  { key: 'grenade', name: 'Granátomet', desc: 'Buben na 6 granátů. Granát přeletí nepřátele, jednou odskočí a vybuchne. Pak přebíjí.',
    traits: ['výbuch', 'plocha', 'buben'],
    rate: 0.3, drum: 6, reload: 1.2, dmg: 42, radius: 100, speed: 640, maxDist: 440, knock: 170, blast: true, range: 440, r: 7, proc: 0.55 },
  { key: 'rocket', name: 'Raketomet', desc: 'Pomalá kadence, rychlá raketa. Přímý zásah je těžký, výbuch obrovský a odhodí i tebe.',
    traits: ['výbuch', 'těžký', 'odhoz'],
    rate: 1.15, dmg: 52, blastDmg: 42, radius: 118, speed: 820, life: 0.9, knock: 330, recoil: 300,
    heavy: true, mech: true, blast: true, range: 700, r: 8, proc: 1.1 },
]

// ───────────────────────── elements ─────────────────────────
export const elements = [
  { key: 'ice', name: 'Led', desc: 'Zásah označí cíl ledem a zpomalí ho. Jiný živel na ledové značce spustí reakci.',
    ability: 'Mrazivá vlna', abilityDesc: 'Vlna kolem tebe zmrazí všechny blízké nepřátele.', color: '#66e5ff', cd: 8 },
  { key: 'fire', name: 'Oheň', desc: 'Zásah označí cíl ohněm a rozžhaví ho (až 3 stupně). Jiný živel na značce spustí reakci.',
    ability: 'Ohnivé pole', abilityDesc: 'Zapálí plochu v místě míření.', color: '#ff7a3c', cd: 9 },
  { key: 'shock', name: 'Elektřina', desc: 'Zásah označí cíl elektřinou, výboje přeskakují na blízké cíle. Jiný živel na značce spustí reakci.',
    ability: 'Řetězový blesk', abilityDesc: 'Blesk proskáče až 8 nepřátel a omráčí je.', color: '#ffe13c', cd: 7 },
  { key: 'acid', name: 'Kyselina', desc: 'Zásah označí cíl kyselinou, leptá pancíř a štíty. Jiný živel na značce spustí reakci.',
    ability: 'Kaluž žíraviny', abilityDesc: 'Rozlije kyselinu, která leptá a zpomaluje.', color: '#a6f54a', cd: 9 },
  { key: 'gravity', name: 'Gravitace', desc: 'Zásah označí cíl gravitací a přitáhne k němu okolí. Jiný živel na značce spustí reakci.',
    ability: 'Gravitační singularita', abilityDesc: 'Černý vír stáhne houf do jednoho bodu.', color: '#a98bff', cd: 10 },
  { key: 'crystal', name: 'Krystal', desc: 'Zásah označí cíl krystalem a obalí ho (až 3 vrstvy). Jiný živel na značce spustí reakci.',
    ability: 'Krystalická exploze', abilityDesc: 'Výbuch krystalů zraní, omráčí a obalí nepřátele.', color: '#ff6fd8', cd: 8 },
]

// ───────────────────────── upgrades ─────────────────────────
// Offered at every wave clear (3 cards per player, boss waves 4 with one rare; one free reroll per break).
// p.up = { id: level }. kind: weapon | element | body | team | secondary | fill | mod | synergy | curse.
// w: only when your primary OR secondary is one of these weapon ids. e: second-element card. w2: secondary-weapon card.
// fill: blast-fill card. Weapon ids: 0 pistol, 1 smg, 2 minigun, 3 plasma, 4 grenade, 5 rocket.
export const fills = [
  { key: 'ice', name: 'Ledová náplň', e: 0, desc: 'Výbuch zmrazí, co přežije, a označí to ledem.' },
  { key: 'fire', name: 'Ohnivá náplň', e: 1, desc: 'Výbuch nechá hořící kaluž a označí okolí ohněm.' },
  { key: 'shock', name: 'Elektrická náplň', e: 2, desc: 'Výbuch vypustí výboje do okolních nepřátel.' },
  { key: 'acid', name: 'Kyselá náplň', e: 3, desc: 'Výbuch rozlije kyselinu, která leptá a zpomaluje.' },
  { key: 'gravity', name: 'Gravitační náplň', e: 4, desc: 'Výbuch otevře krátkou gravitační studnu.' },
  { key: 'crystal', name: 'Krystalová náplň', e: 5, desc: 'Výbuch rozmetá krystalové střepy do 6 nepřátel.' },
  { key: 'cluster', name: 'Kazetová náplň', e: -1, desc: 'Výbuch rozhodí 4 menší nálože.' },
  { key: 'sticky', name: 'Lepivá náplň', e: -1, desc: 'Granát se přilepí na prvního nepřítele a hned vybuchne.', w: [4] },
]
const WN = ['Pistole', 'Samopal', 'Kulomet', 'Plazmomet', 'Granátomet', 'Raketomet']
const EN = ['Led', 'Oheň', 'Elektřina', 'Kyselina', 'Gravitace', 'Krystal']
const U = [
  // weapon (apply to primary and secondary)
  { key: 'dmg', name: 'Těžší náboje', desc: '+20 % poškození zbraní.', icon: 'dmg', max: 3, kind: 'weapon' },
  { key: 'rate', name: 'Rychlá spoušť', desc: '+15 % kadence.', icon: 'rate', max: 3, kind: 'weapon' },
  { key: 'pierce', name: 'Průbojné střely', desc: 'Kulky prostřelí o jednoho nepřítele víc.', icon: 'pierce', max: 2, kind: 'weapon', w: [0, 1, 2] },
  { key: 'multi', name: 'Dvojitá hlaveň', desc: '+1 projektil (nebo paprsek) na výstřel, celkově +50 % poškození.', icon: 'multi', max: 2, kind: 'weapon' },
  { key: 'blast', name: 'Větší nálož', desc: '+25 % poloměr výbuchu.', icon: 'blast', max: 2, kind: 'weapon', w: [4, 5] },
  { key: 'reload', name: 'Rychlé nabíjení', desc: 'Kratší přebíjení, nabití paprsku a roztočení.', icon: 'reload', max: 2, kind: 'weapon', w: [2, 3, 4] },
  { key: 'crit', name: 'Ostříž', desc: '12% šance na kritický zásah (×2, těžký).', icon: 'crit', max: 3, kind: 'weapon' },
  // second weapon on `alt` (G / T / U / LB)
  ...WN.map((n, w) => ({ key: 'w2_' + w, name: 'Druhá zbraň: ' + n, desc: `${n} na druhém tlačítku (G). Má vlastní nabíjení a střílí tvým živlem.`,
    icon: 'w2', max: 1, kind: 'secondary', w2: w })),
  // blast fills
  ...fills.map((f, k) => ({ key: 'fill_' + f.key, name: f.name, desc: f.desc + ' (Granátomet / Raketomet)', icon: 'fill', max: 1, kind: 'fill', w: f.w || [4, 5], fill: k })),
  // weapon mods (≥ 2 per weapon) + optics
  { key: 'optics', name: 'Optika', desc: 'Vidíš o 18 % víc mapy, +10 % dostřel a přesnost.', icon: 'optics', max: 3, kind: 'mod' },
  { key: 'laser', name: 'Laserový zaměřovač', desc: '+10 % kritická šance, menší rozptyl, viditelný laser.', icon: 'laser', max: 1, kind: 'mod' },
  { key: 'ricochet', name: 'Odraz', desc: 'Pistole: kulka se po zásahu odrazí do dalšího nepřítele.', icon: 'ricochet', max: 1, kind: 'mod', w: [0] },
  { key: 'magnum', name: 'Magnum', desc: 'Pistole: +40 % poškození, o 10 % pomalejší.', icon: 'magnum', max: 1, kind: 'mod', w: [0] },
  { key: 'longbarrel', name: 'Dlouhá hlaveň', desc: 'Samopal: +40 % dostřel, poloviční rozptyl.', icon: 'range', max: 1, kind: 'mod', w: [1] },
  { key: 'hailfire', name: 'Krupobití olova', desc: 'Samopal: +25 % kadence.', icon: 'rate', max: 1, kind: 'mod', w: [1] },
  { key: 'noslow', name: 'Posilovna', desc: 'Kulomet tě při střelbě nezpomaluje a točí se déle.', icon: 'noslow', max: 1, kind: 'mod', w: [2] },
  { key: 'shred', name: 'Trhací střely', desc: 'Kulomet: +1 průstřel a +20 % poškození.', icon: 'pierce', max: 1, kind: 'mod', w: [2] },
  { key: 'wide', name: 'Široký paprsek', desc: 'Plazmomet: dvojnásobná šířka paprsku, +20 % poškození.', icon: 'wide', max: 1, kind: 'mod', w: [3] },
  { key: 'overcharge', name: 'Přebití', desc: 'Plazmomet: +35 % poškození paprsku, nabíjí o chlup déle.', icon: 'charge', max: 1, kind: 'mod', w: [3] },
  { key: 'bigdrum', name: 'Velký buben', desc: 'Granátomet: 9 granátů v bubnu.', icon: 'ammo', max: 1, kind: 'mod', w: [4] },
  { key: 'mortar', name: 'Minomet', desc: 'Granátomet: o 40 % delší dostřel.', icon: 'range', max: 1, kind: 'mod', w: [4] },
  { key: 'warhead', name: 'Těžká hlavice', desc: 'Raketomet: +30 % poškození výbuchu.', icon: 'blast', max: 1, kind: 'mod', w: [5] },
  { key: 'guided', name: 'Naváděné rakety', desc: 'Raketomet: rakety se stáčí k nejbližšímu nepříteli.', icon: 'guided', max: 1, kind: 'mod', w: [5] },
  // element
  ...EN.map((n, e) => ({ key: 'e2_' + elements[e].key, name: 'Druhý živel: ' + n,
    desc: 'Tvé střely střídají oba živly – reakce zvládneš i sám.', icon: 'e2', max: 1, kind: 'element', e })),
  { key: 'mark', name: 'Silné značky', desc: 'Značky živlů vydrží o 50 % déle, pasivní efekty +40 %.', icon: 'mark', max: 2, kind: 'element' },
  { key: 'cd', name: 'Rychlá schopnost', desc: 'Schopnost se nabíjí o 25 % rychleji.', icon: 'cd', max: 2, kind: 'element' },
  { key: 'bigab', name: 'Mocná schopnost', desc: 'Schopnost má o 40 % větší dosah a o 50 % víc poškození.', icon: 'bigab', max: 1, kind: 'element' },
  { key: 'react', name: 'Řetězová reakce', desc: '+40 % poškození tvých reakcí.', icon: 'react', max: 3, kind: 'element' },
  // body
  { key: 'hp', name: 'Železné zdraví', desc: '+25 max. zdraví (a hned vyléčí).', icon: 'hp', max: 3, kind: 'body' },
  { key: 'dash', name: 'Hbitost', desc: 'Úskok se nabíjí o 30 % rychleji.', icon: 'dash', max: 2, kind: 'body' },
  { key: 'speed', name: 'Rychlé nohy', desc: '+10 % rychlost pohybu.', icon: 'speed', max: 2, kind: 'body' },
  { key: 'leech', name: 'Trofeje', desc: 'Každý zabitý nepřítel tě vyléčí o 2 zdraví.', icon: 'leech', max: 2, kind: 'body' },
  { key: 'armor', name: 'Kevlar', desc: 'O 12 % menší zranění.', icon: 'armor', max: 2, kind: 'body' },
  { key: 'medic', name: 'Záchranář', desc: 'Oživuješ dvakrát rychleji a z větší dálky.', icon: 'revive', max: 1, kind: 'body', duo: true },
  // team
  { key: 'duo', name: 'Souhra', desc: 'Týmové reakce (značka od parťáka) +50 % poškození.', icon: 'duo', max: 2, kind: 'team', duo: true },
  { key: 'feast', name: 'Polní kuchyně', desc: 'Po vlně se oba vyléčíte o dalších 20 %.', icon: 'feast', max: 2, kind: 'team' },
  { key: 'aura', name: 'Anděl strážný', desc: 'Padlý parťák ve tvé blízkosti se oživuje sám.', icon: 'aura', max: 1, kind: 'team', duo: true },
  // synergy
  { key: 'adrenaline', name: 'Adrenalin', desc: 'Po každé tvé reakci +30 % kadence na 2 s.', icon: 'adrenaline', max: 1, kind: 'synergy' },
  { key: 'dashmark', name: 'Živelný úskok', desc: 'Úskok označí nepřátele kolem tebe tvým živlem.', icon: 'dashmark', max: 1, kind: 'synergy' },
  { key: 'combo', name: 'Souhra zbraní', desc: 'Zabití druhou zbraní zkrátí schopnost o 1 s.', icon: 'combo', max: 1, kind: 'synergy', needW2: true },
  { key: 'reactheal', name: 'Pijavice živlů', desc: 'Každá tvá reakce tě vyléčí o 2 zdraví.', icon: 'reactheal', max: 1, kind: 'synergy' },
  { key: 'killcd', name: 'Lovec', desc: 'Každé zabití zkrátí schopnost o 0,3 s.', icon: 'killcd', max: 1, kind: 'synergy' },
  // trade-offs
  { key: 'glass', name: 'Skleněné dělo', desc: '+50 % poškození, ale −30 % max. zdraví.', icon: 'glass', max: 1, kind: 'curse' },
  { key: 'berserk', name: 'Berserk', desc: '+40 % kadence, ale dostáváš o 25 % víc zranění.', icon: 'berserk', max: 1, kind: 'curse' },
  { key: 'heavyarms', name: 'Těžká výzbroj', desc: '+30 % poškození, ale o 15 % pomalejší pohyb.', icon: 'heavy', max: 1, kind: 'curse' },
  // rare (boss waves)
  { key: 'overdrive', name: 'Přetížení', desc: '+35 % poškození a +25 % kadence.', icon: 'overdrive', max: 1, kind: 'weapon', rare: true },
  { key: 'phoenix', name: 'Fénix', desc: 'Jednou za vlnu po pádu sám vstaneš (po 2 s, 50 % zdraví).', icon: 'phoenix', max: 1, kind: 'body', rare: true },
  { key: 'echo', name: 'Ozvěna', desc: 'Tvé reakce mají o 50 % větší dosah a +30 % poškození.', icon: 'echo', max: 1, kind: 'element', rare: true },
  { key: 'arsenal', name: 'Arzenál', desc: 'Druhá zbraň střílí o 40 % rychleji a o 30 % silněji.', icon: 'arsenal', max: 1, kind: 'secondary', rare: true, needW2: true },
]
export const upgrades = U.map((u, id) => ({ id, ...u }))
const UP = Object.fromEntries(upgrades.map(u => [u.key, u.id]))
const lv = (p, key) => p?.up?.[UP[key]] || 0

// Can player p (in game s) take card u now?
function canTake(s, p, u) {
  if (lv(p, u.key) >= u.max) return false
  if (u.w && !u.w.includes(p.w) && !u.w.includes(p.w2)) return false
  if (u.duo && s.ps.length < 2) return false
  if (u.e !== undefined && (p.e2 >= 0 || u.e === p.e)) return false
  if (u.w2 !== undefined && (u.w2 === p.w || u.w2 === p.w2)) return false
  if (u.fill !== undefined && u.fill === p.fill) return false
  if (u.needW2 && !(p.w2 >= 0)) return false
  return true
}

function offerFor(s, p) {
  const boss = s.wave % 5 === 0, pool = upgrades.filter(u => !u.rare && canTake(s, p, u)), out = []
  while (out.length < 3 && pool.length) out.push(pool.splice((rnd(s) * pool.length) | 0, 1)[0].id)
  if (boss) {
    const rare = upgrades.filter(u => u.rare && canTake(s, p, u))
    const r = rare.length ? rare[(rnd(s) * rare.length) | 0] : pool.length ? pool[(rnd(s) * pool.length) | 0] : null
    if (r) out.push(r.id)
  }
  return out
}

function makeOffers(s) {
  s.offers = s.ps.map(p => offerFor(s, p))
  s.picked = s.ps.map(() => false)
  s.rerolls = s.ps.map(() => 1)
}

// Přehodit: one free reroll per break per player. Returns true if the offer changed.
export function reroll(s, i) {
  const p = s.ps[i]
  if (!p || s.phase !== 'break' || p.picked || !(s.rerolls?.[i] > 0)) return false
  s.rerolls[i]--
  s.offers[i] = offerFor(s, p)
  return true
}

// Apply card `id` to player i. Only cards from the current offer, once per break; anything else is ignored.
export function pick(s, i, id) {
  const p = s.ps[i], u = upgrades[id]
  if (!p || !u || s.phase !== 'break' || p.picked || !s.offers?.[i]?.includes(id) || !canTake(s, p, u)) return false
  p.up[id] = (p.up[id] || 0) + 1
  p.picked = true
  if (s.picked) s.picked[i] = true
  if (u.key === 'hp') { p.maxHp += 25; p.hp = Math.min(p.maxHp, p.hp + 25) }
  if (u.key === 'glass') { p.maxHp = Math.round(p.maxHp * 0.7); p.hp = Math.min(p.hp, p.maxHp) }
  if (u.e !== undefined) p.e2 = u.e
  if (u.w2 !== undefined) { p.w2 = u.w2; p.s2 = slot(u.w2) }
  if (u.fill !== undefined) p.fill = u.fill
  p.cdMax = cdOf(p)
  p.view = viewOf(p)
  ev(s, 'pick', { p: i, id })
  return true
}
const cdOf = p => elements[p.e].cd * (1 - 0.25 * lv(p, 'cd'))
const viewOf = p => 1 + 0.18 * lv(p, 'optics')
const slot = w => ({ gun: 0, spin: 0, charge: 0, ammo: weapons[w]?.drum || 0, reload: 0 })   // per-weapon trigger state


// ───────────────────────── enemies ─────────────────────────
export const enemyTypes = {
  swarm: { name: 'Brouk', desc: 'Hejno. Obkličuje a kouše.', hp: 44, r: 12, speed: 118, dmg: 8, cost: 1, mass: 1 },
  hunter: { name: 'Lovec', desc: 'Rychlý. Obíhá z boku a vrhá se.', hp: 46, r: 13, speed: 172, dmg: 14, cost: 2, mass: 1 },
  tank: { name: 'Pancéřník', desc: 'Čelní pancíř. Pomalu se otáčí, nabíhá a dupe.', hp: 280, r: 26, speed: 52, dmg: 24, cost: 6, mass: 5, armor: 0.65 },
  trumpet: { name: 'Trubač', desc: 'Žlutý kyklop. Drží si odstup, troubí zvukové vlny.', hp: 85, r: 18, speed: 74, dmg: 11, cost: 3, mass: 2 },
  bomber: { name: 'Výbušník', desc: 'Řítí se k tobě a vybuchne. Exploze zraní i jeho druhy.', hp: 38, r: 14, speed: 150, dmg: 26, cost: 2, mass: 1 },
  medic: { name: 'Léčitel', desc: 'Léčí a štítuje ostatní. Utíká před tebou.', hp: 75, r: 15, speed: 104, dmg: 0, cost: 4, mass: 1.2 },
  boss: { name: 'KRÁLOVNA ROJE', desc: 'Matka hejna. Tři fáze.', hp: 3600, r: 44, speed: 58, dmg: 16, cost: 0, mass: 40 },
  // v4 variants. res: e = immune elements (no mark, ×0.25 dmg); mech/blast/energy = damage multipliers by hit tag.
  // ai = which behaviour they reuse/extend.
  shieldbug: { name: 'Štítonoš', desc: 'Čelní štít, kulky se odrážejí. Obejdi ho nebo ho rozbij výbuchem.', hp: 120, r: 17, speed: 84, dmg: 14,
    cost: 3, mass: 3, armor: 0.85, ai: 'swarm', res: { mech: 0.6, blast: 1.3 } },
  magma: { name: 'Magmový brouk', desc: 'Oheň mu nevadí. Rychle obíhá z boku a vrhá se na tebe.', hp: 95, r: 15, speed: 150, dmg: 16,
    cost: 3, mass: 1.5, ai: 'hunter', res: { e: [1], energy: 0.8 } },
  frost: { name: 'Mrazivec', desc: 'Imunní vůči ledu. Jeho kousnutí tě zpomalí.', hp: 80, r: 14, speed: 125, dmg: 10,
    cost: 2, mass: 1.2, ai: 'swarm', res: { e: [0] }, chill: 1.6 },
  mirror: { name: 'Zrcadlo', desc: 'Krystalový štít odráží plazmu a krystaly. Kulky a výbuchy ho rozbijí.', hp: 110, r: 17, speed: 80, dmg: 12,
    cost: 4, mass: 2, ai: 'trumpet', res: { e: [5], energy: 0.25, mech: 1.25 } },
  grounder: { name: 'Uzemňovač', desc: 'Elektřinu svede do země. Pomalý a odolný, pancéřovaný proti kulkám.', hp: 170, r: 19, speed: 70, dmg: 18,
    cost: 4, mass: 4, ai: 'swarm', res: { e: [2], mech: 0.75 } },
  splitter: { name: 'Dělič', desc: 'Po smrti se rozpadne na tři brouky.', hp: 90, r: 18, speed: 95, dmg: 12,
    cost: 3, mass: 2, ai: 'swarm', split: 3, res: {} },
  spitter: { name: 'Plivač', desc: 'Kyselinová artilerie z dálky. Kyselina mu nevadí. Dojdi si pro něj.', hp: 70, r: 15, speed: 82, dmg: 15,
    cost: 3, mass: 1.2, ai: 'spitter', res: { e: [3] } },
  burrower: { name: 'Zahrabanec', desc: 'Zavrtá se pod zem (nezranitelný), vyleze vedle tebe a kousne. Výbuchy ho bolí.', hp: 85, r: 15, speed: 210, dmg: 18,
    cost: 3, mass: 1.5, ai: 'burrower', res: { e: [4], blast: 1.5 } },
}
for (const T of Object.values(enemyTypes)) T.res = { e: [], mech: 1, blast: 1, energy: 1, ...T.res }

// Elite affixes: every elite rolls one. Snapshot carries the index as `af` (−1 none).
export const affixes = [
  { key: 'fireproof', name: 'Ohnivzdorný', desc: 'Imunní vůči ohni.', icon: 'fire', res: { e: [1] } },
  { key: 'icearmor', name: 'Ledový pancíř', desc: 'Imunní vůči ledu, kulky méně bolí.', icon: 'ice', res: { e: [0], mech: 0.7 } },
  { key: 'mirror', name: 'Zrcadlový štít', desc: 'Odráží plazmu, imunní vůči krystalům.', icon: 'mirror', res: { e: [5], energy: 0.3 } },
  { key: 'grounded', name: 'Uzemněný', desc: 'Imunní vůči elektřině.', icon: 'shock', res: { e: [2] } },
  { key: 'acidproof', name: 'Kyselinovzdorný', desc: 'Imunní vůči kyselině.', icon: 'acid', res: { e: [3] } },
  { key: 'anchored', name: 'Ukotvený', desc: 'Gravitace s ním nehne.', icon: 'gravity', res: { e: [4] } },
  { key: 'plated', name: 'Obrněný', desc: 'Výbuchy a kulky ho méně bolí.', icon: 'armor', res: { blast: 0.6, mech: 0.75 } },
  { key: 'fast', name: 'Rychlý', desc: 'O třetinu rychlejší.', icon: 'fast', speed: 1.35 },
  { key: 'regen', name: 'Regenerace', desc: 'Doplňuje si zdraví.', icon: 'regen', regen: 0.04 },
  { key: 'splitting', name: 'Štěpící', desc: 'Po smrti se rozpadne na brouky.', icon: 'split', split: 2 },
]
// Effective resistances of an enemy (type + affix), shared by the sim and decode().
export function resOf(type, af = -1) {
  const a = enemyTypes[type]?.res || { e: [], mech: 1, blast: 1, energy: 1 }, b = affixes[af]?.res
  if (!b) return a
  return { e: [...new Set([...a.e, ...(b.e || [])])], mech: a.mech * (b.mech ?? 1), blast: a.blast * (b.blast ?? 1), energy: a.energy * (b.energy ?? 1) }
}
const TYPES = Object.keys(enemyTypes)
const IMMUNE_DMG = 0.25
const res = m => m.type === 'boss' ? 0.25 : m.elite ? 0.55 : 1   // status resistance

// ───────────────────────── reactions ─────────────────────────
// Every element hit marks the enemy (m.mk = element, m.mkT s left, m.mkBy = player). A hit of a DIFFERENT element
// on a marked enemy fires the reaction of that unordered pair (15 pairs), then the mark becomes the new element.
// Weapon-tag combos (a = element of the mark, b = hit tag) are the solo bonus: they consume the mark.
// run(s, m, h, k, r): k = damage factor (duo, wave, upgrades), r = radius factor. May return a multiplier for the hit.
// Duo (mark applied by the other player): ×1.5 damage, ×1.2 radius.
const PAIRS = [
  { key: 'steam', label: 'PÁRA', a: 0, b: 1, e: 0, desc: 'Led + oheň: oblak páry omráčí okolí a zpomaluje.',
    run(s, m, h, k, r) {
      burst(s, m.x, m.y, 115 * r, 16 * k, h, 0, n => { cc(n, 'stun', 0.9 * res(n)); cancelAttack(s, n) })
      zone(s, 'steam', m.x, m.y, 115 * r, 0, h.i, 3)
    } },
  { key: 'supercond', label: 'SUPRAVODIČ', a: 0, b: 2, e: 2, desc: 'Led + elektřina: výboj proskáče 5 nepřátel a zmrazí je.',
    run(s, m, h, k, r) {
      chain(s, m, h, 5, 230 * r, 2, n => {
        hurtEnemy(s, n, 22 * k, { i: h.i, e: 2 })
        cc(n, 'frozen', 1.1 * res(n)); n.by.frozen = h.i; cancelAttack(s, n)
      })
    } },
  { key: 'brittle', label: 'KŘEHKÝ LED', a: 0, b: 3, e: 3, desc: 'Led + kyselina: rozleptá pancíř i štít, cíl i okolí dostávají víc.',
    run(s, m, h, k, r) {
      m.armor *= 0.3; m.shield = 0; m.vuln = Math.max(m.vuln, 4); cc(m, 'frozen', 1 * res(m))
      hurtEnemy(s, m, 20 * k, h)
      burst(s, m.x, m.y, 90 * r, 6 * k, h, 3, n => { n.vuln = Math.max(n.vuln, 3); n.shield *= 0.5 })
    } },
  { key: 'vortex', label: 'LEDOVÝ VÍR', a: 0, b: 4, e: 4, desc: 'Led + gravitace: stáhne okolí k cíli a všechny zmrazí.',
    run(s, m, h, k, r) {
      pullTo(s, m, 180 * r, 0.6)
      burst(s, m.x, m.y, 140 * r, 10 * k, h, 0, n => {
        cc(n, 'frozen', 1.5 * res(n)); n.by.frozen = h.i; cancelAttack(s, n)
      })
    } },
  { key: 'hail', label: 'KRUPOBITÍ', a: 0, b: 5, e: 5, desc: 'Led + krystal: ledové krystaly prší na 6 nepřátel v okolí.',
    run(s, m, h, k, r) {
      const list = area(s, m.x, m.y, 270 * r).sort((a, b) => dist(a, m) - dist(b, m)).slice(0, 6)
      for (const n of list) {
        ev(s, 'boom', { x: Math.round(n.x), y: Math.round(n.y), r: 40, e: 5, kind: 'reaction' })
        n.rc = Math.max(n.rc, 0.25); n.slow = Math.max(n.slow, 2.5)
        hurtEnemy(s, n, 24 * k, { i: h.i, e: 5 })
      }
    } },
  { key: 'plasma', label: 'PLAZMA', a: 1, b: 2, e: 1, desc: 'Oheň + elektřina: plazmová exploze odhodí okolí.',
    run(s, m, h, k, r) {
      burst(s, m.x, m.y, 125 * r, 30 * k, h, 1, n => {
        if (n === m || n.type === 'boss') return
        const a = ang(m, n), f = 260 / n.mass
        n.kx += Math.cos(a) * f; n.ky += Math.sin(a) * f
      })
    } },
  { key: 'napalm', label: 'NAPALM', a: 1, b: 3, e: 1, desc: 'Oheň + kyselina: lepkavý hořící kal, vše v něm hoří naplno.',
    run(s, m, h, k, r) {
      burst(s, m.x, m.y, 105 * r, 10 * k, h, 1, n => { n.burn = 3; n.burnT = 4; n.by.burn = h.i })
      zone(s, 'fire', m.x, m.y, 105 * r, 1, h.i, 4)
    } },
  { key: 'nova', label: 'SUPERNOVA', a: 1, b: 4, e: 4, desc: 'Oheň + gravitace: stáhne okolí do ohniska a vybuchne.',
    run(s, m, h, k, r) {
      pullTo(s, m, 200 * r, 0.7)
      burst(s, m.x, m.y, 115 * r, 28 * k, h, 1)
    } },
  { key: 'melt', label: 'ROZTAVENÍ', a: 1, b: 5, e: 5, desc: 'Oheň + krystal: krystaly se roztaví – obří zásah do cíle.',
    run(s, m, h, k) {
      ev(s, 'boom', { x: Math.round(m.x), y: Math.round(m.y), r: 50, e: 1, kind: 'reaction' })
      m.burn = 3; m.burnT = 4; m.by.burn = h.i
      hurtEnemy(s, m, (36 + Math.min(m.max * 0.14, 110)) * k, h)
    } },
  { key: 'short', label: 'ZKRAT', a: 2, b: 3, e: 2, desc: 'Elektřina + kyselina: proud projede všemi označenými nepřáteli.',
    run(s, m, h, k, r) {
      cc(m, 'stun', 0.6 * res(m))
      hurtEnemy(s, m, 16 * k, h)
      const list = s.ms.filter(n => n !== m && n.hp > 0 && n.mkT > 0 && dist(n, m) < 280 * r)
        .sort((a, b) => dist(a, m) - dist(b, m)).slice(0, 8)
      for (const n of list) {
        n.rc = Math.max(n.rc, 0.25); cc(n, 'stun', 0.6 * res(n)); cancelAttack(s, n)
        ev(s, 'arc', { e: 2, x: Math.round(m.x), y: Math.round(m.y), tx: Math.round(n.x), ty: Math.round(n.y) })
        hurtEnemy(s, n, 22 * k, { i: h.i, e: 2 })
      }
    } },
  { key: 'magnet', label: 'MAGNETICKÉ POLE', a: 2, b: 4, e: 4, desc: 'Elektřina + gravitace: pole drží nepřátele na místě a zraňuje.',
    run(s, m, h, k, r) {
      zone(s, 'singularity', m.x, m.y, 140 * r, 4, h.i, 1.8)
      burst(s, m.x, m.y, 140 * r, 12 * k, h, 2, n => { cc(n, 'stun', 0.7 * res(n)); cancelAttack(s, n) })
    } },
  { key: 'resonance', label: 'REZONANCE', a: 2, b: 5, e: 5, desc: 'Elektřina + krystal: krystaly rezonují a dlouze omráčí okolí.',
    run(s, m, h, k, r) {
      for (const n of area(s, m.x, m.y, 200 * r)) {
        n.rc = Math.max(n.rc, 0.25); cc(n, 'stun', 1.2 * res(n)); cancelAttack(s, n)
        if (n !== m) ev(s, 'arc', { e: 5, x: Math.round(m.x), y: Math.round(m.y), tx: Math.round(n.x), ty: Math.round(n.y) })
        hurtEnemy(s, n, 16 * k, { i: h.i, e: 5 })
      }
    } },
  { key: 'acidvortex', label: 'ŽÍRAVÝ VÍR', a: 3, b: 4, e: 3, desc: 'Kyselina + gravitace: vír stáhne nepřátele do kaluže žíraviny.',
    run(s, m, h, k, r) {
      pullTo(s, m, 190 * r, 0.6)
      zone(s, 'acid', m.x, m.y, 115 * r, 3, h.i, 4)
      burst(s, m.x, m.y, 115 * r, 8 * k, h, 3, n => { n.acid = Math.max(n.acid, 4); n.by.acid = h.i })
    } },
  { key: 'acidrain', label: 'KYSELÝ DÉŠŤ', a: 3, b: 5, e: 3, desc: 'Kyselina + krystal: kyselé střepy rozleptají štíty celé skupiny.',
    run(s, m, h, k, r) {
      burst(s, m.x, m.y, 145 * r, 14 * k, h, 3, n => {
        n.acid = Math.max(n.acid, 5); n.by.acid = h.i; n.vuln = Math.max(n.vuln, 3); n.shield = 0
      })
    } },
  { key: 'crush', label: 'DRTIČ', a: 4, b: 5, e: 4, desc: 'Gravitace + krystal: okolí se zhroutí do cíle – čím víc nepřátel, tím víc bolí.',
    run(s, m, h, k, r) {
      const n = pullTo(s, m, 180 * r, 0.75)
      hurtEnemy(s, m, (14 + 9 * Math.min(8, n)) * k, h)
      burst(s, m.x, m.y, 90 * r, 12 * k, h, 4)
    } },
]

// Solo bonus combos: mark of element a + incoming hit tag b. The mark is consumed.
const TAGS = [
  { key: 'shatter', label: 'ROZTŘÍŠTĚNÍ', a: 0, b: 'heavy', e: 0, desc: 'Ledová značka + těžký zásah',
    test: h => h.heavy,
    run(s, m, h, k, r) {
      m.frozen = 0
      hurtEnemy(s, m, (30 + Math.min(m.max * 0.18, 100)) * k, h)
      burst(s, m.x, m.y, 90 * r, 18 * k, h, 0, n => { n.slow = Math.max(n.slow, 2) })
    } },
  { key: 'implode', label: 'IMPLOZE', a: 4, b: 'blast', e: 4, desc: 'Gravitační značka + výbuch',
    test: h => h.blast,
    run(s, m, h, k, r) {
      pullTo(s, m, 175 * r, 0.7, n => { cc(n, 'stun', 0.7 * res(n)) })
      burst(s, m.x, m.y, 105 * r, 30 * k, h, 4)
    } },
  { key: 'overload', label: 'PŘEPĚTÍ', a: 'shrapnel', b: 2, e: 2, desc: 'Šrapnely + elektřina',
    test: (h, m) => h.e === 2 && m.shrapnel >= 2, shrap: true,
    run(s, m, h, k, r) {   // lightning jumps through every shrapnel-loaded enemy nearby
      const list = [m, ...s.ms.filter(n => n !== m && n.hp > 0 && n.shrapnel > 0 && dist(n, m) < 230 * r)].slice(0, 10)
      let prev = m
      for (const n of list) {
        const st = n.shrapnel
        n.shrapnel = 0; n.rc = Math.max(n.rc, 0.3); cc(n, 'stun', 0.7 * res(n))
        if (n !== m) ev(s, 'arc', { e: 2, x: Math.round(prev.x), y: Math.round(prev.y), tx: Math.round(n.x), ty: Math.round(n.y) })
        hurtEnemy(s, n, (12 + 7 * st) * k, { i: h.i, e: 2 })
        prev = n
      }
    } },
  { key: 'breach', label: 'PRŮRAZ', a: 3, b: 'mech', e: 3, desc: 'Kyselá značka + mechanický zásah',
    test: h => h.mech,
    run(s, m, h, k) {
      m.armor *= 0.3; m.shield = 0; m.vuln = Math.max(m.vuln, 2.5)
      return 1 + 0.8 * k
    } },
  { key: 'shards', label: 'STŘEPINY', a: 5, b: 'heavy', e: 5, desc: 'Krystalová značka + těžký zásah',
    test: h => h.heavy,
    run(s, m, h, k, r) {
      hurtEnemy(s, m, 26 * k, h)
      burst(s, m.x, m.y, 112 * r, 20 * k, h, 5, n => {
        if (n === m) return
        n.crystal = Math.min(3, n.crystal + 1); n.crystalT = 6; n.by.crystal = h.i
        markOnly(n, 5, h.i, MARK_T)
      })
    } },
  { key: 'blaze', label: 'POŽÁR', a: 1, b: 1, e: 1, desc: 'Ohnivá značka + rozžhavený cíl + další oheň',
    test: (h, m) => h.e === 1 && m.burn >= 3,
    run(s, m, h, k, r) {
      m.burn = 0
      burst(s, m.x, m.y, 100 * r, 32 * k, h, 1, n => {
        if (n === m) return
        n.burn = Math.min(3, n.burn + 1); n.burnT = 4; n.by.burn = h.i
      })
      zone(s, 'fire', m.x, m.y, 90 * r, 1, h.i, 3)
    } },
]
const RULES = [...PAIRS, ...TAGS]
const PAIR_OF = {}
for (const R of PAIRS) PAIR_OF[R.a * 6 + R.b] = PAIR_OF[R.b * 6 + R.a] = R
export const reactions = RULES.map(({ key, label, desc, a, b, e }) => ({ key, label, desc, a, b, e }))

// Which reactions a team can trigger, for the loadout preview. loads = [[w, e, e2?], ...].
// solo: one player does both halves; duo: one marks, the other detonates.
export function reactionsFor(loads) {
  const els = l => [l[1], l[2]].filter(e => e >= 0 && e < 6)
  const has = (l, x) => typeof x === 'number' ? els(l).includes(x)
    : x === 'shrapnel' ? !!weapons[l[0]]?.shrapnel
    : x === 'heavy' ? !!weapons[l[0]]?.heavy || l[0] === 0 || els(l).includes(5)
    : x === 'blast' ? !!weapons[l[0]]?.blast || els(l).includes(5)
    : !!weapons[l[0]]?.mech
  const out = []
  for (const R of RULES) {
    let solo = false, duo = false
    loads.forEach((x, i) => loads.forEach((y, j) => {
      if (has(x, R.a) && has(y, R.b)) i === j ? (solo = true) : (duo = true)
    }))
    if (solo || duo) out.push({ key: R.key, label: R.label, desc: R.desc, e: R.e, solo, duo })
  }
  return out
}

// ───────────────────────── small utils ─────────────────────────
function rnd(s) {  // mulberry32, state lives in s so runs are reproducible
  let t = (s.seed = (s.seed + 0x6D2B79F5) | 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function ev(s, type, o) {  // o must not carry its own `type`
  s.ev.push({ ...o, type, id: ++s.eid })
  if (s.ev.length > EV_CAP) s.ev.splice(0, s.ev.length - EV_CAP)
}

const find = (s, id) => s.ms.find(m => m.id === id && m.hp > 0)
const area = (s, x, y, r) => s.ms.filter(m => m.hp > 0 && !m.under && Math.hypot(m.x - x, m.y - y) < r + m.r)

// Circle overlaps a block or leaves the arena.
function solid(x, y, r, list = AR.blocks) {
  if (x < BX + r || y < BY + r || x > BX + BW - r || y > BY + BH - r) return true
  for (const [bx, by, bw, bh] of list) {
    const cx = clamp(x, bx, bx + bw), cy = clamp(y, by, by + bh)
    if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) return true
  }
  return false
}

// Move with wall sliding, sub-stepped so dashes and charges can't tunnel. Returns true if it bumped.
function slide(o, dx, dy) {
  const n = Math.ceil(Math.hypot(dx, dy) / (o.r * 0.8)) || 1
  let bump = false
  for (let k = 0; k < n; k++) {
    if (!solid(o.x + dx / n, o.y, o.r)) o.x += dx / n; else bump = true
    if (!solid(o.x, o.y + dy / n, o.r)) o.y += dy / n; else bump = true
  }
  return bump
}

// Segment a→b clear of blocks inflated by r (slab test).
function segClear(ax, ay, bx, by, r, list = AR.blocks) {
  const dx = bx - ax || 0.001, dy = by - ay || 0.001
  for (const [x, y, w, h] of list) {
    const l = (x - r - ax) / dx, u = (x + w + r - ax) / dx, t = (y - r - ay) / dy, v = (y + h + r - ay) / dy
    if (Math.max(0, Math.min(l, u), Math.min(t, v)) < Math.min(1, Math.max(l, u), Math.max(t, v))) return false
  }
  return true
}

// Visibility graph around inflated block corners, one per radius bucket. Enemies route around crates with it.
function graph(k) {
  let g = AR.graphs.get(k)
  if (g) return g
  g = []
  for (const [x, y, w, h] of AR.blocks)
    for (const nx of [x - k - 3, x + w + k + 3])
      for (const ny of [y - k - 3, y + h + k + 3])
        if (!solid(nx, ny, k)) g.push({ x: nx, y: ny })
  for (const a of g) a.edges = g.filter(b => b !== a && segClear(a.x, a.y, b.x, b.y, k)).map(b => [b, dist(a, b)])
  AR.graphs.set(k, g)
  return g
}

function chase(m, gx, gy) {
  const k = Math.ceil(m.r / 4) * 4
  if (segClear(m.x, m.y, gx, gy, k - 2)) return Math.atan2(gy - m.y, gx - m.x)
  const g = graph(k), goal = { x: gx, y: gy }
  // Dijkstra from the goal (graph is symmetric), O(n²) on ~45 nodes
  const cost = new Map(g.map(n => [n, segClear(n.x, n.y, gx, gy, k - 2) ? dist(n, goal) : Infinity]))
  const done = new Set()
  for (;;) {
    let best = null
    for (const n of g) if (!done.has(n) && cost.get(n) < Infinity && (!best || cost.get(n) < cost.get(best))) best = n
    if (!best) break
    done.add(best)
    for (const [b, d] of best.edges) if (cost.get(best) + d < cost.get(b)) cost.set(b, cost.get(best) + d)
  }
  let pick = null, bestCost = Infinity
  for (const n of g) {
    const c = dist(m, n) + cost.get(n)
    if (c < bestCost && dist(m, n) > 3 && segClear(m.x, m.y, n.x, n.y, k - 2)) { bestCost = c; pick = n }
  }
  return pick ? ang(m, pick) : Math.atan2(gy - m.y, gx - m.x)
}

// ───────────────────────── game setup ─────────────────────────
function newPlayer(i, w, e, n) {
  return {
    i, x: n === 1 ? (SPAWNS[0].x + SPAWNS[1].x) / 2 : SPAWNS[i].x, y: n === 1 ? (SPAWNS[0].y + SPAWNS[1].y) / 2 : SPAWNS[i].y, r: 16, a: -Math.PI / 2, vx: 0, vy: 0, kx: 0, ky: 0, w, e,
    hp: 100, maxHp: 100, inv: 0, cd: 0, cdMax: elements[e].cd, gun: 0, dash: 0, dashing: 0, ddx: 0, ddy: 0,
    down: false, rev: 0, off: false, recoil: 0, hurt: 0, step: 0, ability: 0, tid: 0,
    spin: 0, charge: 0, ammo: weapons[w].drum || 0, reload: 0,
    up: {}, e2: -1, picked: false, alt: 0, phx: 0, w2: -1, s2: null, sec: false, fill: -1, view: 1, chill: 0, adr: 0,
    stats: { dmg: 0, kills: 0, shots: 0, reactions: 0 },
  }
}

export function game(load, opts = {}) {
  const s = {
    phase: 'start', map: opts.map ?? 0, wave: 0, time: 0, clock: 0, rest: 0, left: 0, boss: null,
    ps: load.map(([w, e], i) => newPlayer(i, w, e, load.length)), offers: null, picked: null,
    ms: [], bs: [], es: [], zones: [], warn: [], props: [], links: [],
    kills: 0, team: 0, reacts: {}, ev: [],
    uid: 100, eid: 0, seed: opts.seed ?? ((Math.random() * 2 ** 31) | 0), assist: opts.assist || [],
    queue: [], dirT: 0,
  }
  use(s)
  s.blocks = AR.blocks
  next(s)
  return s
}

// Start the next wave (from 'break', or the first one). No-op mid-fight, so UI and the auto-timer can't double-start.
export function next(s) {
  if (s.phase !== 'break' && s.phase !== 'start') return s
  s.wave++
  s.phase = 'fight'; s.time = 0; s.rest = 0
  s.bs = []; s.es = []; s.zones = []; s.warn = []; s.links = []
  s.offers = null; s.picked = null
  s.props = props.map(o => ({ ...o, id: ++s.uid }))
  for (const p of s.ps) {
    if (p.down) { p.down = false; p.hp = Math.max(p.hp, p.maxHp * 0.35) }
    p.inv = 1.2; p.cd = 0; p.rev = 0; p.cdMax = cdOf(p); p.picked = false; p.phx = 0
    p.spin = 0; p.charge = 0; p.ammo = drumOf(p); p.reload = 0; p.chill = 0; p.adr = 0
    if (p.w2 >= 0) { p.s2 = slot(p.w2); if (p.w2 === 4) p.s2.ammo = lv(p, 'bigdrum') ? 9 : 6 }
  }
  compose(s)
  ev(s, 'wave', { n: s.wave })
  if (s.wave % 5 === 0) ev(s, 'boss', { name: enemyTypes.boss.name })
  return s
}

// ───────────────────────── wave director ─────────────────────────
// Squads are composed up front; difficulty grows through mixes and spatial pressure (pincers, vents, all sides).
// Gate helpers work for any layout: opp = farthest gate, other = a random different one.
const NG = gates.length
const opp = g => gates.reduce((b, x, k) => dist(x, gates[g]) > dist(gates[b], gates[g]) ? k : b, g)
const SQUADS = [
  { from: 1, w: 3, make: (n, g) => [rep('swarm', Math.min(11, 4 + n / 2)), [g]] },
  { from: 2, w: 2, make: (n, g) => [[...rep('swarm', 2 * Math.min(6, 3 + n / 3)), ...rep('hunter', n >= 3 ? 2 : 0)], [g, opp(g)]] },
  { from: 2, w: 1.4, make: (n, g, o) => [rep('hunter', 2 + n / 5), [o, opp(o)]] },
  { from: 2, w: 1.3, make: (n, g) => [[...rep('bomber', 2 + n / 4), ...rep('swarm', 3)], [g]] },
  { from: 3, w: 1.3, make: (n, g, o) => [[...rep('trumpet', 1 + n / 6), ...rep('swarm', 4)], [g, o]] },
  { from: 4, w: 1.2, make: (n, g) => [[...rep('tank', n >= 9 ? 2 : 1), ...rep('swarm', 5)], [g]] },
  { from: 6, w: 1, make: (n, g, o) => [['medic', ...rep('swarm', 6), ...rep('hunter', 1 + n / 8), ...(n >= 8 ? ['tank'] : [])], [g, o]] },
  { from: 8, w: 1, make: () => [[...rep('swarm', 8), ...rep('bomber', 2), 'trumpet', 'hunter'], gates.map((_, k) => k)] },
  // v4 types: resistances force mixed answers
  { from: 2, w: 1.1, make: (n, g, o) => [[...rep('magma', 1 + n / 5), ...rep('swarm', 3)], [g, o]] },
  { from: 3, w: 1.1, make: (n, g) => [[...rep('shieldbug', 1 + n / 6), ...rep('swarm', 4)], [g]] },
  { from: 3, w: 1.1, make: (n, g, o) => [[...rep('frost', 2 + n / 5)], [g, o]] },
  { from: 4, w: 1.1, make: (n, g, o) => [[...rep('spitter', 1 + n / 6), ...rep('swarm', 3)], [g, o]] },
  { from: 5, w: 1, make: (n, g) => [[...rep('splitter', 1 + n / 7), ...rep('swarm', 2)], [g]] },
  { from: 5, w: 1, make: (n, g, o) => [rep('burrower', 1 + n / 6), [g, o]] },
  { from: 6, w: 0.9, make: (n, g, o) => [['grounder', 'mirror', ...rep('swarm', 4), ...(n >= 10 ? ['grounder'] : [])], [g, o]] },
  { from: 7, w: 0.8, make: (n, g) => [[...rep('mirror', 2), 'shieldbug', ...rep('frost', 2)], [g]] },
]
const HP_LIN = 0.18, HP_SQ = 0.045, DMG_GROW = 0.15   // enemy scaling per wave (upgrades compound on the player side)
const GAP0 = 3.6, GAP_MIN = 2.2   // seconds between squads
const WAVE_T0 = 30, WAVE_TN = 5, WAVE_T1 = 80   // seconds of squads per wave: 35 s at wave 1 … 80 s from wave 10
const NEAR_D = 360   // a wave's first squad enters this close to a player

function compose(s) {
  const n = s.wave, solo = s.ps.length === 1, q = []
  const add = (list, gates, delay, near) => q.push({ list: list.map(type => ({ type, elite: false })), gates, delay, near })
  if (n === 1) {
    // Scripted opener: bugs from all four gates, the first two squads already close, a bomber pair to show chain explosions.
    const g = k => k % NG, o = opp(0), rest = [0, 1, 2, 3].filter(k => k !== 0 && k !== o).map(g)
    add(rep('swarm', 6), [g(0)], 0.3, true)
    add(rep('swarm', 5), [o], 1.2, true)
    add([...rep('swarm', 4), ...rep('bomber', 2)], [rest[0] ?? o], 3)
    add(rep('swarm', 7), [rest[1] ?? 0], 3)
    add(rep('swarm', 7), [g(0), o], 4)
    add([...rep('swarm', 6), 'bomber'], [rest[0] ?? 0, rest[1] ?? o], 4)
    if (solo) q.splice(3, 2)
  }
  {
    // Squads keep coming for WAVE_T seconds (longer each wave); between them the arena never goes quiet.
    let T = Math.min(WAVE_T1, WAVE_T0 + WAVE_TN * n) - (n === 1 ? 12 : 0)   // wave 1 starts with the scripted opener
    if (n % 5 === 0) { add(['boss'], [0], 1.2); T *= 0.5 }
    const eliteP = n >= 3 && n % 5 ? Math.min(0.25, 0.03 * (n - 2)) : 0
    const avail = SQUADS.filter(t => n >= t.from), total = avail.reduce((a, t) => a + t.w, 0)
    for (let time = 0; time < T;) {
      let r = rnd(s) * total, t = avail[0]
      for (const x of avail) if ((r -= x.w) <= 0) { t = x; break }
      const g = (rnd(s) * NG) | 0, [list, gs] = t.make(n, g, (g + 1 + ((rnd(s) * (NG - 1)) | 0)) % NG)
      const gap = Math.max(GAP_MIN, GAP0 - 0.1 * n) * (0.8 + 0.4 * rnd(s)) * (solo ? 1.5 : 1)
      add(list, gs, q.length ? gap : 0.4, !q.length)
      time += q.length > 1 ? gap : 0
      for (const m of q.at(-1).list) m.elite = m.type !== 'boss' && rnd(s) < eliteP
    }
  }
  s.queue = q
  s.left = q.reduce((a, sq) => a + sq.list.length, 0)
  s.dirT = q[0]?.delay ?? 0
}

function director(s, dt) {
  if (!s.queue.length) return
  s.dirT -= dt
  const alive = s.ms.length, cap = Math.min(MAX_ENEMIES, 36 + 6 * s.wave)
  if (alive <= 3 && s.dirT > 0.6) s.dirT = 0.6  // never let the arena go quiet
  if (s.dirT > 0 || alive + s.queue[0].list.length > cap + 6) return
  const sq = s.queue.shift()
  sq.list.forEach((m, k) => {
    const gi = sq.gates[k % sq.gates.length], g = gates[gi]
    const r = enemyTypes[m.type].r * (m.elite ? 1.18 : 1)
    const lat = (((k / sq.gates.length) | 0) % 5 - 2) * 24
    // walk from the gate toward the middle (or, for a wave's first squad, toward the nearest player, starting
    // already inside so first contact is quick) until there is room, fanned out sideways
    const live = s.ps.filter(p => !p.off), goal = sq.near && live.length
      ? live.reduce((a, p) => dist(p, g) < dist(a, g) ? p : a) : MID
    const d = Math.hypot(goal.x - g.x, goal.y - g.y) || 1, ux = (goal.x - g.x) / d, uy = (goal.y - g.y) / d
    let x = g.x, y = g.y
    for (let t = sq.near ? Math.max(0, d - NEAR_D) : 0; t < d; t += 6) {
      x = g.x + ux * t - uy * lat; y = g.y + uy * t + ux * lat
      if (!solid(x, y, r + 2)) break
    }
    spawn(s, m.type, m.elite, x, y, gi)
    s.left--
  })
  s.dirT = s.queue[0]?.delay ?? 0
}

function spawn(s, type, elite, x, y, gate) {
  if (s.ms.length >= MAX_ENEMIES && type !== 'boss') return null
  const T = enemyTypes[type], n = s.wave, solo = s.ps.length === 1
  const af = elite ? (rnd(s) * affixes.length) | 0 : -1, A = affixes[af]
  const hp = T.hp * (1 + HP_LIN * (n - 1) + HP_SQ * (n - 1) ** 2) * (solo ? 0.8 : 1) * (elite ? 2.4 : 1)
  const m = {
    id: ++s.uid, type, x, y, r: T.r * (elite ? 1.18 : 1), a: Math.atan2(MID.y - y, MID.x - x),
    hp, max: hp, elite, af, res: resOf(type, af), under: false, armor: T.armor || 0, shield: 0, st: 'spawn', stT: 0,
    frozen: 0, slow: 0, burn: 0, acid: 0, shrapnel: 0, pull: 0, crystal: 0, stun: 0, flash: 0,
    burnT: 0, crystalT: 0, shrapT: 0, vuln: 0, rc: 0, ccI: 0, mk: -1, mkT: 0, mkBy: -1, mt: [0, 0, 0, 0, 0, 0], by: {},
    vx: 0, vy: 0, kx: 0, ky: 0, dir: 0, nav: 0, bump: false, mass: T.mass,
    speed: T.speed * (elite ? 1.1 : 1) * (A?.speed || 1) * (1 + Math.min(0.22, 0.018 * (n - 1))),
    dmg: T.dmg * (elite ? 1.3 : 1) * (1 + DMG_GROW * (n - 1)),
    cd: 0.6 + rnd(s) * 1.4, cd2: 0, tgt: -1, slot: rnd(s) * TAU, flank: rnd(s) < 0.5 ? -1 : 1,
    wid: 0, wt: 0, wk: '', hitP: [], trav: 0, phase: type === 'boss' ? 1 : 0, pat: 0,
  }
  s.ms.push(m)
  ev(s, 'spawn', { x: Math.round(x), y: Math.round(y), enemy: type, gate })
  return m
}

// ───────────────────────── players ─────────────────────────
// Exactly the movement + dash code tick() uses, so the guest can predict itself.
export function movePlayer(s, p, input = {}, dt) {
  use(s)
  p.dash = Math.max(0, (p.dash || 0) - dt)
  if (p.down || p.off) { p.vx = p.vy = 0; p.dashing = 0; return }
  let x = +input.x || 0, y = +input.y || 0
  const l = Math.hypot(x, y)
  if (l > 1) { x /= l; y /= l }
  if (input.dash && p.dash <= 0 && !(p.dashing > 0)) {
    let dx = x, dy = y
    if (Math.hypot(dx, dy) < 0.2) { dx = Math.cos(p.a); dy = Math.sin(p.a) }
    const d = Math.hypot(dx, dy)
    p.ddx = dx / d; p.ddy = dy / d
    p.dashing = DASH_TIME; p.dash = DASH_CD * (1 - 0.3 * lv(p, 'dash')); p.inv = Math.max(p.inv || 0, DASH_TIME + 0.1)
    if (lv(p, 'dashmark') && s.ms) for (const m of s.ms) if (m.hp > 0 && !m.under && dist(m, p) < 150 && !m.res?.e.includes(p.e)) markOnly(m, p.e, p.i, MARK_T)
    s.ev && ev(s, 'dash', { p: p.i, x: Math.round(p.x), y: Math.round(p.y), a: Math.round(Math.atan2(p.ddy, p.ddx) * 100) / 100 })
  }
  if (p.dashing > 0) {
    if (!Number.isFinite(p.ddx) || !Number.isFinite(p.ddy) || Math.hypot(p.ddx, p.ddy) < 0.5) {   // e.g. decoded mid-dash without a direction
      const v = Math.hypot(p.vx || 0, p.vy || 0)
      p.ddx = v > 1 ? p.vx / v : Math.cos(p.a || 0); p.ddy = v > 1 ? p.vy / v : Math.sin(p.a || 0)
    }
    p.dashing = Math.max(0, p.dashing - dt)
    p.vx = p.ddx * DASH_SPEED; p.vy = p.ddy * DASH_SPEED
  } else {
    const k = Math.min(1, dt * 16)
    const heavy = p.w === 2 && p.spin > 0 && !lv(p, 'noslow')   // minigun is heavy
    const sp = PLAYER_SPEED * (1 + 0.1 * lv(p, 'speed')) * (heavy ? weapons[2].slow : 1) * (p.chill > 0 ? 0.6 : 1) * (lv(p, 'heavyarms') ? 0.85 : 1)
    p.vx += (x * sp - p.vx) * k
    p.vy += (y * sp - p.vy) * k
  }
  const kx = p.kx || 0, ky = p.ky || 0, dec = Math.exp(-10 * dt)
  p.kx = kx * dec; p.ky = ky * dec
  slide(p, (p.vx + kx) * dt, (p.vy + ky) * dt)
  const sp = Math.hypot(p.vx, p.vy)
  if (sp > 20) p.step = ((p.step || 0) + dt * sp / 17) % (TAU * 64)
}

// Manual aim with magnetism (~8°), else assist (nearest visible), else face the move direction.
function aim(s, p, inp) {
  const range = (weapons[p.w].range || 420) * reachOf(p)
  const ax = +inp.ax || 0, ay = +inp.ay || 0
  const visible = m => m.hp > 0 && m.st !== 'spawn' && !m.under && dist(p, m) < range + m.r && segClear(p.x, p.y, m.x, m.y, 2, AR.walls)
  let tgt = null
  if (Math.hypot(ax, ay) > 0.3) {
    const a = Math.atan2(ay, ax)
    p.a = a
    let best = 0.14
    for (const m of s.ms) {
      const d = Math.abs(angDiff(a, ang(p, m)))
      if (d < best && visible(m)) { best = d; tgt = m }
    }
    if (tgt) p.a = ang(p, tgt)
  } else if (s.assist[p.i]) {
    let best = Infinity
    for (const m of s.ms) {
      const d = dist(p, m)
      if (d < best && visible(m)) { best = d; tgt = m }
    }
    if (tgt) p.a = ang(p, tgt)
    else if (Math.hypot(inp.x || 0, inp.y || 0) > 0.2) p.a = Math.atan2(inp.y, inp.x)
  } else if (Math.hypot(inp.x || 0, inp.y || 0) > 0.2) p.a = Math.atan2(inp.y, inp.x)
  p.tid = tgt ? tgt.id : 0
  return tgt
}

// Where an ability / grenade lands: the aimed enemy, else the mouse distance (unnormalized aim vector), else ahead.
function aimPoint(p, tgt, inp, def, max) {
  let d = def
  const mag = Math.hypot(+inp.ax || 0, +inp.ay || 0)
  if (tgt) d = dist(p, tgt)
  else if (mag > 2) d = mag
  d = clamp(d, 60, max)
  return { x: inX(p.x + Math.cos(p.a) * d, 20), y: inY(p.y + Math.sin(p.a) * d, 20) }
}

// Per-gun trigger handling: minigun spin-up, plasma charge, grenade drum. Calls fire() when a shot leaves.
function trigger(s, p, tgt, inp, dt) {
  const G = weapons[p.w], fast = 1 - 0.4 * lv(p, 'reload')
  if (p.w === 2) {
    if (inp.shoot) {
      if (!p.spin) ev(s, 'spin', { p: p.i })
      p.spin = Math.min(1, p.spin + dt / (G.spinUp * fast))
    } else p.spin = Math.max(0, p.spin - dt / (lv(p, 'noslow') ? 1.2 : 0.4))
  } else p.spin = 0
  if (p.w === 4 && p.reload > 0 && (p.reload -= dt) <= 0) { p.reload = 0; p.ammo = drumOf(p) }
  if (p.w === 3) {
    const charge = (G.charge + (lv(p, 'overcharge') ? 0.1 : 0)) * fast
    if (p.charge > 0) { if ((p.charge -= dt) <= 0) { p.charge = 0; fire(s, p, tgt, inp) } }
    else if (inp.shoot && p.gun <= 0) { p.charge = charge; p.gun = rateOf(p) + charge }
    return
  }
  if (!inp.shoot || p.gun > 0 || (p.w === 2 && p.spin < 1) || (p.w === 4 && p.ammo <= 0)) return
  fire(s, p, tgt, inp)
}

// Secondary weapon on `alt`: swap its trigger state in, run the same trigger code, swap back.
const SLOT_KEYS = ['gun', 'spin', 'charge', 'ammo', 'reload']
function trigger2(s, p, tgt, inp, dt) {
  if (!(p.w2 >= 0)) return
  p.s2 ||= slot(p.w2)
  const keep = { w: p.w }
  for (const k of SLOT_KEYS) { keep[k] = p[k]; p[k] = p.s2[k] }
  p.w = p.w2; p.sec = true
  p.gun = Math.max(0, p.gun - dt)
  trigger(s, p, tgt, { ...inp, shoot: !!inp.alt }, dt)
  for (const k of SLOT_KEYS) { p.s2[k] = p[k]; p[k] = keep[k] }
  p.w = keep.w; p.sec = false
}

// Upgrade-derived weapon numbers (p.w is the weapon being fired; p.sec while it is the secondary).
const drumOf = p => p.w === 4 ? (lv(p, 'bigdrum') ? 9 : 6) : 0
const rateOf = p => weapons[p.w].rate / ((1 + 0.15 * lv(p, 'rate')) * (lv(p, 'overdrive') ? 1.25 : 1) * (p.adr > 0 ? 1.3 : 1) *
  (lv(p, 'berserk') ? 1.4 : 1) * (p.w === 1 && lv(p, 'hailfire') ? 1.25 : 1) * (p.w === 0 && lv(p, 'magnum') ? 0.9 : 1) *
  (p.sec && lv(p, 'arsenal') ? 1.4 : 1))
const dmgOf = p => (1 + 0.2 * lv(p, 'dmg')) * (lv(p, 'overdrive') ? 1.35 : 1) * (lv(p, 'glass') ? 1.5 : 1) * (lv(p, 'heavyarms') ? 1.3 : 1) *
  (p.w === 3 && lv(p, 'wide') ? 1.2 : 1) * (p.w === 3 && lv(p, 'overcharge') ? 1.35 : 1) * (p.w === 0 && lv(p, 'magnum') ? 1.4 : 1) *
  (p.w === 2 && lv(p, 'shred') ? 1.2 : 1) * (p.w === 5 && lv(p, 'warhead') ? 1.3 : 1) * (p.sec && lv(p, 'arsenal') ? 1.3 : 1) * WEAPON_K[p.w]
const WEAPON_K = [0.75, 1, 0.82, 1.55, 1.35, 1.03]   // per-weapon balance knob
const critOf = p => 0.12 * lv(p, 'crit') + 0.1 * lv(p, 'laser')
const reachOf = p => 1 + 0.1 * lv(p, 'optics') + (p.w === 1 && lv(p, 'longbarrel') ? 0.4 : 0) + (p.w === 4 && lv(p, 'mortar') ? 0.4 : 0)
const aimOf = p => (lv(p, 'laser') ? 0.6 : 1) * (1 - 0.1 * lv(p, 'optics')) * (p.w === 1 && lv(p, 'longbarrel') ? 0.5 : 1)
// Second element: shots alternate between the two elements.
function shotE(p) {
  if (!(p.e2 >= 0)) return p.e
  p.alt ^= 1
  return p.alt ? p.e2 : p.e
}

function fire(s, p, tgt, inp) {
  const G = weapons[p.w], a = p.a, n = 1 + lv(p, 'multi'), e = shotE(p), dm = dmgOf(p) * (1 + 0.5 * (n - 1)) / n, cr = critOf(p)
  const sec = !!p.sec
  if (p.w !== 3) p.gun = rateOf(p)
  p.recoil = 1; p.stats.shots++
  const mx = p.x + Math.cos(a) * (p.r + 12), my = p.y + Math.sin(a) * (p.r + 12)
  ev(s, 'shot', { p: p.i, w: p.w, e, x: Math.round(mx), y: Math.round(my), a: Math.round(a * 100) / 100, sec })
  const fan = k => (k - (n - 1) / 2) * (p.w === 3 ? 0.09 : 0.13)   // extra projectiles fan out
  if (p.w === 3) { for (let k = 0; k < n; k++) beam(s, p, a + fan(k), e, dm, cr); return }
  if (p.w === 4) {
    const pt = aimPoint(p, tgt, inp, 300, G.maxDist * reachOf(p)), d = Math.max(40, dist(p, pt))
    for (let k = 0; k < n; k++) {
      const b = Math.atan2(pt.y - my, pt.x - mx) + fan(k)
      s.bs.push({ id: ++s.uid, x: mx, y: my, dx: Math.cos(b) * G.speed, dy: Math.sin(b) * G.speed, dm, cr, sec,
        w: 4, e, i: p.i, life: d / G.speed, max: d / G.speed, r: G.r, hit: [], bounced: false })
    }
    if (--p.ammo <= 0) { p.reload = G.reload * (1 - 0.3 * lv(p, 'reload')); ev(s, 'reload', { p: p.i, w: 4 }) }
    return
  }
  const life = G.life * reachOf(p)
  for (let k = 0; k < n; k++) {
    const b = a + fan(k) + (rnd(s) - 0.5) * (G.spread || 0) * aimOf(p)
    s.bs.push({ id: ++s.uid, x: mx, y: my, dx: Math.cos(b) * G.speed, dy: Math.sin(b) * G.speed, w: p.w, e, i: p.i, dm, cr, sec,
      life, max: life, r: G.r, hit: [], pierce: (G.pierce || 0) + lv(p, 'pierce') + (p.w === 2 && lv(p, 'shred') ? 1 : 0),
      ric: p.w === 0 && lv(p, 'ricochet') ? 1 : 0 })
  }
  if (G.recoil) { p.kx -= Math.cos(a) * G.recoil; p.ky -= Math.sin(a) * G.recoil }
}

function beam(s, p, a, e, dm, cr) {
  const G = weapons[3], ux = Math.cos(a), uy = Math.sin(a), width = G.width * (lv(p, 'wide') ? 2 : 1), max = G.len * reachOf(p)
  let len = 0
  while (len < max && !solid(p.x + ux * len, p.y + uy * len, 1, AR.walls)) len += 6
  ev(s, 'beam', { p: p.i, e, x: Math.round(p.x), y: Math.round(p.y), tx: Math.round(p.x + ux * len), ty: Math.round(p.y + uy * len) })
  const hit = o => {
    const along = (o.x - p.x) * ux + (o.y - p.y) * uy, perp = Math.abs((o.x - p.x) * uy - (o.y - p.y) * ux)
    return along > 0 && along < len + o.r && perp < o.r + width
  }
  for (const m of s.ms) if (m.hp > 0 && !m.under && hit(m)) {
    const crit = rnd(s) < cr
    strike(s, m, { i: p.i, e, w: 3, dmg: G.dmg * dm * (crit ? 2 : 1), heavy: true, crit, knock: G.knock, a, proc: G.proc, sec: !!p.sec })
  }
  for (const o of s.props) if (o.hp > 0 && hit(o)) hurtBarrel(s, o, G.dmg, p.i)
}

function ability(s, p, tgt, inp) {
  const E = elements[p.e]
  p.cd = p.cdMax = cdOf(p); p.ability = 1
  const pt = aimPoint(p, tgt, inp, 220, 460), R = lv(p, 'bigab') ? 1.4 : 1, D = lv(p, 'bigab') ? 1.5 : 1
  const h = (dmg, m, o) => ({ i: p.i, e: p.e, w: -1, dmg: dmg * D, proc: 0, a: ang(pt, m), ...o })
  const cast = (x, y, r) => ev(s, 'ability', { p: p.i, e: p.e, x: Math.round(x), y: Math.round(y), r })
  switch (p.e) {
    case 0: // frost wave around the caster
      cast(p.x, p.y, 175 * R)
      for (const m of area(s, p.x, p.y, 175 * R)) {
        strike(s, m, { ...h(14, m), a: ang(p, m), knock: 70 })
        if (m.hp > 0) { cc(m, 'frozen', 2.2 * res(m)); m.by.frozen = p.i; m.slow = 3; cancelAttack(s, m) }
      }
      break
    case 1: // fire field
      cast(pt.x, pt.y, 115 * R)
      zone(s, 'fire', pt.x, pt.y, 115 * R, 1, p.i, 5)
      for (const m of area(s, pt.x, pt.y, 115 * R)) {
        strike(s, m, h(10, m))
        if (m.hp > 0) { m.burn = Math.min(3, m.burn + 1); m.burnT = 4; m.by.burn = p.i }
      }
      break
    case 2: { // chain lightning
      cast(p.x, p.y, 380 * R)
      let from = p, seen = new Set()
      for (let hop = 0; hop < 8; hop++) {
        const range = (hop ? 185 : 380) * R, origin = hop ? from : pt
        let best = null, bd = Infinity
        for (const m of s.ms) {
          if (m.hp <= 0 || seen.has(m.id)) continue
          const d = dist(origin, m)
          if (d < bd && dist(from, m) < range) { bd = d; best = m }
        }
        if (!best) break
        seen.add(best.id)
        ev(s, 'arc', { e: 2, x: Math.round(from.x), y: Math.round(from.y), tx: Math.round(best.x), ty: Math.round(best.y) })
        strike(s, best, { ...h(34, best), a: ang(from, best) })
        if (best.hp > 0) { cc(best, 'stun', 1.0 * res(best)); cancelAttack(s, best) }
        from = best
      }
      break
    }
    case 3: // acid pool
      cast(pt.x, pt.y, 125 * R)
      zone(s, 'acid', pt.x, pt.y, 125 * R, 3, p.i, 6)
      for (const m of area(s, pt.x, pt.y, 125 * R)) {
        strike(s, m, h(8, m))
        if (m.hp > 0) { m.acid = Math.max(m.acid, 5); m.by.acid = p.i; m.shield = 0 }
      }
      break
    case 4: // singularity
      cast(pt.x, pt.y, 175 * R)
      zone(s, 'singularity', pt.x, pt.y, 175 * R, 4, p.i, 3.2)
      for (const m of area(s, pt.x, pt.y, 175 * R)) {
        strike(s, m, h(6, m))
        if (m.hp > 0) { m.pull = Math.max(m.pull, 3); m.by.pull = p.i }
      }
      break
    case 5: // crystal explosion: heavy + blast, so it also detonates partner preps
      cast(pt.x, pt.y, 150 * R)
      ev(s, 'boom', { x: Math.round(pt.x), y: Math.round(pt.y), r: 150 * R, e: 5, kind: 'reaction' })
      for (const m of area(s, pt.x, pt.y, 150 * R)) {
        strike(s, m, h(26, m, { heavy: true, blast: true, knock: 140 }))
        if (m.hp > 0) {
          m.crystal = Math.min(3, m.crystal + 2); m.crystalT = 6; m.by.crystal = p.i
          cc(m, 'stun', 0.6 * res(m)); cancelAttack(s, m)
        }
      }
      break
  }
}

function hurtPlayer(s, p, dmg, wid, fx, fy, push) {
  if (p.down || p.off || p.inv > 0) return false
  dmg *= (1 - 0.12 * lv(p, 'armor')) * (lv(p, 'berserk') ? 1.25 : 1)
  p.hp -= dmg; p.inv = 0.45; p.hurt = 1
  const a = Math.atan2(p.y - fy, p.x - fx) || 0
  p.kx = (p.kx || 0) + Math.cos(a) * push; p.ky = (p.ky || 0) + Math.sin(a) * push
  ev(s, 'hurt', { p: p.i, x: Math.round(p.x), y: Math.round(p.y), dmg: Math.round(dmg), warn: wid })
  if (p.hp <= 0) {
    p.hp = 0; p.down = true; p.rev = 0; p.dashing = 0
    ev(s, 'down', { p: p.i, x: Math.round(p.x), y: Math.round(p.y) })
  }
  return true
}

// ───────────────────────── hits, statuses, reactions ─────────────────────────
// h = { i: player (-1 = enemy-caused), e: element (-1 none), w, dmg, heavy, mech, blast, knock, a: travel angle, proc, react }
function strike(s, m, h) {
  if (m.hp <= 0) return
  if (h.mech === undefined) h.mech = !!weapons[h.w]?.mech
  let mult = 1
  if (!h.react) mult = react(s, m, h)
  if (m.hp <= 0) return
  const dealt = hurtEnemy(s, m, h.dmg * mult, h)
  if (h.knock && m.hp > 0) {
    const k = h.knock * 3 / m.mass
    m.kx += Math.cos(h.a) * k; m.ky += Math.sin(h.a) * k
  }
  ev(s, 'hit', { x: Math.round(m.x), y: Math.round(m.y), e: h.e, w: h.w ?? -1, dmg: Math.round(dealt), heavy: !!h.heavy, crit: mult > 1.4 || !!h.crit })
  if (m.hp > 0 && h.e >= 0 && h.proc && !m.res?.e.includes(h.e)) passive(s, m, h.e, h.i, h.proc * (1 + 0.4 * lv(s.ps[h.i], 'mark')))
  if (h.e >= 0 && h.proc) spreadMark(s, m, h.e, h.i)
  if (weapons[h.w]?.shrapnel && h.proc && m.hp > 0) { m.shrapnel = Math.min(5, m.shrapnel + 1); m.shrapT = 5; m.by.shrapnel = h.i }
}

const markOnly = (m, e, i, t) => { m.mk = e; m.mkT = t; m.mkBy = i }
// Element hits splash their mark onto up to 2 unmarked neighbours, so packs light up and the partner can detonate.
function spreadMark(s, m, e, i, R = SPREAD_R) {
  let n = 0
  for (const o of s.ms) {
    if (o === m || o.hp <= 0 || o.mkT > 0 || o.res?.e.includes(e) || Math.abs(o.x - m.x) > R || Math.abs(o.y - m.y) > R || dist(o, m) > R) continue
    markOnly(o, e, i, MARK_T)
    if (++n >= 2) break
  }
}
const SPREAD_R = 90

// Mark logic + reaction. Returns a damage multiplier for the incoming hit.
function react(s, m, h) {
  const A = m.mkT > 0 ? m.mk : -1, B = h.e >= 0 && !m.res?.e.includes(h.e) ? h.e : -1, P = s.ps[h.i]   // immune: no mark, no detonation
  let R = null, by = -1
  if (m.rc <= 0) {
    if (A >= 0 && B >= 0 && A !== B) { R = PAIR_OF[A * 6 + B]; by = m.mkBy }
    else for (const T of TAGS) {
      if (T.shrap ? T.test(h, m) : A === T.a && T.test(h, m)) { R = T; by = T.shrap ? m.by.shrapnel ?? -1 : m.mkBy; break }
    }
  }
  let mult = 1
  if (R) {
    const duo = h.i >= 0 && by >= 0 && by !== h.i
    const team = s.ps.reduce((a, p) => a + lv(p, 'duo'), 0)
    const k = (duo ? DUO_K * (1 + 0.5 * team) : SOLO_K) * (1 + 0.06 * (s.wave - 1)) * (1 + 0.4 * lv(P, 'react')) * (lv(P, 'echo') ? 1.3 : 1) * REACT_K
    const r = (duo ? 1.2 : 1) * (lv(P, 'echo') ? 1.5 : 1)
    m.rc = REACT_LOCK
    s.reacts[R.label] = (s.reacts[R.label] || 0) + 1
    if (duo) s.team++
    if (P) {
      P.stats.reactions++
      if (lv(P, 'adrenaline')) P.adr = 2
      if (lv(P, 'reactheal') && !P.down) P.hp = Math.min(P.maxHp, P.hp + 2)
    }
    ev(s, 'reaction', { x: Math.round(m.x), y: Math.round(m.y), key: R.key, label: R.label, e: R.e, duo, by: h.i })
    const nz = s.zones.length
    mult = R.run(s, m, { ...h, react: true }, k, r) || 1
    for (const z of s.zones.slice(nz)) z.nomark = true   // reaction zones don't mark → no endless loops
    if (TAGS.includes(R)) { m.mk = -1; m.mkT = 0; return mult }   // tag combos consume the mark
  }
  if (B >= 0 && m.hp > 0) {   // same element only refreshes the timer (keeps who marked it → duo credit)
    const T = MARK_T * (1 + 0.5 * lv(P, 'mark'))
    if (A === B) m.mkT = Math.max(m.mkT, T); else markOnly(m, B, h.i, T)
  }
  return mult
}
const SOLO_K = 0.6   // your own mark (second element) reacts a bit weaker than teamwork
const DUO_K = 2   // duo reaction damage bonus (contract says ×1.5; raised so real duos beat same-element pairs)
let REACT_K = 0.9   // global reaction damage knob (balance)

// Up to n nearest enemies hopping from m (m included), arcs drawn, fn applied to each.
function chain(s, m, h, n, range, e, fn) {
  let from = m
  const seen = new Set([m.id])
  fn(m)
  for (let k = 1; k < n; k++) {
    let best = null, bd = range
    for (const o of s.ms) if (o.hp > 0 && !seen.has(o.id)) { const d = dist(o, from); if (d < bd) { bd = d; best = o } }
    if (!best) break
    seen.add(best.id); best.rc = Math.max(best.rc, 0.25)
    ev(s, 'arc', { e, x: Math.round(from.x), y: Math.round(from.y), tx: Math.round(best.x), ty: Math.round(best.y) })
    fn(best)
    from = best
  }
}

// Drag enemies within r toward m by fraction f of the distance. Returns how many moved.
function pullTo(s, m, r, f, fn) {
  let n = 0
  for (const o of area(s, m.x, m.y, r)) {
    if (o !== m && o.type !== 'boss') { slide(o, (m.x - o.x) * f, (m.y - o.y) * f); n++ }
    if (fn) fn(o)
  }
  return n
}

// Reaction area damage. Victims get a short reaction lockout so one blast can't cascade forever.
function burst(s, x, y, r, dmg, h, e, fn) {
  ev(s, 'boom', { x: Math.round(x), y: Math.round(y), r: Math.round(r), e, kind: 'reaction' })
  for (const n of area(s, x, y, r)) {
    n.rc = Math.max(n.rc, 0.25)
    if (fn) fn(n)
    if (dmg) hurtEnemy(s, n, dmg, { i: h.i, e, a: Math.atan2(n.y - y, n.x - x), blast: true })
  }
}

function hurtEnemy(s, m, amt, h) {
  if (m.hp <= 0 || m.under) return 0
  const R = m.res
  if (R) amt *= (h.e >= 0 && R.e.includes(h.e) ? IMMUNE_DMG : 1) * (h.blast ? R.blast : h.mech ? R.mech : 1) * (h.w === 3 ? R.energy : 1)
  amt *= (m.acid > 0 ? 1.3 : 1) * (m.vuln > 0 ? 1.3 : 1) * (m.crystal >= 3 ? 1.25 : 1)
  if (m.armor > 0 && h.a !== undefined && Math.abs(angDiff(m.a, h.a + Math.PI)) < 1.25)
    amt *= 1 - m.armor * (h.blast ? 0.5 : 1)   // frontal armour: go around the tank
  if (m.shield > 0) { const sh = Math.min(m.shield, amt); m.shield -= sh; amt -= sh }
  m.hp -= amt; m.flash = 0.12
  if (s.ps[h.i]) s.ps[h.i].stats.dmg += amt
  if (m.hp <= 0) kill(s, m, h)
  return amt
}

function kill(s, m, h) {
  m.hp = 0; m.st = 'dead'
  if (h.e >= 0 && h.i >= 0) spreadMark(s, m, h.e, h.i, 160)   // the killing element jumps to the pack
  s.kills++
  const P = s.ps[h.i]
  if (P) {
    P.stats.kills++
    if (!P.down && lv(P, 'leech')) P.hp = Math.min(P.maxHp, P.hp + 2 * lv(P, 'leech'))
    P.cd = Math.max(0, P.cd - 0.3 * lv(P, 'killcd') - (h.sec && lv(P, 'combo') ? 1 : 0))
  }
  ev(s, 'kill', { x: Math.round(m.x), y: Math.round(m.y), enemy: m.type, e: h.e ?? -1, elite: m.elite, by: h.i ?? -1,
    a: Math.round((h.a ?? 0) * 100) / 100 })
  s.warn = s.warn.filter(w => w.m !== m.id)
  const split = enemyTypes[m.type].split || affixes[m.af]?.split
  if (split) for (let k = 0; k < split; k++) {   // Dělič / Štěpící: falls apart into bugs
    const a = k / split * TAU + 0.5, x = m.x + Math.cos(a) * (m.r + 8), y = m.y + Math.sin(a) * (m.r + 8)
    if (!solid(x, y, 13)) { const n = spawn(s, 'swarm', false, x, y, -1); if (n) { n.st = 'recover'; n.hp = n.max *= 0.6 } }
  }
  if (m.type === 'bomber' && !m.blown) {  // shot bombers pop harmlessly for players but wreck their friends
    m.blown = true
    explode(s, m.x, m.y, 92, 55, h.i ?? -1, -1, 'bomber', 160, -1, 0)
  }
}

// Element passive: each hit adds `proc` to a per-element meter; full meters apply the status.
function passive(s, m, e, i, proc) {
  m.mt[e] += proc
  switch (e) {
    case 0:
      m.slow = Math.max(m.slow, 1.5)
      if (m.mt[0] >= 1.0) { m.mt[0] = 0; cc(m, 'frozen', 2.2 * res(m)); m.by.frozen = i; cancelAttack(s, m) }
      break
    case 1:
      if (m.mt[1] >= 0.45) { m.mt[1] = 0; m.burn = Math.min(3, m.burn + 1); m.burnT = 4; m.by.burn = i }
      break
    case 2:
      if (m.mt[2] >= 0.6) {
        m.mt[2] = 0
        cc(m, 'stun', 0.15 * res(m))
        let from = m
        const seen = new Set([m.id])
        for (let k = 0; k < 2; k++) {  // two jumps
          const n = s.ms.filter(o => o.hp > 0 && !seen.has(o.id) && dist(o, from) < 135).sort((a, b) => dist(a, from) - dist(b, from))[0]
          if (!n) break
          seen.add(n.id)
          ev(s, 'arc', { e: 2, x: Math.round(from.x), y: Math.round(from.y), tx: Math.round(n.x), ty: Math.round(n.y) })
          strike(s, n, { i, e: 2, w: -1, dmg: 14, a: ang(from, n), proc: 0 })
          from = n
        }
      }
      break
    case 3:
      if (m.mt[3] >= 0.6) { m.mt[3] = 0; m.acid = 4.5; m.by.acid = i; m.shield *= 0.5 }
      break
    case 4: {
      const full = m.mt[4] >= 0.7
      if (full) { m.mt[4] = 0; m.pull = 2.5; m.by.pull = i }
      const tug = (full ? 34 : 10) * Math.min(1, proc * 2 + 0.3)
      for (const n of area(s, m.x, m.y, 130)) {
        if (n === m || n.type === 'boss') continue
        const d = dist(n, m) || 1
        slide(n, (m.x - n.x) / d * Math.min(tug, d - m.r), (m.y - n.y) / d * Math.min(tug, d - m.r))
      }
      break
    }
    case 5:
      if (m.mt[5] >= 0.45) { m.mt[5] = 0; m.crystal = Math.min(3, m.crystal + 1); m.crystalT = 6; m.by.crystal = i }
      break
  }
}

// Crowd control with brief immunity afterwards, so reaction chains can't lock a pack forever.
function cc(m, k, t) {
  if (m.ccI > 0 || t <= 0) return
  m[k] = Math.max(m[k], t)
  if (t >= 0.4) m.ccI = t + CC_IMMUNE
}
const CC_IMMUNE = 1

function cancelAttack(s, m) {
  if (m.type === 'boss' || (m.st !== 'windup' && m.st !== 'attack')) return
  s.warn = s.warn.filter(w => w.m !== m.id)
  m.st = 'recover'; m.stT = 0; m.cd = Math.max(m.cd, 0.8)
}

// Explosion: grenades, rockets, barrels, bombers. Blast tag (+ heavy for barrels and bombers).
function explode(s, x, y, r, dmg, i, e, kind, knock, w, proc, heavy = true, sec = false) {
  ev(s, 'boom', { x: Math.round(x), y: Math.round(y), r: Math.round(r), e, kind })
  for (const m of area(s, x, y, r)) {
    const d = Math.hypot(m.x - x, m.y - y)
    strike(s, m, { i, e, w, dmg: dmg * (1 - 0.4 * Math.min(1, d / r)), heavy, mech: false, blast: true, knock,
      a: Math.atan2(m.y - y, m.x - x), proc, sec })
  }
  for (const o of s.props) if (o.hp > 0 && Math.hypot(o.x - x, o.y - y) < r + o.r) hurtBarrel(s, o, 999, i)
}

// Grenade / rocket detonation incl. the player's blast fill (p.fill). Fills add a SECOND element → instant reactions.
function blastShot(s, b, x, y) {
  const G = weapons[b.w], P = s.ps[b.i], rad = 1 + 0.25 * lv(P, 'blast'), r = G.radius * rad, k = b.dm
  explode(s, x, y, r, (b.w === 4 ? G.dmg : G.blastDmg) * k, b.i, b.e, b.w === 4 ? 'grenade' : 'rocket', G.knock, b.w,
    b.w === 4 ? G.proc : G.proc * 0.5, false, b.sec)
  const f = P?.fill ?? -1, hit = (m, dmg, e) => strike(s, m, { i: b.i, e, w: -1, dmg: dmg * k, proc: 0.3, a: ang({ x, y }, m), sec: b.sec })
  if (f < 0 || f === 7) return
  ev(s, 'fill', { x: Math.round(x), y: Math.round(y), r: Math.round(r), f, e: fills[f].e })
  const near = n => area(s, x, y, r * 2).sort((a, c) => Math.hypot(a.x - x, a.y - y) - Math.hypot(c.x - x, c.y - y)).slice(0, n)
  if (f === 0) for (const m of area(s, x, y, r)) { hit(m, 6, 0); if (m.hp > 0) cc(m, 'frozen', 1 * res(m)) }
  else if (f === 1) zone(s, 'fire', x, y, r * 0.8, 1, b.i, 3)
  else if (f === 2) for (const m of near(4)) {
    ev(s, 'arc', { e: 2, x: Math.round(x), y: Math.round(y), tx: Math.round(m.x), ty: Math.round(m.y) }); hit(m, 14, 2)
  }
  else if (f === 3) zone(s, 'acid', x, y, r * 0.85, 3, b.i, 4)
  else if (f === 4) zone(s, 'singularity', x, y, r, 4, b.i, 1.5)
  else if (f === 5) for (const m of near(6)) hit(m, 12, 5)
  else if (f === 6) for (let j = 0; j < 4; j++) {
    const ca = j * TAU / 4 + 0.6, cx = x + Math.cos(ca) * 75, cy = y + Math.sin(ca) * 75
    explode(s, cx, cy, 55 * rad, 20 * k, b.i, b.e, 'grenade', 80, b.w, 0.2, false, b.sec)
  }
}

function hurtBarrel(s, o, dmg, i) {
  if (o.hp <= 0) return
  o.hp -= dmg
  if (o.hp <= 0) { o.hp = 0; explode(s, o.x, o.y, 125, 75, i, -1, 'barrel', 260, -1, 0) }
}

function zone(s, kind, x, y, r, e, i, t) {
  const z = { id: ++s.uid, x, y, r, e, i, t, max: t, kind, armed: false, tick: 0 }
  s.zones.push(z)
  return z
}

// ───────────────────────── projectiles & zones ─────────────────────────
const statused = m => m.mkT > 0 || m.frozen > 0 || m.burn > 0 || m.acid > 0 || m.pull > 0 || m.crystal > 0 || m.stun > 0 || m.slow > 0

function updateBullets(s, dt) {
  for (const b of s.bs) {
    b.life -= dt
    const G = weapons[b.w], nx = b.x + b.dx * dt, ny = b.y + b.dy * dt
    const P = s.ps[b.i]
    if (b.w === 4) {  // grenade arcs over everything, bounces once where it lands, then explodes
      if (P?.fill === 7 && s.ms.some(m => m.hp > 0 && !m.under && m.st !== 'spawn' && Math.hypot(m.x - nx, m.y - ny) < m.r + b.r + 4)) {
        b.life = 0
        blastShot(s, b, nx, ny)
        continue
      }
      const wall = solid(nx, ny, 3, AR.walls)
      if (wall && !b.bounced) { b.dx = -b.dx * 0.5; b.dy = -b.dy * 0.5; b.bounced = true; b.life = b.max = 0.25 }
      else if (!wall) { b.x = nx; b.y = ny }
      if (b.life <= 0 && !b.bounced) {
        b.bounced = true; b.dx *= 0.4; b.dy *= 0.4; b.life = b.max = 0.25
        ev(s, 'bounce', { x: Math.round(b.x), y: Math.round(b.y), w: 4 })
      } else if (b.life <= 0 || (wall && b.life < 0.25)) {
        b.life = 0
        blastShot(s, b, b.x, b.y)
      }
      continue
    }
    // swept circle vs enemies & barrels along this tick's segment
    const sx = nx - b.x, sy = ny - b.y, L2 = sx * sx + sy * sy || 1
    const hits = []
    for (const o of [...s.ms, ...s.props]) {
      if (o.hp <= 0 || o.under || b.hit.includes(o.id)) continue
      const t = clamp(((o.x - b.x) * sx + (o.y - b.y) * sy) / L2, 0, 1)
      if (Math.hypot(b.x + sx * t - o.x, b.y + sy * t - o.y) < o.r + b.r) hits.push([t, o])
    }
    hits.sort((a, c) => a[0] - c[0])
    const a = Math.atan2(b.dy, b.dx)
    let turned = false
    for (const [, o] of hits) {
      if (o.kind === 'barrel') hurtBarrel(s, o, G.dmg, b.i)
      else {
        const lucky = rnd(s) < b.cr, crit = (b.w === 0 && statused(o)) || lucky   // pistol: crits anything already under an element
        strike(s, o, { i: b.i, e: b.e, w: b.w, dmg: G.dmg * b.dm * (lucky ? 2 : crit ? 1.6 : 1), heavy: !!G.heavy || crit, crit, mech: G.mech,
          knock: G.knock, a, proc: G.proc, sec: b.sec })
      }
      b.hit.push(o.id)
      if (b.ric > 0 && o.kind !== 'barrel') {   // pistol ricochet: turn toward the nearest other enemy
        let best = null, bd = 320
        for (const m of s.ms) if (m.hp > 0 && !b.hit.includes(m.id)) { const d = dist(m, o); if (d < bd) { bd = d; best = m } }
        if (best) {
          const sp = Math.hypot(b.dx, b.dy), ra = ang(o, best)
          b.ric--; b.x = o.x; b.y = o.y; b.dx = Math.cos(ra) * sp; b.dy = Math.sin(ra) * sp; b.life = Math.max(b.life, 0.4)
          turned = true
          break
        }
      }
      if (b.w === 5 || b.pierce-- <= 0) { b.life = 0; break }
    }
    if (turned) continue
    const wall = b.life > 0 && solid(nx, ny, 2, AR.walls)
    if (wall || b.life <= 0) {
      if (b.w === 5) blastShot(s, b, b.x, b.y)
      b.life = 0
    } else {
      b.x = nx; b.y = ny
      if (b.w === 5 && lv(P, 'guided')) {   // naváděné rakety: turn up to ~2.5 rad/s toward the nearest enemy ahead
        let best = null, bd = 380
        for (const m of s.ms) if (m.hp > 0 && !m.under) { const d = dist(m, b); if (d < bd && Math.abs(angDiff(a, ang(b, m))) < 1.2) { bd = d; best = m } }
        if (best) {
          const na = a + clamp(angDiff(a, ang(b, best)), -2.5 * dt, 2.5 * dt), sp = Math.hypot(b.dx, b.dy)
          b.dx = Math.cos(na) * sp; b.dy = Math.sin(na) * sp
        }
      }
    }
  }
  s.bs = s.bs.filter(b => b.life > 0)
}

function updateZones(s, dt) {
  for (const z of s.zones) {
    z.t -= dt
    const pulse = (z.tick -= dt) <= 0
    if (pulse) z.tick = 0.25
    for (const m of area(s, z.x, z.y, z.r)) {
      if (z.kind === 'singularity' && m.type !== 'boss') {
        const d = Math.hypot(z.x - m.x, z.y - m.y) || 1, v = Math.min(d, 170 * dt)
        slide(m, (z.x - m.x) / d * v, (z.y - m.y) / d * v)
        m.pull = Math.max(m.pull, 1); m.by.pull ??= z.i
      }
      if (z.kind === 'acid' || z.kind === 'steam') m.slow = Math.max(m.slow, 0.3)
      if (!pulse) continue
      const h = { i: z.i, e: z.e }
      if (!z.nomark && z.e >= 0) { react(s, m, { ...h, w: -1 }); if (m.hp <= 0) continue }
      if (z.kind === 'fire') {
        hurtEnemy(s, m, 4, h)
        if (rnd(s) < 0.5) { m.burn = Math.min(3, m.burn + 1); m.burnT = 4; m.by.burn ??= z.i }
      } else if (z.kind === 'acid') {
        hurtEnemy(s, m, 2.5, h); m.acid = Math.max(m.acid, 1.5); m.by.acid ??= z.i
      } else if (z.kind === 'steam') hurtEnemy(s, m, 2.5, h)
      else if (z.kind === 'singularity') hurtEnemy(s, m, 1.5, h)
    }
  }
  s.zones = s.zones.filter(z => z.t > 0)
}

function updateEnemyShots(s, dt) {
  for (const b of s.es) {
    b.life -= dt
    b.x += b.dx * dt; b.y += b.dy * dt
    if (solid(b.x, b.y, 2, AR.walls)) { b.life = 0; continue }
    for (const p of s.ps) {
      if (p.down || p.off || Math.hypot(p.x - b.x, p.y - b.y) > p.r + b.r) continue
      hurtPlayer(s, p, b.dmg, b.wid, b.x - b.dx, b.y - b.dy, 140)
      b.life = 0
      break
    }
  }
  s.es = s.es.filter(b => b.life > 0)
}

// ───────────────────────── enemy AI ─────────────────────────
function setSt(m, st) { m.st = st; m.stT = 0 }

// Every dangerous attack starts here: a telegraph of ≥0.45 s that the attack later resolves against.
function windup(s, m, dur, shape, kind) {
  setSt(m, 'windup')
  m.wt = dur; m.wk = kind
  if (!shape) { m.wid = 0; return }
  const w = { id: ++s.uid, shape: 'circle', x: m.x, y: m.y, r: 0, a: m.a, len: 0, width: 0,
    color: m.type === 'boss' ? '#d14bff' : m.type === 'bomber' ? '#ff9b1a' : '#ff3b2f', ...shape, t: dur, max: dur, m: m.id }
  s.warn.push(w)
  m.wid = w.id
  ev(s, 'telegraph', { x: Math.round(w.x), y: Math.round(w.y), kind, enemy: m.type, wid: w.id })
}

export function inWarn(w, p) {
  const dx = p.x - w.x, dy = p.y - w.y
  if (w.shape === 'circle') return Math.hypot(dx, dy) < w.r + p.r * 0.6
  const c = Math.cos(w.a), sn = Math.sin(w.a), along = dx * c + dy * sn, perp = Math.abs(-dx * sn + dy * c)
  if (w.shape === 'line') return along > -p.r && along < w.len + p.r && perp < w.width / 2 + p.r * 0.6
  return Math.hypot(dx, dy) < w.len + p.r && Math.abs(angDiff(w.a, Math.atan2(dy, dx))) < w.width / 2
}

const chill = (m, p) => { const c = enemyTypes[m.type].chill; if (c) p.chill = Math.max(p.chill || 0, c) }   // Mrazivec bite

function resolveWarn(s, m, dmg, push) {
  const w = s.warn.find(w => w.id === m.wid)
  if (!w) return
  for (const p of s.ps) if (!p.down && !p.off && inWarn(w, p) && hurtPlayer(s, p, dmg, w.id, w.x, w.y, push)) chill(m, p)
  s.warn = s.warn.filter(x => x !== w)
}

function dropWarn(s, m) { s.warn = s.warn.filter(w => w.id !== m.wid) }

function shootE(s, m, a, speed, r, dmg, kind, life) {
  const x = m.x + Math.cos(a) * m.r, y = m.y + Math.sin(a) * m.r
  s.es.push({ id: ++s.uid, x, y, dx: Math.cos(a) * speed, dy: Math.sin(a) * speed, r, kind, life, dmg, wid: m.wid })
  ev(s, 'enemyShot', { x: Math.round(x), y: Math.round(y), kind, a: Math.round(a * 100) / 100 })
}

function go(s, m, gx, gy, sp, dt) {
  gx = inX(gx, m.r + 2); gy = inY(gy, m.r + 2)
  // goal inside a crate (surround slot, flank point): slide it back toward us until there is room
  for (let k = 0, d = Math.hypot(gx - m.x, gy - m.y); k < 30 && d > 8 && solid(gx, gy, m.r); k++, d -= 8) {
    gx -= (gx - m.x) / d * 8; gy -= (gy - m.y) / d * 8
  }
  if (Math.hypot(gx - m.x, gy - m.y) < 6) { m.vx = m.vy = 0; return }
  if ((m.nav -= dt) <= 0) { m.dir = chase(m, gx, gy); m.nav = 0.14 + rnd(s) * 0.1 }
  m.vx = Math.cos(m.dir) * sp; m.vy = Math.sin(m.dir) * sp
}
const stop = m => { m.vx = m.vy = 0 }
const speedOf = m => m.speed * (m.slow > 0 ? 0.55 : 1) * (m.crystal >= 3 ? 0.7 : 1)
const los = (a, b) => segClear(a.x, a.y, b.x, b.y, 4, AR.walls)

// Lunge/charge along m.a; hits each player once. Returns true when finished.
function rush(s, m, speed, len, dmg, push, dt) {
  m.vx = Math.cos(m.a) * speed; m.vy = Math.sin(m.a) * speed
  m.trav += speed * dt
  for (const p of s.ps) {
    if (p.down || p.off || m.hitP.includes(p.i) || dist(m, p) > m.r + p.r + 4) continue
    m.hitP.push(p.i)
    if (hurtPlayer(s, p, dmg, m.wid, m.x, m.y, push)) chill(m, p)
  }
  return m.trav >= len || m.bump
}
function startRush(m) { setSt(m, 'attack'); m.trav = 0; m.hitP = []; m.bump = false }

const AI = {
  swarm(s, m, p, dt) {
    const d = dist(m, p)
    if (m.st === 'move') {
      if (m.cd <= 0 && d < m.r + p.r + 18) {
        m.a = ang(m, p); stop(m)
        return windup(s, m, 0.45, { shape: 'circle', x: m.x + Math.cos(m.a) * (m.r + 12), y: m.y + Math.sin(m.a) * (m.r + 12), r: 22 }, 'bite')
      }
      const off = d > 70 ? 44 : 0   // come in from your own slot → they surround instead of queueing
      go(s, m, p.x + Math.cos(m.slot) * off, p.y + Math.sin(m.slot) * off, speedOf(m), dt)
      m.a = m.dir
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) { resolveWarn(s, m, m.dmg, 90); setSt(m, 'recover'); m.cd = 0.9 }
    } else if (m.st === 'recover') { stop(m); if (m.stT > 0.4) setSt(m, 'move') }
  },

  hunter(s, m, p, dt) {
    const d = dist(m, p)
    if (m.st === 'move') {
      if (m.cd <= 0 && d < 250 && d > 50 && los(m, p)) {
        m.a = ang(m, p); stop(m)
        return windup(s, m, 0.55, { shape: 'line', len: 270, width: 2 * m.r + 18 }, 'lunge')
      }
      if (m.stT > 3.5) { m.flank = -m.flank; m.stT = 0 }
      const base = ang(p, m) + m.flank * 1.05, R = d > 300 ? 210 : 160
      go(s, m, p.x + Math.cos(base) * R, p.y + Math.sin(base) * R, speedOf(m), dt)
      m.a = m.dir
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) { dropWarn(s, m); startRush(m) }
    } else if (m.st === 'attack') {
      if (rush(s, m, 640, 270, m.dmg, 220, dt)) { setSt(m, 'recover'); m.cd = 2.4; stop(m) }
    } else if (m.st === 'recover') { stop(m); if (m.stT > 0.8) setSt(m, 'move') }
  },

  tank(s, m, p, dt) {
    const d = dist(m, p), want = ang(m, p)
    if (m.st === 'move') {
      if (m.cd2 <= 0 && d < m.r + p.r + 34) {
        stop(m)
        return windup(s, m, 0.7, { shape: 'circle', r: 88 }, 'slam')
      }
      if (m.cd <= 0 && d < 330 && d > 110 && Math.abs(angDiff(m.a, want)) < 0.35 && los(m, p)) {
        m.a = want; stop(m)
        return windup(s, m, 0.95, { shape: 'line', len: 340, width: 2 * m.r + 12 }, 'charge')
      }
      if ((m.nav -= dt) <= 0) { m.dir = chase(m, p.x, p.y); m.nav = 0.2 }
      const turn = angDiff(m.a, m.dir), max = 1.7 * dt   // slow turret-like turning: flank it
      m.a += clamp(turn, -max, max)
      const sp = speedOf(m) * (Math.abs(turn) > 1 ? 0.3 : 1)
      m.vx = Math.cos(m.a) * sp; m.vy = Math.sin(m.a) * sp
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) {
        if (m.wk === 'slam') { resolveWarn(s, m, m.dmg * 0.85, 300); setSt(m, 'recover'); m.cd2 = 2.6 }
        else { dropWarn(s, m); startRush(m) }
      }
    } else if (m.st === 'attack') {
      if (rush(s, m, 500, 340, m.dmg, 360, dt)) {
        if (m.bump) m.stun = 1.1   // rammed a wall: dazed, free hits
        setSt(m, 'recover'); m.cd = 4.5; stop(m)
      }
    } else if (m.st === 'recover') { stop(m); if (m.stT > 0.8) setSt(m, 'move') }
  },

  trumpet(s, m, p, dt) {
    const d = dist(m, p), A = ang(m, p), see = los(m, p)
    if (m.st === 'move') {
      m.a = A
      if (m.cd <= 0 && see && d < 440) {
        stop(m)
        m.cd = m.elite ? 2.4 : 3.2
        if (d < 160) return windup(s, m, 0.75, { shape: 'circle', r: 150 }, 'ring')
        return windup(s, m, 0.85, { shape: 'cone', len: 420, width: 0.75 }, 'sonic')
      }
      if (m.stT > 2.5 || m.bump) { m.flank = -m.flank; m.stT = 0 }
      if (d < 230) go(s, m, m.x - Math.cos(A) * 120, m.y - Math.sin(A) * 120, speedOf(m), dt)
      else if (d > 360 || !see) go(s, m, p.x, p.y, speedOf(m), dt)
      else go(s, m, m.x + Math.cos(A + m.flank * 1.57) * 80, m.y + Math.sin(A + m.flank * 1.57) * 80, speedOf(m) * 0.7, dt)
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) {
        if (m.wk === 'ring') resolveWarn(s, m, m.dmg * 1.2, 320)
        else {
          for (let k = -2; k <= 2; k++) shootE(s, m, m.a + k * 0.15, 360, 10, m.dmg, 'sonic', 420 / 360)
          dropWarn(s, m)
        }
        setSt(m, 'recover')
      }
    } else if (m.st === 'recover') { stop(m); if (m.stT > 0.5) setSt(m, 'move') }
  },

  bomber(s, m, p, dt) {
    const d = dist(m, p)
    if (m.st === 'move') {
      if (d < 80) { stop(m); return windup(s, m, 0.85, { shape: 'circle', r: 92 }, 'fuse') }
      const A = ang(p, m) + Math.PI / 2, wob = Math.sin(s.time * 3 + m.slot) * 40
      go(s, m, p.x + Math.cos(A) * wob, p.y + Math.sin(A) * wob, speedOf(m), dt)
      m.a = m.dir
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) {
        resolveWarn(s, m, m.dmg, 380)
        m.blown = true
        explode(s, m.x, m.y, 92, 50, -1, -1, 'bomber', 160, -1, 0)
        if (m.hp > 0) kill(s, m, { i: -1, e: -1 })
      }
    } else { stop(m); if (m.stT > 0.4) setSt(m, 'move') }
  },

  medic(s, m, p, dt) {
    const d = dist(m, p)
    if (m.st === 'move') {
      if (m.cd <= 0) { stop(m); return windup(s, m, 0.5, null, 'heal') }
      const allies = s.ms.filter(n => n !== m && n.hp > 0 && n.type !== 'medic' && dist(n, m) < 450)
      if (d < 210 || !allies.length) go(s, m, m.x - Math.cos(ang(m, p)) * 140, m.y - Math.sin(ang(m, p)) * 140, speedOf(m) * 1.2, dt)
      else {
        const cx = allies.reduce((a, n) => a + n.x, 0) / allies.length, cy = allies.reduce((a, n) => a + n.y, 0) / allies.length
        const A = Math.atan2(cy - p.y, cx - p.x)   // stand behind the pack, away from the player
        go(s, m, cx + Math.cos(A) * 70, cy + Math.sin(A) * 70, speedOf(m), dt)
      }
      m.a = m.dir
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) {
        for (const n of area(s, m.x, m.y, 170)) {
          n.hp = Math.min(n.max, n.hp + n.max * 0.18)
          n.shield = Math.min(n.max * 0.4, n.shield + 20)
        }
        ev(s, 'heal', { x: Math.round(m.x), y: Math.round(m.y), r: 170 })
        m.cd = 2.8
        setSt(m, 'recover')
      }
    } else { stop(m); if (m.stT > 0.4) setSt(m, 'move') }
  },

  // Plivač: keeps ~380 away, lobs acid at where you stand (circle telegraph), then repositions.
  spitter(s, m, p, dt) {
    const d = dist(m, p), A = ang(m, p)
    if (m.st === 'move') {
      m.a = A
      if (m.cd <= 0 && d < 560 && los(m, p)) {
        stop(m); m.cd = m.elite ? 2.4 : 3.2
        ev(s, 'enemyShot', { x: Math.round(m.x), y: Math.round(m.y), kind: 'spit', a: Math.round(A * 100) / 100 })
        return windup(s, m, 1.0, { shape: 'circle', x: p.x, y: p.y, r: 72 }, 'lob')
      }
      if (m.stT > 2.5 || m.bump) { m.flank = -m.flank; m.stT = 0 }
      if (d < 300) go(s, m, m.x - Math.cos(A) * 140, m.y - Math.sin(A) * 140, speedOf(m), dt)
      else if (d > 500 || !los(m, p)) go(s, m, p.x, p.y, speedOf(m), dt)
      else go(s, m, m.x + Math.cos(A + m.flank * 1.57) * 80, m.y + Math.sin(A + m.flank * 1.57) * 80, speedOf(m) * 0.7, dt)
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) { resolveWarn(s, m, m.dmg, 120); setSt(m, 'recover') }
    } else { stop(m); if (m.stT > 0.5) setSt(m, 'move') }
  },

  // Zahrabanec: digs in (untargetable), tunnels to you, surfaces with a telegraphed bite, stays up a while.
  burrower(s, m, p, dt) {
    if (m.st === 'move') {
      if (!m.under && m.stT > 1.6) { m.under = true; m.mk = -1; m.mkT = 0; ev(s, 'burrow', { x: Math.round(m.x), y: Math.round(m.y), id: m.id }) }
      if (m.under) {
        go(s, m, p.x, p.y, speedOf(m), dt); m.a = m.dir
        if (dist(m, p) < 64) {
          m.under = false; stop(m)
          ev(s, 'surface', { x: Math.round(m.x), y: Math.round(m.y), id: m.id })
          return windup(s, m, 0.6, { shape: 'circle', r: 60 }, 'pop')
        }
      } else { go(s, m, p.x, p.y, speedOf(m) * 0.35, dt); m.a = m.dir }
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT >= m.wt) { resolveWarn(s, m, m.dmg, 200); setSt(m, 'recover') }
    } else { stop(m); if (m.stT > 0.9) setSt(m, 'move') }
  },

  boss(s, m, p, dt) {
    const frac = m.hp / m.max, ph = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3
    if (ph > m.phase && m.st !== 'attack') {
      m.phase = ph
      dropWarn(s, m); stop(m)
      windup(s, m, 1.3, null, 'roar')
      m.speed *= 1.18
      ev(s, 'bossPhase', { phase: ph })
      summon(s, m, ph === 2 ? rep('swarm', 6) : [...rep('bomber', 3), ...rep('hunter', 2)])
      return
    }
    const d = dist(m, p), A = ang(m, p), PAT = [, ['spit', 'spit', 'brood'], ['charge', 'spit', 'stomp', 'brood'],
      ['spiral', 'charge', 'stomp', 'spit', 'brood']][m.phase]
    if (m.st === 'move') {
      m.a = A
      if (m.cd <= 0) {
        stop(m)
        const pat = PAT[m.pat++ % PAT.length]
        if (pat === 'spit') return windup(s, m, 0.75, { shape: 'cone', len: 480, width: 0.8 }, 'spit')
        if (pat === 'charge') return windup(s, m, 0.9, { shape: 'line', len: 440, width: 2 * m.r + 20 }, 'charge')
        if (pat === 'stomp') return windup(s, m, 0.95, { shape: 'circle', r: 190 }, 'stomp')
        if (pat === 'spiral') return windup(s, m, 0.65, { shape: 'circle', r: 80 }, 'spiral')
        return windup(s, m, 0.6, null, 'brood')
      }
      if (d > 240) go(s, m, p.x, p.y, speedOf(m), dt)
      else go(s, m, p.x + Math.cos(A + Math.PI + 0.9 * m.flank) * 230, p.y + Math.sin(A + Math.PI + 0.9 * m.flank) * 230, speedOf(m), dt)
    } else if (m.st === 'windup') {
      stop(m)
      if (m.stT < m.wt) return
      const k = m.wk
      if (k === 'spit') {
        const n = m.phase === 1 ? 3 : 5
        for (let j = 0; j < n; j++) shootE(s, m, m.a + (j / (n - 1) - 0.5) * 0.7, 420, 11, m.dmg, 'spit', 480 / 420)
        dropWarn(s, m)
      } else if (k === 'charge') { dropWarn(s, m); return startRush(m) }
      else if (k === 'stomp') resolveWarn(s, m, m.dmg * 1.4, 420)
      else if (k === 'spiral') {
        for (let j = 0; j < 18; j++) shootE(s, m, m.a + j * TAU / 18, 240, 10, m.dmg * 0.8, 'boss', 2.6)
        dropWarn(s, m)
      } else if (k === 'brood') summon(s, m, m.phase === 1 ? rep('swarm', 4) : m.phase === 2 ? [...rep('swarm', 3), ...rep('hunter', 2)] : [...rep('bomber', 2), ...rep('swarm', 3)])
      setSt(m, 'recover')
      if (k !== 'roar') m.cd = [0, 1.8, 1.4, 1.05][m.phase]
    } else if (m.st === 'attack') {
      if (rush(s, m, 560, 440, m.dmg * 1.7, 420, dt)) { setSt(m, 'recover'); stop(m); m.cd = [0, 1.8, 1.4, 1.05][m.phase] }
    } else { stop(m); if (m.stT > 0.5) setSt(m, 'move') }
  },
}

function summon(s, m, list) {
  list.forEach((type, k) => {
    const a = k / list.length * TAU, x = inX(m.x + Math.cos(a) * (m.r + 24), 30), y = inY(m.y + Math.sin(a) * (m.r + 24), 30)
    if (!solid(x, y, 16)) spawn(s, type, false, x, y, -1)
  })
}

function pickTarget(s, m, live) {
  if (live.length === 1) return live[0]
  const [a, b] = live, cur = s.ps[m.tgt]
  if (m.type === 'hunter') {   // hunters go for whoever has fewer enemies on them
    const pick = s.chasers[a.i] <= s.chasers[b.i] ? a : b
    if (dist(m, pick) < 1.8 * dist(m, pick === a ? b : a)) return pick
  }
  const near = dist(m, a) < dist(m, b) ? a : b
  if (cur && live.includes(cur) && dist(m, cur) < 1.3 * dist(m, near)) return cur
  return near
}

function updateEnemies(s, dt) {
  const live = s.ps.filter(p => !p.down && !p.off)
  s.chasers = s.ps.map(p => s.ms.filter(m => m.tgt === p.i).length)
  for (const m of s.ms) {
    if (m.hp <= 0) continue
    m.stT += dt
    for (const k of ['frozen', 'slow', 'acid', 'pull', 'stun', 'vuln', 'rc', 'flash', 'cd', 'cd2', 'mkT', 'ccI'])
      if (m[k] > 0) m[k] = Math.max(0, m[k] - dt)
    if (m.mkT <= 0) m.mk = -1
    for (let e = 0; e < 6; e++) if (m.mt[e] > 0) m.mt[e] = Math.max(0, m.mt[e] - dt * 0.25)
    let dot = 0
    if (m.burn > 0) { dot += 4 * m.burn; if ((m.burnT -= dt) <= 0) m.burn = 0 }
    if (m.acid > 0) dot += 3
    if (m.crystal > 0 && (m.crystalT -= dt) <= 0) m.crystal = 0
    if (m.shrapnel > 0 && (m.shrapT -= dt) <= 0) m.shrapnel = 0
    const regen = affixes[m.af]?.regen
    if (regen) m.hp = Math.min(m.max, m.hp + m.max * regen * dt)
    if (dot) hurtEnemy(s, m, dot * dt, { i: m.burn > 0 ? m.by.burn ?? -1 : m.by.acid ?? -1, e: -1 })
    if (m.hp <= 0) continue
    if (m.st === 'spawn') { stop(m); if (m.stT >= 0.7) setSt(m, 'move'); continue }
    if (m.frozen > 0 || m.stun > 0) { stop(m); continue }
    if (!live.length) { stop(m); continue }
    const p = pickTarget(s, m, live)
    m.tgt = p.i
    AI[enemyTypes[m.type].ai || m.type](s, m, p, dt)
  }
  // integrate, then keep bodies apart
  for (const m of s.ms) {
    if (m.hp <= 0) continue
    const hold = m.frozen > 0 || m.stun > 0 || m.st === 'spawn' ? 0 : 1
    m.bump = slide(m, (m.vx * hold + m.kx) * dt, (m.vy * hold + m.ky) * dt)
    const dec = Math.exp(-8 * dt)
    m.kx *= dec; m.ky *= dec
  }
  const ms = s.ms   // ponytail: O(n²) separation, fine for ≤80 bodies; spatial hash if the cap grows
  for (let a = 0; a < ms.length; a++) {
    const A = ms[a]
    if (A.hp <= 0) continue
    for (let b = a + 1; b < ms.length; b++) {
      const B = ms[b], min = (A.r + B.r) * 0.85, dx = B.x - A.x, dy = B.y - A.y
      if (B.hp <= 0 || Math.abs(dx) > min || Math.abs(dy) > min) continue
      const d = Math.hypot(dx, dy) || 0.01
      if (d >= min) continue
      const push = (min - d) * 0.5, wa = B.mass / (A.mass + B.mass)
      slide(A, -dx / d * push * wa, -dy / d * push * wa)
      slide(B, dx / d * push * (1 - wa), dy / d * push * (1 - wa))
    }
    for (const p of live) {
      const d = dist(A, p) || 0.01, min = A.r + p.r
      if (d < min) slide(A, (A.x - p.x) / d * (min - d), (A.y - p.y) / d * (min - d))
    }
  }
}

function revive(s, p, frac) {
  p.down = false; p.hp = p.maxHp * frac; p.inv = 2   // frac 0: the wave-clear heal follows; p.rev = 0
  if (p.phx === 2) p.phx = 0
  ev(s, 'revive', { p: p.i, x: Math.round(p.x), y: Math.round(p.y) })
}

// ───────────────────────── tick ─────────────────────────
export function tick(s, inputs, dt) {
  if (s.phase === 'over' || s.phase === 'start') return s
  use(s)
  s.clock += dt
  for (const p of s.ps) {
    p.inv = Math.max(0, p.inv - dt); p.gun = Math.max(0, p.gun - dt); p.cd = Math.max(0, p.cd - dt)
    p.chill = Math.max(0, (p.chill || 0) - dt); p.adr = Math.max(0, (p.adr || 0) - dt)
    p.recoil = Math.max(0, p.recoil - dt * 6); p.hurt = Math.max(0, p.hurt - dt * 3); p.ability = Math.max(0, p.ability - dt * 2)
  }
  if (s.phase === 'break') {
    s.rest -= dt
    for (const p of s.ps) {
      const inp = inputs?.[p.i] || {}
      movePlayer(s, p, inp, dt)
      if (!p.down && !p.off) aim(s, p, inp)
    }
    const present = s.ps.filter(p => !p.off)
    if (present.length && present.every(p => p.picked)) s.rest = Math.min(s.rest, 1.5)
    if (s.rest <= 0) {   // time's up: whoever hasn't picked gets their first card
      for (const p of s.ps) if (!p.picked && s.offers?.[p.i]?.length) pick(s, p.i, s.offers[p.i][0])
      next(s)
    }
    return s
  }
  s.time += dt
  director(s, dt)
  for (const p of s.ps) {
    const inp = inputs?.[p.i] || {}
    movePlayer(s, p, inp, dt)
    if (p.down || p.off) continue
    const tgt = aim(s, p, inp)
    if (inp.act && p.cd <= 0) ability(s, p, tgt, inp)
    trigger(s, p, tgt, inp, dt)
    trigger2(s, p, tgt, inp, dt)
    for (const q of s.ps) {
      if (q === p || !q.down || q.off || q.phx === 2) continue
      const medic = lv(p, 'medic'), range = REVIVE_RANGE * (medic ? 1.6 : 1)
      if ((inp.rev && dist(p, q) < range) || (lv(p, 'aura') && dist(p, q) < 160)) {
        q.rev += dt * (medic ? 2 : 1)
        if (q.rev >= REVIVE_TIME) revive(s, q, 0.35)
      } else q.rev = Math.max(0, q.rev - dt * 2)
    }
  }
  for (const p of s.ps) {   // Fénix: once per wave, stand back up alone after 2 s
    if (!p.down || p.off || p.phx === 1 || !lv(p, 'phoenix')) continue
    p.phx = 2; p.rev += dt * REVIVE_TIME / 2
    if (p.rev >= REVIVE_TIME) { revive(s, p, 0.5); p.phx = 1 }
  }
  updateBullets(s, dt)
  updateZones(s, dt)
  updateEnemies(s, dt)
  updateEnemyShots(s, dt)
  for (const w of s.warn) w.t = Math.max(0, w.t - dt)
  s.warn = s.warn.filter(w => s.ms.some(m => m.id === w.m && m.hp > 0))
  s.props = s.props.filter(o => o.hp > 0)
  s.ms = s.ms.filter(m => m.hp > 0)
  const boss = s.ms.find(m => m.type === 'boss')
  s.boss = boss ? { hp: boss.hp, max: boss.max, phase: boss.phase, name: enemyTypes.boss.name } : null

  if (s.ps.some(p => !p.off) && s.ps.every(p => (p.down && p.phx !== 2) || p.off)) {
    s.phase = 'over'
    ev(s, 'over', {})
  } else if (!s.queue.length && !s.ms.length) {
    s.phase = 'break'; s.rest = BREAK_TIME
    s.bs = []; s.es = []; s.warn = []; s.zones = []
    const feast = s.ps.reduce((a, p) => a + lv(p, 'feast'), 0)
    for (const p of s.ps) {
      if (p.down) revive(s, p, 0)
      p.hp = Math.min(p.maxHp, p.hp + p.maxHp * (0.35 + 0.2 * feast))
    }
    makeOffers(s)
    ev(s, 'clear', {})
  }
  return s
}

// ───────────────────────── snapshots ─────────────────────────
// Online snapshots must stay ≤ 3000 bytes of JSON. Enemies, bullets and enemy shots are fixed-width
// base64 strings; everything else is small int arrays. Priority order fills the budget: players, boss,
// enemies (winding up / nearest to players first), warns, zones, enemy shots, bullets.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64I = Object.fromEntries([...B64].map((c, i) => [c, i]))
const pk = (v, n) => { v = Math.max(0, Math.round(v)); let o = ''; for (let k = 0; k < n; k++) { o = B64[v & 63] + o; v >>= 6 } return o }
const up = (str, at, n) => { let v = 0; for (let k = 0; k < n; k++) v = v * 64 + B64I[str[at + k]]; return v }
const A64 = a => ((a / TAU) * 64 % 64 + 64) % 64        // angle → 0..63
const UA = v => v / 64 * TAU
const PHASES = ['fight', 'break', 'over', 'start'], STATES = ['spawn', 'move', 'windup', 'attack', 'recover', 'dead']
const ZONES = ['fire', 'acid', 'singularity', 'steam', 'mine'], SHAPES = ['circle', 'line', 'cone'], SHOTS = ['sonic', 'spit', 'boss']
const C = v => Math.round(v * 100), D = v => Math.round(v * 10), R = Math.round
export const SNAP_MAX = 3000

function packEnemy(m) {
  const flags = (m.frozen > 0) | (m.slow > 0) << 1 | (m.acid > 0) << 2 | (m.pull > 0) << 4 |
    (m.stun > 0) << 5 | (m.flash > 0) << 6 | (m.shield > 0) << 7 | (m.armor > 0) << 8 | m.burn << 9 | (m.crystal & 3) << 11 |
    (m.vuln > 0) << 13 | m.shrapnel << 14 | (m.under ? 1 : 0) << 17
  const mk = m.mkT > 0 && m.mk >= 0 ? (m.mk + 1) * 8 + Math.min(7, Math.ceil(m.mkT)) : 0
  return pk(m.id % 262144, 3) + pk(TYPES.indexOf(m.type) * 2 + (m.elite ? 1 : 0), 1) + pk(m.x, 2) + pk(m.y, 2) +
    pk(A64(m.a), 1) + pk(m.hp / m.max * 63, 1) + pk(STATES.indexOf(m.st) * 8 + Math.min(7, Math.floor(m.stT * 4)), 1) + pk(flags, 3) + pk(mk, 1) + pk((m.af ?? -1) + 1, 1)
}

export function encode(s) {
  const o = {
    v: 5, mp: s.map, ph: PHASES.indexOf(s.phase), wv: s.wave, t: D(s.time), ck: D(s.clock), rs: D(s.rest), lf: s.left, k: s.kills, tm: s.team,
    rc: RULES.map(r => s.reacts[r.label] || 0),
    bo: s.boss ? [R(s.boss.hp), R(s.boss.max), s.boss.phase] : 0,
    p: s.ps.map(p => [R(p.x), R(p.y), C(p.a), R(p.vx), R(p.vy), p.w, p.e, R(p.hp), D(p.inv), D(p.cd), p.cdMax, D(p.gun), D(p.dash),
      C(p.dashing), +p.down, C(p.rev), +p.off, D(p.recoil), D(p.hurt), C(p.step % TAU), D(p.ability),
      R(p.stats.dmg), p.stats.kills, p.stats.shots, p.stats.reactions, C(p.spin), C(p.charge), p.ammo, D(p.reload),
      R(p.maxHp), p.e2, +!!p.picked, Object.entries(p.up).map(([id, n]) => pk(+id, 1) + pk(n, 1)).join(''),
      p.w2 ?? -1, p.fill ?? -1, p.s2?.ammo ?? 0, D(p.s2?.reload ?? 0), D(p.chill || 0), C(p.s2?.charge ?? 0),
      C(p.dashing > 0 ? Math.atan2(p.ddy || 0, p.ddx || 0) : 0)]),
    l: s.links.flat().map(id => id % 262144),
    o: s.props.map(b => [b.id % 4096, R(b.x), R(b.y)]),
  }
  if (s.phase === 'break' && s.offers) { o.of = s.offers; o.rr = s.rerolls }
  let left = SNAP_MAX - JSON.stringify(o).length - 60   // reserve for the keys below
  const near = m => Math.min(...s.ps.map(p => dist(p, m)))
  const ms = s.ms.slice().sort((a, b) => (b.type === 'boss') - (a.type === 'boss') ||
    (b.st === 'windup' || b.st === 'attack') - (a.st === 'windup' || a.st === 'attack') || near(a) - near(b))
  const take = (list, size, fn) => {
    const n = Math.max(0, Math.min(list.length, Math.floor(left / size)))
    left -= n * size
    return list.slice(0, n).map(fn).join('')
  }
  o.m = take(ms, 16, packEnemy)
  o.w = []
  for (const w of s.warn) {
    const row = [w.id % 4096, SHAPES.indexOf(w.shape), R(w.x), R(w.y), R(w.r), C(w.a), R(w.len), C(w.width), D(w.t), D(w.max), w.m % 262144]
    const n = JSON.stringify(row).length + 1
    if (n > left) break
    left -= n; o.w.push(row)
  }
  o.z = []
  for (const z of s.zones) {
    const row = [z.id % 4096, R(z.x), R(z.y), R(z.r), z.e, z.i, D(z.t), D(z.max), ZONES.indexOf(z.kind), +z.armed]
    const n = JSON.stringify(row).length + 1
    if (n > left) break
    left -= n; o.z.push(row)
  }
  o.q = take(s.es, 8, b => pk(b.id % 4096, 2) + pk(b.x, 2) + pk(b.y, 2) + pk(A64(Math.atan2(b.dy, b.dx)), 1) + pk(SHOTS.indexOf(b.kind) * 16 + Math.min(15, b.r), 1))
  o.b = take(s.bs, 9, b => pk(b.id % 4096, 2) + pk(b.x, 2) + pk(b.y, 2) + pk(A64(Math.atan2(b.dy, b.dx)), 1) +
    pk(b.w * 6 + b.e, 1) + pk(b.i * 32 + Math.min(31, b.life / (b.max || 1) * 31), 1))
  return o
}

function unpackUp(str) {
  const u = {}
  for (let k = 0; k + 1 < str.length; k += 2) u[up(str, k, 1)] = up(str, k + 1, 1)
  return u
}

export function decode(o) {
  const s = {
    phase: PHASES[o.ph], map: o.mp ?? 0, wave: o.wv, time: o.t / 10, clock: o.ck / 10, rest: o.rs / 10, left: o.lf, kills: o.k, team: o.tm,
    reacts: {}, ev: [], offers: o.of || null, rerolls: o.rr || null, blocks: arena(o.mp ?? 0).blocks,
    boss: o.bo ? { hp: o.bo[0], max: o.bo[1], phase: o.bo[2], name: enemyTypes.boss.name } : null,
  }
  RULES.forEach((r, k) => { if (o.rc[k]) s.reacts[r.label] = o.rc[k] })
  s.ps = o.p.map((a, i) => ({
    i, x: a[0], y: a[1], r: 16, a: a[2] / 100, vx: a[3], vy: a[4], w: a[5], e: a[6], hp: a[7],
    inv: a[8] / 10, cd: a[9] / 10, cdMax: a[10], gun: a[11] / 10, dash: a[12] / 10, dashing: a[13] / 100,
    down: !!a[14], rev: a[15] / 100, off: !!a[16], recoil: a[17] / 10, hurt: a[18] / 10, step: a[19] / 100, ability: a[20] / 10,
    stats: { dmg: a[21], kills: a[22], shots: a[23], reactions: a[24] },
    spin: a[25] / 100, charge: a[26] / 100, ammo: a[27], reload: a[28] / 10,
    maxHp: a[29] ?? 100, e2: a[30] ?? -1, picked: !!a[31], up: unpackUp(a[32] || ''),
    w2: a[33] ?? -1, fill: a[34] ?? -1, s2: a[33] >= 0 ? { gun: 0, spin: 0, ammo: a[35], reload: a[36] / 10, charge: a[37] / 100 } : null,
    chill: (a[38] || 0) / 10, ddx: Math.cos((a[39] || 0) / 100), ddy: Math.sin((a[39] || 0) / 100),
  }))
  for (const p of s.ps) p.view = viewOf(p)
  s.picked = s.ps.map(p => p.picked)
  s.ms = []
  for (let k = 0; k < o.m.length; k += 16) {
    const str = o.m, ti = up(str, k + 3, 1), type = TYPES[ti >> 1], elite = !!(ti & 1), T = enemyTypes[type]
    const f = up(str, k + 11, 3), sb = up(str, k + 10, 1), max = s.boss && type === 'boss' ? s.boss.max : 100
    s.ms.push({
      id: up(str, k, 3), type, elite, x: up(str, k + 4, 2), y: up(str, k + 6, 2), r: T.r * (elite ? 1.18 : 1),
      a: UA(up(str, k + 8, 1)), hp: type === 'boss' && s.boss ? s.boss.hp : up(str, k + 9, 1) / 63 * 100, max,
      st: STATES[sb >> 3], stT: (sb & 7) / 4,
      frozen: f & 1, slow: f >> 1 & 1, acid: f >> 2 & 1, shrapnel: f >> 14 & 7, pull: f >> 4 & 1, stun: f >> 5 & 1,
      flash: (f >> 6 & 1) * 0.1, shield: f >> 7 & 1, armor: (f >> 8 & 1) * (T.armor || 0), burn: f >> 9 & 3, crystal: f >> 11 & 3,
      vuln: f >> 13 & 1, mk: (up(str, k + 14, 1) >> 3) - 1, mkT: up(str, k + 14, 1) & 7,
      under: !!(f >> 17 & 1), af: up(str, k + 15, 1) - 1,
    })
    s.ms.at(-1).res = resOf(type, s.ms.at(-1).af)
  }
  s.bs = []
  for (let k = 0; k < o.b.length; k += 9) {
    const str = o.b, we = up(str, k + 7, 1), il = up(str, k + 8, 1), w = (we / 6) | 0, a = UA(up(str, k + 6, 1))
    const sp = weapons[w].speed || 0, max = weapons[w].life || 0.75
    s.bs.push({ id: up(str, k, 2), x: up(str, k + 2, 2), y: up(str, k + 4, 2), dx: Math.cos(a) * sp, dy: Math.sin(a) * sp,
      w, e: we % 6, i: il >> 5, life: (il & 31) / 31 * max, max })
  }
  s.es = []
  for (let k = 0; k < o.q.length; k += 8) {
    const str = o.q, kr = up(str, k + 7, 1), a = UA(up(str, k + 6, 1)), kind = SHOTS[kr >> 4]
    const sp = kind === 'boss' ? 240 : kind === 'spit' ? 420 : 360
    s.es.push({ id: up(str, k, 2), x: up(str, k + 2, 2), y: up(str, k + 4, 2), dx: Math.cos(a) * sp, dy: Math.sin(a) * sp, r: kr & 15, kind, life: 1 })
  }
  s.zones = o.z.map(a => ({ id: a[0], x: a[1], y: a[2], r: a[3], e: a[4], i: a[5], t: a[6] / 10, max: a[7] / 10, kind: ZONES[a[8]], armed: !!a[9] }))
  s.warn = o.w.map(a => ({ id: a[0], shape: SHAPES[a[1]], x: a[2], y: a[3], r: a[4], a: a[5] / 100, len: a[6], width: a[7] / 100,
    t: a[8] / 10, max: a[9] / 10, m: a[10], color: '#ff3b2f' }))
  for (const w of s.warn) {
    const m = s.ms.find(m => m.id === w.m)
    if (m?.type === 'boss') w.color = '#d14bff'
    else if (m?.type === 'bomber') w.color = '#ff9b1a'
  }
  s.props = o.o.map(a => ({ id: a[0], kind: 'barrel', x: a[1], y: a[2], r: 14, hp: 30 }))
  s.links = []
  for (let k = 0; k + 1 < o.l.length; k += 2) s.links.push([o.l[k], o.l[k + 1]])
  return s
}
