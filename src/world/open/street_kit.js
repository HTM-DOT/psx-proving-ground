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

function tree(b, lawn) {
  if (!lawn) { // iron grate flush with the sidewalk
    b.box(0, 0, 0, 0.03, 0.62, 0.62, 0, C.iron, UV);
    b.box(0, 0, 0, 0.035, 0.3, 0.3, 0, C.soil, UV);
  }
  b.prism(0, 0, 0, 2.6, 0.13, 6, C.bark, { r1: 0.09, uv: UV, cap: false });
  b.prism(0.05, 0.02, 2.2, 3.2, 0.05, 5, C.bark, { r1: 0.04, cap: false, rot: 0.5 });
  const leaf = lawn ? [0.27, 0.42, 0.2] : C.leaf;
  b.blob(0, 3.6, 0, 1.6, 1.2, 1.5, leaf, 0.35, 1);
  b.blob(0.7, 4.3, -0.4, 1.2, 1.0, 1.2, mul(leaf, 1.08), 0.4, 2);
  b.blob(-0.6, 4.6, 0.5, 1.1, 0.95, 1.0, mul(leaf, 0.94), 0.4, 3);
  b.blob(0.1, 5.2, 0.1, 0.8, 0.7, 0.8, mul(leaf, 1.15), 0.4, 4);
}

// flat paint on the ground (only its top: nobody sees under it), a ragged round of it, and a
// thin strip seen from both sides (wire)
const paint = (b, x, z, y, hx, hz, col) => b.face([x - hx, y, z - hz], [x + hx, y, z - hz], [x + hx, y, z + hz], [x - hx, y, z + hz], [0, 1, 0], col);
const disc = (b, x, z, y, r, n, col, rot = 0) => {
  const c = b.v(x, y, z, 0.5, 0.5, col), ring = [];
  for (let k = 0; k <= n; k++) { const a = (k / n) * Math.PI * 2 + rot, j = 0.85 + 0.15 * Math.sin((k % n) * 2.7 + rot); ring.push(b.v(x + Math.cos(a) * r * j, y, z + Math.sin(a) * r * j, 0, 0, col)); }
  for (let k = 0; k < n; k++) b.tri(ring[k], ring[k + 1], c, 0, 1, 0);
};
const strip = (b, p0, p1, w, col) => { // a wire between two [x, y, z] points in the x-y plane
  const [x0, y0, z0] = p0, [x1, y1, z1] = p1, flat = Math.abs(y1 - y0) < Math.abs(x1 - x0);
  const ox = flat ? 0 : w / 2, oy = flat ? w / 2 : 0;
  for (const sg of [1, -1]) b.face([x0 - ox, y0 - oy, z0], [x1 - ox, y1 - oy, z1], [x1 + ox, y1 + oy, z1], [x0 + ox, y0 + oy, z0], [0, 0, sg], col);
};

const BUILDERS = {
  // ---- yards: 2 m fence runs along the lot front, garden things ----
  picket: (b) => { // white picket fence: posts, two rails, pointed boards
    const w = [0.93, 0.93, 0.9];
    for (const sx of [-1, 1]) b.box(sx * 0.97, 0, 0, 1.08, 0.05, 0.05, 0, w, UV);
    for (const y of [0.28, 0.74]) b.box(0, -0.04, y, y + 0.07, 1.0, 0.018, 0, mul(w, 0.92));
    for (let k = 0; k < 7; k++) {
      const x = -0.84 + k * 0.28;
      b.box(x, 0, 0.02, 0.9, 0.045, 0.014, 0, w);
      b.prism(x, 0, 0.9, 0.98, 0.045, 4, w, { rot: Math.PI / 4, cap: true, dome: 0.03 });
    }
  },
  hedge: (b, v) => { // clipped privet: a box with a softened top
    const g = [[0.2, 0.36, 0.17], [0.24, 0.4, 0.2], [0.18, 0.32, 0.2]][v % 3];
    b.box(0, 0, 0, 0.92, 1.02, 0.38, 0, g, UV);
    for (const x of [-0.5, 0.5]) b.blob(x, 0.92, 0, 0.56, 0.16, 0.4, mul(g, 1.08), 0.3, 3 + v);
  },
  lowWall: (b, v) => { // garden wall in brick or stone, with a concrete coping
    const c = [[0.62, 0.36, 0.28], [0.66, 0.62, 0.55], [0.55, 0.5, 0.46]][v % 3];
    b.box(0, 0, 0, 0.62, 1.0, 0.16, 0, c, UV);
    b.box(0, 0, 0.62, 0.7, 1.02, 0.2, 0, C.concrete);
  },
  shrub: (b, v) => {
    const g = [[0.24, 0.42, 0.2], [0.3, 0.44, 0.18], [0.2, 0.36, 0.24], [0.36, 0.46, 0.22]][v % 4];
    b.blob(0, 0.42, 0, 0.55, 0.42, 0.5, g, 0.45, 5 + v);
    if (v === 3) for (let k = 0; k < 5; k++) b.box(Math.cos(k * 1.3) * 0.35, Math.sin(k * 1.3) * 0.3, 0.6, 0.72, 0.06, 0.06, 0, [[0.95, 0.4, 0.55], [1.0, 0.9, 0.4], [0.95, 0.95, 0.95]][k % 3]);
  },
  flowerbed: (b, v) => { // a strip of soil with flowers along the house
    b.box(0, 0, 0, 0.12, 1.0, 0.32, 0, C.soil, UV);
    const fl = [[0.95, 0.35, 0.45], [1.0, 0.85, 0.3], [0.95, 0.95, 0.95], [0.75, 0.45, 0.9]];
    for (let k = 0; k < 8; k++) {
      const x = -0.85 + k * 0.24, z = (k % 2 ? 0.12 : -0.1);
      b.box(x, z, 0.1, 0.3, 0.05, 0.05, 0, [0.25, 0.45, 0.2]);
      b.box(x, z, 0.28, 0.38, 0.07, 0.07, 0, fl[(k + v) % 4]);
    }
  },
  shed: (b, v) => { // garden shed: plank walls, door, felt roof
    const c = [[0.55, 0.38, 0.24], [0.45, 0.55, 0.45], [0.85, 0.82, 0.74]][v % 3];
    b.box(0, 0, 0, 2.0, 1.2, 1.0, 0, c, UV);
    b.box(0, 1.0, 0.05, 1.85, 0.42, 0.02, 0, mul(c, 0.75));
    b.box(0.25, 1.02, 0.9, 0.98, 0.04, 0.02, 0, C.steel);
    b.box(0, 0, 2.0, 2.12, 1.32, 1.12, 0, [0.22, 0.22, 0.24]);
    b.box(0, 0, 2.12, 2.24, 1.32, 0.6, 0, [0.22, 0.22, 0.24]);
  },
  swing: (b) => { // children's swing set
    const f = [0.75, 0.2, 0.16], t = [0.9, 0.86, 0.3];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * 1.45, sz * 0.55, 0, 2.1, 0.04, 0.04, 0, f);
    b.box(0, 0, 2.05, 2.15, 1.5, 0.05, 0, f);
    for (const x of [-0.6, 0.6]) {
      for (const dx of [-0.2, 0.2]) b.box(x + dx, 0, 0.45, 2.05, 0.008, 0.008, 0, C.steel);
      b.box(x, 0, 0.42, 0.48, 0.24, 0.1, 0, t);
    }
  },
  bbq: (b) => { // kettle grill on three legs
    for (let k = 0; k < 3; k++) { const a = k * 2.09; b.box(Math.cos(a) * 0.18, Math.sin(a) * 0.18, 0, 0.6, 0.02, 0.02, 0, C.dark); }
    b.prism(0, 0, 0.55, 0.78, 0.26, 8, [0.12, 0.12, 0.13], { r1: 0.28, cap: false, bottom: true });
    b.prism(0, 0, 0.78, 0.8, 0.28, 8, [0.12, 0.12, 0.13], { dome: 0.16 });
    b.box(0, 0, 0.98, 1.0, 0.06, 0.03, 0, C.steel);
  },
  clothesline: (b, v) => { // two T-posts, three lines, a few things drying
    for (const sx of [-1, 1]) { b.box(sx * 2, 0, 0, 1.8, 0.04, 0.04, 0, C.steel); b.box(sx * 2, 0, 1.72, 1.78, 0.03, 0.45, 0, C.steel); }
    for (const z of [-0.4, 0, 0.4]) b.box(0, z, 1.74, 1.755, 2.0, 0.005, 0, C.white);
    const cl = [[0.92, 0.92, 0.9], [0.4, 0.55, 0.85], [0.9, 0.45, 0.4], [0.95, 0.85, 0.4], [0.5, 0.75, 0.5]];
    for (let k = 0; k < 5; k++) { const x = -1.6 + k * 0.75 + (v % 2) * 0.2, z = [-0.4, 0, 0.4][(k + v) % 3]; b.box(x, z, 1.05 + (k % 2) * 0.2, 1.74, 0.22 + (k % 3) * 0.06, 0.01, 0, cl[(k + v) % 5]); }
  },
  // ---- the backs of city blocks: car parks, service yards, patches of grass ----
  // flat things lie a few centimetres over the ground (props on 'ground' sit 5 cm into it)
  bays: (b, v) => { // a row of five parking bays: worn asphalt over the concrete, painted lines
    const asph = [[0.27, 0.27, 0.28], [0.31, 0.3, 0.3], [0.24, 0.25, 0.26]][v % 3];
    b.box(0, 0, 0, 0.075, 6.8, 2.75, 0, asph, UV);
    const paint0 = [[0.86, 0.85, 0.8], [0.82, 0.78, 0.5], [0.78, 0.78, 0.74]][v % 3];
    for (let k = 0; k <= 5; k++) paint(b, (k - 2.5) * 2.6, -0.2, 0.08, 0.06, 2.3, paint0);
    paint(b, 0, -2.5, 0.08, 6.6, 0.06, paint0); // the line along the backs of the bays
  },
  lawn: (b, v) => { // a scrap of grass with a kerb round it
    const g = [[0.3, 0.44, 0.2], [0.34, 0.46, 0.22], [0.28, 0.4, 0.22]][v % 3];
    const kx = 3.4 + (v % 2) * 0.8, kz = 3.0 + ((v + 1) % 2) * 0.9;
    b.box(0, 0, 0, 0.12, kx, kz, 0, [0.5, 0.5, 0.48], UV);
    b.box(0, 0, 0.12, 0.13, kx - 0.2, kz - 0.2, 0, g, UV);
    for (let k = 0; k < 4; k++) b.box(Math.cos(k * 2.3 + v) * kx * 0.5, Math.sin(k * 1.7 + v) * kz * 0.5, 0.13, 0.135, 0.5 + k * 0.2, 0.4 + k * 0.15, k, mul(g, k % 2 ? 0.86 : 1.12)); // patchy
  },
  court: (b) => { // half a basketball court painted on asphalt; the hoop stands at -z
    const a = [0.3, 0.33, 0.36], line = [0.88, 0.86, 0.8], key = [0.55, 0.3, 0.22];
    b.box(0, 0, 0, 0.075, 6.5, 5.5, 0, a, UV);
    paint(b, 0, -3.0, 0.08, 2.4, 2.4, key);
    disc(b, 0, -0.6, 0.08, 1.8, 10, key);
    for (const sx of [-1, 1]) paint(b, sx * 2.4, -3.0, 0.085, 0.05, 2.4, line);
    paint(b, 0, -0.6, 0.085, 2.45, 0.05, line);
    paint(b, 0, -5.4, 0.085, 6.4, 0.05, line);
    paint(b, 0, 5.4, 0.085, 6.4, 0.05, line);
  },
  hoop: (b) => { // a basketball post, backboard and rim
    b.box(0, -0.6, 0, 3.4, 0.07, 0.07, 0, [0.2, 0.3, 0.5]);
    b.box(0, -0.3, 3.3, 3.36, 0.05, 0.32, 0, [0.2, 0.3, 0.5]);
    b.box(0, 0, 2.9, 3.95, 0.9, 0.03, 0, C.white);
    b.box(0, 0.02, 3.05, 3.5, 0.3, 0.005, 0, [0.75, 0.25, 0.15]);
    b.prism(0, 0.25, 3.05, 3.08, 0.23, 8, [0.9, 0.42, 0.12], { cap: false });
  },
  dumpster: (b, v) => { // a steel bin for a shop's rubbish, lid propped half open on some
    const c = [[0.2, 0.36, 0.24], [0.18, 0.3, 0.52], [0.5, 0.36, 0.18]][v % 3];
    b.box(0, 0, 0.15, 1.3, 0.95, 0.68, 0, c, UV);
    b.box(0, 0, 1.3, 1.36, 1.0, 0.74, 0, mul(c, 0.8)); // top rim
    if (v % 2) b.face([-0.95, 1.36, -0.7], [0.95, 1.36, -0.7], [0.95, 1.9, -0.25], [-0.95, 1.9, -0.25], [0, 0.6, 1], mul(c, 0.7)); // lid up
    else b.box(0, 0.05, 1.36, 1.42, 0.96, 0.66, 0, [0.12, 0.12, 0.13]);
    for (const sx of [-1, 1]) { b.box(sx * 1.0, 0, 0.6, 0.75, 0.06, 0.4, 0, C.dark); for (const sz of [-1, 1]) b.box(sx * 0.8, sz * 0.5, 0, 0.15, 0.07, 0.07, 0, C.dark); }
    b.box(-0.3, 0.69, 0.5, 0.75, 0.25, 0.005, 0, C.white); // the hauler's sticker
  },
  pallets: (b, v) => { // wooden pallets, stacked or leant, with a couple of loose boards
    const w = [0.62, 0.5, 0.34];
    const n = 2 + (v % 3);
    for (let k = 0; k < n; k++) {
      const y = k * 0.14, r = (k % 2) * 0.08 - 0.04;
      for (const z of [-0.45, 0, 0.45]) b.box(0, z, y, y + 0.09, 0.6, 0.05, r, mul(w, 0.85));
      for (let q = 0; q < 5; q++) b.box(-0.5 + q * 0.25, 0, y + 0.09, y + 0.12, 0.05, 0.5, r, w);
    }
    if (v % 2) b.box(0.9, 0.2, 0, 0.03, 0.6, 0.06, 0.4, w);
  },
  drums: (b, v) => { // oil drums, a rusty one, a blue one
    const cols = [[0.22, 0.3, 0.55], [0.5, 0.28, 0.16], [0.24, 0.36, 0.22], [0.6, 0.58, 0.55]];
    const pos = [[-0.33, 0], [0.33, 0.05], [0, 0.55]];
    for (let k = 0; k < 2 + (v % 2); k++) {
      const [x, z] = pos[k], c = cols[(k + v) % 4];
      b.prism(x, z, 0, 0.88, 0.29, 8, c, { top: mul(c, 0.8) });
      for (const y of [0.29, 0.58]) b.prism(x, z, y, y + 0.03, 0.3, 8, mul(c, 0.7), { cap: false });
    }
  },
  chainlink: (b) => { // a two-metre run of chain-link fence on steel posts
    const p = [0.5, 0.52, 0.55], wire = [0.42, 0.44, 0.46];
    for (const sx of [-1, 1]) b.box(sx * 1.0, 0, 0, 1.9, 0.03, 0.03, 0, p);
    b.box(0, 0, 1.84, 1.88, 1.0, 0.02, 0, p);
    for (let k = 0; k < 9; k++) strip(b, [-0.8 + k * 0.2, 0.05, 0], [-0.8 + k * 0.2, 1.84, 0], 0.012, wire);
    for (let k = 0; k < 7; k++) strip(b, [-1, 0.1 + k * 0.25, 0], [1, 0.1 + k * 0.25, 0], 0.012, wire);
  },
  picnic: (b) => { // a picnic table with its benches
    const w = [0.56, 0.4, 0.24];
    b.box(0, 0, 0.72, 0.78, 0.9, 0.38, 0, w, UV);
    for (const sz of [-1, 1]) b.box(0, sz * 0.68, 0.42, 0.47, 0.9, 0.14, 0, mul(w, 0.92), UV);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * 0.7, sz * 0.35, 0, 0.72, 0.04, 0.04, sz * 0.4, mul(w, 0.8));
  },
  stain: (b, v) => { // an oil stain on the concrete, darker in the middle
    const r = 0.45 + (v % 3) * 0.3, c = [0.2, 0.2, 0.21];
    disc(b, 0, 0, 0.06, r, 7, mul(c, 1.15), v);
    disc(b, 0.1, -0.05, 0.065, r * 0.55, 6, c, v * 2);
  },
  streetlight: (b) => {
    // base flange + tapered iron pole + cantilever L-arm extending in +Z over the roadway
    b.prism(0, 0, 0, 0.45, 0.16, 6, C.iron, { r1: 0.11, uv: UV });
    b.prism(0, 0, 0.45, 7.1, 0.095, 6, C.steel, { r1: 0.065, cap: false, uv: UV });
    b.box(0, 0.65, 6.98, 7.1, 0.055, 0.72, 0, C.steel);
    b.box(0, 1.35, 6.96, 7.14, 0.22, 0.36, 0, C.iron);
    b.box(0, 1.35, 6.9, 6.97, 0.17, 0.28, 0, [1.45, 1.35, 1.05]); // sodium/warm lamp lens
  },
  trafficlight: (b) => {
    // corner pole + overhead mast arm extending in -X over the incoming lane; signal faces +Z (oncoming traffic)
    b.prism(0, 0, 0, 0.45, 0.18, 6, C.iron, { r1: 0.13, uv: UV });
    b.prism(0, 0, 0.45, 5.65, 0.11, 6, C.iron, { r1: 0.085, cap: false, uv: UV });
    // horizontal mast arm over the lane (-X)
    b.box(-1.35, 0, 5.35, 5.5, 1.4, 0.07, 0, C.iron);
    // primary overhead signal head + secondary post-mounted head
    for (const [hx, y0] of [[-2.3, 4.35], [0, 3.1]]) {
      b.box(hx, 0.05, y0, y0 + 1.08, 0.22, 0.18, 0, C.dark);
      b.box(hx, 0.24, y0 + 0.74, y0 + 0.98, 0.11, 0.02, 0, [1.4, 0.2, 0.15]); // red
      b.box(hx, 0.24, y0 + 0.42, y0 + 0.66, 0.11, 0.02, 0, [1.4, 1.1, 0.2]);  // yellow
      b.box(hx, 0.24, y0 + 0.1, y0 + 0.34, 0.11, 0.02, 0, [0.2, 1.35, 0.42]); // green
    }
  },
  tree: (b) => tree(b, false),
  lawnTree: (b) => tree(b, true),
  hydrant: (b) => {
    b.prism(0, 0, 0, 0.08, 0.17, 8, mul(C.red, 0.85));
    b.prism(0, 0, 0.08, 0.6, 0.12, 8, C.red, { cap: false, uv: UV });
    b.prism(0, 0, 0.6, 0.66, 0.15, 8, mul(C.red, 0.8), { dome: 0.08 });
    b.box(0, 0.1, 0.36, 0.48, 0.05, 0.08, 0, mul(C.red, 0.9));
    for (const sx of [-1, 1]) b.box(sx * 0.15, 0, 0.38, 0.47, 0.06, 0.05, 0, mul(C.red, 0.9));
    b.box(0, 0, 0.66, 0.74, 0.03, 0.03, 0, C.iron);
  },
  bollard: (b) => {
    b.prism(0, 0, 0, 0.9, 0.1, 6, C.iron, { dome: 0.05, uv: UV });
    b.prism(0, 0, 0.7, 0.76, 0.105, 6, C.white, { cap: false });
  },
  meter: (b) => {
    b.prism(0, 0, 0, 1.05, 0.04, 5, C.steel, { cap: false });
    b.box(0, 0, 1.05, 1.42, 0.11, 0.09, 0, C.steel, UV);
    b.box(0, 0.095, 1.22, 1.36, 0.07, 0.01, 0, [0.12, 0.2, 0.14]);
    b.box(0, 0, 1.42, 1.48, 0.12, 0.1, 0, mul(C.steel, 0.8));
  },
  mailbox: (b) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * 0.2, sz * 0.17, 0, 0.18, 0.03, 0.03, 0, C.dark);
    b.box(0, 0, 0.18, 1.0, 0.25, 0.22, 0, C.blue, UV);
    b.prism(0, 0, 1.0, 1.0, 0.25, 6, C.blue, { cap: true, dome: 0.12 });
    b.box(0, 0.225, 0.82, 0.86, 0.16, 0.005, 0, C.dark);
    b.box(0, 0.222, 0.4, 0.64, 0.12, 0.005, 0, C.white);
  },
  mailboxPost: (b) => {
    b.box(0, 0, 0, 1.0, 0.05, 0.05, 0, C.wood, UV);
    b.box(0, 0.05, 1.0, 1.24, 0.12, 0.24, 0, [0.2, 0.2, 0.22], UV);
    b.box(0.13, 0.12, 1.12, 1.32, 0.01, 0.04, 0, C.red);
  },
  phone: (b) => {
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(sx * 0.42, sz * 0.42, 0, 2.3, 0.04, 0.04, 0, C.steel);
    b.box(0, 0, 2.15, 2.35, 0.46, 0.46, 0, [0.7, 0.72, 0.74], UV);
    b.box(0, 0.47, 2.18, 2.32, 0.38, 0.005, 0, [0.9, 0.8, 0.25]); // lit header
    for (const [x, z, hx, hz] of [[-0.43, 0, 0.005, 0.38], [0.43, 0, 0.005, 0.38], [0, -0.43, 0.38, 0.005]]) b.box(x, z, 0.25, 2.1, hx, hz, 0, C.glass);
    b.box(0, -0.38, 1.1, 1.5, 0.12, 0.05, 0, C.dark); // the phone
    b.box(0, 0, 0, 0.04, 0.46, 0.46, 0, C.concrete);
  },
  shelter: (b) => {
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(sx * 1.85, sz * 0.65, 0, 2.45, 0.05, 0.05, 0, C.steel);
    b.box(0, 0, 2.45, 2.6, 2.05, 0.85, 0, [0.6, 0.62, 0.66], UV); // roof
    b.box(0, 0.8, 2.48, 2.58, 2.0, 0.04, 0, [0.15, 0.3, 0.55]); // fascia
    b.box(0, -0.68, 0.15, 2.3, 1.8, 0.01, 0, C.glass); // back glass
    b.box(-1.85, 0, 0.15, 2.3, 0.01, 0.6, 0, C.glass);
    b.box(1.85, -0.1, 0.25, 2.25, 0.03, 0.5, 0, [0.95, 0.9, 0.82]); // ad panel frame
    b.box(1.88, -0.1, 0.4, 2.1, 0.005, 0.42, 0, [0.85, 0.35, 0.25]);
    b.box(1.82, -0.1, 0.4, 2.1, 0.005, 0.42, 0, [0.25, 0.45, 0.7]);
    b.box(0, -0.35, 0.42, 0.48, 1.3, 0.2, 0, C.wood, UV); // bench
    for (const sx of [-1, 1]) b.box(sx * 1.1, -0.35, 0, 0.42, 0.04, 0.15, 0, C.iron);
  },
  busSign: (b) => {
    b.prism(0, 0, 0, 2.8, 0.035, 5, C.steel, { cap: false });
    b.box(0, 0, 2.2, 2.75, 0.24, 0.02, 0, C.white);
    b.box(0, 0.021, 2.5, 2.7, 0.2, 0.002, 0, [0.15, 0.45, 0.3]);
    b.box(0, 0.021, 2.25, 2.45, 0.08, 0.002, 0, [0.15, 0.3, 0.55]);
  },
  stopSign: (b) => {
    b.prism(0, 0, 0, 2.05, 0.035, 5, C.steel, { cap: false });
    const oct = (r, z, col) => {
      const c = b.v(0, 2.05, z, 0.5, 0.5, col), ring = [];
      for (let k = 0; k <= 8; k++) { const a = (k / 8) * Math.PI * 2 + Math.PI / 8; ring.push(b.v(Math.cos(a) * r, 2.05 + Math.sin(a) * r, z, 0, 0, col)); }
      for (let k = 0; k < 8; k++) b.tri(c, ring[k], ring[k + 1], 0, 0, z > 0 ? 1 : -1);
    };
    oct(0.33, 0.045, C.white); oct(0.29, 0.05, [0.78, 0.1, 0.08]); oct(0.33, 0.035, C.steel);
    b.box(0, 0.052, 2.03, 2.07, 0.16, 0.001, 0, C.white); // the word, as a bar
  },
  bench: (b) => {
    for (const sx of [-1, 1]) {
      b.box(sx * 0.78, 0.05, 0, 0.42, 0.04, 0.22, 0, C.iron);
      b.box(sx * 0.78, -0.2, 0.42, 0.85, 0.04, 0.04, 0, C.iron);
    }
    for (let k = 0; k < 3; k++) b.box(0, -0.12 + k * 0.13, 0.42, 0.47, 0.9, 0.055, 0, mul(C.wood, 1 + (k % 2) * 0.08), UV);
    for (let k = 0; k < 2; k++) b.box(0, -0.22, 0.58 + k * 0.17, 0.7 + k * 0.17, 0.9, 0.03, 0, mul(C.wood, 0.95), UV);
  },
  bin: (b) => {
    b.prism(0, 0, 0, 0.88, 0.27, 8, [0.18, 0.3, 0.2], { cap: false, uv: UV, r1: 0.3 });
    b.prism(0, 0, 0.84, 0.94, 0.32, 8, [0.14, 0.24, 0.16], { cap: false });
    b.prism(0, 0, 0.94, 0.95, 0.32, 8, [0.14, 0.24, 0.16], { cap: true, top: [0.05, 0.05, 0.05] });
  },
  newsbox: (b, v) => {
    const col = [[0.75, 0.15, 0.12], [0.15, 0.32, 0.62], [0.88, 0.7, 0.15], [0.85, 0.85, 0.82]][v || 0];
    b.box(0, 0, 0, 0.45, 0.06, 0.06, 0, C.iron);
    b.box(0, 0, 0.45, 1.0, 0.22, 0.2, 0, col, UV);
    b.box(0, 0.2, 0.68, 0.92, 0.17, 0.005, 0, [0.78, 0.78, 0.74]); // paper behind the window
    b.box(0, 0.205, 0.78, 0.8, 0.14, 0.003, 0, [0.2, 0.2, 0.2]);
    b.box(0, 0, 1.0, 1.04, 0.23, 0.21, 0, mul(col, 0.8));
  },
  planter: (b, v) => {
    const pot = [C.concrete, [0.62, 0.34, 0.22], [0.45, 0.32, 0.2]][v || 0];
    b.box(0, 0, 0, 0.55, 0.42, 0.42, 0, pot, UV);
    b.box(0, 0, 0.5, 0.56, 0.36, 0.36, 0, C.soil);
    b.blob(0, 0.85, 0, 0.42, 0.38, 0.42, [0.26, 0.42, 0.2], 0.5, v + 5);
    if (v === 1) b.blob(0.12, 1.05, 0.08, 0.15, 0.12, 0.15, [0.85, 0.3, 0.35], 0.3, 9);
  },
  board: (b) => { // A-frame sign leaning both ways
    for (const sz of [-1, 1]) b.face([-0.3, 0, sz * 0.25], [0.3, 0, sz * 0.25], [0.3, 0.95, sz * 0.03], [-0.3, 0.95, sz * 0.03], [0, 0.2, sz], [0.12, 0.12, 0.12]);
    for (const sz of [-1, 1]) for (let k = 0; k < 3; k++) b.face([-0.2, 0.35 + k * 0.17, sz * (0.205 - k * 0.032)], [0.18 - k * 0.05, 0.35 + k * 0.17, sz * (0.205 - k * 0.032)], [0.18 - k * 0.05, 0.39 + k * 0.17, sz * (0.2 - k * 0.032)], [-0.2, 0.39 + k * 0.17, sz * (0.2 - k * 0.032)], [0, 0.2, sz], [0.92, 0.9, 0.85]);
  },
  table: (b) => {
    b.prism(0, 0, 0, 0.72, 0.03, 5, C.iron, { cap: false });
    b.prism(0, 0, 0.72, 0.75, 0.38, 8, [0.85, 0.85, 0.82], { uv: UV });
    for (const sx of [-1, 1]) {
      const x = sx * 0.62;
      b.box(x, 0, 0.42, 0.46, 0.2, 0.2, 0, [0.45, 0.47, 0.5]);
      b.box(x + sx * 0.18, 0, 0.46, 0.85, 0.02, 0.18, 0, [0.45, 0.47, 0.5]);
      for (const sz of [-1, 1]) b.box(x, sz * 0.17, 0, 0.42, 0.02, 0.02, 0, C.iron);
    }
  },
  crates: (b, v) => {
    if (v === 0) { // fruit and veg
      const fruit = [[0.85, 0.2, 0.15], [0.95, 0.65, 0.15], [0.45, 0.7, 0.2], [0.9, 0.85, 0.3]];
      for (let k = 0; k < 3; k++) {
        const x = (k - 1) * 0.5;
        b.box(x, 0, 0, 0.3 + (k % 2) * 0.25, 0.23, 0.18, 0, C.wood, UV);
        b.box(x, 0, 0.3 + (k % 2) * 0.25, 0.36 + (k % 2) * 0.25, 0.2, 0.15, 0, fruit[k]);
      }
      b.box(0, -0.1, 0.62, 0.66, 0.8, 0.14, 0, C.wood);
    } else { // cardboard boxes and a pallet
      b.box(0, 0, 0, 0.14, 0.6, 0.5, 0, mul(C.wood, 0.9), UV);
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
      b.box(x - 0.3, 0, 0, 0.8, 0.025, 0.025, 0, C.steel);
      b.box(x + 0.3, 0, 0, 0.8, 0.025, 0.025, 0, C.steel);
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
    for (const sx of [-1, 1]) b.box(sx * 0.24, -0.32, 0, 0.18, 0.04, 0.09, 0, C.dark);
  },
  ac: (b) => {
    b.box(0, -0.1, -0.25, 0.25, 0.36, 0.22, 0, [0.82, 0.8, 0.74], UV);
    b.box(0, 0.13, -0.18, 0.18, 0.3, 0.005, 0, [0.3, 0.3, 0.3]);
    b.box(0, -0.15, -0.3, -0.26, 0.4, 0.27, 0, [0.4, 0.4, 0.4]); // bracket
  },
  fountain: (b) => { // village-green fountain: stone basin, water, a column with a bowl
    const stone = [0.7, 0.68, 0.62], water = [0.32, 0.46, 0.55];
    b.prism(0, 0, 0, 0.55, 2.2, 8, stone, { uv: UV, top: mul(stone, 1.1) });
    b.prism(0, 0, 0.55, 0.58, 1.95, 8, water, { top: water });
    b.prism(0, 0, 0.55, 1.35, 0.32, 6, mul(stone, 0.95), { uv: UV, cap: false });
    b.prism(0, 0, 1.35, 1.5, 0.95, 8, stone, { r1: 0.4, top: water });
    b.prism(0, 0, 1.5, 2.0, 0.14, 6, mul(stone, 1.05), { top: mul(stone, 1.1) });
  },
  paving: (b) => { // a round of stone paving under the fountain, with a darker kerb ring
    b.prism(0, 0, 0, 0.16, 6.4, 12, [0.36, 0.35, 0.33], { uv: UV, top: [0.36, 0.35, 0.33] });
    b.prism(0, 0, 0.16, 0.19, 5.9, 12, [0.46, 0.44, 0.4], { uv: UV, top: [0.46, 0.44, 0.4] });
  },
  flagpole: (b) => { // white pole, gold ball, a flag
    b.box(0, 0, 0, 0.3, 0.6, 0.6, 0, C.concrete, UV);
    b.prism(0, 0, 0.3, 8.0, 0.07, 6, C.white, { r1: 0.05, cap: false });
    b.blob(0, 8.05, 0, 0.12, 0.12, 0.12, C.yellow, 0, 1);
    b.box(0.85, 0, 6.9, 7.85, 0.75, 0.02, 0, [0.7, 0.14, 0.12]);
    b.box(0.5, 0, 7.4, 7.85, 0.4, 0.025, 0, [0.15, 0.25, 0.55]);
  },
  manhole: (b) => {
    b.prism(0, 0, 0, 0.012, 0.36, 10, [0.16, 0.16, 0.17], { top: [0.2, 0.2, 0.21] });
    b.prism(0, 0, 0.012, 0.016, 0.24, 10, [0.12, 0.12, 0.12], { top: [0.24, 0.24, 0.25] });
  },
};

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
  const paint = new Bucket(), trim = new Bucket();
  const W = shape === 2 ? 0.98 : 0.9, Lh = shape === 2 ? 2.45 : shape === 1 ? 2.0 : 2.3;
  const body = [1, 1, 1], glass = [0.16, 0.2, 0.26], tyre = [0.07, 0.07, 0.08], hub = [0.55, 0.56, 0.58];
  paint.box(0, 0, 0.32, 0.86, W, Lh, 0, body, UV);
  if (shape === 2) {
    paint.box(0, 0.35, 0.86, 1.95, W * 0.97, Lh - 0.55, 0, body, UV);
    trim.box(0, -Lh + 0.3, 0.95, 1.6, W * 0.9, 0.04, 0, glass); // windshield
    for (const sx of [-1, 1]) trim.box(sx * W * 0.975, -Lh + 0.95, 1.05, 1.6, 0.01, 0.55, 0, glass);
  } else {
    const cabZ = shape === 1 ? 0.35 : 0.15, cabL = shape === 1 ? 1.25 : 1.05, roof = 1.42;
    // cabin as a trapezoid: slanted screens front and back
    const f = -cabZ - cabL, r = -cabZ + cabL;
    const p = (x, y, z) => [x, y, z];
    const iw = W * 0.86;
    paint.face(p(-iw, roof, f + 0.45), p(iw, roof, f + 0.45), p(iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(-iw, roof, r - (shape === 1 ? 0.1 : 0.35)), [0, 1, 0], body);
    trim.face(p(-W * 0.92, 0.86, f), p(W * 0.92, 0.86, f), p(iw, roof, f + 0.45), p(-iw, roof, f + 0.45), [0, 0.6, -1], glass);
    trim.face(p(-W * 0.92, 0.86, r), p(W * 0.92, 0.86, r), p(iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(-iw, roof, r - (shape === 1 ? 0.1 : 0.35)), [0, 0.6, 1], glass);
    for (const sx of [-1, 1]) {
      trim.face(p(sx * W * 0.92, 0.86, f), p(sx * W * 0.92, 0.86, r), p(sx * iw, roof, r - (shape === 1 ? 0.1 : 0.35)), p(sx * iw, roof, f + 0.45), [sx, 0.3, 0], glass);
      paint.box(sx * W * 0.9, (f + r) / 2 + 0.1, 0.86, roof - 0.02, 0.012, 0.04, 0, body); // B pillar
    }
  }
  // lights, bumpers, plates
  // (lamps and plates are flat cards on the body: one quad each, not a box)
  const card = (x, z, y0, y1, hx, f, col) => trim.face([x - hx, y0, z], [x + hx, y0, z], [x + hx, y1, z], [x - hx, y1, z], [0, 0, f], col);
  for (const sx of [-1, 1]) {
    card(sx * W * 0.65, -Lh - 0.012, 0.62, 0.74, 0.18, -1, [0.95, 0.92, 0.75]);
    card(sx * W * 0.7, Lh + 0.012, 0.62, 0.74, 0.16, 1, [0.75, 0.12, 0.1]);
  }
  trim.box(0, -Lh - 0.04, 0.3, 0.46, W * 0.98, 0.05, 0, [0.15, 0.15, 0.16]);
  trim.box(0, Lh + 0.04, 0.3, 0.46, W * 0.98, 0.05, 0, [0.15, 0.15, 0.16]);
  card(0, Lh + 0.095, 0.5, 0.6, 0.22, 1, [0.9, 0.9, 0.85]);
  // wheels: octagonal tyres with a hub
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * (W - 0.08), z = sz * (Lh - 0.72);
    const ring = [], ring2 = [];
    for (let k = 0; k <= 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      ring.push(trim.v(x - 0.11, 0.33 + Math.sin(a) * 0.33, z + Math.cos(a) * 0.33, k / 8, 0, tyre));
      ring2.push(trim.v(x + 0.11, 0.33 + Math.sin(a) * 0.33, z + Math.cos(a) * 0.33, k / 8, 1, tyre));
    }
    // the top of the tread sits up inside the wheel arch, where nobody sees it
    for (let k = 0; k < 8; k++) { if (k === 1 || k === 2) continue; const a = ((k + 0.5) / 8) * Math.PI * 2; trim.quad(ring[k], ring[k + 1], ring2[k + 1], ring2[k], 0, Math.sin(a), Math.cos(a)); }
    const cx = x + sx * 0.115, cc = trim.v(cx, 0.33, z, 0.5, 0.5, hub);
    const hubRing = [];
    for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI * 2; hubRing.push(trim.v(cx, 0.33 + Math.sin(a) * 0.2, z + Math.cos(a) * 0.2, 0, 0, hub)); }
    for (let k = 0; k < 6; k++) trim.tri(cc, hubRing[k], hubRing[k + 1], sx, 0, 0);
  }
  const out = [paint.geometry(), trim.geometry()];
  out.forEach((g) => { g.userData.shared = true; });
  carCache.set(shape, out);
  return out;
}

/** Which props stand on the sidewalk (their base is the curb top) and which sit elsewhere. */
export const PROP_BASE = {
  lawnTree: 'ground', manhole: 'road', ac: 'wall', wheelieBin: 'sidewalk',
  picket: 'ground', hedge: 'ground', lowWall: 'ground', shrub: 'ground', flowerbed: 'ground', shed: 'ground', swing: 'ground', bbq: 'ground', clothesline: 'ground', fountain: 'ground', flagpole: 'ground', paving: 'ground',
  bays: 'ground', lawn: 'ground', court: 'ground', hoop: 'ground', dumpster: 'ground', pallets: 'ground', drums: 'ground', chainlink: 'ground', picnic: 'ground', stain: 'ground',
};
