import { Bucket } from './bucket.js';

// The street furniture kit: low-poly geometry for every prop kind in streetscape.js, built once
// and shared by all chunks (marked userData.shared so chunk disposal leaves it alone).
// Local frame: ground at y = 0, the prop's front faces +Z, x runs along the street.
// Colours are vertex colours over a light grime texture (UVs in metres / 0.5).

const UV = 0.5;
const C = {
  iron: [0.22, 0.23, 0.25], steel: [0.55, 0.57, 0.6], dark: [0.1, 0.1, 0.11], wood: [0.55, 0.38, 0.22],
  concrete: [0.68, 0.67, 0.64], red: [0.72, 0.13, 0.1], green: [0.16, 0.32, 0.2], white: [0.92, 0.92, 0.9],
  glass: [0.42, 0.55, 0.62], yellow: [0.9, 0.72, 0.15], blue: [0.15, 0.3, 0.6], leaf: [0.3, 0.46, 0.22],
  bark: [0.36, 0.27, 0.19], soil: [0.26, 0.2, 0.15],
};
const mul = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

/** PROP-066: Organic layered foliage canopy (inner volume clusters + 4 angled alpha-cutout leaf cards). */
function buildTreeCanopy(b, lawn) {
  const leaf = lawn ? [0.27, 0.42, 0.2] : C.leaf;
  const startUv = b.vCount;
  b.blob(0, 3.7, 0, 1.48, 1.12, 1.42, leaf, 0.36, 1);
  b.blob(0.45, 4.55, -0.24, 1.12, 0.92, 1.08, mul(leaf, 1.12), 0.38, 2);
  b.blob(-0.38, 4.3, 0.30, 1.04, 0.86, 1.02, mul(leaf, 0.94), 0.35, 3);
  // Keep inner 3D cluster UVs inside the opaque leafy core of mats.foliage (alphaTest = 0.45)
  for (let vi = startUv; vi < b.vCount; vi++) {
    const ui = vi * 2;
    b._uv[ui] = 0.28 + (((b._uv[ui] % 1) + 1) % 1) * 0.44;
    b._uv[ui + 1] = 0.28 + (((b._uv[ui + 1] % 1) + 1) % 1) * 0.44;
  }
  // 4 intersecting alpha-cutout foliage cards for an organic serrated silhouette
  const lo = mul(leaf, 0.88), hi = mul(leaf, 1.14);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI + (lawn ? 0.22 : 0.08);
    const c = Math.cos(a) * 1.92, s = Math.sin(a) * 1.92;
    const ox = Math.sin(a) * (k % 2 ? 0.14 : -0.14), oz = -Math.cos(a) * (k % 2 ? 0.14 : -0.14);
    const v0 = b.v(-c + ox, 2.05, -s + oz, 0, 0, lo);
    const v1 = b.v(c + ox, 2.05, s + oz, 1, 0, lo);
    const v2 = b.v(c - ox * 0.5, 5.85, s - oz * 0.5, 1, 1, hi);
    const v3 = b.v(-c - ox * 0.5, 5.85, -s - oz * 0.5, 0, 1, hi);
    b.quad(v0, v1, v2, v3, -s, 0.15, c);
  }
}

function tree(b, lawn) {
  buildTreeCanopy(b, lawn);
}

const urbanTreeCache = new Map();
/**
 * PROP-062 & PROP-066: Split urban tree geometry into [trunkGeo, grateGeo, canopyGeo]
 * so bark trunk -> mats.bark, iron grate -> mats.street, and layered canopy -> mats.foliage.
 */
export function urbanTreeGeometry(lawn = false) {
  const key = lawn ? 'lawn' : 'street';
  if (urbanTreeCache.has(key)) return urbanTreeCache.get(key);
  const trunk = new Bucket();
  const barkTint = [0.94, 0.90, 0.85];
  // Root flare + 6-sided tapered trunk
  trunk.prism(0, 0, -0.18, 0.38, 0.20, 6, mul(barkTint, 0.82), { r1: 0.145, uv: 1.0, cap: false });
  trunk.prism(0, 0, 0.38, 2.85, 0.145, 6, barkTint, { r1: 0.085, uv: 1.2, cap: false });
  // 3 short upper branches anchoring the crown
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4;
    const bx = Math.cos(a) * 0.36, bz = Math.sin(a) * 0.36;
    trunk.prism(bx, bz, 2.45, 3.45, 0.065, 5, mul(barkTint, 0.88), { r1: 0.035, uv: 1.0, cap: false });
  }
  const trunkGeo = trunk.geometry();
  trunkGeo.userData.shared = true;

  let grateGeo = null;
  if (!lawn) {
    const grate = new Bucket();
    grate.box(0, 0, -0.18, 0.025, 0.62, 0.62, 0, C.iron, UV);
    grate.box(0, 0, 0.025, 0.038, 0.46, 0.46, 0, C.soil, UV);
    grateGeo = grate.geometry();
    grateGeo.userData.shared = true;
  }

  const canopy = new Bucket();
  buildTreeCanopy(canopy, lawn);
  const canopyGeo = canopy.geometry();
  canopyGeo.userData.shared = true;

  const out = [trunkGeo, grateGeo, canopyGeo];
  urbanTreeCache.set(key, out);
  return out;
}

const BUILDERS = {
  // ---- yards: 2 m fence runs along the lot front, garden things ----
  picket: (b) => { // white picket fence: posts, two rails, pointed boards
    const w = [0.93, 0.93, 0.9];
    for (const sx of [-1, 1]) b.box(sx * 0.97, 0, -0.18, 1.08, 0.05, 0.05, 0, w, UV);
    for (const y of [0.28, 0.74]) b.box(0, -0.04, y, y + 0.07, 1.0, 0.018, 0, mul(w, 0.92));
    for (let k = 0; k < 5; k++) {
      const x = -0.8 + k * 0.4;
      b.box(x, 0, 0.02, 0.96, 0.055, 0.014, 0, w);
    }
  },
  hedge: (b, v) => { // clipped privet: a box with a softened top
    const g = [[0.2, 0.36, 0.17], [0.24, 0.4, 0.2], [0.18, 0.32, 0.2]][v % 3];
    b.box(0, 0, -0.18, 0.92, 1.02, 0.38, 0, g, UV);
    for (const x of [-0.5, 0.5]) b.blob(x, 0.92, 0, 0.56, 0.16, 0.4, mul(g, 1.08), 0.3, 3 + v);
  },
  lowWall: (b, v) => { // garden wall in brick or stone, with a concrete coping
    const c = [[0.62, 0.36, 0.28], [0.66, 0.62, 0.55], [0.55, 0.5, 0.46]][v % 3];
    b.box(0, 0, -0.18, 0.62, 1.0, 0.16, 0, c, UV);
    b.box(0, 0, 0.62, 0.7, 1.02, 0.2, 0, C.concrete);
  },
  shrub: (b, v) => {
    const g = [[0.24, 0.42, 0.2], [0.3, 0.44, 0.18], [0.2, 0.36, 0.24], [0.36, 0.46, 0.22]][v % 4];
    b.blob(0, 0.42, 0, 0.55, 0.42, 0.5, g, 0.45, 5 + v);
    if (v === 3) for (let k = 0; k < 5; k++) b.box(Math.cos(k * 1.3) * 0.35, Math.sin(k * 1.3) * 0.3, 0.6, 0.72, 0.06, 0.06, 0, [[0.95, 0.4, 0.55], [1.0, 0.9, 0.4], [0.95, 0.95, 0.95]][k % 3]);
  },
  flowerbed: (b, v) => { // a strip of soil with flowers along the house
    b.box(0, 0, -0.18, 0.12, 1.0, 0.32, 0, C.soil, UV);
    const fl = [[0.95, 0.35, 0.45], [1.0, 0.85, 0.3], [0.95, 0.95, 0.95], [0.75, 0.45, 0.9]];
    for (let k = 0; k < 4; k++) {
      const x = -0.75 + k * 0.5, z = (k % 2 ? 0.1 : -0.1);
      b.box(x, z, 0.1, 0.36, 0.09, 0.09, 0, fl[(k + v) % 4]);
    }
  },
  shed: (b, v) => { // garden shed: plank walls, door, felt roof
    const c = [[0.55, 0.38, 0.24], [0.45, 0.55, 0.45], [0.85, 0.82, 0.74]][v % 3];
    b.box(0, 0, -0.18, 2.0, 1.2, 1.0, 0, c, UV);
    b.box(0, 1.0, 0.05, 1.85, 0.42, 0.02, 0, mul(c, 0.75));
    b.box(0.25, 1.02, 0.9, 0.98, 0.04, 0.02, 0, C.steel);
    b.box(0, 0, 2.0, 2.12, 1.32, 1.12, 0, [0.22, 0.22, 0.24]);
    b.box(0, 0, 2.12, 2.24, 1.32, 0.6, 0, [0.22, 0.22, 0.24]);
  },
  swing: (b) => { // children's swing set
    const f = [0.75, 0.2, 0.16], t = [0.9, 0.86, 0.3];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * 1.45, sz * 0.55, -0.18, 2.1, 0.04, 0.04, 0, f);
    b.box(0, 0, 2.05, 2.15, 1.5, 0.05, 0, f);
    for (const x of [-0.6, 0.6]) {
      for (const dx of [-0.2, 0.2]) b.box(x + dx, 0, 0.45, 2.05, 0.008, 0.008, 0, C.steel);
      b.box(x, 0, 0.42, 0.48, 0.24, 0.1, 0, t);
    }
  },
  bbq: (b) => { // kettle grill on three legs
    for (let k = 0; k < 3; k++) { const a = k * 2.09; b.box(Math.cos(a) * 0.18, Math.sin(a) * 0.18, -0.18, 0.6, 0.02, 0.02, 0, C.dark); }
    b.prism(0, 0, 0.55, 0.78, 0.26, 8, [0.12, 0.12, 0.13], { r1: 0.28, cap: false, bottom: true });
    b.prism(0, 0, 0.78, 0.8, 0.28, 8, [0.12, 0.12, 0.13], { dome: 0.16 });
    b.box(0, 0, 0.98, 1.0, 0.06, 0.03, 0, C.steel);
  },
  clothesline: (b, v) => { // two T-posts, three lines, a few things drying
    for (const sx of [-1, 1]) { b.box(sx * 2, 0, -0.18, 1.8, 0.04, 0.04, 0, C.steel); b.box(sx * 2, 0, 1.72, 1.78, 0.03, 0.45, 0, C.steel); }
    for (const z of [-0.4, 0, 0.4]) b.box(0, z, 1.74, 1.755, 2.0, 0.005, 0, C.white);
    const cl = [[0.92, 0.92, 0.9], [0.4, 0.55, 0.85], [0.9, 0.45, 0.4], [0.95, 0.85, 0.4], [0.5, 0.75, 0.5]];
    for (let k = 0; k < 5; k++) { const x = -1.6 + k * 0.75 + (v % 2) * 0.2, z = [-0.4, 0, 0.4][(k + v) % 3]; b.box(x, z, 1.05 + (k % 2) * 0.2, 1.74, 0.22 + (k % 3) * 0.06, 0.01, 0, cl[(k + v) % 5]); }
  },
  streetlight: (b) => {
    // PROP-067: 6-sided tapered pole with base flange + cantilever arm + diagonal brace + sodium lamp head
    b.prism(0, 0, -0.18, 0.28, 0.175, 6, C.iron, { r1: 0.135, uv: UV });
    b.prism(0, 0, 0.28, 7.1, 0.12, 6, C.steel, { r1: 0.065, cap: false, uv: UV });
    b.box(0, 0.65, 6.98, 7.1, 0.055, 0.72, 0, C.steel, UV);
    b.face([-0.03, 6.35, 0.08], [0.03, 6.35, 0.08], [0.03, 6.98, 0.78], [-0.03, 6.98, 0.78], [0, -0.7, 0.7], C.steel);
    b.box(0, 1.35, 6.94, 7.14, 0.22, 0.36, 0, C.iron, UV);
    b.face([-0.17, 6.92, 1.07], [0.17, 6.92, 1.07], [0.17, 6.92, 1.63], [-0.17, 6.92, 1.63], [0, -1, 0], [1.45, 1.35, 1.05]);
  },
  trafficlight: (b) => {
    // PROP-067 + A35: 6-sided pole + mast arm + gusset brace + circular hooded 3-lens housings
    b.prism(0, 0, -0.18, 0.28, 0.185, 6, C.iron, { r1: 0.145, uv: UV });
    b.prism(0, 0, 0.28, 5.65, 0.13, 6, C.iron, { r1: 0.085, cap: false, uv: UV });
    b.box(-1.35, 0, 5.35, 5.5, 1.4, 0.07, 0, C.iron, UV);
    b.face([-0.10, 4.75, -0.04], [-0.10, 4.75, 0.04], [-0.95, 5.35, 0.04], [-0.95, 5.35, -0.04], [-0.6, -0.8, 0], C.iron);
    const lensColors = [[0.92, 0.16, 0.12], [0.96, 0.72, 0.12], [0.16, 0.86, 0.34]];
    for (const [hx, y0] of [[-2.3, 4.35], [0, 3.1]]) {
      // Backplate & housing
      b.box(hx, 0.05, y0, y0 + 1.12, 0.23, 0.18, 0, C.dark, UV);
      for (let li = 0; li < 3; li++) {
        const ly = y0 + 0.90 - li * 0.33;
        const lCol = lensColors[li];
        // Circular 8-sided lens face on +Z front (z = 0.245)
        const cV = b.v(hx, ly, 0.245, 0.5, 0.5, lCol);
        const ring = [];
        const rL = 0.095;
        for (let k = 0; k <= 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          ring.push(b.v(hx + Math.cos(a) * rL, ly + Math.sin(a) * rL, 0.245, 0.5 + Math.cos(a) * 0.4, 0.5 + Math.sin(a) * 0.4, lCol));
        }
        for (let k = 0; k < 8; k++) b.tri(cV, ring[k], ring[k + 1], 0, 0, 1);
        // Protruding semicircular visor hood over the upper half of each circular lens
        const rH = 0.12;
        for (let k = 0; k < 4; k++) {
          const a0 = (k / 4) * Math.PI, a1 = ((k + 1) / 4) * Math.PI;
          const x0 = hx + Math.cos(a0) * rH, yA = ly + Math.sin(a0) * rH;
          const x1 = hx + Math.cos(a1) * rH, yB = ly + Math.sin(a1) * rH;
          const zBack = 0.23, zTip = 0.41;
          const v0 = b.v(x0, yA, zBack, 0, 0, C.iron);
          const v1 = b.v(x1, yB, zBack, 0.25, 0, C.iron);
          const v2 = b.v(x1, yB, zTip, 0.25, 0.5, C.dark);
          const v3 = b.v(x0, yA, zTip, 0, 0.5, C.dark);
          const am = (a0 + a1) * 0.5;
          b.quad(v0, v1, v2, v3, Math.cos(am), Math.sin(am), 0);
        }
      }
    }
  },
  tree: (b) => tree(b, false),
  lawnTree: (b) => tree(b, true),
  hydrant: (b) => {
    // PROP-067: 8-sided hydrant with base flange, domed bonnet, top nut, and side nozzles
    b.prism(0, 0, -0.18, 0.10, 0.165, 8, mul(C.red, 0.85), { uv: UV });
    b.prism(0, 0, 0.10, 0.66, 0.13, 8, C.red, { dome: 0.08, uv: UV });
    b.prism(0, 0, 0.72, 0.79, 0.045, 6, C.steel, { uv: UV });
    b.box(0, 0, 0.38, 0.48, 0.21, 0.06, 0, mul(C.red, 0.9));
  },
  bollard: (b) => {
    // PROP-067: 6-sided cylindrical bollard with base collar & reflective top band
    b.prism(0, 0, -0.18, 0.08, 0.125, 6, C.dark, { uv: UV });
    b.prism(0, 0, 0.08, 0.9, 0.10, 6, C.iron, { dome: 0.05, uv: UV });
    b.prism(0, 0, 0.72, 0.80, 0.106, 6, C.yellow, { cap: false, uv: UV });
  },
  meter: (b) => {
    b.box(0, 0, -0.18, 1.05, 0.035, 0.035, 0, C.steel);
    b.box(0, 0, 1.05, 1.46, 0.11, 0.09, 0, C.steel, UV);
  },
  mailbox: (b) => {
    b.box(0, 0, -0.18, 1.06, 0.25, 0.22, 0, C.blue, UV);
    // PROP-076: >= 22 mm clearance from front face (z = 0.22) to prevent Z-fighting
    b.face([-0.14, 0.44, 0.242], [0.14, 0.44, 0.242], [0.14, 0.68, 0.242], [-0.14, 0.68, 0.242], [0, 0, 1], C.white);
  },
  mailboxPost: (b) => {
    b.box(0, 0, -0.18, 1.0, 0.05, 0.05, 0, C.wood, UV);
    b.box(0, 0.05, 1.0, 1.24, 0.12, 0.24, 0, [0.2, 0.2, 0.22], UV);
    b.box(0.13, 0.12, 1.12, 1.32, 0.01, 0.04, 0, C.red);
  },
  phone: (b) => {
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(sx * 0.42, sz * 0.42, -0.18, 2.3, 0.04, 0.04, 0, C.steel);
    b.box(0, 0, 2.15, 2.35, 0.46, 0.46, 0, [0.7, 0.72, 0.74], UV);
    b.box(0, 0.495, 2.18, 2.32, 0.38, 0.015, 0, [0.9, 0.8, 0.25]); // lit header (>= 20 mm proud of z=0.46)
    for (const [x, z, hx, hz] of [[-0.43, 0, 0.005, 0.38], [0.43, 0, 0.005, 0.38], [0, -0.43, 0.38, 0.005]]) b.box(x, z, 0.25, 2.1, hx, hz, 0, C.glass);
    b.box(0, -0.38, 1.1, 1.5, 0.12, 0.05, 0, C.dark); // the phone
    b.box(0, 0, -0.18, 0.04, 0.46, 0.46, 0, C.concrete);
  },
  shelter: (b) => {
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(sx * 1.85, sz * 0.65, -0.18, 2.45, 0.05, 0.05, 0, C.steel);
    b.box(0, 0, 2.45, 2.6, 2.05, 0.85, 0, [0.6, 0.62, 0.66], UV); // roof
    b.box(0, 0.8, 2.48, 2.58, 2.0, 0.04, 0, [0.15, 0.3, 0.55]); // fascia
    b.box(0, -0.68, 0.15, 2.3, 1.8, 0.01, 0, C.glass); // back glass
    b.box(-1.85, 0, 0.15, 2.3, 0.01, 0.6, 0, C.glass);
    b.box(1.85, -0.1, 0.25, 2.25, 0.03, 0.5, 0, [0.95, 0.9, 0.82]); // ad panel frame
    b.box(1.905, -0.1, 0.4, 2.1, 0.012, 0.42, 0, [0.85, 0.35, 0.25]);
    b.box(1.795, -0.1, 0.4, 2.1, 0.012, 0.42, 0, [0.25, 0.45, 0.7]);
    b.box(0, -0.35, 0.42, 0.48, 1.3, 0.2, 0, C.wood, UV); // bench
    for (const sx of [-1, 1]) b.box(sx * 1.1, -0.35, -0.18, 0.42, 0.04, 0.15, 0, C.iron);
  },
  busSign: (b) => {
    b.prism(0, 0, -0.18, 2.8, 0.035, 5, C.steel, { cap: false });
    b.box(0, 0, 2.2, 2.75, 0.24, 0.02, 0, C.white);
    b.box(0, 0.052, 2.5, 2.7, 0.2, 0.012, 0, [0.15, 0.45, 0.3]);
    b.box(0, 0.052, 2.25, 2.45, 0.08, 0.012, 0, [0.15, 0.3, 0.55]);
  },
  stopSign: (b) => {
    b.prism(0, 0, -0.18, 2.05, 0.035, 5, C.steel, { cap: false });
    const oct = (r, z, col) => {
      const c = b.v(0, 2.05, z, 0.5, 0.5, col), ring = [];
      for (let k = 0; k <= 8; k++) { const a = (k / 8) * Math.PI * 2 + Math.PI / 8; ring.push(b.v(Math.cos(a) * r, 2.05 + Math.sin(a) * r, z, 0, 0, col)); }
      for (let k = 0; k < 8; k++) b.tri(c, ring[k], ring[k + 1], 0, 0, z > 0 ? 1 : -1);
    };
    oct(0.33, 0.05, C.white);
    oct(0.29, 0.08, [0.78, 0.1, 0.08]);
    oct(0.33, -0.02, C.steel); // back face (-Z)
    // PROP-59: Lightweight front bar emblem (replaces 15 3D boxes)
    b.face([-0.20, 2.01, 0.095], [0.20, 2.01, 0.095], [0.20, 2.09, 0.095], [-0.20, 2.09, 0.095], [0, 0, 1], C.white);
  },
  bench: (b) => {
    for (const sx of [-1, 1]) b.box(sx * 0.78, 0.0, -0.18, 0.42, 0.05, 0.22, 0, C.iron);
    b.box(0, 0.02, 0.42, 0.48, 0.9, 0.2, 0, C.wood, UV);
    b.box(0, -0.22, 0.55, 0.84, 0.9, 0.035, 0, mul(C.wood, 0.95), UV);
  },
  bin: (b) => {
    // PROP-067: 8-sided tapered trash bin with rolled top rim collar
    b.prism(0, 0, -0.18, 0.94, 0.27, 8, [0.18, 0.3, 0.2], { cap: true, uv: UV, r1: 0.31, top: [0.05, 0.05, 0.05] });
    b.prism(0, 0, 0.88, 0.94, 0.325, 8, C.dark, { cap: false, uv: UV });
  },
  newsbox: (b, v) => {
    const col = [[0.75, 0.15, 0.12], [0.15, 0.32, 0.62], [0.88, 0.7, 0.15], [0.85, 0.85, 0.82]][v || 0];
    b.box(0, 0, -0.18, 0.45, 0.06, 0.06, 0, C.iron);
    b.box(0, 0, 0.45, 1.04, 0.22, 0.2, 0, col, UV);
    // PROP-076: >= 22 mm clearance from front face (z = 0.20) to eliminate Z-fighting
    b.face([-0.16, 0.68, 0.222], [0.16, 0.68, 0.222], [0.16, 0.92, 0.222], [-0.16, 0.92, 0.222], [0, 0, 1], [0.78, 0.78, 0.74]);
  },
  planter: (b, v) => {
    const pot = [C.concrete, [0.62, 0.34, 0.22], [0.45, 0.32, 0.2]][v || 0];
    b.box(0, 0, -0.18, 0.55, 0.42, 0.42, 0, pot, UV);
    b.box(0, 0, 0.5, 0.56, 0.36, 0.36, 0, C.soil);
    b.blob(0, 0.85, 0, 0.42, 0.38, 0.42, [0.26, 0.42, 0.2], 0.5, v + 5);
    if (v === 1) b.blob(0.12, 1.05, 0.08, 0.15, 0.12, 0.15, [0.85, 0.3, 0.35], 0.3, 9);
  },
  board: (b) => { // A-frame sign leaning both ways
    for (const sz of [-1, 1]) b.face([-0.3, 0, sz * 0.25], [0.3, 0, sz * 0.25], [0.3, 0.95, sz * 0.03], [-0.3, 0.95, sz * 0.03], [0, 0.2, sz], [0.12, 0.12, 0.12]);
    for (const sz of [-1, 1]) for (let k = 0; k < 3; k++) b.face([-0.2, 0.35 + k * 0.17, sz * (0.205 - k * 0.032)], [0.18 - k * 0.05, 0.35 + k * 0.17, sz * (0.205 - k * 0.032)], [0.18 - k * 0.05, 0.39 + k * 0.17, sz * (0.2 - k * 0.032)], [-0.2, 0.39 + k * 0.17, sz * (0.2 - k * 0.032)], [0, 0.2, sz], [0.92, 0.9, 0.85]);
  },
  table: (b) => {
    b.prism(0, 0, -0.18, 0.72, 0.03, 5, C.iron, { cap: false });
    b.prism(0, 0, 0.72, 0.75, 0.38, 8, [0.85, 0.85, 0.82], { uv: UV });
    for (const sx of [-1, 1]) {
      const x = sx * 0.62;
      b.box(x, 0, 0.42, 0.46, 0.2, 0.2, 0, [0.45, 0.47, 0.5]);
      b.box(x + sx * 0.18, 0, 0.46, 0.85, 0.02, 0.18, 0, [0.45, 0.47, 0.5]);
      for (const sz of [-1, 1]) b.box(x, sz * 0.17, -0.18, 0.42, 0.02, 0.02, 0, C.iron);
    }
  },
  crates: (b, v) => {
    if (v === 0) { // fruit and veg
      const fruit = [[0.85, 0.2, 0.15], [0.95, 0.65, 0.15], [0.45, 0.7, 0.2], [0.9, 0.85, 0.3]];
      for (let k = 0; k < 3; k++) {
        const x = (k - 1) * 0.5;
        b.box(x, 0, -0.18, 0.3 + (k % 2) * 0.25, 0.23, 0.18, 0, C.wood, UV);
        b.box(x, 0, 0.3 + (k % 2) * 0.25, 0.36 + (k % 2) * 0.25, 0.2, 0.15, 0, fruit[k]);
      }
      b.box(0, -0.1, 0.62, 0.66, 0.8, 0.14, 0, C.wood);
    } else { // cardboard boxes and a pallet
      b.box(0, 0, -0.18, 0.14, 0.6, 0.5, 0, mul(C.wood, 0.9), UV);
      b.box(-0.2, 0.05, 0.14, 0.6, 0.32, 0.3, 0.2, [0.68, 0.52, 0.32], UV);
      b.box(0.28, -0.05, 0.14, 0.45, 0.22, 0.25, -0.15, [0.64, 0.5, 0.3], UV);
      b.box(-0.15, 0.02, 0.6, 0.86, 0.2, 0.2, 0.5, [0.7, 0.55, 0.35], UV);
    }
  },
  bags: (b) => {
    const k = [0.2, 0.22, 0.2]; // dark green plastic: pure black read as a hole in the picture
    b.blob(0, 0.28, 0, 0.32, 0.3, 0.3, k, 0.4, 1);
    b.blob(0.42, 0.22, 0.15, 0.26, 0.24, 0.26, mul(k, 1.3), 0.4, 2);
    b.blob(-0.25, 0.2, 0.32, 0.24, 0.22, 0.22, k, 0.4, 3);
    b.blob(0.15, 0.58, 0.08, 0.2, 0.18, 0.2, mul(k, 1.15), 0.4, 4);
  },
  bikeRack: (b, v) => {
    for (let k = -1; k <= 1; k++) {
      const x = k * 0.6;
      b.box(x - 0.3, 0, -0.18, 0.8, 0.025, 0.025, 0, C.steel);
      b.box(x + 0.3, 0, -0.18, 0.8, 0.025, 0.025, 0, C.steel);
      b.box(x, 0, 0.78, 0.82, 0.32, 0.025, 0, C.steel);
    }
    const bikes = [[0.7, 0.12, 0.1], [0.1, 0.35, 0.65], [0.9, 0.85, 0.8], [0.2, 0.2, 0.2]];
    const n = 1 + ((v || 0) % 2);
    for (let q = 0; q < n; q++) {
      const x = (q === 0 ? -0.3 : 0.3), col = bikes[(v + q) % 4];
      for (const z of [-0.5, 0.5]) { // wheels: thin rings
        for (let k = 0; k < 8; k++) {
          const a0 = (k / 8) * Math.PI * 2, a1 = ((k + 1) / 8) * Math.PI * 2;
          b.face([x - 0.015, 0.33 + Math.sin(a0) * 0.33, z + 0.15 + Math.cos(a0) * 0.33], [x - 0.015, 0.33 + Math.sin(a1) * 0.33, z + 0.15 + Math.cos(a1) * 0.33], [x + 0.015, 0.33 + Math.sin(a1) * 0.33, z + 0.15 + Math.cos(a1) * 0.33], [x + 0.015, 0.33 + Math.sin(a0) * 0.33, z + 0.15 + Math.cos(a0) * 0.33], [0, Math.sin((a0 + a1) / 2), Math.cos((a0 + a1) / 2)], C.dark);
        }
      }
      b.box(x, 0.15, 0.55, 0.6, 0.02, 0.45, 0.0, col);
      b.box(x, -0.1, 0.33, 0.6, 0.02, 0.02, 0, col);
      b.box(x, 0.38, 0.33, 0.6, 0.02, 0.02, 0, col);
      b.box(x, -0.2, 0.72, 0.76, 0.06, 0.1, 0, C.dark); // saddle
      b.box(x, 0.55, 0.72, 0.76, 0.2, 0.02, 0, C.dark); // bars
    }
  },
  wheelieBin: (b, v) => {
    const col = [[0.18, 0.36, 0.2], [0.32, 0.33, 0.35], [0.15, 0.3, 0.55]][v || 0];
    b.box(0, 0, 0.08, 1.0, 0.3, 0.33, 0, col, UV);
    b.box(0, 0.02, 1.0, 1.06, 0.32, 0.37, 0, mul(col, 0.85));
    for (const sx of [-1, 1]) b.box(sx * 0.24, -0.32, -0.18, 0.18, 0.04, 0.09, 0, C.dark);
  },
  ac: (b) => {
    b.box(0, -0.1, -0.25, 0.25, 0.36, 0.22, 0, [0.82, 0.8, 0.74], UV);
    b.box(0, 0.148, -0.18, 0.18, 0.3, 0.008, 0, [0.28, 0.28, 0.3]); // >= 0.02 m proud of front face (z=0.12)
    b.box(0, -0.15, -0.3, -0.26, 0.4, 0.27, 0, [0.4, 0.4, 0.4]); // bracket
  },
  manhole: (b) => {
    b.prism(0, 0, 0, 0.026, 0.36, 6, [0.16, 0.16, 0.17], { top: [0.22, 0.22, 0.23] });
  },
};

// A36: Split streetlight into [poleGeo (non-emissive metal), bulbGeo (emissive sodium lamp head)]
let _streetlightSplitCache = null;
export function streetlightGeometry() {
  if (_streetlightSplitCache) return _streetlightSplitCache;
  const pole = new Bucket();
  pole.prism(0, 0, -0.18, 0.28, 0.175, 6, C.iron, { r1: 0.135, uv: UV });
  pole.prism(0, 0, 0.28, 7.1, 0.12, 6, C.steel, { r1: 0.065, cap: false, uv: UV });
  pole.box(0, 0.65, 6.98, 7.1, 0.055, 0.72, 0, C.steel, UV);
  pole.face([-0.03, 6.35, 0.08], [0.03, 6.35, 0.08], [0.03, 6.98, 0.78], [-0.03, 6.98, 0.78], [0, -0.7, 0.7], C.steel);
  pole.box(0, 1.35, 6.94, 7.14, 0.22, 0.36, 0, C.iron, UV);
  const bulb = new Bucket();
  bulb.face([-0.17, 6.92, 1.07], [0.17, 6.92, 1.07], [0.17, 6.92, 1.63], [-0.17, 6.92, 1.63], [0, -1, 0], [1.0, 0.92, 0.72]);
  const pool = new Bucket();
  // A30 / P52: Compact 2x2 subdivided 3.4 m radius pool (6.8 m span) so it clears opposite curbs
  const pr = 3.4, pz = 2.2, py = 0.0;
  for (let ix = 0; ix < 2; ix++) {
    for (let iz = 0; iz < 2; iz++) {
      const u0 = ix * 0.5, u1 = (ix + 1) * 0.5;
      const v0 = iz * 0.5, v1 = (iz + 1) * 0.5;
      const x0 = -pr + u0 * pr * 2, x1 = -pr + u1 * pr * 2;
      const z0 = (pz - pr) + v0 * pr * 2, z1 = (pz - pr) + v1 * pr * 2;
      const a = pool.v(x0, py, z0, u0, v0, [1, 1, 1]);
      const b = pool.v(x1, py, z0, u1, v0, [1, 1, 1]);
      const c = pool.v(x1, py, z1, u1, v1, [1, 1, 1]);
      const d = pool.v(x0, py, z1, u0, v1, [1, 1, 1]);
      pool.quad(a, b, c, d, 0, 1, 0);
    }
  }
  const poleGeo = pole.geometry();
  const bulbGeo = bulb.geometry();
  const poolGeo = pool.geometry();
  poleGeo.userData.shared = true;
  bulbGeo.userData.shared = true;
  poolGeo.userData.shared = true;
  _streetlightSplitCache = [poleGeo, bulbGeo, poolGeo];
  return _streetlightSplitCache;
}

const cache = new Map();
/** Shared geometry for a prop kind (and variant). */
export function propGeometry(kind, v = 0) {
  const key = kind + ':' + v;
  if (!cache.has(key)) {
    const b = new Bucket();
    const fn = BUILDERS[kind];
    if (fn) fn(b, v); else b.box(0, 0, 0, 0.5, 0.3, 0.3, 0, C.white);
    const g = b.geometry();
    g.userData.shared = true;
    cache.set(key, g);
  }
  return cache.get(key);
}

/** Parked cars: [paint, trim] geometries per shape (0 sedan, 1 hatch, 2 van); cars face -Z. */
const carCache = new Map();
export function parkedCarGeometry(shape) {
  if (carCache.has(shape)) return carCache.get(shape);
  const paint = new Bucket(), trim = new Bucket(), glassB = new Bucket();
  const W = shape === 2 ? 0.98 : 0.9, Lh = shape === 2 ? 2.45 : shape === 1 ? 2.0 : 2.3;
  const body = [1, 1, 1], glass = [0.16, 0.2, 0.26], tyre = [0.07, 0.07, 0.08], hub = [0.55, 0.56, 0.58];
  paint.box(0, 0, 0.32, 0.86, W, Lh, 0, body, UV);
  if (shape === 2) {
    paint.box(0, 0.35, 0.86, 1.95, W * 0.97, Lh - 0.55, 0, body, UV);
    glassB.box(0, -1.57, 0.95, 1.6, W * 0.9, 0.02, 0, glass); // windshield flush on cabin front (-1.55)
    for (const sx of [-1, 1]) glassB.box(sx * (W * 0.97 + 0.02), -1.00, 1.05, 1.6, 0.01, 0.45, 0, glass);
  } else {
    const cabZ = shape === 1 ? 0.35 : 0.15, cabL = shape === 1 ? 1.25 : 1.05, roof = 1.42;
    // cabin as a trapezoid: slanted screens front and back
    const f = -cabZ - cabL, r = -cabZ + cabL;
    const p = (x, y, z) => [x, y, z];
    const iw = W * 0.86;
    paint.face(p(-iw, roof, f + 0.45), p(iw, roof, f + 0.45), p(iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(-iw, roof, r - (shape === 1 ? 0.1 : 0.35)), [0, 1, 0], body);
    glassB.face(p(-W * 0.92, 0.86, f), p(W * 0.92, 0.86, f), p(iw, roof, f + 0.45), p(-iw, roof, f + 0.45), [0, 0.6, -1], glass);
    glassB.face(p(-W * 0.92, 0.86, r), p(W * 0.92, 0.86, r), p(iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(-iw, roof, r - (shape === 1 ? 0.1 : 0.35)), [0, 0.6, 1], glass);
    for (const sx of [-1, 1]) {
      glassB.face(p(sx * W * 0.92, 0.86, f), p(sx * W * 0.92, 0.86, r), p(sx * iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(sx * iw, roof, f + 0.45), [sx, 0.3, 0], glass);
      paint.box(sx * W * 0.9, (f + r) / 2 + 0.1, 0.86, roof - 0.02, 0.012, 0.04, 0, body); // B pillar
    }
  }
  // lights, bumpers, plates (>= 0.02 m clearance from body panels to eliminate Z-fighting)
  for (const sx of [-1, 1]) {
    trim.box(sx * W * 0.65, -Lh - 0.024, 0.62, 0.74, 0.18, 0.012, 0, [0.95, 0.92, 0.75]);
    trim.box(sx * W * 0.7, Lh + 0.024, 0.62, 0.74, 0.16, 0.012, 0, [0.75, 0.12, 0.1]);
  }
  trim.box(0, -Lh - 0.045, 0.3, 0.46, W * 0.98, 0.05, 0, [0.15, 0.15, 0.16]);
  trim.box(0, Lh + 0.045, 0.3, 0.46, W * 0.98, 0.05, 0, [0.15, 0.15, 0.16]);
  trim.box(0, Lh + 0.098, 0.5, 0.6, 0.22, 0.01, 0, [0.9, 0.9, 0.85]);
  // PROP-065 & PROP-076: Octagonal grounded wheels (bottom flat tread at y = 0.0) + hubcap >= 20 mm proud of outer sidewall
  const wRad = 0.32 / Math.cos(Math.PI / 8), wCy = 0.32, hRad = 0.175;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * (W - 0.08), z = sz * (Lh - 0.72);
    const xIn = x - sx * 0.11, xOut = x + sx * 0.11, xHub = x + sx * 0.130;
    const rIn = [], rOut = [], rHub = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      const py = wCy + Math.sin(a) * wRad, pz = z + Math.cos(a) * wRad;
      rIn.push(trim.v(xIn, py, pz, 0, k / 8, tyre));
      rOut.push(trim.v(xOut, py, pz, 0.25, k / 8, tyre));
      rHub.push(trim.v(xHub, wCy + Math.sin(a) * hRad, z + Math.cos(a) * hRad, 0.5 + Math.cos(a) * 0.4, 0.5 + Math.sin(a) * 0.4, hub));
    }
    const cOut = trim.v(xOut, wCy, z, 0.5, 0.5, tyre);
    const cIn = trim.v(xIn, wCy, z, 0.5, 0.5, tyre);
    const cHub = trim.v(xHub, wCy, z, 0.5, 0.5, mul(hub, 1.08));
    for (let k = 0; k < 8; k++) {
      const kn = (k + 1) & 7;
      const am = ((k + 0.5) / 8) * Math.PI * 2 + Math.PI / 8;
      trim.quad(rIn[k], rIn[kn], rOut[kn], rOut[k], 0, Math.sin(am), Math.cos(am));
      trim.tri(cOut, rOut[k], rOut[kn], sx, 0, 0);
      trim.tri(cIn, rIn[k], rIn[kn], -sx, 0, 0);
      trim.tri(cHub, rHub[k], rHub[kn], sx, 0, 0);
    }
  }
  const out = [paint.geometry(), trim.geometry(), glassB.geometry()];
  out.forEach((g) => { g.userData.shared = true; });
  carCache.set(shape, out);
  return out;
}

/** Which props stand on the sidewalk (their base is the curb top) and which sit elsewhere. */
export const PROP_BASE = {
  lawnTree: 'ground', manhole: 'road', ac: 'wall', wheelieBin: 'sidewalk',
  picket: 'ground', hedge: 'ground', lowWall: 'ground', shrub: 'ground', flowerbed: 'ground', shed: 'ground', swing: 'ground', bbq: 'ground', clothesline: 'ground',
};
