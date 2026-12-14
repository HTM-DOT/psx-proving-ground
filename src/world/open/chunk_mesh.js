import * as THREE from 'three';
import { valueNoise2 } from './rng.js';
import { Bucket, ROAD_LIFT } from './bucket.js';
import { buildStreetLevel } from './street_mesh.js';

// Builds the meshes of one 256 m chunk of the open world at two levels of detail.
// Geometry is in world coordinates; materials are shared and never disposed here.

const SIZE = 256;

export { Bucket, ROAD_LIFT };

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
  if (lod === 0) mesh.receiveShadow = true;
  group.add(mesh);

  // skirts hide cracks where a neighbour uses the other level of detail;
  // use smooth terrain border normals so LOD0/LOD1 seams never show dark/lit bands
  const sk = new Bucket();
  const skNor = [];
  const ox = x0 + SIZE / 2, oz = z0 + SIZE / 2;
  const edges = [[0, 0, 1, 0], [n, 0, 0, 1], [n, n, -1, 0], [0, n, 0, -1]];
  for (const [si, sj, di, dj] of edges) {
    for (let t = 0; t < n; t++) {
      const i = si + di * t, j = sj + dj * t, i2 = i + di, j2 = j + dj;
      const ka = (j * vn + i) * 3, kb = (j2 * vn + i2) * 3;
      const ca = [col[ka], col[ka + 1], col[ka + 2]], cb = [col[kb], col[kb + 1], col[kb + 2]];
      const a = sk.v(pos[ka], pos[ka + 1], pos[ka + 2], pos[ka] / 16, pos[ka + 2] / 16, ca);
      const b = sk.v(pos[kb], pos[kb + 1], pos[kb + 2], pos[kb] / 16, pos[kb + 2] / 16, cb);
      const c = sk.v(pos[kb], pos[kb + 1] - 4, pos[kb + 2], pos[kb] / 16, pos[kb + 2] / 16, cb);
      const d = sk.v(pos[ka], pos[ka + 1] - 4, pos[ka + 2], pos[ka] / 16, pos[ka + 2] / 16, ca);
      skNor.push(
        nor[ka], nor[ka + 1], nor[ka + 2],
        nor[kb], nor[kb + 1], nor[kb + 2],
        nor[kb], nor[kb + 1], nor[kb + 2],
        nor[ka], nor[ka + 1], nor[ka + 2],
      );
      sk.quad(a, b, c, d, pos[ka] - ox, 0, pos[ka + 2] - oz);
    }
  }
  const skGeo = sk.geometry();
  skGeo.setAttribute('normal', new THREE.Float32BufferAttribute(skNor, 3));
  const skirt = new THREE.Mesh(skGeo, mats.terrain);
  skirt.name = 'skirt';
  group.add(skirt);
}

function inChunk(x, z, cx, cz) { return Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz; }

function getRoadMeshCache(roads) {
  if (roads._meshCache) return roads._meshCache;
  const byChunk = new Map();
  const deg = new Map(), wid = new Map();
  for (let ei = 0; ei < roads.edges.length; ei++) {
    const e = roads.edges[ei];
    for (const id of [e.a, e.b]) {
      deg.set(id, (deg.get(id) || 0) + 1);
      wid.set(id, Math.max(wid.get(id) || 0, e.kind === 'dirt' ? 0 : e.width));
    }
    const pts = e.pts;
    const plen = pts.length;
    const nrmX = new Float32Array(plen);
    const nrmZ = new Float32Array(plen);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < plen; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      const a = pts[i > 0 ? i - 1 : 0], b = pts[i < plen - 1 ? i + 1 : plen - 1];
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      nrmX[i] = -dz / l;
      nrmZ[i] = dx / l;
    }
    const pad = e.width * 0.5 + 2;
    const entry = { e, nrmX, nrmZ, minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
    const seen = new Set();
    for (let i = 1; i < plen; i++) {
      const mx = (pts[i - 1].x + pts[i].x) * 0.5, mz = (pts[i - 1].z + pts[i].z) * 0.5;
      const ck = Math.floor(mx / SIZE) + ',' + Math.floor(mz / SIZE);
      if (seen.has(ck)) continue;
      seen.add(ck);
      let arr = byChunk.get(ck);
      if (!arr) { arr = []; byChunk.set(ck, arr); }
      arr.push(entry);
    }
  }
  const junctionsByChunk = new Map();
  for (let ni = 0; ni < roads.nodes.length; ni++) {
    const nd = roads.nodes[ni];
    const d = deg.get(nd.id) || 0;
    const w = wid.get(nd.id) || 0;
    if (d < 3 || !w) continue;
    const ck = Math.floor(nd.x / SIZE) + ',' + Math.floor(nd.z / SIZE);
    let arr = junctionsByChunk.get(ck);
    if (!arr) { arr = []; junctionsByChunk.set(ck, arr); }
    arr.push({ nd, w });
  }
  const cache = { byChunk, junctionsByChunk, deg, wid };
  roads._meshCache = cache;
  return cache;
}

function buildRoads(region, cx, cz, lod, mats, group) {
  const H = region.ground.sampleHeight;
  const paved = new Bucket(), avenue = new Bucket(), highway = new Bucket(), dirt = new Bucket(), junction = new Bucket();
  const lift = lod === 0 ? ROAD_LIFT : ROAD_LIFT + 0.14;
  const cache = getRoadMeshCache(region.roads);
  const ck = cx + ',' + cz;
  const chunkEdges = cache.byChunk.get(ck);
  const x0 = cx * SIZE, x1 = x0 + SIZE, z0 = cz * SIZE, z1 = z0 + SIZE;
  if (chunkEdges) {
    for (let ei = 0; ei < chunkEdges.length; ei++) {
      const ce = chunkEdges[ei];
      if (ce.maxX < x0 || ce.minX > x1 || ce.maxZ < z0 || ce.minZ > z1) continue;
      const e = ce.e;
      const pts = e.pts;
      const nrmX = ce.nrmX, nrmZ = ce.nrmZ;
      const hw = e.width / 2;
      const B = e.kind === 'dirt' ? dirt
        : (e.kind === 'highway' || e.kind === 'ring') ? highway
        : e.kind === 'avenue' ? avenue
        : paved;
      let dist = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (!inChunk((a.x + b.x) / 2, (a.z + b.z) / 2, cx, cz) || len < 0.01) { dist += len; continue; }
        const rows = lod === 0 ? Math.max(1, Math.ceil(len / 8)) : Math.max(4, Math.ceil(len / 12));
        let prev = null;
        for (let r = 0; r <= rows; r++) {
          const t = r / rows;
          const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
          let nx = nrmX[i - 1] + (nrmX[i] - nrmX[i - 1]) * t, nz = nrmZ[i - 1] + (nrmZ[i] - nrmZ[i - 1]) * t;
          const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
          const v = (dist + len * t) / (e.kind === 'dirt' ? 8 : e.width); // square texels: u spans the road width
          const wu = e.kind === 'dirt' ? hw / 4 : 1;
          const lx = x + nx * hw, lz = z + nz * hw, rx = x - nx * hw, rz = z - nz * hw;
          const row = [
            B.v(lx, H(lx, lz) + lift, lz, 0, v, WHITE),
            B.v(x, H(x, z) + lift, z, wu / 2, v, WHITE),
            B.v(rx, H(rx, rz) + lift, rz, wu, v, WHITE),
          ];
          if (prev) for (let k = 0; k < row.length - 1; k++) B.quad(prev[k], prev[k + 1], row[k + 1], row[k], 0, 1, 0);
          prev = row;
        }
        dist += len;
      }
    }
  }
  if (lod <= 1) {
    const segs = lod === 0 ? 12 : 8;
    const jList = cache.junctionsByChunk.get(ck);
    if (jList) {
      for (let ji = 0; ji < jList.length; ji++) {
        const { nd, w } = jList[ji];
        // Cover full 4-way road overlap (diagonal half-width >= w * 0.707) to prevent Z-fighting
        const r = w * 0.75 + 1.8, y = H(nd.x, nd.z) + lift + 0.025;
        const c = junction.v(nd.x, y, nd.z, nd.x / 8, nd.z / 8, WHITE);
        const ring = [];
        for (let k = 0; k < segs; k++) {
          const ang = (k / segs) * Math.PI * 2, px = nd.x + Math.cos(ang) * r, pz = nd.z + Math.sin(ang) * r;
          ring.push(junction.v(px, H(px, pz) + lift + 0.02, pz, px / 8, pz / 8, WHITE));
        }
        for (let k = 0; k < segs; k++) junction.tri(c, ring[k], ring[(k + 1) % segs], 0, 1, 0);
      }
    }
  }
  const roadLayers = [
    [paved, mats.road, 'roads'],
    [avenue, mats.avenueRoad || mats.road, 'avenue-roads'],
    [highway, mats.highwayRoad || mats.road, 'highway-roads'],
    [dirt, mats.dirtRoad, 'dirt-roads'],
    [junction, mats.junction, 'junctions'],
  ];
  for (const [B, mat, name] of roadLayers) {
    if (B.empty()) continue;
    const m = new THREE.Mesh(B.geometry(), mat);
    m.name = name;
    if (lod === 0) m.receiveShadow = true;
    group.add(m);
  }
}

// family houses: siding colours (over a pale clapboard texture) and roof colours
const SIDING = [[0.97, 0.93, 0.82], [0.78, 0.87, 0.94], [0.8, 0.87, 0.72], [1.0, 1.0, 0.98], [1.0, 0.9, 0.62], [0.82, 0.82, 0.84], [0.9, 0.66, 0.56], [0.7, 0.8, 0.74]];
const ROOFS = [[0.42, 0.42, 0.47], [0.62, 0.34, 0.25], [0.38, 0.29, 0.23], [0.3, 0.35, 0.42], [0.32, 0.37, 0.28]];
const FOUNDATION = 0.35;

const KIND = {
  tower: { storey: 3.4, bay: 4 }, midrise: { storey: 3.2, bay: 4 }, house: { storey: 2.8, bay: 4 }, garage: { storey: 2.8, bay: 3.5 },
  warehouse: { storey: 4, bay: 4 }, barn: { storey: 3, bay: 3 }, shed: { storey: 3, bay: 3 }, station: { storey: 3, bay: 4 },
};

function buildStructures(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk) return;
  const H = region.ground.sampleHeight;
  const B = { glass: new Bucket(), office: new Bucket(), house: new Bucket(), siding: new Bucket(), metal: new Bucket(), wood: new Bucket(), concrete: new Bucket(), roof: new Bucket(), props: new Bucket(), gdoor: new Bucket(), drive: new Bucket() };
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
    const family = b.kind === 'house' || b.kind === 'garage';
    let base = y0;
    if (family) { // houses and garages stand on a low foundation in LOD0; LOD1 skips foundation geometry
      if (lod === 0) {
        const fc = [0.62, 0.6, 0.57];
        B.concrete.box(b.x, b.z, y0, ground + FOUNDATION, b.hx + 0.06, b.hz + 0.06, b.yaw, fc, 1);
        base = ground + FOUNDATION;
      }
      col[0] = SIDING[b.pal || 0][0]; col[1] = SIDING[b.pal || 0][1]; col[2] = SIDING[b.pal || 0][2];
    }
    const top = family ? ground + FOUNDATION + b.h : y1;
    let bucket = B.office;
    if (b.kind === 'tower') bucket = k < 0.6 ? B.glass : B.office;
    else if (b.kind === 'house') bucket = B.house;
    else if (b.kind === 'garage') bucket = B.siding;
    else if (b.kind === 'warehouse') bucket = B.metal;
    else if (b.kind === 'barn' || b.kind === 'shed') bucket = B.wood;
    else if (b.kind === 'station') bucket = B.concrete;
    // walls (UVs in bays and storeys), then the roof
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [b.x + c * u * b.hx - s * v * b.hz, b.z + s * u * b.hx + c * v * b.hz]);
    for (let q = 0; q < 4; q++) {
      const [ax, az] = corners[q], [bx, bz] = corners[(q + 1) % 4];
      const ur = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / spec.bay)), vr = (top - base) / spec.storey;
      const i0 = bucket.v(ax, base, az, 0, 0, col), i1 = bucket.v(bx, base, bz, ur, 0, col);
      const i2 = bucket.v(bx, top, bz, ur, vr, col), i3 = bucket.v(ax, top, az, 0, vr, col);
      bucket.quad(i0, i1, i2, i3, (ax + bx) / 2 - b.x, 0, (az + bz) / 2 - b.z);
    }
    const pitched = family || b.kind === 'barn' || b.kind === 'shed';
    const roofCol = b.kind === 'barn' ? [0.75, 0.3, 0.25] : family ? ROOFS[b.roof || 0] : [0.9, 0.9, 0.9];
    if (pitched) {
      const rise = Math.min(b.hx, b.hz) * (b.kind === 'garage' ? 0.45 : 0.62);
      const y1 = top;
      const rx = c * (b.hx + 0.4), rz = s * (b.hx + 0.4);
      const ox = -s * (b.hz + 0.4), oz = c * (b.hz + 0.4);
      const r0 = [b.x - rx, y1 + rise, b.z - rz], r1 = [b.x + rx, y1 + rise, b.z + rz];
      const R = B.roof;
      for (const side of [1, -1]) {
        const e0 = R.v(b.x - rx + ox * side, y1 - 0.2, b.z - rz + oz * side, 0, 0, roofCol), e1 = R.v(b.x + rx + ox * side, y1 - 0.2, b.z + rz + oz * side, 2, 0, roofCol);
        const t1 = R.v(r1[0], r1[1], r1[2], 2, 1, roofCol), t0 = R.v(r0[0], r0[1], r0[2], 0, 1, roofCol);
        R.quad(e0, e1, t1, t0, ox * side, 1, oz * side);
      }
      // Put house gables into windowless siding bucket so attic triangles never show sliced ghost windows
      const gBucket = b.kind === 'house' ? B.siding : bucket;
      for (const end of [1, -1]) {
        const ex = c * b.hx * end, ez = s * b.hx * end;
        const g0 = gBucket.v(b.x + ex + -s * b.hz, y1, b.z + ez + c * b.hz, 0, 0, col), g1 = gBucket.v(b.x + ex + s * b.hz, y1, b.z + ez - c * b.hz, 1, 0, col);
        const g2 = gBucket.v(b.x + ex, y1 + rise, b.z + ez, 0.5, 0.5, col);
        gBucket.tri(g0, g1, g2, ex, 0, ez);
      }
      if (lod === 0 && b.kind === 'house' && b.chimney) { // brick chimney through the roof near one gable
        const cu = b.hx * 0.62 * (k < 0.5 ? -1 : 1), cv = b.hz * 0.3;
        B.props.box(b.x + c * cu - s * cv, b.z + s * cu + c * cv, top + rise * 0.4, top + rise + 0.9, 0.32, 0.4, b.yaw, [0.62, 0.32, 0.24], 0.5);
      }
      if (lod === 0 && b.kind === 'garage') { // roll-up door and concrete driveway meeting sidewalk flush (+0.21 m)
        const nx = -s * b.f, nz = c * b.f, fx = b.x + nx * (b.hz + 0.08), fz = b.z + nz * (b.hz + 0.08);
        const P = (u, out, y) => [fx + c * u + nx * out, y, fz + s * u + nz * out];
        B.gdoor.face(P(-1.35, 0, ground), P(1.35, 0, ground), P(1.35, 0, ground + 2.2), P(-1.35, 0, ground + 2.2), [nx, 0, nz], WHITE);
        const q = [P(-1.5, 0, 0), P(1.5, 0, 0), P(1.5, 5.6, 0), P(-1.5, 5.6, 0)];
        q[0][1] = H(q[0][0], q[0][2]) + 0.05;
        q[1][1] = H(q[1][0], q[1][2]) + 0.05;
        q[2][1] = H(q[2][0], q[2][2]) + ROAD_LIFT + 0.15;
        q[3][1] = H(q[3][0], q[3][2]) + ROAD_LIFT + 0.15;
        B.drive.face(q[0], q[1], q[2], q[3], [0, 1, 0], [0.8, 0.79, 0.76], 1.5, 2.8);
      }
    } else {
      const t = corners.map(([px, pz]) => B.roof.v(px, top, pz, px / 8, pz / 8, roofCol));
      B.roof.quad(t[0], t[1], t[2], t[3], 0, 1, 0);
      if (b.kind === 'station') {
        const cxS = b.x + c * (b.hx + 5), czS = b.z + s * (b.hx + 5);
        B.props.box(cxS, czS, ground + 4.2, ground + 4.6, 5, b.hz + 2, b.yaw, [0.9, 0.3, 0.2]);
        const pu = 3.8, pv = b.hz + 0.8;
        for (const [su, sv] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const px = cxS + c * (su * pu) - s * (sv * pv), pz = czS + s * (su * pu) + c * (sv * pv);
          const py0 = Math.min(ground, H(px, pz)) - 0.5;
          B.concrete.box(px, pz, py0, ground + 4.2, 0.25, 0.25, b.yaw, [0.85, 0.85, 0.85], 0.5);
        }
      }
    }
  }
  for (const p of chunk.props) {
    const isLandmark = p.kind === 'crane' || p.kind === 'watertower' || p.kind === 'silo' || p.kind === 'chimney' || p.kind === 'tank';
    if (lod !== 0 && !isLandmark) continue;
    const y = H(p.x, p.z);
    const k = hash01(p.x, p.z);
    if (p.kind === 'container') B.metal.box(p.x, p.z, y - 0.2, y + 2.6, 6, 1.3, p.yaw, CONTAINER[Math.floor(k * 4)], 2.6);
    else if (p.kind === 'crane') {
      const col = [1.2, 1.0, 0.25];
      for (const [ox, oz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) {
        const lx = p.x + ox, lz = p.z + oz;
        const ly = Math.min(y, H(lx, lz)) - 0.5;
        B.metal.box(lx, lz, ly, y + 26, 0.5, 0.5, 0, col);
      }
      B.metal.box(p.x + 6, p.z, y + 26, y + 28, 22, 1.2, 0, col);
    } else if (p.kind === 'watertower') {
      const steel = [0.58, 0.62, 0.68], tankCol = [0.78, 0.82, 0.86];
      for (const [ox, oz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]) {
        const lx = p.x + ox, lz = p.z + oz;
        const ly = Math.min(y, H(lx, lz)) - 0.6;
        B.metal.box(lx, lz, ly, y + 14.5, 0.35, 0.35, 0, steel);
      }
      B.metal.box(p.x, p.z, y + 14.2, y + 20.5, 3.6, 3.6, p.yaw || 0, tankCol, 3.0);
      B.roof.box(p.x, p.z, y + 20.5, y + 21.8, 3.9, 3.9, p.yaw || 0, [0.42, 0.45, 0.5], 2.0);
    } else if (p.kind === 'silo' || p.kind === 'tank') {
      const rad = p.kind === 'tank' ? 4.5 : 3.2;
      const h = p.kind === 'tank' ? 7.5 : 16.0;
      const seg = lod === 0 ? 8 : 6;
      const col = p.kind === 'tank' ? [0.84, 0.86, 0.88] : [0.76, 0.78, 0.80];
      const y0 = y - 0.8;
      for (let q = 0; q < seg; q++) {
        const a0 = (q / seg) * Math.PI * 2, a1 = ((q + 1) / seg) * Math.PI * 2;
        const p0 = [p.x + Math.cos(a0) * rad, p.z + Math.sin(a0) * rad];
        const p1 = [p.x + Math.cos(a1) * rad, p.z + Math.sin(a1) * rad];
        const i0 = B.metal.v(p0[0], y0, p0[1], q, 0, col), i1 = B.metal.v(p1[0], y0, p1[1], q + 1, 0, col);
        const i2 = B.metal.v(p1[0], y + h, p1[1], q + 1, h / 4, col), i3 = B.metal.v(p0[0], y + h, p0[1], q, h / 4, col);
        B.metal.quad(i0, i1, i2, i3, Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2));
        const topV = B.metal.v(p.x, y + h + (p.kind === 'tank' ? 0.6 : 2.2), p.z, 0.5, 1, col);
        B.metal.tri(i3, i2, topV, Math.cos((a0 + a1) / 2), 1, Math.sin((a0 + a1) / 2));
      }
    } else if (p.kind === 'chimney') {
      const col = [0.68, 0.36, 0.28];
      B.concrete.box(p.x, p.z, y - 0.8, y + 24, 1.35, 1.35, p.yaw || 0, col, 3.0);
      B.concrete.box(p.x, p.z, y + 23.2, y + 24.4, 1.55, 1.55, p.yaw || 0, [0.46, 0.44, 0.44], 1.0);
    } else if (p.kind === 'cone') B.props.box(p.x, p.z, y, y + 0.7, 0.2, 0.2, p.yaw, [1, 0.45, 0.1]);
    else if (p.kind === 'barrel') B.props.box(p.x, p.z, y, y + 1.0, 0.35, 0.35, p.yaw, [0.25, 0.4, 0.65]);
    else if (p.kind === 'sign') {
      // Offset support pole -0.22 m behind the sign panel so it never pokes through the front face
      const poleX = p.x + Math.cos(p.yaw) * 0.22, poleZ = p.z + Math.sin(p.yaw) * 0.22;
      const poleY = Math.min(y, H(poleX, poleZ)) - 0.5;
      B.props.box(poleX, poleZ, poleY, y + 5.1, 0.12, 0.12, p.yaw, [0.6, 0.6, 0.62]);
      const board = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.8), mats.sign(p.label));
      board.position.set(p.x, y + 5.2, p.z);
      board.rotation.y = Math.atan2(-Math.cos(p.yaw), -Math.sin(p.yaw)); // faces oncoming traffic
      board.name = 'sign';
      board.castShadow = true;
      board.receiveShadow = true;
      group.add(board);
    }
  }
  const names = { glass: mats.glass, office: mats.office, house: mats.house, siding: mats.siding, metal: mats.metal, wood: mats.wood, concrete: mats.concrete, roof: mats.roof, props: mats.props, gdoor: mats.doorGarage, drive: mats.sidewalk };
  const bgroup = new THREE.Group();
  bgroup.name = 'buildings';
  for (const [k, bucket] of Object.entries(B)) {
    if (bucket.empty()) continue;
    const m = new THREE.Mesh(bucket.geometry(), names[k]);
    m.name = 'b-' + k;
    if (lod === 0) {
      m.castShadow = (k !== 'drive');
      m.receiveShadow = true;
    }
    bgroup.add(m);
  }
  if (bgroup.children.length) group.add(bgroup);
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _ib = new THREE.Box3(), _imin = new THREE.Vector3(), _imax = new THREE.Vector3();
function instanced(geo, mat, list, H, name, scaleOf, colorOf) {
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let maxSc = 1;
  list.forEach((p, i) => {
    const sc = scaleOf ? scaleOf(p) : 1;
    if (sc > maxSc) maxSc = sc;
    const py = H(p.x, p.z) - 0.1;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    _q.setFromAxisAngle(_up, -(p.yaw || 0));
    _m.compose(_p.set(p.x, py, p.z), _q, _s.set(sc, sc, sc));
    mesh.setMatrixAt(i, _m);
    if (colorOf) mesh.setColorAt(i, colorOf(p));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (list.length > 0) {
    if (geo.userData && geo.userData.shared) {
      mesh.frustumCulled = false;
    } else {
      const pad = maxSc * 10;
      _ib.set(_imin.set(minX - pad, minY - 2, minZ - pad), _imax.set(maxX + pad, maxY + pad, maxZ + pad));
      geo.boundingSphere = _ib.getBoundingSphere(new THREE.Sphere());
    }
  }
  mesh.name = name;
  return mesh;
}

const _treeGeoCache = [null, null];
const TREE_GREENS = [new THREE.Color(0.28, 0.45, 0.2), new THREE.Color(0.22, 0.38, 0.18), new THREE.Color(0.36, 0.48, 0.22)];

function treeGeometry(lod) {
  const idx = lod === 0 ? 0 : 1;
  if (_treeGeoCache[idx]) return _treeGeoCache[idx];
  const b = new Bucket();
  if (lod === 0) {
    // Keep trunk & cone UVs inside the opaque core of the alpha-cutout foliage texture
    const tCol = [0.42, 0.3, 0.2];
    const hw = 0.19;
    const tc = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]];
    for (let q = 0; q < 4; q++) {
      const [ax, az] = tc[q], [bx, bz] = tc[(q + 1) % 4];
      const i0 = b.v(ax, 0, az, 0.45, 0.25, tCol), i1 = b.v(bx, 0, bz, 0.55, 0.25, tCol);
      const i2 = b.v(bx, 2.4, bz, 0.55, 0.55, tCol), i3 = b.v(ax, 2.4, az, 0.45, 0.55, tCol);
      b.quad(i0, i1, i2, i3, (ax + bx) * 0.5, 0, (az + bz) * 0.5);
    }
    // two-tiered canopy for richer silhouette while staying well inside the vertex budget
    const tier = (yBase, yTop, rad, colLo, colHi) => {
      const top = b.v(0, yTop, 0, 0.5, 0.78, colHi);
      const ring = [];
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const u = 0.28 + (k % 2) * 0.44;
        ring.push(b.v(Math.cos(a) * rad, yBase, Math.sin(a) * rad, u, 0.28, colLo));
      }
      for (let k = 0; k < 6; k++) { const a = ((k + 0.5) / 6) * Math.PI * 2; b.tri(ring[k], ring[(k + 1) % 6], top, Math.cos(a), 0.55, Math.sin(a)); }
    };
    tier(1.9, 5.6, 2.4, [0.68, 0.84, 0.58], [0.92, 1.08, 0.82]);
    tier(4.4, 8.4, 1.65, [0.76, 0.94, 0.66], [1.0, 1.15, 0.88]);
  } else {
    for (const yaw of [0, Math.PI / 2]) {
      const c = Math.cos(yaw) * 2.4, s = Math.sin(yaw) * 2.4;
      const a = b.v(-c, 0, -s, 0, 0, [0.6, 0.75, 0.5]), d = b.v(c, 0, s, 1, 0, [0.6, 0.75, 0.5]);
      const e = b.v(c, 8.2, s, 1, 1, [0.8, 1, 0.7]), f = b.v(-c, 8.2, -s, 0, 1, [0.8, 1, 0.7]);
      b.quad(a, d, e, f, -s, 0, c);
    }
  }
  const g = b.geometry();
  g.userData.shared = true;
  _treeGeoCache[idx] = g;
  return g;
}

function buildTrees(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk || !chunk.trees.length) return;
  const list = lod === 0 ? chunk.trees : chunk.trees.filter((_, i) => i % 2 === 0);
  const mesh = instanced(treeGeometry(lod), mats.foliage, list, region.ground.sampleHeight, 'trees', (t) => t.s, (t) => TREE_GREENS[Math.floor(hash01(t.x, t.z) * 3)]);
  if (lod === 0) { mesh.castShadow = true; mesh.receiveShadow = true; }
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
  buildStreetLevel(region, cx, cz, lod, mats, group);
  return group;
}

/** Frees geometry only; materials belong to the map. */
export function disposeChunk(group) {
  group.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    if (o.isInstancedMesh && o.dispose) o.dispose();
    if (o.userData.ownMaterial) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
  });
}
