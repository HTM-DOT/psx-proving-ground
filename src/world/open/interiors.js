import * as THREE from 'three';
import { Bucket } from './bucket.js';
import { makeRng } from './rng.js';
import { segmentBlocked } from '../../game/on_foot.js';

// Rooms behind the doors of the open city. Built on demand in a pocket far below the map;
// deterministic from the door, with baked corner AO, real point-light shadows, non-overlapping
// responsive furniture slots, functional tower elevators, living keepers/patrons, and exterior-view windows.

export const POCKET_DEPTH = 400; // metres below the street

const C = {
  white: [0.92, 0.9, 0.86], counter: [0.55, 0.36, 0.22], darkWood: [0.36, 0.24, 0.16], metal: [0.62, 0.64, 0.66],
  darkMetal: [0.3, 0.31, 0.33], red: [0.72, 0.2, 0.16], vinyl: [0.62, 0.16, 0.14], black: [0.12, 0.12, 0.13],
  green: [0.3, 0.5, 0.3], cream: [0.9, 0.84, 0.7], blue: [0.24, 0.36, 0.56], sofa: [0.42, 0.5, 0.36],
  hay: [0.78, 0.66, 0.32], crate: [0.64, 0.48, 0.28], oil: [0.18, 0.42, 0.66], amber: [0.88, 0.62, 0.18],
  bed: [0.76, 0.82, 0.88],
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

// PROP-69: Rich contextual keeper roles, real gameplay services, and multi-line dialogue pools
const KEEPER_META = {
  station: {
    role: 'ATTENDANT', service: 'repair',
    lines: [
      'ATTENDANT: TANK TOPPED, TIRES PATCHED & ENGINE SERVICED.',
      'ATTENDANT: RADIATOR FLUSHED AND COOLANT FRESH — GOOD TO ROLL.',
      'ATTENDANT: RAIN MAKES THE RING ROAD SLICK — BRAKES CHECKED.',
      'ATTENDANT: LATE-NIGHT SHIFT? FULL SERVICE COMPLETE.',
      'ATTENDANT: THAT CHASSIS TOOK A BEATING — ALL STRAIGHTENED OUT.',
    ],
  },
  garage: {
    role: 'MECHANIC', service: 'repair',
    lines: [
      'MECHANIC: CHASSIS TUNED, RADIATOR PATCHED & SUSPENSION SET.',
      'MECHANIC: NEW RUBBER ON ALL FOUR CORNERS — DRIVE SAFE.',
      'MECHANIC: ENGINE REBUILT AND COOLING LINES SEALED.',
      'MECHANIC: WET ROADS OUT THERE — ALIGNED YOUR STEERING RACK.',
      'MECHANIC: FRESH OIL AND BRAKE PADS — SHE PURRS AGAIN.',
    ],
  },
  warehouse: {
    role: 'FOREMAN', service: 'repair',
    lines: [
      'FOREMAN: SPARE PARTS FITTED FROM CRATE 4. GOOD TO ROLL.',
      'FOREMAN: PORT CARGO IS BACKED UP — WATCH THE CRANE LEGS.',
      'FOREMAN: HEAVY-DUTY RADIATOR HOSE INSTALLED.',
      'FOREMAN: RAINY SHIFT AT THE DOCKS — TAKE IT EASY OUT THERE.',
      'FOREMAN: ALL CLEAR IN BAY 2. VEHICLE SERVICED.',
    ],
  },
  diner: {
    role: 'COOK', service: 'heal',
    lines: [
      'COOK: HOT COFFEE AND PIE — HEALTH & STAMINA RESTORED.',
      'COOK: FRESH OFF THE GRILL. YOU LOOK READY TO RUN AGAIN.',
      'COOK: COME IN OUT OF THE RAIN — WARM MEAL ON THE HOUSE.',
      'COOK: LATE-NIGHT SPECIAL SERVED. FULL ENERGY RESTORED.',
      'COOK: QUIET MORNING ON THE AVENUE — COFFEE TOPPED UP.',
    ],
  },
  cafe: {
    role: 'BARISTA', service: 'heal',
    lines: [
      'BARISTA: DOUBLE ESPRESSO — HEALTH & STAMINA RESTORED.',
      'BARISTA: QUIET DAY OUT ON THE AVENUE. ENJOY THE BREW.',
      'BARISTA: RAINY WEATHER CALLS FOR A HOT LATTE — FEELING FRESH.',
      'BARISTA: FRESH PASTRIES JUST CAME OUT — STAMINA FULL.',
      'BARISTA: TAKE A BREATHER — YOU ARE BACK TO 100%.',
    ],
  },
  bar: {
    role: 'BARTENDER', service: 'heal',
    lines: [
      'BARTENDER: LONG DRIVE? STAY DRY — HEALTH & STAMINA RESTORED.',
      'BARTENDER: NIGHT CROWD IS SLOW TONIGHT. HAVE A TONIC.',
      'BARTENDER: ROUGH BUMP OUT ON THE STREET? PATCHED YOU UP.',
      'BARTENDER: RAIN DRUMMING ON THE AWNING — WARM UP IN HERE.',
      'BARTENDER: BACK ON YOUR FEET AND READY TO ROLL.',
    ],
  },
  grocery: {
    role: 'GROCER', service: 'heal',
    lines: [
      'GROCER: FRESH FRUIT & WATER — HEALTH & STAMINA RESTORED.',
      'GROCER: JUST RESTOCKED THE AISLES THIS MORNING.',
      'GROCER: GRABBED SOME SUPPLIES FOR THE ROAD — FULL ENERGY.',
      'GROCER: KEEP DRY OUT THERE IN THIS WEATHER.',
      'GROCER: ALL FRESH PRODUCE TODAY — YOU ARE GOOD TO GO.',
    ],
  },
  pharmacy: {
    role: 'PHARMACIST', service: 'heal',
    lines: [
      'PHARMACIST: FIRST-AID KIT APPLIED — FULL HEALTH RESTORED.',
      'PHARMACIST: PATCHED THOSE BRUISES RIGHT UP.',
      'PHARMACIST: STAY SAFE AROUND FAST TRAFFIC OUT THERE.',
      'PHARMACIST: ELECTROLYTES & BANDAGES — STAMINA FULL.',
      'PHARMACIST: ALL CHECKED OUT — FEELING 100%.',
    ],
  },
  barber: {
    role: 'BARBER', service: 'style',
    lines: [
      'BARBER: FRESH CUT & NEW OUTFIT — LOOKING SHARP!',
      'BARBER: NO WAIT TODAY. SWITCHED UP YOUR STYLE.',
      'BARBER: RAIN RUINED THE HAIR? FIXED YOU RIGHT UP.',
      'BARBER: NEW LOOK READY FOR THE AVENUE.',
      'BARBER: SHARP TRIM — STOP BY ANYTIME FOR ANOTHER STYLE.',
    ],
  },
  hardware: {
    role: 'CLERK', service: 'gadgets',
    lines: [
      'CLERK: GADGETS RELOADED — BARRELS, SPIKES & WINCH READY!',
      'CLERK: FRESH STEEL CABLE FOR YOUR WINCH AND EXTRA STRIPS.',
      'CLERK: HEAVY-DUTY GEAR RESTOCKED FOR THE ROAD.',
      'CLERK: RAINPROOFED YOUR TOOLS — READY TO DEPLOY.',
      'CLERK: ALL HARDWARE TOPPED UP. WATCH YOUR STEP.',
    ],
  },
  barn: {
    role: 'FARMHAND', service: 'chat',
    lines: [
      'FARMHAND: WATCH THE DIRT ROADS AFTER RAIN.',
      'FARMHAND: FRESH HAY STACKED IN THE BACK STALLS.',
      'FARMHAND: QUIET OUT IN THE FARMLAND TODAY.',
      'FARMHAND: TRACTOR IS OUT BY THE SILO — MIND THE FIELDS.',
      'FARMHAND: LONG WAY FROM DOWNTOWN OUT HERE.',
    ],
  },
  lobby: {
    role: 'RECEPTION', service: 'chat',
    lines: [
      'RECEPTION: ALL FLOORS CLEAR — USE THE ELEVATOR FOR THE ROOFTOP.',
      'RECEPTION: GREAT VIEW FROM THE ROOFTOP HELIPAD TODAY.',
      'RECEPTION: BUILDING SECURITY IS ONLINE ON ALL LEVELS.',
      'RECEPTION: STEP OVER TO THE LIFT DOORS TO RIDE UP.',
      'RECEPTION: WELCOME TO THE TOWER LOBBY.',
    ],
  },
  books: {
    role: 'BOOKSELLER', service: 'chat',
    lines: [
      'BOOKSELLER: WELCOME IN — NEW ROAD ATLASES ON THE BACK SHELF.',
      'BOOKSELLER: QUIET PLACE TO ESCAPE THE TRAFFIC NOISE.',
      'BOOKSELLER: RAINY DAYS ARE THE BEST FOR BROWSING.',
      'BOOKSELLER: EVERYTHING IS SORTED BY DISTRICT AND ROUTE.',
      'BOOKSELLER: TAKE YOUR TIME LOOKING AROUND.',
    ],
  },
  video: {
    role: 'CLERK', service: 'chat',
    lines: [
      'CLERK: BE KIND, REWIND — NEW ACTION TAPES IN AISLE ONE.',
      'CLERK: LATE RETURNS ARE HALF OFF ON RAINY NIGHTS.',
      'CLERK: CLASSIC 90S CAR CHASES RIGHT BEHIND THE COUNTER.',
      'CLERK: QUIET EVENING ON THE STRIP.',
      'CLERK: WELCOME IN — BROWSE ALL YOU LIKE.',
    ],
  },
  default: {
    role: 'CLERK', service: 'chat',
    lines: [
      'CLERK: WELCOME IN. TAKE A LOOK AROUND.',
      'CLERK: NICE DAY OUT ON THE STREET.',
      'CLERK: LET ME KNOW IF YOU NEED ANYTHING.',
      'CLERK: WATCH THE TRAFFIC WHEN YOU HEAD BACK OUT.',
      'CLERK: ALWAYS OPEN FOR NEIGHBORS.',
    ],
  },
};

/** PROP-69: Pick a contextual keeper dialogue line based on time, weather, car damage, and visit count. */
export function getKeeperLine(kind, ctx = {}) {
  const meta = KEEPER_META[kind] || KEEPER_META.default;
  const lines = meta.lines || [meta.line || 'CLERK: WELCOME IN.'];
  if (ctx.carDamaged && meta.service === 'repair' && lines.length >= 5) return lines[4];
  if (ctx.rain && lines.length >= 3) return lines[2];
  if (typeof ctx.hour === 'number' && (ctx.hour >= 21 || ctx.hour < 6) && lines.length >= 4) return lines[3];
  const idx = Math.abs(Math.floor(ctx.visitCount || 0)) % lines.length;
  return lines[idx];
}

/** PROP-68: Shop opening hours check (shops 07:00-22:00, bars 16:00-03:00, others 24h). */
export function isDoorOpen(door, gameMinute = 720) {
  if (!door) return false;
  if (door.use !== 'shop' || !door.shop) return true;
  const h = (((gameMinute % 1440) + 1440) % 1440) / 60;
  if (door.shop.type === 'bar') return h >= 16 || h < 3;
  return h >= 7 && h < 22;
}

/** PROP-70: Procedural street-view window texture (sky gradient + opposite building facade silhouette). */
let _sharedWinTex = null;
function getInteriorWindowTexture() {
  if (_sharedWinTex) return _sharedWinTex;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const g = cv.getContext('2d');
  if (!g) return null;
  // Sky gradient
  const sky = g.createLinearGradient(0, 0, 0, 128);
  sky.addColorStop(0, '#5c88b8');
  sky.addColorStop(0.55, '#9dbad4');
  sky.addColorStop(1, '#686e74');
  g.fillStyle = sky;
  g.fillRect(0, 0, 128, 128);
  // Opposite street skyline silhouette
  g.fillStyle = '#525b66';
  g.fillRect(0, 44, 34, 62);
  g.fillRect(38, 28, 46, 78);
  g.fillRect(88, 52, 40, 54);
  // Subtle opposite facade windows
  g.fillStyle = '#8fa6ba';
  for (let y = 36; y < 96; y += 12) {
    for (let x = 6; x < 122; x += 10) {
      if (x === 36 || x === 86) continue;
      g.fillRect(x, y, 5, 7);
    }
  }
  // Street horizon & mullions
  g.fillStyle = '#3b3f44';
  g.fillRect(0, 104, 128, 24);
  g.fillStyle = '#2a2c30';
  g.fillRect(62, 0, 4, 128);
  g.fillRect(0, 62, 128, 4);
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  _sharedWinTex = tex;
  return tex;
}

/**
 * Build the room behind a door.
 * @param {any} door a door from streetscape() (x, z, nx, nz, use, shop, building)
 * @param {any} mats open-world materials
 * @param {number} groundY
 */
export function buildInterior(door, mats, groundY) {
  const b = door.building || { hx: 5, hz: 5, h: 12, x: door.x, z: door.z, kind: 'shop' };
  const rng = makeRng(((door.id || 1) * 2654435761) >>> 0);
  const kind = door.use === 'shop' ? door.shop.type
    : door.use === 'station' ? 'station'
      : door.use === 'warehouse' ? 'warehouse'
        : door.use === 'barn' ? 'barn'
          : door.use === 'garage' ? 'garage'
            : door.use === 'home' && b.kind === 'house' ? 'home'
              : 'lobby';
  const isLarge = kind === 'warehouse' || kind === 'barn';
  const W = kind === 'garage'
    ? Math.max(2.8, Math.min(4.2, (b.hx || 2.8) + 0.8))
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
  const placedAABBs = []; // PROP-65: Local-space furniture AABB tracker guaranteeing 0 overlaps

  const solid = (x, z, hx, hz, h, label = 'furniture') => {
    const p = toWorld(x, z);
    colliders.push({ cx: p.x, cz: p.z, cy: floorY + h / 2, hy: h / 2, hx, hz, yaw, solid: true, label });
    if (label !== 'wall') placedAABBs.push({ x, z, hx, hz, label });
  };
  const canPlace = (x, z, hx, hz, pad = 0.04) => {
    if (x - hx < -W + 0.04 || x + hx > W - 0.04 || z - hz < -D + 0.04 || z + hz > D - 0.04) return false;
    // Keep spawn & doorway corridor clear (x=0, z=D-1.1)
    if (Math.abs(x) < hx + 0.72 && Math.abs(z - (D - 1.05)) < hz + 0.85) return false;
    for (let i = 0; i < placedAABBs.length; i++) {
      const a = placedAABBs[i];
      if (Math.abs(x - a.x) < hx + a.hx + pad && Math.abs(z - a.z) < hz + a.hz + pad) return false;
    }
    return true;
  };
  const box = (x, z, y0, y1, hx, hz, col, block = true, label = 'furniture') => {
    if (block && !canPlace(x, z, hx, hz, 0.02)) return false;
    stuff.box(x, z, y0, y1, hx, hz, 0, col);
    if (block) solid(x, z, hx, hz, y1, label);
    return true;
  };

  // PROP-65: Real floor surface material (never 'tarmac')
  const fm = (kind === 'home' || kind === 'barn') ? 'wood'
    : (kind === 'lobby' || kind === 'bar' || kind === 'video') ? 'carpet'
      : (kind === 'warehouse' || kind === 'garage' || kind === 'station') ? 'concrete'
        : 'tile';

  // Baked corner AO on floor (center brighter, perimeter darkened 0.76)
  const fCenter = [0.78, 0.76, 0.72], fEdge = [0.58, 0.56, 0.53];
  const vc = floor.v(0, 0, 0, W / 3, D / 3, fCenter);
  const v00 = floor.v(-W, 0, -D, 0, 0, fEdge);
  const v10 = floor.v(W, 0, -D, W / 1.5, 0, fEdge);
  const v11 = floor.v(W, 0, D, W / 1.5, D / 1.5, fEdge);
  const v01 = floor.v(-W, 0, D, 0, D / 1.5, fEdge);
  floor.tri(vc, v00, v10, 0, 1, 0);
  floor.tri(vc, v10, v11, 0, 1, 0);
  floor.tri(vc, v11, v01, 0, 1, 0);
  floor.tri(vc, v01, v00, 0, 1, 0);

  // Ceiling (softly lit, not flat blinding)
  glow.face([-W, H, -D], [W, H, -D], [W, H, D], [-W, H, D], [0, -1, 0], [0.44, 0.43, 0.40]);

  // Baked floor-wall junction AO on all 4 walls (0..0.85 m darkened by 0.72 -> 1.0)
  const tint = (WALL_TINT[kind] || WALL_TINT.home).map((c) => c * 0.88);
  const tintAo = tint.map((c) => c * 0.72);
  const wall = (a, b2, n) => {
    const len = Math.hypot(b2[0] - a[0], b2[1] - a[1]);
    const uMax = len / 2.4, vMid = 0.85 / 2.4, vTop = H / 2.4;
    const p0 = walls.v(a[0], 0, a[1], 0, 0, tintAo);
    const p1 = walls.v(b2[0], 0, b2[1], uMax, 0, tintAo);
    const m1 = walls.v(b2[0], 0.85, b2[1], uMax, vMid, tint);
    const m0 = walls.v(a[0], 0.85, a[1], 0, vMid, tint);
    const t1 = walls.v(b2[0], H, b2[1], uMax, vTop, tint);
    const t0 = walls.v(a[0], H, a[1], 0, vTop, tint);
    walls.quad(p0, p1, m1, m0, n[0], n[1], n[2]);
    walls.quad(m0, m1, t1, t0, n[0], n[1], n[2]);
  };
  wall([-W, -D], [W, -D], [0, 0, 1]);
  wall([-W, D], [W, D], [0, 0, -1]);
  wall([-W, -D], [-W, D], [1, 0, 0]);
  wall([W, -D], [W, D], [-1, 0, 0]);
  for (const [x, z, hx, hz] of [[0, -D - 0.2, W, 0.2], [0, D + 0.2, W, 0.2], [-W - 0.2, 0, 0.2, D], [W + 0.2, 0, 0.2, D]]) {
    solid(x, z, hx, hz, H, 'wall');
  }

  // Ceiling light fixtures
  for (let x = -W + 2; x <= W - 2; x += 4) for (let z = -D + 2; z <= D - 2; z += 4) {
    glow.face([x - 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z - 0.25], [x + 0.5, H - 0.02, z + 0.25], [x - 0.5, H - 0.02, z + 0.25], [0, -1, 0], [1, 0.98, 0.9]);
  }
  if (kind !== 'home' && kind !== 'warehouse' && kind !== 'barn' && kind !== 'garage') {
    for (const sg of [-1, 1]) {
      const x0 = sg * 1.4, x1 = sg * (W - 0.4);
      if (Math.abs(x1) - Math.abs(x0) > 0.8) {
        const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
        win.face([xa, 0.6, D - 0.02], [xb, 0.6, D - 0.02], [xb, 2.6, D - 0.02], [xa, 2.6, D - 0.02], [0, 0, -1], [1, 1, 1]);
      }
    }
  } else if (kind === 'home') {
    for (const sg of [-1, 1]) {
      const x0 = sg * 1.8, x1 = sg * 3.0;
      if (W > 3.4) {
        const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
        win.face([xa, 1.0, D - 0.02], [xb, 1.0, D - 0.02], [xb, 2.2, D - 0.02], [xa, 2.2, D - 0.02], [0, 0, -1], [1, 1, 1]);
      }
    }
  }

  // Exit door + doormat
  const dw = kind === 'home' ? 0.5 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 1.1 : 0.9;
  const dh = kind === 'home' ? 2.1 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 2.6 : 2.5;
  dr.face([dw, 0, D - 0.03], [-dw, 0, D - 0.03], [-dw, dh, D - 0.03], [dw, dh, D - 0.03], [0, 0, -1], [1, 1, 1]);
  stuff.box(0, D - 0.4, 0.002, 0.012, dw + 0.3, 0.4, 0, [0.3, 0.26, 0.22]); // doormat

  let keeper = null;
  const patrons = []; // PROP-66: Interior seated/browsing NPCs
  const elevators = []; // PROP-66: Interactive elevators in towers/midrises

  const goods = GOODS[kind];
  const shelfRow = (x, z, hx, hz, h, alongX) => {
    if (!canPlace(x, z, hx + 0.12, hz + 0.12, 0.04)) return false;
    stuff.box(x, z, 0, h, hx, hz, 0, C.darkMetal);
    solid(x, z, hx + 0.12, hz + 0.12, h);
    if (!goods) return true;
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
    return true;
  };
  const chair = (x, z, col, face) => {
    if (!canPlace(x, z, 0.22, 0.22, 0.04)) return false;
    stuff.box(x, z, 0, 0.45, 0.2, 0.2, 0, C.darkWood); stuff.box(x, z, 0.42, 0.48, 0.22, 0.22, 0, col);
    stuff.box(x + Math.sin(face) * 0.2, z + Math.cos(face) * 0.2, 0.48, 0.95, Math.abs(Math.cos(face)) * 0.22 + 0.03, Math.abs(Math.sin(face)) * 0.22 + 0.03, 0, col);
    solid(x, z, 0.22, 0.22, 0.9);
    return true;
  };
  const table = (x, z, r, top) => {
    if (!canPlace(x, z, r * 0.8, r * 0.8, 0.04)) return false;
    stuff.prism(x, z, 0, 0.72, 0.06, 6, C.darkMetal); stuff.prism(x, z, 0.72, 0.76, r, 8, top || C.white);
    solid(x, z, r * 0.8, r * 0.8, 0.76);
    return true;
  };

  if (goods) {
    // Counter by the door with the till, aisles of shelving down the room (shops & service stations)
    const cx = -W + 1.15, cz = Math.max(-D + 1.8, D - 2.0);
    if (box(cx, cz, 0, 1.0, Math.min(0.85, W * 0.28), 0.42, kind === 'station' ? C.red : C.counter)) {
      stuff.box(cx, cz, 1.0, 1.25, 0.25, 0.2, 0, C.darkMetal);
      glow.face([cx - 0.18, 1.12, cz + 0.205], [cx + 0.18, 1.12, cz + 0.205], [cx + 0.18, 1.22, cz + 0.205], [cx - 0.18, 1.22, cz + 0.205], [0, 0, 1], [0.4, 1, 0.5]);
      keeper = { x: cx - 0.1, z: cz - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };
    }
    shelfRow(0, -D + 0.48, Math.max(0.8, W - 1.1), 0.28, 2.1, true);
    const rows = Math.max(1, Math.floor((2 * W - 3.6) / 2.3));
    for (let r = 0; r < rows; r++) {
      const x = -W + 3.1 + r * 2.3;
      if (x > W - 1.45) break;
      const shz = Math.max(0.65, Math.min(D * 0.42, D - 2.0));
      shelfRow(x, -0.5, 0.28, shz, 1.75, false);
    }
    if (kind === 'grocery' || kind === 'station') {
      for (let z = -D + 1.6; z < D - 2.2; z += 1.35) {
        if (box(W - 0.48, z, 0, 2.0, 0.40, 0.56, C.white)) {
          glow.face([W - 0.90, 0.2, z - 0.52], [W - 0.90, 0.2, z + 0.52], [W - 0.90, 1.85, z + 0.52], [W - 0.90, 1.85, z - 0.52], [-1, 0, 0], [0.7, 0.9, 1]);
        }
      }
    }
    if (kind === 'station') {
      if (canPlace(-W + 0.65, -D + 2.2, 0.4, 1.1, 0.05)) {
        for (let t = 0; t < 3; t++) stuff.prism(-W + 0.65, -D + 1.35 + t * 0.85, 0, 0.72, 0.32, 8, C.black);
        solid(-W + 0.65, -D + 2.2, 0.4, 1.1, 0.75);
      }
    }
    if (kind === 'grocery') {
      // PROP-66: 2 browsing shoppers in open aisle spots
      for (const [px, pz, pyaw] of [[W - 1.65, -0.4, -Math.PI / 2], [0.9, -D + 1.5, 0]]) {
        if (canPlace(px, pz, 0.36, 0.36, 0.08)) {
          patrons.push({ ...toWorld(px, pz), yaw: pyaw + yaw, look: (door.id || 1) * 5 + patrons.length + 2, seated: false });
          solid(px, pz, 0.34, 0.34, 1.7, 'patron');
        }
      }
    }
  } else if (kind === 'warehouse') {
    const deskX = -W + 1.35, deskZ = Math.max(-D + 1.8, D - 2.1);
    if (box(deskX, deskZ, 0, 0.85, 0.8, 0.42, C.darkMetal)) {
      glow.face([deskX - 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 1.25, deskZ + 0.1], [deskX - 0.22, 1.25, deskZ + 0.1], [0, 0, 1], [0.35, 0.9, 0.6]);
      keeper = { x: deskX - 0.1, z: deskZ - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 2 };
    }
    for (let x = -W + 1.6; x <= W - 1.6; x += 2.8) {
      if (box(x, -D + 0.75, 0, 2.8, 1.05, 0.52, C.darkMetal)) {
        stuff.box(x - 0.4, -D + 0.75, 0.1, 1.1, 0.45, 0.45, 0, C.crate);
        stuff.box(x + 0.45, -D + 0.75, 1.4, 2.3, 0.45, 0.45, 0, C.crate);
      }
    }
    for (const sx of [-W + 1.4, W - 1.5]) {
      for (let z = -D + 2.8; z < D - 2.8; z += 2.2) {
        if (box(sx, z, 0, 1.05, 0.52, 0.52, C.crate)) {
          if (rng() < 0.65) stuff.box(sx + 0.05, z, 1.05, 1.9, 0.44, 0.44, 0, C.crate);
        }
      }
    }
    for (let k = 0; k < 3; k++) {
      const dz = D - 2.2 - k * 0.95;
      if (dz > -D + 1.4 && canPlace(W - 0.65, dz, 0.32, 0.32, 0.05)) {
        stuff.prism(W - 0.65, dz, 0, 0.95, 0.3, 8, k === 1 ? C.red : C.oil);
        solid(W - 0.65, dz, 0.32, 0.32, 0.95);
      }
    }
  } else if (kind === 'barn') {
    for (const sx of [-W + 1.6, W - 1.6]) {
      for (let z = -D + 1.8; z <= D - 2.4; z += 3.0) {
        box(sx, z, 0, H, 0.16, 0.16, C.darkWood);
      }
    }
    for (let z = -D + 1.2; z < D - 2.6; z += 1.65) {
      if (box(-W + 0.75, z, 0, 0.75, 0.52, 0.62, C.hay)) {
        if (rng() < 0.7) stuff.box(-W + 0.75, z, 0.75, 1.45, 0.48, 0.56, 0, C.hay);
      }
    }
    box(0, -D + 0.85, 0, 0.9, Math.min(2.4, Math.max(0.8, W - 2.2)), 0.58, C.hay);
    if (box(W - 0.75, -D + 2.2, 0, 0.9, 0.48, 1.15, C.darkWood)) {
      stuff.box(W - 0.75, -D + 2.2, 0.9, 1.15, 0.3, 0.5, 0, C.red);
      keeper = { x: W - 2.35, z: -D + 2.2, yaw: Math.PI / 2, look: (door.id || 1) * 3 + 3 };
    }
  } else if (kind === 'garage') {
    if (box(0, -D + 0.55, 0, 0.92, Math.min(1.8, W - 0.7), 0.40, C.darkWood)) {
      stuff.box(-0.5, -D + 0.55, 0.92, 1.25, 0.32, 0.22, 0, C.red);
    }
    box(-W + 0.5, -D + 1.65, 0, 1.5, 0.34, 0.48, C.red);
    if (canPlace(W - 0.55, -D + 1.55, 0.36, 0.36, 0.05)) {
      for (let t = 0; t < 3; t++) stuff.prism(W - 0.55, -D + 1.55, t * 0.26, (t + 1) * 0.26, 0.34, 8, C.black);
      solid(W - 0.55, -D + 1.55, 0.36, 0.36, 0.8);
    }
    box(W - 0.38, 0.2, 0, 1.6, 0.28, 0.82, C.darkMetal);
    keeper = { x: -0.2, z: -D + 1.45, yaw: Math.PI, look: (door.id || 1) * 3 + 4 };
  } else if (kind === 'diner' || kind === 'cafe' || kind === 'bar') {
    const cz = -D + 1.85;
    const counterHW = Math.max(1.2, W - 1.2);
    if (canPlace(0, cz, counterHW, 0.46, 0.04)) {
      stuff.box(0, cz, 0, 1.05, counterHW - 0.08, 0.4, 0, kind === 'bar' ? C.darkWood : C.cream);
      stuff.box(0, cz, 1.05, 1.1, counterHW, 0.46, 0, kind === 'bar' ? C.counter : C.red);
      solid(0, cz, counterHW, 0.46, 1.1);
    }
    for (let x = -W + 1.7; x < W - 1.4; x += 1.1) {
      if (canPlace(x, cz + 0.95, 0.20, 0.20, 0.04)) {
        stuff.prism(x, cz + 0.95, 0, 0.7, 0.05, 5, C.metal);
        stuff.prism(x, cz + 0.95, 0.7, 0.78, 0.2, 8, C.vinyl);
        solid(x, cz + 0.95, 0.20, 0.20, 0.78);
      }
    }
    box(0, -D + 0.32, 0, kind === 'bar' ? 2.2 : 1.2, W - 0.45, 0.28, C.darkWood);
    if (kind === 'bar') for (let x = -W + 0.8; x < W - 0.6; x += 0.25) stuff.prism(x, -D + 0.35, 1.25, 1.55 + rng() * 0.15, 0.05, 5, [0.2 + rng() * 0.4, 0.4 + rng() * 0.3, 0.2]);
    else glow.face([-1, 1.4, -D + 0.62], [1, 1.4, -D + 0.62], [1, 2.2, -D + 0.62], [-1, 2.2, -D + 0.62], [0, 0, 1], [1, 0.92, 0.7]);
    keeper = { x: Math.max(-W + 1.2, Math.min(W - 1.2, rng() * 2 - 1)), z: cz - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };
    for (let x = -W + 1.6; x < W - 1.2; x += 2.6) for (let z = cz + 2.4; z < D - 1.6; z += 2.3) {
      if (Math.abs(x) < 1.3 && z > D - 3) continue;
      if (table(x, z, 0.44, kind === 'diner' ? C.white : C.darkWood)) {
        const c1 = chair(x - 0.75, z, kind === 'diner' ? C.vinyl : C.counter, -Math.PI / 2);
        chair(x + 0.75, z, kind === 'diner' ? C.vinyl : C.counter, Math.PI / 2);
        // PROP-66: Seated patron at up to 3 tables
        if (c1 && patrons.length < 3 && rng() < 0.75) {
          patrons.push({ ...toWorld(x - 0.75, z), yaw: -Math.PI / 2 + yaw, look: (door.id || 1) * 7 + patrons.length + 3, seated: true });
        }
      }
    }
    // Guarantee at least 2 patrons in diner/bar/cafe if room has space
    const fallbackSpots = [[0.9, cz + 1.55], [-0.9, cz + 1.55], [1.4, D - 2.2], [-1.4, D - 2.2]];
    for (let fi = 0; fi < fallbackSpots.length && patrons.length < 2; fi++) {
      const [fx, fz] = fallbackSpots[fi];
      if (Math.abs(fx) < W - 0.6 && fz > cz + 1.1 && fz < D - 1.4 && canPlace(fx, fz, 0.34, 0.34, 0.06)) {
        patrons.push({ ...toWorld(fx, fz), yaw: yaw, look: (door.id || 1) * 7 + 9 + fi, seated: false });
        solid(fx, fz, 0.32, 0.32, 1.7, 'patron');
      }
    }
  } else if (kind === 'barber') {
    for (let z = -D + 1.5, k = 0; z < D - 2; z += 1.9, k++) {
      if (canPlace(-W + 1.2, z, 0.35, 0.35, 0.05)) {
        stuff.prism(-W + 1.2, z, 0, 0.5, 0.25, 6, C.metal);
        stuff.box(-W + 1.2, z, 0.5, 0.62, 0.32, 0.32, 0, C.vinyl);
        stuff.box(-W + 1.2 - 0.3, z, 0.62, 1.3, 0.06, 0.3, 0, C.vinyl);
        solid(-W + 1.2, z, 0.35, 0.35, 1.3);
        glow.face([-W + 0.02, 1.1, z - 0.6], [-W + 0.02, 1.1, z + 0.6], [-W + 0.02, 2.0, z + 0.6], [-W + 0.02, 2.0, z - 0.6], [1, 0, 0], [0.75, 0.82, 0.86]);
        stuff.box(-W + 0.3, z, 0.9, 1.0, 0.25, 0.6, 0, C.white);
        if (k === 0) keeper = { x: -W + 2.05, z: z + 0.55, yaw: -Math.PI / 2, look: (door.id || 1) * 3 + 1 };
      }
    }
    for (let z = -D + 1.2; z < D - 2; z += 0.9) chair(W - 0.52, z, C.blue, Math.PI / 2);
  } else if (kind === 'laundry') {
    for (let z = -D + 0.95; z < D - 1.5; z += 0.96) for (const sd of [-1, 1]) {
      const x = sd * (W - 0.46);
      if (box(x, z, 0, 0.9, 0.40, 0.40, C.white)) {
        glow.face([x - sd * 0.41, 0.25, z - 0.18], [x - sd * 0.41, 0.25, z + 0.18], [x - sd * 0.41, 0.6, z + 0.18], [x - sd * 0.41, 0.6, z - 0.18], [-sd, 0, 0], [0.55, 0.65, 0.8]);
        if (sd > 0) stuff.box(x, z, 0.9, 1.8, 0.40, 0.40, 0, C.cream);
      }
    }
    // Center folding table sized strictly to avoid overlapping washer rows or waiting chairs
    const foldHZ = Math.max(0.65, Math.min(D * 0.34, D - 2.4));
    box(0, -0.6, 0, 0.9, Math.min(0.55, Math.max(0.35, W - 1.8)), foldHZ, C.darkWood);
    keeper = null;
    if (W > 3.6) {
      for (let z = D - 2.5; z > D - 3.9; z -= 0.72) chair(0, z, C.blue, 0);
    }
  } else if (kind === 'home') {
    // PROP-66: Multi-room home layout (living room, kitchen, and partitioned bedroom nook)
    const rug = [0.55, 0.22, 0.2], sx = W - 0.6;
    stuff.box(W * 0.42, 0.1, 0.002, 0.01, Math.min(1.2, W * 0.35), 1.1, 0, rug);
    if (canPlace(sx, 0.2, 0.48, 1.15, 0.04)) {
      stuff.box(sx, 0.2, 0, 0.45, 0.45, 1.05, 0, C.sofa);
      stuff.box(W - 0.16, 0.2, 0.45, 0.95, 0.12, 1.05, 0, C.sofa);
      for (const sg of [-1, 1]) stuff.box(sx, 0.2 + sg * 1.1, 0, 0.65, 0.46, 0.14, 0, C.sofa);
      solid(sx, 0.2, 0.48, 1.18, 0.95);
    }
    box(W - 1.75, 0.2, 0, 0.42, 0.32, 0.56, C.darkWood);
    const tx = Math.max(-W + 0.55, W - 3.3);
    if (canPlace(tx, 0.2, 0.30, 0.68, 0.04)) {
      stuff.box(tx, 0.2, 0, 0.6, 0.25, 0.68, 0, C.darkWood);
      stuff.box(tx, 0.2, 0.6, 1.15, 0.28, 0.45, 0, C.black);
      solid(tx, 0.2, 0.30, 0.68, 1.15);
      glow.face([tx + 0.31, 0.66, 0.58], [tx + 0.31, 0.66, -0.18], [tx + 0.31, 1.08, -0.18], [tx + 0.31, 1.08, 0.58], [1, 0, 0], [0.45, 0.6, 0.75]);
    }
    const kw = Math.min(2.2, W - 1.1);
    if (canPlace(-W + 0.4 + kw, -D + 0.38, kw, 0.34, 0.04)) {
      stuff.box(-W + 0.4 + kw, -D + 0.38, 0, 0.9, kw, 0.32, 0, C.white);
      stuff.box(-W + 0.4 + kw, -D + 0.38, 0.9, 0.95, kw, 0.34, 0, C.darkMetal);
      solid(-W + 0.4 + kw, -D + 0.38, kw, 0.34, 0.95);
    }
    box(-W + 0.45, -D + 1.45, 0, 1.9, 0.38, 0.34, C.white); // fridge
    if (box(-W + 0.34, 0.7, 0, 1.9, 0.28, 0.85, C.darkWood)) {
      for (let k = 0; k < 18; k++) stuff.box(-W + 0.64, 0.0 + (k % 9) * 0.16, 0.4 + Math.floor(k / 9) * 0.55, 0.65 + Math.floor(k / 9) * 0.55, 0.03, 0.06, 0, GOODS.books[k % 5]);
    }
    // Internal partition wall + bedroom nook in back-right corner when room is large enough
    if (W >= 3.8 && D >= 3.6) {
      box(W - 1.9, -D + 1.9, 0, H, 0.08, 1.1, tint); // bedroom partition wall with open doorway
      if (box(W - 0.95, -D + 1.1, 0, 0.52, 0.72, 0.95, C.bed)) {
        stuff.box(W - 0.95, -D + 0.35, 0.52, 0.68, 0.62, 0.22, 0, C.white); // pillows
      }
    }
    if (canPlace(-W + 0.5, D - 0.6, 0.25, 0.25, 0.05)) {
      stuff.prism(-W + 0.5, D - 0.6, 0, 0.4, 0.2, 6, C.counter);
      stuff.blob(-W + 0.5, 0.7, D - 0.6, 0.35, 0.35, 0.35, C.green, 0.5, 3);
      solid(-W + 0.5, D - 0.6, 0.25, 0.25, 1);
    }
  } else {
    // Lobby: reception desk, functional elevators (PROP-66), mailboxes, seating
    box(-W + 1.55, 0.5, 0, 1.05, 0.48, 1.05, C.darkWood);
    keeper = { x: -W + 0.65, z: 0.5, yaw: -Math.PI / 2, look: (door.id || 1) * 3 + 1 };
    const roofY = groundY + (b.h || 24);
    const floors = [
      { name: 'GROUND LOBBY', isRoof: false, floorIdx: 0 },
      { name: 'PANORAMIC OFFICE', isRoof: false, floorIdx: 1 },
      { name: 'ROOFTOP HELIPAD', isRoof: true, floorIdx: 2, roofY, worldX: b.x, worldZ: b.z },
    ];
    for (const sd of [-1, 1]) {
      const x = sd * 1.3;
      stuff.box(x, -D + 0.04, 0, 2.4, 0.65, 0.04, 0, C.metal);
      stuff.box(x, -D + 0.09, 0, 2.4, 0.015, 0.02, 0, C.darkMetal);
      glow.face([x - 0.15, 2.6, -D + 0.03], [x + 0.15, 2.6, -D + 0.03], [x + 0.15, 2.75, -D + 0.03], [x - 0.15, 2.75, -D + 0.03], [0, 0, 1], [1, 0.7, 0.3]);
      // Interactive elevator call panel
      elevators.push({ ...toWorld(x, -D + 0.85), label: 'ELEVATOR', floors, currentFloor: 0, roofY });
    }
    for (let k = 0; k < 24; k++) stuff.box(W - 0.05, -1.4 + (k % 8) * 0.32, 0.9 + Math.floor(k / 8) * 0.3, 1.15 + Math.floor(k / 8) * 0.3, 0.04, 0.14, 0, C.metal);
    for (const z of [D - 1.2, -D + 1.4]) {
      if (canPlace(W - 0.6, z, 0.3, 0.3, 0.05)) {
        stuff.prism(W - 0.6, z, 0, 0.5, 0.28, 6, C.counter);
        stuff.blob(W - 0.6, 1.0, z, 0.45, 0.6, 0.45, C.green, 0.5, z | 0);
        solid(W - 0.6, z, 0.3, 0.3, 1.4);
      }
    }
    box(0, 1.1, 0, 0.45, 0.95, 0.24, C.darkWood);
  }

  // Solid collider around the keeper so the player cannot walk through them (nudge if touching furniture)
  if (keeper) {
    if (!canPlace(keeper.x, keeper.z, 0.34, 0.34, 0.01)) {
      const nudges = [[0, 0.4], [0, -0.4], [-0.4, 0], [0.4, 0], [-0.5, 0.5], [0.5, 0.5], [0, 0.8]];
      for (let i = 0; i < nudges.length; i++) {
        const nx = keeper.x + nudges[i][0], nz = keeper.z + nudges[i][1];
        if (Math.abs(nx) < W - 0.5 && Math.abs(nz) < D - 0.5 && canPlace(nx, nz, 0.34, 0.34, 0.01)) {
          keeper.x = nx; keeper.z = nz;
          break;
        }
      }
    }
    solid(keeper.x, keeper.z, 0.34, 0.34, 1.75, 'keeper');
  }

  // PROP-65: Enable castShadow & receiveShadow on interior geometry
  const add = (B, mat, name, cast = false, recv = true) => {
    if (!B.empty()) {
      const m = new THREE.Mesh(B.geometry(), mat);
      m.name = name;
      m.castShadow = cast;
      m.receiveShadow = recv;
      group.add(m);
    }
  };
  const floorMat = fm === 'wood' ? mats.floorWood
    : fm === 'carpet' ? mats.floorCarpet
      : fm === 'concrete' ? (mats.concrete || mats.floorTile)
        : mats.floorTile;
  add(floor, floorMat, 'floor', false, true);
  add(walls, mats.wall, 'walls', false, true);
  add(stuff, mats.interiorProps || mats.props, 'furniture', true, true);
  add(glow, mats.glow, 'lights', false, false);

  // PROP-70: Textured exterior street-view windows (replaces flat MeshBasicMaterial)
  let windowMat = null;
  if (!win.empty()) {
    const winTex = getInteriorWindowTexture();
    windowMat = new THREE.MeshLambertMaterial({
      color: 0xd8e6f4,
      map: winTex || null,
      emissive: 0x3a526e,
      emissiveIntensity: 0.55,
      vertexColors: true,
    });
    add(win, windowMat, 'windows', false, false);
  }
  const doorMat = kind === 'home' ? mats.doorHouse
    : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? (mats.doorGarage || mats.doorLobby)
      : kind === 'lobby' ? mats.doorLobby
        : mats.doorShop;
  add(dr, doorMat, 'exit-door', false, true);

  // PROP-65: Warm directional interior lighting + shadow-casting ceiling PointLight
  const isWarmIntimate = kind === 'bar' || kind === 'cafe' || kind === 'home' || kind === 'diner';
  const hemiLight = new THREE.HemisphereLight(isWarmIntimate ? 0xffe9c8 : 0xfff6e8, 0x3b332a, isWarmIntimate ? 0.46 : 0.54);
  hemiLight.name = 'interior-hemi';
  group.add(hemiLight);
  const ceilLight = new THREE.PointLight(isWarmIntimate ? 0xffe4b5 : 0xfff2dc, isWarmIntimate ? 1.12 : 1.20, isLarge ? 32 : 24);
  ceilLight.position.set(0, H - 0.35, 0);
  ceilLight.castShadow = true;
  if (ceilLight.shadow) {
    ceilLight.shadow.mapSize.width = 256;
    ceilLight.shadow.mapSize.height = 256;
    ceilLight.shadow.bias = -0.002;
    if (ceilLight.shadow.camera) {
      ceilLight.shadow.camera.near = 0.25;
      ceilLight.shadow.camera.far = isLarge ? 26 : 18;
    }
  }
  ceilLight.name = 'interior-point';
  group.add(ceilLight);
  const accentLight = new THREE.PointLight(0xffd89c, 0.42, 14);
  accentLight.position.set(keeper ? keeper.x : 0, H - 0.55, keeper ? keeper.z : D * 0.35);
  accentLight.name = 'interior-accent';
  group.add(accentLight);

  const _winDay = new THREE.Color(0xd8e6f4);
  const _winNight = new THREE.Color(0x283854);
  const _winEmDay = new THREE.Color(0x3a526e);
  const _winEmNight = new THREE.Color(0x0c1426);
  const _ceilDay = new THREE.Color(isWarmIntimate ? 0xffe4b5 : 0xfff2dc);
  const _ceilNight = new THREE.Color(isWarmIntimate ? 0xffcfa0 : 0xffe4b8);
  function setExteriorNight(night) {
    const n = Math.max(0, Math.min(1, night || 0));
    if (windowMat) {
      windowMat.color.copy(_winDay).lerp(_winNight, n);
      windowMat.emissive.copy(_winEmDay).lerp(_winEmNight, n);
    }
    ceilLight.color.copy(_ceilDay).lerp(_ceilNight, n);
    ceilLight.intensity = (isWarmIntimate ? 1.12 : 1.20) + n * 0.16;
    hemiLight.intensity = (isWarmIntimate ? 0.46 : 0.54) - n * 0.08;
    accentLight.intensity = 0.40 + n * 0.20;
  }

  const km = KEEPER_META[kind] || KEEPER_META.default;
  const kw = keeper
    ? {
        ...toWorld(keeper.x, keeper.z),
        yaw: keeper.yaw + yaw,
        look: keeper.look,
        role: km.role,
        service: km.service,
        line: km.lines[0],
        lines: km.lines,
        kind,
        visitCount: 0,
      }
    : null;
  const spawn = { ...toWorld(0, D - 1.1), yaw: yaw }; // facing into the room (-local Z)
  const exit = toWorld(0, D - 0.3);
  const _giIndoor = { height: floorY, normal: { x: 0, y: 1, z: 0 }, surface: fm, grip: 1, indoor: true };
  return {
    kind, group, colliders, placedAABBs, floorY, surface: fm, spawn, exit,
    keeper: kw, patrons, elevators, label: door.label || '',
    centre: { x: ox, z: oz }, size: { W, D, H }, yaw,
    setExteriorNight,
    getGroundInfo: () => _giIndoor,
    dispose() {
      group.traverse((o) => { const m = /** @type {any} */ (o); if (m.isMesh && m.geometry) m.geometry.dispose(); });
      if (windowMat) windowMat.dispose();
    },
  };
}

/**
 * PROP-68: The nearest unoccluded door within reach that the walker roughly faces, or null.
 * Optional `cols` + `refY` enforce segment-vs-OBB occlusion so walls/cars block entry.
 */
export function doorNear(doors, x, z, yaw, reach = 1.85, cols = null, refY = 0) {
  if (!doors || !doors.length) return null;
  let best = null, bd = reach;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  for (let i = 0; i < doors.length; i++) {
    const d = doors[i];
    const tx = -d.nz, tz = d.nx;
    const hw = (d.w || 1.2) * 0.5;
    const along = Math.max(-hw, Math.min(hw, (x - d.x) * tx + (z - d.z) * tz));
    const px = d.x + tx * along, pz = d.z + tz * along;
    const dx = px - x, dz = pz - z, dist = Math.hypot(dx, dz);
    if (dist > bd) continue;
    // in front of the door (outside), roughly facing it (relaxed when very close)
    if ((x - d.x) * d.nx + (z - d.z) * d.nz < -0.25) continue;
    if (dist > 0.75 && (dx * fx + dz * fz) / dist < 0.05) continue;
    // PROP-68: Occlusion raycast from walker to door point (slightly in front of facade so the building's own wall doesn't self-occlude)
    if (cols && segmentBlocked(x, z, px + d.nx * 0.18, pz + d.nz * 0.18, refY, cols, 0.10)) continue;
    best = d; bd = dist;
  }
  return best;
}
