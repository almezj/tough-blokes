// Arena maps. All ten paintings share one layout, so one collision set serves every theme.
// World is 1280×720; the 2000×1125 paintings are drawn scaled by 0.64 to cover it exactly.
export const maps = [
  { key: 'space',  name: 'Vesmírná stanice', img: './maps/space.jpg',  tint: '#7fb8ff' },
  { key: 'desert', name: 'Poušť',            img: './maps/desert.jpg', tint: '#ffc36b' },
  { key: 'beach',  name: 'Pláž',             img: './maps/beach.jpg',  tint: '#ffe3a0' },
  { key: 'jungle', name: 'Džungle',          img: './maps/jungle.jpg', tint: '#9fe07a' },
  { key: 'forest', name: 'Les',              img: './maps/forest.jpg', tint: '#c8d98a' },
  { key: 'snow',   name: 'Zamrzlé pláně',    img: './maps/snow.jpg',   tint: '#cfeaff', open: ['cornerTL', 'bow'] },
  { key: 'city',   name: 'Zničené město',    img: './maps/city.jpg',   tint: '#e0b78a' },
  { key: 'office', name: 'Kancelář',         img: './maps/office.jpg', tint: '#d9e4f2' },
  { key: 'square', name: 'Staré náměstí',    img: './maps/square.jpg', tint: '#ffd9a8', open: ['rocks', 'stub'] },
  { key: 'west',   name: 'Divoký západ',     img: './maps/west.jpg',   tint: '#ffad6b' },
]

// [x, y, w, h, low, name?]: low=1 blocks walking but not shots (water, fountain, planters).
// A named block is skipped on maps whose painting has open ground there (maps[i].open).
export const layout = {
  bounds: [60, 55, 1160, 625],
  blocks: [
    // painted edges (cliffs, rocks, water, buildings) that intrude into the bounds
    [60, 55, 105, 62, 0, 'cornerTL'], [60, 117, 45, 208, 0],              // top-left corner, left cliff
    [1080, 55, 140, 95, 0], [1180, 150, 40, 175, 0],          // top-right corner, right cliff
    [990, 55, 90, 45, 0, 'bow'],                                     // beach shipwreck bow
    [60, 440, 40, 120, 0], [60, 560, 115, 120, 0],            // bottom-left canyon
    [1180, 430, 40, 150, 0], [1100, 600, 120, 80, 0],         // bottom-right cliff
    // top band
    [364, 55, 24, 82, 0],                                     // pillar
    [405, 58, 98, 42, 0],                                     // stones by pillar
    [830, 60, 160, 72, 0],                                    // wreck / scrap heap
    // left side
    [188, 155, 102, 62, 0, 'rocks'],                                   // rock pile
    [105, 240, 48, 24, 0, 'stub'],                                    // wall stub (crate is inside left cliff)
    // pond / fountain / reactor / well (low)
    [378, 210, 226, 168, 1], [305, 262, 73, 72, 1],
    // centre-top L wall
    [800, 183, 18, 140, 0], [738, 196, 62, 26, 0], [818, 296, 62, 24, 0],
    // right L wall with crates
    [930, 190, 122, 24, 0], [1038, 214, 16, 118, 0], [972, 214, 66, 50, 0],
    [1132, 196, 66, 58, 0],                                   // broken cart
    // bottom-left L wall
    [222, 405, 18, 122, 0], [240, 497, 92, 28, 0], [198, 508, 30, 36, 0],
    // bottom-centre wall with crates
    [436, 486, 104, 24, 0], [480, 510, 60, 66, 0], [540, 486, 34, 92, 0],
    // centre-right rock pile
    [728, 425, 212, 72, 0], [868, 392, 72, 33, 0],
    // right-bottom L wall
    [1060, 476, 18, 98, 0], [976, 550, 84, 26, 0], [1026, 510, 34, 40, 0],
    [1128, 458, 80, 32, 0],                                   // far-right stub
    // bottom band
    [258, 610, 245, 70, 0],                                   // junk pile
    [768, 625, 76, 55, 0], [843, 590, 28, 90, 0],             // crates + pillar
  ],
  gates: [
    { x: 645, y: 70,  side: 'top' },
    { x: 645, y: 668, side: 'bottom' },
    { x: 78,  y: 382, side: 'left' },
    { x: 1202, y: 382, side: 'right' },
  ],
  barrels: [{ x: 1066, y: 268 }, { x: 1090, y: 286 }, { x: 778, y: 512 }, { x: 802, y: 512 }],
  spawns: [{ x: 600, y: 410 }, { x: 690, y: 410 }],
}

// Collision blocks for one map: the shared layout minus the blocks its painting doesn't have.
export const blocksFor = i => layout.blocks.filter(b => !b[5] || !maps[i]?.open?.includes(b[5]))
