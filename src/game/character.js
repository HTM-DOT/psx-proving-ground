import * as THREE from 'three';
import { Bucket } from '../world/open/bucket.js';

// A low-poly person in the PSX style, about 1.75 m tall, built from tapered boxes. The same part
// geometries serve the player (separate meshes) and crowds (one InstancedMesh per part), so a
// pose is a list of local part matrices that either can use. People face -Z, like the cars.

const WHITE = [1, 1, 1];

/** Tapered box: bottom half-sizes (bx, bz) at y0, top half-sizes (tx, tz) at y1, centred on x. */
function taper(B, x, y0, y1, bx, bz, tx, tz, col, oz = 0) {
  const lo = [[-bx, -bz], [bx, -bz], [bx, bz], [-bx, bz]].map(([u, v]) => [x + u, y0, v + oz]);
  const hi = [[-tx, -tz], [tx, -tz], [tx, tz], [-tx, tz]].map(([u, v]) => [x + u, y1, v + oz]);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    const mx = (lo[k][0] + lo[n][0]) / 2 - x, mz = (lo[k][2] + lo[n][2]) / 2 - oz;
    B.face(lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col);
  }
  B.face(hi[0], hi[1], hi[2], hi[3], [0, 1, 0], col.map((c) => c * 1.06));
  B.face(lo[0], lo[1], lo[2], lo[3], [0, -1, 0], col.map((c) => c * 0.7));
}

const PART_DEFS = {
  // pivots: legs at the hip joints, arms at the shoulders, head at the neck, torso at the hips
  torso: (B) => { taper(B, 0, 0, 0.18, 0.17, 0.11, 0.19, 0.115, WHITE); taper(B, 0, 0.18, 0.56, 0.19, 0.115, 0.23, 0.13, WHITE); },
  head: (B) => {
    taper(B, 0, 0, 0.07, 0.05, 0.05, 0.05, 0.05, WHITE); // neck
    taper(B, 0, 0.07, 0.3, 0.1, 0.115, 0.105, 0.12, WHITE);
    const dark = [0.18, 0.15, 0.14];
    for (const s of [-1, 1]) B.face([s * 0.035 - 0.02, 0.2, -0.122], [s * 0.035 + 0.02, 0.2, -0.122], [s * 0.035 + 0.02, 0.225, -0.122], [s * 0.035 - 0.02, 0.225, -0.122], [0, 0, -1], dark); // eyes
    B.face([-0.03, 0.12, -0.121], [0.03, 0.12, -0.121], [0.03, 0.13, -0.121], [-0.03, 0.13, -0.121], [0, 0, -1], [0.55, 0.32, 0.3]); // mouth
  },
  hair: (B) => { taper(B, 0, 0.24, 0.34, 0.112, 0.128, 0.09, 0.1, WHITE); taper(B, 0, 0.13, 0.25, 0.113, 0.06, 0.112, 0.06, WHITE, 0.07); },
  sleeve: (B) => taper(B, 0, -0.3, 0, 0.055, 0.06, 0.07, 0.07, WHITE),
  forearm: (B) => { taper(B, 0, -0.58, -0.3, 0.04, 0.045, 0.048, 0.05, WHITE); taper(B, 0, -0.68, -0.58, 0.035, 0.05, 0.042, 0.05, WHITE); },
  leg: (B) => {
    taper(B, 0, -0.86, 0, 0.06, 0.065, 0.09, 0.09, WHITE);
    taper(B, 0, -0.95, -0.86, 0.06, 0.12, 0.06, 0.08, [0.35, 0.32, 0.3], -0.04); // shoe, darker than the trousers
  },
};

/** Parts in draw order: tint picks the per-person colour, swing the joint that animates it. */
export const PARTS = [
  { name: 'torso', geo: 'torso', tint: 'shirt', joint: [0, 0.95, 0], swing: 'torso' },
  { name: 'head', geo: 'head', tint: 'skin', joint: [0, 1.51, 0], swing: 'head' },
  { name: 'hair', geo: 'hair', tint: 'hair', joint: [0, 1.51, 0], swing: 'head' },
  { name: 'sleeveL', geo: 'sleeve', tint: 'shirt', joint: [-0.26, 1.47, 0], swing: 'armL' },
  { name: 'armL', geo: 'forearm', tint: 'skin', joint: [-0.26, 1.47, 0], swing: 'armL' },
  { name: 'sleeveR', geo: 'sleeve', tint: 'shirt', joint: [0.26, 1.47, 0], swing: 'armR' },
  { name: 'armR', geo: 'forearm', tint: 'skin', joint: [0.26, 1.47, 0], swing: 'armR' },
  { name: 'legL', geo: 'leg', tint: 'pants', joint: [-0.1, 0.95, 0], swing: 'legL' },
  { name: 'legR', geo: 'leg', tint: 'pants', joint: [0.1, 0.95, 0], swing: 'legR' },
];

const geoCache = new Map();
/** Shared geometry of one part (never disposed by its users). */
export function partGeometry(key) {
  if (!geoCache.has(key)) {
    const B = new Bucket();
    PART_DEFS[key](B);
    const g = B.geometry();
    g.userData.shared = true;
    geoCache.set(key, g);
  }
  return geoCache.get(key);
}

export const SKIN = [0xf0c8a0, 0xd8a47c, 0xb07850, 0x8a5634, 0x5e3a22, 0xe8b894];
export const HAIR = [0x1e1612, 0x3a2618, 0x6a4424, 0xb08850, 0x8c8a86, 0x2a2a2e, 0x5a2a14];
export const SHIRT = [0xb83a30, 0x2e5a9a, 0xd8d4c8, 0x3a6a3e, 0xd8a838, 0x5a3a6e, 0x2a2c30, 0x7a8a96, 0xc86a3a, 0x9ab0c4, 0x4a6a6a, 0xe0b0b8];
export const PANTS = [0x2a3448, 0x3a3a3c, 0x5a4a38, 0x1e1e22, 0x6a6a70, 0x2e4a6a, 0x8a7a5a];

/** A look picked deterministically from a number. */
export function lookFor(n) {
  const h = (k) => { const v = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  return {
    skin: SKIN[Math.floor(h(1) * SKIN.length)], hair: HAIR[Math.floor(h(2) * HAIR.length)],
    shirt: SHIRT[Math.floor(h(3) * SHIRT.length)], pants: PANTS[Math.floor(h(4) * PANTS.length)],
    scale: 0.92 + h(5) * 0.14,
  };
}

const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
/**
 * Local matrix of every part for a pose.
 * @param {number} phase walk cycle in radians @param {number} amp 0 standing … 1 running
 * @param {THREE.Matrix4[]} out one matrix per entry of PARTS
 * @param {{sit?: number}} [mod] sit 0..1 bends the hips and knees (benches, café chairs)
 */
export function poseParts(phase, amp, out, mod) {
  const sw = Math.sin(phase), sit = (mod && mod.sit) || 0;
  const leg = sw * 0.62 * amp, arm = sw * 0.5 * amp;
  const bob = Math.abs(Math.cos(phase)) * 0.045 * amp - sit * 0.47;
  const lean = 0.08 * amp * amp;
  const ang = {
    torso: [-lean, 0], head: [lean * 0.6, 0],
    // a positive x turn swings a limb forward (toward -Z); one-piece legs can't bend at the knee,
    // so a seated person sits on the front edge with the legs reaching down to the ground
    legL: [leg + sit * 1.05, 0], legR: [-leg + sit * 1.05, 0],
    armL: [-arm + sit * 0.35, 0.06], armR: [arm + sit * 0.35, -0.06],
  };
  for (let i = 0; i < PARTS.length; i++) {
    const P = PARTS[i], a = ang[P.swing];
    let [jx, jy, jz] = P.joint;
    jy += bob;
    if (P.swing === 'head' || P.swing === 'armL' || P.swing === 'armR') {
      // carried by the torso's lean
      const h = jy - (0.95 + bob);
      jz -= Math.sin(-lean) * h;
    }
    _e.set(a[0], 0, a[1]);
    _q.setFromEuler(_e);
    out[i].compose(_p.set(jx, jy, jz), _q, _s);
  }
  return out;
}

/** The player's body: one mesh per part in a group that the caller places and turns. */
export function createCharacterMesh(makeMat, look) {
  const root = new THREE.Group();
  root.name = 'walker';
  const mats = {};
  const meshes = PARTS.map((P) => {
    if (!mats[P.tint]) mats[P.tint] = makeMat({ vertexColors: true, color: look[P.tint] });
    const m = new THREE.Mesh(partGeometry(P.geo), mats[P.tint]);
    m.matrixAutoUpdate = false;
    m.name = P.name;
    root.add(m);
    return m;
  });
  const local = PARTS.map(() => new THREE.Matrix4());
  return {
    root,
    pose(phase, amp, mod) {
      poseParts(phase, amp, local, mod);
      for (let i = 0; i < meshes.length; i++) { meshes[i].matrix.copy(local[i]); meshes[i].matrixWorldNeedsUpdate = true; }
    },
    dispose() { for (const k in mats) mats[k].dispose(); },
  };
}
