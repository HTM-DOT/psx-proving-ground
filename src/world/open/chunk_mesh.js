import * as THREE from 'three';
import { valueNoise2 } from './rng.js';

// Builds the meshes of one 256 m chunk of the open world at two levels of detail.
// Geometry is in world coordinates; materials are shared and never disposed here.

const SIZE = 256;

/** Accumulates quads/triangles for one material; winding is fixed from a wanted facing. */
/** Height of near (LOD0) road ribbons above the terrain; anything drawn on a road sits above it. */
export const ROAD_LIFT = 0.06;

export class Bucket {
  constructor() { this.p = []; this.uv = []; this.c = []; this.i = []; }
  v(x, y, z, u, w, col) {
    this.p.push(x, y, z); this.uv.push(u, w); this.c.push(col[0], col[1], col[2]);
    return this.p.length / 3 - 1;
  }
  /** Quad a-b-c-d (any winding) made to face along (fx, fy, fz). */
  quad(a, b, c, d, fx, fy, fz) {
    const P = this.p;
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * fx + ny * fy + nz * fz >= 0) this.i.push(a, b, c, a, c, d);
    else this.i.push(a, c, b, a, d, c);
  }
  tri(a, b, c, fx, fy, fz) {
    const P = this.p;
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * fx + ny * fy + nz * fz >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  /** Oriented box; yaw follows lots.js (local x = (cos, sin) in the XZ plane). */
  box(x, z, y0, y1, hx, hz, yaw, col, uvScale = 0) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [x + c * u * hx - s * v * hz, z + s * u * hx + c * v * hz]);
    for (let k = 0; k < 4; k++) {
      const [ax, az] = corners[k], [bx, bz] = corners[(k + 1) % 4];
      const len = Math.hypot(bx - ax, bz - az);
      const ur = uvScale ? len / uvScale : 1, vr = uvScale ? (y1 - y0) / uvScale : 1;
      const a = this.v(ax, y0, az, 0, 0, col), b = this.v(bx, y0, bz, ur, 0, col);
      const cc = this.v(bx, y1, bz, ur, vr, col), d = this.v(ax, y1, az, 0, vr, col);
      this.quad(a, b, cc, d, (ax + bx) / 2 - x, 0, (az + bz) / 2 - z);
    }
    const t = corners.map(([px, pz]) => this.v(px, y1, pz, (px - x) / 8, (pz - z) / 8, col));
    this.quad(t[0], t[1], t[2], t[3], 0, 1, 0);
    return corners;
  }
  empty() { return this.i.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    return g;
  }
}

const tint = (col, k) => [col[0] * k, col[1] * k, col[2] * k];
const hash01 = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };
const WHITE = [1, 1, 1];
const CROPS = [[0.78, 0.68, 0.36], [0.42, 0.58, 0.26], [0.45, 0.34, 0.24]];
const CONTAINER = [[0.7, 0.2, 0.15], [0.18, 0.32, 0.62], [0.2, 0.5, 0.3], [0.85, 0.5, 0.15]];

function terrainColor(region, fields, x, z) {
  const base = region.terrain.sample(x, z);
  if (base < 0) { const k = Math.min(1, -base / 20); return [0.62 - 0.4 * k, 0.6 - 0.3 * k, 0.48 - 0.15 * k]; }
  if (base < 3) return [0.8, 0.74, 0.56];
  const n = valueNoise2(x / 37, z / 37, region.seed);
  for (const s of region.roads.settlements) {
    if ((s.kind === 'metro' || s.kind === 'port' || s.kind === 'industry') && Math.hypot(x - s.x, z - s.z) < s.radius) {
      const g = 0.36 + 0.06 * n; return [g, g, g * 1.02];
    }
  }
  for (const f of fields) {
    const co = Math.cos(-f.yaw), si = Math.sin(-f.yaw), dx = x - f.x, dz = z - f.z;
    if (Math.abs(co * dx - si * dz) <= f.hx && Math.abs(si * dx + co * dz) <= f.hz) return tint(CROPS[f.crop], 0.92 + 0.16 * n);
  }
  // meadow: muted olive like the Touge hillsides rather than lime, drifting between lush and
  // sun-dried patches over a few hundred metres so the countryside is not one flat colour
  const dry = Math.min(1, Math.max(0, (valueNoise2(x / 150, z / 150, region.seed + 7) - 0.35) / 0.4));
  const b = 0.88 + 0.24 * n;
  let col = [(0.3 + 0.2 * dry) * b, (0.39 + 0.08 * dry) * b, (0.2 + 0.08 * dry) * b];
  if (base > 110) { const k = Math.min(1, (base - 110) / 80); col = col.map((c, i) => c + ([0.5, 0.48, 0.44][i] - c) * k); }
  if (base > 240) { const k = Math.min(1, (base - 240) / 40); col = col.map((c) => c + (0.82 - c) * k); }
  return col;
}

function buildTerrain(region, cx, cz, lod, mats, group) {
  const n = lod === 0 ? 64 : 16;
  const step = SIZE / n;
  const x0 = cx * SIZE, z0 = cz * SIZE;
  const H = region.ground.sampleHeight;
  const fields = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const c = region.lots.get(cx + a, cz + b); if (c) fields.push(...c.fields); }
  const vn = n + 1;
  const pos = new Float32Array(vn * vn * 3), nor = new Float32Array(vn * vn * 3), uv = new Float32Array(vn * vn * 2), col = new Float32Array(vn * vn * 3);
  // heights on a grid padded by one cell, so border normals match the neighbour chunk
  const pn = vn + 2;
  const hp = new Float32Array(pn * pn);
  for (let j = 0; j < pn; j++) for (let i = 0; i < pn; i++) hp[j * pn + i] = H(x0 + (i - 1) * step, z0 + (j - 1) * step);
  for (let j = 0; j < vn; j++) for (let i = 0; i < vn; i++) {
    const k = j * vn + i, x = x0 + i * step, z = z0 + j * step;
    const q = (j + 1) * pn + (i + 1);
    pos[k * 3] = x; pos[k * 3 + 1] = hp[q]; pos[k * 3 + 2] = z;
    const nx = hp[q - 1] - hp[q + 1], nz = hp[q - pn] - hp[q + pn], ny = 2 * step;
    const l = Math.hypot(nx, ny, nz);
    nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
    uv[k * 2] = x / 16; uv[k * 2 + 1] = z / 16;
    const c = terrainColor(region, fields, x, z);
    col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2];
  }
  const idx = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * vn + i, b = a + 1, c = a + vn, d = c + 1;
    idx.push(a, c, b, b, c, d); // +Y facing for ix->+X, iz->+Z
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, mats.terrain);
  mesh.name = 'terrain';
  group.add(mesh);

  // skirts hide cracks where a neighbour uses the other level of detail
  const sk = new Bucket();
  const edges = [[0, 0, 1, 0], [n, 0, 0, 1], [n, n, -1, 0], [0, n, 0, -1]];
  for (const [si, sj, di, dj] of edges) {
    for (let t = 0; t < n; t++) {
      const i = si + di * t, j = sj + dj * t, i2 = i + di, j2 = j + dj;
      const ka = (j * vn + i) * 3, kb = (j2 * vn + i2) * 3;
      const ca = [col[ka], col[ka + 1], col[ka + 2]];
      const a = sk.v(pos[ka], pos[ka + 1], pos[ka + 2], 0, 0, ca), b = sk.v(pos[kb], pos[kb + 1], pos[kb + 2], 1, 0, ca);
      const c = sk.v(pos[kb], pos[kb + 1] - 4, pos[kb + 2], 1, 1, ca), d = sk.v(pos[ka], pos[ka + 1] - 4, pos[ka + 2], 0, 1, ca);
      const ox = x0 + SIZE / 2, oz = z0 + SIZE / 2;
      sk.quad(a, b, c, d, pos[ka] - ox, 0, pos[ka + 2] - oz);
    }
  }
  const skirt = new THREE.Mesh(sk.geometry(), mats.terrain);
  skirt.name = 'skirt';
  group.add(skirt);
}

function inChunk(x, z, cx, cz) { return Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz; }

function buildRoads(region, cx, cz, lod, mats, group) {
  const H = region.ground.sampleHeight;
  const paved = new Bucket(), dirt = new Bucket(), junction = new Bucket();
  const lift = lod === 0 ? ROAD_LIFT : 0.3;
  for (const e of region.roads.edges) {
    const pts = e.pts;
    // miter normals per polyline point
    const nrm = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      return [-dz / l, dx / l];
    });
    const hw = e.width / 2;
    const B = e.kind === 'dirt' ? dirt : paved;
    let dist = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (!inChunk((a.x + b.x) / 2, (a.z + b.z) / 2, cx, cz) || len < 0.01) { dist += len; continue; }
      const rows = lod === 0 ? Math.max(1, Math.ceil(len / 8)) : 1;
      let prev = null;
      for (let r = 0; r <= rows; r++) {
        const t = r / rows;
        const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        let nx = nrm[i - 1][0] + (nrm[i][0] - nrm[i - 1][0]) * t, nz = nrm[i - 1][1] + (nrm[i][1] - nrm[i - 1][1]) * t;
        const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
        const v = (dist + len * t) / (e.kind === 'dirt' ? 8 : e.width); // square texels: u spans the road width
        const wu = e.kind === 'dirt' ? hw / 4 : 1;
        const lx = x + nx * hw, lz = z + nz * hw, rx = x - nx * hw, rz = z - nz * hw;
        const row = lod === 0
          ? [B.v(lx, H(lx, lz) + lift, lz, 0, v, WHITE), B.v(x, H(x, z) + lift, z, wu / 2, v, WHITE), B.v(rx, H(rx, rz) + lift, rz, wu, v, WHITE)]
          : [B.v(lx, H(lx, lz) + lift, lz, 0, v, WHITE), B.v(rx, H(rx, rz) + lift, rz, wu, v, WHITE)];
        if (prev) for (let k = 0; k < row.length - 1; k++) B.quad(prev[k], prev[k + 1], row[k + 1], row[k], 0, 1, 0);
        prev = row;
      }
      dist += len;
    }
  }
  if (lod === 0) {
    const deg = new Map(), wid = new Map();
    for (const e of region.roads.edges) for (const id of [e.a, e.b]) {
      deg.set(id, (deg.get(id) || 0) + 1);
      wid.set(id, Math.max(wid.get(id) || 0, e.kind === 'dirt' ? 0 : e.width));
    }
    for (const nd of region.roads.nodes) {
      if ((deg.get(nd.id) || 0) < 3 || !wid.get(nd.id) || !inChunk(nd.x, nd.z, cx, cz)) continue;
      const r = wid.get(nd.id) / 2 + 1.5, y = H(nd.x, nd.z) + lift + 0.03;
      const c = junction.v(nd.x, y, nd.z, nd.x / 8, nd.z / 8, WHITE);
      const ring = [];
      for (let k = 0; k < 10; k++) {
        const ang = (k / 10) * Math.PI * 2, px = nd.x + Math.cos(ang) * r, pz = nd.z + Math.sin(ang) * r;
        ring.push(junction.v(px, Math.max(y, H(px, pz) + lift + 0.03), pz, px / 8, pz / 8, WHITE));
      }
      for (let k = 0; k < 10; k++) junction.tri(c, ring[k], ring[(k + 1) % 10], 0, 1, 0);
    }
  }
  for (const [B, mat, name] of [[paved, mats.road, 'roads'], [dirt, mats.dirtRoad, 'dirt-roads'], [junction, mats.junction, 'junctions']]) {
    if (B.empty()) continue;
    const m = new THREE.Mesh(B.geometry(), mat);
    m.name = name;
    group.add(m);
  }
}

const KIND = {
  tower: { storey: 3.4, bay: 4 }, midrise: { storey: 3.2, bay: 4 }, house: { storey: 2.8, bay: 4 },
  warehouse: { storey: 4, bay: 4 }, barn: { storey: 3, bay: 3 }, shed: { storey: 3, bay: 3 }, station: { storey: 3, bay: 4 },
};

function buildStructures(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk) return;
  const H = region.ground.sampleHeight;
  const B = { glass: new Bucket(), office: new Bucket(), house: new Bucket(), metal: new Bucket(), wood: new Bucket(), concrete: new Bucket(), roof: new Bucket(), props: new Bucket() };
  for (const b of chunk.buildings) {
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const cornerH = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => H(b.x + c * u * b.hx - s * v * b.hz, b.z + s * u * b.hx + c * v * b.hz));
    const ground = H(b.x, b.z);
    const y0 = Math.min(ground, ...cornerH) - 2, y1 = ground + b.h;
    const k = hash01(b.x, b.z);
    const col = [0.85 + 0.15 * k, 0.85 + 0.15 * hash01(b.z, b.x), 0.85 + 0.15 * k];
    if (b.kind === 'silo') {
      const seg = lod === 0 ? 8 : 5;
      for (let q = 0; q < seg; q++) {
        const a0 = (q / seg) * Math.PI * 2, a1 = ((q + 1) / seg) * Math.PI * 2;
        const p0 = [b.x + Math.cos(a0) * b.hx, b.z + Math.sin(a0) * b.hx], p1 = [b.x + Math.cos(a1) * b.hx, b.z + Math.sin(a1) * b.hx];
        const m = B.metal;
        const i0 = m.v(p0[0], y0, p0[1], q, 0, col), i1 = m.v(p1[0], y0, p1[1], q + 1, 0, col);
        const i2 = m.v(p1[0], y1, p1[1], q + 1, b.h / 4, col), i3 = m.v(p0[0], y1, p0[1], q, b.h / 4, col);
        m.quad(i0, i1, i2, i3, Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2));
        const top = m.v(b.x, y1 + 3, b.z, 0.5, 1, col);
        m.tri(i3, i2, top, Math.cos((a0 + a1) / 2), 1, Math.sin((a0 + a1) / 2));
      }
      continue;
    }
    const spec = KIND[b.kind] || KIND.midrise;
    let bucket = B.office;
    if (b.kind === 'tower') bucket = k < 0.6 ? B.glass : B.office;
    else if (b.kind === 'house') bucket = B.house;
    else if (b.kind === 'warehouse') bucket = B.metal;
    else if (b.kind === 'barn' || b.kind === 'shed') bucket = B.wood;
    else if (b.kind === 'station') bucket = B.concrete;
    // walls (UVs in bays and storeys), then the roof
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [b.x + c * u * b.hx - s * v * b.hz, b.z + s * u * b.hx + c * v * b.hz]);
    for (let q = 0; q < 4; q++) {
      const [ax, az] = corners[q], [bx, bz] = corners[(q + 1) % 4];
      const ur = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / spec.bay)), vr = (y1 - y0) / spec.storey;
      const i0 = bucket.v(ax, y0, az, 0, 0, col), i1 = bucket.v(bx, y0, bz, ur, 0, col);
      const i2 = bucket.v(bx, y1, bz, ur, vr, col), i3 = bucket.v(ax, y1, az, 0, vr, col);
      bucket.quad(i0, i1, i2, i3, (ax + bx) / 2 - b.x, 0, (az + bz) / 2 - b.z);
    }
    const pitched = b.kind === 'house' || b.kind === 'barn' || b.kind === 'shed';
    const roofCol = b.kind === 'barn' ? [0.75, 0.3, 0.25] : b.kind === 'house' ? (k < 0.5 ? [0.72, 0.36, 0.28] : [0.45, 0.45, 0.5]) : [0.9, 0.9, 0.9];
    if (pitched) {
      const rise = Math.min(b.hx, b.hz) * 0.7;
      const rx = c * (b.hx + 0.4), rz = s * (b.hx + 0.4);
      const ox = -s * (b.hz + 0.4), oz = c * (b.hz + 0.4);
      const r0 = [b.x - rx, y1 + rise, b.z - rz], r1 = [b.x + rx, y1 + rise, b.z + rz];
      const R = B.roof;
      for (const side of [1, -1]) {
        const e0 = R.v(b.x - rx + ox * side, y1 - 0.2, b.z - rz + oz * side, 0, 0, roofCol), e1 = R.v(b.x + rx + ox * side, y1 - 0.2, b.z + rz + oz * side, 2, 0, roofCol);
        const t1 = R.v(r1[0], r1[1], r1[2], 2, 1, roofCol), t0 = R.v(r0[0], r0[1], r0[2], 0, 1, roofCol);
        R.quad(e0, e1, t1, t0, ox * side, 1, oz * side);
      }
      for (const end of [1, -1]) { // gables in the wall material
        const ex = c * b.hx * end, ez = s * b.hx * end;
        const g0 = bucket.v(b.x + ex + -s * b.hz, y1, b.z + ez + c * b.hz, 0, 0, col), g1 = bucket.v(b.x + ex + s * b.hz, y1, b.z + ez - c * b.hz, 1, 0, col);
        const g2 = bucket.v(b.x + ex, y1 + rise, b.z + ez, 0.5, 0.5, col);
        bucket.tri(g0, g1, g2, ex, 0, ez);
      }
    } else {
      const t = corners.map(([px, pz]) => B.roof.v(px, y1, pz, px / 8, pz / 8, roofCol));
      B.roof.quad(t[0], t[1], t[2], t[3], 0, 1, 0);
      if (b.kind === 'station') B.props.box(b.x + c * (b.hx + 5), b.z + s * (b.hx + 5), ground + 4.2, ground + 4.6, 5, b.hz + 2, b.yaw, [0.9, 0.3, 0.2]);
    }
  }
  const lamps = [], signals = [];
  if (lod === 0) {
    for (const p of chunk.props) {
      const y = H(p.x, p.z);
      const k = hash01(p.x, p.z);
      if (p.kind === 'streetlight') lamps.push(p);
      else if (p.kind === 'trafficlight') signals.push(p);
      else if (p.kind === 'fence') B.wood.box(p.x, p.z, y - 0.3, y + 1, 4.5, 0.06, p.yaw, [1.6, 1.6, 1.5]);
      else if (p.kind === 'container') B.metal.box(p.x, p.z, y - 0.2, y + 2.6, 6, 1.3, p.yaw, CONTAINER[Math.floor(k * 4)], 2.6);
      else if (p.kind === 'crane') {
        const col = [1.2, 1.0, 0.25];
        for (const [ox, oz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) B.metal.box(p.x + ox, p.z + oz, y, y + 26, 0.5, 0.5, 0, col);
        B.metal.box(p.x + 6, p.z, y + 26, y + 28, 22, 1.2, 0, col);
      } else if (p.kind === 'cone') B.props.box(p.x, p.z, y, y + 0.7, 0.2, 0.2, p.yaw, [1, 0.45, 0.1]);
      else if (p.kind === 'barrel') B.props.box(p.x, p.z, y, y + 1.0, 0.35, 0.35, p.yaw, [0.25, 0.4, 0.65]);
      else if (p.kind === 'sign') {
        B.props.box(p.x, p.z, y - 0.5, y + 5.5, 0.12, 0.12, p.yaw, [0.6, 0.6, 0.62]);
        const board = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.8), mats.sign(p.label));
        board.position.set(p.x, y + 5.2, p.z);
        board.rotation.y = Math.atan2(-Math.cos(p.yaw), -Math.sin(p.yaw)); // faces oncoming traffic
        board.name = 'sign';
        group.add(board);
      }
    }
  }
  const names = { glass: mats.glass, office: mats.office, house: mats.house, metal: mats.metal, wood: mats.wood, concrete: mats.concrete, roof: mats.roof, props: mats.props };
  const bgroup = new THREE.Group();
  bgroup.name = 'buildings';
  for (const [k, bucket] of Object.entries(B)) {
    if (bucket.empty()) continue;
    const m = new THREE.Mesh(bucket.geometry(), names[k]);
    m.name = 'b-' + k;
    bgroup.add(m);
  }
  if (bgroup.children.length) group.add(bgroup);
  if (lamps.length) group.add(instanced(lampGeometry(), mats.lamp, lamps, H, 'streetlights'));
  if (signals.length) group.add(instanced(signalGeometry(), mats.lamp, signals, H, 'trafficlights'));
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function instanced(geo, mat, list, H, name, scaleOf, colorOf) {
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((p, i) => {
    const sc = scaleOf ? scaleOf(p) : 1;
    _q.setFromAxisAngle(_up, -(p.yaw || 0));
    _m.compose(_p.set(p.x, H(p.x, p.z) - 0.1, p.z), _q, _s.set(sc, sc, sc));
    mesh.setMatrixAt(i, _m);
    if (colorOf) mesh.setColorAt(i, colorOf(p));
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.name = name;
  return mesh;
}

function lampGeometry() {
  const b = new Bucket();
  b.box(0, 0, 0, 7, 0.08, 0.08, 0, [0.35, 0.36, 0.38]);
  b.box(0, 0, 7, 7.3, 0.5, 0.25, 0, [1.4, 1.3, 1.0]);
  return b.geometry();
}
function signalGeometry() {
  const b = new Bucket();
  b.box(0, 0, 0, 4.4, 0.1, 0.1, 0, [0.2, 0.2, 0.22]);
  b.box(0, 0, 4.4, 5.6, 0.25, 0.22, 0, [0.12, 0.12, 0.12]);
  b.box(0, 0.23, 5.25, 5.5, 0.1, 0.02, 0, [1.4, 0.2, 0.15]);
  b.box(0, 0.23, 4.95, 5.2, 0.1, 0.02, 0, [1.4, 1.1, 0.2]);
  b.box(0, 0.23, 4.65, 4.9, 0.1, 0.02, 0, [0.2, 1.3, 0.4]);
  return b.geometry();
}
function treeGeometry(lod) {
  const b = new Bucket();
  if (lod === 0) {
    b.box(0, 0, 0, 2.2, 0.18, 0.18, 0, [0.42, 0.3, 0.2]);
    const top = b.v(0, 8, 0, 0.5, 1, [0.9, 1.1, 0.85]);
    const ring = [];
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; ring.push(b.v(Math.cos(a) * 2.2, 1.8, Math.sin(a) * 2.2, k / 6, 0, [0.7, 0.85, 0.6])); }
    for (let k = 0; k < 6; k++) { const a = ((k + 0.5) / 6) * Math.PI * 2; b.tri(ring[k], ring[(k + 1) % 6], top, Math.cos(a), 0.5, Math.sin(a)); }
  } else {
    for (const yaw of [0, Math.PI / 2]) {
      const c = Math.cos(yaw) * 2, s = Math.sin(yaw) * 2;
      const a = b.v(-c, 0, -s, 0, 0, [0.6, 0.75, 0.5]), d = b.v(c, 0, s, 1, 0, [0.6, 0.75, 0.5]);
      const e = b.v(c * 0.3, 8, s * 0.3, 1, 1, [0.8, 1, 0.7]), f = b.v(-c * 0.3, 8, -s * 0.3, 0, 1, [0.8, 1, 0.7]);
      b.quad(a, d, e, f, -s, 0, c);
    }
  }
  return b.geometry();
}

function buildTrees(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk || !chunk.trees.length) return;
  const list = lod === 0 ? chunk.trees : chunk.trees.filter((_, i) => i % 2 === 0);
  const greens = [new THREE.Color(0.28, 0.45, 0.2), new THREE.Color(0.22, 0.38, 0.18), new THREE.Color(0.36, 0.48, 0.22)];
  const mesh = instanced(treeGeometry(lod), mats.foliage, list, region.ground.sampleHeight, 'trees', (t) => t.s, (t) => greens[Math.floor(hash01(t.x, t.z) * 3)]);
  group.add(mesh);
}

/**
 * @param {any} region from generateRegion/loadRegion
 * @param {number} cx @param {number} cz chunk coordinates (256 m)
 * @param {0|1} lod @param {any} mats from createOpenMaterials
 */
export function buildChunk(region, cx, cz, lod, mats) {
  const group = new THREE.Group();
  group.name = `chunk ${cx},${cz} lod${lod}`;
  buildTerrain(region, cx, cz, lod, mats, group);
  buildRoads(region, cx, cz, lod, mats, group);
  buildStructures(region, cx, cz, lod, mats, group);
  buildTrees(region, cx, cz, lod, mats, group);
  return group;
}

/** Frees geometry only; materials belong to the map. */
export function disposeChunk(group) {
  group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.isInstancedMesh && o.dispose) o.dispose(); });
}
