import * as THREE from 'three';
import { registry } from '../../registry.js';
import { Bucket, ROAD_LIFT } from './bucket.js';
import { ROAD_LAYER_LIFT, sampleSurfaceNormal } from './ground.js';
import { streetscape, edgePoint, CURB, SHOP_TYPES } from './streetscape.js';
import { propGeometry, parkedCarGeometry, urbanTreeGeometry, streetlightGeometry, PROP_BASE } from './street_kit.js';
import { STOREFRONT_SLOTS, doorAtlasUV } from './materials.js';
import { isEnterableBuilding } from './lots.js';
import { hash2i } from './rng.js';
import { hypot2 } from '../../shared/math.js';
import { setShadowSubset } from '../../render/shadow_subset.js';

const hash01 = (x, z) => hash2i(Math.round(x * 10), Math.round(z * 10), 0x5f0e) / 4294967296;

// Street level meshes for one chunk: sidewalks and curbs, zebra crossings, shop fronts and
// doors, street furniture and parked cars. LOD1 keeps only the trees.

const SIZE = 256;
const SLAB = 3.0; // sidewalk 2x2 slab texture repeat (m)
const inChunk = (x, z, cx, cz) => Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz;
const WHITE = [1, 1, 1];
const _snTmp = [0, 1, 0];
const PARK_COLORS = [0x8a2a22, 0x2a4f8a, 0xc8c4b8, 0x26282c, 0x3a6a42, 0xb8902e, 0x7a7f86, 0x5a2a4e, 0x9a6a3a, 0x40586a];
const GREENS = [new THREE.Color(1, 1, 1), new THREE.Color(0.85, 0.95, 0.8), new THREE.Color(1.1, 1.05, 0.8)];

function getSidewalksByChunk(L, nodes) {
  if (L._byChunk) return L._byChunk;
  const byChunk = new Map();
  for (const I of L.info.values()) {
    const seen = new Set();
    const p = I.e.pts;
    for (let i = 1; i < p.length; i++) {
      const ck = Math.floor((p[i - 1].x + p[i].x) * 0.5 / SIZE) + ',' + Math.floor((p[i - 1].z + p[i].z) * 0.5 / SIZE);
      if (!seen.has(ck)) {
        seen.add(ck);
        let arr = byChunk.get(ck);
        if (!arr) { arr = []; byChunk.set(ck, arr); }
        arr.push(I);
      }
    }
    for (const end of ['a', 'b']) {
      if (!I.cross[end]) continue;
      const n = nodes[end === 'a' ? I.e.a : I.e.b];
      if (!n) continue;
      const ck = Math.floor(n.x / SIZE) + ',' + Math.floor(n.z / SIZE);
      if (!seen.has(ck)) {
        seen.add(ck);
        let arr = byChunk.get(ck);
        if (!arr) { arr = []; byChunk.set(ck, arr); }
        arr.push(I);
      }
    }
  }
  L._byChunk = byChunk;
  return byChunk;
}

function buildSidewalks(region, cx, cz, lod, mats, group, sharedSidewalkBucket) {
  const L = streetscape(region).layout, H = region.ground.sampleHeight;
  const list = getSidewalksByChunk(L, region.roads.nodes).get(cx + ',' + cz);
  if (!list) return;
  const B = sharedSidewalkBucket || new Bucket(), paint = new Bucket();
  const top = [0.64, 0.63, 0.6], curbCol = [0.6, 0.59, 0.57], lip = [0.5, 0.49, 0.47];
  for (let li = 0; li < list.length; li++) {
    const I = list[li];
    const p = I.e.pts;
    for (let i = 1; i < p.length; i++) {
      if (!inChunk((p[i - 1].x + p[i].x) / 2, (p[i - 1].z + p[i].z) / 2, cx, cz)) continue;
      const segA = I.cum[i - 1], segB = I.cum[i];
      for (const s of [1, -1]) {
        const lo = I.trim.a[s], hi = I.len - I.trim.b[s];
        const a0 = Math.max(segA, lo), a1 = Math.min(segB, hi);
        if (a1 - a0 < 0.05) continue;
        const rows = Math.max(1, Math.ceil((a1 - a0) / (lod === 0 ? 6 : 12)));
        let prev = null;
        const fRoad = (q) => [s * q.tz, 0, -s * q.tx], fOut = (q) => [-s * q.tz, 0, s * q.tx];
        for (let r = 0; r <= rows; r++) {
          const a = a0 + ((a1 - a0) * r) / rows;
          const qi = edgePoint(I, a, s * I.hw), qo = edgePoint(I, a, s * (I.hw + I.sw));
          const hiG = H(qi.x, qi.z), hoG = H(qo.x, qo.z);
          const yiTop = hiG + ROAD_LAYER_LIFT.SIDEWALK, yoTop = hoG + ROAD_LAYER_LIFT.SIDEWALK;
          const yiBase = hiG + ROAD_LAYER_LIFT.CURB_BASE - 0.03, yoBase = hoG + ROAD_LAYER_LIFT.CURB_BASE - 0.40;
          const v = a / SLAB;
          const row = {
            q: qi,
            ti: B.v(qi.x, yiTop, qi.z, 0, v, top), to: B.v(qo.x, yoTop, qo.z, I.sw / SLAB, v, top),
            ci: B.v(qi.x, yiTop, qi.z, v, 0.1, curbCol), cb: B.v(qi.x, yiBase, qi.z, v, 0, mulc(curbCol, 0.8)),
            oi: B.v(qo.x, yoTop, qo.z, v, 0.25, lip), ob: B.v(qo.x, yoBase, qo.z, v, 0, lip),
          };
          if (prev) {
            sampleSurfaceNormal(region.ground, (qi.x + qo.x) * 0.5, (qi.z + qo.z) * 0.5, _snTmp);
            B.quad(prev.ti, prev.to, row.to, row.ti, _snTmp[0], _snTmp[1], _snTmp[2]);
            const fr = fRoad(row.q), fo = fOut(row.q);
            B.quad(prev.cb, row.cb, row.ci, prev.ci, fr[0], 0, fr[2]);
            B.quad(prev.ob, row.ob, row.oi, prev.oi, fo[0], 0, fo[2]);
          }
          // end caps where the sidewalk stops at a crossing
          if ((r === 0 && Math.abs(a - lo) < 1e-6) || (r === rows && Math.abs(a - hi) < 1e-6)) {
            const dir = r === 0 ? -1 : 1;
            const c0 = B.v(qi.x, yiTop, qi.z, 0, 0.1, curbCol), c1 = B.v(qo.x, yoTop, qo.z, I.sw / SLAB, 0.1, curbCol);
            const c2 = B.v(qo.x, yoBase, qo.z, I.sw / SLAB, 0, curbCol), c3 = B.v(qi.x, yiBase, qi.z, 0, 0, curbCol);
            B.quad(c0, c1, c2, c3, row.q.tx * dir, 0, row.q.tz * dir);
          }
          prev = row;
        }
      }
    }
    // zebra crossings over this edge at its junction ends (LOD0 only)
    if (lod === 0) for (const end of ['a', 'b']) {
      if (!I.cross[end]) continue;
      const n = region.roads.nodes[end === 'a' ? I.e.a : I.e.b];
      if (!inChunk(n.x, n.z, cx, cz)) continue;
      const ca = end === 'a' ? I.crossAt.a : I.len - I.crossAt.b;
      for (let lat = -I.hw + 0.5; lat <= I.hw - 0.75; lat += 1.05) {
        const pts = [[ca - 1.5, lat], [ca + 1.5, lat], [ca + 1.5, lat + 0.55], [ca - 1.5, lat + 0.55]].map(([a, l]) => {
          const q = edgePoint(I, a, l);
          return [q.x, H(q.x, q.z) + ROAD_LAYER_LIFT.CROSSWALK, q.z];
        });
        const k = 0.9 + 0.1 * Math.sin(lat * 7 + ca);
        sampleSurfaceNormal(region.ground, (pts[0][0] + pts[2][0]) * 0.5, (pts[0][2] + pts[2][2]) * 0.5, _snTmp);
        paint.face(pts[0], pts[1], pts[2], pts[3], _snTmp, [k, k, k], 2, 0.4);
      }
    }
  }
  // PROP-73 & PROP-74: Unified corner polygons & T-junction bridges from sidewalkLayout()
  // Shares exact endpoint height (ROAD_LIFT + CURB, no -0.002 Z-fighting offset) with 3-segment curved curb arcs.
  if (!L._cornerPolysByChunk) {
    const cbc = new Map();
    const listAll = L.cornerPolys || [];
    for (let i = 0; i < listAll.length; i++) {
      const cp = listAll[i];
      const ck = Math.floor(cp.nx / SIZE) + ',' + Math.floor(cp.nz / SIZE);
      let arr = cbc.get(ck);
      if (!arr) { arr = []; cbc.set(ck, arr); }
      arr.push(cp);
    }
    L._cornerPolysByChunk = cbc;
  }
  const cPolys = L._cornerPolysByChunk.get(cx + ',' + cz);
  if (cPolys) {
    const yOff = ROAD_LAYER_LIFT.SIDEWALK;
    const addSkirt = (ax, ay, az, bx, by, bz, drop, col, fnx, fnz) => {
      if (hypot2(bx - ax, bz - az) < 0.05) return;
      const k0 = B.v(ax, ay, az, 0, 0.1, col);
      const k1 = B.v(bx, by, bz, 1, 0.1, col);
      const k2 = B.v(bx, by - drop, bz, 1, 0, mulc(col, 0.8));
      const k3 = B.v(ax, ay - drop, az, 0, 0, mulc(col, 0.8));
      B.quad(k0, k1, k2, k3, fnx, 0, fnz);
    };
    for (let ci = 0; ci < cPolys.length; ci++) {
      const cp = cPolys[ci];
      const qi1 = cp.qi1, qo1 = cp.qo1, qi2 = cp.qi2, qo2 = cp.qo2;
      const yi1 = H(qi1.x, qi1.z) + yOff, yo1 = H(qo1.x, qo1.z) + yOff;
      const yi2 = H(qi2.x, qi2.z) + yOff, yo2 = H(qo2.x, qo2.z) + yOff;
      if (cp.type === 'tbridge') {
        const vi1 = B.v(qi1.x, yi1, qi1.z, qi1.x / SLAB, qi1.z / SLAB, top);
        const vo1 = B.v(qo1.x, yo1, qo1.z, qo1.x / SLAB, qo1.z / SLAB, top);
        const vi2 = B.v(qi2.x, yi2, qi2.z, qi2.x / SLAB, qi2.z / SLAB, top);
        const vo2 = B.v(qo2.x, yo2, qo2.z, qo2.x / SLAB, qo2.z / SLAB, top);
        sampleSurfaceNormal(region.ground, (qi1.x + qo2.x) * 0.5, (qi1.z + qo2.z) * 0.5, _snTmp);
        B.quad(vi1, vo1, vo2, vi2, _snTmp[0], _snTmp[1], _snTmp[2]);
        addSkirt(qi1.x, yi1, qi1.z, qi2.x, yi2, qi2.z, CURB + 0.04, curbCol, -cp.n1x, -cp.n1z);
        addSkirt(qo1.x, yo1, qo1.z, qo2.x, yo2, qo2.z, CURB + 0.42, lip, cp.n1x, cp.n1z);
      } else {
        const pOut = cp.pOut;
        const yOut = H(pOut.x, pOut.z) + yOff;
        const vOut = B.v(pOut.x, yOut, pOut.z, pOut.x / SLAB, pOut.z / SLAB, top);
        const vo1 = B.v(qo1.x, yo1, qo1.z, qo1.x / SLAB, qo1.z / SLAB, top);
        const vo2 = B.v(qo2.x, yo2, qo2.z, qo2.x / SLAB, qo2.z / SLAB, top);
        const arc = cp.arcPts; // 4 points: [qi1, arc1, arc2, qi2]
        const aVerts = [];
        const aYs = [];
        for (let k = 0; k < arc.length; k++) {
          const ay = H(arc[k].x, arc[k].z) + yOff;
          aYs.push(ay);
          aVerts.push(B.v(arc[k].x, ay, arc[k].z, arc[k].x / SLAB, arc[k].z / SLAB, top));
        }
        // Fan triangles from pOut to outer endpoints and curved inner curb arc (A34 terrain normal)
        sampleSurfaceNormal(region.ground, pOut.x, pOut.z, _snTmp);
        B.tri(vOut, vo1, aVerts[0], _snTmp[0], _snTmp[1], _snTmp[2]);
        for (let k = 0; k < aVerts.length - 1; k++) {
          B.tri(vOut, aVerts[k], aVerts[k + 1], _snTmp[0], _snTmp[1], _snTmp[2]);
        }
        B.tri(vOut, aVerts[aVerts.length - 1], vo2, _snTmp[0], _snTmp[1], _snTmp[2]);
        // 3-segment curved inner curb skirt
        for (let k = 0; k < arc.length - 1; k++) {
          const a = arc[k], b = arc[k + 1];
          const dx = b.x - a.x, dz = b.z - a.z, l = hypot2(dx, dz) || 1;
          // Outward toward road (opposite of pOut)
          let fnx = -dz / l, fnz = dx / l;
          const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
          if (fnx * (pOut.x - mx) + fnz * (pOut.z - mz) > 0) { fnx = -fnx; fnz = -fnz; }
          addSkirt(a.x, aYs[k], a.z, b.x, aYs[k + 1], b.z, CURB + 0.04, curbCol, fnx, fnz);
        }
        addSkirt(qo1.x, yo1, qo1.z, pOut.x, yOut, pOut.z, CURB + 0.42, lip, cp.n1x, cp.n1z);
        addSkirt(pOut.x, yOut, pOut.z, qo2.x, yo2, qo2.z, CURB + 0.42, lip, cp.n2x, cp.n2z);
      }
    }
  }
  if (!sharedSidewalkBucket && !B.empty()) { const m = new THREE.Mesh(B.geometry(), mats.sidewalk); m.name = 'sidewalks'; m.receiveShadow = true; group.add(m); }
  if (!paint.empty()) { const m = new THREE.Mesh(paint.geometry(), mats.paint); m.name = 'crossings'; m.receiveShadow = true; group.add(m); }
}
function mulc(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/** Ground floors: shop windows, doors, awnings and name boards; porches on houses. */
function addAtlasDoor(bucket, p0, p1, p2, p3, f, col, kind = 'shop', seed = 0) {
  const uv = doorAtlasUV(kind, seed);
  const a = bucket.v(p0[0], p0[1], p0[2], uv.u0, uv.v0, col);
  const b = bucket.v(p1[0], p1[1], p1[2], uv.u1, uv.v0, col);
  const c = bucket.v(p2[0], p2[1], p2[2], uv.u1, uv.v1, col);
  const d = bucket.v(p3[0], p3[1], p3[2], uv.u0, uv.v1, col);
  bucket.quad(a, b, c, d, f[0], f[1], f[2]);
}

function buildFronts(region, cx, cz, mats, group, sharedBuckets) {
  const S = streetscape(region), H = region.ground.sampleHeight;
  const doors = S.chunk(cx, cz).doors;
  if (!doors.length) return;
  const store = new Bucket(), allDoors = new Bucket(), awn = new Bucket();
  const trim = sharedBuckets.trim, walk = sharedBuckets.sidewalk, lamps = sharedBuckets.lamps;
  const signs = [];
  for (const d of doors) {
    const b = d.building;
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const nx = d.nx, nz = d.nz;
    const fx = b.x + nx * b.hz, fz = b.z + nz * b.hz; // centre of the front face
    const at = (u, out, y) => [fx + c * u + nx * out, y, fz + s * u + nz * out];
    const F = [nx, 0, nz];
    const house = b.kind === 'house';
    const isWalkIn = isEnterableBuilding(b);
    const doorSeed = (d.id || 0) + Math.round(b.x * 7 + b.z * 13);
    const noCurb = house || d.use === 'station' || d.use === 'barn' || d.use === 'garage' || d.edge == null;
    const gy = house ? H(b.x, b.z) : H(d.x + nx * 0.6, d.z + nz * 0.6) + (noCurb ? 0 : ROAD_LAYER_LIFT.SIDEWALK);
    if (d.use === 'shop') {
      const T = SHOP_TYPES[d.shop.type];
      const w = b.hx - 0.3;
      // Sample terrain across full storefront width so deep foundation skirt never floats on 10-12% slopes
      const pL = at(-w, 0.08, 0), pR = at(w, 0.08, 0), pC = at(0, 0.08, 0);
      const minSlopeG = Math.min(H(pL[0], pL[2]), H(pR[0], pR[2]), H(pC[0], pC[2])) + (noCurb ? 0 : ROAD_LAYER_LIFT.SIDEWALK);
      const skirtY = Math.min(gy - 0.35, minSlopeG - 0.65);
      // A22 / A31: Only emit opaque storefront decal & static door on non-carved facades (e.g. tall towers/midrise)
      if (!isWalkIn) {
        const slot = Math.max(0, STOREFRONT_SLOTS.indexOf(d.shop.type)), v0 = 1 - (slot + 1) / 16 + 0.002, v1 = 1 - slot / 16 - 0.002;
        const ur = Math.max(1, Math.round((2 * w) / 2.4)) / 2, p0 = at(-w, 0.025, gy - 0.3), p1 = at(w, 0.025, gy - 0.3), p2 = at(w, 0.025, gy + 3.4), p3 = at(-w, 0.025, gy + 3.4);
        const u0 = hash01(b.x, b.z) < 0.5 ? 0 : 0.5;
        store.quad(store.v(p0[0], p0[1], p0[2], u0, v0, WHITE), store.v(p1[0], p1[1], p1[2], u0 + ur, v0, WHITE), store.v(p2[0], p2[1], p2[2], u0 + ur, v1, WHITE), store.v(p3[0], p3[1], p3[2], u0, v1, WHITE), nx, 0, nz);
        addAtlasDoor(allDoors, at(d.u - 0.9, 0.065, gy), at(d.u + 0.9, 0.065, gy), at(d.u + 0.9, 0.065, gy + 2.5), at(d.u - 0.9, 0.065, gy + 2.5), F, WHITE, 'shop', doorSeed);
      }
      // Deep masonry plinth & pilasters at staggered depth offsets (A31 / P58)
      trim.box(fx + nx * 0.025, fz + nz * 0.025, skirtY, gy - 0.02, b.hx, 0.14, b.yaw, [0.34, 0.32, 0.30], 0.5);
      for (const sg of [-1, 1]) trim.box(fx + c * sg * (b.hx - 0.12) + nx * 0.09, fz + s * sg * (b.hx - 0.12) + nz * 0.09, skirtY, gy + 4.3, 0.15, 0.12, b.yaw, [0.42, 0.38, 0.34], 0.5);
      trim.box(fx + nx * 0.09, fz + nz * 0.09, gy + 3.4, gy + 3.5, b.hx, 0.14, b.yaw, [0.36, 0.33, 0.3], 0.5);
      // PROP-68: Subtle diegetic glowing OPEN sign / warm threshold strip on enterable shop doors
      lamps.box(fx + c * d.u + nx * 0.14, fz + s * d.u + nz * 0.14, gy + 2.54, gy + 2.72, 0.36, 0.04, b.yaw, [1.35, 1.15, 0.65]);
      lamps.box(fx + c * d.u + nx * 0.24, fz + s * d.u + nz * 0.24, gy + 0.020, gy + 0.040, 0.72, 0.16, b.yaw, [0.95, 0.88, 0.68]);
      // Proportional name board: distinct depth offset (+0.23 m vs backing +0.13 m)
      const signH = 0.65;
      const signHW = Math.min(Math.max(0.9, w - 0.3), Math.max(1.4, (d.shop.name.length * 0.32 + 0.9) * 0.5));
      signs.push({ d, signW: signHW * 2, signH, quad: [at(-signHW, 0.23, gy + 3.55), at(signHW, 0.23, gy + 3.55), at(signHW, 0.23, gy + 3.55 + signH), at(-signHW, 0.23, gy + 3.55 + signH)], F, T });
      trim.box(fx + nx * 0.13, fz + nz * 0.13, gy + 3.5, gy + 4.25, signHW + 0.1, 0.06, b.yaw, [0.2, 0.2, 0.2]);
      const k = (Math.sin(b.x * 3.1 + b.z * 1.7) + 1) / 2;
      if (k < 0.72) { // striped awning over the windows (distinct +0.045 m root offset)
        const aw = Math.min(w - 0.2, 3.2 + k * 6), au = Math.max(-w + aw, Math.min(w - aw, d.u * 0.6));
        const col = T.awning[0];
        awn.face(at(au - aw, 0.045, gy + 3.15), at(au + aw, 0.045, gy + 3.15), at(au + aw, 1.5, gy + 2.6), at(au - aw, 1.5, gy + 2.6), [nx, 1.5, nz], col, (2 * aw) / 1.2, 1);
        awn.face(at(au - aw, 1.5, gy + 2.6), at(au + aw, 1.5, gy + 2.6), at(au + aw, 1.5, gy + 2.3), at(au - aw, 1.5, gy + 2.3), F, col, (2 * aw) / 1.2, 0.25);
        for (const sg of [-1, 1]) awn.face(at(au + sg * aw, 0.045, gy + 3.15), at(au + sg * aw, 1.5, gy + 2.6), at(au + sg * aw, 1.5, gy + 2.3), at(au + sg * aw, 0.045, gy + 2.6), [c * sg, 0, s * sg], col, 0.5, 0.5);
      }
    } else if (house) {
      const fy = gy + 0.35; // the house stands on a 35 cm foundation: a porch deck and two steps up to the door
      const porchGround = Math.min(gy, H(fx + nx * 0.75, fz + nz * 0.75), H(fx + nx * 1.75, fz + nz * 1.75));
      if (!isWalkIn) {
        addAtlasDoor(allDoors, at(-0.5, 0.065, fy), at(0.5, 0.065, fy), at(0.5, 0.065, fy + 2.1), at(-0.5, 0.065, fy + 2.1), F, WHITE, 'house', doorSeed);
      }
      trim.box(fx + nx * 0.75, fz + nz * 0.75, porchGround - 0.3, fy, 1.3, 0.75, b.yaw, [0.66, 0.64, 0.6], 0.5); // porch deck
      trim.box(fx + nx * 1.75, fz + nz * 1.75, porchGround - 0.3, gy + 0.17, 0.7, 0.25, b.yaw, [0.62, 0.6, 0.56], 0.5); // step
      trim.box(fx + nx * 0.8, fz + nz * 0.8, fy + 2.4, fy + 2.5, 1.45, 0.85, b.yaw, [0.85, 0.83, 0.78], 0.5); // porch roof
      for (const sg of [-1, 1]) trim.box(fx + c * sg * 1.25 + nx * 1.45, fz + s * sg * 1.25 + nz * 1.45, fy, fy + 2.4, 0.06, 0.06, b.yaw, [0.94, 0.94, 0.9]);
      lamps.box(fx + c * 0.75 + nx * 0.12, fz + s * 0.75 + nz * 0.12, fy + 1.8, fy + 2.0, 0.06, 0.06, b.yaw, [1.5, 1.35, 0.9]);
      // A29 / P51: Garden path aligned to ROAD_LAYER_LIFT.GARDEN_PATH (0.218) stopping cleanly at sidewalk inner edge
      const L = S.layout.info.get(d.edge);
      const reach = L ? d.lat - (L.hw + L.sw) : 4;
      if (reach > 0.5) {
        const startOut = 1.95, endOut = Math.max(startOut + 0.2, reach - 0.05);
        const span = Math.max(0.2, endOut - startOut);
        const segs = Math.max(1, Math.ceil(span / 1.0));
        let prevL = null, prevR = null;
        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const out = startOut + span * t;
          const lift = ROAD_LAYER_LIFT.GARDEN_PATH - 0.006 * t;
          const qL = at(-0.55, out, 0), qR = at(0.55, out, 0);
          const vL = walk.v(qL[0], H(qL[0], qL[2]) + lift, qL[2], 0, (out - startOut) / SLAB, [0.6, 0.58, 0.55]);
          const vR = walk.v(qR[0], H(qR[0], qR[2]) + lift, qR[2], 0.7, (out - startOut) / SLAB, [0.6, 0.58, 0.55]);
          if (prevL !== null) {
            sampleSurfaceNormal(region.ground, (qL[0] + qR[0]) * 0.5, (qL[2] + qR[2]) * 0.5, _snTmp);
            walk.quad(prevL, prevR, vR, vL, _snTmp[0], _snTmp[1], _snTmp[2]);
          }
          prevL = vL; prevR = vR;
        }
      }
    } else if (d.use === 'garage') {
      // garage opening / roll-up door handled by chunk_mesh.js & seamless_interiors.js
    } else if (d.use === 'station') {
      if (!isWalkIn) {
        addAtlasDoor(allDoors, at(-0.9, 0.065, gy), at(0.9, 0.065, gy), at(0.9, 0.065, gy + 2.5), at(-0.9, 0.065, gy + 2.5), F, WHITE, 'station', doorSeed);
      }
      trim.box(fx + nx * 0.6, fz + nz * 0.6, gy + 2.75, gy + 2.9, 1.5, 0.6, b.yaw, [0.85, 0.25, 0.2], 0.5);
      lamps.box(fx + nx * 0.6, fz + nz * 0.6, gy + 2.7, gy + 2.75, 0.5, 0.25, b.yaw, [1.4, 1.35, 1.1]);
    } else if (d.use === 'warehouse' || d.use === 'barn') {
      if (!isWalkIn) {
        addAtlasDoor(allDoors, at(-1.1, 0.065, gy), at(1.1, 0.065, gy), at(1.1, 0.065, gy + 2.6), at(-1.1, 0.065, gy + 2.6), F, WHITE, d.use, doorSeed);
      }
      trim.box(fx + nx * 0.2, fz + nz * 0.2, gy + 2.65, gy + 2.8, 1.25, 0.22, b.yaw, d.use === 'barn' ? [0.42, 0.26, 0.16] : [0.32, 0.34, 0.36], 0.5);
    } else { // apartment or office lobby: double doors under a canopy
      addAtlasDoor(allDoors, at(-0.9, 0.065, gy), at(0.9, 0.065, gy), at(0.9, 0.065, gy + 2.6), at(-0.9, 0.065, gy + 2.6), F, WHITE, 'lobby', doorSeed);
      trim.box(fx + nx * 0.8, fz + nz * 0.8, gy + 2.85, gy + 3.0, 1.6, 0.8, b.yaw, [0.3, 0.3, 0.32], 0.5);
      for (const sg of [-1, 1]) { const px = fx + c * sg * 1.05 + nx * 0.1, pz = fz + s * sg * 1.05 + nz * 0.1; trim.box(px, pz, Math.min(gy - 0.35, H(px, pz) - 0.45), gy + 2.85, 0.15, 0.1, b.yaw, [0.55, 0.52, 0.48], 0.5); }
      lamps.box(fx + nx * 0.8, fz + nz * 0.8, gy + 2.8, gy + 2.85, 0.5, 0.3, b.yaw, [1.4, 1.3, 1.0]);
    }
  }
  const add = (B, mat, name) => {
    if (!B.empty()) {
      const m = new THREE.Mesh(B.geometry(), mat);
      m.name = name;
      m.castShadow = (name === 'awnings' || name === 'front-trim');
      m.receiveShadow = true;
      group.add(m);
    }
  };
  add(store, mats.storefront, 'storefronts');
  add(allDoors, mats.doors || mats.doorShop, 'doors');
  add(awn, mats.awning, 'awnings');
  // PROP-059: Proportional 512x64 mipmapped & anisotropic sign cells paginated across sheets
  if (signs.length && typeof document !== 'undefined') {
    const CELL_W = 512, CELL_H = 64, MAX_ROWS = 32, COLS = 2, PER_SHEET = MAX_ROWS * COLS;
    const pPipe = registry.PSXPipeline;
    const maxAniso = (pPipe && typeof pPipe.getMaxAnisotropy === 'function') ? pPipe.getMaxAnisotropy() : 4;
    for (let offset = 0; offset < signs.length; offset += PER_SHEET) {
      const batch = signs.slice(offset, offset + PER_SHEET);
      const useCols = batch.length > MAX_ROWS ? COLS : 1;
      const rows = Math.ceil(batch.length / useCols);
      let hPow2 = CELL_H; while (hPow2 < rows * CELL_H) hPow2 <<= 1;
      const cv = document.createElement('canvas');
      cv.width = CELL_W * useCols; cv.height = hPow2;
      const g = cv.getContext('2d');
      if (!g) continue;
      const sb = new Bucket();
      batch.forEach((sg, idx) => {
        const col = idx % useCols, r = Math.floor(idx / useCols);
        const ox = col * CELL_W, oy = r * CELL_H;
        const [bg, fg] = sg.T.sign;
        const aspect = Math.max(2.0, Math.min(8.0, (sg.signW || 4.0) / (sg.signH || 0.65)));
        const drawW = Math.min(CELL_W, Math.round(aspect * CELL_H));
        const padX = Math.floor((CELL_W - drawW) * 0.5);
        g.fillStyle = bg; g.fillRect(ox, oy, CELL_W, CELL_H);
        g.fillStyle = fg; g.fillRect(ox + padX, oy + 2, drawW, 4); g.fillRect(ox + padX, oy + CELL_H - 6, drawW, 4);
        const fontSize = Math.max(24, Math.min(40, Math.floor((drawW - 28) / Math.max(6, sg.d.shop.name.length) * 1.55)));
        g.font = 'bold ' + fontSize + 'px monospace';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(sg.d.shop.name, ox + CELL_W * 0.5, oy + CELL_H * 0.5 + 2, drawW - 24);

        const uMin = (ox + padX + 1.0) / cv.width;
        const uMax = (ox + padX + drawW - 1.0) / cv.width;
        const v0 = 1 - (oy + CELL_H - 1.0) / cv.height;
        const v1 = 1 - (oy + 1.0) / cv.height;
        const [p0, p1, p2, p3] = sg.quad;
        const by = sg.d.building.yaw, back = sg.F[0] * -Math.sin(by) + sg.F[2] * Math.cos(by) < 0;
        const uL = back ? uMax : uMin, uR = back ? uMin : uMax;
        const a = sb.v(p0[0], p0[1], p0[2], uL, v0, WHITE), b2 = sb.v(p1[0], p1[1], p1[2], uR, v0, WHITE);
        const c2 = sb.v(p2[0], p2[1], p2[2], uR, v1, WHITE), d2 = sb.v(p3[0], p3[1], p3[2], uL, v1, WHITE);
        sb.quad(a, b2, c2, d2, sg.F[0], 0, sg.F[2]);
      });
      const t = new THREE.CanvasTexture(cv);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = Math.min(4, maxAniso);
      t.userData = { disposable: true };
      const signOpts = { map: t, vertexColors: true, usePhong: false, emissive: 0x202020, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 };
      const p = mats.makeLocal ? mats.makeLocal(signOpts) : new THREE.MeshLambertMaterial({ map: t, vertexColors: true, emissive: 0x202020, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
      if (typeof mats._ensureChunkFade === 'function') mats._ensureChunkFade(p, false);
      const m = new THREE.Mesh(sb.geometry(), p);
      m.name = offset === 0 ? 'shop-signs' : ('shop-signs-' + (offset / PER_SHEET));
      m.userData.ownMaterial = true;
      group.add(m);
    }
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qTilt = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _sn = new THREE.Vector3(), _c = new THREE.Color(), _v = new THREE.Vector3();
const SLOPE_PROPS = new Set(['picket', 'hedge', 'lowWall', 'shelter', 'bench', 'flowerbed', 'bikeRack', 'shed', 'table', 'crates', 'planter', 'phone', 'mailbox', 'board']);
const WIDE_SLOPE_SPAN = { shelter: 1.8, table: 0.85, bench: 0.8, crates: 0.65, bikeRack: 0.9, shed: 1.1 };
function alignToSlope(H, x, z, yaw, d, outQ) {
  const hL = H(x - d, z), hR = H(x + d, z), hD = H(x, z - d), hU = H(x, z + d);
  _sn.set(hL - hR, 2 * d, hD - hU).normalize();
  _qTilt.setFromUnitVectors(_up, _sn);
  outQ.setFromAxisAngle(_up, yaw);
  outQ.premultiply(_qTilt);
}

/** Bakes many placed copies of small shared geometries into one mesh: one draw call a chunk. */
class Merge {
  constructor(vCap = 256, iCap = 512) {
    this.vCap = vCap;
    this.iCap = iCap;
    this.vCount = 0;
    this.iCount = 0;
    this.p = new Float32Array(vCap * 3);
    this.uv = new Float32Array(vCap * 2);
    this.c = new Float32Array(vCap * 3);
    this.i = new Uint32Array(iCap);
  }
  _growV(need) {
    if (need <= this.vCap) return;
    let cap = this.vCap;
    while (cap < need) cap <<= 1;
    const np = new Float32Array(cap * 3); np.set(this.p.subarray(0, this.vCount * 3)); this.p = np;
    const nu = new Float32Array(cap * 2); nu.set(this.uv.subarray(0, this.vCount * 2)); this.uv = nu;
    const nc = new Float32Array(cap * 3); nc.set(this.c.subarray(0, this.vCount * 3)); this.c = nc;
    this.vCap = cap;
  }
  _growI(need) {
    if (need <= this.iCap) return;
    let cap = this.iCap;
    while (cap < need) cap <<= 1;
    const ni = new Uint32Array(cap); ni.set(this.i.subarray(0, this.iCount)); this.i = ni;
    this.iCap = cap;
  }
  add(geo, m, col) {
    const P = geo.attributes.position, U = geo.attributes.uv, C = geo.attributes.color, I = geo.index;
    const pc = P.count;
    const base = this.vCount;
    this._growV(base + pc);
    const e = m.elements;
    const m0 = e[0], m1 = e[1], m2 = e[2], m4 = e[4], m5 = e[5], m6 = e[6], m8 = e[8], m9 = e[9], m10 = e[10], m12 = e[12], m13 = e[13], m14 = e[14];
    const pArr = this.p, uvArr = this.uv, cArr = this.c;
    const cr = col.r, cg = col.g, cb = col.b;
    let pOff = base * 3, uvOff = base * 2;
    for (let k = 0; k < pc; k++) {
      const vx = P.getX(k), vy = P.getY(k), vz = P.getZ(k);
      pArr[pOff] = m0 * vx + m4 * vy + m8 * vz + m12;
      pArr[pOff + 1] = m1 * vx + m5 * vy + m9 * vz + m13;
      pArr[pOff + 2] = m2 * vx + m6 * vy + m10 * vz + m14;
      uvArr[uvOff++] = U ? U.getX(k) : 0;
      uvArr[uvOff++] = U ? U.getY(k) : 0;
      cArr[pOff] = (C ? C.getX(k) : 1) * cr;
      cArr[pOff + 1] = (C ? C.getY(k) : 1) * cg;
      cArr[pOff + 2] = (C ? C.getZ(k) : 1) * cb;
      pOff += 3;
    }
    this.vCount = base + pc;
    const ic = I ? I.count : pc;
    this._growI(this.iCount + ic);
    const iArr = this.i;
    let iOff = this.iCount;
    if (I) for (let k = 0; k < ic; k++) iArr[iOff++] = base + I.getX(k);
    else for (let k = 0; k < ic; k++) iArr[iOff++] = base + k;
    this.iCount = iOff;
  }
  empty() { return this.iCount === 0; }
  /** Appends another Merge's vertices and triangles after this one's. */
  append(o) {
    if (!o || o.iCount === 0) return;
    const baseV = this.vCount, baseI = this.iCount;
    this._growV(baseV + o.vCount);
    this._growI(baseI + o.iCount);
    this.p.set(o.p.subarray(0, o.vCount * 3), baseV * 3);
    this.uv.set(o.uv.subarray(0, o.vCount * 2), baseV * 2);
    this.c.set(o.c.subarray(0, o.vCount * 3), baseV * 3);
    for (let k = 0; k < o.iCount; k++) this.i[baseI + k] = o.i[k] + baseV;
    this.vCount = baseV + o.vCount;
    this.iCount = baseI + o.iCount;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p.slice(0, this.vCount * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, this.vCount * 2), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this.c.slice(0, this.vCount * 3), 3));
    const idxSlice = this.vCount <= 65535
      ? new Uint16Array(this.i.subarray(0, this.iCount))
      : this.i.slice(0, this.iCount);
    g.setIndex(new THREE.BufferAttribute(idxSlice, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

let _lod1TreeGeo = null;
function lod1TreeGeometry() {
  if (_lod1TreeGeo) return _lod1TreeGeo;
  const b = new Bucket();
  const lo = [0.28, 0.44, 0.2], hi = [0.36, 0.56, 0.26];
  // 2 crossed quads (4 tris total) matching street tree height (~5.8 m)
  for (const yaw of [0, Math.PI / 2]) {
    const c = Math.cos(yaw) * 1.85, s = Math.sin(yaw) * 1.85;
    const a = b.v(-c, 0.0, -s, 0, 0, lo), d = b.v(c, 0.0, s, 1, 0, lo);
    const e = b.v(c, 5.8, s, 1, 1, hi), f = b.v(-c, 5.8, -s, 0, 1, hi);
    b.quad(a, d, e, f, -s, 0, c);
  }
  _lod1TreeGeo = b.geometry();
  _lod1TreeGeo.userData.shared = true;
  return _lod1TreeGeo;
}

const TRUNK_BARK_TINT = new THREE.Color(0.38, 0.28, 0.20);
// R10: props tall or wide enough for their shadow to read; the rest sit inside a building's or a car's shadow
const SHADOW_PROPS = new Set(['trafficlight', 'shelter', 'busSign', 'stopSign', 'phone', 'shed', 'swing', 'clothesline',
  'picket', 'hedge', 'lowWall', 'table']);

function mergeBucketInto(merge, bucket) {
  if (!bucket || bucket.empty()) return;
  const vc = bucket.vCount;
  const ic = bucket.iCount;
  const baseV = merge.vCount;
  const baseI = merge.iCount;
  merge._growV(baseV + vc);
  merge._growI(baseI + ic);
  merge.p.set(bucket._p.subarray(0, vc * 3), baseV * 3);
  merge.uv.set(bucket._uv.subarray(0, vc * 2), baseV * 2);
  merge.c.set(bucket._c.subarray(0, vc * 3), baseV * 3);
  const srcI = bucket._i;
  const dstI = merge.i;
  for (let k = 0; k < ic; k++) dstI[baseI + k] = srcI[k] + baseV;
  merge.vCount = baseV + vc;
  merge.iCount = baseI + ic;
}

function buildProps(region, cx, cz, lod, mats, group, sharedBuckets) {
  const S = streetscape(region), H = region.ground.sampleHeight;
  const ch = S.chunk(cx, cz);
  // R10: street furniture is split in two: MS casts shadows (poles, trunks, shelters, fences), M only receives them
  // (benches, bins, kerb boxes, parked-car wheels, facade trim). They end up in one mesh, casters first, and the
  // shadow pass draws just the casters' part of the index.
  const MS = new Merge();
  const M = new Merge();
  const ML = new Merge();
  const MLP = new Merge();
  const MT = new Merge();
  const MC = new Merge();
  if (lod === 0 && sharedBuckets) {
    mergeBucketInto(M, sharedBuckets.trim);
    mergeBucketInto(ML, sharedBuckets.lamps);
  }
  const lod1Geo = lod >= 1 ? lod1TreeGeometry() : null;
  for (const p of ch.props) {
    const tree = p.kind === 'tree' || p.kind === 'lawnTree';
    if (lod >= 1 && !tree) continue;
    const kind = p.kind === 'mailbox' && p.post ? 'mailboxPost' : p.kind;
    const base = PROP_BASE[kind] || 'sidewalk';
    // PROP-76: Anchor wall props (AC units) to building center ground height H(p.bx, p.bz)
    const g = (base === 'wall' && p.bx != null && p.bz != null) ? H(p.bx, p.bz) : H(p.x, p.z);
    const roadLift = (p.roadKind && ROAD_LAYER_LIFT[p.roadKind] != null) ? ROAD_LAYER_LIFT[p.roadKind] : ROAD_LAYER_LIFT.street;
    let y = base === 'ground' ? g - 0.05 : base === 'road' ? g + roadLift + 0.025 : base === 'wall' ? g + p.y : g + ROAD_LAYER_LIFT.SIDEWALK;
    if (SLOPE_PROPS.has(kind)) {
      alignToSlope(H, p.x, p.z, -(p.yaw || 0), 1.0, _q);
      const span = WIDE_SLOPE_SPAN[kind];
      if (span) {
        // PROP-75: Sample extremities along local X and sink by -0.04 m so wide props never float on 10-12% slopes
        const cy = Math.cos(p.yaw || 0), sy = Math.sin(p.yaw || 0);
        const gMin = Math.min(g, H(p.x + cy * span, p.z + sy * span), H(p.x - cy * span, p.z - sy * span));
        y = (base === 'ground' ? gMin - 0.05 : gMin + ROAD_LAYER_LIFT.SIDEWALK) - 0.04;
      } else if (kind === 'picket' || kind === 'hedge' || kind === 'lowWall') {
        y -= 0.06;
      }
    } else {
      _q.setFromAxisAngle(_up, -(p.yaw || 0));
    }
    const sc = tree ? p.s || 1 : 1;
    _m.compose(_p.set(p.x, y, p.z), _q, _s.set(sc, sc, sc));
    if (tree && lod === 0) {
      // C12: Fold bark-tinted urban tree trunks + iron grates into unified street-props (M); canopy -> mats.foliage
      const [gTrunk, gGrate, gCanopy] = urbanTreeGeometry(p.kind === 'lawnTree');
      if (gTrunk) MS.add(gTrunk, _m, TRUNK_BARK_TINT);
      if (gGrate) M.add(gGrate, _m, GREENS[0]);
      if (gCanopy) MT.add(gCanopy, _m, GREENS[p.g || 0]);
    } else if (kind === 'streetlight' && lod === 0) {
      // A36, B21 & E22: pole metal -> M, emissive bulb -> ML, slope-aligned sodium pool -> MLP at road height + 0.03
      const [gPole, gBulb, gPool] = streetlightGeometry();
      if (gPole) MS.add(gPole, _m, GREENS[0]);
      if (gBulb) ML.add(gBulb, _m, GREENS[0]);
      if (gPool) {
        // A30 / P52: Conform streetlight ground glow pool vertices to terrain + curb height at ROAD_LAYER_LIFT.STREETLIGHT_POOL
        const yaw = -(p.yaw || 0);
        const sy = Math.sin(yaw), cy = Math.cos(yaw);
        const poolOffZ = 2.2;
        const poolR = 3.4;
        const poolCx = p.x + sy * poolOffZ;
        const poolCz = p.z + cy * poolOffZ;
        const curbFn = region.ground.curbAt ? region.ground.curbAt : null;
        const baseV = MLP.vCount;
        const baseI = MLP.iCount;
        MLP._growV(baseV + 9);
        MLP._growI(baseI + 24);
        const pArr = MLP.p, uvArr = MLP.uv, cArr = MLP.c, iArr = MLP.i;
        for (let gz = 0; gz <= 2; gz++) {
          const vz = (gz - 1) * poolR;
          for (let gx = 0; gx <= 2; gx++) {
            const vx = (gx - 1) * poolR;
            const wx = poolCx + cy * vx + sy * vz;
            const wz = poolCz - sy * vx + cy * vz;
            const curbLift = curbFn ? curbFn(wx, wz) : 0;
            const wy = H(wx, wz) + (curbLift > 0.02 ? ROAD_LAYER_LIFT.SIDEWALK + 0.018 : ROAD_LAYER_LIFT.STREETLIGHT_POOL);
            const vi = baseV + gz * 3 + gx;
            const pOff = vi * 3, uOff = vi * 2;
            pArr[pOff] = wx; pArr[pOff + 1] = wy; pArr[pOff + 2] = wz;
            uvArr[uOff] = gx * 0.5; uvArr[uOff + 1] = gz * 0.5;
            cArr[pOff] = 1.0; cArr[pOff + 1] = 0.86; cArr[pOff + 2] = 0.58;
          }
        }
        let iOff = baseI;
        for (let gz = 0; gz < 2; gz++) {
          for (let gx = 0; gx < 2; gx++) {
            const i0 = baseV + gz * 3 + gx;
            const i1 = i0 + 1, i2 = i0 + 4, i3 = i0 + 3;
            iArr[iOff++] = i0; iArr[iOff++] = i2; iArr[iOff++] = i1;
            iArr[iOff++] = i0; iArr[iOff++] = i3; iArr[iOff++] = i2;
          }
        }
        MLP.vCount = baseV + 9;
        MLP.iCount = iOff;
      }
    } else {
      const target = tree ? MT : kind === 'streetlight' ? ML : (lod === 0 && SHADOW_PROPS.has(kind)) ? MS : M;
      const geo = lod >= 1 ? lod1Geo : propGeometry(kind, p.v || 0);
      target.add(geo, _m, tree ? GREENS[p.g || 0] : GREENS[0]);
    }
  }
  if (lod === 0) {
    if (region.roads && !region.roads._edgeKindById) {
      const ek = new Map();
      for (const re of (region.roads.edges || [])) ek.set(re.id, re.kind);
      region.roads._edgeKindById = ek;
    }
    const edgeKindById = region.roads && region.roads._edgeKindById;
    for (const c of ch.parked) {
      const [gPaint, gTrim, gGlass] = parkedCarGeometry(c.shape);
      alignToSlope(H, c.x, c.z, c.yaw, 1.6, _q);
      // A35: Align parked car elevation to ROAD_LAYER_LIFT[edge.kind] so tires never sink on avenues/rings
      const rKind = c.roadKind || (c.edge != null && edgeKindById ? edgeKindById.get(c.edge) : null);
      const carLift = (rKind && ROAD_LAYER_LIFT[rKind] != null) ? ROAD_LAYER_LIFT[rKind] : ROAD_LAYER_LIFT.street;
      _m.compose(_p.set(c.x, H(c.x, c.z) + carLift, c.z), _q, _s.set(1, 1, 1));
      // C15: Consolidate parked car body + dark tinted glass into MC (1 draw call) and matte trim/wheels into M
      MC.add(gPaint, _m, _c.setHex(PARK_COLORS[c.color % PARK_COLORS.length]));
      if (gGlass) MC.add(gGlass, _m, GREENS[0]);
      if (gTrim) M.add(gTrim, _m, GREENS[0]);
    }
  }
  if (!MT.empty()) {
    const m = new THREE.Mesh(MT.geometry(), mats.foliage || mats.street);
    m.name = 'street-trees';
    if (lod === 0) { m.castShadow = true; m.receiveShadow = true; }
    group.add(m);
  }
  if (!MC.empty()) {
    const m = new THREE.Mesh(MC.geometry(), mats.parkedCar || mats.street);
    m.name = 'parked-cars';
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
  }
  const casterIdx = MS.iCount;
  MS.append(M);
  if (!MS.empty()) {
    const geo = MS.geometry();
    const m = new THREE.Mesh(geo, mats.street);
    m.name = 'street-props';
    if (lod === 0) {
      m.receiveShadow = true;
      m.castShadow = casterIdx > 0;
      if (casterIdx > 0 && casterIdx < MS.iCount) setShadowSubset(geo, casterIdx);
    }
    group.add(m);
  }
  if (!ML.empty()) {
    const m = new THREE.Mesh(ML.geometry(), mats.lamp || mats.street);
    m.name = 'street-lamps';
    m.castShadow = false;
    m.receiveShadow = false;
    group.add(m);
  }
  if (!MLP.empty() && mats.lampPool) {
    const m = new THREE.Mesh(MLP.geometry(), mats.lampPool);
    m.name = 'street-lamp-pools';
    m.castShadow = false;
    m.receiveShadow = false;
    m.renderOrder = 2;
    group.add(m);
  }
}

/** Everything at street level for one chunk (3-tier LOD: LOD0 full, LOD1 main sidewalks + 100% cross-card trees, LOD2 skipped). */
export function buildStreetLevel(region, cx, cz, lod, mats, group) {
  if (!mats.sidewalk || lod >= 2) return;
  if (lod === 0) {
    const shared = { sidewalk: new Bucket(), trim: new Bucket(), lamps: new Bucket() };
    buildSidewalks(region, cx, cz, 0, mats, group, shared.sidewalk);
    buildFronts(region, cx, cz, mats, group, shared);
    if (!shared.sidewalk.empty()) {
      const m = new THREE.Mesh(shared.sidewalk.geometry(), mats.sidewalk);
      m.name = 'sidewalks';
      m.receiveShadow = true;
      group.add(m);
    }
    buildProps(region, cx, cz, 0, mats, group, shared);
  } else {
    // PROP-47: LOD1 preserves main sidewalks + 100% cross-card street trees, skipping fine furniture
    buildSidewalks(region, cx, cz, 1, mats, group, null);
    buildProps(region, cx, cz, 1, mats, group, null);
  }
}
