// Static UI data: icons, control layouts, fallback reaction table. No logic beyond small helpers.

const paths = {
  host: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  join: 'M11 4h9v16h-9M3 9h6V6l6 6-6 6v-3H3Z',
  local: 'M6 6h12q4 0 5 12-1 4-6-2H7q-5 6-6 2Q2 6 6 6ZM6 11h4m-2-2v4m7-1h.1m2.8-2h.1',
  help: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M9 9q0-3 3-3c4 0 4 5 1 6l-1 2m0 3v.1',
  gear: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
  full: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  sound: 'M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8m3-11q6 7 0 14',
  mute: 'M3 9h4l5-5v16l-5-5H3ZM16 9l6 6m0-6-6 6',
  close: 'M5 5l14 14m0-14L5 19',
  back: 'M15 4 7 12l8 8',
  next: 'M9 4l8 8-8 8',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3ZM9 3v15m6-12v15',
  copy: 'M9 8h12v13H9zM5 16H3V3h11v2',
  share: 'M4 12v8h16v-8M12 3v12M7 8l5-5 5 5',
  pause: 'M7 5v14m10-14v14',
  check: 'M4 12l5 5L20 6',
  w0: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  w1: 'M3 6h12v8H3ZM16 10h6M5 15l-1 6h5l1-6m0-5h1',
  w2: 'M2 13l9-4v6l-9-2Zm13-5 5-4m-5 8h7m-7 4 5 4',
  w3: 'M2 18 18 2m-9 20L22 9M6 18 21 3',
  w4: 'M3 17q0-7 9-7t9 7H3Zm9-11V2M5 7 3 4m16 3 2-3',
  w5: 'M13 6a8 8 0 1 0 5 5l2-3-4-4ZM19 4l2-2',
  e0: 'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3',
  e1: 'M12 2C11 9 2 11 6 18q6 8 12 0 4-5-1-10l-2 4Q16 6 12 2Z',
  e2: 'M14 2 4 14h7l-1 8 10-13h-7Z',
  e3: 'M12 2Q4 12 5 16a7 7 0 0 0 14 0q1-4-7-14ZM9 15l2 3',
  e4: 'M21 13a9 9 0 1 1-9-10c10 0 10 15 1 15-7 0-7-10-1-10 4 0 4 6 0 5',
  e5: 'M12 2 3 9l9 13 9-13ZM3 9h18m-9-7L9 9l3 13 3-13Z',
  kbd: 'M2 6h20v12H2ZM6 10h.1M10 10h.1M14 10h.1M18 10h.1M7 14h10',
  mouse: 'M12 2a6 6 0 0 0-6 6v8a6 6 0 0 0 12 0V8a6 6 0 0 0-6-6M12 6v4',
  pad: 'M6 6h12q4 0 5 12-1 4-6-2H7q-5 6-6 2Q2 6 6 6ZM6 11h4m-2-2v4m7-1h.1m2.8-2h.1',
  touch: 'M9 11V4a2 2 0 0 1 4 0v6l5 1q3 1 2 4l-2 7H10l-5-7q0-3 4-2',
  // upgrade glyphs (engine upgrade.icon → path; unknown keys fall back by kind, see upIconKey)
  dmg: 'M12 2l2.5 6.5L21 9l-5 4.5 1.5 7L12 17l-5.5 3.5L8 13.5 3 9l6.5-.5Z',
  rate: 'M3 5l8 7-8 7M13 5l8 7-8 7',
  pierce: 'M2 12h18M15 6l6 6-6 6M8 7v10',
  multi: 'M3 12h12M3 6l12 3M3 18l12-3M18 8v8',
  blast: 'M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5 19 19M5 19l3.5-3.5M15.5 8.5 19 5',
  reload: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  crit: 'M12 2v6M12 16v6M2 12h6M16 12h6M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  range: 'M3 12h18M3 12l4-4M3 12l4 4M21 12l-4-4M21 12l-4 4',
  hp: 'M12 21C5 15 2 12 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 4-3 7-10 13Z',
  dash: 'M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7',
  speed: 'M2 12h6M4 7h6M4 17h6M12 5l7 7-7 7',
  leech: 'M12 2Q5 11 5 15a7 7 0 0 0 14 0q0-4-7-13ZM9 15h6m-3-3v6',
  ricochet: 'M2 18 10 6l4 8 8-10M18 4h4v4',
  noslow: 'M4 14h4l2-6h4l2 6h4M6 18h12M12 4v4',
  wide: 'M2 9h20M2 15h20M2 12h20',
  sticky: 'M12 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M9 17l-1 4m4-4v4m3-4 1 4',
  cluster: 'M12 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6M5 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6m14 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  mark: 'M12 2 4 6v6c0 5 4 9 8 10 4-1 8-5 8-10V6Zm0 6v6m-3-3h6',
  bigab: 'M12 2v4m0 12v4M2 12h4m12 0h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
  react: 'M8 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12m8 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12M18 2l-2 4h3l-2 4',
  duo: 'M7 12a5 5 0 1 0 0 .1M17 12a5 5 0 1 0 0 .1M12 8v8',
  feast: 'M4 11h16q0 8-8 8t-8-8ZM8 7q0-3 2-3M12 7q0-3 2-3M16 7q0-3 2-3',
  aura: 'M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6m-5 8q0-5 5-5t5 5M5 4q7-4 14 0',
  overdrive: 'M13 2 5 13h6l-2 9 10-13h-6l2-7ZM3 6l2 2m16-2-2 2',
  phoenix: 'M12 21q-8-4-8-12 3 3 5 3-2-5 3-10 5 5 3 10 2 0 5-3 0 8-8 12Z',
  echo: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M6 6a9 9 0 0 0 0 12M18 6a9 9 0 0 1 0 12M3 3a13 13 0 0 0 0 18M21 3a13 13 0 0 1 0 18',
  revive: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z',
  team: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6m8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6M2 20q0-6 6-6t6 6m-2-6q2-1 4-1 6 0 6 7',
  cd: 'M6 2h12M6 22h12M7 2q0 6 5 10 5-4 5-10M7 22q0-6 5-10 5 4 5 10',
  power: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18m0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 4v2',
  combo: 'M8 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12m8 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12',
  // v4 augments
  optics: 'M2 12q10-10 20 0-10 10-20 0ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  laser: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 1v6m0 10v6M1 12h6m10 0h6',
  magnum: 'M3 8h15l2 3h-6v3l-3 5H7l2-5H3Z',
  charge: 'M7 2h10l-4 7h5L8 22l2-9H6Z',
  ammo: 'M6 21V9l2-5 2 5v12Zm8 0V9l2-5 2 5v12Z',
  guided: 'M4 20 20 4M14 4h6v6M7 13l4 4',
  armor: 'M12 2 4 5v7c0 5 4 9 8 10 4-1 8-5 8-10V5Z',
  adrenaline: 'M2 12h5l2-6 4 12 2-6h7',
  dashmark: 'M3 8h9M3 12h12M3 16h9M17 7l5 5-5 5',
  reactheal: 'M8 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12m10 6v8m-4-4h8',
  killcd: 'M12 3a9 9 0 1 0 9 9M12 7v5l3 3M17 3l4 4',
  glass: 'M7 3h10l-2 8a3 3 0 0 1-6 0ZM12 14v6m-4 1h8M10 6l3 3',
  berserk: 'M4 4l6 7-6 2 7 7M20 4l-6 7 6 2-7 7',
  heavy: 'M4 20h16l-3-10H7ZM9 10a3 3 0 1 1 6 0',
  arsenal: 'M2 8h11l2 3M2 14h14l3 3M5 8v3m0 3v3',
  w2: 'M2 9h12l2 3M2 15h12l2 3',
  fill: 'M8 3h8v3l3 5v9H5v-9l3-5ZM5 13h14',
  enemy: 'M12 5a6 6 0 0 0-6 6v4h12v-4a6 6 0 0 0-6-6M9 11h.1m5.9 0h.1M6 15l-3 4m15-4 3 4M9 5 7 2m8 3 2-3',
  shield: 'M12 2 4 5v7c0 5 4 9 8 10 4-1 8-5 8-10V5Z',
  immune: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M6 6l12 12',
  reroll: 'M20 7H8a4 4 0 0 0 0 8M16 3l4 4-4 4M4 17h12a4 4 0 0 0 0-8M8 21l-4-4 4-4',
}
export const hasIcon = n => n in paths
export const icon = n => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[n] || ''}"/></svg>`

// Device ids: kbm (WASD + mouse), kl (left keyboard), kr (right keyboard), pad0..pad3, touch, any (merged).
export const deviceName = d =>
  d === 'kbm' ? 'Myš + klávesnice' : d === 'kl' ? 'Klávesnice vlevo' : d === 'kr' ? 'Klávesnice vpravo'
  : d === 'touch' ? 'Dotyková obrazovka' : d?.startsWith('pad') ? 'Ovladač ' + (+d.slice(3) + 1) : 'Tvoje zařízení'
export const deviceIcon = d => d === 'kbm' ? 'mouse' : d === 'touch' ? 'touch' : d?.startsWith('pad') ? 'pad' : 'kbd'

// One-line control hints per device (shown in lobby / HUD help).
export const deviceHint = {
  kbm: 'WASD pohyb · myš míří · LTM střelba · G / kolečko druhá zbraň · PTM / Q schopnost · Shift úskok · E oživit',
  kl: 'WASD pohyb · F střelba · T druhá zbraň · G schopnost · Mezerník úskok · R oživit',
  kr: 'Šipky pohyb · K střelba · U druhá zbraň · L schopnost · J / pravý Shift úskok · O oživit',
  pad: 'Levá páčka pohyb · pravá páčka míří a střílí · RT střelba · LB / Y druhá zbraň · LT / A schopnost · B / RB úskok · X oživit',
  touch: 'Levý palec pohyb · pravý palec míří a střílí · tlačítka schopnost, druhá zbraň, úskok, oživit',
  any: 'WASD pohyb · myš míří · LTM střelba · G / kolečko druhá zbraň · PTM / Q schopnost · Shift úskok · E oživit (funguje i ovladač)',
}
export const hintFor = d => deviceHint[d?.startsWith('pad') ? 'pad' : d] || deviceHint.any

export const helpRows = [
  ['Myš + klávesnice', 'WASD', 'Myš', 'Levé tlačítko', 'G / kolečko', 'Pravé tlačítko / Q', 'Shift / Mezerník', 'E', 'X'],
  ['Klávesnice vlevo', 'WASD', 'automaticky', 'F', 'T', 'G', 'Mezerník', 'R', 'X'],
  ['Klávesnice vpravo', 'Šipky', 'automaticky', 'K', 'U', 'L', 'J / pravý Shift', 'O', 'I'],
  ['Ovladač', 'Levá páčka', 'Pravá páčka', 'RT nebo pravá páčka', 'LB / Y', 'LT / A', 'B / RB', 'X', 'Y'],
  ['Dotyk', 'Levý palec', 'Pravý palec', 'pravý palec', 'tlačítko', 'tlačítko', 'tlačítko', 'tlačítko', 'tlačítko'],
]

export const fmtTime = sec => { sec = Math.max(0, Math.floor(sec || 0)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') }
export const fmtNum = n => Math.round(n || 0).toLocaleString('cs-CZ')
export const esc = t => String(t ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
