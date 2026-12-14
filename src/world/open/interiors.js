import * as THREE from 'three';
import { Bucket } from './bucket.js';
import { makeRng } from './rng.js';

// Rooms behind the doors of the open city. Like the door cuts of the PSX era, a room is not
// carved into its building: it is built on demand in a pocket far below the map, the player
// fades through black into it and back out to the street. Everything here is deterministic
// from the door, so a shop is the same shop every visit.

export const POCKET_DEPTH = 400; // metres below the street

const C = {
  white: [0.92, 0.9, 0.86], counter: [0.55, 0.36, 0.22], darkWood: [0.36, 0.24, 0.16], metal: [0.62, 0.64, 0.66],
  darkMetal: [0.3, 0.31, 0.33], red: [0.72, 0.2, 0.16], vinyl: [0.62, 0.16, 0.14], black: [0.12, 0.12, 0.13],
  green: [0.3, 0.5, 0.3], cream: [0.9, 0.84, 0.7], blue: [0.24, 0.36, 0.56], sofa: [0.42, 0.5, 0.36],
  hay: [0.78, 0.66, 0.32], crate: [0.64, 0.48, 0.28], oil: [0.18, 0.42, 0.66], amber: [0.88, 0.62, 0.18],
};
const WALL_TINT = {
  diner: [1.0, 0.92, 0.86], grocery: [0.92, 1.0, 0.94], pharmacy: [0.94, 0.98, 1.0], laundry: [0.9, 0.96, 1.0],
  hardware: [1.0, 0.96, 0.86], barber: [0.86, 0.94, 1.0], bar: [0.62, 0.5, 0.46], video: [0.74, 0.7, 0.9],
  books: [0.96, 0.9, 0.8], cafe: [1.0, 0.94, 0.84], home: [0.96, 0.92, 0.84], lobby: [0.9, 0.9, 0.88],
  station: [0.94, 0.96, 0.92], warehouse: [0.78, 0.8, 0.82], barn: [0.68, 0.5, 0.36], garage: [0.8, 0.82, 0.8],
};
const GOODS = {
  grocery: [[0.85, 0.2, 0.15], [0.95, 0.8, 0.2], [0.3, 0.6, 0.25], [0.9, 0.9, 0.85], [0.9, 0.5, 0.15]],
  pharmacy: [[0.95, 0.95, 0.95], [0.4, 0.6, 0.9], [0.9, 0.4, 0.5], [0.5, 0.8, 0.6]],
  hardware: [[0.85, 0.5, 0.1], [0.35, 0.35, 0.38], [0.7, 0.15, 0.1], [0.2, 0.35, 0.6], [0.8, 0.75, 0.3]],
  video: [[0.12, 0.12, 0.14], [0.8, 0.2, 0.2], [0.2, 0.3, 0.7], [0.9, 0.8, 0.2]],
  books: [[0.55, 0.15, 0.12], [0.18, 0.3, 0.5], [0.25, 0.45, 0.25], [0.8, 0.7, 0.5], [0.3, 0.2, 0.15]],
  station: [[0.9, 0.2, 0.16], [0.2, 0.5, 0.85], [0.95, 0.8, 0.18], [0.25, 0.65, 0.3], [0.92, 0.92, 0.9]],
};

const KEEPER_META = {
  station: { role: 'ATTENDANT', service: 'repair', line: 'ATTENDANT: TANK TOPPED & ENGINE SERVICED.' },
  garage: { role: 'MECHANIC', service: 'repair', line: 'MECHANIC: CHASSIS TUNED & RADIATOR PATCHED.' },
  warehouse: { role: 'FOREMAN', service: 'repair', line: 'FOREMAN: SPARE PARTS FITTED. GOOD TO ROLL.' },
  barn: { role: 'FARMHAND', service: 'chat', line: 'FARMHAND: WATCH THE DIRT ROADS AFTER RAIN.' },
  diner: { role: 'COOK', service: 'chat', line: 'COOK: FRESH COFFEE ON THE COUNTER.' },
  cafe: { role: 'BARISTA', service: 'chat', line: 'BARISTA: QUIET DAY OUT ON THE AVENUE.' },
  bar: { role: 'BARTENDER', service: 'chat', line: 'BARTENDER: LONG DRIVE? STAY DRY IN HERE.' },
  barber: { role: 'BARBER', service: 'chat', line: 'BARBER: TAKE A SEAT, NO WAIT TODAY.' },
  lobby: { role: 'RECEPTION', service: 'chat', line: 'RECEPTION: ALL FLOORS CLEAR TODAY.' },
  default: { role: 'CLERK', service: 'chat', line: 'CLERK: WELCOME IN. TAKE A LOOK AROUND.' },
};

/**
 * Build the room behind a door.
 * @param {any} door a door from streetscape() (x, z, nx, nz, use, shop, building)
 * @param {any} mats open-world materials
 */
export function buildInterior(door, mats, groundY) {
  const b = door.building, rng = makeRng((door.id * 2654435761) >>> 0);
  const kind = door.use === 'shop' ? door.shop.type
    : door.use === 'station' ? 'station'
      : door.use === 'warehouse' ? 'warehouse'
        : door.use === 'barn' ? 'barn'
          : door.use === 'garage' ? 'garage'
            : door.use === 'home' && b.kind === 'house' ? 'home'
              : 'lobby';
  const isLarge = kind === 'warehouse' || kind === 'barn';
  const W = kind === 'garage'
    ? Math.max(2.6, Math.min(4.2, (b.hx || 2.8) + 0.8))
    : Math.max(3.2, Math.min(isLarge ? 8.5 : 7.5, (b.hx || 5) - 0.4));
  const D = kind === 'garage'
    ? Math.max(3.4, Math.min(5.2, (b.hz || 3.4) + 0.6))
    : Math.max(3.2, Math.min(isLarge ? 7.8 : 7.0, (b.hz || 5) - 0.4));
  const H = isLarge ? 4.2 : kind === 'lobby' || kind === 'station' ? 3.5 : 3.0;
  const floorY = groundY - POCKET_DEPTH;
  const group = new THREE.Group();
  group.name = 'interior';
  // local frame: the door in the +Z wall facing out (+Z), x across the room
  const yaw = Math.atan2(door.nx, door.nz); // turns local +Z onto the door's outward normal
  const ox = door.x - door.nx * D, oz = door.z - door.nz * D; // room centre, so the door sits in its wall
  group.position.set(ox, floorY, oz);
  group.rotation.y = yaw;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const toWorld = (x, z) => ({ x: ox + x * cs + z * sn, z: oz - x * sn + z * cs });

  const floor = new Bucket(), walls = new Bucket(), stuff = new Bucket(), glow = new Bucket(), win = new Bucket(), dr = new Bucket();
  const colliders = [];
  const solid = (x, z, hx, hz, h, label = 'furniture') => {
    const p = toWorld(x, z);
    colliders.push({ cx: p.x, cz: p.z, cy: floorY + h / 2, hy: h / 2, hx, hz, yaw, solid: true, label });
  };
  const box = (x, z, y0, y1, hx, hz, col, block = true) => { stuff.box(x, z, y0, y1, hx, hz, 0, col); if (block) solid(x, z, hx, hz, y1); };

  // shell: floor, ceiling, four walls facing in (closed box, zero sky leak)
  const fm = (kind === 'home' || kind === 'barn') ? 'wood'
    : (kind === 'lobby' || kind === 'bar' || kind === 'video') ? 'carpet'
      : 'tile';
  floor.face([-W, 0, -D], [W, 0, -D], [W, 0, D], [-W, 0, D], [0, 1, 0], [0.76, 0.74, 0.7], W / 1.5, D / 1.5);
  glow.face([-W, H, -D], [W, H, -D], [W, H, D], [-W, H, D], [0, -1, 0], [0.46, 0.45, 0.42]); // ceiling
  const tint = (WALL_TINT[kind] || WALL_TINT.home).map((c) => c * 0.88);
  const wall = (a, b2, n) => walls.face([a[0], 0, a[1]], [b2[0], 0, b2[1]], [b2[0], H, b2[1]], [a[0], H, a[1]], n, tint, Math.hypot(b2[0] - a[0], b2[1] - a[1]) / 2.4, H / 2.4);
  wall([-W, -D], [W, -D], [0, 0, 1]);
  wall([-W, D], [W, D], [0, 0, -1]);
  wall([-W, -D], [-W, D], [1, 0, 0]);
  wall([W, -D], [W, D], [-1, 0, 0]);
  for (const [x, z, hx, hz] of [[0, -D - 0.2, W, 0.2], [0, D + 0.2, W, 0.2], [-W - 0.2, 0, 0.2, D], [W + 0.2, 0, 0.2, D]]) solid(x, z, hx, hz, H, 'wall');

  // ceiling light fixtures
  for (let x = -W + 2; x <= W - 2; x += 4) for (let z = -D + 2; z <= D - 2; z += 4) {
    glow.face([x - 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z + 0.25], [x - 0.5, H - 0.02, z + 0.25], [0, -1, 0], [1, 0.98, 0.9]);
  }
  if (kind !== 'home' && kind !== 'warehouse' && kind !== 'barn' && kind !== 'garage') {
    for (const sg of [-1, 1]) {
      const x0 = sg * 1.4, x1 = sg * (W - 0.4);
      if (Math.abs(x1) - Math.abs(x0) > 0.8) win.face([x0, 0.6, D - 0.02], [x1, 0.6, D - 0.02], [x1, 2.6, D - 0.02], [x0, 2.6, D - 0.02], [0, 0, -1], [1, 1, 1]);
    }
  } else if (kind === 'home') {
    for (const sg of [-1, 1]) {
      const x0 = sg * 1.8, x1 = sg * 3.0;
      if (W > 3.4) win.face([x0, 1.0, D - 0.02], [x1, 1.0, D - 0.02], [x1, 2.2, D - 0.02], [x0, 2.2, D - 0.02], [0, 0, -1], [1, 1, 1]);
    }
  }

  // the way out
  const dw = kind === 'home' ? 0.5 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 1.1 : 0.9;
  const dh = kind === 'home' ? 2.1 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 2.6 : 2.5;
  dr.face([dw, 0, D - 0.03], [-dw, 0, D - 0.03], [-dw, dh, D - 0.03], [dw, dh, D - 0.03], [0, 0, -1], [1, 1, 1]);
  stuff.box(0, D - 0.4, 0.002, 0.012, dw + 0.3, 0.4, 0, [0.3, 0.26, 0.22]); // doormat

  let keeper = null;
  const goods = GOODS[kind];
  const shelfRow = (x, z, hx, hz, h, alongX) => {
    box(x, z, 0, h, hx, hz, C.darkMetal, false);
    solid(x, z, hx + 0.12, hz + 0.12, h);
    if (!goods) return;
    for (let lv = 0.35; lv < h - 0.2; lv += 0.45) {
      const n = Math.floor((alongX ? hx : hz) * 2 / 0.22);
      for (let k = 0; k < n; k++) {
        if (rng() < 0.12) continue;
        const t = -1 + (k + 0.5) / n * 2, col = goods[Math.floor(rng() * goods.length)], ih = 0.14 + rng() * 0.16;
        for (const sd of [-1, 1]) {
          const px = alongX ? x + t * hx * 0.95 : x + sd * (hx + 0.06), pz = alongX ? z + sd * (hz + 0.06) : z + t * hz * 0.95;
          stuff.box(px, pz, lv, lv + ih, alongX ? 0.08 : 0.05, alongX ? 0.05 : 0.08, 0, col);
        }
      }
      stuff.box(x, z, lv - 0.03, lv, hx + 0.12, hz + 0.12, 0, C.metal);
    }
  };
  const chair = (x, z, col, face) => {
    stuff.box(x, z, 0, 0.45, 0.2, 0.2, 0, C.darkWood); stuff.box(x, z, 0.42, 0.48, 0.22, 0.22, 0, col);
    stuff.box(x + Math.sin(face) * 0.2, z + Math.cos(face) * 0.2, 0.48, 0.95, Math.abs(Math.cos(face)) * 0.22 + 0.03, Math.abs(Math.sin(face)) * 0.22 + 0.03, 0, col);
    solid(x, z, 0.22, 0.22, 0.9);
  };
  const table = (x, z, r, top) => { stuff.prism(x, z, 0, 0.72, 0.06, 6, C.darkMetal); stuff.prism(x, z, 0.72, 0.76, r, 8, top || C.white); solid(x, z, r * 0.8, r * 0.8, 0.76); };

  if (goods) {
    // a counter by the door with the till, aisles of shelving down the room (shops & service stations)
    const cx = -W + 1.3, cz = D - 2.0;
    box(cx, cz, 0, 1.0, 0.9, 0.45, kind === 'station' ? C.red : C.counter);
    stuff.box(cx, cz, 1.0, 1.25, 0.25, 0.2, 0, C.darkMetal);
    glow.face([cx - 0.18, 1.12, cz + 0.205], [cx + 0.18, 1.12, cz + 0.205], [cx + 0.18, 1.22, cz + 0.205], [cx - 0.18, 1.22, cz + 0.205], [0, 0, 1], [0.4, 1, 0.5]);
    keeper = { x: cx - 0.2, z: cz - 0.9, yaw: Math.PI, look: door.id * 3 + 1 };
    const rows = Math.max(1, Math.floor((2 * W - 3.4) / 2.4));
    for (let r = 0; r < rows; r++) {
      const x = -W + 3.4 + r * 2.4;
      if (x > W - 1.2) break;
      shelfRow(x, -0.8, 0.32, Math.max(0.8, D * 0.5), 1.75, false);
    }
    shelfRow(0, -D + 0.4, W - 0.6, 0.3, 2.1, true);
    if (kind === 'grocery' || kind === 'station') for (let z = -D + 1.6; z < D - 2.6; z += 1.3) { // fridges down the right wall
      box(W - 0.45, z, 0, 2.0, 0.42, 0.6, C.white);
      glow.face([W - 0.88, 0.2, z - 0.55], [W - 0.88, 0.2, z + 0.55], [W - 0.88, 1.85, z + 0.55], [W - 0.88, 1.85, z - 0.55], [-1, 0, 0], [0.7, 0.9, 1]);
    }
    if (kind === 'station') {
      // tire rack & oil drums near back-left corner
      for (let t = 0; t < 3; t++) stuff.prism(-W + 0.65, -D + 1.4 + t * 0.85, 0, 0.72, 0.32, 8, C.black);
      solid(-W + 0.65, -D + 2.25, 0.4, 1.2, 0.75);
    }
  } else if (kind === 'warehouse') {
    // industrial storage warehouse: pallet racks, wooden crates, oil drums, foreman desk
    const deskX = -W + 1.4, deskZ = D - 2.1;
    box(deskX, deskZ, 0, 0.85, 0.85, 0.45, C.darkMetal);
    glow.face([deskX - 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 1.25, deskZ + 0.1], [deskX - 0.22, 1.25, deskZ + 0.1], [0, 0, 1], [0.35, 0.9, 0.6]);
    keeper = { x: deskX - 0.15, z: deskZ - 0.85, yaw: Math.PI, look: door.id * 3 + 2 };
    // back cargo racks
    for (let x = -W + 1.6; x <= W - 1.6; x += 2.8) {
      box(x, -D + 0.75, 0, 2.8, 1.1, 0.55, C.darkMetal);
      stuff.box(x - 0.4, -D + 0.75, 0.1, 1.1, 0.45, 0.45, 0, C.crate);
      stuff.box(x + 0.45, -D + 0.75, 1.4, 2.3, 0.45, 0.45, 0, C.crate);
    }
    // central crate stacks (keep spawn at x=0, z=D-1.1 clear)
    for (const sx of [-W + 1.4, W - 1.5]) {
      for (let z = -D + 2.8; z < D - 2.8; z += 2.2) {
        box(sx, z, 0, 1.05, 0.55, 0.55, C.crate);
        if (rng() < 0.65) stuff.box(sx + 0.05, z, 1.05, 1.9, 0.46, 0.46, 0, C.crate);
      }
    }
    // oil drums along right front wall
    for (let k = 0; k < 3; k++) {
      const dz = D - 2.2 - k * 0.9;
      if (dz > -D + 1.2) {
        stuff.prism(W - 0.7, dz, 0, 0.95, 0.3, 8, k === 1 ? C.red : C.oil);
        solid(W - 0.7, dz, 0.32, 0.32, 0.95);
      }
    }
  } else if (kind === 'barn') {
    // rural barn: timber support columns, hay bales, feed bins, workbench & farmhand
    for (const sx of [-W + 1.6, W - 1.6]) {
      for (let z = -D + 1.8; z <= D - 2.4; z += 3.0) {
        box(sx, z, 0, H, 0.16, 0.16, C.darkWood);
      }
    }
    // hay bales stacked left & back
    for (let z = -D + 1.2; z < D - 2.6; z += 1.6) {
      box(-W + 0.75, z, 0, 0.75, 0.55, 0.65, C.hay);
      if (rng() < 0.7) stuff.box(-W + 0.75, z, 0.75, 1.45, 0.5, 0.6, 0, C.hay);
    }
    box(0, -D + 0.85, 0, 0.9, Math.min(2.6, W - 2.2), 0.6, C.hay);
    // workbench & feed bin on the right
    box(W - 0.75, -D + 2.2, 0, 0.9, 0.5, 1.2, C.darkWood);
    stuff.box(W - 0.75, -D + 2.2, 0.9, 1.15, 0.3, 0.5, 0, C.red); // toolbox
    keeper = { x: W - 1.8, z: -D + 2.2, yaw: Math.PI / 2, look: door.id * 3 + 3 };
  } else if (kind === 'garage') {
    // residential / service garage: back workbench, tool chest, tire stack, oil cans, mechanic
    box(0, -D + 0.55, 0, 0.92, Math.min(2.0, W - 0.6), 0.42, C.darkWood);
    stuff.box(-0.6, -D + 0.55, 0.92, 1.25, 0.32, 0.22, 0, C.red); // toolbox
    box(-W + 0.5, -D + 1.6, 0, 1.5, 0.35, 0.5, C.red); // rolling tool cabinet
    // spare tire stack on right
    for (let t = 0; t < 3; t++) stuff.prism(W - 0.55, -D + 1.5, t * 0.26, (t + 1) * 0.26, 0.34, 8, C.black);
    solid(W - 0.55, -D + 1.5, 0.36, 0.36, 0.8);
    // wall shelf on right
    box(W - 0.38, 0.2, 0, 1.6, 0.28, 0.85, C.darkMetal);
    keeper = { x: -0.2, z: -D + 1.45, yaw: Math.PI, look: door.id * 3 + 4 };
  } else if (kind === 'diner' || kind === 'cafe' || kind === 'bar') {
    // the counter along the back with stools, tables in the front
    const cz = -D + 1.85;
    box(0, cz, 0, 1.05, W - 1.2, 0.4, kind === 'bar' ? C.darkWood : C.cream, false);
    stuff.box(0, cz, 1.05, 1.1, W - 1.1, 0.48, 0, kind === 'bar' ? C.counter : C.red);
    solid(0, cz, W - 1.1, 0.48, 1.1);
    for (let x = -W + 1.8; x < W - 1.4; x += 1.1) { stuff.prism(x, cz + 0.95, 0, 0.7, 0.05, 5, C.metal); stuff.prism(x, cz + 0.95, 0.7, 0.78, 0.2, 8, C.vinyl); solid(x, cz + 0.95, 0.20, 0.20, 0.78); }
    box(0, -D + 0.3, 0, kind === 'bar' ? 2.2 : 1.2, W - 0.4, 0.3, C.darkWood); // back bar
    if (kind === 'bar') for (let x = -W + 0.8; x < W - 0.6; x += 0.25) stuff.prism(x, -D + 0.35, 1.25, 1.55 + rng() * 0.15, 0.05, 5, [0.2 + rng() * 0.4, 0.4 + rng() * 0.3, 0.2]);
    else glow.face([-1, 1.4, -D + 0.62], [1, 1.4, -D + 0.62], [1, 2.2, -D + 0.62], [-1, 2.2, -D + 0.62], [0, 0, 1], [1, 0.92, 0.7]); // menu board
    keeper = { x: rng() * 2 - 1, z: cz - 0.85, yaw: Math.PI, look: door.id * 3 + 1 };
    for (let x = -W + 1.6; x < W - 1.2; x += 2.6) for (let z = cz + 2.6; z < D - 1.6; z += 2.4) {
      if (Math.abs(x) < 1.3 && z > D - 3) continue;
      table(x, z, 0.45, kind === 'diner' ? C.white : C.darkWood);
      chair(x - 0.75, z, kind === 'diner' ? C.vinyl : C.counter, -Math.PI / 2);
      chair(x + 0.75, z, kind === 'diner' ? C.vinyl : C.counter, Math.PI / 2);
    }
  } else if (kind === 'barber') {
    for (let z = -D + 1.5, k = 0; z < D - 2; z += 1.9, k++) {
      stuff.prism(-W + 1.2, z, 0, 0.5, 0.25, 6, C.metal);
      stuff.box(-W + 1.2, z, 0.5, 0.62, 0.32, 0.32, 0, C.vinyl);
      stuff.box(-W + 1.2 - 0.3, z, 0.62, 1.3, 0.06, 0.3, 0, C.vinyl);
      solid(-W + 1.2, z, 0.35, 0.35, 1.3);
      glow.face([-W + 0.02, 1.1, z - 0.6], [-W + 0.02, 1.1, z + 0.6], [-W + 0.02, 2.0, z + 0.6], [-W + 0.02, 2.0, z - 0.6], [1, 0, 0], [0.75, 0.82, 0.86]); // mirror
      box(-W + 0.3, z, 0.9, 1.0, 0.25, 0.6, C.white, false);
      if (k === 0) keeper = { x: -W + 2.05, z: z + 0.55, yaw: -Math.PI / 2, look: door.id * 3 + 1 };
    }
    for (let z = -D + 1.2; z < D - 2; z += 0.8) chair(W - 0.5, z, C.blue, Math.PI / 2);
  } else if (kind === 'laundry') {
    for (let z = -D + 0.9; z < D - 1.5; z += 0.9) for (const sd of [-1, 1]) {
      const x = sd * (W - 0.45);
      box(x, z, 0, 0.9, 0.42, 0.42, C.white);
      glow.face([x - sd * 0.43, 0.25, z - 0.18], [x - sd * 0.43, 0.25, z + 0.18], [x - sd * 0.43, 0.6, z + 0.18], [x - sd * 0.43, 0.6, z - 0.18], [-sd, 0, 0], [0.55, 0.65, 0.8]);
      if (sd > 0) box(x, z, 0.9, 1.8, 0.42, 0.42, C.cream, false);
    }
    box(0, -0.5, 0, 0.9, 0.6, Math.max(0.8, D * 0.4), C.darkWood);
    keeper = null;
    for (let z = D - 2.6; z > D - 4; z -= 0.6) if (W > 3.5) chair(0, z + 0.2, C.blue, 0);
  } else if (kind === 'home') {
    // the living room on the right, the kitchen along the back wall, the door side kept clear
    const rug = [0.55, 0.22, 0.2], sx = W - 0.6;
    stuff.box(W * 0.45, -0.2, 0.002, 0.01, Math.min(1.4, W * 0.4), 1.2, 0, rug);
    box(sx, 0, 0, 0.45, 0.45, 1.1, C.sofa); box(W - 0.15, 0, 0.45, 0.95, 0.12, 1.1, C.sofa);
    for (const sg of [-1, 1]) box(sx, sg * 1.25, 0, 0.65, 0.5, 0.18, C.sofa);
    box(W - 1.75, 0, 0, 0.42, 0.35, 0.6, C.darkWood); // coffee table
    const tx = Math.max(-W + 0.5, W - 3.4);
    box(tx, 0, 0, 0.6, 0.25, 0.7, C.darkWood, false); // TV stand, screen toward the sofa
    stuff.box(tx, 0, 0.6, 1.15, 0.3, 0.45, 0, C.black);
    solid(tx, 0, 0.30, 0.70, 1.15);
    glow.face([tx + 0.31, 0.66, 0.38], [tx + 0.31, 0.66, -0.38], [tx + 0.31, 1.08, -0.38], [tx + 0.31, 1.08, 0.38], [1, 0, 0], [0.45, 0.6, 0.75]);
    const kw = Math.min(2.5, W - 0.8);
    box(-W + 0.6 + kw - 0.6, -D + 0.35, 0, 0.9, kw, 0.32, C.white, false); // kitchen run
    stuff.box(-W + 0.6 + kw - 0.6, -D + 0.35, 0.9, 0.95, kw, 0.34, 0, C.darkMetal);
    solid(-W + 0.6 + kw - 0.6, -D + 0.35, kw, 0.34, 0.95);
    box(-W + 0.45, -D + 1.4, 0, 1.9, 0.4, 0.35, C.white); // fridge
    box(-W + 0.3, 0.6, 0, 1.9, 0.3, 0.9, C.darkWood); // bookcase
    for (let k = 0; k < 18; k++) stuff.box(-W + 0.62, -0.1 + (k % 9) * 0.16, 0.4 + Math.floor(k / 9) * 0.55, 0.65 + Math.floor(k / 9) * 0.55, 0.03, 0.06, 0, GOODS.books[k % 5]);
    if (W > 3.6) { table(-W + 2.0, -D + 2.4, 0.5, C.darkWood); chair(-W + 2.0, -D + 3.2, C.counter, 0); chair(-W + 2.0, -D + 1.6, C.counter, Math.PI); }
    stuff.prism(-W + 0.5, D - 0.6, 0, 0.4, 0.2, 6, C.counter); stuff.blob(-W + 0.5, 0.7, D - 0.6, 0.35, 0.35, 0.35, C.green, 0.5, 3); solid(-W + 0.5, D - 0.6, 0.25, 0.25, 1);
  } else { // lobby: desk, lifts, letter boxes
    box(-W + 1.6, 0.5, 0, 1.05, 0.5, 1.1, C.darkWood);
    keeper = { x: -W + 0.8, z: 0.5, yaw: -Math.PI / 2, look: door.id * 3 + 1 };
    for (const sd of [-1, 1]) {
      const x = sd * 1.3;
      stuff.box(x, -D + 0.04, 0, 2.4, 0.65, 0.04, 0, C.metal);
      stuff.box(x, -D + 0.09, 0, 2.4, 0.015, 0.02, 0, C.darkMetal);
      glow.face([x - 0.15, 2.6, -D + 0.03], [x + 0.15, 2.6, -D + 0.03], [x + 0.15, 2.75, -D + 0.03], [x - 0.15, 2.75, -D + 0.03], [0, 0, 1], [1, 0.7, 0.3]);
    }
    for (let k = 0; k < 24; k++) stuff.box(W - 0.05, -1.4 + (k % 8) * 0.32, 0.9 + Math.floor(k / 8) * 0.3, 1.15 + Math.floor(k / 8) * 0.3, 0.04, 0.14, 0, C.metal);
    for (const z of [D - 1.2, -D + 1.4]) { stuff.prism(W - 0.6, z, 0, 0.5, 0.28, 6, C.counter); stuff.blob(W - 0.6, 1.0, z, 0.45, 0.6, 0.45, C.green, 0.5, z | 0); solid(W - 0.6, z, 0.3, 0.3, 1.4); }
    box(0, 1.2, 0, 0.45, 1.0, 0.25, C.darkWood);
  }

  // Solid collider around the keeper so the player cannot walk through them (INT-03)
  if (keeper) {
    solid(keeper.x, keeper.z, 0.36, 0.36, 1.75, 'keeper');
  }

  const add = (B, mat, name) => { if (!B.empty()) { const m = new THREE.Mesh(B.geometry(), mat); m.name = name; group.add(m); } };
  add(floor, fm === 'wood' ? mats.floorWood : fm === 'carpet' ? mats.floorCarpet : mats.floorTile, 'floor');
  add(walls, mats.wall, 'walls');
  add(stuff, mats.interiorProps || mats.props, 'furniture');
  add(glow, mats.glow, 'lights');
  let windowMat = null;
  if (!win.empty()) {
    windowMat = new THREE.MeshBasicMaterial({ color: 0x7694b4, vertexColors: true });
    add(win, windowMat, 'windows');
  }
  const doorMat = kind === 'home' ? mats.doorHouse
    : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? (mats.doorGarage || mats.doorLobby)
      : kind === 'lobby' ? mats.doorLobby
        : mats.doorShop;
  add(dr, doorMat, 'exit-door');

  // Warm, directional interior lighting with hemisphere shading + ceiling/accent point lights
  const isWarmIntimate = kind === 'bar' || kind === 'cafe' || kind === 'home' || kind === 'diner';
  const hemiLight = new THREE.HemisphereLight(isWarmIntimate ? 0xffe9c8 : 0xfff6e8, 0x3b332a, isWarmIntimate ? 0.48 : 0.56);
  hemiLight.name = 'interior-hemi';
  group.add(hemiLight);
  const ceilLight = new THREE.PointLight(isWarmIntimate ? 0xffe4b5 : 0xfff2dc, isWarmIntimate ? 1.10 : 1.18, isLarge ? 32 : 24);
  ceilLight.position.set(0, H - 0.35, 0);
  ceilLight.name = 'interior-point';
  group.add(ceilLight);
  const accentLight = new THREE.PointLight(0xffd89c, 0.42, 14);
  accentLight.position.set(keeper ? keeper.x : 0, H - 0.55, keeper ? keeper.z : D * 0.35);
  accentLight.name = 'interior-accent';
  group.add(accentLight);

  const _winDay = new THREE.Color(0x7694b4);
  const _winNight = new THREE.Color(0x111a2e);
  const _ceilDay = new THREE.Color(isWarmIntimate ? 0xffe4b5 : 0xfff2dc);
  const _ceilNight = new THREE.Color(isWarmIntimate ? 0xffcfa0 : 0xffe4b8);
  function setExteriorNight(night) {
    const n = Math.max(0, Math.min(1, night || 0));
    if (windowMat) windowMat.color.copy(_winDay).lerp(_winNight, n);
    ceilLight.color.copy(_ceilDay).lerp(_ceilNight, n);
    ceilLight.intensity = (isWarmIntimate ? 1.10 : 1.18) + n * 0.16;
    hemiLight.intensity = (isWarmIntimate ? 0.48 : 0.56) - n * 0.08;
    accentLight.intensity = 0.40 + n * 0.20;
  }

  const km = KEEPER_META[kind] || KEEPER_META.default;
  const kw = keeper
    ? { ...toWorld(keeper.x, keeper.z), yaw: keeper.yaw + yaw, look: keeper.look, role: km.role, service: km.service, line: km.line }
    : null;
  const spawn = { ...toWorld(0, D - 1.1), yaw: yaw }; // facing into the room (-local Z)
  const exit = toWorld(0, D - 0.3);
  return {
    kind, group, colliders, floorY, spawn, exit, keeper: kw, label: door.label || '',
    centre: { x: ox, z: oz }, size: { W, D, H }, yaw,
    setExteriorNight,
    getGroundInfo: () => ({ height: floorY, normal: { x: 0, y: 1, z: 0 }, surface: 'tarmac', grip: 1, indoor: true }),
    dispose() {
      group.traverse((o) => { const m = /** @type {any} */ (o); if (m.isMesh) m.geometry.dispose(); });
      if (windowMat) windowMat.dispose();
    },
  };
}

/** The nearest door within reach that the walker faces, or null. */
export function doorNear(doors, x, z, yaw, reach = 1.6) {
  let best = null, bd = reach;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  for (const d of doors) {
    const tx = -d.nz, tz = d.nx;
    const hw = (d.w || 1.2) * 0.5;
    const along = Math.max(-hw, Math.min(hw, (x - d.x) * tx + (z - d.z) * tz));
    const px = d.x + tx * along, pz = d.z + tz * along;
    const dx = px - x, dz = pz - z, dist = Math.hypot(dx, dz);
    if (dist > bd) continue;
    // in front of the door (outside), roughly facing it
    if ((x - d.x) * d.nx + (z - d.z) * d.nz < -0.2) continue;
    if (dist > 0.4 && (dx * fx + dz * fz) / dist < 0.2) continue;
    best = d; bd = dist;
  }
  return best;
}
