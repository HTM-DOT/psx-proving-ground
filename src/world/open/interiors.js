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
};
const WHITE = [1, 1, 1];
const HOME_TINTS = [[0.96, 0.92, 0.84], [0.9, 0.94, 0.86], [1.0, 0.88, 0.8], [0.88, 0.9, 0.96], [0.98, 0.96, 0.9]];
const WALL_TINT = {
  diner: [1.0, 0.92, 0.86], grocery: [0.92, 1.0, 0.94], pharmacy: [0.94, 0.98, 1.0], laundry: [0.9, 0.96, 1.0],
  hardware: [1.0, 0.96, 0.86], barber: [0.86, 0.94, 1.0], bar: [0.62, 0.5, 0.46], video: [0.74, 0.7, 0.9],
  books: [0.96, 0.9, 0.8], cafe: [1.0, 0.94, 0.84], home: [0.96, 0.92, 0.84], lobby: [0.9, 0.9, 0.88],
};
const GOODS = {
  grocery: [[0.85, 0.2, 0.15], [0.95, 0.8, 0.2], [0.3, 0.6, 0.25], [0.9, 0.9, 0.85], [0.9, 0.5, 0.15]],
  pharmacy: [[0.95, 0.95, 0.95], [0.4, 0.6, 0.9], [0.9, 0.4, 0.5], [0.5, 0.8, 0.6]],
  hardware: [[0.85, 0.5, 0.1], [0.35, 0.35, 0.38], [0.7, 0.15, 0.1], [0.2, 0.35, 0.6], [0.8, 0.75, 0.3]],
  video: [[0.12, 0.12, 0.14], [0.8, 0.2, 0.2], [0.2, 0.3, 0.7], [0.9, 0.8, 0.2]],
  books: [[0.55, 0.15, 0.12], [0.18, 0.3, 0.5], [0.25, 0.45, 0.25], [0.8, 0.7, 0.5], [0.3, 0.2, 0.15]],
};

// When each kind of shop is open, in hours from midnight; past 24 runs on after midnight. Homes
// and lobbies are never shut. Late enough that nobody's day sends them to a shut door.
export const SHOP_HOURS = {
  grocery: [7, 23], pharmacy: [8, 22], hardware: [8, 21], books: [9, 21], video: [10, 24], barber: [9, 21],
  laundry: [7, 23], cafe: [7, 24], diner: [6, 26], bar: [16, 28],
};
/** The hours of the shop behind a door, or null if it is never shut. */
export function hoursOf(door) {
  return door && door.use === 'shop' && door.shop ? SHOP_HOURS[door.shop.type] || null : null;
}
/** Is the door open at this minute of the day? */
export function isOpen(door, minuteOfDay) {
  const h = hoursOf(door);
  if (!h) return true;
  const t = (((minuteOfDay % 1440) + 1440) % 1440) / 60;
  return (t >= h[0] && t < h[1]) || t + 24 < h[1];
}
/** "9 AM", "4 PM", "MIDNIGHT": when a shut door opens again. */
export function opensAtText(door) {
  const h = hoursOf(door);
  if (!h) return '';
  const o = h[0] % 24, hh = Math.floor(o), mm = Math.round((o - hh) * 60);
  if (hh === 0 && mm === 0) return 'MIDNIGHT';
  return (hh % 12 || 12) + (mm ? ':' + (mm < 10 ? '0' : '') + mm : '') + (hh < 12 ? ' AM' : ' PM');
}

/**
 * Build the room behind a door.
 * @param {any} door a door from streetscape() (x, z, nx, nz, use, shop, building)
 * @param {any} mats open-world materials
 */
export function buildInterior(door, mats, groundY, up) {
  const b = door.building, rng = makeRng(((door.id * 2654435761) ^ (up ? Math.imul(up.floor, 0x9e3779b1) : 0)) >>> 0);
  const below = door.use === 'shop' ? door.shop.type : door.use === 'home' && b.kind === 'house' ? 'home' : 'lobby';
  // upstairs from a lobby: a flat in an apartment block, or a floor of offices
  const kind = up && below === 'lobby' ? (door.use === 'offices' ? 'office' : 'flat') : below;
  const homey = kind === 'home' || kind === 'flat';
  const W = Math.max(3, Math.min(7.5, b.hx - 0.4)), D = Math.max(3.2, Math.min(7, b.hz - 0.4));
  const H = kind === 'lobby' ? 3.6 : kind === 'office' ? 3.2 : 3.0;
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

  const floor = new Bucket(), tiles = new Bucket(), ceil = new Bucket(), walls = new Bucket(), stuff = new Bucket(), glow = new Bucket(), panes = new Bucket(), dr = new Bucket(), city = new Bucket();
  const colliders = [], rooms = [], spots = [], local = [];
  const solid = (x, z, hx, hz, h) => {
    const p = toWorld(x, z);
    local.push({ x, z, hx, hz });
    colliders.push({ cx: p.x, cz: p.z, cy: floorY + h / 2, hy: h / 2, hx, hz, yaw, solid: true, label: 'furniture' }); // the group's turn: local x lies along (cos yaw, -sin yaw)
  };
  const box = (x, z, y0, y1, hx, hz, col, block = true) => { stuff.box(x, z, y0, y1, hx, hz, 0, col); if (block) solid(x, z, hx, hz, y1); };

  /** Lift doors in a wall at local z, facing f (+1 or -1 along z), with the floor light above and the call button. */
  const liftDoors = (x, z, f) => {
    stuff.box(x, z, 0, 2.45, 0.78, 0.05, 0, C.darkMetal);
    for (const sd of [-1, 1]) stuff.box(x + sd * 0.34, z + f * 0.04, 0, 2.3, 0.33, 0.02, 0, C.metal);
    stuff.box(x, z + f * 0.065, 0, 2.3, 0.008, 0.004, 0, C.black); // the seam between the doors
    glow.face([x - 0.15, 2.58, z + f * 0.03], [x + 0.15, 2.58, z + f * 0.03], [x + 0.15, 2.72, z + f * 0.03], [x - 0.15, 2.72, z + f * 0.03], [0, 0, f], [1, 0.7, 0.3]);
    stuff.box(x + 1.0, z + f * 0.03, 1.05, 1.35, 0.07, 0.02, 0, C.darkMetal);
    glow.face([x + 0.97, 1.17, z + f * 0.055], [x + 1.03, 1.17, z + f * 0.055], [x + 1.03, 1.23, z + f * 0.055], [x + 0.97, 1.23, z + f * 0.055], [0, 0, f], [1, 0.85, 0.5]);
  };
  const lifts = [];
  // shell: floor, ceiling, four walls facing in
  const fm = homey ? 'wood' : kind === 'lobby' || kind === 'office' || kind === 'bar' || kind === 'video' ? 'carpet' : 'tile';
  // the sun still lights a pocket room from above: floors and walls are toned down to read as indoors
  if (!homey) floor.face([-W, 0, -D], [W, 0, -D], [W, 0, D], [-W, 0, D], [0, 1, 0], [0.64, 0.62, 0.58], W / 1.5, D / 1.5);
  const tint = (homey ? HOME_TINTS[Math.floor(rng() * HOME_TINTS.length)] : WALL_TINT[kind] || WALL_TINT.home).map((c) => c * 0.82);
  // the ceiling is plaster in the wall paint, so it reads as a lid and not as an overcast sky
  ceil.face([-W, H, -D], [W, H, -D], [W, H, D], [-W, H, D], [0, -1, 0], tint.map((c) => c * 0.75));
  for (const [a, b2, n] of [[[-W, -D], [W, -D], [0, 1]], [[-W, D], [W, D], [0, -1]], [[-W, -D], [-W, D], [1, 0]], [[W, -D], [W, D], [-1, 0]]]) // skirting
    stuff.face([a[0] + n[0] * 0.015, 0, a[1] + n[1] * 0.015], [b2[0] + n[0] * 0.015, 0, b2[1] + n[1] * 0.015], [b2[0] + n[0] * 0.015, 0.1, b2[1] + n[1] * 0.015], [a[0] + n[0] * 0.015, 0.1, a[1] + n[1] * 0.015], [n[0], 0, n[1]], C.darkWood);
  const wall = (a, b2, n) => walls.face([a[0], 0, a[1]], [b2[0], 0, b2[1]], [b2[0], H, b2[1]], [a[0], H, a[1]], n, tint, Math.hypot(b2[0] - a[0], b2[1] - a[1]) / 2.4, H / 2.4);
  wall([-W, -D], [W, -D], [0, 0, 1]);
  wall([-W, D], [W, D], [0, 0, -1]);
  wall([-W, -D], [-W, D], [1, 0, 0]);
  wall([W, -D], [W, D], [-1, 0, 0]);
  for (const [x, z, hx, hz] of [[0, -D - 0.2, W, 0.2], [0, D + 0.2, W, 0.2], [-W - 0.2, 0, 0.2, D], [W + 0.2, 0, 0.2, D]]) solid(x, z, hx, hz, H);
  // ceiling lights and, in shops, the shop windows either side of the door
  if (!homey) for (let x = -W + 2; x <= W - 2; x += 4) for (let z = -D + 2; z <= D - 2; z += 4) glow.face([x - 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z + 0.25], [x - 0.5, H - 0.02, z + 0.25], [0, -1, 0], [1, 1, 0.95]);
  // high up, a window shows the city below; the view runs on round the room from pane to pane and
  // sits lower in the glass the higher the floor
  const u0 = rng() * 4, v0 = up ? Math.min(0.42, (up.floor - 2) * 0.025) : 0;
  const around = (x, z) => Math.abs(z + D) < 0.1 ? x + W : Math.abs(x - W) < 0.1 ? 2 * W + z + D : Math.abs(z - D) < 0.1 ? 2 * W + 2 * D + W - x : 4 * W + 2 * D + D - z;
  /** A window onto the city between a and c (on a wall, in local x,z), facing n, from y0 to y1. */
  const viewPane = (a, c, n, y0, y1) => {
    a = [a[0] + n[0] * 0.04, a[1] + n[1] * 0.04]; c = [c[0] + n[0] * 0.04, c[1] + n[1] * 0.04]; // clear of the wall, so it doesn't flicker through it far off
    const ua = u0 + around(a[0], a[1]) / 18, ub = u0 + around(c[0], c[1]) / 18, vs = (y1 - y0) / 2.6 * 0.55;
    const q = [city.v(a[0], y0, a[1], ua, v0, WHITE), city.v(c[0], y0, c[1], ub, v0, WHITE), city.v(c[0], y1, c[1], ub, v0 + vs, WHITE), city.v(a[0], y1, a[1], ua, v0 + vs, WHITE)];
    city.quad(q[0], q[1], q[2], q[3], n[0], 0, n[1]);
    // a sill, so it reads as a window and not a painting
    const mx = (a[0] + c[0]) / 2 - n[0] * 0.03, mz = (a[1] + c[1]) / 2 - n[1] * 0.03;
    stuff.box(mx + n[0] * 0.06, mz + n[1] * 0.06, y0 - 0.06, y0, Math.abs(c[0] - a[0]) / 2 + 0.06 + Math.abs(n[0]) * 0.06, Math.abs(c[1] - a[1]) / 2 + 0.06 + Math.abs(n[1]) * 0.06, 0, C.white);
  };
  /** Glass the length of a wall, in panes with a gap for the mullion: wall 'far', 'left' or 'right', between z0 and z1 on the sides. */
  const viewWall = (which, y0, y1, z0 = -D + 0.4, z1 = D - 0.4) => {
    if (which === 'far') { for (let x = -W + 0.4; x < W - 0.7; x += 1.6) viewPane([x, -D + 0.02], [Math.min(W - 0.4, x + 1.5), -D + 0.02], [0, 1], y0, y1); return; }
    const sg = which === 'right' ? 1 : -1, xw = sg * (W - 0.02);
    for (let z = z0; z < z1 - 0.5; z += 1.6) {
      const zb = Math.min(z1, z + 1.5);
      if (sg > 0) viewPane([xw, z], [xw, zb], [-1, 0], y0, y1); else viewPane([xw, zb], [xw, z], [1, 0], y0, y1);
    }
  };
  if (kind === 'office') { viewWall('far', 0.7, H - 0.3); viewWall('left', 0.7, H - 0.3, -D + 0.4, D - 2.2); viewWall('right', 0.7, H - 0.3, -D + 0.4, D - 2.2); }
  else if (!homey) for (const sg of [-1, 1]) {
    const x0 = sg * 1.4, x1 = sg * (W - 0.4);
    if (Math.abs(x1) - Math.abs(x0) > 0.8) panes.face([x0, 0.6, D - 0.02], [x1, 0.6, D - 0.02], [x1, 2.6, D - 0.02], [x0, 2.6, D - 0.02], [0, 0, -1], [0.42, 0.52, 0.6]);
  } else if (!up) for (const sg of [-1, 1]) {
    const x0 = sg * 1.8, x1 = sg * 3.0;
    if (W > 3.4) panes.face([x0, 1.0, D - 0.02], [x1, 1.0, D - 0.02], [x1, 2.2, D - 0.02], [x0, 2.2, D - 0.02], [0, 0, -1], [0.45, 0.54, 0.62]);
  }
  // the way out: the front door, or upstairs the lift you came up in
  const dw = kind === 'home' ? 0.5 : kind === 'lobby' ? 0.9 : 0.9, dh = kind === 'home' ? 2.1 : kind === 'lobby' ? 2.6 : 2.5;
  if (up) liftDoors(0, D - 0.04, -1);
  else dr.face([dw, 0, D - 0.03], [-dw, 0, D - 0.03], [-dw, dh, D - 0.03], [dw, dh, D - 0.03], [0, 0, -1], [1, 1, 1]);
  stuff.box(0, D - 0.4, 0.002, 0.012, dw + 0.3, 0.4, 0, [0.3, 0.26, 0.22]); // doormat

  let keeper = null;
  const goods = GOODS[kind];
  const shelfRow = (x, z, hx, hz, h, alongX) => {
    box(x, z, 0, h, hx, hz, C.darkMetal);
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
  const chair = (x, z, col, face, kind = 'seat') => {
    stuff.box(x, z, 0, 0.45, 0.2, 0.2, 0, C.darkWood); stuff.box(x, z, 0.42, 0.48, 0.22, 0.22, 0, col);
    stuff.box(x + Math.sin(face) * 0.2, z + Math.cos(face) * 0.2, 0.48, 0.95, Math.abs(Math.cos(face)) * 0.22 + 0.03, Math.abs(Math.sin(face)) * 0.22 + 0.03, 0, col);
    solid(x, z, 0.22, 0.22, 0.9);
    spots.push({ kind, x, z, yaw: face, sit: 1 }); // facing away from the back
  };
  const table = (x, z, r, top) => { stuff.prism(x, z, 0, 0.72, 0.06, 6, C.darkMetal); stuff.prism(x, z, 0.72, 0.76, r, 8, top || C.white); solid(x, z, r * 0.8, r * 0.8, 0.76); };

  if (goods) {
    // a counter by the door with the till, aisles of shelving down the room
    const cx = -W + 1.3, cz = D - 2.0;
    box(cx, cz, 0, 1.0, 0.9, 0.45, C.counter);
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
    if (kind === 'grocery') for (let z = -D + 1.6; z < D - 2.6; z += 1.3) { // fridges down the right wall
      box(W - 0.45, z, 0, 2.0, 0.42, 0.6, C.white);
      glow.face([W - 0.88, 0.2, z - 0.55], [W - 0.88, 0.2, z + 0.55], [W - 0.88, 1.85, z + 0.55], [W - 0.88, 1.85, z - 0.55], [-1, 0, 0], [0.7, 0.9, 1]);
    }
  } else if (kind === 'diner' || kind === 'cafe' || kind === 'bar') {
    // the counter along the back with stools, tables in the front
    const cz = -D + 1.5;
    box(0, cz, 0, 1.05, W - 1.2, 0.4, kind === 'bar' ? C.darkWood : C.cream);
    stuff.box(0, cz, 1.05, 1.1, W - 1.1, 0.48, 0, kind === 'bar' ? C.counter : C.red);
    for (let x = -W + 1.8; x < W - 1.4; x += 1.1) { stuff.prism(x, cz + 0.95, 0, 0.7, 0.05, 5, C.metal); stuff.prism(x, cz + 0.95, 0.7, 0.78, 0.2, 8, C.vinyl); solid(x, cz + 0.95, 0.18, 0.18, 0.78); }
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
      if (k === 0) keeper = { x: -W + 1.9, z: z + 0.4, yaw: -Math.PI / 2, look: door.id * 3 + 1 };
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
  } else if (homey) {
    // a house is rooms, not a hall: the living room behind the front door and, past a partition,
    // the kitchen and a bedroom (a two-storey keeps its stairs up front and a dining room behind)
    const two = kind === 'home' && (b.storeys || 1) > 1, zp = -D + Math.max(2.8, Math.min(3.8, D * 0.9));
    const xs = Math.max(-W + 2.6, Math.min(W - 2.8, -W * 0.1 + (rng() - 0.5) * 0.8));
    const T = 0.07, zc = (zp + D) / 2;
    const part = (x0, z0, x1, z1, y0 = 0) => {
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, hx = Math.max(T, Math.abs(x1 - x0) / 2), hz = Math.max(T, Math.abs(z1 - z0) / 2);
      walls.box(cx, cz, y0, H - 0.005, hx, hz, 0, tint, 2.4);
      if (y0 === 0) solid(cx, cz, hx, hz, H);
    };
    const gaps = [(-W + xs) / 2, (xs + W) / 2].map((g) => [g - 0.55, g + 0.55]);
    let gx = -W + 0.01;
    for (const [g0, g1] of gaps) { part(gx, zp, g0, zp); part(g0, zp, g1, zp, 2.15); gx = g1; }
    part(gx, zp, W - 0.01, zp);
    part(xs, -D + 0.01, xs, zp - T);
    for (const [g0, g1] of gaps) { // door frames
      for (const x of [g0, g1]) stuff.box(x, zp, 0, 2.15, 0.05, T + 0.025, 0, C.darkWood);
      stuff.box((g0 + g1) / 2, zp, 2.15, 2.25, (g1 - g0) / 2 + 0.05, T + 0.025, 0, C.darkWood);
    }
    // floors: boards in the rooms, tiles in the kitchen
    floor.face([-W, 0, zp], [W, 0, zp], [W, 0, D], [-W, 0, D], [0, 1, 0], [0.64, 0.62, 0.58], W / 1.5, (D - zp) / 3);
    floor.face([xs, 0, -D], [W, 0, -D], [W, 0, zp], [xs, 0, zp], [0, 1, 0], [0.6, 0.57, 0.52], (W - xs) / 3, (zp + D) / 3);
    tiles.face([-W, 0, -D], [xs, 0, -D], [xs, 0, zp], [-W, 0, zp], [0, 1, 0], [0.7, 0.7, 0.68], (xs + W) / 1.5, (zp + D) / 1.5);
    const picture = (x, z, nx, nz, w, h, y) => { // a framed print on a wall, facing (nx, nz)
      const ax = Math.abs(nz), az = Math.abs(nx);
      stuff.box(x + nx * 0.02, z + nz * 0.02, y, y + h, ax * w / 2 + az * 0.02, az * w / 2 + ax * 0.02, 0, C.darkWood);
      const col = [[0.3, 0.45, 0.6], [0.7, 0.55, 0.3], [0.35, 0.5, 0.3], [0.65, 0.3, 0.25]][Math.floor(rng() * 4)];
      const px = x + nx * 0.045, pz = z + nz * 0.045, ux = ax * (w / 2 - 0.05), uz = az * (w / 2 - 0.05);
      stuff.face([px - ux, y + 0.05, pz - uz], [px + ux, y + 0.05, pz + uz], [px + ux, y + h - 0.05, pz + uz], [px - ux, y + h - 0.05, pz - uz], [nx, 0, nz], col);
    };
    const lamp = (x, z, y) => { stuff.prism(x, z, y, y + 0.3, 0.2, 6, C.cream, { r1: 0.12 }); glow.face([x - 0.1, y + 0.02, z - 0.1], [x + 0.1, y + 0.02, z - 0.1], [x + 0.1, y + 0.02, z + 0.1], [x - 0.1, y + 0.02, z + 0.1], [0, -1, 0], [1, 0.9, 0.7]); };
    const sofaCol = [C.sofa, [0.5, 0.36, 0.3], [0.32, 0.38, 0.5], [0.6, 0.55, 0.45]][Math.floor(rng() * 4)];
    const rugCol = [[0.55, 0.22, 0.2], [0.25, 0.35, 0.5], [0.5, 0.45, 0.3]][Math.floor(rng() * 3)];

    // living room: sofa on the right wall facing the TV, the coffee table on a rug, a reading lamp
    const sx = W - 0.6;
    stuff.box(W * 0.45, zc, 0.02, 0.03, Math.min(1.5, W * 0.4), 1.3, 0, rugCol);
    box(sx, zc, 0, 0.45, 0.45, 1.1, sofaCol); box(W - 0.15, zc, 0.45, 0.95, 0.12, 1.1, sofaCol);
    for (const sg of [-1, 1]) box(sx, zc + sg * 1.25, 0, 0.65, 0.5, 0.18, sofaCol);
    for (const sg of [-1, 1]) {
      stuff.box(sx + 0.05, zc + sg * 0.5, 0.45, 0.6, 0.3, 0.45, 0, sofaCol.map((c) => c * 1.12)); // cushions
      spots.push({ kind: 'sofa', x: sx - 0.05, z: zc + sg * 0.5, yaw: Math.PI / 2, sit: 1 });
    }
    box(W - 1.75, zc, 0, 0.42, 0.35, 0.6, C.darkWood); // coffee table
    stuff.box(W - 1.75, zc + 0.2, 0.42, 0.47, 0.12, 0.09, 0, C.red); // a mug and a magazine
    const tx = Math.max(0.85, W - 3.4);
    box(tx, zc, 0, 0.6, 0.25, 0.7, C.darkWood); // TV stand, screen toward the sofa
    stuff.box(tx, zc, 0.6, 1.15, 0.3, 0.45, 0, C.black);
    glow.face([tx + 0.31, 0.66, zc + 0.38], [tx + 0.31, 0.66, zc - 0.38], [tx + 0.31, 1.08, zc - 0.38], [tx + 0.31, 1.08, zc + 0.38], [1, 0, 0], [0.45, 0.6, 0.75]);
    if (zc + 1.75 < D - 0.5) { box(W - 0.4, zc + 1.7, 0, 1.45, 0.18, 0.18, C.darkMetal); lamp(W - 0.4, zc + 1.7, 1.45); }
    if (up) { viewWall('right', 1.0, H - 0.3, zp + 0.25, D - 0.25); viewWall('left', 1.0, H - 0.3, zp + 0.25, D - 0.25); } // the living room looks out over the city
    else picture(W, zc, -1, 0, 1.2, 0.7, 1.35);
    if (up) { stuff.box(1.65, D - 0.22, 0, 0.42, 0.3, 0.17, 0, C.darkWood); solid(1.65, D - 0.22, 0.3, 0.17, 0.42); } // shoe rack, clear of the lift
    else { stuff.box(1.25, D - 0.22, 0, 0.42, 0.38, 0.17, 0, C.darkWood); solid(1.25, D - 0.22, 0.38, 0.17, 0.42); } // shoe rack
    stuff.prism(-W + 0.5, D - 0.6, 0, 0.4, 0.2, 6, C.counter); stuff.blob(-W + 0.5, 0.7, D - 0.6, 0.35, 0.35, 0.35, C.green, 0.5, 3); solid(-W + 0.5, D - 0.6, 0.25, 0.25, 1);
    if (two) {
      // the stairs up the left wall, rising toward the back
      const z0 = zp + 0.1, z1 = D - 1.5, n = 14, run = (z1 - z0) / n, rise = (H - 0.05) / n, sw = 0.95;
      for (let k = 0; k < n; k++) {
        const zz = z1 - (k + 0.5) * run;
        stuff.box(-W + sw / 2, zz, 0, (k + 1) * rise - 0.04, sw / 2, run / 2, 0, C.darkWood);
        stuff.box(-W + sw / 2, zz - 0.02, (k + 1) * rise - 0.04, (k + 1) * rise, sw / 2 + 0.02, run / 2 + 0.03, 0, C.counter); // tread
      }
      solid(-W + sw / 2, (z0 + z1) / 2, sw / 2, (z1 - z0) / 2, H);
      for (let k = 0; k < n; k += 3) stuff.box(-W + sw, z1 - (k + 0.5) * run, 0, (k + 1) * rise + 0.85, 0.025, 0.025, 0, C.white);
      const r0 = [-W + sw, rise + 0.85, z1 - 0.5 * run], r1 = [-W + sw, n * rise + 0.85, z1 - (n - 0.5) * run];
      for (const f of [1, -1]) stuff.face([r0[0], r0[1], r0[2]], [r1[0], r1[1], r1[2]], [r1[0], r1[1] + 0.07, r1[2]], [r0[0], r0[1] + 0.07, r0[2]], [f, 0, 0], C.darkWood);
    } else if (up) {
      box(-W + 0.55, zc, 0, 0.55, 0.22, 0.8, C.darkWood); // a low sideboard under the window, with a record player
      stuff.box(-W + 0.55, zc - 0.3, 0.55, 0.66, 0.18, 0.2, 0, C.black);
      stuff.prism(-W + 0.55, zc + 0.45, 0.55, 0.9, 0.06, 5, C.counter); stuff.blob(-W + 0.55, 1.0, zc + 0.45, 0.16, 0.14, 0.16, C.green, 0.5, 4);
      if (W > 4.8) { table(-W + 2.3, zc - 0.3, 0.5, C.darkWood); chair(-W + 2.3, zc + 0.5, C.counter, 0); chair(-W + 2.3, zc - 1.1, C.counter, Math.PI); }
    } else {
      box(-W + 0.3, zc, 0, 1.9, 0.3, 0.9, C.darkWood); // bookcase
      for (let k = 0; k < 18; k++) stuff.box(-W + 0.62, zc - 0.7 + (k % 9) * 0.16, 0.4 + Math.floor(k / 9) * 0.55, 0.65 + Math.floor(k / 9) * 0.55, 0.03, 0.06, 0, GOODS.books[k % 5]);
      if (W > 4.8) { table(-W + 2.3, zc - 0.3, 0.5, C.darkWood); chair(-W + 2.3, zc + 0.5, C.counter, 0); chair(-W + 2.3, zc - 1.1, C.counter, Math.PI); }
    }

    // kitchen: fridge in the corner, a counter run with sink and hob, cupboards above
    box(-W + 0.42, -D + 0.42, 0, 1.9, 0.38, 0.36, C.white);
    stuff.box(-W + 0.81, -D + 0.42, 0.95, 1.0, 0.004, 0.25, 0, C.darkMetal); // handle line
    const k0 = -W + 0.85, k1 = xs - 0.12, kc = (k0 + k1) / 2, kh = (k1 - k0) / 2;
    if (kh > 0.4) {
      box(kc, -D + 0.32, 0, 0.88, kh, 0.3, C.cream);
      stuff.box(kc, -D + 0.33, 0.88, 0.93, kh, 0.32, 0, [0.5, 0.5, 0.52]); // worktop
      for (let x = k0 + 0.3; x < k1 - 0.1; x += 0.6) stuff.box(x, -D + 0.63, 0.15, 0.8, 0.27, 0.004, 0, C.cream.map((c) => c * 0.9)); // doors
      const hx = kc + kh * 0.45, sk = kc - kh * 0.4;
      stuff.box(hx, -D + 0.33, 0.93, 0.95, 0.3, 0.25, 0, C.black);
      for (const [dx, dz] of [[-0.14, -0.1], [0.14, -0.1], [-0.14, 0.1], [0.14, 0.1]]) stuff.prism(hx + dx, -D + 0.33 + dz, 0.95, 0.96, 0.07, 6, C.darkMetal);
      stuff.box(sk, -D + 0.33, 0.93, 0.945, 0.28, 0.2, 0, C.metal);
      stuff.prism(sk, -D + 0.12, 0.93, 1.2, 0.025, 4, C.metal);
      stuff.box(kc, -D + 0.18, 1.5, 2.2, kh, 0.18, 0, C.cream); // wall cupboards
      for (const x of [hx, sk]) spots.push({ kind: 'kitchen', x, z: -D + 0.95, yaw: 0, sit: 0 });
    }
    const kwz = (-D + 1.0 + zp - 0.3) / 2;
    if (up) { if (zp - 0.3 - (-D + 1.0) > 0.9) viewPane([-W + 0.02, kwz + 0.45], [-W + 0.02, kwz - 0.45], [1, 0], 1.0, 2.0); }
    else if (zp - 0.3 - (-D + 1.0) > 0.9) panes.face([-W + 0.02, 1.0, kwz - 0.45], [-W + 0.02, 1.0, kwz + 0.45], [-W + 0.02, 2.0, kwz + 0.45], [-W + 0.02, 2.0, kwz - 0.45], [1, 0, 0], [0.5, 0.58, 0.66]);
    picture(xs - T, (-D + zp) / 2 + 0.3, -1, 0, 0.5, 0.4, 1.5);

    if (two) {
      // dining room: a table for four and a sideboard
      const dx = (xs + W) / 2 + 0.1, dz = (-D + zp) / 2 - 0.15;
      table(dx, dz, 0.55, C.darkWood);
      chair(dx - 0.85, dz, C.counter, -Math.PI / 2); chair(dx + 0.85, dz, C.counter, Math.PI / 2);
      if (zp - D > -2.9) { chair(dx, dz - 0.85, C.counter, Math.PI); }
      box((xs + W) / 2, -D + 0.25, 0, 0.85, Math.min(1.0, (W - xs) / 2 - 0.3), 0.22, C.darkWood);
      lamp((xs + W) / 2 + 0.5, -D + 0.25, 0.85);
      picture((xs + W) / 2, -D, 0, 1, 0.9, 0.6, 1.4);
    } else {
      // bedroom: a double bed under the window, a nightstand and lamp, the wardrobe by the door
      const bx = xs + 1.4, blanket = [[0.4, 0.5, 0.7], [0.7, 0.35, 0.3], [0.85, 0.8, 0.6], [0.4, 0.55, 0.4]][Math.floor(rng() * 4)];
      box(bx, -D + 1.05, 0, 0.35, 0.75, 1.0, C.darkWood);
      stuff.box(bx, -D + 1.05, 0.35, 0.5, 0.72, 0.97, 0, C.white);
      stuff.box(bx, -D + 1.45, 0.5, 0.84, 0.76, 0.6, 0, blanket); // a deep duvet: sleepers lie under it
      for (const sg of [-1, 1]) {
        stuff.box(bx + sg * 0.36, -D + 0.3, 0.5, 0.62, 0.3, 0.16, 0, C.cream);
        spots.push({ kind: 'bed', x: bx + sg * 0.34, z: -D + 2.0, y: 0.66, yaw: 0, sit: 0, lie: 1 });
      }
      stuff.box(bx, -D + 0.06, 0, 1.05, 0.78, 0.05, 0, C.darkWood); // headboard
      box(xs + 0.35, -D + 0.3, 0, 0.5, 0.24, 0.24, C.darkWood); lamp(xs + 0.35, -D + 0.3, 0.5);
      box(W - 0.32, zp - 0.7, 0, 2.0, 0.3, 0.6, C.darkWood); // wardrobe
      stuff.box(W - 0.63, zp - 0.7, 0.1, 1.9, 0.004, 0.01, 0, C.black);
      if (up) viewPane([bx - 0.55, -D + 0.02], [bx + 0.55, -D + 0.02], [0, 1], 1.25, 2.3);
      else panes.face([bx - 0.35, 1.3, -D + 0.02], [bx + 0.35, 1.3, -D + 0.02], [bx + 0.35, 2.1, -D + 0.02], [bx - 0.35, 2.1, -D + 0.02], [0, 0, 1], [0.5, 0.58, 0.66]);
      stuff.box(bx, -D + 2.4, 0.02, 0.03, 0.6, 0.35, 0, rugCol);
    }
    // a ceiling lamp in each room
    for (const [x, z] of [[0, zc], [(-W + xs) / 2, (-D + zp) / 2], [(xs + W) / 2, (-D + zp) / 2]]) {
      stuff.prism(x, z, H - 0.12, H, 0.3, 8, C.cream, { r1: 0.24 });
      glow.face([x - 0.2, H - 0.13, z - 0.2], [x + 0.2, H - 0.13, z - 0.2], [x + 0.2, H - 0.13, z + 0.2], [x - 0.2, H - 0.13, z + 0.2], [0, -1, 0], [1, 0.95, 0.85]);
    }
    const inset = 0.6;
    rooms.push(
      { x0: -W, x1: W, z0: zp, z1: D, skip: two ? [[-W + inset, zp + inset]] : [] },
      { x0: -W, x1: xs, z0: -D, z1: zp },
      { x0: xs, x1: W, z0: -D, z1: zp },
    );
  } else if (kind === 'office') {
    // open plan: rows of desks with their screens toward the chairs, cabinets and the water cooler
    // along the lift wall, plants in the far corners, and the city through the glass
    const deskCol = [C.cream, [0.55, 0.5, 0.42], C.white][Math.floor(rng() * 3)];
    const chairCol = [[0.2, 0.22, 0.3], C.black, [0.45, 0.18, 0.16]][Math.floor(rng() * 3)];
    for (let x = -W + 1.6; x <= W - 1.4; x += 2.6) for (let z = -D + 1.45; z <= D - 3.0; z += 2.3) {
      box(x, z, 0, 0.74, 0.75, 0.4, deskCol);
      stuff.box(x, z - 0.17, 0.74, 0.79, 0.1, 0.08, 0, C.darkMetal); // the screen's foot
      stuff.box(x, z - 0.17, 0.79, 1.13, 0.27, 0.03, 0, C.black);
      glow.face([x - 0.24, 0.83, z - 0.135], [x + 0.24, 0.83, z - 0.135], [x + 0.24, 1.1, z - 0.135], [x - 0.24, 1.1, z - 0.135], [0, 0, 1], rng() < 0.2 ? [0.25, 0.3, 0.38] : [0.55, 0.7, 0.85]);
      stuff.box(x, z + 0.1, 0.74, 0.76, 0.22, 0.07, 0, C.darkMetal); // keyboard
      if (rng() < 0.6) stuff.box(x + 0.48, z + 0.02, 0.74, 0.74 + 0.03 + rng() * 0.12, 0.12, 0.16, 0, C.white); // a stack of paper
      if (rng() < 0.4) stuff.prism(x - 0.5, z + 0.1, 0.74, 0.85, 0.04, 6, [C.red, C.blue, C.cream][Math.floor(rng() * 3)]); // a mug
      chair(x, z + 0.78, chairCol, 0, 'desk');
    }
    for (let x = -W + 0.5; x < -1.4; x += 0.65) { box(x, D - 0.32, 0, 1.3, 0.28, 0.28, C.metal); for (const y of [0.4, 0.8, 1.2]) stuff.box(x, D - 0.6, y - 0.02, y, 0.1, 0.004, 0, C.darkMetal); } // filing cabinets
    box(1.7, D - 0.35, 0, 1.0, 0.2, 0.2, C.white); stuff.prism(1.7, D - 0.35, 1.0, 1.4, 0.17, 8, [0.55, 0.75, 0.9]); // the water cooler
    if (W > 3.6) { box(W - 0.6, D - 0.45, 0, 0.95, 0.4, 0.35, C.darkMetal); stuff.box(W - 0.6, D - 0.45, 0.95, 1.05, 0.34, 0.3, 0, C.white); } // the copier
    for (const sg of [-1, 1]) { stuff.prism(sg * (W - 0.5), -D + 0.5, 0, 0.45, 0.25, 6, C.counter); stuff.blob(sg * (W - 0.5), 0.95, -D + 0.5, 0.4, 0.55, 0.4, C.green, 0.5, 7); solid(sg * (W - 0.5), -D + 0.5, 0.28, 0.28, 1.3); }
  } else { // lobby: desk, lifts, letter boxes
    box(-W + 1.6, 0.5, 0, 1.05, 0.5, 1.1, C.darkWood);
    keeper = { x: -W + 0.8, z: 0.5, yaw: -Math.PI / 2, look: door.id * 3 + 1 };
    for (const sd of [-1, 1]) { liftDoors(sd * 1.3, -D + 0.04, 1); lifts.push({ x: sd * 1.3, z: -D + 0.9 }); }
    for (let k = 0; k < 24; k++) stuff.box(W - 0.05, -1.4 + (k % 8) * 0.32, 0.9 + Math.floor(k / 8) * 0.3, 1.15 + Math.floor(k / 8) * 0.3, 0.04, 0.14, 0, C.metal);
    for (const z of [D - 1.2, -D + 1.4]) { stuff.prism(W - 0.6, z, 0, 0.5, 0.28, 6, C.counter); stuff.blob(W - 0.6, 1.0, z, 0.45, 0.6, 0.45, C.green, 0.5, z | 0); solid(W - 0.6, z, 0.3, 0.3, 1.4); }
    box(0, 1.2, 0, 0.45, 1.0, 0.25, C.darkWood);
  }

  const add = (B, mat, name) => { if (!B.empty()) { const m = new THREE.Mesh(B.geometry(), mat); m.name = name; group.add(m); } };
  add(tiles, mats.floorTile, 'kitchen-floor');
  add(floor, fm === 'wood' ? mats.floorWood : fm === 'carpet' ? mats.floorCarpet : mats.floorTile, 'floor');
  add(walls, mats.wall, 'walls');
  add(ceil, mats.ceiling || mats.wall, 'ceiling');
  add(stuff, mats.props, 'furniture');
  add(glow, mats.glow, 'lights');
  add(panes, mats.pane || mats.glow, 'windows'); // the sky outside: daylight, or dark after sunset
  add(city, mats.paneCity || mats.pane || mats.glow, 'view'); // the city below, from upstairs
  add(dr, kind === 'home' ? mats.doorHouse : kind === 'lobby' ? mats.doorLobby : mats.doorShop, 'exit-door');

  const kw = keeper ? { ...toWorld(keeper.x, keeper.z), yaw: keeper.yaw + yaw, look: keeper.look } : null;
  const spawn = { ...toWorld(0, D - 1.1), yaw: yaw }; // facing into the room (-local Z)
  const exit = toWorld(0, D - 0.3);
  // fixed cameras high in the corners, like a security view: a shop is one room watched from
  // the door end, a house has a set per room and the view cuts as the walker goes through a door
  const camY = floorY + H - 0.3, inset = 0.6;
  const world = (x, z) => ({ ...toWorld(x, z), y: camY });
  if (!rooms.length) rooms.push({ x0: -W, x1: W, z0: -D, z1: D, front: true });
  const roomList = rooms.map((r) => {
    const corners = r.front ? [[r.x0 + 0.3, r.z1 - 0.2], [r.x1 - 0.3, r.z1 - 0.2]]
      : [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]];
    const cams = corners.map(([x, z]) => [x + Math.sign((r.x0 + r.x1) / 2 - x) * inset, z + Math.sign((r.z0 + r.z1) / 2 - z) * inset])
      .filter(([x, z]) => !(r.skip || []).some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 0.05))
      .map(([x, z]) => world(x, z));
    return { x0: r.x0, x1: r.x1, z0: r.z0, z1: r.z1, cams };
  });
  // somewhere to stand in a single-room shop or lobby: open floor, off the way to the door
  if (!homey) {
    for (let x = -W + 0.8; x <= W - 0.8; x += 1.1) for (let z = -D + 0.8; z <= D - 2.2; z += 1.1) {
      let best = null, bd = 1.6;
      let clear = true;
      for (const b2 of local) {
        const ex = Math.max(0, Math.abs(x - b2.x) - b2.hx), ez = Math.max(0, Math.abs(z - b2.z) - b2.hz), d = Math.hypot(ex, ez);
        if (d < 0.45) { clear = false; break; }
        if (d < bd && Math.abs(b2.x) < W && Math.abs(b2.z) < D) { bd = d; best = b2; }
      }
      if (!clear || (keeper && Math.hypot(x - keeper.x, z - keeper.z) < 1.2)) continue;
      // face the nearest shelf or counter, else across the room
      const fx = best ? best.x - x : -x, fz = best ? best.z - z : -z;
      spots.push({ kind: 'stand', x, z, yaw: Math.atan2(-fx, -fz), sit: 0, by: !!best });
    }
  }
  const worldSpots = spots.map((p) => ({ ...p, ...toWorld(p.x, p.z), y: floorY + (p.y || 0), yaw: p.yaw + yaw }));
  return {
    kind, group, colliders, floorY, spawn, exit, keeper: kw, up: up || null,
    label: up ? (kind === 'office' ? 'OFFICES' : 'APARTMENT') + ' - FLOOR ' + up.floor : door.label || '',
    // where to press for a lift, and where you step out of it facing into the lobby
    lifts: lifts.map((p) => ({ ...toWorld(p.x, p.z), out: { ...toWorld(p.x, p.z + 0.5), yaw: yaw + Math.PI } })),
    spots: worldSpots, storeys: b.storeys || 1,
    cameras: roomList.flatMap((r) => r.cams),
    rooms: roomList,
    /** Index of the room holding a world point, or -1 inside a partition or doorway. */
    roomAt(x, z) {
      const dx = x - ox, dz = z - oz, lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
      return roomList.findIndex((r) => lx > r.x0 + 0.08 && lx < r.x1 - 0.08 && lz > r.z0 + 0.08 && lz < r.z1 - 0.08);
    },
    centre: { x: ox, z: oz }, size: { W, D, H }, yaw,
    getGroundInfo: () => ({ height: floorY, normal: { x: 0, y: 1, z: 0 }, surface: 'tarmac', grip: 1 }),
    dispose() { group.traverse((o) => { const m = /** @type {any} */ (o); if (m.isMesh) m.geometry.dispose(); }); },
  };
}

/** The nearest door within reach that the walker faces, or null. */
export function doorNear(doors, x, z, yaw, reach = 1.6) {
  let best = null, bd = reach;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  for (const d of doors) {
    const dx = d.x - x, dz = d.z - z, dist = Math.hypot(dx, dz);
    if (dist > bd) continue;
    // in front of the door (outside), roughly facing it
    if ((x - d.x) * d.nx + (z - d.z) * d.nz < -0.2) continue;
    if (dist > 0.4 && (dx * fx + dz * fz) / dist < 0.2) continue;
    best = d; bd = dist;
  }
  return best;
}

/**
 * Put the people who are behind a door (pedestrians.insideAt) on the room's spots for the time of
 * day: a family in the kitchen at breakfast, on the sofa and at the table later, in bed at night
 * (upstairs, out of sight, in a two-storey); diners at the tables, shoppers among the shelves.
 * @returns {{who: any, spot: any, asleep: boolean}[]}
 */
export function seatOccupants(I, occupants, minuteOfDay) {
  const m = ((minuteOfDay % 1440) + 1440) % 1440, out = [], taken = new Set();
  const take = (kinds, who, asleep = false) => {
    for (const kind of kinds) {
      const free = I.spots.filter((p) => p.kind === kind && !taken.has(p) && (kind !== 'stand' || p.by));
      const s = free.length ? free[(Math.imul(who.res.id + 1, 2654435761) >>> 0) % free.length] : null;
      if (s) { taken.add(s); out.push({ who, spot: s, asleep }); return true; }
    }
    return false;
  };
  const night = m < 6 * 60 || m >= 22.5 * 60, breakfast = m >= 6 * 60 && m < 9 * 60;
  const order = [...occupants].sort((a, b) => a.res.id - b.res.id);
  let staff = 0;
  for (const o of order) {
    if (I.kind === 'home' || I.kind === 'flat') {
      if (o.why === 'home' && night) { if (I.storeys < 2 || I.kind === 'flat') take(['bed', 'sofa'], o, true); continue; }
      if (o.why === 'home' && breakfast) take(['kitchen', 'seat', 'sofa'], o);
      else if (o.why === 'home') take((o.res.id % 3 === 2 ? ['kitchen', 'seat', 'sofa'] : ['sofa', 'seat', 'kitchen']), o);
      else take(['sofa', 'seat'], o); // a friend visiting
    } else if (I.kind === 'office') {
      take(o.why === 'work' ? ['desk', 'stand'] : ['stand'], o); // at their desks; a visitor waits about
    } else if (o.why === 'work') {
      // the staff: one out on the floor (stacking shelves, waiting tables), two crossing a lobby
      // on their way up to the offices; the rest are in the back, or upstairs
      if (staff < (I.kind === 'lobby' ? 2 : 1)) { staff++; take(['stand'], o); }
    } else if (I.kind === 'lobby') {
      if (o.why !== 'home') take(['stand'], o);
    } else if (o.why === 'eat' || o.why === 'night') take(['seat', 'stand'], o);
    else take(['stand'], o);
  }
  return out;
}
